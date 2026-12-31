use anyhow::{ensure, Context, Result};
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::{
    Direct3D::D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST, Direct3D11::*, Dxgi::Common::*,
};

#[derive(Clone, Copy)]
pub(super) struct Model {
    pub width: usize,
    pub depth: usize,
    pub weights: &'static [u8],
}

macro_rules! shader {
    ($name:literal) => {
        include_bytes!(concat!(env!("OUT_DIR"), "/", $name, ".cso")) as &[u8]
    };
}

// 2x uses eight networks with index zero reserved for non-recurrent pipelines. 3x uses a subset of these slots.
pub(super) const LEVELS: usize = 9;

mod recurrent;
mod snapshot;
use recurrent::Recurrent;
pub(super) use snapshot::Snapshot;

struct Texture {
    data: ID3D11Texture2D,
    srv: Option<ID3D11ShaderResourceView>,
    uav: Option<ID3D11UnorderedAccessView>,
}

impl Texture {
    fn new(
        device: &ID3D11Device,
        width: u32,
        height: u32,
        format: DXGI_FORMAT,
        slices: u32,
        writable: bool,
    ) -> Result<Self> {
        let mut desc = D3D11_TEXTURE2D_DESC {
            Width: width,
            Height: height,
            MipLevels: 1,
            ArraySize: slices,
            Format: format,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
            ..Default::default()
        };
        if writable {
            desc.BindFlags |= D3D11_BIND_UNORDERED_ACCESS.0 as u32;
        }
        let (mut texture, mut srv, mut uav) = (None, None, None);
        unsafe {
            device.CreateTexture2D(&desc, None, Some(&mut texture))?;
            let data = texture.context("missing texture")?;
            device.CreateShaderResourceView(&data, None, Some(&mut srv))?;
            if writable {
                device.CreateUnorderedAccessView(&data, None, Some(&mut uav))?;
            }
            Ok(Self { data, srv, uav })
        }
    }
}

#[derive(Clone)]
struct Layer {
    shader: ID3D11ComputeShader,
    constants: Option<ID3D11Buffer>,
}

pub(super) struct Pipeline {
    context: ID3D11DeviceContext,
    input: Texture,
    residual: Texture,
    network: Network,
}

#[derive(Clone, Copy)]
pub(super) enum RecurrentMode {
    #[cfg(test)]
    Legacy {
        scale: u32,
        fps: u32,
    },
    Guide8,
    Latest {
        fps: u32,
        tensor: bool,
    },
    #[cfg(feature = "local-upscale")]
    Local {
        baseline: bool,
    },
}

#[cfg(feature = "local-upscale")]
pub(super) fn tensor_variant() -> Option<(&'static str, usize)> {
    match std::env::var("LAUNCHERG_LOCAL_TENSOR").as_deref() {
        Ok("1") => Some(("tensor", 12)),
        Ok("small6") => Some(("small6", 6)),
        Ok("small4") => Some(("small4", 4)),
        _ => None,
    }
}

impl RecurrentMode {
    fn scale(self) -> u32 {
        match self {
            #[cfg(test)]
            Self::Legacy { scale, .. } => scale,
            _ => 2,
        }
    }
}

enum Network {
    Fixed(Fixed),
    Recurrent(Box<Recurrent>),
}

struct Fixed {
    hidden: [Texture; 2],
    layers: Vec<Layer>,
    groups: (u32, u32),
}

impl Pipeline {
    pub fn new(device: &ID3D11Device, model: Model, width: u32, height: u32) -> Result<Self> {
        let n = model.width;
        ensure!(model.weights.len() == 9 * (n + (model.depth - 1) * n * n + n * 4) * 4);
        let hidden = || {
            Texture::new(
                device,
                width,
                height,
                DXGI_FORMAT_R16G16B16A16_FLOAT,
                n as u32 / 4,
                true,
            )
        };
        let residual = Texture::new(
            device,
            width * 2,
            height * 2,
            DXGI_FORMAT_R16_FLOAT,
            1,
            true,
        )?;
        let mut layers: Vec<Layer> = Vec::new();
        let mut offset = 0;
        for index in 0..=model.depth {
            let inputs = if index == 0 { 1 } else { n };
            let outputs = if index == model.depth { 4 } else { n };
            let shader = if index > 1 && index < model.depth {
                layers[1].shader.clone()
            } else {
                let code = match (inputs, outputs) {
                    (1, 8) => shader!("filter-1-8"),
                    (8, 8) => shader!("filter-8-8"),
                    (8, 4) => shader!("filter-8-4"),
                    (1, 16) => shader!("filter-1-16"),
                    (16, 16) => shader!("filter-16-16"),
                    (16, 4) => shader!("filter-16-4"),
                    _ => anyhow::bail!("unsupported model shape"),
                };
                let mut shader = None;
                unsafe { device.CreateComputeShader(code, None, Some(&mut shader))? };
                shader.context("missing compute shader")?
            };
            let size = 9 * inputs * outputs * 4;
            let desc = D3D11_BUFFER_DESC {
                ByteWidth: size as u32,
                Usage: D3D11_USAGE_IMMUTABLE,
                BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                ..Default::default()
            };
            let data = D3D11_SUBRESOURCE_DATA {
                pSysMem: model.weights[offset..offset + size].as_ptr().cast(),
                ..Default::default()
            };
            let mut constants = None;
            unsafe { device.CreateBuffer(&desc, Some(&data), Some(&mut constants))? };
            layers.push(Layer { shader, constants });
            offset += size;
        }
        let network = Network::Fixed(Fixed {
            hidden: [hidden()?, hidden()?],
            layers,
            groups: (width.div_ceil(16), height.div_ceil(8)),
        });
        Self::build(device, width, height, network, residual, shader!("display"))
    }

    pub fn latest(device: &ID3D11Device, width: u32, height: u32, fps: u32) -> Result<Self> {
        let create = |tensor| -> Result<Self> {
            let mut net =
                Self::recurrent(device, width, height, RecurrentMode::Latest { fps, tensor })?;
            net.prepare()?;
            Ok(net)
        };
        if (width, height) == (1920, 1080) {
            match create(true) {
                Ok(model) => return Ok(model),
                Err(err) => log::debug!("Using D3D11 for the embedded models: {err:#}"),
            }
        }
        create(false)
    }

    pub fn recurrent(
        device: &ID3D11Device,
        width: u32,
        height: u32,
        mode: RecurrentMode,
    ) -> Result<Self> {
        let scale = mode.scale();
        let network = Network::Recurrent(Box::new(Recurrent::new(device, width, height, mode)?));
        let allocate =
            |format| Texture::new(device, width * scale, height * scale, format, 1, true);
        if matches!(mode, RecurrentMode::Latest { .. }) {
            let rgb = allocate(DXGI_FORMAT_R8G8B8A8_UNORM)?;
            return Self::build(device, width, height, network, rgb, shader!("local-rgb"));
        }
        #[cfg(feature = "local-upscale")]
        if matches!(mode, RecurrentMode::Local { .. }) {
            let rgb = allocate(DXGI_FORMAT_R8G8B8A8_UNORM)?;
            return Self::build(device, width, height, network, rgb, shader!("local-rgb"));
        }
        let residual = allocate(DXGI_FORMAT_R10G10B10A2_UNORM)
            .or_else(|_| allocate(DXGI_FORMAT_R16G16B16A16_FLOAT))?;
        Self::build(device, width, height, network, residual, shader!("packed"))
    }

    fn build(
        device: &ID3D11Device,
        width: u32,
        height: u32,
        network: Network,
        residual: Texture,
        pixel: &[u8],
    ) -> Result<Self> {
        let context = unsafe { device.GetImmediateContext()? };
        let input = Texture::new(device, width, height, DXGI_FORMAT_B8G8R8A8_UNORM, 1, false)?;
        let desc = D3D11_SAMPLER_DESC {
            Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR,
            AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
            AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
            AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
            ComparisonFunc: D3D11_COMPARISON_NEVER,
            MaxAnisotropy: 1,
            ..Default::default()
        };
        // The context retains all state that is constant for this session.
        unsafe {
            let (mut vs, mut ps, mut sampler) = (None, None, None);
            device.CreateVertexShader(shader!("fullscreen"), None, Some(&mut vs))?;
            device.CreatePixelShader(pixel, None, Some(&mut ps))?;
            device.CreateSamplerState(&desc, Some(&mut sampler))?;
            context.IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
            context.VSSetShader(vs.as_ref(), None);
            context.PSSetShader(ps.as_ref(), None);
            context.PSSetSamplers(0, Some(&[sampler]));
            if matches!(network, Network::Recurrent(_)) {
                let mut state = None;
                device.CreateRasterizerState(
                    &D3D11_RASTERIZER_DESC {
                        FillMode: D3D11_FILL_SOLID,
                        CullMode: D3D11_CULL_NONE,
                        DepthClipEnable: true.into(),
                        ScissorEnable: true.into(),
                        ..Default::default()
                    },
                    Some(&mut state),
                )?;
                context.RSSetState(state.as_ref());
            } else {
                context.RSSetState(None);
            }
        }
        Ok(Self {
            context,
            input,
            residual,
            network,
        })
    }

    pub fn prepare(&mut self) -> Result<()> {
        if let Network::Recurrent(net) = &mut self.network {
            net.prepare(&self.context, &self.input, &self.residual)?;
        }
        Ok(())
    }

    pub fn accept(&mut self, frame: &ID3D11Texture2D, crop: &D3D11_BOX) -> Result<bool> {
        let ctx = &self.context;
        let fixed = match &mut self.network {
            Network::Fixed(fixed) => fixed,
            Network::Recurrent(net) => {
                return net.accept(ctx, frame, crop, &mut self.input, &self.residual)
            }
        };
        unsafe {
            ctx.CopySubresourceRegion(&self.input.data, 0, 0, 0, 0, frame, 0, Some(crop));
            let mut src = &self.input;
            for (i, layer) in fixed.layers.iter().enumerate() {
                let dst = if i + 1 == fixed.layers.len() {
                    &self.residual
                } else {
                    &fixed.hidden[i % 2]
                };
                ctx.CSSetShader(&layer.shader, None);
                ctx.CSSetConstantBuffers(0, Some(std::slice::from_ref(&layer.constants)));
                ctx.CSSetShaderResources(0, Some(std::slice::from_ref(&src.srv)));
                ctx.CSSetUnorderedAccessViews(0, 1, Some(&dst.uav), None);
                ctx.Dispatch(fixed.groups.0, fixed.groups.1, 1);
                ctx.CSSetUnorderedAccessViews(0, 1, Some(&None), None);
                src = dst;
            }
            ctx.CSSetShaderResources(0, Some(&[None]));
        }
        Ok(true)
    }

    pub fn submitted(&mut self, ms: f32) {
        if let Network::Recurrent(net) = &mut self.network {
            net.submitted(ms);
        }
    }

    #[cfg(test)]
    pub fn force(&mut self, level: usize) {
        if let Network::Recurrent(net) = &mut self.network {
            net.force(level);
        }
    }

    #[cfg(test)]
    pub fn uses_cuda(&self) -> bool {
        matches!(&self.network, Network::Recurrent(net) if net.uses_cuda())
    }

    #[cfg(test)]
    pub fn level(&self) -> usize {
        match &self.network {
            Network::Recurrent(net) => net.level(),
            _ => 0,
        }
    }

    #[cfg(test)]
    pub fn full_update(&self) -> bool {
        match &self.network {
            Network::Fixed(_) => true,
            Network::Recurrent(net) => net.full_update(),
        }
    }

    pub fn draw(
        &mut self,
        output: &Option<ID3D11RenderTargetView>,
        layout: &super::Layout,
    ) -> Option<RECT> {
        let damage = match &mut self.network {
            Network::Recurrent(net) => net.take_damage().and_then(|r| layout.damage(r)),
            Network::Fixed(_) => None,
        };
        self.compose(output, layout, damage);
        damage
    }

    fn compose(
        &self,
        output: &Option<ID3D11RenderTargetView>,
        layout: &super::Layout,
        damage: Option<RECT>,
    ) {
        let ctx = &self.context;
        let viewport = layout.viewport();
        let screen = layout.screen;
        unsafe {
            ctx.OMSetRenderTargets(Some(std::slice::from_ref(output)), None);
            ctx.RSSetScissorRects(Some(&[damage.unwrap_or(layout.content)]));
            if damage.is_none()
                && (viewport.Width != (screen.right - screen.left) as f32
                    || viewport.Height != (screen.bottom - screen.top) as f32)
            {
                ctx.ClearRenderTargetView(output.as_ref(), &[0.0, 0.0, 0.0, 1.0]);
            }
            ctx.RSSetViewports(Some(&[viewport]));
            ctx.PSSetShaderResources(
                0,
                Some(&[self.input.srv.clone(), self.residual.srv.clone()]),
            );
            ctx.Draw(3, 0);
            ctx.PSSetShaderResources(0, Some(&[None, None]));
        }
    }
}

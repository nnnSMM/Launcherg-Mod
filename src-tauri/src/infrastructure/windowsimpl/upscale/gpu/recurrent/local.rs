//! All local 2x models use the same D3D11 input, RGBA8 output and final draw.
use super::*;

struct Routing {
    classify: ID3D11ComputeShader,
    compact: ID3D11ComputeShader,
    active: Texture,
    slots: Texture,
}

struct Prepared {
    layers: Vec<ID3D11ComputeShader>,
    routing: Option<Routing>,
    size: Option<ID3D11Buffer>,
    samplers: [Option<ID3D11SamplerState>; 2],
    reads: Vec<Option<ID3D11ShaderResourceView>>,
    writes: Vec<Option<ID3D11UnorderedAccessView>>,
}

const WIDTH: u32 = 1920;
const HEIGHT: u32 = 1080;
const GROUPS: (u32, u32) = (WIDTH.div_ceil(8), HEIGHT.div_ceil(8));
const TILES: (u32, u32) = (WIDTH.div_ceil(32), HEIGHT.div_ceil(16));

#[path = "tensor.rs"]
mod tensor;

pub(super) struct Model(Backend);
enum Backend {
    D3d(Prepared),
    Tensor(Box<tensor::Tensor>),
}

impl Model {
    pub(super) fn buffer_bytes(baseline: bool) -> u64 {
        let pixels = u64::from(WIDTH * HEIGHT);
        let features = 16 * 8 * pixels;
        if baseline {
            features
        } else {
            // Upper bound for either backend before opening the private folder.
            let sparse = features + 4 * (pixels + u64::from(TILES.0 * TILES.1 * 32 * 16));
            sparse.max(tensor::buffer_bytes())
        }
    }

    pub(super) fn new(device: &ID3D11Device, w: u32, h: u32, baseline: bool) -> Result<Self> {
        ensure!(
            (w, h) == (WIDTH, HEIGHT),
            "local model requires a 1080p input"
        );
        let root = std::path::PathBuf::from(
            std::env::var_os("LAUNCHERG_LOCAL_SR").context("missing local shader directory")?,
        );
        ensure!(root.is_absolute(), "use an absolute path for local shaders");
        if let Some((name, depth)) = tensor_variant().filter(|_| !baseline) {
            let model = tensor::Tensor::new(device, &root.join(name), depth)?;
            Ok(Self(Backend::Tensor(Box::new(model))))
        } else {
            let folder = root.join(if baseline { "baseline" } else { "candidate" });
            Ok(Self(Backend::D3d(Prepared::new(
                device, w, h, baseline, &folder,
            )?)))
        }
    }

    pub(super) fn run(
        &mut self,
        ctx: &ID3D11DeviceContext,
        input: &Texture,
        output: &Texture,
    ) -> Result<()> {
        match &mut self.0 {
            Backend::D3d(p) => {
                p.run(ctx, input, output);
                Ok(())
            }
            Backend::Tensor(p) => p.run(input, output),
        }
    }
}

impl Prepared {
    fn new(
        device: &ID3D11Device,
        w: u32,
        h: u32,
        baseline: bool,
        folder: &std::path::Path,
    ) -> Result<Self> {
        let load = |i: usize| {
            let path = folder.join(format!("art{i}.cso"));
            let bytes = std::fs::read(&path).with_context(|| format!("read {}", path.display()))?;
            shader(device, &bytes)
        };
        let routing = if baseline {
            None
        } else {
            Some(Routing {
                classify: load(0)?,
                compact: load(14)?,
                active: Texture::new(device, w, h, DXGI_FORMAT_R32_UINT, 1, true)?,
                // Pad the last group. A valid pixel can be sorted into a slot
                // below the last row of the input image.
                slots: Texture::new(
                    device,
                    TILES.0 * 32,
                    TILES.1 * 16,
                    DXGI_FORMAT_R32_UINT,
                    1,
                    true,
                )?,
            })
        };
        let mut params = Vec::with_capacity(16);
        for v in [w, h, (1. / w as f32).to_bits(), (1. / h as f32).to_bits()] {
            params.extend_from_slice(&v.to_le_bytes());
        }
        let sampler = |filter| -> Result<_> {
            let desc = D3D11_SAMPLER_DESC {
                Filter: filter,
                AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
                AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
                AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
                ComparisonFunc: D3D11_COMPARISON_NEVER,
                MaxLOD: f32::MAX,
                ..Default::default()
            };
            let mut state = None;
            unsafe { device.CreateSamplerState(&desc, Some(&mut state))? };
            Ok(state)
        };
        let features = (0..16)
            .map(|_| Texture::new(device, w, h, DXGI_FORMAT_R16G16B16A16_FLOAT, 1, true))
            .collect::<Result<Vec<_>>>()?;
        let (reads, writes) = features.into_iter().map(|t| (t.srv, t.uav)).unzip();
        Ok(Self {
            layers: (1..=13).map(load).collect::<Result<_>>()?,
            routing,
            size: constants(device, &params)?,
            samplers: [
                sampler(D3D11_FILTER_MIN_MAG_MIP_POINT)?,
                sampler(D3D11_FILTER_MIN_MAG_MIP_LINEAR)?,
            ],
            reads,
            writes,
        })
    }

    fn run(&self, ctx: &ID3D11DeviceContext, input: &Texture, output: &Texture) {
        let empty: [Option<ID3D11UnorderedAccessView>; 8] = Default::default();
        let clear: [Option<ID3D11ShaderResourceView>; 11] = Default::default();
        // t8 holds the original RGB input. t9 and t10 remain read-only
        // throughout all 13 passes following classification and compaction.
        unsafe {
            ctx.CSSetConstantBuffers(0, Some(std::slice::from_ref(&self.size)));
            ctx.CSSetSamplers(0, Some(&self.samplers));
            ctx.CSSetShaderResources(8, Some(std::slice::from_ref(&input.srv)));
            if let Some(r) = &self.routing {
                for (shader, texture, slot, groups) in [
                    (&r.classify, &r.active, 9, GROUPS),
                    (&r.compact, &r.slots, 10, TILES),
                ] {
                    ctx.CSSetShader(shader, None);
                    ctx.CSSetUnorderedAccessViews(0, 1, Some(&texture.uav), None);
                    ctx.Dispatch(groups.0, groups.1, 1);
                    ctx.CSSetUnorderedAccessViews(0, 1, Some(empty.as_ptr()), None);
                    ctx.CSSetShaderResources(slot, Some(std::slice::from_ref(&texture.srv)));
                }
            }

            for (i, program) in self.layers.iter().enumerate() {
                let to = 8 * (i % 2);
                let from = 8 - to;
                ctx.CSSetShader(program, None);
                match i {
                    0 => ctx.CSSetShaderResources(0, Some(std::slice::from_ref(&input.srv))),
                    12 => {
                        ctx.CSSetShaderResources(0, Some(std::slice::from_ref(&input.srv)));
                        ctx.CSSetShaderResources(1, Some(&self.reads[from..from + 3]));
                    }
                    _ => ctx.CSSetShaderResources(0, Some(&self.reads[from..from + 8])),
                }
                let dst = match i {
                    11 => &self.writes[to..to + 3],
                    12 => std::slice::from_ref(&output.uav),
                    _ => &self.writes[to..to + 8],
                };
                let count = dst.len() as u32;
                ctx.CSSetUnorderedAccessViews(0, count, Some(dst.as_ptr()), None);
                if self.routing.is_some() && i <= 10 {
                    ctx.Dispatch(TILES.0 * 4, TILES.1 * 2, 1);
                } else {
                    ctx.Dispatch(GROUPS.0, GROUPS.1, 1);
                }
                ctx.CSSetUnorderedAccessViews(0, count, Some(empty.as_ptr()), None);
                ctx.CSSetShaderResources(0, Some(&clear[..8]));
            }
            ctx.CSSetShaderResources(8, Some(&clear[8..]));
        }
    }
}

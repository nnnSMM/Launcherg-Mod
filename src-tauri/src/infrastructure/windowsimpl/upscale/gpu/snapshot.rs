use super::*;
use crate::infrastructure::windowsimpl::screenshot::take;

pub(in super::super) struct Snapshot {
    context: ID3D11DeviceContext,
    staging: ID3D11Texture2D,
    width: u32,
    height: u32,
}

impl Snapshot {
    // The renderer enables ID3D11Multithread protection. Only the existing
    // serial capture worker waits for the staging copy or touches CPU pixels.
    pub(in super::super) fn pixels(self) -> Result<image::RgbaImage> {
        let bits = take::read_pixels(&self.context, &self.staging)?;
        image::RgbaImage::from_raw(self.width, self.height, bits)
            .context("invalid fullscreen screenshot dimensions")
    }
}

impl Pipeline {
    // A flip-model back buffer can be discarded or only partially updated.
    // Reuse the complete input and correction textures from the last Present.
    // No CNN dispatch, dirty-state consumption, screen capture or second Present.
    pub(in super::super) fn snapshot(&self, layout: &super::super::Layout) -> Result<Snapshot> {
        let r = layout.content;
        let width = (r.right - r.left) as u32;
        let height = (r.bottom - r.top) as u32;
        let size = RECT {
            right: width as i32,
            bottom: height as i32,
            ..Default::default()
        };
        let image = super::super::Layout {
            screen: size,
            content: size,
            client: layout.client,
        };
        let ctx = &self.context;
        unsafe {
            let device = ctx.GetDevice()?;
            let mut desc = D3D11_TEXTURE2D_DESC {
                Width: width,
                Height: height,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_R8G8B8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                ..Default::default()
            };
            let (mut output, mut view, mut staging) = (None, None, None);
            device.CreateTexture2D(&desc, None, Some(&mut output))?;
            let output = output.context("missing screenshot output")?;
            device.CreateRenderTargetView(&output, None, Some(&mut view))?;
            desc.BindFlags = 0;
            desc.Usage = D3D11_USAGE_STAGING;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            device.CreateTexture2D(&desc, None, Some(&mut staging))?;
            let staging = staging.context("missing screenshot copy")?;
            self.compose(&view, &image, None);
            ctx.OMSetRenderTargets(None, None);
            ctx.CopyResource(&staging, &output);
            ctx.Flush();
            Ok(Snapshot {
                context: ctx.clone(),
                staging,
                width,
                height,
            })
        }
    }
}

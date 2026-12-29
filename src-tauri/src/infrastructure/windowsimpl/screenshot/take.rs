use windows::core::{ComInterface, Error, IInspectable, Result, HSTRING};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem};
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapEncoder, BitmapPixelFormat};
use windows::Graphics::SizeInt32;
use windows::Storage::{CreationCollisionOption, FileAccessMode, StorageFolder};
use windows::Win32::Foundation::{E_POINTER, HWND};
use windows::Win32::Graphics::Direct3D11::{
    ID3D11DeviceContext, ID3D11Resource, ID3D11Texture2D, D3D11_CPU_ACCESS_READ,
    D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::System::WinRT::RoUninitialize;
use windows::Win32::System::WinRT::{
    Graphics::Capture::IGraphicsCaptureItemInterop, RoInitialize, RO_INIT_MULTITHREADED,
};

use super::capture;
use super::d3d;
use anyhow::Context as _;
use screenshots::Screen;
use std::sync::mpsc::channel;
use std::time::Duration;

const CAPTURE_FRAME_TIMEOUT: Duration = Duration::from_secs(10);

pub(in crate::infrastructure::windowsimpl) struct RoUninitializeGuard;

impl Drop for RoUninitializeGuard {
    fn drop(&mut self) {
        unsafe { RoUninitialize() }
    }
}

struct MappedResourceGuard {
    context: ID3D11DeviceContext,
    resource: ID3D11Resource,
}

impl Drop for MappedResourceGuard {
    fn drop(&mut self) {
        unsafe { self.context.Unmap(Some(&self.resource), 0) }
    }
}

fn mapped_buffer_lengths(
    width: u32,
    height: u32,
    row_pitch: u32,
) -> anyhow::Result<(usize, usize, usize)> {
    let row_bytes = (width as usize)
        .checked_mul(4)
        .context("captured frame row size overflow")?;
    if row_bytes == 0 || height == 0 {
        return Err(anyhow::anyhow!("captured frame has zero dimensions"));
    }
    if (row_pitch as usize) < row_bytes {
        return Err(anyhow::anyhow!(
            "captured frame row pitch is smaller than its pixel width"
        ));
    }

    let mapped_len = (row_pitch as usize)
        .checked_mul(height as usize)
        .context("captured frame mapped size overflow")?;
    let output_len = row_bytes
        .checked_mul(height as usize)
        .context("captured frame output size overflow")?;
    if mapped_len > isize::MAX as usize || output_len > isize::MAX as usize {
        return Err(anyhow::anyhow!(
            "captured frame buffer exceeds the supported slice size"
        ));
    }
    Ok((row_bytes, mapped_len, output_len))
}

pub(in crate::infrastructure::windowsimpl) fn initialize_winrt() -> Result<RoUninitializeGuard> {
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    Ok(RoUninitializeGuard)
}

pub(in crate::infrastructure::windowsimpl) fn create_capture_item_for_window(
    window_handle: HWND,
) -> Result<GraphicsCaptureItem> {
    let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
    unsafe { interop.CreateForWindow(window_handle) }
}

fn get_screenshot_data(hwnd: HWND) -> anyhow::Result<(SizeInt32, Vec<u8>)> {
    let item = create_capture_item_for_window(hwnd)?;

    let item_size = item.Size()?;

    let d3d_device = d3d::create_d3d_device()?;
    let d3d_context = unsafe { d3d_device.GetImmediateContext()? };
    let device = d3d::create_direct3d_device(&d3d_device)?;
    let frame_pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
        &device,
        DirectXPixelFormat::B8G8R8A8UIntNormalized,
        1,
        item_size,
    )?;
    let session = frame_pool.CreateCaptureSession(&item)?;

    let (sender, receiver) = channel();
    frame_pool.FrameArrived(
        &TypedEventHandler::<Direct3D11CaptureFramePool, IInspectable>::new({
            move |frame_pool, _| {
                let frame = match frame_pool.as_ref() {
                    Some(frame_pool) => frame_pool.TryGetNextFrame(),
                    None => Err(Error::new(
                        E_POINTER,
                        HSTRING::from("FrameArrived did not provide a frame pool"),
                    )),
                };
                // The receiver can already be gone when a final frame races with teardown.
                // In that case the capture result is no longer needed.
                let _ = sender.send(frame);
                Ok(())
            }
        }),
    )?;
    session.StartCapture()?;

    let texture = unsafe {
        let frame = receiver.recv_timeout(CAPTURE_FRAME_TIMEOUT)??;

        let source_texture: ID3D11Texture2D =
            d3d::get_d3d_interface_from_object(&frame.Surface()?)?;
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        source_texture.GetDesc(&mut desc);
        desc.BindFlags = 0;
        desc.MiscFlags = 0;
        desc.Usage = D3D11_USAGE_STAGING;
        desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        let copy_texture = {
            let mut texture = None;
            d3d_device.CreateTexture2D(&desc, None, Some(&mut texture))?;
            texture.context("cannot create texture")?
        };

        d3d_context.CopyResource(Some(&copy_texture.cast()?), Some(&source_texture.cast()?));

        session.Close()?;
        frame_pool.Close()?;

        copy_texture
    };

    let bits = read_pixels(&d3d_context, &texture)?;
    Ok((item_size, bits))
}

pub(in crate::infrastructure::windowsimpl) fn read_pixels(
    d3d_context: &ID3D11DeviceContext,
    texture: &ID3D11Texture2D,
) -> anyhow::Result<Vec<u8>> {
    let bits = unsafe {
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        texture.GetDesc(&mut desc as *mut _);

        let resource: ID3D11Resource = texture.cast()?;
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        d3d_context.Map(
            Some(&resource.clone()),
            0,
            D3D11_MAP_READ,
            0,
            Some(&mut mapped),
        )?;
        let _mapped_guard = MappedResourceGuard {
            context: d3d_context.clone(),
            resource: resource.clone(),
        };
        if mapped.pData.is_null() {
            return Err(anyhow::anyhow!(
                "captured frame mapping returned a null buffer"
            ));
        }
        let (row_bytes, mapped_len, output_len) =
            mapped_buffer_lengths(desc.Width, desc.Height, mapped.RowPitch)?;

        // Get a slice of bytes
        let slice: &[u8] = { std::slice::from_raw_parts(mapped.pData as *const _, mapped_len) };

        let mut bits = vec![0u8; output_len];
        for row in 0..desc.Height {
            let data_begin = row as usize * row_bytes;
            let data_end = data_begin + row_bytes;
            let slice_begin = row as usize * mapped.RowPitch as usize;
            let slice_end = slice_begin + row_bytes;
            bits[data_begin..data_end].copy_from_slice(&slice[slice_begin..slice_end]);
        }

        bits
    };

    Ok(bits)
}

fn save_bits_to_file(bits: Vec<u8>, item_size: SizeInt32, filepath: &str) -> anyhow::Result<()> {
    let filepath = std::path::Path::new(filepath);
    let folder_path = filepath.parent().context("cannot get folder path")?;
    let file_name = filepath.file_name().context("cannot get file name")?;
    let folder = StorageFolder::GetFolderFromPathAsync(&HSTRING::from(
        folder_path.to_str().context("cannot get folder str")?,
    ))?
    .get()?;
    let file = folder
        .CreateFileAsync(
            &HSTRING::from(file_name.to_str().context("cannot get file name str")?),
            CreationCollisionOption::ReplaceExisting,
        )?
        .get()?;

    {
        let stream = file.OpenAsync(FileAccessMode::ReadWrite)?.get()?;
        let encoder = BitmapEncoder::CreateAsync(BitmapEncoder::PngEncoderId()?, &stream)?.get()?;
        encoder.SetPixelData(
            BitmapPixelFormat::Bgra8,
            BitmapAlphaMode::Premultiplied,
            item_size.Width as u32,
            item_size.Height as u32,
            1.0,
            1.0,
            &bits,
        )?;

        encoder.FlushAsync()?.get()?;
    }

    Ok(())
}

pub fn take_screenshot_by_window(hwnd: HWND, filepath: &str) -> anyhow::Result<()> {
    let _winrt_guard = initialize_winrt()?;

    let (item_size, bits) = get_screenshot_data(hwnd)?;

    save_bits_to_file(bits, item_size, filepath)?;

    Ok(())
}

pub fn take_screenshot_by_top_window(filepath: &str) -> anyhow::Result<()> {
    let _winrt_guard = initialize_winrt()?;

    let hwnd = capture::find_top_window()?;
    let (item_size, bits) = get_screenshot_data(hwnd)?;

    save_bits_to_file(bits, item_size, filepath)?;

    Ok(())
}

pub fn take_fullscreen_screenshot() -> anyhow::Result<image::RgbaImage> {
    // The primary monitor contains the desktop origin. Skip querying other displays.
    let screen = Screen::from_point(0, 0)?;
    anyhow::ensure!(screen.display_info.is_primary, "No primary display found");
    screen.capture()
}

#[cfg(test)]
mod tests {
    use super::mapped_buffer_lengths;

    #[test]
    fn mapped_buffer_layout_accepts_driver_row_padding() {
        assert_eq!(mapped_buffer_lengths(3, 2, 16).unwrap(), (12, 32, 24));
    }

    #[test]
    fn mapped_buffer_layout_rejects_invalid_dimensions_and_pitch() {
        assert!(mapped_buffer_lengths(0, 2, 16).is_err());
        assert!(mapped_buffer_lengths(3, 0, 16).is_err());
        assert!(mapped_buffer_lengths(3, 2, 8).is_err());
        assert!(mapped_buffer_lengths(1, u32::MAX, u32::MAX).is_err());
    }
}

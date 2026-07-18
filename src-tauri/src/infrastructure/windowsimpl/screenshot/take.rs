use windows::core::{ComInterface, Error, IInspectable, Result, HSTRING};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem};
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapEncoder, BitmapPixelFormat};
use windows::Graphics::SizeInt32;
use windows::Storage::{CreationCollisionOption, FileAccessMode, StorageFolder};
use windows::Win32::Foundation::{E_POINTER, HWND};
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Resource, ID3D11Texture2D, D3D11_CPU_ACCESS_READ, D3D11_MAPPED_SUBRESOURCE,
    D3D11_MAP_READ, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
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

struct RoUninitializeGuard;

impl Drop for RoUninitializeGuard {
    fn drop(&mut self) {
        unsafe { RoUninitialize() }
    }
}

fn initialize_winrt() -> Result<RoUninitializeGuard> {
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    Ok(RoUninitializeGuard)
}

fn create_capture_item_for_window(window_handle: HWND) -> Result<GraphicsCaptureItem> {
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

        // Get a slice of bytes
        let slice: &[u8] = {
            std::slice::from_raw_parts(
                mapped.pData as *const _,
                (desc.Height * mapped.RowPitch) as usize,
            )
        };

        let bytes_per_pixel = 4;
        let mut bits = vec![0u8; (desc.Width * desc.Height * bytes_per_pixel) as usize];
        for row in 0..desc.Height {
            let data_begin = (row * (desc.Width * bytes_per_pixel)) as usize;
            let data_end = ((row + 1) * (desc.Width * bytes_per_pixel)) as usize;
            let slice_begin = (row * mapped.RowPitch) as usize;
            let slice_end = slice_begin + (desc.Width * bytes_per_pixel) as usize;
            bits[data_begin..data_end].copy_from_slice(&slice[slice_begin..slice_end]);
        }

        d3d_context.Unmap(Some(&resource), 0);

        bits
    };

    Ok((item_size, bits))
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

pub fn take_screenshot_by_process_id(process_id: u32, filepath: &str) -> anyhow::Result<()> {
    let _winrt_guard = initialize_winrt()?;

    let hwnd = capture::find_capture_hwnd(process_id)?;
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

pub fn take_fullscreen_screenshot(filepath: &str) -> anyhow::Result<()> {
    let screens = Screen::all()?;
    let screen = screens
        .iter()
        .find(|screen| screen.display_info.is_primary)
        .or_else(|| screens.first())
        .context("No display found")?;
    let image = screen.capture()?;
    image.save(filepath)?;

    Ok(())
}

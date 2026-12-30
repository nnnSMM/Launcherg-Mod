mod gpu;
pub(crate) mod live;
mod overlay;
mod pointer;
#[cfg(test)]
mod tests;

use super::screenshot::{d3d, take};
use anyhow::{ensure, Result};
use gpu::{Model, Pipeline};
use overlay::{Layout, Overlay};
pub(crate) use pointer::release_pointer;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    time::{Duration, Instant},
};
use windows::{
    core::{ComInterface, IInspectable},
    Foundation::TypedEventHandler,
    Graphics::{
        Capture::{Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureSession},
        DirectX::DirectXPixelFormat,
    },
    Win32::{
        Foundation::{HWND, LPARAM, WPARAM},
        Graphics::{
            Direct3D11::{ID3D11Device, ID3D11Multithread, ID3D11Texture2D},
            Dxgi::{Common::*, *},
        },
        System::Com::{CoDecrementMTAUsage, CoIncrementMTAUsage, CO_MTA_USAGE_COOKIE},
        UI::{
            HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
            WindowsAndMessaging::*,
        },
    },
};

const FAST: Model = Model {
    width: 8,
    depth: 2,
    weights: include_bytes!("fast.bin"),
};
const BALANCED: Model = Model {
    width: 16,
    depth: 3,
    weights: include_bytes!("balanced.bin"),
};
const QUALITY: Model = Model {
    width: 16,
    depth: 6,
    weights: include_bytes!("quality.bin"),
};

struct Capture {
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
}

struct PendingFrame {
    frame: Direct3D11CaptureFrame,

    arrival: Instant,
}

impl Drop for Capture {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}

// WinRT factories can outlive the last capture thread. Keep the MTA
// active across game sessions and release it when the shortcut state dies.
struct Apartment(CO_MTA_USAGE_COOKIE);

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe {
            let _ = CoDecrementMTAUsage(self.0);
        }
    }
}

// Load the driver only while a shortcut is registered
// for a running game. No capture item, game pixels or window before the key.
#[derive(Default)]
pub(crate) struct Warmup {
    slot: Mutex<Option<mpsc::Receiver<ID3D11Device>>>,
    apartment: std::sync::OnceLock<Option<Arc<Apartment>>>,
}

impl Warmup {
    // A foreground shortcut can run before any game has been tracked.
    // Keep the MTA alive across cold starts as well as prewarmed starts.
    fn apartment(&self) -> Option<Arc<Apartment>> {
        self.apartment
            .get_or_init(|| unsafe { CoIncrementMTAUsage().ok().map(|c| Arc::new(Apartment(c))) })
            .clone()
    }

    pub(crate) fn start(&self) {
        let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            return;
        }
        let apartment = self.apartment();
        let (tx, rx) = mpsc::channel();
        if std::thread::Builder::new().name("upscale-device".into()).spawn(move || {
            if apartment.is_some() {
                if let Ok(_guard)=take::initialize_winrt() {
                    let _ = GraphicsCaptureSession::IsSupported();
                    let _ = windows::core::factory::<
                        windows::Graphics::Capture::GraphicsCaptureItem,
                        windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop,
                    >();
                }
            }
            if let Ok(device)=d3d::create_d3d_device() {let _=tx.send(device);}
        }).is_ok() {*slot=Some(rx);}
    }

    pub(crate) fn cancel(&self) {
        self.slot.lock().unwrap_or_else(|e| e.into_inner()).take();
    }

    fn device(&self) -> Result<ID3D11Device> {
        let rx = self.slot.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(device) = rx.and_then(|r| r.recv().ok()) {
            if unsafe { device.GetDeviceRemovedReason() }.is_ok() {
                return Ok(device);
            }
        }
        Ok(d3d::create_d3d_device()?)
    }
}

// Launchers can create transient, off-screen or disabled windows before
// the actual game. Wait for stable client and monitor geometry.
pub(crate) fn launch_bounds(
    hwnd: isize,
) -> Option<(
    windows::Win32::Foundation::RECT,
    windows::Win32::Foundation::RECT,
)> {
    let game = HWND(hwnd);
    unsafe {
        if IsIconic(game).as_bool()
            || !windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled(game).as_bool()
            || GetWindowLongW(game, GWL_EXSTYLE) as u32
                & (WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW).0
                != 0
        {
            return None;
        }
    }
    let layout = Layout::measure(game).ok()?;
    // An explicit shortcut may scale any window. Never automatically
    // cover a game that already fills either axis of its monitor.
    let (c, s) = (layout.client, layout.screen);
    (c.right - c.left < s.right - s.left && c.bottom - c.top < s.bottom - s.top)
        .then_some((s, c))
}

pub(crate) fn responds(hwnd: isize) -> bool {
    unsafe {
        SendMessageTimeoutW(
            HWND(hwnd),
            WM_NULL,
            WPARAM(0),
            LPARAM(0),
            SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT,
            100,
            None,
        )
        .0 != 0
    }
}

// All immediate context operations and the overlay belong to this worker.
pub(crate) fn run(
    hwnd: isize,
    preset: &str,
    fps: u32,
    warmup: &Warmup,
    enabled: Arc<AtomicBool>,
    source_current: impl Fn() -> bool,
    on_limited_pointer: impl Fn(),
    on_display: impl Fn(),
) -> Result<u64> {
    #[cfg(test)]
    let activation = Instant::now();
    let game = HWND(hwnd);
    let active = || {
        enabled.load(Ordering::Acquire)
            && unsafe { GetForegroundWindow() == game }
            && source_current()
    };
    let _apartment = warmup.apartment();
    let _winrt = take::initialize_winrt()?;
    unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    ensure!(GraphicsCaptureSession::IsSupported()?);
    #[cfg(test)]
    let mark = |label: &str| {
        println!(
            "startup {label} {:.2}ms",
            activation.elapsed().as_secs_f64() * 1000.
        )
    };
    #[cfg(test)]
    mark("support");
    let layout = Layout::measure(game)?;
    let item = take::create_capture_item_for_window(game)?;
    let size = item.Size()?;
    let crop = layout.crop(game, size)?;
    let screen = layout.screen;
    #[cfg(test)]
    mark("item");
    let device = warmup.device()?;
    #[cfg(test)]
    mark("device");
    let dxgi: IDXGIDevice1 = device.cast()?;
    let adapter = unsafe { dxgi.GetAdapter()? };
    let mut desc = DXGI_ADAPTER_DESC1::default();
    unsafe { adapter.cast::<IDXGIAdapter1>()?.GetDesc1(&mut desc)? };
    ensure!(
        desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 == 0,
        "hardware D3D11 required"
    );
    let model = match preset {
        "fast" => FAST,
        "quality" => QUALITY,
        _ => BALANCED,
    };
    let (w, h) = (crop.right - crop.left, crop.bottom - crop.top);
    let mut pipeline = if preset == "guide8" {
        Pipeline::recurrent(&device, w, h, gpu::RecurrentMode::Guide8)?
    } else if preset == "loop" {
        let scale = if layout.viewport().Width >= w as f32 * 2.5 {
            3
        } else {
            2
        };
        let mode = gpu::RecurrentMode::Adaptive { scale, fps };
        #[cfg(feature = "local-upscale")]
        let mode = if scale == 2
            && (w, h) == (1920, 1080)
            && std::env::var_os("LAUNCHERG_LOCAL_SR").is_some()
        {
            gpu::RecurrentMode::Local { baseline: false }
        } else {
            mode
        };
        Pipeline::recurrent(&device, w, h, mode)?
    } else {
        Pipeline::new(&device, model, w, h)?
    };
    if !active() {
        return Ok(0);
    }
    #[cfg(test)]
    let preparation = {
        mark("pipeline");
        Instant::now()
    };
    pipeline.prepare()?;
    #[cfg(test)]
    let preparation = preparation.elapsed();
    let overlay = Overlay::new(screen)?;
    let swap_desc = DXGI_SWAP_CHAIN_DESC1 {
        Width: (screen.right - screen.left) as u32,
        Height: (screen.bottom - screen.top) as u32,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
        BufferCount: 2,
        SwapEffect: if matches!(preset, "loop" | "guide8") {
            DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL
        } else {
            DXGI_SWAP_EFFECT_FLIP_DISCARD
        },
        ..Default::default()
    };
    let mut rtv = None;
    let swap = unsafe {
        device
            .GetImmediateContext()?
            .cast::<ID3D11Multithread>()?
            .SetMultithreadProtected(true);
        dxgi.SetMaximumFrameLatency(1)?;
        let factory: IDXGIFactory2 = adapter.GetParent()?;
        let swap = factory.CreateSwapChainForHwnd(&device, overlay.0, &swap_desc, None, None)?;
        factory.MakeWindowAssociation(overlay.0, DXGI_MWA_NO_ALT_ENTER)?;
        let back: ID3D11Texture2D = swap.GetBuffer(0)?;
        device.CreateRenderTargetView(&back, None, Some(&mut rtv))?;
        swap
    };
    #[cfg(test)]
    mark("overlay+swap");
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
        &d3d::create_direct3d_device(&device)?,
        DirectXPixelFormat::B8G8R8A8UIntNormalized,
        3,
        size,
    )?;
    let capture = Capture {
        session: pool.CreateCaptureSession(&item)?,
        pool,
    };
    capture.session.SetIsCursorCaptureEnabled(false)?;
    // One pending frame, one wakeup. Superseded frames go straight back to WGC.
    let latest = Arc::new(Mutex::new(None));
    let pending = latest.clone();
    #[cfg(test)]
    let dropped = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    #[cfg(test)]
    let replaced = dropped.clone();
    let wakeup = overlay.0;
    capture.pool.FrameArrived(
        &TypedEventHandler::<Direct3D11CaptureFramePool, IInspectable>::new(move |pool, _| {
            if let Some(pool) = pool {
                let arrival = Instant::now();
                let old = pending.lock().unwrap_or_else(|e| e.into_inner()).replace(
                    pool.TryGetNextFrame()
                        .map(|frame| PendingFrame { frame, arrival }),
                );
                match old {
                    Some(Ok(old)) => {
                        #[cfg(test)]
                        replaced.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let _ = old.frame.Close();
                    }
                    None => unsafe {
                        let _ = PostMessageW(wakeup, WM_NULL, WPARAM(0), LPARAM(0));
                    },
                    _ => {}
                }
            }
            Ok(())
        }),
    )?;
    if !active() {
        return Ok(0);
    }
    #[cfg(test)]
    mark("pool+session");
    capture.session.StartCapture()?;
    #[cfg(test)]
    mark("started");
    let started = Instant::now();
    let mut presented = 0;
    let mut checked = started;
    let (display, requests) = live::Display::new(game, overlay.0, &layout, enabled.clone());
    let mut _published = None;
    let mut pointer: Option<pointer::Pointer> = None;
    #[cfg(test)]
    let mut timing = tests::Timing::new(started);
    while enabled.load(Ordering::Acquire) && !unsafe { IsIconic(game).as_bool() } {
        match display.focus() {
            live::Focus::Switching => {
                std::thread::sleep(Duration::from_millis(1));
                continue;
            }
            live::Focus::Lost => break,
            _ if !source_current() => break,
            _ => {}
        }
        if checked.elapsed() >= Duration::from_millis(100) {
            if Layout::measure(game).ok().as_ref() != Some(&layout) {
                break;
            }
            checked = Instant::now();
        }
        if !overlay.pump() {
            break;
        }
        if pointer.as_ref().is_some_and(pointer::Pointer::finished) {
            break;
        }
        // Service the request even when WGC is idle, before accepting a new frame.
        display.service(&requests, &pipeline);
        let frame = latest.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(frame) = frame {
            let pending = frame?;
            let arrival = pending.arrival;
            #[cfg(test)]
            let queued = arrival.elapsed();
            let frame = pending.frame;
            let changed;
            if frame.ContentSize()? != size {
                break;
            }
            {
                let texture: ID3D11Texture2D =
                    d3d::get_d3d_interface_from_object(&frame.Surface()?)?;
                changed = pipeline.accept(&texture, &crop)?;
            }
            frame.Close()?;
            if !changed {
                #[cfg(test)]
                {
                    timing.unchanged += 1;
                }
                continue;
            }
            // One in-flight frame, one replaceable pending frame. Finish
            // the accepted one even during a burst so display cannot starve.
            #[cfg(test)]
            let accepted = {
                timing.accepted += 1;
                arrival.elapsed()
            };
            let damage = pipeline.draw(&rtv, &layout);
            #[cfg(test)]
            let drawn = arrival.elapsed();
            unsafe {
                if presented == 0 {
                    if !active() || GetForegroundWindow() != game {
                        break;
                    }
                    let mut input = pointer::Pointer::start(
                        overlay.0,
                        game,
                        &layout,
                        &active,
                        &on_limited_pointer,
                    )?;
                    let _ = ShowWindow(overlay.0, SW_SHOWNOACTIVATE);
                    input.follow(display.clone())?;
                    pointer = Some(input);
                }
                if let Some(mut dirty) = damage {
                    swap.Present1(
                        0,
                        0,
                        &DXGI_PRESENT_PARAMETERS {
                            DirtyRectsCount: 1,
                            pDirtyRects: &mut dirty,
                            ..Default::default()
                        },
                    )
                    .ok()?;
                } else {
                    swap.Present(0, 0).ok()?;
                }
                pipeline.submitted(arrival.elapsed().as_secs_f32() * 1000.);
                #[cfg(test)]
                {
                    timing.record(arrival, queued, accepted, drawn, pipeline.level());
                    // The measurement helper can wait for the compositor.
                    let elapsed = activation.elapsed();
                    timing.present(started)?;
                    if presented == 0 {
                        println!(
                            "Activation to first Present: {:.3}ms (including {:.3}ms shader preparation)",
                            elapsed.as_secs_f64() * 1e3,
                            preparation.as_secs_f64() * 1e3,
                        );
                    }
                }
                if presented == 0 {
                    _published = Some(display.publish());
                    on_display();
                }
                presented += 1;
            }
        } else {
            ensure!(
                presented > 0 || started.elapsed() < Duration::from_secs(4),
                "no capture frame"
            );
            unsafe {
                // The cursor has its own clock. This wait only services capture and cancellation.
                MsgWaitForMultipleObjectsEx(None, 8, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
            }
        }
    }
    #[cfg(test)]
    timing.report(
        fps,
        dropped.load(std::sync::atomic::Ordering::Relaxed),
        presented,
    );
    Ok(presented)
}

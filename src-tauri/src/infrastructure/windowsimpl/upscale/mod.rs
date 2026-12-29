mod gpu;
mod overlay;
#[cfg(test)]
mod tests;

use super::screenshot::{d3d, take};
use anyhow::{ensure, Result};
use gpu::{Model, Pipeline};
use overlay::{Layout, Overlay};
use std::{
    sync::{Arc, Mutex},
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
        Foundation::{CloseHandle, HANDLE, HWND, LPARAM, WPARAM},
        Graphics::{
            Direct3D11::{ID3D11Multithread, ID3D11Texture2D},
            Dxgi::{Common::*, *},
        },
        System::Threading::{
            CreateWaitableTimerExW, SetWaitableTimer, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,
            SYNCHRONIZATION_SYNCHRONIZE, TIMER_MODIFY_STATE,
        },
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

// Wake for input or the next refinement, whichever comes first. A coarse
// system tick can otherwise turn a 4 ms refinement interval into 16 ms.
struct FrameWait(Option<HANDLE>);

impl FrameWait {
    fn new() -> Self {
        Self(unsafe {
            CreateWaitableTimerExW(
                None,
                None,
                CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,
                (SYNCHRONIZATION_SYNCHRONIZE | TIMER_MODIFY_STATE).0,
            )
            .ok()
        })
    }

    fn wait(&self, delay_ms: u32) {
        if delay_ms == 0 {
            return;
        }
        unsafe {
            if let Some(timer) = self.0.filter(|_| delay_ms < 30) {
                let due = -10_000 * i64::from(delay_ms);
                if SetWaitableTimer(timer, &due, 0, None, None, false).is_ok() {
                    MsgWaitForMultipleObjectsEx(
                        Some(&[timer]),
                        30,
                        QS_ALLINPUT,
                        MWMO_INPUTAVAILABLE,
                    );
                    return;
                }
            }
            MsgWaitForMultipleObjectsEx(None, delay_ms, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
        }
    }
}

impl Drop for FrameWait {
    fn drop(&mut self) {
        if let Some(timer) = self.0 {
            unsafe {
                let _ = CloseHandle(timer);
            }
        }
    }
}

struct Capture {
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
}

struct PendingFrame {
    frame: Direct3D11CaptureFrame,
    #[cfg(test)]
    arrival: Instant,
}

impl Drop for Capture {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}

// All D3D state and the native overlay belong to this dedicated thread.
pub(crate) fn run(hwnd: isize, preset: &str, active: impl Fn() -> bool) -> Result<u64> {
    #[cfg(test)]
    let activation = Instant::now();
    let game = HWND(hwnd);
    let _winrt = take::initialize_winrt()?;
    unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    ensure!(GraphicsCaptureSession::IsSupported()?);
    let layout = Layout::measure(game)?;
    let item = take::create_capture_item_for_window(game)?;
    let size = item.Size()?;
    let crop = layout.crop(game, size)?;
    let screen = layout.screen;
    let device = d3d::create_d3d_device()?;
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
    let mut pipeline = if preset == "loop" {
        let scale = if layout.viewport().Width >= w as f32 * 2.5 {
            3
        } else {
            2
        };
        Pipeline::recurrent(&device, w, h, scale)?
    } else {
        Pipeline::new(&device, model, w, h)?
    };
    if !active() {
        return Ok(0);
    }
    #[cfg(test)]
    let preparation = Instant::now();
    pipeline.prepare()?;
    #[cfg(test)]
    let preparation = preparation.elapsed();
    let mut overlay = Overlay::new(screen)?;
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
        SwapEffect: if preset == "loop" {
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
    let wakeup = overlay.0;
    capture.pool.FrameArrived(
        &TypedEventHandler::<Direct3D11CaptureFramePool, IInspectable>::new(move |pool, _| {
            if let Some(pool) = pool {
                #[cfg(test)]
                let arrival = Instant::now();
                let old = pending.lock().unwrap_or_else(|e| e.into_inner()).replace(
                    pool.TryGetNextFrame().map(|frame| PendingFrame {
                        frame,
                        #[cfg(test)]
                        arrival,
                    }),
                );
                match old {
                    Some(Ok(old)) => {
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
    capture.session.StartCapture()?;
    let started = Instant::now();
    let mut presented = 0;
    let mut redraw = false;
    let mut checked = started;
    let wait = FrameWait::new();
    #[cfg(test)]
    let mut timing = tests::Timing::new(started);
    while active() && unsafe { GetForegroundWindow() == game && !IsIconic(game).as_bool() } {
        if checked.elapsed() >= Duration::from_millis(100) {
            if Layout::measure(game).ok().as_ref() != Some(&layout) {
                break;
            }
            checked = Instant::now();
        }
        if !overlay.pump(game, &layout)? {
            break;
        }
        let frame = latest.lock().unwrap_or_else(|e| e.into_inner()).take();
        let mut changed = false;
        if let Some(frame) = frame {
            let pending = frame?;
            #[cfg(test)]
            {
                timing.arrival = pending.arrival;
            }
            let frame = pending.frame;
            if frame.ContentSize()? != size {
                break;
            }
            {
                let texture: ID3D11Texture2D =
                    d3d::get_d3d_interface_from_object(&frame.Surface()?)?;
                changed = pipeline.accept(&texture, &crop)?;
            }
            frame.Close()?;
        }
        if changed {
            redraw = true;
        } else if pipeline.delay_ms() == 0 {
            if latest.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
                continue;
            }
            redraw |= pipeline.refine()?;
        }
        if redraw {
            // New captures preempt idle work. Do not publish a late refinement
            // until the latest input has been examined and any edits applied.
            if !changed && latest.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
                continue;
            }
            let damage = pipeline.draw(&rtv, &layout);
            unsafe {
                if presented == 0 {
                    if !active() || GetForegroundWindow() != game {
                        break;
                    }
                    let _ = ShowWindow(overlay.0, SW_SHOWNOACTIVATE);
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
                #[cfg(test)]
                if changed {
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
                presented += 1;
            }
            redraw = false;
        } else {
            ensure!(
                presented > 0 || started.elapsed() < Duration::from_secs(4),
                "no capture frame"
            );
            wait.wait(pipeline.delay_ms());
        }
    }
    #[cfg(test)]
    timing.report();
    Ok(presented)
}

use super::*;
use crate::infrastructure::windowsimpl::screenshot::d3d;
use anyhow::{Context, Result};
use std::sync::atomic::{AtomicUsize, Ordering};
use windows::Win32::{
    Foundation::{LUID, POINT, RECT},
    Graphics::Direct3D11::*,
};

pub(super) struct Timing {
    arrival: Instant,
    pub unchanged: usize,
    pub accepted: usize,
    levels: [usize; gpu::LEVELS],
    stages: [Vec<f64>; 4],
    submitted: Vec<f64>,
    flushed: Vec<f64>,
}

impl Timing {
    pub fn new(arrival: Instant) -> Self {
        Self {
            arrival,
            unchanged: 0,
            accepted: 0,
            levels: [0; gpu::LEVELS],
            stages: Default::default(),
            submitted: Vec::new(),
            flushed: Vec::new(),
        }
    }

    pub fn record(
        &mut self,
        arrival: Instant,
        queue: Duration,
        accept: Duration,
        draw: Duration,
        level: usize,
    ) {
        self.arrival = arrival;
        self.levels[level] += 1;
        for (values, elapsed) in self.stages.iter_mut().zip([
            queue,
            accept - queue,
            draw - accept,
            arrival.elapsed() - draw,
        ]) {
            values.push(elapsed.as_secs_f64() * 1000.);
        }
    }

    pub fn present(&mut self, started: Instant) -> Result<()> {
        // Use the same monotonic clock at callback and presentation. WGC's
        // compositor timestamp can be later than the actual callback.
        if started.elapsed() < Duration::from_millis(1550) {
            self.submitted
                .push(self.arrival.elapsed().as_secs_f64() * 1000.0);
        } else {
            // Only the second phase of this test blocks on the compositor.
            unsafe { windows::Win32::Graphics::Dwm::DwmFlush()? };
            self.flushed
                .push(self.arrival.elapsed().as_secs_f64() * 1000.0);
        }
        Ok(())
    }

    pub fn report(&mut self, fps: u32, replaced: usize, presented: u64) {
        let accepted = self.accepted;
        assert_eq!(presented as usize, accepted);
        println!(
            "fps={fps} accepted={accepted} levels={:?} identical={} replaced={replaced}",
            self.levels, self.unchanged
        );
        for (name, times) in ["queue", "capture+accept", "draw", "Present"]
            .into_iter()
            .zip(&mut self.stages)
        {
            times.sort_by(f64::total_cmp);
            let n = times.len();
            if n > 0 {
                println!(
                    "CPU {name}: p50={:.3} p95={:.3} ms",
                    times[(n - 1) / 2],
                    times[(95 * n - 1) / 100]
                );
            }
        }
        for (name, times) in [
            ("Present", &mut self.submitted),
            ("DwmFlush", &mut self.flushed),
        ] {
            times.sort_by(f64::total_cmp);
            let n = times.len();
            if n > 0 {
                println!(
                    "WGC callback to {name}: n={n} p50={:.3}ms p95={:.3}ms late={}",
                    times[(n - 1) / 2],
                    times[(n * 95 - 1) / 100],
                    times.iter().filter(|&&v| v > 1000. / fps as f64).count()
                );
            }
        }
    }
}

#[tokio::test]
#[ignore = "creates a transparent, non-activating Win32 popup offscreen"]
async fn owned_game_accepts_fullscreen_memo_and_screenshot_shortcuts() -> Result<()> {
    use crate::{
        interface::logic,
        usecase::{pause_manager::PauseManager, process::CaptureTarget},
    };
    use windows::{core::w, Win32::Foundation::COLORREF};

    struct TestWindow(HWND);
    impl Drop for TestWindow {
        fn drop(&mut self) {
            let _ = unsafe { DestroyWindow(self.0) };
        }
    }
    let popup = |owner: HWND| -> Result<TestWindow> {
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_NOACTIVATE,
                w!("STATIC"),
                None,
                WS_POPUP,
                -30000,
                -30000,
                800,
                450,
                owner,
                None,
                None,
                None,
            )
        };
        ensure!(hwnd != HWND::default());
        Ok(TestWindow(hwnd))
    };
    let owner = popup(HWND::default())?;
    let game = popup(owner.0)?;
    unsafe {
        SetLayeredWindowAttributes(game.0, COLORREF(0), 0, LWA_ALPHA)?;
        let _ = ShowWindow(game.0, SW_SHOWNOACTIVATE);
        assert_eq!(GetWindow(game.0, GW_OWNER), owner.0);
    }
    assert!(logic::control_game_at(game.0, None).is_none());
    let layout = Layout::fit(
        RECT {
            right: 1920,
            bottom: 1080,
            ..Default::default()
        },
        RECT {
            right: 800,
            bottom: 450,
            ..Default::default()
        },
    )?;
    let (display, _requests) = live::Display::new(
        game.0,
        HWND::default(),
        &layout,
        Arc::new(AtomicBool::new(true)),
    );
    let _published = display.publish();
    let (hwnd, process) = logic::control_game_at(game.0, Some(&display))
        .context("fullscreen game was filtered out")?;
    assert_eq!(HWND(hwnd), game.0);
    assert!(logic::control_game_at(owner.0, Some(&display)).is_none());

    let manager = PauseManager::new();
    let tracking = manager.begin_tracking(1).unwrap().0;
    assert!(manager.set_process_if_owner(tracking, process));
    let target = CaptureTarget::for_shortcut(&manager.screenshot_sessions(), hwnd, process)
        .await
        .context("no matching memo or screenshot target")?;
    assert_eq!(target.session.game_id, 1);
    Ok(())
}

#[test]
fn fit_and_mouse_coordinates_agree_on_a_secondary_monitor() {
    let screen = RECT {
        left: -1920,
        top: -100,
        right: 0,
        bottom: 980,
    };
    let client = RECT {
        left: -1320,
        top: 30,
        right: -520,
        bottom: 630,
    };
    let layout = Layout::fit(screen, client).unwrap();
    assert_eq!(
        layout.content,
        RECT {
            left: 240,
            top: 0,
            right: 1680,
            bottom: 1080
        }
    );
    assert_eq!(layout.map(POINT { x: -1681, y: -100 }, false), None);
    assert_eq!(
        layout.map(POINT { x: -1680, y: -100 }, false),
        Some(POINT { x: -1320, y: 30 })
    );
    assert_eq!(
        layout.map(POINT { x: -241, y: 979 }, false),
        Some(POINT { x: -521, y: 629 })
    );
    // Fractional 1.8x scaling: symmetric clicks near either edge.
    assert_eq!(
        layout.map(POINT { x: -1679, y: -99 }, false),
        Some(POINT { x: -1319, y: 31 })
    );
    assert_eq!(
        layout.map(POINT { x: -242, y: 978 }, false),
        Some(POINT { x: -522, y: 628 })
    );
    assert_eq!(layout.map(POINT { x: -240, y: 979 }, false), None);
    assert_eq!(
        layout.map(POINT { x: -240, y: 979 }, true),
        Some(POINT { x: -521, y: 629 })
    );
    let full = Layout::fit(screen, screen).unwrap();
    assert_eq!(full.content.right, 1920);
    assert_eq!(full.content.bottom, 1080);
    let wide = Layout::fit(
        screen,
        RECT {
            right: 1920,
            bottom: 1020,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!((wide.content.top, wide.content.bottom), (30, 1050));
    assert!(Layout::fit(RECT::default(), client).is_err());
    assert!(Layout::fit(screen, RECT::default()).is_err());
    assert_eq!(layout.damage([0, 0, 800, 600]), None);
    assert_eq!(
        layout.damage([1, 2, 18, 21]),
        Some(RECT {
            left: 240,
            top: 1,
            right: 275,
            bottom: 40,
        })
    );
    assert_eq!(
        layout.damage([799, 599, 800, 600]),
        Some(RECT {
            left: 1676,
            top: 1076,
            right: 1680,
            bottom: 1080,
        })
    );
}

#[test]
#[ignore = "requires a Windows graphics session and hardware D3D11"]
fn restart_capture_worker() -> Result<()> {
    let warmup = Arc::new(Warmup::default());
    for prewarm in [false, false, true] {
        if prewarm {
            warmup.start();
        }
        let worker = warmup.clone();
        std::thread::spawn(move || -> Result<()> {
            let _apartment = worker.apartment().expect("MTA lease");
            let _guard = take::initialize_winrt()?;
            let _device = worker.device()?;
            ensure!(GraphicsCaptureSession::IsSupported()?);
            Ok(())
        })
        .join()
        .unwrap()?;
        warmup.cancel();
    }
    Ok(())
}

#[test]
#[ignore = "briefly displays an animated test window and a full-screen overlay on the interactive desktop"]
fn capture_to_present() -> Result<()> {
    use windows::{
        core::w,
        Win32::{Foundation::COLORREF, Graphics::Gdi::*},
    };
    unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let fps = std::env::var("LAUNCHERG_UPSCALE_FPS")
            .ok()
            .and_then(|s| s.parse::<u32>().ok())
            .filter(|v| (24..=360).contains(v))
            .unwrap_or(60);
        let mut bounds = RECT {
            left: 0,
            top: 0,
            right: 1280,
            bottom: 720,
        };
        AdjustWindowRectEx(&mut bounds, WS_OVERLAPPEDWINDOW, false, WS_EX_TOOLWINDOW)?;
        let game = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            w!("STATIC"),
            w!("Launcherg D3D11 test"),
            WS_OVERLAPPEDWINDOW,
            120,
            120,
            bounds.right - bounds.left,
            bounds.bottom - bounds.top,
            None,
            None,
            None,
            None,
        );
        ensure!(game != HWND::default());
        let _ = ShowWindow(game, SW_SHOW);
        let _ = SetForegroundWindow(game);
        let check = || -> Result<()> {
            ensure!(
                GetForegroundWindow() == game,
                "test window could not take focus"
            );
            let layout = Layout::measure(game)?;
            let dc = GetDC(game);
            println!("nominal refresh {} Hz", GetDeviceCaps(dc, VREFRESH));
            ReleaseDC(game, dc);
            let r = layout.screen;
            let client = layout.client;
            let mut previous_clip = RECT::default();
            GetClipCursor(&mut previous_clip)?;
            let paint = |elapsed: Duration| {
                let dc = GetDC(game);
                let ms = elapsed.as_millis().min(2800);
                let x = (ms % 1100) as i32;
                let area = RECT {
                    left: 0,
                    top: 0,
                    right: 1280,
                    bottom: 720,
                };
                // Alternate local movement and full-screen fades, then hold still.
                let tone = if ms % 1400 < 700 {
                    0x332b29
                } else {
                    (ms % 192) as u32 * 0x10101
                };
                SetDCBrushColor(dc, COLORREF(tone));
                let brush = HBRUSH(GetStockObject(DC_BRUSH).0);
                FillRect(dc, &area, brush);
                SetDCBrushColor(dc, COLORREF(0xc0cbd0));
                FillRect(
                    dc,
                    &RECT {
                        left: x,
                        top: 100,
                        right: x + 72,
                        bottom: 280,
                    },
                    brush,
                );
                ReleaseDC(game, dc);
            };
            // Use an independent source clock. The capture worker must not
            // control how often the simulated game gets to redraw.
            let produce = |start: Instant, count: usize| {
                let mut ticks = Vec::new();
                for i in 0..count {
                    let target = Duration::from_secs_f64(i as f64 / 60.);
                    std::thread::sleep(target.saturating_sub(start.elapsed()));
                    let tick = Instant::now();
                    paint(start.elapsed());
                    ticks.push(tick.elapsed().as_secs_f64() * 1e3);
                }
                ticks.sort_by(f64::total_cmp);
                println!(
                    "source draws={count} fps={:.1} paint p95={:.3}ms",
                    (count - 1) as f64 / start.elapsed().as_secs_f64(),
                    ticks[(95 * count - 1) / 100]
                );
            };
            let warmup = Warmup::default();
            warmup.start();
            produce(Instant::now(), 36);
            let start = Instant::now();
            let preset =
                std::env::var("LAUNCHERG_UPSCALE_PRESET").unwrap_or_else(|_| "loop".into());
            ensure!(matches!(preset.as_str(), "loop" | "guide8"));
            println!("preset={preset}");
            let presented = std::thread::scope(|scope| {
                scope.spawn(|| produce(start, 198));
                run(
                    game.0,
                    &preset,
                    fps,
                    &warmup,
                    Arc::new(AtomicBool::new(true)),
                    || start.elapsed() < Duration::from_millis(3300),
                    || println!("Only part of the source accepts pointer input"),
                    || {},
                )
            })?;
            println!("Captured and presented {presented} frames of {client:?} on {r:?}");
            ensure!(presented >= 5 && GetForegroundWindow() == game);
            let mut restored = RECT::default();
            GetClipCursor(&mut restored)?;
            ensure!(restored == previous_clip, "mouse confinement did not reset");
            ensure!(FindWindowW(w!("Launcherg.GameUpscale"), None) == HWND::default());
            Ok(())
        };
        let result = check();
        DestroyWindow(game)?;
        result
    }
}

#[test]
fn models_preserve_flat_colors_and_fit_constant_buffers() {
    for model in [FAST, BALANCED, QUALITY] {
        let n = model.width;
        let values: Vec<_> = model
            .weights
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        assert_eq!(values.len(), 9 * (n + (model.depth - 1) * n * n + n * 4));
        assert!(values.iter().all(|w| w.is_finite()));
        assert!(9 * n * n * 4 <= 65536);
        for c in 0..n {
            assert!((0..9).map(|i| values[i * n + c]).sum::<f32>().abs() < 1e-5);
        }
    }
}

#[test]
#[ignore = "runs the real D3D11 shaders and synchronizes after every frame"]
fn gpu_benchmark() -> Result<()> {
    measure_gpu(None)
}

fn texture(
    device: &ID3D11Device,
    width: u32,
    height: u32,
    bind: D3D11_BIND_FLAG,
    read: bool,
) -> Result<ID3D11Texture2D> {
    let mut desc = D3D11_TEXTURE2D_DESC {
        Width: width,
        Height: height,
        MipLevels: 1,
        ArraySize: 1,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        BindFlags: bind.0 as u32,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        ..Default::default()
    };
    if read {
        desc.Usage = D3D11_USAGE_STAGING;
        desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
    }
    let mut data = None;
    unsafe { device.CreateTexture2D(&desc, None, Some(&mut data))? };
    data.context("create texture")
}

#[test]
#[ignore = "needs Direct3D 11, synthetic offscreen textures only"]
fn screenshot_matches_complete_present_after_local_edits() -> Result<()> {
    let device = d3d::create_d3d_device()?;
    let ctx = unsafe { device.GetImmediateContext()? };
    unsafe {
        ctx.cast::<ID3D11Multithread>()?
            .SetMultithreadProtected(true);
    }
    let (w, h) = (960u32, 720u32);
    let source = texture(&device, w, h, D3D11_BIND_SHADER_RESOURCE, false)?;
    let dst = texture(&device, 3840, 2160, D3D11_BIND_RENDER_TARGET, false)?;
    let staging = texture(&device, 3840, 2160, D3D11_BIND_FLAG(0), true)?;
    let mut rtv = None;
    unsafe {
        device.CreateRenderTargetView(&dst, None, Some(&mut rtv))?;
    }
    let layout = Layout::fit(
        RECT {
            left: -3840,
            top: -50,
            right: 0,
            bottom: 2110,
        },
        RECT {
            right: w as i32,
            bottom: h as i32,
            ..Default::default()
        },
    )?;
    let crop = D3D11_BOX {
        right: w,
        bottom: h,
        back: 1,
        ..Default::default()
    };
    for kind in ["fixed", "latest", "legacy"] {
        let recurrent = kind != "fixed";
        let mut pipeline = if kind == "latest" {
            Pipeline::recurrent(
                &device,
                w,
                h,
                gpu::RecurrentMode::Latest {
                    fps: 60,
                    tensor: false,
                },
            )?
        } else if recurrent {
            let mut model = Pipeline::recurrent(
                &device,
                w,
                h,
                gpu::RecurrentMode::Legacy { scale: 3, fps: 60 },
            )?;
            model.force(1);
            model
        } else {
            Pipeline::new(&device, BALANCED, w, h)?
        };
        let mut pixels: Vec<u32> = (0..w * h)
            .map(|i| 0xff227744 ^ ((i % 101) * 0x010103))
            .collect();
        for edited in [false, true] {
            if edited {
                for y in 395..408 {
                    pixels[y * w as usize + 440..y * w as usize + 465].fill(0xffe85422);
                }
            }
            unsafe {
                ctx.UpdateSubresource(&source, 0, None, pixels.as_ptr().cast(), w * 4, 0);
            }
            assert!(pipeline.accept(&source, &crop)?);
            let damage = pipeline.draw(&rtv, &layout);
            if recurrent && edited {
                assert!(damage.is_some());
            }
            unsafe {
                ctx.CopyResource(&staging, &dst);
            }
            let rendered = take::read_pixels(&ctx, &staging)?;
            // No next capture or Present is required. The second shot on
            // the same input exercises the idle and repeated capture paths.
            for _ in 0..2 {
                let shot = pipeline.snapshot(&layout)?;
                let image = std::thread::spawn(move || shot.pixels()).join().unwrap()?;
                assert_eq!(image.dimensions(), (2880, 2160));
                for (y, row) in image.as_raw().chunks_exact(2880 * 4).enumerate() {
                    let start = (y * 3840 + 480) * 4;
                    let expected = &rendered[start..start + row.len()];
                    if !row
                        .chunks_exact(4)
                        .zip(expected.chunks_exact(4))
                        .all(|(rgba, bgra)| rgba == [bgra[2], bgra[1], bgra[0], 255])
                    {
                        anyhow::bail!(
                            "different screenshot row {y}, recurrent={recurrent} edited={edited}"
                        );
                    }
                }
            }
            if recurrent {
                assert!(!pipeline.accept(&source, &crop)?);
            }
        }
    }
    Ok(())
}

fn hardware_adapter(device: &ID3D11Device) -> Result<LUID> {
    let mut desc = DXGI_ADAPTER_DESC1::default();
    unsafe {
        device
            .cast::<IDXGIDevice>()?
            .GetAdapter()?
            .cast::<IDXGIAdapter1>()?
            .GetDesc1(&mut desc)?
    };
    ensure!(
        desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 == 0,
        "hardware D3D11 required"
    );
    let name = String::from_utf16_lossy(&desc.Description);
    println!("adapter={}", name.trim_end_matches('\0'));
    Ok(desc.AdapterLuid)
}

// By default a second device attempts one 720p balanced frame per 120 Hz
// period. Also test sustained contention without timer-dependent idle gaps.
// Read a pixel of its output to cap the outstanding work at a single frame.
fn compete(
    ready: mpsc::Sender<LUID>,
    stop: mpsc::Receiver<()>,
    frames: &AtomicUsize,
) -> Result<()> {
    let device = d3d::create_d3d_device()?;
    let ctx = unsafe { device.GetImmediateContext()? };
    let id = hardware_adapter(&device)?;
    let (w, h) = (1280, 720);
    let input = texture(&device, w, h, D3D11_BIND_SHADER_RESOURCE, false)?;
    let dst = texture(&device, 1920, 1080, D3D11_BIND_RENDER_TARGET, false)?;
    let staging = texture(&device, 1, 1, D3D11_BIND_FLAG(0), true)?;
    let period = if std::env::var("LAUNCHERG_UPSCALE_CONTINUOUS").as_deref() == Ok("1") {
        Duration::ZERO
    } else {
        Duration::from_secs_f64(1. / 120.)
    };
    println!("competing frame interval {period:?}");
    let mut pipeline = gpu::Pipeline::new(&device, BALANCED, w, h)?;
    let crop = D3D11_BOX {
        right: w,
        bottom: h,
        back: 1,
        ..Default::default()
    };
    let sample = D3D11_BOX {
        right: 1,
        bottom: 1,
        ..crop
    };
    let layout = Layout::fit(
        RECT {
            right: 1920,
            bottom: 1080,
            ..Default::default()
        },
        RECT {
            right: w as i32,
            bottom: h as i32,
            ..Default::default()
        },
    )?;
    let pixels: Vec<u32> = (0..w * h)
        .map(|p| 0xff000000 | ((p ^ p / w) & 255) * 0x10101)
        .collect();
    let mut rtv = None;
    unsafe {
        device.CreateRenderTargetView(&dst, None, Some(&mut rtv))?;
        ctx.UpdateSubresource(&input, 0, None, pixels.as_ptr().cast(), w * 4, 0);
    }
    loop {
        let start = Instant::now();
        pipeline.accept(&input, &crop)?;
        pipeline.draw(&rtv, &layout);
        unsafe {
            ctx.CopySubresourceRegion(&staging, 0, 0, 0, 0, &dst, 0, Some(&sample));
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            ctx.Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
            let alpha = *mapped.pData.cast::<u8>().add(3);
            ctx.Unmap(&staging, 0);
            ensure!(alpha == 255, "missing competing draw");
        }
        if frames.fetch_add(1, Ordering::Relaxed) == 0 {
            ready.send(id)?;
        }
        let remaining = period.saturating_sub(start.elapsed());
        if !matches!(
            stop.recv_timeout(remaining),
            Err(mpsc::RecvTimeoutError::Timeout)
        ) {
            return Ok(());
        }
    }
}

#[test]
#[ignore = "1080p to 4K scene cuts competing with a second D3D11 device"]
fn gpu_under_load() -> Result<()> {
    let frames = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        let (ready, started) = mpsc::channel();
        let (finish, stop) = mpsc::channel();
        let competitor = scope.spawn(|| compete(ready, stop, &frames));
        let measured = started
            .recv()
            .context("competing device failed to start")
            .and_then(|id| measure_gpu(Some((&frames, id))));
        drop(finish);
        competitor.join().unwrap()?;
        measured
    })
}

#[cfg(feature = "local-upscale")]
fn local_candidate() -> &'static str {
    gpu::tensor_variant().map_or("sparse", |(name, _)| name)
}

#[cfg(feature = "local-upscale")]
#[test]
#[ignore = "run via script/upscaling/score_sparse.py with private evaluation inputs"]
fn local_upscale_quality() -> Result<()> {
    use std::io::Write;

    let dir = std::env::var_os("LAUNCHERG_UPSCALE_PATCHES").context("missing patch directory")?;
    let device = d3d::create_d3d_device()?;
    hardware_adapter(&device)?;
    let ctx = unsafe { device.GetImmediateContext()? };
    let frames = scene_textures(&device, &ctx, dir.clone())?;
    let crop = D3D11_BOX {
        right: 1920,
        bottom: 1080,
        back: 1,
        ..Default::default()
    };
    let layout = Layout::fit(
        RECT {
            right: 3840,
            bottom: 2160,
            ..Default::default()
        },
        RECT {
            right: 1920,
            bottom: 1080,
            ..Default::default()
        },
    )?;
    for (name, baseline) in [("art12", true), (local_candidate(), false)] {
        let mode = gpu::RecurrentMode::Local { baseline };
        let mut pipeline = gpu::Pipeline::recurrent(&device, 1920, 1080, mode)?;
        let path = std::path::Path::new(&dir).join(format!("{name}.rgba"));
        let mut output = std::fs::File::create_new(path)?;
        for frame in &frames {
            assert!(pipeline.accept(frame, &crop)?);
            let image = pipeline.snapshot(&layout)?.pixels()?;
            assert_eq!(image.dimensions(), (3840, 2160));
            output.write_all(image.as_raw())?;
        }
    }
    Ok(())
}

#[test]
#[ignore = "Use score_sparse.py --embedded with local evaluation patches"]
fn embedded_upscale_quality() -> Result<()> {
    use std::io::Write;
    let dir = std::env::var_os("LAUNCHERG_UPSCALE_PATCHES").context("missing patch directory")?;
    let device = d3d::create_d3d_device()?;
    let ctx = unsafe { device.GetImmediateContext()? };
    let frames = scene_textures(&device, &ctx, dir.clone())?;
    let crop = D3D11_BOX {
        right: 1920,
        bottom: 1080,
        back: 1,
        ..Default::default()
    };
    let layout = Layout::fit(
        RECT {
            right: 3840,
            bottom: 2160,
            ..Default::default()
        },
        RECT {
            right: 1920,
            bottom: 1080,
            ..Default::default()
        },
    )?;
    let tensor = std::env::var_os("LAUNCHERG_TEST_CUDA").is_some();
    let mut pipeline = Pipeline::recurrent(
        &device,
        1920,
        1080,
        gpu::RecurrentMode::Latest { fps: 60, tensor },
    )?;
    pipeline.prepare()?;
    for (i, depth) in [4, 8, 12].iter().enumerate() {
        pipeline.force(i + 1);
        let mut out = std::fs::File::create_new(
            std::path::Path::new(&dir).join(format!("small{depth}.rgba")),
        )?;
        for frame in &frames {
            assert!(pipeline.accept(frame, &crop)?);
            assert_eq!(pipeline.level(), i + 1);
            let image = pipeline.snapshot(&layout)?.pixels()?;
            assert_eq!(image.dimensions(), (3840, 2160));
            out.write_all(image.as_raw())?;
            assert!(!pipeline.accept(frame, &crop)?);
        }
        // Edit across the scratch-band boundary and compare the whole image
        // against a forced scene cut back to exactly the same edited input.
        let edited = texture(&device, 1920, 1080, D3D11_BIND_SHADER_RESOURCE, false)?;
        let area = D3D11_BOX {
            left: 63,
            right: 74,
            top: 476,
            bottom: 484,
            back: 1,
            ..Default::default()
        };
        unsafe {
            ctx.CopyResource(&edited, frames.last().unwrap());
            ctx.UpdateSubresource(
                &edited,
                0,
                Some(&area),
                [0xff19df73u32; 88].as_ptr().cast(),
                44,
                0,
            );
        }
        assert!(pipeline.accept(&edited, &crop)?);
        assert_eq!(pipeline.full_update(), tensor);
        let partial = pipeline.snapshot(&layout)?.pixels()?;
        // A different depth invalidates all cached output, even when two
        // adjacent input mosaics contain the same flat areas.
        pipeline.force((i + 1) % 3 + 1);
        assert!(pipeline.accept(frames.last().unwrap(), &crop)?);
        pipeline.force(i + 1);
        assert!(pipeline.accept(&edited, &crop)?);
        assert!(pipeline.full_update());
        assert!(partial == pipeline.snapshot(&layout)?.pixels()?);
    }
    Ok(())
}

// Preload outside the timer. Only an explicitly selected folder is read.
fn scene_textures(
    device: &ID3D11Device,
    ctx: &ID3D11DeviceContext,
    folder: std::ffi::OsString,
) -> Result<Vec<ID3D11Texture2D>> {
    let mut paths = Vec::new();
    for entry in std::fs::read_dir(folder)? {
        let entry = entry?;
        let path = entry.path();
        if entry.file_type()?.is_file()
            && path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
        {
            paths.push(path);
        }
    }
    paths.sort();
    ensure!((2..=24).contains(&paths.len()), "supply 2 to 24 scene PNGs");
    let mut frames = Vec::new();
    for path in paths {
        ensure!(
            image::image_dimensions(&path)? == (1920, 1080),
            "expected 1080p"
        );
        let mut pixels = image::open(path)?.into_rgba8();
        for pixel in pixels.pixels_mut() {
            ensure!(pixel[3] == 255, "expected an opaque screenshot");
            pixel.0.swap(0, 2);
        }
        let frame = texture(device, 1920, 1080, D3D11_BIND_SHADER_RESOURCE, false)?;
        unsafe {
            ctx.UpdateSubresource(&frame, 0, None, pixels.as_ptr().cast(), 1920 * 4, 0);
        }
        frames.push(frame);
    }
    Ok(frames)
}

fn measure_gpu(competitor: Option<(&AtomicUsize, LUID)>) -> Result<()> {
    let device = d3d::create_d3d_device()?;
    let load = if let Some((frames, id)) = competitor {
        ensure!(hardware_adapter(&device)? == id, "devices must share a GPU");
        Some(frames)
    } else {
        None
    };
    let ctx = unsafe { device.GetImmediateContext()? };
    let adapter: IDXGIAdapter3 = unsafe { device.cast::<IDXGIDevice>()?.GetAdapter()?.cast()? };
    let memory = || -> Result<u64> {
        let mut info = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
        unsafe { adapter.QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &mut info)? };
        Ok(info.CurrentUsage)
    };
    let scenes = if load.is_some() {
        std::env::var_os("LAUNCHERG_UPSCALE_SCENES")
            .map(|dir| scene_textures(&device, &ctx, dir))
            .transpose()?
    } else {
        None
    };
    let initial = memory()?;
    let query = |kind| -> Result<ID3D11Query> {
        let mut q = None;
        unsafe {
            device.CreateQuery(
                &D3D11_QUERY_DESC {
                    Query: kind,
                    MiscFlags: 0,
                },
                Some(&mut q),
            )?
        };
        q.context("GPU timestamp query")
    };
    let timer = query(D3D11_QUERY_TIMESTAMP_DISJOINT)?;
    let before = query(D3D11_QUERY_TIMESTAMP)?;
    let after = query(D3D11_QUERY_TIMESTAMP)?;
    let soak = std::env::var("LAUNCHERG_UPSCALE_SOAK")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .map(|n| n.clamp(100, 18000).next_multiple_of(20));
    for (w, h, factor, target) in [
        (1280, 720, 2, 1920),
        (1280, 720, 3, 3840),
        (1280, 720, 2, 2560),
        (960, 540, 2, 1920),
        (1920, 1080, 2, 3840),
    ] {
        ensure!(
            load.is_none() || soak.is_none(),
            "unset LAUNCHERG_UPSCALE_SOAK for a contention run"
        );
        if (soak.is_some() || load.is_some()) && w != 1920 {
            continue;
        }
        let src = texture(&device, w, h, D3D11_BIND_SHADER_RESOURCE, false)?;
        let edit = texture(&device, w, h, D3D11_BIND_SHADER_RESOURCE, false)?;
        let cut = texture(&device, w, h, D3D11_BIND_SHADER_RESOURCE, false)?;
        let dst = texture(
            &device,
            target,
            target * 9 / 16,
            D3D11_BIND_RENDER_TARGET,
            false,
        )?;
        let staging = texture(&device, 8, 8, D3D11_BIND_FLAG(0), true)?;
        let mut pixels: Vec<u32> = (0..w * h)
            .map(|p| 0xff000000 | ((((p % w) ^ (p / w)) & 255) * 0x10101))
            .collect();
        let mut rtv = None;
        unsafe {
            device.CreateRenderTargetView(&dst, None, Some(&mut rtv))?;
            ctx.UpdateSubresource(&src, 0, None, pixels.as_ptr().cast(), w * 4, 0);
            for y in 118..138 {
                for x in 118..138 {
                    pixels[(y * w + x) as usize] = 0xff4b84de;
                }
            }
            ctx.UpdateSubresource(&edit, 0, None, pixels.as_ptr().cast(), w * 4, 0);
            for p in &mut pixels {
                *p ^= 0xeeeeee;
            }
            ctx.UpdateSubresource(&cut, 0, None, pixels.as_ptr().cast(), w * 4, 0);
        }
        let crop = D3D11_BOX {
            right: w,
            bottom: h,
            back: 1,
            ..Default::default()
        };
        let layout = Layout::fit(
            RECT {
                right: target as i32,
                bottom: (target * 9 / 16) as i32,
                ..Default::default()
            },
            RECT {
                right: w as i32,
                bottom: h as i32,
                ..Default::default()
            },
        )?;
        let sample = D3D11_BOX {
            left: 30 * target / w,
            top: 30 * target / w,
            right: 30 * target / w + 8,
            bottom: 30 * target / w + 8,
            back: 1,
            ..Default::default()
        };
        let max = if factor == 2 { gpu::LEVELS - 1 } else { 4 };
        let mut cases = vec![
            ("fast", Some(FAST), None, 60),
            ("balanced", Some(BALANCED), None, 60),
            ("quality", Some(QUALITY), None, 60),
        ];
        if factor == 2 {
            cases.push(("guide8", None, None, 60));
        }
        for level in 1..=max {
            cases.push(("full", None, Some(level), 60));
            cases.push(("local", None, Some(level), 60));
        }
        if w >= 1280 {
            for fps in [250, 125, 83, 63, 60, 30] {
                cases.push(("auto", None, None, fps));
            }
        }
        if target != w * factor {
            cases.retain(|(name, _, _, fps)| *name == "auto" && matches!(*fps, 30 | 60));
        }
        if soak.is_some() {
            cases.retain(|(name, _, _, fps)| *name == "auto" && *fps == 60);
        }
        if load.is_some() {
            cases.retain(|(name, _, _, fps)| {
                matches!(*name, "quality" | "full" | "auto" | "guide8") && *fps == 60
            });
        }
        if scenes.is_some() {
            cases = vec![("auto", None, None, 60)];
            if std::env::var_os("LAUNCHERG_BENCH_DEPTHS").is_some() {
                for level in 1..=3 {
                    cases.push(("embedded", None, Some(level), 60));
                }
            }
            #[cfg(feature = "local-upscale")]
            if std::env::var_os("LAUNCHERG_LOCAL_SR").is_some() {
                let candidate = local_candidate();
                cases = vec![("art12", None, None, 60), (candidate, None, None, 60)];
            }
        }
        for (name, model, forced, fps) in cases {
            let local = name == "local";
            let private_model = matches!(name, "art12" | "sparse" | "tensor" | "small4" | "small6");
            let mut pipeline = match model {
                Some(model) => gpu::Pipeline::new(&device, model, w, h)?,
                #[cfg(feature = "local-upscale")]
                None if private_model => gpu::Pipeline::recurrent(
                    &device,
                    w,
                    h,
                    gpu::RecurrentMode::Local {
                        baseline: name == "art12",
                    },
                )?,
                None if matches!(name, "auto" | "embedded") => {
                    gpu::Pipeline::latest(&device, w, h, fps)?
                }
                None if name == "guide8" => {
                    gpu::Pipeline::recurrent(&device, w, h, gpu::RecurrentMode::Guide8)?
                }
                None => gpu::Pipeline::recurrent(
                    &device,
                    w,
                    h,
                    gpu::RecurrentMode::Legacy { scale: factor, fps },
                )?,
            };
            if matches!(name, "auto" | "embedded") {
                println!(
                    "embedded backend={}",
                    if pipeline.uses_cuda() {
                        "CUDA"
                    } else {
                        "D3D11"
                    }
                );
            }
            if let Some(level) = forced {
                pipeline.force(level);
            }
            if name == "guide8" {
                pipeline.prepare()?;
            }
            let mut levels = [0usize; gpu::LEVELS];
            let mut times = Vec::new();
            let mut gpu_times = Vec::new();
            let mut block = [0; 8];
            if local {
                pipeline.accept(&src, &crop)?;
                assert!(pipeline.draw(&rtv, &layout).is_none());
            }
            let samples = soak.unwrap_or(if w >= 1280 && (name != "auto" || load.is_some()) {
                500
            } else {
                100
            });
            let mut peer = None;
            let mut deadline = Instant::now();
            for i in 0..samples + 10 {
                if i == 10 {
                    peer = load.map(|count| (count.load(Ordering::Relaxed), Instant::now()));
                }
                if soak.is_some() && i % 500 == 10 {
                    println!(
                        "frame {i} memory={} MiB",
                        memory()?.saturating_sub(initial) >> 20
                    );
                }
                let input = if let Some(frames) = &scenes {
                    &frames[i % frames.len()]
                } else if i % 2 == 1 {
                    &src
                } else if local || (soak.is_some() && i % 120 >= 90) {
                    &edit
                } else {
                    &cut
                };
                let start = std::time::Instant::now();
                unsafe {
                    ctx.Begin(&timer);
                    ctx.End(&before);
                }
                assert!(pipeline.accept(input, &crop)?);
                let dirty = pipeline.draw(&rtv, &layout);
                pipeline.submitted(start.elapsed().as_secs_f32() * 1000.);
                if scenes.is_some() {
                    ensure!(
                        pipeline.full_update(),
                        "use images that require a full update"
                    );
                }
                if soak.is_none() {
                    assert_eq!(dirty.is_some(), local);
                }
                unsafe {
                    ctx.End(&after);
                    ctx.End(&timer);
                    ctx.CopySubresourceRegion(&staging, 0, 0, 0, 0, &dst, 0, Some(&sample));
                    let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                    ctx.Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
                    for (col, value) in block.iter_mut().enumerate() {
                        *value = *mapped.pData.cast::<u8>().add(col * 4);
                    }
                    ctx.Unmap(&staging, 0);
                    if i >= 10 {
                        times.push(start.elapsed().as_secs_f64() * 1000.0);
                        levels[pipeline.level()] += 1;
                        let mut freq = D3D11_QUERY_DATA_TIMESTAMP_DISJOINT::default();
                        let (mut t0, mut t1) = (0u64, 0u64);
                        ctx.GetData(
                            &timer,
                            Some(std::ptr::addr_of_mut!(freq).cast()),
                            std::mem::size_of_val(&freq) as u32,
                            0,
                        )?;
                        ctx.GetData(&before, Some(std::ptr::addr_of_mut!(t0).cast()), 8, 0)?;
                        ctx.GetData(&after, Some(std::ptr::addr_of_mut!(t1).cast()), 8, 0)?;
                        ensure!(!freq.Disjoint.as_bool() && freq.Frequency > 0 && t1 > t0);
                        gpu_times.push(1000.0 * (t1 - t0) as f64 / freq.Frequency as f64);
                    }
                }
                if scenes.is_some() {
                    deadline += Duration::from_secs_f64(1. / fps as f64);
                    let now = Instant::now();
                    std::thread::sleep(deadline.saturating_duration_since(now));
                    deadline = deadline.max(now);
                }
            }
            if let (Some(load), Some((first, start))) = (load, peer) {
                let count = load.load(Ordering::Relaxed) - first;
                ensure!(count > 0, "competing device did not complete any frames");
                let over = gpu_times.iter().filter(|&&ms| ms > 2.).count();
                let seconds = start.elapsed().as_secs_f64();
                println!(
                    "competing={count} ({:.1} fps) processed={:.1} fps GPU>2ms={over}/{samples}",
                    count as f64 / seconds,
                    samples as f64 / seconds
                );
            }
            if name == "guide8" {
                assert_eq!(levels[1], samples);
            }
            if private_model || (scenes.is_some() && matches!(name, "auto" | "embedded")) {
                let frames = scenes.as_ref().unwrap();
                let last = &frames[(samples + 9) % frames.len()];
                for _ in 0..10 {
                    assert!(
                        !pipeline.accept(last, &crop)?,
                        "resubmitted an unchanged frame"
                    );
                }
                println!(
                    "{name} GPU>16ms={}/{} unchanged=0/10",
                    gpu_times.iter().filter(|&&ms| ms > 16.).count(),
                    samples
                );
            }
            times.sort_by(f64::total_cmp);
            gpu_times.sort_by(f64::total_cmp);
            println!(
                "{w}x{h} ->{target} x{factor} {name} fps={fps} levels={levels:?} GPU={:.3}/{:.3}ms wall={:.3}/{:.3}ms {}MiB late={}/{}",
                gpu_times[samples / 2 - 1],
                gpu_times[(samples * 95 - 1) / 100],
                times[samples / 2 - 1],
                times[(samples * 95 - 1) / 100],
                memory()?.saturating_sub(initial) >> 20,
                times.iter().filter(|&&ms| ms > 1000./fps as f64).count(), samples
            );
            if scenes.is_none() {
                assert!(block[0] < 12 && block[7] > 40);
            }
            if local || private_model {
                let full = texture(&device, w * factor, h * factor, D3D11_BIND_FLAG(0), true)?;
                let read = || -> Result<Vec<u8>> {
                    let mut data = Vec::with_capacity((w * h * factor * factor * 4) as usize);
                    unsafe {
                        ctx.CopyResource(&full, &dst);
                        let mut map = D3D11_MAPPED_SUBRESOURCE::default();
                        ctx.Map(&full, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
                        for y in 0..h * factor {
                            let start = map.pData.cast::<u8>().add((y * map.RowPitch) as usize);
                            data.extend_from_slice(std::slice::from_raw_parts(
                                start,
                                (w * factor * 4) as usize,
                            ));
                        }
                        ctx.Unmap(&full, 0);
                    }
                    Ok(data)
                };
                #[cfg(feature = "local-upscale")]
                if private_model {
                    // Force a dense, unrelated input between two identical
                    // scenes. Stale features must not change even one pixel.
                    let frames = scenes.as_ref().unwrap();
                    let last = &frames[(samples + 9) % frames.len()];
                    let original = read()?;
                    for frame in [&cut, last] {
                        assert!(pipeline.accept(frame, &crop)?);
                        assert!(pipeline.draw(&rtv, &layout).is_none());
                    }
                    ensure!(read()? == original, "output depends on frame history");
                    println!("{name} 4K A/B/A identical");
                    continue;
                }
                // Check removal and insertion, including the new RGB decoder.
                // A scene cut forces a dense render of the same final frame.
                for input in [&src, &edit] {
                    if input == &edit {
                        assert!(pipeline.accept(input, &crop)?);
                        assert!(pipeline.draw(&rtv, &layout).is_some());
                    }
                    let incremental = read()?;
                    if input == &edit && (forced == Some(max) || (factor == 2 && forced != Some(0)))
                    {
                        // evaluate.py's references for the corner of the colored square.
                        let rgb = if factor == 2 && forced == Some(1) {
                            [
                                [[2, 5, 9], [0, 0, 0], [3, 3, 3], [2, 1, 0]],
                                [[0, 0, 0], [2, 1, 0], [2, 3, 3], [4, 6, 8]],
                                [[0, 0, 0], [8, 13, 21], [60, 105, 176], [79, 140, 235]],
                                [[0, 0, 0], [10, 16, 26], [72, 126, 212], [89, 157, 255]],
                            ]
                        } else if factor == 2 && forced == Some(2) {
                            [
                                [[1, 2, 4], [1, 1, 1], [3, 3, 3], [1, 0, 0]],
                                [[1, 1, 1], [0, 0, 0], [2, 2, 1], [6, 9, 14]],
                                [[1, 0, 0], [3, 4, 5], [66, 115, 193], [81, 143, 241]],
                                [[0, 0, 0], [9, 15, 23], [73, 129, 217], [79, 140, 237]],
                            ]
                        } else if factor == 2 && forced == Some(3) {
                            [
                                [[0, 1, 3], [6, 5, 3], [1, 0, 0], [0, 0, 0]],
                                [[0, 0, 0], [0, 0, 0], [3, 5, 7], [10, 15, 23]],
                                [[0, 0, 0], [3, 5, 6], [66, 115, 194], [74, 131, 220]],
                                [[0, 0, 0], [11, 17, 27], [79, 139, 234], [80, 142, 240]],
                            ]
                        } else if factor == 2 && forced == Some(4) {
                            [
                                [[0, 0, 2], [0, 1, 2], [2, 1, 0], [0, 0, 0]],
                                [[2, 1, 0], [0, 0, 0], [4, 7, 10], [5, 8, 11]],
                                [[5, 6, 8], [1, 0, 0], [65, 115, 192], [75, 133, 223]],
                                [[2, 1, 0], [4, 5, 6], [77, 136, 229], [82, 144, 244]],
                            ]
                        } else if factor == 2 && forced == Some(5) {
                            [
                                [[0, 0, 1], [0, 0, 0], [0, 0, 0], [2, 0, 0]],
                                [[5, 4, 2], [2, 2, 1], [3, 4, 6], [9, 14, 21]],
                                [[2, 1, 0], [3, 4, 5], [60, 105, 176], [76, 134, 226]],
                                [[0, 0, 0], [9, 15, 23], [78, 137, 230], [86, 152, 255]],
                            ]
                        } else if factor == 2 && forced == Some(6) {
                            [
                                [[0, 0, 3], [2, 1, 0], [0, 0, 0], [0, 0, 0]],
                                [[0, 0, 0], [3, 2, 2], [6, 10, 15], [7, 11, 17]],
                                [[1, 0, 0], [6, 10, 16], [62, 109, 183], [77, 136, 228]],
                                [[0, 0, 0], [6, 9, 14], [75, 133, 224], [85, 150, 254]],
                            ]
                        } else if factor == 2 && forced == Some(7) {
                            [
                                [[0, 0, 3], [1, 0, 0], [3, 3, 3], [0, 0, 0]],
                                [[4, 3, 1], [0, 0, 0], [3, 4, 5], [5, 8, 12]],
                                [[2, 2, 1], [4, 6, 9], [64, 113, 189], [78, 138, 232]],
                                [[0, 0, 0], [8, 13, 20], [78, 137, 231], [79, 140, 236]],
                            ]
                        } else if factor == 2 {
                            [
                                [[0, 1, 3], [2, 1, 0], [1, 0, 0], [1, 0, 0]],
                                [[2, 1, 0], [0, 0, 0], [5, 9, 15], [5, 7, 10]],
                                [[0, 0, 0], [4, 7, 12], [70, 121, 202], [77, 135, 227]],
                                [[0, 0, 0], [9, 14, 24], [77, 136, 229], [75, 135, 230]],
                            ]
                        } else {
                            [
                                [[5, 0, 0], [4, 0, 0], [1, 0, 0], [0, 0, 0]],
                                [[9, 6, 4], [6, 2, 0], [0, 0, 0], [0, 0, 0]],
                                [[5, 1, 0], [0, 0, 0], [2, 1, 8], [4, 6, 22]],
                                [[5, 0, 0], [0, 0, 0], [4, 6, 22], [24, 68, 119]],
                            ]
                        };
                        let start = 117 * factor as usize;
                        for (dy, row) in rgb.iter().enumerate() {
                            for (dx, pixel) in row.iter().enumerate() {
                                let pos = ((start + dy) * (w * factor) as usize + start + dx) * 4;
                                for (channel, &expected) in pixel.iter().enumerate() {
                                    let value = incremental[pos + 2 - channel];
                                    assert!(value.abs_diff(expected) <= 1,
                                        "RGB at ({dx}, {dy})[{channel}] = {value}, expected {expected}");
                                }
                            }
                        }
                    }
                    pipeline.accept(&cut, &crop)?;
                    pipeline.accept(input, &crop)?;
                    assert!(pipeline.draw(&rtv, &layout).is_none());
                    assert!(incremental == read()?, "stale pixels at a tile boundary");
                    assert!(!pipeline.accept(input, &crop)?);
                    for _ in 0..8 {
                        assert!(!pipeline.accept(input, &crop)?);
                    }
                }
                if factor == 2 && forced == Some(3) && h == 1080 {
                    // Only the two corners of a clipped 64x56 tile change.
                    // The short path must stop at the actual image boundary.
                    let edge = texture(&device, w, h, D3D11_BIND_SHADER_RESOURCE, false)?;
                    unsafe {
                        ctx.CopyResource(&edge, &edit);
                        let pixel = 0xff20a040u32;
                        for (x, y) in [(w - 64, h - 56), (w - 1, h - 1)] {
                            let area = D3D11_BOX {
                                left: x,
                                top: y,
                                right: x + 1,
                                bottom: y + 1,
                                ..crop
                            };
                            ctx.UpdateSubresource(
                                &edge,
                                0,
                                Some(&area),
                                std::ptr::addr_of!(pixel).cast(),
                                4,
                                0,
                            );
                        }
                    }
                    assert!(pipeline.accept(&edge, &crop)?);
                    assert!(pipeline.draw(&rtv, &layout).is_some());
                    let partial = read()?;
                    assert!(pipeline.accept(&cut, &crop)?);
                    assert!(pipeline.accept(&edge, &crop)?);
                    assert!(pipeline.draw(&rtv, &layout).is_none());
                    assert!(partial == read()?);
                    assert!(!pipeline.accept(&edge, &crop)?);
                }
                // An offset client area must behave identically on both an
                // SRV-capable capture and a surface that only supports copies.
                let offset = D3D11_BOX {
                    left: 5,
                    top: 7,
                    right: w + 5,
                    bottom: h + 7,
                    ..crop
                };
                for bind in [D3D11_BIND_SHADER_RESOURCE, D3D11_BIND_FLAG(0)] {
                    let window = texture(&device, w + 16, h + 16, bind, false)?;
                    let border = vec![0xff00ff00u32; ((w + 16) * (h + 16)) as usize];
                    unsafe {
                        ctx.UpdateSubresource(
                            &window,
                            0,
                            None,
                            border.as_ptr().cast(),
                            (w + 16) * 4,
                            0,
                        );
                    }
                    for input in [&src, &edit] {
                        unsafe {
                            ctx.CopySubresourceRegion(&window, 0, 5, 7, 0, input, 0, Some(&crop));
                        }
                        assert!(pipeline.accept(&window, &offset)?);
                        assert!(pipeline.draw(&rtv, &layout).is_some());
                        assert!(!pipeline.accept(&window, &offset)?);
                        assert!(!pipeline.accept(input, &crop)?);
                    }
                }
            }
            unsafe {
                ctx.ClearState();
                ctx.Flush();
            }
        }
    }
    Ok(())
}

use super::*;
use crate::infrastructure::windowsimpl::screenshot::d3d;
use anyhow::{Context, Result};
use windows::Win32::{
    Foundation::{POINT, RECT},
    Graphics::Direct3D11::*,
};

pub(super) struct Timing {
    pub arrival: Instant,
    submitted: Vec<f64>,
    flushed: Vec<f64>,
}

impl Timing {
    pub fn new(arrival: Instant) -> Self {
        Self {
            arrival,
            submitted: Vec::new(),
            flushed: Vec::new(),
        }
    }

    pub fn present(&mut self, started: Instant) -> Result<()> {
        // Use the same monotonic clock at callback and presentation. WGC's
        // compositor timestamp can be later than the actual callback.
        if started.elapsed() < Duration::from_millis(750) {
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

    pub fn report(&mut self) {
        for (name, times) in [
            ("Present", &mut self.submitted),
            ("DwmFlush", &mut self.flushed),
        ] {
            times.sort_by(f64::total_cmp);
            let n = times.len();
            if n > 0 {
                println!(
                    "WGC callback to {name}: n={n} p50={:.3}ms p95={:.3}ms",
                    times[(n - 1) / 2],
                    times[(n * 95 - 1) / 100]
                );
            }
        }
    }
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
    assert_eq!(layout.map(POINT { x: -240, y: 979 }, false), None);
    assert_eq!(
        layout.map(POINT { x: -240, y: 979 }, true),
        Some(POINT { x: -521, y: 629 })
    );
    assert!(Layout::fit(screen, screen).is_err());
    assert!(Layout::fit(screen, RECT::default()).is_err());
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
        let game = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            w!("STATIC"),
            w!("Launcherg D3D11 test"),
            WS_OVERLAPPEDWINDOW,
            120,
            120,
            816,
            489,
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
            let center = POINT {
                x: (r.left + r.right) / 2,
                y: (r.top + r.bottom) / 2,
            };
            layout.forward(
                game,
                &MSG {
                    message: WM_LBUTTONDOWN,
                    pt: center,
                    ..Default::default()
                },
                &mut 0,
            )?;
            let mut click = MSG::default();
            ensure!(
                PeekMessageW(&mut click, game, WM_LBUTTONDOWN, WM_LBUTTONDOWN, PM_REMOVE).as_bool()
            );
            let client = layout.client;
            ensure!(
                ((click.lParam.0 & 65535) as i32 - (client.right - client.left) / 2).abs() <= 1
            );
            ensure!(((click.lParam.0 >> 16) as i32 - (client.bottom - client.top) / 2).abs() <= 1);
            let start = Instant::now();
            let presented = run(game.0, "loop", || {
                let elapsed = start.elapsed();
                let dc = GetDC(game);
                let x = (elapsed.as_millis().min(1500) % 700) as i32;
                let area = RECT {
                    left: 0,
                    top: 0,
                    right: 816,
                    bottom: 489,
                };
                SetDCBrushColor(dc, COLORREF(0x332b29));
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
                elapsed < Duration::from_millis(1900)
            })?;
            println!("Captured and presented {presented} frames of {client:?} on {r:?}");
            ensure!(presented >= 5 && GetForegroundWindow() == game);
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
    let device = d3d::create_d3d_device()?;
    let ctx = unsafe { device.GetImmediateContext()? };
    let adapter: IDXGIAdapter3 = unsafe { device.cast::<IDXGIDevice>()?.GetAdapter()?.cast()? };
    let memory = || -> Result<u64> {
        let mut info = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
        unsafe { adapter.QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &mut info)? };
        Ok(info.CurrentUsage)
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
    for (w, h, factor) in [(1280, 720, 3), (960, 540, 2), (1920, 1080, 2)] {
        let texture = |width, height, bind: D3D11_BIND_FLAG, read| -> Result<ID3D11Texture2D> {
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
        };
        let src = texture(w, h, D3D11_BIND_SHADER_RESOURCE, false)?;
        let edit = texture(w, h, D3D11_BIND_SHADER_RESOURCE, false)?;
        let cut = texture(w, h, D3D11_BIND_SHADER_RESOURCE, false)?;
        let dst = texture(w * factor, h * factor, D3D11_BIND_RENDER_TARGET, false)?;
        let staging = texture(8, 8, D3D11_BIND_FLAG(0), true)?;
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
                right: (factor * w) as i32,
                bottom: (factor * h) as i32,
                ..Default::default()
            },
            RECT {
                right: w as i32,
                bottom: h as i32,
                ..Default::default()
            },
        )?;
        let sample = D3D11_BOX {
            left: 30 * factor,
            top: 30 * factor,
            right: 30 * factor + 8,
            bottom: 30 * factor + 8,
            back: 1,
            ..Default::default()
        };
        for (name, model) in [
            ("fast", Some(FAST)),
            ("balanced", Some(BALANCED)),
            ("quality", Some(QUALITY)),
            ("loop full", None),
            ("loop local", None),
        ] {
            let local = name == "loop local";
            let mut pipeline = match model {
                Some(model) => gpu::Pipeline::new(&device, model, w, h)?,
                None => gpu::Pipeline::recurrent(&device, w, h, factor)?,
            };
            let mut times = Vec::new();
            let mut gpu_times = Vec::new();
            let mut block = [0; 8];
            if local {
                pipeline.accept(&src, &crop)?;
                for _ in 1..8 {
                    pipeline.refine()?;
                }
            }
            for i in 0..110 {
                let input = if i % 2 == 1 {
                    &src
                } else if local {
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
                pipeline.draw(&rtv, &layout);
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
            }
            times.sort_by(f64::total_cmp);
            gpu_times.sort_by(f64::total_cmp);
            println!(
                "{w}x{h} {name} GPU={:.3}/{:.3}ms wall={:.3}/{:.3}ms {}MiB sample={block:?}",
                gpu_times[49],
                gpu_times[94],
                times[49],
                times[94],
                memory()?.saturating_sub(initial) >> 20
            );
            assert!(block[0] < 12 && block[7] > 40);
            if name == "loop full" {
                let start = Instant::now();
                for step in 2u32..=8 {
                    while pipeline.delay_ms() > 0 {
                        std::thread::sleep(Duration::from_millis(pipeline.delay_ms() as u64));
                        if start.elapsed() > Duration::from_millis(150) {
                            break;
                        }
                    }
                    if pipeline.delay_ms() > 0 {
                        break;
                    }
                    if pipeline.refine()? {
                        pipeline.draw(&rtv, &layout);
                        unsafe {
                            ctx.CopySubresourceRegion(&staging, 0, 0, 0, 0, &dst, 0, Some(&sample));
                            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
                            ctx.Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
                            ctx.Unmap(&staging, 0);
                        }
                        println!(
                            "exit {step}: {:.2} ms",
                            start.elapsed().as_secs_f64() * 1000.
                        );
                    }
                }
                println!(
                    "local memory after refinement {} MiB",
                    memory()?.saturating_sub(initial) >> 20
                );
                assert!(!pipeline.accept(&src, &crop)? && pipeline.delay_ms() > 0);
            }
            if local && w == 1280 {
                let full = texture(w * factor, h * factor, D3D11_BIND_FLAG(0), true)?;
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
                // The last iteration removed the coloured square. Compare every
                // channel against a complete re-render after a full scene cut.
                for _ in 1..8 {
                    pipeline.refine()?;
                }
                pipeline.draw(&rtv, &layout);
                let incremental = read()?;
                pipeline.accept(&cut, &crop)?;
                pipeline.accept(&src, &crop)?;
                for _ in 1..8 {
                    pipeline.refine()?;
                }
                pipeline.draw(&rtv, &layout);
                assert!(incremental == read()?, "stale pixels at a tile boundary");
            }
        }
    }
    Ok(())
}

//! Position panels inside the visible image. Size the WebViews in desktop
//! logical pixels, independently of the game's magnification.
use super::IndicatorBounds;
use crate::infrastructure::windowsimpl::upscale::live::Display;
use tauri::{LogicalSize, PhysicalPosition, PhysicalSize, WebviewWindow};
use windows::Win32::Foundation::RECT;

#[derive(Clone, Copy)]
pub(crate) enum Anchor {
    Top,
    CenteredMemo,
    BottomRight,
}

pub(crate) fn memo_minimum(zoom: f64) -> LogicalSize<f64> {
    LogicalSize::new(260. * zoom, 180. * zoom)
}

fn placement(
    area: RECT,
    dpi: f64,
    anchor: Anchor,
    (width, height): (f64, f64),
    margin: f64,
) -> (IndicatorBounds, f64) {
    let w = area.right - area.left;
    let h = area.bottom - area.top;
    let scale = dpi
        .min(f64::from(w) / (width + 2. * margin))
        .min(f64::from(h) / (height + 2. * margin));
    let width = ((width * scale).round() as i32).max(1);
    let height = ((height * scale).round() as i32).max(1);
    let m = (margin * scale).round() as i32;
    let (left, top) = match anchor {
        Anchor::Top => (area.left + (w - width) / 2, area.top + m),
        Anchor::CenteredMemo => (area.left + (w - width) / 2, area.top + (h - height) / 2),
        Anchor::BottomRight => (area.right - width - m, area.bottom - height - m),
    };
    (
        IndicatorBounds {
            left,
            top,
            width,
            height,
        },
        scale / dpi,
    )
}

pub(crate) fn place(
    window: &WebviewWindow,
    display: &Display,
    anchor: Anchor,
    size: (f64, f64),
    margin: f64,
) -> tauri::Result<IndicatorBounds> {
    let (rect, zoom) = placement(display.content(), display.dpi_scale(), anchor, size, margin);
    if matches!(anchor, Anchor::CenteredMemo) {
        // Apply the minimum before resizing so a small viewport can fit the memo.
        window.set_min_size(Some(memo_minimum(zoom)))?;
    }
    apply(window, rect, zoom)?;
    Ok(rect)
}

pub(crate) fn place_on_primary(
    window: &WebviewWindow,
    size: (f64, f64),
    margin: f64,
) -> tauri::Result<()> {
    let Some(monitor) = window.primary_monitor()? else {
        return Ok(());
    };
    let pos = monitor.position();
    let area = RECT {
        left: pos.x,
        top: pos.y,
        right: pos.x + monitor.size().width as i32,
        bottom: pos.y + monitor.size().height as i32,
    };
    let (rect, zoom) = placement(
        area,
        monitor.scale_factor(),
        Anchor::BottomRight,
        size,
        margin,
    );
    apply(window, rect, zoom)
}

fn apply(window: &WebviewWindow, rect: IndicatorBounds, zoom: f64) -> tauri::Result<()> {
    window.set_position(PhysicalPosition::new(rect.left, rect.top))?;
    window.set_size(PhysicalSize::new(rect.width as u32, rect.height as u32))?;
    // WebView2 already applies the destination DPI. Zoom content, not just its HWND.
    window.set_zoom(zoom)?;
    // The pause indicator or preview may already be topmost, but below
    // a more recently shown fullscreen layer. Raise it without activating.
    let panel = window.clone();
    window.run_on_main_thread(move || {
        use windows::Win32::{
            Foundation::HWND,
            UI::WindowsAndMessaging::{
                SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
            },
        };
        if let Ok(hwnd) = panel.hwnd() {
            unsafe {
                let _ = SetWindowPos(
                    HWND(hwnd.0 as isize),
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
                );
            }
        }
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reused_preview_returns_to_the_primary_monitors_physical_pixels() {
        let main = RECT {
            right: 1920,
            bottom: 1080,
            ..Default::default()
        };
        for (dpi, expected) in [(1., (1552, 1000, 360, 72)), (1.5, (1368, 960, 540, 108))] {
            let (r, zoom) = placement(main, dpi, Anchor::BottomRight, (360., 72.), 8.);
            assert_eq!(zoom, 1.);
            assert_eq!((r.left, r.top, r.width, r.height), expected);
        }
    }

    #[test]
    fn panels_keep_desktop_sizes_on_a_negative_origin_monitor() {
        let image = RECT {
            left: -3360,
            top: 100,
            right: -480,
            bottom: 2260,
        };
        for (anchor, size, m, expected) in [
            (Anchor::Top, (184., 38.), 6., (-2035, 108, 230, 48)),
            (
                Anchor::CenteredMemo,
                (420., 360.),
                0.,
                (-2183, 955, 525, 450),
            ),
            (Anchor::BottomRight, (360., 72.), 8., (-940, 2160, 450, 90)),
        ] {
            let (r, zoom) = placement(image, 1.25, anchor, size, m);
            assert_eq!(zoom, 1.);
            assert_eq!((r.left, r.top, r.width, r.height), expected);
        }
    }

    #[test]
    fn pause_size_matches_the_desktop_at_any_game_resolution() {
        for width in [1280, 1920, 3840] {
            let image = RECT {
                left: 0,
                top: 0,
                right: width,
                bottom: width * 9 / 16,
            };
            for dpi in [1., 1.25, 1.5, 2.] {
                let (r, zoom) = placement(image, dpi, Anchor::Top, (184., 38.), 6.);
                assert_eq!(zoom, 1.);
                assert_eq!(r, IndicatorBounds::at_top(0, 0, width as u32, dpi));
            }
        }
    }

    #[test]
    fn large_panels_fit_small_sources_without_cropping_or_stretching() {
        let image = RECT {
            left: 0,
            top: 0,
            right: 640,
            bottom: 270,
        };
        let (r, zoom) = placement(image, 1.5, Anchor::CenteredMemo, (420., 360.), 0.);
        assert_eq!(zoom, 0.5);
        let min = memo_minimum(zoom).to_physical::<i32>(1.5);
        assert!(min.width <= r.width && min.height <= r.height);
        assert_eq!((r.left, r.top, r.width, r.height), (162, 0, 315, 270));
    }
}

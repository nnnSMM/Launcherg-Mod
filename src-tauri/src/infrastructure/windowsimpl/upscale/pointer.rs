//! Keep Windows in charge of hit testing, focus, capture and button state.
//! Only the pointer's image is scaled to the output. The real pointer stays
//! over the source, so even controls in another process get native input.
mod edges;
mod motion;
mod speed;

use super::overlay::{GripGuard, Layout};
use anyhow::{ensure, Result};
use std::sync::{atomic::AtomicBool, Arc, Mutex};
use windows::{
    core::{w, Error},
    Win32::{
        Foundation::{COLORREF, HWND, POINT, RECT, SIZE},
        Graphics::Gdi::*,
        UI::{
            Magnification::{MagInitialize, MagShowSystemCursor, MagUninitialize},
            WindowsAndMessaging::*,
        },
    },
};

fn intersection(a: RECT, b: RECT) -> Option<RECT> {
    let r = RECT {
        left: a.left.max(b.left),
        top: a.top.max(b.top),
        right: a.right.min(b.right),
        bottom: a.bottom.min(b.bottom),
    };
    (r.left < r.right && r.top < r.bottom).then_some(r)
}

fn contains(r: RECT, p: POINT) -> bool {
    (r.left..r.right).contains(&p.x) && (r.top..r.bottom).contains(&p.y)
}

struct Capture {
    game: HWND,
    previous: RECT,
    applied: RECT,
    hidden: bool,
    speed: Option<speed::Adjustment>,
}

// The desktop has one pointer. ExitRequested can terminate the process
// before the worker unwinds, so it must be able to release this too.
static CAPTURE: Mutex<Option<Capture>> = Mutex::new(None);

pub(crate) fn release_pointer() {
    let mut state = CAPTURE.lock().unwrap_or_else(|e| e.into_inner());
    let Some(capture) = state.take() else { return };
    if let Some(speed) = capture.speed {
        if let Err(error) = speed.restore() {
            log::warn!("Failed to restore mouse speed: {error}");
        }
    }
    unsafe {
        if capture.hidden && !MagShowSystemCursor(true).as_bool() {
            log::warn!("Failed to restore the system cursor");
        }
        let mut clip = RECT::default();
        if capture.applied != capture.previous
            && GetClipCursor(&mut clip).is_ok()
            && clip == capture.applied
        {
            // Do not restore another application's confinement after Alt+Tab.
            let left = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let top = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let desktop = RECT {
                left,
                top,
                right: left + GetSystemMetrics(SM_CXVIRTUALSCREEN),
                bottom: top + GetSystemMetrics(SM_CYVIRTUALSCREEN),
            };
            let restore = GetForegroundWindow() == capture.game && desktop != capture.previous;
            if let Err(error) = ClipCursor(restore.then_some(&capture.previous as *const RECT)) {
                log::warn!("Failed to restore the cursor bounds: {error}");
            }
        }
    }
}

fn cursor_layer() -> Result<HWND> {
    unsafe {
        let hwnd = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
            w!("STATIC"),
            None,
            WS_POPUP,
            0,
            0,
            1,
            1,
            None,
            None,
            None,
            None,
        );
        if hwnd.0 == 0 {
            return Err(Error::from_win32().into());
        }

        Ok(hwnd)
    }
}

pub(super) struct Pointer {
    overlay: HWND,
    area: edges::Area,
    worker: Option<motion::Worker>,
}

struct CursorLayer {
    hwnd: HWND,
    guards: Vec<GripGuard>,
    icon: HCURSOR,
    hotspot: POINT,
    shown_at: Option<POINT>,
}

impl Pointer {
    pub fn start(
        overlay: HWND,
        game: HWND,
        layout: &Layout,
        active: impl Fn() -> bool,
        on_limited: impl FnOnce(),
    ) -> Result<Self> {
        unsafe {
            let area = edges::interactive_bounds(game, layout.client);
            let bounds = area.clip;
            if !MagInitialize().as_bool() {
                anyhow::bail!("could not initialize cursor visibility control");
            }
            let pointer = Self {
                overlay,
                area,
                worker: None,
            };
            let limited = {
                let mut state = CAPTURE.lock().unwrap_or_else(|e| e.into_inner());
                let mut previous = RECT::default();
                GetClipCursor(&mut previous)?;
                let applied = intersection(previous, bounds).ok_or_else(|| {
                    anyhow::anyhow!("cursor is confined outside the source window")
                })?;
                let mut pos = POINT::default();
                GetCursorPos(&mut pos)?;
                ensure!(
                    active() && GetForegroundWindow() == game,
                    "source lost focus"
                );
                let capture = state.insert(Capture {
                    game,
                    previous,
                    applied,
                    hidden: false,
                    speed: None,
                });
                ClipCursor(Some(&applied))?;
                // Windows can constrain the request to the virtual desktop.
                // Compare the effective bounds when deciding what we own on exit.
                let mut actual = RECT::default();
                GetClipCursor(&mut actual)?;
                capture.applied = actual;
                if !contains(actual, pos) {
                    if let Some(p) = layout.map(pos, true) {
                        SetCursorPos(p.x, p.y)?;
                    }
                }
                ensure!(
                    MagShowSystemCursor(false).as_bool(),
                    "could not hide system cursor"
                );
                capture.hidden = true;
                // Adjust once, after capture succeeded. Keep native input usable
                // if Windows cannot read or change the pointer settings.
                match speed::Adjustment::apply(layout) {
                    Ok(speed) => capture.speed = speed,
                    Err(error) => log::warn!("Failed to adjust fullscreen mouse speed: {error}"),
                }
                actual != bounds
            };
            if limited {
                on_limited();
            }
            Ok(pointer)
        }
    }

    // Start the unowned cursor window after the fullscreen window is visible
    // so it stays above it without linking the two threads' input queues.
    pub fn follow(&mut self, game: HWND, layout: &Layout, active: Arc<AtomicBool>) -> Result<()> {
        self.worker = Some(motion::Worker::start(
            self.overlay,
            game,
            layout.clone(),
            self.area.clone(),
            active,
        )?);
        Ok(())
    }

    pub fn finished(&self) -> bool {
        self.worker.as_ref().is_some_and(motion::Worker::finished)
    }
}

impl CursorLayer {
    fn new() -> Result<Self> {
        Ok(Self {
            hwnd: cursor_layer()?,
            guards: Vec::new(),
            icon: HCURSOR::default(),
            hotspot: POINT::default(),
            shown_at: None,
        })
    }

    fn update(&mut self, overlay: HWND, game: HWND, layout: &Layout, bounds: RECT) -> Result<bool> {
        let mut info = CURSORINFO {
            cbSize: std::mem::size_of::<CURSORINFO>() as u32,
            ..Default::default()
        };
        unsafe {
            GetCursorInfo(&mut info)?;
            let p = info.ptScreenPos;
            let mut clip = RECT::default();
            GetClipCursor(&mut clip)?;
            if !contains(bounds, p)
                || GetForegroundWindow() != game
                || intersection(bounds, clip) != Some(clip)
            {
                return Ok(false);
            }
            // End scaling when a foreign window covers the input point.
            // Child windows (including WebView2) are part of the same root.
            let hit = GetAncestor(WindowFromPoint(p), GA_ROOT);
            if hit != game
                && hit != HWND::default()
                && hit != self.hwnd
                && hit != overlay
                && !self.guards.iter().any(|guard| guard.0 == hit)
            {
                return Ok(false);
            }
            if info.flags != CURSOR_SHOWING || info.hCursor.0 == 0 {
                if self.shown_at.take().is_some() {
                    let _ = ShowWindow(self.hwnd, SW_HIDE);
                }
                return Ok(true);
            }
            if self.icon != info.hCursor {
                self.hotspot = draw_pointer(self.hwnd, info.hCursor)
                    .or_else(|_| draw_pointer(self.hwnd, LoadCursorW(None, IDC_ARROW)?))?;
                self.icon = info.hCursor;
                self.shown_at = None;
            }
            if self.shown_at != Some(p) {
                let pos = layout.project(p);
                let (order, flags) = if self.shown_at.is_some() {
                    (HWND::default(), SWP_NOZORDER)
                } else {
                    (HWND_TOPMOST, SWP_SHOWWINDOW)
                };
                SetWindowPos(
                    self.hwnd,
                    order,
                    pos.x - self.hotspot.x,
                    pos.y - self.hotspot.y,
                    0,
                    0,
                    flags | SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOSENDCHANGING,
                )?;
                self.shown_at = Some(p);
            }
            Ok(true)
        }
    }
}

impl Drop for CursorLayer {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.hwnd);
        }
    }
}

impl Drop for Pointer {
    fn drop(&mut self) {
        // Hide on the owner thread before releasing input or waiting for the
        // cursor thread. The worker can also cloak a stalled renderer.
        unsafe {
            let _ = ShowWindow(self.overlay, SW_HIDE);
        }
        drop(self.worker.take());
        release_pointer();
        unsafe {
            let _ = MagUninitialize();
        }
    }
}

// Draw onto black and white to recover premultiplied alpha even for legacy
// AND/XOR cursors. Cache the result until Windows changes the cursor handle.
fn draw_pointer(hwnd: HWND, icon: HCURSOR) -> Result<POINT> {
    unsafe {
        let mut info = ICONINFO::default();
        GetIconInfo(icon, &mut info)?;
        let mut mask = BITMAP::default();
        let got = GetObjectW(
            info.hbmMask,
            std::mem::size_of::<BITMAP>() as i32,
            Some(std::ptr::addr_of_mut!(mask).cast()),
        );
        let _ = DeleteObject(info.hbmMask);
        let monochrome = info.hbmColor.0 == 0;
        if !monochrome {
            let _ = DeleteObject(info.hbmColor);
        }
        let (w, h) = (
            mask.bmWidth,
            if monochrome {
                mask.bmHeight / 2
            } else {
                mask.bmHeight
            },
        );
        ensure!(
            got > 0 && (1..=512).contains(&w) && (1..=512).contains(&h),
            "invalid pointer size"
        );
        let fmt = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -2 * h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = std::ptr::null_mut();
        let dib = CreateDIBSection(None, &fmt, DIB_RGB_COLORS, &mut bits, None, 0)?;
        let dc = CreateCompatibleDC(None);
        let old = SelectObject(dc, dib);
        let paint = || -> Result<()> {
            ensure!(
                old.0 != 0 && old.0 != -1 && !bits.is_null(),
                "invalid pointer bitmap"
            );
            let n = (w * h) as usize;
            std::ptr::write_bytes(bits.cast::<u32>(), 0, n);
            std::ptr::write_bytes(bits.cast::<u32>().add(n), 255, n);
            DrawIconEx(dc, 0, 0, icon, w, h, 0, None, DI_NORMAL)?;
            DrawIconEx(dc, 0, h, icon, w, h, 0, None, DI_NORMAL)?;
            GdiFlush().ok()?;
            let pixels = std::slice::from_raw_parts_mut(bits.cast::<u32>(), n * 2);
            let (black, white) = pixels.split_at_mut(n);
            for (b, a) in black.iter_mut().zip(white) {
                let alpha = 255 - (*a & 255).saturating_sub(*b & 255);
                *b = (*b & 0xffffff) | (alpha << 24);
            }
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: 255,
                AlphaFormat: AC_SRC_ALPHA as u8,
            };
            UpdateLayeredWindow(
                hwnd,
                None,
                None,
                Some(&SIZE { cx: w, cy: h }),
                dc,
                Some(&POINT::default()),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            )?;
            Ok(())
        };
        let result = paint();
        let _ = SelectObject(dc, old);
        let _ = DeleteDC(dc);
        let _ = DeleteObject(dib);
        result?;
        Ok(POINT {
            x: info.xHotspot as i32,
            y: info.yHotspot as i32,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires Win32 window classes and a GDI display device"]
    fn transparent_layers_and_cursor_shape_without_activation() -> Result<()> {
        use super::super::overlay::Overlay;
        let overlay = Overlay::new(RECT {
            left: 0,
            top: 0,
            right: 96,
            bottom: 64,
        })?;
        let layer = CursorLayer::new()?;
        let sprite = layer.hwnd;
        unsafe {
            for hwnd in [overlay.0, sprite] {
                let style = WINDOW_EX_STYLE(GetWindowLongW(hwnd, GWL_EXSTYLE) as u32);
                ensure!(style.contains(WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE));
                ensure!(!IsWindowVisible(hwnd).as_bool());
            }
            for icon in [IDC_ARROW, IDC_HAND, IDC_IBEAM] {
                let anchor = draw_pointer(sprite, LoadCursorW(None, icon)?)?;
                let mut rect = RECT::default();
                GetWindowRect(sprite, &mut rect)?;
                ensure!((0..rect.right - rect.left).contains(&anchor.x));
                ensure!((0..rect.bottom - rect.top).contains(&anchor.y));
            }
            ensure!(!IsWindowVisible(sprite).as_bool());
        }
        Ok(())
    }

    #[test]
    fn pointer_never_expands_a_game_clip() {
        let client = RECT {
            left: -1100,
            top: 10,
            right: -300,
            bottom: 610,
        };
        let prior = RECT {
            left: -1000,
            top: 0,
            right: -800,
            bottom: 555,
        };
        let r = intersection(prior, client).unwrap();
        assert_eq!(r, RECT { top: 10, ..prior });
        assert!(contains(r, POINT { x: -1000, y: 10 }));
        assert!(!contains(r, POINT { x: -800, y: 554 }));
        assert!(intersection(
            RECT {
                left: -300,
                right: 100,
                ..client
            },
            client
        )
        .is_none());
    }
}

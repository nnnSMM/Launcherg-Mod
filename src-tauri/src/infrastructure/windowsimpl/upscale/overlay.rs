use anyhow::{ensure, Result};
use windows::{
    core::{w, Error, PCWSTR},
    Graphics::SizeInt32,
    Win32::{
        Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::{
            Direct3D11::{D3D11_BOX, D3D11_VIEWPORT},
            Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
            Gdi::{
                ClientToScreen, GetMonitorInfoW, MonitorFromWindow, MONITORINFO,
                MONITOR_DEFAULTTONULL,
            },
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::*,
    },
};

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Layout {
    pub screen: RECT,
    pub client: RECT,
    // Output coordinates are relative to the overlay, even on a secondary monitor.
    pub content: RECT,
}

impl Layout {
    pub fn measure(game: HWND) -> Result<Self> {
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let mut client = RECT::default();
        let mut origin = POINT::default();
        unsafe {
            GetMonitorInfoW(MonitorFromWindow(game, MONITOR_DEFAULTTONULL), &mut info).ok()?;
            GetClientRect(game, &mut client)?;
            ClientToScreen(game, &mut origin).ok()?;
        }
        client.left = origin.x;
        client.top = origin.y;
        client.right += origin.x;
        client.bottom += origin.y;
        Self::fit(info.rcMonitor, client)
    }

    pub fn fit(screen: RECT, client: RECT) -> Result<Self> {
        let (w, h) = (client.right - client.left, client.bottom - client.top);
        let (sw, sh) = (screen.right - screen.left, screen.bottom - screen.top);
        ensure!(
            w > 0 && h > 0 && sw > 0 && sh > 0 && w <= 8192 && h <= 8192,
            "invalid monitor or capture dimensions"
        );
        let factor = (sw as f64 / w as f64).min(sh as f64 / h as f64);
        let (dw, dh) = (
            (w as f64 * factor).round().max(1.) as i32,
            (h as f64 * factor).round().max(1.) as i32,
        );
        let (left, top) = ((sw - dw) / 2, (sh - dh) / 2);
        let content = RECT {
            left,
            top,
            right: left + dw,
            bottom: top + dh,
        };
        Ok(Self {
            screen,
            client,
            content,
        })
    }

    pub fn viewport(&self) -> D3D11_VIEWPORT {
        let r = self.content;
        D3D11_VIEWPORT {
            TopLeftX: r.left as f32,
            TopLeftY: r.top as f32,
            Width: (r.right - r.left) as f32,
            Height: (r.bottom - r.top) as f32,
            MinDepth: 0.0,
            MaxDepth: 1.0,
        }
    }

    // Include the footprint of linear sampling. Round outwards in physical
    // screen pixels, including for fractional scale factors and letterboxing.
    pub fn damage(&self, [x, y, r, b]: [u32; 4]) -> Option<RECT> {
        let c = self.content;
        let w = self.client.right - self.client.left;
        let h = self.client.bottom - self.client.top;
        let dw = c.right - c.left;
        let dh = c.bottom - c.top;
        let rect = RECT {
            left: c.left + x.saturating_sub(1) as i32 * dw / w,
            top: c.top + y.saturating_sub(1) as i32 * dh / h,
            right: c.left + (((r + 1) as i32).min(w) * dw + w - 1) / w,
            bottom: c.top + (((b + 1) as i32).min(h) * dh + h - 1) / h,
        };
        (rect != c).then_some(rect)
    }

    pub fn crop(&self, game: HWND, size: SizeInt32) -> Result<D3D11_BOX> {
        let mut bounds = RECT::default();
        // WGC normally excludes the invisible resize border. Some window styles
        // expose the full window instead. Only copy when the extent is known.
        let matches = |r: RECT| r.right - r.left == size.Width && r.bottom - r.top == size.Height;
        unsafe {
            if DwmGetWindowAttribute(
                game,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                std::ptr::addr_of_mut!(bounds).cast(),
                std::mem::size_of::<RECT>() as u32,
            )
            .is_err()
                || !matches(bounds)
            {
                GetWindowRect(game, &mut bounds)?;
                if !matches(bounds) && matches(self.client) {
                    bounds = self.client;
                }
            }
        }
        let c = self.client;
        ensure!(
            matches(bounds)
                && c.left >= bounds.left
                && c.top >= bounds.top
                && c.right <= bounds.right
                && c.bottom <= bounds.bottom,
            "inconsistent capture bounds"
        );
        Ok(D3D11_BOX {
            left: (c.left - bounds.left) as u32,
            top: (c.top - bounds.top) as u32,
            right: (c.right - bounds.left) as u32,
            bottom: (c.bottom - bounds.top) as u32,
            front: 0,
            back: 1,
        })
    }

    pub fn map(&self, point: POINT, clamp: bool) -> Option<POINT> {
        let (r, c) = (self.content, self.client);
        let x = point.x - self.screen.left - r.left;
        let y = point.y - self.screen.top - r.top;
        if !clamp && (!(0..r.right - r.left).contains(&x) || !(0..r.bottom - r.top).contains(&y)) {
            return None;
        }
        Some(POINT {
            x: c.left + map_axis(x, r.right - r.left, c.right - c.left),
            y: c.top + map_axis(y, r.bottom - r.top, c.bottom - c.top),
        })
    }

    pub(super) fn project(&self, point: POINT) -> POINT {
        let (r, c) = (self.content, self.client);
        POINT {
            x: self.screen.left
                + r.left
                + map_axis(point.x - c.left, c.right - c.left, r.right - r.left),
            y: self.screen.top
                + r.top
                + map_axis(point.y - c.top, c.bottom - c.top, r.bottom - r.top),
        }
    }
}

// Preserve both end pixel centers, including at fractional scales.
fn map_axis(offset: i32, from: i32, to: i32) -> i32 {
    let span = i64::from((from - 1).max(1));
    let pos = i64::from(offset.clamp(0, from - 1));
    ((pos * i64::from(to - 1) + span / 2) / span) as i32
}

const CLASS: PCWSTR = w!("Launcherg.GameUpscale");

unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_NCHITTEST => {
            if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TRANSPARENT.0 != 0 {
                LRESULT(HTTRANSPARENT as isize)
            } else {
                LRESULT(HTCLIENT as isize)
            }
        }
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        WM_LBUTTONUP => {
            let memo = HWND(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
            if memo.0 != 0 && GetForegroundWindow() == memo {
                let _ = PostMessageW(memo, WM_CLOSE, WPARAM(0), LPARAM(0));
            }
            LRESULT(0)
        }
        WM_CLOSE | WM_DISPLAYCHANGE | WM_DPICHANGED => {
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, w, l),
    }
}

// Catch only a corner grip at the real (unscaled) input coordinates.
// A zero-alpha or WS_EX_TRANSPARENT window would forward the click.
// Keep this nonactivating window behind the visible fullscreen surface.
pub(super) struct GripGuard(pub HWND);

impl GripGuard {
    pub fn for_memo(overlay: HWND, screen: RECT, memo: HWND) -> Result<Self> {
        let shield = Self::new(overlay, screen)?;
        unsafe {
            SetWindowLongPtrW(shield.0, GWLP_USERDATA, memo.0);
        }
        Ok(shield)
    }

    pub fn new(overlay: HWND, r: RECT) -> Result<Self> {
        unsafe {
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_LAYERED,
                CLASS,
                None,
                WS_POPUP,
                r.left,
                r.top,
                r.right - r.left,
                r.bottom - r.top,
                None,
                None,
                HINSTANCE(GetModuleHandleW(None)?.0),
                None,
            );
            if hwnd.0 == 0 {
                return Err(Error::from_win32().into());
            }
            let guard = Self(hwnd);
            SetLayeredWindowAttributes(hwnd, COLORREF(0), 1, LWA_ALPHA)?;
            SetWindowPos(
                hwnd,
                overlay,
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
            )?;
            Ok(guard)
        }
    }
}

impl Drop for GripGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}

pub(super) struct Overlay(pub HWND, HINSTANCE);

impl Overlay {
    pub fn new(r: RECT) -> Result<Self> {
        unsafe {
            let instance = HINSTANCE(GetModuleHandleW(None)?.0);
            let class = WNDCLASSW {
                hInstance: instance,
                lpszClassName: CLASS,
                lpfnWndProc: Some(window_proc),
                hCursor: LoadCursorW(None, IDC_ARROW)?,
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 {
                return Err(Error::from_win32().into());
            }
            let window = Self(
                CreateWindowExW(
                    // A layered transparent window lets Windows hit-test the actual
                    // source, including WebView2, child HWNDs and captured drags.
                    WS_EX_TOOLWINDOW
                        | WS_EX_NOACTIVATE
                        | WS_EX_TOPMOST
                        | WS_EX_LAYERED
                        | WS_EX_TRANSPARENT
                        | WS_EX_NOREDIRECTIONBITMAP,
                    CLASS,
                    w!("Launcherg 超解像"),
                    WS_POPUP,
                    r.left,
                    r.top,
                    r.right - r.left,
                    r.bottom - r.top,
                    None,
                    None,
                    instance,
                    None,
                ),
                instance,
            );
            if window.0 == HWND::default() {
                return Err(Error::from_win32().into());
            }
            SetLayeredWindowAttributes(window.0, COLORREF(0), 255, LWA_ALPHA)?;
            Ok(window)
        }
    }

    pub fn pump(&self) -> bool {
        let mut msg = MSG::default();
        unsafe {
            for _ in 0..64 {
                if !PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    break;
                }
                if msg.message == WM_QUIT {
                    return false;
                }
                DispatchMessageW(&msg);
            }
        }
        true
    }
}

impl Drop for Overlay {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.0);
            let _ = UnregisterClassW(CLASS, self.1);
        }
    }
}

#[test]
fn pointer_round_trips_on_a_fractionally_scaled_secondary_display() {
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
    for x in 0..800 {
        let p = POINT {
            x: client.left + x,
            y: client.top + x % 600,
        };
        assert_eq!(layout.map(layout.project(p), false), Some(p));
    }
    assert_eq!(
        layout.project(POINT {
            x: client.left,
            y: client.top
        }),
        POINT { x: -1680, y: -100 }
    );
    assert_eq!(
        layout.project(POINT {
            x: client.right - 1,
            y: client.bottom - 1
        }),
        POINT { x: -241, y: 979 }
    );
}

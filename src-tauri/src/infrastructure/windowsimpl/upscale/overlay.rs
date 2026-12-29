use anyhow::{ensure, Result};
use windows::{
    core::{w, Error, PCWSTR},
    Graphics::SizeInt32,
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::{
            Direct3D11::{D3D11_BOX, D3D11_VIEWPORT},
            Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
            Gdi::{
                ClientToScreen, GetMonitorInfoW, MonitorFromWindow, MONITORINFO,
                MONITOR_DEFAULTTONULL,
            },
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::{HiDpi::PhysicalToLogicalPointForPerMonitorDPI, WindowsAndMessaging::*},
    },
};

#[derive(Debug, PartialEq)]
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

    pub fn map(&self, point: POINT, release: bool) -> Option<POINT> {
        let (r, c) = (self.content, self.client);
        let (w, h) = (r.right - r.left, r.bottom - r.top);
        let x = point.x - self.screen.left - r.left;
        let y = point.y - self.screen.top - r.top;
        if !release && (!(0..w).contains(&x) || !(0..h).contains(&y)) {
            return None;
        }
        // Map the first and last pixel centres exactly, including at
        // fractional scale and when releasing a drag over a black bar.
        let map_axis = |offset: i32, display: i32, source: i32| {
            let span = i64::from((display - 1).max(1));
            let pos = i64::from(offset.clamp(0, display - 1));
            ((pos * i64::from(source - 1) + span / 2) / span) as i32
        };
        Some(POINT {
            x: c.left + map_axis(x, w, c.right - c.left),
            y: c.top + map_axis(y, h, c.bottom - c.top),
        })
    }

    fn mouse_point(&self, msg: &MSG, pressed: &mut u8) -> Option<POINT> {
        let button = match msg.message {
            WM_LBUTTONDOWN | WM_LBUTTONUP => 1,
            WM_RBUTTONDOWN | WM_RBUTTONUP => 2,
            WM_MBUTTONDOWN | WM_MBUTTONUP => 4,
            WM_XBUTTONDOWN | WM_XBUTTONUP if msg.wParam.0 >> 16 == 1 => 8,
            WM_XBUTTONDOWN | WM_XBUTTONUP => 16,
            _ => 0,
        };
        if matches!(
            msg.message,
            WM_LBUTTONUP | WM_RBUTTONUP | WM_MBUTTONUP | WM_XBUTTONUP
        ) {
            if *pressed & button == 0 {
                return None;
            }
            *pressed &= !button;
            return self.map(msg.pt, true);
        }
        *pressed &= !button;
        let point = self.map(msg.pt, false)?;
        *pressed |= button;
        Some(point)
    }

    pub(super) fn forward(&self, game: HWND, msg: &MSG, pressed: &mut u8) -> Result<()> {
        let Some(mut p) = self.mouse_point(msg, pressed) else {
            return Ok(());
        };
        let mut origin = POINT {
            x: self.client.left,
            y: self.client.top,
        };
        unsafe {
            PhysicalToLogicalPointForPerMonitorDPI(game, &mut p).ok()?;
            if !matches!(msg.message, WM_MOUSEWHEEL | WM_MOUSEHWHEEL) {
                PhysicalToLogicalPointForPerMonitorDPI(game, &mut origin).ok()?;
                p.x -= origin.x;
                p.y -= origin.y;
            }
            let coords = LPARAM(((p.y as u16 as u32) << 16 | p.x as u16 as u32) as isize);
            PostMessageW(game, msg.message, msg.wParam, coords)?;
        }
        Ok(())
    }
}

const CLASS: PCWSTR = w!("Launcherg.GameUpscale");

unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        WM_CLOSE | WM_DISPLAYCHANGE | WM_DPICHANGED => {
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, w, l),
    }
}

pub(super) struct Overlay(pub HWND, HINSTANCE, u8);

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
                    WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST,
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
                0,
            );
            if window.0 == HWND::default() {
                return Err(Error::from_win32().into());
            }
            Ok(window)
        }
    }

    pub fn pump(&mut self, game: HWND, layout: &Layout) -> Result<bool> {
        let mut msg = MSG::default();
        unsafe {
            for _ in 0..64 {
                if !PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    break;
                }
                if msg.message == WM_QUIT || GetForegroundWindow() != game {
                    return Ok(false);
                }
                if msg.hwnd == self.0 && (WM_MOUSEFIRST..=WM_MOUSELAST).contains(&msg.message) {
                    layout.forward(game, &msg, &mut self.2)?;
                } else {
                    DispatchMessageW(&msg);
                }
            }
        }
        Ok(true)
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
fn bar_clicks_never_forward_an_orphan_release() {
    let screen = RECT {
        right: 1920,
        bottom: 1080,
        ..Default::default()
    };
    let client = RECT {
        right: 800,
        bottom: 600,
        ..Default::default()
    };
    let layout = Layout::fit(screen, client).unwrap();
    let mut pressed = 0;
    let mut event = |message, x, extra| {
        layout.mouse_point(
            &MSG {
                message,
                pt: POINT { x, y: 0 },
                wParam: WPARAM(extra << 16),
                ..Default::default()
            },
            &mut pressed,
        )
    };
    assert!(event(WM_LBUTTONDOWN, 0, 0usize).is_none());
    assert!(event(WM_LBUTTONUP, 0, 0).is_none());
    assert!(event(WM_XBUTTONDOWN, 240, 1).is_some());
    assert!(event(WM_XBUTTONUP, 0, 2).is_none());
    assert_eq!(event(WM_XBUTTONUP, 0, 1), Some(POINT::default()));
    assert!(event(WM_XBUTTONUP, 300, 1).is_none());
}

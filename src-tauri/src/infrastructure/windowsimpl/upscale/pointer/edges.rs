//! Some borderless windows put resize handles *inside* GetClientRect.
//! Probe them once before displaying the overlay. Never change the source's
//! style or send synthetic mouse buttons.
use std::time::{Duration, Instant};
use windows::Win32::{
    Foundation::{HWND, LPARAM, POINT, RECT, WPARAM},
    UI::{
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        WindowsAndMessaging::*,
    },
};

fn is_resize(hit: u32) -> bool {
    matches!(hit, HTGROWBOX | HTSIZEFIRST..=HTSIZELAST)
}

fn probe(hwnd: HWND, p: POINT) -> Option<bool> {
    let coords = (p.x as u16 as u32) | ((p.y as u16 as u32) << 16);
    let mut hit = 0;
    let success = unsafe {
        SendMessageTimeoutW(
            hwnd,
            WM_NCHITTEST,
            WPARAM(0),
            LPARAM(coords as isize),
            SMTO_BLOCK | SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT,
            3,
            Some(&mut hit),
        )
    };
    (success.0 != 0).then(|| is_resize(hit as u32))
}

// Find the first usable pixel. A known normal client edge loses no pixels.
// Limit both depth and the number of calls for unresponsive or unusual windows.
fn depth(limit: i32, fallback: i32, mut resize: impl FnMut(i32) -> Option<bool>) -> i32 {
    let fallback = fallback.clamp(0, limit);
    match resize(0) {
        Some(false) => return 0,
        None => return fallback,
        Some(true) => {}
    }
    let (mut lo, mut hi) = (0, limit);
    while hi - lo > 1 {
        let mid = (lo + hi) / 2;
        match resize(mid) {
            Some(true) => lo = mid,
            Some(false) => hi = mid,
            None => return fallback.clamp(lo + 1, hi),
        }
    }
    hi
}

#[derive(Clone, Debug)]
pub(super) struct Area {
    pub clip: RECT,
    pub corners: Vec<RECT>,
}

fn usable_rect(
    r: RECT,
    frame: i32,
    fallback: RECT,
    mut resize: impl FnMut(POINT) -> Option<bool>,
) -> Area {
    let w = r.right - r.left;
    let h = r.bottom - r.top;
    let (cx, cy) = (r.left + w / 2, r.top + h / 2);
    let x_limit = (w / 4).min(4 * frame);
    let y_limit = (h / 4).min(4 * frame);
    let result = RECT {
        left: r.left
            + depth(x_limit, fallback.left - r.left, |d| {
                resize(POINT {
                    x: r.left + d,
                    y: cy,
                })
            }),
        right: r.right
            - depth(x_limit, r.right - fallback.right, |d| {
                resize(POINT {
                    x: r.right - 1 - d,
                    y: cy,
                })
            }),
        top: r.top
            + depth(y_limit, fallback.top - r.top, |d| {
                resize(POINT {
                    x: cx,
                    y: r.top + d,
                })
            }),
        bottom: r.bottom
            - depth(y_limit, r.bottom - fallback.bottom, |d| {
                resize(POINT {
                    x: cx,
                    y: r.bottom - 1 - d,
                })
            }),
    };
    // A corner-only grip cannot be represented by ClipCursor. Block just
    // its rectangle so controls on the same row and column stay accessible.
    let mut corners = Vec::new();
    for (x, dx) in [(result.left, 1), (result.right - 1, -1)] {
        for (y, dy) in [(result.top, 1), (result.bottom - 1, -1)] {
            if resize(POINT { x, y }) != Some(true) {
                continue;
            }
            let width = depth(x_limit, 2 * frame, |d| {
                if d == 0 {
                    Some(true)
                } else {
                    resize(POINT { x: x + d * dx, y })
                }
            });
            let height = depth(y_limit, 2 * frame, |d| {
                if d == 0 {
                    Some(true)
                } else {
                    resize(POINT { x, y: y + d * dy })
                }
            });
            if width > 0 && height > 0 {
                let left = if dx > 0 { x } else { x + 1 - width };
                let top = if dy > 0 { y } else { y + 1 - height };
                corners.push(RECT {
                    left,
                    top,
                    right: left + width,
                    bottom: top + height,
                });
            }
        }
    }
    Area {
        clip: result,
        corners,
    }
}

pub(super) fn interactive_bounds(game: HWND, client: RECT) -> Area {
    unsafe {
        if IsZoomed(game).as_bool() {
            return Area {
                clip: client,
                corners: Vec::new(),
            };
        }
        let dpi = GetDpiForWindow(game).max(96);
        let frame = (GetSystemMetricsForDpi(SM_CXFRAME, dpi)
            + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi))
        .max(1);
        let mut fallback = client;
        if GetWindowLongW(game, GWL_STYLE) as u32 & WS_SIZEBOX.0 != 0 {
            let _ = GetWindowRect(game, &mut fallback);
            fallback.left += frame;
            fallback.right -= frame;
            fallback.top += frame;
            fallback.bottom -= frame;
        }

        let deadline = Instant::now() + Duration::from_millis(12);
        usable_rect(client, frame, fallback, |p| {
            if Instant::now() >= deadline {
                return None;
            }
            // A WebView host can use a separate transparent child for sizing.
            if probe(game, p)? {
                return Some(true);
            }
            let child = WindowFromPoint(p);
            if child != game && IsChild(game, child).as_bool() {
                return probe(child, p);
            }
            Some(false)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const CLIENT: RECT = RECT {
        left: -1100,
        top: 10,
        right: -300,
        bottom: 610,
    };

    #[test]
    fn excludes_each_resize_strip_and_preserves_native_client_edges() {
        let safe = usable_rect(CLIENT, 8, CLIENT, |p| {
            Some(p.x < -1096 || p.x >= -306 || p.y <= 14 || p.y >= 602)
        });
        assert!(safe.corners.is_empty());
        assert_eq!(
            safe.clip,
            RECT {
                left: -1096,
                top: 15,
                right: -306,
                bottom: 602
            }
        );
        assert_eq!(usable_rect(CLIENT, 8, CLIENT, |_| Some(false)).clip, CLIENT);
        for hit in [HTCLIENT, HTCAPTION, HTCLOSE, HTMINBUTTON, HTMAXBUTTON] {
            assert!(!is_resize(hit));
        }
        for hit in [HTLEFT, HTTOPRIGHT, HTBOTTOMRIGHT, HTGROWBOX] {
            assert!(is_resize(hit));
        }
    }

    #[test]
    fn detects_corner_only_grip_and_limits_timeout_fallback() {
        let safe = usable_rect(CLIENT, 8, CLIENT, |p| Some(p.x >= -316 && p.y >= 594));
        assert_eq!(safe.clip, CLIENT);
        assert_eq!(
            safe.corners,
            [RECT {
                left: -316,
                top: 594,
                ..CLIENT
            }]
        );
        let usable = |p| {
            super::super::contains(safe.clip, p)
                && !safe.corners.iter().any(|r| super::super::contains(*r, p))
        };
        assert!(usable(POINT { x: -317, y: 609 }));
        assert!(usable(POINT { x: -301, y: 593 }));
        assert!(!usable(POINT { x: -301, y: 609 }));
        let tiny = RECT {
            left: 0,
            top: 0,
            right: 4,
            bottom: 2,
        };
        let safe = usable_rect(
            tiny,
            12,
            RECT {
                left: 10,
                top: 10,
                right: -6,
                bottom: -8,
            },
            |_| None,
        );
        assert_eq!(
            safe.clip,
            RECT {
                left: 1,
                right: 3,
                ..tiny
            }
        );
    }
}

//! Cursor sampling must not wait for WGC, D3D readback, Present or the game's FPS.
use super::{
    super::live::{Display, Focus},
    edges::Area,
    CursorLayer, GripGuard,
};
use anyhow::{ensure, Result};
use std::{
    sync::{atomic::Ordering, Arc},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{CloseHandle, BOOL, HANDLE, POINT, WAIT_FAILED, WAIT_OBJECT_0},
    Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CLOAK},
    System::Threading::{
        CreateEventW, CreateWaitableTimerExW, SetEvent, SetWaitableTimer,
        CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, SYNCHRONIZATION_SYNCHRONIZE, TIMER_MODIFY_STATE,
    },
    UI::{
        HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
        WindowsAndMessaging::*,
    },
};

struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

pub(super) struct Worker {
    stop: Handle,
    thread: Option<JoinHandle<()>>,
}

impl Worker {
    pub fn start(display: Arc<Display>, area: Area) -> Result<Self> {
        let stop = Handle(unsafe { CreateEventW(None, true, false, None)? });
        let event = stop.0;
        let overlay = display.overlay;
        let thread = thread::Builder::new()
            .name("upscale-cursor".into())
            .spawn(move || {
                if let Err(error) = follow(event, &display, area) {
                    log::warn!("Cursor tracking stopped: {error:#}");
                }
                // Present may be blocking the owner thread during Alt+Tab or
                // a second hotkey. Hide the stale image before unconfined clicks.
                unsafe {
                    let cloak = BOOL(1);
                    if !IsWindowVisible(overlay).as_bool()
                        || DwmSetWindowAttribute(
                            overlay,
                            DWMWA_CLOAK,
                            std::ptr::addr_of!(cloak).cast(),
                            std::mem::size_of::<BOOL>() as u32,
                        )
                        .is_ok()
                    {
                        super::release_pointer();
                    } else {
                        // Pointer::drop hides the overlay and restores input on the owner.
                        let _ = ShowWindowAsync(overlay, SW_HIDE);
                    }
                }
            })?;
        Ok(Self {
            stop,
            thread: Some(thread),
        })
    }

    pub fn finished(&self) -> bool {
        self.thread.as_ref().is_some_and(JoinHandle::is_finished)
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        unsafe {
            let _ = SetEvent(self.stop.0);
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

// Use a local one-shot deadline. No process-wide timer resolution change,
// raw input registration or accumulated queue of old mouse positions.
struct Clock {
    stop: HANDLE,
    timer: Option<Handle>,
}

impl Clock {
    fn new(stop: HANDLE) -> Self {
        let timer = unsafe {
            CreateWaitableTimerExW(
                None,
                None,
                CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,
                (TIMER_MODIFY_STATE | SYNCHRONIZATION_SYNCHRONIZE).0,
            )
        }
        .ok()
        .map(Handle);
        Self { stop, timer }
    }

    fn wait(&self, delay_ms: u32) -> Result<bool> {
        unsafe {
            let timer = self.timer.as_ref().filter(|t| {
                let due = -(delay_ms as i64) * 10_000;
                SetWaitableTimer(t.0, &due, 0, None, None, false).is_ok()
            });
            let result = if let Some(t) = timer {
                MsgWaitForMultipleObjectsEx(
                    Some(&[self.stop, t.0]),
                    32,
                    QS_ALLINPUT,
                    MWMO_INPUTAVAILABLE,
                )
            } else {
                MsgWaitForMultipleObjectsEx(
                    Some(&[self.stop]),
                    delay_ms,
                    QS_ALLINPUT,
                    MWMO_INPUTAVAILABLE,
                )
            };
            ensure!(result != WAIT_FAILED, "cursor wait failed");
            Ok(result != WAIT_OBJECT_0)
        }
    }
}

fn follow(stop: HANDLE, display: &Display, area: Area) -> Result<()> {
    unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let (overlay, game, layout) = (display.overlay, display.game, &display.layout);
    let mut shield = None;
    let mut cursor = CursorLayer::new()?;
    for corner in area.corners {
        cursor.guards.push(GripGuard::new(overlay, corner)?);
    }
    let clock = Clock::new(stop);
    let mut last_move = Instant::now();
    while display.enabled.load(Ordering::Acquire) {
        let mut msg = MSG::default();
        unsafe {
            // Service the layered window on its owning thread.
            for _ in 0..32 {
                if !PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    break;
                }
                if msg.message == WM_QUIT {
                    return Ok(());
                }
                DispatchMessageW(&msg);
            }
        }
        let state = display.focus();
        match state {
            Focus::Lost => break,
            Focus::Switching => {
                if !clock.wait(1)? {
                    break;
                }
                continue;
            }
            _ => {}
        }
        if let Focus::Memo(memo) = state {
            if shield.is_none() {
                // The memo is a real WebView above the scaled picture. Stop
                // projecting the mouse and catch outside clicks before they
                // reach the unscaled game or a window underneath.
                let blocker = GripGuard::for_memo(overlay, layout.screen, memo)?;
                let mut pos = POINT::default();
                unsafe {
                    GetCursorPos(&mut pos)?;
                    let _ = ShowWindow(cursor.hwnd, SW_HIDE);
                }
                cursor.shown_at = None;
                super::release_pointer();
                if display.focus() == Focus::Memo(memo) {
                    let pos = layout.project(pos);
                    unsafe {
                        SetCursorPos(pos.x, pos.y)?;
                    }
                }
                shield = Some(blocker);
            }
            if !clock.wait(8)? {
                break;
            }
            continue;
        }
        if shield.is_some() {
            super::acquire(
                game,
                layout,
                area.clip,
                || display.enabled.load(Ordering::Acquire),
                true,
            )?;
            drop(shield.take());
        }
        let previous = cursor.shown_at;
        if !cursor.update(overlay, game, layout, area.clip)? {
            if display.memo().0 != 0 {
                continue;
            }
            break;
        }
        if previous != cursor.shown_at {
            last_move = Instant::now();
        }
        let moving = last_move.elapsed() < Duration::from_millis(120);
        if !clock.wait(if moving { 1 } else { 8 })? {
            break;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_interrupts_a_pending_cursor_wait() -> Result<()> {
        let event = Handle(unsafe { CreateEventW(None, true, false, None)? });
        let clock = Clock::new(event.0);
        unsafe {
            SetEvent(event.0)?;
        }
        assert!(!clock.wait(8)?);
        Ok(())
    }

    #[test]
    #[ignore = "local wait timing only, no mouse or visible window"]
    fn cursor_wait_intervals() -> Result<()> {
        let event = Handle(unsafe { CreateEventW(None, true, false, None)? });
        let clock = Clock::new(event.0);
        println!("high resolution timer: {}", clock.timer.is_some());
        for fast in [false, true] {
            let mut times = Vec::new();
            for _ in 0..256 {
                let before = Instant::now();
                if fast {
                    ensure!(clock.wait(1)?);
                } else {
                    unsafe {
                        MsgWaitForMultipleObjectsEx(None, 8, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
                    }
                }
                times.push(before.elapsed().as_secs_f64() * 1000.);
            }
            times.sort_by(f64::total_cmp);
            println!(
                "cursor wait fast={fast} n={} p50={:.3}ms p95={:.3}ms",
                times.len(),
                times[127],
                times[243]
            );
        }
        Ok(())
    }
}

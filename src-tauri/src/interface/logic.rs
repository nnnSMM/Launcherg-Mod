use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "windows")]
use windows::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow},
};

use super::module::{Modules, ModulesExt};
use crate::usecase::game_tracker::hide_pause_overlay;

static PAUSE_FOREGROUND_WINDOW: OnceLock<Mutex<Option<isize>>> = OnceLock::new();

fn foreground_window_slot() -> &'static Mutex<Option<isize>> {
    PAUSE_FOREGROUND_WINDOW.get_or_init(|| Mutex::new(None))
}

#[cfg(target_os = "windows")]
fn remember_foreground_window() {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0 == 0 {
        return;
    }
    if let Ok(mut slot) = foreground_window_slot().lock() {
        *slot = Some(hwnd.0);
    }
}

#[cfg(not(target_os = "windows"))]
fn remember_foreground_window() {}

#[cfg(target_os = "windows")]
fn restore_foreground_window() {
    let hwnd = foreground_window_slot()
        .lock()
        .ok()
        .and_then(|mut slot| slot.take());
    if let Some(hwnd) = hwnd {
        if hwnd != 0 {
            let _ = unsafe { SetForegroundWindow(HWND(hwnd)) };
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn restore_foreground_window() {}

pub fn toggle_pause_and_notify(app: &AppHandle, modules: &Modules) -> anyhow::Result<bool> {
    let pause_toggle = modules
        .pause_manager()
        .toggle()
        .map_err(|e| anyhow::anyhow!(e))?;
    apply_pause_transition(app, pause_toggle)
}

pub fn resume_pause_and_notify(app: &AppHandle, modules: &Modules) -> anyhow::Result<bool> {
    let pause_toggle = modules
        .pause_manager()
        .resume()
        .map_err(|e| anyhow::anyhow!(e))?;
    apply_pause_transition(app, pause_toggle)
}

fn apply_pause_transition(
    app: &AppHandle,
    pause_toggle: crate::usecase::pause_manager::PauseToggleGuard<'_>,
) -> anyhow::Result<bool> {
    let is_paused = pause_toggle.is_paused();

    if let Some(window) = app.get_webview_window("overlay") {
        if is_paused {
            remember_foreground_window();
            if let Err(error) = window.show() {
                restore_foreground_window();
                pause_toggle.rollback();
                return Err(error.into());
            }
            window.set_focus()?;
        } else {
            if let Err(error) = hide_pause_overlay(app) {
                // Keep the internal state aligned with the still-visible overlay. The next
                // shortcut press can then retry the same resume transition.
                pause_toggle.rollback();
                return Err(error.into());
            }
            restore_foreground_window();
        }
    }
    app.emit("pause-toggled", is_paused)?;
    drop(pause_toggle);
    Ok(is_paused)
}

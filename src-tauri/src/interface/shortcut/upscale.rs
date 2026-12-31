use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, Weak,
};

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::Shortcut;

use crate::interface::{
    logic,
    module::{Modules, ModulesExt},
};
use crate::usecase::pause_manager::ShortcutRegistration;

fn target_fps(value: Option<u32>) -> u32 {
    value
        .filter(|fps| matches!(fps, 30 | 60 | 75 | 90 | 120 | 144 | 165 | 240))
        .unwrap_or(60)
}

#[derive(Default)]
pub(crate) struct UpscaleShortcut {
    pub binding: tokio::sync::RwLock<ShortcutRegistration>,
    pub warmup: crate::infrastructure::windowsimpl::upscale::Warmup,
    pub(crate) stopped: tokio::sync::Notify,
    worker: Mutex<Weak<AtomicBool>>,
}

impl UpscaleShortcut {
    pub(super) fn toggle(&self) -> Option<Arc<AtomicBool>> {
        let mut worker = self.worker.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(active) = worker.upgrade() {
            active.store(false, Ordering::Release);
            return None;
        }
        let active = Arc::new(AtomicBool::new(true));
        *worker = Arc::downgrade(&active);
        Some(active)
    }

    pub(crate) fn stop(&self) {
        self.stopped.notify_one();
        self.warmup.cancel();
        let worker = self.worker.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(active) = worker.upgrade() {
            active.store(false, Ordering::Release);
        }
        crate::infrastructure::windowsimpl::upscale::release_pointer();
    }
}

// Capture the target in the hotkey callback, before dispatching async work.
// A late task must never redirect the request to a newly focused window.
pub(crate) fn handle_key(app: &AppHandle, key: Shortcut) -> bool {
    let state = app.state::<UpscaleShortcut>();
    let Some(request) = state
        .binding
        .try_read()
        .ok()
        .and_then(|binding| (binding.active == Some(key)).then(|| state.toggle()))
    else {
        return false;
    };
    let Some(active) = request else { return true };
    let Some((hwnd, pid)) = logic::foreground_window() else {
        log::warn!("Upscale shortcut: no foreground window");
        let _ = app.emit_to("main", "game-launch-notice", (0, "UPSCALE_FAILED"));
        return true;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let modules = app.state::<Arc<Modules>>().inner().clone();
        start(&app, modules, active, hwnd, pid).await;
    });
    true
}

async fn start(
    app: &AppHandle,
    modules: Arc<Modules>,
    active: Arc<AtomicBool>,
    hwnd: isize,
    pid: u32,
) {
    let collection = modules.collection_use_case();
    let fps = collection
        .get_app_setting("upscale_fps".into())
        .await
        .ok()
        .flatten()
        .and_then(|s| s.parse().ok());
    let fps = target_fps(fps);
    let handle = app.clone();
    let result = std::thread::Builder::new()
        .name("game-upscale".into())
        .spawn(move || {
            let current = || {
                active.load(Ordering::Acquire)
                    && logic::foreground_window().is_some_and(|(front, _)| front == hwnd)
                    && logic::window_pid(windows::Win32::Foundation::HWND(hwnd)) == Some(pid)
            };
            if !current() {
                return;
            }
            let state = handle.state::<UpscaleShortcut>();
            let result = crate::infrastructure::windowsimpl::upscale::run(
                hwnd,
                "loop",
                fps,
                &state.warmup,
                active.clone(),
                || logic::window_pid(windows::Win32::Foundation::HWND(hwnd)) == Some(pid),
                || {
                    let _ = handle.emit_to(
                        "main",
                        "game-launch-notice",
                        (0, "UPSCALE_POINTER_LIMITED"),
                    );
                },
                || super::super::command::refresh_screenshot_notification(&handle),
            );
            super::super::command::refresh_screenshot_notification(&handle);
            if let Err(error) = result {
                if current() {
                    log::warn!("Upscaling stopped: {error:#}");
                    let _ = handle.emit_to("main", "game-launch-notice", (0, "UPSCALE_FAILED"));
                }
            }
        });
    if let Err(error) = result {
        log::warn!("Could not start upscaling: {error}");
        let _ = app.emit_to("main", "game-launch-notice", (0, "UPSCALE_FAILED"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upscale_toggle_cancels_pending_start_and_waits_for_cleanup() {
        let state = UpscaleShortcut::default();
        let first = state.toggle().unwrap();
        assert!(state.toggle().is_none());
        assert!(!first.load(Ordering::Acquire));
        assert!(state.toggle().is_none());
        drop(first);
        let next = state.toggle().unwrap();
        assert!(next.load(Ordering::Acquire));
        state.stop();
        assert!(!next.load(Ordering::Acquire));
    }

    #[test]
    fn common_fps_defaults_to_sixty_for_missing_or_unsupported_values() {
        assert_eq!(target_fps(Some(120)), 120);
        assert_eq!(target_fps(Some(999)), 60);
        assert_eq!(target_fps(None), 60);
    }
}

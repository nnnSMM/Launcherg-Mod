use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex, Weak,
};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::Shortcut;

use crate::interface::{
    logic,
    module::{Modules, ModulesExt},
};
use crate::usecase::pause_manager::{
    ProcessKey, ShortcutRegistration, TrackingOwner, TrackingSession,
};
use crate::usecase::process::CaptureTarget;

#[derive(Default, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Profile {
    model: Option<String>,
    fps: Option<u32>,
    auto_start: bool,
}

impl Profile {
    async fn read(modules: &Modules, game_id: i32) -> anyhow::Result<Self> {
        let value = modules
            .collection_use_case()
            .get_app_setting(format!("upscale_game_{game_id}"))
            .await?;
        Ok(value
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_default())
    }

    fn resolve(&self, global: Option<String>, global_fps: Option<u32>) -> (String, u32) {
        let valid = |model: &String| {
            matches!(
                model.as_str(),
                "fast" | "balanced" | "quality" | "loop" | "guide8"
            )
        };
        let local = self.model.as_ref().filter(|s| valid(s));
        let model = local
            .cloned()
            .or_else(|| global.filter(valid))
            .unwrap_or_else(|| "balanced".into());
        let fps = if local.is_some() {
            self.fps
        } else {
            global_fps
        };
        (
            model,
            fps.filter(|&fps| matches!(fps, 30 | 60 | 75 | 90 | 120 | 144 | 165 | 240))
                .unwrap_or(60),
        )
    }
}

#[derive(Default)]
pub(crate) struct UpscaleShortcut {
    pub binding: tokio::sync::RwLock<ShortcutRegistration>,
    pub warmup: crate::infrastructure::windowsimpl::upscale::Warmup,
    pub(crate) stopped: tokio::sync::Notify,
    worker: Mutex<Weak<AtomicBool>>,
    generation: AtomicU64,
}

impl UpscaleShortcut {
    pub(super) fn toggle(&self) -> Option<Arc<AtomicBool>> {
        self.reserve(None)
    }

    // The hotkey toggles. A delayed request may only start, and expires
    // on any intervening manual action, even if its worker has exited.
    fn reserve(&self, expected: Option<u64>) -> Option<Arc<AtomicBool>> {
        let mut worker = self.worker.lock().unwrap_or_else(|e| e.into_inner());
        if expected.is_some_and(|v| v != self.generation.load(Ordering::Acquire)) {
            return None;
        }
        if let Some(active) = worker.upgrade() {
            if expected.is_none() {
                self.generation.fetch_add(1, Ordering::Release);
                active.store(false, Ordering::Release);
            }
            return None;
        }
        self.generation.fetch_add(1, Ordering::Release);
        let active = Arc::new(AtomicBool::new(true));
        *worker = Arc::downgrade(&active);
        Some(active)
    }

    pub(crate) fn stop(&self) {
        self.stopped.notify_one();
        self.warmup.cancel();
        let worker = self.worker.lock().unwrap_or_else(|e| e.into_inner());
        self.generation.fetch_add(1, Ordering::Release);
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
        start(&app, modules, active, hwnd, Source::Foreground(pid)).await;
    });
    true
}

#[derive(Clone, Copy)]
enum Source {
    Foreground(u32),
    Tracked(TrackingSession, ProcessKey),
}

impl Source {
    // Foreground focus is sampled by the renderer. Validate the identity
    // of that same HWND without taking another sample during activation.
    fn valid(self, hwnd: isize, modules: &Modules) -> bool {
        let hwnd = windows::Win32::Foundation::HWND(hwnd);
        match self {
            Self::Foreground(pid) => logic::window_pid(hwnd) == Some(pid),
            Self::Tracked(session, process) => {
                modules.pause_manager().session_for_process(session.process) == Some(session)
                    && logic::game_process(hwnd) == Some(process)
            }
        }
    }

    async fn profile(self, hwnd: isize, modules: &Modules) -> Option<Profile> {
        let game_id = match self {
            Self::Tracked(session, _) => session.game_id,
            Self::Foreground(pid) => {
                let sessions = modules.pause_manager().screenshot_sessions();
                if sessions.is_empty() {
                    return None;
                }
                let process = crate::usecase::game_tracker::query_process_key(pid)?;
                CaptureTarget::for_shortcut(&sessions, hwnd, process)
                    .await?
                    .session
                    .game_id
            }
        };
        Profile::read(modules, game_id).await.ok()
    }
}

async fn start(
    app: &AppHandle,
    modules: Arc<Modules>,
    active: Arc<AtomicBool>,
    hwnd: isize,
    source: Source,
) {
    let collection = modules.collection_use_case();
    // A game match customizes the preset. It never gates an explicit shortcut.
    let profile = source.profile(hwnd, &modules).await.unwrap_or_default();
    let global = collection
        .get_app_setting("upscale_model".into())
        .await
        .ok()
        .flatten();
    let fps = collection
        .get_app_setting("upscale_fps".into())
        .await
        .ok()
        .flatten()
        .and_then(|s| s.parse().ok());
    let (preset, fps) = profile.resolve(global, fps);
    let handle = app.clone();
    let result = std::thread::Builder::new()
        .name("game-upscale".into())
        .spawn(move || {
            let current = || {
                active.load(Ordering::Acquire)
                    && logic::foreground_window().is_some_and(|(front, _)| front == hwnd)
                    && source.valid(hwnd, &modules)
            };
            if !current() {
                return;
            }
            let state = handle.state::<UpscaleShortcut>();
            let result = crate::infrastructure::windowsimpl::upscale::run(
                hwnd,
                &preset,
                fps,
                &state.warmup,
                active.clone(),
                || source.valid(hwnd, &modules),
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

fn tracked(modules: &Modules, game_id: i32) -> Option<TrackingSession> {
    modules
        .pause_manager()
        .tracking_game_guard(game_id, None)
        .map(|(session, _)| session)
}

async fn belongs_to_session(
    modules: &Modules,
    session: TrackingSession,
    hwnd: isize,
    process: ProcessKey,
) -> bool {
    let sessions = modules.pause_manager().screenshot_sessions();
    CaptureTarget::for_shortcut(&sessions, hwnd, process)
        .await
        .is_some_and(|t| t.session == session)
}

#[tauri::command]
pub(crate) fn upscale_generation(state: tauri::State<'_, UpscaleShortcut>) -> String {
    state.generation.load(Ordering::Acquire).to_string()
}

#[tauri::command]
pub(crate) async fn start_game_upscale(
    handle: AppHandle,
    game_id: i32,
    session_id: String,
    timer_generation: Option<String>,
) -> Result<(), String> {
    let modules = handle.state::<Arc<Modules>>().inner().clone();
    let state = handle.state::<UpscaleShortcut>();
    let generation = state.generation.load(Ordering::Acquire);
    let focus = timer_generation.is_none();
    if timer_generation.is_some_and(|value| value != generation.to_string()) {
        return Err("UPSCALE_TIMER_CANCELED".into());
    }
    let session = tracked(&modules, game_id)
        .filter(|s| s.owner.session_id() == session_id)
        .ok_or("UPSCALE_SESSION_ENDED")?;
    if focus {
        logic::focus_tracking_game(modules.pause_manager(), game_id);
    }
    let deadline = Instant::now() + Duration::from_millis(1000);
    loop {
        if tracked(&modules, game_id) != Some(session) {
            return Err("UPSCALE_SESSION_ENDED".into());
        }
        if let Some((hwnd, process)) = logic::foreground_game_window() {
            if belongs_to_session(&modules, session, hwnd, process).await {
                let active = state.reserve(Some(generation)).ok_or("UPSCALE_BUSY")?;
                start(
                    &handle,
                    modules,
                    active,
                    hwnd,
                    Source::Tracked(session, process),
                )
                .await;
                return Ok(());
            }
        }
        if !focus || Instant::now() >= deadline {
            return Err("UPSCALE_NOT_FOCUSED".into());
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
}

// Give the game time to create its main window. Never take focus on
// launch or resume automatically after the overlay loses focus.
pub(crate) fn on_game_started(handle: AppHandle, owner: TrackingOwner, once: bool) {
    let generation = handle
        .state::<UpscaleShortcut>()
        .generation
        .load(Ordering::Acquire);
    tauri::async_runtime::spawn(async move {
        let modules = handle.state::<Arc<Modules>>().inner().clone();
        let state = handle.state::<UpscaleShortcut>();
        let game_id = owner.game_id();
        if !once
            && !Profile::read(&modules, game_id)
                .await
                .is_ok_and(|p| p.auto_start)
        {
            return;
        }
        let deadline = Instant::now() + Duration::from_secs(45);
        let mut stable = None;
        let mut rejected = None;
        while Instant::now() < deadline {
            if generation != state.generation.load(Ordering::Acquire) {
                return;
            }
            let Some(session) = tracked(&modules, game_id).filter(|s| s.owner == owner) else {
                return;
            };
            let foreground = logic::foreground_game_window()
                .filter(|(_, key)| rejected != Some((*key, session.process)))
                .and_then(|(hwnd, key)| {
                    crate::infrastructure::windowsimpl::upscale::launch_bounds(hwnd)
                        .map(|bounds| (hwnd, key, bounds))
                });
            match (stable, foreground) {
                (Some((last, since)), Some(window)) if last == window => {
                    if Instant::now().duration_since(since) >= Duration::from_secs(1) {
                        let (hwnd, process, _) = window;
                        // Check the tracker’s same-name .log child exception once per
                        // candidate. Never probe an unrelated app's message queue.
                        if !belongs_to_session(&modules, session, hwnd, process).await {
                            rejected = Some((process, session.process));
                            stable = None;
                            continue;
                        }
                        let ready = tokio::task::spawn_blocking(move || {
                            crate::infrastructure::windowsimpl::upscale::responds(hwnd)
                        })
                        .await
                        .unwrap_or(false);
                        if ready
                            && logic::foreground_game_window() == Some((hwnd, process))
                            && tracked(&modules, game_id) == Some(session)
                            && crate::infrastructure::windowsimpl::upscale::launch_bounds(hwnd)
                                == Some(window.2)
                        {
                            if let Some(active) = state.reserve(Some(generation)) {
                                start(
                                    &handle,
                                    modules,
                                    active,
                                    hwnd,
                                    Source::Tracked(session, process),
                                )
                                .await;
                            }
                            return;
                        }
                        stable = None;
                    }
                }
                _ => stable = foreground.map(|window| (window, Instant::now())),
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        let _ = handle.emit_to(
            "main",
            "game-launch-notice",
            (game_id, "UPSCALE_NOT_FOCUSED"),
        );
    });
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
    fn stale_auto_start_neither_reopens_nor_closes_a_manual_overlay() {
        let state = UpscaleShortcut::default();
        let manual = state.toggle().unwrap();
        assert!(state.reserve(Some(0)).is_none());
        assert!(state.reserve(Some(1)).is_none());
        assert!(manual.load(Ordering::Acquire));
        drop(manual);
        assert!(state.reserve(Some(0)).is_none());
        assert!(state.reserve(Some(1)).is_some());
        state.stop();
        assert!(state.reserve(Some(2)).is_none());
    }

    #[test]
    fn profile_inherits_global_model_and_fps_together_unless_overridden() {
        let profile: Profile =
            serde_json::from_str(r#"{"model":null,"autoStart":true,"fps":30}"#).unwrap();
        assert!(profile.auto_start);
        assert_eq!(
            profile.resolve(Some("loop".into()), Some(120)),
            ("loop".into(), 120)
        );
        let profile: Profile = serde_json::from_str(r#"{"model":"guide8","fps":999}"#).unwrap();
        assert!(!profile.auto_start);
        assert_eq!(
            profile.resolve(Some("fast".into()), Some(120)),
            ("guide8".into(), 60)
        );
        assert_eq!(
            Profile::default().resolve(None, None),
            ("balanced".into(), 60)
        );
    }
}

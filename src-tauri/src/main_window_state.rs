use anyhow::Context;
use serde::{Deserialize, Serialize};
use std::{fs, sync::Mutex};
use tauri::{Manager, PhysicalPosition, RunEvent, WebviewWindow, WindowEvent};

const STATE_FILE: &str = ".main-window-state.json";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
struct NormalState {
    width: f64,
    height: f64,
    x: i32,
    y: i32,
    maximized: bool,
}

impl Default for NormalState {
    fn default() -> Self {
        Self {
            width: 1280.,
            height: 720.,
            x: 0,
            y: 0,
            maximized: false,
        }
    }
}

impl NormalState {
    fn valid_size(&self) -> bool {
        self.width.is_finite()
            && self.height.is_finite()
            && (1024.0..=32768.0).contains(&self.width)
            && (576.0..=32768.0).contains(&self.height)
    }
}

#[derive(Clone)]
struct FullscreenRestore {
    normal: NormalState,
    fullscreen: bool,
}

#[derive(Default)]
struct Cache {
    normal: NormalState,
    restore: Option<FullscreenRestore>,
    initialized: bool,
}

impl Cache {
    fn observe(&mut self, minimized: bool, fullscreen: bool, maximized: bool, normal: NormalState) {
        // Minimized coordinates and temporary fullscreen bounds must never become normal bounds.
        if !self.initialized || self.restore.is_some() || minimized || fullscreen {
            return;
        }
        if !maximized && normal.valid_size() {
            self.normal = normal;
        }
        self.normal.maximized = maximized;
    }
}

#[derive(Default)]
struct MainWindowState(Mutex<Cache>);

fn read_state(app: &tauri::AppHandle) -> Option<NormalState> {
    let dir = app.path().app_config_dir().ok()?;
    if let Ok(bytes) = fs::read(dir.join(STATE_FILE)) {
        return serde_json::from_slice::<NormalState>(&bytes)
            .ok()
            .filter(NormalState::valid_size);
    }
    // Read the old plugin state once; never restore its visibility or fullscreen flags.
    let legacy: serde_json::Value =
        serde_json::from_slice(&fs::read(dir.join(".window-state.json")).ok()?).ok()?;
    legacy_state(&legacy)
}

fn legacy_state(legacy: &serde_json::Value) -> Option<NormalState> {
    let main = legacy.get("main")?;
    let mut state: NormalState = serde_json::from_value(main.clone()).ok()?;
    // The old plugin stored fullscreen dimensions as ordinary window dimensions.
    if main.get("fullscreen").and_then(|value| value.as_bool()) == Some(true) {
        return Some(NormalState::default());
    }
    if state.maximized {
        state.x = main
            .get("prev_x")
            .and_then(|x| x.as_i64())
            .and_then(|x| x.try_into().ok())
            .unwrap_or(state.x);
        state.y = main
            .get("prev_y")
            .and_then(|y| y.as_i64())
            .and_then(|y| y.try_into().ok())
            .unwrap_or(state.y);
    }
    state.valid_size().then_some(state)
}

fn observe(window: &tauri::Window, cache: &mut Cache) -> tauri::Result<()> {
    let minimized = window.is_minimized()?;
    let fullscreen = window.is_fullscreen()?;
    let maximized = window.is_maximized()?;
    if minimized || fullscreen || cache.restore.is_some() {
        return Ok(());
    }
    let size = window
        .inner_size()?
        .to_logical::<f64>(window.scale_factor()?);
    let position = window.outer_position()?;
    cache.observe(
        minimized,
        fullscreen,
        maximized,
        NormalState {
            width: size.width,
            height: size.height,
            x: position.x,
            y: position.y,
            maximized,
        },
    );
    Ok(())
}

trait RestoreTarget {
    fn fullscreen(&self, value: bool) -> tauri::Result<()>;
    fn unminimize(&self) -> tauri::Result<()>;
    fn unmaximize(&self) -> tauri::Result<()>;
    fn bounds(&self, normal: &NormalState) -> tauri::Result<()>;
    fn maximize(&self) -> tauri::Result<()>;
}

impl RestoreTarget for tauri::Window {
    fn fullscreen(&self, value: bool) -> tauri::Result<()> {
        self.set_fullscreen(value)
    }
    fn unminimize(&self) -> tauri::Result<()> {
        tauri::Window::unminimize(self)
    }
    fn unmaximize(&self) -> tauri::Result<()> {
        tauri::Window::unmaximize(self)
    }
    fn maximize(&self) -> tauri::Result<()> {
        tauri::Window::maximize(self)
    }
    fn bounds(&self, normal: &NormalState) -> tauri::Result<()> {
        restore_bounds(self, normal)
    }
}

fn restore_normal(window: &impl RestoreTarget, normal: &NormalState) -> tauri::Result<()> {
    window.unminimize()?;
    window.unmaximize()?;
    window.bounds(normal)?;
    if normal.maximized {
        window.maximize()?;
    }
    Ok(())
}

fn restore_bounds(window: &tauri::Window, normal: &NormalState) -> tauri::Result<()> {
    window.set_size(tauri::LogicalSize::new(normal.width, normal.height))?;
    let visible = window.available_monitors()?.iter().any(|monitor| {
        let position = monitor.position();
        let size = monitor.size();
        // Keep a reachable section of the titlebar on a currently connected monitor.
        let width = normal.width * monitor.scale_factor();
        normal.x as f64 + width > position.x as f64 + 64.
            && (normal.x as i64) < position.x as i64 + size.width as i64 - 64
            && normal.y >= position.y
            && (normal.y as i64) < position.y as i64 + size.height as i64 - 32
    });
    if visible {
        window.set_position(PhysicalPosition::new(normal.x, normal.y))?;
    } else {
        window.center()?;
    }
    Ok(())
}

pub fn save(app: &tauri::AppHandle) -> anyhow::Result<()> {
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    let state = app.state::<MainWindowState>();
    let mut cache = state.0.lock().unwrap_or_else(|e| e.into_inner());
    if let Err(error) = observe(&window.as_ref().window(), &mut cache) {
        log::warn!("Saving last known normal window state after observation failed: {error}");
    }
    let dir = app.path().app_config_dir()?;
    fs::create_dir_all(&dir)?;
    let temporary = dir.join(format!("{STATE_FILE}.tmp"));
    fs::write(&temporary, serde_json::to_vec_pretty(&cache.normal)?)?;
    fs::rename(temporary, dir.join(STATE_FILE)).context("Failed to save normal window state")?;
    Ok(())
}

#[tauri::command]
pub fn is_main_window_fullscreen(window: WebviewWindow) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("Only the main window can enter Big Picture".into());
    }
    window.is_fullscreen().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_main_window_fullscreen(window: WebviewWindow, fullscreen: bool) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main window can enter Big Picture".into());
    }
    let state = window.state::<MainWindowState>();
    let mut cache = state.0.lock().unwrap_or_else(|e| e.into_inner());
    let result = (|| -> tauri::Result<()> {
        if fullscreen {
            if cache.restore.is_none() {
                observe(&window.as_ref().window(), &mut cache)?;
                cache.restore = Some(FullscreenRestore {
                    normal: cache.normal.clone(),
                    fullscreen: window.is_fullscreen()?,
                });
            }
            window.set_fullscreen(true)?;
        } else {
            restore_fullscreen(&window.as_ref().window(), &mut cache)?;
        }
        Ok(())
    })();
    result.map_err(|error| error.to_string())
}

fn restore_fullscreen(window: &impl RestoreTarget, cache: &mut Cache) -> tauri::Result<()> {
    if let Some(restore) = cache.restore.clone() {
        window.fullscreen(restore.fullscreen)?;
        if !restore.fullscreen {
            restore_normal(window, &restore.normal)?;
        }
        cache.normal = restore.normal;
        cache.restore = None;
    } else {
        window.fullscreen(false)?;
    }
    Ok(())
}

#[tauri::command]
pub fn restore_main_window_fullscreen(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main window can exit Big Picture".into());
    }
    let state = window.state::<MainWindowState>();
    let mut cache = state.0.lock().unwrap_or_else(|e| e.into_inner());
    restore_fullscreen(&window.as_ref().window(), &mut cache).map_err(|error| error.to_string())
}

pub fn init() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("main-window-state")
        .setup(|app, _| {
            app.manage(MainWindowState::default());
            Ok(())
        })
        .on_window_ready(|window| {
            if window.label() != "main" {
                return;
            }
            let state = window.state::<MainWindowState>();
            {
                let mut cache = state.0.lock().unwrap_or_else(|e| e.into_inner());
                cache.normal = read_state(window.app_handle()).unwrap_or_default();
                let result = window
                    .set_fullscreen(false)
                    .and_then(|_| restore_normal(&window, &cache.normal));
                if let Err(error) = result {
                    log::error!("Failed to restore normal window: {error}");
                }
                cache.initialized = true;
            }
            let tracked = window.clone();
            window.on_window_event(move |event| {
                if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
                    let state = tracked.state::<MainWindowState>();
                    // Window commands may emit events while holding the transition lock.
                    if let Ok(mut cache) = state.0.try_lock() {
                        if let Err(error) = observe(&tracked, &mut cache) {
                            log::warn!("Failed to observe normal window: {error}");
                        }
                    };
                }
            });
        })
        .on_event(|app, event| {
            if matches!(event, RunEvent::Exit) {
                if let Err(error) = save(app) {
                    log::error!("Failed to save normal window: {error}");
                }
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    struct WindowsFullscreen {
        fullscreen: Cell<bool>,
        minimized: Cell<bool>,
        normal: RefCell<NormalState>,
        fail_bounds: Cell<bool>,
    }
    impl RestoreTarget for WindowsFullscreen {
        fn fullscreen(&self, value: bool) -> tauri::Result<()> {
            self.fullscreen.set(value);
            // Reproduce Windows retaining maximized monitor bounds when fullscreen ends.
            *self.normal.borrow_mut() = NormalState {
                width: 1920.,
                height: 1080.,
                maximized: true,
                ..NormalState::default()
            };
            Ok(())
        }
        fn unminimize(&self) -> tauri::Result<()> {
            self.minimized.set(false);
            Ok(())
        }
        fn unmaximize(&self) -> tauri::Result<()> {
            self.normal.borrow_mut().maximized = false;
            Ok(())
        }
        fn bounds(&self, normal: &NormalState) -> tauri::Result<()> {
            assert!(!self.fullscreen.get());
            assert!(!self.minimized.get());
            assert!(!self.normal.borrow().maximized);
            if self.fail_bounds.replace(false) {
                return Err(tauri::Error::Anyhow(anyhow::anyhow!("temporary failure")));
            }
            *self.normal.borrow_mut() = NormalState {
                maximized: false,
                ..normal.clone()
            };
            Ok(())
        }
        fn maximize(&self) -> tauri::Result<()> {
            self.normal.borrow_mut().maximized = true;
            Ok(())
        }
    }

    #[test]
    fn exiting_fullscreen_recovers_resizable_bounds_and_prior_maximization() {
        for maximized in [false, true] {
            let normal = NormalState {
                width: 1400.,
                height: 800.,
                x: 80,
                y: 100,
                maximized,
            };
            let mut cache = Cache {
                normal: normal.clone(),
                restore: Some(FullscreenRestore {
                    normal: normal.clone(),
                    fullscreen: false,
                }),
                initialized: true,
            };
            let window = WindowsFullscreen {
                fullscreen: Cell::new(true),
                minimized: Cell::new(true),
                normal: RefCell::new(NormalState::default()),
                fail_bounds: Cell::new(false),
            };
            restore_fullscreen(&window, &mut cache).unwrap();
            assert_eq!(*window.normal.borrow(), normal);
            assert_eq!(cache.normal, normal);
            assert!(cache.restore.is_none());
            assert!(!window.fullscreen.get());
            assert!(!window.minimized.get());
        }
    }

    #[test]
    fn failed_bounds_restoration_preserves_snapshot_for_retry() {
        let normal = NormalState {
            width: 1400.,
            height: 800.,
            ..NormalState::default()
        };
        let mut cache = Cache {
            normal: normal.clone(),
            restore: Some(FullscreenRestore {
                normal: normal.clone(),
                fullscreen: false,
            }),
            initialized: true,
        };
        let window = WindowsFullscreen {
            fullscreen: Cell::new(true),
            minimized: Cell::new(false),
            normal: RefCell::new(NormalState::default()),
            fail_bounds: Cell::new(true),
        };
        assert!(restore_fullscreen(&window, &mut cache).is_err());
        assert!(cache.restore.is_some());
        assert_eq!(cache.normal, normal);
        restore_fullscreen(&window, &mut cache).unwrap();
        assert_eq!(*window.normal.borrow(), normal);
        assert!(cache.restore.is_none());
    }

    #[test]
    fn fullscreen_exit_resize_minimize_save_and_restart_keep_visible_normal_bounds() {
        for maximized in [false, true] {
            let normal = NormalState {
                width: 1400.,
                height: 800.,
                x: 80,
                y: 100,
                maximized,
            };
            let mut cache = Cache {
                normal: normal.clone(),
                restore: Some(FullscreenRestore {
                    normal: normal.clone(),
                    fullscreen: false,
                }),
                initialized: true,
            };
            let window = WindowsFullscreen {
                fullscreen: Cell::new(true),
                minimized: Cell::new(false),
                normal: RefCell::new(NormalState::default()),
                fail_bounds: Cell::new(false),
            };
            // Fullscreen move/resize events, including events during its exit,
            // must not replace the preceding normal rectangle.
            cache.observe(
                false,
                true,
                true,
                NormalState {
                    width: 1920.,
                    height: 1080.,
                    ..NormalState::default()
                },
            );
            cache.observe(false, false, true, NormalState::default());
            restore_fullscreen(&window, &mut cache).unwrap();
            assert_eq!(*window.normal.borrow(), normal);

            // The user can restore from maximization and then resize manually.
            window.unmaximize().unwrap();
            let resized = NormalState {
                width: 1150.,
                height: 650.,
                x: -1200,
                y: 60,
                maximized: false,
            };
            window.bounds(&resized).unwrap();
            cache.observe(false, false, false, window.normal.borrow().clone());
            cache.observe(
                true,
                false,
                false,
                NormalState {
                    x: -32000,
                    y: -32000,
                    width: 0.,
                    height: 0.,
                    maximized: false,
                },
            );
            let saved = serde_json::to_value(&cache.normal).unwrap();
            assert!(saved.get("minimized").is_none());
            assert!(saved.get("visible").is_none());
            let restored: NormalState = serde_json::from_value(saved).unwrap();
            assert_eq!(restored, resized);

            window.minimized.set(true);
            restore_normal(&window, &restored).unwrap();
            assert!(!window.minimized.get());
            assert!(!window.normal.borrow().maximized);
            assert_eq!(*window.normal.borrow(), resized);
        }
    }

    #[test]
    fn repeated_fullscreen_sessions_restore_the_latest_manual_resize() {
        let mut cache = Cache {
            initialized: true,
            ..Cache::default()
        };
        let window = WindowsFullscreen {
            fullscreen: Cell::new(false),
            minimized: Cell::new(false),
            normal: RefCell::new(NormalState::default()),
            fail_bounds: Cell::new(false),
        };
        for (width, height, maximized) in [
            (1280., 720., false),
            (1500., 900., true),
            (1100., 600., false),
        ] {
            let normal = NormalState {
                width,
                height,
                x: 80,
                y: 100,
                maximized: false,
            };
            cache.observe(false, false, false, normal);
            if maximized {
                cache.observe(
                    false,
                    false,
                    true,
                    NormalState {
                        width: 1920.,
                        height: 1080.,
                        maximized: true,
                        ..NormalState::default()
                    },
                );
            }
            let expected = NormalState {
                width,
                height,
                x: 80,
                y: 100,
                maximized,
            };
            assert_eq!(cache.normal, expected);
            cache.restore = Some(FullscreenRestore {
                normal: expected.clone(),
                fullscreen: false,
            });
            window.fullscreen.set(true);
            restore_fullscreen(&window, &mut cache).unwrap();
            assert_eq!(*window.normal.borrow(), expected);
            assert_eq!(cache.normal, expected);
            assert!(cache.restore.is_none());
        }
    }

    #[test]
    fn minimized_and_fullscreen_geometry_never_overwrite_normal_state() {
        let normal = NormalState {
            x: 80,
            y: 100,
            ..NormalState::default()
        };
        let mut cache = Cache {
            normal: normal.clone(),
            initialized: true,
            ..Cache::default()
        };
        for (minimized, fullscreen) in [(true, false), (false, true)] {
            cache.observe(
                minimized,
                fullscreen,
                false,
                NormalState {
                    width: 1920.,
                    height: 1080.,
                    x: -32000,
                    y: -32000,
                    maximized: false,
                },
            );
            assert_eq!(cache.normal, normal);
        }
        cache.restore = Some(FullscreenRestore {
            normal: normal.clone(),
            fullscreen: false,
        });
        cache.observe(false, false, false, NormalState::default());
        assert_eq!(cache.normal, normal);
    }

    #[test]
    fn maximization_preserves_restore_bounds_and_normal_resize_updates_them() {
        let mut cache = Cache {
            initialized: true,
            ..Cache::default()
        };
        cache.observe(
            false,
            false,
            true,
            NormalState {
                width: 1920.,
                height: 1080.,
                maximized: true,
                ..NormalState::default()
            },
        );
        assert!(cache.normal.maximized);
        assert_eq!(cache.normal.width, 1280.);
        let resized = NormalState {
            width: 1400.,
            height: 800.,
            x: 123,
            y: 60,
            maximized: false,
        };
        cache.observe(false, false, false, resized.clone());
        assert_eq!(cache.normal, resized);
    }

    #[test]
    fn rejects_invalid_saved_sizes() {
        for width in [0., 100., f64::NAN, f64::INFINITY, 100000.] {
            assert!(!NormalState {
                width,
                ..NormalState::default()
            }
            .valid_size());
        }
    }

    #[test]
    fn legacy_fullscreen_and_hidden_state_are_not_restored() {
        let legacy = serde_json::json!({"main":{"width":1920.,"height":1080.,"x":-32000,"y":-32000,"maximized":true,"visible":false,"fullscreen":true}});
        assert_eq!(legacy_state(&legacy), Some(NormalState::default()));
        let legacy = serde_json::json!({"main":{"width":1400.,"height":800.,"x":0,"y":0,"prev_x":80,"prev_y":100,"maximized":true,"visible":false,"fullscreen":false}});
        assert_eq!(
            legacy_state(&legacy),
            Some(NormalState {
                width: 1400.,
                height: 800.,
                x: 80,
                y: 100,
                maximized: true
            })
        );
    }
}

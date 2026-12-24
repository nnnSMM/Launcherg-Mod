use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_global_shortcut::Shortcut;

use crate::domain::dmm_shortcut::StoreShortcutRequired;
use crate::usecase::pause_manager::ShortcutRegistration;
use crate::usecase::process::CaptureTarget;

use super::module::{Modules, ModulesExt};

// Registration changes are serialized with game detection. Never queue a key press
// behind SQLite or dispatch it using a binding that is still being changed.
#[derive(Default)]
pub(crate) struct ScreenshotShortcut {
    pub binding: tokio::sync::RwLock<ShortcutRegistration>,
    pub retry: tokio::sync::Mutex<()>,
    pub stopped: tokio::sync::Notify,
}

#[derive(Default)]
pub(crate) struct MemoShortcut(pub tokio::sync::RwLock<ShortcutRegistration>);

fn open_play_memo(app: &AppHandle, game_id: i32) -> tauri::Result<()> {
    let label = format!("play_memo_{game_id}");
    let window = match app.get_webview_window(&label) {
        Some(window) => window,
        None => tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html".into()))
            .title("プレイメモ")
            .inner_size(420.0, 360.0)
            .min_inner_size(260.0, 180.0)
            .center()
            .visible(false)
            .build()?,
    };
    if window.is_minimized()? {
        window.unminimize()?;
    }
    window.show()?;
    window.set_focus()
}

impl ScreenshotShortcut {
    fn matches(&self, shortcut: Shortcut) -> bool {
        self.binding
            .try_read()
            .is_ok_and(|key| key.active == Some(shortcut))
    }
}

// A tray launch can precede the main webview's event subscription.
#[derive(Default)]
pub(crate) struct PendingDmmGuide(std::sync::Mutex<Option<i32>>);

#[tauri::command]
pub(crate) fn take_dmm_guide(state: tauri::State<'_, PendingDmmGuide>) -> Option<i32> {
    state.0.lock().unwrap_or_else(|e| e.into_inner()).take()
}

pub(super) fn show_store_shortcut_required(app_handle: &AppHandle, game_id: i32) {
    // Tray and hotkey launches may start with the library hidden.
    if let Some(window) = app_handle.get_webview_window("main") {
        let _ = window.unminimize();
        if window.show().is_ok() {
            let _ = window.set_focus();
            let state = app_handle.state::<PendingDmmGuide>();
            let mut pending = state.0.lock().unwrap_or_else(|e| e.into_inner());
            *pending = Some(game_id);
            if app_handle
                .emit_to("main", "game-launch-notice", (game_id, "DMM_SHORTCUT_GUIDE"))
                .is_ok()
            {
                return;
            }
            *pending = None;
        }
    }
    // Keep instructions available if the main window cannot be shown.
    app_handle
        .dialog()
        .message(concat!(
            "この作品の公式ショートカットを確認できなかったため、起動を中止しました。\n\n",
            "1. DMM GAMES PLAYERの「マイゲーム」で、作品の「︙」を開きます。\n",
            "2. 「ショートカット作成」を選びます。\n",
            "3. Launchergに戻り、もう一度「プレイ」を押します。\n\n",
            "見つからない場合は、作品の歯車 →「DMM公式ショートカット」→「手動で指定」で、作成した .url を選んでください。"
        ))
        .title("DMM公式ショートカットが必要です")
        .kind(MessageDialogKind::Info)
        .show(|_| {});
}

pub async fn handle_shortcut(app_handle: AppHandle, shortcut: Shortcut) {
    let modules = app_handle.state::<Arc<Modules>>().inner().clone();

    let memo = app_handle
        .state::<MemoShortcut>()
        .0
        .try_read()
        .is_ok_and(|binding| binding.active == Some(shortcut));
    if memo || app_handle.state::<ScreenshotShortcut>().matches(shortcut) {
        if let Some((hwnd, process)) = super::logic::foreground_game_window() {
            let sessions = modules.pause_manager().screenshot_sessions();
            if !sessions.is_empty() {
                if let Some(target) = CaptureTarget::for_shortcut(&sessions, hwnd, process).await {
                    if memo {
                        if modules.pause_manager().screenshot_sessions().contains(&target.session) {
                            if let Err(error) = open_play_memo(&app_handle, target.session.game_id) {
                                log::warn!("Failed to open play memo: {error}");
                                let _ = app_handle.emit_to("main", "game-launch-notice", (0, "MEMO_OPEN_FAILED"));
                            }
                        }
                        return;
                    }
                    if let Err(error) =
                        super::command::capture_tracking_game(app_handle, &modules, target, true)
                            .await
                    {
                        log::warn!("Error capturing screenshot: {error}");
                    }
                    return;
                }
            }
        }
    }

    if modules.pause_manager().matches_pause_shortcut(shortcut) {
        if let Err(error) = super::logic::toggle_pause_and_notify(&app_handle, &modules) {
            log::warn!("Error toggling pause: {error}");
        }
        return;
    }

    // Launch shortcut handling
    if let Ok(Some(shortcut_key)) = modules
        .collection_use_case()
        .get_app_setting("shortcut_key".to_string())
        .await
    {
        if let Ok(shortcut_from_setting) = shortcut_key.parse::<Shortcut>() {
            if shortcut == shortcut_from_setting {
                if let Ok(Some(game_id_str)) = modules
                    .collection_use_case()
                    .get_app_setting("shortcut_game_id".to_string())
                    .await
                {
                    if let Ok(game_id) = game_id_str.parse::<i32>() {
                        if let Err(e) = modules
                            .collection_use_case()
                            .play_game_and_track(app_handle.clone().into(), game_id)
                            .await
                        {
                            if e.is::<StoreShortcutRequired>() {
                                show_store_shortcut_required(&app_handle, game_id);
                            } else {
                                eprintln!("Error playing game: {}", e);
                            }
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn screenshot_binding_only_matches_the_active_registration_without_waiting() {
        let binding = ScreenshotShortcut::default();
        let f1 = "F1".parse().unwrap();
        let f2 = "F2".parse().unwrap();
        assert!(!binding.matches(f1));
        binding.binding.write().await.active = Some(f1);
        assert!(binding.matches(f1));
        let mut changing = binding.binding.write().await;
        assert!(!binding.matches(f1));
        assert!(!binding.matches(f2));
        changing.active = Some(f2);
        drop(changing);
        assert!(!binding.matches(f1));
        assert!(binding.matches(f2));
    }
}

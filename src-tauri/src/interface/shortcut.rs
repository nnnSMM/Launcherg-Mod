use std::sync::Arc;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_global_shortcut::Shortcut;

use crate::domain::dmm_shortcut::StoreShortcutRequired;
use crate::usecase::process::CaptureTarget;

use super::module::{Modules, ModulesExt};

// Registration changes are serialized with startup. Never queue a key press
// behind SQLite or dispatch it using a binding that is still being changed.
#[derive(Default)]
pub(crate) struct ScreenshotShortcut(pub tokio::sync::RwLock<Option<Shortcut>>);

impl ScreenshotShortcut {
    fn matches(&self, shortcut: Shortcut) -> bool {
        self.0.try_read().is_ok_and(|key| *key == Some(shortcut))
    }
}

pub(super) fn show_store_shortcut_required(app_handle: &AppHandle) {
    app_handle
        .dialog()
        .message("公式ランチャーで対象作品のショートカットを作成し、再度起動してください。自動で見つからない場合は、パス再設定から選択してください。")
        .title("公式ショートカットが必要です")
        .kind(MessageDialogKind::Info)
        .show(|_| {});
}

pub async fn handle_shortcut(app_handle: AppHandle, shortcut: Shortcut) {
    let modules = app_handle.state::<Arc<Modules>>().inner().clone();

    if app_handle.state::<ScreenshotShortcut>().matches(shortcut) {
        if let Some((hwnd, process)) = super::logic::foreground_game_window() {
            let sessions = modules.pause_manager().screenshot_sessions();
            if !sessions.is_empty() {
                if let Some(target) = CaptureTarget::for_shortcut(&sessions, hwnd, process).await {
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
                                show_store_shortcut_required(&app_handle);
                            } else {
                                eprintln!("Error playing game: {}", e);
                            }
                        }
                    }
                }
            }
        }
    }

    // Pause shortcut handling
    if let Ok(Some(pause_shortcut_key)) = modules
        .collection_use_case()
        .get_app_setting("pause_shortcut_key".to_string())
        .await
    {
        if let Ok(pause_shortcut) = pause_shortcut_key.parse::<Shortcut>() {
            if shortcut == pause_shortcut {
                // Check if tracking before allowing pause
                if let Err(e) = super::logic::toggle_pause_and_notify(&app_handle, &modules) {
                    eprintln!("Error toggling pause: {}", e);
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
        *binding.0.write().await = Some(f1);
        assert!(binding.matches(f1));
        let mut changing = binding.0.write().await;
        assert!(!binding.matches(f1));
        assert!(!binding.matches(f2));
        *changing = Some(f2);
        drop(changing);
        assert!(!binding.matches(f1));
        assert!(binding.matches(f2));
    }
}

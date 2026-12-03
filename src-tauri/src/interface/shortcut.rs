use std::sync::Arc;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_global_shortcut::Shortcut;

use crate::domain::dmm_shortcut::StoreShortcutRequired;

use super::module::{Modules, ModulesExt};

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

    let screenshot_target = super::logic::foreground_game_window().and_then(|(hwnd, process)| {
        modules
            .pause_manager()
            .session_for_process(process)
            .map(|session| (session, hwnd))
    });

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

    // Screenshot shortcut handling
    let mut screenshot_shortcut_str = "F1".to_string();
    if let Ok(Some(key)) = modules
        .collection_use_case()
        .get_app_setting("screenshot_shortcut_key".to_string())
        .await
    {
        if !key.is_empty() && key != "F12" {
            screenshot_shortcut_str = key;
        }
    }

    if let Ok(screenshot_shortcut) = screenshot_shortcut_str.parse::<Shortcut>() {
        if shortcut == screenshot_shortcut {
            if let Some((session, hwnd)) = screenshot_target {
                if let Err(error) =
                    super::command::capture_tracking_game(app_handle, &modules, session, hwnd, true)
                        .await
                {
                    eprintln!("Error capturing screenshot: {error}");
                }
            }
        }
    }
}

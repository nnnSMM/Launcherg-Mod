// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod domain;
mod infrastructure;
mod interface;
mod launch_mode;
mod main_window_state;
mod lan_companion;
mod usecase;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use interface::{
    command,
    module::{Modules, ModulesExt},
};
use launch_mode::{LaunchMode, LaunchRequests};
use tauri::{
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Listener, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder,
};
#[cfg(all(desktop, not(debug_assertions)))]
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_log::{Target, TargetKind};
use tauri_plugin_window_state::StateFlags;

const TRAY_MENU_WIDTH: f64 = 312.0;
const TRAY_MENU_HEIGHT: f64 = 448.0;
const APP_AUTOSTART_NAME: &str = "Launcherg";
const LEFT_CLICK_TRAY_MENU_DELAY: Duration = Duration::from_millis(280);
/// If no trailing `Click` arrives after `DoubleClick`, clear suppress so a later single-click still works.
const SUPPRESS_LEFT_MENU_RESET_AFTER_DOUBLE_CLICK: Duration = Duration::from_millis(400);

fn runtime_log_filter(metadata: &log::Metadata<'_>) -> bool {
    let target = metadata.target();
    let is_application_log =
        target.starts_with("launcherg") || target.eq_ignore_ascii_case("webview");
    let max_level = if is_application_log {
        log::Level::Info
    } else {
        log::Level::Warn
    };
    metadata.level() <= max_level
}

fn should_destroy_window_on_close(label: &str) -> bool {
    label == "screenshot_window" || command::is_screenshot_notification_label(label)
}

/// Left single-click opens the tray menu after a delay; double-click bumps this to cancel it.
struct TrayLeftClickMenuToken {
    generation: AtomicU64,
    menu_action: Mutex<()>,
    /// After double-click, Windows may emit a trailing left `Click` (Up) that would open the menu;
    /// consume it here instead of scheduling.
    suppress_next_left_menu_open: AtomicBool,
}

impl TrayLeftClickMenuToken {
    fn new() -> Self {
        Self {
            generation: AtomicU64::new(0),
            menu_action: Mutex::new(()),
            suppress_next_left_menu_open: AtomicBool::new(false),
        }
    }

    fn begin_menu_schedule(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn invalidate_scheduled_menu(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
    }

    fn generation_matches(&self, expected: u64) -> bool {
        self.generation.load(Ordering::SeqCst) == expected
    }

    fn arm_suppress_next_left_menu_open(&self) {
        self.suppress_next_left_menu_open
            .store(true, Ordering::SeqCst);
    }

    fn take_suppress_next_left_menu_open(&self) -> bool {
        self.suppress_next_left_menu_open
            .swap(false, Ordering::SeqCst)
    }

    fn clear_suppress_next_left_menu_open(&self) {
        self.suppress_next_left_menu_open
            .store(false, Ordering::SeqCst);
    }

    fn run_scheduled_menu_action(&self, expected_generation: u64, action: impl FnOnce()) {
        let _action_guard = self
            .menu_action
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if self.generation_matches(expected_generation) {
            action();
        }
    }

    fn run_immediate_menu_action(&self, action: impl FnOnce()) {
        let _action_guard = self
            .menu_action
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        self.invalidate_scheduled_menu();
        action();
    }
}

fn main() {
    tauri::Builder::default()
        .manage(command::ScreenshotNotifications::default())
        .manage(interface::shortcut::ScreenshotShortcut::default())
        .manage(interface::shortcut::MemoShortcut::default())
        .manage(interface::shortcut::UpscaleShortcut::default())
        .manage(interface::shortcut::PendingDmmGuide::default())
        .manage(lan_companion::LanCompanion::default())
        .manage(LaunchRequests::new(LaunchMode::from_args(std::env::args())))
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name(APP_AUTOSTART_NAME)
                .arg("--autostart")
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Err(e) = launch_mode::request(app, LaunchMode::from_args(argv)) {
                eprintln!("Failed to emit launch request: {}", e);
            }
            if let Err(e) = app.emit("single-instance", ()) {
                eprintln!("Failed to emit single-instance event: {}", e);
            }
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if interface::shortcut::upscale::handle_key(app, *shortcut) {
                        return;
                    }
                    let app_handle = app.clone();
                    let shortcut = *shortcut;
                    tauri::async_runtime::spawn(async move {
                        interface::shortcut::handle_shortcut(app_handle, shortcut).await;
                    });
                })
                .build(),
        )
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(window_state_flags())
                .map_label(|label| match label {
                    "main" => "untracked-main",
                    _ if label.starts_with("play_memo_scaled_") => "untracked-scaled-memo",
                    _ => label,
                })
                .with_denylist(&["untracked-main", "untracked-scaled-memo", "overlay"])
                .build(),
        )
        .plugin(main_window_state::init())
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                // Let the native close finish after window-state has captured the memo size.
                if window.label().starts_with("play_memo_") {
                    return;
                }
                // Ephemeral screenshot windows must release their WebView resources on close.
                // Persistent windows (main, overlay, tray_menu) keep their existing hide behavior.
                if should_destroy_window_on_close(window.label()) {
                    println!("[main] {} close requested, destroying", window.label());
                    let _ = window.destroy();
                } else {
                    if window.label() == "main" {
                        save_current_window_state(window.app_handle());
                    }
                    // Hide other windows instead of closing
                    if let Err(e) = window.hide() {
                        eprintln!("Failed to hide window {}: {}", window.label(), e);
                    }
                    api.prevent_close();
                }
            }
            #[cfg(windows)]
            tauri::WindowEvent::Focused(false) if window.label().starts_with("play_memo_") => {
                interface::shortcut::reset_memo_taskbar(window.app_handle(), window.label());
                if window.label().starts_with("play_memo_scaled_") {
                    let _ = window.close();
                }
            }
            tauri::WindowEvent::Focused(false) if window.label() == "tray_menu" => {
                let _ = window.hide();
            }
            _ => {}
        })
        .setup(
            |app| -> std::result::Result<(), Box<dyn std::error::Error>> {
                // デバッグビルドでは current_exe() が target/debug を返すため、
                // autostart 登録を実行するとリリース版のRunエントリを開発用パスで上書きしてしまう。
                // リリースビルドのみで登録・補修を行う。
                #[cfg(all(desktop, not(debug_assertions)))]
                {
                    let autostart_manager = app.autolaunch();
                    // 常に enable() を呼び、インストーラーが登録した引数なしエントリを
                    // --autostart 付きのエントリで上書きする（次回起動以降に有効）
                    if let Err(e) = autostart_manager.enable() {
                        eprintln!("Failed to enable autostart: {}", e);
                    }
                    if let Err(e) = ensure_windows_autostart_entry(app) {
                        eprintln!("Failed to repair Windows autostart entry: {}", e);
                    }
                }

                let handle = app.handle().clone();
                if let Err(e) = handle.global_shortcut().unregister_all() {
                    eprintln!("Failed to unregister all shortcuts on startup: {}", e);
                }

                // Hide main window decorations (official title bar) here instead of tauri.conf.json
                // to fix window size saving issues on Windows.
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.set_decorations(false);
                }

                // Modulesの初期化を先に行う
                let modules = Arc::new(tauri::async_runtime::block_on(Modules::new(app.handle()))?);
                app.manage(modules);
                command::prepare_upscale_shortcut(app.handle().clone());

                app.manage(TrayLeftClickMenuToken::new());

                let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                    .tooltip("Launcherg")
                    .show_menu_on_left_click(false)
                    .on_tray_icon_event(|tray, event| {
                        let app = tray.app_handle();
                        match event {
                            TrayIconEvent::DoubleClick { button, .. } => {
                                if matches!(button, MouseButton::Left) {
                                    let token_state = app.state::<TrayLeftClickMenuToken>();
                                    token_state.run_immediate_menu_action(|| {
                                        token_state.arm_suppress_next_left_menu_open();
                                        if let Err(e) = launch_mode::request(app, LaunchMode::Normal) {
                                            eprintln!("Failed to request normal mode from tray: {}", e);
                                        }
                                        if let Err(e) = show_main_window(app) {
                                            eprintln!(
                                                "Failed to show main window from tray double-click: {}",
                                                e
                                            );
                                        }
                                    });
                                    let app_reset = app.clone();
                                    tauri::async_runtime::spawn(async move {
                                        tokio::time::sleep(
                                            SUPPRESS_LEFT_MENU_RESET_AFTER_DOUBLE_CLICK,
                                        )
                                        .await;
                                        app_reset
                                            .state::<TrayLeftClickMenuToken>()
                                            .clear_suppress_next_left_menu_open();
                                    });
                                }
                            }
                            TrayIconEvent::Click {
                                position,
                                button,
                                button_state,
                                ..
                            } => {
                                if button_state != MouseButtonState::Up {
                                    return;
                                }
                                match button {
                                    MouseButton::Right => {
                                        schedule_tray_menu(app, position, Duration::ZERO);
                                    }
                                    MouseButton::Left => {
                                        if !app.state::<TrayLeftClickMenuToken>()
                                            .take_suppress_next_left_menu_open()
                                        {
                                            schedule_tray_menu(app, position, LEFT_CLICK_TRAY_MENU_DELAY);
                                        }
                                    }
                                    _ => {}
                                }
                            }
                            _ => {}
                        }
                    });
                if let Some(icon) = app.default_window_icon() {
                    tray_builder = tray_builder.icon(icon.clone());
                } else {
                    eprintln!("Default tray icon is not available; building tray without an icon.");
                }
                let _tray = tray_builder.build(app)?;

                let app_handle = app.handle().clone();
                app.listen("single-instance", move |_event| {
                    if let Err(e) = show_main_window(&app_handle) {
                        eprintln!("Failed to show main window for single instance: {}", e);
                    }
                });

                // スタートアップ起動（PC起動時の自動起動）の場合はウィンドウを表示しない
                let is_autostart = std::env::args().any(|arg| arg == "--autostart");
                if !is_autostart {
                    if let Err(e) = show_main_window(app.handle()) {
                        eprintln!("Failed to show main window on startup: {}", e);
                    }
                }
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let modules = handle.state::<Arc<Modules>>();

                    // Register launch shortcut
                    if let Ok(Some(shortcut_key)) = modules
                        .collection_use_case()
                        .get_app_setting("shortcut_key".to_string())
                        .await
                    {
                        if !shortcut_key.is_empty() {
                            if let Ok(shortcut) = shortcut_key.parse::<Shortcut>() {
                                if !handle.global_shortcut().is_registered(shortcut) {
                                    if let Err(e) = handle.global_shortcut().register(shortcut) {
                                        eprintln!("Failed to register shortcut on startup: {}", e);
                                    }
                                }
                            }
                        }
                    }
                });

                Ok(())
            },
        )
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .filter(runtime_log_filter)
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir { file_name: None }),
                ])
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            lan_companion::start_lan_companion,
            lan_companion::lan_companion_addresses,
            lan_companion::stop_lan_companion,
            lan_companion::send_lan_companion,
            command::create_elements_in_pc,
            command::get_nearest_key_and_distance,
            command::upload_image,
            command::upsert_collection_element,
            command::prepare_collection_element_replacement,
            command::finalize_collection_element_replacement,
            command::rollback_collection_element_replacement,
            command::renew_collection_element_replacement,
            command::get_collection_element_replacement_status,
            command::update_collection_element_icon,
            command::get_default_import_dirs,
            command::get_store_import_dirs,
            command::play_game,
            command::get_play_time_minutes,
            command::get_collection_element,
            command::delete_collection_element,
            command::get_not_registered_detail_element_ids,
            command::create_element_details,
            command::get_all_elements,
            command::get_pending_game_images,
            command::repair_game_images,
            command::update_element_like,
            command::update_element_play_status, // 追加
            command::update_play_status_batch,
            command::adjust_untracked_play_time_seconds,
            command::get_collection_element_daily_play_times,
            command::get_all_collection_element_daily_play_times,
            command::open_folder,
            command::get_all_game_cache_last_updated,
            command::update_all_game_cache,
            command::get_game_candidates,
            command::search_all_game_cache,
            command::get_exe_path_by_lnk,
            command::get_game_cache_by_id,
            command::save_screenshot_by_pid,
            command::save_fullscreen_screenshot,
            command::connect_screenshot_notification,
            command::dismiss_screenshot_notification,
            command::send_right_click,
            command::read_memo_image,
            command::send_right_click_for_tracking_game,
            command::update_game_image,
            command::get_app_setting,
            command::set_app_setting,
            command::discord_presence_status,
            command::discord_presence_set_enabled,
            command::discord_presence_game,
            command::discord_presence_set_game,
            command::discord_presence_retry,
            command::get_game_screenshot_cache,
            command::upsert_game_screenshot_cache,
            command::launch_shortcut_game,
            command::update_shortcut_registration,
            command::update_pause_shortcut_registration,
            command::update_screenshot_shortcut_registration,
            command::toggle_pause_tracking,
            interface::logic::connect_pause_indicator,
            command::resume_pause_tracking,
            command::restore_foreground_window,
            command::get_pause_state,
            command::get_tracking_state,
            command::cancel_dmm_wait,
            command::get_game_screenshots,
            command::get_all_screenshots,
            command::get_screenshot_games,
            command::repair_screenshot_thumbnail,
            command::open_screenshot_window,
            command::app_log,
            command::import_screenshot,
            command::delete_screenshot,
            command::delete_screenshots,
            command::update_screenshots_order,
            command::update_collection_element_path,
            command::manage_dmm_shortcut,
            command::delete_collection_element_logical,
            command::show_main_window,
            command::save_main_window_state,
            main_window_state::is_main_window_fullscreen,
            main_window_state::set_main_window_fullscreen,
            main_window_state::restore_main_window_fullscreen,
            command::hide_tray_menu,
            command::quit_app,
            launch_mode::get_launch_request,
            interface::shortcut::take_dmm_guide,
            interface::shortcut::upscale::upscale_generation,
            interface::shortcut::upscale::start_game_upscale,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::ExitRequested { .. }) {
                app.state::<interface::shortcut::UpscaleShortcut>().stop();
                if let Some(modules) = app.try_state::<Arc<Modules>>() {
                    modules.discord_presence.begin_shutdown();
                }
            }
        });
}

fn show_main_window(app_handle: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app_handle.get_webview_window("main") {
        let _ = window.unminimize();
        window.show()?;
        window.set_focus()?;
    }

    if let Some(window) = app_handle.get_webview_window("tray_menu") {
        let _ = window.hide();
    }

    Ok(())
}

fn window_state_flags() -> StateFlags {
    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED | StateFlags::FULLSCREEN
}

fn save_current_window_state(app_handle: &AppHandle) {
    if let Err(error) = main_window_state::save(app_handle) {
        log::error!("Failed to save normal window: {error}");
    }
}

#[cfg(all(windows, desktop, not(debug_assertions)))]
fn ensure_windows_autostart_entry<R: tauri::Runtime>(app: &tauri::App<R>) -> anyhow::Result<()> {
    use winreg::enums::{RegType::REG_BINARY, HKEY_CURRENT_USER, KEY_SET_VALUE};
    use winreg::{RegKey, RegValue};

    const RUN_KEY: &str = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run";
    const STARTUP_APPROVED_RUN_KEY: &str =
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
    const STARTUP_APPROVED_ENABLED: [u8; 12] = [
        0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ];

    let exe_path = std::env::current_exe()?;
    let command = format!("\"{}\" --autostart", exe_path.display());
    let legacy_app_name = app.package_info().name.as_str();
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);

    let run_key = hkcu.open_subkey_with_flags(RUN_KEY, KEY_SET_VALUE)?;
    run_key.set_value(APP_AUTOSTART_NAME, &command)?;
    if !legacy_app_name.eq_ignore_ascii_case(APP_AUTOSTART_NAME) {
        let _ = run_key.delete_value(legacy_app_name);
    }

    if let Ok(startup_approved_key) =
        hkcu.open_subkey_with_flags(STARTUP_APPROVED_RUN_KEY, KEY_SET_VALUE)
    {
        startup_approved_key.set_raw_value(
            APP_AUTOSTART_NAME,
            &RegValue {
                vtype: REG_BINARY,
                bytes: STARTUP_APPROVED_ENABLED.to_vec(),
            },
        )?;
        if !legacy_app_name.eq_ignore_ascii_case(APP_AUTOSTART_NAME) {
            let _ = startup_approved_key.delete_value(legacy_app_name);
        }
    }

    Ok(())
}

#[cfg(all(not(windows), desktop, not(debug_assertions)))]
fn ensure_windows_autostart_entry<R: tauri::Runtime>(_app: &tauri::App<R>) -> anyhow::Result<()> {
    Ok(())
}

fn schedule_tray_menu(app: &AppHandle, position: PhysicalPosition<f64>, delay: Duration) {
    let generation = app.state::<TrayLeftClickMenuToken>().begin_menu_schedule();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if !delay.is_zero() {
            tokio::time::sleep(delay).await;
        }
        if !app
            .state::<TrayLeftClickMenuToken>()
            .generation_matches(generation)
        {
            return;
        }
        // WebView creation can wait on the UI thread. Keep it off that thread
        // and outside the click lock so double-click can cancel even mid-build.
        if app.get_webview_window("tray_menu").is_none() {
            let handle = app.clone();
            if let Err(error) =
                tauri::async_runtime::spawn_blocking(move || create_tray_menu_window(&handle))
                    .await
                    .and_then(|result| result)
            {
                eprintln!("Failed to create tray menu: {error}");
                return;
            }
        }
        let handle = app.clone();
        if let Err(error) = app.run_on_main_thread(move || {
            handle
                .state::<TrayLeftClickMenuToken>()
                .run_scheduled_menu_action(generation, || {
                    if let Err(error) = toggle_tray_menu_window(&handle, position) {
                        eprintln!("Failed to toggle tray menu: {error}");
                    }
                });
        }) {
            eprintln!("Failed to schedule tray menu: {error}");
        }
    });
}

fn create_tray_menu_window(app_handle: &AppHandle) -> tauri::Result<()> {
    static CREATING: Mutex<()> = Mutex::new(());
    let _guard = CREATING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if app_handle.get_webview_window("tray_menu").is_some() {
        return Ok(());
    }

    WebviewWindowBuilder::new(
        app_handle,
        "tray_menu",
        WebviewUrl::App("index.html".into()),
    )
    .title("Launcherg Menu")
    .inner_size(TRAY_MENU_WIDTH, TRAY_MENU_HEIGHT)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .build()?;

    Ok(())
}

fn toggle_tray_menu_window(
    app_handle: &AppHandle,
    position: PhysicalPosition<f64>,
) -> tauri::Result<()> {
    let Some(window) = app_handle.get_webview_window("tray_menu") else {
        return Ok(());
    };

    if window.is_visible()? {
        window.hide()?;
        return Ok(());
    }

    let (x, y) = tray_menu_position(app_handle, position)?;
    window.set_position(PhysicalPosition::new(x, y))?;
    window.show()?;
    window.set_focus()?;

    Ok(())
}

fn tray_menu_position(
    app_handle: &AppHandle,
    position: PhysicalPosition<f64>,
) -> tauri::Result<(i32, i32)> {
    let menu_width = TRAY_MENU_WIDTH as i32;
    let menu_height = TRAY_MENU_HEIGHT as i32;
    let px = position.x.round() as i32;
    let py = position.y.round() as i32;

    let monitor = app_handle
        .available_monitors()?
        .into_iter()
        .find(|monitor| {
            let origin = monitor.position();
            let size = monitor.size();
            px >= origin.x
                && px <= origin.x + size.width as i32
                && py >= origin.y
                && py <= origin.y + size.height as i32
        })
        .or(app_handle.primary_monitor()?);

    if let Some(monitor) = monitor {
        let origin = monitor.position();
        let size = monitor.size();
        let left = origin.x;
        let top = origin.y;
        let right = origin.x + size.width as i32;
        let bottom = origin.y + size.height as i32;

        let x = clamp_position(px - menu_width + 24, left + 8, right - menu_width - 8);
        let preferred_y = py - menu_height - 12;
        let fallback_y = py + 12;
        let y = if preferred_y < top + 8 {
            fallback_y
        } else {
            preferred_y
        };
        let y = clamp_position(y, top + 8, bottom - menu_height - 8);

        Ok((x, y))
    } else {
        Ok((px - menu_width + 24, py - menu_height - 12))
    }
}

fn clamp_position(value: i32, min: i32, max: i32) -> i32 {
    if min > max {
        min
    } else {
        value.clamp(min, max)
    }
}

#[cfg(test)]
mod tests {
    use super::{runtime_log_filter, should_destroy_window_on_close, TrayLeftClickMenuToken};

    fn metadata(level: log::Level, target: &'static str) -> log::Metadata<'static> {
        log::Metadata::builder().level(level).target(target).build()
    }

    #[test]
    fn runtime_log_filter_keeps_operational_logs() {
        assert!(runtime_log_filter(&metadata(
            log::Level::Error,
            "launcherg::interface::command"
        )));
        assert!(runtime_log_filter(&metadata(
            log::Level::Info,
            "launcherg::usecase::collection"
        )));
    }

    #[test]
    fn runtime_log_filter_drops_dependency_debug_noise() {
        assert!(!runtime_log_filter(&metadata(
            log::Level::Info,
            "sqlx::query"
        )));
        assert!(!runtime_log_filter(&metadata(
            log::Level::Debug,
            "hyper_util::client"
        )));
        assert!(!runtime_log_filter(&metadata(
            log::Level::Trace,
            "h2::proto::connection"
        )));
        assert!(runtime_log_filter(&metadata(
            log::Level::Warn,
            "hyper_util::client"
        )));
    }

    #[test]
    fn ephemeral_screenshot_windows_are_destroyed_on_close() {
        assert!(should_destroy_window_on_close("screenshot_window"));
        assert!(should_destroy_window_on_close(
            "screenshot_notification_4c4a9446-77d9-47b0-b16f-cf05fb60ac02"
        ));
    }

    #[test]
    fn persistent_windows_keep_their_hide_on_close_behavior() {
        for label in ["main", "overlay", "tray_menu"] {
            assert!(!should_destroy_window_on_close(label), "{label}");
        }
        assert!(!should_destroy_window_on_close("screenshot_notification"));
        assert!(!should_destroy_window_on_close(
            "screenshot_notification-preview"
        ));
    }

    #[test]
    fn only_the_main_webview_is_created_at_startup() {
        let config: tauri::utils::config::Config =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config.app.windows.len(), 1);
        assert_eq!(config.app.windows[0].label, "main");
        assert!(config.app.windows[0].create);
    }

    #[test]
    fn newer_clicks_cancel_a_menu_while_its_window_is_being_created() {
        let token = TrayLeftClickMenuToken::new();
        let first = token.begin_menu_schedule();
        let second = token.begin_menu_schedule();
        token.run_scheduled_menu_action(first, || panic!("stale click"));
        token.run_immediate_menu_action(|| {});
        token.run_scheduled_menu_action(second, || panic!("cancelled by double click"));
    }

    #[test]
    fn invalidating_a_pending_left_click_prevents_its_delayed_action() {
        let token = TrayLeftClickMenuToken::new();
        let scheduled_generation = token.begin_menu_schedule();
        let mut immediate_ran = false;

        token.run_immediate_menu_action(|| immediate_ran = true);

        assert!(immediate_ran);
        assert!(!token.generation_matches(scheduled_generation));
    }

    #[test]
    fn an_immediate_action_cannot_be_overtaken_by_a_scheduled_action() {
        use std::sync::{Arc, Barrier, Mutex};
        use std::thread;

        let token = Arc::new(TrayLeftClickMenuToken::new());
        let generation = token.begin_menu_schedule();
        let order = Arc::new(Mutex::new(Vec::new()));
        let scheduled_started = Arc::new(Barrier::new(2));
        let release_scheduled = Arc::new(Barrier::new(2));

        let scheduled_token = Arc::clone(&token);
        let scheduled_order = Arc::clone(&order);
        let scheduled_started_thread = Arc::clone(&scheduled_started);
        let release_scheduled_thread = Arc::clone(&release_scheduled);
        let scheduled = thread::spawn(move || {
            scheduled_token.run_scheduled_menu_action(generation, || {
                scheduled_started_thread.wait();
                release_scheduled_thread.wait();
                scheduled_order.lock().unwrap().push("scheduled");
            });
        });

        scheduled_started.wait();
        let immediate_token = Arc::clone(&token);
        let immediate_order = Arc::clone(&order);
        let immediate = thread::spawn(move || {
            immediate_token.run_immediate_menu_action(|| {
                immediate_order.lock().unwrap().push("immediate");
            });
        });
        release_scheduled.wait();

        scheduled.join().unwrap();
        immediate.join().unwrap();
        assert_eq!(*order.lock().unwrap(), ["scheduled", "immediate"]);
    }
}

use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_global_shortcut::Shortcut;

use crate::domain::dmm_shortcut::StoreShortcutRequired;
use crate::infrastructure::windowsimpl::upscale::live;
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

pub(crate) mod upscale;
pub(crate) use upscale::UpscaleShortcut;

#[cfg(windows)]
mod memo_taskbar {
    use windows::Win32::{
        Foundation::{HWND, RECT},
        Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONULL},
        System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
        UI::{
            Shell::{ITaskbarList2, TaskbarList},
            WindowsAndMessaging::{GetClientRect, GetWindowRect},
        },
    };

    fn covers_monitor(game: RECT, client: RECT, screen: RECT) -> bool {
        game.left <= screen.left
            && game.top <= screen.top
            && game.right >= screen.right
            && game.bottom >= screen.bottom
            && client.right >= screen.right - screen.left
            && client.bottom >= screen.bottom - screen.top
    }

    fn fullscreen_on_same_display(game: HWND, memo: HWND) -> bool {
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let mut rect = RECT::default();
        let mut client = RECT::default();
        unsafe {
            let monitor = MonitorFromWindow(game, MONITOR_DEFAULTTONULL);
            monitor == MonitorFromWindow(memo, MONITOR_DEFAULTTONULL)
                && GetMonitorInfoW(monitor, &mut info).as_bool()
                && GetWindowRect(game, &mut rect).is_ok()
                && GetClientRect(game, &mut client).is_ok()
                && covers_monitor(rect, client, info.rcMonitor)
        }
    }

    // Use the WebView UI thread's COM apartment. Only the memo HWND is marked.
    pub(super) fn update(window: &tauri::WebviewWindow, game: Option<isize>) {
        let memo = window.clone();
        let result = window.run_on_main_thread(move || {
            let Ok(handle) = memo.hwnd() else { return };
            let hwnd = HWND(handle.0 as isize);
            let fullscreen = game.is_some_and(|game| fullscreen_on_same_display(HWND(game), hwnd));
            let result = unsafe {
                CoCreateInstance::<_, ITaskbarList2>(&TaskbarList, None, CLSCTX_INPROC_SERVER)
                    .and_then(|list| {
                        list.HrInit()?;
                        list.MarkFullscreenWindow(hwnd, fullscreen)
                    })
            };
            if let Err(error) = result {
                log::warn!("Failed to update play memo taskbar mode: {error}");
            }
        });
        if let Err(error) = result {
            log::warn!("Failed to schedule play memo taskbar update: {error}");
        }
    }

    #[test]
    fn only_full_display_game_content_qualifies() {
        let screen = RECT {
            left: -1920,
            top: 0,
            right: 0,
            bottom: 1080,
        };
        let client = RECT {
            right: 1920,
            bottom: 1080,
            ..Default::default()
        };
        assert!(covers_monitor(screen, client, screen));
        assert!(!covers_monitor(
            screen,
            RECT {
                bottom: 1040,
                ..client
            },
            screen
        ));
        assert!(!covers_monitor(
            RECT {
                left: -1900,
                ..screen
            },
            client,
            screen
        ));
    }
}

// The Start menu can trigger both WebView focus loss and WM_CLOSE from
// fullscreen teardown. Keep this WebView alive through the focus transition.
// Register this handler once, even if the memo spans several fullscreen runs.
pub(crate) fn on_memo_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    let scaled = window.label().starts_with("play_memo_scaled_");
    let restore_focus = match event {
        tauri::WindowEvent::CloseRequested { api, .. } if scaled => {
            api.prevent_close();
            true
        }
        tauri::WindowEvent::Focused(false) => false,
        _ => return,
    };
    let Some(memo) = window.app_handle().get_webview_window(window.label()) else {
        return;
    };
    if !scaled {
        memo_taskbar::update(&memo, None);
    } else if let Err(error) = hide_scaled_memo(&memo, restore_focus) {
        log::warn!("Failed to hide fullscreen play memo: {error}");
    }
}

fn hide_scaled_memo(window: &tauri::WebviewWindow, restore_focus: bool) -> tauri::Result<()> {
    use windows::Win32::Foundation::HWND;
    let hwnd = HWND(window.hwnd()?.0 as isize);
    let display = live::current();
    if let Some(owner) = display.as_ref().filter(|_| restore_focus) {
        owner.return_from_memo(hwnd);
    }
    if window.is_visible()? {
        window.hide()?;
        memo_taskbar::update(window, None);
    }
    // The cursor worker resumes hit testing as soon as we detach. A still
    // visible memo at the pointer position would look like a foreign window.
    if let Some(owner) = display {
        owner.detach_memo(hwnd);
    }
    Ok(())
}

// Only tracking completion or disabling the shortcut retires a cached memo.
fn retire_memo(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    if !window.label().starts_with("play_memo_scaled_") {
        return window.close();
    }
    let memo = window.clone();
    window.run_on_main_thread(move || {
        if let Err(error) = hide_scaled_memo(&memo, false).and_then(|_| memo.destroy()) {
            log::warn!("Failed to release fullscreen play memo: {error}");
        }
    })
}

fn memo_game_id(label: &str) -> Option<i32> {
    let id = label.strip_prefix("play_memo_")?;
    id.strip_prefix("scaled_").unwrap_or(id).parse().ok()
}

pub(crate) fn close_play_memos(app: &AppHandle, game: Option<i32>) {
    for (label, window) in app.webview_windows() {
        if let Some(id) = memo_game_id(&label) {
            if game.is_none() || game == Some(id) {
                if let Err(error) = retire_memo(&window) {
                    log::warn!("Failed to close play memo: {error}");
                }
            }
        }
    }
}

async fn toggle_play_memo(
    app: &AppHandle,
    target: CaptureTarget,
    game_hwnd: isize,
) -> tauri::Result<()> {
    let display = live::for_game(game_hwnd);
    let minimum = super::logic::scaled::memo_minimum(1.);
    let label = if display.is_some() {
        format!("play_memo_scaled_{}", target.session.game_id)
    } else {
        format!("play_memo_{}", target.session.game_id)
    };
    let window = match app.get_webview_window(&label) {
        Some(window) if window.is_visible()? && !window.is_minimized()? => return window.close(),
        Some(window) => window,
        None => tauri::WebviewWindowBuilder::new(
            app,
            label,
            tauri::WebviewUrl::App("index.html".into()),
        )
        .title("プレイメモ")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .resizable(true)
        .focused(false)
        .inner_size(420.0, 360.0)
        .min_inner_size(minimum.width, minimum.height)
        .center()
        .visible(false)
        .build()?,
    };
    // A game can finish or the key can be disabled before the WebView is registered.
    let state = app.state::<MemoShortcut>();
    let binding = state.0.read().await;
    let manager = app.state::<Arc<Modules>>();
    if binding.active.is_none()
        || !manager
            .pause_manager()
            .screenshot_sessions()
            .contains(&target.session)
    {
        return retire_memo(&window);
    }
    if window.is_minimized()? {
        window.unminimize()?;
    }
    if let Some(display) = display {
        use super::logic::scaled::{place, Anchor};
        use windows::Win32::Foundation::HWND;
        let hwnd = HWND(window.hwnd()?.0 as isize);
        let result = (|| {
            place(&window, &display, Anchor::CenteredMemo, (420., 360.), 0.)?;
            if !display.attach_memo(hwnd) {
                return window.close();
            }
            memo_taskbar::update(&window, Some(display.overlay.0));
            window.show()?;
            window.set_focus()
        })();
        if result.is_err() {
            // Use the same hide-before-detach path if showing or focusing failed.
            let _ = window.close();
        }
        return result;
    }
    #[cfg(windows)]
    memo_taskbar::update(&window, Some(game_hwnd));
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
    // While typing, the foreground window belongs to Launcherg, not the game.
    if memo {
        for (label, window) in app_handle.webview_windows() {
            let Some(id) = memo_game_id(&label) else {
                continue;
            };
            if window.is_focused().unwrap_or(false) {
                if let Err(error) = window.close() {
                    log::warn!("Failed to close play memo: {error}");
                } else if !label.starts_with("play_memo_scaled_") {
                    super::logic::focus_tracking_game(modules.pause_manager(), id);
                }
                return;
            }
        }
    }
    if memo || app_handle.state::<ScreenshotShortcut>().matches(shortcut) {
        let action = if memo { "memo" } else { "screenshot" };
        if let Some((hwnd, process)) = super::logic::control_game_window() {
            let sessions = modules.pause_manager().screenshot_sessions();
            if !sessions.is_empty() {
                if let Some(target) = CaptureTarget::for_shortcut(&sessions, hwnd, process).await {
                    if live::for_game(hwnd).is_some() {
                        log::info!("Fullscreen {action} shortcut matched the tracked game");
                    }
                    if memo {
                        if modules
                            .pause_manager()
                            .screenshot_sessions()
                            .contains(&target.session)
                        {
                            if let Err(error) = toggle_play_memo(&app_handle, target, hwnd).await {
                                log::warn!("Failed to open play memo: {error}");
                                let _ = app_handle.emit_to(
                                    "main",
                                    "game-launch-notice",
                                    (0, "MEMO_OPEN_FAILED"),
                                );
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
        if live::current().is_some() {
            log::warn!(
                "Fullscreen {action} shortcut ignored: no matching foreground tracking session"
            );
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
                            .play_game_and_track(app_handle.clone().into(), game_id, false)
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

    #[test]
    #[ignore = "requires WebView2; creates one non-activating offscreen window"]
    #[allow(deprecated)] // Pump a bounded number of Tauri events between assertions.
    fn scaled_memo_survives_focus_loss_and_repeated_close() -> anyhow::Result<()> {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use windows::Win32::{
            Foundation::{HWND, LPARAM, WPARAM},
            UI::WindowsAndMessaging::*,
        };

        let mut context = tauri::generate_context!();
        context.config_mut().app.windows.clear();
        context.config_mut().identifier = "moe.ryoha.launcherg.memo-test".into();
        let closes = Arc::new(AtomicUsize::new(0));
        let count = closes.clone();
        let mut app = tauri::Builder::default()
            .any_thread()
            .on_window_event(move |window, event| {
                if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                    count.fetch_add(1, Ordering::Relaxed);
                }
                on_memo_event(window, event);
            })
            .build(context)?;
        app.run_iteration(|_, _| {});
        let label = "play_memo_scaled_17";
        let memo = tauri::WebviewWindowBuilder::new(
            &app,
            label,
            tauri::WebviewUrl::External("about:blank".parse()?),
        )
        .incognito(true)
        .decorations(false)
        .skip_taskbar(true)
        .focusable(false)
        .focused(false)
        .visible(false)
        .build()?;
        let hwnd = HWND(memo.hwnd()?.0 as isize);
        let window = memo.as_ref().window();
        for cycle in 1..=8 {
            unsafe {
                SetWindowPos(
                    hwnd,
                    None,
                    -30000,
                    -30000,
                    420,
                    360,
                    SWP_NOACTIVATE | SWP_NOZORDER,
                )?;
            }
            memo.show()?;
            assert!(memo.is_visible()?);
            // Simulate the WebView blur and the renderer's native close in both orders.
            if cycle % 2 == 0 {
                on_memo_event(&window, &tauri::WindowEvent::Focused(false));
                assert!(!memo.is_visible()?);
            }
            unsafe { PostMessageW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0))? };
            memo.close()?;
            for _ in 0..12 {
                app.run_iteration(|_, _| {});
            }
            assert_eq!(closes.load(Ordering::Relaxed), cycle * 2);
            assert!(!memo.is_visible()?);
            on_memo_event(&window, &tauri::WindowEvent::Focused(false));
            assert_eq!(app.get_webview_window(label).unwrap().hwnd()?, memo.hwnd()?);
        }
        close_play_memos(app.handle(), Some(17));
        for _ in 0..12 {
            app.run_iteration(|_, _| {});
        }
        assert!(app.get_webview_window(label).is_none());
        app.cleanup_before_exit();
        Ok(())
    }

    #[test]
    fn memo_toggle_targets_only_game_memo_labels() {
        assert_eq!(memo_game_id("play_memo_42"), Some(42));
        assert_eq!(memo_game_id("play_memo_scaled_42"), Some(42));
        assert_eq!(memo_game_id("play_memo_scaled_-2"), Some(-2));
        assert_eq!(memo_game_id("play_memo_scaled_42_other"), None);
        assert_eq!(memo_game_id("play_memo_-2"), Some(-2));
        for label in ["main", "overlay", "play_memo_", "play_memo_1_preview"] {
            assert_eq!(memo_game_id(label), None);
        }
    }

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

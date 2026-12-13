use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

use super::module::{Modules, ModulesExt};
use crate::usecase::{
    game_tracker::{hide_pause_overlay, query_process_key},
    pause_manager::{PauseManager, ProcessKey, TrackingOwner, TrackingSession},
};

#[cfg(windows)]
use windows::Win32::{
    Foundation::{BOOL, HWND, LPARAM},
    UI::WindowsAndMessaging::{
        EnumWindows, GetForegroundWindow, GetWindow, GetWindowThreadProcessId, IsIconic,
        IsWindowVisible, SetForegroundWindow, ShowWindowAsync, GW_OWNER, SW_RESTORE,
    },
};

#[derive(Clone, Copy)]
struct OverlayBinding {
    target: TrackingSession,
    return_to: Option<isize>,
}

fn overlay_binding() -> &'static Mutex<Option<OverlayBinding>> {
    static BINDING: OnceLock<Mutex<Option<OverlayBinding>>> = OnceLock::new();
    BINDING.get_or_init(|| Mutex::new(None))
}

#[cfg(windows)]
fn window_pid(hwnd: HWND) -> Option<u32> {
    let mut pid = 0;
    let thread = unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    (thread != 0 && pid != 0).then_some(pid)
}

#[cfg(windows)]
fn game_window(hwnd: HWND) -> bool {
    hwnd.0 != 0 && unsafe { IsWindowVisible(hwnd).as_bool() && GetWindow(hwnd, GW_OWNER).0 == 0 }
}

#[cfg(windows)]
pub(crate) fn foreground_game_window() -> Option<(isize, ProcessKey)> {
    let hwnd = unsafe { GetForegroundWindow() };
    if !game_window(hwnd) {
        return None;
    }
    Some((hwnd.0, query_process_key(window_pid(hwnd)?)?))
}

#[cfg(not(windows))]
pub(crate) fn foreground_game_window() -> Option<(isize, ProcessKey)> {
    None
}

fn overlay_is_foreground(app: &AppHandle) -> bool {
    #[cfg(windows)]
    {
        app.get_webview_window("overlay")
            .and_then(|window| window.hwnd().ok())
            .is_some_and(|hwnd| hwnd.0 as isize == unsafe { GetForegroundWindow().0 })
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        false
    }
}

pub(crate) fn refresh_control_target(app: &AppHandle, manager: &PauseManager) {
    let guard = manager.transition();
    let foreground = foreground_game_window().map(|(_, process)| process);
    let overlay = {
        let mut slot = overlay_binding()
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if overlay_is_foreground(app) {
            slot.map(|binding| binding.target.owner)
        } else {
            if slot.is_some_and(|binding| {
                foreground.is_some_and(|process| process != binding.target.process)
            }) && hide_pause_overlay(app).is_ok()
            {
                *slot = None;
            }
            None
        }
    };
    let changed = manager.update_control_target(&guard, foreground, overlay);
    drop(guard);
    if changed {
        let _ = app.emit("tracking-state-changed", ());
    }
}

#[cfg(windows)]
pub(crate) fn focus_tracking_game(manager: &PauseManager, id: i32) {
    let Some((session, _guard)) = manager.tracking_game_guard(id, None) else {
        return;
    };
    if query_process_key(session.process_id) != Some(session.process) {
        return;
    }
    if foreground_game_window().is_some_and(|(_, process)| process == session.process) {
        return;
    }
    let mut candidates = (session.process_id, Vec::<HWND>::new());
    unsafe extern "system" fn collect(hwnd: HWND, context: LPARAM) -> BOOL {
        let candidates = unsafe { &mut *(context.0 as *mut (u32, Vec<HWND>)) };
        if game_window(hwnd) && window_pid(hwnd) == Some(candidates.0) {
            candidates.1.push(hwnd);
        }
        BOOL(1)
    }
    let _ = unsafe { EnumWindows(Some(collect), LPARAM((&mut candidates as *mut _) as isize)) };
    if let [hwnd] = candidates.1.as_slice() {
        if window_pid(*hwnd) != Some(session.process_id)
            || query_process_key(session.process_id) != Some(session.process)
        {
            return;
        }
        unsafe {
            if IsIconic(*hwnd).as_bool() {
                let _ = ShowWindowAsync(*hwnd, SW_RESTORE);
            }
            let _ = SetForegroundWindow(*hwnd);
        }
    }
}

#[cfg(not(windows))]
pub(crate) fn focus_tracking_game(_manager: &PauseManager, _id: i32) {}

pub(crate) fn dismiss_bound_overlay(app: &AppHandle, owner: TrackingOwner) {
    if let Ok(mut binding) = overlay_binding().lock() {
        if binding.is_some_and(|binding| binding.target.owner == owner) {
            if let Err(error) = hide_pause_overlay(app) {
                eprintln!("Failed to hide pause overlay: {error}");
            }
            *binding = None;
        }
    }
}

// The bundled CLI does not support `create: false` in app.windows.
// Keep this WebView out of the startup list and build it only for gameplay.
fn pause_overlay_config() -> tauri::utils::config::WindowConfig {
    tauri::utils::config::WindowConfig {
        label: "overlay".into(),
        url: tauri::WebviewUrl::App("/#/overlay".into()),
        title: "Overlay".into(),
        fullscreen: true,
        resizable: false,
        transparent: true,
        always_on_top: true,
        decorations: false,
        skip_taskbar: true,
        visible: false,
        focus: false,
        ..Default::default()
    }
}

// Called from game launch / asynchronous pause handlers, never from the UI thread.
fn ensure_pause_overlay(app: &AppHandle) -> anyhow::Result<()> {
    static CREATING: Mutex<()> = Mutex::new(());
    let _guard = CREATING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if app.get_webview_window("overlay").is_none() {
        tauri::WebviewWindowBuilder::from_config(app, &pause_overlay_config())?.build()?;
    }
    Ok(())
}

pub(crate) fn prepare_pause_overlay(app: AppHandle) {
    if app.get_webview_window("overlay").is_some() {
        return;
    }
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = ensure_pause_overlay(&app) {
            eprintln!("Failed to prepare pause overlay: {error}");
        }
    });
}

pub fn toggle_pause_and_notify(app: &AppHandle, modules: &Modules) -> anyhow::Result<bool> {
    refresh_control_target(app, modules.pause_manager());
    let target = modules
        .pause_manager()
        .tracking_session()
        .ok_or_else(|| anyhow::anyhow!("対象ゲームを特定できません"))?;
    // A very early pause can race the background preparation.
    ensure_pause_overlay(app)?;
    apply_pause_transition(app, modules.pause_manager(), target, false)
}

pub fn resume_pause_and_notify(app: &AppHandle, modules: &Modules) -> anyhow::Result<bool> {
    let target = overlay_binding()
        .lock()
        .ok()
        .and_then(|binding| binding.map(|binding| binding.target))
        .ok_or_else(|| anyhow::anyhow!("ポーズ画面の対象ゲームを特定できません"))?;
    apply_pause_transition(app, modules.pause_manager(), target, true)
}

fn apply_pause_transition(
    app: &AppHandle,
    manager: &PauseManager,
    target: TrackingSession,
    resume: bool,
) -> anyhow::Result<bool> {
    let pause = manager
        .toggle_for(target, resume)
        .map_err(anyhow::Error::msg)?;
    let overlay_matches = overlay_is_foreground(app)
        && overlay_binding()
            .lock()
            .ok()
            .is_some_and(|binding| binding.is_some_and(|binding| binding.target == target));
    let foreground_matches =
        foreground_game_window().is_some_and(|(_, process)| process == target.process);
    if !overlay_matches && !foreground_matches && (resume || !manager.has_single_tracking_session())
    {
        pause.rollback();
        anyhow::bail!("操作対象のウィンドウが切り替わりました");
    }
    let is_paused = pause.is_paused();
    if let Some(window) = app.get_webview_window("overlay") {
        let mut binding = overlay_binding()
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if is_paused {
            let return_to = foreground_game_window()
                .filter(|(_, process)| *process == target.process)
                .map(|(hwnd, _)| hwnd);
            if let Err(error) = window.show() {
                pause.rollback();
                return Err(error.into());
            }
            *binding = Some(OverlayBinding { target, return_to });
            if let Err(error) = window.set_focus() {
                eprintln!("Failed to focus pause overlay: {error}");
                if !window.is_visible().unwrap_or(false) {
                    *binding = None;
                    pause.rollback();
                    return Err(error.into());
                }
            }
        } else if let Some(previous) =
            binding.filter(|binding| binding.target.owner == target.owner)
        {
            let restore = overlay_is_foreground(app);
            if let Err(error) = hide_pause_overlay(app) {
                pause.rollback();
                return Err(error.into());
            }
            *binding = None;
            #[cfg(windows)]
            if let Some(hwnd) = previous.return_to.filter(|_| restore).map(HWND) {
                let foreground = unsafe { GetForegroundWindow() };
                if (foreground.0 == 0 || window_pid(foreground) == Some(std::process::id()))
                    && window_pid(hwnd) == Some(target.process_id)
                    && query_process_key(target.process_id) == Some(target.process)
                    && game_window(hwnd)
                {
                    let _ = unsafe { SetForegroundWindow(hwnd) };
                }
            }
        }
    }
    drop(pause);
    let _ = app.emit("pause-toggled", is_paused);
    let _ = app.emit("tracking-state-changed", ());
    Ok(is_paused)
}

#[cfg(windows)]
pub(crate) fn is_primary_monitor_window(hwnd: isize) -> bool {
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONULL,
    };
    let monitor = unsafe { MonitorFromWindow(HWND(hwnd), MONITOR_DEFAULTTONULL) };
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe { GetMonitorInfoW(monitor, &mut info).as_bool() && info.dwFlags & 1 != 0 }
}

#[cfg(not(windows))]
pub(crate) fn is_primary_monitor_window(_hwnd: isize) -> bool {
    false
}

#[cfg(windows)]
pub(crate) fn cursor_is_over_game(hwnd: isize) -> bool {
    use windows::Win32::{
        Foundation::POINT,
        UI::WindowsAndMessaging::{GetAncestor, GetCursorPos, WindowFromPoint, GA_ROOT},
    };
    let mut point = POINT::default();
    unsafe {
        GetCursorPos(&mut point).is_ok()
            && GetAncestor(WindowFromPoint(point), GA_ROOT) == HWND(hwnd)
    }
}

#[cfg(not(windows))]
pub(crate) fn cursor_is_over_game(_hwnd: isize) -> bool {
    false
}

#[cfg(windows)]
pub(crate) fn has_game_window(pid: u32) -> bool {
    use windows::Win32::{Foundation::RECT, UI::WindowsAndMessaging::GetClientRect};
    struct Search {
        pid: u32,
        found: bool,
    }
    unsafe extern "system" fn find(hwnd: HWND, context: LPARAM) -> BOOL {
        let search = unsafe { &mut *(context.0 as *mut Search) };
        if game_window(hwnd) && window_pid(hwnd) == Some(search.pid) {
            let mut rect = RECT::default();
            if unsafe { GetClientRect(hwnd, &mut rect) }.is_ok()
                && rect.right - rect.left > 400
                && rect.bottom - rect.top > 200
            {
                search.found = true;
                return BOOL(0);
            }
        }
        BOOL(1)
    }
    let mut search = Search { pid, found: false };
    let _ = unsafe { EnumWindows(Some(find), LPARAM((&mut search as *mut Search) as isize)) };
    search.found
}

#[cfg(not(windows))]
pub(crate) fn has_game_window(_pid: u32) -> bool {
    false
}

pub(crate) fn return_from_notification(
    window: &tauri::WebviewWindow,
    hwnd: isize,
    target: ProcessKey,
) {
    #[cfg(windows)]
    if window
        .hwnd()
        .ok()
        .is_some_and(|window| window.0 as isize == unsafe { GetForegroundWindow().0 })
        && game_window(HWND(hwnd))
        && window_pid(HWND(hwnd)) == Some(target.pid)
        && query_process_key(target.pid) == Some(target)
    {
        let _ = unsafe { SetForegroundWindow(HWND(hwnd)) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pause_overlay_stays_hidden_and_unfocused_until_pause() {
        let overlay = pause_overlay_config();
        assert_eq!(overlay.label, "overlay");
        assert_eq!(overlay.url, tauri::WebviewUrl::App("/#/overlay".into()));
        assert!(!overlay.visible && !overlay.focus && overlay.focusable);
        assert!(overlay.fullscreen && overlay.transparent && overlay.always_on_top);
        assert!(overlay.skip_taskbar && !overlay.decorations && !overlay.resizable);
    }
}

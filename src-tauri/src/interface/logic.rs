pub(crate) mod scaled;

use crate::infrastructure::windowsimpl::upscale::live;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

use super::module::{Modules, ModulesExt};
use crate::usecase::{
    game_tracker::{hide_pause_overlay, query_process_key},
    pause_manager::{PauseManager, ProcessKey, TrackingSession},
};

#[cfg(windows)]
use windows::Win32::{
    Foundation::{BOOL, HWND, LPARAM},
    UI::WindowsAndMessaging::{
        EnumWindows, GetForegroundWindow, GetWindow, GetWindowThreadProcessId, IsIconic,
        IsWindowVisible, SetForegroundWindow, ShowWindowAsync, GW_OWNER, SW_RESTORE,
    },
};

const PAUSE_WIDTH: f64 = 184.0;
const PAUSE_HEIGHT: f64 = 38.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct IndicatorBounds {
    left: i32,
    top: i32,
    width: i32,
    height: i32,
}

impl IndicatorBounds {
    fn at_top(x: i32, y: i32, width: u32, scale: f64) -> Self {
        let w = (PAUSE_WIDTH * scale).round() as i32;
        Self {
            left: x + (width as i32 - w).max(0) / 2,
            top: y + (6.0 * scale).round() as i32,
            width: w,
            height: (PAUSE_HEIGHT * scale).round() as i32,
        }
    }

    fn near(self, x: i32, y: i32, faded: bool) -> bool {
        // A wider exit margin keeps the indicator from flickering at the edge.
        let margin = if faded { self.height * 2 } else { self.height };
        (self.left - margin..=self.left + self.width + margin).contains(&x)
            && (self.top - margin..=self.top + self.height + margin).contains(&y)
    }

    fn align(window: &tauri::WebviewWindow, reset_zoom: bool) -> anyhow::Result<Self> {
        if let Some(display) = live::current() {
            return Ok(scaled::place(
                window,
                &display,
                scaled::Anchor::Top,
                (PAUSE_WIDTH, PAUSE_HEIGHT),
                6.,
            )?);
        }
        if reset_zoom {
            window.set_zoom(1.)?;
        }
        let monitor = window
            .primary_monitor()?
            .ok_or_else(|| anyhow::anyhow!("主画面を確認できませんでした"))?;
        let work = monitor.work_area();
        let bounds = Self::at_top(
            work.position.x,
            work.position.y,
            work.size.width,
            monitor.scale_factor(),
        );
        // Windows may move the window to the old primary display even if the
        // new one has the same resolution. Check the window's actual bounds.
        let position = tauri::PhysicalPosition::new(bounds.left, bounds.top);
        if window.outer_position()? != position {
            window.set_position(position)?;
        }
        let size = tauri::PhysicalSize::new(bounds.width as u32, bounds.height as u32);
        if window.outer_size()? != size {
            window.set_size(size)?;
        }
        Ok(bounds)
    }
}

#[derive(Default)]
struct PauseIndicator {
    visible: Option<(tauri::WebviewWindow, IndicatorBounds)>,
    channel: Option<tauri::ipc::Channel<bool>>,
    watcher: Option<tauri::async_runtime::JoinHandle<()>>,
}

fn pause_indicator() -> &'static Mutex<PauseIndicator> {
    static INDICATOR: OnceLock<Mutex<PauseIndicator>> = OnceLock::new();
    INDICATOR.get_or_init(Default::default)
}

impl PauseIndicator {
    fn sync_watcher(&mut self) {
        if let Some(task) = self.watcher.take() {
            task.abort();
        }
        #[cfg(windows)]
        {
            use windows::Win32::{Foundation::POINT, UI::WindowsAndMessaging::GetCursorPos};
            let (Some((window, mut bounds)), Some(channel)) =
                (self.visible.clone(), self.channel.clone())
            else {
                return;
            };
            self.watcher = Some(tauri::async_runtime::spawn(async move {
                let mut last = None;
                let mut layout_checked = Instant::now();
                let mut display_id = None;
                loop {
                    // Leaving a fullscreen game may change the resolution or DPI.
                    let display = live::current();
                    let id = display.as_ref().map(|d| d.id);
                    if display_id != Some(id)
                        || (id.is_none() && layout_checked.elapsed() >= Duration::from_secs(1))
                    {
                        if let Ok(current) = IndicatorBounds::align(&window, display_id != Some(id))
                        {
                            display_id = Some(id);
                            if bounds != current {
                                bounds = current;
                                last = None;
                            }
                        }
                        layout_checked = Instant::now();
                    }
                    let mut point = POINT::default();
                    if unsafe { GetCursorPos(&mut point) }.is_ok() {
                        if let Some(d) = display {
                            point = d.cursor(point);
                        }
                        let near = bounds.near(point.x, point.y, last.unwrap_or(false));
                        if last != Some(near) {
                            if channel.send(near).is_err() {
                                return;
                            }
                            last = Some(near);
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(70)).await;
                }
            }));
        }
    }
}

#[tauri::command]
pub(crate) fn connect_pause_indicator(
    window: tauri::WebviewWindow,
    channel: tauri::ipc::Channel<bool>,
) -> Result<(), String> {
    if window.label() != "overlay" {
        return Err("Unknown pause indicator".into());
    }
    let mut state = pause_indicator().lock().unwrap_or_else(|e| e.into_inner());
    state.channel = Some(channel);
    state.sync_watcher();
    Ok(())
}

#[cfg(windows)]
pub(super) fn window_pid(hwnd: HWND) -> Option<u32> {
    let mut pid = 0;
    let thread = unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    (thread != 0 && pid != 0).then_some(pid)
}

#[cfg(windows)]
fn game_window(hwnd: HWND) -> bool {
    hwnd.0 != 0 && unsafe { IsWindowVisible(hwnd).as_bool() && GetWindow(hwnd, GW_OWNER).0 == 0 }
}

// Explicit scaling follows the actual foreground HWND, including owned
// windows and processes that Launcherg didn't start. No process handle needed.
#[cfg(windows)]
pub(crate) fn foreground_window() -> Option<(isize, u32)> {
    let hwnd = unsafe { GetForegroundWindow() };
    Some((hwnd.0, window_pid(hwnd)?))
}

#[cfg(not(windows))]
pub(crate) fn foreground_window() -> Option<(isize, u32)> {
    None
}

#[cfg(windows)]
pub(crate) fn foreground_game_window() -> Option<(isize, ProcessKey)> {
    let hwnd = unsafe { GetForegroundWindow() };
    Some((hwnd.0, game_process(hwnd)?))
}

pub(super) fn game_process(hwnd: HWND) -> Option<ProcessKey> {
    if !game_window(hwnd) {
        return None;
    }
    query_process_key(window_pid(hwnd)?)
}

#[cfg(not(windows))]
pub(crate) fn foreground_game_window() -> Option<(isize, ProcessKey)> {
    None
}

pub(crate) fn control_game_window() -> Option<(isize, ProcessKey)> {
    let foreground = unsafe { GetForegroundWindow() };
    control_game_at(foreground, live::current().as_deref())
}

pub(crate) fn control_game_at(
    foreground: HWND,
    display: Option<&live::Display>,
) -> Option<(isize, ProcessKey)> {
    if let Some(display) = display {
        // An explicitly scaled game can have a hidden owner HWND. Filtering
        // it as an unowned main window again silently drops both shortcuts.
        // The caller still checks the exact process and tracking session.
        let hwnd = display.control_source(foreground)?;
        if unsafe { !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() } {
            return None;
        }
        return Some((hwnd.0, query_process_key(window_pid(hwnd)?)?));
    }
    Some((foreground.0, game_process(foreground)?))
}

pub(crate) fn refresh_control_target(app: &AppHandle, manager: &PauseManager) {
    let guard = manager.transition();
    let foreground = control_game_window().map(|(_, process)| process);
    let changed = manager.update_control_target(&guard, foreground);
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

fn show_pause_indicator(app: &AppHandle) -> anyhow::Result<()> {
    let window = app
        .get_webview_window("overlay")
        .ok_or_else(|| anyhow::anyhow!("一時停止の表示を準備できませんでした"))?;
    window.set_ignore_cursor_events(true)?;
    let bounds = IndicatorBounds::align(&window, true)?;
    window.show()?;
    let mut state = pause_indicator().lock().unwrap_or_else(|e| e.into_inner());
    state.visible = Some((window, bounds));
    state.sync_watcher();
    Ok(())
}

pub(crate) fn dismiss_pause_indicator(app: &AppHandle) -> tauri::Result<()> {
    hide_pause_overlay(app)?;
    let mut state = pause_indicator().lock().unwrap_or_else(|e| e.into_inner());
    state.visible = None;
    state.sync_watcher();
    Ok(())
}

// The bundled CLI does not support `create: false` in app.windows.
// Keep this WebView out of the startup list and build it only for gameplay.
fn pause_overlay_config() -> tauri::utils::config::WindowConfig {
    tauri::utils::config::WindowConfig {
        label: "overlay".into(),
        url: tauri::WebviewUrl::App("/#/overlay".into()),
        title: "Overlay".into(),
        width: PAUSE_WIDTH,
        height: PAUSE_HEIGHT,
        fullscreen: false,
        focusable: false,
        shadow: false,
        content_protected: true,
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
    let manager = modules.pause_manager();
    refresh_control_target(app, manager);
    let target = manager
        .tracking_session()
        .ok_or_else(|| anyhow::anyhow!("対象ゲームを特定できません"))?;
    // A very early pause can race the background preparation.
    ensure_pause_overlay(app)?;
    apply_pause_transition(app, manager, target, false)
}

pub fn resume_pause_and_notify(
    app: &AppHandle,
    modules: &Modules,
    game_id: i32,
    session_id: &str,
) -> anyhow::Result<bool> {
    let manager = modules.pause_manager();
    let target = manager
        .tracking_game_guard(game_id, None)
        .map(|(session, _)| session)
        .filter(|session| session.owner.session_id() == session_id)
        .ok_or_else(|| anyhow::anyhow!("対象ゲームの計測が終了しました"))?;
    apply_pause_transition(app, manager, target, true)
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
    // Explicit resume is bound to the game's tracking session. A shortcut
    // with multiple games still requires an unambiguous foreground window.
    if !resume
        && !manager.has_single_tracking_session()
        && !control_game_window().is_some_and(|(_, process)| process == target.process)
    {
        pause.rollback();
        anyhow::bail!("操作対象のウィンドウが切り替わりました");
    }
    let is_paused = pause.is_paused();
    if is_paused {
        if let Err(error) = show_pause_indicator(app) {
            pause.rollback();
            return Err(error);
        }
    } else if !manager.has_paused_game_except(Some(target.owner)) {
        if let Err(error) = dismiss_pause_indicator(app) {
            pause.rollback();
            return Err(error.into());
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
        assert!(!overlay.visible && !overlay.focus && !overlay.focusable);
        assert!(!overlay.fullscreen && overlay.transparent && overlay.always_on_top);
        assert_eq!((overlay.width, overlay.height), (PAUSE_WIDTH, PAUSE_HEIGHT));
        assert!(!overlay.shadow && overlay.content_protected);
        assert!(overlay.skip_taskbar && !overlay.decorations && !overlay.resizable);
    }

    #[test]
    fn leaving_fullscreen_repositions_the_indicator_and_its_hover_target() {
        let game = IndicatorBounds::at_top(0, 0, 1280, 1.0);
        let desktop = IndicatorBounds::at_top(0, 40, 2560, 1.5);
        assert!(game.near(640, 20, false));
        assert!(!desktop.near(640, 20, true));
        assert!(desktop.near(1280, 45, false));
        assert!(!game.near(1280, 45, true));
    }

    #[test]
    fn indicator_centers_in_the_scaled_work_area_and_fades_before_entry() {
        let bounds = IndicatorBounds::at_top(-1920, 40, 1920, 1.5);
        assert_eq!((bounds.width, bounds.height), (276, 57));
        assert_eq!((bounds.left, bounds.top), (-1098, 49));
        assert!(bounds.near(-960, 49, false));
        assert!(bounds.near(-1100, 110, false));
        assert!(!bounds.near(-960, 175, false));
        assert!(bounds.near(-960, 175, true));
        assert!(!bounds.near(-960, 225, true));
        assert!(!bounds.near(0, 49, true));
    }
}

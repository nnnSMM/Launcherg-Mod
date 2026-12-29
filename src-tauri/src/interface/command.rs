use super::{
    error::CommandError,
    models::{
        all_game_cache::AllGameCacheOne,
        collection::{CollectionElement, ProgressLivePayload, ProgressPayload},
    },
    module::{Modules, ModulesExt},
    shortcut::{MemoShortcut, ScreenshotShortcut, UpscaleShortcut},
};
use crate::{
    domain::{
        distance::find_nearest,
        dmm_shortcut::{DmmInstallations, StoreShortcutRequired},
        file::{
            artwork::repair::PendingGameImages, artwork::GameRegistration, get_exe_path_from_lnk,
            get_icon_path, get_thumbnail_path, is_internet_shortcut, normalize,
            replace_game_image_atomically, save_exe_file_png, CollectionImageDirs,
        },
        repository::collection::{
            DailyPlayTime as DomainDailyPlayTime, GameScreenshotCache as DomainGameScreenshotCache,
            ReplacementOperationStatus,
        },
        Id,
    },
    usecase::error::UseCaseError,
    usecase::models::collection::CreateCollectionElementDetail,
    usecase::process::CaptureTarget,
};
use std::{
    collections::HashSet,
    future::Future,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::{
    AppHandle, Emitter, EventId, Listener, Manager, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
#[cfg(target_os = "windows")]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEINPUT,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowScreenshot {
    pub id: i32,
    pub game_id: i32,
    pub filename: String,
    pub thumbnail_filename: Option<String>,
    pub order_index: i32,
    pub created_at: String,
}

use crate::usecase::pause_manager::{ShortcutRegistration, TrackingState};
use crate::usecase::discord_presence::{Mode as DiscordMode, PresenceView, WorkToken, WorkView};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameScreenshotCache {
    pub collection_element_id: i32,
    pub matched_title: Option<String>,
    pub screenshots_json: String,
    pub fetched_at: String,
    pub status: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionElementDailyPlayTime {
    pub collection_element_id: i32,
    pub play_date: String,
    pub play_time_seconds: i32,
}

impl From<DomainDailyPlayTime> for CollectionElementDailyPlayTime {
    fn from(value: DomainDailyPlayTime) -> Self {
        Self {
            collection_element_id: value.collection_element_id,
            play_date: value.play_date,
            play_time_seconds: value.play_time_seconds,
        }
    }
}

impl From<DomainGameScreenshotCache> for GameScreenshotCache {
    fn from(value: DomainGameScreenshotCache) -> Self {
        Self {
            collection_element_id: value.collection_element_id,
            matched_title: value.matched_title,
            screenshots_json: value.screenshots_json,
            fetched_at: value.fetched_at,
            status: value.status,
        }
    }
}

impl From<GameScreenshotCache> for DomainGameScreenshotCache {
    fn from(value: GameScreenshotCache) -> Self {
        Self {
            collection_element_id: value.collection_element_id,
            matched_title: value.matched_title,
            screenshots_json: value.screenshots_json,
            fetched_at: value.fetched_at,
            status: value.status,
        }
    }
}

fn normalize_shortcut_key(shortcut_key: Option<String>) -> Option<String> {
    shortcut_key
        .map(|key| key.trim().to_string())
        .filter(|key| !key.is_empty())
}

fn screenshot_shortcut_key(value: Option<String>) -> String {
    normalize_shortcut_key(value)
        .filter(|key| !key.eq_ignore_ascii_case("F12"))
        .unwrap_or_else(|| "F1".to_owned())
}

fn parse_screenshot_shortcut(key: &str, pause_key: Option<&str>) -> Result<Shortcut, CommandError> {
    let shortcut = key.parse::<Shortcut>().map_err(anyhow::Error::from)?;
    // Pause only registers with Windows during play, but its binding is
    // reserved even while no game is running.
    ensure_shortcut_not_reserved(
        Some(shortcut),
        parse_shortcut_key(pause_key).ok().flatten(),
        Some(key),
        "pause shortcut",
    )?;
    Ok(shortcut)
}

fn parse_shortcut_key(shortcut_key: Option<&str>) -> anyhow::Result<Option<Shortcut>> {
    let Some(shortcut_key) = shortcut_key.map(str::trim).filter(|key| !key.is_empty()) else {
        return Ok(None);
    };

    shortcut_key
        .parse::<Shortcut>()
        .map(Some)
        .map_err(|e| anyhow::anyhow!("invalid shortcut key `{}`: {}", shortcut_key, e))
}

fn unregister_shortcut_if_needed(
    handle: &AppHandle,
    shortcut: Shortcut,
) -> Result<bool, CommandError> {
    let was_registered = handle.global_shortcut().is_registered(shortcut);
    if was_registered {
        handle
            .global_shortcut()
            .unregister(shortcut)
            .map_err(anyhow::Error::from)?;
    }

    Ok(was_registered)
}

fn register_new_shortcut(
    handle: &AppHandle,
    shortcut: Shortcut,
    shortcut_key: Option<&str>,
) -> Result<(), CommandError> {
    if handle.global_shortcut().is_registered(shortcut) {
        return Err(anyhow::anyhow!(
            "shortcut key `{}` is already registered",
            shortcut_key.unwrap_or("")
        )
        .into());
    }

    handle
        .global_shortcut()
        .register(shortcut)
        .map_err(anyhow::Error::from)?;

    Ok(())
}

fn ensure_shortcut_not_reserved(
    new_shortcut: Option<Shortcut>,
    reserved_shortcut: Option<Shortcut>,
    shortcut_key: Option<&str>,
    reserved_name: &str,
) -> Result<(), CommandError> {
    if new_shortcut.is_some() && new_shortcut == reserved_shortcut {
        return Err(anyhow::anyhow!(
            "shortcut key `{}` is already registered by {}",
            shortcut_key.unwrap_or(""),
            reserved_name
        )
        .into());
    }

    Ok(())
}

async fn change_registered_shortcut(
    binding: &mut ShortcutRegistration,
    requested: Option<Shortcut>,
    register: impl Fn(Shortcut) -> Result<(), CommandError>,
    unregister: impl Fn(Shortcut) -> Result<(), CommandError>,
    save: impl Future<Output = anyhow::Result<()>>,
) -> Result<(), CommandError> {
    binding.retry_release(&unregister)?;
    let previous = binding.active;
    if previous == requested {
        return Ok(save.await?);
    }

    // Reserve first. A key owned by another app must leave the old binding intact.
    if let Some(key) = requested {
        register(key)?;
    }
    if let Some(old) = previous {
        if let Err(error) = unregister(old) {
            binding.pending_release = requested;
            binding.retry_release(&unregister)?;
            return Err(error);
        }
    }
    binding.active = None;
    if let Err(error) = save.await {
        binding.pending_release = requested;
        if let Err(cleanup) = binding.retry_release(&unregister) {
            log::warn!("Failed to release unsaved shortcut: {cleanup}");
        }
        if let Some(old) = previous {
            match register(old) {
                Ok(()) => binding.active = Some(old),
                Err(restore) => log::warn!("Failed to restore shortcut: {restore}"),
            }
        }
        return Err(error.into());
    }
    binding.active = requested;
    Ok(())
}

fn spawn_screenshot_delete_supervisor<Operation>(
    operation: Operation,
) -> tokio::sync::oneshot::Receiver<anyhow::Result<()>>
where
    Operation: Future<Output = anyhow::Result<()>> + Send + 'static,
{
    let (result_sender, result_receiver) = tokio::sync::oneshot::channel();
    let _supervisor = tauri::async_runtime::spawn(async move {
        let result = operation.await;
        let _ = result_sender.send(result);
    });
    result_receiver
}

fn screenshot_window_args_ack_event() -> String {
    format!("screenshot-window-args-applied-{}", uuid::Uuid::new_v4())
}

// The frontend starts one recovery load after 30 seconds. Keep the listener
// alive long enough for that bounded retry to apply and acknowledge its args.
const SCREENSHOT_WINDOW_ARGS_ACK_TIMEOUT: Duration = Duration::from_secs(70);

type PendingScreenshotWindowAckCleanup = Box<dyn FnOnce() + Send + 'static>;

struct PendingScreenshotWindowAckInner {
    request_id: String,
    completed: std::sync::atomic::AtomicBool,
    cleanup: Mutex<Option<PendingScreenshotWindowAckCleanup>>,
}

impl Drop for PendingScreenshotWindowAckInner {
    fn drop(&mut self) {
        let cleanup = self
            .cleanup
            .get_mut()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(cleanup) = cleanup {
            cleanup();
        }
    }
}

#[derive(Clone)]
struct PendingScreenshotWindowAck {
    inner: Arc<PendingScreenshotWindowAckInner>,
}

impl PendingScreenshotWindowAck {
    fn new(request_id: String) -> Self {
        Self {
            inner: Arc::new(PendingScreenshotWindowAckInner {
                request_id,
                completed: std::sync::atomic::AtomicBool::new(false),
                cleanup: Mutex::new(None),
            }),
        }
    }

    fn request_id(&self) -> &str {
        &self.inner.request_id
    }

    fn install_cleanup(&self, cleanup: impl FnOnce() + Send + 'static) {
        let mut cleanup = Some(Box::new(cleanup) as PendingScreenshotWindowAckCleanup);
        let mut registered_cleanup = self
            .inner
            .cleanup
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if self
            .inner
            .completed
            .load(std::sync::atomic::Ordering::Acquire)
        {
            drop(registered_cleanup);
            cleanup.take().expect("cleanup is available")();
        } else {
            debug_assert!(registered_cleanup.is_none());
            *registered_cleanup = cleanup.take();
        }
    }

    fn complete(&self) -> bool {
        if self
            .inner
            .completed
            .compare_exchange(
                false,
                true,
                std::sync::atomic::Ordering::AcqRel,
                std::sync::atomic::Ordering::Acquire,
            )
            .is_err()
        {
            return false;
        }

        let cleanup = self
            .inner
            .cleanup
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(cleanup) = cleanup {
            cleanup();
        }
        true
    }
}

#[derive(Default)]
struct PendingScreenshotWindowAckRegistry {
    pending: Mutex<Option<PendingScreenshotWindowAck>>,
}

impl PendingScreenshotWindowAckRegistry {
    fn replace(&self, pending: PendingScreenshotWindowAck) {
        let previous = self
            .pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .replace(pending);
        if let Some(previous) = previous {
            previous.complete();
        }
    }

    fn complete(&self, request_id: &str) -> bool {
        let pending = {
            let mut current = self
                .pending
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match current.as_ref() {
                Some(pending) if pending.request_id() == request_id => current.take(),
                _ => None,
            }
        };
        pending.is_some_and(|pending| pending.complete())
    }

    fn cancel_current(&self) -> bool {
        let pending = self
            .pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        pending.is_some_and(|pending| pending.complete())
    }
}

fn screenshot_window_ack_registry() -> Arc<PendingScreenshotWindowAckRegistry> {
    static REGISTRY: OnceLock<Arc<PendingScreenshotWindowAckRegistry>> = OnceLock::new();
    Arc::clone(REGISTRY.get_or_init(|| Arc::new(PendingScreenshotWindowAckRegistry::default())))
}

fn screenshot_window_open_lock() -> &'static Mutex<()> {
    static OPEN_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    OPEN_LOCK.get_or_init(|| Mutex::new(()))
}

async fn expire_screenshot_window_ack_after(
    registry: Arc<PendingScreenshotWindowAckRegistry>,
    request_id: String,
    timeout: Duration,
) -> bool {
    tokio::time::sleep(timeout).await;
    registry.complete(&request_id)
}

fn register_screenshot_window_ack(
    window: &WebviewWindow,
    request_id: &str,
    registry: Arc<PendingScreenshotWindowAckRegistry>,
) {
    let pending = PendingScreenshotWindowAck::new(request_id.to_owned());
    let request_id_for_ack = request_id.to_owned();
    let registry_for_ack = registry.clone();
    let window_for_ready = window.clone();
    let listener_id: EventId = window.listen(request_id, move |_| {
        let _open_guard = screenshot_window_open_lock()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if registry_for_ack.complete(&request_id_for_ack) {
            let _ = window_for_ready.show();
            let _ = window_for_ready.set_focus();
        }
    });

    let window_for_cleanup = window.clone();
    pending.install_cleanup(move || window_for_cleanup.unlisten(listener_id));
    registry.replace(pending);

    let request_id_for_timeout = request_id.to_owned();
    let _timeout = tauri::async_runtime::spawn(async move {
        expire_screenshot_window_ack_after(
            registry,
            request_id_for_timeout,
            SCREENSHOT_WINDOW_ARGS_ACK_TIMEOUT,
        )
        .await;
    });
}

async fn prepare_game_registration(
    modules: &Modules,
    game: AllGameCacheOne,
    exe: Option<String>,
    lnk: Option<String>,
) -> anyhow::Result<(GameRegistration, Vec<String>)> {
    let id = game.id;
    let registration = tauri::async_runtime::spawn_blocking(move || {
        GameRegistration::from_paths(id, game.gamename, exe, lnk)
    })
    .await??;
    let mut urls = vec![game.thumbnail_url];
    if let Ok(Some(cached)) = modules.all_game_cache_use_case().get(id).await {
        urls.push(cached.thumbnail_url);
    }
    Ok((registration, urls))
}

async fn notify_missing_dmm_shortcuts(
    handle: &AppHandle,
    modules: &Modules,
    added: &[GameRegistration],
    dmm_installations: Option<DmmInstallations>,
) {
    let executables: Vec<_> = added
        .iter()
        .filter_map(|registration| {
            let game = &registration.element;
            let path = game.exe_path.as_ref()?;
            std::path::Path::new(path)
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
                .then(|| (game.id.value, path.clone()))
        })
        .collect();
    check_registered_dmm_shortcuts(handle, modules, executables, dmm_installations).await;
}

async fn check_updated_dmm_shortcut(handle: &AppHandle, modules: &Modules, id: i32) {
    if let Ok(Some(game)) = modules.collection_use_case()
        .get_collection_element_registration(&Id::new(id)).await
    {
        if let Some(path) = game.exe_path {
            check_registered_dmm_shortcuts(handle, modules, vec![(id, path)], None).await;
        }
    }
}

async fn check_registered_dmm_shortcuts(
    handle: &AppHandle,
    modules: &Modules,
    executables: Vec<(i32, String)>,
    dmm_installations: Option<DmmInstallations>,
) {
    if executables.is_empty() {
        return;
    }

    let missing = tauri::async_runtime::spawn_blocking(move || {
        let dmm_installations = dmm_installations.unwrap_or_else(DmmInstallations::read_current);
        executables
            .into_iter()
            .filter(|(_, path)| {
                dmm_installations.registration_needs_shortcut(std::path::Path::new(path))
            })
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();

    for (id, path) in missing {
        let current = modules
            .collection_use_case()
            .get_collection_element_registration(&Id::new(id))
            .await
            .ok()
            .flatten();
        if current.as_ref().and_then(|game| game.exe_path.as_deref()) == Some(path.as_str()) {
            let _ = handle.emit("game-launch-notice", (id, StoreShortcutRequired.to_string()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    #[test]
    fn upscale_key_stays_registered_while_idle_but_memo_remains_game_only() {
        let key = Some("Ctrl+Shift+U".parse().unwrap());
        assert_eq!(requested_play_key(UPSCALE_KEY, key, false), key);
        assert_eq!(requested_play_key(UPSCALE_KEY, key, true), key);
        assert_eq!(requested_play_key(UPSCALE_KEY, None, false), None);
        assert_eq!(requested_play_key(MEMO_KEY, key, false), None);
        assert_eq!(requested_play_key(MEMO_KEY, key, true), key);
    }

    #[test]
    fn managed_memo_images_reject_external_other_game_and_oversized_files() {
        let root = std::env::temp_dir().join(format!("launcherg-memo-image-{}", uuid::Uuid::new_v4()));
        let save_root = root.join("save");
        let game_dir = save_root.join("game-memos").join("42");
        let other_dir = save_root.join("game-memos").join("43");
        std::fs::create_dir_all(&game_dir).unwrap();
        std::fs::create_dir_all(&other_dir).unwrap();
        let image = game_dir.join("image.png");
        let external = root.join("private.png");
        let other_game = other_dir.join("image.png");
        for path in [&image, &external, &other_game] {
            std::fs::write(path, b"managed image bytes").unwrap();
        }
        assert_eq!(read_managed_memo_image(&save_root, 42, &image).unwrap(), b"managed image bytes");
        assert!(read_managed_memo_image(&save_root, 42, &external).is_err());
        assert!(read_managed_memo_image(&save_root, 42, &other_game).is_err());
        assert!(read_managed_memo_image(&save_root, 42, &game_dir.join("../43/image.png")).is_err());
        assert!(read_managed_memo_image(&save_root, 0, &image).is_err());
        let oversized = game_dir.join("large.png");
        std::fs::File::create(&oversized).unwrap().set_len(MAX_REMOTE_MEMO_IMAGE_BYTES + 1).unwrap();
        assert!(read_managed_memo_image(&save_root, 42, &oversized).is_err());
        let text = game_dir.join("memo.txt");
        std::fs::write(&text, b"private text").unwrap();
        assert!(read_managed_memo_image(&save_root, 42, &text).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn tracking_game_input_rejects_wrong_game_process_and_foreground_before_input() {
        use crate::usecase::pause_manager::PauseManager;
        let manager = PauseManager::new();
        let (owner, guard) = manager.begin_tracking(42).unwrap();
        drop(guard);
        assert!(manager.set_process_if_owner(owner, crate::usecase::pause_manager::ProcessKey { pid: 100, created_at: 1 }));
        let sent = AtomicUsize::new(0);
        for (game_id, expected_process_id, foreground_id) in [
            (43, None, 100),
            (42, Some(99), 100),
            (42, None, 101),
        ] {
            assert!(send_tracking_game_input(
                &manager,
                game_id,
                expected_process_id,
                None,
                || Ok(crate::usecase::pause_manager::ProcessKey { pid: foreground_id, created_at: 1 }),
                || {
                    sent.fetch_add(1, Ordering::SeqCst);
                    Ok(())
                },
            ).is_err());
        }
        assert_eq!(sent.load(Ordering::SeqCst), 0);
        assert_eq!(send_tracking_game_input(
            &manager,
            42,
            Some(100),
            None,
            || Ok(crate::usecase::pause_manager::ProcessKey { pid: 100, created_at: 1 }),
            || {
                sent.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
        ).unwrap(), 100);
        assert_eq!(sent.load(Ordering::SeqCst), 1);
        drop(manager.finish_tracking_if_owner(owner));
        assert!(send_tracking_game_input(
            &manager,
            42,
            Some(100),
            None,
            || Ok(crate::usecase::pause_manager::ProcessKey { pid: 100, created_at: 1 }),
            || panic!("input must not be sent after tracking ends"),
        ).is_err());
    }

    #[test]
    fn normalize_shortcut_key_trims_and_drops_empty_values() {
        assert_eq!(
            normalize_shortcut_key(Some(" Ctrl+Shift+L ".to_string())),
            Some("Ctrl+Shift+L".to_string())
        );
        assert_eq!(normalize_shortcut_key(Some("   ".to_string())), None);
    }

    #[test]
    fn memo_shortcut_distinguishes_default_and_disabled() {
        assert_eq!(memo_shortcut(None).unwrap(), Some("Control+Shift+M".parse().unwrap()));
        assert_eq!(memo_shortcut(Some("")).unwrap(), None);
        assert_eq!(memo_shortcut(Some(" F3 ")).unwrap(), Some("F3".parse().unwrap()));
    }

    #[test]
    fn screenshot_shortcut_uses_the_same_default_at_startup_and_on_reset() {
        for value in [None, Some("  "), Some("F12")] {
            assert_eq!(screenshot_shortcut_key(value.map(str::to_owned)), "F1");
        }
        assert_eq!(screenshot_shortcut_key(Some(" Ctrl+F2 ".into())), "Ctrl+F2");
    }

    #[test]
    fn screenshot_shortcut_respects_pause_aliases_even_before_tracking() {
        assert!(parse_screenshot_shortcut("Ctrl+F2", Some("Control+F2")).is_err());
        assert!(parse_screenshot_shortcut("Ctrl+F3", Some("Control+F2")).is_ok());
        assert!(parse_screenshot_shortcut("F1", None).is_ok());
    }

    #[test]
    fn ensure_shortcut_not_reserved_rejects_cross_setting_conflicts() {
        let shortcut = parse_shortcut_key(Some("Ctrl+Shift+L")).unwrap();

        let error = ensure_shortcut_not_reserved(
            shortcut,
            shortcut,
            Some("Ctrl+Shift+L"),
            "pause shortcut",
        )
        .unwrap_err();

        assert!(error
            .to_string()
            .contains("already registered by pause shortcut"));
    }

    #[test]
    fn ensure_shortcut_not_reserved_allows_empty_or_distinct_shortcuts() {
        let launch_shortcut = parse_shortcut_key(Some("Ctrl+Shift+L")).unwrap();
        let pause_shortcut = parse_shortcut_key(Some("Ctrl+Shift+P")).unwrap();

        assert!(
            ensure_shortcut_not_reserved(None, launch_shortcut, None, "pause shortcut").is_ok()
        );
        assert!(ensure_shortcut_not_reserved(
            launch_shortcut,
            pause_shortcut,
            Some("Ctrl+Shift+L"),
            "pause shortcut"
        )
        .is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn last_game_exit_cancels_retry_even_when_another_game_is_already_running() {
        let state = ScreenshotShortcut::default();
        let start = tokio::time::Instant::now();
        let attempts = std::cell::Cell::new(0);
        retry_shortcut(
            SCREENSHOT_NOTICES,
            state.stopped.notified(),
            || true,
            || async {
                attempts.set(attempts.get() + 1);
                assert_eq!(attempts.get(), 1);
                Err(anyhow::anyhow!("F1 already registered").into())
            },
            |_| state.stopped.notify_waiters(),
        )
        .await;
        assert_eq!(attempts.get(), 1);
        assert!(start.elapsed().is_zero());
    }

    #[tokio::test(start_paused = true)]
    async fn upscale_key_recovers_after_another_application_releases_it() {
        use std::cell::{Cell, RefCell};
        let attempts = Cell::new(0);
        let notices = RefCell::new(Vec::new());
        retry_shortcut(
            UPSCALE_NOTICES,
            std::future::pending(),
            || true,
            || async {
                attempts.set(attempts.get() + 1);
                if attempts.get() == 1 {
                    return Err(anyhow::anyhow!("key in use").into());
                }
                Ok(())
            },
            |code| notices.borrow_mut().push(code),
        )
        .await;
        assert_eq!(attempts.get(), 2);
        assert_eq!(notices.into_inner(), ["UPSCALE_KEY_UNAVAILABLE", "UPSCALE_KEY_READY"]);
    }

    #[tokio::test(start_paused = true)]
    async fn screenshot_key_retries_only_while_tracking_and_reports_recovery_once() {
        use std::cell::{Cell, RefCell};
        for (limit, count, expected) in [
            (0, 0, vec![]),
            (2, 2, vec!["SCREENSHOT_KEY_UNAVAILABLE"]),
            (
                5,
                3,
                vec!["SCREENSHOT_KEY_UNAVAILABLE", "SCREENSHOT_KEY_READY"],
            ),
        ] {
            let attempts = Cell::new(0);
            let notices = RefCell::new(Vec::new());
            let start = tokio::time::Instant::now();
            retry_shortcut(
                SCREENSHOT_NOTICES,
                std::future::pending(),
                || attempts.get() < limit,
                || async {
                    attempts.set(attempts.get() + 1);
                    if attempts.get() < 3 {
                        return Err(anyhow::anyhow!("F1 already registered").into());
                    }
                    Ok(())
                },
                |code| notices.borrow_mut().push(code),
            )
            .await;
            assert_eq!(attempts.get(), count);
            assert_eq!(notices.into_inner(), expected);
            if count == 3 {
                assert_eq!(start.elapsed(), Duration::from_secs(6));
            }
        }
    }

    #[tokio::test]
    async fn pause_shortcut_can_be_set_replaced_and_cleared_while_tracking() {
        let first = "Ctrl+Shift+P".parse::<Shortcut>().unwrap();
        let second = "Ctrl+Alt+P".parse::<Shortcut>().unwrap();
        let registered = std::cell::RefCell::new(HashSet::new());
        let mut binding = ShortcutRegistration::default();
        for next in [Some(first), Some(first), Some(second), None] {
            change_registered_shortcut(
                &mut binding,
                next,
                |key| {
                    assert!(registered.borrow_mut().insert(key));
                    Ok(())
                },
                |key| {
                    assert!(registered.borrow_mut().remove(&key));
                    Ok(())
                },
                async { Ok(()) },
            )
            .await
            .unwrap();
            assert_eq!(binding.active, next);
            assert_eq!(
                *registered.borrow(),
                next.into_iter().collect::<HashSet<_>>()
            );
        }
    }

    #[tokio::test]
    async fn pause_shortcut_restores_previous_even_if_cleanup_fails() {
        let old = "F3".parse::<Shortcut>().unwrap();
        let next = "F4".parse::<Shortcut>().unwrap();
        let mut binding = ShortcutRegistration {
            active: Some(old),
            ..Default::default()
        };
        let registered = std::cell::RefCell::new(Vec::new());
        let result = change_registered_shortcut(
            &mut binding,
            Some(next),
            |key| {
                registered.borrow_mut().push(key);
                Ok(())
            },
            |key| {
                if key == next {
                    return Err(anyhow::anyhow!("failed cleanup").into());
                }
                Ok(())
            },
            async { anyhow::bail!("save failed") },
        )
        .await;
        assert_eq!(result.unwrap_err().to_string(), "save failed");
        assert_eq!(*registered.borrow(), vec![next, old]);
        assert_eq!(binding.active, Some(old));
        assert_eq!(binding.pending_release, Some(next));
        change_registered_shortcut(
            &mut binding,
            Some(old),
            |_| panic!("no re-registration needed"),
            |key| {
                assert_eq!(key, next);
                Ok(())
            },
            async { Ok(()) },
        )
        .await
        .unwrap();
        assert_eq!(binding.pending_release, None);
    }

    #[tokio::test]
    async fn pause_shortcut_conflict_or_save_failure_keeps_the_old_key() {
        let old = "F3".parse::<Shortcut>().unwrap();
        let next = "F4".parse::<Shortcut>().unwrap();
        let mut binding = ShortcutRegistration {
            active: Some(old),
            ..Default::default()
        };
        let registered = std::cell::RefCell::new(HashSet::from([old]));
        for conflict in [true, false] {
            let result = change_registered_shortcut(
                &mut binding,
                Some(next),
                |key| {
                    if conflict {
                        return Err(anyhow::anyhow!("in use").into());
                    }
                    assert!(registered.borrow_mut().insert(key));
                    Ok(())
                },
                |key| {
                    assert!(registered.borrow_mut().remove(&key));
                    Ok(())
                },
                async {
                    assert!(!conflict);
                    anyhow::bail!("write failed")
                },
            )
            .await;
            assert!(result.is_err());
            assert_eq!(binding.active, Some(old));
            assert_eq!(*registered.borrow(), HashSet::from([old]));
        }
    }

    #[tokio::test]
    async fn game_image_metadata_is_updated_only_after_the_file_is_published() {
        let directory = std::env::temp_dir().join(format!(
            "launcherg-image-metadata-order-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let source_path = directory.join("source.png");
        let destination = directory.join("thumbnail.png");
        image::RgbaImage::from_pixel(2, 2, image::Rgba([10, 20, 30, 255]))
            .save(&source_path)
            .unwrap();
        let metadata_updated = AtomicBool::new(false);

        publish_game_image_before_metadata(
            "thumbnail".to_string(),
            source_path.to_string_lossy().to_string(),
            Some(destination.to_string_lossy().to_string()),
            || async {
                assert!(image::open(&destination).is_ok());
                metadata_updated.store(true, Ordering::SeqCst);
                Ok(())
            },
        )
        .await
        .unwrap();

        assert!(metadata_updated.load(Ordering::SeqCst));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn failed_game_image_publish_does_not_update_metadata() {
        let directory = std::env::temp_dir().join(format!(
            "launcherg-image-metadata-failure-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let source_path = directory.join("invalid.png");
        let destination = directory.join("thumbnail.png");
        std::fs::write(&source_path, b"invalid image").unwrap();
        let metadata_updated = AtomicBool::new(false);

        let result = publish_game_image_before_metadata(
            "thumbnail".to_string(),
            source_path.to_string_lossy().to_string(),
            Some(destination.to_string_lossy().to_string()),
            || async {
                metadata_updated.store(true, Ordering::SeqCst);
                Ok(())
            },
        )
        .await;

        assert!(result.is_err());
        assert!(!metadata_updated.load(Ordering::SeqCst));
        assert!(!destination.exists());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn dropped_screenshot_delete_waiter_does_not_cancel_the_supervisor() {
        let ids = (0..9).collect::<Vec<_>>();
        let release = Arc::new(tokio::sync::Semaphore::new(0));
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let completed = Arc::new(AtomicUsize::new(0));
        let receiver = spawn_screenshot_delete_supervisor({
            let release = release.clone();
            let active = active.clone();
            let peak = peak.clone();
            let completed = completed.clone();
            async move {
                crate::usecase::collection::run_screenshot_delete_batch(ids, move |_| {
                    let release = release.clone();
                    let active = active.clone();
                    let peak = peak.clone();
                    let completed = completed.clone();
                    async move {
                        let current = active.fetch_add(1, Ordering::SeqCst) + 1;
                        peak.fetch_max(current, Ordering::SeqCst);
                        let permit = release.acquire().await.unwrap();
                        permit.forget();
                        active.fetch_sub(1, Ordering::SeqCst);
                        completed.fetch_add(1, Ordering::SeqCst);
                        Ok(())
                    }
                })
                .await
            }
        });

        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            while active.load(Ordering::SeqCst) < 4 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        drop(receiver);
        release.add_permits(9);

        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            while completed.load(Ordering::SeqCst) < 9 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();

        assert_eq!(completed.load(Ordering::SeqCst), 9);
        assert_eq!(peak.load(Ordering::SeqCst), 4);
    }

    #[test]
    fn screenshot_window_args_ack_events_are_request_specific() {
        let earlier_event = screenshot_window_args_ack_event();
        let later_event = screenshot_window_args_ack_event();

        assert_ne!(earlier_event, later_event);
        assert!(earlier_event.starts_with("screenshot-window-args-applied-"));
        assert!(later_event.starts_with("screenshot-window-args-applied-"));
    }

    #[test]
    fn pending_screenshot_ack_cleanup_runs_exactly_once() {
        let cleanup_count = Arc::new(AtomicUsize::new(0));
        let pending = PendingScreenshotWindowAck::new("request".to_string());
        pending.install_cleanup({
            let cleanup_count = cleanup_count.clone();
            move || {
                cleanup_count.fetch_add(1, Ordering::SeqCst);
            }
        });

        assert!(pending.complete());
        assert!(!pending.complete());
        drop(pending);

        assert_eq!(cleanup_count.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn completed_screenshot_ack_cleans_up_a_late_listener_registration() {
        let cleanup_count = Arc::new(AtomicUsize::new(0));
        let pending = PendingScreenshotWindowAck::new("request".to_string());
        assert!(pending.complete());

        pending.install_cleanup({
            let cleanup_count = cleanup_count.clone();
            move || {
                cleanup_count.fetch_add(1, Ordering::SeqCst);
            }
        });

        assert_eq!(cleanup_count.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn pending_screenshot_ack_timeout_removes_the_listener() {
        let cleanup_count = Arc::new(AtomicUsize::new(0));
        let registry = Arc::new(PendingScreenshotWindowAckRegistry::default());
        let pending = PendingScreenshotWindowAck::new("request".to_string());
        pending.install_cleanup({
            let cleanup_count = cleanup_count.clone();
            move || {
                cleanup_count.fetch_add(1, Ordering::SeqCst);
            }
        });
        registry.replace(pending);

        assert!(
            expire_screenshot_window_ack_after(registry, "request".to_string(), Duration::ZERO,)
                .await
        );
        assert_eq!(cleanup_count.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn newest_screenshot_ack_replaces_every_older_listener() {
        let registry = PendingScreenshotWindowAckRegistry::default();
        let show_count = AtomicUsize::new(0);
        let cleanup_counts = Arc::new([
            AtomicUsize::new(0),
            AtomicUsize::new(0),
            AtomicUsize::new(0),
        ]);

        for (index, request_id) in ["B", "C", "D"].into_iter().enumerate() {
            let pending = PendingScreenshotWindowAck::new(request_id.to_string());
            pending.install_cleanup({
                let cleanup_counts = cleanup_counts.clone();
                move || {
                    cleanup_counts[index].fetch_add(1, Ordering::SeqCst);
                }
            });
            registry.replace(pending);
        }

        assert_eq!(cleanup_counts[0].load(Ordering::SeqCst), 1);
        assert_eq!(cleanup_counts[1].load(Ordering::SeqCst), 1);
        assert_eq!(cleanup_counts[2].load(Ordering::SeqCst), 0);

        assert!(!registry.complete("B"));
        assert_eq!(cleanup_counts[2].load(Ordering::SeqCst), 0);
        if registry.complete("D") {
            show_count.fetch_add(1, Ordering::SeqCst);
        }
        assert_eq!(cleanup_counts[2].load(Ordering::SeqCst), 1);
        assert_eq!(show_count.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn failed_screenshot_args_emit_removes_its_listener() {
        let cleanup_count = Arc::new(AtomicUsize::new(0));
        let registry = PendingScreenshotWindowAckRegistry::default();
        let pending = PendingScreenshotWindowAck::new("request".to_string());
        pending.install_cleanup({
            let cleanup_count = cleanup_count.clone();
            move || {
                cleanup_count.fetch_add(1, Ordering::SeqCst);
            }
        });
        registry.replace(pending);

        assert!(registry.complete("request"));
        assert!(!registry.complete("request"));
        assert_eq!(cleanup_count.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn screenshot_ack_and_timeout_have_only_one_winner() {
        let cleanup_count = Arc::new(AtomicUsize::new(0));
        let ack_show_count = Arc::new(AtomicUsize::new(0));
        let registry = Arc::new(PendingScreenshotWindowAckRegistry::default());
        let pending = PendingScreenshotWindowAck::new("request".to_string());
        pending.install_cleanup({
            let cleanup_count = cleanup_count.clone();
            move || {
                cleanup_count.fetch_add(1, Ordering::SeqCst);
            }
        });
        registry.replace(pending);
        let start = Arc::new(tokio::sync::Barrier::new(2));

        let ack = tokio::spawn({
            let registry = registry.clone();
            let start = start.clone();
            let ack_show_count = ack_show_count.clone();
            async move {
                start.wait().await;
                if registry.complete("request") {
                    ack_show_count.fetch_add(1, Ordering::SeqCst);
                }
            }
        });
        let timeout = tokio::spawn({
            let registry = registry.clone();
            async move {
                start.wait().await;
                expire_screenshot_window_ack_after(registry, "request".to_string(), Duration::ZERO)
                    .await
            }
        });

        ack.await.unwrap();
        let timeout_won = timeout.await.unwrap();
        assert_eq!(cleanup_count.load(Ordering::SeqCst), 1);
        assert_eq!(
            ack_show_count.load(Ordering::SeqCst) + usize::from(timeout_won),
            1
        );
    }

    #[test]
    fn screenshot_notification_labels_are_unique_uuids() {
        let first = new_screenshot_notification_label();
        let second = new_screenshot_notification_label();

        assert_ne!(first, second);
        for label in [first, second] {
            let uuid = label
                .strip_prefix(SCREENSHOT_NOTIFICATION_LABEL_PREFIX)
                .expect("notification label prefix");
            assert!(uuid::Uuid::parse_str(uuid).is_ok(), "{label}");
        }
    }

    #[test]
    fn screenshot_notification_reuse_rejects_old_closes_and_releases_idle_windows() {
        let mut notice = NotificationWindow {
            label: new_screenshot_notification_label(),
            channel: Some(tauri::ipc::Channel::new(|_| Ok(()))),
            preview: Some("second.jpg".into()),
            updated: std::time::Instant::now(),
        };
        assert!(!notice.matches(&notice.label, "first.jpg"));
        assert!(!notice.matches("main", "second.jpg"));
        assert!(notice.matches(&notice.label, "second.jpg"));
        assert!(!notice.expired(false));
        notice.updated -= SCREENSHOT_NOTIFICATION_WATCHDOG_TIMEOUT;
        assert!(notice.expired(true));
        notice.preview = None;
        assert!(!notice.expired(true));
        assert!(notice.expired(false));
    }

    #[test]
    fn screenshot_notification_watchdog_only_matches_its_exact_window() {
        let expected = "screenshot_notification_4c4a9446-77d9-47b0-b16f-cf05fb60ac02";

        assert!(screenshot_notification_watchdog_matches(expected, expected));
        assert!(!screenshot_notification_watchdog_matches(
            expected,
            "screenshot_notification_c35c44a8-a0fe-4ff0-b865-583d673daa63"
        ));
        assert!(!screenshot_notification_watchdog_matches(
            expected,
            "tray_menu"
        ));
        assert!(!screenshot_notification_watchdog_matches(
            "tray_menu",
            "tray_menu"
        ));
        assert!(!is_screenshot_notification_label(
            "screenshot_notification_preview"
        ));
        assert!(!is_screenshot_notification_label(
            "screenshot_notification_not-a-uuid"
        ));
    }
}

#[tauri::command]
pub async fn open_screenshot_window(
    handle: AppHandle,
    game_id: Option<i32>,
    initial_screenshot_id: Option<i32>,
    initial_screenshot: Option<WindowScreenshot>,
) -> Result<(), CommandError> {
    let _open_guard = screenshot_window_open_lock()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    println!(
        "[open_screenshot_window] Called with game_id={:?}, initial_screenshot_id={:?}, has_initial_screenshot={}",
        game_id,
        initial_screenshot_id,
        initial_screenshot.is_some()
    );

    #[derive(serde::Serialize, Clone)]
    struct WindowArgs {
        game_id: Option<i32>,
        initial_screenshot_id: Option<i32>,
        initial_screenshot: Option<WindowScreenshot>,
        ack_event: Option<String>,
    }

    if let Some(window) = handle.get_webview_window("screenshot_window") {
        println!("[open_screenshot_window] Window exists, applying args before showing");
        let ack_event = screenshot_window_args_ack_event();
        let ack_registry = screenshot_window_ack_registry();
        let args = WindowArgs {
            game_id,
            initial_screenshot_id,
            initial_screenshot,
            ack_event: Some(ack_event.clone()),
        };
        register_screenshot_window_ack(&window, &ack_event, ack_registry.clone());
        let _ = window.hide();
        let emit_result = window.emit("screenshot-window-args", args.clone());
        println!("[open_screenshot_window] Emit result: {:?}", emit_result);
        if let Err(error) = emit_result {
            ack_registry.complete(&ack_event);
            return Err(anyhow::Error::from(error).into());
        }
    } else {
        screenshot_window_ack_registry().cancel_current();
        println!("[open_screenshot_window] Creating new window");
        let args = WindowArgs {
            game_id,
            initial_screenshot_id,
            initial_screenshot,
            ack_event: None,
        };
        let json_args = serde_json::to_string(&args).unwrap_or_default();
        let init_script = format!("window.__INITIAL_SCREENSHOT_ARGS__ = {};", json_args);

        let window = WebviewWindowBuilder::new(
            &handle,
            "screenshot_window",
            WebviewUrl::App("index.html".into()),
        )
        .title("Screenshots")
        .inner_size(1200.0, 800.0)
        .visible(false) // Create hidden to avoid flicker
        .center() // Center on screen
        .decorations(false)
        .initialization_script(&init_script)
        .build()
        .map_err(anyhow::Error::from)?;

        // Show the window only after frontend initial layout is ready.
        let window_for_ready = window.clone();
        window.once("screenshot-window-ready", move |_| {
            let _ = window_for_ready.show();
            let _ = window_for_ready.set_focus();
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn app_log(level: String, message: String) -> Result<(), CommandError> {
    match level.as_str() {
        "debug" => log::debug!("{}", message),
        "info" => log::info!("{}", message),
        "warn" => log::warn!("{}", message),
        "error" => log::error!("{}", message),
        _ => log::error!("{}", message),
    }

    Ok(())
}

#[tauri::command]
pub async fn update_shortcut_registration(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    new_shortcut_key: Option<String>,
) -> Result<(), CommandError> {
    let _pause = modules.pause_manager().lock_pause_shortcut().await;
    let normalized_shortcut_key = normalize_shortcut_key(new_shortcut_key);
    let new_shortcut = parse_shortcut_key(normalized_shortcut_key.as_deref())?;
    let old_shortcut = modules
        .collection_use_case()
        .get_app_setting("shortcut_key".to_string())
        .await
        .ok()
        .flatten()
        .and_then(|key| parse_shortcut_key(Some(&key)).ok().flatten());
    let pause_shortcut = modules
        .collection_use_case()
        .get_app_setting("pause_shortcut_key".to_string())
        .await?
        .and_then(|key| parse_shortcut_key(Some(&key)).ok().flatten());

    ensure_shortcut_not_reserved(
        new_shortcut,
        pause_shortcut,
        normalized_shortcut_key.as_deref(),
        "pause shortcut",
    )?;

    let state = handle.state::<ScreenshotShortcut>();
    let _screenshot = state.binding.read().await;
    check_play_key_conflicts(&modules, new_shortcut, None).await?;
    if new_shortcut.is_some() {
        ensure_shortcut_not_reserved(
            new_shortcut,
            Some(saved_screenshot_shortcut(&modules).await?),
            normalized_shortcut_key.as_deref(),
            "screenshot shortcut",
        )?;
    }

    if new_shortcut == old_shortcut {
        modules
            .collection_use_case()
            .set_app_setting("shortcut_key".to_string(), normalized_shortcut_key)
            .await?;
        return Ok(());
    }

    let old_shortcut_was_registered = if let Some(old_shortcut) = old_shortcut {
        unregister_shortcut_if_needed(&handle, old_shortcut)?
    } else {
        false
    };
    let mut new_shortcut_was_registered = false;

    if let Some(new_shortcut) = new_shortcut {
        if let Err(e) =
            register_new_shortcut(&handle, new_shortcut, normalized_shortcut_key.as_deref())
        {
            if old_shortcut_was_registered {
                if let Some(old_shortcut) = old_shortcut {
                    let _ = register_new_shortcut(&handle, old_shortcut, None);
                }
            }
            return Err(e);
        }
        new_shortcut_was_registered = true;
    }

    if let Err(e) = modules
        .collection_use_case()
        .set_app_setting("shortcut_key".to_string(), normalized_shortcut_key)
        .await
    {
        if new_shortcut_was_registered {
            if let Some(new_shortcut) = new_shortcut {
                let _ = unregister_shortcut_if_needed(&handle, new_shortcut);
            }
        }
        if old_shortcut_was_registered {
            if let Some(old_shortcut) = old_shortcut {
                let _ = register_new_shortcut(&handle, old_shortcut, None);
            }
        }
        return Err(e.into());
    }

    Ok(())
}

#[tauri::command]
pub async fn update_pause_shortcut_registration(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    new_shortcut_key: Option<String>,
) -> Result<(), CommandError> {
    let manager = modules.pause_manager();
    let mut active = manager.lock_pause_shortcut().await;
    let binding = handle.state::<ScreenshotShortcut>();
    let screenshot = binding.binding.read().await;
    let normalized_shortcut_key = normalize_shortcut_key(new_shortcut_key);
    let new_shortcut = parse_shortcut_key(normalized_shortcut_key.as_deref())?;
    let launch_shortcut = modules
        .collection_use_case()
        .get_app_setting("shortcut_key".to_string())
        .await?
        .and_then(|key| parse_shortcut_key(Some(&key)).ok().flatten());

    ensure_shortcut_not_reserved(
        new_shortcut,
        launch_shortcut,
        normalized_shortcut_key.as_deref(),
        "launch shortcut",
    )?;

    check_play_key_conflicts(&modules, new_shortcut, None).await?;
    let screenshot_key = match screenshot.active {
        Some(key) => Some(key),
        None => {
            let configured = modules
                .collection_use_case()
                .get_app_setting("screenshot_shortcut_key".to_string())
                .await?;
            screenshot_shortcut_key(configured).parse::<Shortcut>().ok()
        }
    };
    ensure_shortcut_not_reserved(
        new_shortcut,
        screenshot_key,
        normalized_shortcut_key.as_deref(),
        "screenshot shortcut",
    )?;

    let requested = if manager.has_tracking_session() {
        new_shortcut
    } else {
        None
    };
    change_registered_shortcut(
        &mut active,
        requested,
        |key| register_new_shortcut(&handle, key, None),
        |key| unregister_shortcut_if_needed(&handle, key).map(|_| ()),
        modules
            .collection_use_case()
            .set_app_setting("pause_shortcut_key".to_string(), normalized_shortcut_key),
    )
    .await
}

async fn saved_screenshot_shortcut(modules: &Modules) -> Result<Shortcut, CommandError> {
    let configured = modules
        .collection_use_case()
        .get_app_setting("screenshot_shortcut_key".to_string())
        .await?;
    let key = screenshot_shortcut_key(configured);
    parse_screenshot_shortcut(&key, None)
}

const MEMO_KEY: &str = "memo_shortcut_key";
const UPSCALE_KEY: &str = "upscale_shortcut_key";

fn memo_shortcut(value: Option<&str>) -> anyhow::Result<Option<Shortcut>> {
    // An explicit empty string disables the key.
    parse_shortcut_key(Some(value.unwrap_or("Ctrl+Shift+M")))
}

async fn check_play_key_conflicts(
    modules: &Modules,
    key: Option<Shortcut>,
    editing: Option<&str>,
) -> Result<(), CommandError> {
    if key.is_some() {
        let collection = modules.collection_use_case();
        if editing != Some(MEMO_KEY) {
            let saved = collection.get_app_setting(MEMO_KEY.into()).await?;
            ensure_shortcut_not_reserved(
                key,
                memo_shortcut(saved.as_deref())?,
                None,
                "memo shortcut",
            )?;
        }
        if editing != Some(UPSCALE_KEY) {
            let saved = collection.get_app_setting(UPSCALE_KEY.into()).await?;
            ensure_shortcut_not_reserved(
                key,
                parse_shortcut_key(saved.as_deref())?,
                None,
                "upscale shortcut",
            )?;
        }
    }
    Ok(())
}

fn requested_play_key(setting: &str, key: Option<Shortcut>, tracking: bool) -> Option<Shortcut> {
    key.filter(|_| setting == UPSCALE_KEY || tracking)
}

pub(crate) fn prepare_upscale_shortcut(handle: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let modules = handle.state::<Arc<Modules>>();
        let state = handle.state::<UpscaleShortcut>();
        // Re-read the saved setting under the same lock as edits. Clearing the
        // key during a conflict must not bring the old shortcut back.
        retry_shortcut(
            UPSCALE_NOTICES,
            // Play-time persistence can cancel shutdown. Only the application's
            // actual exit request ends this process-wide registration.
            state.stopped.notified(),
            || true,
            || bind_play_key(&handle, &modules, UPSCALE_KEY, None),
            |code| {
                if code == UPSCALE_NOTICES.1
                    && !state.binding.try_read().is_ok_and(|key| key.active.is_some())
                {
                    return;
                }
                let _ = handle.emit_to("main", "game-launch-notice", (0, code));
            },
        )
        .await;
    });
}

async fn bind_play_key(
    handle: &AppHandle,
    modules: &Modules,
    setting: &str,
    change: Option<String>,
) -> Result<(), CommandError> {
    // Serialize against all other shortcut settings, including changes while idle.
    let state = handle.state::<ScreenshotShortcut>();
    let _guard = state.binding.write().await;
    let memo = handle.state::<MemoShortcut>();
    let upscale = handle.state::<UpscaleShortcut>();
    let mut binding = if setting == UPSCALE_KEY {
        upscale.binding.write().await
    } else {
        memo.0.write().await
    };
    let collection = modules.collection_use_case();
    let configured = match &change {
        Some(value) => Some(value.clone()),
        None => collection.get_app_setting(setting.into()).await?,
    };
    let key = if setting == UPSCALE_KEY {
        parse_shortcut_key(configured.as_deref())?
    } else {
        memo_shortcut(configured.as_deref())?
    };
    check_play_key_conflicts(modules, key, Some(setting)).await?;
    if key.is_some() {
        for setting in ["pause_shortcut_key", "shortcut_key"] {
            let other = collection.get_app_setting(setting.into()).await?;
            ensure_shortcut_not_reserved(
                key,
                parse_shortcut_key(other.as_deref()).ok().flatten(),
                configured.as_deref(),
                setting,
            )?;
        }
        ensure_shortcut_not_reserved(
            key,
            Some(saved_screenshot_shortcut(modules).await?),
            configured.as_deref(),
            "screenshot shortcut",
        )?;
    }
    let tracking = modules.pause_manager().has_tracking_session();
    let requested = requested_play_key(setting, key, tracking);
    set_gameplay_binding(handle, &mut binding, requested, async {
        if let Some(value) = change {
            collection
                .set_app_setting(setting.into(), Some(value))
                .await?;
        }
        Ok(())
    })
    .await?;
    if setting == UPSCALE_KEY {
        if requested.is_none() || !tracking {
            upscale.warmup.cancel();
        } else {
            upscale.warmup.start();
        }
    } else if key.is_none() {
        super::shortcut::close_play_memos(handle, None);
    }
    Ok(())
}

async fn set_gameplay_binding(
    handle: &AppHandle,
    binding: &mut ShortcutRegistration,
    requested: Option<Shortcut>,
    save: impl Future<Output = anyhow::Result<()>>,
) -> Result<(), CommandError> {
    change_registered_shortcut(
        binding,
        requested,
        |key| register_new_shortcut(handle, key, None),
        |key| unregister_shortcut_if_needed(handle, key).map(|_| ()),
        save,
    )
    .await
}

async fn try_screenshot_shortcut(
    handle: &AppHandle,
    modules: &Modules,
) -> Result<(), CommandError> {
    let state = handle.state::<ScreenshotShortcut>();
    let mut binding = state.binding.write().await;
    if binding.active.is_some() || !modules.pause_manager().has_tracking_session() {
        return Ok(());
    }
    let key = saved_screenshot_shortcut(modules).await?;
    for setting in ["pause_shortcut_key", "shortcut_key"] {
        let other = modules
            .collection_use_case()
            .get_app_setting(setting.into())
            .await?;
        ensure_shortcut_not_reserved(
            Some(key),
            parse_shortcut_key(other.as_deref()).ok().flatten(),
            None,
            setting,
        )?;
    }
    if modules.pause_manager().has_tracking_session() {
        set_gameplay_binding(handle, &mut binding, Some(key), async { Ok(()) }).await?;
    }
    Ok(())
}

pub(crate) fn prepare_gameplay_shortcuts(handle: AppHandle) {
    let app = handle.clone();
    tauri::async_runtime::spawn(async move {
        let modules = app.state::<Arc<Modules>>();
        if let Err(error) = bind_play_key(&app, &modules, MEMO_KEY, None).await {
            log::warn!("Failed to register memo shortcut: {error}");
            let _ = app.emit_to("main", "game-launch-notice", (0, "MEMO_KEY_UNAVAILABLE"));
        }
        let upscale = app.state::<UpscaleShortcut>();
        if upscale.binding.read().await.active.is_some() {
            upscale.warmup.start();
        }
    });
    tauri::async_runtime::spawn(async move {
        let state = handle.state::<ScreenshotShortcut>();
        // Multiple games share one registration and one retry loop.
        // Subscribe outside the previous game's check-and-release critical section.
        let stopped = {
            let _guard = state.binding.read().await;
            state.stopped.notified()
        };
        let _retry = state.retry.lock().await;
        let modules = handle.state::<Arc<Modules>>();
        retry_shortcut(
            SCREENSHOT_NOTICES,
            stopped,
            || modules.pause_manager().has_tracking_session(),
            || try_screenshot_shortcut(&handle, &modules),
            |code| {
                let _ = handle.emit("game-launch-notice", (0, code));
            },
        )
        .await;
    });
}

const SCREENSHOT_NOTICES: (&str, &str) = ("SCREENSHOT_KEY_UNAVAILABLE", "SCREENSHOT_KEY_READY");
const UPSCALE_NOTICES: (&str, &str) = ("UPSCALE_KEY_UNAVAILABLE", "UPSCALE_KEY_READY");

async fn retry_shortcut<F: Future<Output = Result<(), CommandError>>>(
    (unavailable, ready): (&'static str, &'static str),
    stopped: impl Future<Output = ()>,
    enabled: impl Fn() -> bool,
    register: impl Fn() -> F,
    notify: impl Fn(&'static str),
) {
    tokio::pin!(stopped);
    let mut notified = false;
    while enabled() {
        let result = tokio::select! {
            biased;
            _ = &mut stopped => return,
            result = register() => result,
        };
        match result {
            Ok(()) => {
                if notified && enabled() {
                    notify(ready);
                }
                return;
            }
            Err(error) if !notified && enabled() => {
                log::warn!("{unavailable}: {error}");
                notify(unavailable);
                notified = true;
            }
            Err(_) => {}
        }
        tokio::select! {
            _ = &mut stopped => return,
            _ = tokio::time::sleep(Duration::from_secs(3)) => {}
        }
    }
}

pub(crate) async fn release_unused_gameplay_shortcuts(handle: &AppHandle) {
    let state = handle.state::<ScreenshotShortcut>();
    let mut binding = state.binding.write().await;
    if !handle
        .state::<Arc<Modules>>()
        .pause_manager()
        .has_tracking_session()
    {
        state.stopped.notify_waiters();
        // A manually scaled window may be unrelated to the game that ended.
        handle.state::<UpscaleShortcut>().warmup.cancel();
        let memo = handle.state::<MemoShortcut>();
        let mut memo_binding = memo.0.write().await;
        if let Err(error) = set_gameplay_binding(handle, &mut memo_binding, None, async { Ok(()) }).await {
            log::warn!("Failed to release memo shortcut: {error}");
        }
        if let Err(error) =
            set_gameplay_binding(handle, &mut binding, None, async { Ok(()) }).await
        {
            log::warn!("Failed to release screenshot shortcut: {error}");
        }
    }
}

#[tauri::command]
pub async fn update_screenshot_shortcut_registration(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    new_shortcut_key: Option<String>,
) -> Result<(), CommandError> {
    let key = screenshot_shortcut_key(new_shortcut_key);
    let state = handle.state::<ScreenshotShortcut>();
    let mut binding = state.binding.write().await;
    let pause = modules
        .collection_use_case()
        .get_app_setting("pause_shortcut_key".to_string())
        .await?;
    let shortcut = parse_screenshot_shortcut(&key, pause.as_deref())?;
    check_play_key_conflicts(&modules, Some(shortcut), None).await?;
    let launch = modules
        .collection_use_case()
        .get_app_setting("shortcut_key".into())
        .await?;
    ensure_shortcut_not_reserved(
        Some(shortcut),
        parse_shortcut_key(launch.as_deref()).ok().flatten(),
        Some(&key),
        "launch shortcut",
    )?;
    let requested = modules
        .pause_manager()
        .has_tracking_session()
        .then_some(shortcut);
    set_gameplay_binding(
        &handle,
        &mut binding,
        requested,
        modules
            .collection_use_case()
            .set_app_setting("screenshot_shortcut_key".to_string(), Some(key)),
    )
    .await
}

#[tauri::command]
pub async fn launch_shortcut_game(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
) -> Result<(), CommandError> {
    if let Ok(Some(game_id_str)) = modules
        .collection_use_case()
        .get_app_setting("shortcut_game_id".to_string())
        .await
    {
        if let Ok(game_id) = game_id_str.parse::<i32>() {
            let launch = modules
                .collection_use_case()
                .play_game_and_track(handle.clone().into(), game_id, false)
                .await;
            if launch.as_ref().is_err_and(|error| error.is::<StoreShortcutRequired>()) {
                super::shortcut::show_store_shortcut_required(&handle, game_id);
                return Ok(());
            }
            launch?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn create_elements_in_pc(
    modules: State<'_, Arc<Modules>>,
    handle: AppHandle,
    explore_dir_paths: Vec<String>,
    use_cache: bool,
) -> Result<Vec<String>, CommandError> {
    for path_str in &explore_dir_paths {
        if !std::path::Path::new(path_str).is_dir() {
            return Err(CommandError::Anyhow(anyhow::anyhow!(
                "指定されたパスはフォルダではありません: {}",
                path_str
            )));
        }
    }

    let handle = Arc::new(handle);
    let emit_progress = Arc::new(|message| {
        if let Err(e) = handle.emit("progress", ProgressPayload::new(message)) {
            return Err(anyhow::anyhow!(e.to_string()));
        }
        Ok(())
    });
    let cloned_handle = handle.clone();
    let process_each_game_file_callback = Arc::new(Mutex::new(move || {
        if let Err(e) = cloned_handle.emit("progresslive", ProgressLivePayload::new(None)) {
            return Err(anyhow::anyhow!(e.to_string()));
        }
        Ok(())
    }));

    let explored_caches = modules.explored_cache_use_case().get_cache().await?;
    let generated_steam = handle.path().app_config_dir().ok()
        .and_then(|dir| dir.join("shortcuts").join("steam").canonicalize().ok());
    let explore_files: Vec<String> = modules
        .file_use_case()
        .concurrency_get_file_paths(explore_dir_paths)
        .await?
        .into_iter()
        .filter(|path| {
            !generated_steam.as_ref().is_some_and(|root| is_internet_shortcut(path)
                && std::path::Path::new(path).canonicalize().is_ok_and(|actual| actual.starts_with(root)))
        })
        .filter_map(|v| match use_cache && explored_caches.contains(&v) {
            true => None,
            false => Some(v),
        })
        .collect();

    emit_progress(format!(
        "指定したフォルダの .exe / .lnk / .url ファイルを取得しました。ファイル数: {}",
        explore_files.len()
    ))?;
    if let Err(e) = handle.emit(
        "progresslive",
        ProgressLivePayload::new(Some(explore_files.len() as i32)),
    ) {
        return Err(CommandError::Anyhow(anyhow::anyhow!(e.to_string())));
    }

    let all_game_cache = modules
        .all_game_cache_use_case()
        .get_all_game_cache()
        .await?;

    let (store_dirs, dmm_installations) =
        tauri::async_runtime::spawn_blocking(crate::domain::file::store_import_directories_with_dmm)
            .await
            .map_err(anyhow::Error::from)?;
    let (new_elements, scanned_files, game_guards) = modules
        .file_use_case()
        .filter_files_to_collection_elements(
            explore_files,
            all_game_cache,
            emit_progress.clone(),
            process_each_game_file_callback,
            |candidates| async {
                let collection = modules.collection_use_case();
                let guards = collection.acquire_game_mutations(candidates.iter().map(|(id, _)| *id)).await?;
                let mut protected = HashSet::new();
                for (id, candidate) in candidates {
                    if collection.ensure_registration_idle(id).is_err() {
                        protected.insert(id);
                        continue;
                    }
                    let registration = collection.get_collection_element_registration(&Id::new(id)).await?;
                    let Some(path) = registration.and_then(|game| game.exe_path.or(game.lnk_path))
                        .filter(|path| !path.is_empty()) else { continue };
                    // Either side can be an alternate store edition of the existing game.
                    let store_path = |path: &str| {
                        std::path::Path::new(path).canonicalize().is_ok_and(|actual| {
                            store_dirs.iter().any(|root| actual.starts_with(root))
                        })
                    };
                    if is_internet_shortcut(&candidate) || is_internet_shortcut(&path)
                        || path.to_ascii_lowercase().ends_with(".lnk")
                        || path.to_ascii_lowercase().contains("steamapps")
                        || store_path(&path) || store_path(&candidate)
                    {
                        protected.insert(id);
                    }
                }
                Ok((guards, protected))
            },
        )
        .await?;

    let mut thumbnail_urls = std::collections::HashMap::new();
    for games in new_elements.chunks(900) {
        let ids = games.iter().map(|game| game.element.id.value).collect();
        let cached = modules.all_game_cache_use_case().get_by_ids(ids).await?;
        thumbnail_urls.extend(cached.into_iter().map(|game| (game.id, game.thumbnail_url)));
    }
    modules
        .collection_use_case()
        .register_scanned_games_unchecked(&handle, &new_elements, thumbnail_urls)
        .await?;
    let _ = emit_progress("アイコンとサムネイルの処理が完了しました。".to_owned());

    modules
        .explored_cache_use_case()
        .add_cache(scanned_files)
        .await?;

    drop(game_guards);
    notify_missing_dmm_shortcuts(
        &handle,
        modules.inner(),
        &new_elements,
        Some(dmm_installations),
    )
    .await;
    Ok(new_elements
        .into_iter()
        .map(|game| game.element.gamename)
        .collect())
}

#[tauri::command]
pub async fn get_nearest_key_and_distance(
    key: String,
    calculate_distance_kv: Vec<(String, String)>,
) -> Result<(String, f32), CommandError> {
    let key = normalize(&key);
    let normalized_kv = calculate_distance_kv
        .into_iter()
        .map(|v| (normalize(&v.0), normalize(&v.1)))
        .collect::<Vec<(String, String)>>();

    for (comp_key, comp_value) in normalized_kv.iter() {
        if key == *comp_key {
            return Ok((comp_value.to_string(), 1.0));
        }
    }

    let (max_distance_value, max_distance) = find_nearest(&key, &normalized_kv);

    match max_distance_value {
        Some(value) => Ok((value.to_string(), max_distance)),
        _ => Err(CommandError::Anyhow(anyhow::anyhow!(
            "maybe calculate_distance_kv is empty."
        ))),
    }
}

#[tauri::command]
pub async fn upload_image(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    id: i32,
    base64_image: String,
) -> Result<String, CommandError> {
    let _game_guards = modules
        .collection_use_case()
        .acquire_game_mutations([id])
        .await?;
    Ok(modules
        .file_use_case()
        .upload_image(&Arc::new(handle), id, base64_image)
        .await?)
}

#[tauri::command]
pub async fn upsert_collection_element(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    exe_path: Option<String>,
    lnk_path: Option<String>,
    game_cache: AllGameCacheOne,
) -> Result<bool, CommandError> {
    let (registration, thumbnail_urls) =
        prepare_game_registration(modules.inner(), game_cache, exe_path, lnk_path).await?;
    let new_element = &registration.element;
    let handle = Arc::new(handle);
    let game_guards = modules
        .collection_use_case()
        .acquire_game_mutations([new_element.id.value])
        .await?;
    modules.collection_use_case().ensure_registration_idle(new_element.id.value)?;
    let _presence_guard = modules.pause_manager().changing_presence_registration(&[new_element.id.value]);
    let previous = modules
        .collection_use_case()
        .get_collection_element_registration(&new_element.id)
        .await?;
    let created = previous.is_none();
    let discord_approval = if created { None } else {
        modules.discord_presence.registration_approval(new_element.id.value).await.unwrap_or(None)
    };
    let icon_existed = std::path::Path::new(&get_icon_path(&handle, &new_element.id)).exists();
    let thumbnail_existed =
        std::path::Path::new(&get_thumbnail_path(&handle, &new_element.id)).exists();

    let upsert_result = modules
        .collection_use_case()
        .register_game_unchecked(&handle, &registration, thumbnail_urls)
        .await;

    if let Err(upsert_error) = upsert_result {
        if let Err(rollback_error) = modules
            .collection_use_case()
            .rollback_failed_collection_element_upsert(
                &handle,
                &new_element.id,
                previous.as_ref(),
                discord_approval.as_deref(),
                icon_existed,
                thumbnail_existed,
            )
            .await
        {
            return Err(CommandError::Anyhow(anyhow::anyhow!(
                "{upsert_error:#}; failed to roll back collection element upsert: {rollback_error:#}"
            )));
        }
        return Err(CommandError::Anyhow(upsert_error));
    }

    drop(game_guards);
    if previous.as_ref().and_then(|game| game.exe_path.as_ref()) != new_element.exe_path.as_ref() {
        notify_missing_dmm_shortcuts(
            &handle,
            modules.inner(),
            std::slice::from_ref(&registration),
            None,
        )
        .await;
    }
    Ok(created)
}

#[tauri::command]
pub async fn prepare_collection_element_replacement(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    current_id: i32,
    exe_path: Option<String>,
    lnk_path: Option<String>,
    game_cache: AllGameCacheOne,
) -> Result<String, CommandError> {
    let (registration, thumbnail_urls) =
        prepare_game_registration(modules.inner(), game_cache, exe_path, lnk_path).await?;
    Ok(modules
        .collection_use_case()
        .prepare_collection_element_replacement(
            &Arc::new(handle),
            current_id,
            &registration,
            thumbnail_urls,
        )
        .await?)
}

#[tauri::command]
pub async fn finalize_collection_element_replacement(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    operation_id: String,
) -> Result<bool, CommandError> {
    let target = modules.collection_use_case()
        .finalize_collection_element_replacement(&Arc::new(handle.clone()), &operation_id)
        .await?;
    if let Some(id) = target {
        check_updated_dmm_shortcut(&handle, modules.inner(), id).await;
    }
    Ok(target.is_some())
}

#[tauri::command]
pub async fn rollback_collection_element_replacement(
    modules: State<'_, Arc<Modules>>,
    operation_id: String,
) -> Result<bool, CommandError> {
    Ok(modules
        .collection_use_case()
        .rollback_collection_element_replacement(&operation_id)
        .await?)
}

#[tauri::command]
pub async fn renew_collection_element_replacement(
    modules: State<'_, Arc<Modules>>,
    operation_id: String,
    target_id: i32,
) -> Result<(), CommandError> {
    Ok(modules
        .collection_use_case()
        .renew_collection_element_replacement(&operation_id, target_id)
        .await?)
}

#[tauri::command]
pub async fn get_collection_element_replacement_status(
    modules: State<'_, Arc<Modules>>,
    operation_id: String,
) -> Result<ReplacementOperationStatus, CommandError> {
    Ok(modules
        .collection_use_case()
        .get_collection_element_replacement_status(&operation_id)
        .await?)
}

#[tauri::command]
pub async fn update_collection_element_icon(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    id: i32,
    path: String,
) -> Result<(), CommandError> {
    Ok(modules
        .collection_use_case()
        .update_collection_element_icon(&Arc::new(handle), &Id::new(id), path)
        .await?)
}

#[tauri::command]
pub async fn get_default_import_dirs() -> Result<Vec<String>, CommandError> {
    let user_menu = dirs::home_dir()
        .ok_or(anyhow::anyhow!("cannot got home dir"))?
        .join("AppData")
        .join("Roaming")
        .join("Microsoft")
        .join("Windows")
        .join("Start Menu")
        .join("Programs")
        .to_string_lossy()
        .to_string();

    let system_menu = "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs";

    Ok(vec![user_menu, system_menu.to_string()])
}

#[tauri::command]
pub async fn get_store_import_dirs() -> Result<Vec<String>, CommandError> {
    let dirs = tauri::async_runtime::spawn_blocking(crate::domain::file::store_import_directories)
        .await.map_err(anyhow::Error::from)?;
    Ok(dirs.into_iter().map(|path| path.to_string_lossy().into_owned()).collect())
}

#[tauri::command]
pub async fn play_game(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    element_id: i32,
    _is_admin: Option<bool>,
    upscale_once: Option<bool>,
) -> Result<(), CommandError> {
    let launch = modules
        .collection_use_case()
        .play_game_and_track(handle.clone().into(), element_id, upscale_once.unwrap_or(false))
        .await;
    if launch.as_ref().is_err_and(|error| error.is::<StoreShortcutRequired>()) {
        super::shortcut::show_store_shortcut_required(&handle, element_id);
        return Ok(());
    }
    launch?;
    Ok(())
}

#[tauri::command]
pub async fn get_app_setting(
    modules: State<'_, Arc<Modules>>,
    key: String,
) -> Result<Option<String>, CommandError> {
    Ok(modules.collection_use_case().get_app_setting(key).await?)
}

#[tauri::command]
pub async fn get_game_screenshot_cache(
    modules: State<'_, Arc<Modules>>,
    collection_element_id: i32,
) -> Result<Option<GameScreenshotCache>, CommandError> {
    Ok(modules
        .collection_use_case()
        .get_game_screenshot_cache(collection_element_id)
        .await?
        .map(Into::into))
}

#[tauri::command]
pub async fn upsert_game_screenshot_cache(
    modules: State<'_, Arc<Modules>>,
    cache: GameScreenshotCache,
) -> Result<(), CommandError> {
    Ok(modules
        .collection_use_case()
        .upsert_game_screenshot_cache(cache.into())
        .await?)
}

#[tauri::command]
pub async fn set_app_setting(
    app_handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    key: String,
    value: Option<String>,
) -> Result<(), CommandError> {
    if key == MEMO_KEY || key == UPSCALE_KEY {
        return bind_play_key(&app_handle, &modules, &key, Some(value.unwrap_or_default())).await;
    }
    if key == "screenshot_shortcut_key" {
        return update_screenshot_shortcut_registration(app_handle, modules, value).await;
    }
    if key == "pause_shortcut_key" {
        return update_pause_shortcut_registration(app_handle, modules, value).await;
    }
    modules
        .collection_use_case()
        .set_app_setting(key.clone(), value)
        .await?;

    if key == "shortcut_game_id" {
        app_handle
            .emit("shortcut-game-changed", ())
            .map_err(anyhow::Error::from)?;
    }

    Ok(())
}

#[tauri::command]
pub(crate) fn discord_presence_status(window: WebviewWindow, modules: State<'_, Arc<Modules>>) -> Result<PresenceView, CommandError> {
    ensure_discord_settings_window(&window)?;
    Ok(modules.discord_presence.view())
}

fn ensure_discord_settings_window(window: &WebviewWindow) -> anyhow::Result<()> {
    anyhow::ensure!(window.label() == "main", "Discord設定はメイン画面から操作してください");
    Ok(())
}

#[tauri::command]
pub(crate) async fn discord_presence_set_enabled(window: WebviewWindow, modules: State<'_, Arc<Modules>>, enabled: bool, revision: u64, resume: bool) -> Result<(), CommandError> {
    ensure_discord_settings_window(&window)?;
    Ok(modules.discord_presence.set_enabled(enabled, revision, resume).await?)
}

#[tauri::command]
pub(crate) async fn discord_presence_game(window: WebviewWindow, modules: State<'_, Arc<Modules>>, game_id: i32) -> Result<WorkView, CommandError> {
    ensure_discord_settings_window(&window)?;
    Ok(modules.discord_presence.work_view(game_id).await?)
}

#[tauri::command]
pub(crate) async fn discord_presence_set_game(window: WebviewWindow, modules: State<'_, Arc<Modules>>, token: WorkToken, mode: DiscordMode) -> Result<(), CommandError> {
    ensure_discord_settings_window(&window)?;
    Ok(modules.discord_presence.set_work(token, mode).await?)
}

#[tauri::command]
pub(crate) fn discord_presence_retry(window: WebviewWindow, modules: State<'_, Arc<Modules>>) -> Result<(), CommandError> {
    ensure_discord_settings_window(&window)?;
    modules.discord_presence.retry();
    Ok(())
}

#[tauri::command]
pub async fn get_play_time_minutes(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    collection_element_id: i32,
) -> Result<f32, CommandError> {
    Ok(modules
        .file_use_case()
        .get_play_time_minutes(&Arc::new(handle), &Id::new(collection_element_id))?)
}

#[tauri::command]
pub async fn get_collection_element(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    collection_element_id: i32,
) -> Result<CollectionElement, CommandError> {
    match modules
        .collection_use_case()
        .get_element_by_element_id(&Id::new(collection_element_id))
        .await
        .map(|v| CollectionElement::from_domain(&CollectionImageDirs::new(&handle), v))
    {
        Ok(v) => Ok(v),
        Err(e) => {
            if let Some(UseCaseError::CollectionElementIsNotFound) =
                e.downcast_ref::<UseCaseError>()
            {
                return Err(CommandError::NotFound);
            }
            Err(CommandError::Anyhow(e))
        }
    }
}

#[tauri::command]
pub async fn delete_collection_element(
    handle: tauri::AppHandle,
    modules: State<'_, Arc<Modules>>,
    collection_element_id: i32,
) -> Result<(), CommandError> {
    Ok(modules
        .collection_use_case()
        .delete_collection_element_by_id(&Arc::new(handle), &Id::new(collection_element_id))
        .await?)
}

#[tauri::command]
pub async fn get_not_registered_detail_element_ids(
    modules: State<'_, Arc<Modules>>,
) -> Result<Vec<i32>, CommandError> {
    Ok(modules
        .collection_use_case()
        .get_not_registered_detail_element_ids()
        .await?
        .into_iter()
        .map(|v| v.value)
        .collect())
}

#[tauri::command]
pub async fn create_element_details(
    modules: State<'_, Arc<Modules>>,
    details: Vec<CreateCollectionElementDetail>,
    replacement_operation_id: Option<String>,
) -> Result<(), CommandError> {
    Ok(modules
        .collection_use_case()
        .create_element_details(
            details.into_iter().map(|v| v.into()).collect(),
            replacement_operation_id.as_deref(),
        )
        .await?)
}

#[tauri::command]
pub async fn get_pending_game_images(
    modules: State<'_, Arc<Modules>>,
) -> Result<Vec<PendingGameImages>, CommandError> {
    Ok(modules.collection_use_case().pending_game_images().await?)
}

#[tauri::command]
pub async fn repair_game_images(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    id: i32,
    thumbnail_url: Option<String>,
) -> Result<bool, CommandError> {
    let mut urls: Vec<_> = thumbnail_url.into_iter().collect();
    if let Ok(Some(cached)) = modules.all_game_cache_use_case().get(id).await {
        urls.push(cached.thumbnail_url);
    }
    let handle = Arc::new(handle);
    let image_handle = &handle;
    let changed = modules
        .collection_use_case()
        .repair_game_images(id, urls, |exe, dest| async move {
            save_exe_file_png(image_handle, &exe, &dest)?.await?
        })
        .await?;
    if changed {
        let _ = handle.emit("recent-games-changed", ());
    }
    Ok(changed)
}

#[tauri::command]
pub async fn get_all_elements(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
) -> Result<Vec<CollectionElement>, CommandError> {
    let dirs = CollectionImageDirs::new(&handle);
    let elements = modules
        .collection_use_case()
        .get_all_elements(&dirs)
        .await?;
    Ok(elements
        .into_iter()
        .map(|v| CollectionElement::from_domain(&dirs, v))
        .collect())
}

#[tauri::command]
pub async fn update_element_like(
    modules: State<'_, Arc<Modules>>,
    id: i32,
    is_like: bool,
) -> Result<(), CommandError> {
    Ok(modules
        .collection_use_case()
        .update_element_like_at(&Id::new(id), is_like)
        .await?)
}

#[tauri::command]
pub async fn update_element_play_status(
    modules: State<'_, Arc<Modules>>,
    id: i32,
    play_status: i32,
) -> Result<(), CommandError> {
    Ok(modules
        .collection_use_case()
        .update_element_play_status(&Id::new(id), play_status)
        .await?)
}

#[tauri::command]
pub async fn update_play_status_batch(
    modules: State<'_, Arc<Modules>>,
    ids: Vec<i32>,
    play_status: i32,
) -> Result<(), CommandError> {
    Ok(modules
        .collection_use_case()
        .update_play_status_batch(&ids, play_status)
        .await?)
}

#[tauri::command]
pub async fn adjust_untracked_play_time_seconds(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    id: i32,
    seconds: i32,
) -> Result<i32, CommandError> {
    Ok(modules
        .collection_use_case()
        .adjust_untracked_play_time_seconds(&Arc::new(handle), &Id::new(id), seconds)
        .await?)
}

#[tauri::command]
pub async fn get_collection_element_daily_play_times(
    modules: State<'_, Arc<Modules>>,
    collection_element_id: i32,
) -> Result<Vec<CollectionElementDailyPlayTime>, CommandError> {
    Ok(modules
        .collection_use_case()
        .get_collection_element_daily_play_times(&Id::new(collection_element_id))
        .await?
        .into_iter()
        .map(Into::into)
        .collect())
}

#[tauri::command]
pub async fn get_all_collection_element_daily_play_times(
    modules: State<'_, Arc<Modules>>,
) -> Result<Vec<CollectionElementDailyPlayTime>, CommandError> {
    Ok(modules
        .collection_use_case()
        .get_all_collection_element_daily_play_times()
        .await?
        .into_iter()
        .map(Into::into)
        .collect())
}

#[tauri::command]
pub fn open_folder(path: String) -> Result<(), CommandError> {
    let p = std::path::Path::new(&path);
    let path = match p.is_file() {
        true => p
            .parent()
            .ok_or(anyhow::anyhow!("parent not found"))?
            .to_string_lossy()
            .to_string(),
        false => path,
    };
    let err_msg = anyhow::anyhow!("Failed to open folder at path: {}", path);
    std::process::Command::new("explorer")
        .arg(path)
        .spawn()
        .map_err(|_| err_msg)?;

    Ok(())
}

#[tauri::command]
pub async fn get_all_game_cache_last_updated(
    modules: State<'_, Arc<Modules>>,
) -> Result<Option<(i32, String)>, CommandError> {
    let last_updated = modules
        .all_game_cache_use_case()
        .get_cache_last_updated()
        .await?;
    Ok(last_updated.map(|(id, updated_at)| (id, updated_at.to_rfc3339())))
}

#[tauri::command]
pub async fn update_all_game_cache(
    modules: State<'_, Arc<Modules>>,
    game_caches: Vec<AllGameCacheOne>,
) -> Result<(), CommandError> {
    modules
        .all_game_cache_use_case()
        .update_all_game_cache(game_caches.into_iter().map(|v| v.into()).collect())
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn get_game_candidates(
    modules: State<'_, Arc<Modules>>,
    filepath: String,
) -> Result<Vec<(i32, String)>, CommandError> {
    let all_game_cache = modules
        .all_game_cache_use_case()
        .get_all_game_cache()
        .await?;

    Ok(modules
        .file_use_case()
        .get_game_candidates(all_game_cache, filepath)
        .await?
        .into_iter()
        .map(|c| (c.id, c.gamename))
        .collect())
}

#[tauri::command]
pub async fn search_all_game_cache(
    modules: State<'_, Arc<Modules>>,
    query: String,
    limit: i64,
    offset: i64,
) -> Result<Vec<AllGameCacheOne>, CommandError> {
    let limit = limit.clamp(1, 240);
    let offset = offset.max(0);
    Ok(modules
        .all_game_cache_use_case()
        .search(query, limit, offset)
        .await?
        .into_iter()
        .map(|v| v.into())
        .collect())
}

#[tauri::command]
pub async fn get_exe_path_by_lnk(filepath: String) -> Result<String, CommandError> {
    Ok(get_exe_path_from_lnk(&filepath).await?)
}

#[tauri::command]
pub async fn get_game_cache_by_id(
    modules: State<'_, Arc<Modules>>,
    id: i32,
) -> Result<Option<AllGameCacheOne>, CommandError> {
    Ok(modules
        .all_game_cache_use_case()
        .get(id)
        .await?
        .map(|v| v.into()))
}

#[tauri::command]
pub async fn save_screenshot_by_pid(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    work_id: i32,
    process_id: u32,
) -> Result<String, CommandError> {
    let target = tracking_capture_target(&modules, work_id, Some(process_id))?;
    Ok(capture_tracking_game(handle, &modules, target, false).await?)
}

// The current chunk wire format has an 8-bit index; keep memo images below 256 chunks.
const MAX_REMOTE_MEMO_IMAGE_BYTES: u64 = 4_000_000;

fn read_managed_memo_image(
    save_root: &std::path::Path,
    game_id: i32,
    path: &std::path::Path,
) -> anyhow::Result<Vec<u8>> {
    use std::io::Read;
    if game_id <= 0 {
        anyhow::bail!("メモ画像のゲームIDが不正です");
    }
    let extension = path.extension().and_then(|value| value.to_str()).unwrap_or("");
    if !["png", "jpg", "jpeg", "gif", "webp"].iter().any(|allowed| extension.eq_ignore_ascii_case(allowed)) {
        anyhow::bail!("対応していないメモ画像の形式です");
    }
    let root = save_root.canonicalize()?;
    let game_dir = root.join("game-memos").join(game_id.to_string()).canonicalize()?;
    let image_path = path.canonicalize()?;
    // Validate resolved paths: a junction/symlink must not turn the game directory or image
    // into an authorization for files outside this game's PC-managed storage.
    if !game_dir.starts_with(&root) || !image_path.starts_with(&game_dir) {
        anyhow::bail!("管理対象外のメモ画像はスマホへ送信できません");
    }
    let file = std::fs::File::open(image_path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.len() > MAX_REMOTE_MEMO_IMAGE_BYTES {
        anyhow::bail!("メモ画像が送信可能なサイズを超えています");
    }
    let mut bytes = Vec::new();
    file.take(MAX_REMOTE_MEMO_IMAGE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_REMOTE_MEMO_IMAGE_BYTES {
        anyhow::bail!("メモ画像が送信可能なサイズを超えています");
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn read_memo_image(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    game_id: i32,
    path: String,
) -> Result<Vec<u8>, CommandError> {
    let _game_guards = modules.collection_use_case().acquire_game_mutations([game_id]).await?;
    let root = crate::infrastructure::util::get_save_root_abs_dir(&handle);
    Ok(tokio::task::spawn_blocking(move || {
        read_managed_memo_image(std::path::Path::new(&root), game_id, std::path::Path::new(&path))
    }).await.map_err(|error| anyhow::anyhow!("メモ画像の読み取りに失敗しました: {error}"))??)
}

#[tauri::command]
pub async fn save_fullscreen_screenshot(
    handle: AppHandle,
    mobile_capture: Option<(String, String)>,
    modules: State<'_, Arc<Modules>>,
    work_id: i32,
    session_id: Option<String>,
) -> Result<String, CommandError> {
    let target = tracking_capture_target(&modules, work_id, None)?;
    if session_id.is_some_and(|id| id != target.session.owner.session_id()) {
        return Err(anyhow::anyhow!("撮影対象の追跡セッションが変更されました").into());
    }
    let path = capture_tracking_game(handle.clone(), &modules, target, true).await?;
    if let Some((token, id)) = mobile_capture {
        let file = path.clone();
        if let Ok(Ok(bytes)) = tokio::task::spawn_blocking(move || std::fs::read(file)).await {
            handle.state::<crate::lan_companion::LanCompanion>().publish_capture(&token, id, bytes);
        }
    }
    Ok(path)
}

fn tracking_capture_target(
    modules: &Modules,
    work_id: i32,
    pid: Option<u32>,
) -> anyhow::Result<CaptureTarget> {
    let (target, _guard) = modules.pause_manager().tracking_game_guard(work_id, pid)
        .ok_or_else(|| anyhow::anyhow!("対象ゲームの追跡セッションを確認できません"))?;
    let (hwnd, process) = super::logic::control_game_window()
        .ok_or_else(|| anyhow::anyhow!("撮影対象の前面ウィンドウを確認できません"))?;
    anyhow::ensure!(target.process == process, "対象ゲームを前面にしてください");
    Ok(CaptureTarget::direct(target, hwnd))
}

pub(crate) async fn capture_tracking_game(
    handle: AppHandle,
    modules: &Modules,
    target: CaptureTarget,
    fullscreen: bool,
) -> anyhow::Result<String> {
    let work_id = target.session.game_id;
    let frame = if fullscreen {
        Some(
            modules
                .process_use_case()
                .capture_game_frame(modules.pause_manager().clone(), target)
                .await?,
        )
    } else {
        None
    };
    let _guards = modules
        .collection_use_case()
        .acquire_game_mutations([work_id])
        .await?;
    let handle = Arc::new(handle);
    let upload_path = modules
        .file_use_case()
        .get_new_upload_image_path(&handle, work_id)?;
    let thumbnail = modules
        .process_use_case()
        .save_game_screenshot(&upload_path, modules.pause_manager().clone(), target, frame)
        .await?;
    if !fullscreen {
        return Ok(upload_path);
    }
    let filename = std::path::Path::new(&upload_path)
        .file_name()
        .ok_or_else(|| anyhow::anyhow!("Invalid screenshot filename"))?
        .to_string_lossy()
        .to_string();
    let preview = modules
        .collection_use_case()
        .register_screenshot_file_unchecked(&handle, work_id, &filename, thumbnail)
        .await?;
    spawn_screenshot_notification(&handle, preview.as_deref().unwrap_or(&upload_path));
    Ok(upload_path)
}

#[cfg(target_os = "windows")]
fn mouse_input(flags: windows::Win32::UI::Input::KeyboardAndMouse::MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

#[tauri::command]
pub async fn send_right_click() -> Result<(), CommandError> {
    send_right_click_input().map_err(CommandError::Anyhow)
}

fn send_right_click_input() -> anyhow::Result<()> {
    #[cfg(target_os = "windows")]
    {
        let inputs = [
            mouse_input(MOUSEEVENTF_RIGHTDOWN),
            mouse_input(MOUSEEVENTF_RIGHTUP),
        ];
        let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        if sent != inputs.len() as u32 {
            return Err(anyhow::anyhow!("右クリック入力の送信に失敗しました"));
        }
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err(anyhow::anyhow!("右クリック入力はWindowsでのみ利用できます"))
    }
}

fn send_tracking_game_input<F, I>(
    pause_manager: &crate::usecase::pause_manager::PauseManager,
    game_id: i32,
    expected_process_id: Option<u32>,
    session_id: Option<&str>,
    foreground_process_id: F,
    send_input: I,
) -> anyhow::Result<u32>
where
    F: FnOnce() -> anyhow::Result<crate::usecase::pause_manager::ProcessKey>,
    I: FnOnce() -> anyhow::Result<()>,
{
    // Keep the tracking owner stable through validation and synchronous input delivery.
    let (session, _owner_guard) = pause_manager
        .tracking_game_guard(game_id, expected_process_id)
        .ok_or_else(|| anyhow::anyhow!("対象ゲームの追跡セッションが終了または変更されました"))?;
    anyhow::ensure!(session_id.is_none_or(|id| id == session.owner.session_id()), "対象ゲームの追跡セッションが変更されました");
    if foreground_process_id()? != session.process {
        anyhow::bail!("対象ゲームが前面にないため、右クリック入力を送信しませんでした");
    }
    send_input()?;
    Ok(session.process_id)
}

#[tauri::command]
pub async fn send_right_click_for_tracking_game(
    modules: State<'_, Arc<Modules>>,
    game_id: i32,
    expected_process_id: Option<u32>,
    session_id: Option<String>,
) -> Result<u32, CommandError> {
    send_tracking_game_input(
        modules.pause_manager(),
        game_id,
        expected_process_id,
        session_id.as_deref(),
        || {
            let (hwnd, process) = super::logic::foreground_game_window()
                .ok_or_else(|| anyhow::anyhow!("前面ウィンドウを確認できません"))?;
            anyhow::ensure!(super::logic::cursor_is_over_game(hwnd), "カーソルが対象ゲーム外にあります");
            anyhow::ensure!(super::logic::foreground_game_window() == Some((hwnd, process)), "前面ウィンドウが変わりました");
            Ok(process)
        },
        send_right_click_input,
    )
    .map_err(CommandError::Anyhow)
}

#[tauri::command]
pub async fn update_game_image(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    element_id: i32,
    image_type: String, // "icon" or "thumbnail"
    new_image_path: String,
) -> Result<(), CommandError> {
    let id = &Id::new(element_id);
    let handle = Arc::new(handle);
    let _game_guards = modules
        .collection_use_case()
        .acquire_game_mutations([element_id])
        .await?;

    let _presence_guard = (image_type == "icon")
        .then(|| modules.pause_manager().changing_presence_registration(&[element_id]));
    let destination = match image_type.as_str() {
        "thumbnail" => Some(get_thumbnail_path(&handle, id)),
        "icon" => Some(get_icon_path(&handle, id)),
        _ => None,
    };
    publish_game_image_before_metadata(image_type, new_image_path, destination, || async {
        modules
            .collection_use_case()
            .touch_element_unchecked(id)
            .await?;
        modules
            .collection_use_case()
            .upsert_collection_element_thumbnail_size_unchecked(
                &CollectionImageDirs::new(&handle),
                id,
            )
            .await
    })
    .await?;

    Ok(())
}

async fn publish_game_image_before_metadata<F, Fut>(
    image_type: String,
    new_image_path: String,
    destination: Option<String>,
    update_metadata: F,
) -> anyhow::Result<()>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = anyhow::Result<()>>,
{
    if let Some(destination) = destination {
        tokio::task::spawn_blocking(move || {
            replace_game_image_atomically(
                &image_type,
                std::path::Path::new(&new_image_path),
                std::path::Path::new(&destination),
            )
        })
        .await??;
    }
    update_metadata().await
}

#[tauri::command]
pub async fn toggle_pause_tracking(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
) -> Result<bool, CommandError> {
    super::logic::toggle_pause_and_notify(&handle, &modules).map_err(CommandError::Anyhow)
}

#[tauri::command]
pub async fn resume_pause_tracking(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    game_id: i32,
    session_id: String,
) -> Result<bool, CommandError> {
    super::logic::resume_pause_and_notify(&handle, &modules, game_id, &session_id)
        .map_err(CommandError::Anyhow)
}

#[tauri::command]
pub async fn get_pause_state(modules: State<'_, Arc<Modules>>) -> Result<bool, CommandError> {
    Ok(modules.pause_manager().is_paused())
}

#[tauri::command]
pub fn cancel_dmm_wait(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    game_id: i32,
    session_id: String,
) -> bool {
    let cancelled = modules.pause_manager().cancel_dmm_wait(game_id, &session_id);
    if cancelled {
        let _ = handle.emit("tracking-state-changed", ());
        log::info!("DMM wait cancelled manually session={session_id}");
    }
    cancelled
}

#[tauri::command]
pub async fn get_tracking_state(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
) -> Result<TrackingState, CommandError> {
    super::logic::refresh_control_target(&handle, modules.pause_manager());
    Ok(modules.pause_manager().snapshot())
}
use crate::domain::repository::screenshot::Screenshot;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotGame {
    id: i32,
    gamename: String,
    gamename_ruby: String,
    icon: String,
}

#[tauri::command]
pub async fn get_screenshot_games(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
) -> Result<Vec<ScreenshotGame>, CommandError> {
    let games = modules
        .collection_use_case()
        .get_screenshot_game_names()
        .await?;
    let dirs = CollectionImageDirs::new(&handle);
    Ok(games
        .into_iter()
        .map(|(id, gamename, gamename_ruby)| ScreenshotGame {
            id,
            gamename,
            gamename_ruby,
            icon: dirs.icon(&Id::new(id)),
        })
        .collect())
}

#[tauri::command]
pub async fn repair_screenshot_thumbnail(
    modules: State<'_, Arc<Modules>>,
    game_id: i32,
    screenshot_id: i32,
) -> Result<Option<String>, CommandError> {
    Ok(modules
        .collection_use_case()
        .repair_screenshot_thumbnail(game_id, screenshot_id)
        .await?)
}

#[tauri::command]
pub async fn get_game_screenshots(
    modules: State<'_, Arc<Modules>>,
    app_handle: tauri::AppHandle,
    game_id: i32,
) -> Result<Vec<Screenshot>, CommandError> {
    Ok(modules
        .collection_use_case()
        .get_game_screenshots(&Arc::new(app_handle), game_id)
        .await?)
}

#[tauri::command]
pub async fn get_all_screenshots(
    modules: State<'_, Arc<Modules>>,
    app_handle: tauri::AppHandle,
) -> Result<Vec<Screenshot>, CommandError> {
    Ok(modules
        .collection_use_case()
        .get_all_screenshots(&Arc::new(app_handle))
        .await?)
}

#[tauri::command]
pub async fn import_screenshot(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    game_id: i32,
    file_path: String,
) -> Result<(), CommandError> {
    Ok(modules
        .collection_use_case()
        .import_screenshot(&Arc::new(handle), game_id, file_path)
        .await?)
}

#[tauri::command]
pub async fn delete_screenshot(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    screenshot_id: i32,
) -> Result<(), CommandError> {
    Ok(modules
        .collection_use_case()
        .delete_screenshot(&Arc::new(handle), screenshot_id)
        .await?)
}

#[tauri::command]
pub async fn delete_screenshots(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    screenshot_ids: Vec<i32>,
) -> Result<(), CommandError> {
    let modules = modules.inner().clone();
    let handle = Arc::new(handle);
    let result_receiver = spawn_screenshot_delete_supervisor(async move {
        modules
            .collection_use_case()
            .delete_screenshots(&handle, screenshot_ids)
            .await
    });

    result_receiver
        .await
        .map_err(|_| anyhow::anyhow!("Screenshot delete supervisor stopped unexpectedly"))??;
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotOrderUpdate {
    pub id: i32,
    pub order_index: i32,
}

#[tauri::command]
pub async fn update_screenshots_order(
    modules: State<'_, Arc<Modules>>,
    updates: Vec<ScreenshotOrderUpdate>,
) -> Result<(), CommandError> {
    let updates_vec: Vec<(i32, i32)> = updates.into_iter().map(|u| (u.id, u.order_index)).collect();

    Ok(modules
        .collection_use_case()
        .update_screenshots_order(updates_vec)
        .await?)
}

#[tauri::command]
pub(crate) async fn manage_dmm_shortcut(
    modules: State<'_, Arc<Modules>>,
    id: i32,
    action: crate::domain::dmm_shortcut::ShortcutAction,
) -> Result<Option<bool>, CommandError> {
    let game = modules.collection_use_case()
        .get_collection_element_registration(&Id::new(id)).await?;
    let Some(path) = game.and_then(|game| game.exe_path) else {
        return Ok(None);
    };
    let saving = !matches!(action, crate::domain::dmm_shortcut::ShortcutAction::Status);
    let result = tauri::async_runtime::spawn_blocking(move || {
        crate::domain::dmm_shortcut::manage_shortcut(std::path::Path::new(&path), action)
    }).await.map_err(anyhow::Error::from)??;
    if saving && result == Some(true) {
        tokio::spawn(crate::domain::dmm_player::VerifiedDmmPlayer::prepare_after_save());
    }
    Ok(result)
}

#[tauri::command]
pub async fn update_collection_element_path(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    id: i32,
    path: String,
) -> Result<(), CommandError> {
    modules
        .collection_use_case()
        .update_collection_element_path(&Id::new(id), path)
        .await?;
    check_updated_dmm_shortcut(&handle, modules.inner(), id).await;
    let _ = handle.emit("tracking-state-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn delete_collection_element_logical(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
    id: i32,
) -> Result<(), CommandError> {
    modules
        .collection_use_case()
        .delete_collection_element_logical(&Id::new(id))
        .await?;
    let _ = handle.emit("tracking-state-changed", ());
    Ok(())
}

#[tauri::command]
pub fn show_main_window(handle: AppHandle) -> Result<(), CommandError> {
    crate::launch_mode::request(&handle, crate::launch_mode::LaunchMode::Normal)
        .map_err(anyhow::Error::from)?;
    if let Some(window) = handle.get_webview_window("main") {
        let _ = window.unminimize();
        window.show().map_err(anyhow::Error::from)?;
        window.set_focus().map_err(anyhow::Error::from)?;
    }

    if let Some(window) = handle.get_webview_window("tray_menu") {
        let _ = window.hide();
    }

    Ok(())
}

fn save_current_window_state(handle: &AppHandle) -> anyhow::Result<()> {
    crate::main_window_state::save(handle)
}

#[tauri::command]
pub fn save_main_window_state(handle: AppHandle) -> Result<(), CommandError> {
    save_current_window_state(&handle).map_err(CommandError::from)
}

#[tauri::command]
pub fn hide_tray_menu(handle: AppHandle) -> Result<(), CommandError> {
    if let Some(window) = handle.get_webview_window("tray_menu") {
        window.hide().map_err(anyhow::Error::from)?;
    }

    Ok(())
}

#[tauri::command]
pub async fn quit_app(
    handle: AppHandle,
    modules: State<'_, Arc<Modules>>,
) -> Result<(), CommandError> {
    let manager = modules.pause_manager();
    if !manager.begin_shutdown() {
        return Ok(());
    }
    modules.discord_presence.begin_shutdown();
    let result = tokio::time::timeout(Duration::from_secs(15), async {
        while !manager.shutdown_ready() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }).await;
    if result.is_err() {
        manager.cancel_shutdown();
        modules.discord_presence.cancel_shutdown();
        let _ = handle.emit("game-launch-notice", (0, "PLAYTIME_PERSISTENCE_PENDING"));
        return Err(anyhow::anyhow!("PLAYTIME_PERSISTENCE_PENDING").into());
    }
    modules.discord_presence.finish_shutdown().await;
    let _ = save_current_window_state(&handle);
    handle.exit(0);
    Ok(())
}

#[tauri::command]
pub fn restore_foreground_window(
    window: tauri::WebviewWindow,
    hwnd: String,
    game_id: Option<i32>,
    session_id: Option<String>,
    modules: State<'_, Arc<Modules>>,
) -> Result<(), CommandError> {
    let (Ok(hwnd), Some(game_id), Some(session_id)) = (hwnd.parse::<isize>(), game_id, session_id) else {
        return Ok(());
    };
    if !is_screenshot_notification_label(window.label()) {
        return Ok(());
    }
    if let Some((target, _guard)) = modules.pause_manager().tracking_game_guard(game_id, None) {
        if target.owner.session_id() == session_id {
            super::logic::return_from_notification(&window, hwnd, target.process);
        }
    }
    Ok(())
}

const SCREENSHOT_NOTIFICATION_WIDTH: f64 = 360.0;
const SCREENSHOT_NOTIFICATION_HEIGHT: f64 = 72.0;
const SCREENSHOT_NOTIFICATION_MARGIN: f64 = 8.0;
const SCREENSHOT_NOTIFICATION_WATCHDOG_TIMEOUT: Duration = Duration::from_secs(10);
pub(crate) const SCREENSHOT_NOTIFICATION_LABEL_PREFIX: &str = "screenshot_notification_";

pub(crate) fn is_screenshot_notification_label(label: &str) -> bool {
    label
        .strip_prefix(SCREENSHOT_NOTIFICATION_LABEL_PREFIX)
        .is_some_and(|suffix| uuid::Uuid::parse_str(suffix).is_ok())
}

fn new_screenshot_notification_label() -> String {
    format!(
        "{}{}",
        SCREENSHOT_NOTIFICATION_LABEL_PREFIX,
        uuid::Uuid::new_v4()
    )
}

fn screenshot_notification_watchdog_matches(expected_label: &str, actual_label: &str) -> bool {
    is_screenshot_notification_label(expected_label) && expected_label == actual_label
}

#[derive(Default)]
pub(crate) struct ScreenshotNotifications(Mutex<Option<NotificationWindow>>);

struct NotificationWindow {
    label: String,
    channel: Option<tauri::ipc::Channel<String>>,
    preview: Option<String>,
    updated: std::time::Instant,
}

impl NotificationWindow {
    fn matches(&self, label: &str, preview: &str) -> bool {
        self.label == label && self.preview.as_deref() == Some(preview)
    }

    fn expired(&self, tracking: bool) -> bool {
        if self.channel.is_none() || self.preview.is_some() {
            self.updated.elapsed() >= SCREENSHOT_NOTIFICATION_WATCHDOG_TIMEOUT
        } else {
            !tracking
        }
    }
}

// Only the notification WebView created by this application may receive its
// preview. A shot arriving during startup is sent as soon as the channel opens.
#[tauri::command]
pub fn connect_screenshot_notification(
    window: WebviewWindow,
    channel: tauri::ipc::Channel<String>,
    notifications: State<'_, ScreenshotNotifications>,
) -> Result<(), String> {
    let mut slot = notifications.0.lock().unwrap_or_else(|e| e.into_inner());
    let notice = slot
        .as_mut()
        .filter(|n| n.label == window.label())
        .ok_or("Unknown screenshot notification")?;
    if let Some(preview) = &notice.preview {
        channel.send(preview.clone()).map_err(|e| e.to_string())?;
    }
    notice.channel = Some(channel);
    Ok(())
}

#[tauri::command]
pub fn dismiss_screenshot_notification(
    window: WebviewWindow,
    preview: String,
    notifications: State<'_, ScreenshotNotifications>,
) -> Result<(), String> {
    let mut slot = notifications.0.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(notice) = slot
        .as_mut()
        .filter(|n| n.matches(window.label(), &preview))
    {
        window.hide().map_err(|e| e.to_string())?;
        notice.preview = None;
    }
    Ok(())
}

fn schedule_screenshot_notification_watchdog(handle: AppHandle, label: String) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SCREENSHOT_NOTIFICATION_WATCHDOG_TIMEOUT).await;
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            let notifications = app.state::<ScreenshotNotifications>();
            let tracking = app
                .state::<Arc<Modules>>()
                .pause_manager()
                .has_reservations();
            let mut slot = notifications.0.lock().unwrap_or_else(|e| e.into_inner());
            let Some(notice) = slot
                .as_ref()
                .filter(|n| screenshot_notification_watchdog_matches(&label, &n.label))
            else {
                return;
            };
            let Some(window) = app.get_webview_window(&label) else {
                *slot = None;
                return;
            };
            if !notice.expired(tracking) {
                drop(slot);
                schedule_screenshot_notification_watchdog(app, label);
                return;
            }
            drop(slot);
            if let Err(error) = window.destroy() {
                log::warn!("Failed to close screenshot notification: {error}");
                schedule_screenshot_notification_watchdog(app, label);
            } else {
                let mut slot = notifications.0.lock().unwrap_or_else(|e| e.into_inner());
                if slot.as_ref().is_some_and(|n| n.label == label) {
                    *slot = None;
                }
            }
        });
    });
}

fn align_screenshot_notification(window: &WebviewWindow) -> tauri::Result<()> {
    use super::logic::scaled::{place, Anchor};
    let size = (
        SCREENSHOT_NOTIFICATION_WIDTH,
        SCREENSHOT_NOTIFICATION_HEIGHT,
    );
    if let Some(display) = crate::infrastructure::windowsimpl::upscale::live::current() {
        // Native hit testing uses the smaller game coordinates while playing.
        // Never route a click intended for the game to the preview window.
        window.set_ignore_cursor_events(true)?;
        place(
            window,
            &display,
            Anchor::BottomRight,
            size,
            SCREENSHOT_NOTIFICATION_MARGIN,
        )?;
    } else {
        window.set_ignore_cursor_events(false)?;
        super::logic::scaled::place_on_primary(window, size, SCREENSHOT_NOTIFICATION_MARGIN)?;
    }
    Ok(())
}

pub(crate) fn refresh_screenshot_notification(handle: &AppHandle) {
    let app = handle.clone();
    let _ = handle.run_on_main_thread(move || {
        let notifications = app.state::<ScreenshotNotifications>();
        let label = notifications
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .filter(|n| n.preview.is_some())
            .map(|n| n.label.clone());
        if let Some(window) = label.and_then(|label| app.get_webview_window(&label)) {
            if let Err(error) = align_screenshot_notification(&window) {
                log::warn!("Failed to align screenshot notification: {error}");
            }
        }
    });
}

fn ensure_screenshot_notification(handle: &AppHandle) -> tauri::Result<WebviewWindow> {
    let notifications = handle.state::<ScreenshotNotifications>();
    let mut slot = notifications.0.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(window) = slot
        .as_ref()
        .and_then(|n| handle.get_webview_window(&n.label))
    {
        return Ok(window);
    }
    let label = new_screenshot_notification_label();
    *slot = Some(NotificationWindow {
        label: label.clone(),
        channel: None,
        preview: None,
        updated: std::time::Instant::now(),
    });
    drop(slot);

    let window =
        WebviewWindowBuilder::new(handle, label.clone(), WebviewUrl::App("index.html".into()))
            .inner_size(
                SCREENSHOT_NOTIFICATION_WIDTH,
                SCREENSHOT_NOTIFICATION_HEIGHT,
            )
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .focusable(false)
            .resizable(false)
            .shadow(false)
            .visible(false)
            .build()?;
    #[cfg(target_os = "windows")]
    if let Ok(hwnd) = window.hwnd() {
        let hwnd = windows::Win32::Foundation::HWND(hwnd.0 as isize);
        if let Err(error) = unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) } {
            log::warn!("Failed to exclude screenshot notification from capture: {error}");
        }
    }
    schedule_screenshot_notification_watchdog(handle.clone(), label);
    Ok(window)
}

// Warm one hidden WebView after tracking starts, never at application startup.
pub(crate) fn prepare_screenshot_notification(handle: &AppHandle) {
    let app = handle.clone();
    let _ = handle.run_on_main_thread(move || {
        if let Err(error) = ensure_screenshot_notification(&app) {
            log::warn!("Failed to prepare screenshot notification: {error}");
        }
    });
}

fn spawn_screenshot_notification(handle: &AppHandle, file_path: &str) {
    let app = handle.clone();
    let path = file_path.to_string();
    let _ = handle.run_on_main_thread(move || {
        let result = (|| -> tauri::Result<()> {
            let window = ensure_screenshot_notification(&app)?;
            align_screenshot_notification(&window)?;
            let notifications = app.state::<ScreenshotNotifications>();
            let mut slot = notifications.0.lock().unwrap_or_else(|e| e.into_inner());
            let Some(notice) = slot.as_mut().filter(|n| n.label == window.label()) else {
                return Ok(());
            };
            notice.preview = Some(path.clone());
            notice.updated = std::time::Instant::now();
            if let Some(channel) = &notice.channel {
                channel.send(path)?;
            }
            drop(slot);
            window.show()?;
            Ok(())
        })();
        if let Err(error) = result {
            log::warn!("Failed to show screenshot notification: {error}");
        }
    });
}

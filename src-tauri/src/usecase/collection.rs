use std::{
    collections::HashMap,
    fs,
    future::Future,
    path::{Path, PathBuf},
    sync::{Arc, Weak},
};

use chrono::Local;
use serde::{Deserialize, Serialize};
use sysinfo::PidExt;
use tauri::{AppHandle, Emitter};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

use tokio::sync::{Mutex, OwnedMutexGuard, OwnedSemaphorePermit, Semaphore};
use tokio::time::{Duration, Instant};

use super::error::UseCaseError;
use super::game_tracker::{
    hide_pause_overlay, is_path_related_error, launch_game, split_play_time_by_local_date,
    GameProcessMonitor, ProcessSearchConfig,
};
use super::pause_manager::PauseManager;
use crate::{
    domain::repository::repositories::RepositoriesExt,
    domain::{
        collection::{CollectionElement, NewCollectionElement, NewCollectionElementDetail},
        file::{
            ensure_screenshot_thumbnail, get_icon_path, get_lnk_metadatas,
            get_screenshot_thumbnail_path, get_thumbnail_path, save_icon_to_png,
            save_thumbnail_from_candidates,
        },
        repository::collection::{
            CollectionRepository, DailyPlayTime, GameScreenshotCache, PlayTimeUpdate,
        },
        repository::screenshot::{Screenshot, ScreenshotRepository},
        Id,
    },
};

#[derive(Clone, Debug, Deserialize, Serialize)]
struct StagedRemovalEntry {
    original: PathBuf,
    staged: PathBuf,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum StagedRemovalState {
    Pending,
    Committed,
    Finalized,
}

struct StagedRemovals {
    operation_id: String,
    entries: Vec<StagedRemovalEntry>,
    state: StagedRemovalState,
}

impl StagedRemovals {
    fn prepare(paths: impl IntoIterator<Item = PathBuf>) -> anyhow::Result<Self> {
        let operation_id = uuid::Uuid::new_v4().to_string();
        let mut entries = Vec::new();
        for original in paths {
            if !original.exists() {
                continue;
            }
            let parent = original
                .parent()
                .ok_or_else(|| anyhow::anyhow!("Cannot stage a path without a parent"))?
                .to_path_buf();
            entries.push(StagedRemovalEntry {
                original,
                staged: parent.join(format!(".launcherg-trash-{operation_id}-{}", entries.len())),
            });
        }
        Ok(Self {
            operation_id,
            entries,
            state: StagedRemovalState::Pending,
        })
    }

    fn operation_id(&self) -> Option<&str> {
        (!self.entries.is_empty()).then_some(self.operation_id.as_str())
    }

    fn entries_json(&self) -> anyhow::Result<String> {
        Ok(serde_json::to_string(&self.entries)?)
    }

    fn stage_all(&self) -> anyhow::Result<()> {
        for entry in &self.entries {
            fs::rename(&entry.original, &entry.staged)?;
        }
        Ok(())
    }

    fn restore(&mut self) -> anyhow::Result<()> {
        for entry in self.entries.iter().rev() {
            if entry.staged.exists() {
                if entry.original.exists() {
                    anyhow::bail!(
                        "Cannot restore {} because the original path already exists",
                        entry.original.display()
                    );
                }
                fs::rename(&entry.staged, &entry.original)?;
            }
        }
        self.state = StagedRemovalState::Finalized;
        Ok(())
    }

    fn mark_committed(&mut self) {
        self.state = StagedRemovalState::Committed;
    }

    fn discard(&mut self) -> anyhow::Result<()> {
        self.mark_committed();
        let mut failures = Vec::new();
        for entry in &self.entries {
            let result = if entry.staged.is_dir() {
                fs::remove_dir_all(&entry.staged)
            } else if entry.staged.exists() {
                fs::remove_file(&entry.staged)
            } else {
                Ok(())
            };
            if let Err(error) = result {
                failures.push(format!("{}: {}", entry.staged.display(), error));
            }
        }
        if failures.is_empty() {
            self.state = StagedRemovalState::Finalized;
            Ok(())
        } else {
            anyhow::bail!(
                "Failed to remove committed deletion staging paths: {}",
                failures.join("; ")
            )
        }
    }
}

impl Drop for StagedRemovals {
    fn drop(&mut self) {
        if self.state != StagedRemovalState::Pending {
            return;
        }
        for entry in self.entries.iter().rev() {
            if entry.staged.exists() && !entry.original.exists() {
                if let Err(error) = fs::rename(&entry.staged, &entry.original) {
                    eprintln!(
                        "Failed to restore deletion staging path {} to {}: {}",
                        entry.staged.display(),
                        entry.original.display(),
                        error
                    );
                }
            }
        }
    }
}

fn restore_staged_entries(entries: &[StagedRemovalEntry]) -> anyhow::Result<()> {
    let mut failures = Vec::new();
    for entry in entries.iter().rev() {
        if !entry.staged.exists() {
            continue;
        }
        if entry.original.exists() {
            failures.push(format!(
                "{} already exists while {} is still staged",
                entry.original.display(),
                entry.staged.display()
            ));
            continue;
        }
        if let Err(error) = fs::rename(&entry.staged, &entry.original) {
            failures.push(format!(
                "{} -> {}: {}",
                entry.staged.display(),
                entry.original.display(),
                error
            ));
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        anyhow::bail!(
            "Failed to restore staged deletion entries: {}",
            failures.join("; ")
        )
    }
}

fn discard_staged_entries(entries: &[StagedRemovalEntry]) -> anyhow::Result<()> {
    let mut failures = Vec::new();
    for entry in entries {
        let result = if entry.staged.is_dir() {
            fs::remove_dir_all(&entry.staged)
        } else if entry.staged.exists() {
            fs::remove_file(&entry.staged)
        } else {
            Ok(())
        };
        if let Err(error) = result {
            failures.push(format!("{}: {}", entry.staged.display(), error));
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        anyhow::bail!(
            "Failed to discard committed deletion entries: {}",
            failures.join("; ")
        )
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
enum DeletionTarget {
    Game(i32),
}

#[derive(Default)]
struct DeletionCoordinator {
    locks: Mutex<HashMap<DeletionTarget, Weak<Mutex<()>>>>,
}

impl DeletionCoordinator {
    async fn acquire(&self, target: DeletionTarget) -> OwnedMutexGuard<()> {
        let target_lock = {
            let mut locks = self.locks.lock().await;
            locks.retain(|_, candidate| candidate.strong_count() > 0);
            match locks.get(&target).and_then(Weak::upgrade) {
                Some(existing) => existing,
                None => {
                    let created = Arc::new(Mutex::new(()));
                    locks.insert(target, Arc::downgrade(&created));
                    created
                }
            }
        };
        target_lock.lock_owned().await
    }
}

const THUMBNAIL_SIZE_CONCURRENCY: usize = 4;
const SCREENSHOT_DELETE_CONCURRENCY: usize = 4;

async fn run_thumbnail_size_backfill<Query, QueryFuture, Backfill, BackfillFuture>(
    lock: &Mutex<()>,
    query_missing_ids: Query,
    backfill: Backfill,
) -> anyhow::Result<()>
where
    Query: FnOnce() -> QueryFuture,
    QueryFuture: Future<Output = anyhow::Result<Vec<Id<CollectionElement>>>>,
    Backfill: FnOnce(Vec<Id<CollectionElement>>) -> BackfillFuture,
    BackfillFuture: Future<Output = anyhow::Result<()>>,
{
    let _guard = lock.lock().await;
    let missing_ids = query_missing_ids().await?;
    backfill(missing_ids).await
}

async fn run_bounded_blocking_thumbnail_task<T, Operation>(
    slots: Arc<Semaphore>,
    operation: Operation,
) -> anyhow::Result<(OwnedSemaphorePermit, T)>
where
    T: Send + 'static,
    Operation: FnOnce() -> T + Send + 'static,
{
    let permit = slots
        .acquire_owned()
        .await
        .map_err(|_| anyhow::anyhow!("Thumbnail size worker is unavailable"))?;
    tokio::task::spawn_blocking(move || (permit, operation()))
        .await
        .map_err(|error| anyhow::anyhow!("Thumbnail size worker failed: {error}"))
}

pub(crate) async fn run_screenshot_delete_batch<Delete, DeleteFuture>(
    screenshot_ids: Vec<i32>,
    delete_screenshot: Delete,
) -> anyhow::Result<()>
where
    Delete: Fn(i32) -> DeleteFuture + Clone,
    DeleteFuture: Future<Output = anyhow::Result<()>>,
{
    use futures::StreamExt as _;

    let results = futures::stream::iter(screenshot_ids.into_iter().enumerate())
        .map(|(index, screenshot_id)| {
            let delete_screenshot = delete_screenshot.clone();
            async move { (index, delete_screenshot(screenshot_id).await) }
        })
        .buffer_unordered(SCREENSHOT_DELETE_CONCURRENCY)
        .collect::<Vec<_>>()
        .await;

    results
        .into_iter()
        .filter_map(|(index, result)| result.err().map(|error| (index, error)))
        .min_by_key(|(index, _)| *index)
        .map_or(Ok(()), |(_, error)| Err(error))
}

async fn run_with_screenshot_delete_slot<Operation, OperationFuture>(
    slots: Arc<Semaphore>,
    operation: Operation,
) -> anyhow::Result<()>
where
    Operation: FnOnce() -> OperationFuture,
    OperationFuture: Future<Output = anyhow::Result<()>>,
{
    let _permit = slots
        .acquire_owned()
        .await
        .map_err(|_| anyhow::anyhow!("Screenshot delete worker is unavailable"))?;
    operation().await
}

fn checked_thumbnail_dimensions(dimensions: image::ImageResult<(u32, u32)>) -> Option<(i32, i32)> {
    match dimensions {
        Ok((width, height)) => match (i32::try_from(width), i32::try_from(height)) {
            (Ok(width), Ok(height)) => Some((width, height)),
            _ => {
                eprintln!(
                    "[upsert_collection_element_thumbnail_size] invalid dimensions: {}x{}",
                    width, height
                );
                None
            }
        },
        Err(error) => {
            eprintln!("[upsert_collection_element_thumbnail_size] {}", error);
            None
        }
    }
}

pub struct CollectionUseCase<R: RepositoriesExt> {
    save_root_dir: String,
    repositories: Arc<R>,
    pause_manager: Arc<PauseManager>,
    screenshot_watcher: Arc<crate::usecase::screenshot_watcher::ScreenshotWatcher<R>>,
    deletion_coordinator: Arc<DeletionCoordinator>,
    thumbnail_size_backfill_lock: Mutex<()>,
    thumbnail_size_slots: Arc<Semaphore>,
    screenshot_delete_slots: Arc<Semaphore>,
}

impl<R: RepositoriesExt> CollectionUseCase<R> {
    pub fn new(
        save_root_dir: String,
        repositories: Arc<R>,
        pause_manager: Arc<PauseManager>,
        screenshot_watcher: Arc<crate::usecase::screenshot_watcher::ScreenshotWatcher<R>>,
    ) -> Self {
        Self {
            save_root_dir,
            repositories,
            pause_manager,
            screenshot_watcher,
            deletion_coordinator: Arc::new(DeletionCoordinator::default()),
            thumbnail_size_backfill_lock: Mutex::new(()),
            thumbnail_size_slots: Arc::new(Semaphore::new(THUMBNAIL_SIZE_CONCURRENCY)),
            screenshot_delete_slots: Arc::new(Semaphore::new(SCREENSHOT_DELETE_CONCURRENCY)),
        }
    }
}

impl<R: RepositoriesExt + Send + Sync + 'static> CollectionUseCase<R> {
    async fn register_staged_removals(&self, staged: &StagedRemovals) -> anyhow::Result<()> {
        if let Some(operation_id) = staged.operation_id() {
            self.repositories
                .collection_repository()
                .create_deletion_operation(operation_id, &staged.entries_json()?)
                .await?;
        }
        Ok(())
    }

    async fn remove_staged_removal_journal(&self, staged: &StagedRemovals) {
        if let Some(operation_id) = staged.operation_id() {
            if let Err(error) = self
                .repositories
                .collection_repository()
                .remove_deletion_operation(operation_id)
                .await
            {
                eprintln!(
                    "Failed to remove deletion operation journal {}: {}",
                    operation_id, error
                );
            }
        }
    }

    pub async fn recover_persistence_journals(&self) -> anyhow::Result<()> {
        if let Err(error) = super::game_tracker::recover_pending_play_time_updates(
            &self.save_root_dir,
            &self.repositories,
        )
        .await
        {
            eprintln!("Failed to recover pending play time updates: {}", error);
        }

        for operation in self
            .repositories
            .collection_repository()
            .get_deletion_operations()
            .await?
        {
            let entries: Vec<StagedRemovalEntry> =
                match serde_json::from_str(&operation.entries_json) {
                    Ok(entries) => entries,
                    Err(error) => {
                        eprintln!(
                            "Failed to parse deletion operation {}: {}",
                            operation.operation_id, error
                        );
                        continue;
                    }
                };
            if operation.state == "committed" {
                let repositories = self.repositories.clone();
                let operation_id = operation.operation_id;
                tauri::async_runtime::spawn(async move {
                    let recovery_result =
                        tokio::task::spawn_blocking(move || discard_staged_entries(&entries)).await;
                    match recovery_result {
                        Ok(Ok(())) => {
                            if let Err(error) = repositories
                                .collection_repository()
                                .remove_deletion_operation(&operation_id)
                                .await
                            {
                                eprintln!(
                                    "Failed to finish deletion operation recovery {}: {}",
                                    operation_id, error
                                );
                            }
                        }
                        Ok(Err(error)) => eprintln!(
                            "Failed to recover deletion operation {}: {}",
                            operation_id, error
                        ),
                        Err(error) => eprintln!(
                            "Deletion operation recovery task {} failed: {}",
                            operation_id, error
                        ),
                    }
                });
                continue;
            }
            let recovery_result = match operation.state.as_str() {
                "pending" => restore_staged_entries(&entries),
                state => Err(anyhow::anyhow!("Unknown deletion operation state {state}")),
            };
            match recovery_result {
                Ok(()) => {
                    self.repositories
                        .collection_repository()
                        .remove_deletion_operation(&operation.operation_id)
                        .await?;
                }
                Err(error) => eprintln!(
                    "Failed to recover deletion operation {}: {}",
                    operation.operation_id, error
                ),
            }
        }
        Ok(())
    }

    /// ゲームを起動し、プレイ時間を追跡する
    ///
    /// この関数は以下の処理を行います:
    /// 1. ゲームの起動
    /// 2. ゲームプロセスの検索
    /// 3. プレイ時間の記録
    /// 4. スクリーンショットの監視
    pub async fn play_game_and_track(
        &self,
        handle: Arc<AppHandle>,
        element_id: i32,
    ) -> anyhow::Result<()> {
        let element = self.get_element_by_element_id(&Id::new(element_id)).await?;

        self.update_element_last_play_at(&Id::new(element_id))
            .await?;

        let tracking_started_at = Instant::now();

        // ゲームを起動
        let launch_result = match launch_game(&element) {
            Ok(result) => result,
            Err(e) => {
                // パス関連のエラーの場合、未インストール状態にする
                if let Some(io_error) = e.downcast_ref::<std::io::Error>() {
                    if is_path_related_error(io_error) {
                        self.delete_collection_element_logical(&Id::new(element_id))
                            .await?;
                    }
                }
                return Err(e);
            }
        };

        let game_name = element.gamename.clone();
        let path_str = launch_result.path_str.clone();
        let spawned_pid = launch_result.spawned_pid;
        let repositories = self.repositories.clone();
        let pause_manager = self.pause_manager.clone();
        let screenshot_watcher = self.screenshot_watcher.clone();
        let (tracking_owner, owner_guard) = pause_manager.begin_tracking();
        if let Err(e) = hide_pause_overlay(&handle) {
            eprintln!("Failed to hide pause overlay for new tracking owner: {}", e);
        }
        drop(owner_guard);

        tauri::async_runtime::spawn(async move {
            let monitor = GameProcessMonitor::new(
                handle.clone(),
                repositories,
                pause_manager.clone(),
                screenshot_watcher,
                element_id,
                tracking_owner,
            );

            // ポーズショートカットを登録
            let registered_shortcut = monitor.register_pause_shortcut().await;

            // ランチャーがゲーム本体を起動するまで1秒待つ
            tokio::time::sleep(Duration::from_secs(1)).await;

            // ゲームプロセスを検索
            let config = ProcessSearchConfig::default();
            if let Some(pid) = monitor
                .find_game_process(&path_str, spawned_pid, &game_name, &config)
                .await
            {
                pause_manager.set_tracking_session_if_owner(
                    tracking_owner,
                    element_id,
                    pid.as_u32(),
                );
                // プロセスを監視
                monitor
                    .monitor_process(pid, registered_shortcut, tracking_started_at)
                    .await;
            } else if let Some(_owner_guard) =
                pause_manager.finish_tracking_if_owner(tracking_owner)
            {
                if let Err(e) = hide_pause_overlay(&handle) {
                    eprintln!("Failed to hide pause overlay after process search: {}", e);
                }
                if let Some(shortcut) = registered_shortcut {
                    let _ = handle.global_shortcut().unregister(shortcut);
                }
            }
        });

        Ok(())
    }

    pub async fn upsert_collection_element(
        &self,
        source: &NewCollectionElement,
    ) -> anyhow::Result<()> {
        self.repositories
            .collection_repository()
            .upsert_collection_element(source)
            .await?;
        Ok(())
    }
    pub async fn upsert_collection_element_thumbnail_size(
        &self,
        handle: &Arc<AppHandle>,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        let handle = handle.clone();
        let blocking_id = id.clone();
        let (permit, dimensions) =
            run_bounded_blocking_thumbnail_task(self.thumbnail_size_slots.clone(), move || {
                let thumbnail_path = get_thumbnail_path(&handle, &blocking_id);
                image::image_dimensions(thumbnail_path)
            })
            .await?;

        let update_result = match checked_thumbnail_dimensions(dimensions) {
            Some((width, height)) => {
                self.repositories
                    .collection_repository()
                    .upsert_collection_element_thumbnail_size(id, width, height)
                    .await
            }
            None => Ok(()),
        };
        drop(permit);
        update_result
    }
    pub async fn concurrency_upsert_collection_element_thumbnail_size(
        &self,
        handle: &Arc<AppHandle>,
        ids: Vec<Id<CollectionElement>>,
    ) -> anyhow::Result<()> {
        use futures::StreamExt as _;

        futures::stream::iter(ids.into_iter())
            .map(move |id| {
                let id = id.clone();
                let handle_cloned = handle.clone();
                async move {
                    self.upsert_collection_element_thumbnail_size(&handle_cloned, &id)
                        .await
                }
            })
            .buffered(THUMBNAIL_SIZE_CONCURRENCY)
            .for_each(|v| async move {
                if let Err(e) = v {
                    eprintln!(
                        "[concurency_upsert_collection_element_thumbnail_size] {}",
                        e
                    )
                }
            })
            .await;
        Ok(())
    }
    pub async fn upsert_collection_elements(
        &self,
        source: &[NewCollectionElement],
    ) -> anyhow::Result<()> {
        for v in source.iter() {
            self.repositories
                .collection_repository()
                .upsert_collection_element(v)
                .await?
        }
        Ok(())
    }

    pub async fn get_element_by_element_id(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<CollectionElement> {
        Ok(self
            .repositories
            .collection_repository()
            .get_element_by_element_id(id)
            .await?
            .ok_or(UseCaseError::CollectionElementIsNotFound)?)
    }

    pub async fn get_collection_element_registration(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<Option<NewCollectionElement>> {
        self.repositories
            .collection_repository()
            .get_collection_element_registration(id)
            .await
    }

    pub async fn rollback_failed_collection_element_upsert(
        &self,
        handle: &Arc<AppHandle>,
        id: &Id<CollectionElement>,
        previous: Option<&NewCollectionElement>,
        icon_existed: bool,
        thumbnail_existed: bool,
    ) -> anyhow::Result<()> {
        if let Some(previous) = previous {
            self.repositories
                .collection_repository()
                .upsert_collection_element(previous)
                .await?;
        } else if self
            .repositories
            .collection_repository()
            .get_collection_element_registration(id)
            .await?
            .is_some()
        {
            self.delete_collection_element_by_id(handle, id).await?;
            return Ok(());
        }

        if !icon_existed {
            let icon_path = get_icon_path(handle, id);
            if Path::new(&icon_path).exists() {
                fs::remove_file(icon_path)?;
            }
        }
        if !thumbnail_existed {
            let thumbnail_path = get_thumbnail_path(handle, id);
            if Path::new(&thumbnail_path).exists() {
                fs::remove_file(thumbnail_path)?;
            }
        }
        Ok(())
    }

    pub async fn update_collection_element_icon(
        &self,
        handle: &Arc<AppHandle>,
        id: &Id<CollectionElement>,
        path: String,
    ) -> anyhow::Result<()> {
        let save_icon_path = get_icon_path(handle, id);
        fs::copy(path, save_icon_path)?;
        Ok(())
    }

    pub async fn save_element_icon(
        &self,
        handle: &Arc<AppHandle>,
        element: &NewCollectionElement,
    ) -> anyhow::Result<()> {
        let id = &element.id;
        let icon_path;
        if let Some(lnk_path) = element.lnk_path.clone() {
            let metadatas = get_lnk_metadatas(vec![lnk_path.as_str()])?;
            let metadata = metadatas
                .get(lnk_path.as_str())
                .ok_or(anyhow::anyhow!("metadata cannot get"))?;
            if metadata.icon.to_lowercase().ends_with("ico") {
                icon_path = metadata.icon.clone();
            } else {
                icon_path = metadata.path.clone();
            }
        } else if let Some(exe_path) = element.exe_path.clone() {
            icon_path = exe_path;
        } else {
            eprintln!("lnk_path and exe_path are None");
            return Ok(());
        }
        save_icon_to_png(handle, &icon_path, id)?.await?
    }

    pub async fn save_element_thumbnail_from_candidates(
        &self,
        handle: &Arc<AppHandle>,
        id: &Id<CollectionElement>,
        src_urls: Vec<String>,
    ) -> anyhow::Result<()> {
        save_thumbnail_from_candidates(handle, id, src_urls).await?
    }

    pub async fn concurrency_save_thumbnails_from_candidates(
        &self,
        handle: &Arc<AppHandle>,
        args: Vec<(Id<CollectionElement>, Vec<String>)>,
    ) -> anyhow::Result<()> {
        use futures::StreamExt as _;

        futures::stream::iter(args.into_iter())
            .map(|(id, urls)| save_thumbnail_from_candidates(handle, &id, urls))
            .buffered(50)
            .map(|v| v?)
            .for_each(|v| async move {
                if let Err(e) = v { eprintln!(
                    "[concurrency_save_thumbnails_from_candidates] {}",
                    e
                ) }
            })
            .await;
        Ok(())
    }

    pub async fn delete_collection_element_by_id(
        &self,
        handle: &Arc<AppHandle>,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        let _deletion_guard = self
            .deletion_coordinator
            .acquire(DeletionTarget::Game(id.value))
            .await;
        let existed = self
            .repositories
            .collection_repository()
            .get_collection_element_registration(id)
            .await?;
        if existed.is_none() {
            return Err(UseCaseError::CollectionElementIsNotFound.into());
        }

        let icon_path = get_icon_path(handle, id);
        let thumbnail_path = get_thumbnail_path(handle, id);
        let play_history_path = crate::domain::file::get_play_history_path(handle, id);
        let root_dir = self.save_root_dir.clone();
        let game_screenshot_dir = std::path::Path::new(&root_dir)
            .join("game-memos")
            .join(id.value.to_string());
        let mut staged_files = StagedRemovals::prepare([
            PathBuf::from(icon_path),
            PathBuf::from(thumbnail_path),
            PathBuf::from(play_history_path),
            game_screenshot_dir,
        ])?;
        self.register_staged_removals(&staged_files).await?;
        if let Err(stage_error) = staged_files.stage_all() {
            let restore_result = staged_files.restore();
            if restore_result.is_ok() {
                self.remove_staged_removal_journal(&staged_files).await;
            }
            return match restore_result {
                Ok(()) => Err(stage_error),
                Err(restore_error) => Err(anyhow::anyhow!(
                    "{stage_error:#}; failed to restore partially staged files: {restore_error:#}"
                )),
            };
        }

        if let Err(database_error) = self
            .repositories
            .collection_repository()
            .delete_collection_element(id, staged_files.operation_id())
            .await
        {
            let restore_result = staged_files.restore();
            if restore_result.is_ok() {
                self.remove_staged_removal_journal(&staged_files).await;
            }
            return match restore_result {
                Ok(()) => Err(database_error),
                Err(restore_error) => Err(anyhow::anyhow!(
                    "{database_error:#}; failed to restore staged files: {restore_error:#}"
                )),
            };
        }

        staged_files.mark_committed();
        match staged_files.discard() {
            Ok(()) => self.remove_staged_removal_journal(&staged_files).await,
            Err(error) => eprintln!(
                "Committed game deletion left recoverable staged files: {}",
                error
            ),
        }
        Ok(())
    }

    pub async fn get_not_registered_detail_element_ids(
        &self,
    ) -> anyhow::Result<Vec<Id<CollectionElement>>> {
        self.repositories
            .collection_repository()
            .get_not_registered_detail_element_ids()
            .await
    }

    pub async fn create_element_details(
        &self,
        details: Vec<NewCollectionElementDetail>,
    ) -> anyhow::Result<()> {
        self.repositories
            .collection_repository()
            .create_element_details(details)
            .await
    }

    pub async fn update_element_last_play_at(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        self.repositories
            .collection_repository()
            .update_element_last_play_at_by_id(id, Local::now())
            .await?;
        Ok(())
    }
    pub async fn update_element_like_at(
        &self,
        id: &Id<CollectionElement>,
        is_like: bool,
    ) -> anyhow::Result<()> {
        self.repositories
            .collection_repository()
            .update_element_like_at_by_id(id, is_like.then_some(Local::now()))
            .await?;
        Ok(())
    }
    pub async fn update_element_play_status(
        // 追加
        &self,
        id: &Id<CollectionElement>,
        play_status: i32,
    ) -> anyhow::Result<()> {
        self.repositories
            .collection_repository()
            .update_element_play_status_by_id(id, play_status)
            .await?;
        Ok(())
    }

    pub async fn adjust_untracked_play_time_seconds(
        &self,
        handle: &Arc<AppHandle>,
        id: &Id<CollectionElement>,
        seconds: i32,
    ) -> anyhow::Result<i32> {
        if seconds == 0 {
            return Ok(0);
        }

        self.repositories
            .collection_repository()
            .get_collection_element_registration(id)
            .await?
            .ok_or(UseCaseError::CollectionElementIsNotFound)?;

        let now = Local::now();
        let daily_increments = if seconds > 0 {
            split_play_time_by_local_date(now, seconds)
        } else {
            Vec::new()
        };
        let applied_seconds = self
            .repositories
            .collection_repository()
            .apply_play_time_update(
                id,
                PlayTimeUpdate {
                    operation_id: None,
                    retain_operation_marker: false,
                    total_delta_seconds: seconds,
                    first_play_at_if_null: (seconds > 0).then_some(now),
                    last_play_at: (seconds > 0).then_some(now),
                    daily_increments,
                },
            )
            .await?;

        if applied_seconds == 0 {
            return Ok(0);
        }
        let _ = handle.emit("collection-element-updated", id.value);
        let _ = handle.emit("recent-games-changed", ());

        Ok(applied_seconds)
    }

    pub async fn get_all_elements(
        &self,
        handle: &Arc<AppHandle>,
    ) -> anyhow::Result<Vec<CollectionElement>> {
        run_thumbnail_size_backfill(
            &self.thumbnail_size_backfill_lock,
            || {
                self.repositories
                    .collection_repository()
                    .get_null_thumbnail_size_element_ids()
            },
            |null_size_ids| {
                self.concurrency_upsert_collection_element_thumbnail_size(handle, null_size_ids)
            },
        )
        .await?;

        self.repositories
            .collection_repository()
            .get_all_elements()
            .await
    }

    pub async fn get_collection_element_daily_play_times(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<Vec<DailyPlayTime>> {
        self.repositories
            .collection_repository()
            .get_daily_play_times(id)
            .await
    }

    pub async fn get_all_collection_element_daily_play_times(
        &self,
    ) -> anyhow::Result<Vec<DailyPlayTime>> {
        self.repositories
            .collection_repository()
            .get_all_daily_play_times()
            .await
    }

    pub async fn touch_element(&self, id: &Id<CollectionElement>) -> anyhow::Result<()> {
        self.repositories.collection_repository().touch(id).await
    }

    pub async fn get_app_setting(&self, key: String) -> anyhow::Result<Option<String>> {
        self.repositories
            .collection_repository()
            .get_app_setting(key)
            .await
    }

    pub async fn set_app_setting(&self, key: String, value: Option<String>) -> anyhow::Result<()> {
        self.repositories
            .collection_repository()
            .set_app_setting(key, value)
            .await
    }

    pub async fn get_game_screenshot_cache(
        &self,
        collection_element_id: i32,
    ) -> anyhow::Result<Option<GameScreenshotCache>> {
        self.repositories
            .collection_repository()
            .get_game_screenshot_cache(collection_element_id)
            .await
    }

    pub async fn upsert_game_screenshot_cache(
        &self,
        cache: GameScreenshotCache,
    ) -> anyhow::Result<()> {
        self.repositories
            .collection_repository()
            .upsert_game_screenshot_cache(cache)
            .await
    }

    pub async fn get_game_screenshots(
        &self,
        _handle: &Arc<AppHandle>,
        game_id: i32,
    ) -> anyhow::Result<Vec<Screenshot>> {
        let screenshots = self
            .repositories
            .screenshot_repository()
            .get_by_game_id(&Id::new(game_id))
            .await?;

        let root_dir = self.save_root_dir.clone();
        let game_dir = std::path::Path::new(&root_dir)
            .join("game-memos")
            .join(game_id.to_string());
        Ok(screenshots
            .into_iter()
            .map(|mut s| {
                let relative_filename = s.filename.clone();
                s.filename = game_dir
                    .join(&relative_filename)
                    .to_string_lossy()
                    .to_string();
                s.thumbnail_filename =
                    match ensure_screenshot_thumbnail(&root_dir, s.game_id, &relative_filename) {
                        Ok(path) => path,
                        Err(e) => {
                            eprintln!(
                                "[get_game_screenshots] ensure_screenshot_thumbnail failed: {}",
                                e
                            );
                            None
                        }
                    };
                s
            })
            .collect())
    }

    pub async fn get_all_screenshots(
        &self,
        _handle: &Arc<AppHandle>,
    ) -> anyhow::Result<Vec<Screenshot>> {
        let screenshots = self.repositories.screenshot_repository().get_all().await?;

        let root_dir = self.save_root_dir.clone();

        Ok(screenshots
            .into_iter()
            .map(|mut s| {
                let relative_filename = s.filename.clone();
                let game_dir = std::path::Path::new(&root_dir)
                    .join("game-memos")
                    .join(s.game_id.to_string());
                s.filename = game_dir
                    .join(&relative_filename)
                    .to_string_lossy()
                    .to_string();
                s.thumbnail_filename =
                    match ensure_screenshot_thumbnail(&root_dir, s.game_id, &relative_filename) {
                        Ok(path) => path,
                        Err(e) => {
                            eprintln!(
                                "[get_all_screenshots] ensure_screenshot_thumbnail failed: {}",
                                e
                            );
                            None
                        }
                    };
                s
            })
            .collect())
    }

    pub async fn import_screenshot(
        &self,
        handle: &Arc<AppHandle>,
        game_id: i32,
        file_path: String,
    ) -> anyhow::Result<()> {
        let path = std::path::Path::new(&file_path);
        if !path.exists() {
            return Err(anyhow::anyhow!("File not found"));
        }

        let filename = path
            .file_name()
            .ok_or(anyhow::anyhow!("Invalid filename"))?
            .to_string_lossy()
            .to_string();

        let dest_dir = std::path::Path::new(&self.save_root_dir)
            .join("game-memos")
            .join(game_id.to_string());

        if !dest_dir.exists() {
            std::fs::create_dir_all(&dest_dir)?;
        }

        let dest_path = dest_dir.join(&filename);
        std::fs::copy(path, &dest_path)?;

        self.register_screenshot_file(handle, game_id, dest_path.to_string_lossy().to_string())
            .await?;

        Ok(())
    }

    pub async fn register_screenshot_file(
        &self,
        handle: &Arc<AppHandle>,
        game_id: i32,
        file_path: String,
    ) -> anyhow::Result<String> {
        let path = std::path::Path::new(&file_path);
        if !path.exists() {
            return Err(anyhow::anyhow!("File not found"));
        }

        let filename = path
            .file_name()
            .ok_or(anyhow::anyhow!("Invalid filename"))?
            .to_string_lossy()
            .to_string();

        if let Err(e) = ensure_screenshot_thumbnail(&self.save_root_dir, game_id, &filename) {
            eprintln!(
                "[register_screenshot_file] ensure_screenshot_thumbnail failed: {}",
                e
            );
        }

        self.repositories
            .screenshot_repository()
            .insert(&Id::new(game_id), &filename)
            .await?;

        let _ = handle.emit("collection-element-updated", game_id);

        Ok(filename)
    }

    pub async fn delete_screenshot(
        &self,
        _handle: &Arc<AppHandle>,
        screenshot_id: i32,
    ) -> anyhow::Result<()> {
        run_with_screenshot_delete_slot(self.screenshot_delete_slots.clone(), || {
            self.delete_screenshot_inner(_handle, screenshot_id)
        })
        .await
    }

    async fn delete_screenshot_inner(
        &self,
        _handle: &Arc<AppHandle>,
        screenshot_id: i32,
    ) -> anyhow::Result<()> {
        // Get screenshot details
        let screenshot = self
            .repositories
            .screenshot_repository()
            .get_by_id(screenshot_id)
            .await?
            .ok_or(anyhow::anyhow!("Screenshot not found"))?;
        let _deletion_guard = self
            .deletion_coordinator
            .acquire(DeletionTarget::Game(screenshot.game_id))
            .await;
        let screenshot = self
            .repositories
            .screenshot_repository()
            .get_by_id(screenshot_id)
            .await?
            .ok_or(anyhow::anyhow!("Screenshot not found"))?;

        let screenshot_filename = screenshot.filename.clone();
        let file_path = std::path::Path::new(&self.save_root_dir)
            .join("game-memos")
            .join(screenshot.game_id.to_string())
            .join(&screenshot_filename);
        let game_id = screenshot.game_id;
        let thumbnail_path =
            get_screenshot_thumbnail_path(&self.save_root_dir, game_id, &screenshot_filename);

        let mut staged_files = StagedRemovals::prepare([file_path, thumbnail_path.to_path_buf()])?;
        self.register_staged_removals(&staged_files).await?;
        if let Err(stage_error) = staged_files.stage_all() {
            let restore_result = staged_files.restore();
            if restore_result.is_ok() {
                self.remove_staged_removal_journal(&staged_files).await;
            }
            return match restore_result {
                Ok(()) => Err(stage_error),
                Err(restore_error) => Err(anyhow::anyhow!(
                    "{stage_error:#}; failed to restore partially staged files: {restore_error:#}"
                )),
            };
        }

        if let Err(database_error) = self
            .repositories
            .screenshot_repository()
            .delete(screenshot_id, staged_files.operation_id())
            .await
        {
            let restore_result = staged_files.restore();
            if restore_result.is_ok() {
                self.remove_staged_removal_journal(&staged_files).await;
            }
            return match restore_result {
                Ok(()) => Err(database_error),
                Err(restore_error) => Err(anyhow::anyhow!(
                    "{database_error:#}; failed to restore staged files: {restore_error:#}"
                )),
            };
        }
        staged_files.mark_committed();
        match staged_files.discard() {
            Ok(()) => self.remove_staged_removal_journal(&staged_files).await,
            Err(error) => eprintln!(
                "Committed screenshot deletion left recoverable staged files: {}",
                error
            ),
        }

        // Emit notification
        let _ = _handle.emit("collection-element-updated", game_id);

        Ok(())
    }

    pub async fn delete_screenshots(
        &self,
        handle: &Arc<AppHandle>,
        screenshot_ids: Vec<i32>,
    ) -> anyhow::Result<()> {
        run_screenshot_delete_batch(screenshot_ids, |screenshot_id| {
            run_with_screenshot_delete_slot(self.screenshot_delete_slots.clone(), move || {
                self.delete_screenshot_inner(handle, screenshot_id)
            })
        })
        .await
    }

    pub async fn update_screenshots_order(
        &self,
        updates: Vec<(i32, i32)>, // Vec<(id, order_index)>
    ) -> anyhow::Result<()> {
        self.repositories
            .screenshot_repository()
            .update_orders(&updates)
            .await
    }

    pub async fn update_collection_element_path(
        &self,
        id: &Id<CollectionElement>,
        path: String,
    ) -> anyhow::Result<()> {
        let is_lnk = path.to_lowercase().ends_with(".lnk");
        let (exe_path, lnk_path) = if is_lnk {
            (None, Some(path))
        } else {
            (Some(path), None)
        };
        self.repositories
            .collection_repository()
            .update_collection_element_path(id, exe_path, lnk_path)
            .await
    }

    pub async fn delete_collection_element_logical(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        self.repositories
            .collection_repository()
            .update_collection_element_path(id, None, None)
            .await
    }
}

#[cfg(test)]
mod screenshot_delete_batch_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    async fn run_fake_delete(
        slots: Arc<Semaphore>,
        release: Arc<Semaphore>,
        active: Arc<AtomicUsize>,
        peak: Arc<AtomicUsize>,
        completed: Arc<AtomicUsize>,
    ) -> anyhow::Result<()> {
        run_with_screenshot_delete_slot(slots, || async move {
            let current = active.fetch_add(1, Ordering::SeqCst) + 1;
            peak.fetch_max(current, Ordering::SeqCst);
            let permit = release.acquire().await.unwrap();
            permit.forget();
            active.fetch_sub(1, Ordering::SeqCst);
            completed.fetch_add(1, Ordering::SeqCst);
            Ok(())
        })
        .await
    }

    async fn wait_for_count(counter: &AtomicUsize, expected: usize) {
        tokio::time::timeout(Duration::from_secs(2), async {
            while counter.load(Ordering::SeqCst) < expected {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn batch_settles_every_id_and_returns_the_first_input_error() {
        let release_first_error = Arc::new(Semaphore::new(0));
        let started = Arc::new(Mutex::new(Vec::new()));
        let task = tokio::spawn({
            let release_first_error = release_first_error.clone();
            let started = started.clone();
            async move {
                run_screenshot_delete_batch((0..7).collect(), move |id| {
                    let release_first_error = release_first_error.clone();
                    let started = started.clone();
                    async move {
                        started.lock().await.push(id);
                        if id == 1 {
                            let permit = release_first_error.acquire().await.unwrap();
                            permit.forget();
                            return Err(anyhow::anyhow!("first input error"));
                        }
                        if id == 3 {
                            return Err(anyhow::anyhow!("earlier completion error"));
                        }
                        Ok(())
                    }
                })
                .await
            }
        });

        tokio::time::timeout(Duration::from_secs(2), async {
            while started.lock().await.len() < 7 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        release_first_error.add_permits(1);

        let error = task.await.unwrap().unwrap_err();
        let mut started_ids = started.lock().await.clone();
        started_ids.sort_unstable();
        assert_eq!(started_ids, (0..7).collect::<Vec<_>>());
        assert_eq!(error.to_string(), "first input error");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn overlapping_batches_and_single_delete_share_four_slots() {
        let slots = Arc::new(Semaphore::new(SCREENSHOT_DELETE_CONCURRENCY));
        let release = Arc::new(Semaphore::new(0));
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let completed = Arc::new(AtomicUsize::new(0));

        let task = tokio::spawn({
            let first_slots = slots.clone();
            let first_release = release.clone();
            let first_active = active.clone();
            let first_peak = peak.clone();
            let first_completed = completed.clone();
            let second_slots = slots.clone();
            let second_release = release.clone();
            let second_active = active.clone();
            let second_peak = peak.clone();
            let second_completed = completed.clone();
            let single_slots = slots.clone();
            let single_release = release.clone();
            let single_active = active.clone();
            let single_peak = peak.clone();
            let single_completed = completed.clone();
            async move {
                tokio::join!(
                    run_screenshot_delete_batch((0..6).collect(), move |_| {
                        run_fake_delete(
                            first_slots.clone(),
                            first_release.clone(),
                            first_active.clone(),
                            first_peak.clone(),
                            first_completed.clone(),
                        )
                    }),
                    run_screenshot_delete_batch((100..106).collect(), move |_| {
                        run_fake_delete(
                            second_slots.clone(),
                            second_release.clone(),
                            second_active.clone(),
                            second_peak.clone(),
                            second_completed.clone(),
                        )
                    }),
                    run_fake_delete(
                        single_slots,
                        single_release,
                        single_active,
                        single_peak,
                        single_completed,
                    ),
                )
            }
        });

        wait_for_count(&peak, SCREENSHOT_DELETE_CONCURRENCY).await;
        assert_eq!(slots.available_permits(), 0);
        release.add_permits(13);

        let (first, second, single) = task.await.unwrap();
        first.unwrap();
        second.unwrap();
        single.unwrap();
        assert_eq!(completed.load(Ordering::SeqCst), 13);
        assert_eq!(peak.load(Ordering::SeqCst), SCREENSHOT_DELETE_CONCURRENCY);
        assert_eq!(slots.available_permits(), SCREENSHOT_DELETE_CONCURRENCY);
    }
}

#[cfg(test)]
mod thumbnail_size_backfill_tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Condvar, Mutex as StdMutex,
    };
    use tokio::sync::Notify;

    struct BlockingGate {
        is_open: StdMutex<bool>,
        changed: Condvar,
    }

    impl BlockingGate {
        fn closed() -> Self {
            Self {
                is_open: StdMutex::new(false),
                changed: Condvar::new(),
            }
        }

        fn wait(&self) {
            let mut is_open = self.is_open.lock().unwrap();
            while !*is_open {
                is_open = self.changed.wait(is_open).unwrap();
            }
        }

        fn open(&self) {
            *self.is_open.lock().unwrap() = true;
            self.changed.notify_all();
        }
    }

    async fn wait_for_count(counter: &AtomicUsize, expected: usize) {
        tokio::time::timeout(Duration::from_secs(2), async {
            while counter.load(Ordering::SeqCst) < expected {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_backfills_serialize_and_requery_after_the_leader() {
        let lock = Arc::new(Mutex::new(()));
        let missing_ids = Arc::new(Mutex::new(vec![Id::new(1)]));
        let query_count = Arc::new(AtomicUsize::new(0));
        let dimension_read_count = Arc::new(AtomicUsize::new(0));
        let leader_entered = Arc::new(Notify::new());
        let release_leader = Arc::new(Notify::new());

        let spawn_backfill = || {
            let lock = lock.clone();
            let missing_ids_for_query = missing_ids.clone();
            let missing_ids_for_backfill = missing_ids.clone();
            let query_count = query_count.clone();
            let dimension_read_count = dimension_read_count.clone();
            let leader_entered = leader_entered.clone();
            let release_leader = release_leader.clone();
            tokio::spawn(async move {
                run_thumbnail_size_backfill(
                    &lock,
                    || async move {
                        query_count.fetch_add(1, Ordering::SeqCst);
                        Ok(missing_ids_for_query.lock().await.clone())
                    },
                    |ids| async move {
                        if !ids.is_empty() {
                            dimension_read_count.fetch_add(ids.len(), Ordering::SeqCst);
                            leader_entered.notify_one();
                            release_leader.notified().await;
                            missing_ids_for_backfill.lock().await.clear();
                        }
                        Ok(())
                    },
                )
                .await
            })
        };

        let leader = spawn_backfill();
        leader_entered.notified().await;
        let follower = spawn_backfill();
        tokio::task::yield_now().await;

        assert!(!leader.is_finished());
        assert!(!follower.is_finished());
        assert_eq!(query_count.load(Ordering::SeqCst), 1);

        release_leader.notify_one();
        leader.await.unwrap().unwrap();
        follower.await.unwrap().unwrap();

        assert_eq!(query_count.load(Ordering::SeqCst), 2);
        assert_eq!(dimension_read_count.load(Ordering::SeqCst), 1);
        assert!(missing_ids.lock().await.is_empty());
    }

    #[tokio::test]
    async fn later_null_ids_are_detected_instead_of_caching_completion() {
        let lock = Mutex::new(());
        let missing_ids = Arc::new(Mutex::new(vec![Id::new(1)]));
        let processed_ids = Arc::new(Mutex::new(Vec::new()));

        for next_id in [None, Some(Id::new(2))] {
            if let Some(next_id) = next_id {
                missing_ids.lock().await.push(next_id);
            }
            let missing_ids_for_query = missing_ids.clone();
            let missing_ids_for_backfill = missing_ids.clone();
            let processed_ids = processed_ids.clone();
            run_thumbnail_size_backfill(
                &lock,
                || async move { Ok(missing_ids_for_query.lock().await.clone()) },
                |ids| async move {
                    processed_ids
                        .lock()
                        .await
                        .extend(ids.iter().map(|id| id.value));
                    missing_ids_for_backfill.lock().await.clear();
                    Ok(())
                },
            )
            .await
            .unwrap();
        }

        assert_eq!(*processed_ids.lock().await, vec![1, 2]);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn blocking_thumbnail_tasks_never_exceed_the_global_limit() {
        let slots = Arc::new(Semaphore::new(THUMBNAIL_SIZE_CONCURRENCY));
        let gate = Arc::new(BlockingGate::closed());
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let mut tasks = Vec::new();

        for _ in 0..12 {
            let slots = slots.clone();
            let gate = gate.clone();
            let active = active.clone();
            let peak = peak.clone();
            tasks.push(tokio::spawn(async move {
                let (permit, ()) = run_bounded_blocking_thumbnail_task(slots, move || {
                    let current = active.fetch_add(1, Ordering::SeqCst) + 1;
                    peak.fetch_max(current, Ordering::SeqCst);
                    gate.wait();
                    active.fetch_sub(1, Ordering::SeqCst);
                })
                .await
                .unwrap();
                tokio::task::yield_now().await;
                drop(permit);
            }));
        }

        wait_for_count(&peak, THUMBNAIL_SIZE_CONCURRENCY).await;
        assert_eq!(slots.available_permits(), 0);
        gate.open();

        for task in tasks {
            task.await.unwrap();
        }

        assert_eq!(peak.load(Ordering::SeqCst), THUMBNAIL_SIZE_CONCURRENCY);
        assert_eq!(slots.available_permits(), THUMBNAIL_SIZE_CONCURRENCY);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn cancelling_a_waiter_does_not_release_a_running_blocking_slot() {
        let slots = Arc::new(Semaphore::new(1));
        let gate = Arc::new(BlockingGate::closed());
        let active = Arc::new(AtomicUsize::new(0));
        let first = {
            let slots = slots.clone();
            let gate = gate.clone();
            let active = active.clone();
            tokio::spawn(async move {
                run_bounded_blocking_thumbnail_task(slots, move || {
                    active.fetch_add(1, Ordering::SeqCst);
                    gate.wait();
                    active.fetch_sub(1, Ordering::SeqCst);
                })
                .await
            })
        };

        wait_for_count(&active, 1).await;
        first.abort();
        assert!(first.await.unwrap_err().is_cancelled());
        assert_eq!(slots.available_permits(), 0);

        let second_started = Arc::new(AtomicBool::new(false));
        let second_started_notification = Arc::new(Notify::new());
        let second = {
            let slots = slots.clone();
            let second_started = second_started.clone();
            let second_started_notification = second_started_notification.clone();
            tokio::spawn(async move {
                run_bounded_blocking_thumbnail_task(slots, move || {
                    second_started.store(true, Ordering::SeqCst);
                    second_started_notification.notify_one();
                })
                .await
            })
        };

        assert!(tokio::time::timeout(
            Duration::from_millis(50),
            second_started_notification.notified()
        )
        .await
        .is_err());
        assert!(!second_started.load(Ordering::SeqCst));

        gate.open();
        let (permit, ()) = tokio::time::timeout(Duration::from_secs(2), second)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        drop(permit);
        assert!(second_started.load(Ordering::SeqCst));
        assert_eq!(slots.available_permits(), 1);
    }

    #[test]
    fn missing_corrupt_and_unrepresentable_images_remain_non_fatal() {
        let root = std::env::temp_dir().join(format!(
            "launcherg-thumbnail-dimensions-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&root).unwrap();
        let missing = root.join("missing.png");
        let corrupt = root.join("corrupt.png");
        fs::write(&corrupt, b"not an image").unwrap();

        assert!(checked_thumbnail_dimensions(image::image_dimensions(missing)).is_none());
        assert!(checked_thumbnail_dimensions(image::image_dimensions(corrupt)).is_none());
        assert!(checked_thumbnail_dimensions(Ok((i32::MAX as u32 + 1, 1))).is_none());

        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod staged_removal_tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("launcherg-{name}-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn staged_files_and_directories_are_restored_after_a_failed_operation() {
        let root = TempDir::new("deletion-rollback");
        let file_path = root.0.join("icon.png");
        let directory_path = root.0.join("screenshots");
        fs::write(&file_path, b"original icon").unwrap();
        fs::create_dir_all(&directory_path).unwrap();
        fs::write(directory_path.join("one.png"), b"original screenshot").unwrap();

        {
            let staged =
                StagedRemovals::prepare([file_path.clone(), directory_path.clone()]).unwrap();
            staged.stage_all().unwrap();
            assert!(!file_path.exists());
            assert!(!directory_path.exists());
        }

        assert_eq!(fs::read(&file_path).unwrap(), b"original icon");
        assert_eq!(
            fs::read(directory_path.join("one.png")).unwrap(),
            b"original screenshot"
        );
        assert_eq!(fs::read_dir(&root.0).unwrap().count(), 2);
    }

    #[test]
    fn committed_staged_deletion_removes_only_staged_targets() {
        let root = TempDir::new("deletion-commit");
        let target = root.0.join("target.png");
        let survivor = root.0.join("survivor.png");
        fs::write(&target, b"delete me").unwrap();
        fs::write(&survivor, b"keep me").unwrap();

        let mut staged = StagedRemovals::prepare([target.clone()]).unwrap();
        staged.stage_all().unwrap();
        staged.discard().unwrap();

        assert!(!target.exists());
        assert_eq!(fs::read(&survivor).unwrap(), b"keep me");
        assert_eq!(fs::read_dir(&root.0).unwrap().count(), 1);
    }

    #[test]
    fn startup_recovery_restores_pending_and_discards_committed_entries() {
        let root = TempDir::new("deletion-recovery");
        let pending_original = root.0.join("pending.png");
        let committed_original = root.0.join("committed.png");
        fs::write(&pending_original, b"restore me").unwrap();
        fs::write(&committed_original, b"delete me").unwrap();

        let pending = StagedRemovals::prepare([pending_original.clone()]).unwrap();
        pending.stage_all().unwrap();
        let pending_entries = pending.entries.clone();
        std::mem::forget(pending);

        let committed = StagedRemovals::prepare([committed_original.clone()]).unwrap();
        committed.stage_all().unwrap();
        let committed_entries = committed.entries.clone();
        std::mem::forget(committed);

        restore_staged_entries(&pending_entries).unwrap();
        discard_staged_entries(&committed_entries).unwrap();

        assert_eq!(fs::read(pending_original).unwrap(), b"restore me");
        assert!(!committed_original.exists());
        assert!(committed_entries.iter().all(|entry| !entry.staged.exists()));
    }

    #[tokio::test]
    async fn deletion_coordinator_serializes_operations_for_the_same_game() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let coordinator = Arc::new(DeletionCoordinator::default());
        let active = Arc::new(AtomicUsize::new(0));
        let max_active = Arc::new(AtomicUsize::new(0));
        let mut tasks = Vec::new();
        for _ in 0..8 {
            let coordinator = coordinator.clone();
            let active = active.clone();
            let max_active = max_active.clone();
            tasks.push(tokio::spawn(async move {
                let _guard = coordinator.acquire(DeletionTarget::Game(1)).await;
                let current = active.fetch_add(1, Ordering::SeqCst) + 1;
                max_active.fetch_max(current, Ordering::SeqCst);
                tokio::task::yield_now().await;
                active.fetch_sub(1, Ordering::SeqCst);
            }));
        }
        for task in tasks {
            task.await.unwrap();
        }

        assert_eq!(max_active.load(Ordering::SeqCst), 1);
    }
}

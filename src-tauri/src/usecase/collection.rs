use std::{
    collections::HashMap,
    fs,
    future::Future,
    io,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex as StdMutex, Weak,
    },
};

use chrono::Local;
use serde::{Deserialize, Serialize};
use sysinfo::PidExt;
use tauri::{AppHandle, Emitter};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

use tokio::sync::{
    Mutex, Notify, OwnedMutexGuard, OwnedSemaphorePermit, Semaphore,
};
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
            ReplacementOperation, ReplacementPreviousState,
        },
        repository::screenshot::{Screenshot, ScreenshotRepository},
        Id,
    },
    infrastructure::util::atomic_move_replace,
};

const REPLACEMENT_BACKUP_PREFIX: &str = ".launcherg-replacement";
const DELETION_BACKUP_PREFIX: &str = ".launcherg-trash";
const RECOVERY_BATCH_LIMIT: usize = 64;
const RECOVERY_STARTUP_DELAYS: [Duration; 3] = [
    Duration::ZERO,
    Duration::from_millis(100),
    Duration::from_millis(250),
];

struct RecoveryGate {
    ready: AtomicBool,
    worker_started: AtomicBool,
    requested_generation: AtomicU64,
    completed_generation: AtomicU64,
    required_generation: AtomicU64,
    last_outcome: StdMutex<Option<(u64, RecoveryCycleOutcome)>>,
    wake_worker: Notify,
    cycle_completed: Notify,
}

impl Default for RecoveryGate {
    fn default() -> Self {
        Self {
            ready: AtomicBool::new(false),
            worker_started: AtomicBool::new(false),
            requested_generation: AtomicU64::new(0),
            completed_generation: AtomicU64::new(0),
            required_generation: AtomicU64::new(0),
            last_outcome: StdMutex::new(None),
            wake_worker: Notify::new(),
            cycle_completed: Notify::new(),
        }
    }
}

#[derive(Clone, Debug)]
enum RecoveryCycleOutcome {
    Success { retry_needed: bool },
    Failure(String),
}

fn claim_recovery_worker(gate: &RecoveryGate) -> bool {
    gate.worker_started
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_ok()
}

fn request_recovery_cycle(gate: &RecoveryGate) -> u64 {
    let generation = gate.requested_generation.fetch_add(1, Ordering::AcqRel) + 1;
    gate.wake_worker.notify_one();
    generation
}

fn mark_recovery_gate_required(gate: &RecoveryGate) {
    let generation = request_recovery_cycle(gate);
    gate.required_generation
        .fetch_max(generation, Ordering::AcqRel);
    gate.ready.store(false, Ordering::Release);
}

async fn wait_for_recovery_generation(
    gate: &RecoveryGate,
    generation: u64,
) -> RecoveryCycleOutcome {
    loop {
        let notified = gate.cycle_completed.notified();
        if gate.completed_generation.load(Ordering::Acquire) >= generation {
            let outcome = gate
                .last_outcome
                .lock()
                .expect("recovery outcome mutex poisoned")
                .clone();
            if let Some((completed_generation, outcome)) = outcome {
                if completed_generation >= generation {
                    return outcome;
                }
            }
        }
        notified.await;
    }
}

async fn run_recovery_worker<F, Fut>(gate: Arc<RecoveryGate>, mut recover: F)
where
    F: FnMut() -> Fut,
    Fut: Future<Output = anyhow::Result<bool>>,
{
    let mut retry_delay = Duration::from_secs(1);
    loop {
        while gate.requested_generation.load(Ordering::Acquire)
            <= gate.completed_generation.load(Ordering::Acquire)
        {
            let notified = gate.wake_worker.notified();
            if gate.requested_generation.load(Ordering::Acquire)
                > gate.completed_generation.load(Ordering::Acquire)
            {
                break;
            }
            notified.await;
        }

        let generation = gate.requested_generation.load(Ordering::Acquire);
        let outcome = match recover().await {
            Ok(retry_needed) => RecoveryCycleOutcome::Success { retry_needed },
            Err(error) => RecoveryCycleOutcome::Failure(format!("{error:#}")),
        };
        *gate
            .last_outcome
            .lock()
            .expect("recovery outcome mutex poisoned") = Some((generation, outcome.clone()));
        gate.completed_generation
            .store(generation, Ordering::Release);
        match &outcome {
            RecoveryCycleOutcome::Success { .. } => {
                gate.ready.store(true, Ordering::Release);
                // A critical failure can request a newer generation while this cycle is
                // finishing. Recheck after publishing ready so the older success can never
                // reopen mutations over that newer failure.
                if gate.required_generation.load(Ordering::Acquire) > generation {
                    gate.ready.store(false, Ordering::Release);
                }
            }
            RecoveryCycleOutcome::Failure(_) => {
                gate.ready.store(false, Ordering::Release);
            }
        }
        gate.cycle_completed.notify_waiters();

        let retry_needed = !matches!(
            outcome,
            RecoveryCycleOutcome::Success {
                retry_needed: false
            }
        );
        if let RecoveryCycleOutcome::Failure(error) = &outcome {
            eprintln!("Persistence recovery worker will retry: {error}");
        }
        if !retry_needed {
            retry_delay = Duration::from_secs(1);
            continue;
        }

        let notified = gate.wake_worker.notified();
        if gate.requested_generation.load(Ordering::Acquire)
            <= gate.completed_generation.load(Ordering::Acquire)
        {
            tokio::select! {
                _ = tokio::time::sleep(retry_delay) => {
                    request_recovery_cycle(&gate);
                }
                _ = notified => {}
            }
        }
        retry_delay = (retry_delay * 2).min(Duration::from_secs(60));
    }
}

fn ensure_recovery_gate_ready(gate: &RecoveryGate) -> anyhow::Result<()> {
    if gate.ready.load(Ordering::Acquire) {
        Ok(())
    } else {
        anyhow::bail!(
            "Persistence recovery is still in progress; mutating operations are temporarily unavailable"
        )
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct StagedRemovalEntry {
    original: PathBuf,
    staged: PathBuf,
}

fn validate_recovery_path(
    operation_id: &str,
    index: usize,
    original: &Path,
    staged: &Path,
    prefix: &str,
) -> anyhow::Result<()> {
    let original_parent = original
        .parent()
        .ok_or_else(|| anyhow::anyhow!("Recovery original path has no parent"))?;
    let staged_parent = staged
        .parent()
        .ok_or_else(|| anyhow::anyhow!("Recovery staging path has no parent"))?;
    if original_parent != staged_parent {
        anyhow::bail!("Recovery staging path must have the same parent as its original");
    }
    let expected_name = format!("{prefix}-{operation_id}-{index}");
    if staged.file_name() != Some(std::ffi::OsStr::new(&expected_name)) {
        anyhow::bail!("Recovery staging path has an invalid generated name");
    }
    Ok(())
}

fn validate_staged_removal_entries(
    operation_id: &str,
    entries: &[StagedRemovalEntry],
) -> anyhow::Result<()> {
    for (index, entry) in entries.iter().enumerate() {
        validate_recovery_path(
            operation_id,
            index,
            &entry.original,
            &entry.staged,
            DELETION_BACKUP_PREFIX,
        )?;
    }
    Ok(())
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
                staged: parent.join(format!(
                    "{DELETION_BACKUP_PREFIX}-{operation_id}-{}",
                    entries.len()
                )),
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

#[derive(Clone, Debug, Deserialize, Serialize)]
struct ReplacementBackupEntry {
    original: PathBuf,
    backup: PathBuf,
    existed: bool,
}

fn replacement_backup_entries(
    operation_id: &str,
    paths: impl IntoIterator<Item = PathBuf>,
) -> anyhow::Result<Vec<ReplacementBackupEntry>> {
    paths
        .into_iter()
        .enumerate()
        .map(|(index, original)| {
            let parent = original
                .parent()
                .ok_or_else(|| anyhow::anyhow!("Cannot back up a path without a parent"))?;
            Ok(ReplacementBackupEntry {
                existed: original.exists(),
                backup: parent.join(format!(
                    "{REPLACEMENT_BACKUP_PREFIX}-{operation_id}-{index}"
                )),
                original,
            })
        })
        .collect()
}

fn validate_replacement_backup_entries(
    operation_id: &str,
    entries: &[ReplacementBackupEntry],
) -> anyhow::Result<()> {
    for (index, entry) in entries.iter().enumerate() {
        validate_recovery_path(
            operation_id,
            index,
            &entry.original,
            &entry.backup,
            REPLACEMENT_BACKUP_PREFIX,
        )?;
    }
    Ok(())
}

fn stage_replacement_backups(entries: &[ReplacementBackupEntry]) -> anyhow::Result<()> {
    for entry in entries.iter().filter(|entry| entry.existed) {
        let backup_name = entry
            .backup
            .file_name()
            .ok_or_else(|| anyhow::anyhow!("Replacement backup has no filename"))?
            .to_string_lossy();
        let copy_staging = entry
            .backup
            .with_file_name(format!("{backup_name}.copy-{}.tmp", uuid::Uuid::new_v4()));
        let copy_result = (|| -> anyhow::Result<()> {
            let mut source = fs::File::open(&entry.original)?;
            let source_len = source.metadata()?.len();
            let mut staging = fs::File::create(&copy_staging)?;
            let copied = io::copy(&mut source, &mut staging)?;
            staging.sync_all()?;
            if copied != source_len || staging.metadata()?.len() != source_len {
                anyhow::bail!("Replacement backup copy length does not match its source");
            }
            atomic_move_replace(&copy_staging, &entry.backup)
        })();
        if let Err(error) = copy_result {
            let _ = fs::remove_file(&copy_staging);
            return Err(error);
        }
    }
    Ok(())
}

fn cleanup_replacement_copy_staging(entries: &[ReplacementBackupEntry]) -> anyhow::Result<()> {
    let mut remaining = 8usize;
    for entry in entries {
        if remaining == 0 {
            break;
        }
        let Some(parent) = entry.backup.parent() else {
            continue;
        };
        let Some(backup_name) = entry.backup.file_name() else {
            continue;
        };
        let prefix = format!("{}.copy-", backup_name.to_string_lossy());
        let directory = match fs::read_dir(parent) {
            Ok(directory) => directory,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        for path in directory
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                path.file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with(&prefix))
                    && path.extension().is_some_and(|extension| extension == "tmp")
            })
            .take(remaining)
        {
            fs::remove_file(path)?;
            remaining -= 1;
        }
    }
    Ok(())
}

fn rollback_replacement_files(entries: &[ReplacementBackupEntry]) -> anyhow::Result<()> {
    let mut failures = Vec::new();
    for entry in entries.iter().rev() {
        if entry.backup.exists() {
            if let Err(error) = atomic_move_replace(&entry.backup, &entry.original) {
                failures.push(format!(
                    "{} -> {}: {}",
                    entry.backup.display(),
                    entry.original.display(),
                    error
                ));
            }
        } else if !entry.existed && entry.original.exists() {
            let removal = if entry.original.is_dir() {
                fs::remove_dir_all(&entry.original)
            } else {
                fs::remove_file(&entry.original)
            };
            if let Err(error) = removal {
                failures.push(format!("{}: {}", entry.original.display(), error));
            }
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        anyhow::bail!(
            "Failed to roll back replacement image files: {}",
            failures.join("; ")
        )
    }
}

fn discard_replacement_backups(entries: &[ReplacementBackupEntry]) -> anyhow::Result<()> {
    let mut failures = Vec::new();
    for entry in entries {
        if !entry.backup.exists() {
            continue;
        }
        let removal = if entry.backup.is_dir() {
            fs::remove_dir_all(&entry.backup)
        } else {
            fs::remove_file(&entry.backup)
        };
        if let Err(error) = removal {
            failures.push(format!("{}: {}", entry.backup.display(), error));
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        anyhow::bail!(
            "Failed to discard replacement image backups: {}",
            failures.join("; ")
        )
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
    thumbnail_size_backfill_lock: Arc<Mutex<()>>,
    thumbnail_size_slots: Arc<Semaphore>,
    screenshot_delete_slots: Arc<Semaphore>,
    active_replacements: Arc<Mutex<HashMap<i32, String>>>,
    recovery_gate: Arc<RecoveryGate>,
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
            thumbnail_size_backfill_lock: Arc::new(Mutex::new(())),
            thumbnail_size_slots: Arc::new(Semaphore::new(THUMBNAIL_SIZE_CONCURRENCY)),
            screenshot_delete_slots: Arc::new(Semaphore::new(SCREENSHOT_DELETE_CONCURRENCY)),
            active_replacements: Arc::new(Mutex::new(HashMap::new())),
            recovery_gate: Arc::new(RecoveryGate::default()),
        }
    }
}

impl<R: RepositoriesExt> Clone for CollectionUseCase<R> {
    fn clone(&self) -> Self {
        Self {
            save_root_dir: self.save_root_dir.clone(),
            repositories: self.repositories.clone(),
            pause_manager: self.pause_manager.clone(),
            screenshot_watcher: self.screenshot_watcher.clone(),
            deletion_coordinator: self.deletion_coordinator.clone(),
            thumbnail_size_backfill_lock: self.thumbnail_size_backfill_lock.clone(),
            thumbnail_size_slots: self.thumbnail_size_slots.clone(),
            screenshot_delete_slots: self.screenshot_delete_slots.clone(),
            active_replacements: self.active_replacements.clone(),
            recovery_gate: self.recovery_gate.clone(),
        }
    }
}

impl<R: RepositoriesExt + Send + Sync + 'static> CollectionUseCase<R> {
    async fn reserve_replacement(
        &self,
        operation_id: &str,
        current_id: i32,
        target_id: i32,
    ) -> anyhow::Result<()> {
        let mut active = self.active_replacements.lock().await;
        for id in [current_id, target_id] {
            if let Some(existing) = active.get(&id) {
                anyhow::bail!(
                    "Collection element {id} is already being changed by replacement {existing}"
                );
            }
        }
        active.insert(current_id, operation_id.to_string());
        active.insert(target_id, operation_id.to_string());
        Ok(())
    }

    async fn release_replacement(&self, operation_id: &str) {
        self.active_replacements
            .lock()
            .await
            .retain(|_, active_operation_id| active_operation_id != operation_id);
    }

    async fn ensure_no_active_replacement(&self, game_id: i32) -> anyhow::Result<()> {
        if let Some(operation_id) = self.active_replacements.lock().await.get(&game_id) {
            anyhow::bail!(
                "Collection element {game_id} is being changed by replacement {operation_id}"
            );
        }
        Ok(())
    }

    fn replacement_previous_state(
        operation: &ReplacementOperation,
    ) -> anyhow::Result<Option<ReplacementPreviousState>> {
        operation
            .previous_registration_json
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(Into::into)
    }

    fn replacement_backup_state(
        operation: &ReplacementOperation,
    ) -> anyhow::Result<Vec<ReplacementBackupEntry>> {
        let entries: Vec<ReplacementBackupEntry> =
            serde_json::from_str(&operation.backup_entries_json)?;
        validate_replacement_backup_entries(&operation.operation_id, &entries)?;
        Ok(entries)
    }

    async fn finish_replacement_backup_cleanup(
        &self,
        operation: &ReplacementOperation,
    ) -> anyhow::Result<()> {
        let entries = Self::replacement_backup_state(operation)?;
        tokio::task::spawn_blocking(move || {
            cleanup_replacement_copy_staging(&entries)?;
            discard_replacement_backups(&entries)
        })
        .await??;
        self.repositories
            .collection_repository()
            .remove_replacement_operation(&operation.operation_id)
            .await
    }

    pub async fn prepare_collection_element_replacement(
        &self,
        handle: &Arc<AppHandle>,
        current_id: i32,
        new_element: &NewCollectionElement,
        thumbnail_urls: Vec<String>,
    ) -> anyhow::Result<String> {
        self.ensure_recovery_ready()?;
        let operation_id = uuid::Uuid::new_v4().to_string();
        self.reserve_replacement(&operation_id, current_id, new_element.id.value)
            .await?;

        let result = async {
            let previous = self
                .repositories
                .collection_repository()
                .get_replacement_previous_state(&new_element.id)
                .await?;
            let entries = replacement_backup_entries(
                &operation_id,
                [
                    PathBuf::from(get_icon_path(handle, &new_element.id)),
                    PathBuf::from(get_thumbnail_path(handle, &new_element.id)),
                ],
            )?;
            validate_replacement_backup_entries(&operation_id, &entries)?;
            let operation = ReplacementOperation {
                operation_id: operation_id.clone(),
                current_id,
                target_id: new_element.id.value,
                previous_registration_json: previous
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
                backup_entries_json: serde_json::to_string(&entries)?,
                state: "pending".to_string(),
            };
            self.repositories
                .collection_repository()
                .create_replacement_operation(&operation)
                .await?;

            let staged_entries = entries.clone();
            let stage_result =
                tokio::task::spawn_blocking(move || stage_replacement_backups(&staged_entries))
                    .await;
            if let Err(error) = stage_result
                .map_err(|error| anyhow::anyhow!("replacement backup task failed: {error}"))
                .and_then(|result| result)
            {
                let rollback_entries = entries.clone();
                let rollback_result = tokio::task::spawn_blocking(move || {
                    rollback_replacement_files(&rollback_entries)
                })
                .await;
                let remove_result = self
                    .repositories
                    .collection_repository()
                    .remove_replacement_operation(&operation_id)
                    .await;
                let mut recovery_errors = Vec::new();
                match rollback_result {
                    Ok(Ok(())) => {}
                    Ok(Err(rollback_error)) => {
                        recovery_errors.push(format!("file rollback failed: {rollback_error:#}"));
                    }
                    Err(task_error) => {
                        recovery_errors.push(format!("file rollback task failed: {task_error}"));
                    }
                }
                if let Err(remove_error) = remove_result {
                    recovery_errors.push(format!(
                        "replacement journal removal failed: {remove_error:#}"
                    ));
                }
                if !recovery_errors.is_empty() {
                    self.mark_recovery_required();
                    return Err(anyhow::anyhow!("{error:#}; {}", recovery_errors.join("; ")));
                }
                return Err(error);
            }

            let prepare_result = async {
                self.repositories
                    .collection_repository()
                    .upsert_collection_element(new_element)
                    .await?;
                self.save_element_icon(handle, new_element).await?;
                self.save_element_thumbnail_from_candidates(
                    handle,
                    &new_element.id,
                    thumbnail_urls,
                )
                .await?;
                self.upsert_collection_element_thumbnail_size(handle, &new_element.id)
                    .await
            }
            .await;

            if let Err(prepare_error) = prepare_result {
                let rollback_result = self
                    .rollback_collection_element_replacement(&operation_id)
                    .await;
                return match rollback_result {
                    Ok(_) => Err(prepare_error),
                    Err(rollback_error) => {
                        self.mark_recovery_required();
                        Err(anyhow::anyhow!(
                            "{prepare_error:#}; failed to roll back replacement preparation: \
                             {rollback_error:#}"
                        ))
                    }
                };
            }
            Ok(operation_id.clone())
        }
        .await;

        if result.is_err() {
            self.release_replacement(&operation_id).await;
        }
        result
    }

    pub async fn rollback_collection_element_replacement(
        &self,
        operation_id: &str,
    ) -> anyhow::Result<bool> {
        let operation_result = self
            .repositories
            .collection_repository()
            .get_replacement_operation(operation_id)
            .await;
        let Some(operation) = (match operation_result {
            Ok(operation) => operation,
            Err(error) => {
                self.mark_recovery_required();
                return Err(error);
            }
        }) else {
            self.release_replacement(operation_id).await;
            return Ok(false);
        };
        if operation.state == "committed" {
            if let Err(error) = self.finish_replacement_backup_cleanup(&operation).await {
                self.wake_recovery_worker();
                return Err(error);
            }
            self.release_replacement(operation_id).await;
            return Ok(false);
        }
        if operation.state != "pending" {
            self.mark_recovery_required();
            anyhow::bail!("Unknown replacement operation state {}", operation.state);
        }
        let previous = match Self::replacement_previous_state(&operation) {
            Ok(previous) => previous,
            Err(error) => {
                self.mark_recovery_required();
                return Err(error);
            }
        };
        let entries = match Self::replacement_backup_state(&operation) {
            Ok(entries) => entries,
            Err(error) => {
                self.mark_recovery_required();
                return Err(error);
            }
        };
        let file_rollback = tokio::task::spawn_blocking(move || {
            cleanup_replacement_copy_staging(&entries)?;
            rollback_replacement_files(&entries)
        })
        .await;
        match file_rollback {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
                self.mark_recovery_required();
                return Err(error);
            }
            Err(error) => {
                self.mark_recovery_required();
                return Err(anyhow::anyhow!("replacement rollback task failed: {error}"));
            }
        }
        let rolled_back = match self
            .repositories
            .collection_repository()
            .rollback_replacement_operation(
                operation_id,
                &Id::new(operation.target_id),
                previous.as_ref(),
            )
            .await
        {
            Ok(rolled_back) => rolled_back,
            Err(error) => {
                self.mark_recovery_required();
                return Err(error);
            }
        };
        self.release_replacement(operation_id).await;
        Ok(rolled_back)
    }

    pub async fn finalize_collection_element_replacement(
        &self,
        handle: &Arc<AppHandle>,
        operation_id: &str,
    ) -> anyhow::Result<bool> {
        self.ensure_recovery_ready()?;
        let operation = self
            .repositories
            .collection_repository()
            .get_replacement_operation(operation_id)
            .await?
            .ok_or_else(|| anyhow::anyhow!("Replacement operation was not found"))?;
        if operation.state == "committed" {
            self.finish_replacement_backup_cleanup(&operation).await?;
            self.release_replacement(operation_id).await;
            return Ok(false);
        }
        if operation.state != "pending" {
            anyhow::bail!("Unknown replacement operation state {}", operation.state);
        }

        let mut staged_files = if operation.current_id == operation.target_id {
            StagedRemovals::prepare(Vec::<PathBuf>::new())?
        } else {
            let current_id = Id::new(operation.current_id);
            StagedRemovals::prepare([
                PathBuf::from(get_icon_path(handle, &current_id)),
                PathBuf::from(get_thumbnail_path(handle, &current_id)),
                PathBuf::from(crate::domain::file::get_play_history_path(
                    handle,
                    &current_id,
                )),
                Path::new(&self.save_root_dir)
                    .join("game-memos")
                    .join(operation.current_id.to_string()),
            ])?
        };
        self.register_staged_removals(&staged_files).await?;
        if let Err(stage_error) = staged_files.stage_all() {
            let restore_result = staged_files.restore();
            if restore_result.is_ok() {
                self.remove_staged_removal_journal(&staged_files).await;
            }
            return match restore_result {
                Ok(()) => Err(stage_error),
                Err(restore_error) => {
                    self.mark_recovery_required();
                    Err(anyhow::anyhow!(
                        "{stage_error:#}; failed to restore partially staged replacement files: \
                         {restore_error:#}"
                    ))
                }
            };
        }

        // From this point the durable pending deletion journal owns recovery if this future is
        // cancelled while the database transaction is in flight.
        staged_files.mark_committed();
        let finalize_result = self
            .repositories
            .collection_repository()
            .finalize_replacement_operation(
                operation_id,
                &Id::new(operation.current_id),
                &Id::new(operation.target_id),
                staged_files.operation_id(),
            )
            .await;
        if let Err(database_error) = finalize_result {
            let restore_result = staged_files.restore();
            if restore_result.is_ok() {
                self.remove_staged_removal_journal(&staged_files).await;
            }
            return match restore_result {
                Ok(()) => Err(database_error),
                Err(restore_error) => {
                    self.mark_recovery_required();
                    Err(anyhow::anyhow!(
                        "{database_error:#}; failed to restore replacement deletion files: \
                         {restore_error:#}"
                    ))
                }
            };
        }

        match staged_files.discard() {
            Ok(()) => self.remove_staged_removal_journal(&staged_files).await,
            Err(error) => {
                eprintln!(
                    "Committed replacement left recoverable old-game files: {}",
                    error
                );
                self.wake_recovery_worker();
            }
        }
        if let Err(error) = self.finish_replacement_backup_cleanup(&operation).await {
            eprintln!(
                "Committed replacement left recoverable target backups {}: {}",
                operation_id, error
            );
            self.wake_recovery_worker();
        }
        self.release_replacement(operation_id).await;
        Ok(true)
    }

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
                self.wake_recovery_worker();
            }
        }
    }

    async fn recover_persistence_journals_once(&self) -> anyhow::Result<bool> {
        let mut critical_failures = Vec::new();
        let mut retry_needed = false;
        if let Err(error) = super::game_tracker::recover_pending_play_time_updates(
            &self.save_root_dir,
            &self.repositories,
        )
        .await
        {
            critical_failures.push(format!("pending play time: {error:#}"));
        }
        match super::game_tracker::has_pending_play_time_updates(&self.save_root_dir).await {
            Ok(true) => critical_failures
                .push("one or more pending play time journals could not be recovered".to_string()),
            Ok(false) => {}
            Err(error) => critical_failures.push(format!(
                "failed to inspect pending play time journals: {error:#}"
            )),
        }

        let deletion_operations = self
            .repositories
            .collection_repository()
            .get_deletion_operations()
            .await?;
        retry_needed |= deletion_operations.len() >= RECOVERY_BATCH_LIMIT;
        for operation in deletion_operations {
            let entries: Vec<StagedRemovalEntry> =
                match serde_json::from_str(&operation.entries_json) {
                    Ok(entries) => entries,
                    Err(error) => {
                        critical_failures.push(format!(
                            "deletion {} has corrupt JSON: {error}",
                            operation.operation_id
                        ));
                        continue;
                    }
                };
            if let Err(error) = validate_staged_removal_entries(&operation.operation_id, &entries) {
                critical_failures.push(format!(
                    "deletion {} has invalid paths: {error}",
                    operation.operation_id
                ));
                continue;
            }
            match operation.state.as_str() {
                "pending" => {
                    let recovery =
                        tokio::task::spawn_blocking(move || restore_staged_entries(&entries)).await;
                    match recovery {
                        Ok(Ok(())) => {
                            if let Err(error) = self
                                .repositories
                                .collection_repository()
                                .remove_deletion_operation(&operation.operation_id)
                                .await
                            {
                                critical_failures.push(format!(
                                    "failed to remove restored deletion {}: {error:#}",
                                    operation.operation_id
                                ));
                            }
                        }
                        Ok(Err(error)) => critical_failures.push(format!(
                            "failed to restore pending deletion {}: {error:#}",
                            operation.operation_id
                        )),
                        Err(error) => critical_failures.push(format!(
                            "pending deletion recovery task {} failed: {error}",
                            operation.operation_id
                        )),
                    }
                }
                "committed" => {
                    let recovery =
                        tokio::task::spawn_blocking(move || discard_staged_entries(&entries)).await;
                    match recovery {
                        Ok(Ok(())) => {
                            if let Err(error) = self
                                .repositories
                                .collection_repository()
                                .remove_deletion_operation(&operation.operation_id)
                                .await
                            {
                                retry_needed = true;
                                eprintln!(
                                    "Failed to remove committed deletion journal {}: {}",
                                    operation.operation_id, error
                                );
                            }
                        }
                        Ok(Err(error)) => {
                            retry_needed = true;
                            eprintln!(
                                "Committed deletion cleanup {} will retry: {}",
                                operation.operation_id, error
                            );
                        }
                        Err(error) => {
                            retry_needed = true;
                            eprintln!(
                                "Committed deletion cleanup task {} failed: {}",
                                operation.operation_id, error
                            );
                        }
                    }
                }
                state => critical_failures.push(format!(
                    "deletion {} has unknown state {state}",
                    operation.operation_id
                )),
            }
        }

        let replacement_operations = self
            .repositories
            .collection_repository()
            .get_replacement_operations()
            .await?;
        retry_needed |= replacement_operations.len() >= RECOVERY_BATCH_LIMIT;
        for operation in replacement_operations {
            let result = match operation.state.as_str() {
                "pending" => self
                    .rollback_collection_element_replacement(&operation.operation_id)
                    .await
                    .map(|_| ()),
                "committed" => self.finish_replacement_backup_cleanup(&operation).await,
                state => Err(anyhow::anyhow!(
                    "Unknown replacement operation state {state}"
                )),
            };
            if let Err(error) = result {
                if operation.state == "committed" {
                    retry_needed = true;
                    eprintln!(
                        "Committed replacement cleanup {} will retry: {}",
                        operation.operation_id, error
                    );
                } else {
                    critical_failures.push(format!(
                        "failed to recover replacement {}: {error:#}",
                        operation.operation_id
                    ));
                }
            }
        }

        if critical_failures.is_empty() {
            Ok(retry_needed)
        } else {
            anyhow::bail!(
                "Persistence recovery is incomplete: {}",
                critical_failures.join("; ")
            )
        }
    }

    pub async fn initialize_persistence_recovery(&self) {
        self.ensure_recovery_worker_started();
        let mut last_error = None;
        for delay in RECOVERY_STARTUP_DELAYS {
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            let generation = request_recovery_cycle(&self.recovery_gate);
            match tokio::time::timeout(
                Duration::from_secs(3),
                wait_for_recovery_generation(&self.recovery_gate, generation),
            )
            .await
            {
                Ok(RecoveryCycleOutcome::Success { .. }) => return,
                Ok(RecoveryCycleOutcome::Failure(error)) => {
                    eprintln!("Persistence recovery attempt failed: {error}");
                    last_error = Some(error);
                }
                Err(_) => {
                    let error = "persistence recovery attempt timed out".to_string();
                    eprintln!("Persistence recovery attempt failed: {error}");
                    last_error = Some(error);
                }
            }
        }
        if let Some(error) = last_error {
            eprintln!("Persistence mutations remain isolated until recovery succeeds: {error}");
        }
    }

    fn ensure_recovery_worker_started(&self) {
        if !claim_recovery_worker(&self.recovery_gate) {
            return;
        }
        let this = self.clone();
        let gate = Arc::clone(&self.recovery_gate);
        tauri::async_runtime::spawn(async move {
            let worker = this.clone();
            run_recovery_worker(gate, move || {
                let cycle = worker.clone();
                async move {
                    tauri::async_runtime::spawn(async move {
                        cycle.recover_persistence_journals_once().await
                    })
                    .await
                    .map_err(|error| anyhow::anyhow!("persistence recovery task failed: {error}"))?
                }
            })
            .await;
        });
    }

    fn wake_recovery_worker(&self) {
        self.ensure_recovery_worker_started();
        request_recovery_cycle(&self.recovery_gate);
    }

    fn mark_recovery_required(&self) {
        mark_recovery_gate_required(&self.recovery_gate);
        self.ensure_recovery_worker_started();
    }

    fn ensure_recovery_ready(&self) -> anyhow::Result<()> {
        ensure_recovery_gate_ready(&self.recovery_gate)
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
        self.ensure_recovery_ready()?;
        self.ensure_no_active_replacement(element_id).await?;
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
        self.ensure_recovery_ready()?;
        self.ensure_no_active_replacement(source.id.value).await?;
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
        self.ensure_recovery_ready()?;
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
        self.ensure_recovery_ready()?;
        for v in source.iter() {
            self.ensure_no_active_replacement(v.id.value).await?;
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
        self.ensure_recovery_ready()?;
        self.ensure_no_active_replacement(id.value).await?;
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
                if let Err(e) = v {
                    eprintln!("[concurrency_save_thumbnails_from_candidates] {}", e)
                }
            })
            .await;
        Ok(())
    }

    pub async fn delete_collection_element_by_id(
        &self,
        handle: &Arc<AppHandle>,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        self.ensure_no_active_replacement(id.value).await?;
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
                Err(restore_error) => {
                    self.mark_recovery_required();
                    Err(anyhow::anyhow!(
                        "{stage_error:#}; failed to restore partially staged files: \
                         {restore_error:#}"
                    ))
                }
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
                Err(restore_error) => {
                    self.mark_recovery_required();
                    Err(anyhow::anyhow!(
                        "{database_error:#}; failed to restore staged files: {restore_error:#}"
                    ))
                }
            };
        }

        staged_files.mark_committed();
        match staged_files.discard() {
            Ok(()) => self.remove_staged_removal_journal(&staged_files).await,
            Err(error) => {
                eprintln!(
                    "Committed game deletion left recoverable staged files: {}",
                    error
                );
                self.wake_recovery_worker();
            }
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
        self.ensure_recovery_ready()?;
        self.repositories
            .collection_repository()
            .create_element_details(details)
            .await
    }

    pub async fn update_element_last_play_at(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        self.ensure_no_active_replacement(id.value).await?;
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
        self.ensure_recovery_ready()?;
        self.ensure_no_active_replacement(id.value).await?;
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
        self.ensure_recovery_ready()?;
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
        self.ensure_recovery_ready()?;
        self.ensure_no_active_replacement(id.value).await?;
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
        self.ensure_recovery_ready()?;
        self.ensure_no_active_replacement(id.value).await?;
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
        self.ensure_recovery_ready()?;
        self.ensure_no_active_replacement(game_id).await?;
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
        self.ensure_recovery_ready()?;
        self.ensure_no_active_replacement(game_id).await?;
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
        self.ensure_recovery_ready()?;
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
        self.ensure_no_active_replacement(screenshot.game_id)
            .await?;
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
                Err(restore_error) => {
                    self.mark_recovery_required();
                    Err(anyhow::anyhow!(
                        "{stage_error:#}; failed to restore partially staged files: \
                         {restore_error:#}"
                    ))
                }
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
                Err(restore_error) => {
                    self.mark_recovery_required();
                    Err(anyhow::anyhow!(
                        "{database_error:#}; failed to restore staged files: {restore_error:#}"
                    ))
                }
            };
        }
        staged_files.mark_committed();
        match staged_files.discard() {
            Ok(()) => self.remove_staged_removal_journal(&staged_files).await,
            Err(error) => {
                eprintln!(
                    "Committed screenshot deletion left recoverable staged files: {}",
                    error
                );
                self.wake_recovery_worker();
            }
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
        self.ensure_recovery_ready()?;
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
        self.ensure_recovery_ready()?;
        self.ensure_no_active_replacement(id.value).await?;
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
        self.ensure_recovery_ready()?;
        self.ensure_no_active_replacement(id.value).await?;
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

    #[test]
    fn recovery_rejects_staging_paths_outside_the_original_parent() {
        let root = TempDir::new("invalid-recovery-path");
        let entries = vec![StagedRemovalEntry {
            original: root.0.join("original.png"),
            staged: root.0.join("other").join(".launcherg-trash-operation-0"),
        }];

        assert!(validate_staged_removal_entries("operation", &entries).is_err());
    }

    #[test]
    fn replacement_backup_rollback_restores_existing_and_removes_new_files() {
        let root = TempDir::new("replacement-backup");
        let existing = root.0.join("icon.png");
        let created = root.0.join("thumbnail.png");
        fs::write(&existing, b"old icon").unwrap();
        let entries =
            replacement_backup_entries("replacement", [existing.clone(), created.clone()]).unwrap();
        stage_replacement_backups(&entries).unwrap();
        assert_eq!(
            fs::read(&existing).unwrap(),
            b"old icon",
            "preparation must leave a valid final in place so normal image generation stays a no-op"
        );
        fs::write(&existing, b"new icon").unwrap();
        fs::write(&created, b"new thumbnail").unwrap();

        rollback_replacement_files(&entries).unwrap();

        assert_eq!(fs::read(existing).unwrap(), b"old icon");
        assert!(!created.exists());
        assert!(entries.iter().all(|entry| !entry.backup.exists()));
    }

    #[test]
    fn partial_replacement_copy_is_never_restored_over_the_original() {
        let root = TempDir::new("replacement-partial-copy");
        let original = root.0.join("thumbnail.png");
        fs::write(&original, b"complete original").unwrap();
        let entries = replacement_backup_entries("replacement", [original.clone()]).unwrap();
        let partial = entries[0]
            .backup
            .with_file_name(".launcherg-replacement-replacement-0.copy-crash.tmp");
        fs::write(&partial, b"partial").unwrap();

        cleanup_replacement_copy_staging(&entries).unwrap();
        rollback_replacement_files(&entries).unwrap();

        assert_eq!(fs::read(original).unwrap(), b"complete original");
        assert!(!partial.exists());
        assert!(!entries[0].backup.exists());
    }

    #[test]
    fn recovery_worker_allows_only_one_owner() {
        let gate = RecoveryGate::default();

        assert!(claim_recovery_worker(&gate));
        assert!(!claim_recovery_worker(&gate));
    }

    #[test]
    fn persistence_mutations_remain_blocked_until_recovery_marks_ready() {
        let gate = RecoveryGate::default();

        assert!(ensure_recovery_gate_ready(&gate).is_err());
        gate.ready.store(true, Ordering::Release);
        assert!(ensure_recovery_gate_ready(&gate).is_ok());
    }

    #[test]
    fn failed_pending_restore_closes_gate_before_the_next_mutation() {
        let gate = RecoveryGate::default();
        gate.ready.store(true, Ordering::Release);

        mark_recovery_gate_required(&gate);

        assert!(ensure_recovery_gate_ready(&gate).is_err());
        assert_eq!(gate.requested_generation.load(Ordering::Acquire), 1);
        assert_eq!(gate.required_generation.load(Ordering::Acquire), 1);
    }

    #[test]
    fn startup_recovery_deadline_fits_inside_frontend_managed_state_wait() {
        let retry_delays: Duration = RECOVERY_STARTUP_DELAYS.into_iter().sum();
        let maximum = retry_delays + Duration::from_secs(3 * RECOVERY_STARTUP_DELAYS.len() as u64);

        assert!(maximum < Duration::from_secs(15));
    }

    #[tokio::test]
    async fn recovery_waiter_timeout_never_overlaps_worker_cycles() {
        use std::sync::atomic::AtomicUsize;

        let gate = Arc::new(RecoveryGate::default());
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let calls = Arc::new(AtomicUsize::new(0));
        let first_started = Arc::new(Notify::new());
        let second_started = Arc::new(Notify::new());
        let worker_gate = Arc::clone(&gate);
        let worker_active = Arc::clone(&active);
        let worker_peak = Arc::clone(&peak);
        let worker_calls = Arc::clone(&calls);
        let worker_started = Arc::clone(&first_started);
        let worker_second_started = Arc::clone(&second_started);
        let worker = tokio::spawn(async move {
            run_recovery_worker(worker_gate, move || {
                let active = Arc::clone(&worker_active);
                let peak = Arc::clone(&worker_peak);
                let calls = Arc::clone(&worker_calls);
                let first_started = Arc::clone(&worker_started);
                let second_started = Arc::clone(&worker_second_started);
                async move {
                    let current = active.fetch_add(1, Ordering::AcqRel) + 1;
                    peak.fetch_max(current, Ordering::AcqRel);
                    let call = calls.fetch_add(1, Ordering::AcqRel) + 1;
                    if call == 1 {
                        first_started.notify_waiters();
                    } else if call == 2 {
                        second_started.notify_waiters();
                    }
                    tokio::time::sleep(Duration::from_millis(75)).await;
                    active.fetch_sub(1, Ordering::AcqRel);
                    Ok(false)
                }
            })
            .await;
        });

        let first_started_signal = first_started.notified();
        let first_generation = request_recovery_cycle(&gate);
        first_started_signal.await;
        assert!(tokio::time::timeout(
            Duration::from_millis(5),
            wait_for_recovery_generation(&gate, first_generation)
        )
        .await
        .is_err());

        let second_started_signal = second_started.notified();
        mark_recovery_gate_required(&gate);
        let second_generation = gate.requested_generation.load(Ordering::Acquire);
        second_started_signal.await;
        assert!(
            ensure_recovery_gate_ready(&gate).is_err(),
            "an older successful cycle must not reopen a newer critical generation"
        );
        assert!(matches!(
            tokio::time::timeout(
                Duration::from_secs(1),
                wait_for_recovery_generation(&gate, second_generation)
            )
            .await
            .unwrap(),
            RecoveryCycleOutcome::Success {
                retry_needed: false
            }
        ));
        assert_eq!(peak.load(Ordering::Acquire), 1);

        let third_generation = request_recovery_cycle(&gate);
        assert!(matches!(
            tokio::time::timeout(
                Duration::from_secs(1),
                wait_for_recovery_generation(&gate, third_generation)
            )
            .await
            .unwrap(),
            RecoveryCycleOutcome::Success {
                retry_needed: false
            }
        ));
        assert_eq!(calls.load(Ordering::Acquire), 3);
        assert_eq!(peak.load(Ordering::Acquire), 1);
        worker.abort();
    }
}

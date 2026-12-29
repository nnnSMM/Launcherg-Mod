use std::{
    collections::{HashMap, HashSet},
    fs,
    future::Future,
    io,
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex as StdMutex, Weak,
    },
};

use chrono::Local;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use tokio::sync::{
    Mutex, Notify, OwnedMutexGuard, OwnedRwLockReadGuard, OwnedSemaphorePermit, RwLock, Semaphore,
};
use tokio::time::{Duration, Instant};

use super::error::UseCaseError;
use super::game_tracker::{
    launch_game, registered_launch_path, GameProcessMonitor, LaunchResult,
    probe_registered_process, probe_registered_process_for_owner, LATE_DISCOVERY_LIMIT, ProcessLaunch, ProcessSearchConfig,
};
use super::pause_manager::{PauseManager, PresenceRegistrationGuard, TrackingOwner, UncertainRegistration};
use crate::{
    domain::repository::repositories::RepositoriesExt,
    domain::{
        collection::{CollectionElement, NewCollectionElement, NewCollectionElementDetail},
        file::{
            artwork::repair::{pending_images, ImageRepair, PendingGameImages},
            artwork::GameRegistration,
            ensure_screenshot_thumbnail, get_icon_path, get_screenshot_file_path,
            get_screenshot_thumbnail_path, get_thumbnail_path, import_screenshot_copy,
            is_internet_shortcut, publish_screenshot_thumbnail, CollectionImageDirs,
        },
        repository::collection::{
            CollectionRepository, DailyPlayTime, GameScreenshotCache, PlayTimeUpdate,
            ReplacementOperation, ReplacementOperationStatus, ReplacementPreviousState,
        },
        repository::screenshot::{Screenshot, ScreenshotRepository},
        Id,
    },
    infrastructure::util::atomic_move_replace,
};

const REPLACEMENT_BACKUP_PREFIX: &str = ".launcherg-replacement";
const DELETION_BACKUP_PREFIX: &str = ".launcherg-trash";
const ROLLBACK_CLEANUP_PREFIX: &str = "rollback-cleanup-";
const RECOVERY_BATCH_LIMIT: usize = 64;
const RECOVERY_STARTUP_DELAYS: [Duration; 3] = [
    Duration::ZERO,
    Duration::from_millis(100),
    Duration::from_millis(250),
];
const REPLACEMENT_OWNER_LEASE: Duration = Duration::from_secs(5 * 60);

#[cfg(test)]
async fn wait_for_replacement_owner_lease() {
    tokio::time::sleep(REPLACEMENT_OWNER_LEASE).await;
}

struct RecoveryGate {
    ready: AtomicBool,
    worker_started: AtomicBool,
    requested_generation: AtomicU64,
    completed_generation: AtomicU64,
    required_generation: AtomicU64,
    last_outcome: StdMutex<Option<(u64, RecoveryCycleOutcome)>>,
    wake_worker: Notify,
    cycle_completed: Notify,
    mutation_isolation: Arc<RwLock<()>>,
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
            mutation_isolation: Arc::new(RwLock::new(())),
        }
    }
}

#[derive(Clone, Debug)]
enum RecoveryCycleOutcome {
    Success(RecoveryCycleResult),
    Failure(String),
}

#[derive(Clone, Copy, Debug)]
struct RecoveryCycleResult {
    retry_needed: bool,
    isolation_complete: bool,
}

#[cfg(test)]
impl RecoveryCycleResult {
    fn complete(retry_needed: bool) -> Self {
        Self {
            retry_needed,
            isolation_complete: true,
        }
    }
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
    Fut: Future<Output = anyhow::Result<RecoveryCycleResult>>,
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
        // Recovery performs its own database and file mutations. Close the shared gate for the
        // whole cycle so no foreground or background mutation can enter while journals are
        // being reconciled.
        gate.ready.store(false, Ordering::Release);
        let mutation_isolation_guard = Arc::clone(&gate.mutation_isolation).write_owned().await;
        let outcome = match recover().await {
            Ok(result) => RecoveryCycleOutcome::Success(result),
            Err(error) => RecoveryCycleOutcome::Failure(format!("{error:#}")),
        };
        *gate
            .last_outcome
            .lock()
            .expect("recovery outcome mutex poisoned") = Some((generation, outcome.clone()));
        gate.completed_generation
            .store(generation, Ordering::Release);
        match &outcome {
            RecoveryCycleOutcome::Success(RecoveryCycleResult {
                isolation_complete: true,
                ..
            }) => {
                gate.ready.store(true, Ordering::Release);
                // A critical failure can request a newer generation while this cycle is
                // finishing. Recheck after publishing ready so the older success can never
                // reopen mutations over that newer failure.
                if gate.required_generation.load(Ordering::Acquire) > generation {
                    gate.ready.store(false, Ordering::Release);
                }
            }
            RecoveryCycleOutcome::Success(RecoveryCycleResult {
                isolation_complete: false,
                ..
            })
            | RecoveryCycleOutcome::Failure(_) => {
                gate.ready.store(false, Ordering::Release);
            }
        }
        drop(mutation_isolation_guard);
        gate.cycle_completed.notify_waiters();

        let retry_needed = !matches!(
            outcome,
            RecoveryCycleOutcome::Success(RecoveryCycleResult {
                retry_needed: false,
                ..
            })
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

fn ensure_replacement_completion_allowed(
    is_owned: bool,
    recovery_gate: &RecoveryGate,
) -> anyhow::Result<()> {
    if is_owned {
        Ok(())
    } else {
        ensure_recovery_gate_ready(recovery_gate)
    }
}

fn ensure_replacement_details_target(
    target_id: i32,
    detail_ids: impl IntoIterator<Item = i32>,
) -> anyhow::Result<()> {
    if detail_ids.into_iter().any(|id| id != target_id) {
        anyhow::bail!("Replacement detail write contains an ID outside its target");
    }
    Ok(())
}

fn ensure_replacement_source_not_active(
    current_id: i32,
    target_id: i32,
    active_game_id: Option<i32>,
) -> anyhow::Result<()> {
    if current_id != target_id && active_game_id == Some(current_id) {
        anyhow::bail!("Cannot replace a collection element while its game is being tracked");
    }
    Ok(())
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
    save_root_dir: &Path,
    operation_id: &str,
    entries: &[StagedRemovalEntry],
) -> anyhow::Result<()> {
    if !save_root_dir.is_absolute() {
        anyhow::bail!("Recovery save root must be absolute");
    }
    for (index, entry) in entries.iter().enumerate() {
        if !entry.original.is_absolute() {
            anyhow::bail!("Recovery original path must be absolute");
        }
        let relative = entry
            .original
            .strip_prefix(save_root_dir)
            .map_err(|_| anyhow::anyhow!("Recovery original path is outside the save root"))?;
        if relative.as_os_str().is_empty()
            || relative.components().any(|component| {
                matches!(
                    component,
                    Component::ParentDir
                        | Component::CurDir
                        | Component::RootDir
                        | Component::Prefix(_)
                )
            })
        {
            anyhow::bail!("Recovery original path is not lexically contained by the save root");
        }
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

fn validate_pending_staged_removals_recoverable(
    entries: &[StagedRemovalEntry],
) -> anyhow::Result<()> {
    if let Some(entry) = entries
        .iter()
        .find(|entry| entry.staged.exists() && entry.original.exists())
    {
        anyhow::bail!(
            "Both original and staged deletion paths exist: {} and {}",
            entry.original.display(),
            entry.staged.display()
        );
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

fn validate_replacement_backup_targets(
    save_root_dir: &Path,
    operation: &ReplacementOperation,
    entries: &[ReplacementBackupEntry],
) -> anyhow::Result<()> {
    let expected_originals = [
        save_root_dir
            .join("game-icons")
            .join(format!("{}.png", operation.target_id)),
        save_root_dir
            .join("thumbnails")
            .join(format!("{}.png", operation.target_id)),
    ];
    if entries.len() != expected_originals.len()
        || entries
            .iter()
            .zip(expected_originals)
            .any(|(entry, expected)| entry.original != expected)
    {
        anyhow::bail!("Replacement backup paths do not match the expected target images");
    }
    Ok(())
}

fn validate_pending_replacement_backups_recoverable(
    entries: &[ReplacementBackupEntry],
) -> anyhow::Result<()> {
    if let Some(entry) = entries
        .iter()
        .find(|entry| entry.existed && !entry.backup.exists())
    {
        anyhow::bail!(
            "Required replacement backup is missing: {}",
            entry.backup.display()
        );
    }
    Ok(())
}

fn log_quarantined_journal(kind: &str, operation_id: &str, reason: &str) {
    eprintln!(
        "{}",
        serde_json::json!({
            "event": "persistence_journal_quarantined",
            "journalKind": kind,
            "operationId": operation_id,
            "reason": reason,
        })
    );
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
            // Keep the backup until the database rollback commits. A retry must be able to
            // restore every image again after a partial file restore or a failed DB transaction.
            if let Err(error) = copy_replacement_backup_atomically(entry) {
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

fn copy_replacement_backup_atomically(entry: &ReplacementBackupEntry) -> anyhow::Result<()> {
    let staging = entry.backup.with_file_name(format!(
        "{}.copy-{}.tmp",
        entry.backup.file_name().unwrap().to_string_lossy(),
        uuid::Uuid::new_v4()
    ));
    let result = (|| -> anyhow::Result<()> {
        let mut source = fs::File::open(&entry.backup)?;
        let length = source.metadata()?.len();
        let mut output = fs::OpenOptions::new().write(true).create_new(true).open(&staging)?;
        let copied = io::copy(&mut source, &mut output)?;
        output.sync_all()?;
        if copied != length || output.metadata()?.len() != length {
            anyhow::bail!("Replacement restore copy length does not match its backup");
        }
        drop(output);
        atomic_move_replace(&staging, &entry.original)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&staging);
    }
    result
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

fn replacement_stage_rollback_allows_journal_removal(rollback_result: &anyhow::Result<()>) -> bool {
    rollback_result.is_ok()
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

#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
enum GameMutationTarget {
    Game(i32),
}

#[derive(Default)]
struct GameMutationCoordinator {
    locks: Mutex<HashMap<GameMutationTarget, Weak<Mutex<()>>>>,
}

impl GameMutationCoordinator {
    async fn acquire_games(
        &self,
        game_ids: impl IntoIterator<Item = i32>,
    ) -> Vec<OwnedMutexGuard<()>> {
        let mut targets: Vec<_> = game_ids.into_iter().map(GameMutationTarget::Game).collect();
        targets.sort();
        targets.dedup();
        // Sweep the registry once for the batch, then wait in sorted order outside it.
        let target_locks = {
            let mut locks = self.locks.lock().await;
            locks.retain(|_, candidate| candidate.strong_count() > 0);
            targets
                .into_iter()
                .map(|target| {
                    locks
                        .get(&target)
                        .and_then(Weak::upgrade)
                        .unwrap_or_else(|| {
                            let created = Arc::new(Mutex::new(()));
                            locks.insert(target, Arc::downgrade(&created));
                            created
                        })
                })
                .collect::<Vec<_>>()
        };
        let mut guards = Vec::with_capacity(target_locks.len());
        for lock in target_locks {
            guards.push(lock.lock_owned().await);
        }
        guards
    }
}

async fn acquire_game_mutations_after_recovery_gate(
    coordinator: &GameMutationCoordinator,
    recovery_gate: &RecoveryGate,
    game_ids: impl IntoIterator<Item = i32>,
) -> anyhow::Result<GameMutationGuards> {
    ensure_recovery_gate_ready(recovery_gate)?;
    let isolation_guard = Arc::clone(&recovery_gate.mutation_isolation)
        .read_owned()
        .await;
    ensure_recovery_gate_ready(recovery_gate)?;
    let game_guards = coordinator.acquire_games(game_ids).await;
    if let Err(error) = ensure_recovery_gate_ready(recovery_gate) {
        drop(game_guards);
        drop(isolation_guard);
        return Err(error);
    }
    Ok(GameMutationGuards {
        _isolation_guard: isolation_guard,
        _game_guards: game_guards,
    })
}

pub(crate) struct GameMutationGuards {
    _isolation_guard: OwnedRwLockReadGuard<()>,
    _game_guards: Vec<OwnedMutexGuard<()>>,
}

pub(crate) struct GameMutationContext {
    coordinator: GameMutationCoordinator,
    recovery_gate: Arc<RecoveryGate>,
}

impl Default for GameMutationContext {
    fn default() -> Self {
        Self {
            coordinator: GameMutationCoordinator::default(),
            recovery_gate: Arc::new(RecoveryGate::default()),
        }
    }
}

impl GameMutationContext {
    pub(crate) async fn acquire(
        &self,
        game_ids: impl IntoIterator<Item = i32>,
    ) -> anyhow::Result<GameMutationGuards> {
        acquire_game_mutations_after_recovery_gate(&self.coordinator, &self.recovery_gate, game_ids)
            .await
    }

    async fn acquire_for_screenshot_batch(
        &self,
        game_id: i32,
    ) -> anyhow::Result<GameMutationGuards> {
        loop {
            match self.acquire([game_id]).await {
                Ok(guards) => return Ok(guards),
                Err(error) => {
                    let generation = self
                        .recovery_gate
                        .requested_generation
                        .load(Ordering::Acquire);
                    if generation > self.recovery_gate.completed_generation.load(Ordering::Acquire)
                    {
                        match wait_for_recovery_generation(&self.recovery_gate, generation).await {
                            RecoveryCycleOutcome::Success(result) if result.isolation_complete => {
                                continue
                            }
                            _ => return Err(error),
                        }
                    }
                    if self.recovery_gate.ready.load(Ordering::Acquire) {
                        continue;
                    }
                    return Err(error);
                }
            }
        }
    }
}

#[derive(Default)]
struct ReplacementOperationCoordinator {
    locks: Mutex<HashMap<String, Weak<Mutex<()>>>>,
}

impl ReplacementOperationCoordinator {
    async fn acquire(&self, operation_id: &str) -> OwnedMutexGuard<()> {
        let operation_lock = {
            let mut locks = self.locks.lock().await;
            locks.retain(|_, candidate| candidate.strong_count() > 0);
            match locks.get(operation_id).and_then(Weak::upgrade) {
                Some(existing) => existing,
                None => {
                    let created = Arc::new(Mutex::new(()));
                    locks.insert(operation_id.to_string(), Arc::downgrade(&created));
                    created
                }
            }
        };
        operation_lock.lock_owned().await
    }
}

struct ActiveReplacement {
    expires_at: Instant,
    target_id: i32,
    _presence_guard: PresenceRegistrationGuard,
    _game_guards: GameMutationGuards,
}

fn replacement_owner_is_unexpired(replacement: &ActiveReplacement, now: Instant) -> bool {
    now < replacement.expires_at
}

const THUMBNAIL_SIZE_CONCURRENCY: usize = 4;
const SCREENSHOT_DELETE_CONCURRENCY: usize = 4;

async fn run_collection_registration_steps(
    persist: impl Future<Output = anyhow::Result<()>>,
    save_images: impl Future<Output = anyhow::Result<bool>>,
    update_thumbnail_size: impl Future<Output = anyhow::Result<()>>,
) -> anyhow::Result<()> {
    persist.await?;
    if save_images.await? {
        update_thumbnail_size.await?;
    }
    Ok(())
}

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

fn renew_active_replacement(
    active: &mut HashMap<String, ActiveReplacement>,
    operation_id: &str,
    target_id: i32,
    now: Instant,
) -> anyhow::Result<()> {
    let replacement = active
        .get_mut(operation_id)
        .ok_or_else(|| anyhow::anyhow!("Replacement operation is no longer active"))?;
    if replacement.target_id != target_id {
        anyhow::bail!("Replacement heartbeat target does not match its operation");
    }
    if !replacement_owner_is_unexpired(replacement, now) {
        anyhow::bail!("Replacement operation lease has expired");
    }
    replacement.expires_at = now + REPLACEMENT_OWNER_LEASE;
    Ok(())
}

pub struct CollectionUseCase<R: RepositoriesExt> {
    save_root_dir: String,
    repositories: Arc<R>,
    pause_manager: Arc<PauseManager>,
    screenshot_watcher: Arc<crate::usecase::screenshot_watcher::ScreenshotWatcher<R>>,
    thumbnail_size_backfill_lock: Arc<Mutex<()>>,
    thumbnail_size_slots: Arc<Semaphore>,
    screenshot_delete_slots: Arc<Semaphore>,
    game_mutation_context: Arc<GameMutationContext>,
    replacement_operation_coordinator: Arc<ReplacementOperationCoordinator>,
    active_replacements: Arc<Mutex<HashMap<String, ActiveReplacement>>>,
}

impl<R: RepositoriesExt> CollectionUseCase<R> {
    pub fn new(
        save_root_dir: String,
        repositories: Arc<R>,
        pause_manager: Arc<PauseManager>,
        screenshot_watcher: Arc<crate::usecase::screenshot_watcher::ScreenshotWatcher<R>>,
    ) -> Self {
        let game_mutation_context = screenshot_watcher.game_mutation_context();
        Self {
            save_root_dir,
            repositories,
            pause_manager,
            screenshot_watcher,
            thumbnail_size_backfill_lock: Arc::new(Mutex::new(())),
            thumbnail_size_slots: Arc::new(Semaphore::new(THUMBNAIL_SIZE_CONCURRENCY)),
            screenshot_delete_slots: Arc::new(Semaphore::new(SCREENSHOT_DELETE_CONCURRENCY)),
            game_mutation_context,
            replacement_operation_coordinator: Arc::new(ReplacementOperationCoordinator::default()),
            active_replacements: Arc::new(Mutex::new(HashMap::new())),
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
            thumbnail_size_backfill_lock: self.thumbnail_size_backfill_lock.clone(),
            thumbnail_size_slots: self.thumbnail_size_slots.clone(),
            screenshot_delete_slots: self.screenshot_delete_slots.clone(),
            game_mutation_context: self.game_mutation_context.clone(),
            replacement_operation_coordinator: self.replacement_operation_coordinator.clone(),
            active_replacements: self.active_replacements.clone(),
        }
    }
}

fn supervise_game_launch<F, Fut>(run: F) -> tokio::sync::oneshot::Receiver<anyhow::Result<()>>
where
    F: FnOnce(tokio::sync::oneshot::Sender<anyhow::Result<()>>) -> Fut,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let (accepted, result) = tokio::sync::oneshot::channel();
    tauri::async_runtime::spawn(run(accepted));
    result
}

impl<R: RepositoriesExt + Send + Sync + 'static> CollectionUseCase<R> {
    async fn reserve_replacement(
        &self,
        operation_id: &str,
        current_id: i32,
        target_id: i32,
    ) -> anyhow::Result<()> {
        let mut game_ids = vec![current_id, target_id];
        game_ids.sort_unstable();
        game_ids.dedup();
        let game_guards = self
            .game_mutation_context
            .acquire(game_ids.iter().copied())
            .await?;
        ensure_replacement_source_not_active(
            current_id,
            target_id,
            self.pause_manager.has_session(current_id).then_some(current_id),
        )?;
        self.ensure_registration_idle(target_id)?;
        let mut active = self.active_replacements.lock().await;
        let presence_guard = self.pause_manager.changing_presence_registration(&game_ids);
        active.insert(
            operation_id.to_string(),
            ActiveReplacement {
                expires_at: Instant::now() + REPLACEMENT_OWNER_LEASE,
                target_id,
                _presence_guard: presence_guard,
                _game_guards: game_guards,
            },
        );
        drop(active);
        self.spawn_replacement_watchdog(operation_id);
        Ok(())
    }

    async fn release_replacement(&self, operation_id: &str) {
        self.active_replacements.lock().await.remove(operation_id);
    }

    pub(crate) async fn acquire_game_mutations(
        &self,
        game_ids: impl IntoIterator<Item = i32>,
    ) -> anyhow::Result<GameMutationGuards> {
        self.game_mutation_context.acquire(game_ids).await
    }

    async fn is_replacement_expired(&self, operation_id: &str) -> bool {
        self.active_replacements
            .lock()
            .await
            .get(operation_id)
            .is_some_and(|replacement| Instant::now() >= replacement.expires_at)
    }

    async fn is_replacement_owned(&self, operation_id: &str) -> bool {
        self.active_replacements
            .lock()
            .await
            .contains_key(operation_id)
    }

    async fn is_replacement_owned_and_unexpired(&self, operation_id: &str) -> bool {
        self.active_replacements
            .lock()
            .await
            .get(operation_id)
            .is_some_and(|replacement| replacement_owner_is_unexpired(replacement, Instant::now()))
    }

    async fn arm_replacement_watchdog(&self, operation_id: &str) {
        if let Some(replacement) = self.active_replacements.lock().await.get_mut(operation_id) {
            replacement.expires_at = Instant::now() + REPLACEMENT_OWNER_LEASE;
        } else {
            return;
        }
        self.spawn_replacement_watchdog(operation_id);
    }

    pub async fn renew_collection_element_replacement(
        &self,
        operation_id: &str,
        target_id: i32,
    ) -> anyhow::Result<()> {
        let _operation_guard = self
            .replacement_operation_coordinator
            .acquire(operation_id)
            .await;
        {
            let mut active = self.active_replacements.lock().await;
            renew_active_replacement(&mut active, operation_id, target_id, Instant::now())?;
        }
        self.spawn_replacement_watchdog(operation_id);
        Ok(())
    }

    pub async fn get_collection_element_replacement_status(
        &self,
        operation_id: &str,
    ) -> anyhow::Result<ReplacementOperationStatus> {
        self.repositories
            .collection_repository()
            .get_replacement_operation_status(operation_id)
            .await
    }

    fn spawn_replacement_watchdog(&self, operation_id: &str) {
        self.spawn_replacement_watchdog_after(operation_id, REPLACEMENT_OWNER_LEASE);
    }

    fn spawn_replacement_watchdog_after(&self, operation_id: &str, delay: Duration) {
        let this = self.clone();
        let operation_id = operation_id.to_string();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(delay).await;
            let recovery = this
                .recover_expired_collection_element_replacement(&operation_id)
                .await;
            match recovery {
                Ok(true) => {
                    // A cancelled finalize can leave a separate old-file deletion journal behind
                    // even when replacement rollback/cleanup itself succeeds.
                    this.wake_recovery_worker();
                }
                Ok(false) => {}
                Err(error) => {
                    eprintln!(
                        "Expired replacement recovery {} will retry: {error:#}",
                        operation_id
                    );
                    this.spawn_replacement_watchdog_after(&operation_id, Duration::from_secs(1));
                }
            }
        });
    }

    async fn recover_expired_collection_element_replacement(
        &self,
        operation_id: &str,
    ) -> anyhow::Result<bool> {
        if !self.is_replacement_expired(operation_id).await {
            return Ok(false);
        }
        let _operation_guard = self
            .replacement_operation_coordinator
            .acquire(operation_id)
            .await;
        if !self.is_replacement_expired(operation_id).await {
            return Ok(false);
        }
        let operation = self
            .repositories
            .collection_repository()
            .get_replacement_operation(operation_id)
            .await?;
        match operation {
            Some(operation) if operation.state == "pending" => {
                self.mark_recovery_required();
                self.rollback_collection_element_replacement_locked(operation_id)
                    .await?;
            }
            Some(operation) if operation.state == "committed" => {
                self.finish_replacement_backup_cleanup(&operation).await?;
                self.release_replacement(operation_id).await;
            }
            Some(operation) => {
                self.mark_recovery_required();
                anyhow::bail!("Unknown replacement operation state {}", operation.state);
            }
            None => {
                self.release_replacement(operation_id).await;
            }
        }
        Ok(true)
    }

    async fn finish_committed_replacement_recovery(
        &self,
        operation_id: &str,
    ) -> anyhow::Result<()> {
        let _operation_guard = self
            .replacement_operation_coordinator
            .acquire(operation_id)
            .await;
        let current = self
            .repositories
            .collection_repository()
            .get_replacement_operation(operation_id)
            .await?;
        match current {
            Some(current) if current.state == "committed" => {
                self.finish_replacement_backup_cleanup(&current).await?;
                self.release_replacement(operation_id).await;
                Ok(())
            }
            None => {
                self.release_replacement(operation_id).await;
                Ok(())
            }
            Some(current) => anyhow::bail!(
                "Replacement {} changed to unexpected state {}",
                current.operation_id,
                current.state
            ),
        }
    }

    fn replacement_previous_state(
        operation: &ReplacementOperation,
    ) -> anyhow::Result<Option<ReplacementPreviousState>> {
        let previous = operation
            .previous_registration_json
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(anyhow::Error::from)?;
        if previous
            .as_ref()
            .is_some_and(|previous: &ReplacementPreviousState| {
                previous.registration.id.value != operation.target_id
            })
        {
            anyhow::bail!("Replacement previous state target does not match");
        }
        Ok(previous)
    }

    fn replacement_backup_state(
        &self,
        operation: &ReplacementOperation,
    ) -> anyhow::Result<Vec<ReplacementBackupEntry>> {
        let entries: Vec<ReplacementBackupEntry> =
            serde_json::from_str(&operation.backup_entries_json)?;
        let backup_operation_id = if operation.state == "rollback_cleanup" {
            operation.operation_id.strip_prefix(ROLLBACK_CLEANUP_PREFIX)
                .ok_or_else(|| anyhow::anyhow!("Invalid rollback cleanup journal ID"))?
        } else {
            &operation.operation_id
        };
        validate_replacement_backup_entries(backup_operation_id, &entries)?;
        validate_replacement_backup_targets(Path::new(&self.save_root_dir), operation, &entries)?;
        Ok(entries)
    }

    async fn finish_replacement_backup_cleanup(
        &self,
        operation: &ReplacementOperation,
    ) -> anyhow::Result<()> {
        let entries = self.replacement_backup_state(operation)?;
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

    // The rollback repository atomically restores the DB and removes its pending journal.
    // Keep a separate cleanup owner before that await so cancellation after COMMIT cannot
    // orphan backups. Cleanup is allowed only after the durable rolled_back outcome exists.
    async fn register_rollback_cleanup(&self, operation: &ReplacementOperation) -> anyhow::Result<()> {
        let cleanup_id = format!("{ROLLBACK_CLEANUP_PREFIX}{}", operation.operation_id);
        if self.repositories.collection_repository()
            .get_replacement_operation(&cleanup_id).await?.is_none() {
            let mut cleanup = operation.clone();
            cleanup.operation_id = cleanup_id;
            cleanup.state = "rollback_cleanup".to_string();
            self.repositories.collection_repository().create_replacement_operation(&cleanup).await?;
        }
        Ok(())
    }

    async fn finish_rollback_backup_cleanup(&self, operation: &ReplacementOperation) -> anyhow::Result<bool> {
        let source_id = operation.operation_id.strip_prefix(ROLLBACK_CLEANUP_PREFIX)
            .ok_or_else(|| anyhow::anyhow!("Invalid rollback cleanup journal ID"))?;
        if self.repositories.collection_repository()
            .get_replacement_operation(source_id).await?.is_some() {
            return Ok(false);
        }
        if self.repositories.collection_repository().get_replacement_operation_status(source_id).await?
            != ReplacementOperationStatus::RolledBack
        {
            anyhow::bail!("Rollback cleanup has no completed database rollback");
        }
        self.finish_replacement_backup_cleanup(operation).await?;
        Ok(true)
    }

    pub async fn prepare_collection_element_replacement(
        &self,
        handle: &Arc<AppHandle>,
        current_id: i32,
        registration: &GameRegistration,
        thumbnail_urls: Vec<String>,
    ) -> anyhow::Result<String> {
        let new_element = &registration.element;
        self.ensure_recovery_ready()?;
        let operation_id = uuid::Uuid::new_v4().to_string();
        self.reserve_replacement(&operation_id, current_id, new_element.id.value)
            .await?;
        let _operation_guard = self
            .replacement_operation_coordinator
            .acquire(&operation_id)
            .await;

        let result = async {
            if current_id != new_element.id.value
                && self
                    .repositories
                    .collection_repository()
                    .get_collection_element_registration(&Id::new(current_id))
                    .await?
                    .is_none()
            {
                return Err(UseCaseError::CollectionElementIsNotFound.into());
            }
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
                .await
                .map_err(|error| anyhow::anyhow!("file rollback task failed: {error}"))
                .and_then(|result| result);
                let mut recovery_errors = Vec::new();
                if let Err(rollback_error) = &rollback_result {
                    recovery_errors.push(format!("file rollback failed: {rollback_error:#}"));
                }
                if replacement_stage_rollback_allows_journal_removal(&rollback_result) {
                    if let Err(remove_error) = self
                        .repositories
                        .collection_repository()
                        .remove_replacement_operation(&operation_id)
                        .await
                    {
                        recovery_errors.push(format!(
                            "replacement journal removal failed: {remove_error:#}"
                        ));
                    }
                }
                if !recovery_errors.is_empty() {
                    self.mark_recovery_required();
                    return Err(anyhow::anyhow!("{error:#}; {}", recovery_errors.join("; ")));
                }
                return Err(error);
            }

            let prepare_result = self
                .register_game_unchecked(handle, registration, thumbnail_urls)
                .await;

            if let Err(prepare_error) = prepare_result {
                let rollback_result = self
                    .rollback_collection_element_replacement_locked(&operation_id)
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
            self.arm_replacement_watchdog(&operation_id).await;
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
        let _operation_guard = self
            .replacement_operation_coordinator
            .acquire(operation_id)
            .await;
        ensure_replacement_completion_allowed(
            self.is_replacement_owned(operation_id).await,
            &self.game_mutation_context.recovery_gate,
        )?;
        self.rollback_collection_element_replacement_locked(operation_id)
            .await
    }

    async fn rollback_collection_element_replacement_locked(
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
        let entries = match self.replacement_backup_state(&operation) {
            Ok(entries) => entries,
            Err(error) => {
                self.mark_recovery_required();
                return Err(error);
            }
        };
        if let Err(error) = self.register_rollback_cleanup(&operation).await {
            self.mark_recovery_required();
            return Err(error);
        }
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
            Ok(true) => true,
            Ok(false) => {
                self.mark_recovery_required();
                anyhow::bail!(
                    "Replacement rollback lost ownership before the database restore completed"
                );
            }
            Err(error) => {
                self.mark_recovery_required();
                return Err(error);
            }
        };
        let mut cleanup = operation.clone();
        cleanup.operation_id = format!("{ROLLBACK_CLEANUP_PREFIX}{operation_id}");
        cleanup.state = "rollback_cleanup".to_string();
        if let Err(error) = self.finish_rollback_backup_cleanup(&cleanup).await {
            eprintln!("Rolled back replacement backup cleanup will retry: {error:#}");
            self.wake_recovery_worker();
        }
        self.release_replacement(operation_id).await;
        Ok(rolled_back)
    }

    pub async fn finalize_collection_element_replacement(
        &self,
        handle: &Arc<AppHandle>,
        operation_id: &str,
    ) -> anyhow::Result<Option<i32>> {
        let _operation_guard = self
            .replacement_operation_coordinator
            .acquire(operation_id)
            .await;
        ensure_replacement_completion_allowed(
            self.is_replacement_owned(operation_id).await,
            &self.game_mutation_context.recovery_gate,
        )?;
        let operation = self
            .repositories
            .collection_repository()
            .get_replacement_operation(operation_id)
            .await?
            .ok_or_else(|| anyhow::anyhow!("Replacement operation was not found"))?;
        if operation.state == "committed" {
            if let Err(error) = self.finish_replacement_backup_cleanup(&operation).await {
                self.wake_recovery_worker();
                return Err(error);
            }
            self.release_replacement(operation_id).await;
            return Ok(None);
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
        match finalize_result {
            Ok(true) => {}
            Ok(false) => {
                let restore_result = staged_files.restore();
                if restore_result.is_ok() {
                    self.remove_staged_removal_journal(&staged_files).await;
                }
                self.mark_recovery_required();
                return match restore_result {
                    Ok(()) => Err(anyhow::anyhow!(
                        "Replacement finalization lost ownership before commit"
                    )),
                    Err(restore_error) => Err(anyhow::anyhow!(
                        "Replacement finalization lost ownership before commit; failed to restore \
                         replacement deletion files: {restore_error:#}"
                    )),
                };
            }
            Err(database_error) => {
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
        Ok(Some(operation.target_id))
    }

    async fn register_staged_removals(&self, staged: &StagedRemovals) -> anyhow::Result<()> {
        if let Some(operation_id) = staged.operation_id() {
            validate_staged_removal_entries(
                Path::new(&self.save_root_dir),
                operation_id,
                &staged.entries,
            )?;
            self.repositories
                .collection_repository()
                .create_deletion_operation(operation_id, &staged.entries_json()?)
                .await?;
            // Recovery waits for mutation isolation. Queue it now so cancellation at any
            // later DB await cannot leave staged files inaccessible until restart.
            self.wake_recovery_worker();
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

    async fn quarantine_deletion_operation(
        &self,
        operation: &crate::domain::repository::collection::DeletionOperation,
        reason: String,
    ) -> anyhow::Result<()> {
        if !self
            .repositories
            .collection_repository()
            .quarantine_deletion_operation(operation, &reason)
            .await?
        {
            anyhow::bail!(
                "Deletion journal {} changed before quarantine",
                operation.operation_id
            );
        }
        log_quarantined_journal("deletion", &operation.operation_id, &reason);
        Ok(())
    }

    async fn quarantine_replacement_operation(
        &self,
        operation: &ReplacementOperation,
        reason: String,
    ) -> anyhow::Result<()> {
        if !self
            .repositories
            .collection_repository()
            .quarantine_replacement_operation(operation, &reason)
            .await?
        {
            anyhow::bail!(
                "Replacement journal {} changed before quarantine",
                operation.operation_id
            );
        }
        self.release_replacement(&operation.operation_id).await;
        log_quarantined_journal("replacement", &operation.operation_id, &reason);
        Ok(())
    }

    async fn recover_persistence_journals_once(&self) -> anyhow::Result<RecoveryCycleResult> {
        let mut critical_failures = Vec::new();
        let mut retry_needed = false;
        let mut isolation_complete = true;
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
                        self.quarantine_deletion_operation(
                            &operation,
                            format!("corrupt entries JSON: {error}"),
                        )
                        .await?;
                        continue;
                    }
                };
            if let Err(error) = validate_staged_removal_entries(
                Path::new(&self.save_root_dir),
                &operation.operation_id,
                &entries,
            ) {
                self.quarantine_deletion_operation(
                    &operation,
                    format!("unsafe deletion paths: {error:#}"),
                )
                .await?;
                continue;
            }
            match operation.state.as_str() {
                "pending" => {
                    if let Err(error) = validate_pending_staged_removals_recoverable(&entries) {
                        self.quarantine_deletion_operation(
                            &operation,
                            format!("unrecoverable pending deletion: {error:#}"),
                        )
                        .await?;
                        continue;
                    }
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
                state => {
                    self.quarantine_deletion_operation(
                        &operation,
                        format!("unknown deletion state {state}"),
                    )
                    .await?;
                }
            }
        }
        match self
            .repositories
            .collection_repository()
            .has_pending_deletion_operations()
            .await
        {
            Ok(true) => {
                retry_needed = true;
                isolation_complete = false;
            }
            Ok(false) => {}
            Err(error) => critical_failures.push(format!(
                "failed to inspect pending deletion operations: {error:#}"
            )),
        }

        let replacement_operations = self
            .repositories
            .collection_repository()
            .get_replacement_operations()
            .await?;
        retry_needed |= replacement_operations.len() >= RECOVERY_BATCH_LIMIT;
        for operation in replacement_operations {
            if operation.state == "pending"
                && self
                    .is_replacement_owned_and_unexpired(&operation.operation_id)
                    .await
            {
                retry_needed = true;
                continue;
            }
            if !matches!(operation.state.as_str(), "pending" | "committed" | "rollback_cleanup") {
                self.quarantine_replacement_operation(
                    &operation,
                    format!("unknown replacement state {}", operation.state),
                )
                .await?;
                continue;
            }
            if let Err(error) = Self::replacement_previous_state(&operation) {
                self.quarantine_replacement_operation(
                    &operation,
                    format!("invalid replacement previous state: {error:#}"),
                )
                .await?;
                continue;
            }
            let backup_entries = match self.replacement_backup_state(&operation) {
                Ok(entries) => entries,
                Err(error) => {
                    self.quarantine_replacement_operation(
                        &operation,
                        format!("unsafe replacement backups: {error:#}"),
                    )
                    .await?;
                    continue;
                }
            };
            if operation.state == "pending" {
                if let Err(error) =
                    validate_pending_replacement_backups_recoverable(&backup_entries)
                {
                    self.quarantine_replacement_operation(
                        &operation,
                        format!("unrecoverable pending replacement: {error:#}"),
                    )
                    .await?;
                    continue;
                }
            }
            let result = match operation.state.as_str() {
                "pending" => {
                    let _operation_guard = self
                        .replacement_operation_coordinator
                        .acquire(&operation.operation_id)
                        .await;
                    self.rollback_collection_element_replacement_locked(&operation.operation_id)
                        .await
                        .map(|_| ())
                }
                "committed" => {
                    self.finish_committed_replacement_recovery(&operation.operation_id)
                        .await
                }
                "rollback_cleanup" => {
                    match self.finish_rollback_backup_cleanup(&operation).await {
                        Ok(true) => Ok(()),
                        Ok(false) => { retry_needed = true; Ok(()) }
                        Err(error) => Err(error),
                    }
                }
                _ => unreachable!("replacement state was validated above"),
            };
            if let Err(error) = result {
                if operation.state != "pending" {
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
        match self
            .repositories
            .collection_repository()
            .has_pending_replacement_operations()
            .await
        {
            Ok(true) => {
                retry_needed = true;
                isolation_complete = false;
            }
            Ok(false) => {}
            Err(error) => critical_failures.push(format!(
                "failed to inspect pending replacement operations: {error:#}"
            )),
        }

        if critical_failures.is_empty() {
            Ok(RecoveryCycleResult {
                retry_needed,
                isolation_complete,
            })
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
            let generation = request_recovery_cycle(&self.game_mutation_context.recovery_gate);
            match tokio::time::timeout(
                Duration::from_secs(3),
                wait_for_recovery_generation(&self.game_mutation_context.recovery_gate, generation),
            )
            .await
            {
                Ok(RecoveryCycleOutcome::Success(RecoveryCycleResult {
                    isolation_complete: true,
                    ..
                })) => return,
                Ok(RecoveryCycleOutcome::Success(RecoveryCycleResult {
                    isolation_complete: false,
                    ..
                })) => {
                    last_error = Some(
                        "persistence recovery has more journal batches to process".to_string(),
                    );
                }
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
        if !claim_recovery_worker(&self.game_mutation_context.recovery_gate) {
            return;
        }
        let this = self.clone();
        let gate = Arc::clone(&self.game_mutation_context.recovery_gate);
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
        request_recovery_cycle(&self.game_mutation_context.recovery_gate);
    }

    pub(crate) fn mark_recovery_required(&self) {
        mark_recovery_gate_required(&self.game_mutation_context.recovery_gate);
        self.ensure_recovery_worker_started();
    }

    pub(crate) fn ensure_recovery_ready(&self) -> anyhow::Result<()> {
        ensure_recovery_gate_ready(&self.game_mutation_context.recovery_gate)
    }

    pub(crate) fn ensure_registration_idle(&self, game_id: i32) -> anyhow::Result<()> {
        if self.pause_manager.has_session(game_id) {
            anyhow::bail!("GAME_REGISTRATION_BUSY: ゲームの起動・計測・保存が終わってから変更してください");
        }
        Ok(())
    }

    pub async fn play_game_and_track(
        &self,
        handle: Arc<AppHandle>,
        element_id: i32,
        upscale_once: bool,
    ) -> anyhow::Result<()> {
        use crate::interface::logic::focus_tracking_game;

        if self.pause_manager.is_shutting_down() {
            anyhow::bail!("アプリの終了処理中です");
        }
        if self.pause_manager.has_session(element_id) {
            focus_tracking_game(&self.pause_manager, element_id);
            return self.recheck_uncertain_launch(handle, element_id).await;
        }

        let requested_at = Instant::now();
        let game_guards = self.acquire_game_mutations([element_id]).await?;
        let element = self.get_element_by_element_id(&Id::new(element_id)).await?;
        let Some((owner, owner_guard)) = self.pause_manager.begin_tracking(element_id) else {
            drop(game_guards);
            focus_tracking_game(&self.pause_manager, element_id);
            self.pause_manager.request_uncertain_probe(element_id);
            return Ok(());
        };
        drop(owner_guard);
        drop(game_guards);
        crate::interface::logic::prepare_pause_overlay((*handle).clone());
        self.launch_reserved(handle, element, element_id, owner, false, requested_at, upscale_once).await
    }

    async fn recheck_uncertain_launch(&self, handle: Arc<AppHandle>, game_id: i32) -> anyhow::Result<()> {
        use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
        let Some(previous) = self.pause_manager.uncertain_owner(game_id) else {
            return Ok(());
        };
        let element = self.get_element_by_element_id(&Id::new(game_id)).await?;
        let path = registered_launch_path(&element)?;
        if let Some(running) =
            probe_registered_process_for_owner(path, true, self.pause_manager.store_launch_scope(previous), Some((&self.pause_manager, previous))).await?
        {
            self.attach_running_game(handle, game_id, previous, running);
            return Ok(());
        }
        self.pause_manager.request_uncertain_probe(game_id);
        let Some(confirmation) = self.pause_manager.begin_retry_confirmation(previous) else {
            return Ok(());
        };
        let (confirmed, result) = tokio::sync::oneshot::channel();
        handle.dialog().message("前回の起動要求が残っている可能性があります。公式ランチャーの認証や更新が終わっていることを確認し、もう一度起動しますか？")
            .title("ゲームの起動を再試行")
            .kind(MessageDialogKind::Warning)
            .ok_button_label("再試行")
            .cancel_button_label("キャンセル")
            .show(move |accepted| { let _ = confirmed.send(accepted); });
        if !result.await.unwrap_or(false) {
            return Ok(());
        }
        // Keep registration stable while resolving the approved retry. The new
        // reservation receives a new owner, invalidating every old observer.
        let requested_at = Instant::now();
        let guards = self.acquire_game_mutations([game_id]).await?;
        let current = self.get_element_by_element_id(&Id::new(game_id)).await?;
        let current_path = registered_launch_path(&current)?;
        if current_path != path {
            return Ok(());
        }
        if let Some(running) = probe_registered_process_for_owner(
            current_path, true, self.pause_manager.store_launch_scope(previous), Some((&self.pause_manager, previous)),
        ).await? {
            drop(guards);
            self.attach_running_game(handle, game_id, previous, running);
            return Ok(());
        }
        let Some(owner) = self.pause_manager.reserve_retry(&confirmation) else {
            return Ok(());
        };
        drop(guards);
        drop(confirmation);
        self.launch_reserved(handle, current, game_id, owner, true, requested_at, false).await
    }

    fn monitor_for(&self, handle: Arc<AppHandle>, game_id: i32, owner: TrackingOwner) -> Arc<GameProcessMonitor<R>> {
        Arc::new(GameProcessMonitor::new(handle, self.clone(), self.repositories.clone(), self.pause_manager.clone(), game_id, owner))
    }

    fn attach_running_game(&self, handle: Arc<AppHandle>, game_id: i32, owner: TrackingOwner, running: super::game_tracker::ProcessLaunch) {
        let monitor = self.monitor_for(handle.clone(), game_id, owner);
        let manager = self.pause_manager.clone();
        tauri::async_runtime::spawn(async move {
            use futures::FutureExt;
            let tracking = std::panic::AssertUnwindSafe(async {
                if let Some((tree, started_at, _)) = monitor.find_game_process(running, &ProcessSearchConfig::default()).await {
                    crate::interface::logic::focus_tracking_game(&manager, game_id);
                    monitor.monitor_process(tree, started_at, false).await;
                }
            });
            if tracking.catch_unwind().await.is_err() {
                monitor.handle_tracking_failure().await;
            }
        });
    }

    async fn launch_reserved(
        &self, handle: Arc<AppHandle>, element: CollectionElement, element_id: i32, owner: TrackingOwner, confirmed_retry: bool,
        requested_at: Instant,
        upscale_once: bool,
    ) -> anyhow::Result<()> {
        use crate::interface::logic::focus_tracking_game;
        let _ = handle.emit("tracking-state-changed", ());
        let this = self.clone();
        supervise_game_launch(|accepted| async move {
            let monitor = this.monitor_for(handle.clone(), element_id, owner);
            let session = owner.session_id();
            log::info!("Launch reserved session={session} retry={confirmed_retry} request_ms={}", requested_at.elapsed().as_millis());
            let launch = std::panic::AssertUnwindSafe(async {
                anyhow::ensure!(!this.pause_manager.is_shutting_down(), "アプリの終了処理中です");
                let path = registered_launch_path(&element)?;
                std::fs::metadata(path).inspect_err(|error| {
                    log::info!("Launch path unavailable session={session} kind={:?}", error.kind());
                })?;
                let probe = Instant::now();
                if let Some(existing) = probe_registered_process_for_owner(
                    path, confirmed_retry, this.pause_manager.store_launch_scope(owner), Some((&this.pause_manager, owner)),
                ).await? {
                    return Ok(LaunchResult::Local(existing));
                }
                log::info!("Launch probe complete session={session} probe_ms={} request_ms={}",
                    probe.elapsed().as_millis(), requested_at.elapsed().as_millis());
                anyhow::ensure!(!this.pause_manager.is_shutting_down(), "アプリの終了処理中です");
                launch_game(&handle, &element, &this.pause_manager, owner, requested_at).await
            });
            use futures::FutureExt;
            let result = launch.catch_unwind().await.unwrap_or_else(|_| {
                Err(anyhow::anyhow!("LAUNCH_RESULT_UNCERTAIN: 前回の起動要求が残っている可能性があります"))
            });
            let handed_off = Instant::now();
            let outcome = match &result {
                Ok(LaunchResult::Local(ProcessLaunch::Existing { .. })) => "existing",
                Ok(LaunchResult::Local(_)) => "dispatched",
                Ok(LaunchResult::InternetShortcut | LaunchResult::UntrackedStore(_)) => "untracked",
                Err(error) if error.is::<crate::domain::dmm_shortcut::StoreShortcutRequired>() => "shortcut_required",
                Err(_) => "error",
            };
            log::info!("Launch result session={session} outcome={outcome} request_ms={}",
                (handed_off - requested_at).as_millis());
            let launch = match result {
                Ok(LaunchResult::Local(launch)) => {
                    let dmm_wait_until = matches!(&launch, ProcessLaunch::VerifiedExecutable { exact_body: true, .. })
                        .then(|| Instant::now() + ProcessSearchConfig::default().search_timeout + LATE_DISCOVERY_LIMIT);
                    this.pause_manager.start_discovery(owner, dmm_wait_until);
                    let _ = handle.emit("tracking-state-changed", ());
                    let _ = accepted.send(Ok(()));
                    launch
                }
                Ok(launch) => {
                    if let LaunchResult::UntrackedStore(code) = launch {
                        let _ = handle.emit("game-launch-notice", (element_id, code));
                        this.pause_manager.mark_uncertain(owner, Instant::now() + ProcessSearchConfig::default().search_timeout + LATE_DISCOVERY_LIMIT);
                    } else {
                        if let Ok(_guard) = this.acquire_game_mutations([element_id]).await {
                            let _ = this.repositories.collection_repository()
                                .update_element_last_play_at_by_id(&Id::new(element_id), Local::now())
                                .await;
                        }
                        this.pause_manager.finish_tracking_if_owner(owner);
                    }
                    let _ = handle.emit("tracking-state-changed", ());
                    let _ = accepted.send(Ok(()));
                    return;
                }
                Err(error) => {
                    let pending = this.pause_manager.pending_dmm_discovery(owner);
                    if let Some((_, until)) = &pending {
                        this.pause_manager.mark_uncertain(owner, *until);
                    } else if error.to_string().starts_with("LAUNCH_RESULT_UNCERTAIN") {
                        this.pause_manager.mark_uncertain(owner, Instant::now() + ProcessSearchConfig::default().search_timeout + LATE_DISCOVERY_LIMIT);
                    } else if confirmed_retry && (this.pause_manager.store_launch_scope(owner).is_some()
                        || error.to_string().starts_with("LAUNCH_SCOPE_UNAVAILABLE")
                        || error.to_string().starts_with("LAUNCH_CANDIDATE_AMBIGUOUS")) {
                        this.pause_manager.mark_uncertain(owner, Instant::now());
                    } else {
                        this.pause_manager.finish_tracking_if_owner(owner);
                    }
                    let _ = handle.emit("tracking-state-changed", ());
                    let _ = accepted.send(Err(error));
                    let Some((path, until)) = pending else { return };
                    ProcessLaunch::ResumeDmm { path, until }
                }
            };
            let waits_for_window = matches!(&launch,
                ProcessLaunch::VerifiedExecutable { exact_body: true, .. } | ProcessLaunch::ResumeDmm { .. });
            let tracking = std::panic::AssertUnwindSafe(async {
                if let Some((tree, started_at, already_running)) =
                    monitor.find_game_process(launch, &ProcessSearchConfig::default()).await
                {
                    let detected = if waits_for_window { "game_window" } else { "process" };
                    log::info!("Launch detected session={session} target={detected} result_to_detection_ms={}",
                        handed_off.elapsed().as_millis());
                    if already_running {
                        focus_tracking_game(&this.pause_manager, element_id);
                    }
                    monitor.monitor_process(tree, started_at, upscale_once).await;
                } else {
                    log::info!("Launch discovery ended session={session} no_detection_ms={}", handed_off.elapsed().as_millis());
                }
            });
            if tracking.catch_unwind().await.is_err() {
                monitor.handle_tracking_failure().await;
            }
        }).await?
    }

    #[allow(dead_code)]
    pub async fn upsert_collection_element(
        &self,
        source: &NewCollectionElement,
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        let _game_guards = self.acquire_game_mutations([source.id.value]).await?;
        self.upsert_collection_element_unchecked(source).await
    }

    pub(crate) async fn upsert_collection_element_unchecked(
        &self,
        source: &NewCollectionElement,
    ) -> anyhow::Result<()> {
        // Replacement owns its suppression for the lifetime of the journal.
        let _presence_guard = (!self.pause_manager.presence_registration(source.id.value).1)
            .then(|| self.pause_manager.changing_presence_registration(&[source.id.value]));
        self.repositories
            .collection_repository()
            .upsert_collection_element(source)
            .await?;
        Ok(())
    }

    pub(crate) async fn register_game_unchecked(
        &self,
        handle: &Arc<AppHandle>,
        registration: &GameRegistration,
        urls: Vec<String>,
    ) -> anyhow::Result<()> {
        let dirs = CollectionImageDirs::new(handle);
        run_collection_registration_steps(
            self.upsert_collection_element_unchecked(&registration.element),
            registration.save_images(handle, &dirs, urls),
            self.upsert_collection_element_thumbnail_size_unchecked(
                &dirs,
                &registration.element.id,
            ),
        )
        .await
    }

    async fn upsert_collection_element_thumbnail_size(
        &self,
        dirs: &CollectionImageDirs,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        let _game_guards = self.acquire_game_mutations([id.value]).await?;
        self.upsert_collection_element_thumbnail_size_unchecked(dirs, id)
            .await
    }

    pub(crate) async fn upsert_collection_element_thumbnail_size_unchecked(
        &self,
        dirs: &CollectionImageDirs,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        let thumbnail_path = dirs.thumbnail(id);
        let (permit, dimensions) =
            run_bounded_blocking_thumbnail_task(self.thumbnail_size_slots.clone(), move || {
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

    async fn concurrency_upsert_collection_element_thumbnail_size_with_mode(
        &self,
        dirs: &CollectionImageDirs,
        ids: Vec<Id<CollectionElement>>,
        unchecked: bool,
    ) -> anyhow::Result<()> {
        use futures::StreamExt as _;

        futures::stream::iter(ids)
            .map(move |id| async move {
                if unchecked {
                    self.upsert_collection_element_thumbnail_size_unchecked(dirs, &id)
                        .await
                } else {
                    self.upsert_collection_element_thumbnail_size(dirs, &id)
                        .await
                }
            })
            .buffer_unordered(THUMBNAIL_SIZE_CONCURRENCY)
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
    #[allow(dead_code)]
    pub async fn upsert_collection_elements(
        &self,
        source: &[NewCollectionElement],
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        for v in source.iter() {
            let _game_guards = self.acquire_game_mutations([v.id.value]).await?;
            self.upsert_collection_element_unchecked(v).await?;
        }
        Ok(())
    }

    pub(crate) async fn register_scanned_games_unchecked(
        &self,
        handle: &Arc<AppHandle>,
        games: &[GameRegistration],
        mut urls: HashMap<i32, String>,
    ) -> anyhow::Result<()> {
        let dirs = CollectionImageDirs::new(handle);
        let mut tasks = Vec::with_capacity(games.len());
        for game in games {
            let candidates = urls.remove(&game.element.id.value).into_iter().collect();
            tasks.push(game.save_images(handle, &dirs, candidates));
        }
        let results = super::file::settle_bounded_in_order(tasks, THUMBNAIL_SIZE_CONCURRENCY).await;
        // Settle all writers before releasing the batch's per-game mutation guards.
        let mut thumbnails = Vec::new();
        for (game, result) in games.iter().zip(results) {
            if result? {
                thumbnails.push(game.element.id.clone());
            }
        }
        for game in games {
            self.upsert_collection_element_unchecked(&game.element)
                .await?;
        }
        self.concurrency_upsert_collection_element_thumbnail_size_with_mode(&dirs, thumbnails, true)
            .await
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
        discord_approval: Option<&str>,
        icon_existed: bool,
        thumbnail_existed: bool,
    ) -> anyhow::Result<()> {
        if let Some(previous) = previous {
            self.repositories
                .collection_repository()
                .restore_collection_element_registration(previous, discord_approval)
                .await?;
        } else if self
            .repositories
            .collection_repository()
            .get_collection_element_registration(id)
            .await?
            .is_some()
        {
            self.delete_collection_element_by_id_unchecked(handle, id)
                .await?;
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
        let _game_guards = self.acquire_game_mutations([id.value]).await?;
        let _presence_guard = self.pause_manager.changing_presence_registration(&[id.value]);
        let save_icon_path = get_icon_path(handle, id);
        fs::copy(path, save_icon_path)?;
        Ok(())
    }

    pub async fn delete_collection_element_by_id(
        &self,
        handle: &Arc<AppHandle>,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        let _game_guards = self.acquire_game_mutations([id.value]).await?;
        self.ensure_registration_idle(id.value)?;
        self.delete_collection_element_by_id_unchecked(handle, id)
            .await
    }

    async fn delete_collection_element_by_id_unchecked(
        &self,
        handle: &Arc<AppHandle>,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        let _presence_guard = (!self.pause_manager.presence_registration(id.value).1)
            .then(|| self.pause_manager.changing_presence_registration(&[id.value]));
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

        // The durable journal, not Drop, owns recovery across the DB commit await.
        staged_files.mark_committed();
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
        replacement_operation_id: Option<&str>,
    ) -> anyhow::Result<()> {
        let detail_ids = details
            .iter()
            .map(|detail| detail.collection_element_id.value)
            .collect::<Vec<_>>();
        let _operation_guard;
        if let Some(operation_id) = replacement_operation_id {
            _operation_guard = Some(
                self.replacement_operation_coordinator
                    .acquire(operation_id)
                    .await,
            );
            let target_id = self
                .active_replacements
                .lock()
                .await
                .get(operation_id)
                .map(|replacement| replacement.target_id)
                .ok_or_else(|| anyhow::anyhow!("Replacement operation is no longer active"))?;
            ensure_replacement_details_target(target_id, detail_ids)?;
        } else {
            _operation_guard = None;
            let _mutation_guards = self.acquire_game_mutations(detail_ids).await?;
            let missing_ids = self
                .repositories
                .collection_repository()
                .get_not_registered_detail_element_ids()
                .await?
                .into_iter()
                .map(|id| id.value)
                .collect::<HashSet<_>>();
            let details = details
                .into_iter()
                .filter(|detail| missing_ids.contains(&detail.collection_element_id.value))
                .collect();
            return self
                .repositories
                .collection_repository()
                .create_element_details(details)
                .await;
        }
        self.repositories
            .collection_repository()
            .create_element_details(details)
            .await
    }

    #[allow(dead_code)]
    pub async fn update_element_last_play_at(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        let _game_guards = self.acquire_game_mutations([id.value]).await?;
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
        let _game_guards = self.acquire_game_mutations([id.value]).await?;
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
        let _game_guards = self.acquire_game_mutations([id.value]).await?;
        self.repositories
            .collection_repository()
            .update_element_play_status_by_id(id, play_status)
            .await?;
        Ok(())
    }

    pub async fn update_play_status_batch(
        &self,
        ids: &[i32],
        play_status: i32,
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        anyhow::ensure!(
            (1..=64).contains(&ids.len()),
            "一度に更新できる作品は1〜64件です"
        );
        anyhow::ensure!((0..=3).contains(&play_status), "プレイ状況が不正です");
        let _guards = self.acquire_game_mutations(ids.iter().copied()).await?;
        self.repositories
            .collection_repository()
            .update_play_status_batch(ids, play_status)
            .await
    }

    pub async fn adjust_untracked_play_time_seconds(
        &self,
        handle: &Arc<AppHandle>,
        id: &Id<CollectionElement>,
        seconds: i32,
    ) -> anyhow::Result<i32> {
        self.ensure_recovery_ready()?;
        let _game_guards = self.acquire_game_mutations([id.value]).await?;
        if seconds == 0 {
            return Ok(0);
        }

        self.repositories
            .collection_repository()
            .get_collection_element_registration(id)
            .await?
            .ok_or(UseCaseError::CollectionElementIsNotFound)?;

        let applied_seconds = self
            .repositories
            .collection_repository()
            .apply_play_time_update(
                id,
                PlayTimeUpdate {
                    operation_id: None,
                    retain_operation_marker: false,
                    total_delta_seconds: seconds,
                    first_play_at_if_null: None,
                    last_play_at: None,
                    daily_increments: Vec::new(),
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

    pub(crate) async fn pending_game_images(&self) -> anyhow::Result<Vec<PendingGameImages>> {
        self.ensure_recovery_ready()?;
        let ids = self
            .repositories
            .collection_repository()
            .get_registered_game_ids()
            .await?;
        let root = PathBuf::from(&self.save_root_dir);
        Ok(tokio::task::spawn_blocking(move || pending_images(&root, ids)).await?)
    }

    pub(crate) async fn repair_game_images<F, Fut>(
        &self,
        id: i32,
        urls: Vec<String>,
        sidecar: F,
    ) -> anyhow::Result<bool>
    where
        F: FnOnce(String, String) -> Fut,
        Fut: Future<Output = anyhow::Result<()>>,
    {
        self.ensure_recovery_ready()?;
        let id = Id::new(id);
        let Some(before) = self.get_collection_element_registration(&id).await? else {
            return Ok(false);
        };
        let repair = ImageRepair::fetch(
            PathBuf::from(&self.save_root_dir),
            before.clone(),
            urls,
            sidecar,
        )
        .await?;

        // Do not hold a launch/deletion lock during extraction or network I/O.
        let _guards = self.acquire_game_mutations([id.value]).await?;
        let Some(current) = self.get_collection_element_registration(&id).await? else {
            return Ok(false);
        };
        if current.exe_path != before.exe_path || current.lnk_path != before.lnk_path {
            return Ok(false);
        }
        let result = tokio::task::spawn_blocking(move || {
            let thumbnail = repair.thumbnail.clone();
            repair
                .publish()
                .map(|changed| changed.then(|| image::image_dimensions(thumbnail)))
        })
        .await??;
        let Some(dimensions) = result else {
            return Ok(false);
        };
        if let Some((width, height)) = checked_thumbnail_dimensions(dimensions) {
            self.repositories
                .collection_repository()
                .upsert_collection_element_thumbnail_size(&id, width, height)
                .await?;
        } else {
            self.touch_element_unchecked(&id).await?;
        }
        Ok(true)
    }

    pub async fn get_all_elements(
        &self,
        dirs: &CollectionImageDirs,
    ) -> anyhow::Result<Vec<CollectionElement>> {
        run_thumbnail_size_backfill(
            &self.thumbnail_size_backfill_lock,
            || {
                self.repositories
                    .collection_repository()
                    .get_null_thumbnail_size_element_ids()
            },
            |null_size_ids| {
                self.concurrency_upsert_collection_element_thumbnail_size_with_mode(
                    dirs,
                    null_size_ids,
                    false,
                )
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

    #[allow(dead_code)]
    pub async fn touch_element(&self, id: &Id<CollectionElement>) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        let _game_guards = self.acquire_game_mutations([id.value]).await?;
        self.touch_element_unchecked(id).await
    }

    pub(crate) async fn touch_element_unchecked(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        self.repositories.collection_repository().touch(id).await
    }

    pub async fn get_app_setting(&self, key: String) -> anyhow::Result<Option<String>> {
        self.repositories
            .collection_repository()
            .get_app_setting(key)
            .await
    }

    pub async fn set_app_setting(&self, key: String, value: Option<String>) -> anyhow::Result<()> {
        use crate::infrastructure::repositoryimpl::collection::{DISCORD_ENABLED, DISCORD_GUARD};
        anyhow::ensure!(key != DISCORD_ENABLED && key != DISCORD_GUARD, "Discord設定は専用の設定から変更してください");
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
        self.ensure_recovery_ready()?;
        let _game_guards = self
            .acquire_game_mutations([cache.collection_element_id])
            .await?;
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
        self.get_game_screenshots_with_lock(game_id).await
    }

    async fn get_game_screenshots_with_lock(
        &self,
        game_id: i32,
    ) -> anyhow::Result<Vec<Screenshot>> {
        let guards = self.acquire_game_mutations([game_id]).await?;
        let screenshots = self
            .repositories
            .screenshot_repository()
            .get_by_game_id(&Id::new(game_id))
            .await?;

        drop(guards);
        Ok(self.screenshot_paths(screenshots))
    }

    fn screenshot_paths(&self, mut screenshots: Vec<Screenshot>) -> Vec<Screenshot> {
        // Both paths are deterministic. Only the visible images may need a cache repair.
        for shot in &mut screenshots {
            let filename = &shot.filename;
            shot.thumbnail_filename = Some(
                get_screenshot_thumbnail_path(&self.save_root_dir, shot.game_id, filename)
                    .to_string_lossy()
                    .into_owned(),
            );
            shot.filename = get_screenshot_file_path(&self.save_root_dir, shot.game_id, filename)
                .to_string_lossy()
                .into_owned();
        }
        screenshots
    }

    pub async fn get_screenshot_game_names(&self) -> anyhow::Result<Vec<(i32, String, String)>> {
        self.repositories
            .screenshot_repository()
            .get_game_names()
            .await
    }

    pub async fn get_all_screenshots(
        &self,
        _handle: &Arc<AppHandle>,
    ) -> anyhow::Result<Vec<Screenshot>> {
        self.get_all_screenshots_with_locks().await
    }

    async fn get_all_screenshots_with_locks(&self) -> anyhow::Result<Vec<Screenshot>> {
        let repository = self.repositories.screenshot_repository();
        let mut locked_ids: HashSet<_> = repository.get_game_ids().await?.into_iter().collect();
        loop {
            let guards = self
                .acquire_game_mutations(locked_ids.iter().copied())
                .await?;
            // A game may have been added or replaced while acquiring the locks.
            let screenshots = repository.get_all().await?;
            drop(guards);
            let previous_count = locked_ids.len();
            locked_ids.extend(screenshots.iter().map(|shot| shot.game_id));
            if previous_count == locked_ids.len() {
                return Ok(self.screenshot_paths(screenshots));
            }
        }
    }

    pub async fn repair_screenshot_thumbnail(
        &self,
        game_id: i32,
        screenshot_id: i32,
    ) -> anyhow::Result<Option<String>> {
        let guards = self.acquire_game_mutations([game_id]).await?;
        let shot = self
            .repositories
            .screenshot_repository()
            .get_by_id(screenshot_id)
            .await?;
        let Some(shot) = shot.filter(|shot| shot.game_id == game_id) else {
            return Ok(None);
        };
        let root = self.save_root_dir.clone();
        let (_, result) =
            run_bounded_blocking_thumbnail_task(self.thumbnail_size_slots.clone(), move || {
                // If the caller closes the window, the worker must still serialize with deletion.
                let _guards = guards;
                ensure_screenshot_thumbnail(&root, game_id, &shot.filename)
            })
            .await?;
        result
    }

    pub async fn import_screenshot(
        &self,
        handle: &Arc<AppHandle>,
        game_id: i32,
        file_path: String,
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        let _game_guards = self.acquire_game_mutations([game_id]).await?;
        self.import_screenshot_unchecked(handle, game_id, file_path)
            .await
    }

    async fn import_screenshot_unchecked(
        &self,
        handle: &Arc<AppHandle>,
        game_id: i32,
        file_path: String,
    ) -> anyhow::Result<()> {
        let save_root_dir = self.save_root_dir.clone();
        let imported = tokio::task::spawn_blocking(move || {
            import_screenshot_copy(&save_root_dir, game_id, Path::new(&file_path))
        }).await??;
        if let Err(error) = self.repositories.screenshot_repository()
            .insert(&Id::new(game_id), &imported.filename).await
        {
            imported.remove_created_files();
            return Err(error);
        }
        let _ = handle.emit("screenshots-updated", game_id);
        Ok(())
    }

    pub(crate) async fn register_screenshot_file_unchecked(
        &self,
        handle: &Arc<AppHandle>,
        game_id: i32,
        filename: &str,
        thumbnail: Option<Vec<u8>>,
    ) -> anyhow::Result<Option<String>> {
        // Keep the original capture recoverable on a DB error. Only publish
        // a thumbnail and notify listeners once the row has committed.
        let mut shot = self
            .repositories
            .screenshot_repository()
            .insert(&Id::new(game_id), filename)
            .await?;
        let preview = thumbnail.and_then(|jpeg| {
            let path = get_screenshot_thumbnail_path(&self.save_root_dir, game_id, filename);
            match publish_screenshot_thumbnail(&path, &jpeg) {
                Ok(()) => Some(path.to_string_lossy().into_owned()),
                Err(error) => {
                    log::warn!("Failed to publish screenshot preview: {error}");
                    None
                }
            }
        });
        // A capture can be added to an open gallery without fetching the whole game again.
        shot.filename = get_screenshot_file_path(&self.save_root_dir, game_id, filename)
            .to_string_lossy()
            .into_owned();
        shot.thumbnail_filename = preview.clone();
        let _ = handle.emit("screenshots-updated", shot);
        Ok(preview)
    }

    pub async fn delete_screenshot(
        &self,
        _handle: &Arc<AppHandle>,
        screenshot_id: i32,
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        run_with_screenshot_delete_slot(self.screenshot_delete_slots.clone(), || {
            self.delete_screenshot_inner(_handle, screenshot_id, false)
        })
        .await
    }

    async fn delete_screenshot_inner(
        &self,
        _handle: &Arc<AppHandle>,
        screenshot_id: i32,
        is_batch: bool,
    ) -> anyhow::Result<()> {
        // Get screenshot details
        let screenshot = self
            .repositories
            .screenshot_repository()
            .get_by_id(screenshot_id)
            .await?
            .ok_or(anyhow::anyhow!("Screenshot not found"))?;
        let _game_guards = if is_batch {
            self.game_mutation_context
                .acquire_for_screenshot_batch(screenshot.game_id)
                .await?
        } else {
            self.acquire_game_mutations([screenshot.game_id]).await?
        };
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

        // COMMIT can finish before this future is polled again. Never resurrect originals
        // in Drop; recovery reads the pending/committed state from the durable journal.
        staged_files.mark_committed();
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
        let _ = _handle.emit("screenshots-updated", game_id);

        Ok(())
    }

    pub async fn delete_screenshots(
        &self,
        handle: &Arc<AppHandle>,
        screenshot_ids: Vec<i32>,
    ) -> anyhow::Result<()> {
        run_screenshot_delete_batch(screenshot_ids, |screenshot_id| {
            run_with_screenshot_delete_slot(self.screenshot_delete_slots.clone(), move || {
                self.delete_screenshot_inner(handle, screenshot_id, true)
            })
        })
        .await
    }

    pub async fn update_screenshots_order(
        &self,
        updates: Vec<(i32, i32)>, // Vec<(id, order_index)>
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        let mut game_ids = Vec::new();
        for (screenshot_id, _) in &updates {
            if let Some(screenshot) = self
                .repositories
                .screenshot_repository()
                .get_by_id(*screenshot_id)
                .await?
            {
                game_ids.push(screenshot.game_id);
            }
        }
        let _game_guards = self.acquire_game_mutations(game_ids).await?;
        self.repositories
            .screenshot_repository()
            .update_orders(&updates)
            .await
    }

    async fn reserve_explicit_registration_change(&self, id: &Id<CollectionElement>, replacement: Option<&str>) -> anyhow::Result<Option<UncertainRegistration<'_>>> {
        if !self.pause_manager.has_session(id.value) {
            return Ok(None);
        }
        let owner = self.pause_manager.uncertain_owner(id.value)
            .ok_or_else(|| anyhow::anyhow!("GAME_REGISTRATION_BUSY: ゲームの起動・計測・保存が終わってから変更してください"))?;
        let element = self.get_element_by_element_id(id).await?;
        let path = registered_launch_path(&element)?;
        let change = self.pause_manager.begin_uncertain_registration(owner)
            .ok_or_else(|| anyhow::anyhow!("GAME_REGISTRATION_BUSY: 起動状態が切り替わりました"))?;
        let missing = is_internet_shortcut(path) && matches!(Path::new(path).try_exists(), Ok(false));
        let observation = if missing {
            Err(anyhow::anyhow!("LAUNCH_SCOPE_UNAVAILABLE: 元のショートカットが消失しています"))
        } else {
            probe_registered_process(path, true, self.pause_manager.store_launch_scope(owner)).await
        };
        match observation {
            Ok(None) => {}
            Ok(Some(_)) => anyhow::bail!("GAME_REGISTRATION_BUSY: ゲーム本体が起動中です"),
            Err(error) if error.to_string().starts_with("LAUNCH_SCOPE_UNAVAILABLE") => {
                let replacement = replacement.filter(|file| Path::new(file).is_file()).ok_or(error)?;
                anyhow::ensure!(self.pause_manager.uncertainty_expired(owner),
                    "GAME_REGISTRATION_BUSY: 前回の外部起動が落ち着いてから別の起動先を設定してください");
                anyhow::ensure!(probe_registered_process(replacement, true, None).await?.is_none(),
                    "GAME_REGISTRATION_BUSY: 新しいパスのゲームが起動中です");
            }
            Err(error) => return Err(error),
        }
        Ok(Some(change))
    }

    pub async fn update_collection_element_path(
        &self,
        id: &Id<CollectionElement>,
        path: String,
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        let _game_guards = self.acquire_game_mutations([id.value]).await?;
        let reservation = self.reserve_explicit_registration_change(id, Some(&path)).await?;
        if reservation.is_some() {
            let old = self.get_element_by_element_id(id).await?;
            let previous = registered_launch_path(&old)?;
            let same = previous.eq_ignore_ascii_case(&path)
                || fs::canonicalize(previous).ok().is_some_and(|old| fs::canonicalize(&path).ok() == Some(old));
            anyhow::ensure!(!same, "GAME_REGISTRATION_BUSY: 前回の起動先と同じパスです");
        }
        let is_shortcut = path.to_ascii_lowercase().ends_with(".lnk") || is_internet_shortcut(&path);
        let (exe_path, lnk_path) = if is_shortcut {
            (None, Some(path))
        } else {
            (Some(path), None)
        };
        let _presence_guard = self.pause_manager.changing_presence_registration(&[id.value]);
        self.repositories
            .collection_repository()
            .update_collection_element_path(id, exe_path, lnk_path)
            .await?;
        if let Some(reservation) = reservation {
            reservation.commit();
        }
        Ok(())
    }

    pub async fn delete_collection_element_logical(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        self.ensure_recovery_ready()?;
        let _game_guards = self.acquire_game_mutations([id.value]).await?;
        let reservation = self.reserve_explicit_registration_change(id, None).await?;
        let _presence_guard = self.pause_manager.changing_presence_registration(&[id.value]);
        self.repositories
            .collection_repository()
            .update_collection_element_path(id, None, None)
            .await?;
        if let Some(reservation) = reservation {
            reservation.commit();
        }
        Ok(())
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

    #[tokio::test]
    async fn registration_skips_size_only_when_no_thumbnail_was_saved() {
        run_collection_registration_steps(async { Ok(()) }, async { Ok(false) }, async {
            panic!("no thumbnail to measure")
        })
        .await
        .unwrap();
        let error =
            run_collection_registration_steps(async { Ok(()) }, async { Ok(true) }, async {
                anyhow::bail!("size database error")
            })
            .await
            .unwrap_err();
        assert_eq!(error.to_string(), "size database error");
    }

    #[tokio::test]
    async fn registration_propagates_required_local_write_failures_for_rollback() {
        let database_error = run_collection_registration_steps(
            async { anyhow::bail!("database error") },
            async { panic!("must persist before writing images") },
            async { panic!("must persist before writing dimensions") },
        )
        .await;
        assert!(database_error.is_err());
        let icon_error = run_collection_registration_steps(
            async { Ok(()) },
            async { anyhow::bail!("icon write failed") },
            async { panic!("registration will be rolled back") },
        )
        .await;
        assert!(icon_error.is_err());
    }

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
    fn rejected_finalization_restores_committed_staging_instead_of_reporting_success() {
        let root = TempDir::new("replacement-finalize-rejected");
        let original = root.0.join("old-game.png");
        fs::write(&original, b"old game").unwrap();
        let mut staged = StagedRemovals::prepare([original.clone()]).unwrap();
        staged.stage_all().unwrap();
        staged.mark_committed();

        let repository_result = Ok::<bool, anyhow::Error>(false);
        let result = match repository_result {
            Ok(true) => Ok(()),
            Ok(false) => {
                staged.restore().unwrap();
                Err(anyhow::anyhow!("replacement finalization lost ownership"))
            }
            Err(error) => Err(error),
        };

        assert!(result.is_err());
        assert_eq!(fs::read(original).unwrap(), b"old game");
    }

    #[test]
    fn deletion_cancel_at_commit_boundary_defers_to_journal_for_both_outcomes() {
        let root = TempDir::new("deletion-cancel-commit");
        for committed in [false, true] {
            let original = root.0.join(format!("{committed}.png"));
            fs::write(&original, b"image").unwrap();
            let mut staged = StagedRemovals::prepare([original.clone()]).unwrap();
            staged.stage_all().unwrap();
            let entries = staged.entries.clone();
            staged.mark_committed(); // ownership passes to durable journal before DB await
            drop(staged); // cancelled await must not restore a possibly committed deletion
            assert!(!original.exists());
            if committed {
                discard_staged_entries(&entries).unwrap();
                assert!(!original.exists());
            } else {
                restore_staged_entries(&entries).unwrap();
                assert_eq!(fs::read(&original).unwrap(), b"image");
            }
            assert!(entries.iter().all(|entry| !entry.staged.exists()));
        }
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
    async fn game_mutation_coordinator_serializes_operations_for_the_same_game() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let coordinator = Arc::new(GameMutationCoordinator::default());
        let active = Arc::new(AtomicUsize::new(0));
        let max_active = Arc::new(AtomicUsize::new(0));
        let mut tasks = Vec::new();
        for _ in 0..8 {
            let coordinator = coordinator.clone();
            let active = active.clone();
            let max_active = max_active.clone();
            tasks.push(tokio::spawn(async move {
                let _guard = coordinator.acquire_games([1]).await;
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

    #[tokio::test]
    async fn multi_game_mutations_sort_and_deduplicate_locks_without_deadlock() {
        let coordinator = Arc::new(GameMutationCoordinator::default());
        let first = coordinator.acquire_games([2, 1, 2]).await;
        assert_eq!(first.len(), 2);

        let waiting = {
            let coordinator = Arc::clone(&coordinator);
            tokio::spawn(async move { coordinator.acquire_games([1, 2]).await })
        };
        tokio::task::yield_now().await;
        assert!(!waiting.is_finished());

        drop(first);
        let second = tokio::time::timeout(Duration::from_secs(1), waiting)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(second.len(), 2);
    }

    #[tokio::test]
    async fn recovery_gate_is_rechecked_after_waiting_for_a_game_lock() {
        let context = Arc::new(GameMutationContext::default());
        context.recovery_gate.ready.store(true, Ordering::Release);
        let held = context.coordinator.acquire_games([1]).await;

        let waiting = {
            let context = Arc::clone(&context);
            tokio::spawn(async move { context.acquire([1]).await })
        };
        tokio::task::yield_now().await;
        assert!(!waiting.is_finished());

        mark_recovery_gate_required(&context.recovery_gate);
        drop(held);
        let result = tokio::time::timeout(Duration::from_secs(1), waiting)
            .await
            .unwrap()
            .unwrap();
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn startup_image_repair_preserves_game_data_and_discards_stale_outputs() {
        use crate::infrastructure::repositoryimpl::{driver::Db, repository::Repositories};
        use sqlx::{query, query_as, sqlite::SqlitePoolOptions};

        let root = TempDir::new("startup-repair");
        let dirs = CollectionImageDirs::prepare(&root.0);
        let exe = root.0.join("game.exe");
        fs::write(&exe, b"no embedded icon").unwrap();
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        query(
            "CREATE TABLE collection_elements (
                id INTEGER PRIMARY KEY, gamename TEXT, exe_path TEXT, lnk_path TEXT,
                install_at DATETIME, thumbnail_width INTEGER, thumbnail_height INTEGER,
                total_play_time_seconds INTEGER, play_status INTEGER, created_at TEXT
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        for id in 1..=3 {
            query(
                "INSERT INTO collection_elements VALUES
                    (?, '作品', ?, NULL, NULL, 1, 1, 3600, 2, '2024-01-01')",
            )
            .bind(id)
            .bind(exe.to_str().unwrap())
            .execute(&pool)
            .await
            .unwrap();
        }
        let repositories = Arc::new(Repositories::new(Db(Arc::new(pool.clone()))));
        let watcher =
            crate::usecase::screenshot_watcher::ScreenshotWatcher::new(repositories.clone());
        let collection = CollectionUseCase::new(
            root.0.to_string_lossy().into_owned(),
            repositories,
            Arc::new(PauseManager::new()),
            Arc::new(watcher),
        );
        collection
            .game_mutation_context
            .recovery_gate
            .ready
            .store(true, Ordering::Release);
        assert_eq!(collection.pending_game_images().await.unwrap().len(), 3);
        for id in 1..=3 {
            let repair = collection.repair_game_images(id, vec![], |_, dest| async {
                // A real edit or deletion must not be blocked by extraction.
                let _guard = collection.acquire_game_mutations([id]).await?;
                if id == 2 {
                    query("DELETE FROM collection_elements WHERE id = 2")
                        .execute(&pool)
                        .await?;
                } else if id == 3 {
                    query("UPDATE collection_elements SET exe_path = 'other.exe' WHERE id = 3")
                        .execute(&pool)
                        .await?;
                }
                image::RgbaImage::from_pixel(32, 32, image::Rgba([1, 2, 3, 255])).save(dest)?;
                Ok(())
            });
            let changed = tokio::time::timeout(Duration::from_secs(5), repair)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(changed, id == 1);
            for path in [dirs.icon(&Id::new(id)), dirs.thumbnail(&Id::new(id))] {
                assert_eq!(Path::new(&path).exists(), id == 1);
            }
        }
        let row: (String, String, i32, i32, String, i32, i32) = query_as(
            "SELECT gamename, exe_path, total_play_time_seconds, play_status,
                    created_at, thumbnail_width, thumbnail_height
               FROM collection_elements WHERE id = 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            row,
            (
                "作品".into(),
                exe.to_string_lossy().into_owned(),
                3600,
                2,
                "2024-01-01".into(),
                32,
                32
            )
        );
        for path in [dirs.icon(&Id::new(1)), dirs.thumbnail(&Id::new(1))] {
            assert_eq!(
                fs::read_dir(Path::new(&path).parent().unwrap())
                    .unwrap()
                    .count(),
                1
            );
        }
    }

    #[tokio::test]
    async fn normal_details_recheck_missing_ids_after_waiting_for_replacement_lock() {
        use crate::infrastructure::repositoryimpl::{driver::Db, repository::Repositories};
        use sqlx::{query, query_as, sqlite::SqlitePoolOptions};

        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        query("CREATE TABLE collection_elements (id INTEGER PRIMARY KEY)")
            .execute(&pool)
            .await
            .unwrap();
        query(
            "CREATE TABLE collection_element_details (
                collection_element_id INTEGER PRIMARY KEY,
                gamename_ruby TEXT NOT NULL,
                sellday TEXT NOT NULL,
                is_nukige INTEGER NOT NULL,
                brandname TEXT NOT NULL,
                brandname_ruby TEXT NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query("INSERT INTO collection_elements (id) VALUES (10)")
            .execute(&pool)
            .await
            .unwrap();
        let repositories = Arc::new(Repositories::new(Db(Arc::new(pool))));
        let pause_manager = Arc::new(PauseManager::new());
        let watcher = Arc::new(crate::usecase::screenshot_watcher::ScreenshotWatcher::new(
            Arc::clone(&repositories),
        ));
        let use_case = CollectionUseCase::new(
            TempDir::new("detail-recheck")
                .0
                .to_string_lossy()
                .to_string(),
            Arc::clone(&repositories),
            pause_manager,
            watcher,
        );
        use_case
            .game_mutation_context
            .recovery_gate
            .ready
            .store(true, Ordering::Release);
        let replacement_guard = use_case.acquire_game_mutations([10]).await.unwrap();
        let detail = NewCollectionElementDetail::new(
            Id::new(10),
            "ruby".to_string(),
            "brand".to_string(),
            "brand ruby".to_string(),
            "2026-01-01".to_string(),
            false,
        );
        let normal_write = {
            let use_case = use_case.clone();
            let detail = detail.clone();
            tokio::spawn(async move { use_case.create_element_details(vec![detail], None).await })
        };
        tokio::task::yield_now().await;
        assert!(!normal_write.is_finished());

        repositories
            .collection_repository()
            .create_element_details(vec![detail])
            .await
            .unwrap();
        drop(replacement_guard);

        normal_write.await.unwrap().unwrap();
        let count: (i32,) = query_as(
            "SELECT COUNT(*) FROM collection_element_details
             WHERE collection_element_id = 10",
        )
        .fetch_one(&*repositories.collection_repository().pool.0)
        .await
        .unwrap();
        assert_eq!(count.0, 1);
    }

    #[tokio::test]
    async fn screenshot_thumbnail_reads_wait_for_finalize_and_reread_rows() {
        use crate::infrastructure::repositoryimpl::{driver::Db, repository::Repositories};
        use sqlx::{query, sqlite::SqlitePoolOptions};

        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        query("CREATE TABLE collection_elements (id INTEGER PRIMARY KEY)")
            .execute(&pool)
            .await
            .unwrap();
        query(
            "CREATE TABLE screenshots (
                id INTEGER PRIMARY KEY,
                game_id INTEGER NOT NULL,
                filename TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                order_index INTEGER NOT NULL DEFAULT 0
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query("INSERT INTO collection_elements (id) VALUES (10)")
            .execute(&pool)
            .await
            .unwrap();
        let repositories = Arc::new(Repositories::new(Db(Arc::new(pool.clone()))));
        let watcher = Arc::new(crate::usecase::screenshot_watcher::ScreenshotWatcher::new(
            Arc::clone(&repositories),
        ));
        let directory = TempDir::new("screenshot-reread");
        let use_case = CollectionUseCase::new(
            directory.0.to_string_lossy().to_string(),
            repositories,
            Arc::new(PauseManager::new()),
            watcher,
        );
        use_case
            .game_mutation_context
            .recovery_gate
            .ready
            .store(true, Ordering::Release);

        query(
            "INSERT INTO screenshots (id, game_id, filename, order_index)
             VALUES (1, 10, 'deleted-before-read.png', 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let finalize_guard = use_case.acquire_game_mutations([10]).await.unwrap();
        let game_read = {
            let use_case = use_case.clone();
            tokio::spawn(async move { use_case.get_game_screenshots_with_lock(10).await })
        };
        tokio::task::yield_now().await;
        assert!(!game_read.is_finished());
        query("DELETE FROM screenshots WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();
        drop(finalize_guard);
        assert!(game_read.await.unwrap().unwrap().is_empty());

        query(
            "INSERT INTO screenshots (id, game_id, filename, order_index)
             VALUES (2, 10, 'deleted-before-all-read.png', 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let finalize_guard = use_case.acquire_game_mutations([10]).await.unwrap();
        let all_read = {
            let use_case = use_case.clone();
            tokio::spawn(async move { use_case.get_all_screenshots_with_locks().await })
        };
        tokio::task::yield_now().await;
        assert!(!all_read.is_finished());
        query("DELETE FROM screenshots WHERE id = 2")
            .execute(&pool)
            .await
            .unwrap();
        drop(finalize_guard);
        assert!(all_read.await.unwrap().unwrap().is_empty());

        let root = directory.0.to_str().unwrap();
        let original = get_screenshot_file_path(root, 10, "old.png");
        let thumbnail = get_screenshot_thumbnail_path(root, 10, "old.png");
        fs::create_dir_all(original.parent().unwrap()).unwrap();
        image::RgbaImage::new(1280, 720).save(&original).unwrap();
        query("INSERT INTO screenshots (id, game_id, filename) VALUES (3, 10, 'old.png')")
            .execute(&pool)
            .await
            .unwrap();
        let game = use_case.get_game_screenshots_with_lock(10).await.unwrap();
        let all = use_case.get_all_screenshots_with_locks().await.unwrap();
        for rows in [game, all] {
            assert_eq!(rows[0].filename, original.to_string_lossy());
            assert_eq!(rows[0].thumbnail_filename.as_deref(), thumbnail.to_str());
        }
        assert!(!thumbnail.exists());
        assert_eq!(
            use_case.repair_screenshot_thumbnail(11, 3).await.unwrap(),
            None
        );
        assert!(!thumbnail.exists());
        let repaired = use_case.repair_screenshot_thumbnail(10, 3).await.unwrap();
        assert_eq!(repaired.as_deref(), thumbnail.to_str());
        assert_eq!(image::image_dimensions(&thumbnail).unwrap(), (640, 360));
        assert_eq!(image::image_dimensions(&original).unwrap(), (1280, 720));

        let guard = use_case.acquire_game_mutations([10]).await.unwrap();
        let repair = {
            let use_case = use_case.clone();
            tokio::spawn(async move { use_case.repair_screenshot_thumbnail(10, 3).await })
        };
        tokio::task::yield_now().await;
        assert!(!repair.is_finished());
        fs::remove_file(&thumbnail).unwrap();
        query("DELETE FROM screenshots WHERE id = 3")
            .execute(&pool)
            .await
            .unwrap();
        drop(guard);
        assert_eq!(repair.await.unwrap().unwrap(), None);
        assert!(!thumbnail.exists());
    }

    #[tokio::test]
    async fn v13_v14_invalid_journals_are_quarantined_once_across_restart() {
        use crate::infrastructure::repositoryimpl::{driver::Db, repository::Repositories};
        use sqlx::{query, query_as, sqlite::SqlitePoolOptions};

        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        query(
            "CREATE TABLE deletion_operations (
                operation_id TEXT PRIMARY KEY,
                entries_json TEXT NOT NULL,
                state TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query(
            "CREATE TABLE collection_element_replacement_operations (
                operation_id TEXT PRIMARY KEY,
                current_id INTEGER NOT NULL,
                target_id INTEGER NOT NULL,
                previous_registration_json TEXT,
                backup_entries_json TEXT NOT NULL,
                state TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query(
            "CREATE TABLE persistence_recovery_quarantine (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                journal_kind TEXT NOT NULL,
                operation_id TEXT NOT NULL,
                state TEXT NOT NULL,
                payload TEXT NOT NULL,
                reason TEXT NOT NULL,
                quarantined_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        let repositories = Arc::new(Repositories::new(Db(Arc::new(pool.clone()))));
        let watcher = Arc::new(crate::usecase::screenshot_watcher::ScreenshotWatcher::new(
            Arc::clone(&repositories),
        ));
        let save_root = TempDir::new("invalid-journal-restart");
        let use_case = CollectionUseCase::new(
            save_root.0.to_string_lossy().to_string(),
            Arc::clone(&repositories),
            Arc::new(PauseManager::new()),
            watcher,
        );

        repositories
            .collection_repository()
            .create_deletion_operation("corrupt-deletion", "{not-json")
            .await
            .unwrap();
        let collision_original = save_root.0.join("collision.png");
        let collision_staged = save_root
            .0
            .join(".launcherg-trash-unrecoverable-deletion-0");
        fs::write(&collision_original, b"original").unwrap();
        fs::write(&collision_staged, b"staged").unwrap();
        repositories
            .collection_repository()
            .create_deletion_operation(
                "unrecoverable-deletion",
                &serde_json::to_string(&vec![StagedRemovalEntry {
                    original: collision_original,
                    staged: collision_staged,
                }])
                .unwrap(),
            )
            .await
            .unwrap();
        repositories
            .collection_repository()
            .create_replacement_operation(&ReplacementOperation {
                operation_id: "unsafe-replacement".to_string(),
                current_id: 1,
                target_id: 2,
                previous_registration_json: None,
                backup_entries_json: "{not-json".to_string(),
                state: "pending".to_string(),
            })
            .await
            .unwrap();
        fs::create_dir_all(save_root.0.join("game-icons")).unwrap();
        fs::create_dir_all(save_root.0.join("thumbnails")).unwrap();
        fs::write(save_root.0.join("game-icons").join("3.png"), b"old icon").unwrap();
        fs::write(
            save_root.0.join("thumbnails").join("3.png"),
            b"old thumbnail",
        )
        .unwrap();
        let missing_backups = replacement_backup_entries(
            "unrecoverable-replacement",
            [
                save_root.0.join("game-icons").join("3.png"),
                save_root.0.join("thumbnails").join("3.png"),
            ],
        )
        .unwrap();
        repositories
            .collection_repository()
            .create_replacement_operation(&ReplacementOperation {
                operation_id: "unrecoverable-replacement".to_string(),
                current_id: 1,
                target_id: 3,
                previous_registration_json: None,
                backup_entries_json: serde_json::to_string(&missing_backups).unwrap(),
                state: "pending".to_string(),
            })
            .await
            .unwrap();

        let first_cycle = use_case.recover_persistence_journals_once().await.unwrap();
        assert!(!first_cycle.retry_needed);
        assert!(first_cycle.isolation_complete);
        let reasons: Vec<(String, String)> = query_as(
            "SELECT operation_id, reason
             FROM persistence_recovery_quarantine
             ORDER BY operation_id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(reasons.len(), 4);
        assert!(reasons.iter().any(
            |(id, reason)| id == "corrupt-deletion" && reason.contains("corrupt entries JSON")
        ));
        assert!(reasons
            .iter()
            .any(|(id, reason)| id == "unrecoverable-deletion"
                && reason.contains("unrecoverable pending deletion")));
        assert!(reasons.iter().any(|(id, reason)| id == "unsafe-replacement"
            && reason.contains("unsafe replacement backups")));
        assert!(reasons
            .iter()
            .any(|(id, reason)| id == "unrecoverable-replacement"
                && reason.contains("unrecoverable pending replacement")));

        let restarted_cycle = use_case.recover_persistence_journals_once().await.unwrap();
        assert!(!restarted_cycle.retry_needed);
        assert!(restarted_cycle.isolation_complete);
        let count_after_restart: (i32,) =
            query_as("SELECT COUNT(*) FROM persistence_recovery_quarantine")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(count_after_restart.0, 4);
    }

    #[tokio::test(start_paused = true)]
    async fn watchdog_waits_for_the_finalize_operation_boundary_after_lease_expiry() {
        let coordinator = Arc::new(ReplacementOperationCoordinator::default());
        let finalize_guard = coordinator.acquire("replacement").await;
        let watchdog_started = Arc::new(tokio::sync::Barrier::new(2));
        let watchdog = {
            let coordinator = Arc::clone(&coordinator);
            let watchdog_started = Arc::clone(&watchdog_started);
            tokio::spawn(async move {
                watchdog_started.wait().await;
                wait_for_replacement_owner_lease().await;
                coordinator.acquire("replacement").await
            })
        };
        watchdog_started.wait().await;

        tokio::time::advance(REPLACEMENT_OWNER_LEASE).await;
        tokio::task::yield_now().await;
        assert!(
            !watchdog.is_finished(),
            "the watchdog must not cross an in-flight finalize boundary"
        );

        drop(finalize_guard);
        let watchdog_guard = watchdog.await.unwrap();
        drop(watchdog_guard);
    }

    #[tokio::test]
    async fn pending_replacement_owned_by_the_frontend_is_deferred_until_lease_expiry() {
        let now = Instant::now();
        let context = GameMutationContext::default();
        context.recovery_gate.ready.store(true, Ordering::Release);
        let owned = ActiveReplacement {
            expires_at: now + REPLACEMENT_OWNER_LEASE,
            target_id: 1,
            _presence_guard: PauseManager::new().changing_presence_registration(&[1]),
            _game_guards: context.acquire([1]).await.unwrap(),
        };
        assert!(replacement_owner_is_unexpired(&owned, now));
        assert!(!replacement_owner_is_unexpired(
            &owned,
            now + REPLACEMENT_OWNER_LEASE
        ));
    }

    #[tokio::test]
    async fn replacement_heartbeat_renews_only_its_unexpired_exact_target() {
        let now = Instant::now();
        let context = GameMutationContext::default();
        context.recovery_gate.ready.store(true, Ordering::Release);
        let mut active = HashMap::from([(
            "replacement".to_string(),
            ActiveReplacement {
                expires_at: now + Duration::from_secs(1),
                target_id: 10,
                _presence_guard: PauseManager::new().changing_presence_registration(&[10]),
                _game_guards: context.acquire([10]).await.unwrap(),
            },
        )]);

        assert!(renew_active_replacement(&mut active, "replacement", 11, now).is_err());
        renew_active_replacement(&mut active, "replacement", 10, now).unwrap();
        assert_eq!(
            active.get("replacement").unwrap().expires_at,
            now + REPLACEMENT_OWNER_LEASE
        );
        assert!(renew_active_replacement(
            &mut active,
            "replacement",
            10,
            now + REPLACEMENT_OWNER_LEASE
        )
        .is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn expired_replacement_owner_cannot_revive_after_watchdog_wins() {
        let coordinator = Arc::new(ReplacementOperationCoordinator::default());
        let active = Arc::new(Mutex::new(HashMap::<String, ActiveReplacement>::new()));
        let context = GameMutationContext::default();
        context.recovery_gate.ready.store(true, Ordering::Release);
        active.lock().await.insert(
            "replacement".to_string(),
            ActiveReplacement {
                expires_at: Instant::now() + REPLACEMENT_OWNER_LEASE,
                target_id: 10,
                _presence_guard: PauseManager::new().changing_presence_registration(&[10]),
                _game_guards: context.acquire([10]).await.unwrap(),
            },
        );
        tokio::time::advance(REPLACEMENT_OWNER_LEASE).await;

        let watchdog_guard = coordinator.acquire("replacement").await;
        let late_heartbeat = {
            let coordinator = Arc::clone(&coordinator);
            let active = Arc::clone(&active);
            tokio::spawn(async move {
                let _operation_guard = coordinator.acquire("replacement").await;
                renew_active_replacement(
                    &mut *active.lock().await,
                    "replacement",
                    10,
                    Instant::now(),
                )
            })
        };
        tokio::task::yield_now().await;
        assert!(!late_heartbeat.is_finished());
        active.lock().await.remove("replacement");
        drop(watchdog_guard);

        assert!(late_heartbeat.await.unwrap().is_err());
    }

    #[test]
    fn recovery_rejects_staging_paths_outside_the_original_parent() {
        let root = TempDir::new("invalid-recovery-path");
        let entries = vec![StagedRemovalEntry {
            original: root.0.join("original.png"),
            staged: root.0.join("other").join(".launcherg-trash-operation-0"),
        }];

        assert!(validate_staged_removal_entries(&root.0, "operation", &entries).is_err());
    }

    #[test]
    fn recovery_rejects_same_parent_journal_paths_outside_the_save_root() {
        let root = TempDir::new("root-bound-recovery-path");
        let outside_parent = root
            .0
            .parent()
            .unwrap()
            .join(format!("launcherg-outside-{}", uuid::Uuid::new_v4()));
        let entries = vec![StagedRemovalEntry {
            original: outside_parent.join("original.png"),
            staged: outside_parent.join(".launcherg-trash-operation-0"),
        }];

        assert!(validate_staged_removal_entries(&root.0, "operation", &entries).is_err());
    }

    #[test]
    fn recovery_accepts_only_lexically_contained_save_root_paths() {
        let root = TempDir::new("lexical-recovery-path");
        let valid_parent = root.0.join("game-icons");
        let valid = vec![StagedRemovalEntry {
            original: valid_parent.join("1.png"),
            staged: valid_parent.join(".launcherg-trash-operation-0"),
        }];
        assert!(validate_staged_removal_entries(&root.0, "operation", &valid).is_ok());

        let traversal_parent = root.0.join("game-icons").join("..").join("..");
        let traversal = vec![StagedRemovalEntry {
            original: traversal_parent.join("outside.png"),
            staged: traversal_parent.join(".launcherg-trash-operation-0"),
        }];
        assert!(validate_staged_removal_entries(&root.0, "operation", &traversal).is_err());
    }

    #[test]
    fn replacement_recovery_accepts_only_the_two_expected_target_images() {
        let root = TempDir::new("replacement-target-validation");
        let operation = ReplacementOperation {
            operation_id: "operation".to_string(),
            current_id: 1,
            target_id: 2,
            previous_registration_json: None,
            backup_entries_json: "[]".to_string(),
            state: "pending".to_string(),
        };
        let expected = replacement_backup_entries(
            &operation.operation_id,
            [
                root.0.join("game-icons").join("2.png"),
                root.0.join("thumbnails").join("2.png"),
            ],
        )
        .unwrap();
        assert!(validate_replacement_backup_targets(&root.0, &operation, &expected).is_ok());

        let duplicate = replacement_backup_entries(
            &operation.operation_id,
            [
                root.0.join("game-icons").join("2.png"),
                root.0.join("game-icons").join("2.png"),
            ],
        )
        .unwrap();
        assert!(validate_replacement_backup_targets(&root.0, &operation, &duplicate).is_err());

        let outside = replacement_backup_entries(
            &operation.operation_id,
            [
                root.0.join("game-icons").join("2.png"),
                root.0.join("outside.png"),
            ],
        )
        .unwrap();
        assert!(validate_replacement_backup_targets(&root.0, &operation, &outside).is_err());
        assert!(validate_replacement_backup_targets(&root.0, &operation, &expected[..1]).is_err());
    }

    #[test]
    fn replacement_previous_state_must_belong_to_the_target_id() {
        let previous = ReplacementPreviousState {
            registration: NewCollectionElement::new(
                Id::new(3),
                "previous".to_string(),
                None,
                None,
                None,
            ),
            thumbnail_width: None,
            thumbnail_height: None,
            updated_at: chrono::NaiveDateTime::parse_from_str(
                "2024-01-02 03:04:05",
                "%Y-%m-%d %H:%M:%S",
            )
            .unwrap(),
            detail_existed: false,
        };
        let operation = ReplacementOperation {
            operation_id: "operation".to_string(),
            current_id: 1,
            target_id: 2,
            previous_registration_json: Some(serde_json::to_string(&previous).unwrap()),
            backup_entries_json: "[]".to_string(),
            state: "pending".to_string(),
        };

        assert!(CollectionUseCase::<
            crate::infrastructure::repositoryimpl::repository::Repositories,
        >::replacement_previous_state(&operation)
        .is_err());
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
        assert!(entries.iter().filter(|entry| entry.existed).all(|entry| entry.backup.exists()));
        validate_pending_replacement_backups_recoverable(&entries).unwrap();
        rollback_replacement_files(&entries).unwrap();
        discard_replacement_backups(&entries).unwrap();
        assert!(entries.iter().all(|entry| !entry.backup.exists()));
    }

    #[test]
    fn successful_stage_rollback_allows_replacement_journal_removal() {
        let root = TempDir::new("replacement-stage-rollback-success");
        let original = root.0.join("icon.png");
        fs::write(&original, b"before").unwrap();
        let entries = replacement_backup_entries("successful-stage", [original.clone()]).unwrap();
        stage_replacement_backups(&entries).unwrap();
        fs::write(&original, b"partial replacement").unwrap();

        let rollback_result = rollback_replacement_files(&entries);

        assert!(replacement_stage_rollback_allows_journal_removal(
            &rollback_result
        ));
        rollback_result.unwrap();
        assert_eq!(fs::read(original).unwrap(), b"before");
    }

    #[test]
    fn failed_stage_rollback_retains_replacement_journal_for_recovery() {
        let root = TempDir::new("replacement-stage-rollback-failure");
        let original = root.0.join("icon.png");
        fs::create_dir(&original).unwrap();
        fs::write(original.join("keeps-directory-nonempty"), b"occupied").unwrap();
        let backup = root.0.join(".launcherg-replacement-backup-failed-stage-0");
        fs::write(&backup, b"backup").unwrap();
        let entries = vec![ReplacementBackupEntry {
            original,
            backup: backup.clone(),
            existed: true,
        }];

        let rollback_result = rollback_replacement_files(&entries);

        assert!(rollback_result.is_err());
        assert!(!replacement_stage_rollback_allows_journal_removal(
            &rollback_result
        ));
        assert!(backup.exists(), "the retryable backup must remain intact");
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
    fn admitted_replacement_can_complete_while_recovery_writer_is_waiting() {
        let gate = RecoveryGate::default();
        gate.ready.store(false, Ordering::Release);

        assert!(ensure_replacement_completion_allowed(true, &gate).is_ok());
        assert!(ensure_replacement_completion_allowed(false, &gate).is_err());
    }

    #[test]
    fn replacement_detail_write_cannot_acquire_unowned_game_ids_out_of_order() {
        assert!(ensure_replacement_details_target(100, [100]).is_ok());
        assert!(ensure_replacement_details_target(100, [100, 1]).is_err());
    }

    #[test]
    fn different_id_replacement_rejects_tracking_from_process_discovery_start() {
        assert!(ensure_replacement_source_not_active(10, 20, Some(10)).is_err());
        assert!(ensure_replacement_source_not_active(10, 20, None).is_ok());
        assert!(ensure_replacement_source_not_active(10, 10, Some(10)).is_ok());
    }

    #[tokio::test]
    async fn active_source_rejection_precedes_replacement_journal_and_file_changes() {
        use crate::infrastructure::repositoryimpl::{driver::Db, repository::Repositories};
        use sqlx::sqlite::SqlitePoolOptions;

        let pool = SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .unwrap();
        let repositories = Arc::new(Repositories::new(Db(Arc::new(pool))));
        let pause_manager = Arc::new(PauseManager::new());
        let watcher = Arc::new(crate::usecase::screenshot_watcher::ScreenshotWatcher::new(
            Arc::clone(&repositories),
        ));
        let save_root = TempDir::new("active-replacement-rejection");
        let use_case = CollectionUseCase::new(
            save_root.0.to_string_lossy().to_string(),
            repositories,
            Arc::clone(&pause_manager),
            watcher,
        );
        use_case
            .game_mutation_context
            .recovery_gate
            .ready
            .store(true, Ordering::Release);
        assert!(pause_manager.begin_tracking(10).is_some());

        assert!(use_case
            .reserve_replacement("must-not-be-recorded", 10, 20)
            .await
            .is_err());
        assert!(use_case.active_replacements.lock().await.is_empty());
        assert_eq!(fs::read_dir(&save_root.0).unwrap().count(), 0);
    }

    #[test]
    fn startup_recovery_deadline_fits_inside_frontend_managed_state_wait() {
        let retry_delays: Duration = RECOVERY_STARTUP_DELAYS.into_iter().sum();
        let maximum = retry_delays + Duration::from_secs(3 * RECOVERY_STARTUP_DELAYS.len() as u64);

        assert!(maximum < Duration::from_secs(15));
    }

    #[tokio::test]
    async fn recovery_cycle_closes_the_shared_mutation_gate_until_completion() {
        let gate = Arc::new(RecoveryGate::default());
        gate.ready.store(true, Ordering::Release);
        let cycle_started = Arc::new(tokio::sync::Barrier::new(2));
        let finish_cycle = Arc::new(tokio::sync::Barrier::new(2));
        let worker = {
            let gate = Arc::clone(&gate);
            let cycle_started = Arc::clone(&cycle_started);
            let finish_cycle = Arc::clone(&finish_cycle);
            tokio::spawn(async move {
                run_recovery_worker(gate, move || {
                    let cycle_started = Arc::clone(&cycle_started);
                    let finish_cycle = Arc::clone(&finish_cycle);
                    async move {
                        cycle_started.wait().await;
                        finish_cycle.wait().await;
                        Ok(RecoveryCycleResult::complete(false))
                    }
                })
                .await
            })
        };

        let generation = request_recovery_cycle(&gate);
        cycle_started.wait().await;
        assert!(ensure_recovery_gate_ready(&gate).is_err());

        finish_cycle.wait().await;
        assert!(matches!(
            wait_for_recovery_generation(&gate, generation).await,
            RecoveryCycleOutcome::Success(RecoveryCycleResult {
                retry_needed: false,
                isolation_complete: true
            })
        ));
        assert!(ensure_recovery_gate_ready(&gate).is_ok());
        worker.abort();
    }

    #[tokio::test]
    async fn recovery_keeps_mutations_isolated_between_incomplete_batches() {
        use std::sync::atomic::AtomicUsize;

        let gate = Arc::new(RecoveryGate::default());
        gate.ready.store(true, Ordering::Release);
        let calls = Arc::new(AtomicUsize::new(0));
        let worker = {
            let gate = Arc::clone(&gate);
            let calls = Arc::clone(&calls);
            tokio::spawn(async move {
                run_recovery_worker(gate, move || {
                    let calls = Arc::clone(&calls);
                    async move {
                        if calls.fetch_add(1, Ordering::AcqRel) == 0 {
                            Ok(RecoveryCycleResult {
                                retry_needed: true,
                                isolation_complete: false,
                            })
                        } else {
                            Ok(RecoveryCycleResult::complete(false))
                        }
                    }
                })
                .await
            })
        };

        let first_generation = request_recovery_cycle(&gate);
        assert!(matches!(
            wait_for_recovery_generation(&gate, first_generation).await,
            RecoveryCycleOutcome::Success(RecoveryCycleResult {
                retry_needed: true,
                isolation_complete: false
            })
        ));
        assert!(
            ensure_recovery_gate_ready(&gate).is_err(),
            "an incomplete journal batch must not reopen foreground mutations"
        );

        let second_generation = request_recovery_cycle(&gate);
        assert!(matches!(
            wait_for_recovery_generation(&gate, second_generation).await,
            RecoveryCycleOutcome::Success(RecoveryCycleResult {
                retry_needed: false,
                isolation_complete: true
            })
        ));
        assert!(ensure_recovery_gate_ready(&gate).is_ok());
        worker.abort();
    }

    #[tokio::test]
    async fn committed_cleanup_retry_does_not_block_foreground_mutations() {
        let gate = Arc::new(RecoveryGate::default());
        let worker = {
            let gate = Arc::clone(&gate);
            tokio::spawn(async move {
                run_recovery_worker(gate, || async { Ok(RecoveryCycleResult::complete(true)) })
                    .await
            })
        };

        let generation = request_recovery_cycle(&gate);
        assert!(matches!(
            wait_for_recovery_generation(&gate, generation).await,
            RecoveryCycleOutcome::Success(RecoveryCycleResult {
                retry_needed: true,
                isolation_complete: true
            })
        ));
        assert!(
            ensure_recovery_gate_ready(&gate).is_ok(),
            "best-effort cleanup must retry without making the app permanently read-only"
        );
        worker.abort();
    }

    #[tokio::test]
    async fn screenshot_batch_waits_for_recovery_before_deleting() {
        let context = Arc::new(GameMutationContext::default());
        context.recovery_gate.ready.store(true, Ordering::Release);
        let started = Arc::new(Notify::new());
        let release = Arc::new(Semaphore::new(0));
        let worker = {
            let gate = Arc::clone(&context.recovery_gate);
            let started = Arc::clone(&started);
            let release = Arc::clone(&release);
            tokio::spawn(run_recovery_worker(gate, move || {
                let started = Arc::clone(&started);
                let release = Arc::clone(&release);
                async move {
                    started.notify_one();
                    release.acquire().await.unwrap().forget();
                    Ok(RecoveryCycleResult::complete(false))
                }
            }))
        };
        request_recovery_cycle(&context.recovery_gate);
        started.notified().await;
        let mut deletion = {
            let context = Arc::clone(&context);
            tokio::spawn(async move { context.acquire_for_screenshot_batch(1).await })
        };
        assert!(tokio::time::timeout(Duration::from_millis(20), &mut deletion)
            .await
            .is_err());
        release.add_permits(1);
        let result = tokio::time::timeout(Duration::from_secs(2), deletion)
            .await
            .unwrap()
            .unwrap();
        assert!(result.is_ok());
        worker.abort();
    }

    #[tokio::test]
    async fn recovery_waits_for_an_admitted_mutation_before_touching_journals() {
        let context = Arc::new(GameMutationContext::default());
        context.recovery_gate.ready.store(true, Ordering::Release);
        let mutation_guards = context.acquire([1]).await.unwrap();
        let recovery_started = Arc::new(Notify::new());
        let finish_recovery = Arc::new(tokio::sync::Barrier::new(2));
        let worker = {
            let gate = Arc::clone(&context.recovery_gate);
            let recovery_started = Arc::clone(&recovery_started);
            let finish_recovery = Arc::clone(&finish_recovery);
            tokio::spawn(async move {
                run_recovery_worker(gate, move || {
                    let recovery_started = Arc::clone(&recovery_started);
                    let finish_recovery = Arc::clone(&finish_recovery);
                    async move {
                        recovery_started.notify_one();
                        finish_recovery.wait().await;
                        Ok(RecoveryCycleResult::complete(false))
                    }
                })
                .await
            })
        };

        let started = recovery_started.notified();
        let generation = request_recovery_cycle(&context.recovery_gate);
        tokio::time::timeout(Duration::from_secs(1), async {
            while ensure_recovery_gate_ready(&context.recovery_gate).is_ok() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(ensure_recovery_gate_ready(&context.recovery_gate).is_err());
        assert!(
            tokio::time::timeout(Duration::from_millis(10), started)
                .await
                .is_err(),
            "journal recovery must wait until the admitted mutation drops its read guard"
        );

        let started = recovery_started.notified();
        drop(mutation_guards);
        started.await;
        finish_recovery.wait().await;
        wait_for_recovery_generation(&context.recovery_gate, generation).await;
        worker.abort();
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
                    Ok(RecoveryCycleResult::complete(false))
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
            RecoveryCycleOutcome::Success(RecoveryCycleResult {
                retry_needed: false,
                isolation_complete: true
            })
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
            RecoveryCycleOutcome::Success(RecoveryCycleResult {
                retry_needed: false,
                isolation_complete: true
            })
        ));
        assert_eq!(calls.load(Ordering::Acquire), 3);
        assert_eq!(peak.load(Ordering::Acquire), 1);
        worker.abort();
    }
}

#[cfg(test)]
mod launch_supervisor_tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use tokio::sync::oneshot;

    #[tokio::test]
    async fn shell_continues_to_own_reservation_after_ipc_cancellation() {
        let registry = Arc::new(PauseManager::new());
        let owner = registry.begin_tracking(37).unwrap().0;
        let (issued, did_issue) = oneshot::channel();
        let (allow_return, blocked_shell) = oneshot::channel();
        let (finished, did_finish) = oneshot::channel();
        let requests = Arc::new(AtomicUsize::new(0));
        let seen = requests.clone();
        let tracked = registry.clone();

        let ipc = supervise_game_launch(|accepted| async move {
            seen.fetch_add(1, Ordering::SeqCst);
            issued.send(()).unwrap();
            blocked_shell.await.unwrap();
            drop(tracked.finish_tracking_if_owner(owner));
            let _ = accepted.send(Err(anyhow::anyhow!("definite shell failure")));
            finished.send(()).unwrap();
        });

        did_issue.await.unwrap();
        drop(ipc);
        assert!(registry.begin_tracking(37).is_none());
        assert!(registry.begin_tracking(38).is_some());
        assert_eq!(requests.load(Ordering::SeqCst), 1);
        allow_return.send(()).unwrap();
        did_finish.await.unwrap();
        assert!(registry.begin_tracking(37).is_some());
    }
}

//! ゲーム実行とプロセス監視モジュール
//!
//! このモジュールはゲームプロセスの起動、監視、プレイ時間の追跡を担当します。
//! テスト可能な小さなユニットに分割されています。

use std::{
    collections::{HashMap, VecDeque},
    fs,
    future::Future,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};

use anyhow::Context;
use chrono::{DateTime, Local, NaiveDate, TimeZone};
use futures::FutureExt;
use serde::{Deserialize, Serialize};
use sysinfo::{PidExt, ProcessExt, System, SystemExt};
use tauri::{AppHandle, Emitter, Manager};
use tokio::time::{interval, Duration, Instant};

use crate::{
    domain::repository::repositories::RepositoriesExt,
    domain::{
        collection::CollectionElement,
        dmm_cancel::DmmCancelWatch,
        dmm_player::VerifiedDmmPlayer,
        dmm_shortcut::{
            dmm_membership, inspect_dmm_executable, registered_dmm_executable_scope,
            resolve_explicit_dmm_shortcut, DmmMembership,
        },
        file::{
            find_steam_game_install_dir, get_exe_path_from_lnk, get_internet_shortcut_value,
            get_lnk_metadatas, is_internet_shortcut, open_generated_steam_shortcut,
            open_shell_shortcut, read_internet_shortcut, resolve_steam_launch,
            steam_handler_matches, steam_shortcut_tracking_id, steam_standard_executable,
            steamapps_ancestor, SteamInstall,
        },
        repository::collection::{CollectionRepository, PlayTimeUpdate},
        Id,
    },
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

use super::collection::CollectionUseCase;
use super::pause_manager::{
    PauseManager, PauseTransition, PresenceClock, PresenceOrigin, ProcessKey, StoreLaunchScope, TrackingOwner, TrackingPhase,
};
use crate::infrastructure::util::{atomic_move_no_clobber, get_save_root_abs_dir};
#[cfg(test)]
use crate::domain::dmm_shortcut::resolve_dmm_executable_launch;

const PLAY_TIME_JOURNAL_DIR: &str = ".pending-play-time";
const PLAY_TIME_QUARANTINE_DIR: &str = "quarantine";
const PLAY_TIME_RECOVERY_BATCH_LIMIT: usize = 64;
const FINAL_FLUSH_ATTEMPTS: usize = 3;
const FINAL_FLUSH_RETRY_DELAY: Duration = Duration::from_millis(100);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct PendingPlayTime {
    operation_id: String,
    seconds: i32,
    end_time: DateTime<Local>,
    last_play_at: Option<DateTime<Local>>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
struct PendingPlayTimeJournalEntry {
    element_id: i32,
    update: PendingPlayTime,
}

struct ActivityClock {
    observed_until: Instant,
    paused: bool,
    fractional_seconds: Duration,
    accepted_elapsed: Duration,
}

impl ActivityClock {
    fn new(started_at: Instant) -> Self {
        Self {
            observed_until: started_at,
            paused: false,
            fractional_seconds: Duration::ZERO,
            accepted_elapsed: Duration::ZERO,
        }
    }
}

fn observation_allows_counting(
    previous_alive: bool,
    observation: Option<bool>,
    elapsed: Duration,
) -> bool {
    previous_alive && observation.is_some() && elapsed <= Duration::from_secs(2)
}

fn enqueue_elapsed_play_time(
    pending: &mut VecDeque<PendingPlayTime>,
    clock: &mut ActivityClock,
    now: Instant,
    end_time: DateTime<Local>,
) {
    if !clock.paused {
        let interval = now.saturating_duration_since(clock.observed_until);
        clock.accepted_elapsed += interval;
        let elapsed = interval + clock.fractional_seconds;
        let seconds = elapsed.as_secs().min(i32::MAX as u64) as i32;
        clock.fractional_seconds = elapsed - Duration::from_secs(seconds as u64);
        if seconds > 0 {
            pending.push_back(PendingPlayTime {
                operation_id: uuid::Uuid::new_v4().to_string(),
                seconds,
                end_time,
                last_play_at: None,
            });
        }
    }
    clock.observed_until = now;
}

fn enqueue_activity_intervals(
    pending: &mut VecDeque<PendingPlayTime>,
    clock: &mut ActivityClock,
    transitions: &[PauseTransition],
    now: Instant,
    end_time: DateTime<Local>,
) {
    for transition in transitions {
        if transition.at >= clock.observed_until {
            enqueue_elapsed_play_time(pending, clock, transition.at, transition.wall_time);
        }
        clock.paused = transition.is_paused;
    }
    enqueue_elapsed_play_time(pending, clock, now, end_time);
}

#[cfg(test)]
#[test]
fn discord_elapsed_projection_does_not_change_three_overlapping_saved_totals() {
    let start = Instant::now();
    let wall = Local::now();
    for read_projection in [false, true] {
        let mut clocks = [ActivityClock::new(start), ActivityClock::new(start), ActivityClock::new(start)];
        let mut pending = [VecDeque::new(), VecDeque::new(), VecDeque::new()];
        for tick in 1..=160 {
            let at = start + Duration::from_millis(tick * 500);
            for (index, finish) in [160, 120, 90].into_iter().enumerate() {
                if tick <= finish {
                    enqueue_elapsed_play_time(&mut pending[index], &mut clocks[index], at, wall);
                    if read_projection {
                        assert_eq!(clocks[index].accepted_elapsed, Duration::from_millis(tick * 500));
                    }
                }
            }
        }
        assert_eq!(pending.map(|entries| entries.iter().map(|entry| entry.seconds).sum::<i32>()), [80, 60, 45]);
    }
}

async fn flush_pending_play_time_with_retries<F, Fut>(
    pending: &mut VecDeque<PendingPlayTime>,
    max_attempts: usize,
    retry_delay: Duration,
    mut commit: F,
) -> anyhow::Result<()>
where
    F: FnMut(PendingPlayTime) -> Fut,
    Fut: Future<Output = anyhow::Result<()>>,
{
    let max_attempts = max_attempts.max(1);
    for attempt in 0..max_attempts {
        match flush_pending_play_time(pending, &mut commit).await {
            Ok(()) => return Ok(()),
            Err(error) if attempt + 1 == max_attempts => return Err(error),
            Err(_) => tokio::time::sleep(retry_delay).await,
        }
    }
    unreachable!("at least one flush attempt is always made")
}

fn play_time_journal_dir(save_root_dir: impl AsRef<Path>) -> PathBuf {
    save_root_dir.as_ref().join(PLAY_TIME_JOURNAL_DIR)
}

fn quarantine_play_time_journal(path: &Path, reason: &str) -> anyhow::Result<PathBuf> {
    let parent = path
        .parent()
        .ok_or_else(|| anyhow::anyhow!("play time journal has no parent"))?;
    let quarantine_dir = parent.join(PLAY_TIME_QUARANTINE_DIR);
    fs::create_dir_all(&quarantine_dir)?;
    let filename = path
        .file_name()
        .ok_or_else(|| anyhow::anyhow!("play time journal has no filename"))?
        .to_string_lossy();
    let package_name = format!("{filename}.{}.quarantine", uuid::Uuid::new_v4());
    let staging = quarantine_dir.join(format!(".{package_name}.staging"));
    let destination = quarantine_dir.join(package_name);
    fs::create_dir(&staging)?;
    let reason_path = staging.join("reason.txt");
    let prepare_result = (|| -> anyhow::Result<()> {
        let mut reason_file = fs::File::create(&reason_path)?;
        reason_file.write_all(reason.as_bytes())?;
        reason_file.sync_all()?;
        fs::rename(path, staging.join("journal"))?;
        Ok(())
    })();
    if let Err(error) = prepare_result {
        if path.exists() {
            let _ = fs::remove_dir_all(&staging);
        }
        return Err(error);
    }
    // The pending file has already moved into a package containing its reason. Publishing the
    // package name is cosmetic; if it fails, the staging package is still a complete quarantine.
    let quarantine_target = match fs::rename(&staging, &destination) {
        Ok(()) => destination,
        Err(_) => staging,
    };
    eprintln!(
        "{}",
        serde_json::json!({
            "event": "persistence_journal_quarantined",
            "journalKind": "play_time",
            "target": path.to_string_lossy(),
            "quarantineTarget": quarantine_target.to_string_lossy(),
            "reason": reason,
        })
    );
    Ok(quarantine_target)
}

fn validate_play_time_journal_entry(
    path: &Path,
    entry: &PendingPlayTimeJournalEntry,
) -> anyhow::Result<()> {
    let file_operation_id = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .ok_or_else(|| anyhow::anyhow!("play time journal filename is not valid UTF-8"))?;
    if entry.update.operation_id.is_empty() || file_operation_id != entry.update.operation_id {
        anyhow::bail!("play time journal operation ID does not match its filename");
    }
    if entry.element_id <= 0 {
        anyhow::bail!("play time journal target ID must be positive");
    }
    if entry.update.seconds < 0
        || (entry.update.seconds == 0 && entry.update.last_play_at.is_none())
    {
        anyhow::bail!("play time journal requires a nonnegative duration and a meaningful update");
    }
    Ok(())
}

pub(crate) async fn has_pending_play_time_updates(
    save_root_dir: impl AsRef<Path>,
) -> anyhow::Result<bool> {
    let journal_dir = play_time_journal_dir(save_root_dir);
    tokio::task::spawn_blocking(move || {
        let entries = match fs::read_dir(journal_dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error.into()),
        };
        Ok(entries
            .filter_map(Result::ok)
            .any(|entry| entry.path().extension().is_some_and(|ext| ext == "json")))
    })
    .await
    .map_err(|error| anyhow::anyhow!("pending play time inspection task failed: {error}"))?
}

fn persist_pending_play_time(
    save_root_dir: impl AsRef<Path>,
    element_id: i32,
    pending: &VecDeque<PendingPlayTime>,
) -> anyhow::Result<()> {
    if pending.is_empty() {
        return Ok(());
    }

    let journal_dir = play_time_journal_dir(save_root_dir);
    fs::create_dir_all(&journal_dir)?;
    for update in pending {
        let entry = PendingPlayTimeJournalEntry {
            element_id,
            update: update.clone(),
        };
        let final_path = journal_dir.join(format!("{}.json", update.operation_id));
        match fs::read(&final_path) {
            Ok(bytes) => {
                anyhow::ensure!(
                    serde_json::from_slice::<PendingPlayTimeJournalEntry>(&bytes)? == entry,
                    "play time journal operation ID already has different contents"
                );
                continue;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        let staging_path = journal_dir.join(format!(
            ".{}.{}.tmp",
            update.operation_id,
            uuid::Uuid::new_v4()
        ));
        let write_result = (|| -> anyhow::Result<()> {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&staging_path)?;
            file.write_all(&serde_json::to_vec(&entry)?)?;
            file.sync_all()?;
            drop(file);
            if let Err(error) = atomic_move_no_clobber(&staging_path, &final_path) {
                let existing = fs::read(&final_path).ok().and_then(|bytes| {
                    serde_json::from_slice::<PendingPlayTimeJournalEntry>(&bytes).ok()
                });
                if existing.as_ref() != Some(&entry) {
                    return Err(error);
                }
                let _ = fs::remove_file(&staging_path);
            }
            Ok(())
        })();
        if let Err(error) = write_result {
            let _ = fs::remove_file(&staging_path);
            return Err(error);
        }
    }
    Ok(())
}

pub(crate) async fn recover_pending_play_time_updates<R>(
    save_root_dir: impl AsRef<Path>,
    repositories: &Arc<R>,
) -> anyhow::Result<usize>
where
    R: RepositoriesExt + Send + Sync + 'static,
{
    let journal_dir = play_time_journal_dir(save_root_dir);
    let journal_entries = tokio::task::spawn_blocking(move || {
        let entries = match fs::read_dir(&journal_dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error.into()),
        };
        let paths: Vec<PathBuf> = entries
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                path.extension()
                    .is_some_and(|extension| extension == "json")
            })
            .collect();

        let mut journal_entries = Vec::new();
        for path in paths {
            let contents = fs::read(&path)?;
            let entry = match serde_json::from_slice::<PendingPlayTimeJournalEntry>(&contents) {
                Ok(entry) => entry,
                Err(error) => {
                    quarantine_play_time_journal(
                        &path,
                        &format!("corrupt play time JSON: {error}"),
                    )?;
                    continue;
                }
            };
            if let Err(error) = validate_play_time_journal_entry(&path, &entry) {
                quarantine_play_time_journal(
                    &path,
                    &format!("unsafe play time journal: {error:#}"),
                )?;
                continue;
            }
            journal_entries.push((path, entry));
        }
        journal_entries.sort_by(|(left_path, left), (right_path, right)| {
            left.update
                .end_time
                .cmp(&right.update.end_time)
                .then_with(|| left_path.cmp(right_path))
        });
        // Apply only a bounded batch, but choose it after the global chronological sort so
        // first_play_at and per-day totals retain the same ordering as the unbounded recovery.
        journal_entries.truncate(PLAY_TIME_RECOVERY_BATCH_LIMIT);
        Ok::<_, anyhow::Error>(journal_entries)
    })
    .await
    .map_err(|error| anyhow::anyhow!("pending play time scan task failed: {error}"))??;

    let mut recovered = 0;
    for (path, entry) in journal_entries {
        let id = Id::new(entry.element_id);
        let registration = match repositories
            .collection_repository()
            .get_collection_element_registration(&id)
            .await
        {
            Ok(registration) => registration,
            Err(error) => {
                eprintln!(
                    "Failed to check pending play time target for {}: {}",
                    path.display(),
                    error
                );
                continue;
            }
        };
        if registration.is_none() {
            tokio::task::spawn_blocking(move || {
                quarantine_play_time_journal(
                    &path,
                    "unrecoverable play time target is no longer registered",
                )
            })
            .await
            .map_err(|error| anyhow::anyhow!("play time quarantine task failed: {error}"))??;
            continue;
        }
        let operation_id = entry.update.operation_id.clone();
        if let Err(error) = repositories
            .collection_repository()
            .apply_play_time_update(
                &id,
                PlayTimeUpdate {
                    operation_id: Some(operation_id.clone()),
                    retain_operation_marker: true,
                    total_delta_seconds: entry.update.seconds,
                    first_play_at_if_null: (entry.update.seconds > 0)
                        .then_some(entry.update.end_time),
                    last_play_at: entry.update.last_play_at,
                    daily_increments: split_play_time_by_local_date(
                        entry.update.end_time,
                        entry.update.seconds,
                    ),
                },
            )
            .await
        {
            eprintln!(
                "Failed to recover pending play time journal {}: {}",
                path.display(),
                error
            );
            continue;
        }
        remove_play_time_journal(path).await?;
        repositories
            .collection_repository()
            .remove_applied_play_time_operation(&operation_id)
            .await?;
        recovered += 1;
    }
    Ok(recovered)
}

async fn remove_play_time_journal(path: PathBuf) -> anyhow::Result<()> {
    tokio::task::spawn_blocking(move || fs::remove_file(path))
        .await
        .map_err(|error| anyhow::anyhow!("pending play time removal task failed: {error}"))??;
    Ok(())
}

async fn flush_pending_play_time<F, Fut>(
    pending: &mut VecDeque<PendingPlayTime>,
    mut commit: F,
) -> anyhow::Result<()>
where
    F: FnMut(PendingPlayTime) -> Fut,
    Fut: Future<Output = anyhow::Result<()>>,
{
    while let Some(play_time) = pending.front().cloned() {
        commit(play_time).await?;
        pending.pop_front();
    }
    Ok(())
}

pub(crate) fn hide_pause_overlay(handle: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = handle.get_webview_window("overlay") {
        window.hide()?;
    }
    Ok(())
}

pub(crate) fn split_play_time_by_local_date(
    end_time: DateTime<Local>,
    seconds: i32,
) -> Vec<(NaiveDate, i32)> {
    if seconds <= 0 {
        return Vec::new();
    }

    let mut remaining_seconds = seconds as i64;
    let mut cursor = end_time - chrono::Duration::seconds(remaining_seconds);
    let mut results: Vec<(NaiveDate, i32)> = Vec::new();

    while remaining_seconds > 0 {
        let play_date = cursor.date_naive();
        let seconds_for_date = play_date
            .succ_opt()
            .and_then(|next_date| next_date.and_hms_opt(0, 0, 0))
            .and_then(|next_midnight| Local.from_local_datetime(&next_midnight).earliest())
            .map(|next_midnight| {
                let seconds_until_next_date = (next_midnight - cursor).num_seconds().max(1);
                remaining_seconds.min(seconds_until_next_date)
            })
            .unwrap_or(remaining_seconds);

        if let Some((_, existing_seconds)) = results.iter_mut().find(|(date, _)| *date == play_date)
        {
            *existing_seconds += seconds_for_date as i32;
        } else {
            results.push((play_date, seconds_for_date as i32));
        }

        cursor += chrono::Duration::seconds(seconds_for_date);
        remaining_seconds -= seconds_for_date;
    }

    results
}

/// ゲームプロセスの起動結果
#[derive(Clone, Debug)]
pub struct ProcessIdentity {
    pid: sysinfo::Pid,
    parent: Option<sysinfo::Pid>,
    created_at: u64,
    exe: PathBuf,
}

pub struct LaunchedProcess {
    started_at: Instant,
    identity: ProcessIdentity,
    child: std::process::Child,
}

#[cfg(windows)]
fn process_times(handle: windows::Win32::Foundation::HANDLE) -> Option<(u64, u64)> {
    use windows::Win32::{Foundation::FILETIME, System::Threading::GetProcessTimes};
    let mut creation = FILETIME::default();
    let mut exit = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    unsafe {
        GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user).ok()?;
    }
    Some((
        (u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime),
        (u64::from(exit.dwHighDateTime) << 32) | u64::from(exit.dwLowDateTime),
    ))
}

fn launched_process_identity(child: std::process::Child, path: &Path) -> Option<LaunchedProcess> {
    #[cfg(windows)]
    let created_at = {
        use std::os::windows::io::AsRawHandle;
        process_times(windows::Win32::Foundation::HANDLE(
            child.as_raw_handle() as isize
        ))?
        .0
    };
    #[cfg(not(windows))]
    let created_at = {
        let mut system = System::new();
        system.refresh_processes();
        system
            .process(sysinfo::Pid::from(child.id() as usize))?
            .start_time()
    };
    Some(LaunchedProcess {
        started_at: Instant::now(),
        identity: ProcessIdentity {
            pid: sysinfo::Pid::from(child.id() as usize),
            parent: None,
            created_at,
            exe: fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()),
        },
        child,
    })
}

fn process_snapshot(system: &System, observed_at: Instant) -> ProcessSnapshot {
    let mut processes = Vec::with_capacity(system.processes().len());
    let mut unknown = HashMap::new();
    for process in system.processes().values() {
        #[cfg(windows)]
        let created_at = {
            use windows::Win32::{
                Foundation::CloseHandle,
                System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
            };
            let pid = process.pid().as_u32();
            unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
                .ok()
                .and_then(|handle| {
                    let times = process_times(handle);
                    unsafe {
                        let _ = CloseHandle(handle);
                    }
                    times.map(|times| times.0)
                })
        };
        #[cfg(not(windows))]
        let created_at = Some(process.start_time());
        if let Some(created_at) = created_at {
            processes.push(ProcessIdentity {
                pid: process.pid(),
                parent: process.parent(),
                created_at,
                exe: process.exe().to_path_buf(),
            });
        } else {
            unknown.insert(
                process.pid().as_u32(),
                (process.exe().to_path_buf(), process.name().to_owned()),
            );
        }
    }
    ProcessSnapshot {
        observed_at,
        processes,
        unknown,
    }
}

impl ProcessIdentity {
    fn key(&self) -> ProcessKey {
        ProcessKey {
            pid: self.pid.as_u32(),
            created_at: self.created_at,
        }
    }
}

struct ProcessSnapshot {
    observed_at: Instant,
    processes: Vec<ProcessIdentity>,
    unknown: std::collections::HashMap<u32, (PathBuf, String)>,
}

#[cfg(test)]
static SNAPSHOT_REFRESHES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

static SHARED_PROCESSES: OnceLock<Mutex<(System, Option<Arc<ProcessSnapshot>>)>> = OnceLock::new();

async fn shared_snapshot(fresh: bool) -> anyhow::Result<Arc<ProcessSnapshot>> {
    let requested_at = Instant::now();
    Ok(tokio::task::spawn_blocking(move || {
        let mut state = SHARED_PROCESSES
            .get_or_init(|| Mutex::new((System::new(), None)))
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(snapshot) = &state.1 {
            if snapshot.observed_at >= requested_at
                || (!fresh && snapshot.observed_at.elapsed() < Duration::from_millis(900))
            {
                return snapshot.clone();
            }
        }
        #[cfg(test)]
        SNAPSHOT_REFRESHES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        state.0.refresh_processes();
        let snapshot = Arc::new(process_snapshot(&state.0, Instant::now()));
        state.1 = Some(snapshot.clone());
        snapshot
    })
    .await?)
}

// Some games keep the registered .exe alive and display the game in a sibling
// .log executable it starts. This exception is only for local game capture.
fn screenshot_parent(processes: &[ProcessIdentity], foreground: ProcessKey) -> Option<ProcessKey> {
    let child = processes.iter().find(|p| p.key() == foreground)?;
    let parent = processes.iter().find(|p| Some(p.pid) == child.parent)?;
    (parent.created_at < child.created_at
        && child.exe.is_absolute()
        && child.exe.extension()?.eq_ignore_ascii_case("log")
        && parent.exe.extension()?.eq_ignore_ascii_case("exe")
        && parent.exe.with_extension(child.exe.extension()?) == child.exe)
        .then(|| parent.key())
}

pub(crate) async fn screenshot_parent_process(foreground: ProcessKey) -> Option<ProcessKey> {
    let mut snapshot = shared_snapshot(false).await.ok()?;
    // The first key press can precede the tracker's next poll of a new child.
    if !snapshot.processes.iter().any(|p| p.key() == foreground) {
        snapshot = shared_snapshot(true).await.ok()?;
    }
    screenshot_parent(&snapshot.processes, foreground)
}

#[cfg(windows)]
pub(crate) fn query_process_key(pid: u32) -> Option<ProcessKey> {
    use windows::Win32::{
        Foundation::CloseHandle,
        System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    };
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let times = process_times(handle);
    unsafe {
        let _ = CloseHandle(handle);
    }
    let (created_at, exit) = times?;
    (exit == 0).then_some(ProcessKey { pid, created_at })
}

#[cfg(windows)]
fn process_may_still_exist(key: ProcessKey) -> bool {
    use windows::Win32::{
        Foundation::CloseHandle,
        System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    };
    match unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, key.pid) } {
        Ok(handle) => {
            let times = process_times(handle);
            unsafe {
                let _ = CloseHandle(handle);
            }
            times.is_none_or(|(created_at, exit)| created_at == key.created_at && exit == 0)
        }
        // ERROR_INVALID_PARAMETER: this PID has no process object.
        Err(error) => error.code().0 as u32 != 0x80070057,
    }
}

#[cfg(not(windows))]
fn process_may_still_exist(_key: ProcessKey) -> bool {
    false
}

#[cfg(not(windows))]
pub(crate) fn query_process_key(_pid: u32) -> Option<ProcessKey> {
    None
}

fn process_timestamp_now() -> u64 {
    let since_unix_epoch = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    #[cfg(windows)]
    let timestamp = (since_unix_epoch.as_nanos() / 100) as u64 + 116_444_736_000_000_000;
    #[cfg(not(windows))]
    let timestamp = since_unix_epoch.as_secs();
    timestamp
}

fn find_launched_process<'a>(
    snapshot: &'a [ProcessIdentity],
    target: &Path,
    launched_at: u64,
) -> Option<&'a ProcessIdentity> {
    let mut candidates = snapshot.iter().filter(|process| {
        process.created_at >= launched_at
            && fs::canonicalize(&process.exe).is_ok_and(|path| path == target)
    });
    let first = candidates.next()?;
    candidates.next().is_none().then_some(first)
}

fn find_launched_steam_process<'a>(
    snapshot: &'a [ProcessIdentity],
    install_dir: &Path,
    is_game_candidate: impl Fn(&ProcessIdentity) -> bool,
) -> Option<&'a ProcessIdentity> {
    let mut inside_install = HashMap::new();
    let mut candidates = snapshot.iter().filter(|process| {
        let inside = inside_install
            .entry(process.exe.as_os_str())
            .or_insert_with(|| {
                fs::canonicalize(&process.exe).is_ok_and(|path| path.starts_with(install_dir))
            });
        *inside && is_game_candidate(process)
    });
    let first = candidates.next()?;
    candidates.next().is_none().then_some(first)
}

struct TrackedProcess {
    identity: ProcessIdentity,
    depth: usize,
    disappeared_at: Option<u64>,
}

pub(crate) struct ProcessTree {
    launched_child: Option<std::process::Child>,
    members: Vec<TrackedProcess>,
    selected: Option<sysinfo::Pid>,
    selected_depth: usize,
    follow_children: bool,
}

impl ProcessTree {
    fn new(identity: ProcessIdentity) -> Self {
        Self {
            launched_child: None,
            selected: None,
            selected_depth: 0,
            follow_children: true,
            members: vec![TrackedProcess {
                identity,
                depth: 0,
                disappeared_at: None,
            }],
        }
    }

    fn exact_body(identity: ProcessIdentity) -> Self {
        Self {
            follow_children: false,
            ..Self::new(identity)
        }
    }

    #[cfg(windows)]
    fn root_exit_timestamp(&self) -> Option<u64> {
        use std::os::windows::io::AsRawHandle;
        if self.selected_depth != 0 {
            return None;
        }
        let child = self.launched_child.as_ref()?;
        let (_, exit) = process_times(windows::Win32::Foundation::HANDLE(
            child.as_raw_handle() as isize
        ))?;
        (exit != 0).then_some(exit)
    }

    #[cfg(not(windows))]
    fn root_exit_timestamp(&self) -> Option<u64> {
        None
    }

    fn selected_key(&self) -> Option<ProcessKey> {
        let pid = self.selected?;
        self.members
            .iter()
            .find(|member| member.identity.pid == pid && member.disappeared_at.is_none())
            .map(|member| member.identity.key())
    }

    fn refresh(&mut self, snapshot: &[ProcessIdentity], config: &ProcessSearchConfig) {
        let now = process_timestamp_now();
        // Original launch handle gives an exact bound even when PID reuse was unobserved.
        #[cfg(windows)]
        if let Some(child) = self.launched_child.as_ref() {
            use std::os::windows::io::AsRawHandle;
            if let Some((_, exit)) = process_times(windows::Win32::Foundation::HANDLE(
                child.as_raw_handle() as isize,
            )) {
                if exit != 0 {
                    self.members[0].disappeared_at = Some(exit);
                }
            }
        }
        for member in &mut self.members {
            if !snapshot
                .iter()
                .any(|p| p.pid == member.identity.pid && p.created_at == member.identity.created_at)
            {
                member.disappeared_at.get_or_insert(now);
            }
        }
        loop {
            if !self.follow_children {
                break;
            }
            let mut added = false;
            for process in snapshot {
                if self.members.iter().any(|p| {
                    p.identity.pid == process.pid && p.identity.created_at == process.created_at
                }) {
                    continue;
                }
                let parent = self.members.iter().find(|parent| {
                    process.parent == Some(parent.identity.pid)
                        && process.created_at >= parent.identity.created_at
                        && parent
                            .disappeared_at
                            .is_none_or(|at| process.created_at <= at)
                        && !snapshot.iter().any(|p| {
                            p.pid == parent.identity.pid
                                && p.created_at != parent.identity.created_at
                        })
                });
                if let Some(parent) = parent {
                    let depth = parent.depth + 1;
                    self.members.push(TrackedProcess {
                        identity: process.clone(),
                        depth,
                        disappeared_at: None,
                    });
                    added = true;
                }
            }
            if !added {
                break;
            }
        }
        let selected = self
            .members
            .iter()
            .filter(|member| {
                member.depth >= self.selected_depth
                    && snapshot.iter().any(|process| {
                        process.pid == member.identity.pid
                            && process.created_at == member.identity.created_at
                            && !process.exe.as_os_str().is_empty()
                            && !config.system_folders.iter().any(|folder| {
                                process
                                    .exe
                                    .to_string_lossy()
                                    .to_lowercase()
                                    .starts_with(&folder.to_lowercase())
                            })
                    })
            })
            // Keep the validated target while alive. A child may only be a transient
            // helper; descendants are a handoff target after the current process exits.
            .min_by_key(|member| {
                (
                    self.selected != Some(member.identity.pid),
                    member.depth,
                    member.identity.created_at,
                    member.identity.pid.as_u32(),
                )
            });
        self.selected = selected.map(|member| member.identity.pid);
        if let Some(selected) = selected {
            self.selected_depth = selected.depth;
        }
    }
}

pub enum LaunchResult {
    InternetShortcut,
    UntrackedStore(&'static str),
    Local(ProcessLaunch),
}

pub enum ProcessLaunch {
    Direct(LaunchedProcess),
    Existing {
        process: ProcessIdentity,
        exact_body: bool,
    },
    VerifiedExecutable {
        path: PathBuf,
        previous: std::collections::HashSet<ProcessKey>,
        exact_body: bool,
        cancel_watch: Option<DmmCancelWatch>,
    },
    ResumeDmm {
        path: PathBuf,
        until: Instant,
    },
    Search {
        path: String,
        launched_at: u64,
    },
    InstallDirectory {
        install_dir: PathBuf,
        previous: std::collections::HashSet<ProcessKey>,
    },
}

/// プロセス検索の設定
pub struct ProcessSearchConfig {
    pub search_timeout: Duration,
    pub search_interval: Duration,
    pub system_folders: Vec<&'static str>,
}

impl Default for ProcessSearchConfig {
    fn default() -> Self {
        Self {
            search_timeout: Duration::from_secs(180),
            search_interval: Duration::from_secs(2),
            system_folders: vec!["c:\\windows"],
        }
    }
}

impl ProcessSearchConfig {
    // Never reuse the pre-launch snapshot for the first discovery probe.
    // Return to shared, slow polling after the first two seconds.
    fn discovery_probe(&self, attempt: usize) -> (bool, Duration) {
        match [300, 700, 1000].get(attempt) {
            Some(&ms) => (true, self.search_interval.min(Duration::from_millis(ms))),
            None => (false, self.search_interval),
        }
    }

    fn discovery_notice(
        &self,
        launch: &ProcessLaunch,
        registered_dmm: bool,
    ) -> (Duration, &'static str) {
        match launch {
            ProcessLaunch::VerifiedExecutable {
                exact_body: true, ..
            } if registered_dmm => {
                // The Player can restart for an update without forwarding the launch request.
                (
                    self.search_timeout.min(Duration::from_secs(30)),
                    "DMM_PLAYER_WAITING",
                )
            }
            ProcessLaunch::VerifiedExecutable {
                exact_body: true, ..
            } => (self.search_timeout, "DMM_GAME_NOT_DETECTED"),
            _ => (self.search_timeout, "STORE_GAME_NOT_DETECTED"),
        }
    }
}

fn store_launcher_notice(path: &Path) -> Option<&'static str> {
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_CLASSES_ROOT, RegKey};
        let actual = path.canonicalize().ok()?;
        let classes = RegKey::predef(HKEY_CLASSES_ROOT);
        for (scheme, notice) in [
            ("steam", "STORE_GAME_NOT_DETECTED"),
            ("dmmgameplayer", "DMM_GAME_NOT_DETECTED"),
        ] {
            let Ok(key) = classes.open_subkey(format!(r"{scheme}\shell\open\command")) else {
                continue;
            };
            let Ok(command) = key.get_value::<String, _>("") else {
                continue;
            };
            let command = command.trim_start();
            let executable = if let Some(quoted) = command.strip_prefix('"') {
                quoted.split('"').next()
            } else {
                command.split_whitespace().next()
            };
            if executable
                .and_then(|path| Path::new(path).canonicalize().ok())
                .as_ref()
                == Some(&actual)
            {
                return Some(notice);
            }
        }
    }
    None
}

/// ゲームを起動する
///
/// # Arguments
/// * `element` - 起動するゲームのCollectionElement
///
/// # Returns
/// * `Ok(LaunchResult)` - 起動成功時
/// * `Err` - 起動失敗時
pub fn registered_launch_path(element: &CollectionElement) -> anyhow::Result<&str> {
    match (&element.exe_path, &element.lnk_path) {
        (Some(p), _) | (None, Some(p)) => Ok(p),
        (None, None) => Err(anyhow::anyhow!(
            "実行ファイルまたはショートカットが見つかりません"
        )),
    }
}

pub async fn launch_game(
    app: &AppHandle,
    element: &CollectionElement,
    pause_manager: &PauseManager,
    owner: TrackingOwner,
    requested_at: Instant,
) -> anyhow::Result<LaunchResult> {
    let path_str = registered_launch_path(element)?.to_owned();
    if is_internet_shortcut(&path_str) {
        let contents = read_internet_shortcut(&path_str)?;
        let scheme = get_internet_shortcut_value(&contents, "URL")
            .and_then(|url| url.split_once(':'))
            .map(|(scheme, _)| scheme);
        let steam = scheme.is_some_and(|scheme| scheme.eq_ignore_ascii_case("steam"));
        let dmm = scheme.is_some_and(|scheme| scheme.eq_ignore_ascii_case("dmmgameplayer"));
        let app_id = steam_shortcut_tracking_id(&contents);
        let target = app_id.map(find_steam_game_install_dir);
        pause_manager.set_presence_origin(owner, shortcut_origin(steam, dmm, &target));
        let mut preferred = match (&target, app_id) {
            (Some(SteamInstall::Matched(install)), Some(id))
                if is_plain_steam_launch(&contents, id) =>
            {
                steam_standard_executable(id, install)
            }
            _ => None,
        };
        let dmm_target = dmm.then(|| resolve_explicit_dmm_shortcut(&contents)).flatten();
        let scope = dmm_target.as_ref().and_then(|target| target.shortcut_scope(&path_str, &contents));
        if let Some(previous) = pause_manager.store_launch_scope(owner) {
            anyhow::ensure!(
                matches!(previous, StoreLaunchScope::Dmm(ref prior) if Some(prior) == scope.as_ref()),
                "LAUNCH_SCOPE_UNAVAILABLE: 前回のDMM起動先と一致しません"
            );
        }
        if let Some(target) = &dmm_target {
            preferred = target.executable.clone();
        }
        let exact_body = dmm && preferred.is_some();
        let previous = if dmm_target.is_some() || matches!(&target, Some(SteamInstall::Matched(_))) {
            let snapshot = shared_snapshot(true).await?;
            if let Some(path) = preferred.as_deref() {
                if let Some(process) = probe_exact_executable(&snapshot, path)? {
                    if exact_body {
                        require_game_window(&process)?;
                    }
                    return Ok(LaunchResult::Local(ProcessLaunch::Existing {
                        process,
                        exact_body,
                    }));
                }
            }
            if let Some(target) = &dmm_target {
                ensure_clear_install_directories(
                    &snapshot,
                    std::slice::from_ref(&target.install_dir),
                )?;
            }
            Some(
                snapshot
                    .processes
                    .iter()
                    .map(ProcessIdentity::key)
                    .collect(),
            )
        } else {
            None
        };
        if let Some(scope) = scope {
            anyhow::ensure!(
                pause_manager.remember_store_launch_scope(owner, StoreLaunchScope::Dmm(scope)),
                "LAUNCH_SCOPE_UNAVAILABLE: DMMの起動予約が変更されました"
            );
        }
        let cancel_watch = dmm_target.as_ref().and_then(|target| target.executable.as_deref())
            .and_then(DmmCancelWatch::start);
        log::info!("Launch dispatch session={} route=url dmm={dmm} steam={steam} request_ms={}",
            owner.session_id(), requested_at.elapsed().as_millis());
        let shell = tauri::async_runtime::spawn_blocking(move || {
            if dmm_target.is_some() {
                anyhow::ensure!(
                    read_internet_shortcut(&path_str)? == contents,
                    "STORE_LAUNCH_FAILED"
                );
            }
            open_shell_shortcut(&path_str)
        })
        .await
        .map_err(|_| anyhow::anyhow!("LAUNCH_RESULT_UNCERTAIN"))?;
        if let Err(error) = shell {
            if steam || dmm {
                let code = if error
                    .downcast_ref::<windows::core::Error>()
                    .is_some_and(|error| error.code().0 as u32 == 0x80070483)
                {
                    "STORE_LAUNCHER_UNAVAILABLE"
                } else {
                    "STORE_LAUNCH_FAILED"
                };
                return Err(anyhow::anyhow!("{code}"));
            }
            return Err(error);
        }
        if let Some(previous) = previous {
            if let Some(path) = preferred {
                return Ok(LaunchResult::Local(ProcessLaunch::VerifiedExecutable {
                    path,
                    previous,
                    exact_body,
                    cancel_watch,
                }));
            }
            if let Some(SteamInstall::Matched(install_dir)) = target {
                return Ok(LaunchResult::Local(ProcessLaunch::InstallDirectory {
                    install_dir,
                    previous,
                }));
            }
        }
        if dmm {
            return Ok(LaunchResult::UntrackedStore("DMM_GAME_NOT_DETECTED"));
        }
        if steam {
            return Ok(LaunchResult::UntrackedStore("STORE_GAME_NOT_DETECTED"));
        }
        return Ok(LaunchResult::InternetShortcut);
    }

    let path = std::path::Path::new(&path_str);
    let launched_at = process_timestamp_now();
    let is_link = path_str.to_ascii_lowercase().ends_with(".lnk");
    let launcher_notice = if is_link {
        get_exe_path_from_lnk(&path_str)
            .await
            .ok()
            .and_then(|path| store_launcher_notice(Path::new(&path)))
    } else {
        store_launcher_notice(path)
    };
    if !is_link {
        let candidate = path.to_path_buf();
        let classify = pause_manager.resolve_presence_origin();
        let resolution = Instant::now();
        let (dmm, steam, origin) = tokio::task::spawn_blocking(move || {
            let (dmm, membership) = inspect_dmm_executable(&candidate, classify);
            let dmm_found = matches!(dmm, Ok(Some(_)));
            let steam = membership.can_check_steam()
                .then(|| resolve_steam_launch(&candidate)).flatten();
            let origin = if classify {
                executable_origin(&candidate, membership, dmm_found, steam.is_some())
            } else if dmm_found || steam.is_some() {
                PresenceOrigin::Store
            } else {
                PresenceOrigin::Unresolved
            };
            (dmm, steam.filter(|target| steam_handler_matches(&target.client)), origin)
        })
        .await?;
        log::info!("Launch store check session={} resolution_ms={}", owner.session_id(), resolution.elapsed().as_millis());
        pause_manager.set_presence_origin(owner, origin);
        let (dmm, steam) = match (dmm?, steam) {
            (Some(_), Some(_)) => (None, None),
            unambiguous => unambiguous,
        };
        match pause_manager.store_launch_scope(owner) {
            Some(StoreLaunchScope::Dmm(previous)) => anyhow::ensure!(
                dmm.as_ref().is_some_and(|launch| launch.scope == previous),
                "LAUNCH_SCOPE_UNAVAILABLE: DMMの公式ショートカットを再確認できません"
            ),
            Some(StoreLaunchScope::Steam(previous)) => anyhow::ensure!(
                steam.as_ref() == Some(&previous),
                "LAUNCH_SCOPE_UNAVAILABLE: Steamの起動先を再確認できません"
            ),
            None => {}
        }
        if let Some(dmm) = dmm {
            let verification = Instant::now();
            let player = tokio::task::spawn_blocking(VerifiedDmmPlayer::prepare).await?;
            let verification_ms = verification.elapsed().as_millis();
            let snapshot = shared_snapshot(true).await?;
            if let Some(process) = probe_exact_executable(&snapshot, &dmm.scope.executable)? {
                require_game_window(&process)?;
                return Ok(LaunchResult::Local(ProcessLaunch::Existing {
                    process,
                    exact_body: true,
                }));
            }
            ensure_clear_install_directories(&snapshot, std::slice::from_ref(&dmm.scope.install_dir))?;
            let previous = snapshot.processes.iter().map(ProcessIdentity::key).collect();
            let executable = dmm.scope.executable.clone();
            let player = player?;
            anyhow::ensure!(
                pause_manager.remember_store_launch_scope(owner, StoreLaunchScope::Dmm(dmm.scope.clone())),
                "LAUNCH_SCOPE_UNAVAILABLE: DMMの起動予約が変更されました"
            );
            let cancel_watch = DmmCancelWatch::start(&executable);
            log::info!("Launch dispatch session={} route=dmm_player verification_ms={verification_ms} request_ms={}",
                owner.session_id(), requested_at.elapsed().as_millis());
            tauri::async_runtime::spawn_blocking(move || dmm.open(player))
                .await
                .map_err(|_| anyhow::anyhow!("LAUNCH_RESULT_UNCERTAIN"))??;
            return Ok(LaunchResult::Local(ProcessLaunch::VerifiedExecutable {
                path: executable,
                previous,
                exact_body: true,
                cancel_watch,
            }));
        }
        if let Some(steam) = steam {
            let snapshot = shared_snapshot(true).await?;
            let (running, _) = probe_game_copies(
                &snapshot, &steam.registered_executable, Some(&steam.executable),
            )?;
            if let Some(process) = running {
                return Ok(LaunchResult::Local(ProcessLaunch::Existing {
                    process,
                    exact_body: false,
                }));
            }
            let previous = snapshot
                .processes
                .iter()
                .map(ProcessIdentity::key)
                .collect();
            let directory = app.path().app_config_dir()?;
            if steam.registered_executable != steam.executable {
                anyhow::ensure!(
                    pause_manager.remember_store_launch_scope(owner, StoreLaunchScope::Steam(steam.clone())),
                    "LAUNCH_SCOPE_UNAVAILABLE: Steamの起動予約が変更されました"
                );
            }
            log::info!("Launch dispatch session={} route=steam request_ms={}",
                owner.session_id(), requested_at.elapsed().as_millis());
            tauri::async_runtime::spawn_blocking(move || {
                open_generated_steam_shortcut(&directory, &steam.client, steam.app_id)
            })
            .await
            .map_err(|_| anyhow::anyhow!("LAUNCH_RESULT_UNCERTAIN"))?
            .map_err(|error| {
                if error.to_string() == "STORE_LAUNCHER_UNAVAILABLE" {
                    error
                } else {
                    anyhow::anyhow!("STORE_LAUNCH_FAILED")
                }
            })?;
            return Ok(LaunchResult::Local(ProcessLaunch::VerifiedExecutable {
                path: steam.executable,
                previous,
                exact_body: false,
                cancel_watch: None,
            }));
        }
    }
    let route = if is_link { "lnk" } else { "exe" };
    log::info!("Launch dispatch session={} route={route} request_ms={}",
        owner.session_id(), requested_at.elapsed().as_millis());
    let launched = if is_link {
        let shortcut = path_str.clone();
        tauri::async_runtime::spawn_blocking(move || open_shell_shortcut(&shortcut))
            .await
            .map_err(|_| anyhow::anyhow!("LAUNCH_RESULT_UNCERTAIN"))??;
        Ok(None)
    } else {
        let parent_dir = path
            .parent()
            .ok_or_else(|| anyhow::anyhow!("親ディレクトリが見つかりません"))?;
        std::process::Command::new(path)
            .current_dir(parent_dir)
            .spawn()
            .map(|child| launched_process_identity(child, path))
    }
    .map_err(|error: std::io::Error| {
        anyhow::anyhow!("ゲームを起動できませんでした ({:?})", error.kind())
    })?;

    if let Some(notice) = launcher_notice {
        return Ok(LaunchResult::UntrackedStore(notice));
    }
    Ok(LaunchResult::Local(match launched {
        Some(launched) => ProcessLaunch::Direct(launched),
        None => ProcessLaunch::Search {
            path: path_str,
            launched_at,
        },
    }))
}

pub(super) const LATE_DISCOVERY_LIMIT: Duration = Duration::from_secs(600);

fn is_plain_steam_launch(contents: &str, id: u32) -> bool {
    get_internet_shortcut_value(contents, "URL").is_some_and(|url| {
        [
            format!("steam://rungameid/{id}"),
            format!("steam://run/{id}"),
        ]
        .iter()
        .any(|plain| url.eq_ignore_ascii_case(plain))
    })
}

fn shortcut_origin(steam: bool, dmm: bool, install: &Option<SteamInstall>) -> PresenceOrigin {
    if matches!(install, Some(SteamInstall::Ambiguous | SteamInstall::Unavailable)) {
        PresenceOrigin::Unresolved
    } else if steam || dmm {
        PresenceOrigin::Store
    } else {
        PresenceOrigin::Unresolved
    }
}

fn path_origin(steam: bool, dmm: DmmMembership) -> PresenceOrigin {
    match (steam, dmm) {
        (_, DmmMembership::Ambiguous | DmmMembership::Incomplete) | (true, DmmMembership::Registered) => PresenceOrigin::Unresolved,
        (true, _) | (_, DmmMembership::Registered) => PresenceOrigin::Store,
        _ => PresenceOrigin::Ordinary,
    }
}

fn executable_origin(path: &Path, mut membership: DmmMembership, dmm: bool, steam: bool) -> PresenceOrigin {
    let Ok(canonical) = path.canonicalize() else { return PresenceOrigin::Unresolved; };
    if dmm && membership == DmmMembership::Unmatched {
        membership = DmmMembership::Registered;
    }
    path_origin(steam || steamapps_ancestor(path).is_some() || steamapps_ancestor(&canonical).is_some(), membership)
}

pub(super) async fn probe_registered_process(
    path: &str,
    recheck: bool,
    previous_scope: Option<StoreLaunchScope>,
) -> anyhow::Result<Option<ProcessLaunch>> {
    probe_registered_process_for_owner(path, recheck, previous_scope, None).await
}

pub(super) async fn probe_registered_process_for_owner(
    path: &str,
    recheck: bool,
    previous_scope: Option<StoreLaunchScope>,
    presence: Option<(&PauseManager, TrackingOwner)>,
) -> anyhow::Result<Option<ProcessLaunch>> {
    let (previous_dmm_scope, previous_steam) = match previous_scope {
        Some(StoreLaunchScope::Dmm(scope)) => (Some(scope), None),
        Some(StoreLaunchScope::Steam(scope)) => (None, Some(scope)),
        None => (None, None),
    };
    let classify = presence.is_some_and(|(manager, _)| manager.resolve_presence_origin());
    let mut origin = PresenceOrigin::Unresolved;
    let mut evidence_path = None;
    let mut possible_directories: Vec<_> = previous_dmm_scope
        .iter()
        .map(|scope| scope.install_dir.clone())
        .collect();
    let mut scoped_dmm = previous_dmm_scope.is_some();
    // During PLAYER updates the user may start the registered copy manually.
    // Recheck both paths before retrying, even if the DMM config is unavailable.
    let mut installed_body = previous_dmm_scope.as_ref().map(|scope| scope.executable.clone());
    let mut steam_body = previous_steam.as_ref().map(|scope| scope.executable.clone());
    let mut dmm = scoped_dmm;
    let mut special_link = false;
    let registered_exe = Path::new(path)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"));
    let resolved = if is_internet_shortcut(path) {
        let contents = read_internet_shortcut(path).map_err(|error| {
            if recheck {
                anyhow::anyhow!("LAUNCH_SCOPE_UNAVAILABLE: 元のURLを読み取れません")
            } else {
                error
            }
        })?;
        dmm = get_internet_shortcut_value(&contents, "URL").is_some_and(|url| {
            url.split_once(':')
                .is_some_and(|(scheme, _)| scheme.eq_ignore_ascii_case("dmmgameplayer"))
        });
        let steam = get_internet_shortcut_value(&contents, "URL").is_some_and(|url| {
            url.split_once(':').is_some_and(|(scheme, _)| scheme.eq_ignore_ascii_case("steam"))
        });
        origin = shortcut_origin(steam, dmm, &None);
        let target = dmm.then(|| resolve_explicit_dmm_shortcut(&contents)).flatten();
        if let Some(prior) = &previous_dmm_scope {
            anyhow::ensure!(
                target.as_ref().and_then(|game| game.shortcut_scope(path, &contents)).as_ref() == Some(prior),
                "LAUNCH_SCOPE_UNAVAILABLE: 前回のDMM起動先と一致しません"
            );
        }
        if dmm {
            target.and_then(|target| {
                scoped_dmm = true;
                possible_directories.push(target.install_dir);
                target.executable
            })
        } else if let Some(id) = steam_shortcut_tracking_id(&contents) {
            let install = Some(find_steam_game_install_dir(id));
            origin = shortcut_origin(steam, dmm, &install);
            if let Some(SteamInstall::Matched(install)) = install {
                let preferred = is_plain_steam_launch(&contents, id)
                    .then(|| steam_standard_executable(id, &install))
                    .flatten();
                if preferred.is_none() && recheck {
                    possible_directories.push(install);
                }
                preferred
            } else if recheck {
                anyhow::bail!("LAUNCH_SCOPE_UNAVAILABLE: Steam インストール先を確認できません");
            } else {
                None
            }
        } else {
            None
        }
    } else {
        let executable = if path.to_ascii_lowercase().ends_with(".lnk") {
            let mut links = match get_lnk_metadatas(vec![path]) {
                Ok(links) => links,
                Err(_) if !recheck => return Ok(None),
                Err(_) => anyhow::bail!(
                    "LAUNCH_SCOPE_UNAVAILABLE: ショートカットのリンク先を確認できません"
                ),
            };
            let link = links
                .remove(path)
                .context("ショートカットのリンク先を確認できません")?;
            special_link = link.has_arguments;
            Some(PathBuf::from(link.path))
        } else {
            Some(PathBuf::from(path))
        };
        match executable.map(|exe| exe.canonicalize()).transpose() {
            current if previous_steam.as_ref().is_some_and(|scope| {
                current.as_ref().ok().and_then(Option::as_ref) != Some(&scope.registered_executable)
            }) => {
                let snapshot = shared_snapshot(true).await?;
                if let Some(body) = &steam_body {
                    anyhow::ensure!(probe_exact_executable(&snapshot, body)?.is_none(),
                        "LAUNCH_CANDIDATE_AMBIGUOUS: 前回のSteam起動先が稼働中です");
                }
                anyhow::bail!("LAUNCH_SCOPE_UNAVAILABLE: 前回のSteam起動先と登録実体が一致しません");
            }
            Ok(Some(canonical))
                if previous_dmm_scope
                    .as_ref()
                    .is_some_and(|scope| scope.registered_executable != canonical) =>
            {
                let snapshot = shared_snapshot(true).await?;
                ensure_clear_install_directories(&snapshot, &possible_directories)?;
                anyhow::bail!("LAUNCH_SCOPE_UNAVAILABLE: 前回のDMM起動先と登録実体が一致しません");
            }
            Ok(Some(canonical)) => {
                evidence_path = Some(canonical.clone());
                if let Some(notice) = store_launcher_notice(&canonical) {
                    dmm = notice == "DMM_GAME_NOT_DETECTED";
                    origin = PresenceOrigin::Store;
                    None
                } else {
                    if recheck && !scoped_dmm && registered_exe && previous_steam.is_none() {
                        let executable = canonical.clone();
                        if let Some(target) = tokio::task::spawn_blocking(move || {
                            registered_dmm_executable_scope(&executable)
                        })
                        .await?
                        {
                            dmm = true;
                            scoped_dmm = true;
                            installed_body = target.executable;
                            possible_directories.push(target.install_dir);
                        }
                    }
                    Some(canonical)
                }
            }
            Err(_) if recheck => {
                if scoped_dmm {
                    let snapshot = shared_snapshot(true).await?;
                    ensure_clear_install_directories(&snapshot, &possible_directories)?;
                }
                anyhow::bail!("LAUNCH_SCOPE_UNAVAILABLE: 実行ファイルの実体を確認できません")
            }
            _ => None,
        }
    };

    // A link's already resolved target is the only origin evidence needed by this path.
    if classify && !registered_exe && !is_internet_shortcut(path) {
        if let Some(canonical) = evidence_path.clone() {
            let steam = steamapps_ancestor(&canonical).is_some();
            let membership = tokio::task::spawn_blocking(move || dmm_membership(&canonical)).await?;
            if origin != PresenceOrigin::Store {
                origin = path_origin(steam, membership);
            }
        }
    }
    if !registered_exe || origin == PresenceOrigin::Store {
        if let Some((manager, owner)) = presence { manager.set_presence_origin(owner, origin); }
    }

    // Unknown shortcut formats still need a conservative check before retry.
    if dmm && recheck && !scoped_dmm {
        if let Some(file) =
            dirs::config_dir().map(|root| root.join("dmmgameplayer5").join("dmmgame.cnf"))
        {
            let dirs = crate::domain::file::read_dmm_install_dirs(&file).map_err(|_| {
                anyhow::anyhow!("LAUNCH_SCOPE_UNAVAILABLE: DMM インストール先を確認できません")
            })?;
            anyhow::ensure!(
                !dirs.is_empty(),
                "LAUNCH_SCOPE_UNAVAILABLE: DMM インストール先を確認できません"
            );
            possible_directories.extend(dirs);
        }
    }

    if special_link && !recheck {
        return Ok(None);
    }
    let snapshot = shared_snapshot(true).await?;
    let found = match resolved {
        Some(target) => {
            // With no outstanding PLAYER request, resolve a possible second path.
            // Avoid hashing games on the common path where neither process exists.
            if registered_exe && !scoped_dmm && steam_body.is_none() && (recheck || snapshot.processes.iter().any(|p| {
                p.exe.file_name().zip(target.file_name())
                    .is_some_and(|(name, expected)| name.eq_ignore_ascii_case(expected))
            })) {
                let registered = target.clone();
                (installed_body, steam_body) = tokio::task::spawn_blocking(move || {
                    if !recheck {
                        if let Some(scope) = registered_dmm_executable_scope(&registered) {
                            return (scope.executable, None);
                        }
                    }
                    let steam = (steamapps_ancestor(&registered).is_none()
                        && dmm_membership(&registered).can_check_steam())
                        .then(|| resolve_steam_launch(&registered)).flatten();
                    (None, steam.map(|launch| launch.executable))
                }).await?;
            }
            let alternate = installed_body.as_deref().or(steam_body.as_deref());
            let (process, _) = probe_game_copies(&snapshot, &target, alternate)?;
            // A running DMM body still needs a game window when the official
            // shortcut has been removed, including when both paths coincide.
            dmm |= installed_body.is_some();
            process
        }
        None => None,
    };
    if found.is_none() {
        ensure_clear_install_directories(&snapshot, &possible_directories)?;
    }
    if special_link {
        anyhow::ensure!(
            !recheck || found.is_none(),
            "LAUNCH_CANDIDATE_AMBIGUOUS: 引数付きショートカットと同じ実行ファイルが稼働中です"
        );
        return Ok(None);
    }
    if let Some(process) = found.as_ref() {
        if steam_body.is_some() {
            origin = PresenceOrigin::Store;
        } else if !dmm && registered_exe {
            let path = PathBuf::from(path);
            (dmm, origin) = tokio::task::spawn_blocking(move || {
                let (launch, membership) = inspect_dmm_executable(&path, classify);
                let launch = launch.ok().flatten();
                let origin = if classify {
                    executable_origin(&path, membership, launch.is_some(), false)
                } else if launch.is_some() { PresenceOrigin::Store } else { PresenceOrigin::Unresolved };
                (launch.is_some(), origin)
            }).await?;
        } else if dmm && registered_exe {
            origin = PresenceOrigin::Store;
        }
        if dmm {
            require_game_window(process)?;
        }
        if let Some((manager, owner)) = presence { manager.set_presence_origin(owner, origin); }
    }
    Ok(found.map(|process| ProcessLaunch::Existing {
        process,
        exact_body: dmm,
    }))
}

fn ensure_clear_install_directories(
    snapshot: &ProcessSnapshot,
    directories: &[PathBuf],
) -> anyhow::Result<()> {
    if directories.is_empty() {
        return Ok(());
    }
    let related = |exe: &Path| {
        exe.canonicalize()
            .ok()
            .or_else(|| exe.parent()?.canonicalize().ok())
            .is_some_and(|path| directories.iter().any(|directory| path.starts_with(directory)))
    };
    anyhow::ensure!(
        !snapshot.processes.iter().any(|process| related(&process.exe))
            && !snapshot.unknown.values().any(|(exe, _)| related(exe)),
        "LAUNCH_CANDIDATE_AMBIGUOUS: 起動済みの本体候補を一意に確認できません"
    );
    Ok(())
}

fn require_game_window(process: &ProcessIdentity) -> anyhow::Result<()> {
    let key = process.key();
    anyhow::ensure!(
        crate::interface::logic::has_game_window(key.pid) && query_process_key(key.pid) == Some(key),
        "LAUNCH_CANDIDATE_AMBIGUOUS: 起動済みの本体候補のウィンドウを確認できません"
    );
    Ok(())
}

fn probe_game_copies(
    snapshot: &ProcessSnapshot,
    target: &Path,
    installed: Option<&Path>,
) -> anyhow::Result<(Option<ProcessIdentity>, bool)> {
    let registered = probe_exact_executable(snapshot, target)?;
    if let Some(body) = installed.filter(|body| *body != target) {
        if let Some(process) = probe_exact_executable(snapshot, body)? {
            anyhow::ensure!(
                registered.is_none(),
                "LAUNCH_CANDIDATE_AMBIGUOUS: 登録先とストアのインストール先の両方でゲームが起動しています"
            );
            return Ok((Some(process), true));
        }
    }
    Ok((registered, false))
}

fn probe_exact_executable(
    snapshot: &ProcessSnapshot,
    target: &Path,
) -> anyhow::Result<Option<ProcessIdentity>> {
    anyhow::ensure!(
        !snapshot.unknown.values().any(|(exe, name)| {
            match exe.canonicalize() {
                Ok(actual) => actual == target,
                Err(_) => target
                    .file_name()
                    .and_then(|file| file.to_str())
                    .is_some_and(|filename| filename.eq_ignore_ascii_case(name)),
            }
        }),
        "LAUNCH_CANDIDATE_AMBIGUOUS: 対象プロセスの作成時刻を確認できません"
    );
    // Share path resolution only within this probe. Each PID still counts
    // separately when detecting ambiguous matches.
    let mut matching_paths = HashMap::new();
    let mut candidates = snapshot.processes.iter().filter(|process| {
        *matching_paths
            .entry(process.exe.as_os_str())
            .or_insert_with(|| process.exe.canonicalize().is_ok_and(|path| path == target))
    });
    let first = candidates.next().cloned();
    anyhow::ensure!(
        candidates.next().is_none(),
        "LAUNCH_CANDIDATE_AMBIGUOUS: 起動済みのゲーム本体を一意に確認できません"
    );
    Ok(first)
}

/// ゲームプロセスモニター
///
/// ゲームプロセスを監視し、プレイ時間を記録する責務を持つ構造体
pub struct GameProcessMonitor<R: RepositoriesExt + Send + Sync + 'static> {
    handle: Arc<AppHandle>,
    repositories: Arc<R>,
    pause_manager: Arc<PauseManager>,
    collection: CollectionUseCase<R>,
    element_id: i32,
    tracking_owner: TrackingOwner,
}

impl<R: RepositoriesExt + Send + Sync + 'static> GameProcessMonitor<R> {
    pub fn new(
        handle: Arc<AppHandle>,
        collection: CollectionUseCase<R>,
        repositories: Arc<R>,
        pause_manager: Arc<PauseManager>,
        element_id: i32,
        tracking_owner: TrackingOwner,
    ) -> Self {
        Self {
            handle,
            repositories,
            pause_manager,
            collection,
            element_id,
            tracking_owner,
        }
    }

    async fn register_pause_shortcut(&self) {
        let mut binding = self.pause_manager.lock_pause_shortcut().await;
        if binding.active.is_some() {
            return;
        }
        let setting = self
            .repositories
            .collection_repository()
            .get_app_setting("pause_shortcut_key".to_string())
            .await;
        let key = match setting {
            Ok(Some(key)) if !key.trim().is_empty() => key,
            Ok(_) => return,
            Err(error) => {
                log::warn!("Failed to read pause shortcut: {error}");
                return;
            }
        };
        let Ok(shortcut) = key.trim().parse::<Shortcut>() else {
            log::warn!("Invalid pause shortcut setting");
            return;
        };
        if !self
            .pause_manager
            .tracking_game_guard(self.element_id, None)
            .is_some_and(|(session, _)| session.owner == self.tracking_owner)
        {
            return;
        }
        // A registered launch or screenshot key is not owned by the pause control.
        if self.handle.global_shortcut().is_registered(shortcut) {
            log::warn!("Pause shortcut is already registered by another action");
            return;
        }
        match self.handle.global_shortcut().register(shortcut) {
            Ok(()) => binding.active = Some(shortcut),
            Err(error) => log::warn!("Failed to register pause shortcut: {error}"),
        }
    }

    pub(crate) async fn find_game_process(
        &self,
        launch: ProcessLaunch,
        config: &ProcessSearchConfig,
    ) -> Option<(ProcessTree, Instant, bool)> {
        let search_start = Instant::now();
        let mut uncertain = false;
        let mut discovery_end = search_start + config.search_timeout + LATE_DISCOVERY_LIMIT;
        let (notice_after, notice) = config.discovery_notice(
            &launch,
            self.pause_manager
                .store_launch_scope(self.tracking_owner)
                .is_some_and(|scope| matches!(scope, StoreLaunchScope::Dmm(game)
                    if !is_internet_shortcut(&game.registered_executable.to_string_lossy()))),
        );
        let mut requested = false;
        let mut attempt = 0;
        let probe = self.pause_manager.probe_signal(self.tracking_owner)?;
        let mut verified = None;
        let mut cancel_watch = None;
        let mut logged_dmm_process = false;
        let (mut tree, search, directory) = match launch {
            ProcessLaunch::Existing { process, exact_body } => {
                if let Ok(snapshot) = shared_snapshot(true).await {
                    let mut tree = if exact_body {
                        ProcessTree::exact_body(process)
                    } else {
                        ProcessTree::new(process)
                    };
                    tree.refresh(&snapshot.processes, config);
                    if tree.selected_key().is_some_and(|key| {
                        self.pause_manager.claim_process(self.tracking_owner, key)
                    }) {
                        let _ = self.handle.emit("tracking-state-changed", ());
                        return Some((tree, snapshot.observed_at, true));
                    }
                }
                if self
                    .pause_manager
                    .release_unissued_discovery(self.tracking_owner)
                {
                    let _ = self.handle.emit("tracking-state-changed", ());
                }
                return None;
            }
            ProcessLaunch::Direct(launched) => {
                let process = launched.identity.key();
                let mut tree = ProcessTree::new(launched.identity);
                tree.selected = Some(sysinfo::Pid::from(process.pid as usize));
                tree.launched_child = Some(launched.child);
                if self
                    .pause_manager
                    .claim_process(self.tracking_owner, process)
                {
                    let _ = self.handle.emit("tracking-state-changed", ());
                    return Some((tree, launched.started_at, false));
                }
                self.pause_manager
                    .mark_uncertain(self.tracking_owner, discovery_end);
                let _ = self.handle.emit("tracking-state-changed", ());
                return None;
            }
            ProcessLaunch::VerifiedExecutable {
                path,
                previous,
                exact_body,
                cancel_watch: watch,
            } => {
                cancel_watch = watch;
                verified = Some((path, previous, exact_body));
                (None, None, None)
            }
            ProcessLaunch::ResumeDmm { path, until } => {
                // The first request already checked that no matching body was running.
                // Resume its exact-path and window checks without repeating the notice.
                uncertain = true;
                discovery_end = until;
                verified = Some((path, Default::default(), true));
                (None, None, None)
            }
            ProcessLaunch::Search { path, launched_at } => {
                let target = if path.to_lowercase().ends_with(".lnk") {
                    get_exe_path_from_lnk(&path).await.ok()
                } else {
                    Some(path)
                };
                (
                    None,
                    target
                        .and_then(|path| fs::canonicalize(path).ok())
                        .map(|path| (path, launched_at)),
                    None,
                )
            }
            ProcessLaunch::InstallDirectory {
                install_dir,
                previous,
            } => (None, None, Some((install_dir, previous))),
        };

        let rejected = async move {
            if let Some(watch) = cancel_watch {
                if watch.cancelled().await {
                    return;
                }
            }
            std::future::pending::<()>().await
        };
        tokio::pin!(rejected);
        let mut checked_rejection = false;
        loop {
            if !self.pause_manager.can_discover(self.tracking_owner) {
                return None;
            }
            if !uncertain && self.pause_manager.uncertain_owner(self.element_id) == Some(self.tracking_owner) {
                uncertain = true;
            }
            let elapsed = search_start.elapsed();
            if self.pause_manager.is_shutting_down() {
                self.pause_manager
                    .mark_uncertain(self.tracking_owner, discovery_end);
                return None;
            }
            if !uncertain && elapsed >= notice_after {
                log::info!("Launch still waiting session={} elapsed_ms={} notice={notice}",
                    self.tracking_owner.session_id(), elapsed.as_millis());
                uncertain = true;
                self.pause_manager
                    .mark_uncertain(self.tracking_owner, discovery_end);
                let _ = self.handle.emit("tracking-state-changed", ());
                let _ = self.handle.emit("game-launch-notice", (self.element_id, notice));
            }
            if Instant::now() >= discovery_end {
                return None;
            }

            let (fresh, delay) = config.discovery_probe(attempt);
            if let Ok(snapshot) = shared_snapshot(requested || (!uncertain && fresh)).await {
                if tree.is_none() {
                    let candidate = if let Some((target, previous, _)) = &verified {
                        probe_exact_executable(&snapshot, target)
                            .ok()
                            .flatten()
                            .filter(|process| !previous.contains(&process.key()))
                    } else if let Some((target, launched_at)) = search.as_ref() {
                        find_launched_process(&snapshot.processes, target, *launched_at)
                            .cloned()
                    } else if let Some((target, previous)) = directory.as_ref() {
                        find_launched_steam_process(&snapshot.processes, target, |process| {
                            !previous.contains(&process.key())
                                && crate::interface::logic::has_game_window(process.pid.as_u32())
                        })
                        .cloned()
                    } else {
                        None
                    };
                    let exact_body = verified
                        .as_ref()
                        .is_some_and(|(_, _, exact_body)| *exact_body);
                    tree = candidate.and_then(|process| {
                        if exact_body {
                            if !logged_dmm_process {
                                log::info!("Launch DMM process observed session={} discovery_ms={}",
                                    self.tracking_owner.session_id(), search_start.elapsed().as_millis());
                                logged_dmm_process = true;
                            }
                            require_game_window(&process).ok()?;
                            Some(ProcessTree::exact_body(process))
                        } else {
                            Some(ProcessTree::new(process))
                        }
                    });
                }
                if let Some(candidate) = tree.as_mut() {
                    candidate.refresh(&snapshot.processes, config);
                    if let Some(process) = candidate.selected_key() {
                        if self
                            .pause_manager
                            .claim_process(self.tracking_owner, process)
                        {
                            let _ = self.handle.emit("tracking-state-changed", ());
                            return tree.map(|tree| (tree, snapshot.observed_at, requested));
                        }
                    } else if search.is_some() || directory.is_some() || verified.is_some() {
                        tree = None;
                    }
                }
            }
            requested = false;
            let delay = if uncertain { config.search_interval } else { delay };
            tokio::select! {
                _ = probe.notified() => requested = true,
                _ = tokio::time::sleep(delay) => attempt += 1,
                _ = &mut rejected, if !checked_rejection && !logged_dmm_process => {
                    checked_rejection = true;
                    // A real game always wins over log evidence, even if its
                    // window has not yet appeared. Never release on probe errors.
                    if let (Some((path, _, true)), Ok(snapshot)) = (&verified, shared_snapshot(true).await) {
                        if matches!(probe_exact_executable(&snapshot, path), Ok(None))
                            && self.pause_manager.release_rejected_dmm(self.tracking_owner)
                        {
                            log::info!("DMM elevation cancelled session={}", self.tracking_owner.session_id());
                            let _ = self.handle.emit("tracking-state-changed", ());
                            return None;
                        }
                    }
                }
            }
        }
    }

    async fn commit_play_time(&self, play_time: PendingPlayTime) -> anyhow::Result<()> {
        let _guards = self
            .collection
            .acquire_game_mutations([self.element_id])
            .await?;
        anyhow::ensure!(self
            .pause_manager
            .current_owner_guard(self.tracking_owner)
            .is_some());
        let root = get_save_root_abs_dir(&self.handle);
        let operation_id = play_time.operation_id.clone();
        let journal = play_time_journal_dir(&root).join(format!("{operation_id}.json"));
        let element_id = self.element_id;
        let staged = play_time.clone();
        let mut journal_published = false;
        let mut journal_retired = false;
        let result = std::panic::AssertUnwindSafe(async {
            tokio::task::spawn_blocking(move || {
                persist_pending_play_time(root, element_id, &VecDeque::from([staged]))
            })
            .await??;
            journal_published = true;

            let applied = self
                .repositories
                .collection_repository()
                .apply_play_time_update(
                    &Id::new(element_id),
                    PlayTimeUpdate {
                        operation_id: Some(operation_id.clone()),
                        retain_operation_marker: true,
                        total_delta_seconds: play_time.seconds,
                        first_play_at_if_null: (play_time.seconds > 0)
                            .then_some(play_time.end_time),
                        last_play_at: play_time.last_play_at,
                        daily_increments: split_play_time_by_local_date(
                            play_time.end_time,
                            play_time.seconds,
                        ),
                    },
                )
                .await?;
            remove_play_time_journal(journal.clone()).await?;
            journal_retired = true;
            if let Err(error) = self
                .repositories
                .collection_repository()
                .remove_applied_play_time_operation(&operation_id)
                .await
            {
                eprintln!("Failed to remove applied play time marker: {error}");
            }
            if applied != 0 || play_time.last_play_at.is_some() {
                let _ = self.handle.emit("collection-element-updated", element_id);
            }
            Ok::<_, anyhow::Error>(())
        })
        .catch_unwind()
        .await;
        match result {
            Ok(Ok(())) => Ok(()),
            _ if journal_retired => Ok(()),
            failure => {
                match fs::read(&journal) {
                    Ok(bytes) => {
                        self.collection.mark_recovery_required();
                        let entry: PendingPlayTimeJournalEntry = serde_json::from_slice(&bytes)?;
                        anyhow::ensure!(
                            entry.element_id == element_id && entry.update == play_time,
                            "Published play time update conflicts with the in-memory update"
                        );
                        Ok(())
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => match failure {
                        Ok(result) => result,
                        Err(_) => anyhow::bail!("Play time save task panicked"),
                    },
                    Err(error) => {
                        self.collection.mark_recovery_required();
                        if journal_published {
                            // This exact update was published before access to the file failed.
                            // The recovery worker is its sole owner even if it must wait for access.
                            Ok(())
                        } else {
                            Err(error.into())
                        }
                    }
                }
            }
        }
    }

    async fn save_queue(
        self: Arc<Self>,
        mut queue: tokio::sync::mpsc::Receiver<PendingPlayTime>,
        finish: Arc<tokio::sync::Notify>,
    ) {
        let mut next = interval(Duration::from_secs(10));
        next.tick().await;
        let mut finishing = false;
        let mut pending = VecDeque::new();
        loop {
            if !finishing {
                tokio::select! {
                    _ = next.tick() => {},
                    _ = finish.notified() => { finishing = true; }
                }
            }
            finishing |= queue.is_closed();
            // Limit each batch and leave queued intervals in the bounded channel.
            while pending.len() < 64 {
                match queue.try_recv() {
                    Ok(update) => pending.push_back(update),
                    Err(_) => break,
                }
            }
            let result = if finishing {
                flush_pending_play_time_with_retries(
                    &mut pending,
                    FINAL_FLUSH_ATTEMPTS,
                    FINAL_FLUSH_RETRY_DELAY,
                    |update| self.commit_play_time(update),
                )
                .await
            } else {
                flush_pending_play_time(&mut pending, |update| self.commit_play_time(update)).await
            };
            if let Err(error) = result {
                eprintln!("PLAYTIME_PERSISTENCE_PENDING: {error}");
                let _ = self.handle.emit(
                    "game-launch-notice",
                    (self.element_id, "PLAYTIME_PERSISTENCE_PENDING"),
                );
            }
            if finishing {
                if queue.is_closed() && queue.is_empty() && pending.is_empty() {
                    self.pause_manager
                        .set_phase(self.tracking_owner, TrackingPhase::Finishing);
                    self.release_shared_controls().await;
                    self.pause_manager
                        .finish_tracking_if_owner(self.tracking_owner);
                    let _ = self.handle.emit("tracking-state-changed", ());
                    let _ = self.handle.emit("recent-games-changed", ());
                    return;
                }
                tokio::time::sleep(if pending.is_empty() {
                    FINAL_FLUSH_RETRY_DELAY
                } else {
                    Duration::from_secs(10)
                })
                .await;
            }
        }
    }

    pub(crate) async fn monitor_process(
        self: &Arc<Self>,
        mut tree: ProcessTree,
        tracking_started_at: Instant,
        upscale_once: bool,
    ) {
        const QUEUE_LIMIT: usize = 86_400;
        let (queue, pending) = tokio::sync::mpsc::channel(QUEUE_LIMIT);
        let finish = Arc::new(tokio::sync::Notify::new());
        let saver = tauri::async_runtime::spawn(self.clone().save_queue(pending, finish.clone()));
        let shortcuts = self.clone();
        tauri::async_runtime::spawn(async move { shortcuts.register_pause_shortcut().await });
        crate::interface::shortcut::upscale::on_game_started(
            (*self.handle).clone(), self.tracking_owner, upscale_once,
        );
        crate::interface::command::prepare_gameplay_shortcuts((*self.handle).clone());
        crate::interface::command::prepare_screenshot_notification(&self.handle);
        let mut interval = interval(Duration::from_secs(1));
        let mut clock = ActivityClock::new(tracking_started_at);
        let mut presence_start = None;
        let mut continuous = true;
        let mut warned = false;
        let mut unknown_since = None;
        let mut unknown_notified = false;
        let mut last_wall = Local::now()
            - chrono::Duration::from_std(tracking_started_at.elapsed())
                .unwrap_or(chrono::Duration::zero());
        let mut clock_wall = last_wall;
        let mut activity = VecDeque::new();
        activity.push_back(PendingPlayTime {
            operation_id: uuid::Uuid::new_v4().to_string(),
            seconds: 0,
            end_time: last_wall,
            last_play_at: Some(last_wall),
        });

        loop {
            interval.tick().await;
            let mut presence_observation = None;
            let observation = match shared_snapshot(false).await {
                Ok(snapshot) => {
                    let old = tree.selected_key();
                    if old.is_some_and(|key| {
                        snapshot.unknown.contains_key(&key.pid)
                            || (!snapshot.processes.iter().any(|entry| entry.key() == key)
                                && process_may_still_exist(key))
                    }) {
                        None
                    } else {
                        tree.refresh(&snapshot.processes, &ProcessSearchConfig::default());
                        Some(tree.selected_key().is_some_and(|key| {
                            let owned = self.pause_manager.set_process_if_owner(self.tracking_owner, key);
                            if owned { presence_observation = Some((key, snapshot.observed_at)); }
                            owned
                        }))
                    }
                }
                Err(_) => None,
            };
            crate::interface::logic::refresh_control_target(&self.handle, &self.pause_manager);
            let Some((mut transitions, mut now, mut end_time)) = self
                .pause_manager
                .take_pause_transitions(self.tracking_owner)
            else {
                break;
            };
            if observation.is_none() {
                let since = unknown_since.get_or_insert(now);
                if now.duration_since(*since) >= Duration::from_secs(30) && !unknown_notified {
                    unknown_notified = true;
                    let _ = self.handle.emit(
                        "game-launch-notice",
                        (self.element_id, "PROCESS_OBSERVATION_UNAVAILABLE"),
                    );
                }
                continuous = false;
            } else {
                unknown_since = None;
                unknown_notified = false;
            }
            if observation == Some(false) {
                if let Some(exit) = tree.root_exit_timestamp() {
                    let elapsed = Duration::from_nanos(
                        process_timestamp_now()
                            .saturating_sub(exit)
                            .saturating_mul(100),
                    );
                    if let Some(finished_at) = now.checked_sub(elapsed) {
                        if finished_at >= clock.observed_until && elapsed <= Duration::from_secs(2)
                        {
                            now = finished_at;
                            end_time -= chrono::Duration::from_std(elapsed)
                                .unwrap_or(chrono::Duration::zero());
                            transitions.retain(|transition| transition.at <= now);
                        }
                    }
                }
            }
            let capacity = queue.capacity().saturating_sub(activity.len());
            if capacity < QUEUE_LIMIT / 5 && !warned {
                warned = true;
                let _ = self.handle.emit(
                    "game-launch-notice",
                    (self.element_id, "PLAYTIME_PERSISTENCE_PENDING"),
                );
            } else if capacity >= QUEUE_LIMIT / 5 {
                warned = false;
            }
            let elapsed = now.saturating_duration_since(clock.observed_until);
            let expected_wall = clock_wall
                + chrono::Duration::from_std(elapsed).unwrap_or(chrono::Duration::zero());
            let clock_changed = expected_wall.offset() != end_time.offset()
                || (end_time - expected_wall).num_milliseconds().unsigned_abs() > 1_000;
            let interval_end = if clock_changed {
                expected_wall
            } else {
                end_time
            };
            let accepted = observation_allows_counting(continuous, observation, elapsed)
                && capacity > transitions.len() + 1;
            if accepted {
                if clock_changed {
                    for transition in &mut transitions {
                        let delta = transition
                            .at
                            .saturating_duration_since(clock.observed_until);
                        transition.wall_time = clock_wall
                            + chrono::Duration::from_std(delta).unwrap_or(chrono::Duration::zero());
                    }
                }
                enqueue_activity_intervals(
                    &mut activity,
                    &mut clock,
                    &transitions,
                    now,
                    interval_end,
                );
                last_wall = interval_end;
            } else {
                clock.observed_until = now;
                if let Some(last) = transitions.last() {
                    clock.paused = last.is_paused;
                }
                if observation == Some(true) {
                    last_wall = end_time;
                }
            }
            if let Some((process, observed_at)) = presence_observation {
                let running = accepted && !clock.paused;
                if !running || clock_changed || !transitions.is_empty() {
                    presence_start = None;
                }
                let start = *presence_start.get_or_insert_with(|| {
                    (end_time - chrono::Duration::from_std(clock.accepted_elapsed)
                        .unwrap_or(chrono::Duration::zero())).timestamp()
                });
                self.pause_manager.observe_presence(self.tracking_owner, Some(process), Some(PresenceClock {
                    observed_at, elapsed: clock.accepted_elapsed, running, start,
                }));
                if !running { presence_start = None; }
            } else {
                presence_start = None;
                self.pause_manager.observe_presence(self.tracking_owner, tree.selected_key(), None);
            }
            clock_wall = end_time;
            continuous = observation == Some(true);
            while let Some(update) = activity.pop_front() {
                match queue.try_send(update) {
                    Ok(()) => {}
                    Err(tokio::sync::mpsc::error::TrySendError::Full(update)) => {
                        activity.push_front(update);
                        break;
                    }
                    Err(tokio::sync::mpsc::error::TrySendError::Closed(_)) => {
                        self.pause_manager
                            .set_phase(self.tracking_owner, TrackingPhase::Finishing);
                        self.release_shared_controls().await;
                        return;
                    }
                }
            }
            if observation == Some(false) || self.pause_manager.is_shutting_down() {
                break;
            }
        }

        self.pause_manager
            .set_phase(self.tracking_owner, TrackingPhase::Finishing);
        let _ = self.handle.emit("tracking-state-changed", ());
        self.release_shared_controls().await;
        finish.notify_one();
        activity.push_back(PendingPlayTime {
            operation_id: uuid::Uuid::new_v4().to_string(),
            seconds: 0,
            end_time: last_wall,
            last_play_at: Some(last_wall),
        });
        for update in activity {
            if queue.send(update).await.is_err() {
                eprintln!("PLAYTIME_PERSISTENCE_PENDING: save queue closed");
                return;
            }
        }
        drop(queue);
        if saver.await.is_ok() {
            self.pause_manager
                .finish_tracking_if_owner(self.tracking_owner);
            let _ = self.handle.emit("tracking-state-changed", ());
            let _ = self.handle.emit("recent-games-changed", ());
        }
    }

    pub(crate) async fn handle_tracking_failure(&self) {
        if self
            .pause_manager
            .tracking_game_guard(self.element_id, None)
            .is_some()
        {
            self.pause_manager
                .set_phase(self.tracking_owner, TrackingPhase::Finishing);
            self.release_shared_controls().await;
            let _ = self.handle.emit(
                "game-launch-notice",
                (self.element_id, "PLAYTIME_PERSISTENCE_PENDING"),
            );
        } else {
            self.pause_manager.mark_uncertain(
                self.tracking_owner,
                Instant::now()
                    + ProcessSearchConfig::default().search_timeout
                    + LATE_DISCOVERY_LIMIT,
            );
        }
        let _ = self.handle.emit("tracking-state-changed", ());
    }

    async fn release_shared_controls(&self) {
        if let Some(_guard) = self.pause_manager.current_owner_guard(self.tracking_owner) {
            crate::interface::shortcut::close_play_memos(&self.handle, Some(self.element_id));
            if !self.pause_manager.has_paused_game_except(None) {
                if let Err(error) = crate::interface::logic::dismiss_pause_indicator(&self.handle) {
                    log::warn!("Failed to hide pause indicator: {error}");
                }
            }
        }
        crate::interface::command::release_unused_gameplay_shortcuts(&self.handle).await;
        let mut binding = self.pause_manager.lock_pause_shortcut().await;
        if let Err(error) =
            binding.retry_release(|key| self.handle.global_shortcut().unregister(key))
        {
            log::warn!("Failed to release unused pause shortcut: {error}");
        }
        if !self.pause_manager.has_tracking_session() {
            if let Some(shortcut) = binding.active {
                match self.handle.global_shortcut().unregister(shortcut) {
                    Ok(()) => binding.active = None,
                    Err(error) => log::warn!("Failed to unregister pause shortcut: {error}"),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicI32, AtomicUsize, Ordering};

    fn identity(pid: usize, parent: Option<usize>, created_at: u64) -> ProcessIdentity {
        ProcessIdentity {
            pid: sysinfo::Pid::from(pid),
            parent: parent.map(sysinfo::Pid::from),
            created_at,
            exe: PathBuf::from(format!("C:/games/{pid}.exe")),
        }
    }

    #[test]
    fn screenshot_parent_requires_the_matching_live_parent_and_exact_child_identity() {
        let parent = identity(1, None, 10);
        let mut child = identity(2, Some(1), 20);
        child.exe = parent.exe.with_extension("log");
        let foreground = child.key();
        let mut processes = [parent, child];
        assert_eq!(
            screenshot_parent(&processes, foreground),
            Some(processes[0].key())
        );
        assert_eq!(screenshot_parent(&processes[..1], foreground), None);
        processes[0].created_at = 21;
        assert_eq!(screenshot_parent(&processes, foreground), None);
        processes[0].created_at = 10;
        processes[1].created_at = 22;
        assert_eq!(screenshot_parent(&processes, foreground), None);
        processes[1].created_at = 20;
        for path in ["C:/other/1.log", "C:/games/helper.log", "C:/games/1.dll"] {
            processes[1].exe = path.into();
            assert_eq!(screenshot_parent(&processes, foreground), None);
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "read-only timing sample; run alone with LAUNCHERG_DMM_EXE and LAUNCHERG_DMM_DB"]
    async fn sample_saved_dmm_preflight_without_launching() -> anyhow::Result<()> {
        use crate::infrastructure::repositoryimpl::driver::{Db, SHORTCUT_DB};
        let path = std::env::var("LAUNCHERG_DMM_EXE")?;
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(std::env::var("LAUNCHERG_DMM_DB")?)
            .read_only(true);
        let db = Db(Arc::new(sqlx::SqlitePool::connect_with(options).await?));
        assert!(SHORTCUT_DB.set(db).is_ok());
        for prepared in [false, true, false, true] {
            if prepared {
                VerifiedDmmPlayer::prepare_after_save().await;
            }
            let start = Instant::now();
            assert!(probe_registered_process(&path, false, None).await?.is_none());
            let registered = Instant::now();
            let exe = PathBuf::from(&path);
            let launch = tokio::task::spawn_blocking(move || resolve_dmm_executable_launch(&exe))
                .await??.context("missing DMM launch")?;
            let resolved = Instant::now();
            let _player = tokio::task::spawn_blocking(VerifiedDmmPlayer::prepare).await??;
            let verified = Instant::now();
            let snapshot = shared_snapshot(true).await?;
            let refreshed = Instant::now();
            assert!(probe_exact_executable(&snapshot, &launch.scope.executable)?.is_none());
            let exact = Instant::now();
            ensure_clear_install_directories(&snapshot, &[launch.scope.install_dir])?;
            eprintln!("prepared={prepared} registered={:?} resolve={:?} verify={:?} snapshot={:?} exact={:?} directories={:?} total={:?}",
                registered - start, resolved - registered, verified - resolved, refreshed - verified,
                exact - refreshed, exact.elapsed(), start.elapsed());
        }
        Ok(())
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires a running DMM game and LAUNCHERG_DMM_VERIFY_SHORTCUT"]
    async fn running_dmm_shortcut_matches_live_game_window() {
        let path = std::env::var("LAUNCHERG_DMM_VERIFY_SHORTCUT").expect("set the shortcut path");
        let Some(ProcessLaunch::Existing { process, exact_body: true }) =
            probe_registered_process(&path, false, None)
                .await
                .expect("resolve the running game from its official shortcut")
        else {
            panic!("Play must recognize the existing game before issuing a new launch request");
        };
        let snapshot = shared_snapshot(true).await.expect("read Windows processes");
        require_game_window(&process).expect("the game process owns a visible window");
        let key = process.key();
        let mut tree = ProcessTree::exact_body(process);
        tree.refresh(&snapshot.processes, &ProcessSearchConfig::default());
        assert_eq!(tree.selected_key(), Some(key));
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "opens the verified DMM launcher; requires a closed installed game and LAUNCHERG_DMM_VERIFY_SHORTCUT"]
    async fn locally_discovered_dmm_shortcut_launches_the_game() {
        let path = std::env::var("LAUNCHERG_DMM_VERIFY_SHORTCUT").expect("set the shortcut path");
        let contents = read_internet_shortcut(&path).expect("read the official shortcut");
        let game = resolve_explicit_dmm_shortcut(&contents)
            .and_then(|target| target.executable)
            .expect("resolve the main EXE for this local case");
        let launch = resolve_dmm_executable_launch(&game)
            .expect("resolve the registered executable")
            .expect("discover the verified launch route from the EXE");
        let player = tokio::task::spawn_blocking(VerifiedDmmPlayer::prepare)
            .await
            .expect("verify the official player")
            .expect("find the signed official player");
        let before = shared_snapshot(true).await.expect("read running processes");
        assert!(
            probe_exact_executable(&before, &game)
                .expect("resolve existing process scope")
                .is_none(),
            "close the test game before running the launch smoke test"
        );
        ensure_clear_install_directories(&before, std::slice::from_ref(&launch.scope.install_dir))
            .expect("the chosen install is clear of running processes");
        tauri::async_runtime::spawn_blocking(move || launch.open(player))
            .await
            .expect("complete the official launch call")
            .expect("hand the discovered request to the signed DMM player");

        let result = tokio::time::timeout(Duration::from_secs(120), async {
            loop {
                let snapshot = shared_snapshot(true).await.expect("read running processes");
                if let Ok(Some(process)) = probe_exact_executable(&snapshot, &game) {
                    if require_game_window(&process).is_ok() {
                        assert!(!before.processes.iter().any(|old| old.key() == process.key()));
                        return;
                    }
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        }).await;
        assert!(result.is_ok(), "Windows accepted the request, but no matching game window was observed");
    }

    #[test]
    fn unresolved_dmm_body_blocks_only_for_processes_inside_the_matched_install() {
        let root =
            std::env::temp_dir().join(format!("launcherg-dmm-scope-{}", uuid::Uuid::new_v4()));
        let install = root.join("title");
        let other = root.join("other");
        fs::create_dir_all(&install).unwrap();
        fs::create_dir_all(&other).unwrap();
        let directory = [install.canonicalize().unwrap()];
        let mut snapshot = ProcessSnapshot {
            observed_at: Instant::now(),
            processes: Vec::new(),
            unknown: std::collections::HashMap::from([(
                23,
                (other.join("game.exe"), "game.exe".into()),
            )]),
        };
        assert!(ensure_clear_install_directories(&snapshot, &directory).is_ok());
        snapshot
            .unknown
            .insert(24, (install.join("removed.exe"), "removed.exe".into()));
        assert!(ensure_clear_install_directories(&snapshot, &directory).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn steam_copy_tracks_installed_process_under_library_id_only_once() {
        let root = std::env::temp_dir().join(format!("steam-process-{}", uuid::Uuid::new_v4()));
        let game = root.join("steamapps/common/Title");
        fs::create_dir_all(&game).unwrap();
        let registered = root.join("Game.exe");
        let installed = game.join("Game.exe");
        fs::write(&registered, b"game").unwrap();
        fs::write(&installed, b"game").unwrap();
        let mut body = identity(20, None, 30);
        body.exe = installed.canonicalize().unwrap();
        let snapshot = ProcessSnapshot {
            observed_at: Instant::now(),
            processes: vec![identity(10, None, 10), body.clone()],
            unknown: Default::default(),
        };
        let (running, is_installed) = probe_game_copies(
            &snapshot, &registered.canonicalize().unwrap(), Some(&body.exe),
        ).unwrap();
        assert!(is_installed);
        let mut tree = ProcessTree::new(running.unwrap());
        tree.refresh(&snapshot.processes, &ProcessSearchConfig::default());
        let manager = PauseManager::new();
        let owner = manager.begin_tracking(42).unwrap().0;
        let other = manager.begin_tracking(77).unwrap().0;
        let key = tree.selected_key().unwrap();
        assert_eq!(key, body.key());
        assert!(manager.claim_process(owner, key));
        assert!(!manager.claim_process(other, key));
        assert_eq!(manager.session_for_process(key).unwrap().game_id, 42);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn copied_game_tracks_only_the_running_body_and_rejects_two_active_copies() {
        let root = std::env::temp_dir().join(format!("dmm-process-{}", uuid::Uuid::new_v4()));
        let make_body = |folder: &str, pid| {
            let dir = root.join(folder);
            fs::create_dir_all(&dir).unwrap();
            let path = dir.join("Game.exe");
            fs::write(&path, b"game").unwrap();
            let mut process = identity(pid, None, 30);
            process.exe = path.canonicalize().unwrap();
            process
        };
        let registered = make_body("library", 20);
        let installed = make_body("dmm", 21);
        let helper = identity(22, Some(21), 31);
        let mut snapshot = ProcessSnapshot {
            observed_at: Instant::now(),
            processes: vec![installed.clone(), helper.clone()],
            unknown: Default::default(),
        };
        let probe = |snapshot: &ProcessSnapshot| {
            probe_game_copies(snapshot, &registered.exe, Some(&installed.exe))
        };
        let (process, is_dmm) = probe(&snapshot).unwrap();
        assert!(is_dmm);
        let mut tree = ProcessTree::exact_body(process.unwrap());
        let config = ProcessSearchConfig::default();
        tree.refresh(&snapshot.processes, &config);
        assert_eq!(tree.selected_key(), Some(installed.key()));
        snapshot.processes.push(registered.clone());
        assert!(probe(&snapshot).is_err());
        snapshot.processes.remove(0);
        tree.refresh(&snapshot.processes, &config);
        assert_eq!(tree.selected_key(), None);
        let (direct, is_dmm) = probe(&snapshot).unwrap();
        assert!(!is_dmm);
        assert_eq!(direct.unwrap().key(), registered.key());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn exact_body_tracking_releases_on_exit_even_if_a_helper_is_alive() {
        let game = identity(20, None, 30);
        let helper = identity(21, Some(20), 31);
        let mut tree = ProcessTree::exact_body(game.clone());
        let config = ProcessSearchConfig::default();
        tree.refresh(&[game.clone(), helper.clone()], &config);
        assert_eq!(tree.selected_key(), Some(game.key()));
        tree.refresh(&[helper], &config);
        assert_eq!(tree.selected_key(), None);
    }

    #[test]
    fn existing_game_probe_rejects_related_unknown_identity_and_ignores_unrelated_pids() {
        let root =
            std::env::temp_dir().join(format!("launcherg-existing-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let exe = root.join("Game.exe");
        fs::write(&exe, []).unwrap();
        let target = exe.canonicalize().unwrap();
        let mut process = identity(20, None, 30);
        process.exe = exe;
        let mut snapshot = ProcessSnapshot {
            observed_at: Instant::now(),
            processes: vec![process],
            unknown: std::collections::HashMap::from([(
                100,
                (PathBuf::new(), "Unrelated.exe".into()),
            )]),
        };
        assert_eq!(
            probe_exact_executable(&snapshot, &target)
                .unwrap()
                .unwrap()
                .key(),
            ProcessKey {
                pid: 20,
                created_at: 30
            }
        );
        let mut second = identity(21, None, 31);
        second.exe = snapshot.processes[0].exe.clone();
        snapshot.processes.push(second);
        assert!(probe_exact_executable(&snapshot, &target).is_err());
        snapshot.processes.pop();
        for path in [PathBuf::new(), root.join("inaccessible.exe")] {
            snapshot.unknown.insert(101, (path, "GAME.EXE".into()));
            assert!(probe_exact_executable(&snapshot, &target).is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    #[ignore = "real Windows snapshot sampler, 60 one-second periods per fan-out"]
    async fn sample_shared_snapshot_at_two_five_and_ten_sessions() {
        use std::sync::atomic::Ordering;
        for sessions in [2, 5, 10] {
            let before = SNAPSHOT_REFRESHES.load(Ordering::Relaxed);
            let start = Instant::now();
            let mut ticks = interval(Duration::from_secs(1));
            let mut ages = Vec::new();
            let mut last = None;
            for _ in 0..60 {
                ticks.tick().await;
                let requested = Instant::now();
                let snapshots =
                    futures::future::join_all((0..sessions).map(|_| shared_snapshot(false))).await;
                let snapshots = snapshots
                    .into_iter()
                    .collect::<anyhow::Result<Vec<_>>>()
                    .unwrap();
                assert!(snapshots
                    .iter()
                    .all(|snapshot| Arc::ptr_eq(snapshot, &snapshots[0])));
                assert!(!snapshots[0].processes.is_empty());
                assert_ne!(last, Some(snapshots[0].observed_at));
                last = Some(snapshots[0].observed_at);
                ages.push(requested.elapsed().as_millis());
            }
            ticks.tick().await;
            ages.sort_unstable();
            let count = SNAPSHOT_REFRESHES.load(Ordering::Relaxed) - before;
            assert_eq!(count, 60);
            println!("{sessions} consumers, {count} process refreshes, {:.1}s, sample latency p50={} ms, max={} ms", start.elapsed().as_secs_f64(), ages[30], ages[59]);
        }
    }

    #[test]
    fn shortcut_tracking_waits_for_new_process_with_matching_executable() {
        let root = std::env::temp_dir()
            .join(format!(
                "launcherg-shortcut-tracking-{}",
                uuid::Uuid::new_v4()
            ))
            .join("steamapps");
        fs::create_dir_all(root.join("other")).unwrap();
        let game = root.join("game.exe");
        let wallpaper = root.join("other").join("game.exe");
        fs::write(&game, []).unwrap();
        fs::write(&wallpaper, []).unwrap();
        let target = game.canonicalize().unwrap();

        let launched_at = 100;
        let mut old_game = identity(1, None, 99);
        old_game.exe = game.clone();
        let mut unrelated = identity(2, None, 101);
        unrelated.exe = wallpaper;
        let mut new_game = identity(3, None, 102);
        new_game.exe = root.join(".").join("game.exe");

        let mut snapshot = vec![old_game, unrelated];
        let before_target_appears =
            find_launched_process(&snapshot, &target, launched_at).is_none();
        snapshot.push(new_game);
        let after_target_appears =
            find_launched_process(&snapshot, &target, launched_at).map(|process| process.pid);
        fs::remove_dir_all(root.parent().unwrap()).unwrap();

        assert!(before_target_appears);
        assert_eq!(after_target_appears, Some(sysinfo::Pid::from(3)));
    }

    #[test]
    fn steam_shortcut_tracking_waits_for_new_process_in_install_dir() {
        let root =
            std::env::temp_dir().join(format!("launcherg-steam-tracking-{}", uuid::Uuid::new_v4()));
        let install_dir = root.join("steamapps").join("common").join("MyGame");
        let wallpaper_dir = root
            .join("steamapps")
            .join("common")
            .join("WallpaperEngine");
        fs::create_dir_all(&install_dir).unwrap();
        fs::create_dir_all(&wallpaper_dir).unwrap();

        let game_exe = install_dir.join("game.exe");
        let wallpaper_exe = wallpaper_dir.join("wallpaper.exe");
        fs::write(&game_exe, []).unwrap();
        fs::write(&wallpaper_exe, []).unwrap();

        let install_target = install_dir.canonicalize().unwrap();

        let launched_at = 100;
        let mut old_game = identity(1, None, 99);
        old_game.exe = game_exe.clone();
        let mut unrelated = identity(2, None, 101);
        unrelated.exe = wallpaper_exe;
        let mut new_game = identity(3, None, 102);
        new_game.exe = install_dir.join(".").join("game.exe");

        let mut snapshot = vec![old_game, unrelated];
        let before_target_appears =
            find_launched_steam_process(&snapshot, &install_target, |candidate| {
                candidate.created_at >= launched_at
            })
            .is_none();
        snapshot.push(new_game);
        let after_target_appears =
            find_launched_steam_process(&snapshot, &install_target, |candidate| {
                candidate.created_at >= launched_at
            })
            .map(|process| process.pid);
        fs::remove_dir_all(root).unwrap();

        assert!(before_target_appears);
        assert_eq!(after_target_appears, Some(sysinfo::Pid::from(3)));
    }

    #[test]
    fn process_tree_hands_off_to_child_after_launcher_exits() {
        let root = identity(1, None, 100);
        let child = identity(2, Some(1), 110);
        let grandchild = identity(3, Some(2), 120);
        let mut tree = ProcessTree::new(root.clone());
        tree.refresh(&[root, child.clone()], &ProcessSearchConfig::default());
        assert_eq!(tree.selected, Some(sysinfo::Pid::from(1)));
        tree.refresh(
            &[grandchild.clone(), child.clone()],
            &ProcessSearchConfig::default(),
        );
        assert_eq!(tree.selected, Some(child.pid));
        tree.refresh(&[grandchild.clone()], &ProcessSearchConfig::default());
        assert_eq!(tree.selected, Some(grandchild.pid));
        tree.refresh(&[child], &ProcessSearchConfig::default());
        assert_eq!(
            tree.selected, None,
            "do not resume counting the launcher after the game exits"
        );
    }

    #[test]
    fn process_tree_keeps_live_game_when_temporary_helper_starts_and_exits() {
        let game = identity(1, None, 100);
        let helper = identity(2, Some(1), 110);
        let mut tree = ProcessTree::new(game.clone());
        tree.refresh(&[game.clone()], &ProcessSearchConfig::default());
        assert_eq!(tree.selected, Some(game.pid));
        tree.refresh(&[game.clone(), helper], &ProcessSearchConfig::default());
        assert_eq!(tree.selected, Some(game.pid));
        tree.refresh(&[game.clone()], &ProcessSearchConfig::default());
        assert_eq!(tree.selected, Some(game.pid));
    }

    #[test]
    fn process_tree_discovers_child_when_root_already_exited() {
        let root = identity(1, None, 100);
        let child = identity(2, Some(1), 110);
        let mut tree = ProcessTree::new(root);
        tree.refresh(&[child.clone()], &ProcessSearchConfig::default());
        assert_eq!(tree.selected, Some(child.pid));
    }

    #[test]
    fn process_tree_rejects_reused_pid_and_its_children() {
        let mut tree = ProcessTree::new(identity(1, None, 100));
        tree.refresh(
            &[identity(1, None, 200), identity(2, Some(1), 210)],
            &ProcessSearchConfig::default(),
        );
        assert_eq!(tree.selected, None);
        let mut tree = ProcessTree::new(identity(1, None, 100));
        tree.refresh(
            &[identity(1, None, 100), identity(2, Some(1), 90)],
            &ProcessSearchConfig::default(),
        );
        assert_eq!(tree.selected, Some(sysinfo::Pid::from(1)));
    }

    #[test]
    fn pause_timeline_counts_only_active_intervals_and_keeps_fractions() {
        let start = Instant::now();
        let wall = Local::now();
        let mut clock = ActivityClock::new(start);
        let mut pending = VecDeque::new();
        enqueue_activity_intervals(
            &mut pending,
            &mut clock,
            &[
                PauseTransition {
                    at: start + Duration::from_millis(1500),
                    wall_time: wall,
                    is_paused: true,
                },
                PauseTransition {
                    at: start + Duration::from_millis(8500),
                    wall_time: wall,
                    is_paused: false,
                },
            ],
            start + Duration::from_secs(10),
            wall,
        );
        assert_eq!(pending.iter().map(|p| p.seconds).sum::<i32>(), 3);
        assert_eq!(clock.fractional_seconds, Duration::ZERO);
        enqueue_activity_intervals(
            &mut pending,
            &mut clock,
            &[],
            start + Duration::from_millis(10400),
            wall,
        );
        enqueue_activity_intervals(
            &mut pending,
            &mut clock,
            &[],
            start + Duration::from_secs(11),
            wall,
        );
        assert_eq!(pending.iter().map(|p| p.seconds).sum::<i32>(), 4);
    }

    #[test]
    fn journal_accepts_zero_seconds_only_for_last_play_at() {
        let operation_id = uuid::Uuid::new_v4().to_string();
        let path = PathBuf::from(format!("{operation_id}.json"));
        let mut entry = PendingPlayTimeJournalEntry {
            element_id: 1,
            update: PendingPlayTime {
                operation_id,
                seconds: 0,
                end_time: Local::now(),
                last_play_at: Some(Local::now()),
            },
        };
        assert!(validate_play_time_journal_entry(&path, &entry).is_ok());
        entry.update.last_play_at = None;
        assert!(validate_play_time_journal_entry(&path, &entry).is_err());
        entry.update.seconds = -1;
        assert!(validate_play_time_journal_entry(&path, &entry).is_err());
    }

    #[test]
    fn simultaneous_sessions_sum_their_own_active_seconds() {
        let time = Instant::now();
        let wall = Local::now();
        type SessionInterval = (u64, u64, Option<(u64, u64)>);
        let cases: &[(&[SessionInterval], &[i32])] = &[
            (
                &[(0, 40, None), (10, 30, None), (20, 40, None)],
                &[40, 20, 20],
            ),
            (&[(0, 40, Some((20, 30))), (10, 40, None)], &[30, 30]),
            (&[(0, 30, None), (10, 40, Some((20, 35)))], &[30, 15]),
        ];
        for (sessions, expected) in cases {
            let results: Vec<i32> = sessions
                .iter()
                .map(|&(start, end, pause)| {
                    let mut pending = VecDeque::new();
                    let mut clock = ActivityClock::new(time + Duration::from_secs(start));
                    let transitions: Vec<_> = pause
                        .into_iter()
                        .flat_map(|(pause, resume)| {
                            [
                                PauseTransition {
                                    at: time + Duration::from_secs(pause),
                                    wall_time: wall + chrono::Duration::seconds(pause as i64),
                                    is_paused: true,
                                },
                                PauseTransition {
                                    at: time + Duration::from_secs(resume),
                                    wall_time: wall + chrono::Duration::seconds(resume as i64),
                                    is_paused: false,
                                },
                            ]
                        })
                        .collect();
                    enqueue_activity_intervals(
                        &mut pending,
                        &mut clock,
                        &transitions,
                        time + Duration::from_secs(end),
                        wall + chrono::Duration::seconds(end as i64),
                    );
                    pending.iter().map(|update| update.seconds).sum()
                })
                .collect();
            assert_eq!(&results, expected);
            assert_eq!(results.iter().sum::<i32>(), expected.iter().sum::<i32>());
        }
    }

    #[test]
    fn persist_uses_immutable_operation_ids() {
        let root = std::env::temp_dir().join(format!("journal-content-{}", uuid::Uuid::new_v4()));
        let mut update = PendingPlayTime {
            operation_id: uuid::Uuid::new_v4().to_string(),
            seconds: 2,
            end_time: Local::now(),
            last_play_at: None,
        };
        persist_pending_play_time(&root, 42, &VecDeque::from([update.clone()])).unwrap();
        persist_pending_play_time(&root, 42, &VecDeque::from([update.clone()])).unwrap();
        update.seconds = 3;
        assert!(persist_pending_play_time(&root, 42, &VecDeque::from([update])).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_verified_dmm_exe_launches_offer_early_recovery() {
        let config = ProcessSearchConfig::default();
        let launch = |exact_body| ProcessLaunch::VerifiedExecutable {
            path: "C:/Games/Example/Game.exe".into(),
            previous: Default::default(),
            exact_body,
            cancel_watch: None,
        };
        assert_eq!(
            config.discovery_notice(&launch(true), true),
            (Duration::from_secs(30), "DMM_PLAYER_WAITING")
        );
        assert_eq!(
            config.discovery_notice(&launch(true), false),
            (config.search_timeout, "DMM_GAME_NOT_DETECTED")
        );
        assert_eq!(
            config.discovery_notice(&launch(false), false),
            (config.search_timeout, "STORE_GAME_NOT_DETECTED")
        );
    }

    #[tokio::test]
    async fn swapped_dmm_url_is_rejected_before_retry_or_attachment() {
        let path = std::env::temp_dir().join(format!("dmm-retry-{}.url", uuid::Uuid::new_v4()));
        fs::write(&path, "[InternetShortcut]\r\nURL=https://example.invalid/\r\n").unwrap();
        let previous = StoreLaunchScope::Dmm(crate::domain::dmm_shortcut::DmmLaunchScope {
            registered_executable: path.clone(),
            executable: "C:/Games/Example/Game.exe".into(),
            install_dir: "C:/Games/Example".into(),
            product_id: "synthetic".into(),
            game_type: "AMAIN".into(),
        });
        let probe = probe_registered_process(path.to_str().unwrap(), true, Some(previous)).await;
        fs::remove_file(path).unwrap();
        assert!(probe.is_err_and(|e| e.to_string().starts_with("LAUNCH_SCOPE_UNAVAILABLE")));
    }

    #[test]
    fn discovery_refreshes_after_launch_and_backs_off_to_shared_polling() {
        let config = ProcessSearchConfig::default();
        let mut at = Duration::ZERO;
        for (attempt, expected) in [0, 300, 1000].into_iter().enumerate() {
            assert_eq!(at, Duration::from_millis(expected));
            let (fresh, delay) = config.discovery_probe(attempt);
            assert!(fresh);
            at += delay;
        }
        assert_eq!(at, config.search_interval);
        for attempt in [3, 4, 100] {
            assert_eq!(
                config.discovery_probe(attempt),
                (false, config.search_interval)
            );
        }
    }

    #[test]
    fn test_process_search_config_default() {
        let config = ProcessSearchConfig::default();
        assert_eq!(config.search_timeout, Duration::from_secs(180));
        assert_eq!(config.search_interval, Duration::from_secs(2));
        assert!(config.system_folders.contains(&"c:\\windows"));
    }

    #[test]
    fn test_split_play_time_by_local_date_same_day() {
        let end_time = Local
            .with_ymd_and_hms(2026, 1, 2, 12, 0, 10)
            .earliest()
            .unwrap();

        let result = split_play_time_by_local_date(end_time, 10);

        assert_eq!(result.len(), 1);
        assert_eq!(
            result[0],
            (NaiveDate::from_ymd_opt(2026, 1, 2).unwrap(), 10)
        );
    }

    #[test]
    fn test_split_play_time_by_local_date_across_midnight() {
        let end_time = Local
            .with_ymd_and_hms(2026, 1, 2, 0, 0, 5)
            .earliest()
            .unwrap();

        let result = split_play_time_by_local_date(end_time, 10);

        assert_eq!(result.len(), 2);
        assert_eq!(result[0], (NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(), 5));
        assert_eq!(result[1], (NaiveDate::from_ymd_opt(2026, 1, 2).unwrap(), 5));
    }

    #[tokio::test]
    async fn failed_commit_immediately_before_pause_is_retried_exactly_once() {
        let started_at = Instant::now();
        let active_tick = started_at + Duration::from_secs(10);
        let paused_tick = active_tick + Duration::from_secs(10);
        let end_time = Local
            .with_ymd_and_hms(2026, 1, 2, 12, 0, 10)
            .earliest()
            .unwrap();
        let mut clock = ActivityClock::new(started_at);
        let mut pending = VecDeque::new();

        enqueue_elapsed_play_time(&mut pending, &mut clock, active_tick, end_time);

        let attempts = Arc::new(AtomicUsize::new(0));
        let committed_seconds = Arc::new(AtomicI32::new(0));
        let first_attempts = attempts.clone();
        let first_committed_seconds = committed_seconds.clone();
        let first_result = flush_pending_play_time(&mut pending, move |play_time| {
            let attempts = first_attempts.clone();
            let committed_seconds = first_committed_seconds.clone();
            async move {
                if attempts.fetch_add(1, Ordering::SeqCst) == 0 {
                    return Err(anyhow::anyhow!("forced database failure"));
                }
                committed_seconds.fetch_add(play_time.seconds, Ordering::SeqCst);
                Ok(())
            }
        })
        .await;

        assert!(first_result.is_err());
        assert_eq!(pending.len(), 1);
        assert_eq!(committed_seconds.load(Ordering::SeqCst), 0);

        clock.paused = true;
        enqueue_elapsed_play_time(
            &mut pending,
            &mut clock,
            paused_tick,
            end_time + chrono::Duration::seconds(10),
        );
        assert_eq!(pending.len(), 1, "paused seconds must not be queued");

        let retry_attempts = attempts.clone();
        let retry_committed_seconds = committed_seconds.clone();
        flush_pending_play_time(&mut pending, move |play_time| {
            let attempts = retry_attempts.clone();
            let committed_seconds = retry_committed_seconds.clone();
            async move {
                attempts.fetch_add(1, Ordering::SeqCst);
                committed_seconds.fetch_add(play_time.seconds, Ordering::SeqCst);
                Ok(())
            }
        })
        .await
        .unwrap();

        assert!(pending.is_empty());
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
        assert_eq!(committed_seconds.load(Ordering::SeqCst), 10);
    }

    #[tokio::test]
    async fn final_flush_retries_fifo_before_monitor_cleanup() {
        let end_time = Local
            .with_ymd_and_hms(2026, 1, 2, 12, 0, 10)
            .earliest()
            .unwrap();
        let mut pending = VecDeque::from([
            PendingPlayTime {
                operation_id: "first".to_string(),
                seconds: 10,
                end_time,
                last_play_at: None,
            },
            PendingPlayTime {
                operation_id: "final".to_string(),
                seconds: 5,
                end_time: end_time + chrono::Duration::seconds(5),
                last_play_at: Some(end_time + chrono::Duration::seconds(5)),
            },
        ]);
        let attempts = Arc::new(AtomicUsize::new(0));
        let committed = Arc::new(std::sync::Mutex::new(Vec::new()));
        let callback_attempts = attempts.clone();
        let callback_committed = committed.clone();

        flush_pending_play_time_with_retries(&mut pending, 3, Duration::ZERO, move |play_time| {
            let attempts = callback_attempts.clone();
            let committed = callback_committed.clone();
            async move {
                if attempts.fetch_add(1, Ordering::SeqCst) == 0 {
                    return Err(anyhow::anyhow!("forced final database failure"));
                }
                committed.lock().unwrap().push(play_time.operation_id);
                Ok(())
            }
        })
        .await
        .unwrap();

        assert!(pending.is_empty());
        assert_eq!(
            committed.lock().unwrap().as_slice(),
            ["first".to_string(), "final".to_string()]
        );
    }

    #[test]
    fn failed_final_flush_is_written_to_an_atomic_recovery_journal() {
        let root = std::env::temp_dir().join(format!(
            "launcherg-play-time-journal-{}",
            uuid::Uuid::new_v4()
        ));
        let end_time = Local
            .with_ymd_and_hms(2026, 1, 2, 12, 0, 10)
            .earliest()
            .unwrap();
        let pending = VecDeque::from([PendingPlayTime {
            operation_id: "journal-operation".to_string(),
            seconds: 10,
            end_time,
            last_play_at: Some(end_time),
        }]);

        persist_pending_play_time(&root, 42, &pending).unwrap();

        let path = play_time_journal_dir(&root).join("journal-operation.json");
        let entry: PendingPlayTimeJournalEntry =
            serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(entry.element_id, 42);
        assert_eq!(entry.update.seconds, 10);
        assert_eq!(entry.update.last_play_at, Some(end_time));
        assert!(fs::read_dir(play_time_journal_dir(&root))
            .unwrap()
            .all(|entry| entry
                .unwrap()
                .path()
                .extension()
                .is_some_and(|ext| ext == "json")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn unknown_process_observations_do_not_add_unobserved_seconds() {
        let start = Instant::now();
        let wall = Local::now();
        let mut a = ActivityClock::new(start);
        let mut b = ActivityClock::new(start);
        let mut pending_a = VecDeque::new();
        let mut pending_b = VecDeque::new();
        let mut previous_alive = true;
        for second in 1..=8 {
            let t = start + Duration::from_secs(second);
            let observed_at = wall + chrono::Duration::seconds(second as i64);
            let observation = match second {
                2..=5 => None,
                8 => Some(false),
                _ => Some(true),
            };
            if observation_allows_counting(previous_alive, observation, t - a.observed_until) {
                enqueue_activity_intervals(&mut pending_a, &mut a, &[], t, observed_at);
            } else {
                a.observed_until = t;
            }
            enqueue_activity_intervals(&mut pending_b, &mut b, &[], t, observed_at);
            previous_alive = observation == Some(true);
        }
        assert_eq!(
            pending_a.iter().map(|update| update.seconds).sum::<i32>(),
            3
        );
        assert_eq!(
            pending_b.iter().map(|update| update.seconds).sum::<i32>(),
            8
        );
        assert!(!observation_allows_counting(
            true,
            Some(true),
            Duration::from_secs(3)
        ));
    }

    #[tokio::test]
    async fn database_and_journal_failure_retains_update_while_another_clock_advances() {
        let root = std::env::temp_dir().join(format!(
            "launcherg-double-save-fault-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&root).unwrap();
        let blocked_directory = play_time_journal_dir(&root);
        fs::write(&blocked_directory, []).unwrap();
        let now = Local::now();
        let pending_update = PendingPlayTime {
            operation_id: "still-in-memory".into(),
            seconds: 10,
            end_time: now,
            last_play_at: None,
        };
        let mut a = VecDeque::from([pending_update.clone()]);
        let result = flush_pending_play_time(&mut a, |_| async {
            anyhow::bail!("forced database failure")
        })
        .await;
        assert!(result.is_err());
        assert!(persist_pending_play_time(&root, 42, &a).is_err());
        assert_eq!(a.front(), Some(&pending_update));

        let mut b = VecDeque::new();
        let start = Instant::now();
        let mut clock = ActivityClock::new(start);
        enqueue_activity_intervals(
            &mut b,
            &mut clock,
            &[],
            start + Duration::from_secs(10),
            now,
        );
        assert_eq!(b.iter().map(|update| update.seconds).sum::<i32>(), 10);

        fs::remove_file(blocked_directory).unwrap();
        persist_pending_play_time(&root, 42, &a).unwrap();
        persist_pending_play_time(&root, 42, &a).unwrap();
        assert!(has_pending_play_time_updates(&root).await.unwrap());
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn recovery_is_idempotent_after_database_commit_before_journal_removal() {
        use crate::infrastructure::repositoryimpl::{driver::Db, repository::Repositories};
        use sqlx::{query, query_as, sqlite::SqlitePoolOptions};

        let root = std::env::temp_dir().join(format!(
            "launcherg-play-time-recovery-{}",
            uuid::Uuid::new_v4()
        ));
        let end_time = Local
            .with_ymd_and_hms(2026, 1, 2, 12, 0, 10)
            .earliest()
            .unwrap();
        let update = PendingPlayTime {
            operation_id: "committed-before-journal-removal".to_string(),
            seconds: 10,
            end_time,
            last_play_at: Some(end_time),
        };
        persist_pending_play_time(&root, 42, &VecDeque::from([update.clone()])).unwrap();

        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        query(
            "CREATE TABLE collection_elements (
                id INTEGER PRIMARY KEY,
                gamename TEXT NOT NULL,
                exe_path TEXT,
                lnk_path TEXT,
                install_at DATETIME,
                total_play_time_seconds INTEGER NOT NULL DEFAULT 0,
                first_play_at DATETIME,
                last_play_at DATETIME
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query(
            "CREATE TABLE collection_element_daily_play_times (
                collection_element_id INTEGER NOT NULL,
                play_date TEXT NOT NULL,
                play_time_seconds INTEGER NOT NULL DEFAULT 0,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (collection_element_id, play_date)
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query(
            "CREATE TABLE applied_play_time_updates (
                operation_id TEXT PRIMARY KEY,
                applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query("INSERT INTO collection_elements (id, gamename) VALUES (42, 'Game')")
            .execute(&pool)
            .await
            .unwrap();

        let repositories = Arc::new(Repositories::new(Db(Arc::new(pool))));
        repositories
            .collection_repository()
            .apply_play_time_update(
                &Id::new(42),
                PlayTimeUpdate {
                    operation_id: Some(update.operation_id.clone()),
                    retain_operation_marker: true,
                    total_delta_seconds: update.seconds,
                    first_play_at_if_null: Some(update.end_time),
                    last_play_at: update.last_play_at,
                    daily_increments: split_play_time_by_local_date(
                        update.end_time,
                        update.seconds,
                    ),
                },
            )
            .await
            .unwrap();

        assert_eq!(
            recover_pending_play_time_updates(&root, &repositories)
                .await
                .unwrap(),
            1
        );
        let total: (i32,) =
            query_as("SELECT total_play_time_seconds FROM collection_elements WHERE id = 42")
                .fetch_one(&*repositories.collection_repository().pool.0)
                .await
                .unwrap();
        let marker_count: (i32,) = query_as("SELECT COUNT(*) FROM applied_play_time_updates")
            .fetch_one(&*repositories.collection_repository().pool.0)
            .await
            .unwrap();
        assert_eq!(total.0, 10, "recovery must not apply the journal twice");
        assert_eq!(marker_count.0, 0);
        assert!(!play_time_journal_dir(&root)
            .join("committed-before-journal-removal.json")
            .exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn corrupt_play_time_journal_is_quarantined_and_skipped_after_restart() {
        use crate::infrastructure::repositoryimpl::{driver::Db, repository::Repositories};
        use sqlx::sqlite::SqlitePoolOptions;

        let root = std::env::temp_dir().join(format!(
            "launcherg-corrupt-play-time-recovery-{}",
            uuid::Uuid::new_v4()
        ));
        let journal_dir = play_time_journal_dir(&root);
        fs::create_dir_all(&journal_dir).unwrap();
        fs::write(journal_dir.join("corrupt.json"), b"{not-json").unwrap();
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        let repositories = Arc::new(Repositories::new(Db(Arc::new(pool))));

        assert_eq!(
            recover_pending_play_time_updates(&root, &repositories)
                .await
                .unwrap(),
            0
        );
        assert!(!has_pending_play_time_updates(&root).await.unwrap());
        let quarantine_packages = fs::read_dir(journal_dir.join(PLAY_TIME_QUARANTINE_DIR))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(quarantine_packages.len(), 1);
        let quarantine_package = quarantine_packages[0].path();
        assert_eq!(
            fs::read(quarantine_package.join("journal")).unwrap(),
            b"{not-json"
        );
        assert!(fs::read_to_string(quarantine_package.join("reason.txt"))
            .unwrap()
            .contains("corrupt play time JSON"));

        assert_eq!(
            recover_pending_play_time_updates(&root, &repositories)
                .await
                .unwrap(),
            0,
            "a restarted recovery pass must not see quarantined bytes as pending"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn mismatched_play_time_operation_id_is_quarantined() {
        use crate::infrastructure::repositoryimpl::{driver::Db, repository::Repositories};
        use sqlx::sqlite::SqlitePoolOptions;

        let root = std::env::temp_dir().join(format!(
            "launcherg-unsafe-play-time-recovery-{}",
            uuid::Uuid::new_v4()
        ));
        let end_time = Local
            .with_ymd_and_hms(2026, 1, 2, 12, 0, 10)
            .earliest()
            .unwrap();
        persist_pending_play_time(
            &root,
            42,
            &VecDeque::from([PendingPlayTime {
                operation_id: "inside".to_string(),
                seconds: 10,
                end_time,
                last_play_at: Some(end_time),
            }]),
        )
        .unwrap();
        fs::rename(
            play_time_journal_dir(&root).join("inside.json"),
            play_time_journal_dir(&root).join("outside.json"),
        )
        .unwrap();
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        let repositories = Arc::new(Repositories::new(Db(Arc::new(pool))));

        recover_pending_play_time_updates(&root, &repositories)
            .await
            .unwrap();
        assert!(!has_pending_play_time_updates(&root).await.unwrap());
        let quarantine_package =
            fs::read_dir(play_time_journal_dir(&root).join(PLAY_TIME_QUARANTINE_DIR))
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
        assert!(fs::read_to_string(quarantine_package.join("reason.txt"))
            .unwrap()
            .contains("operation ID does not match its filename"));
        assert!(!fs::read(quarantine_package.join("journal"))
            .unwrap()
            .is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn unregistered_play_time_target_is_quarantined_with_reason_after_restart() {
        use crate::infrastructure::repositoryimpl::{driver::Db, repository::Repositories};
        use sqlx::{query, sqlite::SqlitePoolOptions};

        let root = std::env::temp_dir().join(format!(
            "launcherg-unregistered-play-time-recovery-{}",
            uuid::Uuid::new_v4()
        ));
        let end_time = Local
            .with_ymd_and_hms(2026, 1, 2, 12, 0, 10)
            .earliest()
            .unwrap();
        persist_pending_play_time(
            &root,
            42,
            &VecDeque::from([PendingPlayTime {
                operation_id: "unregistered".to_string(),
                seconds: 10,
                end_time,
                last_play_at: Some(end_time),
            }]),
        )
        .unwrap();
        let original_bytes =
            fs::read(play_time_journal_dir(&root).join("unregistered.json")).unwrap();
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        query(
            "CREATE TABLE collection_elements (
                id INTEGER PRIMARY KEY,
                gamename TEXT NOT NULL,
                exe_path TEXT,
                lnk_path TEXT,
                install_at DATETIME
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        let repositories = Arc::new(Repositories::new(Db(Arc::new(pool))));

        assert_eq!(
            recover_pending_play_time_updates(&root, &repositories)
                .await
                .unwrap(),
            0
        );
        let quarantine_package =
            fs::read_dir(play_time_journal_dir(&root).join(PLAY_TIME_QUARANTINE_DIR))
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
        assert_eq!(
            fs::read(quarantine_package.join("journal")).unwrap(),
            original_bytes
        );
        assert!(fs::read_to_string(quarantine_package.join("reason.txt"))
            .unwrap()
            .contains("target is no longer registered"));
        assert_eq!(
            recover_pending_play_time_updates(&root, &repositories)
                .await
                .unwrap(),
            0
        );
        assert!(!has_pending_play_time_updates(&root).await.unwrap());
        fs::remove_dir_all(root).unwrap();
    }
}

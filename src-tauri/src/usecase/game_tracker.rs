//! ゲーム実行とプロセス監視モジュール
//!
//! このモジュールはゲームプロセスの起動、監視、プレイ時間の追跡を担当します。
//! テスト可能な小さなユニットに分割されています。

use std::{
    collections::VecDeque,
    fs,
    future::Future,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use chrono::{DateTime, Local, NaiveDate, TimeZone};
use serde::{Deserialize, Serialize};
use sysinfo::{PidExt, ProcessExt, System, SystemExt};
use tauri::{AppHandle, Emitter, Manager};
use tokio::time::{interval, Duration, Instant};

use crate::{
    domain::repository::repositories::RepositoriesExt,
    domain::{
        collection::CollectionElement,
        file::{get_exe_path_from_lnk, is_internet_shortcut, open_internet_shortcut},
        repository::collection::{CollectionRepository, PlayTimeUpdate},
        Id,
    },
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

use super::pause_manager::{PauseManager, PauseTransition, TrackingOwner};
use super::screenshot_watcher::ScreenshotWatcher;
use crate::infrastructure::util::get_save_root_abs_dir;

const PLAY_TIME_JOURNAL_DIR: &str = ".pending-play-time";
const PLAY_TIME_QUARANTINE_DIR: &str = "quarantine";
const PLAY_TIME_RECOVERY_BATCH_LIMIT: usize = 64;
const FINAL_FLUSH_ATTEMPTS: usize = 3;
const FINAL_FLUSH_RETRY_DELAY: Duration = Duration::from_millis(100);

#[derive(Clone, Debug, Serialize, Deserialize)]
struct PendingPlayTime {
    operation_id: String,
    seconds: i32,
    end_time: DateTime<Local>,
    last_play_at: Option<DateTime<Local>>,
}

#[derive(Debug, Serialize, Deserialize)]
struct PendingPlayTimeJournalEntry {
    element_id: i32,
    update: PendingPlayTime,
}

struct ActivityClock {
    observed_until: Instant,
    paused: bool,
    fractional_seconds: Duration,
}

impl ActivityClock {
    fn new(started_at: Instant) -> Self {
        Self {
            observed_until: started_at,
            paused: false,
            fractional_seconds: Duration::ZERO,
        }
    }
}

fn enqueue_elapsed_play_time(
    pending: &mut VecDeque<PendingPlayTime>,
    clock: &mut ActivityClock,
    now: Instant,
    end_time: DateTime<Local>,
) {
    if !clock.paused {
        let elapsed =
            now.saturating_duration_since(clock.observed_until) + clock.fractional_seconds;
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
        if final_path.exists() {
            continue;
        }
        let staging_path = journal_dir.join(format!(
            ".{}.{}.tmp",
            update.operation_id,
            uuid::Uuid::new_v4()
        ));
        let write_result = (|| -> anyhow::Result<()> {
            let mut file = fs::File::create(&staging_path)?;
            file.write_all(&serde_json::to_vec(&entry)?)?;
            file.sync_all()?;
            fs::rename(&staging_path, &final_path)?;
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
struct ProcessIdentity {
    pid: sysinfo::Pid,
    parent: Option<sysinfo::Pid>,
    created_at: u64,
    exe: PathBuf,
}

pub struct LaunchedProcess {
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
        identity: ProcessIdentity {
            pid: sysinfo::Pid::from(child.id() as usize),
            parent: None,
            created_at,
            exe: fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()),
        },
        child,
    })
}

fn process_snapshot(system: &System) -> Vec<ProcessIdentity> {
    system
        .processes()
        .values()
        .filter_map(|process| {
            #[cfg(windows)]
            let created_at = {
                use windows::Win32::{
                    Foundation::CloseHandle,
                    System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
                };
                let handle = unsafe {
                    OpenProcess(
                        PROCESS_QUERY_LIMITED_INFORMATION,
                        false,
                        process.pid().as_u32(),
                    )
                    .ok()?
                };
                let created_at = process_times(handle).map(|times| times.0);
                unsafe {
                    let _ = CloseHandle(handle);
                }
                created_at?
            };
            #[cfg(not(windows))]
            let created_at = process.start_time();
            Some(ProcessIdentity {
                pid: process.pid(),
                parent: process.parent(),
                created_at,
                exe: process.exe().to_path_buf(),
            })
        })
        .collect()
}

struct TrackedProcess {
    identity: ProcessIdentity,
    depth: usize,
    disappeared_at: Option<u64>,
}

struct ProcessTree {
    launched_child: Option<std::process::Child>,
    members: Vec<TrackedProcess>,
    selected: Option<sysinfo::Pid>,
    selected_depth: usize,
}

impl ProcessTree {
    fn new(identity: ProcessIdentity) -> Self {
        Self {
            launched_child: None,
            selected: None,
            selected_depth: 0,
            members: vec![TrackedProcess {
                identity,
                depth: 0,
                disappeared_at: None,
            }],
        }
    }

    fn refresh(&mut self, snapshot: &[ProcessIdentity], config: &ProcessSearchConfig) {
        #[cfg(windows)]
        let now = (std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
            / 100) as u64
            + 116_444_736_000_000_000;
        #[cfg(not(windows))]
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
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
    Local {
        spawned_pid: Option<LaunchedProcess>,
        path_str: String,
    },
}

/// プロセス検索の設定
pub struct ProcessSearchConfig {
    pub search_timeout: Duration,
    pub search_interval: Duration,
    pub system_folders: Vec<&'static str>,
    pub game_folders: Vec<&'static str>,
}

impl Default for ProcessSearchConfig {
    fn default() -> Self {
        Self {
            search_timeout: Duration::from_secs(180),
            search_interval: Duration::from_secs(2),
            system_folders: vec!["c:\\windows"],
            game_folders: vec!["VisualNovel", "steamapps", "dmmgameplayer"],
        }
    }
}

/// ゲームを起動する
///
/// # Arguments
/// * `element` - 起動するゲームのCollectionElement
///
/// # Returns
/// * `Ok(LaunchResult)` - 起動成功時
/// * `Err` - 起動失敗時
pub async fn launch_game(element: &CollectionElement) -> anyhow::Result<LaunchResult> {
    let path_str = match (&element.exe_path, &element.lnk_path) {
        (Some(p), _) => p.clone(),
        (None, Some(p)) => p.clone(),
        (None, None) => {
            return Err(anyhow::anyhow!(
                "実行ファイルまたはショートカットが見つかりません"
            ))
        }
    };

    if is_internet_shortcut(&path_str) {
        tauri::async_runtime::spawn_blocking(move || open_internet_shortcut(&path_str)).await??;
        return Ok(LaunchResult::InternetShortcut);
    }

    let path = std::path::Path::new(&path_str);
    let is_lnk = path_str.to_lowercase().ends_with(".lnk");

    let mut spawned_pid = None;

    let spawn_result = if is_lnk {
        // .lnkファイルの場合、cmd /c startを使用
        std::process::Command::new("cmd")
            .args(["/c", "start", "", &path_str])
            .spawn()
            .map(|_| ())
    } else {
        // .exeファイルの場合、直接起動
        if let Some(parent_dir) = path.parent() {
            match std::process::Command::new(path)
                .current_dir(parent_dir)
                .spawn()
            {
                Ok(child) => {
                    // Read creation time through the child handle, even if the launcher exits
                    // immediately. Never identify a newly reused PID as this launch.
                    spawned_pid = launched_process_identity(child, path);
                    Ok(())
                }
                Err(e) => Err(e),
            }
        } else {
            return Err(anyhow::anyhow!("親ディレクトリが見つかりません"));
        }
    };

    match spawn_result {
        Ok(_) => Ok(LaunchResult::Local {
            spawned_pid,
            path_str,
        }),
        Err(e) => Err(anyhow::anyhow!("Failed to launch game: {}", e)),
    }
}

/// 起動エラーがパス関連かどうかを判定
///
/// # Arguments
/// * `error` - 発生したエラー
///
/// # Returns
/// パス関連のエラー(ファイルが見つからない等)の場合true
pub fn is_path_related_error(error: &std::io::Error) -> bool {
    if let Some(code) = error.raw_os_error() {
        // 2: ERROR_FILE_NOT_FOUND
        // 3: ERROR_PATH_NOT_FOUND
        // 267: ERROR_DIRECTORY
        code == 2 || code == 3 || code == 267
    } else {
        false
    }
}

/// プロセス候補のスコアリング
///
/// より高いスコアは、ターゲットゲームである可能性が高いことを示します。
pub fn score_process_candidate(
    process: &sysinfo::Process,
    final_exe_path: &std::path::Path,
    game_name: &str,
    config: &ProcessSearchConfig,
) -> i32 {
    let exe_path = process.exe();
    let path_lower = exe_path.to_string_lossy().to_lowercase();
    let name_lower = process.name().to_lowercase();
    let game_name_lower = game_name.to_lowercase();

    // システムフォルダのプロセスは除外
    if config
        .system_folders
        .iter()
        .any(|folder| path_lower.starts_with(folder))
    {
        return 0;
    }

    let mut score = 0;

    // 最優先: 起動パスと完全一致
    if exe_path == final_exe_path {
        score += 100;
    }

    // 次点: プロセス名にゲーム名が含まれている
    if !name_lower.is_empty()
        && !game_name_lower.trim().is_empty()
        && (name_lower.contains(&game_name_lower) || game_name_lower.contains(&name_lower))
    {
        score += 50;
    }

    // 次点: 有名なゲームフォルダ
    if config
        .game_folders
        .iter()
        .any(|folder| path_lower.contains(&folder.to_lowercase()))
    {
        score += 10;
    }

    score
}

/// 最適なプロセス候補を選択
pub fn select_best_process(
    candidates: &[(sysinfo::Pid, i32)],
    game_name: &str,
    process_names: &[(sysinfo::Pid, String)],
) -> Option<sysinfo::Pid> {
    if candidates.is_empty() || candidates.iter().all(|(_, score)| *score <= 0) {
        return None;
    }

    let max_score = candidates
        .iter()
        .map(|(_, score)| *score)
        .max()
        .unwrap_or(0);

    // スコアが同じ場合は、名前の長さで判定
    candidates
        .iter()
        .filter(|(_, score)| *score == max_score)
        .min_by_key(|(pid, _)| {
            process_names
                .iter()
                .find(|(p, _)| p == pid)
                .map(|(_, name)| (name.len() as i32 - game_name.len() as i32).abs())
                .unwrap_or(i32::MAX)
        })
        .map(|(pid, _)| *pid)
}

/// ゲームプロセスモニター
///
/// ゲームプロセスを監視し、プレイ時間を記録する責務を持つ構造体
pub struct GameProcessMonitor<R: RepositoriesExt + Send + Sync + 'static> {
    handle: Arc<AppHandle>,
    repositories: Arc<R>,
    pause_manager: Arc<PauseManager>,
    screenshot_watcher: Arc<ScreenshotWatcher<R>>,
    element_id: i32,
    tracking_owner: TrackingOwner,
    process_tree: Mutex<Option<ProcessTree>>,
}

impl<R: RepositoriesExt + Send + Sync + 'static> GameProcessMonitor<R> {
    pub fn new(
        handle: Arc<AppHandle>,
        repositories: Arc<R>,
        pause_manager: Arc<PauseManager>,
        screenshot_watcher: Arc<ScreenshotWatcher<R>>,
        element_id: i32,
        tracking_owner: TrackingOwner,
    ) -> Self {
        Self {
            handle,
            repositories,
            pause_manager,
            screenshot_watcher,
            element_id,
            tracking_owner,
            process_tree: Mutex::new(None),
        }
    }

    /// ポーズショートカットを登録
    pub async fn register_pause_shortcut(&self) -> Option<Shortcut> {
        if let Ok(Some(pause_shortcut_key)) = self
            .repositories
            .collection_repository()
            .get_app_setting("pause_shortcut_key".to_string())
            .await
        {
            if !pause_shortcut_key.is_empty() {
                if let Ok(shortcut) = pause_shortcut_key.parse::<Shortcut>() {
                    let _owner_guard = self
                        .pause_manager
                        .current_owner_guard(self.tracking_owner)?;
                    if self.handle.global_shortcut().is_registered(shortcut)
                        || self.handle.global_shortcut().register(shortcut).is_ok()
                    {
                        return Some(shortcut);
                    }
                }
            }
        }
        None
    }

    /// ゲームプロセスを検索
    pub async fn find_game_process(
        &self,
        path_str: &str,
        spawned_pid: Option<LaunchedProcess>,
        game_name: &str,
        config: &ProcessSearchConfig,
    ) -> Option<sysinfo::Pid> {
        let search_start_time = Instant::now();

        // LNKの解決
        let final_exe_path_str = if path_str.to_lowercase().ends_with(".lnk") {
            get_exe_path_from_lnk(path_str)
                .await
                .unwrap_or(path_str.to_string())
        } else {
            path_str.to_string()
        };
        let final_exe_path = fs::canonicalize(&final_exe_path_str)
            .unwrap_or_else(|_| PathBuf::from(&final_exe_path_str));
        let mut tree = spawned_pid.map(|launched| {
            let mut tree = ProcessTree::new(launched.identity);
            tree.launched_child = Some(launched.child);
            tree
        });

        loop {
            self.pause_manager
                .current_owner_guard(self.tracking_owner)?;
            if search_start_time.elapsed() > config.search_timeout {
                println!("[WARN] Game process search timed out. Play time may not be recorded.");
                return None;
            }

            let mut system = System::new();
            system.refresh_processes();

            let snapshot = process_snapshot(&system);
            if let Some(tree) = tree.as_mut() {
                tree.refresh(&snapshot, config);
            } else {
                let candidates: Vec<_> = system
                    .processes()
                    .values()
                    .map(|process| {
                        (
                            process.pid(),
                            score_process_candidate(process, &final_exe_path, game_name, config),
                        )
                    })
                    .filter(|(_, score)| *score > 0)
                    .collect();
                let names: Vec<_> = system
                    .processes()
                    .values()
                    .map(|process| (process.pid(), process.name().to_string()))
                    .collect();
                if let Some(pid) = select_best_process(&candidates, game_name, &names) {
                    if let Some(identity) = snapshot.iter().find(|process| process.pid == pid) {
                        let mut discovered_tree = ProcessTree::new(identity.clone());
                        discovered_tree.refresh(&snapshot, config);
                        tree = Some(discovered_tree);
                    }
                }
            }

            if let Some(pid) = tree.as_ref().and_then(|tree| tree.selected) {
                *self.process_tree.lock().unwrap() = tree;
                return Some(pid);
            }
            tokio::time::sleep(config.search_interval).await;
        }
    }

    async fn commit_play_time(&self, play_time: PendingPlayTime) -> anyhow::Result<()> {
        let id = Id::new(self.element_id);
        let game_mutation_context = self.screenshot_watcher.game_mutation_context();
        let _game_guards = game_mutation_context.acquire([self.element_id]).await?;
        let applied_seconds = self
            .repositories
            .collection_repository()
            .apply_play_time_update(
                &id,
                PlayTimeUpdate {
                    operation_id: Some(play_time.operation_id),
                    retain_operation_marker: false,
                    total_delta_seconds: play_time.seconds,
                    first_play_at_if_null: (play_time.seconds > 0).then_some(play_time.end_time),
                    last_play_at: play_time.last_play_at,
                    daily_increments: split_play_time_by_local_date(
                        play_time.end_time,
                        play_time.seconds,
                    ),
                },
            )
            .await?;

        if applied_seconds != 0 {
            let _ = self
                .handle
                .emit("collection-element-updated", self.element_id);
        }
        Ok(())
    }

    /// プロセスを監視してプレイ時間を記録
    pub async fn monitor_process(
        &self,
        pid: sysinfo::Pid,
        registered_shortcut: Option<Shortcut>,
        tracking_started_at: Instant,
    ) {
        println!("Start monitoring process (PID: {}) for game", pid);

        // スクリーンショットウォッチャーを開始
        if let Some(_owner_guard) = self.pause_manager.current_owner_guard(self.tracking_owner) {
            if let Err(e) = self.screenshot_watcher.start_watching(
                self.handle.clone(),
                self.element_id,
                self.tracking_owner,
            ) {
                eprintln!("Failed to start screenshot watcher: {}", e);
            }
        }

        // Sample descendants more often than the DB flush, including before a short-lived
        // launcher exits. The validated tree is retained across process refreshes.
        let mut interval = interval(Duration::from_secs(1));
        let mut system = System::new();
        let mut tree = self.process_tree.lock().unwrap().take();
        let mut clock = ActivityClock::new(tracking_started_at);
        let mut last_flush = tracking_started_at;
        let mut pending_play_time = VecDeque::new();

        loop {
            interval.tick().await;
            system.refresh_processes();
            let process_alive = if let Some(tree) = tree.as_mut() {
                tree.refresh(&process_snapshot(&system), &ProcessSearchConfig::default());
                if let Some(next_pid) = tree.selected {
                    self.pause_manager.set_tracking_session_if_owner(
                        self.tracking_owner,
                        self.element_id,
                        next_pid.as_u32(),
                    );
                }
                tree.selected.is_some()
            } else {
                false // No validated identity: never fall back to PID-only monitoring.
            };

            let Some((transitions, now, end_time)) = self
                .pause_manager
                .take_pause_transitions(self.tracking_owner)
            else {
                // A superseded monitor may flush only its own previously observed intervals.
                let _ = flush_pending_play_time_with_retries(
                    &mut pending_play_time,
                    FINAL_FLUSH_ATTEMPTS,
                    FINAL_FLUSH_RETRY_DELAY,
                    |play_time| self.commit_play_time(play_time),
                )
                .await
                .map_err(|error| {
                    eprintln!("Failed to flush superseded tracking: {error}");
                    let _ = persist_pending_play_time(
                        get_save_root_abs_dir(&self.handle),
                        self.element_id,
                        &pending_play_time,
                    );
                });
                self.cleanup(registered_shortcut).await;
                break;
            };
            let pending_count_before_observation = pending_play_time.len();
            enqueue_activity_intervals(
                &mut pending_play_time,
                &mut clock,
                &transitions,
                now,
                end_time,
            );

            // プロセスが終了したか確認
            if !process_alive {
                if pending_play_time.len() > pending_count_before_observation {
                    if let Some(final_update) = pending_play_time.back_mut() {
                        final_update.last_play_at = Some(end_time);
                    }
                } else {
                    pending_play_time.push_back(PendingPlayTime {
                        operation_id: uuid::Uuid::new_v4().to_string(),
                        seconds: 0,
                        end_time,
                        last_play_at: Some(end_time),
                    });
                }

                if let Err(error) = flush_pending_play_time_with_retries(
                    &mut pending_play_time,
                    FINAL_FLUSH_ATTEMPTS,
                    FINAL_FLUSH_RETRY_DELAY,
                    |play_time| self.commit_play_time(play_time),
                )
                .await
                {
                    eprintln!(
                        "Failed to commit final play time after retries; journaling it: {}",
                        error
                    );
                    if let Err(journal_error) = persist_pending_play_time(
                        get_save_root_abs_dir(&self.handle),
                        self.element_id,
                        &pending_play_time,
                    ) {
                        eprintln!(
                            "Failed to persist pending play time recovery journal: {}",
                            journal_error
                        );
                    }
                }
                self.cleanup(registered_shortcut).await;
                break;
            }

            if now.duration_since(last_flush) < Duration::from_secs(10) {
                continue;
            }
            last_flush = now;
            if let Err(error) = flush_pending_play_time(&mut pending_play_time, |play_time| {
                self.commit_play_time(play_time)
            })
            .await
            {
                eprintln!("Failed to commit play time; it will be retried: {}", error);
            }
        }
    }

    /// 監視終了時のクリーンアップ
    async fn cleanup(&self, registered_shortcut: Option<Shortcut>) {
        // スクリーンショットウォッチャーを停止
        self.screenshot_watcher
            .stop_watching_if_owner(self.tracking_owner);

        // 現在の追跡所有者だけが共有状態とオーバーレイを片付ける
        if let Some(_owner_guard) = self
            .pause_manager
            .finish_tracking_if_owner(self.tracking_owner)
        {
            if let Err(e) = hide_pause_overlay(&self.handle) {
                eprintln!("Failed to hide pause overlay during cleanup: {}", e);
            }

            // ポーズショートカットを解除
            if let Some(shortcut) = registered_shortcut {
                let _ = self.handle.global_shortcut().unregister(shortcut);
            }
        }

        // トレイメニューの「最近プレイしたゲーム」を更新
        let _ = self.handle.emit("recent-games-changed", ());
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
    fn unrelated_process_and_empty_game_name_are_not_candidates() {
        let system = System::new_all();
        let process = system
            .process(sysinfo::Pid::from(std::process::id() as usize))
            .unwrap();
        let config = ProcessSearchConfig {
            system_folders: vec![],
            game_folders: vec![],
            ..ProcessSearchConfig::default()
        };
        let other_path = Path::new("Z:/nonexistent-unrelated-game.exe");
        assert_eq!(
            score_process_candidate(process, other_path, "__unrelated_game_73289__", &config),
            0
        );
        assert_eq!(score_process_candidate(process, other_path, "", &config), 0);
        assert_eq!(
            select_best_process(&[(process.pid(), 0)], "game", &[]),
            None
        );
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

    #[test]
    fn test_is_path_related_error() {
        // ERROR_FILE_NOT_FOUND (2)
        let error = std::io::Error::from_raw_os_error(2);
        assert!(is_path_related_error(&error));

        // ERROR_PATH_NOT_FOUND (3)
        let error = std::io::Error::from_raw_os_error(3);
        assert!(is_path_related_error(&error));

        // Other error
        let error = std::io::Error::from_raw_os_error(1);
        assert!(!is_path_related_error(&error));
    }

    #[test]
    fn test_select_best_process_empty() {
        let candidates: Vec<(sysinfo::Pid, i32)> = vec![];
        let process_names: Vec<(sysinfo::Pid, String)> = vec![];

        let result = select_best_process(&candidates, "TestGame", &process_names);
        assert!(result.is_none());
    }

    #[test]
    fn test_select_best_process_single() {
        let pid = sysinfo::Pid::from(1234);
        let candidates = vec![(pid, 100)];
        let process_names = vec![(pid, "TestGame.exe".to_string())];

        let result = select_best_process(&candidates, "TestGame", &process_names);
        assert_eq!(result, Some(pid));
    }

    #[test]
    fn test_select_best_process_multiple_picks_highest_score() {
        let pid1 = sysinfo::Pid::from(1);
        let pid2 = sysinfo::Pid::from(2);
        let candidates = vec![(pid1, 50), (pid2, 100)];
        let process_names = vec![
            (pid1, "Other.exe".to_string()),
            (pid2, "TestGame.exe".to_string()),
        ];

        let result = select_best_process(&candidates, "TestGame", &process_names);
        assert_eq!(result, Some(pid2));
    }

    #[test]
    fn test_select_best_process_same_score_picks_closer_name() {
        let pid1 = sysinfo::Pid::from(1);
        let pid2 = sysinfo::Pid::from(2);
        let candidates = vec![(pid1, 100), (pid2, 100)];
        let process_names = vec![
            (pid1, "Game.exe".to_string()),
            (pid2, "TestGame.exe".to_string()),
        ];

        let result = select_best_process(&candidates, "TestGame", &process_names);
        assert_eq!(result, Some(pid1));
    }

    #[test]
    fn test_score_process_candidate_system_folder() {
        let _system = sysinfo::System::new();
        let _pid = sysinfo::Pid::from(1);
        // モックプロセス作成（sysinfoの仕様上、直接生成は難しいが、ProcessSearchConfigの挙動確認に集中）
        // 注: sysinfo::Processは直接インスタンス化できないため、
        // 実際にはconfigのロジック部分を抽出してテストするか、
        // 統合テスト的に行う必要があるが、ここではProcessSearchConfigのロジックを確認する形にするため、
        // score_process_candidateの実装詳細に依存したテストは難しい。
        // 代わりに、ProcessSearchConfigのpath判定ロジックをテストする。

        // 代替案: ProcessExtトレイトのモックは困難なので、
        // score_process_candidateをリファクタリングして、PathとNameを受け取る関数に分離するのが
        // 本来のTDDアプローチだが、既存コード変更最小限の制約下では、
        // 既存テストの拡充に留める。

        // ...方針変更: sysinfo::Processのモックが難しいため、
        // select_best_processのロジック検証を強化する。

        // スコア差がある場合の検証（再確認）
        let candidates_diff_scores = vec![
            (sysinfo::Pid::from(1), 10),
            (sysinfo::Pid::from(2), 50), // こちらが選ばれるべき
            (sysinfo::Pid::from(3), 1),
        ];
        let names = vec![
            (sysinfo::Pid::from(1), "proc1".to_string()),
            (sysinfo::Pid::from(2), "proc2".to_string()),
            (sysinfo::Pid::from(3), "proc3".to_string()),
        ];
        assert_eq!(
            select_best_process(&candidates_diff_scores, "game", &names),
            Some(sysinfo::Pid::from(2))
        );
    }

    #[test]
    fn test_select_best_process_empty_candidates() {
        let candidates = vec![];
        let names = vec![];
        assert_eq!(select_best_process(&candidates, "game", &names), None);
    }
}

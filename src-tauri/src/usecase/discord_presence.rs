use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::{
    sync::{oneshot, watch},
    time::{self, Instant},
};

use crate::{
    domain::{collection::CollectionElement, repository::repositories::RepositoriesExt},
    infrastructure::{
        discord_ipc,
        repositoryimpl::repository::{Repositories, RepositoryImpl},
    },
};

use super::{
    collection::CollectionUseCase,
    pause_manager::{
        PauseManager, PresenceOrigin, PresenceSelection, TrackingOwner, TrackingPhase,
    },
};

mod icon;

const IO_TIMEOUT: Duration = Duration::from_secs(3);
const FRESHNESS: Duration = Duration::from_secs(2);
const UPDATE_INTERVAL: Duration = Duration::from_secs(5);
const CLEAR_WINDOW: Duration = Duration::from_secs(60);
const CLEAR_ATTEMPTS: u8 = 3;

// These values are fixed by the build that owns the Discord application.
const CUSTOM_ID: Option<&str> = option_env!("LAUNCHERG_DISCORD_APPLICATION_ID");
const APPLICATION_ID: Option<&str> = match CUSTOM_ID {
    Some(id) => Some(id),
    None => Some("1583657756009701488"),
};
const COMMON_ASSET: Option<&str> = match (option_env!("LAUNCHERG_DISCORD_COMMON_ASSET"), CUSTOM_ID) {
    (None, None) => Some("launcherg"),
    (asset, _) => asset,
};
const TITLE_SHARING_REVIEW: Option<&str> = option_env!("LAUNCHERG_DISCORD_TITLE_SHARING_REVIEWED");

type Repository = RepositoryImpl<CollectionElement>;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Mode {
    #[default]
    Auto,
    Share,
    Anonymous,
    Off,
}

impl Mode {
    fn from_db(mode: Option<&str>) -> anyhow::Result<Self> {
        Ok(match mode {
            None => Self::Auto,
            Some("share") => Self::Share,
            Some("anonymous") => Self::Anonymous,
            Some("off") => Self::Off,
            _ => anyhow::bail!("Discordの作品設定を読み取れません"),
        })
    }

    fn as_db(self) -> Option<&'static str> {
        match self {
            Self::Auto => None,
            Self::Share => Some("share"),
            Self::Anonymous => Some("anonymous"),
            Self::Off => Some("off"),
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkToken {
    game_id: i32,
    registration: u64,
    revision: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkView {
    token: WorkToken,
    #[serde(skip_serializing)]
    title: String,
    mode: Mode,
    can_share: bool,
    approval_current: bool,
    failed_mode: Option<Mode>,
}

struct WorkSettings {
    icon: Option<String>,
    title: String,
    mode: Mode,
    approved_title: Option<String>,
}

impl WorkSettings {
    fn can_share(&self) -> bool {
        eligible_title(&self.title)
    }

    fn approval_current(&self) -> bool {
        self.can_share() && self.approved_title.as_deref() == Some(&self.title)
    }
}

fn eligible_title(title: &str) -> bool {
    // The Discord details field has a 128-character limit. Bound bytes too so
    // that builds can use one validation rule across client encodings.
    title.trim().chars().take(2).count() == 2
        && title.len() <= 128
        && !title.chars().any(char::is_control)
        && !title.contains("://")
        && !title.contains(":\\")
        && !title.starts_with("\\\\")
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Save {
    #[default]
    Settled,
    Pending(u64),
    Failed,
}

#[derive(Default)]
struct Scope {
    revision: u64,
    save: Save,
    failed_mode: Option<Mode>,
}

impl Scope {
    fn begin(&mut self) -> u64 {
        self.revision += 1;
        self.save = Save::Pending(self.revision);
        self.revision
    }

    fn settle(&mut self, ticket: u64, succeeded: bool) {
        if self.save == Save::Pending(ticket) {
            self.revision += 1;
            self.save = if succeeded {
                Save::Settled
            } else {
                Save::Failed
            };
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum ConnectionState {
    #[default]
    Idle,
    WaitingForGame,
    Connecting,
    Connected,
    Disconnected,
    Rejected,
    Clearing,
    ClearUnconfirmed,
    SettingsUnavailable,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PresenceView {
    enabled: bool,
    revision: u64,
    recovery: bool,
    saving: bool,
    save_failed: bool,
    guarded_writes: bool,
    available: bool,
    title_sharing: bool,
    connection: ConnectionState,
}

#[derive(Default)]
struct Settings {
    enabled: bool,
    recovery: bool,
    guard: Option<String>,
    closing: bool,
    closed: bool,
    exit_deadline: Option<Instant>,
    shutdown_revision: u64,
    global: Scope,
    works: HashMap<i32, Scope>,
    tail: Option<oneshot::Receiver<()>>,
    retry: u64,
    connection: ConnectionState,
    wire_stopped: bool,
}

impl Settings {
    fn permits(&self) -> bool {
        self.enabled && !self.recovery && !self.closing && self.global.save == Save::Settled
    }

    fn all_settled(&self) -> bool {
        self.global.save == Save::Settled
            && self.works.values().all(|scope| scope.save == Save::Settled)
    }

    fn append_save(&mut self) -> (Option<oneshot::Receiver<()>>, oneshot::Sender<()>) {
        let (done, next) = oneshot::channel();
        (self.tail.replace(next), done)
    }
}

pub(crate) struct DiscordPresence {
    app: Option<AppHandle>,
    repository: Repository,
    collection: CollectionUseCase<Repositories>,
    tracker: PauseManager,
    application_id: Option<&'static str>,
    run_id: String,
    settings: Mutex<Settings>,
    admission: tokio::sync::Mutex<()>,
    changes: watch::Sender<()>,
}

impl DiscordPresence {
    pub(crate) async fn new(
        app: AppHandle,
        repositories: &Repositories,
        collection: CollectionUseCase<Repositories>,
        tracker: PauseManager,
    ) -> Arc<Self> {
        let repository = repositories.collection_repository().clone();
        let run_id = uuid::Uuid::new_v4().to_string();
        let settings = Self::load_settings(&repository, &run_id).await;
        let application_id = APPLICATION_ID.filter(|id| {
            id.bytes().all(|byte| byte.is_ascii_digit())
                && id.parse::<u64>().is_ok_and(|number| number != 0)
        });
        tracker.set_resolve_presence_origin(settings.permits() && application_id.is_some());
        let service = Arc::new(Self {
            app: Some(app),
            repository,
            collection,
            tracker,
            application_id,
            run_id,
            settings: Mutex::new(settings),
            admission: tokio::sync::Mutex::new(()),
            changes: watch::channel(()).0,
        });
        tauri::async_runtime::spawn(service.clone().run(discord_ipc::connect));
        service
    }

    async fn load_settings(repository: &Repository, run_id: &str) -> Settings {
        let mut settings = Settings::default();
        // Bound initialization independently of the rest of the app. A timed
        // out guard insert can leave a guard on disk, which is safe on restart.
        let startup = time::timeout(Duration::from_secs(1), async {
            let (enabled, guard) = repository.discord_run_settings().await?;
            settings.enabled = enabled;
            settings.recovery = guard.is_some();
            settings.guard = guard;
            if enabled && !settings.recovery {
                repository.save_discord_enabled(true, Some(run_id)).await?;
                settings.guard = Some(run_id.to_owned());
            }
            Ok::<_, anyhow::Error>(())
        })
        .await;
        if !matches!(startup, Ok(Ok(()))) {
            settings.recovery = true;
            settings.global.save = Save::Failed;
        }
        settings
    }

    fn state(&self) -> MutexGuard<'_, Settings> {
        self.settings
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    fn changed(&self) {
        self.changes.send_replace(());
        self.emit_change();
    }

    fn emit_change(&self) {
        if let Some(app) = &self.app {
            let _ = app.emit("discord-presence-changed", ());
        }
    }

    pub(crate) fn view(&self) -> PresenceView {
        let settings = self.state();
        PresenceView {
            enabled: settings.enabled,
            revision: settings.global.revision,
            recovery: settings.recovery,
            saving: matches!(settings.global.save, Save::Pending(_)),
            save_failed: settings.global.save == Save::Failed,
            guarded_writes: !settings.all_settled(),
            available: self.application_id.is_some(),
            title_sharing: title_sharing(),
            connection: settings.connection,
        }
    }

    pub(crate) async fn set_enabled(
        self: &Arc<Self>,
        enabled: bool,
        revision: u64,
        resume: bool,
    ) -> anyhow::Result<()> {
        let admission = self.admission.lock().await;
        let (ticket, previous, done) = {
            let mut settings = self.state();
            anyhow::ensure!(
                !settings.closed && (!settings.closing || !enabled),
                "終了処理中です"
            );
            if enabled {
                anyhow::ensure!(
                    revision == settings.global.revision,
                    "設定を読み直してください"
                );
                anyhow::ensure!(
                    !settings.recovery || resume,
                    "保存済みの共有設定を確認してください"
                );
            }
            let ticket = settings.global.begin();
            let (previous, done) = settings.append_save();
            self.tracker.set_resolve_presence_origin(false);
            (ticket, previous, done)
        };
        self.changed();
        let service = self.clone();
        let job = tauri::async_runtime::spawn(async move {
            if let Some(previous) = previous {
                let _ = previous.await;
            }
            let result = async {
                let (_, guard) = service.repository.discord_run_settings().await?;
                let owned = guard.as_deref() == Some(service.run_id.as_str())
                    && service.state().guard.as_deref() == Some(service.run_id.as_str());
                if enabled && guard.is_some() && !owned && !resume {
                    service.state().recovery = true;
                    anyhow::bail!("保存済みの共有設定を確認してください");
                }
                service
                    .repository
                    .save_discord_enabled(enabled, enabled.then_some(service.run_id.as_str()))
                    .await?;
                Ok::<_, anyhow::Error>(guard)
            }
            .await;
            {
                let mut settings = service.state();
                // Keep durable state even for an older ticket. Its completion
                // cannot remove the suppression for a more recent request.
                if let Ok(old_guard) = &result {
                    if (enabled && !settings.enabled) || (enabled && settings.recovery && resume) {
                        settings.retry += 1;
                    }
                    settings.enabled = enabled;
                    settings.recovery = false;
                    settings.guard = if enabled {
                        Some(service.run_id.clone())
                    } else {
                        old_guard.clone()
                    };
                }
                settings.global.settle(ticket, result.is_ok());
                service.tracker.set_resolve_presence_origin(
                    settings.permits() && service.application_id.is_some(),
                );
            }
            service.changed();
            let _ = done.send(());
            service.cleanup_guard().await;
            result.map(|_| ()).map_err(|_| {
                anyhow::anyhow!("Discord設定を保存できませんでした。共有は抑制されています")
            })
        });
        drop(admission);
        job.await?
    }

    async fn read_work(&self, game_id: i32) -> anyhow::Result<WorkSettings> {
        let (title, mode, approved_title) = self
            .repository
            .discord_game_settings(game_id)
            .await?
            .ok_or_else(|| {
            anyhow::anyhow!("作品の登録を確定してから設定を開き直してください")
        })?;
        Ok(WorkSettings {
            icon: None,
            title,
            mode: Mode::from_db(mode.as_deref())?,
            approved_title,
        })
    }

    pub(crate) async fn registration_approval(
        &self,
        game_id: i32,
    ) -> anyhow::Result<Option<String>> {
        Ok(self
            .repository
            .discord_game_settings(game_id)
            .await?
            .and_then(|(_, mode, title)| {
                if mode.as_deref() == Some("share") {
                    title
                } else {
                    None
                }
            }))
    }

    fn token(&self, game_id: i32) -> WorkToken {
        let settings = self.state();
        let (registration, _) = self.tracker.presence_registration(game_id);
        WorkToken {
            game_id,
            registration,
            revision: settings
                .works
                .get(&game_id)
                .map_or(0, |scope| scope.revision),
        }
    }

    pub(crate) async fn work_view(&self, game_id: i32) -> anyhow::Result<WorkView> {
        let _guards = self.collection.acquire_game_mutations([game_id]).await?;
        let work = self.read_work(game_id).await?;
        Ok(WorkView {
            token: self.token(game_id),
            can_share: title_sharing() && work.can_share(),
            approval_current: work.approval_current(),
            title: work.title,
            mode: work.mode,
            failed_mode: self
                .state()
                .works
                .get(&game_id)
                .and_then(|scope| scope.failed_mode),
        })
    }

    pub(crate) async fn set_work(
        self: &Arc<Self>,
        token: WorkToken,
        mode: Mode,
    ) -> anyhow::Result<()> {
        let game_id = token.game_id;
        let approved = if mode == Mode::Share {
            use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
            let view = self.work_view(game_id).await?;
            anyhow::ensure!(
                view.token == token && view.can_share,
                "作品の共有設定を開き直してください"
            );
            let (accepted, answer) = oneshot::channel();
            let app = self
                .app
                .as_ref()
                .ok_or_else(|| anyhow::anyhow!("共有を確認できません"))?;
            app.dialog().message(format!(
                "Discordに公開する作品名\n\n{}\n\n作品名と経過時間をDiscordに表示し、登録アイコンをCatboxに自動で公開します。アイコンを変更すると新しい画像も対象になります。共有停止後も画像は残ります。公開する権利があり、全年齢向けに公開できる作品名と画像に限ってください。",
                view.title,
            )).title("Discordに作品名とアイコンを共有").kind(MessageDialogKind::Warning)
                .ok_button_label("作品名とアイコンを共有").cancel_button_label("キャンセル")
                .show(move |confirmed| { let _ = accepted.send(confirmed); });
            if !answer.await.unwrap_or(false) {
                return Ok(());
            }
            Some(view.title)
        } else {
            None
        };
        let guards = self.collection.acquire_game_mutations([game_id]).await?;
        anyhow::ensure!(
            self.token(game_id) == token,
            "作品が変更されました。設定を開き直してください"
        );
        let work = self.read_work(game_id).await?;
        anyhow::ensure!(
            mode != Mode::Share
                || (title_sharing()
                    && work.can_share()
                    && approved.as_deref() == Some(work.title.as_str())),
            "共有する作品名が変わりました。設定を開き直してください"
        );
        let admission = self.admission.lock().await;
        let (ticket, previous, done) = {
            let mut settings = self.state();
            anyhow::ensure!(!settings.closing, "終了処理中です");
            let ticket = settings.works.entry(game_id).or_default().begin();
            let (previous, done) = settings.append_save();
            (ticket, previous, done)
        };
        self.changed();
        let service = self.clone();
        let job = tauri::async_runtime::spawn(async move {
            let _guards = guards;
            if let Some(previous) = previous {
                let _ = previous.await;
            }
            let title = (mode == Mode::Share).then_some(work.title.as_str());
            let result = service
                .repository
                .save_discord_game(game_id, mode.as_db(), title)
                .await;
            {
                let mut settings = service.state();
                let scope = settings.works.get_mut(&game_id).unwrap();
                scope.settle(ticket, result.is_ok());
                scope.failed_mode = result.is_err().then_some(mode);
            }
            service.changed();
            let _ = done.send(());
            service.cleanup_guard().await;
            result.map_err(|_| {
                anyhow::anyhow!("作品のDiscord設定を保存できませんでした。共有は抑制されています")
            })
        });
        drop(admission);
        job.await?
    }

    async fn cleanup_guard(&self) {
        let _admission = self.admission.lock().await;
        let guard = {
            let settings = self.state();
            let clean_exit = settings.closed && settings.wire_stopped;
            if settings.recovery || !settings.all_settled() || (settings.enabled && !clean_exit) {
                return;
            }
            settings.guard.clone()
        };
        if let Some(guard) = guard {
            if self.repository.remove_discord_guard(&guard).await.is_ok() {
                self.state().guard = None;
            }
        }
    }

    pub(crate) fn retry(&self) {
        let mut settings = self.state();
        if matches!(
            settings.connection,
            ConnectionState::ClearUnconfirmed
                | ConnectionState::Disconnected
                | ConnectionState::Rejected
                | ConnectionState::SettingsUnavailable
        ) {
            settings.retry += 1;
            drop(settings);
            self.changed();
        }
    }

    pub(crate) fn begin_shutdown(&self) {
        {
            let mut settings = self.state();
            if !settings.closing {
                settings.shutdown_revision += 1;
            }
            settings.closing = true;
        }
        self.changed();
    }

    pub(crate) fn cancel_shutdown(&self) {
        self.state().closing = false;
        self.changed();
    }

    pub(crate) async fn finish_shutdown(&self) {
        let mut changes = self.changes.subscribe();
        {
            let mut settings = self.state();
            settings.closed = true;
            settings.exit_deadline = Some(Instant::now() + Duration::from_millis(700));
        }
        self.changed();
        let _ = time::timeout(Duration::from_secs(1), async {
            while !self.state().wire_stopped {
                if changes.changed().await.is_err() {
                    break;
                }
            }
            self.cleanup_guard().await;
        })
        .await;
    }
}

fn title_sharing() -> bool {
    TITLE_SHARING_REVIEW == Some("true")
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Payload {
    Anonymous,
    Named {
        owner: TrackingOwner,
        title: String,
        icon: Option<String>,
        time: PlayTime,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum PlayTime {
    Running(i64),
    Paused(u64),
}

impl Payload {
    fn activity(&self) -> Value {
        let mut value = match self {
            Self::Anonymous => json!({ "type": 0, "details": "ゲームをプレイ中" }),
            Self::Named {
                title,
                time: PlayTime::Running(start),
                ..
            } => {
                json!({ "type": 0, "details": title, "timestamps": { "start": start } })
            }
            Self::Named {
                title,
                time: PlayTime::Paused(seconds),
                ..
            } => {
                let elapsed = format!(
                    "計測停止中 · {}:{:02}:{:02}",
                    seconds / 3600,
                    (seconds / 60) % 60,
                    seconds % 60
                );
                json!({ "type": 0, "details": title, "state": elapsed })
            }
        };
        if let Self::Named { icon: Some(url), .. } = self {
            value["assets"] = json!({ "large_image": url });
        } else if let Some(asset) = COMMON_ASSET.filter(|asset| {
            !asset.is_empty()
                && asset.len() <= 128
                && asset.bytes().all(|byte| {
                    byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"_-".contains(&byte)
                })
        }) {
            value["assets"] = json!({ "large_image": asset });
        }
        value
    }
}

fn publishable(selected: PresenceSelection, now: Instant) -> bool {
    selected.phase == TrackingPhase::Tracking
        && !selected.blocked
        && selected
            .clock
            .is_some_and(|clock| now < clock.observed_at + FRESHNESS)
}

fn payload(
    selected: PresenceSelection,
    work: &WorkSettings,
    now: Instant,
    allow_title: bool,
) -> Option<Payload> {
    if !publishable(selected, now) {
        return None;
    }
    match work.mode {
        Mode::Off => None,
        Mode::Auto if selected.origin != PresenceOrigin::Ordinary => None,
        Mode::Share if allow_title && work.approval_current() => {
            let clock = selected.clock?;
            let time = if clock.running {
                PlayTime::Running(clock.start)
            } else {
                PlayTime::Paused(clock.elapsed.as_secs())
            };
            Some(Payload::Named {
                owner: selected.owner,
                title: work.title.clone(),
                icon: work.icon.clone(),
                time,
            })
        }
        _ => Some(Payload::Anonymous),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct CacheKey {
    owner: TrackingOwner,
    registration: u64,
    settings_revision: u64,
    retry: u64,
}

struct LoadedWork {
    key: CacheKey,
    work: Option<WorkSettings>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PrivacyStamp {
    owner: TrackingOwner,
    registration: u64,
    work_revision: u64,
    global_revision: u64,
    shutdown_revision: u64,
}

impl PrivacyStamp {
    fn matches(self, settings: &Settings, registration: (u64, bool)) -> bool {
        settings.permits()
            && settings.global.revision == self.global_revision
            && settings.shutdown_revision == self.shutdown_revision
            && settings
                .works
                .get(&self.owner.game_id())
                .map_or(0, |scope| scope.revision)
                == self.work_revision
            && registration == (self.registration, false)
    }
}

struct Desired {
    payload: Payload,
    expires: Instant,
    stamp: PrivacyStamp,
}

#[derive(Default)]
struct Evaluation {
    desired: Option<Desired>,
    load: Option<(CacheKey, Instant)>,
    idle: ConnectionState,
}

#[derive(Default)]
struct ClearBudget {
    since: Option<Instant>,
    attempts: u8,
}

impl ClearBudget {
    fn deadline(&mut self, now: Instant) -> Option<Instant> {
        let end = *self.since.get_or_insert(now) + CLEAR_WINDOW;
        (self.attempts < CLEAR_ATTEMPTS && now < end).then_some(end)
    }
}

#[derive(Default)]
struct Wire {
    ack: Option<Payload>,
    ack_expires: Option<Instant>,
    dirty: bool,
    stamp: Option<PrivacyStamp>,
    clear: ClearBudget,
    failures: u32,
    reconnect_at: Option<Instant>,
    next_update: Option<Instant>,
    rejected: bool,
}

impl Wire {
    fn needs_clear(&self, desired: Option<&Payload>) -> bool {
        self.dirty
            && (self.clear.since.is_some()
                || self.ack.is_none()
                || desired.is_none()
                || matches!(
                    (&self.ack, desired),
                    (Some(Payload::Named { .. }), Some(Payload::Anonymous))
                ))
    }

    fn disconnected(&mut self, error: discord_ipc::Error, now: Instant) {
        self.ack = None;
        self.ack_expires = None;
        self.rejected = error == discord_ipc::Error::Permanent;
        self.reconnect_at =
            Some(now + Duration::from_secs((1_u64 << self.failures.min(6)).min(60)));
        self.failures = self.failures.saturating_add(1);
        if self.dirty {
            self.clear.deadline(now);
        }
    }

    fn cleared(&mut self) {
        self.ack = None;
        self.ack_expires = None;
        self.dirty = false;
        self.stamp = None;
        self.clear = ClearBudget::default();
        self.failures = 0;
        self.reconnect_at = None;
        self.next_update = None;
    }
}

impl DiscordPresence {
    fn evaluate(&self, cache: &Option<LoadedWork>) -> Evaluation {
        self.evaluate_checked(cache, None)
    }

    fn evaluate_checked(
        &self,
        cache: &Option<LoadedWork>,
        previous: Option<PrivacyStamp>,
    ) -> Evaluation {
        // Lock order is settings, then the existing tracking registry. Payload
        // approval takes place under the same boundary as privacy restrictions.
        let settings = self.state();
        if !settings.permits()
            || self.application_id.is_none()
            || self.collection.ensure_recovery_ready().is_err()
        {
            return Evaluation::default();
        }
        self.tracker.with_presence_context(
            previous.map(|stamp| stamp.owner.game_id()),
            |selected, registration| {
                if previous
                    .zip(registration)
                    .is_some_and(|(stamp, registration)| !stamp.matches(&settings, registration))
                {
                    return Evaluation::default();
                }
                let Some(selected) = selected else {
                    return Evaluation::default();
                };
                let now = Instant::now();
                if !publishable(selected, now) {
                    let idle = match selected.phase {
                        TrackingPhase::Launching
                        | TrackingPhase::Discovering
                        | TrackingPhase::LaunchUncertain => ConnectionState::WaitingForGame,
                        _ => ConnectionState::Idle,
                    };
                    return Evaluation {
                        idle,
                        ..Default::default()
                    };
                }
                let scope = settings.works.get(&selected.owner.game_id());
                if scope.is_some_and(|scope| scope.save != Save::Settled) {
                    return Evaluation::default();
                }
                let key = CacheKey {
                    owner: selected.owner,
                    registration: selected.registration,
                    settings_revision: scope.map_or(0, |scope| scope.revision),
                    retry: settings.retry,
                };
                let expires = selected.clock.unwrap().observed_at + FRESHNESS;
                match cache.as_ref().filter(|loaded| loaded.key == key) {
                    Some(LoadedWork {
                        work: Some(work), ..
                    }) => Evaluation {
                        desired: payload(selected, work, now, title_sharing()).map(|payload| {
                            Desired {
                                payload,
                                expires,
                                stamp: PrivacyStamp {
                                    owner: selected.owner,
                                    registration: key.registration,
                                    work_revision: key.settings_revision,
                                    global_revision: settings.global.revision,
                                    shutdown_revision: settings.shutdown_revision,
                                },
                            }
                        }),
                        ..Default::default()
                    },
                    Some(_) => Evaluation {
                        idle: ConnectionState::SettingsUnavailable,
                        ..Default::default()
                    },
                    None => Evaluation {
                        load: Some((key, expires)),
                        ..Default::default()
                    },
                }
            },
        )
    }

    fn privacy_valid(&self, stamp: PrivacyStamp) -> bool {
        let settings = self.state();
        stamp.matches(
            &settings,
            self.tracker.presence_registration(stamp.owner.game_id()),
        )
    }

    // Only reached after Discord has acknowledged a named activity. Recheck
    // the same grant after disk/DB work and immediately before each HTTP call.
    fn icon_allowed(&self, stamp: PrivacyStamp) -> bool {
        if self.application_id.is_none() || self.collection.ensure_recovery_ready().is_err() {
            return false;
        }
        let settings = self.state();
        self.tracker.with_presence_context(Some(stamp.owner.game_id()), |selected, registration| {
            registration.is_some_and(|r| stamp.matches(&settings, r))
                && selected.is_some_and(|s| s.owner == stamp.owner && publishable(s, Instant::now()))
        })
    }

    fn show_connection(&self, next: ConnectionState) {
        let mut settings = self.state();
        if settings.connection != next {
            settings.connection = next;
            drop(settings);
            self.emit_change();
        }
    }

    async fn run<S>(
        self: Arc<Self>,
        connect: impl Fn() -> Result<discord_ipc::Connection<S>, discord_ipc::Error>,
    ) where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    {
        let mut wake = WorkerWake {
            settings: self.changes.subscribe(),
            tracking: self.tracker.presence_changes(),
        };
        let mut wire = Wire::default();
        let mut icon_lookup = icon::Lookup::default();
        let mut connection = None;
        let mut cache = None;
        let mut retry = 0;

        loop {
            // Consume the current revisions before reading the latest state.
            // A concurrent revision remains pending for the next await.
            wake.seen();
            let (current_retry, closed, close_by) = {
                let state = self.state();
                (state.retry, state.closed, state.exit_deadline)
            };
            let now = Instant::now();
            if current_retry != retry {
                retry = current_retry;
                if wire.clear.since.is_some() {
                    wire.ack = None;
                }
                wire.clear = ClearBudget::default();
                wire.rejected = false;
                wire.reconnect_at = None;
                wire.failures = 0;
            }
            if close_by.is_some_and(|end| now >= end || !wire.dirty) {
                break;
            }

            if wire.stamp.is_some_and(|stamp| !self.privacy_valid(stamp))
                || wire.ack_expires.is_some_and(|expires| now >= expires)
            {
                wire.ack = None;
                wire.ack_expires = None;
                wire.clear.deadline(now);
            }
            let evaluation = self.evaluate(&cache);
            icon_lookup.retain(evaluation.desired.as_ref().map(|d| d.stamp));
            if let Some((key, expires)) = evaluation.load.filter(|_| wire.clear.since.is_none()) {
                // No polling. Failed reads stay suppressed until the key changes
                // or the user explicitly retries. A privacy change can interrupt a read.
                let deadline = earliest([
                    Some(expires),
                    Some(now + Duration::from_millis(500)),
                    wire.ack_expires,
                ])
                .unwrap();
                tokio::select! { biased;
                    _ = self.until_load_invalid(&mut wake, &cache, key, wire.stamp) => {},
                    result = time::timeout_at(deadline, self.read_work(key.owner.game_id())) => {
                        if !wire.ack_expires.is_some_and(|expires| Instant::now() >= expires) {
                            cache = Some(LoadedWork { key, work: result.ok().and_then(Result::ok) });
                        }
                    }
                }
                continue;
            }

            let desired = evaluation.desired;
            if let Some(latest) = &desired {
                if wire.stamp == Some(latest.stamp) && wire.ack.is_some() {
                    wire.ack_expires = Some(latest.expires);
                }
            }
            let freshness = desired.as_ref().map(|desired| desired.expires);
            let clear = wire.needs_clear(desired.as_ref().map(|desired| &desired.payload));
            let clear_deadline = if clear {
                wire.clear.deadline(now)
            } else {
                None
            };
            if (clear && (clear_deadline.is_none() || wire.rejected)) || (!clear && wire.rejected) {
                connection = None;
                wire.ack = None;
                self.show_connection(if clear {
                    ConnectionState::ClearUnconfirmed
                } else {
                    ConnectionState::Rejected
                });
                wake.wait(close_by).await;
                continue;
            }

            if !clear && desired.is_none() {
                connection = None;
                self.show_connection(evaluation.idle);
                if self.state().permits() && self.application_id.is_some() {
                    wake.wait(close_by).await;
                } else if !closed {
                    let _ = wake.settings.changed().await;
                }
                continue;
            }

            let Some(application_id) = self.application_id else {
                break;
            };
            if connection.is_none() {
                if let Some(backoff) = wire.reconnect_at.filter(|deadline| now < *deadline) {
                    self.show_connection(if clear {
                        ConnectionState::Clearing
                    } else {
                        ConnectionState::Disconnected
                    });
                    wake.wait(earliest([
                        Some(backoff),
                        freshness,
                        clear_deadline,
                        close_by,
                    ]))
                    .await;
                    continue;
                }
                if clear {
                    wire.clear.attempts += 1;
                }
                self.show_connection(if clear {
                    ConnectionState::Clearing
                } else {
                    ConnectionState::Connecting
                });
                let deadline =
                    earliest([Some(now + IO_TIMEOUT), clear_deadline, close_by]).unwrap();
                let result = async {
                    if Instant::now() >= deadline {
                        return Err(discord_ipc::Error::Timeout);
                    }
                    let mut connected = connect()?;
                    connected.ready(application_id, deadline).await?;
                    Ok::<_, discord_ipc::Error>(connected)
                };
                let result = if clear {
                    tokio::select! {
                        _ = self.until_exit_deadline(&mut wake.settings) => None,
                        result = result => Some(result),
                    }
                } else {
                    tokio::select! { biased;
                        _ = self.until_ineligible(&mut wake, &cache) => None,
                        result = result => Some(result),
                    }
                };
                match result {
                    Some(Ok(connected)) => connection = Some(connected),
                    Some(Err(error)) => wire.disconnected(error, Instant::now()),
                    None => {}
                }
                // A final budgeted connection may still perform its clear.
                if connection.is_none() {
                    continue;
                }
            } else if clear {
                wire.clear.attempts += 1;
            }

            let connected = connection.as_mut().unwrap();
            if let Some(budget_end) = clear_deadline {
                self.show_connection(ConnectionState::Clearing);
                let deadline = earliest([
                    Some(Instant::now() + IO_TIMEOUT),
                    Some(budget_end),
                    close_by,
                ])
                .unwrap();
                let result = tokio::select! {
                    _ = self.until_exit_deadline(&mut wake.settings) => Err(discord_ipc::Error::Timeout),
                    result = connected.activity(None, deadline) => result,
                };
                match result {
                    Ok(()) => wire.cleared(),
                    Err(error) => {
                        connection = None;
                        wire.disconnected(error, Instant::now());
                    }
                }
                continue;
            }

            // Connect/READY and rate limiting may have outlived the desired state.
            let Some(Desired {
                payload: next,
                expires,
                ..
            }) = self.evaluate(&cache).desired
            else {
                continue;
            };
            let now = Instant::now();
            if wire.needs_clear(Some(&next)) {
                continue;
            }
            self.show_connection(ConnectionState::Connected);
            if wire.ack.as_ref() == Some(&next) || wire.next_update.is_some_and(|at| now < at) {
                let ticket = wire.next_update.filter(|at| now < *at);
                let result = tokio::select! { biased;
                    _ = wake.wait(earliest([ticket, Some(expires), wire.ack_expires, close_by])) => continue,
                    frame = connected.idle() => frame,
                    url = icon_lookup.finish(), if wire.ack.as_ref() == Some(&next) => {
                        if let Some(work) = cache.as_mut().and_then(|loaded| loaded.work.as_mut()) {
                            work.icon = url;
                        }
                        continue;
                    }
                };
                let result = match result {
                    Ok(frame) => tokio::select! { biased;
                        _ = self.until_invalid(&mut wake, &cache, None, wire.stamp, wire.ack_expires) => None,
                        result = connected.handle_idle(frame, Instant::now() + IO_TIMEOUT) => Some(result),
                    },
                    Err(error) => Some(Err(error)),
                };
                if !matches!(result, Some(Ok(()))) {
                    connection = None;
                    wire.disconnected(
                        result
                            .and_then(Result::err)
                            .unwrap_or(discord_ipc::Error::Disconnected),
                        Instant::now(),
                    );
                    if result.is_none() {
                        wire.reconnect_at = None;
                    }
                }
                continue;
            }

            let activity = next.activity();
            // Last synchronous authorization. No DB work or IPC runs under
            // the registry lock. An admitted request is still cancellable.
            let prior_stamp = wire.stamp;
            let prior_expiry = wire.ack_expires;
            if prior_expiry.is_some_and(|end| Instant::now() >= end) {
                continue;
            }
            let Some(authorized) = self.evaluate_checked(&cache, prior_stamp).desired else {
                continue;
            };
            if authorized.payload != next {
                continue;
            }
            wire.dirty = true;
            wire.stamp = Some(authorized.stamp);
            let deadline = earliest([
                Some(authorized.expires),
                Some(Instant::now() + IO_TIMEOUT),
                prior_expiry,
            ])
            .unwrap();
            let result = tokio::select! { biased;
                _ = self.until_invalid(&mut wake, &cache, Some(&authorized), prior_stamp, prior_expiry) => None,
                result = connected.activity(Some(&activity), deadline) => Some(result),
            };
            match result {
                Some(Ok(())) => {
                    icon_lookup.start(&self, authorized.stamp, &next);
                    wire.ack = Some(next);
                    wire.ack_expires = Some(authorized.expires);
                    wire.next_update = Some(Instant::now() + UPDATE_INTERVAL);
                    wire.failures = 0;
                    wire.reconnect_at = None;
                }
                Some(Err(error)) => {
                    connection = None;
                    // If Discord refused an external image, clear and retry
                    // the previously accepted common artwork once.
                    let error = if matches!(error, discord_ipc::Error::Rejected | discord_ipc::Error::Permanent)
                        && matches!(next, Payload::Named { icon: Some(_), .. })
                    {
                        if let Some(work) = cache.as_mut().and_then(|loaded| loaded.work.as_mut()) {
                            work.icon = None;
                        }
                        discord_ipc::Error::Rejected
                    } else {
                        error
                    };
                    wire.disconnected(error, Instant::now());
                }
                None => {
                    connection = None;
                    wire.disconnected(discord_ipc::Error::Disconnected, Instant::now());
                    wire.reconnect_at = None;
                }
            }
        }
        drop(connection);
        self.state().wire_stopped = true;
        self.changes.send_replace(());
    }

    async fn until_ineligible(&self, wake: &mut WorkerWake, cache: &Option<LoadedWork>) {
        self.until_invalid(wake, cache, None, None, None).await;
    }

    async fn until_invalid(
        &self,
        wake: &mut WorkerWake,
        cache: &Option<LoadedWork>,
        sent: Option<&Desired>,
        previous: Option<PrivacyStamp>,
        expires: Option<Instant>,
    ) {
        while let Some(current) = self.evaluate_checked(cache, previous).desired {
            if sent
                .is_some_and(|sent| current.payload != sent.payload || current.stamp != sent.stamp)
                || expires.is_some_and(|end| Instant::now() >= end)
            {
                break;
            }
            wake.wait(earliest([Some(current.expires), expires])).await;
        }
    }

    async fn until_load_invalid(
        &self,
        wake: &mut WorkerWake,
        cache: &Option<LoadedWork>,
        key: CacheKey,
        stamp: Option<PrivacyStamp>,
    ) {
        while self
            .evaluate(cache)
            .load
            .is_some_and(|(latest, _)| latest == key)
            && stamp.is_none_or(|stamp| self.privacy_valid(stamp))
        {
            wake.change().await;
        }
    }

    async fn until_exit_deadline(&self, changes: &mut watch::Receiver<()>) {
        loop {
            let deadline = self.state().exit_deadline;
            if let Some(deadline) = deadline {
                time::sleep_until(deadline).await;
                return;
            }
            if changes.changed().await.is_err() {
                return;
            }
        }
    }
}

fn earliest<const N: usize>(times: [Option<Instant>; N]) -> Option<Instant> {
    times.into_iter().flatten().min()
}

struct WorkerWake {
    settings: watch::Receiver<()>,
    tracking: watch::Receiver<()>,
}

#[cfg(test)]
mod tests;

impl WorkerWake {
    fn seen(&mut self) {
        self.settings.borrow_and_update();
        self.tracking.borrow_and_update();
    }

    async fn change(&mut self) {
        tokio::select! { _ = self.settings.changed() => {}, _ = self.tracking.changed() => {} }
    }

    async fn wait(&mut self, deadline: Option<Instant>) {
        if let Some(deadline) = deadline {
            let _ = time::timeout_at(deadline, self.change()).await;
        } else {
            self.change().await;
        }
    }
}

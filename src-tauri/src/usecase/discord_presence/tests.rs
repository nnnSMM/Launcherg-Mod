use super::*;
use crate::{
    domain::{collection::NewCollectionElement, repository::collection::CollectionRepository, Id},
    infrastructure::repositoryimpl::driver::{migration_runner, Db},
    usecase::{
        pause_manager::{PresenceClock, ProcessKey},
        screenshot_watcher::ScreenshotWatcher,
    },
};
use refinery::config::{Config, ConfigDbType};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, DuplexStream},
    sync::mpsc,
};

fn game(tracker: &PauseManager, id: i32, origin: PresenceOrigin) -> (TrackingOwner, ProcessKey) {
    let (owner, guard) = tracker.begin_tracking(id).unwrap();
    drop(guard);
    let process = ProcessKey {
        pid: id as u32,
        created_at: 1,
    };
    assert!(tracker.claim_process(owner, process));
    tracker.set_presence_origin(owner, origin);
    (owner, process)
}

fn observe(
    tracker: &PauseManager,
    owner: TrackingOwner,
    process: ProcessKey,
    observed_at: Instant,
) {
    tracker.observe_presence(
        owner,
        Some(process),
        Some(PresenceClock {
            observed_at,
            elapsed: Duration::from_secs(17),
            running: true,
            start: 123,
        }),
    );
}

#[test]
fn default_discord_application_and_anonymous_artwork() {
    if CUSTOM_ID.is_none() && option_env!("LAUNCHERG_DISCORD_COMMON_ASSET").is_none() {
        assert_eq!(APPLICATION_ID, Some("1583657756009701488"));
        assert_eq!(Payload::Anonymous.activity()["assets"], json!({"large_image": "launcherg"}));
    }
}

#[test]
fn auto_shares_valid_titles_for_all_origins_and_respects_privacy_overrides() {
    use PresenceOrigin::*;
    use TrackingPhase::*;
    let tracker = PauseManager::new();
    let (owner, _) = game(&tracker, 1, Ordinary);
    let now = Instant::now();
    for origin in [Ordinary, Store, Unresolved] {
        for phase in [Launching, Discovering, LaunchUncertain, Tracking, Finishing] {
            for clock in [None, Some(now), Some(now - FRESHNESS)] {
                for mode in [Mode::Auto, Mode::Anonymous, Mode::Off] {
                    for blocked in [false, true] {
                        for title in ["作品 A", "作品 B", "X", "\n", "C:\\Secret"] {
                            let selected = PresenceSelection {
                                owner,
                                origin,
                                phase,
                                blocked,
                                registration: 0,
                                clock: clock.map(|observed_at| PresenceClock {
                                    observed_at,
                                    elapsed: Duration::from_secs(17),
                                    running: true,
                                    start: 123,
                                }),
                            };
                            let work = WorkSettings {
                                cover: Some("https://www.suruga-ya.jp/database/pics/game/123.jpg".into()),
                                title: title.to_owned(),
                                mode,
                            };
                            let actual = payload(selected, &work, now);
                            let named = mode == Mode::Auto && matches!(title, "作品 A" | "作品 B");
                            let visible = phase == Tracking
                                && clock == Some(now)
                                && !blocked
                                && mode != Mode::Off
                                && (mode != Mode::Auto || named || origin == Ordinary);
                            if !visible {
                                assert_eq!(actual, None);
                            } else if named {
                                let activity = actual.as_ref().unwrap().activity();
                                assert_eq!(
                                    activity["assets"],
                                    json!({"large_image": "https://www.suruga-ya.jp/database/pics/game/123.jpg"})
                                );
                                assert_eq!(activity["timestamps"]["start"], 123);
                                assert_eq!(
                                    actual,
                                    Some(Payload::Named {
                                        owner,
                                        title: title.to_owned(),
                                        cover: work.cover.clone(),
                                        time: PlayTime::Running(123)
                                    })
                                );
                            } else {
                                assert_eq!(actual, Some(Payload::Anonymous));
                                let activity = actual.unwrap().activity();
                                assert!(activity
                                    .as_object()
                                    .unwrap()
                                    .keys()
                                    .all(
                                        |key| ["type", "details", "assets"].contains(&key.as_str())
                                    ));
                                assert_eq!(activity["details"], "ゲームをプレイ中");
                                assert!(!activity.to_string().contains("suruga-ya.jp"));
                            }
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn product_selection_uses_reservation_and_raw_focus_and_excludes_finishing() {
    let tracker = PauseManager::new();
    let (a, pa) = game(&tracker, 1, PresenceOrigin::Ordinary);
    let selected =
        || tracker.with_presence_context(None, |selection, _| selection.map(|value| value.owner));
    let focus = |key| tracker.update_control_target(&tracker.transition(), key, None);
    focus(Some(pa));
    let (b, pb) = game(&tracker, 2, PresenceOrigin::Store);
    let (c, guard) = tracker.begin_tracking(3).unwrap();
    drop(guard);
    focus(Some(pa));
    assert_eq!(selected(), Some(c));
    observe(&tracker, b, pb, Instant::now());
    assert_eq!(selected(), Some(c));
    focus(None);
    assert_eq!(selected(), Some(c));
    focus(Some(pb));
    assert_eq!(selected(), Some(b));
    assert!(!tracker.set_process_if_owner(a, pb));
    tracker.set_phase(b, TrackingPhase::Finishing);
    assert_eq!(selected(), Some(c));
    tracker.finish_tracking_if_owner(c);
    assert_eq!(selected(), Some(a));
    tracker.finish_tracking_if_owner(a);
    assert_eq!(selected(), None);
}

#[test]
fn scoped_save_latches_only_release_latest_success() {
    let mut value = Settings {
        enabled: true,
        ..Default::default()
    };
    let a = value.global.begin();
    let b = value.global.begin();
    let work = value.works.entry(99).or_default();
    let c = work.begin();
    value.global.settle(a, true);
    assert!(!value.permits());
    value.global.settle(b, true);
    assert!(value.permits());
    assert!(!value.all_settled());
    let work = value.works.get_mut(&99).unwrap();
    work.settle(c, false);
    let retry = work.begin();
    assert_ne!(retry, c);
    work.settle(c, true);
    assert_eq!(work.save, Save::Pending(retry));
    work.settle(retry, true);
    assert!(value.all_settled());
}

#[test]
fn clear_budget_is_bounded_by_attempts_and_monotonic_deadline() {
    let at = Instant::now();
    let mut budget = ClearBudget::default();
    for n in 0..3 {
        assert_eq!(
            budget.deadline(at + Duration::from_secs(n)),
            Some(at + CLEAR_WINDOW)
        );
        budget.attempts += 1;
    }
    assert_eq!(budget.deadline(at + Duration::from_secs(3)), None);
    budget.attempts = 1;
    assert_eq!(budget.deadline(at + CLEAR_WINDOW), None);
}

pub(super) struct TempDir(std::path::PathBuf);

impl TempDir {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("launcherg-discord-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &std::path::Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(super) async fn fixture() -> (TempDir, Arc<DiscordPresence>) {
    let root = TempDir::new();
    let path = root.path().join("test.db");
    std::fs::File::create(&path).unwrap();
    let mut config = Config::new(ConfigDbType::Sqlite).set_db_path(path.to_str().unwrap());
    migration_runner().run(&mut config).unwrap();
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(path)
                .foreign_keys(true),
        )
        .await
        .unwrap();
    let repositories = Arc::new(Repositories::new(Db(Arc::new(pool))));
    let repository = repositories.collection_repository().clone();
    repository
        .upsert_collection_element(&NewCollectionElement::new(
            Id::new(1),
            "作品 A".into(),
            Some("a.exe".into()),
            None,
            None,
        ))
        .await
        .unwrap();
    let tracker = PauseManager::new();
    let collection = CollectionUseCase::new(
        root.path().to_string_lossy().into_owned(),
        repositories.clone(),
        Arc::new(tracker.clone()),
        Arc::new(ScreenshotWatcher::new(repositories)),
    );
    collection.initialize_persistence_recovery().await;
    (
        root,
        Arc::new(DiscordPresence {
            app: None,
            repository,
            collection,
            tracker,
            application_id: Some("1"),
            run_id: "test-run".into(),
            settings: Mutex::new(Settings::default()),
            admission: tokio::sync::Mutex::new(()),
            changes: watch::channel(()).0,
        }),
    )
}

async fn read_request(pipe: &mut DuplexStream, opcode: u32) -> Value {
    time::timeout(Duration::from_secs(4), async {
        assert_eq!(pipe.read_u32_le().await.unwrap(), opcode);
        let len = pipe.read_u32_le().await.unwrap();
        let mut body = vec![0; len as usize];
        pipe.read_exact(&mut body).await.unwrap();
        serde_json::from_slice(&body).unwrap()
    })
    .await
    .unwrap()
}

async fn reply(pipe: &mut DuplexStream, value: Value) {
    let value = value.to_string();
    pipe.write_u32_le(1).await.unwrap();
    pipe.write_u32_le(value.len() as u32).await.unwrap();
    pipe.write_all(value.as_bytes()).await.unwrap();
}

async fn acknowledge(pipe: &mut DuplexStream, request: &Value) {
    reply(
        pipe,
        json!({"cmd":"SET_ACTIVITY", "nonce": request["nonce"], "evt":null}),
    )
    .await;
}

async fn wait_for_idle_after_ack(pipe: &mut DuplexStream) {
    pipe.write_u32_le(3).await.unwrap();
    pipe.write_u32_le(0).await.unwrap();
    time::timeout(Duration::from_secs(1), async {
        assert_eq!(pipe.read_u32_le().await.unwrap(), 4);
        assert_eq!(pipe.read_u32_le().await.unwrap(), 0);
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn worker_stays_off_then_clears_exactly_once_when_the_cached_observation_expires() {
    let (_root, service) = fixture().await;
    let (pipes, mut server) = mpsc::unbounded_channel();
    let worker = tokio::spawn(service.clone().run(move || {
        let (client, peer) = tokio::io::duplex(4096);
        pipes.send(peer).unwrap();
        Ok(discord_ipc::Connection::new(client))
    }));
    let (owner, process) = game(&service.tracker, 1, PresenceOrigin::Ordinary);
    observe(&service.tracker, owner, process, Instant::now());
    assert!(time::timeout(Duration::from_millis(80), server.recv())
        .await
        .is_err());
    assert_eq!(
        service.repository.discord_run_settings().await.unwrap(),
        (false, None)
    );
    service.set_enabled(true, 0, false).await.unwrap();
    let observed_at = Instant::now();
    observe(&service.tracker, owner, process, observed_at);
    let mut pipe = time::timeout(Duration::from_secs(3), server.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        read_request(&mut pipe, 0).await,
        json!({"v": 1, "client_id": "1"})
    );
    assert_eq!(
        service.repository.discord_run_settings().await.unwrap(),
        (true, Some("test-run".into()))
    );
    reply(&mut pipe, json!({"cmd":"DISPATCH", "evt":"READY"})).await;
    let set = read_request(&mut pipe, 1).await;
    assert_eq!(set["args"]["pid"], std::process::id());
    assert_eq!(set["args"]["activity"]["details"], "作品 A");
    acknowledge(&mut pipe, &set).await;

    time::sleep(Duration::from_millis(100)).await;
    observe(&service.tracker, owner, process, observed_at);
    let clear = read_request(&mut pipe, 1).await;
    assert!(Instant::now() >= observed_at + FRESHNESS);
    assert!(clear["args"]["activity"].is_null());
    acknowledge(&mut pipe, &clear).await;
    assert_eq!(
        time::timeout(Duration::from_secs(1), pipe.read_u8())
            .await
            .unwrap()
            .unwrap_err()
            .kind(),
        std::io::ErrorKind::UnexpectedEof
    );

    service.set_enabled(false, 0, false).await.unwrap();
    assert_eq!(
        service.repository.discord_run_settings().await.unwrap(),
        (false, None)
    );
    service.begin_shutdown();
    service.finish_shutdown().await;
    worker.await.unwrap();
}

#[tokio::test]
async fn coalesced_privacy_change_clears_the_old_ack_before_republishing_identical_payload() {
    let (_root, service) = fixture().await;
    service.set_enabled(true, 0, false).await.unwrap();
    let (owner, process) = game(&service.tracker, 1, PresenceOrigin::Ordinary);
    observe(&service.tracker, owner, process, Instant::now());
    let (pipes, mut server) = mpsc::unbounded_channel();
    let worker = tokio::spawn(service.clone().run(move || {
        let (client, peer) = tokio::io::duplex(4096);
        pipes.send(peer).unwrap();
        Ok(discord_ipc::Connection::new(client))
    }));
    let mut pipe = time::timeout(Duration::from_secs(3), server.recv())
        .await
        .unwrap()
        .unwrap();
    read_request(&mut pipe, 0).await;
    reply(&mut pipe, json!({"cmd":"DISPATCH", "evt":"READY"})).await;
    let first = read_request(&mut pipe, 1).await;
    acknowledge(&mut pipe, &first).await;
    wait_for_idle_after_ack(&mut pipe).await;

    // The worker can see only the final enabled state when these two changes
    // are coalesced. The authorization revision still changes.
    {
        let mut settings = service.state();
        let off = settings.global.begin();
        settings.enabled = false;
        settings.global.settle(off, true);
        let on = settings.global.begin();
        settings.enabled = true;
        settings.global.settle(on, true);
        settings.retry += 1;
    }
    service.changed();
    let clear = read_request(&mut pipe, 1).await;
    assert!(clear["args"]["activity"].is_null());
    acknowledge(&mut pipe, &clear).await;
    observe(&service.tracker, owner, process, Instant::now());
    let second = read_request(&mut pipe, 1).await;
    assert_eq!(first["args"]["activity"], second["args"]["activity"]);
    acknowledge(&mut pipe, &second).await;
    wait_for_idle_after_ack(&mut pipe).await;
    service.begin_shutdown();
    let clear = read_request(&mut pipe, 1).await;
    acknowledge(&mut pipe, &clear).await;
    service.finish_shutdown().await;
    worker.await.unwrap();
}

#[tokio::test]
async fn authorization_of_b_checks_a_privacy_revision_under_the_same_boundary() {
    let (_root, service) = fixture().await;
    service.set_enabled(true, 0, false).await.unwrap();
    let (a, process) = game(&service.tracker, 1, PresenceOrigin::Ordinary);
    observe(&service.tracker, a, process, Instant::now());
    let a_key = service.evaluate(&None).load.unwrap().0;
    let settings = || WorkSettings {
        cover: None,
        title: "test game".into(),
        mode: Mode::Auto,
    };
    let a_cache = Some(LoadedWork {
        key: a_key,
        work: Some(settings()),
    });
    let a_stamp = service.evaluate(&a_cache).desired.unwrap().stamp;

    let (b, process) = game(&service.tracker, 2, PresenceOrigin::Ordinary);
    observe(&service.tracker, b, process, Instant::now());
    let b_key = service.evaluate(&None).load.unwrap().0;
    let b_cache = Some(LoadedWork {
        key: b_key,
        work: Some(settings()),
    });
    assert!(service
        .evaluate_checked(&b_cache, Some(a_stamp))
        .desired
        .is_some());
    service.state().works.entry(1).or_default().begin();
    assert!(service.evaluate(&b_cache).desired.is_some());
    assert!(service
        .evaluate_checked(&b_cache, Some(a_stamp))
        .desired
        .is_none());
}

#[tokio::test]
async fn stale_tokens_failed_writes_and_stale_guard_require_explicit_recovery() {
    let (_root, service) = fixture().await;
    service
        .repository
        .save_discord_enabled(true, Some("old-run"))
        .await
        .unwrap();
    service
        .repository
        .remove_discord_guard("wrong-run")
        .await
        .unwrap();
    *service.state() = DiscordPresence::load_settings(&service.repository, &service.run_id).await;
    assert!(!service.state().permits());
    assert!(service.set_enabled(true, 0, false).await.is_err());
    service.set_enabled(true, 0, true).await.unwrap();
    assert!(service.state().permits());

    let token = service.work_view(1).await.unwrap().token;
    drop(service.tracker.changing_presence_registration(&[1]));
    drop(service.tracker.changing_presence_registration(&[1]));
    assert!(service.set_work(token, Mode::Off).await.is_err());
    let token = service.work_view(1).await.unwrap().token;
    sqlx::query("CREATE TRIGGER reject_discord BEFORE INSERT ON discord_presence_game_settings BEGIN SELECT RAISE(ABORT, 'test'); END")
        .execute(&*service.repository.pool.0).await.unwrap();
    assert!(service.set_work(token, Mode::Off).await.is_err());
    assert_eq!(
        service.work_view(1).await.unwrap().failed_mode,
        Some(Mode::Off)
    );
    service.set_enabled(false, 0, false).await.unwrap();
    assert_eq!(
        service.repository.discord_run_settings().await.unwrap(),
        (false, Some("test-run".into()))
    );
    sqlx::query("DROP TRIGGER reject_discord")
        .execute(&*service.repository.pool.0)
        .await
        .unwrap();
    let view = service.work_view(1).await.unwrap();
    service.set_work(view.token, Mode::Off).await.unwrap();
    assert_eq!(
        service.repository.discord_run_settings().await.unwrap(),
        (false, None)
    );
}

#[tokio::test]
async fn sqlite_registration_replacement_and_rollback_preserve_privacy() {
    let (_root, service) = fixture().await;
    let repo = &service.repository;
    let one = Id::new(1);
    let two = Id::new(2);
    let original = repo
        .get_collection_element_registration(&one)
        .await
        .unwrap()
        .unwrap();
    let mut renamed = original.clone();
    renamed.gamename = "作品 B".into();
    repo.save_discord_game(1, Some("share"), Some("作品 A"))
        .await
        .unwrap();
    repo.upsert_collection_element(&renamed).await.unwrap();
    assert_eq!(
        repo.discord_game_settings(1).await.unwrap().unwrap().1,
        None
    );
    repo.restore_collection_element_registration(&original, Some("作品 A"))
        .await
        .unwrap();
    assert_eq!(
        repo.discord_game_settings(1)
            .await
            .unwrap()
            .unwrap()
            .2
            .as_deref(),
        Some("作品 A")
    );
    repo.upsert_collection_element(&renamed).await.unwrap();
    repo.upsert_collection_element(&original).await.unwrap();
    assert_eq!(
        repo.discord_game_settings(1).await.unwrap().unwrap().1,
        None
    );

    let previous = serde_json::to_string(
        &repo
            .get_replacement_previous_state(&one)
            .await
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    repo.save_discord_game(1, Some("share"), Some("作品 A"))
        .await
        .unwrap();
    async fn pending(repo: &Repository, name: &str, target: i32, previous: &str) {
        sqlx::query("INSERT INTO collection_element_replacement_operations
            (operation_id, current_id, target_id, previous_registration_json, backup_entries_json, state)
            VALUES (?, 1, ?, ?, '[]', 'pending')")
            .bind(name).bind(target).bind(previous).execute(&*repo.pool.0).await.unwrap();
    }
    pending(repo, "rollback", 1, &previous).await;
    repo.upsert_collection_element(&renamed).await.unwrap();
    assert!(repo.discord_game_settings(1).await.unwrap().is_none());
    repo.upsert_collection_element(&original).await.unwrap();
    repo.remove_replacement_operation("rollback").await.unwrap();
    assert_eq!(
        repo.discord_game_settings(1)
            .await
            .unwrap()
            .unwrap()
            .2
            .as_deref(),
        Some("作品 A")
    );

    pending(repo, "identical", 1, &previous).await;
    assert!(repo
        .finalize_replacement_operation("identical", &one, &one, None)
        .await
        .unwrap());
    assert_eq!(
        repo.discord_game_settings(1)
            .await
            .unwrap()
            .unwrap()
            .1
            .as_deref(),
        Some("share")
    );
    pending(repo, "changed", 1, &previous).await;
    repo.upsert_collection_element(&renamed).await.unwrap();
    assert!(repo
        .finalize_replacement_operation("changed", &one, &one, None)
        .await
        .unwrap());
    assert_eq!(
        repo.discord_game_settings(1).await.unwrap().unwrap().1,
        None
    );

    repo.upsert_collection_element(&NewCollectionElement::new(
        two.clone(),
        "次の作品".into(),
        Some("b.exe".into()),
        None,
        None,
    ))
    .await
    .unwrap();
    repo.save_discord_game(1, Some("off"), None).await.unwrap();
    repo.save_discord_game(2, Some("anonymous"), None)
        .await
        .unwrap();
    pending(repo, "different", 2, "null").await;
    assert!(repo
        .finalize_replacement_operation("different", &one, &two, None)
        .await
        .unwrap());
    assert_eq!(
        repo.discord_game_settings(2)
            .await
            .unwrap()
            .unwrap()
            .1
            .as_deref(),
        Some("off")
    );
    let source_settings: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM discord_presence_game_settings WHERE collection_element_id = 1",
    )
    .fetch_one(&*repo.pool.0)
    .await
    .unwrap();
    assert_eq!(source_settings, 0);
}

#[tokio::test]
async fn crashed_child_during_sqlite_write_keeps_the_guard_and_suppression() {
    let (root, service) = fixture().await;
    service
        .repository
        .save_discord_enabled(true, Some("previous"))
        .await
        .unwrap();
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--ignored",
            "--exact",
            "usecase::discord_presence::tests::discord_guard_crash_child",
        ])
        .env(
            "LAUNCHERG_TEST_DISCORD_CRASH_DB",
            root.path().join("test.db"),
        )
        .output()
        .unwrap();
    assert_eq!(
        child.status.code(),
        Some(42),
        "{}",
        String::from_utf8_lossy(&child.stdout)
    );
    let state = DiscordPresence::load_settings(&service.repository, "next-run").await;
    assert!(state.recovery);
    assert!(!state.permits());
    assert_eq!(
        service.repository.discord_run_settings().await.unwrap(),
        (true, Some("previous".into()))
    );
}

#[tokio::test]
#[ignore = "run as a subprocess by crashed_child_during_sqlite_write_keeps_the_guard_and_suppression"]
async fn discord_guard_crash_child() {
    let Some(db) = std::env::var_os("LAUNCHERG_TEST_DISCORD_CRASH_DB") else {
        return;
    };
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(SqliteConnectOptions::new().filename(db))
        .await
        .unwrap();
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("UPDATE app_settings SET value = 'false' WHERE key = 'discord_presence_enabled'")
        .execute(&mut tx)
        .await
        .unwrap();
    std::process::exit(42);
}

#[tokio::test]
async fn privacy_grant_expires_when_game_or_registration_changes() {
    let (_root, service) = fixture().await;
    service.set_enabled(true, 0, false).await.unwrap();
    let (owner, process) = game(&service.tracker, 1, PresenceOrigin::Ordinary);
    observe(&service.tracker, owner, process, Instant::now());
    let key = service.evaluate(&None).load.unwrap().0;
    let cache = Some(LoadedWork { key, work: Some(service.read_work(1).await.unwrap()) });
    let stamp = service.evaluate(&cache).desired.unwrap().stamp;
    assert!(service.privacy_valid(stamp));
    let change = service.tracker.changing_presence_registration(&[1]);
    assert!(!service.privacy_valid(stamp));
    drop(change);
    assert!(!service.privacy_valid(stamp));
}

#[tokio::test]
async fn global_consent_covers_new_games_without_a_per_game_dialog() {
    let (_root, service) = fixture().await;
    let repo = &service.repository;
    sqlx::query(
        "INSERT INTO app_settings (key, value) VALUES ('discord_presence_enabled', 'true')",
    )
    .execute(&*repo.pool.0)
    .await
    .unwrap();
    assert!(!repo.discord_run_settings().await.unwrap().0);
    assert!(!service.work_view(1).await.unwrap().enabled);
    service.set_enabled(true, 0, false).await.unwrap();
    assert!(repo.discord_run_settings().await.unwrap().0);
    assert!(service.work_view(1).await.unwrap().enabled);
    repo.upsert_collection_element(&NewCollectionElement::new(
        Id::new(2),
        "新しい作品".into(),
        Some("b.exe".into()),
        None,
        None,
    ))
    .await
    .unwrap();
    let (owner, process) = game(&service.tracker, 2, PresenceOrigin::Store);
    for mode in [Mode::Auto, Mode::Anonymous, Mode::Off, Mode::Auto] {
        let view = service.work_view(2).await.unwrap();
        if view.mode != mode {
            service.set_work(view.token, mode).await.unwrap();
        }
        observe(&service.tracker, owner, process, Instant::now());
        let key = service.evaluate(&None).load.unwrap().0;
        let cache = Some(LoadedWork {
            key,
            work: Some(service.read_work(2).await.unwrap()),
        });
        let desired = service.evaluate(&cache).desired.map(|d| d.payload);
        match mode {
            Mode::Auto => assert!(
                matches!(desired, Some(Payload::Named { title, .. }) if title == "新しい作品")
            ),
            Mode::Anonymous => assert_eq!(desired, Some(Payload::Anonymous)),
            Mode::Off => assert_eq!(desired, None),
        }
    }
}

#[test]
fn only_known_catalog_image_formats_can_reach_discord() {
    for url in [
        "https://pics.dmm.co.jp/digital/pcgame/abc_1/abc_1pl.jpg",
        "https://pics.dmm.co.jp/mono/game/abc/abcpl.jpg",
        "https://doujin-assets.dmm.co.jp/digital/game/game_1/game_1pr.jpg",
        "https://img.dlsite.jp/modpub/images2/work/professional/VJ001000/VJ000001_img_main.jpg",
        "https://img.dlsite.jp/modpub/images2/work/doujin/RJ001000/RJ000001_img_main.jpg",
        "https://www.suruga-ya.jp/database/pics/game/123.jpg",
    ] {
        assert!(catalog_cover_url(url), "{url}");
    }
    for url in [
        "",
        "file:///C:/cover.jpg",
        "http://www.suruga-ya.jp/database/pics/game/123.jpg",
        "https://www.suruga-ya.jp.example/database/pics/game/123.jpg",
        "https://www.suruga-ya.jp/database/pics/game/123.jpg?token=private",
        "https://www.suruga-ya.jp/database/pics/game/../private.jpg",
        "https://pics.dmm.co.jp/mono/game/abc/otherpl.jpg",
        "https://pics.dmm.co.jp/digital/pcgame/abc/abcpl%2f.jpg",
        "https://img.dlsite.jp/modpub/images2/work/doujin/RJ001000/a#b_img_main.jpg",
    ] {
        assert!(!catalog_cover_url(url), "{url}");
    }
}

#[tokio::test]
async fn first_activity_uses_the_matching_catalog_url_and_falls_back_on_rejection() {
    const COVER: &str = "https://www.suruga-ya.jp/database/pics/game/123.jpg";
    let (_root, service) = fixture().await;
    assert!(service.read_work(1).await.unwrap().cover.is_none());
    let db = &*service.repository.pool.0;
    sqlx::query("INSERT INTO all_game_caches (id, gamename, thumbnail_url) VALUES (2, 'Other', ?), (1, 'Game', 'https://example.org/a.jpg')")
        .bind(COVER).execute(db).await.unwrap();
    assert!(service.read_work(1).await.unwrap().cover.is_none());
    sqlx::query("UPDATE all_game_caches SET thumbnail_url = ? WHERE id = 1")
        .bind(COVER)
        .execute(db)
        .await
        .unwrap();
    service.set_enabled(true, 0, false).await.unwrap();
    let (owner, process) = game(&service.tracker, 1, PresenceOrigin::Ordinary);
    observe(&service.tracker, owner, process, Instant::now());
    let (pipes, mut server) = mpsc::unbounded_channel();
    let worker = tokio::spawn(service.clone().run(move || {
        let (client, peer) = tokio::io::duplex(4096);
        pipes.send(peer).unwrap();
        Ok(discord_ipc::Connection::new(client))
    }));
    let mut pipe = time::timeout(Duration::from_secs(3), server.recv())
        .await
        .unwrap()
        .unwrap();
    read_request(&mut pipe, 0).await;
    reply(&mut pipe, json!({"cmd":"DISPATCH", "evt":"READY"})).await;
    let first = read_request(&mut pipe, 1).await;
    assert_eq!(first["args"]["activity"]["details"], "作品 A");
    assert_eq!(first["args"]["activity"]["assets"]["large_image"], COVER);
    reply(
        &mut pipe,
        json!({"cmd":"SET_ACTIVITY","nonce":first["nonce"],"evt":"ERROR","data":{"code":1000}}),
    )
    .await;

    let mut pipe = time::timeout(Duration::from_secs(3), server.recv())
        .await
        .unwrap()
        .unwrap();
    observe(&service.tracker, owner, process, Instant::now());
    read_request(&mut pipe, 0).await;
    reply(&mut pipe, json!({"cmd":"DISPATCH", "evt":"READY"})).await;
    let clear = read_request(&mut pipe, 1).await;
    assert!(clear["args"]["activity"].is_null());
    acknowledge(&mut pipe, &clear).await;
    let fallback = read_request(&mut pipe, 1).await;
    assert_eq!(fallback["args"]["activity"]["details"], "作品 A");
    assert_eq!(
        fallback["args"]["activity"]["assets"],
        Payload::Anonymous.activity()["assets"]
    );
    acknowledge(&mut pipe, &fallback).await;
    wait_for_idle_after_ack(&mut pipe).await;
    service.begin_shutdown();
    let clear = read_request(&mut pipe, 1).await;
    acknowledge(&mut pipe, &clear).await;
    service.finish_shutdown().await;
    worker.await.unwrap();
}

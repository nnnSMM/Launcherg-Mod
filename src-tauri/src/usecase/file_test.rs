#[cfg(test)]
mod tests {
    use crate::domain::all_game_cache::AllGameCacheOne;
    use crate::domain::file::acquire_file_discovery_slot;
    use crate::usecase::file::{
        settle_bounded_in_order, settle_file_path_tasks, spawn_bounded_settlement, FileUseCase,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Condvar, Mutex};
    use std::time::Duration;

    // FileUseCase は R: ExplorersExt を要求するため、テスト用のダミー実装を用意する
    use crate::domain::explorer::file::FileExplorer;
    use crate::infrastructure::explorerimpl::explorer::ExplorersExt;

    use async_trait::async_trait;

    struct DummyFileExplorer;
    #[async_trait]
    impl FileExplorer for DummyFileExplorer {
        fn get_save_image_path(
            &self,
            _handle: &Arc<tauri::AppHandle>,
            _id: i32,
        ) -> anyhow::Result<String> {
            unimplemented!()
        }
        fn save_base64_image(&self, _path: &str, _base64_image: String) -> anyhow::Result<()> {
            unimplemented!()
        }
        fn get_save_screenshot_path_by_name(
            &self,
            _handle: &Arc<tauri::AppHandle>,
            _name: &str,
        ) -> anyhow::Result<String> {
            unimplemented!()
        }
        fn get_md_path(&self, _handle: &Arc<tauri::AppHandle>, _id: i32) -> anyhow::Result<String> {
            unimplemented!()
        }
        fn delete_file(&self, _path: &str) -> anyhow::Result<()> {
            unimplemented!()
        }
    }

    struct DummyExplorers;
    impl ExplorersExt for DummyExplorers {
        type FileExplorer = DummyFileExplorer;
        fn file_explorer(&self) -> &Self::FileExplorer {
            unimplemented!()
        }
    }

    #[test]
    fn test_dummy() {
        // コンパイルが通ることの確認用
        let _ = FileUseCase::new(Arc::new(DummyExplorers));
    }

    #[tokio::test]
    async fn folder_scan_discovers_internet_shortcuts_and_prefers_a_local_launch_file() {
        let folder =
            std::env::temp_dir().join(format!("launcherg-url-scan-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&folder).unwrap();
        let shortcut = folder.join("Starlight.URL");
        let local_file = folder.join("Starlight.exe");
        let other = folder.join("Starlight.url.txt");
        std::fs::write(&shortcut, "[InternetShortcut]\nURL=https://example.com\n").unwrap();
        std::fs::write(&local_file, "").unwrap();
        std::fs::write(&other, "").unwrap();

        let usecase = FileUseCase::new(Arc::new(DummyExplorers));
        let folder_path = folder.to_str().unwrap();
        let files = usecase
            .concurrency_get_file_paths(vec![folder_path.to_owned()])
            .await;
        for file in [&shortcut, &local_file, &other] {
            std::fs::remove_file(file).unwrap();
        }
        std::fs::remove_dir(folder).unwrap();

        let files: std::collections::HashSet<_> = files.unwrap().into_iter().collect();
        let shortcut = shortcut.to_str().unwrap();
        let local_file = local_file.to_str().unwrap();
        assert_eq!(files, [shortcut.to_owned(), local_file.to_owned()].into());

        let game = AllGameCacheOne::new(1, "starlight".into());
        for (first, second) in [(shortcut, local_file), (local_file, shortcut)] {
            let result = usecase.get_map_of_one_filepath_per_game(vec![
                (game.clone(), first.to_owned()),
                (game.clone(), second.to_owned()),
            ]);
            assert_eq!(result.get(&1).map(String::as_str), Some(local_file));
        }
    }

    #[tokio::test]
    async fn broken_shortcuts_do_not_cancel_other_registrations_or_lose_their_paths() {
        let folder = std::env::temp_dir().join(format!("launcherg-scan-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&folder).unwrap();
        let files =
            ["alpha.exe", "beta.URL", "broken.lnk", "broken.url"].map(|name| folder.join(name));
        for file in &files {
            std::fs::write(file, b"invalid").unwrap();
        }
        std::fs::write(&files[1], "[InternetShortcut]\nURL=https://example.com").unwrap();
        let paths = files
            .each_ref()
            .map(|path| path.to_string_lossy().into_owned());
        let usecase = FileUseCase::new(Arc::new(DummyExplorers));
        let result = usecase
            .filter_files_to_collection_elements(
                paths.to_vec(),
                vec![
                    AllGameCacheOne::new(1, "alpha".into()),
                    AllGameCacheOne::new(2, "beta".into()),
                    AllGameCacheOne::new(3, "broken".into()),
                ],
                Arc::new(|_| Ok(())),
                Arc::new(Mutex::new(|| Ok(()))),
                |_| async { Ok(((), Default::default())) },
            )
            .await;
        for file in files {
            std::fs::remove_file(file).unwrap();
        }
        std::fs::remove_dir(folder).unwrap();
        let (games, scanned, _) = result.unwrap();
        assert_eq!(games.len(), 2);
        assert_eq!(scanned, paths[..2]);
        assert!(games
            .iter()
            .any(|game| game.element.id.value == 1
                && game.element.exe_path.as_ref() == Some(&paths[0])));
        assert!(games
            .iter()
            .any(|game| game.element.id.value == 2
                && game.element.lnk_path.as_ref() == Some(&paths[1])));
    }

    #[tokio::test]
    async fn concurrency_get_path_game_map_keeps_matching_results_and_progress() {
        let usecase = FileUseCase::new(Arc::new(DummyExplorers));
        let games = Arc::new(vec![
            AllGameCacheOne::new(1, "alpha".to_string()),
            AllGameCacheOne::new(2, "beta".to_string()),
        ]);
        let progress = Arc::new(AtomicUsize::new(0));
        let progress_for_callback = progress.clone();
        let callback = Arc::new(Mutex::new(move || {
            progress_for_callback.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }));

        let result = usecase
            .concurrency_get_path_game_map(
                games,
                vec![
                    "C:/Games/alpha/alpha.exe".to_string(),
                    "C:/Games/beta/beta.exe".to_string(),
                ],
                callback,
            )
            .await
            .unwrap();

        assert_eq!(
            result.get(&1).map(String::as_str),
            Some("C:/Games/alpha/alpha.exe")
        );
        assert_eq!(
            result.get(&2).map(String::as_str),
            Some("C:/Games/beta/beta.exe")
        );
        assert_eq!(progress.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn bounded_settlement_preserves_input_order_and_concurrency_limit() {
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let completed = Arc::new(AtomicUsize::new(0));
        let tasks = (0..9).map(|index| {
            let active = active.clone();
            let peak = peak.clone();
            let completed = completed.clone();
            async move {
                let now_active = active.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(now_active, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis((9 - index) as u64)).await;
                active.fetch_sub(1, Ordering::SeqCst);
                completed.fetch_add(1, Ordering::SeqCst);
                index
            }
        });

        let results = settle_bounded_in_order(tasks, 4).await;

        assert_eq!(results, (0..9).collect::<Vec<_>>());
        assert_eq!(completed.load(Ordering::SeqCst), 9);
        assert_eq!(peak.load(Ordering::SeqCst), 4);
    }

    #[tokio::test]
    async fn bounded_settlement_waits_for_all_and_keeps_first_input_error() {
        let completed = Arc::new(AtomicUsize::new(0));
        let tasks = (0..5).map(|index| {
            let completed = completed.clone();
            async move {
                tokio::time::sleep(Duration::from_millis(if index == 0 { 20 } else { 1 })).await;
                completed.fetch_add(1, Ordering::SeqCst);
                match index {
                    0 => Err(anyhow::anyhow!("first input error")),
                    1 => Err(anyhow::anyhow!("later input error")),
                    _ => Ok(index),
                }
            }
        });

        let results = settle_bounded_in_order(tasks, 4).await;
        let first_error = results
            .into_iter()
            .collect::<anyhow::Result<Vec<_>>>()
            .unwrap_err();

        assert_eq!(completed.load(Ordering::SeqCst), 5);
        assert_eq!(first_error.to_string(), "first input error");
    }

    #[tokio::test]
    async fn bounded_settlement_supervisor_outlives_an_aborted_waiter() {
        let started = Arc::new(tokio::sync::Notify::new());
        let completed = Arc::new(AtomicUsize::new(0));
        let tasks = (0..6).map({
            let started = started.clone();
            let completed = completed.clone();
            move |_| {
                let started = started.clone();
                let completed = completed.clone();
                async move {
                    started.notify_one();
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    completed.fetch_add(1, Ordering::SeqCst);
                }
            }
        });
        let waiter = tokio::spawn(async move {
            spawn_bounded_settlement(tasks, 2).await.unwrap();
        });
        started.notified().await;

        waiter.abort();
        tokio::time::timeout(Duration::from_secs(1), async {
            while completed.load(Ordering::SeqCst) < 6 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();

        assert_eq!(completed.load(Ordering::SeqCst), 6);
    }

    #[tokio::test]
    async fn directory_supervisor_keeps_slots_until_blocking_tasks_settle_after_waiter_abort() {
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let blocking_started = Arc::new(AtomicUsize::new(0));
        let completed = Arc::new(AtomicUsize::new(0));
        let release_first_wave = Arc::new((Mutex::new(false), Condvar::new()));
        let tasks = (0..9).map({
            let active = active.clone();
            let peak = peak.clone();
            let blocking_started = blocking_started.clone();
            let completed = completed.clone();
            let release_first_wave = release_first_wave.clone();
            move |index| {
                let active = active.clone();
                let peak = peak.clone();
                let blocking_started = blocking_started.clone();
                let completed = completed.clone();
                let release_first_wave = release_first_wave.clone();
                async move {
                    let _slot = acquire_file_discovery_slot().await?;
                    let now_active = active.fetch_add(1, Ordering::SeqCst) + 1;
                    peak.fetch_max(now_active, Ordering::SeqCst);
                    let blocking_result = tokio::task::spawn_blocking(move || {
                        blocking_started.fetch_add(1, Ordering::SeqCst);
                        if index < 4 {
                            let (lock, condvar) = &*release_first_wave;
                            let mut released = lock.lock().unwrap();
                            while !*released {
                                let (next, timeout) = condvar
                                    .wait_timeout(released, Duration::from_secs(2))
                                    .unwrap();
                                released = next;
                                if timeout.timed_out() {
                                    break;
                                }
                            }
                        }
                        Ok(vec![format!("directory-{index}")])
                    })
                    .await
                    .map_err(anyhow::Error::from);
                    active.fetch_sub(1, Ordering::SeqCst);
                    completed.fetch_add(1, Ordering::SeqCst);
                    blocking_result
                }
            }
        });
        let waiter = tokio::spawn(async move { settle_file_path_tasks(tasks).await });

        tokio::time::timeout(Duration::from_secs(2), async {
            while blocking_started.load(Ordering::SeqCst) < 4 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(active.load(Ordering::SeqCst), 4);
        assert_eq!(completed.load(Ordering::SeqCst), 0);
        let fifth_slot_was_blocked =
            tokio::time::timeout(Duration::from_millis(20), acquire_file_discovery_slot())
                .await
                .is_err();

        waiter.abort();
        assert!(waiter.await.unwrap_err().is_cancelled());
        {
            let (lock, condvar) = &*release_first_wave;
            *lock.lock().unwrap() = true;
            condvar.notify_all();
        }
        tokio::time::timeout(Duration::from_secs(2), async {
            while completed.load(Ordering::SeqCst) < 9 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();

        assert!(fifth_slot_was_blocked);
        assert_eq!(completed.load(Ordering::SeqCst), 9);
        assert_eq!(peak.load(Ordering::SeqCst), 4);
        assert_eq!(active.load(Ordering::SeqCst), 0);
        let mut recovered_slots = Vec::new();
        for _ in 0..4 {
            recovered_slots.push(
                tokio::time::timeout(Duration::from_secs(1), acquire_file_discovery_slot())
                    .await
                    .unwrap()
                    .unwrap(),
            );
        }
        assert!(
            tokio::time::timeout(Duration::from_millis(20), acquire_file_discovery_slot())
                .await
                .is_err()
        );
        drop(recovered_slots);
        let _recovered_slot =
            tokio::time::timeout(Duration::from_secs(1), acquire_file_discovery_slot())
                .await
                .unwrap()
                .unwrap();
    }
}

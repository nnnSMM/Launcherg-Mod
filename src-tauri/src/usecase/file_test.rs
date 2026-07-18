#[cfg(test)]
mod tests {
    use crate::domain::all_game_cache::AllGameCacheOne;
    use crate::usecase::file::FileUseCase;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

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
}

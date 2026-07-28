use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter};

use crate::domain::file::ensure_screenshot_thumbnail;
use crate::domain::repository::collection::CollectionRepository;
use crate::domain::repository::repositories::RepositoriesExt;
use crate::domain::repository::screenshot::ScreenshotRepository;
use crate::domain::Id;

use super::collection::GameMutationContext;
use super::pause_manager::TrackingOwner;

#[derive(Clone)]
pub struct ScreenshotWatcher<R: RepositoriesExt> {
    repositories: Arc<R>,
    watcher: Arc<Mutex<Option<(TrackingOwner, RecommendedWatcher)>>>,
    game_mutation_context: Arc<GameMutationContext>,
}

fn clear_watcher_if_owner<T>(watcher: &mut Option<(TrackingOwner, T)>, owner: TrackingOwner) {
    if watcher.as_ref().map(|(watcher_owner, _)| *watcher_owner) == Some(owner) {
        *watcher = None;
    }
}

impl<R: RepositoriesExt> ScreenshotWatcher<R> {
    pub fn new(repositories: Arc<R>) -> Self {
        Self {
            repositories,
            watcher: Arc::new(Mutex::new(None)),
            game_mutation_context: Arc::new(GameMutationContext::default()),
        }
    }

    pub(crate) fn game_mutation_context(&self) -> Arc<GameMutationContext> {
        Arc::clone(&self.game_mutation_context)
    }
}

impl<R: RepositoriesExt + Send + Sync + 'static> ScreenshotWatcher<R> {
    pub fn start_watching(
        &self,
        handle: Arc<AppHandle>,
        game_id: i32,
        owner: TrackingOwner,
    ) -> anyhow::Result<()> {
        let repositories = self.repositories.clone();
        let game_mutation_context = Arc::clone(&self.game_mutation_context);
        let handle = handle.clone();
        let game_id: Id<crate::domain::collection::CollectionElement> = Id::new(game_id);

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();

        let mut watcher = RecommendedWatcher::new(
            move |res: Result<Event, notify::Error>| {
                let _ = tx.send(res);
            },
            Config::default(),
        )?;

        let user_profile = std::env::var("USERPROFILE")?;

        // Try multiple possible screenshot directories
        let mut screenshot_paths = Vec::new();

        let roots = vec![
            Path::new(&user_profile).to_path_buf(),
            Path::new(&user_profile).join("OneDrive"),
        ];

        let picture_dirs = vec!["Pictures", "My Pictures", "画像", "ピクチャ"];

        let screenshot_dirs = vec![
            "Screenshots",
            "ScreenShots",
            "screenshots",
            "スクリーンショット",
        ];

        for root in roots {
            for pic_dir in &picture_dirs {
                for screen_dir in &screenshot_dirs {
                    screenshot_paths.push(root.join(pic_dir).join(screen_dir));
                }
            }
        }

        let mut valid_screenshot_dirs = Vec::new();
        for path in screenshot_paths {
            if path.exists() {
                valid_screenshot_dirs.push(path);
            }
        }

        if valid_screenshot_dirs.is_empty() {
            // If no directory exists, create the standard one
            let default_dir = Path::new(&user_profile)
                .join("Pictures")
                .join("Screenshots");
            std::fs::create_dir_all(&default_dir)?;
            valid_screenshot_dirs.push(default_dir);
        }

        for dir in valid_screenshot_dirs {
            watcher.watch(&dir, RecursiveMode::NonRecursive)?;
        }

        let mut current_watcher = self
            .watcher
            .lock()
            .map_err(|_| anyhow::anyhow!("Screenshot watcher lock was poisoned"))?;
        *current_watcher = Some((owner, watcher));
        drop(current_watcher);

        tauri::async_runtime::spawn(async move {
            while let Some(res) = rx.recv().await {
                match res {
                    Ok(event) => {
                        if let Event {
                            kind: notify::EventKind::Create(_),
                            paths,
                            ..
                        } = event
                        {
                            for path in paths {
                                if let Some(extension) = path.extension() {
                                    if extension == "png" {
                                        // Wait a bit for the file to be fully written
                                        tokio::time::sleep(Duration::from_secs(1)).await;

                                        // Copy to game folder
                                        match copy_screenshot(
                                            &handle,
                                            &repositories,
                                            &game_mutation_context,
                                            &game_id,
                                            &path,
                                        )
                                        .await
                                        {
                                            Ok(_) => {
                                                // 通知イベントを発火
                                                let _ = handle.emit(
                                                    "collection-element-updated",
                                                    game_id.value,
                                                );
                                            }
                                            Err(e) => eprintln!(
                                                "ScreenshotWatcher: Failed to copy screenshot: {}",
                                                e
                                            ),
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Err(e) => eprintln!("ScreenshotWatcher: Watch error: {}", e),
                }
            }
        });

        Ok(())
    }

    pub fn stop_watching_if_owner(&self, owner: TrackingOwner) {
        match self.watcher.lock() {
            Ok(mut watcher) => {
                clear_watcher_if_owner(&mut watcher, owner);
            }
            Err(e) => eprintln!("ScreenshotWatcher: Failed to stop watcher: {}", e),
        }
    }
}

async fn copy_screenshot<R: RepositoriesExt>(
    handle: &Arc<AppHandle>,
    repositories: &Arc<R>,
    game_mutation_context: &Arc<GameMutationContext>,
    game_id: &Id<crate::domain::collection::CollectionElement>,
    src_path: &Path,
) -> anyhow::Result<()> {
    use crate::infrastructure::util::get_save_root_abs_dir;

    let _game_guards = game_mutation_context.acquire([game_id.value]).await?;
    if repositories
        .collection_repository()
        .get_collection_element_registration(game_id)
        .await?
        .is_none()
    {
        return Ok(());
    }
    let save_root_dir = get_save_root_abs_dir(handle);
    let game_id_value = game_id.value;
    let src_path = src_path.to_path_buf();
    let filename = tokio::task::spawn_blocking(move || {
        copy_screenshot_file(&save_root_dir, game_id_value, &src_path)
    })
    .await??;

    // Insert into DB after the file copy and thumbnail are complete.
    repositories
        .screenshot_repository()
        .insert(game_id, &filename)
        .await?;

    Ok(())
}

fn copy_screenshot_file(
    save_root_dir: &str,
    game_id: i32,
    src_path: &Path,
) -> anyhow::Result<String> {
    let filename = src_path
        .file_name()
        .ok_or(anyhow::anyhow!("No filename"))?
        .to_string_lossy()
        .to_string();

    let dest_dir = Path::new(save_root_dir)
        .join("game-memos")
        .join(game_id.to_string());

    if !dest_dir.exists() {
        std::fs::create_dir_all(&dest_dir)?;
    }

    let dest_path = dest_dir.join(&filename);
    std::fs::copy(src_path, &dest_path)?;

    if let Err(e) = ensure_screenshot_thumbnail(save_root_dir, game_id, &filename) {
        eprintln!(
            "ScreenshotWatcher: Failed to generate thumbnail for {}: {}",
            filename, e
        );
    }

    Ok(filename)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usecase::pause_manager::PauseManager;

    #[test]
    fn stale_owner_cannot_clear_a_newer_watcher() {
        let manager = PauseManager::new();
        let (stale_owner, stale_guard) = manager.begin_tracking(1);
        drop(stale_guard);
        let (current_owner, current_guard) = manager.begin_tracking(2);
        drop(current_guard);

        let mut watcher = Some((current_owner, ()));
        clear_watcher_if_owner(&mut watcher, stale_owner);
        assert!(watcher.is_some());

        clear_watcher_if_owner(&mut watcher, current_owner);
        assert!(watcher.is_none());
    }

    #[test]
    fn screenshot_file_copy_creates_the_destination_and_thumbnail() {
        let root = std::env::temp_dir().join(format!(
            "launcherg-screenshot-copy-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let source = root.join("source.png");
        image::RgbaImage::new(2, 2).save(&source).unwrap();

        let filename = copy_screenshot_file(root.to_str().unwrap(), 42, source.as_path()).unwrap();

        assert_eq!(filename, "source.png");
        assert!(root
            .join("game-memos")
            .join("42")
            .join("source.png")
            .exists());
        assert!(root
            .join("game-memos")
            .join("42")
            .join("thumbnails")
            .join("source.png.thumb.jpg")
            .exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}

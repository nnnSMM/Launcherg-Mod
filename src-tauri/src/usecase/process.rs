use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::Context;
use derive_new::new;
use tokio::task::JoinHandle;

use crate::{
    domain::{file::encode_screenshot_thumbnail, windows::process::ProcessWindows},
    infrastructure::{util::atomic_move_no_clobber, windowsimpl::windows::WindowsExt},
};

#[derive(new)]
pub struct ProcessUseCase<R: WindowsExt> {
    windows: Arc<R>,
}

const SCREENSHOT_OPERATION_TIMEOUT: Duration = Duration::from_secs(30);

fn unique_png_staging_path(final_path: &Path) -> anyhow::Result<PathBuf> {
    let filename = final_path
        .file_stem()
        .and_then(|value| value.to_str())
        .context("Screenshot path has no valid filename")?;
    let parent = final_path.parent().unwrap_or_else(|| Path::new(""));
    Ok(parent.join(format!(
        ".{filename}.launcherg-staging-{}.png",
        uuid::Uuid::new_v4()
    )))
}

struct StagedScreenshot {
    staging_path: Option<PathBuf>,
}

impl StagedScreenshot {
    fn new(staging_path: PathBuf) -> Self {
        Self {
            staging_path: Some(staging_path),
        }
    }

    async fn publish(mut self, final_path: &Path) -> anyhow::Result<()> {
        let staging_path = self
            .staging_path
            .as_ref()
            .context("Screenshot staging path is unavailable")?;
        atomic_move_no_clobber(staging_path, final_path)?;
        self.staging_path = None;
        Ok(())
    }
}

impl Drop for StagedScreenshot {
    fn drop(&mut self) {
        let Some(staging_path) = self.staging_path.take() else {
            return;
        };
        if let Err(error) = std::fs::remove_file(&staging_path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!(
                    "Failed to remove screenshot staging file {}: {}",
                    staging_path.display(),
                    error
                );
            }
        }
    }
}

async fn wait_for_screenshot_task<T: Send + 'static>(
    mut task: JoinHandle<anyhow::Result<(StagedScreenshot, T)>>,
    final_path: PathBuf,
    timeout: Duration,
) -> anyhow::Result<T> {
    match tokio::time::timeout(timeout, &mut task).await {
        Ok(result) => {
            let (staged, output) = result??;
            staged.publish(&final_path).await?;
            Ok(output)
        }
        Err(_) => {
            // A running blocking task cannot be cancelled. Keep its writes isolated in the
            // staging file. Awaiting it here drops the staging guard after capture returns.
            let _cleanup_task = tokio::spawn(async move {
                drop(task.await);
            });
            Err(anyhow::anyhow!(
                "Screenshot capture timed out after {} seconds",
                timeout.as_secs()
            ))
        }
    }
}

async fn capture_screenshot<T, F>(
    filepath: &str,
    timeout: Duration,
    capture: F,
) -> anyhow::Result<T>
where
    T: Send + 'static,
    F: FnOnce(String) -> anyhow::Result<T> + Send + 'static,
{
    let final_path = PathBuf::from(filepath);
    let staging_path = unique_png_staging_path(&final_path)?;
    let capture_path = staging_path.to_string_lossy().to_string();
    let task = tokio::task::spawn_blocking(move || {
        let staged_screenshot = StagedScreenshot::new(staging_path);
        let output = capture(capture_path)?;
        Ok((staged_screenshot, output))
    });
    wait_for_screenshot_task(task, final_path, timeout).await
}

impl<R: WindowsExt + Send + Sync + 'static> ProcessUseCase<R> {
    pub async fn save_game_screenshot(
        &self,
        filepath: &str,
        manager: super::pause_manager::PauseManager,
        target: super::pause_manager::TrackingSession,
        hwnd: isize,
        fullscreen: bool,
    ) -> anyhow::Result<Option<Vec<u8>>> {
        use crate::interface::logic::{foreground_game_window, is_primary_monitor_window};
        let windows = self.windows.clone();
        capture_screenshot(filepath, SCREENSHOT_OPERATION_TIMEOUT, move |staging| {
            let validate = || {
                let (current, _guard) = manager
                    .tracking_game_guard(target.game_id, Some(target.process_id))
                    .context("撮影対象の追跡セッションが終了しました")?;
                anyhow::ensure!(
                    current == target && foreground_game_window() == Some((hwnd, target.process)),
                    "撮影対象のウィンドウが切り替わりました"
                );
                anyhow::ensure!(
                    !fullscreen || is_primary_monitor_window(hwnd),
                    "全画面撮影はゲームがプライマリモニターにある場合に利用できます"
                );
                Ok::<_, anyhow::Error>(())
            };
            validate()?;
            if !fullscreen {
                windows.process().save_window_screenshot(hwnd, &staging)?;
                validate()?;
                return Ok(None);
            }
            let frame = windows.process().save_fullscreen_screenshot(&staging)?;
            validate()?;
            // Keep the original PNG and derive the preview on this same blocking worker.
            let thumbnail = encode_screenshot_thumbnail(image::DynamicImage::ImageRgba8(frame))
                .map_err(|error| log::warn!("Screenshot preview failed: {error}"))
                .ok();
            Ok(thumbnail)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("launcherg-{name}-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn successful_screenshot_is_published_from_a_png_staging_file() {
        let directory = TempDir::new("screenshot-success");
        let final_path = directory.0.join("capture.png");
        let expected_parent = directory.0.clone();

        let preview = capture_screenshot(
            final_path.to_str().unwrap(),
            Duration::from_secs(1),
            move |staging_path| {
                let staging_path = PathBuf::from(staging_path);
                assert_eq!(staging_path.parent().unwrap(), expected_parent);
                assert_eq!(staging_path.extension().unwrap(), "png");
                std::fs::write(staging_path, b"complete screenshot")?;
                Ok(vec![1, 2, 3])
            },
        )
        .await
        .unwrap();

        assert_eq!(preview, vec![1, 2, 3]);
        assert_eq!(std::fs::read(&final_path).unwrap(), b"complete screenshot");
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn failed_screenshot_removes_its_staging_file() {
        let directory = TempDir::new("screenshot-failure");
        let final_path = directory.0.join("capture.png");

        let result: anyhow::Result<()> = capture_screenshot(
            final_path.to_str().unwrap(),
            Duration::from_secs(1),
            move |staging_path| {
                std::fs::write(staging_path, b"partial screenshot")?;
                Err(anyhow::anyhow!("capture failed"))
            },
        )
        .await;

        assert!(result.is_err());
        assert!(!final_path.exists());
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn panicked_screenshot_task_removes_its_staging_file() {
        let directory = TempDir::new("screenshot-panic");
        let final_path = directory.0.join("capture.png");

        let result: anyhow::Result<()> = capture_screenshot(
            final_path.to_str().unwrap(),
            Duration::from_secs(1),
            move |staging_path| {
                std::fs::write(staging_path, b"partial screenshot").unwrap();
                panic!("capture panicked");
            },
        )
        .await;

        assert!(result.is_err());
        assert!(!final_path.exists());
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn existing_final_screenshot_is_preserved_and_staging_is_removed() {
        let directory = TempDir::new("screenshot-existing-final");
        let final_path = directory.0.join("capture.png");
        std::fs::write(&final_path, b"existing screenshot").unwrap();

        let error = capture_screenshot(
            final_path.to_str().unwrap(),
            Duration::from_secs(1),
            move |staging_path| {
                std::fs::write(staging_path, b"competing screenshot")?;
                Ok(())
            },
        )
        .await
        .unwrap_err();

        assert!(error.to_string().contains("Failed to atomically publish"));
        assert_eq!(std::fs::read(&final_path).unwrap(), b"existing screenshot");
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn timed_out_screenshot_never_reaches_final_path_and_is_cleaned_later() {
        let directory = TempDir::new("screenshot-timeout");
        let final_path = directory.0.join("capture.png");
        let capture_finished = Arc::new(AtomicBool::new(false));
        let capture_finished_in_task = capture_finished.clone();

        let error = capture_screenshot(
            final_path.to_str().unwrap(),
            Duration::from_millis(10),
            move |staging_path| {
                std::thread::sleep(Duration::from_millis(100));
                std::fs::write(staging_path, b"late screenshot")?;
                capture_finished_in_task.store(true, Ordering::Release);
                Ok(())
            },
        )
        .await
        .unwrap_err();

        assert!(error.to_string().contains("timed out"));
        assert!(!final_path.exists());
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let staging_is_gone = std::fs::read_dir(&directory.0).unwrap().next().is_none();
                if capture_finished.load(Ordering::Acquire) && staging_is_gone {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert!(!final_path.exists());
    }
}

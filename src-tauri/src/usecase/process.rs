use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::Context;
use derive_new::new;
use tokio::task::JoinHandle;

use crate::{
    domain::windows::process::ProcessWindows,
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

async fn wait_for_screenshot_task(
    mut task: JoinHandle<anyhow::Result<StagedScreenshot>>,
    final_path: PathBuf,
    timeout: Duration,
) -> anyhow::Result<()> {
    match tokio::time::timeout(timeout, &mut task).await {
        Ok(result) => result??.publish(&final_path).await,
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

async fn capture_screenshot<F>(filepath: &str, timeout: Duration, capture: F) -> anyhow::Result<()>
where
    F: FnOnce(String) -> anyhow::Result<()> + Send + 'static,
{
    let final_path = PathBuf::from(filepath);
    let staging_path = unique_png_staging_path(&final_path)?;
    let capture_path = staging_path.to_string_lossy().to_string();
    let task = tokio::task::spawn_blocking(move || {
        let staged_screenshot = StagedScreenshot::new(staging_path);
        capture(capture_path)?;
        Ok(staged_screenshot)
    });
    wait_for_screenshot_task(task, final_path, timeout).await
}

impl<R: WindowsExt + Send + Sync + 'static> ProcessUseCase<R> {
    pub async fn save_screenshot_by_pid(
        &self,
        process_id: u32,
        filepath: &str,
    ) -> anyhow::Result<()> {
        let windows = self.windows.clone();
        capture_screenshot(
            filepath,
            SCREENSHOT_OPERATION_TIMEOUT,
            move |staging_path| {
                windows
                    .process()
                    .save_screenshot_by_process_id(process_id, &staging_path)
            },
        )
        .await
    }

    pub async fn save_fullscreen_screenshot(&self, filepath: &str) -> anyhow::Result<()> {
        let windows = self.windows.clone();
        capture_screenshot(
            filepath,
            SCREENSHOT_OPERATION_TIMEOUT,
            move |staging_path| windows.process().save_fullscreen_screenshot(&staging_path),
        )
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

        capture_screenshot(
            final_path.to_str().unwrap(),
            Duration::from_secs(1),
            move |staging_path| {
                let staging_path = PathBuf::from(staging_path);
                assert_eq!(staging_path.parent().unwrap(), expected_parent);
                assert_eq!(staging_path.extension().unwrap(), "png");
                std::fs::write(staging_path, b"complete screenshot")?;
                Ok(())
            },
        )
        .await
        .unwrap();

        assert_eq!(std::fs::read(&final_path).unwrap(), b"complete screenshot");
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn failed_screenshot_removes_its_staging_file() {
        let directory = TempDir::new("screenshot-failure");
        let final_path = directory.0.join("capture.png");

        let result = capture_screenshot(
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

        let result = capture_screenshot(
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

use std::{sync::Arc, time::Duration};

use derive_new::new;
use tokio::task::JoinHandle;

use crate::{
    domain::windows::process::ProcessWindows, infrastructure::windowsimpl::windows::WindowsExt,
};

#[derive(new)]
pub struct ProcessUseCase<R: WindowsExt> {
    windows: Arc<R>,
}

const SCREENSHOT_OPERATION_TIMEOUT: Duration = Duration::from_secs(30);

async fn wait_for_screenshot_task(
    mut task: JoinHandle<anyhow::Result<()>>,
    timeout: Duration,
) -> anyhow::Result<()> {
    match tokio::time::timeout(timeout, &mut task).await {
        Ok(result) => result?,
        Err(_) => {
            // This cancels a queued blocking task. Tokio cannot stop it after the OS call has
            // started, but the command caller must not remain blocked indefinitely.
            task.abort();
            Err(anyhow::anyhow!(
                "Screenshot capture timed out after {} seconds",
                timeout.as_secs()
            ))
        }
    }
}

impl<R: WindowsExt + Send + Sync + 'static> ProcessUseCase<R> {
    pub async fn save_screenshot_by_pid(
        &self,
        process_id: u32,
        filepath: &str,
    ) -> anyhow::Result<()> {
        let windows = self.windows.clone();
        let filepath = filepath.to_string();
        let task = tokio::task::spawn_blocking(move || {
            windows
                .process()
                .save_screenshot_by_process_id(process_id, &filepath)
        });
        wait_for_screenshot_task(task, SCREENSHOT_OPERATION_TIMEOUT).await
    }

    pub async fn save_fullscreen_screenshot(&self, filepath: &str) -> anyhow::Result<()> {
        let windows = self.windows.clone();
        let filepath = filepath.to_string();
        let task = tokio::task::spawn_blocking(move || {
            windows.process().save_fullscreen_screenshot(&filepath)
        });
        wait_for_screenshot_task(task, SCREENSHOT_OPERATION_TIMEOUT).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn screenshot_task_returns_its_result_before_the_deadline() {
        let task = tokio::task::spawn_blocking(|| Ok(()));

        assert!(wait_for_screenshot_task(task, Duration::from_secs(1))
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn screenshot_task_timeout_releases_the_caller() {
        let task = tokio::task::spawn_blocking(|| {
            std::thread::sleep(Duration::from_millis(100));
            Ok(())
        });

        let error = wait_for_screenshot_task(task, Duration::from_millis(10))
            .await
            .unwrap_err();

        assert!(error.to_string().contains("timed out"));
    }
}

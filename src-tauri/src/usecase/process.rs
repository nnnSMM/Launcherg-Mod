use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::Context;
use derive_new::new;
use tokio::task::JoinHandle;

use super::game_tracker::{query_process_key, screenshot_parent_process};
use super::pause_manager::{PauseManager, ProcessKey, TrackingSession};
use crate::infrastructure::windowsimpl::upscale::live;
use crate::{
    domain::{file::encode_screenshot_thumbnail, windows::process::ProcessWindows},
    infrastructure::{util::atomic_move_no_clobber, windowsimpl::windows::WindowsExt},
};

#[derive(new)]
pub struct ProcessUseCase<R: WindowsExt> {
    windows: Arc<R>,
    #[new(default)]
    capture_queue: CaptureQueue,
}

#[derive(Clone, Default)]
struct CaptureQueue {
    capture: Arc<tokio::sync::Mutex<()>>,
    handoff: Arc<tokio::sync::Mutex<()>>,
}

pub(crate) struct CapturedFrame {
    pixels: image::RgbaImage,
    // Keep acquisition ordered until this shot owns its game's write lock.
    _turn: tokio::sync::OwnedMutexGuard<()>,
}

impl CaptureQueue {
    async fn take(
        &self,
        capture: impl FnOnce() -> anyhow::Result<image::RgbaImage> + Send + 'static,
    ) -> anyhow::Result<CapturedFrame> {
        tokio::time::timeout(SCREENSHOT_OPERATION_TIMEOUT, async {
            let turn = self.capture.clone().lock_owned().await;
            // The worker retains the capture slot even if its caller times out.
            let (pixels, _capture) =
                tokio::task::spawn_blocking(move || capture().map(|pixels| (pixels, turn)))
                    .await??;
            // During a slow write, one frame can wait for the game lock and
            // one more can be captured. Do not release capture until the
            // next position is secured, so later shots cannot overtake it.
            Ok(CapturedFrame {
                pixels,
                _turn: self.handoff.clone().lock_owned().await,
            })
        })
        .await
        .context("Screenshot capture timed out")?
    }
}

impl CapturedFrame {
    fn into_pixels(self) -> image::RgbaImage {
        self.pixels
    }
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

#[derive(Clone, Copy)]
pub(crate) struct CaptureTarget {
    pub session: TrackingSession,
    hwnd: isize,
    process: ProcessKey,
    display: Option<u64>,
}

impl CaptureTarget {
    pub fn direct(session: TrackingSession, hwnd: isize) -> Self {
        Self {
            session,
            hwnd,
            process: session.process,
            display: live::for_game(hwnd).map(|d| d.id),
        }
    }

    pub async fn for_shortcut(
        sessions: &[TrackingSession],
        hwnd: isize,
        process: ProcessKey,
    ) -> Option<Self> {
        let display = live::for_game(hwnd).map(|d| d.id);
        let find = |key| sessions.iter().find(|s| s.process == key).copied();
        let session = match find(process) {
            Some(session) => session,
            None => find(screenshot_parent_process(process).await?)?,
        };
        Some(Self {
            session,
            hwnd,
            process,
            display,
        })
    }

    fn validate(self, manager: &PauseManager, fullscreen: bool) -> anyhow::Result<()> {
        use crate::interface::logic::{control_game_window, is_primary_monitor_window};
        let target = self.session;
        let (current, _guard) = manager
            .tracking_game_guard(target.game_id, Some(target.process_id))
            .context("撮影対象の追跡セッションが終了しました")?;
        anyhow::ensure!(
            current == target && control_game_window() == Some((self.hwnd, self.process)),
            "撮影対象のウィンドウが切り替わりました"
        );
        anyhow::ensure!(
            !fullscreen || live::for_game(self.hwnd).map(|d| d.id) == self.display,
            "撮影中に全画面表示が切り替わりました"
        );
        anyhow::ensure!(
            !fullscreen || self.display.is_some() || is_primary_monitor_window(self.hwnd),
            "全画面撮影はゲームがプライマリモニターにある場合に利用できます"
        );
        if self.process != target.process {
            anyhow::ensure!(
                fullscreen
                    && query_process_key(target.process_id) == Some(target.process)
                    && manager.session_for_process(self.process).is_none(),
                "撮影対象の親プロセスが変更されました"
            );
        }
        Ok(())
    }
}

fn write_fullscreen_frame(path: &str, pixels: image::RgbaImage) -> anyhow::Result<Option<Vec<u8>>> {
    let frame = image::DynamicImage::ImageRgba8(pixels);
    let (png, preview) = rayon::join(
        || -> anyhow::Result<()> {
            let file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path)?;
            let mut encoder =
                png::Encoder::new(std::io::BufWriter::new(file), frame.width(), frame.height());
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.set_compression(png::Compression::Fast);
            // Keep every pixel but skip trying multiple PNG filters for each row.
            encoder.set_filter(png::FilterType::Sub);
            let mut writer = encoder.write_header()?;
            writer.write_image_data(frame.as_bytes())?;
            writer.finish()?;
            Ok(())
        },
        || encode_screenshot_thumbnail(&frame),
    );
    png?;
    Ok(preview
        .map_err(|error| log::warn!("Screenshot preview failed: {error}"))
        .ok())
}

impl<R: WindowsExt + Send + Sync + 'static> ProcessUseCase<R> {
    pub(crate) async fn capture_game_frame(
        &self,
        manager: PauseManager,
        target: CaptureTarget,
    ) -> anyhow::Result<CapturedFrame> {
        let windows = self.windows.clone();
        self.capture_queue
            .take(move || {
                target.validate(&manager, true)?;
                // A stale request must not fall back to the primary desktop.
                let pixels = match target.display {
                    Some(id) => live::for_game(target.hwnd)
                        .filter(|d| d.id == id)
                        .context("全画面表示が切り替わりました")?
                        .capture()?,
                    None => windows.process().capture_fullscreen()?,
                };
                target.validate(&manager, true)?;
                Ok(pixels)
            })
            .await
    }

    pub(crate) async fn save_game_screenshot(
        &self,
        filepath: &str,
        manager: PauseManager,
        target: CaptureTarget,
        frame: Option<CapturedFrame>,
    ) -> anyhow::Result<Option<Vec<u8>>> {
        // The caller now owns the game lock. Let the next frame in while we encode.
        let pixels = frame.map(CapturedFrame::into_pixels);
        let windows = self.windows.clone();
        capture_screenshot(filepath, SCREENSHOT_OPERATION_TIMEOUT, move |staging| {
            if let Some(pixels) = pixels {
                target.validate(&manager, true)?;
                return write_fullscreen_frame(&staging, pixels);
            }
            target.validate(&manager, false)?;
            windows
                .process()
                .save_window_screenshot(target.hwnd, &staging)?;
            target.validate(&manager, false)?;
            Ok(None)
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
    async fn screenshot_key_does_not_transfer_to_a_new_session_during_target_lookup() {
        let manager = PauseManager::new();
        let process = ProcessKey {
            pid: 5,
            created_at: 20,
        };
        let first = manager.begin_tracking(1).unwrap().0;
        assert!(manager.screenshot_sessions().is_empty());
        assert!(manager.set_process_if_owner(first, process));
        let at_key_press = manager.screenshot_sessions();
        drop(manager.finish_tracking_if_owner(first).unwrap());
        let next = manager.begin_tracking(2).unwrap().0;
        assert!(manager.set_process_if_owner(next, process));
        let shot = CaptureTarget::for_shortcut(&at_key_press, 10, process)
            .await
            .unwrap();
        assert_eq!(shot.session.owner, first);
        assert!(shot.validate(&manager, true).is_err());
    }

    #[test]
    fn screenshot_png_is_lossless_and_preview_uses_the_same_frame() {
        let directory = TempDir::new("screenshot-pixels");
        let path = directory.0.join("capture.png");
        let pixels = image::RgbaImage::from_fn(800, 400, |x, y| {
            image::Rgba([x as u8, y as u8, 107, (x + y) as u8])
        });
        let jpeg = write_fullscreen_frame(path.to_str().unwrap(), pixels.clone())
            .unwrap()
            .unwrap();
        assert_eq!(image::open(&path).unwrap().into_rgba8(), pixels);
        let preview = image::load_from_memory(&jpeg).unwrap();
        assert_eq!((preview.width(), preview.height()), (640, 320));
    }

    #[tokio::test]
    async fn screenshot_burst_captures_three_frames_before_the_first_write_finishes() {
        let queue = CaptureQueue::default();
        let capture = || Ok(image::RgbaImage::new(1, 1));
        let writing = queue.take(capture).await.unwrap().into_pixels();
        let second = queue.take(capture).await.unwrap();
        let (captured, ready) = tokio::sync::oneshot::channel();
        let next = queue.clone();
        let third = tokio::spawn(async move {
            next.take(move || {
                captured.send(()).unwrap();
                capture()
            })
            .await
        });
        // No delay or DB completion needed for the third frame. A fourth
        // cannot allocate pixels yet, and the third must not pass the second.
        tokio::time::timeout(Duration::from_secs(2), ready)
            .await
            .unwrap()
            .unwrap();
        assert!(queue.capture.try_lock().is_err());
        assert!(!third.is_finished());
        drop(writing);
        drop(second.into_pixels());
        drop(third.await.unwrap().unwrap());
        assert!(queue.capture.try_lock().is_ok());
        assert!(queue.handoff.try_lock().is_ok());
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

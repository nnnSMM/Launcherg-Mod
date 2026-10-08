use serde::Serialize;
use std::sync::Mutex;
use tauri::{Emitter, Manager};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum LaunchMode {
    Normal,
    BigPicture,
}

impl LaunchMode {
    pub fn from_args(args: impl IntoIterator<Item = String>) -> Self {
        if args.into_iter().any(|arg| arg == "--big-picture") {
            Self::BigPicture
        } else {
            Self::Normal
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct LaunchRequest {
    pub mode: LaunchMode,
    pub revision: u64,
}

pub struct LaunchRequests(Mutex<LaunchRequest>);

impl LaunchRequests {
    pub fn new(mode: LaunchMode) -> Self {
        Self(Mutex::new(LaunchRequest { mode, revision: 0 }))
    }

    pub fn current(&self) -> LaunchRequest {
        *self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn update(&self, mode: LaunchMode) -> LaunchRequest {
        let mut request = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        request.revision += 1;
        request.mode = mode;
        *request
    }
}

pub fn request(app: &tauri::AppHandle, mode: LaunchMode) -> tauri::Result<()> {
    let request = app.state::<LaunchRequests>().update(mode);
    app.emit_to("main", "launch-request", request)
}

#[tauri::command]
pub fn get_launch_request(
    window: tauri::WebviewWindow,
    requests: tauri::State<'_, LaunchRequests>,
) -> Result<LaunchRequest, String> {
    if window.label() != "main" {
        return Err("Launch mode is only available to the main window".into());
    }
    Ok(requests.current())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_explicit_argument_opens_big_picture() {
        for args in [
            vec!["launcherg.exe"],
            vec!["launcherg.exe", "--autostart"],
            vec!["--big-picture=true"],
        ] {
            assert_eq!(
                LaunchMode::from_args(args.into_iter().map(String::from)),
                LaunchMode::Normal
            );
        }
        assert_eq!(
            LaunchMode::from_args(["launcherg.exe", "--big-picture"].map(String::from)),
            LaunchMode::BigPicture
        );
    }

    #[test]
    fn cold_start_and_later_invocations_keep_the_latest_mode() {
        let requests = LaunchRequests::new(LaunchMode::BigPicture);
        assert_eq!(requests.current().mode, LaunchMode::BigPicture);
        assert_eq!(requests.current().revision, 0);
        let normal = requests.update(LaunchMode::Normal);
        assert_eq!(normal.mode, LaunchMode::Normal);
        assert_eq!(normal.revision, 1);
        let remote = requests.update(LaunchMode::BigPicture);
        assert_eq!(remote.revision, 2);
        assert_eq!(requests.current().mode, LaunchMode::BigPicture);
    }
}

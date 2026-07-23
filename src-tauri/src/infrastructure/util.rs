use std::path::PathBuf;
use std::{fs, path::Path};

use anyhow::Context;
use tauri::AppHandle;
use tauri::Manager;

const ROOT_DIR: &str = "launcherg";

fn get_abs_dir(root: Option<PathBuf>) -> String {
    match root {
        Some(root) => {
            let path = root.join(Path::new(ROOT_DIR));
            if let Err(e) = fs::create_dir_all(&path) {
                eprintln!(
                    "Failed to create app data directory {}: {}",
                    path.display(),
                    e
                );
            }
            path.to_string_lossy().to_string()
        }
        None => {
            if let Err(e) = fs::create_dir_all(ROOT_DIR) {
                eprintln!(
                    "Failed to create fallback data directory {}: {}",
                    ROOT_DIR, e
                );
            }
            let path_str = match fs::canonicalize(ROOT_DIR) {
                Ok(path) => path.to_string_lossy().to_string(),
                Err(e) => {
                    eprintln!(
                        "Failed to canonicalize fallback data directory {}: {}",
                        ROOT_DIR, e
                    );
                    ROOT_DIR.to_string()
                }
            };
            // Remove \\?\ prefix on Windows if present
            #[cfg(target_os = "windows")]
            let path_str = if let Some(stripped) = path_str.strip_prefix(r"\\?\") {
                stripped.to_string()
            } else {
                path_str
            };
            path_str
        }
    }
}

pub fn get_save_root_abs_dir(handle: &AppHandle) -> String {
    let root = handle.path().app_config_dir().ok();
    get_abs_dir(root)
}

/// Atomically moves a file without replacing an existing destination.
///
/// Both paths must have the same parent so Windows can publish the completed staging file with a
/// single same-volume metadata operation.
pub fn atomic_move_no_clobber(source: &Path, destination: &Path) -> anyhow::Result<()> {
    atomic_move_with_flags(
        source,
        destination,
        windows::Win32::Storage::FileSystem::MOVE_FILE_FLAGS(0),
    )
}

/// Atomically replaces an existing destination with a completed same-directory staging file.
pub fn atomic_move_replace(source: &Path, destination: &Path) -> anyhow::Result<()> {
    atomic_move_with_flags(
        source,
        destination,
        windows::Win32::Storage::FileSystem::MOVEFILE_REPLACE_EXISTING,
    )
}

fn atomic_move_with_flags(
    source: &Path,
    destination: &Path,
    flags: windows::Win32::Storage::FileSystem::MOVE_FILE_FLAGS,
) -> anyhow::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{core::PCWSTR, Win32::Storage::FileSystem::MoveFileExW};

    if source.parent() != destination.parent() {
        return Err(anyhow::anyhow!(
            "Atomic publish requires source and destination to share a directory"
        ));
    }

    let source_wide: Vec<u16> = source
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let destination_wide: Vec<u16> = destination
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        MoveFileExW(
            PCWSTR::from_raw(source_wide.as_ptr()),
            PCWSTR::from_raw(destination_wide.as_ptr()),
            flags,
        )
    }
    .with_context(|| {
        format!(
            "Failed to atomically publish {}",
            destination.to_string_lossy()
        )
    })
}

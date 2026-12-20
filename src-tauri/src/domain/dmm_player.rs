use std::{
    ffi::OsString,
    fs::{File, OpenOptions},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::{HANDLE, HWND},
        Security::{
            Cryptography::{CertGetNameStringW, CERT_NAME_SIMPLE_DISPLAY_TYPE},
            WinTrust::{
                WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData, WinVerifyTrustEx,
                WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_DATA_0,
                WINTRUST_FILE_INFO, WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE,
                WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY, WTD_UI_NONE,
            },
        },
        Storage::FileSystem::{FileIdInfo, GetFileInformationByHandleEx, FILE_ID_INFO, FILE_SHARE_READ},
        System::Com::CoTaskMemFree,
        UI::Shell::{
            FOLDERID_CommonStartMenu, FOLDERID_Desktop, FOLDERID_PublicDesktop, FOLDERID_StartMenu,
            SHGetKnownFolderPath, KF_FLAG_DEFAULT,
        },
    },
};
use winreg::{
    enums::{HKEY_CLASSES_ROOT, HKEY_LOCAL_MACHINE},
    RegKey,
};

pub(crate) struct VerifiedDmmPlayer {
    path: PathBuf,
    // Keep the verified image open without write or delete sharing until CreateProcess returns.
    file: File,
}

// Cover the short interval between saving the shortcut and pressing Play.
// Never keep a verification result after releasing its write/delete guard.
const READY_FOR: Duration = Duration::from_secs(8);
struct Preparation {
    expires: Instant,
    player: Option<VerifiedDmmPlayer>,
}

static READY: std::sync::Mutex<Option<Preparation>> = std::sync::Mutex::new(None);

fn preparation() -> std::sync::MutexGuard<'static, Option<Preparation>> {
    READY.lock().unwrap_or_else(|error| error.into_inner())
}

fn file_id(file: &File) -> Option<FILE_ID_INFO> {
    let mut info = FILE_ID_INFO::default();
    unsafe {
        GetFileInformationByHandleEx(
            HANDLE(file.as_raw_handle() as isize),
            FileIdInfo,
            std::ptr::addr_of_mut!(info).cast(),
            std::mem::size_of_val(&info) as u32,
        )
        .ok()?;
    }
    (info.FileId.Identifier != [0; 16]).then_some(info)
}

impl Preparation {
    fn matches(&self, path: &Path, file: &File) -> bool {
        let Some(player) = &self.player else { return false };
        player.path == path && Instant::now() < self.expires
            && file_id(file).is_some_and(|id| Some(id) == file_id(&player.file))
    }
}

pub(super) fn shortcut_folders() -> Vec<PathBuf> {
    [
        FOLDERID_Desktop,
        FOLDERID_PublicDesktop,
        FOLDERID_StartMenu,
        FOLDERID_CommonStartMenu,
    ]
    .iter()
    .filter_map(|id| unsafe {
        let path = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, HANDLE::default()).ok()?;
        let value = (!path.is_null()).then(|| PathBuf::from(OsString::from_wide(path.as_wide())));
        CoTaskMemFree(Some(path.as_ptr().cast()));
        value
    })
    .collect()
}

fn handler_executable(command: &str) -> Option<&Path> {
    // The registered request consists of the player binary and one URL argument.
    // Do not run the unquoted registry string as a command line.
    let (executable, parameter) = command.trim().rsplit_once(char::is_whitespace)?;
    if !matches!(parameter, "%1" | "\"%1\"") {
        return None;
    }
    let executable = executable.trim_end();
    let executable = executable
        .strip_prefix('"')
        .map_or(Some(executable), |value| value.strip_suffix('"'))?;
    if executable
        .chars()
        .any(|ch| ch.is_control() || ch == '"' || ch == '%')
    {
        return None;
    }
    let path = Path::new(executable);
    is_local_player_path(path).then_some(path)
}

fn is_local_player_path(path: &Path) -> bool {
    path.is_absolute()
        && matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        && path
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case("DMMGamePlayer.exe"))
}

fn publisher_is_exnoa(path: &Path, file: &File) -> bool {
    let wide: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut info = WINTRUST_FILE_INFO {
        cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(wide.as_ptr()),
        hFile: HANDLE(file.as_raw_handle() as isize),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut info },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    unsafe {
        let verified = WinVerifyTrustEx(HWND(-1), &mut action, &mut data) == 0;
        let official = verified && signer_is_exnoa(data.hWVTStateData);
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        WinVerifyTrustEx(HWND(-1), &mut action, &mut data);
        official
    }
}

unsafe fn signer_is_exnoa(state: HANDLE) -> bool {
    let provider = WTHelperProvDataFromStateData(state);
    if provider.is_null() {
        return false;
    }
    let Some(signer) = WTHelperGetProvSignerFromChain(provider, 0, false, 0).as_ref() else {
        return false;
    };
    if signer.csCertChain == 0 {
        return false;
    }
    let Some(cert) = signer.pasCertChain.as_ref() else {
        return false;
    };
    if cert.pCert.is_null() || cert.fSelfSigned.as_bool() {
        return false;
    }
    let mut name = [0; 128];
    let length = CertGetNameStringW(
        cert.pCert,
        CERT_NAME_SIMPLE_DISPLAY_TYPE,
        0,
        None,
        Some(&mut name),
    );
    let Some(text) = name.get(..length.saturating_sub(1) as usize) else {
        return false;
    };
    text.iter().copied().eq("EXNOA LLC".encode_utf16())
}

fn verified_official_player(prepared: Option<Preparation>) -> Option<VerifiedDmmPlayer> {
    let key = RegKey::predef(HKEY_CLASSES_ROOT)
        .open_subkey(r"dmmgameplayer\shell\open\command")
        .ok()?;
    let command: String = key.get_value("").ok()?;
    let path = handler_executable(&command)?.canonicalize().ok()?;
    if !is_local_player_path(&path) {
        return None;
    }
    let machine_key = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"Software\Classes\dmmgameplayer\shell\open\command")
        .ok()?;
    let machine_command: String = machine_key.get_value("").ok()?;
    if handler_executable(&machine_command)?.canonicalize().ok()? != path {
        return None;
    }
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(&path)
        .ok()?;
    // Always re-read both protocol registrations and open the current image
    // before relinquishing the handle used by the background verification.
    if prepared.as_ref().is_some_and(|ready| ready.matches(&path, &file)) {
        return Some(VerifiedDmmPlayer { path, file });
    }
    (publisher_is_exnoa(&path, &file)
        && super::windows::version_fields_match(
            &path,
            &[
                ("ProductName", "DMMGamePlayer"),
                ("InternalName", "DMMGamePlayer"),
            ],
        ))
    .then_some(VerifiedDmmPlayer { path, file })
}

impl VerifiedDmmPlayer {
    pub(crate) async fn prepare_after_save() {
        let expires = Instant::now() + READY_FOR;
        {
            let mut slot = preparation();
            if slot.as_ref().is_some_and(|ready| Instant::now() < ready.expires) {
                return;
            }
            *slot = Some(Preparation { expires, player: None });
        }
        // Never make Play wait behind speculative I/O. If Play already took
        // this slot, discard the late result without retaining its file lock.
        let player = tokio::task::spawn_blocking(|| verified_official_player(None)).await;
        let mut slot = preparation();
        if slot.as_ref().map(|ready| ready.expires) != Some(expires) {
            return;
        }
        let Ok(Some(player)) = player else {
            *slot = None;
            return;
        };
        *slot = Some(Preparation { expires, player: Some(player) });
        tokio::spawn(async move {
            tokio::time::sleep_until(expires.into()).await;
            let mut slot = preparation();
            if slot.as_ref().is_some_and(|ready| ready.expires == expires) {
                *slot = None;
            }
        });
    }

    pub(crate) fn prepare() -> anyhow::Result<Self> {
        let prepared = preparation().take();
        verified_official_player(prepared).ok_or_else(|| anyhow::anyhow!("STORE_LAUNCHER_UNAVAILABLE"))
    }

    pub(super) fn open(self, uri: &str) -> anyhow::Result<()> {
        let directory = self
            .path
            .parent()
            .ok_or_else(|| anyhow::anyhow!("STORE_LAUNCHER_UNAVAILABLE"))?;
        Command::new(&self.path)
            .current_dir(directory)
            .arg(uri)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| anyhow::anyhow!("STORE_LAUNCH_FAILED"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_handler_requires_only_the_player_and_one_url_argument() {
        let exe = Path::new(r"C:\Program Files\DMM\DMMGamePlayer.exe");
        assert_eq!(
            handler_executable(r"C:\Program Files\DMM\DMMGamePlayer.exe %1"),
            Some(exe)
        );
        assert_eq!(
            handler_executable(r#""C:\Program Files\DMM\DMMGamePlayer.exe" "%1""#),
            Some(exe)
        );
        for command in [
            r"C:\DMM\DMMGamePlayer.exe %1 --extra",
            r"C:\DMM\DMMGamePlayer.exe %1 %2",
            r"C:\DMM\FastLauncher.exe %1",
            r"relative\DMMGamePlayer.exe %1",
            r"\\host\share\DMMGamePlayer.exe %1",
            r#""C:\DMM\DMMGamePlayer.exe %1"#,
        ] {
            assert_eq!(handler_executable(command), None);
        }
    }

    #[test]
    fn prepared_player_requires_live_guard_same_path_and_same_file() {
        let path = std::env::current_exe().unwrap();
        let current = File::open(&path).unwrap();
        let other = File::open(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml")).unwrap();
        let mut ready = Preparation { expires: Instant::now() + READY_FOR, player: None };
        assert!(!ready.matches(&path, &current));
        ready.player = Some(VerifiedDmmPlayer {
            file: File::open(&path).unwrap(),
            path: path.clone(),
        });
        assert!(ready.matches(&path, &current));
        assert!(!ready.matches(&path, &other));
        assert!(!ready.matches(Path::new("another.exe"), &current));
        ready.expires = Instant::now();
        assert!(!ready.matches(&path, &current));
    }

    #[test]
    #[ignore = "verifies the installed Windows protocol handler and publisher without launching"]
    fn installed_protocol_handler_has_official_signature() {
        assert!(verified_official_player(None).is_some());
    }
}

pub(crate) mod artwork;

pub struct File {}
pub struct LnkMetadata {
    pub path: String,
    pub icon: String,
    pub has_arguments: bool,
    pub icon_index: i32,
}

use std::{
    collections::{HashMap, VecDeque},
    fs,
    future::Future,
    io::{Cursor, Read, Write},
    path::{Component, Path, PathBuf, Prefix},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, SystemTime},
};

use anyhow::Context;
use chrono::{DateTime, Local};
use image::{codecs::jpeg::JpegEncoder, ColorType, GenericImageView};
use serde::{Deserialize, Serialize};
use tauri::{async_runtime::JoinHandle, AppHandle};
use tauri_plugin_shell::process::CommandEvent;
use tauri_plugin_shell::ShellExt;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use walkdir::WalkDir;
use windows::{
    core::{ComInterface, PCWSTR},
    Win32::{
        Foundation::{CloseHandle, HANDLE, WAIT_FAILED, WAIT_OBJECT_0, WAIT_TIMEOUT},
        Storage::FileSystem::{GetDriveTypeW, WIN32_FIND_DATAW},
        System::Com::{
            CoCreateInstance, CoInitialize, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
        },
        System::Com::{IPersistFile, STGM_READ},
        System::Threading::{
            OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
            PROCESS_TERMINATE,
        },
        System::WindowsProgramming::DRIVE_REMOTE,
        UI::{
            Shell::{
                IShellLinkW, ShellExecuteExW, ShellLink, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC,
                SHELLEXECUTEINFOW,
            },
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    },
};

use crate::infrastructure::util::{
    atomic_move_no_clobber, atomic_move_replace, get_save_root_abs_dir,
};

use super::{
    all_game_cache::{AllGameCache, AllGameCacheOne},
    collection::CollectionElement,
    distance::scorer,
    Id,
};

trait WString {
    fn to_wide_null_terminated(&self) -> Vec<u16>;
}

struct CoUninitializeGuard;

impl Drop for CoUninitializeGuard {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

impl WString for &str {
    fn to_wide_null_terminated(&self) -> Vec<u16> {
        self.encode_utf16().chain(std::iter::once(0)).collect()
    }
}

const NOT_GAME_EQUALLY_WORD: [&str; 3] = ["bgi", "siglusengine", "nscripter"];

const NOT_GAME_TERMS: [&str; 16] = [
    "マニュアル",
    "詳細設定",
    "はじめに",
    "サポート",
    "セーブデータ",
    "インストール",
    "アンインストール",
    "体験版",
    "install",
    "uninstall",
    "autorun",
    "削除",
    "license",
    "ライセンス",
    "公式サイト",
    "ホームページ",
];
/// ファイル名がインストーラーやマニュアル等に該当するか（完全に除外すべきワード）
fn not_game_strictly(filename: &str) -> bool {
    let filename_lower = filename.to_lowercase();
    NOT_GAME_TERMS
        .iter()
        .any(|term| filename_lower.contains(term))
}

/// ファイル名がBGI等の汎用エンジン名か（ファイル名マッチのみスキップ、親フォルダ推定は継続）
fn is_engine_name(filename: &str) -> bool {
    let filename_lower = filename.to_lowercase();
    NOT_GAME_EQUALLY_WORD
        .iter()
        .any(|word| filename_lower == *word)
}

const REMOVE_WORDS: [&str; 9] = [
    "を起動",
    "の起動",
    "_単独動作版",
    "「",
    "」",
    " ",
    "　",
    "ダウンロード版",
    "DL版",
];

/// ファイル名から不要なワードを削除
fn remove_word(filename: &str) -> String {
    REMOVE_WORDS
        .iter()
        .fold(filename.to_string(), |acc, word| acc.replace(word, ""))
}

const IGNORE_GAME_ID: [i32; 4] = [2644, 63, 2797, 10419];

// (string, i32)でstringがファイル名といっちした場合はこのゲームにする
const EQUALLY_FILENAME_GAME_ID_PAIR: [(&str, i32); 2] = [("pieces", 27123), ("サクラノ詩", 4529)];
const PATH_SPECIFIC_GAME_ID_RULES: [(&str, &str, i32); 2] =
    [("枕", "サクラノ詩", 4529), ("nekoneko", "すみれ", 20178)];

fn get_path_specific_game_id(grandparent: Option<&str>, parent: &str) -> Option<i32> {
    PATH_SPECIFIC_GAME_ID_RULES
        .iter()
        .find(|(rule_grandparent, rule_parent, _)| {
            grandparent == Some(*rule_grandparent) && parent == *rule_parent
        })
        .map(|(_, _, id)| *id)
}

pub fn get_file_name_without_extension(file_path: &str) -> Option<String> {
    let name = Path::new(file_path).file_name()?.to_str()?;
    Path::new(name)
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
}

pub fn normalize(s: &str) -> String {
    if s.is_ascii() {
        return s.to_ascii_lowercase();
    }
    let mut result = String::with_capacity(s.len());
    for ch in s.chars() {
        result.push(match ch {
            'Ａ'..='Ｚ' | 'ａ'..='ｚ' | '０'..='９' => char::from((ch as u32 - 0xfee0) as u8),
            _ => ch,
        });
    }
    result.to_lowercase()
}

pub fn get_file_paths_by_exts(
    explorer_dir_path: String,
    filter_exts: &[&str],
) -> anyhow::Result<Vec<String>> {
    let mut link_file_paths = Vec::new();

    for entry in WalkDir::new(explorer_dir_path) {
        let entry = entry?;

        if entry.file_type().is_file() {
            let path = entry.path();

            if let Some(extension) = path.extension() {
                if filter_exts
                    .iter()
                    .any(|ext| extension.eq_ignore_ascii_case(*ext))
                {
                    link_file_paths.push(path.to_string_lossy().into_owned());
                }
            }
        }
    }

    Ok(link_file_paths)
}

pub fn is_internet_shortcut(path: &str) -> bool {
    Path::new(path)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("url"))
}

pub fn open_shell_shortcut(path: &str) -> anyhow::Result<()> {
    let path = std::path::absolute(path)?;
    anyhow::ensure!(
        path.is_file(),
        "ショートカットが見つかりません: {}",
        path.display()
    );
    let file = path.to_string_lossy().as_ref().to_wide_null_terminated();
    let verb = "open".to_wide_null_terminated();
    let mut execute = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
        lpVerb: PCWSTR::from_raw(verb.as_ptr()),
        lpFile: PCWSTR::from_raw(file.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)?;
        let _com_guard = CoUninitializeGuard;
        ShellExecuteExW(&mut execute).context("ショートカットを開けませんでした")?;
    }
    Ok(())
}

pub(crate) fn read_internet_shortcut(path: &str) -> anyhow::Result<String> {
    read_internet_shortcut_with_limit(path, 1024 * 1024)
}

pub(crate) fn read_internet_shortcut_with_limit(path: &str, max_bytes: usize) -> anyhow::Result<String> {
    use windows::Win32::Globalization::{
        MultiByteToWideChar, CP_ACP, MULTI_BYTE_TO_WIDE_CHAR_FLAGS,
    };

    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(max_bytes as u64 + 1)
        .read_to_end(&mut bytes)?;
    anyhow::ensure!(
        bytes.len() <= max_bytes,
        "インターネットショートカットを読み取れません: {path}"
    );
    if let Some(bytes) = bytes.strip_prefix(&[0xff, 0xfe]) {
        let chars = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect::<Vec<_>>();
        return Ok(String::from_utf16_lossy(&chars));
    }
    let bytes = match String::from_utf8(bytes) {
        Ok(contents) => return Ok(contents),
        Err(error) => error.into_bytes(),
    };
    let mut chars = vec![0; bytes.len()];
    let written = unsafe {
        MultiByteToWideChar(
            CP_ACP,
            MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0),
            &bytes,
            Some(&mut chars),
        )
    };
    if written == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(String::from_utf16_lossy(&chars[..written as usize]))
}

pub fn get_internet_shortcut_metadata(path: &str) -> anyhow::Result<LnkMetadata> {
    let contents = read_internet_shortcut(path)?;
    get_internet_shortcut_value(&contents, "URL")
        .and_then(|target| url::Url::parse(target).ok())
        .with_context(|| format!("インターネットショートカットのURLを読み取れません: {path}"))?;
    let icon = get_internet_shortcut_value(&contents, "IconFile")
        .and_then(|value| internet_shortcut_icon(Path::new(path), value))
        .unwrap_or_default();
    Ok(LnkMetadata {
        path: path.to_owned(),
        icon,
        icon_index: get_internet_shortcut_value(&contents, "IconIndex")
            .and_then(|index| index.parse().ok())
            .unwrap_or(0),
        has_arguments: false,
    })
}

fn internet_shortcut_icon(shortcut: &Path, value: &str) -> Option<String> {
    let expanded = expand_env_vars(value.trim_matches('"'));
    let path = Path::new(&expanded);
    if !path.extension().is_some_and(|ext| {
        ["ico", "exe", "dll"]
            .iter()
            .any(|allowed| ext.eq_ignore_ascii_case(allowed))
    }) {
        return None;
    }
    let path = if path.has_root()
        || matches!(path.components().next(), Some(Component::Prefix(_)))
    {
        path.to_path_buf()
    } else {
        std::path::absolute(shortcut).ok()?.parent()?.join(path)
    };
    // Ignore UNC, device paths and mapped network drives during import.
    match path.components().next() {
        Some(Component::Prefix(prefix))
            if path.is_absolute()
                && matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) =>
        {
            let root = format!("{}\\", prefix.as_os_str().to_string_lossy());
            let root = root.as_str().to_wide_null_terminated();
            let drive_type = unsafe { GetDriveTypeW(PCWSTR::from_raw(root.as_ptr())) };
            (drive_type != DRIVE_REMOTE).then(|| path.to_string_lossy().into_owned())
        }
        _ => None,
    }
}

pub(crate) fn get_internet_shortcut_value<'a>(contents: &'a str, key: &str) -> Option<&'a str> {
    contents
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .skip_while(|line| !line.eq_ignore_ascii_case("[InternetShortcut]"))
        .skip(1)
        .take_while(|line| !line.starts_with('['))
        .filter_map(|line| line.split_once('='))
        .find(|(name, _)| name.trim().eq_ignore_ascii_case(key))
        .map(|(_, value)| value.trim())
        .filter(|value| !value.is_empty())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SteamAppPathMetadata {
    pub app_id: u32,
    pub install_dir: Option<String>,
    pub name: Option<String>,
}

fn get_quoted_vdf_value(contents: &str, key: &str) -> Option<String> {
    contents.lines().find_map(|line| {
        let quoted: Vec<&str> = line.split('"').skip(1).step_by(2).collect();
        if quoted.len() >= 2 && quoted[0].eq_ignore_ascii_case(key) {
            Some(quoted[1].to_string())
        } else {
            None
        }
    })
}

fn parse_steam_appmanifest(contents: &str) -> Option<SteamAppPathMetadata> {
    let app_id = get_quoted_vdf_value(contents, "appid")?
        .parse::<u32>()
        .ok()?;
    Some(SteamAppPathMetadata {
        app_id,
        install_dir: get_quoted_vdf_value(contents, "installdir"),
        name: get_quoted_vdf_value(contents, "name"),
    })
}

fn get_steam_url_app_id(contents: &str) -> Option<u32> {
    let target = get_internet_shortcut_value(contents, "URL")?
        .replace('\\', "/")
        .to_ascii_lowercase();
    let id_and_args = target
        .strip_prefix("steam://rungameid/")
        .or_else(|| target.strip_prefix("steam://run/"))?;
    let end = id_and_args
        .find(|ch: char| !ch.is_ascii_digit())
        .unwrap_or(id_and_args.len());
    id_and_args[..end].parse().ok()
}

pub(crate) fn steam_shortcut_tracking_id(contents: &str) -> Option<u32> {
    let mut sections = 0;
    let mut urls = 0;
    let mut in_shortcut = false;
    for line in contents.trim_start_matches('\u{feff}').lines().map(str::trim) {
        if line.starts_with('[') {
            in_shortcut = line.eq_ignore_ascii_case("[InternetShortcut]");
            sections += usize::from(in_shortcut);
        } else if in_shortcut {
            if let Some((name, url)) = line.split_once('=') {
                if name.trim().eq_ignore_ascii_case("URL") {
                    if url.trim().chars().any(char::is_control) {
                        return None;
                    }
                    urls += 1;
                }
            }
        }
    }
    if sections != 1 || urls != 1 {
        return None;
    }
    get_steam_url_app_id(contents).filter(|id| *id > 0)
}

fn get_steamapps_dir_and_install_dir(path: &str) -> Option<(PathBuf, String)> {
    let normalized = path.replace('\\', "/");
    let parts: Vec<&str> = normalized
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    let sep = std::path::MAIN_SEPARATOR.to_string();

    for index in 0..parts.len() {
        if parts[index].eq_ignore_ascii_case("steamapps")
            && parts
                .get(index + 1)
                .is_some_and(|part| part.eq_ignore_ascii_case("common"))
            && parts.get(index + 2).is_some()
        {
            return Some((
                PathBuf::from(parts[..=index].join(&sep)),
                parts[index + 2].to_string(),
            ));
        }
    }

    None
}

pub fn parse_steam_library_paths(contents: &str) -> Vec<PathBuf> {
    contents
        .lines()
        .filter_map(|line| {
            let quoted: Vec<&str> = line.split('"').skip(1).step_by(2).collect();
            if quoted.len() >= 2 && quoted[0].eq_ignore_ascii_case("path") {
                let path_str = quoted[1].replace("\\\\", "\\");
                if !path_str.trim().is_empty() {
                    Some(PathBuf::from(path_str))
                } else {
                    None
                }
            } else {
                None
            }
        })
        .collect()
}

#[derive(Debug, PartialEq, Eq)]
pub enum SteamInstall {
    Matched(PathBuf),
    Ambiguous,
    Unmatched,
    Unavailable,
}

pub(super) fn safe_steam_install_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default().to_ascii_uppercase();
    !name.is_empty()
        && !name.ends_with([' ', '.'])
        && !name.chars().any(|ch| ch.is_control() || r#"<>:"/\|?*"#.contains(ch))
        && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        && !["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|suffix| {
                matches!(suffix, "1"|"2"|"3"|"4"|"5"|"6"|"7"|"8"|"9"|"¹"|"²"|"³")
            })
        })
}

fn steam_install_dir(steamapps: &Path, app_id: u32) -> std::io::Result<PathBuf> {
    use std::io::{Error, ErrorKind};
    let manifest = steamapps.join(format!("appmanifest_{app_id}.acf"));
    let contents = fs::read_to_string(manifest)?;
    let name = parse_steam_appmanifest(&contents)
        .filter(|metadata| metadata.app_id == app_id && app_id > 0)
        .and_then(|metadata| metadata.install_dir)
        .filter(|name| safe_steam_install_name(name))
        .ok_or_else(|| Error::new(ErrorKind::InvalidData, "Invalid Steam appmanifest"))?;
    let steamapps = steamapps.canonicalize()?;
    let common = steamapps.join("common").canonicalize()?;
    let install = common.join(name).canonicalize()?;
    if !common.starts_with(&steamapps) || common == steamapps
        || !install.starts_with(&common) || common == install || !install.is_dir()
    {
        return Err(Error::new(ErrorKind::InvalidData, "Steam install directory outside library"));
    }
    Ok(install)
}

pub fn find_steam_game_install_dir_in_libraries(app_id: u32, libraries: &[PathBuf]) -> SteamInstall {
    let mut found = None;
    let mut incomplete = false;
    for library in libraries {
        let steamapps = library.join("steamapps");
        if !steamapps.is_dir() {
            incomplete = true;
            continue;
        }
        match steam_install_dir(&steamapps, app_id) {
            Ok(path) => {
                if found.as_ref().is_some_and(|previous| *previous != path) {
                    return SteamInstall::Ambiguous;
                }
                found = Some(path);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                // A missing appmanifest is normal. A present manifest with a missing
                // install path cannot establish a unique, healthy installation.
                let manifest = steamapps.join(format!("appmanifest_{app_id}.acf"));
                incomplete |= !matches!(manifest.try_exists(), Ok(false));
            }
            Err(_) => incomplete = true,
        }
    }
    if incomplete {
        SteamInstall::Unavailable
    } else {
        found.map_or(SteamInstall::Unmatched, SteamInstall::Matched)
    }
}

fn steam_roots() -> Vec<PathBuf> {
    let mut root_candidates = Vec::new();

    #[cfg(windows)]
    {
        use winreg::enums::*;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(steam_key) = hkcu.open_subkey(r"Software\Valve\Steam") {
            if let Ok(steam_path) = steam_key.get_value::<String, _>("SteamPath") {
                root_candidates.push(PathBuf::from(steam_path));
            }
        }
        if let Ok(prog_files_x86) = std::env::var("ProgramFiles(x86)") {
            root_candidates.push(PathBuf::from(prog_files_x86).join("Steam"));
        }
        if let Ok(prog_files) = std::env::var("ProgramFiles") {
            root_candidates.push(PathBuf::from(prog_files).join("Steam"));
        }
    }
    root_candidates.push(PathBuf::from(r"C:\Program Files (x86)\Steam"));
    root_candidates.push(PathBuf::from(r"C:\Program Files\Steam"));

    let mut roots: Vec<_> = root_candidates.into_iter()
        .filter_map(|root| root.canonicalize().ok())
        .filter(|root| root.is_dir())
        .collect();
    roots.sort();
    roots.dedup();
    roots
}

pub fn steam_libraries() -> Vec<PathBuf> {
    let mut all_libraries = Vec::new();
    for root in steam_roots() {
        if !root.is_dir() {
            continue;
        }
        if !all_libraries.contains(&root) {
            all_libraries.push(root.clone());
        }
        let vdf_path = root.join("steamapps").join("libraryfolders.vdf");
        if let Ok(contents) = fs::read_to_string(&vdf_path) {
            for lib in parse_steam_library_paths(&contents) {
                if !all_libraries.contains(&lib) {
                    all_libraries.push(lib);
                }
            }
        }
    }

    all_libraries
}

pub fn find_steam_game_install_dir(app_id: u32) -> SteamInstall {
    find_steam_game_install_dir_in_libraries(app_id, &steam_libraries())
}


pub(super) fn file_digest(path: &Path, expected_size: u64) -> anyhow::Result<ring::digest::Digest> {
    let mut file = fs::File::open(path)?;
    let mut hash = ring::digest::Context::new(&ring::digest::SHA256);
    let mut buffer = vec![0; 128 * 1024];
    let mut total = 0;
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        anyhow::ensure!(total <= expected_size, "DMM executable changed");
        hash.update(&buffer[..n]);
    }
    anyhow::ensure!(total == expected_size, "DMM executable changed");
    Ok(hash.finish())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SteamLaunch {
    pub registered_executable: PathBuf,
    pub app_id: u32,
    pub executable: PathBuf,
    pub client: PathBuf,
}

fn installed_app_ids(steamapps: &Path) -> impl Iterator<Item = u32> {
    fs::read_dir(steamapps).into_iter().flatten().flatten().filter_map(|entry| {
        let name = entry.file_name();
        name.to_str()?.strip_prefix("appmanifest_")?.strip_suffix(".acf")?.parse().ok()
    })
}

fn steam_client_root() -> Option<PathBuf> {
    let mut clients = steam_roots().into_iter().filter(|root| root.join("steam.exe").is_file());
    let root = clients.next()?;
    clients.next().is_none().then_some(root)
}

pub(crate) fn steam_standard_executable(app_id: u32, install: &Path) -> Option<PathBuf> {
    let client = steam_client_root()?;
    if !super::steam_appinfo::without_user_override(&client, app_id).ok()? {
        return None;
    }
    let value = super::steam_appinfo::cached_executable(&client, app_id).ok()??;
    super::steam_appinfo::executable_in(install, &value)
}

pub(crate) fn steamapps_ancestor(executable: &Path) -> Option<&Path> {
    executable.ancestors().find(|ancestor| {
        ancestor.file_name().is_some_and(|part| part.eq_ignore_ascii_case("common"))
            && ancestor.parent().and_then(Path::file_name).is_some_and(|part| part.eq_ignore_ascii_case("steamapps"))
    })?.parent()
}

fn copied_steam_executable(
    registered: &Path,
    libraries: &[PathBuf],
    options: Vec<(u32, String)>,
) -> Option<(u32, PathBuf)> {
    let name = registered.file_name()?;
    let size = registered.metadata().ok()?.len();
    let mut digest = None;
    let mut matched = None;
    for (id, value) in options {
        if !Path::new(&value).file_name().is_some_and(|file| file.eq_ignore_ascii_case(name)) {
            continue;
        }
        let SteamInstall::Matched(install) = find_steam_game_install_dir_in_libraries(id, libraries) else {
            return None;
        };
        let candidate = super::steam_appinfo::executable_in(&install, &value)?;
        if candidate.metadata().ok()?.len() != size {
            continue;
        }
        let expected = match &digest {
            Some(hash) => hash,
            None => digest.insert(file_digest(registered, size).ok()?),
        };
        if file_digest(&candidate, size).ok()?.as_ref() != expected.as_ref() {
            continue;
        }
        if matched.is_some() {
            return None;
        }
        matched = Some((id, candidate));
    }
    matched
}

pub(crate) fn resolve_steam_launch(registered: &Path) -> Option<SteamLaunch> {
    let registered = registered.canonicalize().ok()?;
    if !registered.extension()?.eq_ignore_ascii_case("exe") || !registered.is_file() {
        return None;
    }
    let client = steam_client_root()?;
    let locations = fs::read_to_string(client.join("steamapps").join("libraryfolders.vdf")).ok()?;
    let mut libraries = parse_steam_library_paths(&locations);
    if libraries.is_empty() || libraries.iter().any(|root| !root.is_absolute()) {
        return None;
    }
    libraries.push(client.clone());
    let copied = if steamapps_ancestor(&registered).is_none() {
        let mut ids = std::collections::BTreeSet::new();
        for library in &libraries {
            for entry in fs::read_dir(library.join("steamapps")).ok()? {
                let name = entry.ok()?.file_name();
                if let Some(id) = name.to_str()?.strip_prefix("appmanifest_")
                    .and_then(|name| name.strip_suffix(".acf"))
                {
                    ids.insert(id.parse().ok()?);
                }
            }
        }
        let options = super::steam_appinfo::installed_executables(&client, ids).ok()?;
        Some(copied_steam_executable(&registered, &libraries, options)?)
    } else {
        None
    };
    let executable = copied.as_ref().map_or(&registered, |(_, path)| path);
    let steamapps = steamapps_ancestor(executable)?;
    if !libraries.iter().any(|root| root.join("steamapps").canonicalize().ok().as_deref() == Some(steamapps)) {
        return None;
    }
    let mut matching = installed_app_ids(steamapps).filter(|id| {
        steam_install_dir(steamapps, *id).is_ok_and(|directory| executable.starts_with(directory))
    });
    let app_id = matching.next()?;
    if matching.next().is_some() || copied.as_ref().is_some_and(|(id, _)| *id != app_id) {
        return None;
    }
    let SteamInstall::Matched(install) = find_steam_game_install_dir_in_libraries(app_id, &libraries) else {
        return None;
    };
    let standard = super::steam_appinfo::cached_executable(&client, app_id).ok()??;
    if super::steam_appinfo::executable_in(&install, &standard)? != *executable ||
        !super::steam_appinfo::without_user_override(&client, app_id).ok()?
    {
        return None;
    }
    Some(SteamLaunch {
        app_id,
        executable: executable.clone(),
        registered_executable: registered,
        client,
    })
}

fn prepare_generated_steam_shortcut(config: &Path, app_id: u32) -> anyhow::Result<PathBuf> {
    use crate::infrastructure::util::atomic_move_replace;
    use std::io::Write;
    anyhow::ensure!(app_id > 0, "Invalid Steam AppID");
    fs::create_dir_all(config)?;
    let root = config.canonicalize()?;
    let mut directory = root.clone();
    for segment in ["shortcuts", "steam"] {
        let child = directory.join(segment);
        match fs::create_dir(&child) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error.into()),
        }
        let actual = child.canonicalize()?;
        anyhow::ensure!(actual == child && actual.is_dir(), "Invalid Steam shortcut directory");
        directory = actual;
    }
    let destination = directory.join(format!("{app_id}.url"));
    let contents = format!("[InternetShortcut]\r\nURL=steam://rungameid/{app_id}\r\n");
    let valid = || {
        fs::symlink_metadata(&destination).is_ok_and(|meta| meta.is_file() && meta.len() == contents.len() as u64)
            && destination.canonicalize().ok().as_ref() == Some(&destination)
            && fs::read(&destination).is_ok_and(|current| current == contents.as_bytes())
    };
    if !valid() {
        if let Ok(metadata) = fs::symlink_metadata(&destination) {
            anyhow::ensure!(metadata.is_file() && destination.canonicalize()? == destination, "Invalid generated shortcut");
        }
        let temporary = directory.join(format!(".{}-{}.tmp", app_id, uuid::Uuid::new_v4()));
        let written = (|| -> anyhow::Result<()> {
            let mut file = fs::OpenOptions::new().create_new(true).write(true).open(&temporary)?;
            file.write_all(contents.as_bytes())?;
            file.sync_all()?;
            drop(file);
            atomic_move_replace(&temporary, &destination)
        })();
        if let Err(error) = written {
            let _ = fs::remove_file(&temporary);
            return Err(error);
        }
    }
    anyhow::ensure!(valid(), "Generated Steam shortcut changed before launch");
    Ok(destination)
}

#[cfg(windows)]
pub(crate) fn steam_handler_matches(client: &Path) -> bool {
    use windows::{core::{PCWSTR, PWSTR}, Win32::UI::Shell::{AssocQueryStringW, ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE}};
    let scheme = "steam".to_wide_null_terminated();
    let mut buffer = vec![0u16; 32_768];
    let mut length = buffer.len() as u32;
    let result = unsafe {
        AssocQueryStringW(ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE, PCWSTR::from_raw(scheme.as_ptr()),
            PCWSTR::null(), PWSTR::from_raw(buffer.as_mut_ptr()), &mut length)
    };
    if result.0 != 0 {
        return false;
    }
    let Some(end) = buffer.iter().position(|character| *character == 0) else { return false };
    let Ok(executable) = String::from_utf16(&buffer[..end]) else { return false };
    std::fs::canonicalize(executable).ok().zip(client.join("steam.exe").canonicalize().ok())
        .is_some_and(|(handler, expected)| handler == expected)
}

pub(crate) fn open_generated_steam_shortcut(config: &Path, client: &Path, app_id: u32) -> anyhow::Result<()> {
    anyhow::ensure!(steam_handler_matches(client), "STORE_LAUNCHER_UNAVAILABLE");
    let destination = prepare_generated_steam_shortcut(config, app_id)?;
    let path = destination.to_str().context("Invalid shortcut path encoding")?;
    let path = path.strip_prefix(r"\\?\").filter(|path| path.as_bytes().get(1) == Some(&b':')).unwrap_or(path);
    open_shell_shortcut(path)
}

pub(crate) fn store_import_directories() -> Vec<PathBuf> {
    store_import_directories_with_dmm().0
}

pub(crate) fn store_import_directories_with_dmm() -> (Vec<PathBuf>, super::dmm_shortcut::DmmInstallations) {
    let mut directories = std::collections::BTreeSet::new();
    for library in steam_libraries() {
        let steamapps = library.join("steamapps");
        let Ok(entries) = fs::read_dir(&steamapps) else { continue };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(app_id) = name.to_str()
                .and_then(|name| name.strip_prefix("appmanifest_"))
                .and_then(|name| name.strip_suffix(".acf"))
                .and_then(|id| id.parse::<u32>().ok()) else { continue };
            if let Ok(directory) = steam_install_dir(&steamapps, app_id) {
                directories.insert(directory);
            }
        }
    }
    let dmm = super::dmm_shortcut::DmmInstallations::read_current();
    directories.extend(dmm.directories());
    (directories.into_iter().collect(), dmm)
}

pub(crate) use super::dmm_shortcut::read_dmm_install_dirs;

pub fn get_steam_app_metadata_by_path(path: &str) -> Option<SteamAppPathMetadata> {
    if is_internet_shortcut(path) {
        return read_internet_shortcut(path)
            .ok()
            .and_then(|contents| get_steam_url_app_id(&contents))
            .map(|app_id| SteamAppPathMetadata {
                app_id,
                install_dir: None,
                name: None,
            });
    }

    let (steamapps_dir, install_dir) = get_steamapps_dir_and_install_dir(path)?;
    let install_dir_normalized = normalize(&install_dir);

    let manifests = fs::read_dir(steamapps_dir).ok()?;
    for entry in manifests.flatten() {
        let path = entry.path();
        let filename = path.file_name()?.to_string_lossy().to_lowercase();
        if !filename.starts_with("appmanifest_") || !filename.ends_with(".acf") {
            continue;
        }

        let Ok(contents) = fs::read_to_string(path) else {
            continue;
        };
        let Some(metadata) = parse_steam_appmanifest(&contents) else {
            continue;
        };
        if metadata
            .install_dir
            .as_deref()
            .map(|dir| normalize(dir) == install_dir_normalized)
            .unwrap_or(false)
        {
            return Some(metadata);
        }
    }

    None
}

pub fn get_steam_thumbnail_candidate_urls(app_id: u32) -> Vec<String> {
    vec![
        format!(
            "https://cdn.cloudflare.steamstatic.com/steam/apps/{app_id}/library_600x900_2x.jpg"
        ),
        format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{app_id}/library_600x900.jpg"),
        format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{app_id}/capsule_616x353.jpg"),
        format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{app_id}/header.jpg"),
    ]
}

#[derive(Deserialize)]
struct SteamAppDetailsEntry {
    #[serde(default)]
    success: bool,
    data: Option<SteamAppDetailsData>,
}

#[derive(Deserialize)]
struct SteamAppDetailsData {
    header_image: Option<String>,
    capsule_image: Option<String>,
    capsule_imagev5: Option<String>,
}

fn parse_steam_app_details_thumbnail_urls(body: &[u8], app_id: u32) -> anyhow::Result<Vec<String>> {
    let payload: HashMap<String, SteamAppDetailsEntry> = serde_json::from_slice(body)?;
    let entry = payload
        .get(&app_id.to_string())
        .context("Steam app details response did not contain the requested app")?;
    if !entry.success {
        return Err(anyhow::anyhow!(
            "Steam app details reported an unsuccessful response"
        ));
    }
    let data = entry
        .data
        .as_ref()
        .context("Steam app details response did not contain app data")?;

    let mut urls = Vec::new();
    for url in [
        data.header_image.as_ref(),
        data.capsule_image.as_ref(),
        data.capsule_imagev5.as_ref(),
    ]
    .into_iter()
    .flatten()
    {
        if !url.trim().is_empty() && !urls.contains(url) {
            urls.push(url.clone());
        }
    }
    if urls.is_empty() {
        return Err(anyhow::anyhow!(
            "Steam app details response did not contain thumbnail URLs"
        ));
    }

    Ok(urls)
}

fn get_steam_app_id_from_thumbnail_candidates(candidates: &[String]) -> Option<u32> {
    candidates.iter().find_map(|candidate| {
        let url = url::Url::parse(candidate).ok()?;
        if !url.host_str().is_some_and(|host| {
            let host = host.to_ascii_lowercase();
            host == "steamstatic.com" || host.ends_with(".steamstatic.com")
        }) {
            return None;
        }
        let segments = url.path_segments()?.collect::<Vec<_>>();
        segments.windows(3).find_map(|window| {
            (window[0].eq_ignore_ascii_case("steam") && window[1].eq_ignore_ascii_case("apps"))
                .then(|| window[2].parse::<u32>().ok())
                .flatten()
        })
    })
}

fn expand_env_vars(path: &str) -> String {
    use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
    let input = path.to_wide_null_terminated();
    let mut buffer: Vec<u16> = vec![0; 261];
    unsafe {
        let size = ExpandEnvironmentStringsW(PCWSTR::from_raw(input.as_ptr()), Some(&mut buffer));
        if size > 261 {
            buffer = vec![0; size as usize];
            ExpandEnvironmentStringsW(PCWSTR::from_raw(input.as_ptr()), Some(&mut buffer));
        }
        PCWSTR::from_raw(buffer.as_ptr())
            .to_string()
            .unwrap_or_else(|_| path.to_string())
    }
}

pub fn get_lnk_metadatas(lnk_file_paths: Vec<&str>) -> anyhow::Result<HashMap<&str, LnkMetadata>> {
    let (url_paths, lnk_paths): (Vec<_>, Vec<_>) = lnk_file_paths
        .into_iter()
        .partition(|path| is_internet_shortcut(path));
    let mut metadatas = HashMap::new();
    for path in url_paths {
        metadatas.insert(path, get_internet_shortcut_metadata(path)?);
    }
    if lnk_paths.is_empty() {
        return Ok(metadatas);
    }

    unsafe {
        CoInitialize(None)?;
        let _com_guard = CoUninitializeGuard;

        let mut target_path = vec![0; 32768];
        let mut icon_path = vec![0; 32768];

        for file_path in lnk_paths {
            if file_path.to_ascii_lowercase().ends_with(".lnk") {
                let shell_link: IShellLinkW =
                    CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;

                let persist_file: IPersistFile = ComInterface::cast(&shell_link)?;
                persist_file.Load(
                    PCWSTR::from_raw(file_path.to_wide_null_terminated().as_ptr()),
                    STGM_READ,
                )?;

                shell_link.GetPath(&mut target_path, &mut WIN32_FIND_DATAW::default(), 0)?;
                let path = expand_env_vars(&PCWSTR::from_raw(target_path.as_ptr()).to_string()?);

                let mut arguments = [0; 2];
                let has_arguments = shell_link.GetArguments(&mut arguments).is_err() || arguments[0] != 0;
                let mut icon_index = 0i32;
                // IconLocation is optional. An unreadable icon does not invalidate the launch target.
                icon_path[0] = 0;
                let icon = match shell_link.GetIconLocation(&mut icon_path, &mut icon_index) {
                    Ok(()) => expand_env_vars(
                        &PCWSTR::from_raw(icon_path.as_ptr())
                            .to_string()
                            .unwrap_or_default(),
                    ),
                    Err(_) => String::new(),
                };

                metadatas.insert(
                    file_path,
                    LnkMetadata {
                        path,
                        icon,
                        icon_index,
                        has_arguments,
                    },
                );
            } else {
                return Err(anyhow::anyhow!("{} is not a shortcut", file_path));
            }
        }
    }
    Ok(metadatas)
}

pub fn get_most_probable_game_candidate(
    cache: &AllGameCache,
    filepath: String,
) -> anyhow::Result<Option<(AllGameCacheOne, String)>> {
    Ok(get_game_candidates_by_exe_path(cache, &filepath, 0.8, 1)?
        .into_iter()
        .next()
        .map(|candidate| (candidate, filepath)))
}

pub fn get_game_candidates_by_exe_path(
    cache: &AllGameCache,
    filepath: &str,
    threshold: f32,
    candidate_limit: usize,
) -> anyhow::Result<AllGameCache> {
    let folder_name = |p: &Path| p.file_name().map(|name| normalize(&name.to_string_lossy()));
    let dir = Path::new(filepath).parent();
    let parent = dir
        .and_then(folder_name)
        .ok_or_else(|| anyhow::anyhow!("can not get parent"))?;
    let grandparent = dir.and_then(Path::parent).and_then(folder_name);
    let filename = normalize(
        &get_file_name_without_extension(filepath)
            .ok_or_else(|| anyhow::anyhow!("can not get filename"))?,
    );
    if not_game_strictly(&filename) {
        return Ok(vec![]);
    }

    let match_folders = !is_internet_shortcut(filepath);
    let skip_file = is_engine_name(&filename) || matches!(filename.as_str(), "game" | "start");
    let filename = remove_word(&filename);
    // Steam版の英語フォルダ名は旧PC版の副題に一致するため、通常の部分一致より先に判定する。
    let folder_id = if parent == "witch on the holy night"
        && grandparent.as_deref() == Some("common")
        && Path::new(filepath).file_name().is_some_and(|name| name.eq_ignore_ascii_case("WoH.exe"))
        && steamapps_ancestor(Path::new(filepath)).is_some()
    {
        Some(35045)
    } else {
        get_path_specific_game_id(grandparent.as_deref(), &parent).filter(|_| match_folders)
    };
    // ファイル名が略称でも、同じ題名で始まる正式名のフォルダがあれば通常の照合を優先する。
    let names_edition = |dir: &str| {
        dir.len() > filename.len()
            && dir.starts_with(&filename)
            && cache.iter().any(|game| game.gamename == dir)
    };
    let file_ids = EQUALLY_FILENAME_GAME_ID_PAIR
        .into_iter()
        .filter_map(|(name, id)| (name == filename).then_some(id))
        .filter(|_| {
            !(match_folders
                && (names_edition(&parent) || grandparent.as_deref().is_some_and(names_edition)))
        });
    for id in folder_id.into_iter().chain(file_ids) {
        if let Some(game) = cache.iter().find(|game| game.id == id) {
            return Ok(vec![game.clone()]);
        }
    }

    if candidate_limit == 0 {
        return Ok(vec![]);
    }

    let terms = [
        (!skip_file).then_some(filename.as_str()),
        match_folders.then_some(parent.as_str()),
        grandparent.as_deref().filter(|_| match_folders),
    ];
    let exact = terms.map(Option::unwrap_or_default);
    let games = cache.iter().filter(|g| !IGNORE_GAME_ID.contains(&g.id));

    // 自動登録では最初の満点が勝つ。巨大な入力は f32 の丸めで非一致でも満点になり得る。
    const EXACT_LIMIT: usize = 1 << f32::MANTISSA_DIGITS;
    if candidate_limit == 1 && threshold < 1.0 && exact.iter().all(|s| s.len() < EXACT_LIMIT) {
        for game in games.clone().take_while(|g| g.gamename.len() < EXACT_LIMIT) {
            if !game.gamename.is_empty() && exact.contains(&game.gamename.as_str()) {
                return Ok(vec![game.clone()]);
            }
        }
    }

    let scorers: Vec<_> = terms.into_iter().flatten().map(scorer).collect();
    let mut cutoff = threshold;
    let mut matches = Vec::new();
    for game in games {
        let mut score = 0.0f32;
        for compare in &scorers {
            score = score.max(compare(&game.gamename, cutoff.max(score)));
        }
        if score > cutoff {
            matches.push((game, score));
            // 上位候補が揃ったら同点の先着順を維持し、後続の比較の下限を上げる。
            if matches.len() == candidate_limit.saturating_mul(2) {
                matches.sort_by(|a, b| b.1.total_cmp(&a.1));
                matches.truncate(candidate_limit);
                cutoff = matches[candidate_limit - 1].1;
            }
        }
    }
    if matches.is_empty() {
        // 部分一致は従来どおり除外IDも対象。ファイルと親の両方に一致したら両方を残す。
        for game in cache {
            if filename.len() > 5 && game.gamename.contains(&filename) {
                matches.push((game, filename.len() as f32));
            }
            if match_folders && parent.len() > 5 && game.gamename.contains(&parent) {
                matches.push((game, parent.len() as f32));
            }
        }
    }
    matches.sort_by(|a, b| b.1.total_cmp(&a.1));
    matches.truncate(candidate_limit);
    Ok(matches.into_iter().map(|(game, _)| game.clone()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collection_image_dirs_keep_the_registered_paths_for_each_game() {
        let root = TempDir::new("collection-images");
        let dirs = CollectionImageDirs::prepare(&root.0);
        for id in [1, 42000] {
            let game = Id::new(id);
            let name = format!("{id}.png");
            for (path, folder) in [
                (dirs.icon(&game), "game-icons"),
                (dirs.thumbnail(&game), "thumbnails"),
            ] {
                let dir = root.0.join(folder);
                assert!(dir.is_dir());
                assert_eq!(Path::new(&path), dir.join(&name));
            }
        }
    }

    // ========================================
    // not_game のテスト
    // ========================================
    #[test]
    fn test_not_game_returns_true_for_installer() {
        // Arrange & Act & Assert
        assert!(not_game_strictly("インストール"));
        assert!(not_game_strictly("アンインストール"));
        assert!(not_game_strictly("install"));
        assert!(not_game_strictly("uninstall"));
    }

    #[test]
    fn test_not_game_returns_true_for_manual() {
        assert!(not_game_strictly("マニュアル"));
        assert!(not_game_strictly("はじめに"));
        assert!(not_game_strictly("サポート"));
    }

    #[test]
    fn test_not_game_returns_false_for_game() {
        assert!(!not_game_strictly("game"));
        assert!(!not_game_strictly("start"));
        assert!(!not_game_strictly("サクラノ詩"));
    }

    #[test]
    fn test_not_game_case_insensitive() {
        // 大文字小文字を区別しない
        assert!(not_game_strictly("INSTALL"));
        assert!(not_game_strictly("Install"));
    }

    // ========================================
    // remove_word のテスト
    // ========================================
    #[test]
    fn test_remove_word_removes_launch_suffix() {
        assert_eq!(remove_word("ゲームを起動"), "ゲーム");
        assert_eq!(remove_word("ゲームの起動"), "ゲーム");
    }

    #[test]
    fn test_remove_word_removes_brackets() {
        assert_eq!(remove_word("「タイトル」"), "タイトル");
    }

    #[test]
    fn test_remove_word_removes_dl_suffix() {
        assert_eq!(remove_word("ゲームダウンロード版"), "ゲーム");
        assert_eq!(remove_word("ゲームDL版"), "ゲーム");
    }

    #[test]
    fn test_remove_word_no_change() {
        assert_eq!(remove_word("普通のゲーム名"), "普通のゲーム名");
    }

    // ========================================
    // normalize のテスト
    // ========================================
    #[test]
    fn test_normalize_fullwidth_to_halfwidth() {
        // 全角英字→半角
        assert_eq!(normalize("ＡＢＣＤ"), "abcd");
        assert_eq!(normalize("ａｂｃｄ"), "abcd");
    }

    #[test]
    fn test_normalize_fullwidth_numbers() {
        // 全角数字→半角
        assert_eq!(normalize("１２３"), "123");
    }

    #[test]
    fn test_normalize_mixed() {
        assert_eq!(normalize("Ｈｅｌｌｏ１２３"), "hello123");
    }

    #[test]
    fn test_normalize_japanese_unchanged() {
        // 日本語はそのまま
        assert_eq!(normalize("こんにちは"), "こんにちは");
    }

    // ========================================
    // get_file_name_without_extension のテスト
    // ========================================
    #[test]
    fn test_get_filename_windows_path() {
        let result = get_file_name_without_extension("C:\\Games\\Game.exe");
        assert_eq!(result, Some("Game".to_string()));
    }

    #[test]
    fn test_get_filename_unix_path() {
        let result = get_file_name_without_extension("/home/user/game.exe");
        assert_eq!(result, Some("game".to_string()));
    }

    #[test]
    fn test_get_filename_no_extension() {
        let result = get_file_name_without_extension("README");
        assert_eq!(result, Some("README".to_string()));
    }

    #[test]
    fn test_get_filename_multiple_dots() {
        let result = get_file_name_without_extension("game.v1.2.exe");
        assert_eq!(result, Some("game.v1.2".to_string()));
    }

    // ========================================
    // インターネットショートカットのテスト
    // ========================================
    #[test]
    fn internet_shortcut_reads_windows_unicode_and_steam_metadata() {
        let directory = TempDir::new("internet-shortcut");
        let shortcut = directory.0.join("作品名.URL");
        let contents = "[InternetShortcut]\r\nurl = steam://rungameid/3101040\r\nIconFile = C:\\ゲーム\\作品名.ico\r\n";
        let utf16: Vec<u8> = [0xff, 0xfe]
            .into_iter()
            .chain(contents.encode_utf16().flat_map(u16::to_le_bytes))
            .collect();
        fs::write(&shortcut, utf16).unwrap();
        let path = shortcut.to_str().unwrap();

        let metadata = get_lnk_metadatas(vec![path]).unwrap();
        assert_eq!(metadata[path].path, path);
        assert_eq!(metadata[path].icon, "C:\\ゲーム\\作品名.ico");
        assert_eq!(
            get_steam_app_metadata_by_path(path).unwrap().app_id,
            3101040
        );
    }

    #[test]
    fn internet_shortcut_requires_a_target_in_its_own_section() {
        let directory = TempDir::new("internet-shortcut-target");
        let shortcut = directory.0.join("game.url");
        let path = shortcut.to_str().unwrap();
        fs::write(&shortcut, "\u{feff}[InternetShortcut]\nURL=https://example.com").unwrap();
        assert_eq!(get_internet_shortcut_metadata(path).unwrap().icon, "");

        fs::write(&shortcut, "[InternetShortcut]\n[Other]\nURL=https://example.com").unwrap();
        assert!(get_internet_shortcut_metadata(path).is_err());
    }

    #[test]
    fn internet_shortcut_resolves_relative_icons_without_using_unc_paths() {
        let shortcut = Path::new(r"C:\Games\game.url");
        assert_eq!(
            internet_shortcut_icon(shortcut, r"icons\game.ico").as_deref(),
            Some(r"C:\Games\icons\game.ico")
        );
        assert_eq!(
            internet_shortcut_icon(shortcut, r"\\server\share\game.ico"),
            None
        );
    }

    #[test]
    fn internet_shortcut_matching_uses_its_filename() {
        let games = vec![AllGameCacheOne::new(1, "starlight".into())];
        assert!(get_most_probable_game_candidate(
            &games,
            "C:/Games/Starlight/Support.url".to_string(),
        )
        .unwrap()
        .is_none());
        assert_eq!(
            get_most_probable_game_candidate(&games, "C:/Desktop/Starlight.URL".to_string())
                .unwrap()
                .map(|(game, _)| game.id),
            Some(1)
        );
    }

    #[test]
    fn test_parse_steam_library_paths() {
        let contents = r#"
"libraryfolders"
{
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
		"label"		""
	}
	"1"
	{
		"path"		"E:\\SteamLibrary"
		"label"		""
	}
}
"#;
        let paths = parse_steam_library_paths(contents);
        assert_eq!(paths.len(), 2);
        assert_eq!(paths[0], PathBuf::from(r"C:\Program Files (x86)\Steam"));
        assert_eq!(paths[1], PathBuf::from(r"E:\SteamLibrary"));
    }

    #[test]
    fn generated_steam_shortcut_is_reused_and_repairs_corruption() {
        let temp = TempDir::new("steam-generated-shortcut");
        let path = prepare_generated_steam_shortcut(&temp.0, 42).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "[InternetShortcut]\r\nURL=steam://rungameid/42\r\n");
        assert_eq!(prepare_generated_steam_shortcut(&temp.0, 42).unwrap(), path);
        fs::write(&path, "broken").unwrap();
        assert_eq!(prepare_generated_steam_shortcut(&temp.0, 42).unwrap(), path);
        assert_eq!(steam_shortcut_tracking_id(&read_internet_shortcut(path.to_str().unwrap()).unwrap()), Some(42));
        assert!(prepare_generated_steam_shortcut(&temp.0, 0).is_err());
    }

    #[test]
    fn steam_copy_requires_one_standard_body_with_matching_name_size_and_content() {
        let temp = TempDir::new("steam-copy");
        let library = temp.0.join("Steam");
        let steamapps = library.join("steamapps");
        let libraries = [library];
        let registered = temp.0.join("Game.exe");
        fs::write(&registered, b"game").unwrap();
        let install = |id: u32| {
            let dir = steamapps.join(format!("common/Title{id}/bin"));
            fs::create_dir_all(&dir).unwrap();
            fs::write(steamapps.join(format!("appmanifest_{id}.acf")),
                format!("\"appid\" \"{id}\"\n\"installdir\" \"Title{id}\"")).unwrap();
            dir.join("Game.exe")
        };
        let first = install(42);
        let second = install(77);
        let resolve = || copied_steam_executable(&registered, &libraries, vec![
            (42, "bin/Game.exe".into()), (77, "bin/Game.exe".into()),
        ]);
        fs::write(&first, b"fake").unwrap();
        fs::write(&second, b"longer").unwrap();
        assert!(resolve().is_none());
        fs::write(&first, b"game").unwrap();
        assert_eq!(resolve(), Some((42, first.canonicalize().unwrap())));
        assert!(copied_steam_executable(&registered, &libraries, vec![(42, "Other.exe".into())]).is_none());
        fs::write(&second, b"game").unwrap();
        assert!(resolve().is_none());
    }

    #[test]
    #[ignore = "checks a temporary copy of a local Steam EXE without launching it"]
    fn inspect_local_steam_copy_without_launching() {
        let temp = TempDir::new("steam-copy-local");
        let libraries = steam_libraries();
        let original = libraries.iter()
            .flat_map(|root| installed_app_ids(&root.join("steamapps")))
            .filter_map(|id| {
                let SteamInstall::Matched(dir) = find_steam_game_install_dir_in_libraries(id, &libraries) else {
                    return None;
                };
                let body = steam_standard_executable(id, &dir)?;
                let launch = resolve_steam_launch(&body)?;
                Some((body.metadata().ok()?.len(), launch))
            })
            .min_by_key(|(size, _)| *size).expect("one eligible Steam game").1;
        let copy = temp.0.join(original.executable.file_name().unwrap());
        fs::copy(&original.executable, &copy).unwrap();
        let launch = resolve_steam_launch(&copy).expect("verified copy");
        assert_eq!(launch.app_id, original.app_id);
        assert_eq!(launch.executable, original.executable);
        assert_eq!(launch.registered_executable, copy.canonicalize().unwrap());
        assert_ne!(launch.executable, launch.registered_executable);
        let shortcut = prepare_generated_steam_shortcut(&temp.0, launch.app_id).unwrap();
        assert_eq!(steam_shortcut_tracking_id(&fs::read_to_string(shortcut).unwrap()), Some(launch.app_id));
    }

    #[test]
    #[ignore = "reads the current Windows Steam installation without launching or editing games"]
    fn inspect_local_steam_launch_equivalence() {
        let client = steam_client_root().expect("one Steam client");
        let libraries = steam_libraries();
        let ids: std::collections::BTreeSet<_> = libraries.iter()
            .flat_map(|root| installed_app_ids(&root.join("steamapps"))).collect();
        assert!(!ids.is_empty());
        println!("Steam protocol handler matches cache client: {}", steam_handler_matches(&client));
        let mut ready = 0;
        for id in &ids {
            let result = match super::super::steam_appinfo::cached_executable(&client, *id) {
                Ok(Some(exe)) => match find_steam_game_install_dir_in_libraries(*id, &libraries) {
                    SteamInstall::Matched(install) => match super::super::steam_appinfo::executable_in(&install, &exe) {
                        Some(exe) if resolve_steam_launch(&exe).is_some_and(|launch| launch.app_id == *id) => {
                            ready += 1;
                            "verified equivalent"
                        }
                        Some(_) => "user settings or install identity unverified",
                        None => "standard executable unavailable",
                    },
                    _ => "install identity unavailable",
                },
                Ok(None) => "nonstandard launch",
                Err(_) => "cache record unavailable or invalid",
            };
            println!("Steam AppID {id}: {result}");
        }
        println!("Steam local equivalence: {ready}/{} apps", ids.len());
    }

    #[test]
    #[ignore = "opens one user-selected installed game through the official Steam client"]
    fn windows_generated_steam_shortcut_starts_verified_process() {
        use sysinfo::{ProcessExt, System, SystemExt};
        let id: u32 = std::env::var("LAUNCHERG_SMOKE_STEAM_APPID").expect("selected test AppID")
            .parse().expect("numeric test AppID");
        let SteamInstall::Matched(install) = find_steam_game_install_dir(id) else {
            panic!("test title needs a verified installation");
        };
        let path = steam_standard_executable(id, &install).expect("test title needs a standard EXE");
        let matched = resolve_steam_launch(&path).expect("test title needs equivalent launch");
        assert_eq!(matched.app_id, id);
        let mut system = System::new();
        let is_running = |system: &mut System| {
            system.refresh_processes();
            system.processes().values().any(|process| process.exe().canonicalize().ok().as_ref() == Some(&path))
        };
        assert!(!is_running(&mut system), "test title is already running");
        let config = TempDir::new("steam-runtime-smoke");
        open_generated_steam_shortcut(&config.0, &matched.client, id).expect("official shortcut was not accepted");
        let start = std::time::Instant::now();
        while start.elapsed() < std::time::Duration::from_secs(40) {
            if is_running(&mut system) {
                println!("AppID {id}: verified game process observed in {:.1}s", start.elapsed().as_secs_f64());
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        panic!("Windows accepted the shortcut, but the Steam game process was not observed");
    }

    #[test]
    fn test_find_steam_game_install_dir() {
        let temp_dir = TempDir::new("steam-game-install-dir");
        let steam_dir = temp_dir.0.join("Steam");
        let steamapps = steam_dir.join("steamapps");
        let common = steamapps.join("common").join("MyGame");
        fs::create_dir_all(&common).unwrap();

        let manifest = steamapps.join("appmanifest_12345.acf");
        fs::write(
            &manifest,
            r#"
"AppState"
{
    "appid"     "12345"
    "installdir"        "MyGame"
}
"#,
        )
        .unwrap();

        let library_paths = vec![steam_dir.clone()];
        let install_dir = find_steam_game_install_dir_in_libraries(12345, &library_paths);
        assert_eq!(install_dir, SteamInstall::Matched(common.canonicalize().unwrap()));
    }

    #[test]
    fn steam_install_rejects_invalid_and_ambiguous_manifests() {
        let temp = TempDir::new("steam-strict-install-dirs");
        let libraries = [temp.0.join("A"), temp.0.join("B")];
        let manifest = |library: &Path, id, name| {
            let steamapps = library.join("steamapps");
            fs::create_dir_all(steamapps.join("common/Game")).unwrap();
            fs::write(steamapps.join("appmanifest_42.acf"),
                format!("\"appid\" \"{id}\"\n\"installdir\" \"{name}\"")).unwrap();
        };
        manifest(&libraries[0], 99, "Game");
        assert_eq!(find_steam_game_install_dir_in_libraries(42, &libraries[..1]), SteamInstall::Unavailable);
        manifest(&libraries[0], 42, "../Game");
        assert_eq!(find_steam_game_install_dir_in_libraries(42, &libraries[..1]), SteamInstall::Unavailable);
        manifest(&libraries[0], 42, "Game");
        assert!(matches!(find_steam_game_install_dir_in_libraries(42, &[libraries[0].clone(), libraries[0].clone()]), SteamInstall::Matched(_)));
        manifest(&libraries[1], 42, "Game");
        assert_eq!(find_steam_game_install_dir_in_libraries(42, &libraries), SteamInstall::Ambiguous);
    }

    #[test]
    fn store_tracking_rejects_multiple_url_keys_and_accepts_explicit_arguments() {
        let contents = "[InternetShortcut]\r\nURL=steam://run/42//-novel\r\n";
        assert_eq!(steam_shortcut_tracking_id(contents), Some(42));
        assert_eq!(steam_shortcut_tracking_id(&format!("{contents}URL=steam://run/43")), None);
    }

    #[test]
    fn test_parse_steam_appmanifest() {
        let contents = r#"
"AppState"
{
    "appid"     "2818450"
    "name"      "Steam Game"
    "installdir"        "Steam Game Folder"
}
"#;
        let metadata = parse_steam_appmanifest(contents).unwrap();
        assert_eq!(metadata.app_id, 2818450);
        assert_eq!(metadata.install_dir.as_deref(), Some("Steam Game Folder"));
        assert_eq!(metadata.name.as_deref(), Some("Steam Game"));
    }

    #[test]
    fn test_get_steam_url_app_id() {
        let contents = "[InternetShortcut]\nURL=steam://rungameid/3101040\n";
        assert_eq!(get_steam_url_app_id(contents), Some(3101040));
    }

    #[test]
    fn test_get_steamapps_dir_and_install_dir() {
        let result = get_steamapps_dir_and_install_dir(
            r"C:\Program Files (x86)\Steam\steamapps\common\Steam Game\game.exe",
        )
        .unwrap();
        assert!(result
            .0
            .to_string_lossy()
            .to_lowercase()
            .ends_with("steamapps"));
        assert_eq!(result.1, "Steam Game");
    }

    #[test]
    fn test_get_steam_app_id_from_thumbnail_candidates() {
        let candidates = get_steam_thumbnail_candidate_urls(4_800_570);

        assert_eq!(
            get_steam_app_id_from_thumbnail_candidates(&candidates),
            Some(4_800_570)
        );
    }

    #[test]
    fn test_parse_steam_app_details_thumbnail_urls_uses_hashed_store_assets() {
        let body = br#"{
            "4800570": {
                "success": true,
                "data": {
                    "header_image": "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4800570/header-hash/header_japanese.jpg",
                    "capsule_image": "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4800570/capsule-hash/capsule_japanese.jpg",
                    "capsule_imagev5": "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4800570/capsule-hash/capsule_small_japanese.jpg"
                }
            }
        }"#;

        let urls = parse_steam_app_details_thumbnail_urls(body, 4_800_570).unwrap();

        assert_eq!(urls.len(), 3);
        assert!(urls[0].contains("store_item_assets"));
        assert!(urls[0].ends_with("header_japanese.jpg"));
    }

    #[test]
    fn test_parse_steam_app_details_thumbnail_urls_rejects_unsuccessful_response() {
        let body = br#"{"4800570":{"success":false}}"#;

        assert!(parse_steam_app_details_thumbnail_urls(body, 4_800_570).is_err());
    }

    #[test]
    fn test_parse_steam_app_details_thumbnail_urls_rejects_missing_images() {
        let body = br#"{"4800570":{"success":true,"data":{}}}"#;

        assert!(parse_steam_app_details_thumbnail_urls(body, 4_800_570).is_err());
    }

    fn candidate_ids(games: &[(i32, &str)], path: &str, threshold: f32, limit: usize) -> Vec<i32> {
        let games = games
            .iter()
            .map(|&(id, name)| AllGameCacheOne::new(id, name.to_owned()))
            .collect();
        get_game_candidates_by_exe_path(&games, path, threshold, limit)
            .unwrap()
            .into_iter()
            .map(|g| g.id)
            .collect()
    }

    #[test]
    fn test_get_game_candidates_by_exe_path() {
        let cache = [(27123, "pieces/渡り鳥のソムニウム")];
        let path = "W:/others/software/Whirlpool/pieces/pieces.exe";
        assert_eq!(candidate_ids(&cache, path, 0.5, 3), [27123]);
    }

    #[test]
    fn test_get_game_candidates_empty_cache() {
        assert!(candidate_ids(&[], "C:/Games/SomeGame/game.exe", 0.5, 3).is_empty());
    }

    #[test]
    fn test_get_game_candidates_below_threshold() {
        let cache = [(1, "まったく別のゲーム")];
        let path = "C:/Games/TotallyDifferent/game.exe";
        assert!(candidate_ids(&cache, path, 0.9, 3).is_empty());
    }

    #[test]
    fn test_get_game_candidates_multiple_candidates() {
        let cache = [(1, "ゲームA"), (2, "ゲームB"), (3, "ゲームC")];
        let path = "C:/Games/ゲームA/start.exe";
        assert_eq!(candidate_ids(&cache, path, 0.5, 5), [1, 2, 3]);
    }

    #[test]
    fn test_get_game_candidates_not_game_filter() {
        let cache = [(1, "ゲームA")];
        assert!(candidate_ids(&cache, "C:/Games/ゲームA/install.exe", 0.5, 3).is_empty());
    }

    const BGI_GAMES: &[(i32, &str)] = &[
        (4529, "サクラノ詩 -櫻の森の上を舞う-"),
        (11396, "サクラノ詩 春ノ雪"),
        (
            39075,
            "サクラノ詩 -櫻の森の上を舞う- 10th Anniversary Edition",
        ),
    ];
    const BGI_PATH: &str = r"E:\VisualNovel\枕\サクラノ詩\BGI.exe";

    #[test]
    fn sakuranouta_shortcut_prefers_main_game_even_if_spring_is_listed_first() {
        let path = "C:/Novel/サクラノ詩.lnk";
        let games = [BGI_GAMES[1], BGI_GAMES[2], BGI_GAMES[0]];
        assert_eq!(candidate_ids(&games, path, 0.8, 1), [4529]);
        assert_eq!(candidate_ids(&games, path, 0.2, 5)[0], 4529);
    }

    #[test]
    fn sakuranouta_shortcut_keeps_explicit_spring_title() {
        let path = "C:/Novel/サクラノ詩 春ノ雪.lnk";
        assert_eq!(candidate_ids(BGI_GAMES, path, 0.8, 1), [11396]);
    }

    #[test]
    fn sakuranouta_shortcut_respects_explicit_edition_folders_except_for_urls() {
        let spring = "C:/Novel/サクラノ詩 春ノ雪/サクラノ詩.lnk";
        let anniversary = format!("C:/{}/bin/サクラノ詩.exe", BGI_GAMES[2].1);
        let title = normalize(BGI_GAMES[2].1);
        let games = [BGI_GAMES[0], BGI_GAMES[1], (39075, title.as_str())];
        assert_eq!(candidate_ids(&games, spring, 0.8, 1), [11396]);
        assert_eq!(candidate_ids(&games, &anniversary, 0.8, 1), [39075]);
        let url = "C:/Novel/サクラノ詩 春ノ雪/サクラノ詩.url";
        assert_eq!(candidate_ids(&games, url, 0.8, 1), [4529]);
    }

    #[test]
    fn test_get_game_candidates_bgi_from_parent_folder() {
        assert_eq!(candidate_ids(BGI_GAMES, BGI_PATH, 0.8, 1), [4529]);
    }

    #[test]
    fn test_get_game_candidates_path_specific_rule_returns_only_exact_candidate() {
        assert_eq!(candidate_ids(BGI_GAMES, BGI_PATH, 0.2, 5), [4529]);
    }

    #[test]
    fn test_get_game_candidates_bgi_from_exact_derived_parent_folder() {
        let path = r"E:\VisualNovel\枕\サクラノ詩 春ノ雪\BGI.exe";
        assert_eq!(candidate_ids(&BGI_GAMES[..2], path, 0.8, 1), [11396]);
    }

    #[test]
    fn witch_on_the_holy_night_selects_steam_edition_only_for_steam_executable() {
        let games = [
            (10935, "魔法使いの夜 -witch on the holy night-"),
            (35045, "魔法使いの夜"),
        ];
        let steam = "D:/SteamLibrary/steamapps/common/WITCH ON THE HOLY NIGHT/WoH.exe";
        assert_eq!(candidate_ids(&games, steam, 0.8, 1), [35045]);
        assert_eq!(candidate_ids(&games, steam, 0.2, 5), [35045]);
        let outside = "D:/Games/common/WITCH ON THE HOLY NIGHT/WoH.exe";
        assert_eq!(candidate_ids(&games, outside, 0.8, 1), [10935]);
        let original = "D:/Games/魔法使いの夜 -WITCH ON THE HOLY NIGHT-/魔法使いの夜.exe";
        assert_eq!(candidate_ids(&games, original, 0.8, 1), [10935]);
    }

    #[test]
    fn test_get_game_candidates_sumire_from_specific_folder() {
        let cache = [(373, "すみれ"), (20178, "すみれ")];
        let path = r"E:\VisualNovel\nekoneko\すみれ\すみれ.exe";
        assert_eq!(candidate_ids(&cache, path, 0.8, 1), [20178]);
    }

    #[test]
    fn test_get_game_candidates_siglusengine_from_parent_folder() {
        let cache = [(29016, "summer pockets reflection blue")];
        let path = r"E:\VisualNovel\key\Summer Pockets REFLECTION BLUE\SiglusEngine.exe";
        assert_eq!(candidate_ids(&cache, path, 0.8, 1), [29016]);
    }

    #[test]
    fn test_get_game_candidates_exact_ties_follow_cache_order_and_url_uses_filename_only() {
        let cache = [(63, "key"), (3, "dir"), (2, "file"), (1, "key")];
        let path = "C:/key/dir/file.exe";
        assert_eq!(candidate_ids(&cache, path, 0.8, 1), [3]);
        assert_eq!(candidate_ids(&cache, path, 0.8, 5), [3, 2, 1]);
        assert_eq!(candidate_ids(&cache, "C:/key/dir/file.URL", 0.8, 1), [2]);
        assert!(candidate_ids(&cache, path, 1.0, 1).is_empty());
        assert!(candidate_ids(&[(1, "")], "D:/a/「」.url", 0.8, 1).is_empty());
    }

    #[test]
    fn test_get_game_candidates_keep_earlier_ties_and_allow_late_improvements() {
        let cache = [
            (1, "あい"),
            (2, "あい"),
            (3, "あ"),
            (4, "あ"),
            (5, "あいえ"),
        ];
        let path = "D:/a/あいえ.url";
        let cutoff = crate::domain::distance::get_comparable_distance("あいえ", "あい");
        assert_eq!(candidate_ids(&cache, path, 0.2, 2), [5, 1]);
        assert_eq!(candidate_ids(&cache, path, cutoff, 5), [5]);
    }

    #[test]
    fn test_get_game_candidates_fallback_retains_duplicates_and_ignored_ids() {
        let cache = [(63, "abcdef")];
        assert_eq!(
            candidate_ids(&cache, "D:/abcdef/abcdef.exe", 0.8, 2),
            [63, 63]
        );
    }

    // ========================================
    // PlayHistory のテスト
    // ========================================
    #[test]
    fn test_play_history_serialization() {
        let history = PlayHistory {
            minutes: 30.5,
            start_date: "2023-12-25T10:00:00".to_string(),
        };

        let json = serde_json::to_string(&history).unwrap();
        assert!(json.contains("\"minutes\":30.5"));
        assert!(json.contains("\"startDate\":\"2023-12-25T10:00:00\"")); // camelCase
    }

    #[test]
    fn test_play_history_deserialization() {
        let json = r#"{"minutes":45.0,"startDate":"2024-01-01"}"#;
        let history: PlayHistory = serde_json::from_str(json).unwrap();

        assert_eq!(history.minutes, 45.0);
        assert_eq!(history.start_date, "2024-01-01");
    }

    #[test]
    fn test_play_history_jsonl_format() {
        // 複数のPlayHistoryをJSONL形式でシリアライズ・デシリアライズ
        let histories = [PlayHistory {
                minutes: 10.0,
                start_date: "2023-01-01".to_string(),
            },
            PlayHistory {
                minutes: 20.0,
                start_date: "2023-01-02".to_string(),
            }];

        let jsonl: String = histories
            .iter()
            .map(|h| serde_json::to_string(h).unwrap())
            .collect::<Vec<_>>()
            .join("\n");

        // 各行をパースできることを確認
        let parsed: Vec<PlayHistory> = jsonl
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();

        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].minutes, 10.0);
        assert_eq!(parsed[1].minutes, 20.0);
    }
}

const ICONS_ROOT_DIR: &str = "game-icons";
const FILE_DISCOVERY_CONCURRENCY: usize = 4;

fn file_discovery_slots() -> &'static Arc<Semaphore> {
    static SLOTS: OnceLock<Arc<Semaphore>> = OnceLock::new();
    SLOTS.get_or_init(|| Arc::new(Semaphore::new(FILE_DISCOVERY_CONCURRENCY)))
}

pub(crate) async fn acquire_file_discovery_slot() -> anyhow::Result<OwnedSemaphorePermit> {
    file_discovery_slots()
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| anyhow::anyhow!("File discovery concurrency limiter is closed"))
}

fn image_dir(root: &Path, name: &str) -> PathBuf {
    let dir = root.join(name);
    if let Err(e) = fs::create_dir_all(&dir) {
        eprintln!("Failed to create {}: {}", dir.display(), e);
    }
    dir
}

fn image_path(dir: &Path, id: &Id<CollectionElement>) -> String {
    dir.join(format!("{}.png", id.value))
        .to_string_lossy()
        .into_owned()
}

// Resolve and prepare both directories once per list, not once per game.
pub(crate) struct CollectionImageDirs {
    icons: PathBuf,
    thumbnails: PathBuf,
}

impl CollectionImageDirs {
    pub fn new(handle: &AppHandle) -> Self {
        Self::prepare(Path::new(&get_save_root_abs_dir(handle)))
    }

    pub(crate) fn prepare(root: &Path) -> Self {
        Self {
            icons: image_dir(root, ICONS_ROOT_DIR),
            thumbnails: image_dir(root, THUMBNAILS_ROOT_DIR),
        }
    }

    pub fn icon(&self, id: &Id<CollectionElement>) -> String {
        image_path(&self.icons, id)
    }

    pub fn thumbnail(&self, id: &Id<CollectionElement>) -> String {
        image_path(&self.thumbnails, id)
    }
}

pub fn get_icon_path(
    handle: &Arc<AppHandle>,
    collection_element_id: &Id<CollectionElement>,
) -> String {
    let root = PathBuf::from(get_save_root_abs_dir(handle));
    image_path(&image_dir(&root, ICONS_ROOT_DIR), collection_element_id)
}

#[cfg(test)]
pub fn save_default_icon(save_png_path: &str) -> anyhow::Result<JoinHandle<anyhow::Result<()>>> {
    let final_path = PathBuf::from(save_png_path);
    Ok(spawn_icon_supervisor(async move {
        write_default_icon_atomically(&final_path)
    }))
}

fn spawn_icon_supervisor<F>(operation: F) -> JoinHandle<anyhow::Result<()>>
where
    F: Future<Output = anyhow::Result<()>> + Send + 'static,
{
    let (result_sender, result_receiver) = tokio::sync::oneshot::channel();
    let _supervisor = tauri::async_runtime::spawn(async move {
        let result = operation.await;
        let _ = result_sender.send(result);
    });

    tauri::async_runtime::spawn(async move {
        match result_receiver.await {
            Ok(result) => result,
            Err(_) => Err(anyhow::anyhow!(
                "Icon supervisor stopped before reporting completion"
            )),
        }
    })
}

#[cfg(test)]
fn unique_icon_staging_path(final_path: &Path) -> anyhow::Result<PathBuf> {
    unique_image_staging_path(final_path, "icon", "png")
}

fn unique_image_staging_path(
    final_path: &Path,
    purpose: &str,
    extension: &str,
) -> anyhow::Result<PathBuf> {
    let filename = final_path
        .file_stem()
        .and_then(|value| value.to_str())
        .ok_or_else(|| anyhow::anyhow!("Image path has no valid filename"))?;
    let parent = final_path.parent().unwrap_or_else(|| Path::new(""));
    Ok(parent.join(format!(
        ".{filename}.launcherg-{purpose}-staging-{}.{extension}",
        uuid::Uuid::new_v4(),
    )))
}

struct StagedImageFile {
    path: PathBuf,
    published: bool,
}

impl StagedImageFile {
    fn new(final_path: &Path) -> anyhow::Result<Self> {
        Self::new_for(final_path, "icon", "png")
    }

    fn new_for(final_path: &Path, purpose: &str, extension: &str) -> anyhow::Result<Self> {
        Ok(Self {
            path: unique_image_staging_path(final_path, purpose, extension)?,
            published: false,
        })
    }

    fn path(&self) -> &Path {
        &self.path
    }

    fn disarm(&mut self) {
        self.published = true;
    }

    fn remove_current_output(&self) {
        if !self.published {
            remove_icon_staging_file(&self.path);
        }
    }
}

impl Drop for StagedImageFile {
    fn drop(&mut self) {
        self.remove_current_output();
    }
}

fn validate_png_file(path: &Path) -> anyhow::Result<()> {
    let image = image::open(path)
        .with_context(|| format!("Failed to decode PNG {}", path.to_string_lossy()))?;
    anyhow::ensure!(
        has_visible_pixels(&image),
        "Empty image: {}",
        path.display()
    );
    Ok(())
}

fn has_visible_pixels(image: &image::DynamicImage) -> bool {
    image.width() > 0
        && image.height() > 0
        && (!image.color().has_alpha() || image.pixels().any(|(_, _, pixel)| pixel[3] != 0))
}

static IMAGE_PUBLISH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn lock_image_publication() -> anyhow::Result<std::sync::MutexGuard<'static, ()>> {
    IMAGE_PUBLISH_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|_| anyhow::anyhow!("Image publication lock is poisoned"))
}

fn remove_icon_staging_file(staging_path: &Path) {
    if let Err(error) = std::fs::remove_file(staging_path) {
        if error.kind() != std::io::ErrorKind::NotFound {
            eprintln!(
                "Failed to remove icon staging file {}: {}",
                staging_path.display(),
                error
            );
        }
    }
}

fn publish_validated_icon(
    mut staging_file: StagedImageFile,
    final_path: &Path,
) -> anyhow::Result<()> {
    validate_png_file(staging_file.path())?;
    let _publish_guard = lock_image_publication()?;

    if artwork::has_original_icon(final_path) {
        return Ok(());
    }
    atomic_move_replace(staging_file.path(), final_path)?;
    staging_file.disarm();
    Ok(())
}

fn write_default_icon_atomically(final_path: &Path) -> anyhow::Result<()> {
    let staging_file = StagedImageFile::new(final_path)?;
    let default_icon = include_bytes!("../../icons/notfound.png");
    std::fs::write(staging_file.path(), default_icon)?;
    publish_validated_icon(staging_file, final_path)
}

pub fn replace_game_image_atomically(
    image_type: &str,
    source_path: &Path,
    final_path: &Path,
) -> anyhow::Result<()> {
    let mut staging_file = StagedImageFile::new_for(final_path, "manual-image", "png")?;
    let image = image::open(source_path)?;
    let (width, height) = image.dimensions();
    if width == 0 || height == 0 {
        return Err(anyhow::anyhow!("Replacement image has zero dimensions"));
    }

    match image_type {
        "thumbnail" => {
            image.save(staging_file.path())?;
            validate_png_file(staging_file.path())?;
        }
        "icon" => {
            let mut icon_dir = ico::IconDir::new(ico::ResourceType::Icon);
            let image = image.to_rgba8();
            let icon_image =
                ico::IconImage::from_rgba_data(image.width(), image.height(), image.into_raw());
            icon_dir.add_entry(ico::IconDirEntry::encode(&icon_image)?);
            let file = std::fs::File::create(staging_file.path())?;
            icon_dir.write(file)?;
            validate_ico_file(staging_file.path())?;
        }
        _ => return Err(anyhow::anyhow!("Unsupported replacement image type")),
    }

    let _publish_guard = lock_image_publication()?;
    atomic_move_replace(staging_file.path(), final_path)?;
    staging_file.disarm();
    Ok(())
}

fn validate_ico_file(path: &Path) -> anyhow::Result<()> {
    let file = std::fs::File::open(path)?;
    let icon_dir = ico::IconDir::read(file)?;
    let entry = icon_dir
        .entries()
        .iter()
        .find(|entry| entry.width() > 0 && entry.height() > 0)
        .context("ICO has no non-zero image entries")?;
    let decoded = entry.decode()?;
    let expected_len = (decoded.width() as usize)
        .checked_mul(decoded.height() as usize)
        .and_then(|pixels| pixels.checked_mul(4))
        .context("ICO dimensions overflow the decoded buffer size")?;
    if decoded.rgba_data().len() != expected_len {
        return Err(anyhow::anyhow!("ICO has an invalid decoded RGBA buffer"));
    }
    Ok(())
}

pub fn save_ico_to_png_sync(file_path: &str, save_png_path: &str) -> anyhow::Result<()> {
    let icon_dir = ico::IconDir::read(fs::File::open(file_path)?)?;
    let mut entries: Vec<_> = icon_dir.entries().iter().collect();
    entries.sort_by_key(|entry| {
        std::cmp::Reverse((entry.width(), entry.height(), entry.bits_per_pixel()))
    });
    for entry in entries {
        if let Ok(image) = entry.decode() {
            if image.rgba_data().chunks_exact(4).any(|pixel| pixel[3] != 0) {
                return Ok(image.write_png(fs::File::create(save_png_path)?)?);
            }
        }
    }
    anyhow::bail!("ICO contains no decodable, visible image")
}

/// EXEファイルからアイコンを抽出してPNGとして保存
pub fn save_exe_file_png(
    handle: &Arc<AppHandle>,
    file_path: &str,
    save_png_path: &str,
) -> anyhow::Result<JoinHandle<anyhow::Result<()>>> {
    let final_path = PathBuf::from(save_png_path);
    let source_path = file_path.to_string();
    let handle_cloned = handle.clone();

    Ok(spawn_icon_supervisor(async move {
        let staging_file = StagedImageFile::new(&final_path)?;
        StagingJanitor::global().schedule(staging_file.path());
        let staging_path_string = staging_file
            .path()
            .to_str()
            .context("extract-icon staging path is not valid UTF-8")?
            .to_string();
        let spawn_result = handle_cloned
            .shell()
            .sidecar("extract-icon")
            .and_then(|cmd| {
                cmd.args(vec!["48", &source_path, &staging_path_string])
                    .spawn()
            });

        let (mut rx, child) = match spawn_result {
            Ok(v) => v,
            Err(e) => {
                return Err(anyhow::anyhow!("extract-icon spawn failed: {e}"));
            }
        };
        let process_monitor = match ProcessExitMonitor::open(child.pid()) {
            Ok(monitor) => Some(monitor),
            Err(error) => {
                eprintln!(
                    "[save_exe_file_png] failed to open extract-icon process monitor: {}",
                    error
                );
                None
            }
        };

        match wait_for_command_termination(&mut rx, ICON_EXTRACTION_TIMEOUT).await {
            CommandWaitOutcome::Terminated => {
                return publish_validated_icon(staging_file, &final_path);
            }
            CommandWaitOutcome::Closed => {
                eprintln!(
                    "[save_exe_file_png] extract-icon event stream closed before termination"
                );
            }
            CommandWaitOutcome::TimedOut => {
                eprintln!(
                    "[save_exe_file_png] extract-icon timed out after {} seconds",
                    ICON_EXTRACTION_TIMEOUT.as_secs()
                );
            }
        }

        if let Err(error) = child.kill() {
            eprintln!("[save_exe_file_png] failed to kill extract-icon: {}", error);
        }
        let exited_after_child_kill = wait_for_confirmed_process_exit(
            &mut rx,
            process_monitor.as_ref(),
            ICON_KILL_GRACE_TIMEOUT,
        )
        .await;
        if !exited_after_child_kill {
            if let Some(monitor) = process_monitor.as_ref() {
                if let Err(error) = monitor.terminate() {
                    eprintln!(
                        "[save_exe_file_png] failed to terminate extract-icon by handle: {}",
                        error
                    );
                }
                if !wait_for_confirmed_process_exit(&mut rx, Some(monitor), ICON_KILL_GRACE_TIMEOUT)
                    .await
                {
                    eprintln!(
                        "[save_exe_file_png] extract-icon exit could not be confirmed after termination"
                    );
                }
            }
        }
        drop(staging_file);

        // A late sidecar only knows the unique staging path. The caller can try the next source.
        anyhow::bail!("extract-icon did not finish")
    }))
}

const ICON_EXTRACTION_TIMEOUT: Duration = Duration::from_secs(30);
const ICON_KILL_GRACE_TIMEOUT: Duration = Duration::from_secs(3);
const ICON_PROCESS_POLL_INTERVAL: Duration = Duration::from_millis(50);
const STAGING_SWEEP_INTERVAL: Duration = Duration::from_secs(60);
const STAGING_STALE_AGE: Duration = Duration::from_secs(5 * 60);
const STAGING_JANITOR_DIRECTORY_LIMIT: usize = 8;
const STAGING_JANITOR_QUEUE_LIMIT: usize = 8;

struct ProcessExitMonitor(HANDLE);

impl ProcessExitMonitor {
    fn open(process_id: u32) -> anyhow::Result<Self> {
        Ok(Self(unsafe {
            OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_TERMINATE, false, process_id)?
        }))
    }

    fn has_exited(&self) -> anyhow::Result<bool> {
        let wait_result = unsafe { WaitForSingleObject(self.0, 0) };
        if wait_result == WAIT_OBJECT_0 {
            Ok(true)
        } else if wait_result == WAIT_TIMEOUT {
            Ok(false)
        } else if wait_result == WAIT_FAILED {
            Err(windows::core::Error::from_win32().into())
        } else {
            Err(anyhow::anyhow!(
                "Unexpected process wait result: {:?}",
                wait_result
            ))
        }
    }

    fn terminate(&self) -> anyhow::Result<()> {
        unsafe { TerminateProcess(self.0, 1) }?;
        Ok(())
    }
}

impl Drop for ProcessExitMonitor {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.0) };
    }
}

#[derive(Debug, PartialEq, Eq)]
enum CommandWaitOutcome {
    Terminated,
    Closed,
    TimedOut,
}

async fn wait_for_command_termination(
    rx: &mut tauri::async_runtime::Receiver<CommandEvent>,
    wait: Duration,
) -> CommandWaitOutcome {
    match tokio::time::timeout(wait, async {
        while let Some(event) = rx.recv().await {
            if matches!(event, CommandEvent::Terminated(_)) {
                return CommandWaitOutcome::Terminated;
            }
        }
        CommandWaitOutcome::Closed
    })
    .await
    {
        Ok(outcome) => outcome,
        Err(_) => CommandWaitOutcome::TimedOut,
    }
}

async fn wait_for_confirmed_process_exit(
    rx: &mut tauri::async_runtime::Receiver<CommandEvent>,
    process_monitor: Option<&ProcessExitMonitor>,
    wait: Duration,
) -> bool {
    let deadline = tokio::time::Instant::now() + wait;
    let mut receiver_open = true;
    let mut monitor_failed = false;

    loop {
        if let Some(monitor) = process_monitor.filter(|_| !monitor_failed) {
            match monitor.has_exited() {
                Ok(true) => return true,
                Ok(false) => {}
                Err(error) => {
                    monitor_failed = true;
                    eprintln!(
                        "[save_exe_file_png] failed to query extract-icon process: {}",
                        error
                    );
                }
            }
        }

        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return false;
        }
        let poll_wait = remaining.min(ICON_PROCESS_POLL_INTERVAL);
        if receiver_open {
            match tokio::time::timeout(poll_wait, rx.recv()).await {
                Ok(Some(CommandEvent::Terminated(_))) => return true,
                Ok(Some(_)) => {}
                Ok(None) => receiver_open = false,
                Err(_) => {}
            }
        } else {
            tokio::time::sleep(poll_wait).await;
        }
    }
}

struct StagingDirectorySet {
    directories: VecDeque<PathBuf>,
}

impl StagingDirectorySet {
    fn new() -> Self {
        Self {
            directories: VecDeque::with_capacity(STAGING_JANITOR_DIRECTORY_LIMIT),
        }
    }

    fn remember(&mut self, directory: PathBuf) {
        if let Some(position) = self
            .directories
            .iter()
            .position(|existing| existing == &directory)
        {
            self.directories.remove(position);
        }
        self.directories.push_back(directory);
        while self.directories.len() > STAGING_JANITOR_DIRECTORY_LIMIT {
            self.directories.pop_front();
        }
    }
}

struct StagingJanitor {
    sender: tokio::sync::mpsc::Sender<PathBuf>,
}

impl StagingJanitor {
    fn global() -> &'static Self {
        static JANITOR: OnceLock<StagingJanitor> = OnceLock::new();
        JANITOR.get_or_init(|| {
            let (sender, mut receiver) = tokio::sync::mpsc::channel(STAGING_JANITOR_QUEUE_LIMIT);
            let _worker = tauri::async_runtime::spawn(async move {
                let mut directories = StagingDirectorySet::new();
                let mut interval = tokio::time::interval(STAGING_SWEEP_INTERVAL);
                interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                loop {
                    tokio::select! {
                        directory = receiver.recv() => {
                            let Some(directory) = directory else {
                                break;
                            };
                            directories.remember(directory);
                        }
                        _ = interval.tick() => {
                            let now = SystemTime::now();
                            for directory in &directories.directories {
                                sweep_stale_launcherg_staging_files(
                                    directory,
                                    now,
                                    STAGING_STALE_AGE,
                                );
                            }
                        }
                    }
                }
            });
            Self { sender }
        })
    }

    fn schedule(&self, staging_path: &Path) {
        let Some(directory) = staging_path.parent() else {
            return;
        };
        if let Err(error) = self.sender.try_send(directory.to_path_buf()) {
            if !matches!(error, tokio::sync::mpsc::error::TrySendError::Full(_)) {
                eprintln!("[staging_janitor] failed to schedule cleanup: {}", error);
            }
        }
    }
}

fn is_launcherg_staging_file(path: &Path) -> bool {
    let Some(filename) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    filename.starts_with('.') && filename.contains(".launcherg-") && filename.contains("-staging-")
}

fn sweep_stale_launcherg_staging_files(directory: &Path, now: SystemTime, stale_age: Duration) {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !is_launcherg_staging_file(&path) {
            continue;
        }
        let is_stale = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age >= stale_age);
        if is_stale {
            remove_icon_staging_file(&path);
        }
    }
}

const PLAY_HISTORIES_ROOT_DIR: &str = "play-histories";
pub fn get_play_history_path(
    handle: &Arc<AppHandle>,
    collection_element_id: &Id<CollectionElement>,
) -> String {
    let dir = Path::new(&get_save_root_abs_dir(handle)).join(PLAY_HISTORIES_ROOT_DIR);
    if let Err(e) = fs::create_dir_all(&dir) {
        eprintln!(
            "[get_play_history_path] Failed to create {}: {}",
            dir.display(),
            e
        );
    }
    Path::new(&get_save_root_abs_dir(handle))
        .join(format!("{}.jsonl", collection_element_id.value))
        .to_string_lossy()
        .to_string()
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PlayHistory {
    pub minutes: f32,
    pub start_date: String,
}

pub fn get_file_created_at_sync(path: &str) -> Option<DateTime<Local>> {
    let metadata = fs::metadata(path).ok();
    metadata.and_then(|meta| {
        meta.created()
            .ok().map(DateTime::from)
    })
}

const THUMBNAILS_ROOT_DIR: &str = "thumbnails";
pub fn get_thumbnail_path(
    handle: &Arc<AppHandle>,
    collection_element_id: &Id<CollectionElement>,
) -> String {
    let root = PathBuf::from(get_save_root_abs_dir(handle));
    image_path(
        &image_dir(&root, THUMBNAILS_ROOT_DIR),
        collection_element_id,
    )
}

const SCREENSHOTS_ROOT_DIR: &str = "game-memos";
const SCREENSHOT_THUMBNAILS_DIR: &str = "thumbnails";
const SCREENSHOT_THUMBNAIL_MAX_WIDTH: u32 = 640;
const SCREENSHOT_THUMBNAIL_QUALITY: u8 = 78;
const THUMBNAIL_FETCH_BUDGET: Duration = Duration::from_secs(30);
const THUMBNAIL_REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const THUMBNAIL_CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
const THUMBNAIL_PIPELINE_CONCURRENCY: usize = 4;
const THUMBNAIL_RESPONSE_MAX_BYTES: usize = 16 * 1024 * 1024;
const STEAM_APP_DETAILS_REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const STEAM_APP_DETAILS_RESPONSE_MAX_BYTES: usize = 1024 * 1024;
const THUMBNAIL_MAX_DIMENSION: u32 = 8192;
const THUMBNAIL_MAX_PIXELS: u64 = 16 * 1024 * 1024;
const THUMBNAIL_MAX_DECODED_BYTES: u64 = 64 * 1024 * 1024;

pub fn get_screenshot_file_path(
    save_root_dir: &str,
    game_id: i32,
    filename: &str,
) -> std::path::PathBuf {
    Path::new(save_root_dir)
        .join(SCREENSHOTS_ROOT_DIR)
        .join(game_id.to_string())
        .join(filename)
}

pub fn get_screenshot_thumbnail_path(
    save_root_dir: &str,
    game_id: i32,
    filename: &str,
) -> std::path::PathBuf {
    let dir = Path::new(save_root_dir)
        .join(SCREENSHOTS_ROOT_DIR)
        .join(game_id.to_string())
        .join(SCREENSHOT_THUMBNAILS_DIR);

    let safe_name = filename.replace(['\\', '/'], "_");
    dir.join(format!("{safe_name}.thumb.jpg"))
}

/// Files owned by one import. No Drop cleanup after publication: an aborted DB await may
/// already have committed. Only a reported insertion failure may remove these UUID outputs.
pub(crate) struct ImportedScreenshot {
    pub filename: String,
    file_path: PathBuf,
    thumbnail_path: PathBuf,
}

impl ImportedScreenshot {
    pub(crate) fn remove_created_files(&self) {
        remove_icon_staging_file(&self.thumbnail_path);
        remove_icon_staging_file(&self.file_path);
    }
}

pub(crate) fn import_screenshot_copy(
    save_root_dir: &str,
    game_id: i32,
    source: &Path,
) -> anyhow::Result<ImportedScreenshot> {
    let provisional_path = get_screenshot_file_path(
        save_root_dir, game_id, &format!("{}.png", uuid::Uuid::new_v4()),
    );
    fs::create_dir_all(provisional_path.parent().unwrap())?;
    let mut staging = StagedImageFile::new_for(&provisional_path, "screenshot", "tmp")?;
    let mut input = fs::File::open(source)?;
    let length = input.metadata()?.len();
    let mut output = fs::OpenOptions::new().write(true).create_new(true).open(staging.path())?;
    let copied = std::io::copy(&mut input, &mut output)?;
    output.sync_all()?;
    if copied != length || output.metadata()?.len() != length {
        anyhow::bail!("Screenshot copy length does not match its source");
    }
    drop(output);
    let reader = image::io::Reader::open(staging.path())?.with_guessed_format()?;
    let format = reader.format().ok_or_else(|| anyhow::anyhow!("Unknown screenshot format"))?;
    let decoded = reader.decode()?;
    if decoded.width() == 0 || decoded.height() == 0 {
        anyhow::bail!("Screenshot has zero dimensions");
    }
    let filename = format!("{}.{}", uuid::Uuid::new_v4(), format.extensions_str()[0]);
    let file_path = get_screenshot_file_path(save_root_dir, game_id, &filename);
    let thumbnail_path = get_screenshot_thumbnail_path(save_root_dir, game_id, &filename);
    fs::create_dir_all(thumbnail_path.parent().unwrap())?;
    let mut thumbnail_staging = StagedImageFile::new_for(&thumbnail_path, "screenshot", "jpg")?;
    let jpeg = encode_screenshot_thumbnail(&decoded)?;
    let mut thumbnail_output = fs::OpenOptions::new().write(true).create_new(true)
        .open(thumbnail_staging.path())?;
    thumbnail_output.write_all(&jpeg)?;
    thumbnail_output.sync_all()?;
    drop(thumbnail_output);
    // A UUID collision is an error, never permission to replace another import.
    atomic_move_no_clobber(staging.path(), &file_path)?;
    staging.disarm();
    if let Err(error) = atomic_move_no_clobber(thumbnail_staging.path(), &thumbnail_path) {
        remove_icon_staging_file(&file_path);
        return Err(error);
    }
    thumbnail_staging.disarm();
    Ok(ImportedScreenshot { filename, file_path, thumbnail_path })
}

pub(crate) fn encode_screenshot_thumbnail(image: &image::DynamicImage) -> anyhow::Result<Vec<u8>> {
    let rgb = if image.width() > SCREENSHOT_THUMBNAIL_MAX_WIDTH {
        image
            .thumbnail(SCREENSHOT_THUMBNAIL_MAX_WIDTH, image.height())
            .into_rgb8()
    } else {
        image.to_rgb8()
    };
    // The JPEG encoder writes small chunks. Buffer the whole preview before touching disk.
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, SCREENSHOT_THUMBNAIL_QUALITY).encode(
        &rgb,
        rgb.width(),
        rgb.height(),
        ColorType::Rgb8,
    )?;
    Ok(jpeg)
}

pub(crate) fn publish_screenshot_thumbnail(
    thumbnail_path: &Path,
    jpeg: &[u8],
) -> anyhow::Result<()> {
    fs::create_dir_all(thumbnail_path.parent().context("No thumbnail directory")?)?;
    let mut staging = StagedImageFile::new_for(thumbnail_path, "screenshot", "jpg")?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(staging.path())?;
    file.write_all(jpeg)?;
    drop(file);
    atomic_move_no_clobber(staging.path(), thumbnail_path)?;
    staging.disarm();
    Ok(())
}

pub(crate) fn ensure_screenshot_thumbnail(
    save_root_dir: &str,
    game_id: i32,
    filename: &str,
) -> anyhow::Result<Option<String>> {
    let source_path = get_screenshot_file_path(save_root_dir, game_id, filename);
    if !source_path.exists() {
        return Ok(None);
    }

    let thumbnail_path = get_screenshot_thumbnail_path(save_root_dir, game_id, filename);
    if thumbnail_path.exists() {
        return Ok(Some(thumbnail_path.to_string_lossy().to_string()));
    }

    let jpeg = encode_screenshot_thumbnail(&image::open(&source_path)?)?;
    publish_screenshot_thumbnail(&thumbnail_path, &jpeg)?;

    Ok(Some(thumbnail_path.to_string_lossy().to_string()))
}

async fn save_thumbnail_from_candidates(save_path: &str, urls: Vec<String>) -> anyhow::Result<()> {
    if urls.is_empty() {
        return Ok(());
    }
    let client = thumbnail_http_client(THUMBNAIL_REQUEST_TIMEOUT, THUMBNAIL_CONNECT_TIMEOUT)?;
    try_thumbnail_sources(&client, save_path, urls).await
}

async fn try_thumbnail_sources(
    client: &reqwest::Client,
    save_path: &str,
    urls: Vec<String>,
) -> anyhow::Result<()> {
    let deadline = tokio::time::Instant::now() + THUMBNAIL_FETCH_BUDGET;
    let mut last_error = None;
    let mut retry = None;
    let mut stalled = std::collections::HashSet::new();
    let mut deferred = Vec::new();
    let mut steam_app = get_steam_app_id_from_thumbnail_candidates(&urls);
    let mut candidates = urls;
    loop {
        for url in &candidates {
            // Steam's fixed URLs share one CDN. Give other origins and App Details
            // a chance before spending the entire deadline on a stalled origin.
            let origin = url::Url::parse(url).ok().map(|parsed| parsed.origin());
            if origin.as_ref().is_some_and(|key| stalled.contains(key)) {
                deferred.push(url.clone());
                continue;
            }
            let error = match save_thumbnail_url(client, url, save_path, deadline).await {
                Ok(()) => return Ok(()),
                Err(error) => error,
            };
            if tokio::time::Instant::now() >= deadline {
                return Err(error);
            }
            if let Some(http) = error.downcast_ref::<reqwest::Error>() {
                let unavailable = http.is_timeout() || http.is_connect();
                if unavailable {
                    stalled.extend(origin);
                }
                if retry.is_none()
                    && (unavailable
                        || http.is_body()
                        || http.status().is_some_and(|status| status.is_server_error()))
                {
                    retry = Some(url.clone());
                }
            }
            last_error = Some(error);
        }
        let Some(app_id) = steam_app.take() else {
            break;
        };
        candidates = match tokio::time::timeout_at(
            deadline,
            fetch_steam_app_details_thumbnail_urls(client, app_id),
        )
        .await?
        {
            Ok(urls_from_store) => urls_from_store
                .into_iter()
                .filter(|u| !candidates.contains(u))
                .collect(),
            Err(error) => {
                last_error = Some(error);
                break;
            }
        };
    }
    for url in deferred {
        if tokio::time::Instant::now() >= deadline {
            break;
        }
        match save_thumbnail_url(client, &url, save_path, deadline).await {
            Ok(()) => return Ok(()),
            Err(error) => last_error = Some(error),
        }
    }
    if let Some(url) = retry {
        tokio::time::sleep(Duration::from_millis(200)).await;
        if tokio::time::Instant::now() < deadline {
            return save_thumbnail_url(client, &url, save_path, deadline).await;
        }
    }
    Err(last_error.context("No thumbnail URL")?)
}

async fn with_thumbnail_pipeline_slot<F, T>(operation: F) -> anyhow::Result<T>
where
    F: Future<Output = anyhow::Result<T>>,
{
    static PIPELINE_LIMIT: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    let permit = PIPELINE_LIMIT
        .get_or_init(|| tokio::sync::Semaphore::new(THUMBNAIL_PIPELINE_CONCURRENCY))
        .acquire()
        .await
        .map_err(|_| anyhow::anyhow!("Thumbnail pipeline limiter is closed"))?;
    let result = operation.await;
    drop(permit);
    result
}

fn thumbnail_http_client(
    request_timeout: Duration,
    connect_timeout: Duration,
) -> anyhow::Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .user_agent(concat!("Launcherg/", env!("CARGO_PKG_VERSION")))
        .timeout(request_timeout)
        .connect_timeout(connect_timeout)
        .build()?)
}

async fn fetch_steam_app_details_thumbnail_urls(
    client: &reqwest::Client,
    app_id: u32,
) -> anyhow::Result<Vec<String>> {
    let mut response = client
        .get("https://store.steampowered.com/api/appdetails")
        .query(&[
            ("appids", app_id.to_string()),
            ("l", "japanese".to_string()),
            ("cc", "JP".to_string()),
            ("filters", "basic".to_string()),
        ])
        .timeout(STEAM_APP_DETAILS_REQUEST_TIMEOUT)
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(anyhow::anyhow!(
            "Steam app details request returned {}",
            response.status()
        ));
    }
    let body =
        read_bounded_thumbnail_body(&mut response, STEAM_APP_DETAILS_RESPONSE_MAX_BYTES).await?;
    parse_steam_app_details_thumbnail_urls(&body, app_id)
}

async fn save_thumbnail_url(
    client: &reqwest::Client,
    src_url: &str,
    save_path: &str,
    deadline: tokio::time::Instant,
) -> anyhow::Result<()> {
    // Never time out a writer: a late blocking task must not publish after rollback.
    let bytes = tokio::time::timeout_at(deadline, async {
        let mut response = client.get(src_url).send().await?.error_for_status()?;
        read_bounded_thumbnail_body(&mut response, THUMBNAIL_RESPONSE_MAX_BYTES).await
    })
    .await??;

    let final_path = PathBuf::from(save_path);
    tokio::task::spawn_blocking(move || save_thumbnail_bytes_atomically(&bytes, &final_path))
        .await?
}

async fn read_bounded_thumbnail_body(
    response: &mut reqwest::Response,
    max_bytes: usize,
) -> anyhow::Result<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|length| length > max_bytes as u64)
    {
        return Err(anyhow::anyhow!(
            "thumbnail response exceeds {} bytes",
            max_bytes
        ));
    }
    let mut bytes = Vec::with_capacity(
        response
            .content_length()
            .unwrap_or_default()
            .min(max_bytes as u64) as usize,
    );
    while let Some(chunk) = response.chunk().await? {
        let next_length = bytes
            .len()
            .checked_add(chunk.len())
            .context("Thumbnail response length overflowed")?;
        if next_length > max_bytes {
            return Err(anyhow::anyhow!(
                "thumbnail response exceeds {} bytes",
                max_bytes
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn validate_downloaded_thumbnail_dimensions(bytes: &[u8]) -> anyhow::Result<(u32, u32)> {
    let reader = image::io::Reader::new(Cursor::new(bytes)).with_guessed_format()?;
    let (width, height) = reader.into_dimensions()?;
    validate_thumbnail_dimensions(width, height)?;
    Ok((width, height))
}

fn validate_thumbnail_dimensions(width: u32, height: u32) -> anyhow::Result<()> {
    if width == 0 || height == 0 {
        return Err(anyhow::anyhow!("Downloaded thumbnail has zero dimensions"));
    }
    if width > THUMBNAIL_MAX_DIMENSION || height > THUMBNAIL_MAX_DIMENSION {
        return Err(anyhow::anyhow!(
            "Downloaded thumbnail dimensions exceed {} pixels",
            THUMBNAIL_MAX_DIMENSION
        ));
    }
    let pixels = u64::from(width)
        .checked_mul(u64::from(height))
        .context("Downloaded thumbnail dimensions overflowed")?;
    let decoded_bytes = pixels
        .checked_mul(4)
        .context("Downloaded thumbnail decoded size overflowed")?;
    if pixels > THUMBNAIL_MAX_PIXELS || decoded_bytes > THUMBNAIL_MAX_DECODED_BYTES {
        return Err(anyhow::anyhow!(
            "Downloaded thumbnail decoded image exceeds the safety limit"
        ));
    }
    Ok(())
}

fn save_thumbnail_bytes_atomically(bytes: &[u8], final_path: &Path) -> anyhow::Result<()> {
    validate_downloaded_thumbnail_dimensions(bytes)?;
    let staging_file = StagedImageFile::new_for(final_path, "thumbnail", "png")?;
    let image = image::load_from_memory(bytes)?;
    image.save(staging_file.path())?;
    publish_downloaded_thumbnail(staging_file, final_path)
}

fn publish_downloaded_thumbnail(
    mut staging_file: StagedImageFile,
    final_path: &Path,
) -> anyhow::Result<()> {
    validate_png_file(staging_file.path())?;
    let _publish_guard = lock_image_publication()?;
    // Manual replacement and automatic repair share this critical section. A complete manual
    // image published while the download was in flight must remain the winner.
    if artwork::has_original_thumbnail(final_path) {
        return Ok(());
    }
    atomic_move_replace(staging_file.path(), final_path)?;
    staging_file.disarm();
    Ok(())
}

pub async fn get_exe_path_from_lnk(path: &str) -> anyhow::Result<String> {
    if !path.to_lowercase().ends_with("lnk") {
        return Err(anyhow::anyhow!("filepath is not ends with lnk"));
    }
    let metadatas = get_lnk_metadatas(vec![path])?;
    if let Some(meta) = metadatas.get(path) {
        Ok(meta.path.clone())
    } else {
        Err(anyhow::anyhow!("cannot get lnk metadata"))
    }
}

#[cfg(test)]
struct TempDir(PathBuf);

#[cfg(test)]
impl TempDir {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!("launcherg-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

#[cfg(test)]
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod timeout_tests {
    use super::*;

    fn test_png_bytes(pixel: [u8; 4]) -> Vec<u8> {
        let image =
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba(pixel)));
        let mut bytes = std::io::Cursor::new(Vec::new());
        image
            .write_to(&mut bytes, image::ImageOutputFormat::Png)
            .unwrap();
        bytes.into_inner()
    }

    fn has_staging_file(directory: &Path) -> bool {
        std::fs::read_dir(directory).unwrap().any(|entry| {
            entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .contains(".launcherg-")
        })
    }

    #[tokio::test]
    async fn sidecar_event_wait_has_a_deadline() {
        let (_sender, mut receiver) = tauri::async_runtime::channel(1);
        let started = tokio::time::Instant::now();

        assert_eq!(
            wait_for_command_termination(&mut receiver, Duration::from_millis(10)).await,
            CommandWaitOutcome::TimedOut
        );
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[tokio::test]
    async fn sidecar_event_wait_requires_a_termination_event() {
        let (sender, mut receiver) = tauri::async_runtime::channel(1);
        drop(sender);

        assert_eq!(
            wait_for_command_termination(&mut receiver, Duration::from_secs(1)).await,
            CommandWaitOutcome::Closed
        );
    }

    #[tokio::test]
    async fn closed_sidecar_channel_is_not_treated_as_confirmed_process_exit() {
        let (sender, mut receiver) = tauri::async_runtime::channel(1);
        drop(sender);

        assert!(
            !wait_for_confirmed_process_exit(&mut receiver, None, Duration::from_millis(10)).await
        );
    }

    #[tokio::test]
    async fn sidecar_event_wait_accepts_an_explicit_termination_event() {
        let (sender, mut receiver) = tauri::async_runtime::channel(1);
        sender
            .send(CommandEvent::Terminated(
                tauri_plugin_shell::process::TerminatedPayload {
                    code: Some(0),
                    signal: None,
                },
            ))
            .await
            .unwrap();

        assert_eq!(
            wait_for_command_termination(&mut receiver, Duration::from_secs(1)).await,
            CommandWaitOutcome::Terminated
        );
    }

    #[tokio::test]
    async fn invalid_extracted_png_is_never_published_or_left_behind() {
        let directory = TempDir::new("invalid-extracted-icon");
        let final_path = directory.0.join("icon.png");
        let staging_file = StagedImageFile::new(&final_path).unwrap();
        let staging_path = staging_file.path().to_path_buf();
        std::fs::write(&staging_path, b"partial PNG").unwrap();

        let result = publish_validated_icon(staging_file, &final_path);

        assert!(result.is_err());
        assert!(!final_path.exists());
        assert!(!staging_path.exists());
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn default_icon_is_published_from_a_unique_valid_png_staging_file() {
        let directory = TempDir::new("default-icon-staging");
        let final_path = directory.0.join("icon.png");
        let first_staging = unique_icon_staging_path(&final_path).unwrap();
        let second_staging = unique_icon_staging_path(&final_path).unwrap();

        assert_ne!(first_staging, second_staging);
        assert_eq!(first_staging.parent(), final_path.parent());
        assert_eq!(first_staging.extension().unwrap(), "png");

        write_default_icon_atomically(&final_path).unwrap();

        validate_png_file(&final_path).unwrap();
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn concurrent_icon_publish_keeps_the_first_complete_winner() {
        let directory = TempDir::new("concurrent-icon-publish");
        let final_path = directory.0.join("icon.png");
        fs::write(&final_path, test_png_bytes([100, 50, 10, 255])).unwrap();
        let first_icon = std::fs::read(&final_path).unwrap();
        let competing_staging_file = StagedImageFile::new(&final_path).unwrap();
        let competing_staging = competing_staging_file.path().to_path_buf();
        image::RgbaImage::from_pixel(2, 2, image::Rgba([10, 20, 30, 255]))
            .save(&competing_staging)
            .unwrap();

        publish_validated_icon(competing_staging_file, &final_path).unwrap();

        assert_eq!(std::fs::read(&final_path).unwrap(), first_icon);
        assert!(!competing_staging.exists());
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn aborted_waiter_does_not_cancel_delayed_icon_supervisor_cleanup() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let directory = TempDir::new("aborted-icon-supervisor");
        let final_path = directory.0.join("icon.png");
        write_default_icon_atomically(&final_path).unwrap();
        let fallback_bytes = std::fs::read(&final_path).unwrap();
        let completed = Arc::new(AtomicBool::new(false));
        let completed_in_supervisor = completed.clone();
        let final_path_for_supervisor = final_path.clone();
        let (staging_sender, staging_receiver) = tokio::sync::oneshot::channel();
        let waiter = spawn_icon_supervisor(async move {
            let staging_file = StagedImageFile::new(&final_path_for_supervisor)?;
            let staging_path = staging_file.path().to_path_buf();
            let _ = staging_sender.send(staging_path.clone());
            tokio::time::sleep(Duration::from_millis(100)).await;
            std::fs::write(&staging_path, b"late sidecar output")?;
            completed_in_supervisor.store(true, Ordering::Release);
            Err(anyhow::anyhow!("simulated sidecar timeout"))
        });
        let staging_path = staging_receiver.await.unwrap();

        waiter.abort();
        tokio::time::timeout(Duration::from_secs(2), async {
            while !completed.load(Ordering::Acquire) || staging_path.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        assert_eq!(std::fs::read(&final_path).unwrap(), fallback_bytes);
        validate_png_file(&final_path).unwrap();
    }

    #[tokio::test]
    async fn staging_sweep_removes_a_delayed_recreated_staging_file_only() {
        let directory = TempDir::new("unconfirmed-sidecar-cleanup");
        let final_path = directory.0.join("icon.png");
        let staging_path = unique_image_staging_path(&final_path, "icon", "png").unwrap();
        let ordinary_hidden_file = directory.0.join(".keep-me");
        std::fs::write(&staging_path, b"first sidecar output").unwrap();
        std::fs::write(&ordinary_hidden_file, b"user file").unwrap();

        sweep_stale_launcherg_staging_files(&directory.0, SystemTime::now(), Duration::ZERO);
        assert!(!staging_path.exists());
        assert!(ordinary_hidden_file.exists());

        std::fs::write(&staging_path, b"late recreated sidecar output").unwrap();
        sweep_stale_launcherg_staging_files(&directory.0, SystemTime::now(), Duration::ZERO);
        assert!(!staging_path.exists());
        assert!(ordinary_hidden_file.exists());
    }

    #[test]
    fn staging_janitor_directory_memory_is_bounded_and_deduplicated() {
        let mut directories = StagingDirectorySet::new();
        for index in 0..(STAGING_JANITOR_DIRECTORY_LIMIT + 10) {
            directories.remember(PathBuf::from(format!("directory-{index}")));
        }
        directories.remember(PathBuf::from("directory-17"));

        assert_eq!(
            directories.directories.len(),
            STAGING_JANITOR_DIRECTORY_LIMIT
        );
        assert_eq!(
            directories.directories.back(),
            Some(&PathBuf::from("directory-17"))
        );
    }

    #[tokio::test]
    async fn aborting_default_icon_waiter_leaves_no_staging_file() {
        let directory = TempDir::new("aborted-default-icon");
        let final_path = directory.0.join("icon.png");
        let waiter = save_default_icon(final_path.to_str().unwrap()).unwrap();

        waiter.abort();
        tokio::time::timeout(Duration::from_secs(1), async {
            while validate_png_file(&final_path).is_err() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
    }

    #[test]
    fn invalid_existing_thumbnail_is_replaced_only_after_complete_staging() {
        let directory = TempDir::new("invalid-existing-thumbnail");
        let final_path = directory.0.join("thumbnail.png");
        std::fs::write(&final_path, b"corrupt thumbnail").unwrap();

        save_thumbnail_bytes_atomically(&test_png_bytes([10, 20, 30, 255]), &final_path).unwrap();

        validate_png_file(&final_path).unwrap();
        assert!(!has_staging_file(&directory.0));
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
    }

    #[test]
    fn invalid_downloaded_thumbnail_leaves_no_partial_file() {
        let directory = TempDir::new("invalid-downloaded-thumbnail");
        let final_path = directory.0.join("thumbnail.png");

        let result = save_thumbnail_bytes_atomically(b"not an image", &final_path);

        assert!(result.is_err());
        assert!(!final_path.exists());
        assert!(!has_staging_file(&directory.0));
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 0);
    }

    #[test]
    fn competing_thumbnail_producer_keeps_the_first_complete_winner() {
        let directory = TempDir::new("competing-thumbnail");
        let final_path = directory.0.join("thumbnail.png");
        save_thumbnail_bytes_atomically(&test_png_bytes([255, 0, 0, 255]), &final_path).unwrap();
        let first_thumbnail = std::fs::read(&final_path).unwrap();

        save_thumbnail_bytes_atomically(&test_png_bytes([0, 0, 255, 255]), &final_path).unwrap();

        assert_eq!(std::fs::read(&final_path).unwrap(), first_thumbnail);
        assert!(!has_staging_file(&directory.0));
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
    }

    #[test]
    fn concurrent_thumbnail_repair_publishes_one_complete_winner() {
        let directory = TempDir::new("concurrent-thumbnail-repair");
        let final_path = directory.0.join("thumbnail.png");
        std::fs::write(&final_path, b"corrupt thumbnail").unwrap();
        let start = Arc::new(std::sync::Barrier::new(2));

        let first_start = start.clone();
        let first_path = final_path.clone();
        let first = std::thread::spawn(move || {
            first_start.wait();
            save_thumbnail_bytes_atomically(&test_png_bytes([255, 0, 0, 255]), &first_path)
        });
        let second_path = final_path.clone();
        let second = std::thread::spawn(move || {
            start.wait();
            save_thumbnail_bytes_atomically(&test_png_bytes([0, 0, 255, 255]), &second_path)
        });

        first.join().unwrap().unwrap();
        second.join().unwrap().unwrap();

        let decoded = image::open(&final_path).unwrap().to_rgba8();
        let pixel = decoded.get_pixel(0, 0).0;
        assert!(pixel == [255, 0, 0, 255] || pixel == [0, 0, 255, 255]);
        assert!(!has_staging_file(&directory.0));
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
    }

    #[test]
    fn failed_manual_thumbnail_update_preserves_the_old_image() {
        let directory = TempDir::new("failed-manual-thumbnail");
        let final_path = directory.0.join("thumbnail.png");
        let source_path = directory.0.join("invalid-source.png");
        let old_image = test_png_bytes([20, 40, 60, 255]);
        std::fs::write(&final_path, &old_image).unwrap();
        std::fs::write(&source_path, b"invalid replacement").unwrap();

        let result = replace_game_image_atomically("thumbnail", &source_path, &final_path);

        assert!(result.is_err());
        assert_eq!(std::fs::read(&final_path).unwrap(), old_image);
        assert!(!has_staging_file(&directory.0));
    }

    #[test]
    fn successful_manual_thumbnail_update_atomically_replaces_the_old_image() {
        let directory = TempDir::new("successful-manual-thumbnail");
        let final_path = directory.0.join("thumbnail.png");
        let source_path = directory.0.join("replacement.png");
        let old_image = test_png_bytes([20, 40, 60, 255]);
        let new_image = test_png_bytes([200, 180, 160, 255]);
        std::fs::write(&final_path, &old_image).unwrap();
        std::fs::write(&source_path, &new_image).unwrap();

        replace_game_image_atomically("thumbnail", &source_path, &final_path).unwrap();

        assert_ne!(std::fs::read(&final_path).unwrap(), old_image);
        validate_png_file(&final_path).unwrap();
        assert!(!has_staging_file(&directory.0));
    }

    #[test]
    fn manual_thumbnail_wins_regardless_of_automatic_publish_order() {
        let directory = TempDir::new("manual-thumbnail-wins");
        let final_path = directory.0.join("thumbnail.png");
        let manual_path = directory.0.join("manual.png");
        let auto_image = test_png_bytes([10, 20, 30, 255]);
        let manual_image = test_png_bytes([200, 180, 160, 255]);
        std::fs::write(&manual_path, &manual_image).unwrap();

        replace_game_image_atomically("thumbnail", &manual_path, &final_path).unwrap();
        save_thumbnail_bytes_atomically(&auto_image, &final_path).unwrap();
        assert_eq!(
            image::open(&final_path)
                .unwrap()
                .to_rgba8()
                .get_pixel(0, 0)
                .0,
            [200, 180, 160, 255]
        );

        std::fs::remove_file(&final_path).unwrap();
        save_thumbnail_bytes_atomically(&auto_image, &final_path).unwrap();
        replace_game_image_atomically("thumbnail", &manual_path, &final_path).unwrap();
        assert_eq!(
            image::open(&final_path)
                .unwrap()
                .to_rgba8()
                .get_pixel(0, 0)
                .0,
            [200, 180, 160, 255]
        );
        assert!(!has_staging_file(&directory.0));
    }

    #[test]
    fn manual_icon_keeps_the_existing_ico_container_format() {
        let directory = TempDir::new("manual-icon-format");
        let source_path = directory.0.join("source.png");
        let final_path = directory.0.join("icon.png");
        std::fs::write(&source_path, test_png_bytes([10, 20, 30, 255])).unwrap();

        replace_game_image_atomically("icon", &source_path, &final_path).unwrap();

        validate_ico_file(&final_path).unwrap();
        assert_eq!(&std::fs::read(&final_path).unwrap()[..4], &[0, 0, 1, 0]);
        assert!(!has_staging_file(&directory.0));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 8)]
    async fn fifty_thumbnail_pipelines_never_exceed_the_decode_limit() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let operations = (0..50).map(|_| {
            let active = active.clone();
            let peak = peak.clone();
            tokio::spawn(async move {
                with_thumbnail_pipeline_slot(async move {
                    let current = active.fetch_add(1, Ordering::SeqCst) + 1;
                    peak.fetch_max(current, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    active.fetch_sub(1, Ordering::SeqCst);
                    Ok(())
                })
                .await
            })
        });
        for result in futures::future::join_all(operations).await {
            result.unwrap().unwrap();
        }

        assert_eq!(peak.load(Ordering::SeqCst), THUMBNAIL_PIPELINE_CONCURRENCY);
        assert_eq!(active.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn oversized_thumbnail_dimensions_are_rejected_before_decode() {
        assert!(validate_thumbnail_dimensions(4096, 4096).is_ok());
        assert!(validate_thumbnail_dimensions(THUMBNAIL_MAX_DIMENSION + 1, 1).is_err());
        assert!(validate_thumbnail_dimensions(8192, 8192).is_err());
    }

    #[tokio::test]
    async fn chunked_thumbnail_body_has_a_hard_size_limit() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0_u8; 1024];
            let _ = stream.read(&mut request).await;
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n\
                      28\r\n1234567890123456789012345678901234567890\r\n\
                      28\r\n1234567890123456789012345678901234567890\r\n\
                      0\r\n\r\n",
                )
                .await
                .unwrap();
        });
        let client = thumbnail_http_client(Duration::from_secs(1), Duration::from_secs(1)).unwrap();
        let mut response = client
            .get(format!("http://{address}/thumbnail.png"))
            .send()
            .await
            .unwrap();

        let error = read_bounded_thumbnail_body(&mut response, 64)
            .await
            .unwrap_err();
        server.await.unwrap();

        assert!(error.to_string().contains("exceeds 64 bytes"));
    }

    #[tokio::test]
    async fn thumbnail_response_body_wait_has_a_deadline() {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (_stream, _) = listener.accept().await.unwrap();
            tokio::time::sleep(Duration::from_secs(1)).await;
        });
        let client =
            thumbnail_http_client(Duration::from_millis(30), Duration::from_millis(30)).unwrap();

        let result = save_thumbnail_url(
            &client,
            &format!("http://{address}/thumbnail.png"),
            "unused-timeout-thumbnail.png",
            tokio::time::Instant::now() + Duration::from_secs(1),
        )
        .await;
        server.abort();

        assert!(result.is_err());
        assert!(result.unwrap_err().to_string().contains("timed out"));
    }
}

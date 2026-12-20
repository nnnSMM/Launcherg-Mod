use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf, Prefix},
};

use serde::Deserialize;
use crate::infrastructure::repositoryimpl::driver::{Db, SHORTCUT_DB};

#[derive(Deserialize)]
struct DmmConfigFile {
    contents: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Installation {
    product_id: Option<serde_json::Value>,
    game_type: Option<serde_json::Value>,
    detail: InstallDetail,
}

#[derive(Deserialize)]
struct InstallDetail {
    installed: bool,
    path: PathBuf,
}

fn parse_installations(bytes: &[u8]) -> anyhow::Result<Vec<Installation>> {
    let config: DmmConfigFile = serde_json::from_slice(bytes).map_err(|error| {
        anyhow::anyhow!(
            "DMM install settings could not be parsed ({:?})",
            error.classify()
        )
    })?;
    Ok(config
        .contents
        .into_iter()
        .filter_map(|entry| serde_json::from_value::<Installation>(entry).ok())
        .filter(|entry| entry.detail.installed && entry.detail.path.is_absolute())
        .collect())
}

fn read_installations(path: &Path) -> anyhow::Result<Vec<Installation>> {
    const MAX_CONFIG_BYTES: u64 = 4 * 1024 * 1024;
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(MAX_CONFIG_BYTES + 1)
        .read_to_end(&mut bytes)?;
    anyhow::ensure!(
        bytes.len() as u64 <= MAX_CONFIG_BYTES,
        "DMM install settings exceed size limit"
    );
    parse_installations(&bytes)
}

fn existing_directory(path: &Path) -> Option<PathBuf> {
    let directory = path.canonicalize().ok()?;
    (directory.is_dir() && directory.parent().is_some()).then_some(directory)
}

pub(crate) fn read_dmm_install_dirs(path: &Path) -> anyhow::Result<Vec<PathBuf>> {
    Ok(install_directories(&read_installations(path)?))
}

fn install_directories(entries: &[Installation]) -> Vec<PathBuf> {
    entries
        .iter()
        .filter_map(|entry| existing_directory(&entry.detail.path))
        .collect()
}

fn dmm_config_path() -> Option<PathBuf> {
    Some(
        dirs::config_dir()?
            .join("dmmgameplayer5")
            .join("dmmgame.cnf"),
    )
}

#[derive(Default)]
pub(crate) struct DmmInstallations(Vec<Installation>);

impl DmmInstallations {
    pub(crate) fn read_current() -> Self {
        Self(
            dmm_config_path()
                .and_then(|path| read_installations(&path).ok())
                .unwrap_or_default(),
        )
    }

    pub(crate) fn directories(&self) -> Vec<PathBuf> {
        install_directories(&self.0)
    }

    pub(crate) fn registration_needs_shortcut(&self, path: &Path) -> bool {
        self.registration_needs_shortcut_in(path, super::dmm_player::shortcut_folders)
    }

    fn registration_needs_shortcut_in(
        &self,
        path: &Path,
        folders: impl FnOnce() -> Vec<PathBuf>,
    ) -> bool {
        if !is_dmm_executable_path(path) || self.0.is_empty() {
            return false;
        }
        let Some(executable) = canonical_dmm_executable(path) else {
            return false;
        };
        let (body, _) = resolve_body(&executable, &self.0);
        resolve_installed_dmm_executable(&body, &self.0, folders)
            .is_err_and(|error| error.is::<StoreShortcutRequired>())
    }
}

struct PlayLink<'a> {
    uri: &'a str,
    product_id: &'a str,
    game_type: &'a str,
    icon_file: Option<&'a str>,
}

fn parse_play_link(contents: &str) -> Option<PlayLink<'_>> {
    let mut shortcut_section = false;
    let mut section_seen = false;
    let mut url = None;
    let mut icon_file = None;
    for line in contents
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
    {
        if line.starts_with('[') {
            shortcut_section = line.eq_ignore_ascii_case("[InternetShortcut]");
            if shortcut_section && std::mem::replace(&mut section_seen, true) {
                return None;
            }
        } else if shortcut_section {
            let Some((key, value)) = line.split_once('=') else {
                continue;
            };
            let value = value.trim();
            if key.trim().eq_ignore_ascii_case("URL") {
                if url.replace(value).is_some() {
                    return None;
                }
            } else if key.trim().eq_ignore_ascii_case("IconFile")
                && icon_file.replace(value).is_some()
            {
                return None;
            }
        }
    }

    parse_play_uri(url?, icon_file)
}

fn parse_play_uri<'a>(uri: &'a str, icon_file: Option<&'a str>) -> Option<PlayLink<'a>> {
    let (scheme, route) = uri.split_once("://")?;
    if !scheme.eq_ignore_ascii_case("dmmgameplayer") {
        return None;
    }
    let mut parts = route.split('/');
    let (
        Some("play"),
        Some(game_type @ "GMAIN"),
        Some(product_id),
        Some(client),
        Some("win"),
        None,
    ) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    )
    else {
        return None;
    };
    if product_id.is_empty()
        || product_id.len() > 128
        || !product_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        || client.len() != 4
        || !client.bytes().all(|byte| byte.is_ascii_alphanumeric())
    {
        return None;
    }

    Some(PlayLink {
        uri,
        product_id,
        game_type,
        icon_file,
    })
}

pub(crate) struct DmmShortcutTarget {
    pub install_dir: PathBuf,
    pub executable: Option<PathBuf>,
}

fn unique_install_dir(product_id: &str, game_type: &str, entries: &[Installation]) -> Option<PathBuf> {
    let mut matching = entries.iter().filter(|entry| {
        entry
            .product_id
            .as_ref()
            .and_then(serde_json::Value::as_str)
            == Some(product_id)
            && entry.game_type.as_ref().and_then(serde_json::Value::as_str) == Some(game_type)
    });
    let entry = matching.next()?;
    if matching.next().is_some() {
        return None;
    }
    let install_dir = existing_directory(&entry.detail.path)?;
    if entries
        .iter()
        .filter(|other| !std::ptr::eq(*other, entry))
        .any(|other| {
            existing_directory(&other.detail.path).is_some_and(|other| {
                install_dir.starts_with(&other) || other.starts_with(&install_dir)
            })
        })
    {
        return None;
    }

    Some(install_dir)
}

fn select_target(link: PlayLink<'_>, entries: &[Installation]) -> Option<DmmShortcutTarget> {
    let install_dir = unique_install_dir(link.product_id, link.game_type, entries)?;
    let executable = link.icon_file.filter(|path| !path.chars().any(char::is_control))
        .map(Path::new)
        .filter(|path| path.is_absolute() && matches!(
            path.components().next(),
            Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        ))
        .and_then(|path| path.canonicalize().ok())
        .filter(|path| path.is_file() && path.starts_with(&install_dir)
            && path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("exe")));
    Some(DmmShortcutTarget {
        install_dir,
        executable,
    })
}

pub(crate) fn resolve_explicit_dmm_shortcut(contents: &str) -> Option<DmmShortcutTarget> {
    let link = parse_play_link(contents)?;
    let config = dmm_config_path()?;
    let mut target = select_target(link, &read_installations(&config).ok()?)?;
    target.executable = target.executable.filter(|path| is_kirikiri_game(path));
    Some(target)
}

/// An existing official launch request whose body matches the registered EXE.
pub(crate) struct DmmExecutableLaunch {
    pub scope: DmmLaunchScope,
    uri: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DmmLaunchScope {
    pub registered_executable: PathBuf,
    pub executable: PathBuf,
    pub install_dir: PathBuf,
    pub product_id: String,
    pub game_type: String,
}

impl DmmExecutableLaunch {
    pub(crate) fn open(self, player: super::dmm_player::VerifiedDmmPlayer) -> anyhow::Result<()> {
        player.open(&self.uri)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DmmMembership {
    Unmatched,
    Registered,
    Ambiguous,
}

fn membership(executable: &Path, entries: &[Installation]) -> DmmMembership {
    let count = entries.iter().filter_map(|entry| existing_directory(&entry.detail.path))
        .filter(|directory| executable.starts_with(directory)).take(2).count();
    match count {
        0 => DmmMembership::Unmatched,
        1 => DmmMembership::Registered,
        _ => DmmMembership::Ambiguous,
    }
}

pub(crate) fn dmm_membership(executable: &Path) -> DmmMembership {
    resolve_body(executable, &DmmInstallations::read_current().0).1
}

// Always prefer an actual installation path. A copied game may only borrow
// the official launch target when exactly one installed body matches.
fn resolve_body(registered: &Path, entries: &[Installation]) -> (PathBuf, DmmMembership) {
    let direct = membership(registered, entries);
    if direct == DmmMembership::Unmatched && !entries.is_empty()
        && is_dmm_executable_path(registered) && is_kirikiri_game(registered)
    {
        match copied_body(registered, entries) {
            Ok(Some(body)) => return (body, DmmMembership::Registered),
            Err(_) => return (registered.to_owned(), DmmMembership::Ambiguous),
            Ok(None) => {}
        }
    }
    (registered.to_owned(), direct)
}

fn copied_body(registered: &Path, entries: &[Installation]) -> anyhow::Result<Option<PathBuf>> {
    let name = registered.file_name().ok_or_else(|| anyhow::anyhow!("Missing EXE name"))?;
    let size = registered.metadata()?.len();
    let mut digest = None;
    let mut found = None;
    let mut remaining = 32_768usize;
    for entry in entries {
        let Some(dir) = existing_directory(&entry.detail.path) else { continue };
        for item in walkdir::WalkDir::new(&dir).follow_links(false) {
            anyhow::ensure!(remaining > 0, "Incomplete DMM search");
            remaining -= 1;
            let item = item?;
            if !item.file_type().is_file() || !item.file_name().eq_ignore_ascii_case(name)
                || item.metadata()?.len() != size
            {
                continue;
            }
            let candidate = item.path().canonicalize()?;
            if !candidate.starts_with(&dir) || !is_dmm_executable_path(&candidate) {
                continue;
            }
            let expected = match &digest {
                Some(hash) => hash,
                None => digest.insert(super::file::file_digest(registered, size)?),
            };
            if super::file::file_digest(&candidate, size)?.as_ref() != expected.as_ref() {
                continue;
            }
            anyhow::ensure!(found.is_none(), "Ambiguous DMM executable");
            found = Some(candidate);
        }
    }
    let Some(body) = found else { return Ok(None) };
    let Some((directory, entry)) = dmm_executable_installation(&body, entries) else {
        return Ok(None);
    };
    let id = entry.product_id.as_ref().and_then(serde_json::Value::as_str)
        .filter(|id| !id.is_empty()).ok_or_else(|| anyhow::anyhow!("Missing DMM product"))?;
    anyhow::ensure!(unique_install_dir(id, "GMAIN", entries) == Some(directory), "Ambiguous DMM product");
    Ok(Some(body))
}

#[derive(Debug, thiserror::Error)]
#[error("STORE_SHORTCUT_REQUIRED")]
pub(crate) struct StoreShortcutRequired;

#[cfg(test)]
pub(crate) fn resolve_dmm_executable_launch(
    path: &Path,
) -> anyhow::Result<Option<DmmExecutableLaunch>> {
    inspect_dmm_executable(path, false).0
}

pub(crate) fn inspect_dmm_executable(
    path: &Path,
    classify: bool,
) -> (anyhow::Result<Option<DmmExecutableLaunch>>, DmmMembership) {
    if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("exe")) {
        return (Ok(None), DmmMembership::Unmatched);
    }
    let installations = DmmInstallations::read_current();
    if installations.0.is_empty() {
        return (Ok(None), DmmMembership::Unmatched);
    }
    let Ok(executable) = path.canonicalize() else {
        return (Ok(None), DmmMembership::Unmatched);
    };
    if !is_dmm_executable_path(path) || super::file::steamapps_ancestor(&executable).is_some() {
        let membership = if classify { membership(&executable, &installations.0) } else { DmmMembership::Unmatched };
        return (Ok(None), membership);
    }
    let (body, membership) = resolve_body(&executable, &installations.0);
    let mut launch = resolve_installed_dmm_executable(
        &body,
        &installations.0,
        super::dmm_player::shortcut_folders,
    );
    if let Ok(Some(launch)) = &mut launch {
        launch.scope.registered_executable = executable;
    }
    (launch, membership)
}

fn is_dmm_executable_path(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        && super::file::steamapps_ancestor(path).is_none()
}

fn canonical_dmm_executable(path: &Path) -> Option<PathBuf> {
    let executable = path.canonicalize().ok()?;
    super::file::steamapps_ancestor(&executable)
        .is_none()
        .then_some(executable)
}

fn has_known_required_dmm_executable_name(executable: &Path) -> bool {
    executable
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("Kinsenka.exe"))
}

fn is_player_required_edition(entry: &Installation) -> bool {
    // The public product page requires the Player, and its local ID was
    // confirmed against a shortcut produced by the Player.
    // https://dlsoft.dmm.com/detail/fwing_0045/
    entry
        .product_id
        .as_ref()
        .and_then(serde_json::Value::as_str)
        == Some("gp_fw87m55i")
        && entry.game_type.as_ref().and_then(serde_json::Value::as_str) == Some("GMAIN")
}

fn resolve_installed_dmm_executable(
    executable: &Path,
    entries: &[Installation],
    folders: impl FnOnce() -> Vec<PathBuf>,
) -> anyhow::Result<Option<DmmExecutableLaunch>> {
    let Some((directory, entry)) = dmm_executable_installation(executable, entries) else {
        return Ok(None);
    };
    if is_kirikiri_game(executable) {
        return required_shortcut(SHORTCUT_DB.get(), executable, entries, folders).map(Some);
    }
    // Keep the confirmed edition protected even if version metadata is unreadable.
    if is_player_required_edition(entry)
        && executable.parent() == Some(directory.as_path())
        && has_known_required_dmm_executable_name(executable)
    {
        return Err(StoreShortcutRequired.into());
    }
    Ok(None)
}

fn required_shortcut(
    db: Option<&Db>,
    executable: &Path,
    entries: &[Installation],
    folders: impl FnOnce() -> Vec<PathBuf>,
) -> anyhow::Result<DmmExecutableLaunch> {
    cached_or_discover(db, executable, entries, folders)
        .ok_or_else(|| StoreShortcutRequired.into())
}

pub(crate) fn registered_dmm_executable_scope(executable: &Path) -> Option<DmmShortcutTarget> {
    if super::file::steamapps_ancestor(executable).is_some() {
        return None;
    }
    let config = dmm_config_path()?;
    let entries = read_installations(&config).ok()?;
    let (body, _) = resolve_body(executable, &entries);
    let (directory, _) = dmm_executable_installation(&body, &entries)?;
    is_kirikiri_game(&body).then_some(DmmShortcutTarget {
        install_dir: directory,
        executable: Some(body),
    })
}

fn dmm_executable_installation<'a>(
    executable: &Path,
    entries: &'a [Installation],
) -> Option<(PathBuf, &'a Installation)> {
    let mut directories = entries.iter().filter_map(|entry| {
        let directory = existing_directory(&entry.detail.path)?;
        executable
            .starts_with(&directory)
            .then_some((directory, entry))
    });
    let (directory, entry) = directories.next()?;
    (directories.next().is_none()
        && entry.game_type.as_ref().and_then(serde_json::Value::as_str) == Some("GMAIN"))
    .then_some((directory, entry))
}

fn matching_launch(
    link: PlayLink<'_>,
    executable: &Path,
    entries: &[Installation],
) -> Option<DmmExecutableLaunch> {
    let PlayLink { uri, product_id, game_type, .. } = link;
    let target = select_target(link, entries)?;
    if target.executable.as_deref() != Some(executable) {
        return None;
    }
    Some(DmmExecutableLaunch {
        scope: DmmLaunchScope {
            registered_executable: executable.to_path_buf(),
            executable: executable.to_path_buf(),
            install_dir: target.install_dir,
            product_id: product_id.to_owned(),
            game_type: game_type.to_owned(),
        },
        uri: uri.to_owned(),
    })
}

fn read_matching_shortcut(
    path: &str,
    executable: &Path,
    entries: &[Installation],
) -> Option<DmmExecutableLaunch> {
    if !super::file::is_internet_shortcut(path) || !Path::new(path).is_file() {
        return None;
    }
    let contents = super::file::read_internet_shortcut_with_limit(path, 16 * 1024).ok()?;
    matching_launch(parse_play_link(&contents)?, executable, entries)
}

fn restore_launch(
    (dir, uri): &(String, String),
    executable: &Path,
    entries: &[Installation],
) -> Option<DmmExecutableLaunch> {
    let link = parse_play_uri(uri, executable.to_str())?;
    let launch = matching_launch(link, executable, entries)?;
    (launch.scope.install_dir == Path::new(dir)).then_some(launch)
}

fn cached_or_discover(
    db: Option<&Db>,
    executable: &Path,
    entries: &[Installation],
    folders: impl FnOnce() -> Vec<PathBuf>,
) -> Option<DmmExecutableLaunch> {
    let previous = db.and_then(|db| db.dmm_shortcut(executable.to_str()?).ok());
    if let Some(launch) = previous.as_ref().and_then(Option::as_ref)
        .and_then(|row| restore_launch(row, executable, entries))
    {
        return Some(launch);
    }
    let launch = find_launch_in_shortcut_folders(executable, entries, folders())?;
    // A failed cache read/write must never prevent a verified launch.
    if let (Some(db), Some(old), Some(exe), Some(dir)) =
        (db, previous, executable.to_str(), launch.scope.install_dir.to_str())
    {
        let _ = db.save_dmm_shortcut(exe, dir, &launch.uri, Some(&old.unwrap_or_default()));
    }
    Some(launch)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ShortcutAction {
    Status,
    Search,
    Select(String),
}

pub(crate) fn manage_shortcut(path: &Path, action: ShortcutAction) -> anyhow::Result<Option<bool>> {
    if !is_dmm_executable_path(path) {
        return Ok(None);
    }
    let entries = DmmInstallations::read_current();
    let Some(executable) = canonical_dmm_executable(path) else {
        return Ok(None);
    };
    let (executable, _) = resolve_body(&executable, &entries.0);
    if dmm_executable_installation(&executable, &entries.0).is_none() || !is_kirikiri_game(&executable) {
        return Ok(None);
    }
    let db = SHORTCUT_DB.get().ok_or_else(|| anyhow::anyhow!("DMM_CACHE_UNAVAILABLE"))?;
    let exe = executable.to_str().ok_or_else(|| anyhow::anyhow!("DMM_INVALID_PATH"))?;
    let launch = match action {
        ShortcutAction::Status => {
            return Ok(Some(db.dmm_shortcut(exe)?.as_ref()
                .and_then(|row| restore_launch(row, &executable, &entries.0)).is_some()));
        }
        ShortcutAction::Search => find_launch_in_shortcut_folders(
            &executable, &entries.0, super::dmm_player::shortcut_folders(),
        ),
        ShortcutAction::Select(file) => read_matching_shortcut(&file, &executable, &entries.0),
    };
    let Some(launch) = launch else {
        return Ok(Some(false));
    };
    let dir = launch.scope.install_dir.to_str().ok_or_else(|| anyhow::anyhow!("DMM_INVALID_PATH"))?;
    db.save_dmm_shortcut(exe, dir, &launch.uri, None)?;
    Ok(Some(true))
}

fn find_launch_in_shortcut_folders(
    executable: &Path,
    entries: &[Installation],
    folders: impl IntoIterator<Item = PathBuf>,
) -> Option<DmmExecutableLaunch> {
    const MAX_ENTRIES_PER_FOLDER: usize = 512;
    let mut chosen: Option<DmmExecutableLaunch> = None;
    for folder in folders {
        let Ok(folder) = folder.canonicalize() else {
            continue;
        };
        let paths = walkdir::WalkDir::new(&folder)
            .max_depth(4)
            .follow_links(false)
            .into_iter()
            .filter_entry(|entry| {
                !entry.file_type().is_dir()
                    || entry
                        .path()
                        .canonicalize()
                        .is_ok_and(|path| path.starts_with(&folder))
            });
        for (index, entry) in paths.enumerate() {
            if index >= MAX_ENTRIES_PER_FOLDER {
                return None;
            }
            let Ok(entry) = entry else { continue };
            if !entry.file_type().is_file()
                || !entry
                    .path()
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("url"))
            {
                continue;
            }
            let Ok(path) = entry.path().canonicalize() else {
                continue;
            };
            let Some(path_string) = path.to_str().filter(|_| path.starts_with(&folder)) else {
                continue;
            };
            let Some(candidate) = read_matching_shortcut(path_string, executable, entries) else {
                continue;
            };
            if chosen.as_ref().is_some_and(|current| current.uri != candidate.uri) {
                return None;
            }
            chosen = Some(candidate);
        }
    }
    chosen
}

// The icon path is also used by setup tools and launchers. Require engine
// metadata observed on the actual game binary before using it for tracking.
#[cfg(windows)]
fn is_kirikiri_game(path: &Path) -> bool {
    super::windows::version_fields_match(
        path,
        &[
            ("OriginalFilename", "tvpwin32.exe"),
            ("InternalName", "tvp2/win32"),
        ],
    )
}

#[cfg(not(windows))]
fn is_kirikiri_game(_path: &Path) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINK: &str =
        "[InternetShortcut]\r\nURL=dmmgameplayer://play/GMAIN/synthetic_title/abcd/win\r\n";

    #[test]
    fn copied_executable_requires_unique_name_size_digest_and_product() {
        let root = std::env::temp_dir().join(format!("dmm-copy-{}", uuid::Uuid::new_v4()));
        let first = root.join("first");
        let second = root.join("second");
        fs::create_dir_all(first.join("bin")).unwrap();
        fs::create_dir_all(&second).unwrap();
        let registered = root.join("Game.exe");
        let installed = first.join("bin").join("Game.exe");
        let duplicate = second.join("Game.exe");
        let catalog = |id: &str| parse_installations(serde_json::json!({"contents":[
            {"productId":"synthetic_title","gameType":"GMAIN","detail":{"installed":true,"path":first}},
            {"productId":id,"gameType":"GMAIN","detail":{"installed":true,"path":second}}
        ]}).to_string().as_bytes()).unwrap();
        let entries = catalog("other");
        fs::write(&registered, b"game").unwrap();
        fs::write(first.join("Other.exe"), b"game").unwrap();
        fs::write(&installed, b"larger").unwrap();
        assert!(copied_body(&registered, &entries).unwrap().is_none());
        fs::write(&installed, b"fake").unwrap();
        assert!(copied_body(&registered, &entries).unwrap().is_none());
        fs::write(&installed, b"game").unwrap();
        let body = copied_body(&registered, &entries).unwrap().unwrap();
        assert_eq!(body, installed.canonicalize().unwrap());
        let link = format!("{LINK}IconFile={}", installed.display());
        let launch = matching_launch(parse_play_link(&link).unwrap(), &body, &entries).unwrap();
        assert_eq!(launch.scope.executable, body);
        assert!(copied_body(&registered, &catalog("synthetic_title")).is_err());
        fs::write(&duplicate, b"game").unwrap();
        assert!(copied_body(&registered, &entries).is_err());
        assert_eq!(resolve_body(&body, &entries), (body, DmmMembership::Registered));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "requires an installed DMM game and a separate registered copy"]
    fn local_dmm_copy_matches_installed_body_without_launching() {
        let registered = PathBuf::from(std::env::var_os("LAUNCHERG_DMM_COPY").unwrap())
            .canonicalize().unwrap();
        let installed = PathBuf::from(std::env::var_os("LAUNCHERG_DMM_BODY").unwrap())
            .canonicalize().unwrap();
        assert_ne!(registered, installed);
        let entries = DmmInstallations::read_current();
        assert_eq!(membership(&registered, &entries.0), DmmMembership::Unmatched);
        assert_eq!(resolve_body(&registered, &entries.0), (installed.clone(), DmmMembership::Registered));
        assert!(is_kirikiri_game(&installed));
        let (launch, membership) = inspect_dmm_executable(&registered, true);
        assert_eq!(membership, DmmMembership::Registered);
        match launch {
            Ok(Some(launch)) => {
                assert_eq!(launch.scope.registered_executable, registered);
                assert_eq!(launch.scope.executable, installed);
            }
            Err(error) => assert!(error.is::<StoreShortcutRequired>()),
            Ok(None) => panic!("A DMM copy must never fall back to direct launch"),
        }
    }

    #[test]
    fn only_unambiguous_observed_play_routes_provide_a_product() {
        let parsed = parse_play_link(LINK).unwrap();
        assert_eq!(
            (parsed.game_type, parsed.product_id),
            ("GMAIN", "synthetic_title")
        );
        for suffix in ["?launch=1", "#frag", "/extra", "%2f"] {
            assert!(parse_play_link(&format!("{}{suffix}", LINK.trim_end())).is_none());
        }
        for invalid in [
            LINK.replace("/play/", "/details/"),
            LINK.replace("://play/", "://details/"),
            LINK.replace("GMAIN", "AMAIN"),
            LINK.replace("synthetic_title", "other%2Ftitle"),
            format!("{LINK}{LINK}"),
            format!("{LINK}URL=https://example.invalid/\r\n"),
        ] {
            assert!(parse_play_link(&invalid).is_none());
        }
    }

    #[test]
    fn product_scope_requires_one_install_and_icon_containment() {
        let root =
            std::env::temp_dir().join(format!("launcherg-dmm-target-{}", uuid::Uuid::new_v4()));
        let install = root.join("game");
        fs::create_dir_all(&install).unwrap();
        let executable = install.join("game.exe");
        let outside = root.join("other.exe");
        fs::write(&executable, []).unwrap();
        fs::write(&outside, []).unwrap();
        let entry = serde_json::json!({ "productId": "synthetic_title", "gameType": "GMAIN",
            "detail": { "installed": true, "path": install } });
        let catalog = serde_json::json!({ "contents": [entry, { "detail": "invalid" }] });
        let entries = parse_installations(catalog.to_string().as_bytes()).unwrap();
        let contents = format!("{LINK}IconFile={}\r\n", executable.display());
        let target = select_target(parse_play_link(&contents).unwrap(), &entries).unwrap();
        assert_eq!(target.install_dir, install.canonicalize().unwrap());
        assert!(!is_kirikiri_game(&executable));
        assert_eq!(target.executable, Some(executable.canonicalize().unwrap()));

        let escaped = format!("{LINK}IconFile={}\r\n", outside.display());
        assert!(select_target(parse_play_link(&escaped).unwrap(), &entries)
            .unwrap()
            .executable
            .is_none());
        let shared = serde_json::json!({ "contents": [entry, { "productId": "other",
            "gameType": "GMAIN", "detail": { "installed": true, "path": install } }] });
        let shared = parse_installations(shared.to_string().as_bytes()).unwrap();
        assert!(select_target(parse_play_link(&contents).unwrap(), &shared).is_none());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "requires LAUNCHERG_DMM_VERIFY_SHORTCUT pointing to a local official shortcut"]
    fn resolves_local_official_shortcut_without_launching() {
        let path = std::env::var("LAUNCHERG_DMM_VERIFY_SHORTCUT").expect("set the shortcut path");
        let contents =
            super::super::file::read_internet_shortcut(&path).expect("read the local shortcut");
        let target = resolve_explicit_dmm_shortcut(&contents).expect("resolve installed product");
        assert!(
            target.executable.is_some(),
            "no supported game executable was identified"
        );
    }

    #[test]
    fn saved_shortcut_survives_removal_and_requires_the_same_installation() {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1).enable_all().build().unwrap();
        let _guard = runtime.enter();
        let pool = runtime.block_on(sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1).connect("sqlite::memory:")).unwrap();
        runtime.block_on(sqlx::query(include_str!("../migrations/V20__dmm_shortcuts.sql"))
            .execute(&pool)).unwrap();
        let db = Db(std::sync::Arc::new(pool));
        let root = std::env::temp_dir().join(format!("dmm-cache-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let exe = root.join("game.exe");
        fs::write(&exe, []).unwrap();
        let exe = exe.canonicalize().unwrap();
        let file = root.join("game.url");
        let contents = format!("{LINK}IconFile={}", exe.display());
        let mut entries = parse_installations(serde_json::json!({"contents":[{
            "productId":"synthetic_title","gameType":"GMAIN","detail":{"installed":true,"path":root}
        }]}).to_string().as_bytes()).unwrap();
        assert!(required_shortcut(Some(&db), &exe, &entries, || vec![root.clone()])
            .is_err_and(|error| error.is::<StoreShortcutRequired>()));
        fs::write(&file, &contents).unwrap();
        let first = required_shortcut(Some(&db), &exe, &entries, || vec![root.clone()]).unwrap();
        fs::remove_file(&file).unwrap();
        let restored = required_shortcut(Some(&db), &exe, &entries, || panic!("unexpected scan")).unwrap();
        assert_eq!(first.uri, restored.uri);
        let row = db.dmm_shortcut(exe.to_str().unwrap()).unwrap().unwrap();
        assert!(restore_launch(&(String::new(), row.1.clone()), &exe, &entries).is_none());
        assert!(restore_launch(&(row.0, "https://example.com".into()), &exe, &entries).is_none());
        entries[0].product_id = Some(serde_json::json!("other"));
        assert!(required_shortcut(Some(&db), &exe, &entries, Vec::new)
            .is_err_and(|error| error.is::<StoreShortcutRequired>()));
        fs::write(&file, &contents).unwrap();
        assert!(read_matching_shortcut(file.to_str().unwrap(), &exe, &entries).is_none());
        fs::write(&file, contents.replace("synthetic_title", "other")).unwrap();
        let updated = cached_or_discover(Some(&db), &exe, &entries, || vec![root.clone()]).unwrap();
        assert_eq!(updated.scope.product_id, "other");
        assert_eq!(cached_or_discover(Some(&db), &exe, &entries, Vec::new).unwrap().uri, updated.uri);
        let manual = updated.uri.replace("/abcd/", "/wxyz/");
        let dir = updated.scope.install_dir.to_str().unwrap();
        db.save_dmm_shortcut(exe.to_str().unwrap(), dir, &manual, None).unwrap();
        let stale = (dir.to_owned(), updated.uri.clone());
        db.save_dmm_shortcut(exe.to_str().unwrap(), dir, &updated.uri, Some(&stale)).unwrap();
        assert_eq!(cached_or_discover(Some(&db), &exe, &entries, Vec::new).unwrap().uri, manual);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn existing_shortcut_must_match_the_registered_executable_and_agree_with_copies() {
        let root =
            std::env::temp_dir().join(format!("launcherg-dmm-discovery-{}", uuid::Uuid::new_v4()));
        let desktop = root.join("Desktop");
        let game = root.join("Game");
        fs::create_dir_all(&desktop).unwrap();
        fs::create_dir_all(&game).unwrap();
        let executable = game.join("Game.exe");
        let other = game.join("Other.exe");
        fs::write(&executable, []).unwrap();
        fs::write(&other, []).unwrap();
        let executable = executable.canonicalize().unwrap();
        let other = other.canonicalize().unwrap();
        let catalog = serde_json::json!({"contents":[{"productId":"synthetic_title","gameType":"GMAIN",
            "detail":{"installed":true,"path":game}}]});
        let entries = parse_installations(catalog.to_string().as_bytes()).unwrap();
        let contents = format!("{LINK}IconFile={}\r\n", executable.display());
        fs::write(desktop.join("a.url"), &contents).unwrap();
        fs::write(desktop.join("b.url"), &contents).unwrap();
        let resolve =
            |exe: &Path| find_launch_in_shortcut_folders(exe, &entries, [desktop.clone()]);
        assert_eq!(resolve(&executable).unwrap().scope.executable, executable);
        assert!(resolve(&other).is_none());

        fs::write(desktop.join("b.url"), contents.replace("/abcd/", "/wxyz/")).unwrap();
        assert!(resolve(&executable).is_none());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "requires a locally installed DMM game and explicit LAUNCHERG_DMM_VERIFY_SHORTCUT"]
    fn finds_local_official_shortcut_from_its_executable() {
        let path = std::env::var("LAUNCHERG_DMM_VERIFY_SHORTCUT").expect("set the shortcut path");
        let contents =
            super::super::file::read_internet_shortcut(&path).expect("read the official shortcut");
        let expected = parse_play_link(&contents).expect("supported official shortcut");
        let game = resolve_explicit_dmm_shortcut(&contents)
            .and_then(|target| target.executable)
            .expect("locate the real game executable");
        let discovered = resolve_dmm_executable_launch(&game)
            .expect("resolve the registered executable")
            .expect("find the shortcut in a known folder");
        assert!(
            discovered.uri == expected.uri,
            "the request from the official link must stay intact"
        );
    }

    #[test]
    fn missing_engine_metadata_keeps_the_known_edition_guard_and_excludes_tools() {
        let root =
            std::env::temp_dir().join(format!("launcherg-dmm-required-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let directory = root.canonicalize().unwrap();
        let game = directory.join("Kinsenka.exe");
        let setup = directory.join("SupportTools.exe");
        let url = directory.join("Game.url");
        let lnk = directory.join("Game.lnk");
        for path in [&game, &setup, &url, &lnk] {
            fs::write(path, []).unwrap();
        }
        let entries = |product_id| {
            let config = serde_json::json!({"contents": [
                {"productId": product_id, "gameType": "GMAIN", "detail": {
                    "installed": true, "path": directory
                }}
            ]});
            parse_installations(config.to_string().as_bytes()).unwrap()
        };
        let confirmed = entries("gp_fw87m55i");
        assert_eq!(
            resolve_installed_dmm_executable(&game, &confirmed, Vec::new)
                .err()
                .map(|error| error.to_string())
                .as_deref(),
            Some("STORE_SHORTCUT_REQUIRED")
        );
        assert!(
            resolve_installed_dmm_executable(&setup, &confirmed, Vec::new)
                .unwrap()
                .is_none()
        );
        assert!(
            resolve_installed_dmm_executable(&game, &entries("different-edition"), Vec::new)
                .unwrap()
                .is_none()
        );
        let installations = DmmInstallations(confirmed);
        assert!(installations.registration_needs_shortcut_in(&game, Vec::new));
        assert!(!installations.registration_needs_shortcut_in(&setup, Vec::new));
        assert!(!installations.registration_needs_shortcut_in(&url, Vec::new));
        assert!(!installations.registration_needs_shortcut_in(&lnk, Vec::new));
        assert!(!DmmInstallations(entries("different-edition"))
            .registration_needs_shortcut_in(&game, Vec::new));
        assert!(!DmmInstallations::default().registration_needs_shortcut_in(&game, Vec::new));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "checks a local DMM game without a shortcut; requires LAUNCHERG_DMM_BODY"]
    fn local_dmm_game_without_shortcut_stops_before_direct_launch() {
        let exe = PathBuf::from(std::env::var_os("LAUNCHERG_DMM_BODY").unwrap());
        let (launch, membership) = inspect_dmm_executable(&exe, false);
        assert_eq!(membership, DmmMembership::Registered);
        assert!(launch.is_err_and(|error| error.is::<StoreShortcutRequired>()));
        assert!(DmmInstallations::read_current().registration_needs_shortcut(&exe));
    }

    #[test]
    #[ignore = "checks a local DMM edition; requires LAUNCHERG_DMM_VERIFY_SHORTCUT"]
    fn confirmed_dmm_edition_requires_its_official_shortcut() {
        let path = std::env::var("LAUNCHERG_DMM_VERIFY_SHORTCUT").expect("set the shortcut path");
        let contents =
            super::super::file::read_internet_shortcut(&path).expect("read the official shortcut");
        let executable = resolve_explicit_dmm_shortcut(&contents)
            .and_then(|target| target.executable)
            .expect("resolve the installed game");
        let config = dirs::config_dir()
            .unwrap()
            .join("dmmgameplayer5")
            .join("dmmgame.cnf");
        let entries = read_installations(&config).expect("read the installed games");
        let error = resolve_installed_dmm_executable(&executable, &entries, Vec::new)
            .err()
            .expect("a verified official link is required");
        assert!(error.is::<StoreShortcutRequired>());
        assert_eq!(error.to_string(), "STORE_SHORTCUT_REQUIRED");
        let installations = DmmInstallations(entries);
        assert!(installations.registration_needs_shortcut_in(&executable, Vec::new));
        assert!(!installations.registration_needs_shortcut(&executable));
        assert!(resolve_dmm_executable_launch(&executable)
            .unwrap()
            .is_some());
    }

    #[test]
    fn auto_import_skips_malformed_uninstalled_and_missing_entries() {
        let root =
            std::env::temp_dir().join(format!("launcherg-dmm-import-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let settings = serde_json::json!({ "contents": [
            { "productId": 42, "detail": { "installed": true, "path": root, "shortcut": "" } },
            { "detail": { "installed": "wrong" } },
            { "detail": { "installed": false, "path": root } },
            { "detail": { "installed": true, "path": root.join("missing") } }
        ]});
        let entries = parse_installations(settings.to_string().as_bytes()).unwrap();
        assert_eq!(
            install_directories(&entries),
            [root.canonicalize().unwrap()]
        );
        assert!(parse_installations(br#"{"unknown":[]}"#).is_err());
        assert!(parse_installations(b"{").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}

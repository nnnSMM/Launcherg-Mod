use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf, Prefix},
};

use serde::Deserialize;

#[derive(Deserialize)]
struct Installations {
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
    let config: Installations = serde_json::from_slice(bytes).map_err(|error| {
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
    Ok(install_directories(read_installations(path)?))
}

fn install_directories(entries: Vec<Installation>) -> Vec<PathBuf> {
    entries
        .iter()
        .filter_map(|entry| existing_directory(&entry.detail.path))
        .collect()
}

struct PlayLink<'a> {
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

    let (scheme, route) = url?.split_once("://")?;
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
        product_id,
        game_type,
        icon_file,
    })
}

pub(crate) struct DmmShortcutTarget {
    pub install_dir: PathBuf,
    pub executable: Option<PathBuf>,
}

fn select_target(link: PlayLink<'_>, entries: &[Installation]) -> Option<DmmShortcutTarget> {
    let mut matching = entries.iter().filter(|entry| {
        entry
            .product_id
            .as_ref()
            .and_then(serde_json::Value::as_str)
            == Some(link.product_id)
            && entry.game_type.as_ref().and_then(serde_json::Value::as_str) == Some(link.game_type)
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
    let config = dirs::config_dir()?
        .join("dmmgameplayer5")
        .join("dmmgame.cnf");
    let mut target = select_target(link, &read_installations(&config).ok()?)?;
    target.executable = target.executable.filter(|path| is_kirikiri_game(path));
    Some(target)
}

// The icon path is also used by setup tools and launchers. Require engine
// metadata observed on the actual game binary before using it for tracking.
#[cfg(windows)]
fn is_kirikiri_game(path: &Path) -> bool {
    use std::{ffi::c_void, os::windows::ffi::OsStrExt, ptr, slice};
    use windows::{
        core::PCWSTR,
        Win32::Storage::FileSystem::{
            GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
        },
    };

    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let path = PCWSTR(path.as_ptr());
    let size = unsafe { GetFileVersionInfoSizeW(path, None) };
    if size == 0 || size > 256 * 1024 {
        return false;
    }
    let mut buffer = vec![0_u32; (size as usize).div_ceil(4)];
    let data = buffer.as_mut_ptr().cast::<c_void>();
    if unsafe { GetFileVersionInfoW(path, 0, size, data) }.is_err() {
        return false;
    }

    // The API returns offsets into the version block. Keep every read within that block.
    let bytes = unsafe { slice::from_raw_parts(data.cast::<u8>(), size as usize) };
    let query = |key: &str, unit_bytes: usize| {
        let key: Vec<u16> = key.encode_utf16().chain(Some(0)).collect();
        let mut value: *mut c_void = ptr::null_mut();
        let mut length = 0;
        let found = unsafe { VerQueryValueW(data, PCWSTR(key.as_ptr()), &mut value, &mut length) };
        if !found.as_bool() || length == 0 {
            return None;
        }
        let offset = (value as usize).checked_sub(data as usize)?;
        let length = (length as usize).checked_mul(unit_bytes)?;
        bytes.get(offset..offset.checked_add(length)?)
    };
    let Some(translations) = query(r"\VarFileInfo\Translation", 1) else {
        return false;
    };
    if translations.len() > 256 || translations.len() % 4 != 0 {
        return false;
    }
    translations.chunks_exact(4).any(|entry| {
        let language = u16::from_le_bytes([entry[0], entry[1]]);
        let code_page = u16::from_le_bytes([entry[2], entry[3]]);
        let field_matches = |name, expected: &str| {
            let key = format!(r"\StringFileInfo\{language:04x}{code_page:04x}\{name}");
            query(&key, 2).is_some_and(|value| {
                value.strip_suffix(&[0, 0]).is_some_and(|text| {
                    text.len() == expected.len() * 2
                        && text
                            .chunks_exact(2)
                            .zip(expected.bytes())
                            .all(|(a, b)| a[1] == 0 && a[0].eq_ignore_ascii_case(&b))
                })
            })
        };
        field_matches("OriginalFilename", "tvpwin32.exe")
            && field_matches("InternalName", "tvp2/win32")
    })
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
        assert_eq!(install_directories(entries), [root.canonicalize().unwrap()]);
        assert!(parse_installations(br#"{"unknown":[]}"#).is_err());
        assert!(parse_installations(b"{").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}

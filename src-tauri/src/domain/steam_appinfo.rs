//! Read only the fields needed to compare a Steam launch option with a registered executable.
//! Cache layouts: https://github.com/xPaw/SteamAppInfo#appinfovdf

use std::{
    collections::{BTreeSet, HashMap},
    fs,
    io::Read,
    path::{Path, PathBuf},
};

use anyhow::{ensure, Context, Result};
use ring::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};

const V39: u32 = 0x0756_4427;
const V40: u32 = 0x0756_4428;
const V41: u32 = 0x0756_4429;
const V42: u32 = 0x0756_442a;
const MAX_CACHE: u64 = 256 * 1024 * 1024;
const MAX_SHARD: u64 = 32 * 1024 * 1024;
const MAX_CONFIG: u64 = 16 * 1024 * 1024;

fn bounded_file(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(limit + 1)
        .read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 <= limit,
        "Steam metadata exceeds its read limit"
    );
    Ok(bytes)
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (head, tail) = self
            .0
            .split_at_checked(n)
            .context("Truncated Steam metadata")?;
        self.0 = tail;
        Ok(head)
    }

    fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }

    fn number(&mut self) -> Result<u32> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into()?))
    }

    fn string_bytes(&mut self) -> Result<&'a [u8]> {
        let end = self
            .0
            .iter()
            .position(|b| *b == 0)
            .context("Unterminated Steam metadata string")?;
        Ok(&self.take(end + 1)?[..end])
    }

    fn string(&mut self) -> Result<&'a str> {
        Ok(std::str::from_utf8(self.string_bytes()?)?)
    }
}

fn key_table(data: &[u8], count: usize) -> Result<Vec<&str>> {
    ensure!(
        count <= data.len() && count <= 1_000_000,
        "Invalid Steam string count"
    );
    let mut source = Reader(data);
    let table = (0..count)
        .map(|_| source.string())
        .collect::<Result<Vec<_>>>()?;
    ensure!(source.0.is_empty(), "Steam string table has trailing bytes");
    Ok(table)
}

fn shard_index(app_id: u32) -> u8 {
    let h = (app_id ^ (app_id >> 16)).wrapping_mul(0x85eb_ca6b);
    let h = (h ^ (h >> 13)).wrapping_mul(0xc2b2_ae35);
    (h ^ (h >> 16)) as u8
}

fn verified_binary(hash: &[u8], bytes: &[u8]) -> Result<()> {
    let expected = digest(&SHA1_FOR_LEGACY_USE_ONLY, bytes);
    ensure!(
        expected.as_ref() == hash,
        "Steam app record checksum mismatch"
    );
    Ok(())
}

#[cfg(test)]
fn legacy_record(bytes: &[u8], app_id: u32) -> Result<(&[u8], Option<Vec<&str>>)> {
    let (mut records, table) = legacy_records(bytes, &BTreeSet::from([app_id]))?;
    Ok((records.remove(&app_id).context("Steam app is missing from its cache")?, table))
}

type LegacyRecords<'a> = (HashMap<u32, &'a [u8]>, Option<Vec<&'a str>>);

fn legacy_records<'a>(bytes: &'a [u8], ids: &BTreeSet<u32>) -> Result<LegacyRecords<'a>> {
    let mut file = Reader(bytes);
    let version = file.number()?;
    ensure!(
        [V39, V40, V41].contains(&version) && file.number()? == 1,
        "Unsupported Steam appinfo format"
    );
    let table = if version == V41 {
        let offset = usize::try_from(u64::from_le_bytes(file.take(8)?.try_into()?))?;
        ensure!(offset >= 20, "Invalid Steam string table offset");
        let (entries, table) = bytes
            .get(16..)
            .and_then(|data| data.split_at_checked(offset - 16))
            .context("Invalid Steam string table offset")?;
        file = Reader(entries);
        let mut table = Reader(table);
        let count = table.number()? as usize;
        Some(key_table(table.0, count)?)
    } else {
        None
    };
    let mut records = HashMap::new();
    loop {
        let id = file.number()?;
        if id == 0 {
            break;
        }
        let size = file.number()? as usize;
        let entry = file.take(size)?;
        if ids.contains(&id) {
            ensure!(!records.contains_key(&id), "Duplicate Steam app record");
            let mut entry = Reader(entry);
            ensure!(entry.number()? == 2, "Steam app metadata unavailable");
            entry.take(36)?; // Timestamp, opaque fields and change number.
            if version >= V40 {
                let hash = entry.take(20)?;
                verified_binary(hash, entry.0)?;
            }
            records.insert(id, entry.0);
        }
    }
    ensure!(
        file.0.is_empty(),
        "Unexpected bytes after Steam app records"
    );
    Ok((records, table))
}

fn shard_record(bytes: &[u8], app_id: u32) -> Result<(&[u8], Vec<&str>)> {
    let mut shard = Reader(bytes);
    ensure!(
        shard.number()? == V42 && shard.number()? == 1,
        "Unsupported Steam shard header"
    );
    ensure!(
        shard.number()? == u32::from(shard_index(app_id)) && shard.number()? == 256,
        "Unexpected Steam shard"
    );
    let count = shard.number()? as usize;
    let index_size = shard.number()? as usize;
    let strings = shard.number()? as usize;
    let table_size = shard.number()? as usize;
    let data_size = shard.number()? as usize;
    let index_crc = shard.number()?;
    let header_crc = shard.number()?;
    ensure!(
        crc32fast::hash(&bytes[..40]) == header_crc && count <= index_size / 53,
        "Invalid Steam shard header"
    );
    let indexed = shard.take(
        index_size
            .checked_add(table_size)
            .context("Invalid Steam index size")?,
    )?;
    ensure!(
        crc32fast::hash(indexed) == index_crc,
        "Steam shard index checksum mismatch"
    );
    let (index, table) = indexed.split_at(index_size);
    let data = shard.take(data_size)?;
    ensure!(shard.0.is_empty(), "Steam shard has trailing bytes");
    let mut index = Reader(index);
    let mut result = None;
    for _ in 0..count {
        let id = index.number()?;
        let offset = index.number()? as usize;
        let size = index.number()? as usize;
        let summary_size = index.number()? as usize;
        let summary = index.take(summary_size)?;
        if id == app_id {
            ensure!(
                result.is_none() && summary.get(16) == Some(&0),
                "Invalid Steam shard record"
            );
            let entry = data
                .get(offset..)
                .and_then(|data| data.get(..size))
                .context("Invalid Steam app data range")?;
            let mut entry = Reader(entry);
            let hash = entry.take(20)?;
            verified_binary(hash, entry.0)?;
            result = Some(entry.0);
        }
    }
    ensure!(index.0.is_empty(), "Steam shard index has trailing bytes");
    Ok((
        result.context("Steam app is missing from its shard")?,
        key_table(table, strings)?,
    ))
}

enum Value<'a> {
    Object(Object<'a>),
    String(&'a str),
    Integer(u32),
    Other,
}

type Object<'a> = HashMap<&'a str, Value<'a>>;

fn binary_object<'a>(
    reader: &mut Reader<'a>,
    table: Option<&[&'a str]>,
    depth: usize,
) -> Result<Object<'a>> {
    ensure!(depth <= 32, "Steam appinfo nesting exceeds limit");
    let mut result = Object::new();
    loop {
        let kind = reader.byte()?;
        if kind == 8 {
            return Ok(result);
        }
        let key = match table {
            Some(table) => *table
                .get(reader.number()? as usize)
                .context("Invalid Steam string index")?,
            None => reader.string()?,
        };
        let value = match kind {
            0 => Value::Object(binary_object(reader, table, depth + 1)?),
            1 => Value::String(reader.string()?),
            2 => Value::Integer(reader.number()?),
            3 | 4 | 6 => {
                reader.take(4)?;
                Value::Other
            }
            7 | 10 => {
                reader.take(8)?;
                Value::Other
            }
            _ => anyhow::bail!("Unsupported Steam appinfo value type"),
        };
        ensure!(
            result.insert(key, value).is_none(),
            "Duplicate Steam appinfo key"
        );
    }
}

fn object<'a, 'v>(value: Option<&'v Value<'a>>) -> Option<&'v Object<'a>> {
    match value? {
        Value::Object(data) => Some(data),
        _ => None,
    }
}

fn field<'a>(value: Option<&Value<'a>>) -> Option<&'a str> {
    match value? {
        Value::String(text) => Some(text),
        _ => None,
    }
}

fn empty_or_absent(value: Option<&Value<'_>>) -> bool {
    value.is_none() || field(value).is_some_and(str::is_empty)
}

fn windows_option<'a, 'v>(launches: &'v Object<'a>) -> Option<&'v Object<'a>> {
    let mut candidate = None;
    for (key, item) in launches {
        key.parse::<u32>().ok()?;
        let option = object(Some(item))?;
        if let Some(config) = option.get("config") {
            let config = object(Some(config))?;
            if let Some(os) = config.get("oslist") {
                let os = field(Some(os))?;
                if !os.is_empty()
                    && os
                        .split(',')
                        .all(|os| matches!(os.trim(), "macos" | "linux"))
                {
                    continue;
                }
                if !os.split(',').any(|os| os.trim() == "windows") {
                    return None;
                }
            }
            if config.keys().any(|key| !["oslist", "osarch"].contains(key)) {
                return None;
            }
            if config.get("osarch").is_some_and(|arch| {
                !matches!(
                    (field(Some(arch)), cfg!(target_arch = "x86_64")),
                    (Some("64"), true) | (Some("32"), false)
                )
            }) {
                return None;
            }
        }
        if candidate.replace(option).is_some() {
            return None;
        }
    }
    candidate
}

fn standard_executable<'a>(
    data: &'a [u8],
    table: Option<&[&'a str]>,
    app_id: u32,
) -> Result<Option<&'a str>> {
    let mut reader = Reader(data);
    let root = binary_object(&mut reader, table, 0)?;
    ensure!(
        reader.0.is_empty(),
        "Steam appinfo value has trailing bytes"
    );
    let app = object(root.get("appinfo"))
        .or_else(|| {
            if root.contains_key("appid") {
                Some(&root)
            } else {
                None
            }
        })
        .context("Steam appinfo root missing")?;
    let internal_id = match app.get("appid") {
        Some(Value::Integer(id)) => Some(*id),
        value => field(value).and_then(|id| id.parse().ok()),
    };
    ensure!(internal_id == Some(app_id), "Steam app ID mismatch");
    let app_type = object(app.get("common")).and_then(|common| field(common.get("type")));
    if !matches!(app_type, Some("Game" | "Demo")) {
        return Ok(None);
    }
    let option = object(app.get("config"))
        .and_then(|config| object(config.get("launch")))
        .and_then(windows_option);
    Ok(option.and_then(|option| {
        if option.keys().any(|key| {
            ![
                "executable",
                "arguments",
                "workingdir",
                "description",
                "description_loc",
                "type",
                "config",
            ]
            .contains(key)
        }) || !empty_or_absent(option.get("arguments"))
            || !empty_or_absent(option.get("workingdir"))
            || !(empty_or_absent(option.get("type"))
                || field(option.get("type")) == Some("default"))
        {
            return None;
        }
        field(option.get("executable"))
    }))
}

// A copied EXE has no AppID. Parse the potentially large legacy cache and its
// string table once per lookup, even when several libraries share that cache.
pub(super) fn installed_executables(
    client: &Path,
    ids: BTreeSet<u32>,
) -> Result<Vec<(u32, String)>> {
    let cache = client.join("appcache");
    let shards = cache.join("appinfo");
    let mut legacy = BTreeSet::new();
    let mut result = Vec::new();
    let mut groups = HashMap::<u8, Vec<u32>>::new();
    for id in ids {
        groups.entry(shard_index(id)).or_default().push(id);
    }
    for (index, group) in groups {
        let file = shards.join(format!("appinfo_{index:02X}.vdf"));
        // During migration only absent shards may fall back to the legacy cache.
        if !file.try_exists()? {
            legacy.extend(group);
            continue;
        }
        let bytes = bounded_file(&file, MAX_SHARD)?;
        for id in group {
            let (data, table) = shard_record(&bytes, id)?;
            if let Some(value) = standard_executable(data, Some(&table), id)? {
                result.push((id, value.to_owned()));
            }
        }
    }
    if !legacy.is_empty() {
        let bytes = bounded_file(&cache.join("appinfo.vdf"), MAX_CACHE)?;
        let (records, table) = legacy_records(&bytes, &legacy)?;
        ensure!(records.len() == legacy.len(), "Incomplete Steam app cache");
        for (id, record) in records {
            if let Some(value) = standard_executable(record, table.as_deref(), id)? {
                result.push((id, value.to_owned()));
            }
        }
    }
    Ok(result)
}

pub(super) fn cached_executable(client: &Path, app_id: u32) -> Result<Option<String>> {
    Ok(installed_executables(client, BTreeSet::from([app_id]))?
        .pop().map(|(_, value)| value))
}

/// Inspect structure and the presence of launch overrides without decoding their content.
fn has_user_launch_override(bytes: &[u8], id: &str) -> Result<bool> {
    #[derive(PartialEq)]
    enum Token<'a> {
        Open,
        Close,
        Text(&'a [u8]),
    }

    fn token<'a>(reader: &mut Reader<'a>) -> Result<Option<Token<'a>>> {
        while !reader.0.is_empty() {
            let leading = reader.0[0];
            if leading.is_ascii_whitespace() {
                reader.take(1)?;
            } else if reader.0.starts_with(b"//") {
                let end = reader
                    .0
                    .iter()
                    .position(|b| *b == b'\n')
                    .unwrap_or(reader.0.len());
                reader.take(end)?;
            } else if leading == b'{' || leading == b'}' {
                return Ok(Some(if reader.byte()? == b'{' {
                    Token::Open
                } else {
                    Token::Close
                }));
            } else if leading == b'"' {
                reader.take(1)?;
                let data = reader.0;
                let mut escaped = false;
                for (i, byte) in data.iter().enumerate() {
                    if !escaped && *byte == b'"' {
                        reader.take(i + 1)?;
                        return Ok(Some(Token::Text(&data[..i])));
                    }
                    escaped = !escaped && *byte == b'\\';
                }
                anyhow::bail!("Unterminated Steam user setting");
            } else {
                anyhow::bail!("Unsupported Steam user settings syntax");
            }
        }
        Ok(None)
    }
    let mut reader = Reader(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes));
    let mut scopes = Vec::<&[u8]>::new();
    let app_path: [&[u8]; 6] = [
        b"UserLocalConfigStore",
        b"Software",
        b"Valve",
        b"Steam",
        b"apps",
        id.as_bytes(),
    ];
    let mut valid_root = false;
    let mut visited = BTreeSet::new();
    while let Some(key) = token(&mut reader)? {
        if key == Token::Close {
            scopes.pop().context("Unbalanced Steam user settings")?;
            continue;
        }
        let value = token(&mut reader)?.context("Missing Steam user setting")?;
        let Token::Text(key) = key else {
            anyhow::bail!("Invalid Steam user settings key")
        };
        if value == Token::Close {
            anyhow::bail!("Invalid Steam user settings structure");
        }
        if scopes.is_empty() {
            ensure!(
                !valid_root && key.eq_ignore_ascii_case(app_path[0]) && value == Token::Open,
                "Invalid Steam user settings root"
            );
            valid_root = true;
        }
        if value == Token::Open {
            ensure!(
                scopes.len() < 32,
                "Steam user settings nesting exceeds limit"
            );
            scopes.push(key);
            if scopes.len() <= app_path.len()
                && scopes
                    .iter()
                    .zip(app_path)
                    .all(|(a, b)| a.eq_ignore_ascii_case(b))
            {
                ensure!(
                    visited.insert(scopes.len()),
                    "Repeated Steam user settings section"
                );
            }
        } else if scopes.len() == app_path.len()
            && scopes
                .iter()
                .zip(app_path)
                .all(|(a, b)| a.eq_ignore_ascii_case(b))
            && (key.eq_ignore_ascii_case(b"LaunchOptions")
                || key.eq_ignore_ascii_case(b"LaunchOption")
                || key.eq_ignore_ascii_case(b"SelectedLaunchOption"))
            && value != Token::Text(b"")
        {
            return Ok(true);
        }
    }
    ensure!(
        valid_root && scopes.is_empty(),
        "Incomplete Steam user settings"
    );
    Ok(false)
}

pub(super) fn without_user_override(client: &Path, app_id: u32) -> Result<bool> {
    let id = app_id.to_string();
    let mut checked = 0;
    for entry in fs::read_dir(client.join("userdata"))? {
        let entry = entry?;
        let name = entry.file_name();
        if !name
            .to_str()
            .is_some_and(|name| !name.is_empty() && name.bytes().all(|byte| byte.is_ascii_digit()))
        {
            continue;
        }
        checked += 1;
        ensure!(checked <= 100, "Too many Steam user settings");
        let path = entry.path().join("config").join("localconfig.vdf");
        let bytes = bounded_file(&path, MAX_CONFIG)?;
        if has_user_launch_override(&bytes, &id)? {
            return Ok(false);
        }
    }
    Ok(checked > 0)
}

pub(super) fn executable_in(install: &Path, value: &str) -> Option<PathBuf> {
    let relative = value.replace('\\', "/");
    let path = Path::new(&relative);
    if !relative
        .split('/')
        .all(super::file::safe_steam_install_name)
        || !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return None;
    }
    let exe = install.join(path).canonicalize().ok()?;
    (exe.is_file() && exe.starts_with(install)).then_some(exe)
}

#[cfg(test)]
mod tests {
    use super::*;
    const APP: u32 = 42;
    const KEYS: &[&str] = &[
        "appinfo",
        "appid",
        "common",
        "type",
        "config",
        "launch",
        "0",
        "executable",
        "arguments",
        "1",
        "oslist",
        "language",
    ];

    fn record(second_option: bool, arguments: &str, language: bool) -> Vec<u8> {
        fn entry(bytes: &mut Vec<u8>, kind: u8, key: &str) {
            bytes.push(kind);
            bytes.extend_from_slice(
                &(KEYS.iter().position(|k| *k == key).unwrap() as u32).to_le_bytes(),
            );
        }
        fn string(bytes: &mut Vec<u8>, key: &str, value: &str) {
            entry(bytes, 1, key);
            bytes.extend_from_slice(value.as_bytes());
            bytes.push(0);
        }
        let mut bytes = Vec::new();
        entry(&mut bytes, 0, "appinfo");
        entry(&mut bytes, 2, "appid");
        bytes.extend_from_slice(&APP.to_le_bytes());
        entry(&mut bytes, 0, "common");
        string(&mut bytes, "type", "Game");
        bytes.push(8);
        entry(&mut bytes, 0, "config");
        entry(&mut bytes, 0, "launch");
        entry(&mut bytes, 0, "0");
        string(&mut bytes, "executable", "Game.exe");
        string(&mut bytes, "arguments", arguments);
        if language {
            entry(&mut bytes, 0, "config");
            string(&mut bytes, "language", "japanese");
            bytes.push(8);
        }
        bytes.push(8);
        if second_option {
            entry(&mut bytes, 0, "1");
            string(&mut bytes, "executable", "Alternative.exe");
            bytes.push(8);
        }
        bytes.extend([8, 8, 8, 8]);
        bytes
    }

    fn strings() -> Vec<u8> {
        KEYS.iter().flat_map(|key| key.bytes().chain([0])).collect()
    }

    #[test]
    fn steam_v41_reads_only_an_exact_supported_launch() {
        let record = record(false, "", false);
        let mut file = Vec::new();
        file.extend(V41.to_le_bytes());
        file.extend(1u32.to_le_bytes());
        file.extend((88u64 + record.len() as u64).to_le_bytes());
        file.extend(APP.to_le_bytes());
        file.extend((60u32 + record.len() as u32).to_le_bytes());
        file.extend(2u32.to_le_bytes());
        file.extend([0; 36]);
        file.extend_from_slice(digest(&SHA1_FOR_LEGACY_USE_ONLY, &record).as_ref());
        file.extend(&record);
        file.extend(0u32.to_le_bytes());
        file.extend((KEYS.len() as u32).to_le_bytes());
        file.extend(strings());
        let (record, table) = legacy_record(&file, APP).unwrap();
        assert_eq!(
            standard_executable(record, table.as_deref(), APP).unwrap(),
            Some("Game.exe")
        );
        assert!(legacy_record(&file[..file.len() - 1], APP).is_err());
    }

    #[test]
    fn steam_v42_validates_header_index_record_and_canonical_shard() {
        let record = record(false, "", false);
        let mut index = Vec::new();
        for field in [APP, 0, record.len() as u32 + 20, 37] {
            index.extend(field.to_le_bytes());
        }
        index.extend([0; 37]);
        let table = strings();
        let index_size = index.len();
        index.extend(&table);
        let mut file = Vec::new();
        for field in [
            V42,
            1,
            shard_index(APP) as u32,
            256,
            1,
            index_size as u32,
            KEYS.len() as u32,
            table.len() as u32,
            record.len() as u32 + 20,
            crc32fast::hash(&index),
        ] {
            file.extend(field.to_le_bytes());
        }
        file.extend(crc32fast::hash(&file).to_le_bytes());
        file.extend(index);
        file.extend_from_slice(digest(&SHA1_FOR_LEGACY_USE_ONLY, &record).as_ref());
        file.extend(record);
        let (record, table) = shard_record(&file, APP).unwrap();
        assert_eq!(
            standard_executable(record, Some(&table), APP).unwrap(),
            Some("Game.exe")
        );
        assert!(shard_record(&file, APP + 1).is_err());
        let last = file.len() - 1;
        file[last] ^= 1;
        assert!(shard_record(&file, APP).is_err());
    }

    #[test]
    fn nonstandard_options_do_not_replace_the_explicit_executable() {
        for (multi, args, language) in [
            (true, "", false),
            (false, "-special", false),
            (false, "", true),
        ] {
            assert_eq!(
                standard_executable(&record(multi, args, language), Some(KEYS), APP).unwrap(),
                None
            );
        }
    }

    #[test]
    fn user_settings_detect_only_the_app_override() {
        const DATA: &[u8] = br#""UserLocalConfigStore" { "Software" { "Valve" { "Steam" {
            "apps" { "42" { "LaunchOptions" "-test \"quoted\"" } "43" { "LaunchOptions" "" } }
        } } } }"#;
        assert!(has_user_launch_override(DATA, "42").unwrap());
        assert!(!has_user_launch_override(DATA, "43").unwrap());
        assert!(!has_user_launch_override(DATA, "44").unwrap());
        assert!(has_user_launch_override(&DATA[..DATA.len() - 1], "44").is_err());
    }
}

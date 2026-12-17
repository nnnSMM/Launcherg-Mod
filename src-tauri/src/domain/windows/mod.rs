pub mod process;

#[cfg(windows)]
pub(super) fn version_fields_match(path: &std::path::Path, fields: &[(&str, &str)]) -> bool {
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
        fields
            .iter()
            .all(|(name, expected)| field_matches(name, expected))
    })
}

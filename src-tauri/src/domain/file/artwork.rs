//! All registration routes use the same resolved shortcut for dates, icons and Steam artwork.
use super::*;
use crate::domain::collection::NewCollectionElement;
use image::DynamicImage;
use windows::Win32::{
    Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_WICPixelFormat32bppRGBA, IWICImagingFactory,
        WICConvertBitmapSource,
    },
    UI::{
        Shell::SHDefExtractIconW,
        WindowsAndMessaging::{DestroyIcon, HICON},
    },
};

pub(crate) mod repair;

#[cfg(test)]
mod tests;

pub(crate) struct GameRegistration {
    pub element: NewCollectionElement,
    shortcut: Option<LnkMetadata>,
}

pub(crate) fn read_shortcut(path: &str) -> anyhow::Result<LnkMetadata> {
    get_lnk_metadatas(vec![path])?
        .remove(path)
        .context("ショートカットのリンク先を取得できません")
}

impl GameRegistration {
    pub fn from_paths(
        id: i32,
        name: String,
        exe: Option<String>,
        lnk: Option<String>,
    ) -> anyhow::Result<Self> {
        for path in exe.iter().chain(&lnk) {
            anyhow::ensure!(
                Path::new(path).is_file(),
                "指定されたパスはファイルではありません: {path}"
            );
        }
        let shortcut = lnk.as_deref().map(read_shortcut).transpose()?;
        Ok(Self::new(id, name, exe, lnk, shortcut))
    }

    pub fn new(
        id: i32,
        name: String,
        exe: Option<String>,
        lnk: Option<String>,
        shortcut: Option<LnkMetadata>,
    ) -> Self {
        let install_at = exe
            .as_deref()
            .or_else(|| shortcut.as_ref().map(|link| link.path.as_str()))
            .and_then(get_file_created_at_sync);
        Self {
            element: NewCollectionElement::new(Id::new(id), name, exe, lnk, install_at),
            shortcut,
        }
    }

    // A successful result requires a locally saved icon. The flag indicates whether
    // the thumbnail was also published and its dimensions can be recorded.
    pub async fn save_images(
        &self,
        handle: &Arc<AppHandle>,
        dirs: &CollectionImageDirs,
        urls: Vec<String>,
    ) -> anyhow::Result<bool> {
        self.save_images_in(dirs, urls, |exe, dest| async move {
            save_exe_file_png(handle, &exe, &dest)?.await?
        })
        .await
    }

    async fn save_images_in<F, Fut>(
        &self,
        dirs: &CollectionImageDirs,
        urls: Vec<String>,
        sidecar: F,
    ) -> anyhow::Result<bool>
    where
        F: FnOnce(String, String) -> Fut,
        Fut: Future<Output = anyhow::Result<()>>,
    {
        let id = &self.element.id;
        let icon = dirs.icon(id);
        let thumbnail = dirs.thumbnail(id);
        self.fetch_images_to(Some(icon.clone()), Some(thumbnail.clone()), urls, sidecar)
            .await?;
        tokio::task::spawn_blocking(move || {
            complete_images(Path::new(&icon), Path::new(&thumbnail))
        })
        .await?
    }

    async fn fetch_images_to<F, Fut>(
        &self,
        icon: Option<String>,
        thumbnail: Option<String>,
        urls: Vec<String>,
        sidecar: F,
    ) -> anyhow::Result<()>
    where
        F: FnOnce(String, String) -> Fut,
        Fut: Future<Output = anyhow::Result<()>>,
    {
        let id = &self.element.id;
        let target = self
            .element
            .exe_path
            .clone()
            .or_else(|| self.shortcut.as_ref().map(|link| link.path.clone()))
            .unwrap_or_default();
        let explicit = self
            .shortcut
            .as_ref()
            .filter(|link| !link.icon.is_empty())
            .map(|link| (link.icon.clone(), link.icon_index));
        let launch_path = target.clone();
        let icon_job = async move {
            let Some(icon_path) = icon else { return Ok(()) };
            let _permit = acquire_file_discovery_slot().await?;
            let dest = icon_path.clone();
            let remaining_exe = tokio::task::spawn_blocking(move || {
                extract_icon(launch_path, explicit, Path::new(&dest))
            })
            .await?;
            if let Some(exe) = remaining_exe {
                sidecar(exe, icon_path).await?;
            }
            Ok::<_, anyhow::Error>(())
        };
        let thumbnail_job = async move {
            let Some(thumbnail_path) = thumbnail else {
                return Ok(());
            };
            let dest = thumbnail_path.clone();
            let candidates =
                tokio::task::spawn_blocking(move || thumbnail_candidates(&target, &dest, urls))
                    .await?;
            save_thumbnail_from_candidates(&thumbnail_path, candidates).await
        };

        with_thumbnail_pipeline_slot(async {
            let (extracted, downloaded) = tokio::join!(icon_job, thumbnail_job);
            if let Err(error) = extracted {
                log::warn!("Game {} icon extraction failed: {error:#}", id.value);
            }
            if let Err(error) = downloaded {
                log::warn!("Game {} thumbnail download failed: {error:#}", id.value);
            }
            Ok(())
        })
        .await
    }
}

fn thumbnail_candidates(path: &str, dest: &str, urls: Vec<String>) -> Vec<String> {
    if has_original_thumbnail(Path::new(dest)) {
        return Vec::new();
    }
    let mut candidates = Vec::new();
    let steam_app = get_steam_app_metadata_by_path(path)
        .map(|metadata| metadata.app_id)
        .or_else(|| get_steam_app_id_from_thumbnail_candidates(&urls));
    if let Some(app_id) = steam_app {
        for root in steam_roots() {
            if save_steam_cache(&root.join("appcache/librarycache"), app_id, Path::new(dest)) {
                return Vec::new();
            }
        }
        candidates = get_steam_thumbnail_candidate_urls(app_id);
    }
    for url in urls {
        let url = url.trim();
        if !url.is_empty() && !candidates.iter().any(|other| other == url) {
            candidates.push(url.to_owned());
        }
    }
    candidates
}

fn save_steam_cache(cache: &Path, app: u32, dest: &Path) -> bool {
    for name in [
        "library_600x900_japanese.jpg",
        "library_600x900.jpg",
        "header_japanese.jpg",
        "header.jpg",
    ] {
        for file in [
            cache.join(app.to_string()).join(name),
            cache.join(format!("{app}_{name}")),
        ] {
            let Ok(source) = fs::File::open(file) else {
                continue;
            };
            let mut bytes = Vec::new();
            if source
                .take(THUMBNAIL_RESPONSE_MAX_BYTES as u64 + 1)
                .read_to_end(&mut bytes)
                .is_ok()
                && bytes.len() <= THUMBNAIL_RESPONSE_MAX_BYTES
                && save_thumbnail_bytes_atomically(&bytes, dest).is_ok()
            {
                return true;
            }
        }
    }
    false
}

fn extension_is(path: &Path, extension: &str) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
}

// Only ask the sidecar for the launch executable, never for a URL or an arbitrary shortcut.
fn extract_icon(target: String, explicit: Option<(String, i32)>, dest: &Path) -> Option<String> {
    if has_original_icon(dest) {
        return None;
    }
    if let Some((source, index)) = explicit {
        if try_icon(Path::new(source.trim_matches('"')), index, dest).is_ok() {
            return None;
        }
    }
    let target = if is_internet_shortcut(&target) {
        let app = steam_shortcut_tracking_id(&read_internet_shortcut(&target).ok()?)?;
        let SteamInstall::Matched(install) = find_steam_game_install_dir(app) else {
            return None;
        };
        steam_standard_executable(app, &install)?
            .to_str()?
            .to_owned()
    } else {
        target
    };
    let exe = Path::new(&target);
    if !extension_is(exe, "exe") || !exe.is_file() {
        return None;
    }
    if try_icon(&exe.with_extension("ico"), 0, dest).is_ok() || try_icon(exe, 0, dest).is_ok() {
        return None;
    }
    // Limit directory searches to the game folder. A broken first ICO must not mask later ones.
    if let Some(parent) = exe.parent().filter(|dir| dir.parent().is_some()) {
        for entry in WalkDir::new(parent)
            .max_depth(3)
            .sort_by_file_name()
            .into_iter()
            .flatten()
            .take(2048)
            .filter(|entry| entry.file_type().is_file() && extension_is(entry.path(), "ico"))
            .take(16)
        {
            if try_icon(entry.path(), 0, dest).is_ok() {
                return None;
            }
        }
    }
    Some(target)
}

fn try_icon(source: &Path, index: i32, dest: &Path) -> anyhow::Result<()> {
    anyhow::ensure!(source.is_file(), "Icon source unavailable");
    let staging = StagedImageFile::new(dest)?;
    let path = source.to_str().context("Invalid icon path")?;
    if extension_is(source, "ico") {
        save_ico_to_png_sync(
            path,
            staging.path().to_str().context("Invalid output path")?,
        )?;
    } else if extension_is(source, "exe") || extension_is(source, "dll") {
        windows_icon(path, index)?.save(staging.path())?;
    } else {
        anyhow::bail!("Unsupported icon source")
    }
    publish_validated_icon(staging, dest)
}

fn windows_icon(path: &str, index: i32) -> anyhow::Result<image::RgbaImage> {
    let path = path.to_wide_null_terminated();
    unsafe {
        CoInitialize(None)?;
        let _com = CoUninitializeGuard;
        let factory: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
        let mut icon = HICON::default();
        SHDefExtractIconW(PCWSTR(path.as_ptr()), index, 0, Some(&mut icon), None, 64)?;
        anyhow::ensure!(!icon.is_invalid(), "No icon in executable");
        let bitmap = factory.CreateBitmapFromHICON(icon);
        let _ = DestroyIcon(icon);
        let pixels = WICConvertBitmapSource(&GUID_WICPixelFormat32bppRGBA, &bitmap?)?;
        let (mut width, mut height) = (0, 0);
        pixels.GetSize(&mut width, &mut height)?;
        anyhow::ensure!(
            (1..=256).contains(&width) && (1..=256).contains(&height),
            "Invalid icon size"
        );
        let mut image = image::RgbaImage::new(width, height);
        pixels.CopyPixels(std::ptr::null(), width * 4, &mut image)?;
        anyhow::ensure!(image.pixels().any(|p| p[3] != 0), "Empty icon");
        Ok(image)
    }
}

const FALLBACK_KEY: &str = "Launcherg-Fallback";
const DEFAULT_ICON: &[u8] = include_bytes!("../../../icons/notfound.png");

// Store provenance inside the PNG so replacement backups, restores and deletes stay atomic.
fn is_fallback(path: &Path) -> bool {
    if fs::metadata(path).is_ok_and(|m| m.len() == DEFAULT_ICON.len() as u64)
        && fs::read(path).is_ok_and(|bytes| bytes == DEFAULT_ICON)
    {
        return true;
    }
    fs::File::open(path)
        .ok()
        .and_then(|file| {
            png::Decoder::new(std::io::BufReader::new(file))
                .read_info()
                .ok()
        })
        .is_some_and(|reader| {
            reader
                .info()
                .uncompressed_latin1_text
                .iter()
                .any(|chunk| chunk.keyword == FALLBACK_KEY && chunk.text == "1")
        })
}

// Read one bounded snapshot. The icon slot may contain a generated cover
// substitute, which is not a game icon and must never be uploaded.
pub(crate) fn discord_icon_png(path: &Path) -> Option<Vec<u8>> {
    use std::io::{Cursor, Read};
    const LIMIT: u64 = 8 * 1024 * 1024;
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > LIMIT {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path).ok()?.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > LIMIT || bytes == DEFAULT_ICON {
        return None;
    }
    // Manual replacements use a single ICO entry even for large PNGs. Decode
    // its PNG directly: the ICO directory has only one byte per dimension.
    let data = if bytes.starts_with(&[0, 0, 1, 0, 1, 0]) {
        let size = u32::from_le_bytes(bytes.get(14..18)?.try_into().ok()?) as usize;
        let offset = u32::from_le_bytes(bytes.get(18..22)?.try_into().ok()?) as usize;
        let entry = bytes.get(offset..offset.checked_add(size)?)?;
        if matches!(image::guess_format(entry), Ok(image::ImageFormat::Png)) {
            entry
        } else {
            bytes.as_slice()
        }
    } else {
        bytes.as_slice()
    };
    let format = image::guess_format(data).ok()?;
    match format {
        image::ImageFormat::Png => {
            let reader = png::Decoder::new(Cursor::new(data)).read_info().ok()?;
            if reader.info().uncompressed_latin1_text.iter().any(|c| c.keyword == FALLBACK_KEY) {
                return None;
            }
        }
        image::ImageFormat::Ico => {}
        _ => return None,
    }
    let mut reader = image::io::Reader::with_format(Cursor::new(data), format);
    let mut limits = image::io::Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().ok()?;
    if !has_visible_pixels(&image) {
        return None;
    }
    let scaled = image.resize(256, 256, image::imageops::FilterType::Lanczos3);
    let mut square = image::RgbaImage::new(256, 256);
    let x = (256 - scaled.width()) / 2;
    let y = (256 - scaled.height()) / 2;
    image::imageops::overlay(&mut square, &scaled.to_rgba8(), x.into(), y.into());
    let mut png = Cursor::new(Vec::new());
    square.write_to(&mut png, image::ImageOutputFormat::Png).ok()?;
    Some(png.into_inner())
}

fn load_icon(path: &Path) -> anyhow::Result<DynamicImage> {
    // Older manual replacements can contain ICO data under a .png filename.
    Ok(image::io::Reader::open(path)?
        .with_guessed_format()?
        .decode()?)
}

pub(super) fn has_original_icon(path: &Path) -> bool {
    !is_fallback(path)
        && match load_icon(path) {
            Ok(image) => has_visible_pixels(&image),
            Err(_) => validate_ico_file(path).is_ok(),
        }
}

pub(super) fn has_original_thumbnail(path: &Path) -> bool {
    !is_fallback(path) && validate_png_file(path).is_ok()
}

fn stage_fallback(image: DynamicImage, path: &Path) -> anyhow::Result<StagedImageFile> {
    let image = image.into_rgba8();
    let staging = StagedImageFile::new(path)?;
    {
        let mut encoder = png::Encoder::new(
            fs::File::create(staging.path())?,
            image.width(),
            image.height(),
        );
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.add_text_chunk(FALLBACK_KEY.into(), "1".into())?;
        encoder.write_header()?.write_image_data(&image)?;
    }
    Ok(staging)
}

fn same_fallback(staged: &StagedImageFile, current: &Path) -> bool {
    let Ok(meta) = fs::metadata(current) else {
        return false;
    };
    fs::metadata(staged.path()).is_ok_and(|file| file.len() == meta.len())
        && matches!((fs::read(staged.path()), fs::read(current)), (Ok(a), Ok(b)) if a == b)
}

// A successful retry can also improve the other file, e.g. replace the legacy
// bundled icon with a miniature of an existing cover. Do not republish identical PNGs.
fn complete_icon(icon: &Path, thumbnail: &Path) -> anyhow::Result<bool> {
    if has_original_icon(icon) {
        return Ok(false);
    }
    if has_original_thumbnail(thumbnail) {
        let image = image::open(thumbnail)?.thumbnail(64, 64);
        // Averaging sparse alpha values can make a visible cover completely transparent.
        if has_visible_pixels(&image) {
            let staged = stage_fallback(image, icon)?;
            if same_fallback(&staged, icon) {
                return Ok(false);
            }
            publish_validated_icon(staged, icon)?;
            return Ok(true);
        }
    }
    if validate_png_file(icon).is_ok() {
        return Ok(false);
    }
    write_default_icon_atomically(icon)?;
    Ok(true)
}

fn complete_thumbnail(icon: &Path, thumbnail: &Path) -> anyhow::Result<bool> {
    if has_original_thumbnail(thumbnail)
        || (!has_original_icon(icon) && validate_png_file(thumbnail).is_ok())
    {
        return Ok(false);
    }
    let image = match load_icon(icon) {
        Ok(image) if has_visible_pixels(&image) => image,
        _ => image::load_from_memory(DEFAULT_ICON)?,
    };
    let staged = stage_fallback(image, thumbnail)?;
    if same_fallback(&staged, thumbnail) {
        return Ok(false);
    }
    publish_downloaded_thumbnail(staged, thumbnail)?;
    Ok(true)
}

fn complete_images(icon: &Path, thumbnail: &Path) -> anyhow::Result<bool> {
    complete_icon(icon, thumbnail)?;
    if let Err(error) = complete_thumbnail(icon, thumbnail) {
        log::warn!(
            "Could not save fallback thumbnail {}: {error:#}",
            thumbnail.display()
        );
        return Ok(false);
    }
    Ok(true)
}

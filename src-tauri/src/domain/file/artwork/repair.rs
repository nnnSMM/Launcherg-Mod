use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use ring::digest::{digest, SHA256};
use std::collections::BTreeSet;

// Cache only positive PNG checks, keyed by the exact bytes that were decoded.
// Icons and covers share the same visibility and fallback rules for PNGs.
const VERIFIED_PNGS: &str = "verified-artwork-v1.json";

fn read_bounded(path: &Path, bytes: &mut Vec<u8>) -> std::io::Result<bool> {
    bytes.clear();
    let file = fs::File::open(path)?;
    let limit = THUMBNAIL_RESPONSE_MAX_BYTES as u64;
    if file.metadata()?.len() > limit {
        return Ok(false);
    }
    file.take(limit + 1).read_to_end(bytes)?;
    Ok(bytes.len() <= THUMBNAIL_RESPONSE_MAX_BYTES)
}

fn save_checks(path: &Path, checks: &BTreeSet<String>) -> anyhow::Result<()> {
    let mut staging = StagedImageFile::new_for(path, "checks", "json")?;
    fs::write(staging.path(), serde_json::to_vec(checks)?)?;
    atomic_move_replace(staging.path(), path)?;
    staging.disarm();
    Ok(())
}

fn original_png(bytes: &[u8]) -> bool {
    bytes != DEFAULT_ICON
        && !has_fallback_marker(bytes)
        && image::load_from_memory_with_format(bytes, image::ImageFormat::Png)
            .is_ok_and(|image| has_visible_pixels(&image))
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub(crate) struct PendingGameImages {
    pub id: i32,
    pub thumbnail: bool,
}

pub(crate) fn pending_images(
    root: &Path,
    ids: Vec<Id<CollectionElement>>,
) -> Vec<PendingGameImages> {
    scan_images(root, ids, original_png)
}

fn scan_images(
    root: &Path,
    ids: Vec<Id<CollectionElement>>,
    mut validate_png: impl FnMut(&[u8]) -> bool,
) -> Vec<PendingGameImages> {
    let dirs = CollectionImageDirs::prepare(root);
    let path = root.join(VERIFIED_PNGS);
    let mut bytes = Vec::new();
    let previous: BTreeSet<String> = match read_bounded(&path, &mut bytes) {
        Ok(true) => serde_json::from_slice(&bytes).unwrap_or_default(),
        _ => BTreeSet::new(),
    };
    let mut verified = BTreeSet::new();
    let mut original = |path: &Path, check_file: fn(&Path) -> bool| {
        match read_bounded(path, &mut bytes) {
            Ok(true) if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return false,
            // Preserve the existing checks for large files and legacy ICO icons.
            _ => return check_file(path),
        }
        let key = STANDARD.encode(digest(&SHA256, &bytes));
        if verified.contains(&key) {
            return true;
        }
        if !previous.contains(&key) && !validate_png(&bytes) {
            return false;
        }
        verified.insert(key);
        true
    };
    let pending = ids
        .into_iter()
        .filter_map(|id| {
            let thumbnail = !original(Path::new(&dirs.thumbnail(&id)), has_original_thumbnail);
            (thumbnail || !original(Path::new(&dirs.icon(&id)), has_original_icon)).then_some(
                PendingGameImages {
                    id: id.value,
                    thumbnail,
                },
            )
        })
        .collect();
    if previous != verified {
        if let Err(error) = save_checks(&path, &verified) {
            log::warn!("Could not cache artwork checks: {error:#}");
        }
    }
    pending
}

#[test]
fn startup_reuses_only_verified_png_contents_and_rebuilds_a_damaged_cache() {
    let root = TempDir::new("verified-artwork");
    let dirs = CollectionImageDirs::prepare(&root.0);
    for i in 1..=16 {
        for (n, path) in [dirs.thumbnail(&Id::new(i)), dirs.icon(&Id::new(i))]
            .into_iter()
            .enumerate()
        {
            image::RgbaImage::from_pixel(64, 128, image::Rgba([i as u8, n as u8, 12, 255]))
                .save(path)
                .unwrap();
        }
    }
    let scan = || {
        let mut checks = 0;
        let pending = scan_images(&root.0, (1..=16).map(Id::new).collect(), |bytes| {
            checks += 1;
            original_png(bytes)
        });
        (pending, checks)
    };
    assert_eq!(scan(), (vec![], 32));
    assert_eq!(scan(), (vec![], 0));
    fs::write(root.0.join(VERIFIED_PNGS), b"[incomplete").unwrap();
    assert_eq!(scan(), (vec![], 32));

    // Same path and size, but with a broken IHDR chunk.
    let icon = dirs.icon(&Id::new(4));
    let mut image = fs::read(&icon).unwrap();
    image[12] ^= 1;
    fs::write(&icon, &image).unwrap();
    for _ in 0..2 {
        assert_eq!(
            scan(),
            (
                vec![PendingGameImages {
                    id: 4,
                    thumbnail: false
                }],
                1
            )
        );
    }
    image[12] ^= 1;
    fs::write(&icon, image).unwrap();
    assert_eq!(scan(), (vec![], 1));
    assert_eq!(scan(), (vec![], 0));
}

// Downloads and sidecars only see private paths. The game can be launched, edited
// or deleted while we wait, so the caller must recheck its registration before publish.
pub(crate) struct ImageRepair {
    icon: PathBuf,
    pub thumbnail: PathBuf,
    new_icon: Option<StagedImageFile>,
    new_thumbnail: Option<StagedImageFile>,
}

impl ImageRepair {
    pub async fn fetch<F, Fut>(
        root: PathBuf,
        element: NewCollectionElement,
        urls: Vec<String>,
        sidecar: F,
    ) -> anyhow::Result<Self>
    where
        F: FnOnce(String, String) -> Fut,
        Fut: Future<Output = anyhow::Result<()>>,
    {
        let (repair, game) = tokio::task::spawn_blocking(move || {
            let dirs = CollectionImageDirs::prepare(&root);
            let icon = PathBuf::from(dirs.icon(&element.id));
            let thumbnail = PathBuf::from(dirs.thumbnail(&element.id));
            let new_icon = (!has_original_icon(&icon))
                .then(|| StagedImageFile::new(&icon))
                .transpose()?;
            let new_thumbnail = (!has_original_thumbnail(&thumbnail))
                .then(|| StagedImageFile::new_for(&thumbnail, "thumbnail", "png"))
                .transpose()?;
            // The game may be on a disconnected drive. Still try the catalog cover.
            let shortcut = element
                .lnk_path
                .as_deref()
                .and_then(|path| read_shortcut(path).ok());
            Ok::<_, anyhow::Error>((
                Self {
                    icon,
                    thumbnail,
                    new_icon,
                    new_thumbnail,
                },
                GameRegistration { element, shortcut },
            ))
        })
        .await??;
        let path = |file: &StagedImageFile| file.path().to_string_lossy().into_owned();
        game.fetch_images_to(
            repair.new_icon.as_ref().map(path),
            repair.new_thumbnail.as_ref().map(path),
            urls,
            sidecar,
        )
        .await?;
        Ok(repair)
    }

    // Publish independent successes even if the other destination is read-only.
    // Try both originals before deriving a fallback from either one.
    pub fn publish(self) -> anyhow::Result<bool> {
        let icon = self
            .new_icon
            .filter(|file| file.path().is_file() && !has_original_icon(&self.icon))
            .map(|file| publish_validated_icon(file, &self.icon).map(|()| true));
        let thumbnail = self
            .new_thumbnail
            .filter(|file| file.path().is_file() && !has_original_thumbnail(&self.thumbnail))
            .map(|file| publish_downloaded_thumbnail(file, &self.thumbnail).map(|()| true));
        let icon = icon.unwrap_or_else(|| complete_icon(&self.icon, &self.thumbnail));
        let thumbnail =
            thumbnail.unwrap_or_else(|| complete_thumbnail(&self.icon, &self.thumbnail));
        let mut changed = false;
        let mut failure = None;
        for (path, result) in [(&self.icon, icon), (&self.thumbnail, thumbnail)] {
            match result {
                Ok(saved) => changed |= saved,
                Err(error) => {
                    log::warn!("Could not repair {}: {error:#}", path.display());
                    failure = Some(error);
                }
            }
        }
        if !changed {
            if let Some(error) = failure {
                return Err(error);
            }
        }
        Ok(changed)
    }
}

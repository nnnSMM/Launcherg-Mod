use super::*;

#[derive(Serialize, Debug, PartialEq, Eq)]
pub(crate) struct PendingGameImages {
    pub id: i32,
    pub thumbnail: bool,
}

pub(crate) fn pending_images(
    root: &Path,
    ids: Vec<Id<CollectionElement>>,
) -> Vec<PendingGameImages> {
    let dirs = CollectionImageDirs::prepare(root);
    ids.into_iter()
        .filter_map(|id| {
            let thumbnail = !has_original_thumbnail(Path::new(&dirs.thumbnail(&id)));
            (thumbnail || !has_original_icon(Path::new(&dirs.icon(&id)))).then_some(
                PendingGameImages {
                    id: id.value,
                    thumbnail,
                },
            )
        })
        .collect()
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

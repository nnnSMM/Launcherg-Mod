use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn image_bytes() -> Vec<u8> {
    png_with_pixel([12, 34, 56, 255])
}

fn png_with_pixel(pixel: [u8; 4]) -> Vec<u8> {
    let mut output = Cursor::new(Vec::new());
    let image = image::RgbaImage::from_pixel(240, 360, image::Rgba(pixel));
    image
        .write_to(&mut output, image::ImageOutputFormat::Png)
        .unwrap();
    output.into_inner()
}

fn path(file: &Path) -> String {
    file.to_str().unwrap().to_owned()
}

async fn no_sidecar(_: String, _: String) -> anyhow::Result<()> {
    panic!("unexpected extract-icon request")
}

#[tokio::test]
async fn startup_retries_only_missing_corrupt_or_fallback_images_and_keeps_manual_files() {
    use repair::{pending_images, ImageRepair, PendingGameImages};
    let root = TempDir::new("startup-images");
    let dirs = CollectionImageDirs::prepare(&root.0);
    let scan = || pending_images(&root.0, (1..=4).map(Id::new).collect());
    let icon = |id| PathBuf::from(dirs.icon(&Id::new(id)));
    let thumb = |id| PathBuf::from(dirs.thumbnail(&Id::new(id)));
    let source = root.0.join("source.png");
    fs::write(&source, image_bytes()).unwrap();
    replace_game_image_atomically("icon", &source, &icon(1)).unwrap();
    replace_game_image_atomically("thumbnail", &source, &thumb(1)).unwrap();
    fs::write(icon(2), DEFAULT_ICON).unwrap();
    fs::copy(&source, thumb(2)).unwrap();
    fs::write(icon(3), b"partial").unwrap();
    fs::write(thumb(3), png_with_pixel([0, 0, 0, 0])).unwrap();
    assert_eq!(
        scan(),
        vec![
            PendingGameImages {
                id: 2,
                thumbnail: false
            },
            PendingGameImages {
                id: 3,
                thumbnail: true
            },
            PendingGameImages {
                id: 4,
                thumbnail: true
            },
        ]
    );
    let legacy = NewCollectionElement::new(Id::new(2), "旧版".into(), None, None, None);
    let fetch_legacy = || ImageRepair::fetch(root.0.clone(), legacy.clone(), vec![], no_sidecar);
    assert!(fetch_legacy().await.unwrap().publish().unwrap());
    assert_eq!(
        image::open(icon(2)).unwrap().get_pixel(0, 0).0,
        [12, 34, 56, 255]
    );
    assert!(!fetch_legacy().await.unwrap().publish().unwrap());

    let game = NewCollectionElement::new(
        Id::new(3),
        "作品".into(),
        None,
        Some(path(&root.0.join("missing.lnk"))),
        None,
    );
    let fetch = |urls| ImageRepair::fetch(root.0.clone(), game.clone(), urls, no_sidecar);
    assert!(fetch(vec![]).await.unwrap().publish().unwrap());
    assert!(is_fallback(&icon(3)) && is_fallback(&thumb(3)));
    assert!(!fetch(vec![]).await.unwrap().publish().unwrap());
    let (url, server) = serve(vec![("200 OK", image_bytes())]).await;
    let staged = fetch(vec![url]).await.unwrap();
    server.await.unwrap();
    assert!(is_fallback(&thumb(3)));
    assert!(staged.publish().unwrap());
    assert_eq!(image::image_dimensions(thumb(3)).unwrap(), (240, 360));
    assert!(has_original_thumbnail(&thumb(3)));
    assert!(!scan().iter().find(|game| game.id == 3).unwrap().thumbnail);

    // A manual image chosen while a request is in flight still wins.
    let game = NewCollectionElement::new(Id::new(4), "別作品".into(), None, None, None);
    let (url, server) = serve(vec![("200 OK", png_with_pixel([255, 0, 0, 255]))]).await;
    let staged = ImageRepair::fetch(root.0.clone(), game, vec![url], no_sidecar)
        .await
        .unwrap();
    server.await.unwrap();
    replace_game_image_atomically("thumbnail", &source, &thumb(4)).unwrap();
    let manual = fs::read(thumb(4)).unwrap();
    staged.publish().unwrap();
    assert_eq!(fs::read(thumb(4)).unwrap(), manual);
}

#[tokio::test]
async fn startup_publishes_the_other_image_when_one_destination_is_unwritable() {
    let root = TempDir::new("independent-repairs");
    let dirs = CollectionImageDirs::prepare(&root.0);
    let exe = root.0.join("game.exe");
    fs::write(&exe, b"stub").unwrap();
    fs::write(
        exe.with_extension("ico"),
        include_bytes!("../../../../icons/icon.ico"),
    )
    .unwrap();
    for id in 1..=2 {
        let game =
            NewCollectionElement::new(Id::new(id), "作品".into(), Some(path(&exe)), None, None);
        let icon = PathBuf::from(dirs.icon(&game.id));
        let thumb = PathBuf::from(dirs.thumbnail(&game.id));
        let (url, server) = serve(vec![("200 OK", image_bytes())]).await;
        let staged = repair::ImageRepair::fetch(root.0.clone(), game, vec![url], no_sidecar)
            .await
            .unwrap();
        server.await.unwrap();
        fs::create_dir(if id == 1 { &icon } else { &thumb }).unwrap();
        assert!(staged.publish().unwrap());
        assert_eq!(has_original_icon(&icon), id == 2);
        assert_eq!(has_original_thumbnail(&thumb), id == 1);
    }
}

fn create_link(link: &Path, target: &Path, icon: &Path, index: i32) -> anyhow::Result<()> {
    unsafe {
        CoInitialize(None)?;
        let _guard = CoUninitializeGuard;
        let shell: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        shell.SetPath(PCWSTR(
            target.to_str().unwrap().to_wide_null_terminated().as_ptr(),
        ))?;
        shell.SetIconLocation(
            PCWSTR(icon.to_str().unwrap().to_wide_null_terminated().as_ptr()),
            index,
        )?;
        let file: IPersistFile = shell.cast()?;
        file.Save(
            PCWSTR(link.to_str().unwrap().to_wide_null_terminated().as_ptr()),
            true,
        )?;
    }
    Ok(())
}

#[tokio::test]
async fn windows_exe_and_shortcut_use_embedded_icons_with_broken_or_indexed_overrides() {
    let temp = TempDir::new("windows-icons");
    let dirs = CollectionImageDirs::prepare(&temp.0);
    let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32");
    let exe = system.join("notepad.exe");
    let dll = system.join("shell32.dll");
    let bad = temp.0.join("壊れた画像.ico");
    fs::write(&bad, b"bad").unwrap();
    let target_icon = windows_icon(exe.to_str().unwrap(), 0).unwrap();
    let indexed = windows_icon(dll.to_str().unwrap(), 3).unwrap();
    assert_ne!(target_icon, indexed);

    let missing = temp.0.join("作品.lnk");
    let custom = temp.0.join("別のアイコン.lnk");
    create_link(&missing, &exe, &bad, 0).unwrap();
    create_link(&custom, &exe, &dll, 3).unwrap();
    let url = temp.0.join("作品.url");
    fs::write(
        &url,
        format!(
            "[InternetShortcut]\nURL=https://example.com\nIconFile={}",
            exe.display()
        ),
    )
    .unwrap();
    let indexed_url = temp.0.join("別のアイコン.url");
    fs::write(
        &indexed_url,
        format!(
            "[InternetShortcut]\nURL=https://example.com\nIconFile={}\nIconIndex=3",
            dll.display()
        ),
    )
    .unwrap();
    for (id, file, expected) in [
        (1, &exe, &target_icon),
        (2, &missing, &target_icon),
        (3, &custom, &indexed),
        (4, &url, &target_icon),
        (5, &indexed_url, &indexed),
    ] {
        let registration = GameRegistration::from_paths(
            id,
            "作品".into(),
            (id == 1).then(|| path(file)),
            (id != 1).then(|| path(file)),
        )
        .unwrap();
        let icon = dirs.icon(&registration.element.id);
        fs::write(
            &icon,
            if id % 2 == 0 {
                DEFAULT_ICON
            } else {
                b"partial"
            },
        )
        .unwrap();
        registration
            .save_images_in(&dirs, vec![], no_sidecar)
            .await
            .unwrap();
        assert_eq!(&image::open(icon).unwrap().into_rgba8(), expected);
        let thumb = dirs.thumbnail(&registration.element.id);
        assert!(is_fallback(Path::new(&thumb)));
        assert_eq!(&image::open(thumb).unwrap().into_rgba8(), expected);
    }
}

#[tokio::test]
async fn missing_sources_and_failed_sidecar_are_repaired_on_a_later_registration() {
    let temp = TempDir::new("repair-registration");
    let dirs = CollectionImageDirs::prepare(&temp.0);
    let exe = temp.0.join("ゲーム.exe");
    fs::write(&exe, b"no resources").unwrap();
    fs::write(exe.with_extension("ico"), b"broken").unwrap();
    let game = GameRegistration::from_paths(7, "作品".into(), Some(path(&exe)), None).unwrap();
    let icon = PathBuf::from(dirs.icon(&game.element.id));
    let thumb = PathBuf::from(dirs.thumbnail(&game.element.id));
    game.save_images_in(&dirs, vec![" ".into()], |_, _| async {
        anyhow::bail!("no sidecar")
    })
    .await
    .unwrap();
    assert_eq!(fs::read(&icon).unwrap(), DEFAULT_ICON);
    validate_png_file(&thumb).unwrap();
    assert!(is_fallback(&thumb));

    let valid = temp.0.join("other.ico");
    fs::write(&valid, include_bytes!("../../../../icons/icon.ico")).unwrap();
    game.save_images_in(&dirs, vec![], no_sidecar)
        .await
        .unwrap();
    assert!(has_original_icon(&icon));
    assert_eq!(
        image::open(&icon).unwrap().to_rgba8(),
        image::open(&thumb).unwrap().to_rgba8()
    );
    assert!(is_fallback(&thumb));
    save_thumbnail_bytes_atomically(&image_bytes(), &thumb).unwrap();
    assert!(has_original_thumbnail(&thumb));
    assert_eq!(image::image_dimensions(&thumb).unwrap(), (240, 360));
}

async fn serve(responses: Vec<(&'static str, Vec<u8>)>) -> (String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        for (status, bytes) in responses {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0_u8; 1024];
            assert!(stream.read(&mut request).await.unwrap() > 0);
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                bytes.len()
            );
            stream.write_all(response.as_bytes()).await.unwrap();
            stream.write_all(&bytes).await.unwrap();
        }
    });
    (url, server)
}

#[tokio::test]
async fn stalled_origin_yields_to_another_source_before_the_remaining_cdn_urls() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    let temp = TempDir::new("stalled-cdn");
    let dest = temp.0.join("thumbnail.png");
    let stalled = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let cdn = format!("http://{}", stalled.local_addr().unwrap());
    let attempts = Arc::new(AtomicUsize::new(0));
    let count = attempts.clone();
    let hanging_server = tokio::spawn(async move {
        let mut connections = Vec::new();
        loop {
            let (socket, _) = stalled.accept().await.unwrap();
            connections.push(socket);
            count.fetch_add(1, Ordering::Relaxed);
        }
    });
    let (working, server) = serve(vec![("200 OK", image_bytes())]).await;
    let urls = vec![
        format!("{cdn}/1"),
        format!("{cdn}/2"),
        format!("{cdn}/3"),
        working,
    ];
    let client = thumbnail_http_client(Duration::from_millis(300), Duration::from_secs(1)).unwrap();
    try_thumbnail_sources(&client, &path(&dest), urls)
        .await
        .unwrap();
    server.await.unwrap();
    assert!(has_original_thumbnail(&dest));
    hanging_server.abort();
    assert_eq!(attempts.load(Ordering::Relaxed), 1);
}

#[test]
fn nearly_transparent_thumbnail_cannot_prevent_registration_after_downsizing() {
    let temp = TempDir::new("faint-thumbnail");
    let icon = temp.0.join("icon.png");
    let thumb = temp.0.join("thumbnail.png");
    let mut image = image::RgbaImage::new(128, 128);
    image.put_pixel(0, 0, image::Rgba([255, 255, 255, 1]));
    image.save(&thumb).unwrap();
    assert!(has_original_thumbnail(&thumb));
    assert!(complete_images(&icon, &thumb).unwrap());
    assert_eq!(fs::read(icon).unwrap(), DEFAULT_ICON);
    assert!(has_original_thumbnail(&thumb));
}

#[test]
fn transparent_sidecar_output_and_cached_blanks_are_not_accepted() {
    let temp = TempDir::new("blank-images");
    let icon = temp.0.join("icon.png");
    let thumb = temp.0.join("thumbnail.png");
    let blank = png_with_pixel([42, 42, 42, 0]);
    let staging = StagedImageFile::new(&icon).unwrap();
    fs::write(staging.path(), &blank).unwrap();
    assert!(publish_validated_icon(staging, &icon).is_err());
    assert!(!icon.exists());
    fs::write(&icon, &blank).unwrap();
    fs::write(&thumb, &blank).unwrap();
    assert!(!has_original_icon(&icon));
    assert!(!has_original_thumbnail(&thumb));
    assert!(complete_images(&icon, &thumb).unwrap());
    validate_png_file(&icon).unwrap();
    validate_png_file(&thumb).unwrap();
}

#[tokio::test]
async fn transient_server_error_is_retried_once_even_with_duplicate_urls() {
    let temp = TempDir::new("transient");
    let dest = temp.0.join("thumbnail.png");
    let (url, server) = serve(vec![("503 Unavailable", vec![]), ("200 OK", image_bytes())]).await;
    let urls = thumbnail_candidates("", &path(&dest), vec![url.clone(), url, " ".into()]);
    assert_eq!(urls.len(), 1);
    save_thumbnail_from_candidates(&path(&dest), urls)
        .await
        .unwrap();
    server.await.unwrap();
    assert!(has_original_thumbnail(&dest));
}

#[tokio::test]
async fn url_without_icon_uses_a_valid_download_after_404_and_invalid_content() {
    let temp = TempDir::new("download-registration");
    let dirs = CollectionImageDirs::prepare(&temp.0);
    let file = temp.0.join("ゲーム.URL");
    fs::write(
        &file,
        "[InternetShortcut]\nURL=https://example.com\nIconFile=missing.ico",
    )
    .unwrap();
    let game = GameRegistration::from_paths(1, "作品".into(), None, Some(path(&file))).unwrap();
    let icon = PathBuf::from(dirs.icon(&game.element.id));
    let thumb = PathBuf::from(dirs.thumbnail(&game.element.id));
    let (host, server) = serve(vec![
        ("404 Not Found", vec![]),
        ("200 OK", b"not an image".to_vec()),
        ("200 OK", png_with_pixel([0, 0, 0, 0])),
        ("200 OK", image_bytes()),
    ])
    .await;
    game.save_images_in(&dirs, vec![format!("{host}/404")], no_sidecar)
        .await
        .unwrap();
    assert!(is_fallback(&icon) && is_fallback(&thumb));
    game.save_images_in(
        &dirs,
        vec![
            format!("{host}/invalid"),
            format!("{host}/transparent"),
            format!(" {host}/cover "),
        ],
        no_sidecar,
    )
    .await
    .unwrap();
    tokio::time::timeout(Duration::from_secs(2), server)
        .await
        .unwrap()
        .unwrap();
    assert!(has_original_thumbnail(&thumb));
    assert_eq!(image::image_dimensions(&thumb).unwrap(), (240, 360));
    assert!(is_fallback(&icon));
    assert_eq!(
        image::open(&icon).unwrap().get_pixel(0, 0).0,
        [12, 34, 56, 255]
    );
    fs::write(
        temp.0.join("missing.ico"),
        include_bytes!("../../../../icons/icon.ico"),
    )
    .unwrap();
    game.save_images_in(&dirs, vec![], no_sidecar)
        .await
        .unwrap();
    assert!(has_original_icon(&icon));
    assert_eq!(image::image_dimensions(&thumb).unwrap(), (240, 360));
}

#[test]
fn staging_paths_longer_than_max_path_publish_both_images() {
    let temp = TempDir::new("long");
    let root = temp.0.join("作品".repeat(95));
    let dirs = CollectionImageDirs::prepare(&root);
    let icon = PathBuf::from(dirs.icon(&Id::new(1)));
    let thumbnail = PathBuf::from(dirs.thumbnail(&Id::new(1)));
    assert!(
        unique_icon_staging_path(&icon)
            .unwrap()
            .to_str()
            .unwrap()
            .encode_utf16()
            .count()
            > 260
    );
    complete_images(&icon, &thumbnail).unwrap();
    validate_png_file(&icon).unwrap();
    validate_png_file(&thumbnail).unwrap();
}

#[test]
fn cached_steam_artwork_matches_only_the_app_and_survives_an_invalid_first_file() {
    let temp = TempDir::new("librarycache");
    let dest = temp.0.join("cover.png");
    fs::create_dir_all(temp.0.join("42")).unwrap();
    fs::write(temp.0.join("42/library_600x900.jpg"), b"broken").unwrap();
    fs::write(temp.0.join("43_header.jpg"), image_bytes()).unwrap();
    assert!(!save_steam_cache(&temp.0, 42, &dest));
    fs::write(temp.0.join("42/header.jpg"), image_bytes()).unwrap();
    assert!(save_steam_cache(&temp.0, 42, &dest));
    assert!(has_original_thumbnail(&dest));
}

#[test]
fn manual_ico_disguised_as_png_and_manual_thumbnail_win_over_late_results() {
    let temp = TempDir::new("preserve-images");
    let source = temp.0.join("source.png");
    let icon = temp.0.join("icon.png");
    let thumbnail = temp.0.join("thumbnail.png");
    fs::write(&source, image_bytes()).unwrap();
    replace_game_image_atomically("icon", &source, &icon).unwrap();
    replace_game_image_atomically("thumbnail", &source, &thumbnail).unwrap();
    let manual_icon = fs::read(&icon).unwrap();
    let manual_thumbnail = fs::read(&thumbnail).unwrap();

    assert!(has_original_icon(&icon));
    let normalized = discord_icon_png(&icon).expect("read a manual ICO stored under a PNG name");
    assert_eq!(image::load_from_memory(&normalized).unwrap().dimensions(), (256, 256));
    write_default_icon_atomically(&icon).unwrap();
    let late = stage_fallback(image::load_from_memory(DEFAULT_ICON).unwrap(), &thumbnail).unwrap();
    publish_downloaded_thumbnail(late, &thumbnail).unwrap();
    complete_images(&icon, &thumbnail).unwrap();
    assert_eq!(fs::read(icon).unwrap(), manual_icon);
    assert_eq!(fs::read(thumbnail).unwrap(), manual_thumbnail);
}

#[test]
fn discord_icon_excludes_cover_substitutes_and_invalid_images() {
    let temp = TempDir::new("discord-icon");
    let icon = temp.0.join("icon.png");
    let thumb = temp.0.join("cover.png");
    fs::write(&thumb, image_bytes()).unwrap();
    complete_images(&icon, &thumb).unwrap();
    assert!(discord_icon_png(&icon).is_none());
    for bytes in [DEFAULT_ICON.to_vec(), png_with_pixel([1, 2, 3, 0]), vec![0, 1]] {
        fs::write(&icon, bytes).unwrap();
        assert!(discord_icon_png(&icon).is_none());
    }
    fs::write(&icon, image_bytes()).unwrap();
    let png = discord_icon_png(&icon).unwrap();
    let image = image::load_from_memory(&png).unwrap().to_rgba8();
    assert_eq!(image.dimensions(), (256, 256));
    assert_eq!(image.get_pixel(0, 0)[3], 0);
    assert_eq!(image.get_pixel(128, 128)[3], 255);
}

use std::io::prelude::*;
use std::sync::Mutex;
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    sync::Arc,
    time::Instant,
};

use derive_new::new;
use futures::StreamExt;
use tauri::AppHandle;

use crate::domain::all_game_cache::{AllGameCache, AllGameCacheOne};
use crate::domain::file::{
    get_file_created_at_sync, get_file_name_without_extension, get_game_candidates_by_exe_path,
    PlayHistory,
};
use crate::{
    domain::{
        collection::{CollectionElement, NewCollectionElement},
        distance::get_comparable_distance,
        explorer::file::FileExplorer,
        file::{
            acquire_file_discovery_slot, get_file_paths_by_exts, get_internet_shortcut_metadata,
            get_lnk_metadatas, get_most_probable_game_candidate, get_play_history_path,
            is_internet_shortcut, normalize, save_icon_to_png,
        },
        Id,
    },
    infrastructure::explorerimpl::explorer::ExplorersExt,
};

#[derive(new)]
pub struct FileUseCase<R: ExplorersExt> {
    explorers: Arc<R>,
}

type FilePathString = String;
type ErogamescapeID = i32;

const IGNORE_WORD_WHEN_CONFLICT: [&str; 29] = [
    "設定",
    "チェック",
    "インスト",
    "削除",
    "ファイル",
    "ください",
    "下さい",
    "マニュアル",
    "アップデート",
    "システム",
    "check",
    "setting",
    "config",
    "update",
    "inst",
    "tool",
    "support",
    "setup",
    "unins",
    "define",
    "bhvc",
    "bootstrap",
    "file",
    "exhibit",
    "ihs",
    "launcher",
    "syscfg",
    "updchk",
    "acmp",
];

const SHOULD_UPDATE_WORD_WHEN_CONFLICT: [&str; 6] = ["adv", "64", "cmvs", "bgi", "実行", "起動"];

const FILE_DISCOVERY_CONCURRENCY: usize = 4;

pub(super) async fn settle_bounded_in_order<F, T>(
    futures: impl IntoIterator<Item = F>,
    concurrency: usize,
) -> Vec<T>
where
    F: std::future::Future<Output = T>,
{
    futures::stream::iter(futures)
        .buffered(concurrency)
        .collect()
        .await
}

pub(super) fn spawn_bounded_settlement<I, F, T>(
    futures: I,
    concurrency: usize,
) -> tauri::async_runtime::JoinHandle<Vec<T>>
where
    I: IntoIterator<Item = F> + Send + 'static,
    I::IntoIter: Send,
    F: std::future::Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn(async move { settle_bounded_in_order(futures, concurrency).await })
}

pub(super) async fn settle_file_path_tasks<I, F>(tasks: I) -> anyhow::Result<Vec<String>>
where
    I: IntoIterator<Item = F> + Send + 'static,
    I::IntoIter: Send,
    F: std::future::Future<Output = anyhow::Result<anyhow::Result<Vec<String>>>> + Send + 'static,
{
    let results = spawn_bounded_settlement(tasks, FILE_DISCOVERY_CONCURRENCY).await?;
    let mut files = Vec::new();
    let mut first_task_error = None;
    for result in results {
        match result {
            Ok(Ok(paths)) => files.extend(paths),
            Ok(Err(_)) => {}
            Err(error) if first_task_error.is_none() => first_task_error = Some(error),
            Err(_) => {}
        }
    }
    if let Some(error) = first_task_error {
        return Err(error);
    }
    Ok(files)
}

async fn settle_icon_jobs(
    handle: Arc<AppHandle>,
    jobs: Vec<(String, Id<CollectionElement>)>,
) -> anyhow::Result<()> {
    let tasks = jobs.into_iter().map(move |(icon_path, id)| {
        let handle = handle.clone();
        async move { save_icon_to_png(&handle, &icon_path, &id)?.await? }
    });
    spawn_bounded_settlement(tasks, FILE_DISCOVERY_CONCURRENCY)
        .await?
        .into_iter()
        .collect()
}

fn emit_progress_with_time(
    f: Arc<impl Fn(String) -> anyhow::Result<()>>,
    start: Instant,
    base_announce: &str,
) -> anyhow::Result<()> {
    let end = start.elapsed();
    f(format!(
        "{}累計{}.{:03}秒経過しました.",
        base_announce,
        end.as_secs(),
        end.subsec_millis()
    ))
}

impl<R: ExplorersExt> FileUseCase<R> {
    pub async fn concurrency_get_file_paths(
        &self,
        explore_dir_paths: Vec<String>,
    ) -> anyhow::Result<Vec<String>> {
        let files_tasks = explore_dir_paths.into_iter().map(|dir_path| async move {
            let _slot = acquire_file_discovery_slot().await?;
            tauri::async_runtime::spawn_blocking(move || {
                get_file_paths_by_exts(dir_path, &["lnk", "exe", "url"])
            })
            .await
            .map_err(anyhow::Error::from)
        });
        settle_file_path_tasks(files_tasks).await
    }
    // 各ゲームとして一番の候補の配列から重複したものを踏まえて各ゲームに対して最高1つのファイルパスにする
    pub fn get_map_of_one_filepath_per_game(
        &self,
        cache_path_pairs: Vec<(AllGameCacheOne, String)>,
    ) -> HashMap<ErogamescapeID, FilePathString> {
        let mut res: HashMap<ErogamescapeID, FilePathString> = HashMap::new();
        for (cache, filepath_unnormalized) in cache_path_pairs {
            match res.get(&cache.id) {
                Some(current_filepath) => {
                    match (
                        is_internet_shortcut(current_filepath),
                        is_internet_shortcut(&filepath_unnormalized),
                    ) {
                        (false, true) => continue,
                        (true, false) => {
                            res.insert(cache.id, filepath_unnormalized);
                            continue;
                        }
                        _ => {}
                    }
                    let current_filepath =
                        get_file_name_without_extension(&normalize(current_filepath))
                            .unwrap_or_default();
                    let filepath =
                        get_file_name_without_extension(&normalize(&filepath_unnormalized))
                            .unwrap_or_default();

                    let mut must_update = false;
                    let mut not_must_update = false;
                    // 競合時に無視する単語をチェックする
                    for ignore_word in IGNORE_WORD_WHEN_CONFLICT {
                        if current_filepath.contains(ignore_word) {
                            must_update = true;
                            break;
                        }
                        if filepath.contains(ignore_word) {
                            not_must_update = true;
                            break;
                        }
                    }
                    // 競合時に更新する単語をチェックする
                    for update_word in SHOULD_UPDATE_WORD_WHEN_CONFLICT {
                        if current_filepath.contains(update_word) {
                            not_must_update = true;
                            break;
                        }
                        if filepath.contains(update_word) {
                            must_update = true;
                            break;
                        }
                    }
                    if must_update && !not_must_update {
                        res.insert(cache.id, filepath_unnormalized);
                    } else if !not_must_update {
                        let gamename = &cache.gamename;
                        let current_distance = get_comparable_distance(&current_filepath, gamename);
                        let distance = get_comparable_distance(&filepath, gamename);
                        if current_distance < distance {
                            res.insert(cache.id, filepath_unnormalized);
                        }
                    }
                }
                None => {
                    res.insert(cache.id, filepath_unnormalized);
                }
            }
        }
        res
    }
    pub async fn concurrency_get_path_game_map<F: Fn() -> anyhow::Result<()> + Send + 'static>(
        &self,
        normalized_all_games: Arc<AllGameCache>,
        files: Vec<String>,
        callback: Arc<Mutex<F>>,
    ) -> anyhow::Result<HashMap<ErogamescapeID, FilePathString>> {
        use rayon::prelude::*;

        let results = tauri::async_runtime::spawn_blocking(move || {
            files
                .into_par_iter()
                .map(|path| {
                    let res = get_most_probable_game_candidate(&normalized_all_games, path)?;
                    match callback.lock() {
                        Ok(cb) => {
                            cb()?;
                            Ok(res)
                        }
                        Err(e) => Err(anyhow::anyhow!(e.to_string())),
                    }
                })
                .collect::<Vec<anyhow::Result<_>>>()
        })
        .await?;

        let most_probable_game_filepath_pairs: Vec<(AllGameCacheOne, FilePathString)> = results
            .into_iter()
            .filter_map(|v| v.ok().and_then(|res| res))
            .collect();

        Ok(self.get_map_of_one_filepath_per_game(most_probable_game_filepath_pairs))
    }
    pub async fn get_game_candidates(
        &self,
        all_game_cache: AllGameCache,
        file: String,
    ) -> anyhow::Result<AllGameCache> {
        tauri::async_runtime::spawn_blocking(move || {
            let normalized_all_games = all_game_cache
                .iter()
                .map(|pair| AllGameCacheOne {
                    id: pair.id,
                    gamename: normalize(&pair.gamename),
                })
                .collect::<AllGameCache>();
            get_game_candidates_by_exe_path(&normalized_all_games, &file, 0.2, 5)
        })
        .await?
    }
    pub async fn filter_files_to_collection_elements<F, A, AFut, G>(
        &self,
        handle: &Arc<AppHandle>,
        files: Vec<String>,
        all_game_cache: AllGameCache,
        emit_progress: Arc<impl Fn(String) -> anyhow::Result<()>>,
        process_each_game_file_callback: Arc<Mutex<F>>,
        acquire_game_guards: A,
    ) -> anyhow::Result<(Vec<NewCollectionElement>, G)>
    where
        F: Fn() -> anyhow::Result<()> + Send + 'static,
        A: FnOnce(Vec<i32>, Vec<i32>) -> AFut,
        AFut: Future<Output = anyhow::Result<(G, HashSet<i32>)>>,
    {
        let start = Instant::now();

        let normalized_all_games = Arc::new(
            all_game_cache
                .iter()
                .map(|pair| AllGameCacheOne {
                    id: pair.id,
                    gamename: normalize(&pair.gamename),
                })
                .collect::<AllGameCache>(),
        );
        let all_erogamescape_game_map: HashMap<i32, String> = all_game_cache
            .into_iter()
            .map(|v| (v.id, v.gamename))
            .collect();

        // ショートカットのメタデータを先に読み、開けないファイルを除外する。
        let (lnk_files, exe_files): (Vec<String>, Vec<String>) =
            files.into_iter().partition(|path| {
                path.to_ascii_lowercase().ends_with(".lnk") || is_internet_shortcut(path)
            });

        // キーを String にコピーして lnk_files の借用を解除
        let lnk_files_for_metadata = lnk_files.clone();
        let lnk_metadatas: HashMap<String, _> = tauri::async_runtime::spawn_blocking(move || {
            let (url_refs, lnk_refs): (Vec<_>, Vec<_>) = lnk_files_for_metadata
                .iter()
                .map(String::as_str)
                .partition(|path| is_internet_shortcut(path));
            let mut metadatas = get_lnk_metadatas(lnk_refs)?;
            for path in url_refs {
                if let Ok(metadata) = get_internet_shortcut_metadata(path) {
                    metadatas.insert(path, metadata);
                }
            }
            Ok::<_, anyhow::Error>(
                metadatas
                    .into_iter()
                    .map(|(key, value)| (key.to_owned(), value))
                    .collect(),
            )
        })
        .await??;

        // ターゲットが見つからない .lnk や URL のない .url を除外する。
        let mut skipped_count = 0usize;
        let filtered_files: Vec<String> = exe_files
            .into_iter()
            .chain(lnk_files.into_iter().filter(|lnk_path| {
                let is_valid = lnk_metadatas
                    .get(lnk_path.as_str())
                    .is_some_and(|meta| std::path::Path::new(&meta.path).exists());
                if !is_valid {
                    skipped_count += 1;
                }
                is_valid
            }))
            .collect();

        // 除外したファイル分のプログレスカウンタをインクリメント
        if skipped_count > 0 {
            if let Ok(cb) = process_each_game_file_callback.lock() {
                for _ in 0..skipped_count {
                    let _ = cb();
                }
            }
        }

        type IdPathPairs = Vec<(i32, String)>;
        let (exe_id_path_vec, lnk_id_path_vec): (IdPathPairs, IdPathPairs) = self
            .concurrency_get_path_game_map(
                normalized_all_games,
                filtered_files,
                process_each_game_file_callback,
            )
            .await?
            .into_iter()
            .partition(|(_id, path)| path.to_ascii_lowercase().ends_with(".exe"));

        emit_progress_with_time(
            emit_progress.clone(),
            start,
            ".exe / .lnk / .url ファイルのゲームとの紐づけが完了しました。",
        )?;
        let (game_guards, registered_local_launch_ids) = acquire_game_guards(
            exe_id_path_vec
                .iter()
                .chain(&lnk_id_path_vec)
                .map(|(id, _)| *id)
                .collect(),
            lnk_id_path_vec
                .iter()
                .filter_map(|(id, path)| is_internet_shortcut(path).then_some(*id))
                .collect(),
        )
        .await?;

        let mut collection_elements = vec![];
        let mut save_icon_jobs = vec![];
        for (id, exe_path) in exe_id_path_vec.into_iter() {
            // icon
            save_icon_jobs.push((exe_path.clone(), Id::new(id)));

            // new collection element
            if let Some(gamename) = all_erogamescape_game_map.get(&id) {
                let install_at = get_file_created_at_sync(&exe_path);
                collection_elements.push(NewCollectionElement::new(
                    Id::new(id),
                    gamename.clone(),
                    Some(exe_path),
                    None,
                    install_at,
                ));
            }
        }
        for (id, lnk_path) in lnk_id_path_vec.iter() {
            let id = Id::new(*id);
            if registered_local_launch_ids.contains(&id.value) {
                continue;
            }
            let install_at;
            // icon (lnk_metadatas は既に事前解決済み)
            if let Some(metadata) = lnk_metadatas.get(lnk_path.as_str()) {
                let icon_path = if !metadata.icon.is_empty() {
                    &metadata.icon
                } else {
                    &metadata.path
                };
                save_icon_jobs.push((icon_path.clone(), id.clone()));

                install_at = get_file_created_at_sync(&metadata.path);
            } else {
                install_at = None;
            }

            if let Some(gamename) = all_erogamescape_game_map.get(&id.value) {
                collection_elements.push(NewCollectionElement::new(
                    id,
                    gamename.clone(),
                    None,
                    Some(lnk_path.clone()),
                    install_at,
                ));
            }
        }
        settle_icon_jobs(handle.clone(), save_icon_jobs).await?;

        emit_progress_with_time(emit_progress.clone(), start, "icon の保存が完了しました。")?;

        Ok((collection_elements, game_guards))
    }
    pub fn get_new_upload_image_path(
        &self,
        handle: &Arc<AppHandle>,
        id: i32,
    ) -> anyhow::Result<String> {
        self.explorers
            .file_explorer()
            .get_save_image_path(handle, id)
    }
    pub async fn upload_image(
        &self,
        handle: &Arc<AppHandle>,
        id: i32,
        base64_image: String,
    ) -> anyhow::Result<String> {
        let path = self
            .explorers
            .file_explorer()
            .get_save_image_path(handle, id)?;
        self.explorers
            .file_explorer()
            .save_base64_image(&path, base64_image)?;
        Ok(path)
    }

    pub fn get_play_time_minutes(
        &self,
        handle: &Arc<AppHandle>,
        collection_element_id: &Id<CollectionElement>,
    ) -> anyhow::Result<f32> {
        let path = get_play_history_path(handle, collection_element_id);

        let exist = std::path::Path::new(&path).exists();
        if !exist {
            return Ok(0.0);
        }

        let file = std::fs::File::open(&path)?;
        let reader = std::io::BufReader::new(file);

        let mut histories = vec![];
        for line in reader.lines().map_while(Result::ok) {
            if let Ok(history) = serde_json::from_str::<PlayHistory>(&line) {
                histories.push(history)
            }
        }

        Ok(histories.into_iter().map(|v| v.minutes).sum())
    }
}

use std::sync::Arc;

use tauri::AppHandle;

use crate::{
    domain::repository::repositories::RepositoriesExt,
    infrastructure::{
        explorerimpl::explorer::{Explorers, ExplorersExt},
        repositoryimpl::{driver::Db, repository::Repositories},
        util::get_save_root_abs_dir,
        windowsimpl::windows::{Windows, WindowsExt},
    },
    usecase::{
        all_game_cache::AllGameCacheUseCase, collection::CollectionUseCase,
        explored_cache::ExploredCacheUseCase, file::FileUseCase, pause_manager::PauseManager,
        process::ProcessUseCase,
        discord_presence::DiscordPresence,
    },
};

pub struct Modules {
    collection_use_case: CollectionUseCase<Repositories>,
    explored_cache_use_case: ExploredCacheUseCase<Repositories>,

    file_use_case: FileUseCase<Explorers>,
    all_game_cache_use_case: AllGameCacheUseCase<Repositories>,
    process_use_case: ProcessUseCase<Windows>,
    pause_manager: PauseManager,
    pub(crate) discord_presence: Arc<DiscordPresence>,
}
pub trait ModulesExt {
    type Repositories: RepositoriesExt;
    type Explorers: ExplorersExt;
    type Windows: WindowsExt;

    fn collection_use_case(&self) -> &CollectionUseCase<Self::Repositories>;
    fn explored_cache_use_case(&self) -> &ExploredCacheUseCase<Self::Repositories>;
    fn all_game_cache_use_case(&self) -> &AllGameCacheUseCase<Self::Repositories>;

    fn file_use_case(&self) -> &FileUseCase<Self::Explorers>;
    fn process_use_case(&self) -> &ProcessUseCase<Self::Windows>;
    fn pause_manager(&self) -> &PauseManager;
}

impl ModulesExt for Modules {
    type Repositories = Repositories;
    type Explorers = Explorers;
    type Windows = Windows;

    fn collection_use_case(&self) -> &CollectionUseCase<Self::Repositories> {
        &self.collection_use_case
    }
    fn explored_cache_use_case(&self) -> &ExploredCacheUseCase<Self::Repositories> {
        &self.explored_cache_use_case
    }
    fn all_game_cache_use_case(&self) -> &AllGameCacheUseCase<Self::Repositories> {
        &self.all_game_cache_use_case
    }

    fn file_use_case(&self) -> &FileUseCase<Self::Explorers> {
        &self.file_use_case
    }
    fn process_use_case(&self) -> &ProcessUseCase<Self::Windows> {
        &self.process_use_case
    }
    fn pause_manager(&self) -> &PauseManager {
        &self.pause_manager
    }
}

impl Modules {
    pub async fn new(handle: &AppHandle) -> anyhow::Result<Self> {
        let db = Db::new(handle).await?;

        let repositories = Arc::new(Repositories::new(db.clone()));
        let explorers = Arc::new(Explorers::new());
        let windows = Arc::new(Windows::new());

        let explored_cache_use_case = ExploredCacheUseCase::new(repositories.clone());
        let all_game_cache_use_case: AllGameCacheUseCase<Repositories> =
            AllGameCacheUseCase::new(repositories.clone());

        let file_use_case: FileUseCase<Explorers> = FileUseCase::new(explorers.clone());

        let process_use_case: ProcessUseCase<Windows> = ProcessUseCase::new(windows.clone());
        let pause_manager = PauseManager::new();
        let screenshot_watcher =
            crate::usecase::screenshot_watcher::ScreenshotWatcher::new(repositories.clone());

        let collection_use_case = CollectionUseCase::new(
            get_save_root_abs_dir(handle),
            repositories.clone(),
            Arc::new(pause_manager.clone()),
            Arc::new(screenshot_watcher.clone()),
        );
        collection_use_case.initialize_persistence_recovery().await;
        let discord_presence = DiscordPresence::new(
            handle.clone(), &repositories, collection_use_case.clone(), pause_manager.clone(),
        ).await;

        Ok(Self {
            collection_use_case,
            explored_cache_use_case,
            all_game_cache_use_case,

            file_use_case,
            process_use_case,
            pause_manager,
            discord_presence,
        })
    }
}

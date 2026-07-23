use std::sync::Arc;

use chrono::{DateTime, Local};

use crate::{
    domain::repository::repositories::RepositoriesExt,
    domain::{
        all_game_cache::{AllGameCache, AllGameCacheOneWithThumbnailUrl, NewAllGameCacheOne},
        repository::all_game_cache::AllGameCacheRepository,
    },
};

pub struct AllGameCacheUseCase<R: RepositoriesExt> {
    repositories: Arc<R>,
    update_lock: tokio::sync::Mutex<()>,
}

impl<R: RepositoriesExt> AllGameCacheUseCase<R> {
    pub fn new(repositories: Arc<R>) -> Self {
        Self {
            repositories,
            update_lock: tokio::sync::Mutex::new(()),
        }
    }

    pub async fn get(&self, id: i32) -> anyhow::Result<Option<AllGameCacheOneWithThumbnailUrl>> {
        Ok(self
            .repositories
            .all_game_cache_repository()
            .get_by_ids(vec![id])
            .await?
            .first()
            .cloned())
    }
    pub async fn get_by_ids(
        &self,
        ids: Vec<i32>,
    ) -> anyhow::Result<Vec<AllGameCacheOneWithThumbnailUrl>> {
        self.repositories
            .all_game_cache_repository()
            .get_by_ids(ids)
            .await
    }
    pub async fn search(
        &self,
        query: String,
        limit: i64,
        offset: i64,
    ) -> anyhow::Result<Vec<AllGameCacheOneWithThumbnailUrl>> {
        self.repositories
            .all_game_cache_repository()
            .search(query, limit, offset)
            .await
    }
    pub async fn get_all_game_cache(&self) -> anyhow::Result<AllGameCache> {
        self.repositories
            .all_game_cache_repository()
            .get_all()
            .await
    }
    pub async fn get_cache_last_updated(&self) -> anyhow::Result<Option<(i32, DateTime<Local>)>> {
        self.repositories
            .all_game_cache_repository()
            .get_last_updated()
            .await
    }
    pub async fn update_all_game_cache(
        &self,
        cache: Vec<NewAllGameCacheOne>,
    ) -> anyhow::Result<()> {
        if cache.is_empty() {
            return Ok(());
        }

        let _update_guard = self.update_lock.lock().await;
        self.repositories
            .all_game_cache_repository()
            .replace(cache)
            .await
    }
}

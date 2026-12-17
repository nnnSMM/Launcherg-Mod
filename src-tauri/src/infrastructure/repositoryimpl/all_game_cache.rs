use async_trait::async_trait;
use chrono::{DateTime, Local, NaiveDateTime};
use sqlx::{query_as, QueryBuilder, Row};

use crate::domain::{
    all_game_cache::{AllGameCache, AllGameCacheOneWithThumbnailUrl, NewAllGameCacheOne},
    repository::all_game_cache::AllGameCacheRepository,
};

use super::{models::all_game_cache::AllGameCacheTable, repository::RepositoryImpl};

// Keep every generated statement below SQLite's historical 999-variable limit.
// Inserts bind three values per row, so 300 rows use at most 900 variables.
const BULK_ROWS_PER_CHUNK: usize = 300;

#[async_trait]
impl AllGameCacheRepository for RepositoryImpl<AllGameCache> {
    async fn get_by_ids(
        &self,
        ids: Vec<i32>,
    ) -> anyhow::Result<Vec<AllGameCacheOneWithThumbnailUrl>> {
        let pool = self.pool.0.clone();
        let mut builder = sqlx::query_builder::QueryBuilder::new(
            "SELECT id, gamename, thumbnail_url from all_game_caches WHERE id IN (",
        );
        let mut separated = builder.separated(", ");
        for id in ids.iter() {
            separated.push_bind(id);
        }
        separated.push_unseparated(")");
        let query = builder.build();
        Ok(query
            .fetch_all(&*pool)
            .await?
            .into_iter()
            .map(|v| AllGameCacheOneWithThumbnailUrl {
                id: v.get(0),
                gamename: v.get(1),
                thumbnail_url: v.get(2),
            })
            .collect())
    }
    async fn search(
        &self,
        query: String,
        limit: i64,
        offset: i64,
    ) -> anyhow::Result<Vec<AllGameCacheOneWithThumbnailUrl>> {
        let pool = self.pool.0.clone();
        let trimmed = query.trim().to_string();
        let tokens = trimmed
            .split_whitespace()
            .filter(|token| !token.is_empty())
            .collect::<Vec<_>>();
        let mut builder = QueryBuilder::<sqlx::Sqlite>::new(
            "SELECT id, gamename, thumbnail_url FROM all_game_caches",
        );

        if !tokens.is_empty() {
            builder.push(" WHERE ");
            let mut separated = builder.separated(" AND ");
            for token in tokens {
                separated.push("gamename LIKE ");
                separated.push_bind_unseparated(format!("%{}%", token));
            }
        }

        if trimmed.is_empty() {
            builder.push(" ORDER BY id DESC");
        } else {
            builder.push(" ORDER BY CASE WHEN gamename = ");
            builder.push_bind(trimmed.clone());
            builder.push(" THEN 0 WHEN gamename LIKE ");
            builder.push_bind(format!("{}%", trimmed));
            builder.push(" THEN 1 ELSE 2 END, LENGTH(gamename) ASC, id DESC");
        }
        builder.push(" LIMIT ");
        builder.push_bind(limit);
        builder.push(" OFFSET ");
        builder.push_bind(offset);

        let query = builder.build();
        Ok(query
            .fetch_all(&*pool)
            .await?
            .into_iter()
            .map(|v| AllGameCacheOneWithThumbnailUrl {
                id: v.get(0),
                gamename: v.get(1),
                thumbnail_url: v.get(2),
            })
            .collect())
    }
    async fn get_all(&self) -> anyhow::Result<AllGameCache> {
        let pool = self.pool.0.clone();
        Ok(
            query_as::<_, AllGameCacheTable>("select * from all_game_caches")
                .fetch_all(&*pool)
                .await?
                .into_iter()
                .filter_map(|v| v.try_into().ok())
                .collect(),
        )
    }
    async fn get_last_updated(&self) -> anyhow::Result<Option<(i32, DateTime<Local>)>> {
        let pool = self.pool.0.clone();
        let last_updated: (Option<i32>, Option<NaiveDateTime>) =
            // Each MAX can seek to the end of its own index in the same snapshot.
            sqlx::query_as(
                "SELECT (SELECT MAX(id) FROM all_game_caches),
                        (SELECT MAX(created_at) FROM all_game_caches)",
            )
            .fetch_one(&*pool)
            .await?;
        match last_updated {
            (None, None) => Ok(None),
            (Some(id), Some(updated_at)) => {
                Ok(Some((id, updated_at.and_utc().with_timezone(&Local))))
            }
            _ => Err(anyhow::anyhow!(
                "all_game_caches has an inconsistent last-updated state"
            )),
        }
    }
    async fn replace(&self, cache: Vec<NewAllGameCacheOne>) -> anyhow::Result<()> {
        if cache.is_empty() {
            return Ok(());
        }

        let mut transaction = self.pool.0.begin().await?;

        for chunk in cache.chunks(BULK_ROWS_PER_CHUNK) {
            let mut builder =
                QueryBuilder::<sqlx::Sqlite>::new("DELETE FROM all_game_caches WHERE id IN (");
            let mut separated = builder.separated(", ");
            for entry in chunk {
                separated.push_bind(entry.id);
            }
            separated.push_unseparated(")");
            builder.build().execute(&mut transaction).await?;
        }

        for chunk in cache.chunks(BULK_ROWS_PER_CHUNK) {
            // ref: https://docs.rs/sqlx-core/latest/sqlx_core/query_builder/struct.QueryBuilder.html#method.push_values
            let mut query_builder = QueryBuilder::<sqlx::Sqlite>::new(
                "INSERT INTO all_game_caches (id, gamename, thumbnail_url) ",
            );
            query_builder.push_values(chunk, |mut b, new| {
                b.push_bind(new.id);
                b.push_bind(new.gamename.clone());
                b.push_bind(new.thumbnail_url.clone());
            });

            query_builder.build().execute(&mut transaction).await?;
        }

        transaction.commit().await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use sqlx::sqlite::SqlitePoolOptions;

    use super::*;
    use crate::infrastructure::repositoryimpl::driver::Db;

    async fn setup_repository() -> RepositoryImpl<AllGameCache> {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE all_game_caches (
                id INTEGER PRIMARY KEY,
                gamename TEXT NOT NULL,
                thumbnail_url TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )",
        )
        .execute(&pool)
        .await
        .unwrap();

        RepositoryImpl::new(Db(Arc::new(pool)))
    }

    #[tokio::test]
    async fn get_last_updated_distinguishes_empty_and_populated_caches() {
        let repository = setup_repository().await;

        assert_eq!(repository.get_last_updated().await.unwrap(), None);

        sqlx::query(
            "INSERT INTO all_game_caches (id, gamename, thumbnail_url)
             VALUES (42, 'Game', 'thumbnail.jpg')",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();

        let (id, updated_at) = repository.get_last_updated().await.unwrap().unwrap();
        assert_eq!(id, 42);
        assert!(updated_at.timestamp() > 0);

        // The newest row may be a replacement with a lower id.
        sqlx::query(
            "INSERT INTO all_game_caches (id, gamename, thumbnail_url, created_at)
             VALUES (7, 'Updated', '', '2099-01-01 00:00:00')",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();
        let (id, newest) = repository.get_last_updated().await.unwrap().unwrap();
        assert_eq!(id, 42);
        assert_eq!(newest.timestamp(), 4070908800);
    }

    #[tokio::test]
    async fn search_handles_single_multiple_and_empty_terms() {
        let repository = setup_repository().await;
        repository
            .replace(vec![
                NewAllGameCacheOne::new(1, "Blue Sky".to_string(), "one.jpg".to_string()),
                NewAllGameCacheOne::new(2, "Blue".to_string(), "two.jpg".to_string()),
                NewAllGameCacheOne::new(3, "Sky".to_string(), "three.jpg".to_string()),
            ])
            .await
            .unwrap();

        let ids = |rows: Vec<AllGameCacheOneWithThumbnailUrl>| {
            rows.into_iter().map(|row| row.id).collect::<Vec<_>>()
        };
        assert_eq!(ids(repository.search("Blue".to_string(), 10, 0).await.unwrap()), vec![2, 1]);
        assert_eq!(ids(repository.search(" Blue  Sky ".to_string(), 10, 0).await.unwrap()), vec![1]);
        assert_eq!(ids(repository.search("  ".to_string(), 10, 0).await.unwrap()), vec![3, 2, 1]);
        assert_eq!(ids(repository.search("".to_string(), 1, 1).await.unwrap()), vec![2]);
        assert!(repository.search("' OR 1=1 --".to_string(), 10, 0).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn replace_supports_more_rows_than_sqlite_default_bind_limit() {
        let repository = setup_repository().await;
        let row_count = 33_000;
        let cache = (0..row_count)
            .map(|id| {
                NewAllGameCacheOne::new(
                    id,
                    format!("Game {id}"),
                    format!("https://example.com/{id}.jpg"),
                )
            })
            .collect();

        repository.replace(cache).await.unwrap();

        let (actual_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM all_game_caches")
            .fetch_one(&*repository.pool.0)
            .await
            .unwrap();
        assert_eq!(actual_count, i64::from(row_count));
    }

    #[tokio::test]
    async fn replace_rolls_back_all_changes_when_an_insert_fails() {
        let repository = setup_repository().await;
        sqlx::query(
            "INSERT INTO all_game_caches (id, gamename, thumbnail_url)
             VALUES (1, 'Old Game', 'old.jpg')",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();

        let result = repository
            .replace(vec![
                NewAllGameCacheOne::new(1, "New Game".to_string(), "new.jpg".to_string()),
                NewAllGameCacheOne::new(2, "Duplicate A".to_string(), "a.jpg".to_string()),
                NewAllGameCacheOne::new(2, "Duplicate B".to_string(), "b.jpg".to_string()),
            ])
            .await;
        assert!(result.is_err());

        let rows: Vec<(i32, String)> =
            sqlx::query_as("SELECT id, gamename FROM all_game_caches ORDER BY id")
                .fetch_all(&*repository.pool.0)
                .await
                .unwrap();
        assert_eq!(rows, vec![(1, "Old Game".to_string())]);
    }
}

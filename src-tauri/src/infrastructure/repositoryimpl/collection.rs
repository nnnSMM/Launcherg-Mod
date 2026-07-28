use async_trait::async_trait;
use chrono::{DateTime, Local};
use sqlx::{query, query_as, QueryBuilder, Row};

use super::{models::collection::CollectionElementTable, repository::RepositoryImpl};
use crate::domain::{
    collection::{CollectionElement, NewCollectionElement, NewCollectionElementDetail},
    repository::collection::{
        CollectionRepository, DailyPlayTime, GameScreenshotCache, PlayTimeUpdate,
    },
    Id,
};

#[async_trait]
impl CollectionRepository for RepositoryImpl<CollectionElement> {
    async fn get_all_elements(&self) -> anyhow::Result<Vec<CollectionElement>> {
        let pool = self.pool.0.clone();
        let records = query_as::<_, CollectionElementTable>(
            "SELECT 
                c.id, c.gamename, c.exe_path, c.lnk_path, c.install_at, c.first_play_at, c.last_play_at, c.like_at,
                c.play_status, c.total_play_time_seconds, c.thumbnail_width, c.thumbnail_height, 
                c.created_at, c.updated_at,
                cd.gamename_ruby, cd.sellday, cd.is_nukige, cd.brandname, cd.brandname_ruby
            FROM collection_elements as c
            LEFT JOIN collection_element_details as cd
            ON c.id = cd.collection_element_id",
        )
        .fetch_all(&*pool)
        .await?;
        Ok(records.into_iter().flat_map(|v| v.try_into()).collect())
    }
    async fn get_element_by_element_id(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<Option<CollectionElement>> {
        let pool = self.pool.0.clone();
        let record = sqlx::query_as::<_, CollectionElementTable>(
            "SELECT 
                c.id, c.gamename, c.exe_path, c.lnk_path, c.install_at, c.first_play_at, c.last_play_at, c.like_at,
                c.play_status, c.total_play_time_seconds, c.thumbnail_width, c.thumbnail_height, 
                c.created_at, c.updated_at,
                cd.gamename_ruby, cd.sellday, cd.is_nukige, cd.brandname, cd.brandname_ruby
            FROM collection_elements as c
            LEFT JOIN collection_element_details as cd
            ON c.id = cd.collection_element_id
            WHERE c.id = ?",
        )
        .bind(id.value)
        .fetch_optional(&*pool)
        .await?;
        Ok(record.and_then(|v| v.try_into().ok()))
    }
    async fn upsert_collection_element(&self, new: &NewCollectionElement) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        let _ = query("insert into collection_elements (id, gamename, exe_path, lnk_path, install_at) values (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET gamename = ?, exe_path = ?, lnk_path = ?, install_at = ?, updated_at = ?")
            .bind(new.id.value)
            .bind(new.gamename.clone())
            .bind(new.exe_path.clone())
            .bind(new.lnk_path.clone())
            .bind(new.install_at.map(|v| v.naive_utc()))
            .bind(new.gamename.clone())
            .bind(new.exe_path.clone())
            .bind(new.lnk_path.clone())
            .bind(new.install_at.map(|v| v.naive_utc()))
            .bind(Local::now().naive_utc())
            .execute(&*pool)
            .await?;
        Ok(())
    }
    async fn upsert_collection_element_thumbnail_size(
        &self,
        id: &Id<CollectionElement>,
        width: i32,
        height: i32,
    ) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query(
            "update collection_elements set thumbnail_width = ?, thumbnail_height = ? where id = ?",
        )
        .bind(width)
        .bind(height)
        .bind(id.value)
        .execute(&*pool)
        .await?;
        Ok(())
    }
    async fn get_null_thumbnail_size_element_ids(
        &self,
    ) -> anyhow::Result<Vec<Id<CollectionElement>>> {
        let pool = self.pool.0.clone();
        let ids: Vec<(i32,)> = sqlx::query_as(
            "SELECT id FROM collection_elements WHERE thumbnail_width IS NULL OR thumbnail_height IS NULL",
        )
        .fetch_all(&*pool)
        .await?;
        Ok(ids.into_iter().map(|v| Id::new(v.0)).collect())
    }
    async fn remove_conflict_maps(&self) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        let not_delete_ids: Vec<(i32,)> = sqlx::query_as(
            "SELECT MIN(id) FROM collection_element_maps GROUP BY collection_id, collection_element_id",
        )
        .fetch_all(&*pool)
        .await?;
        let not_delete_ids: Vec<i32> = not_delete_ids.into_iter().map(|v| v.0).collect();

        if not_delete_ids.is_empty() {
            return Ok(());
        }
        let mut builder = sqlx::query_builder::QueryBuilder::new(
            "DELETE FROM collection_element_maps WHERE id NOT IN (",
        );
        let mut separated = builder.separated(", ");
        for id in not_delete_ids.iter() {
            separated.push_bind(id);
        }
        separated.push_unseparated(")");
        let query = builder.build();
        query.execute(&*pool).await?;
        Ok(())
    }
    async fn delete_collection_element(
        &self,
        element_id: &Id<CollectionElement>,
    ) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        let mut transaction = pool.begin().await?;
        query("DELETE FROM screenshots WHERE game_id = ?")
            .bind(element_id.value)
            .execute(&mut transaction)
            .await?;
        query("DELETE FROM collection_elements WHERE id = ?")
            .bind(element_id.value)
            .execute(&mut transaction)
            .await?;
        transaction.commit().await?;
        Ok(())
    }

    async fn get_not_registered_detail_element_ids(
        &self,
    ) -> anyhow::Result<Vec<Id<CollectionElement>>> {
        let pool = self.pool.0.clone();
        let not_registered_ids: Vec<(i32,)> = sqlx::query_as(
            "SELECT ce.id
            FROM collection_elements ce
            LEFT JOIN collection_element_details ced
            ON ce.id = ced.collection_element_id
            WHERE ced.collection_element_id IS NULL",
        )
        .fetch_all(&*pool)
        .await?;
        Ok(not_registered_ids
            .into_iter()
            .map(|v| Id::new(v.0))
            .collect())
    }
    async fn create_element_details(
        &self,
        details: Vec<NewCollectionElementDetail>,
    ) -> anyhow::Result<()> {
        if details.is_empty() {
            return Ok(());
        }
        let mut query_builder = QueryBuilder::new(
            "INSERT INTO collection_element_details (collection_element_id, gamename_ruby, sellday, is_nukige, brandname, brandname_ruby) ",
        );
        query_builder.push_values(details, |mut b, new| {
            let is_nukige = match new.is_nukige {
                true => 1,
                false => 0,
            };
            b.push_bind(new.collection_element_id.value)
                .push_bind(new.gamename_ruby)
                .push_bind(new.sellday)
                .push_bind(is_nukige)
                .push_bind(new.brandname)
                .push_bind(new.brandname_ruby);
        });

        let pool = self.pool.0.clone();
        let query = query_builder.build();
        query.execute(&*pool).await?;
        Ok(())
    }
    async fn get_brandname_and_rubies(&self) -> anyhow::Result<Vec<(String, String)>> {
        let pool = self.pool.0.clone();
        Ok(sqlx::query_as(
            "SELECT DISTINCT brandname, brandname_ruby FROM collection_element_details",
        )
        .fetch_all(&*pool)
        .await?)
    }

    async fn get_element_ids_by_is_nukige(
        &self,
        is_nukige: bool,
    ) -> anyhow::Result<Vec<Id<CollectionElement>>> {
        let pool = self.pool.0.clone();
        let ids: Vec<(i32,)> = match is_nukige {
            true => sqlx::query_as(
                "SELECT collection_element_id from collection_element_details where is_nukige != 0",
            )
            .fetch_all(&*pool)
            .await?,
            false => sqlx::query_as(
                "SELECT collection_element_id from collection_element_details where is_nukige = 0",
            )
            .fetch_all(&*pool)
            .await?,
        };
        Ok(ids.into_iter().map(|v| Id::new(v.0)).collect())
    }
    async fn get_element_ids_by_install_at_not_null(
        &self,
    ) -> anyhow::Result<Vec<Id<CollectionElement>>> {
        let pool = self.pool.0.clone();
        let ids: Vec<(i32,)> =
            sqlx::query_as("SELECT id from collection_elements where install_at is not null")
                .fetch_all(&*pool)
                .await?;

        Ok(ids.into_iter().map(|v| Id::new(v.0)).collect())
    }
    async fn get_element_ids_by_brandnames(
        &self,
        brandnames: &[String],
    ) -> anyhow::Result<Vec<Id<CollectionElement>>> {
        let pool = self.pool.0.clone();
        let mut builder = sqlx::query_builder::QueryBuilder::new(
            "SELECT collection_element_id from collection_element_details where brandname IN (",
        );
        let mut separated = builder.separated(", ");
        for name in brandnames.iter() {
            separated.push_bind(name);
        }
        separated.push_unseparated(")");
        let query = builder.build();
        let ids: Vec<i32> = query
            .fetch_all(&*pool)
            .await?
            .into_iter()
            .map(|v| v.try_get(0))
            .filter_map(|v| v.ok())
            .collect();

        Ok(ids.into_iter().map(Id::new).collect())
    }
    async fn get_element_ids_by_sellday(
        &self,
        since: &str,
        until: &str,
    ) -> anyhow::Result<Vec<Id<CollectionElement>>> {
        let pool = self.pool.0.clone();
        let ids: Vec<(i32,)> = sqlx::query_as(
            "SELECT collection_element_id FROM collection_element_details WHERE DATE(sellday) BETWEEN ? AND ?;",
        )
        .bind(since)
        .bind(until)
        .fetch_all(&*pool)
        .await?;
        Ok(ids.into_iter().map(|v| Id::new(v.0)).collect())
    }
    async fn update_element_last_play_at_by_id(
        &self,
        id: &Id<CollectionElement>,
        last_play_at: DateTime<Local>,
    ) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query("update collection_elements set last_play_at = ? where id = ?")
            .bind(last_play_at.naive_utc())
            .bind(id.value)
            .execute(&*pool)
            .await?;
        Ok(())
    }
    async fn update_element_like_at_by_id(
        &self,
        id: &Id<CollectionElement>,
        like_at: Option<DateTime<Local>>,
    ) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query("update collection_elements set like_at = ? where id = ?")
            .bind(like_at.map(|v| v.naive_utc()))
            .bind(id.value)
            .execute(&*pool)
            .await?;
        Ok(())
    }
    async fn update_element_play_status_by_id(
        // 追加
        &self,
        id: &Id<CollectionElement>,
        play_status: i32,
    ) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query("update collection_elements set play_status = ? where id = ?")
            .bind(play_status)
            .bind(id.value)
            .execute(&*pool)
            .await?;
        Ok(())
    }
    async fn apply_play_time_update(
        &self,
        id: &Id<CollectionElement>,
        update: PlayTimeUpdate,
    ) -> anyhow::Result<()> {
        if update.total_delta_seconds == 0 {
            return Ok(());
        }

        let pool = self.pool.0.clone();
        let mut transaction = pool.begin().await?;

        query(
            "UPDATE collection_elements
             SET total_play_time_seconds = total_play_time_seconds + ?
             WHERE id = ?",
        )
        .bind(update.total_delta_seconds)
        .bind(id.value)
        .execute(&mut transaction)
        .await?;

        if let Some(first_play_at) = update.first_play_at_if_null {
            query(
                "UPDATE collection_elements
                 SET first_play_at = ?
                 WHERE id = ? AND first_play_at IS NULL",
            )
            .bind(first_play_at.naive_utc())
            .bind(id.value)
            .execute(&mut transaction)
            .await?;
        }

        if let Some(last_play_at) = update.last_play_at {
            query("UPDATE collection_elements SET last_play_at = ? WHERE id = ?")
                .bind(last_play_at.naive_utc())
                .bind(id.value)
                .execute(&mut transaction)
                .await?;
        }

        if update.total_delta_seconds > 0 {
            for (play_date, seconds) in update.daily_increments {
                query(
                    "INSERT INTO collection_element_daily_play_times
                        (collection_element_id, play_date, play_time_seconds)
                     VALUES (?, ?, ?)
                     ON CONFLICT(collection_element_id, play_date) DO UPDATE SET
                        play_time_seconds = play_time_seconds + excluded.play_time_seconds,
                        updated_at = CURRENT_TIMESTAMP",
                )
                .bind(id.value)
                .bind(play_date.format("%Y-%m-%d").to_string())
                .bind(seconds)
                .execute(&mut transaction)
                .await?;
            }
        } else {
            let mut remaining_seconds = -update.total_delta_seconds;
            let rows: Vec<(String, i32)> = sqlx::query_as(
                "SELECT play_date, play_time_seconds
                 FROM collection_element_daily_play_times
                 WHERE collection_element_id = ? AND play_time_seconds > 0
                 ORDER BY play_date DESC",
            )
            .bind(id.value)
            .fetch_all(&mut transaction)
            .await?;

            for (play_date, play_time_seconds) in rows {
                if remaining_seconds <= 0 {
                    break;
                }

                let subtract_seconds = remaining_seconds.min(play_time_seconds);
                query(
                    "UPDATE collection_element_daily_play_times
                     SET play_time_seconds = play_time_seconds - ?,
                         updated_at = CURRENT_TIMESTAMP
                     WHERE collection_element_id = ? AND play_date = ?",
                )
                .bind(subtract_seconds)
                .bind(id.value)
                .bind(play_date)
                .execute(&mut transaction)
                .await?;

                remaining_seconds -= subtract_seconds;
            }
        }

        transaction.commit().await?;
        Ok(())
    }

    async fn get_daily_play_times(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<Vec<DailyPlayTime>> {
        let pool = self.pool.0.clone();
        let rows = query(
            "SELECT collection_element_id, play_date, play_time_seconds
             FROM collection_element_daily_play_times
             WHERE collection_element_id = ? AND play_time_seconds > 0
             ORDER BY play_date ASC",
        )
        .bind(id.value)
        .fetch_all(&*pool)
        .await?;

        Ok(rows
            .into_iter()
            .map(|row| DailyPlayTime {
                collection_element_id: row.get::<i64, _>("collection_element_id") as i32,
                play_date: row.get("play_date"),
                play_time_seconds: row.get::<i64, _>("play_time_seconds") as i32,
            })
            .collect())
    }

    async fn delete_element_by_id(&self, id: &Id<CollectionElement>) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query("delete from collection_elements where id = ?") // collection_elements から削除
            .bind(id.value)
            .execute(&*pool)
            .await?;
        Ok(())
    }

    async fn touch(&self, id: &Id<CollectionElement>) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query("UPDATE collection_elements SET id = ? WHERE id = ?")
            .bind(id.value)
            .bind(id.value)
            .execute(&*pool)
            .await?;
        Ok(())
    }

    async fn get_app_setting(&self, key: String) -> anyhow::Result<Option<String>> {
        let pool = self.pool.0.clone();
        let row = query("SELECT value FROM app_settings WHERE key = ?")
            .bind(key)
            .fetch_optional(&*pool)
            .await?;
        Ok(row.and_then(|r| r.get("value")))
    }

    async fn set_app_setting(&self, key: String, value: Option<String>) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        if let Some(value) = value {
            query("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)")
                .bind(key)
                .bind(value)
                .execute(&*pool)
                .await?;
        } else {
            query("DELETE FROM app_settings WHERE key = ?")
                .bind(key)
                .execute(&*pool)
                .await?;
        }
        Ok(())
    }

    async fn get_game_screenshot_cache(
        &self,
        collection_element_id: i32,
    ) -> anyhow::Result<Option<GameScreenshotCache>> {
        let pool = self.pool.0.clone();
        let row = query(
            "SELECT collection_element_id, matched_title, screenshots_json, fetched_at, status
            FROM game_screenshot_caches
            WHERE collection_element_id = ?",
        )
        .bind(collection_element_id)
        .fetch_optional(&*pool)
        .await?;

        Ok(row.map(|row| GameScreenshotCache {
            collection_element_id: row.get::<i64, _>("collection_element_id") as i32,
            matched_title: row.get("matched_title"),
            screenshots_json: row.get("screenshots_json"),
            fetched_at: row
                .get::<Option<String>, _>("fetched_at")
                .unwrap_or_default(),
            status: row.get("status"),
        }))
    }

    async fn upsert_game_screenshot_cache(&self, cache: GameScreenshotCache) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query(
            "INSERT INTO game_screenshot_caches
                (collection_element_id, matched_title, screenshots_json, fetched_at, status)
            VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?)
            ON CONFLICT(collection_element_id) DO UPDATE SET
                matched_title = excluded.matched_title,
                screenshots_json = excluded.screenshots_json,
                fetched_at = CURRENT_TIMESTAMP,
                status = excluded.status",
        )
        .bind(cache.collection_element_id)
        .bind(cache.matched_title)
        .bind(cache.screenshots_json)
        .bind(cache.status)
        .execute(&*pool)
        .await?;
        Ok(())
    }

    async fn update_collection_element_path(
        &self,
        id: &Id<CollectionElement>,
        exe_path: Option<String>,
        lnk_path: Option<String>,
    ) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query("UPDATE collection_elements SET exe_path = ?, lnk_path = ? WHERE id = ?")
            .bind(exe_path)
            .bind(lnk_path)
            .bind(id.value)
            .execute(&*pool)
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::repositoryimpl::driver::Db;
    use chrono::{NaiveDate, TimeZone};
    use sqlx::sqlite::SqlitePoolOptions;

    async fn setup_repository() -> RepositoryImpl<CollectionElement> {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        query(
            "CREATE TABLE collection_elements (
                id INTEGER PRIMARY KEY,
                total_play_time_seconds INTEGER NOT NULL DEFAULT 0,
                first_play_at DATETIME,
                last_play_at DATETIME
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query(
            "CREATE TABLE collection_element_daily_play_times (
                collection_element_id INTEGER NOT NULL,
                play_date TEXT NOT NULL,
                play_time_seconds INTEGER NOT NULL DEFAULT 0,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (collection_element_id, play_date)
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query(
            "CREATE TABLE screenshots (
                id INTEGER PRIMARY KEY,
                game_id INTEGER NOT NULL,
                filename TEXT NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();

        RepositoryImpl::new(Db(std::sync::Arc::new(pool)))
    }

    #[tokio::test]
    async fn play_time_update_rolls_back_every_field_and_retries_exactly_once() {
        let repository = setup_repository().await;
        query(
            "INSERT INTO collection_elements
                (id, total_play_time_seconds, first_play_at, last_play_at)
             VALUES (1, 100, NULL, '2026-01-01 10:00:00')",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();
        query(
            "CREATE TRIGGER reject_second_play_date
             BEFORE INSERT ON collection_element_daily_play_times
             WHEN NEW.play_date = '2026-01-02'
             BEGIN
                 SELECT RAISE(ABORT, 'forced daily play time failure');
             END",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();

        let end_time = Local
            .with_ymd_and_hms(2026, 1, 2, 0, 0, 5)
            .earliest()
            .unwrap();
        let update = PlayTimeUpdate {
            total_delta_seconds: 10,
            first_play_at_if_null: Some(end_time),
            last_play_at: Some(end_time),
            daily_increments: vec![
                (NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(), 5),
                (NaiveDate::from_ymd_opt(2026, 1, 2).unwrap(), 5),
            ],
        };

        let result = repository
            .apply_play_time_update(&Id::new(1), update.clone())
            .await;

        assert!(result.is_err());
        let row: (i32, Option<String>, Option<String>) = sqlx::query_as(
            "SELECT total_play_time_seconds, first_play_at, last_play_at
             FROM collection_elements WHERE id = 1",
        )
        .fetch_one(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(row.0, 100);
        assert_eq!(row.1, None);
        assert_eq!(row.2.as_deref(), Some("2026-01-01 10:00:00"));
        let daily_count: (i32,) =
            sqlx::query_as("SELECT COUNT(*) FROM collection_element_daily_play_times")
                .fetch_one(&*repository.pool.0)
                .await
                .unwrap();
        assert_eq!(daily_count.0, 0);

        query("DROP TRIGGER reject_second_play_date")
            .execute(&*repository.pool.0)
            .await
            .unwrap();
        repository
            .apply_play_time_update(&Id::new(1), update)
            .await
            .unwrap();

        let row: (i32, Option<String>, Option<String>) = sqlx::query_as(
            "SELECT total_play_time_seconds, first_play_at, last_play_at
             FROM collection_elements WHERE id = 1",
        )
        .fetch_one(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(row.0, 110);
        assert!(row.1.is_some());
        assert!(row.2.is_some());
        let daily: Vec<(String, i32)> = sqlx::query_as(
            "SELECT play_date, play_time_seconds
             FROM collection_element_daily_play_times ORDER BY play_date",
        )
        .fetch_all(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(
            daily,
            vec![("2026-01-01".to_string(), 5), ("2026-01-02".to_string(), 5)]
        );
    }

    #[tokio::test]
    async fn negative_manual_adjustment_keeps_latest_first_subtraction() {
        let repository = setup_repository().await;
        query(
            "INSERT INTO collection_elements
                (id, total_play_time_seconds, first_play_at, last_play_at)
             VALUES (1, 100, '2026-01-01 10:00:00', '2026-01-02 10:00:00')",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();
        query(
            "INSERT INTO collection_element_daily_play_times
                (collection_element_id, play_date, play_time_seconds)
             VALUES (1, '2026-01-01', 30), (1, '2026-01-02', 70)",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();

        repository
            .apply_play_time_update(
                &Id::new(1),
                PlayTimeUpdate {
                    total_delta_seconds: -50,
                    first_play_at_if_null: None,
                    last_play_at: None,
                    daily_increments: Vec::new(),
                },
            )
            .await
            .unwrap();

        let total: (i32,) =
            sqlx::query_as("SELECT total_play_time_seconds FROM collection_elements WHERE id = 1")
                .fetch_one(&*repository.pool.0)
                .await
                .unwrap();
        let daily: Vec<(String, i32)> = sqlx::query_as(
            "SELECT play_date, play_time_seconds
             FROM collection_element_daily_play_times ORDER BY play_date",
        )
        .fetch_all(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(total.0, 50);
        assert_eq!(
            daily,
            vec![
                ("2026-01-01".to_string(), 30),
                ("2026-01-02".to_string(), 20)
            ]
        );
    }

    #[tokio::test]
    async fn collection_delete_rolls_back_screenshot_rows_on_late_failure() {
        let repository = setup_repository().await;
        query("INSERT INTO collection_elements (id) VALUES (1)")
            .execute(&*repository.pool.0)
            .await
            .unwrap();
        query("INSERT INTO screenshots (id, game_id, filename) VALUES (10, 1, 'one.png')")
            .execute(&*repository.pool.0)
            .await
            .unwrap();
        query(
            "CREATE TRIGGER reject_collection_delete
             BEFORE DELETE ON collection_elements
             WHEN OLD.id = 1
             BEGIN
                 SELECT RAISE(ABORT, 'forced collection delete failure');
             END",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();

        let result = repository.delete_collection_element(&Id::new(1)).await;

        assert!(result.is_err());
        let collection_count: (i32,) =
            sqlx::query_as("SELECT COUNT(*) FROM collection_elements WHERE id = 1")
                .fetch_one(&*repository.pool.0)
                .await
                .unwrap();
        let screenshot_count: (i32,) =
            sqlx::query_as("SELECT COUNT(*) FROM screenshots WHERE game_id = 1")
                .fetch_one(&*repository.pool.0)
                .await
                .unwrap();
        assert_eq!(collection_count.0, 1);
        assert_eq!(screenshot_count.0, 1);
    }
}

use async_trait::async_trait;
use chrono::{DateTime, Local};
use sqlx::{query, query_as, query::Query, sqlite::SqliteArguments, QueryBuilder, Row, Sqlite};

use super::{models::collection::CollectionElementTable, repository::RepositoryImpl};
use crate::domain::{
    collection::{CollectionElement, NewCollectionElement, NewCollectionElementDetail},
    repository::collection::{
        CollectionRepository, DailyPlayTime, DeletionOperation, GameScreenshotCache,
        PlayTimeUpdate, ReplacementOperation, ReplacementOperationStatus, ReplacementPreviousState,
    },
    Id,
};

pub(crate) const DISCORD_ENABLED: &str = "discord_presence_enabled";
// An older "true" only authorized anonymous automatic sharing.
const DISCORD_AUTO_SHARE: &str = "auto_share";
pub(crate) const DISCORD_GUARD: &str = "discord_presence_run_guard";

fn registration_upsert(new: &NewCollectionElement) -> Query<'_, Sqlite, SqliteArguments<'_>> {
    query("INSERT INTO collection_elements (id, gamename, exe_path, lnk_path, install_at)
           VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET gamename = excluded.gamename,
           exe_path = excluded.exe_path, lnk_path = excluded.lnk_path, install_at = excluded.install_at, updated_at = ?")
        .bind(new.id.value).bind(&new.gamename).bind(&new.exe_path).bind(&new.lnk_path)
        .bind(new.install_at.map(|v| v.naive_utc())).bind(Local::now().naive_utc())
}

impl RepositoryImpl<CollectionElement> {
    pub(crate) async fn discord_run_settings(&self) -> anyhow::Result<(bool, Option<String>)> {
        let records: Vec<(String, Option<String>)> = query_as(
            "SELECT key, value FROM app_settings WHERE key IN (?, ?)",
        )
        .bind(DISCORD_ENABLED)
        .bind(DISCORD_GUARD)
        .fetch_all(&*self.pool.0)
        .await?;
        let mut enabled = false;
        let mut guard = None;
        for (key, value) in records {
            if key == DISCORD_ENABLED {
                enabled = value.as_deref() == Some(DISCORD_AUTO_SHARE);
            } else {
                guard = Some(value.unwrap_or_default());
            }
        }
        Ok((enabled, guard))
    }

    pub(crate) async fn save_discord_enabled(&self, enabled: bool, guard: Option<&str>) -> anyhow::Result<()> {
        let mut tx = self.pool.0.begin().await?;
        query("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
            .bind(DISCORD_ENABLED).bind(if enabled { DISCORD_AUTO_SHARE } else { "false" }).execute(&mut tx).await?;
        if let Some(guard) = guard {
            query("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
                .bind(DISCORD_GUARD).bind(guard).execute(&mut tx).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn remove_discord_guard(&self, guard: &str) -> anyhow::Result<()> {
        query("DELETE FROM app_settings WHERE key = ? AND coalesce(value, '') = ?")
            .bind(DISCORD_GUARD).bind(guard).execute(&*self.pool.0).await?;
        Ok(())
    }

    pub(crate) async fn discord_game_settings(
        &self,
        id: i32,
    ) -> anyhow::Result<Option<(String, Option<String>, Option<String>, Option<String>)>> {
        Ok(query_as(
            "SELECT e.gamename, s.mode, s.approved_title, c.thumbnail_url FROM collection_elements e
             LEFT JOIN all_game_caches c ON c.id = e.id
             LEFT JOIN discord_presence_game_settings s ON s.collection_element_id = e.id
             WHERE e.id = ? AND NOT EXISTS (
               SELECT 1 FROM collection_element_replacement_operations r
               WHERE r.state = 'pending' AND (r.current_id = e.id OR r.target_id = e.id)
             )",
        ).bind(id).fetch_optional(&*self.pool.0).await?)
    }

    pub(crate) async fn save_discord_game(&self, id: i32, mode: Option<&str>, title: Option<&str>) -> anyhow::Result<()> {
        if let Some(mode) = mode {
            query("INSERT INTO discord_presence_game_settings (collection_element_id, mode, approved_title)
                   VALUES (?, ?, ?) ON CONFLICT(collection_element_id) DO UPDATE
                   SET mode = excluded.mode, approved_title = excluded.approved_title")
                .bind(id).bind(mode).bind(title).execute(&*self.pool.0).await?;
        } else {
            query("DELETE FROM discord_presence_game_settings WHERE collection_element_id = ?")
                .bind(id).execute(&*self.pool.0).await?;
        }
        Ok(())
    }
}

#[async_trait]
impl CollectionRepository for RepositoryImpl<CollectionElement> {
    async fn get_registered_game_ids(&self) -> anyhow::Result<Vec<Id<CollectionElement>>> {
        // A game can still be waiting for its first successful detail lookup.
        let ids = sqlx::query_scalar("SELECT id FROM collection_elements ORDER BY id")
            .fetch_all(&*self.pool.0)
            .await?;
        Ok(ids.into_iter().map(Id::new).collect())
    }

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
    async fn get_collection_element_registration(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<Option<NewCollectionElement>> {
        let pool = self.pool.0.clone();
        let row: Option<(
            i32,
            String,
            Option<String>,
            Option<String>,
            Option<chrono::NaiveDateTime>,
        )> = query_as(
            "SELECT id, gamename, exe_path, lnk_path, install_at
                 FROM collection_elements WHERE id = ?",
        )
        .bind(id.value)
        .fetch_optional(&*pool)
        .await?;
        Ok(row.map(|(id, gamename, exe_path, lnk_path, install_at)| {
            NewCollectionElement::new(
                Id::new(id),
                gamename,
                exe_path,
                lnk_path,
                install_at.map(|value| value.and_utc().with_timezone(&Local)),
            )
        }))
    }
    async fn get_replacement_previous_state(
        &self,
        id: &Id<CollectionElement>,
    ) -> anyhow::Result<Option<ReplacementPreviousState>> {
        let pool = self.pool.0.clone();
        let row: Option<(
            i32,
            String,
            Option<String>,
            Option<String>,
            Option<chrono::NaiveDateTime>,
            Option<i32>,
            Option<i32>,
            chrono::NaiveDateTime,
            i32,
        )> = query_as(
            "SELECT c.id, c.gamename, c.exe_path, c.lnk_path, c.install_at,
                    c.thumbnail_width, c.thumbnail_height, c.updated_at,
                    EXISTS(
                        SELECT 1 FROM collection_element_details d
                        WHERE d.collection_element_id = c.id
                    )
             FROM collection_elements c
             WHERE c.id = ?",
        )
        .bind(id.value)
        .fetch_optional(&*pool)
        .await?;
        Ok(row.map(
            |(
                id,
                gamename,
                exe_path,
                lnk_path,
                install_at,
                thumbnail_width,
                thumbnail_height,
                updated_at,
                detail_existed,
            )| ReplacementPreviousState {
                registration: NewCollectionElement::new(
                    Id::new(id),
                    gamename,
                    exe_path,
                    lnk_path,
                    install_at.map(|value| value.and_utc().with_timezone(&Local)),
                ),
                thumbnail_width,
                thumbnail_height,
                updated_at,
                detail_existed: detail_existed != 0,
            },
        ))
    }
    async fn upsert_collection_element(&self, new: &NewCollectionElement) -> anyhow::Result<()> {
        registration_upsert(new).execute(&*self.pool.0).await?;
        Ok(())
    }

    async fn restore_collection_element_registration(&self, previous: &NewCollectionElement, discord_approval: Option<&str>) -> anyhow::Result<()> {
        let mut tx = self.pool.0.begin().await?;
        registration_upsert(previous).execute(&mut tx).await?;
        if let Some(title) = discord_approval.filter(|title| *title == previous.gamename) {
            query("INSERT INTO discord_presence_game_settings (collection_element_id, mode, approved_title)
                   VALUES (?, 'share', ?) ON CONFLICT (collection_element_id) DO NOTHING")
                .bind(previous.id.value).bind(title).execute(&mut tx).await?;
        }
        tx.commit().await?;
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
        deletion_operation_id: Option<&str>,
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
        if let Some(operation_id) = deletion_operation_id {
            let result = query(
                "UPDATE deletion_operations
                 SET state = 'committed', updated_at = CURRENT_TIMESTAMP
                 WHERE operation_id = ? AND state = 'pending'",
            )
            .bind(operation_id)
            .execute(&mut transaction)
            .await?;
            if result.rows_affected() != 1 {
                anyhow::bail!("Deletion operation is missing or already committed");
            }
        }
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
    async fn update_play_status_batch(&self, ids: &[i32], play_status: i32) -> anyhow::Result<()> {
        if ids.is_empty() {
            return Ok(());
        }
        let mut statement =
            QueryBuilder::<Sqlite>::new("UPDATE collection_elements SET play_status = ");
        statement.push_bind(play_status).push(" WHERE id IN (");
        let mut separated = statement.separated(", ");
        for &id in ids {
            separated.push_bind(id);
        }
        separated.push_unseparated(")");

        // A selection may have changed since the editor was opened. Only
        // acknowledge a batch if every selected registration still exists.
        let mut transaction = self.pool.0.begin().await?;
        let result = statement.build().execute(&mut transaction).await?;
        anyhow::ensure!(
            result.rows_affected() == ids.len() as u64,
            "更新対象のゲームが見つかりません"
        );
        transaction.commit().await?;
        Ok(())
    }

    async fn apply_play_time_update(
        &self,
        id: &Id<CollectionElement>,
        update: PlayTimeUpdate,
    ) -> anyhow::Result<i32> {
        let pool = self.pool.0.clone();
        let mut transaction = pool.begin().await?;

        if let Some(operation_id) = &update.operation_id {
            let result =
                query("INSERT OR IGNORE INTO applied_play_time_updates (operation_id) VALUES (?)")
                    .bind(operation_id)
                    .execute(&mut transaction)
                    .await?;
            if result.rows_affected() == 0 {
                transaction.commit().await?;
                if !update.retain_operation_marker {
                    query("DELETE FROM applied_play_time_updates WHERE operation_id = ?")
                        .bind(operation_id)
                        .execute(&*pool)
                        .await?;
                }
                return Ok(0);
            }
        }

        let current_total: Option<(i64,)> =
            query_as("SELECT total_play_time_seconds FROM collection_elements WHERE id = ?")
                .bind(id.value)
                .fetch_optional(&mut transaction)
                .await?;
        let current_total = current_total
            .ok_or_else(|| anyhow::anyhow!("Collection element {} was not found", id.value))?
            .0;
        if !(0..=i32::MAX as i64).contains(&current_total) {
            anyhow::bail!("Stored play time is outside the supported range");
        }

        let requested_delta = i64::from(update.total_delta_seconds);
        let actual_delta = if requested_delta < 0 {
            requested_delta.max(-current_total)
        } else {
            let next_total = current_total
                .checked_add(requested_delta)
                .ok_or_else(|| anyhow::anyhow!("Play time overflow"))?;
            if next_total > i32::MAX as i64 {
                anyhow::bail!("Play time would exceed the supported range");
            }
            requested_delta
        };
        let actual_delta = i32::try_from(actual_delta)?;

        // 日別増分が空の更新は、外部プレイ時間を含む累計だけの補正として扱う。
        if actual_delta > 0 && !update.daily_increments.is_empty() {
            let daily_total: i64 = update
                .daily_increments
                .iter()
                .map(|(_, seconds)| i64::from(*seconds))
                .sum();
            if update
                .daily_increments
                .iter()
                .any(|(_, seconds)| *seconds <= 0)
                || daily_total != i64::from(actual_delta)
            {
                anyhow::bail!("Daily play time increments do not match the total delta");
            }
        } else if !update.daily_increments.is_empty() {
            anyhow::bail!("Non-positive play time updates cannot contain daily increments");
        }

        if actual_delta != 0 {
            let result = query(
                "UPDATE collection_elements
                 SET total_play_time_seconds = ?
                 WHERE id = ? AND total_play_time_seconds = ?",
            )
            .bind(current_total + i64::from(actual_delta))
            .bind(id.value)
            .bind(current_total)
            .execute(&mut transaction)
            .await?;
            if result.rows_affected() != 1 {
                anyhow::bail!("Play time changed concurrently; retry the update");
            }
        }

        if let Some(first_play_at) = update.first_play_at_if_null {
            query(
                "UPDATE collection_elements
                 SET first_play_at = ?
                 WHERE id = ? AND (first_play_at IS NULL OR (? AND first_play_at > ?))",
            )
            .bind(first_play_at.naive_utc())
            .bind(id.value)
            .bind(update.retain_operation_marker)
            .bind(first_play_at.naive_utc())
            .execute(&mut transaction)
            .await?;
        }

        if let Some(last_play_at) = update.last_play_at {
            query("UPDATE collection_elements SET last_play_at = ? WHERE id = ?
                AND (last_play_at IS NULL OR NOT ? OR last_play_at < ?)")
                .bind(last_play_at.naive_utc())
                .bind(id.value)
                .bind(update.retain_operation_marker)
                .bind(last_play_at.naive_utc())
                .execute(&mut transaction)
                .await?;
        }

        if actual_delta > 0 {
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
        }

        transaction.commit().await?;
        if let Some(operation_id) = &update.operation_id {
            if !update.retain_operation_marker {
                if let Err(error) =
                    query("DELETE FROM applied_play_time_updates WHERE operation_id = ?")
                        .bind(operation_id)
                        .execute(&*pool)
                        .await
                {
                    eprintln!(
                        "Failed to clean applied play time operation {}: {}",
                        operation_id, error
                    );
                }
            }
        }
        Ok(actual_delta)
    }

    async fn remove_applied_play_time_operation(&self, operation_id: &str) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query("DELETE FROM applied_play_time_updates WHERE operation_id = ?")
            .bind(operation_id)
            .execute(&*pool)
            .await?;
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

    async fn get_all_daily_play_times(&self) -> anyhow::Result<Vec<DailyPlayTime>> {
        let pool = self.pool.0.clone();
        let rows = query(
            "SELECT d.collection_element_id, d.play_date, d.play_time_seconds
             FROM collection_element_daily_play_times AS d
             INNER JOIN collection_elements AS c
                ON c.id = d.collection_element_id
             WHERE d.play_time_seconds > 0
             ORDER BY d.collection_element_id ASC, d.play_date ASC",
        )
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

    async fn create_deletion_operation(
        &self,
        operation_id: &str,
        entries_json: &str,
    ) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query(
            "INSERT INTO deletion_operations (operation_id, entries_json, state)
             VALUES (?, ?, 'pending')",
        )
        .bind(operation_id)
        .bind(entries_json)
        .execute(&*pool)
        .await?;
        Ok(())
    }

    async fn get_deletion_operations(&self) -> anyhow::Result<Vec<DeletionOperation>> {
        let pool = self.pool.0.clone();
        let rows = query(
            "SELECT operation_id, entries_json, state
             FROM deletion_operations
             ORDER BY
                CASE state WHEN 'pending' THEN 0 ELSE 1 END,
                created_at,
                operation_id
             LIMIT 64",
        )
        .fetch_all(&*pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|row| DeletionOperation {
                operation_id: row.get("operation_id"),
                entries_json: row.get("entries_json"),
                state: row.get("state"),
            })
            .collect())
    }

    async fn has_pending_deletion_operations(&self) -> anyhow::Result<bool> {
        let pool = self.pool.0.clone();
        let pending: (bool,) = query_as(
            "SELECT EXISTS(
                SELECT 1 FROM deletion_operations WHERE state = 'pending'
             )",
        )
        .fetch_one(&*pool)
        .await?;
        Ok(pending.0)
    }

    async fn quarantine_deletion_operation(
        &self,
        operation: &DeletionOperation,
        reason: &str,
    ) -> anyhow::Result<bool> {
        let pool = self.pool.0.clone();
        let mut transaction = pool.begin().await?;
        query(
            "INSERT INTO persistence_recovery_quarantine
                (journal_kind, operation_id, state, payload, reason)
             VALUES ('deletion', ?, ?, ?, ?)",
        )
        .bind(&operation.operation_id)
        .bind(&operation.state)
        .bind(serde_json::to_string(operation)?)
        .bind(reason)
        .execute(&mut transaction)
        .await?;
        let deleted = query(
            "DELETE FROM deletion_operations
             WHERE operation_id = ? AND state = ?",
        )
        .bind(&operation.operation_id)
        .bind(&operation.state)
        .execute(&mut transaction)
        .await?;
        if deleted.rows_affected() != 1 {
            return Ok(false);
        }
        transaction.commit().await?;
        Ok(true)
    }

    async fn remove_deletion_operation(&self, operation_id: &str) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query("DELETE FROM deletion_operations WHERE operation_id = ?")
            .bind(operation_id)
            .execute(&*pool)
            .await?;
        Ok(())
    }

    async fn create_replacement_operation(
        &self,
        operation: &ReplacementOperation,
    ) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query(
            "INSERT INTO collection_element_replacement_operations
                (operation_id, current_id, target_id, previous_registration_json,
                 backup_entries_json, state)
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(&operation.operation_id)
        .bind(operation.current_id)
        .bind(operation.target_id)
        .bind(&operation.previous_registration_json)
        .bind(&operation.backup_entries_json)
        .bind(&operation.state)
        .execute(&*pool)
        .await?;
        Ok(())
    }

    async fn get_replacement_operation(
        &self,
        operation_id: &str,
    ) -> anyhow::Result<Option<ReplacementOperation>> {
        let pool = self.pool.0.clone();
        let row = query(
            "SELECT operation_id, current_id, target_id, previous_registration_json,
                    backup_entries_json, state
             FROM collection_element_replacement_operations
             WHERE operation_id = ?",
        )
        .bind(operation_id)
        .fetch_optional(&*pool)
        .await?;
        Ok(row.map(|row| ReplacementOperation {
            operation_id: row.get("operation_id"),
            current_id: row.get("current_id"),
            target_id: row.get("target_id"),
            previous_registration_json: row.get("previous_registration_json"),
            backup_entries_json: row.get("backup_entries_json"),
            state: row.get("state"),
        }))
    }

    async fn get_replacement_operations(&self) -> anyhow::Result<Vec<ReplacementOperation>> {
        let pool = self.pool.0.clone();
        let rows = query(
            "SELECT operation_id, current_id, target_id, previous_registration_json,
                    backup_entries_json, state
             FROM collection_element_replacement_operations
             ORDER BY
                CASE state WHEN 'pending' THEN 0 ELSE 1 END,
                created_at,
                operation_id
             LIMIT 64",
        )
        .fetch_all(&*pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|row| ReplacementOperation {
                operation_id: row.get("operation_id"),
                current_id: row.get("current_id"),
                target_id: row.get("target_id"),
                previous_registration_json: row.get("previous_registration_json"),
                backup_entries_json: row.get("backup_entries_json"),
                state: row.get("state"),
            })
            .collect())
    }

    async fn has_pending_replacement_operations(&self) -> anyhow::Result<bool> {
        let pool = self.pool.0.clone();
        let pending: (bool,) = query_as(
            "SELECT EXISTS(
                SELECT 1
                FROM collection_element_replacement_operations
                WHERE state = 'pending'
             )",
        )
        .fetch_one(&*pool)
        .await?;
        Ok(pending.0)
    }

    async fn quarantine_replacement_operation(
        &self,
        operation: &ReplacementOperation,
        reason: &str,
    ) -> anyhow::Result<bool> {
        let pool = self.pool.0.clone();
        let mut transaction = pool.begin().await?;
        query(
            "INSERT INTO persistence_recovery_quarantine
                (journal_kind, operation_id, state, payload, reason)
             VALUES ('replacement', ?, ?, ?, ?)",
        )
        .bind(&operation.operation_id)
        .bind(&operation.state)
        .bind(serde_json::to_string(operation)?)
        .bind(reason)
        .execute(&mut transaction)
        .await?;
        let deleted = query(
            "DELETE FROM collection_element_replacement_operations
             WHERE operation_id = ? AND state = ?",
        )
        .bind(&operation.operation_id)
        .bind(&operation.state)
        .execute(&mut transaction)
        .await?;
        if deleted.rows_affected() != 1 {
            return Ok(false);
        }
        transaction.commit().await?;
        Ok(true)
    }

    async fn get_replacement_operation_status(
        &self,
        operation_id: &str,
    ) -> anyhow::Result<ReplacementOperationStatus> {
        let pool = self.pool.0.clone();
        let active: Option<(String,)> = query_as(
            "SELECT state
             FROM collection_element_replacement_operations
             WHERE operation_id = ?",
        )
        .bind(operation_id)
        .fetch_optional(&*pool)
        .await?;
        if let Some((state,)) = active {
            return match state.as_str() {
                "pending" => Ok(ReplacementOperationStatus::Pending),
                "committed" => Ok(ReplacementOperationStatus::Committed),
                _ => anyhow::bail!("Unknown replacement operation state {state}"),
            };
        }
        let outcome: Option<(String,)> = query_as(
            "SELECT status
             FROM collection_element_replacement_outcomes
             WHERE operation_id = ?",
        )
        .bind(operation_id)
        .fetch_optional(&*pool)
        .await?;
        match outcome.map(|(status,)| status).as_deref() {
            Some("committed") => Ok(ReplacementOperationStatus::Committed),
            Some("rolled_back") => Ok(ReplacementOperationStatus::RolledBack),
            Some(status) => anyhow::bail!("Unknown replacement operation outcome {status}"),
            None => Ok(ReplacementOperationStatus::NotFound),
        }
    }

    async fn rollback_replacement_operation(
        &self,
        operation_id: &str,
        target_id: &Id<CollectionElement>,
        previous: Option<&ReplacementPreviousState>,
    ) -> anyhow::Result<bool> {
        let pool = self.pool.0.clone();
        let mut transaction = pool.begin().await?;
        let operation: Option<(i32, String)> = query_as(
            "SELECT target_id, state
             FROM collection_element_replacement_operations
             WHERE operation_id = ?",
        )
        .bind(operation_id)
        .fetch_optional(&mut transaction)
        .await?;
        let Some((stored_target_id, state)) = operation else {
            return Ok(false);
        };
        if stored_target_id != target_id.value {
            anyhow::bail!("Replacement operation target does not match");
        }
        if state == "committed" {
            transaction.commit().await?;
            return Ok(false);
        }
        if state != "pending" {
            anyhow::bail!("Unknown replacement operation state {state}");
        }

        if let Some(previous) = previous {
            let registration = &previous.registration;
            query(
                "INSERT INTO collection_element_updated_at_restore_guards
                    (collection_element_id)
                 VALUES (?)
                 ON CONFLICT(collection_element_id) DO NOTHING",
            )
            .bind(target_id.value)
            .execute(&mut transaction)
            .await?;
            query(
                "INSERT INTO collection_elements
                    (id, gamename, exe_path, lnk_path, install_at,
                     thumbnail_width, thumbnail_height, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                    gamename = excluded.gamename,
                    exe_path = excluded.exe_path,
                    lnk_path = excluded.lnk_path,
                    install_at = excluded.install_at,
                    thumbnail_width = excluded.thumbnail_width,
                    thumbnail_height = excluded.thumbnail_height,
                    updated_at = excluded.updated_at",
            )
            .bind(registration.id.value)
            .bind(&registration.gamename)
            .bind(&registration.exe_path)
            .bind(&registration.lnk_path)
            .bind(registration.install_at.map(|value| value.naive_utc()))
            .bind(previous.thumbnail_width)
            .bind(previous.thumbnail_height)
            .bind(previous.updated_at)
            .execute(&mut transaction)
            .await?;
            if !previous.detail_existed {
                query("DELETE FROM collection_element_details WHERE collection_element_id = ?")
                    .bind(target_id.value)
                    .execute(&mut transaction)
                    .await?;
            }
            query(
                "DELETE FROM collection_element_updated_at_restore_guards
                 WHERE collection_element_id = ?",
            )
            .bind(target_id.value)
            .execute(&mut transaction)
            .await?;
        } else {
            query("DELETE FROM screenshots WHERE game_id = ?")
                .bind(target_id.value)
                .execute(&mut transaction)
                .await?;
            query("DELETE FROM collection_elements WHERE id = ?")
                .bind(target_id.value)
                .execute(&mut transaction)
                .await?;
        }
        let result = query(
            "DELETE FROM collection_element_replacement_operations
             WHERE operation_id = ? AND state = 'pending'",
        )
        .bind(operation_id)
        .execute(&mut transaction)
        .await?;
        if result.rows_affected() != 1 {
            anyhow::bail!("Replacement rollback operation is missing or no longer pending");
        }
        query(
            "INSERT INTO collection_element_replacement_outcomes
                (operation_id, status)
             VALUES (?, 'rolled_back')
             ON CONFLICT(operation_id) DO UPDATE SET
                status = excluded.status,
                completed_at = CURRENT_TIMESTAMP",
        )
        .bind(operation_id)
        .execute(&mut transaction)
        .await?;
        transaction.commit().await?;
        Ok(true)
    }

    async fn finalize_replacement_operation(
        &self,
        operation_id: &str,
        current_id: &Id<CollectionElement>,
        target_id: &Id<CollectionElement>,
        deletion_operation_id: Option<&str>,
    ) -> anyhow::Result<bool> {
        let pool = self.pool.0.clone();
        let mut transaction = pool.begin().await?;
        let operation: Option<(i32, i32, String)> = query_as(
            "SELECT current_id, target_id, state
             FROM collection_element_replacement_operations
             WHERE operation_id = ?",
        )
        .bind(operation_id)
        .fetch_optional(&mut transaction)
        .await?;
        let Some((stored_current_id, stored_target_id, state)) = operation else {
            return Ok(false);
        };
        if stored_current_id != current_id.value || stored_target_id != target_id.value {
            anyhow::bail!("Replacement operation ids do not match");
        }
        if state == "committed" {
            transaction.commit().await?;
            return Ok(false);
        }
        if state != "pending" {
            anyhow::bail!("Unknown replacement operation state {state}");
        }

        if let Some(deletion_operation_id) = deletion_operation_id {
            let result = query(
                "UPDATE deletion_operations
                 SET state = 'committed', updated_at = CURRENT_TIMESTAMP
                 WHERE operation_id = ? AND state = 'pending'",
            )
            .bind(deletion_operation_id)
            .execute(&mut transaction)
            .await?;
            if result.rows_affected() != 1 {
                anyhow::bail!("Replacement deletion operation is missing or already committed");
            }
        }
        let result = query(
            "UPDATE collection_element_replacement_operations
             SET state = 'committed', updated_at = CURRENT_TIMESTAMP
             WHERE operation_id = ? AND state = 'pending'",
        )
        .bind(operation_id)
        .execute(&mut transaction)
        .await?;
        if result.rows_affected() != 1 {
            anyhow::bail!("Replacement operation is missing or already committed");
        }
        if current_id.value != target_id.value {
            query("DELETE FROM screenshots WHERE game_id = ?")
                .bind(current_id.value)
                .execute(&mut transaction)
                .await?;
            let result = query("DELETE FROM collection_elements WHERE id = ?")
                .bind(current_id.value)
                .execute(&mut transaction)
                .await?;
            if result.rows_affected() != 1 {
                anyhow::bail!("Replacement source collection element is missing");
            }
        }
        query(
            "INSERT INTO collection_element_replacement_outcomes
                (operation_id, status)
             VALUES (?, 'committed')
             ON CONFLICT(operation_id) DO UPDATE SET
                status = excluded.status,
                completed_at = CURRENT_TIMESTAMP",
        )
        .bind(operation_id)
        .execute(&mut transaction)
        .await?;
        transaction.commit().await?;
        Ok(true)
    }

    async fn remove_replacement_operation(&self, operation_id: &str) -> anyhow::Result<()> {
        let pool = self.pool.0.clone();
        query("DELETE FROM collection_element_replacement_operations WHERE operation_id = ?")
            .bind(operation_id)
            .execute(&*pool)
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod persistence_tests {
    use super::*;
    use crate::infrastructure::repositoryimpl::driver::Db;
    use chrono::{NaiveDate, TimeZone};
    use sqlx::sqlite::SqlitePoolOptions;

    #[tokio::test]
    async fn play_status_batch_changes_only_the_selection_and_rolls_back_missing_ids() {
        let repository = setup_repository().await;
        let pool = &*repository.pool.0;
        query("ALTER TABLE collection_elements ADD COLUMN play_status INTEGER NOT NULL DEFAULT 0")
            .execute(pool)
            .await
            .unwrap();
        query("INSERT INTO collection_elements (id) VALUES (1), (2), (3)")
            .execute(pool)
            .await
            .unwrap();
        repository
            .update_play_status_batch(&[3, 1], 2)
            .await
            .unwrap();
        assert!(repository
            .update_play_status_batch(&[2, 4], 1)
            .await
            .is_err());
        assert!(repository
            .update_play_status_batch(&[3, 3], 1)
            .await
            .is_err());
        let states: Vec<i32> =
            sqlx::query_scalar("SELECT play_status FROM collection_elements ORDER BY id")
                .fetch_all(pool)
                .await
                .unwrap();
        assert_eq!(states, vec![2, 0, 2]);
    }

    async fn setup_repository() -> RepositoryImpl<CollectionElement> {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        query(
            "CREATE TABLE collection_elements (
                id INTEGER PRIMARY KEY,
                gamename TEXT NOT NULL DEFAULT '',
                exe_path TEXT,
                lnk_path TEXT,
                install_at DATETIME,
                total_play_time_seconds INTEGER NOT NULL DEFAULT 0,
                first_play_at DATETIME,
                last_play_at DATETIME,
                thumbnail_width INTEGER,
                thumbnail_height INTEGER,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query(
            "CREATE TABLE collection_element_details (
                collection_element_id INTEGER PRIMARY KEY,
                gamename_ruby TEXT NOT NULL DEFAULT '',
                sellday TEXT NOT NULL DEFAULT '',
                is_nukige INTEGER NOT NULL DEFAULT 0,
                brandname TEXT NOT NULL DEFAULT '',
                brandname_ruby TEXT NOT NULL DEFAULT ''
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
            "CREATE TABLE collection_element_replacement_operations (
                operation_id TEXT PRIMARY KEY,
                current_id INTEGER NOT NULL,
                target_id INTEGER NOT NULL,
                previous_registration_json TEXT,
                backup_entries_json TEXT NOT NULL,
                state TEXT NOT NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query(
            "CREATE TABLE collection_element_replacement_outcomes (
                operation_id TEXT PRIMARY KEY,
                status TEXT NOT NULL,
                completed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query(
            "CREATE TABLE persistence_recovery_quarantine (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                journal_kind TEXT NOT NULL,
                operation_id TEXT NOT NULL,
                state TEXT NOT NULL,
                payload TEXT NOT NULL,
                reason TEXT NOT NULL,
                quarantined_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query(
            "CREATE TABLE collection_element_updated_at_restore_guards (
                collection_element_id INTEGER PRIMARY KEY
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query(
            "CREATE TRIGGER update_collection_elements_updated_at
             AFTER UPDATE ON collection_elements
             FOR EACH ROW
             WHEN NOT EXISTS (
                 SELECT 1
                 FROM collection_element_updated_at_restore_guards
                 WHERE collection_element_id = OLD.id
             )
             BEGIN
                 UPDATE collection_elements
                 SET updated_at = CURRENT_TIMESTAMP
                 WHERE id = OLD.id;
             END",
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
        query(
            "CREATE TABLE applied_play_time_updates (
                operation_id TEXT PRIMARY KEY,
                applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query(
            "CREATE TABLE deletion_operations (
                operation_id TEXT PRIMARY KEY,
                entries_json TEXT NOT NULL,
                state TEXT NOT NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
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
            operation_id: None,
            retain_operation_marker: false,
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
    async fn total_only_adjustments_do_not_change_daily_play_times() {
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

        let positive_applied = repository
            .apply_play_time_update(
                &Id::new(1),
                PlayTimeUpdate {
                    operation_id: None,
                    retain_operation_marker: false,
                    total_delta_seconds: 50,
                    first_play_at_if_null: None,
                    last_play_at: None,
                    daily_increments: Vec::new(),
                },
            )
            .await
            .unwrap();
        assert_eq!(positive_applied, 50);

        let negative_applied = repository
            .apply_play_time_update(
                &Id::new(1),
                PlayTimeUpdate {
                    operation_id: None,
                    retain_operation_marker: false,
                    total_delta_seconds: -80,
                    first_play_at_if_null: None,
                    last_play_at: None,
                    daily_increments: Vec::new(),
                },
            )
            .await
            .unwrap();
        assert_eq!(negative_applied, -80);

        let element: (i32, String, String) = sqlx::query_as(
            "SELECT total_play_time_seconds, first_play_at, last_play_at
             FROM collection_elements WHERE id = 1",
        )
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
        assert_eq!(element.0, 70);
        assert_eq!(element.1, "2026-01-01 10:00:00");
        assert_eq!(element.2, "2026-01-02 10:00:00");
        assert_eq!(
            daily,
            vec![
                ("2026-01-01".to_string(), 30),
                ("2026-01-02".to_string(), 70)
            ]
        );
    }

    #[tokio::test]
    async fn concurrent_negative_adjustments_are_clamped_inside_the_transaction() {
        let repository = setup_repository().await;
        query("INSERT INTO collection_elements (id, total_play_time_seconds) VALUES (1, 100)")
            .execute(&*repository.pool.0)
            .await
            .unwrap();
        query(
            "INSERT INTO collection_element_daily_play_times
                (collection_element_id, play_date, play_time_seconds)
             VALUES (1, '2026-01-01', 100)",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();

        let first_repository = repository.clone();
        let second_repository = repository.clone();
        let first_id = Id::new(1);
        let second_id = Id::new(1);
        let update = || PlayTimeUpdate {
            operation_id: None,
            retain_operation_marker: false,
            total_delta_seconds: -100,
            first_play_at_if_null: None,
            last_play_at: None,
            daily_increments: Vec::new(),
        };
        let (first, second) = tokio::join!(
            first_repository.apply_play_time_update(&first_id, update()),
            second_repository.apply_play_time_update(&second_id, update())
        );
        let mut applied = vec![first.unwrap(), second.unwrap()];
        applied.sort();

        let total: (i32,) =
            query_as("SELECT total_play_time_seconds FROM collection_elements WHERE id = 1")
                .fetch_one(&*repository.pool.0)
                .await
                .unwrap();
        let daily: (i32,) = query_as(
            "SELECT play_time_seconds FROM collection_element_daily_play_times
             WHERE collection_element_id = 1 AND play_date = '2026-01-01'",
        )
        .fetch_one(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(applied, vec![-100, 0]);
        assert_eq!(total.0, 0);
        assert_eq!(daily.0, 100);
    }

    #[tokio::test]
    async fn positive_adjustment_rejects_overflow_without_partial_updates() {
        let repository = setup_repository().await;
        query(
            "INSERT INTO collection_elements (id, total_play_time_seconds)
             VALUES (1, ?)",
        )
        .bind(i32::MAX - 5)
        .execute(&*repository.pool.0)
        .await
        .unwrap();

        let result = repository
            .apply_play_time_update(
                &Id::new(1),
                PlayTimeUpdate {
                    operation_id: None,
                    retain_operation_marker: false,
                    total_delta_seconds: 10,
                    first_play_at_if_null: None,
                    last_play_at: None,
                    daily_increments: vec![(NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(), 10)],
                },
            )
            .await;

        assert!(result.is_err());
        let total: (i32,) =
            query_as("SELECT total_play_time_seconds FROM collection_elements WHERE id = 1")
                .fetch_one(&*repository.pool.0)
                .await
                .unwrap();
        let daily_count: (i32,) =
            query_as("SELECT COUNT(*) FROM collection_element_daily_play_times")
                .fetch_one(&*repository.pool.0)
                .await
                .unwrap();
        assert_eq!(total.0, i32::MAX - 5);
        assert_eq!(daily_count.0, 0);
    }

    #[tokio::test]
    async fn journal_operation_id_makes_recovery_idempotent() {
        let repository = setup_repository().await;
        query("INSERT INTO collection_elements (id, total_play_time_seconds) VALUES (1, 0)")
            .execute(&*repository.pool.0)
            .await
            .unwrap();
        let update = PlayTimeUpdate {
            operation_id: Some("operation-1".to_string()),
            retain_operation_marker: true,
            total_delta_seconds: 10,
            first_play_at_if_null: None,
            last_play_at: None,
            daily_increments: vec![(NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(), 10)],
        };

        assert_eq!(
            repository
                .apply_play_time_update(&Id::new(1), update.clone())
                .await
                .unwrap(),
            10
        );
        assert_eq!(
            repository
                .apply_play_time_update(&Id::new(1), update)
                .await
                .unwrap(),
            0
        );

        let total: (i32,) =
            query_as("SELECT total_play_time_seconds FROM collection_elements WHERE id = 1")
                .fetch_one(&*repository.pool.0)
                .await
                .unwrap();
        assert_eq!(total.0, 10);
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

        repository
            .create_deletion_operation("delete-1", "[]")
            .await
            .unwrap();
        let result = repository
            .delete_collection_element(&Id::new(1), Some("delete-1"))
            .await;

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
        let operation_state: (String,) =
            query_as("SELECT state FROM deletion_operations WHERE operation_id = 'delete-1'")
                .fetch_one(&*repository.pool.0)
                .await
                .unwrap();
        assert_eq!(operation_state.0, "pending");

        query("DROP TRIGGER reject_collection_delete")
            .execute(&*repository.pool.0)
            .await
            .unwrap();
        repository
            .delete_collection_element(&Id::new(1), Some("delete-1"))
            .await
            .unwrap();
        let operation_state: (String,) =
            query_as("SELECT state FROM deletion_operations WHERE operation_id = 'delete-1'")
                .fetch_one(&*repository.pool.0)
                .await
                .unwrap();
        assert_eq!(operation_state.0, "committed");
        let remaining: (i32, i32) = query_as(
            "SELECT
                (SELECT COUNT(*) FROM collection_elements WHERE id = 1),
                (SELECT COUNT(*) FROM screenshots WHERE game_id = 1)",
        )
        .fetch_one(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(remaining, (0, 0));
    }

    #[tokio::test]
    async fn replacement_rollback_restores_existing_target_metadata_and_registration() {
        let repository = setup_repository().await;
        query(
            "INSERT INTO collection_elements
                (id, gamename, exe_path, thumbnail_width, thumbnail_height, updated_at)
             VALUES (2, 'old target', 'old.exe', 640, 360, '2024-01-02 03:04:05')",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();
        let previous = repository
            .get_replacement_previous_state(&Id::new(2))
            .await
            .unwrap()
            .unwrap();
        repository
            .create_replacement_operation(&ReplacementOperation {
                operation_id: "replace-rollback".to_string(),
                current_id: 1,
                target_id: 2,
                previous_registration_json: Some(serde_json::to_string(&previous).unwrap()),
                backup_entries_json: "[]".to_string(),
                state: "pending".to_string(),
            })
            .await
            .unwrap();
        query(
            "UPDATE collection_elements
             SET gamename = 'new target', exe_path = 'new.exe',
                 thumbnail_width = 1920, thumbnail_height = 1080,
                 updated_at = '2025-06-07 08:09:10'
             WHERE id = 2",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();
        query(
            "INSERT INTO collection_element_details (collection_element_id)
             VALUES (2)",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();

        assert!(repository
            .rollback_replacement_operation("replace-rollback", &Id::new(2), Some(&previous),)
            .await
            .unwrap());

        let restored: (
            String,
            Option<String>,
            Option<i32>,
            Option<i32>,
            chrono::NaiveDateTime,
        ) = query_as(
            "SELECT gamename, exe_path, thumbnail_width, thumbnail_height, updated_at
             FROM collection_elements WHERE id = 2",
        )
        .fetch_one(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(
            restored,
            (
                "old target".to_string(),
                Some("old.exe".to_string()),
                Some(640),
                Some(360),
                previous.updated_at,
            )
        );
        let details: (i32,) = query_as(
            "SELECT COUNT(*) FROM collection_element_details
             WHERE collection_element_id = 2",
        )
        .fetch_one(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(details.0, 0);
        let guards: (i32,) =
            query_as("SELECT COUNT(*) FROM collection_element_updated_at_restore_guards")
                .fetch_one(&*repository.pool.0)
                .await
                .unwrap();
        assert_eq!(guards.0, 0);
    }

    #[tokio::test]
    async fn replacement_rollback_guard_and_restore_roll_back_together_on_late_failure() {
        let repository = setup_repository().await;
        query(
            "INSERT INTO collection_elements (id, gamename, updated_at)
             VALUES (2, 'old target', '2024-01-02 03:04:05')",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();
        let previous = repository
            .get_replacement_previous_state(&Id::new(2))
            .await
            .unwrap()
            .unwrap();
        repository
            .create_replacement_operation(&ReplacementOperation {
                operation_id: "replace-rollback-failure".to_string(),
                current_id: 1,
                target_id: 2,
                previous_registration_json: Some(serde_json::to_string(&previous).unwrap()),
                backup_entries_json: "[]".to_string(),
                state: "pending".to_string(),
            })
            .await
            .unwrap();
        query("UPDATE collection_elements SET gamename = 'new target' WHERE id = 2")
            .execute(&*repository.pool.0)
            .await
            .unwrap();
        query(
            "CREATE TRIGGER reject_replacement_rollback_completion
             BEFORE DELETE ON collection_element_replacement_operations
             WHEN OLD.operation_id = 'replace-rollback-failure'
             BEGIN
                 SELECT RAISE(ABORT, 'forced rollback completion failure');
             END",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();

        let result = repository
            .rollback_replacement_operation(
                "replace-rollback-failure",
                &Id::new(2),
                Some(&previous),
            )
            .await;
        assert!(result.is_err());

        let state: (String, i32, String) = query_as(
            "SELECT
                (SELECT gamename FROM collection_elements WHERE id = 2),
                (SELECT COUNT(*) FROM collection_element_updated_at_restore_guards),
                (SELECT state FROM collection_element_replacement_operations
                 WHERE operation_id = 'replace-rollback-failure')",
        )
        .fetch_one(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(state, ("new target".to_string(), 0, "pending".to_string()));
    }

    #[tokio::test]
    async fn replacement_finalize_rolls_back_old_delete_and_both_journal_states() {
        let repository = setup_repository().await;
        query("INSERT INTO collection_elements (id, gamename) VALUES (1, 'old'), (2, 'new')")
            .execute(&*repository.pool.0)
            .await
            .unwrap();
        repository
            .create_deletion_operation("delete-old", "[]")
            .await
            .unwrap();
        repository
            .create_replacement_operation(&ReplacementOperation {
                operation_id: "replace-finalize".to_string(),
                current_id: 1,
                target_id: 2,
                previous_registration_json: None,
                backup_entries_json: "[]".to_string(),
                state: "pending".to_string(),
            })
            .await
            .unwrap();
        query(
            "CREATE TRIGGER reject_replacement_commit
             BEFORE UPDATE OF state ON collection_element_replacement_operations
             WHEN NEW.state = 'committed'
             BEGIN
                 SELECT RAISE(ABORT, 'forced replacement commit failure');
             END",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();

        let result = repository
            .finalize_replacement_operation(
                "replace-finalize",
                &Id::new(1),
                &Id::new(2),
                Some("delete-old"),
            )
            .await;
        assert!(result.is_err());
        let state: (i32, String, String) = query_as(
            "SELECT
                (SELECT COUNT(*) FROM collection_elements WHERE id = 1),
                (SELECT state FROM deletion_operations WHERE operation_id = 'delete-old'),
                (SELECT state FROM collection_element_replacement_operations
                 WHERE operation_id = 'replace-finalize')",
        )
        .fetch_one(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(state, (1, "pending".to_string(), "pending".to_string()));
    }

    #[tokio::test]
    async fn replacement_finalize_requires_the_old_row_to_exist() {
        let repository = setup_repository().await;
        query("INSERT INTO collection_elements (id, gamename) VALUES (2, 'new')")
            .execute(&*repository.pool.0)
            .await
            .unwrap();
        repository
            .create_replacement_operation(&ReplacementOperation {
                operation_id: "replace-missing-old".to_string(),
                current_id: 1,
                target_id: 2,
                previous_registration_json: None,
                backup_entries_json: "[]".to_string(),
                state: "pending".to_string(),
            })
            .await
            .unwrap();

        let result = repository
            .finalize_replacement_operation("replace-missing-old", &Id::new(1), &Id::new(2), None)
            .await;

        assert!(result.is_err());
        let state: (i32, String) = query_as(
            "SELECT
                (SELECT COUNT(*) FROM collection_elements WHERE id = 2),
                (SELECT state FROM collection_element_replacement_operations
                 WHERE operation_id = 'replace-missing-old')",
        )
        .fetch_one(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(state, (1, "pending".to_string()));
    }

    #[tokio::test]
    async fn pending_recovery_is_not_starved_by_sixty_four_committed_cleanups() {
        let repository = setup_repository().await;
        for index in 0..64 {
            query(
                "INSERT INTO deletion_operations
                    (operation_id, entries_json, state, created_at)
                 VALUES (?, '[]', 'committed', '2000-01-01 00:00:00')",
            )
            .bind(format!("committed-deletion-{index:02}"))
            .execute(&*repository.pool.0)
            .await
            .unwrap();
            query(
                "INSERT INTO collection_element_replacement_operations
                    (operation_id, current_id, target_id, backup_entries_json, state, created_at)
                 VALUES (?, 1, 2, '[]', 'committed', '2000-01-01 00:00:00')",
            )
            .bind(format!("committed-replacement-{index:02}"))
            .execute(&*repository.pool.0)
            .await
            .unwrap();
        }
        query(
            "INSERT INTO deletion_operations
                (operation_id, entries_json, state, created_at)
             VALUES ('pending-deletion', '[]', 'pending', '2001-01-01 00:00:00')",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();
        query(
            "INSERT INTO collection_element_replacement_operations
                (operation_id, current_id, target_id, backup_entries_json, state, created_at)
             VALUES ('pending-replacement', 1, 2, '[]', 'pending',
                     '2001-01-01 00:00:00')",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();

        let deletions = repository.get_deletion_operations().await.unwrap();
        let replacements = repository.get_replacement_operations().await.unwrap();

        assert_eq!(deletions.len(), 64);
        assert_eq!(deletions[0].operation_id, "pending-deletion");
        assert_eq!(replacements.len(), 64);
        assert_eq!(replacements[0].operation_id, "pending-replacement");
        assert!(repository.has_pending_deletion_operations().await.unwrap());
        assert!(repository
            .has_pending_replacement_operations()
            .await
            .unwrap());
    }

    #[tokio::test]
    async fn malformed_deletion_journal_is_atomically_quarantined_with_its_payload() {
        let repository = setup_repository().await;
        let operation = DeletionOperation {
            operation_id: "corrupt-deletion".to_string(),
            entries_json: "{not-json".to_string(),
            state: "pending".to_string(),
        };
        repository
            .create_deletion_operation(&operation.operation_id, &operation.entries_json)
            .await
            .unwrap();

        assert!(repository
            .quarantine_deletion_operation(&operation, "corrupt entries JSON")
            .await
            .unwrap());
        assert!(!repository.has_pending_deletion_operations().await.unwrap());
        let quarantined: (String, String, String) = query_as(
            "SELECT journal_kind, payload, reason
             FROM persistence_recovery_quarantine
             WHERE operation_id = 'corrupt-deletion'",
        )
        .fetch_one(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(quarantined.0, "deletion");
        assert!(quarantined.1.contains("{not-json"));
        assert_eq!(quarantined.2, "corrupt entries JSON");
    }

    #[tokio::test]
    async fn unsafe_replacement_journal_is_excluded_from_later_recovery_passes() {
        let repository = setup_repository().await;
        let operation = ReplacementOperation {
            operation_id: "unsafe-replacement".to_string(),
            current_id: 1,
            target_id: 2,
            previous_registration_json: None,
            backup_entries_json: "[{\"original\":\"C:/outside\"}]".to_string(),
            state: "pending".to_string(),
        };
        repository
            .create_replacement_operation(&operation)
            .await
            .unwrap();

        assert!(repository
            .quarantine_replacement_operation(&operation, "unsafe replacement backups")
            .await
            .unwrap());
        assert!(!repository
            .has_pending_replacement_operations()
            .await
            .unwrap());
        assert!(repository
            .get_replacement_operations()
            .await
            .unwrap()
            .is_empty());
        let payload: (String,) = query_as(
            "SELECT payload
             FROM persistence_recovery_quarantine
             WHERE operation_id = 'unsafe-replacement'",
        )
        .fetch_one(&*repository.pool.0)
        .await
        .unwrap();
        assert!(payload.0.contains("C:/outside"));
    }

    #[tokio::test]
    async fn quarantine_database_failure_keeps_the_pending_journal_for_retry() {
        let repository = setup_repository().await;
        let operation = DeletionOperation {
            operation_id: "retryable-deletion".to_string(),
            entries_json: "{not-json".to_string(),
            state: "pending".to_string(),
        };
        repository
            .create_deletion_operation(&operation.operation_id, &operation.entries_json)
            .await
            .unwrap();
        query(
            "CREATE TRIGGER reject_quarantine
             BEFORE INSERT ON persistence_recovery_quarantine
             BEGIN
                 SELECT RAISE(ABORT, 'temporary quarantine database failure');
             END",
        )
        .execute(&*repository.pool.0)
        .await
        .unwrap();

        assert!(repository
            .quarantine_deletion_operation(&operation, "corrupt entries JSON")
            .await
            .is_err());
        assert!(repository.has_pending_deletion_operations().await.unwrap());
        let quarantine_count: (i32,) =
            query_as("SELECT COUNT(*) FROM persistence_recovery_quarantine")
                .fetch_one(&*repository.pool.0)
                .await
                .unwrap();
        assert_eq!(quarantine_count.0, 0);
    }

    #[tokio::test]
    async fn same_id_replacement_keeps_the_new_row() {
        let repository = setup_repository().await;
        query("INSERT INTO collection_elements (id, gamename) VALUES (2, 'new')")
            .execute(&*repository.pool.0)
            .await
            .unwrap();
        repository
            .create_replacement_operation(&ReplacementOperation {
                operation_id: "replace-same-id".to_string(),
                current_id: 2,
                target_id: 2,
                previous_registration_json: None,
                backup_entries_json: "[]".to_string(),
                state: "pending".to_string(),
            })
            .await
            .unwrap();

        assert!(repository
            .finalize_replacement_operation("replace-same-id", &Id::new(2), &Id::new(2), None,)
            .await
            .unwrap());
        let state: (String, String) = query_as(
            "SELECT
                (SELECT gamename FROM collection_elements WHERE id = 2),
                (SELECT state FROM collection_element_replacement_operations
                 WHERE operation_id = 'replace-same-id')",
        )
        .fetch_one(&*repository.pool.0)
        .await
        .unwrap();
        assert_eq!(state, ("new".to_string(), "committed".to_string()));
        repository
            .remove_replacement_operation("replace-same-id")
            .await
            .unwrap();
        assert_eq!(
            repository
                .get_replacement_operation_status("replace-same-id")
                .await
                .unwrap(),
            ReplacementOperationStatus::Committed
        );
    }

    #[tokio::test]
    async fn rolled_back_replacement_status_survives_journal_removal() {
        let repository = setup_repository().await;
        query("INSERT INTO collection_elements (id, gamename) VALUES (2, 'temporary')")
            .execute(&*repository.pool.0)
            .await
            .unwrap();
        repository
            .create_replacement_operation(&ReplacementOperation {
                operation_id: "replace-status-rollback".to_string(),
                current_id: 1,
                target_id: 2,
                previous_registration_json: None,
                backup_entries_json: "[]".to_string(),
                state: "pending".to_string(),
            })
            .await
            .unwrap();

        assert!(repository
            .rollback_replacement_operation("replace-status-rollback", &Id::new(2), None)
            .await
            .unwrap());
        assert_eq!(
            repository
                .get_replacement_operation_status("replace-status-rollback")
                .await
                .unwrap(),
            ReplacementOperationStatus::RolledBack
        );
        assert_eq!(
            repository
                .get_replacement_operation_status("never-existed")
                .await
                .unwrap(),
            ReplacementOperationStatus::NotFound
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::repositoryimpl::driver::Db;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::sync::Arc;

    #[tokio::test]
    async fn all_daily_play_times_are_fetched_once_for_registered_elements() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        query("CREATE TABLE collection_elements (id INTEGER PRIMARY KEY)")
            .execute(&pool)
            .await
            .unwrap();
        query(
            "CREATE TABLE collection_element_daily_play_times (
                collection_element_id INTEGER NOT NULL,
                play_date TEXT NOT NULL,
                play_time_seconds INTEGER NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        query("INSERT INTO collection_elements (id) VALUES (1), (2)")
            .execute(&pool)
            .await
            .unwrap();
        query(
            "INSERT INTO collection_element_daily_play_times
                (collection_element_id, play_date, play_time_seconds)
             VALUES
                (2, '2026-07-02', 20),
                (1, '2026-07-03', 30),
                (1, '2026-07-01', 10),
                (1, '2026-07-04', 0),
                (99, '2026-07-05', 50)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let repository = RepositoryImpl::new(Db(Arc::new(pool)));
        let rows = repository.get_all_daily_play_times().await.unwrap();
        let values: Vec<_> = rows
            .into_iter()
            .map(|row| {
                (
                    row.collection_element_id,
                    row.play_date,
                    row.play_time_seconds,
                )
            })
            .collect();

        assert_eq!(
            values,
            vec![
                (1, "2026-07-01".to_string(), 10),
                (1, "2026-07-03".to_string(), 30),
                (2, "2026-07-02".to_string(), 20),
            ]
        );
    }
}

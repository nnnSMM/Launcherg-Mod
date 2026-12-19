use async_trait::async_trait;
use chrono::{Local, NaiveDateTime};
use sqlx::query;
use std::sync::Arc;

use super::driver::Db;
use crate::domain::{
    collection::CollectionElement,
    repository::screenshot::{Screenshot, ScreenshotRepository},
    Id,
};

#[derive(Clone)]
pub struct ScreenshotRepositoryImpl {
    db: Arc<Db>,
}

impl ScreenshotRepositoryImpl {
    pub fn new(db: Arc<Db>) -> Self {
        Self { db }
    }
    fn map_row(row: sqlx::sqlite::SqliteRow) -> Screenshot {
        use sqlx::Row;
        let created_at_str: String = row
            .get::<Option<String>, _>("created_at")
            .unwrap_or_default();

        // Convert UTC timestamp to JST
        let created_at_jst = if let Ok(naive_dt) =
            NaiveDateTime::parse_from_str(&created_at_str, "%Y-%m-%d %H:%M:%S")
        {
            naive_dt.and_utc().with_timezone(&Local).to_rfc3339()
        } else {
            created_at_str.replace(" ", "T")
        };

        Screenshot {
            id: row.get::<i64, _>("id") as i32,
            game_id: row.get::<i64, _>("game_id") as i32,
            filename: row.get("filename"),
            thumbnail_filename: None,
            order_index: row.get::<i64, _>("order_index") as i32,
            created_at: created_at_jst,
        }
    }
}

#[async_trait]
impl ScreenshotRepository for ScreenshotRepositoryImpl {
    async fn get_game_ids(&self) -> anyhow::Result<Vec<i32>> {
        Ok(
            sqlx::query_scalar("SELECT DISTINCT game_id FROM screenshots")
                .fetch_all(&*self.db.0)
                .await?,
        )
    }

    async fn get_game_names(&self) -> anyhow::Result<Vec<(i32, String, String)>> {
        // Keep the label for an empty game opened directly from its detail page.
        Ok(sqlx::query_as(
            "SELECT c.id, c.gamename, COALESCE(d.gamename_ruby, '')
             FROM collection_elements c
             LEFT JOIN collection_element_details d ON d.collection_element_id = c.id",
        )
        .fetch_all(&*self.db.0)
        .await?)
    }

    async fn get_by_game_id(
        &self,
        game_id: &Id<CollectionElement>,
    ) -> anyhow::Result<Vec<Screenshot>> {
        let pool = self.db.0.clone();
        let screenshots = query(
            r#"
            SELECT id, game_id, filename, order_index, created_at
            FROM screenshots
            WHERE game_id = ?
            ORDER BY order_index DESC
            "#,
        )
        .bind(game_id.value)
        .fetch_all(&*pool)
        .await?;

        Ok(screenshots.into_iter().map(Self::map_row).collect())
    }

    async fn get_by_id(&self, id: i32) -> anyhow::Result<Option<Screenshot>> {
        let pool = self.db.0.clone();
        let screenshot = query(
            r#"
            SELECT id, game_id, filename, order_index, created_at
            FROM screenshots
            WHERE id = ?
            "#,
        )
        .bind(id)
        .fetch_optional(&*pool)
        .await?;

        Ok(screenshot.map(Self::map_row))
    }

    async fn insert(
        &self,
        game_id: &Id<CollectionElement>,
        filename: &str,
    ) -> anyhow::Result<Screenshot> {
        let pool = self.db.0.clone();

        // Select and insert in one SQLite statement so concurrent capture paths cannot both
        // reserve the same order index between separate queries.
        // A RETURNING row can precede a failed commit. Keep the insert in an
        // explicit transaction so a busy COMMIT rolls back on drop.
        let mut transaction = pool.begin().await?;
        let rows = query(
            r#"
            INSERT INTO screenshots (game_id, filename, order_index)
            SELECT ?, ?, COALESCE(MAX(order_index), -1) + 1
            FROM screenshots
            WHERE game_id = ?
            RETURNING id, game_id, filename, order_index, created_at
            "#,
        )
        .bind(game_id.value)
        .bind(filename)
        .bind(game_id.value)
        .fetch_all(&mut transaction)
        .await?;
        let [row]: [_; 1] = rows
            .try_into()
            .map_err(|_| anyhow::anyhow!("Screenshot insert did not return exactly one row"))?;
        let screenshot = Self::map_row(row);
        transaction.commit().await?;
        Ok(screenshot)
    }

    async fn delete(&self, id: i32, deletion_operation_id: Option<&str>) -> anyhow::Result<()> {
        let pool = self.db.0.clone();
        let mut transaction = pool.begin().await?;
        query(
            r#"
            DELETE FROM screenshots
            WHERE id = ?
            "#,
        )
        .bind(id)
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

    async fn update_orders(&self, updates: &[(i32, i32)]) -> anyhow::Result<()> {
        if updates.is_empty() {
            return Ok(());
        }

        let pool = self.db.0.clone();
        let mut transaction = pool.begin().await?;
        for (id, order_index) in updates {
            query(
                r#"
                UPDATE screenshots
                SET order_index = ?
                WHERE id = ?
                "#,
            )
            .bind(order_index)
            .bind(id)
            .execute(&mut transaction)
            .await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    async fn get_all(&self) -> anyhow::Result<Vec<Screenshot>> {
        let pool = self.db.0.clone();
        let screenshots = query(
            r#"
            SELECT id, game_id, filename, order_index, created_at
            FROM screenshots
            ORDER BY created_at DESC, id DESC
            "#,
        )
        .fetch_all(&*pool)
        .await?;

        Ok(screenshots.into_iter().map(Self::map_row).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn setup_db() -> Arc<Db> {
        let pool = SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .unwrap();

        let pool = Arc::new(pool);

        // Create tables
        sqlx::query("CREATE TABLE collection_elements (id INTEGER PRIMARY KEY AUTOINCREMENT);")
            .execute(&*pool)
            .await
            .unwrap();

        sqlx::query(
            "CREATE TABLE screenshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER NOT NULL,
            filename TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            order_index INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY (game_id) REFERENCES collection_elements(id) ON DELETE CASCADE
        );",
        )
        .execute(&*pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE deletion_operations (
                operation_id TEXT PRIMARY KEY,
                entries_json TEXT NOT NULL,
                state TEXT NOT NULL,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );",
        )
        .execute(&*pool)
        .await
        .unwrap();

        Arc::new(Db(pool))
    }

    #[tokio::test]
    async fn screenshot_selector_includes_games_without_images_or_details() {
        let db = setup_db().await;
        let repository = ScreenshotRepositoryImpl::new(db);
        let pool = &*repository.db.0;
        sqlx::query("ALTER TABLE collection_elements ADD COLUMN gamename TEXT")
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("CREATE TABLE collection_element_details (collection_element_id INTEGER, gamename_ruby TEXT)")
            .execute(pool).await.unwrap();
        sqlx::query("INSERT INTO collection_elements VALUES (1, '作品'), (2, '新作')")
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO collection_element_details VALUES (1, 'サクヒン')")
            .execute(pool)
            .await
            .unwrap();
        repository.insert(&Id::new(1), "a.png").await.unwrap();
        repository.insert(&Id::new(1), "b.png").await.unwrap();

        assert_eq!(repository.get_game_ids().await.unwrap(), vec![1]);
        let mut names = repository.get_game_names().await.unwrap();
        names.sort();
        assert_eq!(
            names,
            vec![
                (1, "作品".into(), "サクヒン".into()),
                (2, "新作".into(), String::new())
            ]
        );
    }

    #[tokio::test]
    async fn screenshot_insert_propagates_a_commit_blocked_by_a_reader() {
        use sqlx::sqlite::SqliteConnectOptions;
        let path = std::env::temp_dir().join(format!("shot-{}.db", uuid::Uuid::new_v4()));
        let pool = SqlitePoolOptions::new()
            .max_connections(2)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&path)
                    .create_if_missing(true)
                    .busy_timeout(std::time::Duration::from_millis(20)),
            )
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE screenshots (id INTEGER PRIMARY KEY, game_id INTEGER, filename TEXT,
             order_index INTEGER, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let mut reader = pool.begin().await.unwrap();
        sqlx::query("SELECT COUNT(*) FROM screenshots")
            .fetch_one(&mut reader)
            .await
            .unwrap();
        let repository = ScreenshotRepositoryImpl::new(Arc::new(Db(Arc::new(pool.clone()))));
        let result = repository.insert(&Id::new(1), "blocked.png").await;
        reader.rollback().await.unwrap();
        assert!(result.is_err());
        assert!(repository.get_all().await.unwrap().is_empty());
        drop(repository);
        pool.close().await;
        // SQLite's worker can still be releasing the Windows file handle.
        for attempt in 0..20 {
            match std::fs::remove_file(&path) {
                Ok(()) => break,
                Err(e) if e.raw_os_error() == Some(32) && attempt < 19 => {
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
                Err(e) => panic!("Failed to clean up screenshot test database: {e}"),
            }
        }
    }

    #[tokio::test]
    async fn test_get_all() {
        let db = setup_db().await;
        let repository = ScreenshotRepositoryImpl::new(db);

        // Mock data
        let game_id = Id::new(1);
        sqlx::query("INSERT INTO collection_elements (id) VALUES (1)")
            .execute(&*repository.db.0)
            .await
            .unwrap();

        repository.insert(&game_id, "test1.png").await.unwrap();
        let inserted = repository.insert(&game_id, "test2.png").await.unwrap();

        let all = repository.get_all().await.unwrap();

        assert_eq!(all.len(), 2);
        assert_eq!(inserted.filename, "test2.png");
        assert_eq!(inserted.order_index, 1);
        assert_eq!(inserted.id, all[0].id);
        assert_eq!(inserted.created_at, all[0].created_at);
    }

    #[tokio::test]
    async fn update_orders_rolls_back_the_whole_reorder_on_failure() {
        let db = setup_db().await;
        let repository = ScreenshotRepositoryImpl::new(db);
        let game_id = Id::new(1);
        sqlx::query("INSERT INTO collection_elements (id) VALUES (1)")
            .execute(&*repository.db.0)
            .await
            .unwrap();
        repository.insert(&game_id, "first.png").await.unwrap();
        repository.insert(&game_id, "second.png").await.unwrap();
        sqlx::query(
            "CREATE TRIGGER reject_test_order
             BEFORE UPDATE OF order_index ON screenshots
             WHEN NEW.order_index = 999
             BEGIN
                 SELECT RAISE(ABORT, 'forced reorder failure');
             END;",
        )
        .execute(&*repository.db.0)
        .await
        .unwrap();
        let screenshots = repository.get_by_game_id(&game_id).await.unwrap();
        let first = screenshots
            .iter()
            .find(|screenshot| screenshot.filename == "first.png")
            .unwrap();
        let second = screenshots
            .iter()
            .find(|screenshot| screenshot.filename == "second.png")
            .unwrap();

        let result = repository
            .update_orders(&[(first.id, 10), (second.id, 999)])
            .await;

        assert!(result.is_err());
        let screenshots = repository.get_by_game_id(&game_id).await.unwrap();
        assert_eq!(
            screenshots
                .iter()
                .find(|screenshot| screenshot.filename == "first.png")
                .unwrap()
                .order_index,
            0
        );
        assert_eq!(
            screenshots
                .iter()
                .find(|screenshot| screenshot.filename == "second.png")
                .unwrap()
                .order_index,
            1
        );
    }

    #[tokio::test]
    async fn delete_failure_keeps_the_screenshot_row() {
        let db = setup_db().await;
        let repository = ScreenshotRepositoryImpl::new(db);
        let game_id = Id::new(1);
        sqlx::query("INSERT INTO collection_elements (id) VALUES (1)")
            .execute(&*repository.db.0)
            .await
            .unwrap();
        repository.insert(&game_id, "keep.png").await.unwrap();
        let screenshot = repository.get_by_game_id(&game_id).await.unwrap().remove(0);
        sqlx::query(
            "CREATE TRIGGER reject_screenshot_delete
             BEFORE DELETE ON screenshots
             WHEN OLD.id = 1
             BEGIN
                 SELECT RAISE(ABORT, 'forced screenshot delete failure');
             END;",
        )
        .execute(&*repository.db.0)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO deletion_operations (operation_id, entries_json, state)
             VALUES ('delete-screenshot-1', '[]', 'pending')",
        )
        .execute(&*repository.db.0)
        .await
        .unwrap();

        let result = repository
            .delete(screenshot.id, Some("delete-screenshot-1"))
            .await;

        assert!(result.is_err());
        assert!(repository.get_by_id(screenshot.id).await.unwrap().is_some());
        let state: (String,) = sqlx::query_as(
            "SELECT state FROM deletion_operations WHERE operation_id = 'delete-screenshot-1'",
        )
        .fetch_one(&*repository.db.0)
        .await
        .unwrap();
        assert_eq!(state.0, "pending");
    }
}

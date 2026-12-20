use std::{path::Path, sync::Arc};

use anyhow::{Context, Result};
use refinery::config::{Config, ConfigDbType};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    ConnectOptions, Pool, Sqlite,
};
use tauri::AppHandle;

use crate::infrastructure::util::get_save_root_abs_dir;

#[derive(Clone)]
pub struct Db(pub(crate) Arc<Pool<Sqlite>>);

// The synchronous Windows shortcut resolver runs on blocking workers.
pub(crate) static SHORTCUT_DB: std::sync::OnceLock<Db> = std::sync::OnceLock::new();

impl Db {
    pub(crate) fn dmm_shortcut(&self, exe: &str) -> sqlx::Result<Option<(String, String)>> {
        tokio::runtime::Handle::current().block_on(
            sqlx::query_as("SELECT install_dir, uri FROM dmm_shortcuts WHERE executable = ?")
                .bind(exe)
                .fetch_optional(self.0.as_ref()),
        )
    }

    pub(crate) fn save_dmm_shortcut(&self, exe: &str, dir: &str, uri: &str, previous: Option<&(String, String)>) -> sqlx::Result<()> {
        tokio::runtime::Handle::current().block_on(
            sqlx::query("INSERT INTO dmm_shortcuts (executable, install_dir, uri) VALUES (?, ?, ?)
                ON CONFLICT(executable) DO UPDATE SET install_dir = excluded.install_dir, uri = excluded.uri
                WHERE ? OR (dmm_shortcuts.install_dir = ? AND dmm_shortcuts.uri = ?)")
                .bind(exe).bind(dir).bind(uri).bind(previous.is_none())
                .bind(previous.map(|row| &row.0)).bind(previous.map(|row| &row.1))
                .execute(self.0.as_ref()),
        )?;
        Ok(())
    }
}

const DB_FILE: &str = "launcherg_sqlite.db3";

mod embedded {
    use refinery::embed_migrations;
    embed_migrations!("./src/migrations");
}

pub(crate) fn migration_runner() -> refinery::Runner {
    // Historical releases used a different V9 name and platform-dependent SQL line endings.
    // Those databases are valid, so later migrations must remain applicable despite checksum
    // divergence or missing old files.
    embedded::migrations::runner()
        .set_abort_divergent(false)
        .set_abort_missing(false)
}

impl Db {
    pub async fn new(handle: &AppHandle) -> Result<Db> {
        let root = get_save_root_abs_dir(handle);
        let db_path = Path::new(&root).join(Path::new(DB_FILE));
        let db_filename = db_path.to_string_lossy().to_string();
        let mut connect_options = SqliteConnectOptions::new()
            .filename(&db_path)
            .create_if_missing(true)
            .foreign_keys(true);
        connect_options.disable_statement_logging();
        let pool = SqlitePoolOptions::new()
            .max_connections(8)
            .connect_with(connect_options)
            .await
            .with_context(|| format!("Failed to connect SQLite database: {db_filename}"))?;

        // migrate
        let mut conf = Config::new(ConfigDbType::Sqlite).set_db_path(&db_filename);
        migration_runner()
            .run(&mut conf)
            .with_context(|| format!("Failed to migrate SQLite database: {db_filename}"))?;

        let db = Db(Arc::new(pool));
        let _ = SHORTCUT_DB.set(db.clone());
        Ok(db)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use refinery::{Migration, Runner};
    use std::path::PathBuf;

    struct TempDb(PathBuf);

    impl TempDb {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("launcherg-{name}-{}.db3", uuid::Uuid::new_v4()));
            std::fs::File::create(&path).unwrap();
            Self(path)
        }

        fn filename(&self) -> String {
            self.0.to_string_lossy().to_string()
        }
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    #[test]
    fn migration_runner_is_idempotent_for_a_fresh_database() {
        let database = TempDb::new("fresh-migrations");
        let filename = database.filename();
        let mut config = Config::new(ConfigDbType::Sqlite).set_db_path(&filename);

        let first_report = migration_runner().run(&mut config).unwrap();
        assert_eq!(first_report.applied_migrations().len(), 20);

        let second_report = migration_runner().run(&mut config).unwrap();
        assert!(second_report.applied_migrations().is_empty());
    }

    #[test]
    fn migration_runner_accepts_the_legacy_v9_history() {
        let database = TempDb::new("legacy-v9-migration");
        let filename = database.filename();
        let mut config = Config::new(ConfigDbType::Sqlite).set_db_path(&filename);
        let legacy_migrations = [
            Migration::unapplied(
                "V1__init.sql",
                "CREATE TABLE collection_elements (id INTEGER PRIMARY KEY);",
            )
            .unwrap(),
            Migration::unapplied(
                "V9__create_vndb_screenshot_caches.sql",
                "CREATE TABLE vndb_screenshot_caches (
                    collection_element_id INTEGER PRIMARY KEY,
                    vndb_id TEXT,
                    matched_title TEXT,
                    screenshots_json TEXT NOT NULL DEFAULT '[]',
                    fetched_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    status TEXT NOT NULL
                );",
            )
            .unwrap(),
        ];
        Runner::new(&legacy_migrations)
            .set_abort_missing(false)
            .run(&mut config)
            .unwrap();

        let report = migration_runner().run(&mut config).unwrap();
        let applied_versions: Vec<_> = report
            .applied_migrations()
            .iter()
            .map(Migration::version)
            .collect();

        assert_eq!(applied_versions, vec![10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    }

    #[tokio::test]
    async fn discord_icon_migration_requires_new_notice_and_preserves_existing_guard() {
        for previous in [None, Some("unfinished")] {
            let pool = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
            sqlx::query(include_str!("../../migrations/V6__create_app_settings.sql")).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO app_settings VALUES ('discord_presence_enabled', 'true')").execute(&pool).await.unwrap();
            if let Some(guard) = previous {
                sqlx::query("INSERT INTO app_settings VALUES ('discord_presence_run_guard', ?)").bind(guard).execute(&pool).await.unwrap();
            }
            sqlx::query(include_str!("../../migrations/V19__discord_icon_cache.sql")).execute(&pool).await.unwrap();
            let value: String = sqlx::query_scalar("SELECT value FROM app_settings WHERE key = 'discord_presence_run_guard'")
                .fetch_one(&pool).await.unwrap();
            assert_eq!(value, previous.unwrap_or("catbox-notice"));
        }
    }

    #[tokio::test]
    async fn v16_creates_durable_quarantine_and_replacement_outcome_tables() {
        let database = TempDb::new("v16-recovery-state");
        let filename = database.filename();
        let mut config = Config::new(ConfigDbType::Sqlite).set_db_path(&filename);
        migration_runner().run(&mut config).unwrap();
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(SqliteConnectOptions::new().filename(&database.0))
            .await
            .unwrap();

        sqlx::query(
            "INSERT INTO persistence_recovery_quarantine
                (journal_kind, operation_id, state, payload, reason)
             VALUES ('replacement', 'unsafe-op', 'pending', '{bad-json', 'unsafe path')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO collection_element_replacement_outcomes
                (operation_id, status)
             VALUES ('committed-op', 'committed')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let quarantine: (String, String) = sqlx::query_as(
            "SELECT payload, reason
             FROM persistence_recovery_quarantine
             WHERE operation_id = 'unsafe-op'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let outcome: (String,) = sqlx::query_as(
            "SELECT status
             FROM collection_element_replacement_outcomes
             WHERE operation_id = 'committed-op'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            quarantine,
            ("{bad-json".to_string(), "unsafe path".to_string())
        );
        assert_eq!(outcome.0, "committed");
        assert!(sqlx::query(
            "INSERT INTO collection_element_replacement_outcomes
                (operation_id, status)
             VALUES ('invalid-op', 'pending')",
        )
        .execute(&pool)
        .await
        .is_err());
    }

    #[tokio::test]
    async fn v15_guard_preserves_explicit_updated_at_and_normal_updates_still_refresh_it() {
        let database = TempDb::new("v15-updated-at-guard");
        let filename = database.filename();
        let mut config = Config::new(ConfigDbType::Sqlite).set_db_path(&filename);
        migration_runner().run(&mut config).unwrap();
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(SqliteConnectOptions::new().filename(&database.0))
            .await
            .unwrap();

        sqlx::query(
            "INSERT INTO collection_elements (id, gamename, updated_at)
             VALUES (1, 'before', '2000-01-02 03:04:05')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO collection_element_updated_at_restore_guards
                (collection_element_id)
             VALUES (1)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "UPDATE collection_elements
             SET gamename = 'restored', updated_at = '2001-02-03 04:05:06'
             WHERE id = 1",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "DELETE FROM collection_element_updated_at_restore_guards
             WHERE collection_element_id = 1",
        )
        .execute(&pool)
        .await
        .unwrap();

        let restored: (String,) =
            sqlx::query_as("SELECT updated_at FROM collection_elements WHERE id = 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(restored.0, "2001-02-03 04:05:06");

        sqlx::query("UPDATE collection_elements SET gamename = 'normal' WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();
        let refreshed: (String,) =
            sqlx::query_as("SELECT updated_at FROM collection_elements WHERE id = 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_ne!(refreshed.0, restored.0);
    }
}

CREATE TABLE discord_icon_cache (
    digest BLOB PRIMARY KEY NOT NULL,
    url TEXT NOT NULL
);

-- Legacy databases may be missing V6.
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT);

-- Existing users enabled text sharing only. Show the updated global notice
-- before the first public upload, preserving any outstanding recovery guard.
INSERT OR IGNORE INTO app_settings (key, value)
SELECT 'discord_presence_run_guard', 'catbox-notice'
WHERE EXISTS (SELECT 1 FROM app_settings WHERE key = 'discord_presence_enabled' AND value = 'true');

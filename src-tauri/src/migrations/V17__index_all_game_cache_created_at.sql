-- Early installations may have an incomplete V1 schema.
CREATE TABLE IF NOT EXISTS all_game_caches (
    id INTEGER PRIMARY KEY,
    gamename TEXT NOT NULL,
    thumbnail_url TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_all_game_caches_created_at ON all_game_caches(created_at);

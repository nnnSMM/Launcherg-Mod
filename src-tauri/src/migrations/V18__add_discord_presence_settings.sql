-- Development builds used V17 for Discord before main assigned it to the cache index.
-- Early installations may have an incomplete V1 schema.
CREATE TABLE IF NOT EXISTS all_game_caches (
    id INTEGER PRIMARY KEY,
    gamename TEXT NOT NULL,
    thumbnail_url TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_all_game_caches_created_at ON all_game_caches(created_at);

CREATE TABLE IF NOT EXISTS discord_presence_game_settings (
    collection_element_id INTEGER PRIMARY KEY REFERENCES collection_elements(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK (mode IN ('share', 'anonymous', 'off')),
    approved_title TEXT,
    CHECK ((mode = 'share' AND approved_title IS NOT NULL AND length(approved_title) > 0)
        OR (mode <> 'share' AND approved_title IS NULL))
);

-- A pending replacement can temporarily upsert the target and then restore it.
CREATE TRIGGER IF NOT EXISTS discord_presence_registration_changed
AFTER UPDATE OF gamename, exe_path, lnk_path ON collection_elements
WHEN (OLD.gamename IS NOT NEW.gamename OR OLD.exe_path IS NOT NEW.exe_path OR OLD.lnk_path IS NOT NEW.lnk_path)
 AND NOT EXISTS (SELECT 1 FROM collection_element_replacement_operations
                 WHERE target_id = NEW.id AND state = 'pending')
BEGIN
    DELETE FROM discord_presence_game_settings WHERE collection_element_id = NEW.id AND mode = 'share';
END;

-- Finalization changes the journal state before deleting the source in the same transaction.
CREATE TRIGGER IF NOT EXISTS discord_presence_replacement_committed
AFTER UPDATE OF state ON collection_element_replacement_operations
WHEN OLD.state = 'pending' AND NEW.state = 'committed'
BEGIN
    INSERT INTO discord_presence_game_settings (collection_element_id, mode, approved_title)
      SELECT NEW.target_id, s.mode, NULL FROM discord_presence_game_settings s
      WHERE s.collection_element_id IN (NEW.current_id, NEW.target_id)
        AND s.mode IN ('off', 'anonymous')
      ORDER BY s.mode DESC LIMIT 1
      ON CONFLICT (collection_element_id) DO UPDATE SET mode = excluded.mode, approved_title = NULL;

    DELETE FROM discord_presence_game_settings WHERE collection_element_id = NEW.target_id AND mode = 'share'
      AND (NEW.current_id <> NEW.target_id OR NOT EXISTS (
        SELECT 1 FROM collection_elements e WHERE e.id = NEW.target_id
          AND (e.exe_path IS NOT NULL OR e.lnk_path IS NOT NULL)
          AND CASE WHEN json_valid(NEW.previous_registration_json) THEN
            e.gamename IS json_extract(NEW.previous_registration_json, '$.registration.gamename')
            AND e.exe_path IS json_extract(NEW.previous_registration_json, '$.registration.exe_path')
            AND e.lnk_path IS json_extract(NEW.previous_registration_json, '$.registration.lnk_path')
          ELSE 0 END
      ));
END;

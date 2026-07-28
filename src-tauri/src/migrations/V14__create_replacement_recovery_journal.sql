CREATE TABLE IF NOT EXISTS collection_element_replacement_operations (
    operation_id TEXT PRIMARY KEY,
    current_id INTEGER NOT NULL,
    target_id INTEGER NOT NULL,
    previous_registration_json TEXT,
    backup_entries_json TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'committed')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

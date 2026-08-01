CREATE TABLE IF NOT EXISTS persistence_recovery_quarantine (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    journal_kind TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    state TEXT NOT NULL,
    payload TEXT NOT NULL,
    reason TEXT NOT NULL,
    quarantined_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS collection_element_replacement_outcomes (
    operation_id TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('committed', 'rolled_back')),
    completed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

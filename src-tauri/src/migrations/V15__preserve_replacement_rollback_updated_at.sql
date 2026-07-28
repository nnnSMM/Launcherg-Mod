CREATE TABLE IF NOT EXISTS collection_element_updated_at_restore_guards (
    collection_element_id INTEGER PRIMARY KEY
);

DROP TRIGGER IF EXISTS update_collection_elements_updated_at;

CREATE TRIGGER update_collection_elements_updated_at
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
END;

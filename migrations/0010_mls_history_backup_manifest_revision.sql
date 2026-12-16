-- Preserve the exact signed expectedRevision field in the active manifest so a
-- different device can reconstruct and verify the original Ed25519 signature.
ALTER TABLE mls_history_backup_active
  ADD COLUMN expected_revision INTEGER;

UPDATE mls_history_backup_active
SET expected_revision = CASE WHEN revision = 1 THEN NULL ELSE revision - 1 END;

CREATE TRIGGER IF NOT EXISTS mls_history_backup_active_revision_insert
BEFORE INSERT ON mls_history_backup_active
WHEN (NEW.expected_revision IS NULL AND NEW.revision != 1)
  OR (NEW.expected_revision IS NOT NULL AND
      (NEW.expected_revision < 1 OR NEW.revision != NEW.expected_revision + 1))
BEGIN
  SELECT RAISE(ABORT, 'MLS history backup active revision transition is invalid');
END;

CREATE TRIGGER IF NOT EXISTS mls_history_backup_active_revision_update
BEFORE UPDATE OF revision, expected_revision ON mls_history_backup_active
WHEN (NEW.expected_revision IS NULL AND NEW.revision != 1)
  OR (NEW.expected_revision IS NOT NULL AND
      (NEW.expected_revision < 1 OR NEW.revision != NEW.expected_revision + 1))
BEGIN
  SELECT RAISE(ABORT, 'MLS history backup active revision transition is invalid');
END;

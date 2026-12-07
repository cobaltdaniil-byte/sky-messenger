-- Opaque, encrypted MLS history snapshots. The Worker never sees plaintext messages or private MLS state.
-- Snapshot ciphertext is split into bounded chunks; the active manifest is switched only by a revision CAS.

CREATE TABLE IF NOT EXISTS mls_history_backup_active (
  account_uuid TEXT PRIMARY KEY NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  snapshot_uuid TEXT NOT NULL UNIQUE,
  device_uuid TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  chunk_count INTEGER NOT NULL CHECK (chunk_count BETWEEN 1 AND 32),
  total_bytes INTEGER NOT NULL CHECK (total_bytes BETWEEN 1 AND 8388608),
  total_sha256 TEXT NOT NULL CHECK (length(total_sha256) = 43 AND total_sha256 NOT GLOB '*[^A-Za-z0-9_-]*'),
  envelope_salt TEXT NOT NULL CHECK (length(envelope_salt) = 22 AND envelope_salt NOT GLOB '*[^A-Za-z0-9_-]*'),
  envelope_nonce TEXT NOT NULL CHECK (length(envelope_nonce) = 16 AND envelope_nonce NOT GLOB '*[^A-Za-z0-9_-]*'),
  manifest_signature TEXT NOT NULL CHECK (length(manifest_signature) = 86 AND manifest_signature NOT GLOB '*[^A-Za-z0-9_-]*'),
  signing_public_key TEXT NOT NULL CHECK (length(signing_public_key) = 43 AND signing_public_key NOT GLOB '*[^A-Za-z0-9_-]*'),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  CHECK ((chunk_count - 1) * 262144 < total_bytes AND total_bytes <= chunk_count * 262144)
);

CREATE TABLE IF NOT EXISTS mls_history_backup_staging (
  snapshot_uuid TEXT PRIMARY KEY NOT NULL,
  account_uuid TEXT NOT NULL UNIQUE REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  device_uuid TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  expected_revision INTEGER,
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  chunk_count INTEGER NOT NULL CHECK (chunk_count BETWEEN 1 AND 32),
  total_bytes INTEGER NOT NULL CHECK (total_bytes BETWEEN 1 AND 8388608),
  total_sha256 TEXT NOT NULL CHECK (length(total_sha256) = 43 AND total_sha256 NOT GLOB '*[^A-Za-z0-9_-]*'),
  envelope_salt TEXT NOT NULL CHECK (length(envelope_salt) = 22 AND envelope_salt NOT GLOB '*[^A-Za-z0-9_-]*'),
  envelope_nonce TEXT NOT NULL CHECK (length(envelope_nonce) = 16 AND envelope_nonce NOT GLOB '*[^A-Za-z0-9_-]*'),
  manifest_signature TEXT NOT NULL CHECK (length(manifest_signature) = 86 AND manifest_signature NOT GLOB '*[^A-Za-z0-9_-]*'),
  signing_public_key TEXT NOT NULL CHECK (length(signing_public_key) = 43 AND signing_public_key NOT GLOB '*[^A-Za-z0-9_-]*'),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  expires_at INTEGER NOT NULL,
  CHECK (expected_revision IS NULL OR expected_revision >= 1),
  CHECK (revision = COALESCE(expected_revision, 0) + 1),
  CHECK (expires_at > created_at AND expires_at <= created_at + 600000),
  CHECK ((chunk_count - 1) * 262144 < total_bytes AND total_bytes <= chunk_count * 262144)
);

CREATE INDEX IF NOT EXISTS mls_history_backup_staging_expiry
  ON mls_history_backup_staging(expires_at);

-- Chunks are keyed by snapshot ID. Cleanup triggers preserve chunks only while
-- referenced by an active manifest; staging expiration or account deletion removes abandoned bytes.
CREATE TABLE IF NOT EXISTS mls_history_backup_chunks (
  snapshot_uuid TEXT NOT NULL,
  chunk_index INTEGER NOT NULL CHECK (chunk_index BETWEEN 0 AND 31),
  payload BLOB NOT NULL CHECK (typeof(payload) = 'blob' AND length(payload) BETWEEN 1 AND 262144),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 43 AND payload_sha256 NOT GLOB '*[^A-Za-z0-9_-]*'),
  PRIMARY KEY (snapshot_uuid, chunk_index)
);

CREATE TRIGGER IF NOT EXISTS mls_history_backup_staging_requires_active_device
BEFORE INSERT ON mls_history_backup_staging
WHEN NOT EXISTS (
  SELECT 1
  FROM account_devices d
  WHERE d.device_uuid = NEW.device_uuid
    AND d.account_uuid = NEW.account_uuid
    AND d.revoked_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'MLS history backup device is not active for account');
END;

CREATE TRIGGER IF NOT EXISTS mls_history_backup_remove_staging_chunks
AFTER DELETE ON mls_history_backup_staging
WHEN NOT EXISTS (
  SELECT 1 FROM mls_history_backup_active a
  WHERE a.snapshot_uuid = OLD.snapshot_uuid
)
BEGIN
  DELETE FROM mls_history_backup_chunks WHERE snapshot_uuid = OLD.snapshot_uuid;
END;

CREATE TRIGGER IF NOT EXISTS mls_history_backup_remove_active_chunks
AFTER DELETE ON mls_history_backup_active
WHEN NOT EXISTS (
  SELECT 1 FROM mls_history_backup_staging s
  WHERE s.snapshot_uuid = OLD.snapshot_uuid
)
BEGIN
  DELETE FROM mls_history_backup_chunks WHERE snapshot_uuid = OLD.snapshot_uuid;
END;

CREATE TRIGGER IF NOT EXISTS mls_history_backup_revoke_staging_device
AFTER UPDATE OF revoked_at ON account_devices
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
BEGIN
  DELETE FROM mls_history_backup_staging WHERE device_uuid = NEW.device_uuid;
END;

CREATE TABLE IF NOT EXISTS mls_history_backup_rate_limits (
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('backup-start', 'backup-chunk', 'backup-finalize', 'backup-download')),
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL CHECK (hits > 0),
  PRIMARY KEY (account_uuid, action, window_start)
);

CREATE INDEX IF NOT EXISTS mls_history_backup_rate_limits_window
  ON mls_history_backup_rate_limits(window_start);

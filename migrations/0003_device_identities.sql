-- Per-device public signing identities for authenticated MLS credentials.
-- Private keys remain on the user's device and are never stored by the server.
CREATE TABLE IF NOT EXISTS account_devices (
  device_uuid TEXT PRIMARY KEY,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  signing_public_key TEXT NOT NULL,
  signing_key_fingerprint TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER,
  CHECK (length(signing_public_key) = 43),
  CHECK (length(signing_key_fingerprint) = 43),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at),
  UNIQUE (account_uuid, signing_public_key)
);

CREATE INDEX IF NOT EXISTS account_devices_account_active
  ON account_devices(account_uuid, revoked_at, created_at);

CREATE TABLE IF NOT EXISTS device_registration_challenges (
  challenge_hash TEXT PRIMARY KEY,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  CHECK (expires_at > created_at),
  CHECK (length(challenge) = 43)
);

CREATE INDEX IF NOT EXISTS device_registration_challenges_expiry
  ON device_registration_challenges(expires_at);

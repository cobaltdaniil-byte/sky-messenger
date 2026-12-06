PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS system_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  owner_claimed INTEGER NOT NULL DEFAULT 0 CHECK (owner_claimed IN (0, 1))
);

INSERT OR IGNORE INTO system_state (id, owner_claimed) VALUES (1, 0);

CREATE TABLE IF NOT EXISTS accounts (
  account_uuid TEXT PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  login_digest TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  opaque_registration_record TEXT NOT NULL,
  password_key_envelope TEXT NOT NULL,
  recovery_key_envelope TEXT NOT NULL,
  recovery_public_key TEXT NOT NULL,
  private_profile_envelope TEXT NOT NULL,
  phone_source TEXT NOT NULL CHECK (phone_source IN ('manual', 'android_hint')),
  is_owner INTEGER NOT NULL DEFAULT 0 CHECK (is_owner IN (0, 1)),
  is_verified INTEGER NOT NULL DEFAULT 0 CHECK (is_verified IN (0, 1)),
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('owner', 'user')),
  created_at INTEGER NOT NULL,
  CHECK (
    (is_owner = 1 AND role = 'owner' AND public_id = '1' AND is_verified = 1)
    OR
    (is_owner = 0 AND role = 'user' AND length(public_id) = 9 AND is_verified = 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS accounts_single_owner
  ON accounts(is_owner) WHERE is_owner = 1;

CREATE TABLE IF NOT EXISTS registration_challenges (
  ticket_hash TEXT PRIMARY KEY,
  account_uuid TEXT NOT NULL,
  login_digest TEXT NOT NULL,
  display_name TEXT NOT NULL,
  is_owner INTEGER NOT NULL CHECK (is_owner IN (0, 1)),
  accepted INTEGER NOT NULL CHECK (accepted IN (0, 1)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS registration_challenges_expiry
  ON registration_challenges(expires_at);

CREATE TABLE IF NOT EXISTS login_challenges (
  login_id_hash TEXT PRIMARY KEY,
  account_uuid TEXT NOT NULL,
  server_login_state TEXT NOT NULL,
  is_dummy INTEGER NOT NULL DEFAULT 0 CHECK (is_dummy IN (0, 1)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS login_challenges_expiry
  ON login_challenges(expires_at);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_expiry
  ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  subject_hash TEXT NOT NULL,
  action TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY (subject_hash, action, window_start)
);

CREATE INDEX IF NOT EXISTS auth_rate_limits_window
  ON auth_rate_limits(window_start);

CREATE TRIGGER IF NOT EXISTS accounts_mark_owner_claimed
AFTER INSERT ON accounts
WHEN NEW.is_owner = 1
BEGIN
  UPDATE system_state SET owner_claimed = 1 WHERE id = 1 AND owner_claimed = 0;
END;

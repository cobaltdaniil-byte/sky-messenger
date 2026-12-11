-- Independent administrative identities, challenges, sessions and audit records.
-- Existing administrative credentials are copied into a separate identity namespace.
-- No messaging account, device, MLS key package, contact or conversation is deleted.
CREATE TABLE IF NOT EXISTS admin_principals (
  admin_id TEXT PRIMARY KEY,
  opaque_user_identifier TEXT NOT NULL UNIQUE,
  login_digest TEXT NOT NULL UNIQUE,
  opaque_registration_record TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'moderator', 'support')),
  created_at INTEGER NOT NULL,
  disabled_at INTEGER
);

CREATE INDEX IF NOT EXISTS admin_principals_role_created
  ON admin_principals(role, created_at);

CREATE TABLE IF NOT EXISTS admin_login_challenges (
  login_id_hash TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  opaque_user_identifier TEXT NOT NULL,
  server_login_state TEXT NOT NULL,
  is_dummy INTEGER NOT NULL DEFAULT 0 CHECK (is_dummy IN (0, 1)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_login_challenges_expiry
  ON admin_login_challenges(expires_at);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL REFERENCES admin_principals(admin_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_sessions_expiry
  ON admin_sessions(expires_at);

CREATE TABLE IF NOT EXISTS admin_auth_rate_limits (
  subject_hash TEXT NOT NULL,
  action TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY (subject_hash, action, window_start)
);

CREATE INDEX IF NOT EXISTS admin_auth_rate_limits_window
  ON admin_auth_rate_limits(window_start);

CREATE TABLE IF NOT EXISTS admin_identity_audit_log (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_admin_id TEXT NOT NULL REFERENCES admin_principals(admin_id),
  action TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 80),
  target_type TEXT NOT NULL CHECK (length(target_type) BETWEEN 1 AND 40),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 160),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_identity_audit_created
  ON admin_identity_audit_log(created_at DESC);

CREATE INDEX IF NOT EXISTS admin_identity_audit_actor
  ON admin_identity_audit_log(actor_admin_id, created_at DESC);

-- Keep a separate actor reference for admin operations. Legacy account actor
-- columns remain untouched for history/backward compatibility.
ALTER TABLE account_controls
  ADD COLUMN updated_by_admin_id TEXT REFERENCES admin_principals(admin_id);

ALTER TABLE abuse_reports
  ADD COLUMN assigned_to_admin_id TEXT REFERENCES admin_principals(admin_id);

ALTER TABLE managed_bots
  ADD COLUMN created_by_admin_id TEXT REFERENCES admin_principals(admin_id);

-- One-time migration of existing admin credentials into the independent
-- administrative namespace. opaque_user_identifier is preserved because
-- OPAQUE registration records are bound to their original user identifier.
INSERT OR IGNORE INTO admin_principals (
  admin_id, opaque_user_identifier, login_digest, opaque_registration_record,
  display_name, role, created_at
)
SELECT
  account.account_uuid, account.account_uuid, account.login_digest,
  account.opaque_registration_record, account.display_name,
  admin_role.role, account.created_at
FROM account_admin_roles admin_role
INNER JOIN accounts account ON account.account_uuid = admin_role.account_uuid
WHERE admin_role.role IN ('owner', 'admin', 'moderator', 'support');

-- Changes to the legacy role-assignment table stay in sync during staged
-- rollout. The new authorization code reads admin_principals only.
CREATE TRIGGER IF NOT EXISTS account_admin_roles_sync_admin_insert
AFTER INSERT ON account_admin_roles
BEGIN
  INSERT INTO admin_principals (
    admin_id, opaque_user_identifier, login_digest, opaque_registration_record,
    display_name, role, created_at
  )
  SELECT account.account_uuid, account.account_uuid, account.login_digest,
    account.opaque_registration_record, account.display_name,
    NEW.role, account.created_at
  FROM accounts account
  WHERE account.account_uuid = NEW.account_uuid
  ON CONFLICT(admin_id) DO UPDATE SET
    role = excluded.role,
    display_name = excluded.display_name;
END;

CREATE TRIGGER IF NOT EXISTS account_admin_roles_sync_admin_update
AFTER UPDATE ON account_admin_roles
BEGIN
  INSERT INTO admin_principals (
    admin_id, opaque_user_identifier, login_digest, opaque_registration_record,
    display_name, role, created_at
  )
  SELECT account.account_uuid, account.account_uuid, account.login_digest,
    account.opaque_registration_record, account.display_name,
    NEW.role, account.created_at
  FROM accounts account
  WHERE account.account_uuid = NEW.account_uuid
  ON CONFLICT(admin_id) DO UPDATE SET
    role = excluded.role,
    display_name = excluded.display_name;
END;

CREATE TRIGGER IF NOT EXISTS account_admin_roles_sync_admin_delete
AFTER DELETE ON account_admin_roles
BEGIN
  DELETE FROM admin_principals WHERE admin_id = OLD.account_uuid;
END;

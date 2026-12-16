-- Owner-managed access, account controls, user complaints, bot catalogue and audit trail.
CREATE TABLE IF NOT EXISTS account_admin_roles (
  account_uuid TEXT PRIMARY KEY REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'moderator', 'support')),
  granted_by_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (account_uuid <> granted_by_account_uuid)
);

CREATE INDEX IF NOT EXISTS account_admin_roles_role
  ON account_admin_roles(role, created_at);

CREATE TABLE IF NOT EXISTS account_controls (
  account_uuid TEXT PRIMARY KEY REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended', 'banned')),
  reason TEXT,
  expires_at INTEGER,
  updated_by_account_uuid TEXT REFERENCES accounts(account_uuid),
  updated_at INTEGER NOT NULL,
  CHECK (
    (status = 'active' AND expires_at IS NULL)
    OR status <> 'active'
  ),
  CHECK (reason IS NULL OR length(reason) <= 500)
);

CREATE INDEX IF NOT EXISTS account_controls_status_expiry
  ON account_controls(status, expires_at);

CREATE TABLE IF NOT EXISTS abuse_reports (
  report_uuid TEXT PRIMARY KEY,
  reporter_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  target_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (
    category IN ('spam', 'harassment', 'impersonation', 'scam', 'inappropriate', 'other')
  ),
  details TEXT NOT NULL CHECK (length(trim(details)) BETWEEN 10 AND 2000),
  status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'reviewing', 'resolved', 'rejected')),
  assigned_to_account_uuid TEXT REFERENCES accounts(account_uuid),
  resolution_note TEXT CHECK (resolution_note IS NULL OR length(resolution_note) <= 1000),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  resolved_at INTEGER,
  CHECK (reporter_account_uuid <> target_account_uuid)
);

CREATE INDEX IF NOT EXISTS abuse_reports_status_created
  ON abuse_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS abuse_reports_target_created
  ON abuse_reports(target_account_uuid, created_at DESC);

CREATE TABLE IF NOT EXISTS admin_audit_log (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid),
  action TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 80),
  target_type TEXT NOT NULL CHECK (length(target_type) BETWEEN 1 AND 40),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 160),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_audit_log_created
  ON admin_audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_log_actor
  ON admin_audit_log(actor_account_uuid, created_at DESC);

CREATE TABLE IF NOT EXISTS managed_bots (
  bot_uuid TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 64),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  status TEXT NOT NULL DEFAULT 'disabled'
    CHECK (status IN ('active', 'disabled', 'blocked')),
  token_digest TEXT NOT NULL UNIQUE,
  webhook_url TEXT,
  commands_json TEXT NOT NULL DEFAULT '[]',
  permissions_json TEXT NOT NULL DEFAULT '[]',
  rate_limit_per_minute INTEGER NOT NULL DEFAULT 30
    CHECK (rate_limit_per_minute BETWEEN 1 AND 600),
  created_by_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (webhook_url IS NULL OR length(webhook_url) <= 2048)
);

CREATE INDEX IF NOT EXISTS managed_bots_status_created
  ON managed_bots(status, created_at DESC);

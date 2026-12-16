-- One-time invitations for truly independent administrator identities.
-- New principals get their own random OPAQUE identifier and never create a row
-- in accounts, sessions, account_devices, contacts or MLS tables.
CREATE TABLE IF NOT EXISTS admin_registration_invites (
  invite_token_hash TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL UNIQUE,
  opaque_user_identifier TEXT NOT NULL UNIQUE,
  login_digest TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'moderator', 'support')),
  created_by_admin_id TEXT REFERENCES admin_principals(admin_id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_registration_invites_expiry
  ON admin_registration_invites(expires_at);

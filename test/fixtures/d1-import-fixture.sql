PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;

CREATE TABLE system_state (
  id INTEGER PRIMARY KEY,
  owner_claimed INTEGER NOT NULL
);
INSERT INTO system_state (id, owner_claimed) VALUES (1, 1);

CREATE TABLE accounts (
  account_uuid TEXT PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  login_digest TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  opaque_registration_record TEXT NOT NULL,
  password_key_envelope TEXT NOT NULL,
  recovery_key_envelope TEXT NOT NULL,
  private_profile_envelope TEXT NOT NULL,
  phone_source TEXT NOT NULL,
  is_owner INTEGER NOT NULL,
  is_verified INTEGER NOT NULL,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
INSERT INTO accounts VALUES
('10000000-0000-4000-8000-000000000001', '1', 'login-owner-digest', 'Owner', 'opaque-owner', 'password-owner', 'recovery-owner', 'profile-owner', 'manual', 1, 1, 'owner', 1700000000000),
('10000000-0000-4000-8000-000000000002', '123456789', 'login-user-digest-1', 'User One', 'opaque-user-1', 'password-user-1', 'recovery-user-1', 'profile-user-1', 'manual', 0, 0, 'user', 1700000001000),
('10000000-0000-4000-8000-000000000003', '987654321', 'login-user-digest-2', 'User Two', 'opaque-user-2', 'password-user-2', 'recovery-user-2', 'profile-user-2', 'android_hint', 0, 0, 'user', 1700000002000);

CREATE TABLE account_devices (
  device_uuid TEXT PRIMARY KEY,
  account_uuid TEXT NOT NULL,
  signing_public_key TEXT NOT NULL,
  signing_key_fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER
);
INSERT INTO account_devices VALUES
('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002',
 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
 1700000001000, 1700000002000, NULL);

CREATE TABLE mls_key_packages (
  package_uuid TEXT PRIMARY KEY,
  account_uuid TEXT NOT NULL,
  device_uuid TEXT NOT NULL,
  payload BLOB NOT NULL,
  payload_sha256 TEXT NOT NULL,
  attestation_signature TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  claimed_by_account_uuid TEXT,
  claimed_at INTEGER
);
INSERT INTO mls_key_packages VALUES
('30000000-0000-4000-8000-000000000001',
 '10000000-0000-4000-8000-000000000002',
 '20000000-0000-4000-8000-000000000001',
 X'01020304050607',
 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD',
 1700000002000, 1700000100000, NULL, NULL);

COMMIT;

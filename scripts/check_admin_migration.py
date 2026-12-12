#!/usr/bin/env python3
"""Exercise the SKY admin-console and independent administrator identity migrations in SQLite."""
from pathlib import Path
import sqlite3

root = Path(__file__).resolve().parents[1]
connection = sqlite3.connect(":memory:")
connection.execute("PRAGMA foreign_keys = ON")

for name in (
    "0001_auth.sql",
    "0003_device_identities.sql",
    "0012_device_bound_sessions.sql",
    "0020_admin_console.sql",
    "0021_public_id_aliases.sql",
    "0022_admin_owner_role_and_bootstrap_grantor.sql",
    "0023_runtime_usage_hourly.sql",
    "0024_independent_admin_identities.sql",
    "0025_retire_legacy_admin_user_sessions.sql",
    "0026_admin_registration_invites.sql",
):
    connection.executescript((root / "migrations" / name).read_text(encoding="utf-8"))

def account(account_uuid: str, public_id: str, *, owner: bool = False) -> None:
    is_owner = 1 if owner else 0
    connection.execute(
        """
        INSERT INTO accounts (
          account_uuid, public_id, login_digest, display_name,
          opaque_registration_record, password_key_envelope,
          recovery_key_envelope, private_profile_envelope, phone_source,
          is_owner, is_verified, role, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?)
        """,
        (
            account_uuid, public_id, account_uuid + "-login", "Test " + public_id,
            "opaque-registration", '{"version":1}', '{"version":1}', '{"version":1}',
            is_owner, is_owner, "owner" if owner else "user", 1_800_000_000_000,
        ),
    )

account("owner-account", "483920175")
account("user-account", "123456789")
account("target-account", "223456789")

# The platform owner is a normal nine-digit account with a separate, one-time owner grant.
connection.execute(
    """
    INSERT INTO account_admin_roles (
      account_uuid, role, granted_by_account_uuid, created_at, updated_at
    ) VALUES ('owner-account', 'owner', NULL, 5, 5)
    """
)
assert connection.execute(
    "SELECT role, granted_by_account_uuid FROM account_admin_roles WHERE account_uuid = 'owner-account'"
).fetchone() == ("owner", None)

# The role grant is mirrored into an independent principal with no SKY account fields.
admin = connection.execute(
    """
    SELECT admin_id, opaque_user_identifier, login_digest,
           opaque_registration_record, display_name, role
    FROM admin_principals WHERE admin_id = 'owner-account'
    """
).fetchone()
assert admin == (
    "owner-account", "owner-account", "owner-account-login",
    "opaque-registration", "Test 483920175", "owner",
)
admin_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(admin_principals)")
}
assert "public_id" not in admin_columns and "account_uuid" not in admin_columns

# Admin and messenger sessions are stored separately and can coexist.
connection.execute(
    "INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at) VALUES ('user-session', 'owner-account', 1, 999999)"
)
connection.execute(
    "INSERT INTO admin_sessions (token_hash, admin_id, created_at, expires_at) VALUES ('admin-session', 'owner-account', 1, 999999)"
)
assert connection.execute("SELECT COUNT(*) FROM sessions WHERE token_hash = 'user-session'").fetchone() == (1,)
assert connection.execute("SELECT COUNT(*) FROM admin_sessions WHERE token_hash = 'admin-session'").fetchone() == (1,)

# Owner can assign a scoped role; role is not stored in the account's owner/user invariant.
connection.execute(
    """
    INSERT INTO account_admin_roles (
      account_uuid, role, granted_by_account_uuid, created_at, updated_at
    ) VALUES ('user-account', 'moderator', 'owner-account', 10, 10)
    """
)
assert connection.execute(
    "SELECT role FROM account_admin_roles WHERE account_uuid = 'user-account'"
).fetchone() == ("moderator",)

# A second migration pass models roles granted after the independent principal
# table exists. Messenger sessions are revoked, while the independent admin
# session remains valid and is not tied to account_devices or MLS state.
connection.execute(
    "INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at) VALUES ('moderator-user-session', 'user-account', 2, 999999)"
)
connection.execute(
    "INSERT INTO admin_sessions (token_hash, admin_id, created_at, expires_at) VALUES ('moderator-admin-session', 'user-account', 2, 999999)"
)
connection.executescript(
    (root / "migrations" / "0025_retire_legacy_admin_user_sessions.sql").read_text(encoding="utf-8")
)
assert connection.execute(
    "SELECT status, reason FROM account_controls WHERE account_uuid = 'owner-account'"
).fetchone() == ("banned", "administrative_identity_migrated")
assert connection.execute(
    "SELECT status, reason FROM account_controls WHERE account_uuid = 'user-account'"
).fetchone() == ("banned", "administrative_identity_migrated")
assert connection.execute(
    "SELECT COUNT(*) FROM sessions WHERE account_uuid IN ('owner-account', 'user-account')"
).fetchone() == (0,)
assert connection.execute(
    "SELECT COUNT(*) FROM admin_sessions WHERE token_hash IN ('admin-session', 'moderator-admin-session')"
).fetchone() == (2,)

# Legacy admin devices are revoked while their records and messenger history stay stored.
for device_uuid, account_uuid in (
    ("40000000-0000-4000-8000-000000000011", "owner-account"),
    ("40000000-0000-4000-8000-000000000012", "user-account"),
):
    # Both signing fields are unique per account and must be 43-character
    # base64url-like fixtures. Give each legacy device its own deterministic
    # values instead of reusing the same public key and fingerprint.
    device_bytes = device_uuid.replace("-", "")
    device_public_key = "A" + (device_bytes * 2)[:42]
    device_fingerprint = "B" + (device_bytes * 2)[:42]
    connection.execute(
        """
        INSERT INTO account_devices (
          device_uuid, account_uuid, signing_public_key,
          signing_key_fingerprint, created_at, last_seen_at
        ) VALUES (?, ?, ?, ?, 1, 1)
        """,
        (device_uuid, account_uuid, device_public_key, device_fingerprint),
    )

# 0027 removes legacy role-sync triggers and blocks old shadow messenger identities.
connection.executescript(
    (root / "migrations" / "0027_admin_identity_isolation.sql").read_text(encoding="utf-8")
)
assert connection.execute(
    "SELECT COUNT(*) FROM accounts WHERE account_uuid IN ('owner-account', 'user-account')"
).fetchone() == (2,)
assert connection.execute(
    "SELECT COUNT(*) FROM sessions WHERE account_uuid IN ('owner-account', 'user-account')"
).fetchone() == (0,)
assert connection.execute(
    "SELECT COUNT(*) FROM admin_sessions WHERE token_hash IN ('admin-session', 'moderator-admin-session')"
).fetchone() == (2,)
assert connection.execute(
    "SELECT COUNT(*) FROM account_devices WHERE account_uuid IN ('owner-account', 'user-account') AND revoked_at IS NOT NULL"
).fetchone() == (2,)
assert connection.execute(
    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'account_admin_roles_sync_admin_%'"
).fetchone() == (0,)
assert connection.execute(
    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'admin_principals_single_active_owner'"
).fetchone() == (1,)

# A future legacy role assignment must not produce an admin principal.
connection.execute(
    """
    INSERT INTO account_admin_roles (
      account_uuid, role, granted_by_account_uuid, created_at, updated_at
    ) VALUES ('target-account', 'support', 'owner-account', 11, 11)
    """
)
assert connection.execute(
    "SELECT COUNT(*) FROM admin_principals WHERE opaque_user_identifier = 'target-account'"
).fetchone() == (0,)

# Legacy admin device credentials are revoked, but rows and user history remain.
# Use distinct device UUIDs: the earlier migration pass deliberately preserved
# the first pair of legacy device rows.
for device_uuid, account_uuid in (
    ("40000000-0000-4000-8000-000000000013", "owner-account"),
    ("40000000-0000-4000-8000-000000000014", "user-account"),
):
    device_bytes = device_uuid.replace("-", "")
    device_public_key = "A" + (device_bytes * 2)[:42]
    device_fingerprint = "B" + (device_bytes * 2)[:42]
    connection.execute(
        """
        INSERT INTO account_devices (
          device_uuid, account_uuid, signing_public_key,
          signing_key_fingerprint, created_at, last_seen_at
        ) VALUES (?, ?, ?, ?, 1, 1)
        """,
        (device_uuid, account_uuid, device_public_key, device_fingerprint),
    )

# 0027 removes the legacy role-sync triggers and locks only the shadow messenger rows.
connection.executescript(
    (root / "migrations" / "0027_admin_identity_isolation.sql").read_text(encoding="utf-8")
)
assert connection.execute(
    "SELECT COUNT(*) FROM accounts WHERE account_uuid IN ('owner-account', 'user-account')"
).fetchone() == (2,)
assert connection.execute(
    "SELECT COUNT(*) FROM sessions WHERE account_uuid IN ('owner-account', 'user-account')"
).fetchone() == (0,)
assert connection.execute(
    "SELECT COUNT(*) FROM admin_sessions WHERE token_hash IN ('admin-session', 'moderator-admin-session')"
).fetchone() == (2,)
assert connection.execute(
    "SELECT COUNT(*) FROM account_devices WHERE account_uuid IN ('owner-account', 'user-account') AND revoked_at IS NOT NULL"
).fetchone() == (2,)
assert connection.execute(
    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'account_admin_roles_sync_admin_%'"
).fetchone() == (0,)
assert connection.execute(
    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'admin_principals_single_active_owner'"
).fetchone() == (1,)

# A future role change on a user row cannot silently promote it into the admin plane.
connection.execute(
    """
    INSERT INTO account_admin_roles (
      account_uuid, role, granted_by_account_uuid, created_at, updated_at
    ) VALUES ('target-account', 'support', 'owner-account', 11, 11)
    """
)
assert connection.execute(
    "SELECT COUNT(*) FROM admin_principals WHERE opaque_user_identifier = 'target-account'"
).fetchone() == (0,)

# Restriction records support permanent and temporary suspension/ban.
connection.execute(
    """
    INSERT INTO account_controls (
      account_uuid, status, reason, expires_at, updated_by_account_uuid, updated_at
    ) VALUES ('target-account', 'banned', 'test abuse', NULL, 'owner-account', 20)
    """
)
assert connection.execute(
    "SELECT status, reason FROM account_controls WHERE account_uuid = 'target-account'"
).fetchone() == ("banned", "test abuse")
connection.execute("DELETE FROM account_controls WHERE account_uuid = 'target-account'")

# A report can be submitted by one account against another.
connection.execute(
    """
    INSERT INTO abuse_reports (
      report_uuid, reporter_account_uuid, target_account_uuid, category,
      details, status, created_at, updated_at
    ) VALUES (
      '20000000-0000-4000-8000-000000000001',
      'owner-account', 'target-account', 'spam',
      'Repeated unsolicited messages', 'new', 30, 30
    )
    """
)
assert connection.execute(
    "SELECT status FROM abuse_reports WHERE report_uuid = '20000000-0000-4000-8000-000000000001'"
).fetchone() == ("new",)

# Audit events are linked to a real actor account.
connection.execute(
    """
    INSERT INTO admin_audit_log (
      actor_account_uuid, action, target_type, target_id, details_json, created_at
    ) VALUES ('owner-account', 'user.banned', 'account', 'user-account', '{}', 40)
    """
)
assert connection.execute("SELECT COUNT(*) FROM admin_audit_log").fetchone() == (1,)

connection.execute(
    """
    INSERT INTO admin_identity_audit_log (
      actor_admin_id, action, target_type, target_id, details_json, created_at
    ) VALUES ('owner-account', 'user.verified', 'account', 'user-account', '{}', 41)
    """
)
assert connection.execute("SELECT actor_admin_id FROM admin_identity_audit_log").fetchone() == ("owner-account",)

# A newly registered administrator is a standalone principal. It has a random
# OPAQUE identifier and creates no account row, messenger session or device.
connection.execute(
    """
    INSERT INTO admin_registration_invites (
      invite_token_hash, admin_id, opaque_user_identifier, login_digest,
      display_name, role, created_by_admin_id, created_at, expires_at
    ) VALUES (
      'invite-token-digest', 'independent-admin-id', 'opaque-admin-identity',
      'independent-admin-login-digest', 'Independent Admin', 'support',
      'owner-account', 70, 999999
    )
    """
)
connection.execute(
    """
    INSERT INTO admin_principals (
      admin_id, opaque_user_identifier, login_digest, opaque_registration_record,
      display_name, role, created_at
    )
    SELECT admin_id, opaque_user_identifier, login_digest, 'opaque-admin-record',
      display_name, role, created_at
    FROM admin_registration_invites WHERE invite_token_hash = 'invite-token-digest'
    """
)
connection.execute(
    "INSERT INTO admin_sessions (token_hash, admin_id, created_at, expires_at) VALUES ('independent-admin-session', 'independent-admin-id', 71, 999999)"
)
connection.execute("DELETE FROM admin_registration_invites WHERE invite_token_hash = 'invite-token-digest'")
assert connection.execute(
    "SELECT opaque_user_identifier, role FROM admin_principals WHERE admin_id = 'independent-admin-id'"
).fetchone() == ("opaque-admin-identity", "support")
assert connection.execute(
    "SELECT COUNT(*) FROM accounts WHERE account_uuid = 'independent-admin-id'"
).fetchone() == (0,)
assert connection.execute(
    "SELECT COUNT(*) FROM account_devices WHERE account_uuid = 'independent-admin-id'"
).fetchone() == (0,)
assert connection.execute(
    "SELECT COUNT(*) FROM sessions WHERE account_uuid = 'independent-admin-id'"
).fetchone() == (0,)
assert connection.execute(
    "SELECT COUNT(*) FROM admin_sessions WHERE token_hash = 'independent-admin-session'"
).fetchone() == (1,)

# Bot tokens are represented only by a digest. New bots are disabled by default.
connection.execute(
    """
    INSERT INTO managed_bots (
      bot_uuid, bot_id, display_name, description, token_digest,
      created_by_account_uuid, created_at, updated_at
    ) VALUES (
      '30000000-0000-4000-8000-000000000001',
      'skybot_abcdef123456', 'Helper', 'Test bot', 'digest-only',
      'owner-account', 50, 50
    )
    """
)
assert connection.execute(
    "SELECT status, token_digest FROM managed_bots WHERE bot_id = 'skybot_abcdef123456'"
).fetchone() == ("disabled", "digest-only")

# Changing SKY ID preserves the old value as an alias, preventing reuse.
connection.execute(
    """
    INSERT INTO account_public_id_aliases (alias_public_id, account_uuid, created_at)
    VALUES ('123456789', 'user-account', 60)
    """
)
connection.execute("UPDATE accounts SET public_id = '987654321' WHERE account_uuid = 'user-account'")
assert connection.execute(
    """
    SELECT account_uuid FROM account_public_id_aliases WHERE alias_public_id = '123456789'
    """
).fetchone() == ("user-account",)

# Prior SKY IDs are no longer public lookup keys; the account UUID remains stable.
assert connection.execute(
    "SELECT account_uuid FROM accounts WHERE public_id = '123456789'"
).fetchone() is None
assert connection.execute(
    "SELECT account_uuid FROM accounts WHERE public_id = '987654321'"
).fetchone() == ("user-account",)

try:
    connection.execute(
        "INSERT INTO account_public_id_aliases (alias_public_id, account_uuid, created_at) VALUES ('987654321', 'owner-account', 70)"
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("An alias must not collide with another account's current SKY ID")

try:
    connection.execute("UPDATE accounts SET public_id = '123456789' WHERE account_uuid = 'owner-account'")
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A current SKY ID must not collide with another account's preserved alias")

# A session bound to a revoked device is automatically deleted by migration 0012.
connection.execute(
    """
    INSERT INTO account_devices (
      device_uuid, account_uuid, signing_public_key,
      signing_key_fingerprint, created_at, last_seen_at
    ) VALUES (
      '40000000-0000-4000-8000-000000000001',
      'target-account', 'A' || printf('%042d', 0),
      'B' || printf('%042d', 0), 1, 1
    )
    """
)
connection.execute(
    """
    INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at, device_uuid)
    VALUES ('session-hash', 'target-account', 1, 999999, '40000000-0000-4000-8000-000000000001')
    """
)
connection.execute(
    "UPDATE account_devices SET revoked_at = 2 WHERE device_uuid = '40000000-0000-4000-8000-000000000001'"
)
assert connection.execute("SELECT COUNT(*) FROM sessions WHERE token_hash = 'session-hash'").fetchone() == (0,)

# Runtime statistics store aggregate values only, never HTTP or message payloads.
connection.execute(
    """
    INSERT INTO runtime_usage_hourly (
      hour_start, requests, http_request_bytes, http_response_bytes,
      websocket_in_bytes, websocket_out_bytes, client_errors, server_errors,
      duration_ms_total, duration_ms_max, updated_at
    ) VALUES (1800000000000, 4, 100, 250, 30, 60, 1, 0, 80, 35, 1800000000100)
    """
)
assert connection.execute(
    "SELECT requests, http_request_bytes, http_response_bytes FROM runtime_usage_hourly"
).fetchone() == (4, 100, 250)

print("SKY admin console, ID rotation and runtime usage migration checks passed.")

#!/usr/bin/env python3
"""Validate the SKY D1 migration against SQLite's constraints and triggers."""

from pathlib import Path
import sqlite3

migration_path = Path(__file__).resolve().parents[1] / "migrations" / "0001_auth.sql"
sql = migration_path.read_text(encoding="utf-8")

connection = sqlite3.connect(":memory:")
connection.execute("PRAGMA foreign_keys = ON")
connection.executescript(sql)


def insert_account(
    account_uuid: str,
    public_id: str,
    login_digest: str,
    *,
    is_owner: int = 0,
    is_verified: int = 0,
    role: str = "user",
) -> None:
    connection.execute(
        """
        INSERT INTO accounts (
            account_uuid, public_id, login_digest, display_name,
            opaque_registration_record, password_key_envelope,
            recovery_key_envelope, private_profile_envelope,
            phone_source, is_owner, is_verified, role, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            account_uuid,
            public_id,
            login_digest,
            "Test User",
            "opaque-registration-record",
            '{"version":1}',
            '{"version":1}',
            '{"version":1}',
            "manual",
            is_owner,
            is_verified,
            role,
            1_800_000_000_000,
        ),
    )


columns = {
    row[1] for row in connection.execute("PRAGMA table_info(accounts)").fetchall()
}
assert "phone" not in columns
assert "phone_number" not in columns
assert "private_profile_envelope" in columns
assert "recovery_key_envelope" in columns
assert "recovery_public_key" not in columns

state = connection.execute(
    "SELECT owner_claimed FROM system_state WHERE id = 1"
).fetchone()
assert state == (0,)

insert_account(
    "owner-account",
    "1",
    "owner-login-hmac",
    is_owner=1,
    is_verified=1,
    role="owner",
)
state = connection.execute(
    "SELECT owner_claimed FROM system_state WHERE id = 1"
).fetchone()
assert state == (1,), "Owner insert trigger must permanently claim owner slot"

insert_account(
    "regular-account",
    "483920175",
    "regular-login-hmac",
)
assert connection.execute(
    "SELECT COUNT(*) FROM accounts"
).fetchone() == (2,)

try:
    insert_account("bad-id-account", "12345678", "bad-login-hmac")
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Eight-digit public IDs must be rejected")

try:
    insert_account(
        "second-owner",
        "2",
        "second-owner-login",
        is_owner=1,
        is_verified=1,
        role="owner",
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A second owner must be rejected")

try:
    connection.execute(
        "INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at) "
        "VALUES (?, ?, ?, ?)",
        ("invalid-session", "missing-account", 1, 2),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Sessions must reference an existing account")

# Dummy OPAQUE challenges intentionally do not reference the accounts table.
connection.execute(
    """
    INSERT INTO login_challenges (
        login_id_hash, account_uuid, server_login_state,
        is_dummy, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("dummy-login-hash", "sky-opaque-dummy-login-v1", "opaque-state", 1, 1, 2),
)

print("SKY D1 migration checks passed.")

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

# Successful OPAQUE login challenges are claimed only once. This mirrors the
# ordered statements executed by D1Database.batch(), which runs atomically.
challenge_now = 1_800_000_000_000
connection.execute(
    """
    INSERT INTO login_challenges (
        login_id_hash, account_uuid, server_login_state,
        is_dummy, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("single-use-login", "regular-account", "opaque-state", 0, challenge_now, challenge_now + 60_000),
)
connection.commit()


def consume_login_challenge(login_hash: str, token_hash: str, now: int) -> tuple[int, int]:
    connection.execute("BEGIN")
    try:
        claimed = connection.execute(
            """
            UPDATE login_challenges
            SET expires_at = 0
            WHERE login_id_hash = ? AND expires_at > ?
            """,
            (login_hash, now),
        ).rowcount
        created = connection.execute(
            """
            INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at)
            SELECT ?, ?, ?, ?
            WHERE EXISTS (
                SELECT 1 FROM login_challenges
                WHERE login_id_hash = ? AND expires_at = 0
            )
            """,
            (token_hash, "regular-account", now, now + 1_209_600_000, login_hash),
        ).rowcount
        connection.execute(
            "DELETE FROM login_challenges WHERE login_id_hash = ? AND expires_at = 0",
            (login_hash,),
        )
        connection.commit()
        return claimed, created
    except Exception:
        connection.rollback()
        raise


first_claim = consume_login_challenge("single-use-login", "login-session-one", challenge_now)
replay_claim = consume_login_challenge("single-use-login", "login-session-two", challenge_now)
assert first_claim == (1, 1), "The first login request must claim the challenge and create one session"
assert replay_claim == (0, 0), "A replay must neither claim the challenge nor create a second session"
assert connection.execute(
    "SELECT COUNT(*) FROM sessions WHERE account_uuid = ?",
    ("regular-account",),
).fetchone() == (1,), "A single login challenge must create exactly one session"

connection.execute(
    """
    INSERT INTO login_challenges (
        login_id_hash, account_uuid, server_login_state,
        is_dummy, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("expired-login", "regular-account", "opaque-state", 0, challenge_now - 60_000, challenge_now - 1),
)
connection.commit()
expired_claim = consume_login_challenge("expired-login", "expired-login-session", challenge_now)
assert expired_claim == (0, 0), "An expired login challenge must not create a session"

print("SKY login challenge single-use checks passed.")

# Apply the private-messaging migration against the same SQLite fixture.
messaging_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0002_private_messaging.sql"
).read_text(encoding="utf-8")
connection.executescript(messaging_sql)

message_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(encrypted_messages)").fetchall()
}
assert "envelope_json" in message_columns
assert "plaintext_body" not in message_columns
assert "message_text" not in message_columns

connection.execute(
    """
    INSERT INTO contact_requests (
        requester_uuid, recipient_uuid, status, created_at, updated_at
    ) VALUES (?, ?, 'accepted', ?, ?)
    """,
    ("owner-account", "regular-account", challenge_now, challenge_now),
)
connection.execute(
    """
    INSERT INTO conversations (
        conversation_uuid, kind, direct_key, created_by, created_at
    ) VALUES (?, 'direct', ?, ?, ?)
    """,
    ("direct-conversation", "owner-account:regular-account:mls-schema-test", "owner-account", challenge_now),
)
connection.executemany(
    """
    INSERT INTO conversation_members (conversation_uuid, account_uuid, joined_at)
    VALUES (?, ?, ?)
    """,
    [
        ("direct-conversation", "owner-account", challenge_now),
        ("direct-conversation", "regular-account", challenge_now),
    ],
)
connection.execute(
    """
    INSERT INTO encrypted_messages (
        message_uuid, conversation_uuid, sender_uuid, client_message_id,
        envelope_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    (
        "message-one",
        "direct-conversation",
        "owner-account",
        "client-message-one",
        '{"version":1,"ciphertext":"opaque-ciphertext"}',
        challenge_now,
    ),
)
assert connection.execute(
    "SELECT COUNT(*) FROM encrypted_messages WHERE conversation_uuid = ?",
    ("direct-conversation",),
).fetchone() == (1,)

# A receipt is created for the recipient only; delivery and read are monotonic.
connection.execute(
    "INSERT INTO message_receipts (message_uuid, account_uuid) VALUES (?, ?)",
    ("message-one", "regular-account"),
)
assert connection.execute(
    "SELECT COUNT(*) FROM message_receipts WHERE message_uuid = ?",
    ("message-one",),
).fetchone() == (1,), "Only the other conversation member receives a receipt row"
connection.execute(
    "UPDATE message_receipts SET delivered_at = ? WHERE message_uuid = ?",
    (challenge_now + 1, "message-one"),
)
connection.execute(
    "UPDATE message_receipts SET read_at = COALESCE(read_at, ?) WHERE message_uuid = ?",
    (challenge_now + 2, "message-one"),
)
receipt_state = connection.execute(
    "SELECT COUNT(*), SUM(delivered_at IS NOT NULL), SUM(read_at IS NOT NULL) "
    "FROM message_receipts WHERE message_uuid = ?",
    ("message-one",),
).fetchone()
assert receipt_state == (1, 1, 1), "Delivery and read states must be recorded for the recipient"

# The message-history projection exposes aggregate states without recipient identifiers.
projected_receipts = connection.execute(
    """
    SELECT
      (SELECT COUNT(*) FROM message_receipts r
        WHERE r.message_uuid = encrypted_messages.message_uuid
          AND r.delivered_at IS NOT NULL) AS delivered_count,
      (SELECT COUNT(*) FROM message_receipts r
        WHERE r.message_uuid = encrypted_messages.message_uuid
          AND r.read_at IS NOT NULL) AS read_count
    FROM encrypted_messages
    WHERE message_uuid = ?
    """,
    ("message-one",),
).fetchone()
assert projected_receipts == (1, 1), "Message history must return delivery and read aggregates"

try:
    connection.execute(
        """
        INSERT INTO encrypted_messages (
            message_uuid, conversation_uuid, sender_uuid, client_message_id,
            envelope_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        """,
        (
            "message-two",
            "direct-conversation",
            "owner-account",
            "client-message-one",
            '{"version":1,"ciphertext":"other"}',
            challenge_now,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A sender must not reuse a client message id")

try:
    connection.execute(
        """
        INSERT INTO conversation_members (conversation_uuid, account_uuid, joined_at)
        VALUES (?, ?, ?)
        """,
        ("direct-conversation", "missing-account", challenge_now),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Conversation members must reference existing accounts")

print("SKY encrypted messaging schema checks passed.")



# Apply the device-identity migration after the authentication and messaging schemas.
device_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0003_device_identities.sql"
).read_text(encoding="utf-8")
connection.executescript(device_sql)

device_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(account_devices)").fetchall()
}
assert "signing_public_key" in device_columns
assert "signing_key_fingerprint" in device_columns
assert "private_key" not in device_columns
assert "private_key_material" not in device_columns

# Device identity rows contain only public key material and are account-scoped.
connection.execute(
    """
    INSERT INTO account_devices (
        device_uuid, account_uuid, signing_public_key,
        signing_key_fingerprint, created_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    (
        "device-owner-one",
        "owner-account",
        "A" * 43,
        "B" * 43,
        challenge_now,
        challenge_now,
    ),
)
assert connection.execute(
    "SELECT account_uuid, revoked_at FROM account_devices WHERE device_uuid = ?",
    ("device-owner-one",),
).fetchone() == ("owner-account", None)

# The same public key cannot be registered twice for one account, and its
# fingerprint cannot be claimed by another account.
for values in [
    ("device-owner-duplicate", "owner-account", "A" * 43, "C" * 43),
    ("device-user-key-collision", "regular-account", "D" * 43, "B" * 43),
]:
    try:
        connection.execute(
            """
            INSERT INTO account_devices (
                device_uuid, account_uuid, signing_public_key,
                signing_key_fingerprint, created_at, last_seen_at
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            (*values, challenge_now, challenge_now),
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("Duplicate device public keys and fingerprints must be rejected")

try:
    connection.execute(
        """
        INSERT INTO account_devices (
            device_uuid, account_uuid, signing_public_key,
            signing_key_fingerprint, created_at, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        """,
        ("device-bad-key", "owner-account", "short", "E" * 43, challenge_now, challenge_now),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Device public keys must use the fixed 32-byte base64url encoding")

try:
    connection.execute(
        """
        INSERT INTO account_devices (
            device_uuid, account_uuid, signing_public_key,
            signing_key_fingerprint, created_at, last_seen_at, revoked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "device-bad-revocation",
            "owner-account",
            "F" * 43,
            "G" * 43,
            challenge_now,
            challenge_now,
            challenge_now - 1,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A device cannot be revoked before it was created")

connection.execute(
    """
    INSERT INTO device_registration_challenges (
        challenge_hash, account_uuid, challenge, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?)
    """,
    ("H" * 43, "regular-account", "I" * 43, challenge_now, challenge_now + 300_000),
)
assert connection.execute(
    """
    SELECT account_uuid, challenge, expires_at
    FROM device_registration_challenges WHERE challenge_hash = ?
    """,
    ("H" * 43,),
).fetchone() == ("regular-account", "I" * 43, challenge_now + 300_000)

try:
    connection.execute(
        """
        INSERT INTO device_registration_challenges (
            challenge_hash, account_uuid, challenge, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?)
        """,
        ("J" * 43, "missing-account", "K" * 43, challenge_now, challenge_now + 300_000),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Device registration challenges must reference an account")

print("SKY per-device public identity schema checks passed.")


# Apply the opaque MLS transport migration after auth, messaging and device schemas.
mls_transport_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0004_mls_transport.sql"
).read_text(encoding="utf-8")
connection.executescript(mls_transport_sql)

mls_commit_exclusion_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0005_mls_commit_delivery_exclusions.sql"
).read_text(encoding="utf-8")
connection.executescript(mls_commit_exclusion_sql)

recovery_auth_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0006_recovery_auth.sql"
).read_text(encoding="utf-8")
connection.executescript(recovery_auth_sql)

recovery_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(accounts)").fetchall()
}
assert "recovery_public_key" in recovery_columns
assert connection.execute(
    "SELECT recovery_public_key FROM accounts WHERE account_uuid = ?",
    ("owner-account",),
).fetchone() == (None,), "Pre-existing accounts must remain unenrolled instead of receiving fabricated recovery keys"

# New accounts store only a fixed-size public key; the field is unique and nullable
# so pre-migration accounts can enroll after local phrase verification.
connection.execute(
    "UPDATE accounts SET recovery_public_key = ? WHERE account_uuid = ?",
    ("R" * 43, "owner-account"),
)
connection.execute(
    "UPDATE accounts SET recovery_public_key = ? WHERE account_uuid = ?",
    ("S" * 43, "regular-account"),
)
assert connection.execute(
    "SELECT recovery_public_key FROM accounts WHERE account_uuid = ?",
    ("owner-account",),
).fetchone() == ("R" * 43,)

try:
    connection.execute(
        "UPDATE accounts SET recovery_public_key = ? WHERE account_uuid = ?",
        ("R" * 43, "regular-account"),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A recovery public key must not be shared by multiple accounts")

try:
    connection.execute(
        "UPDATE accounts SET recovery_public_key = ? WHERE account_uuid = ?",
        ("short", "regular-account"),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Recovery public keys must use the fixed 32-byte base64url encoding")

# Dummy recovery challenges deliberately have no account foreign key, preserving
# an identical start response for unknown logins and legacy accounts without a key.
connection.execute(
    """
    INSERT INTO recovery_challenges (
        challenge_id_hash, account_uuid, challenge_nonce, is_dummy,
        created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("D" * 43, "sky-recovery-dummy-v1", "E" * 43, 1, challenge_now, challenge_now + 300_000),
)
assert connection.execute(
    "SELECT is_dummy FROM recovery_challenges WHERE challenge_id_hash = ?",
    ("D" * 43,),
).fetchone() == (1,)

connection.execute(
    """
    INSERT INTO recovery_challenges (
        challenge_id_hash, account_uuid, challenge_nonce, is_dummy,
        created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("F" * 43, "owner-account", "G" * 43, 0, challenge_now, challenge_now + 300_000),
)
connection.commit()


def consume_recovery_challenge(
    challenge_hash: str,
    token_hash: str,
    account_uuid: str,
    recovery_public_key: str,
    now: int,
) -> tuple[int, int]:
    connection.execute("BEGIN")
    try:
        claimed = connection.execute(
            """
            UPDATE recovery_challenges
            SET consumed_at = ?
            WHERE challenge_id_hash = ?
              AND account_uuid = ?
              AND is_dummy = 0
              AND consumed_at IS NULL
              AND expires_at > ?
              AND EXISTS (
                SELECT 1 FROM accounts
                WHERE accounts.account_uuid = recovery_challenges.account_uuid
                  AND accounts.recovery_public_key = ?
              )
            """,
            (now, challenge_hash, account_uuid, now, recovery_public_key),
        ).rowcount
        created = connection.execute(
            """
            INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at)
            SELECT ?, accounts.account_uuid, ?, ?
            FROM accounts
            WHERE accounts.account_uuid = ?
              AND accounts.recovery_public_key = ?
              AND EXISTS (
                SELECT 1 FROM recovery_challenges
                WHERE challenge_id_hash = ?
                  AND account_uuid = ?
                  AND is_dummy = 0
                  AND consumed_at = ?
              )
            """,
            (
                token_hash,
                now,
                now + 1_209_600_000,
                account_uuid,
                recovery_public_key,
                challenge_hash,
                account_uuid,
                now,
            ),
        ).rowcount
        connection.execute(
            "DELETE FROM recovery_challenges WHERE challenge_id_hash = ? AND consumed_at = ?",
            (challenge_hash, now),
        )
        connection.commit()
        return claimed, created
    except Exception:
        connection.rollback()
        raise


first_recovery = consume_recovery_challenge(
    "F" * 43, "recovery-session-one", "owner-account", "R" * 43, challenge_now
)
replayed_recovery = consume_recovery_challenge(
    "F" * 43, "recovery-session-two", "owner-account", "R" * 43, challenge_now
)
assert first_recovery == (1, 1), "A valid recovery challenge must create one session"
assert replayed_recovery == (0, 0), "A recovery challenge must be single-use"
assert connection.execute(
    "SELECT COUNT(*) FROM sessions WHERE token_hash LIKE 'recovery-session-%'"
).fetchone() == (1,), "A recovery challenge must never create two sessions"

connection.execute(
    """
    INSERT INTO recovery_challenges (
        challenge_id_hash, account_uuid, challenge_nonce, is_dummy,
        created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("H" * 43, "owner-account", "I" * 43, 0, challenge_now - 300_000, challenge_now - 1),
)
connection.commit()
expired_recovery = consume_recovery_challenge(
    "H" * 43, "expired-recovery-session", "owner-account", "R" * 43, challenge_now
)
assert expired_recovery == (0, 0), "An expired recovery challenge must not create a session"

# Existing users remain valid accounts after the recovery-key migration.
# This account deliberately starts with a NULL recovery_public_key.
insert_account(
    "legacy-recovery-account",
    "948271635",
    "legacy-recovery-login-hmac",
)

connection.execute(
    """
    INSERT INTO recovery_challenges (
        challenge_id_hash, account_uuid, challenge_nonce, is_dummy,
        created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("J" * 43, "legacy-recovery-account", "K" * 43, 0, challenge_now, challenge_now + 300_000),
)
connection.commit()
legacy_recovery = consume_recovery_challenge(
    "J" * 43, "legacy-recovery-session", "legacy-recovery-account", "L" * 43, challenge_now
)
assert legacy_recovery == (0, 0), "An unenrolled legacy account must not recover with a fabricated key"

print("SKY recovery public key and single-use challenge schema checks passed.")

enrollment_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0007_recovery_enrollment_challenges.sql"
).read_text(encoding="utf-8")
connection.executescript(enrollment_sql)

enrollment_session_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0008_recovery_enrollment_session_binding.sql"
).read_text(encoding="utf-8")
connection.executescript(enrollment_session_sql)

enrollment_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(recovery_enrollment_challenges)").fetchall()
}
assert {
    "enrollment_id_hash",
    "account_uuid",
    "challenge_nonce",
    "created_at",
    "expires_at",
    "consumed_at",
    "session_token_hash",
}.issubset(enrollment_columns)

# A legacy account with no verifier can obtain a challenge only after a recent
# authenticated session; the migration keeps the challenge account-bound.
connection.execute(
    "INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at) VALUES (?, ?, ?, ?)",
    ("Z" * 43, "legacy-recovery-account", challenge_now, challenge_now + 600_000),
)
connection.execute(
    """
    INSERT INTO recovery_enrollment_challenges (
        enrollment_id_hash, account_uuid, challenge_nonce, created_at, expires_at, session_token_hash
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("M" * 43, "legacy-recovery-account", "N" * 43, challenge_now, challenge_now + 300_000, "Z" * 43),
)
connection.commit()

# The challenge must be claimed once, then may set only a NULL public key.
connection.execute("BEGIN")
enrollment_claimed = connection.execute(
    """
    UPDATE recovery_enrollment_challenges
    SET consumed_at = ?
    WHERE enrollment_id_hash = ?
      AND account_uuid = ?
      AND consumed_at IS NULL
      AND expires_at > ?
      AND session_token_hash = ?
      AND EXISTS (
        SELECT 1 FROM sessions
        WHERE sessions.account_uuid = recovery_enrollment_challenges.account_uuid
          AND sessions.token_hash = ?
          AND sessions.created_at >= ?
          AND sessions.expires_at > ?
      )
    """,
    (
        challenge_now,
        "M" * 43,
        "legacy-recovery-account",
        challenge_now,
        "Z" * 43,
        "Z" * 43,
        challenge_now - 600_000,
        challenge_now,
    ),
).rowcount
enrolled = connection.execute(
    """
    UPDATE accounts
    SET recovery_public_key = ?
    WHERE account_uuid = ?
      AND recovery_public_key IS NULL
      AND EXISTS (
        SELECT 1 FROM recovery_enrollment_challenges
        WHERE enrollment_id_hash = ?
          AND account_uuid = ?
          AND consumed_at = ?
      )
    """,
    ("M" * 43, "legacy-recovery-account", "M" * 43, "legacy-recovery-account", challenge_now),
).rowcount
connection.execute(
    "DELETE FROM recovery_enrollment_challenges WHERE enrollment_id_hash = ? AND consumed_at = ?",
    ("M" * 43, challenge_now),
)
connection.commit()
assert (enrollment_claimed, enrolled) == (1, 1)

# A challenge requested by one cookie cannot be completed by a second cookie
# belonging to the same account.
connection.execute(
    """
    INSERT INTO recovery_enrollment_challenges (
        enrollment_id_hash, account_uuid, challenge_nonce, created_at, expires_at, session_token_hash
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("W" * 43, "legacy-recovery-account", "X" * 43, challenge_now, challenge_now + 300_000, "Z" * 43),
)
connection.commit()
wrong_cookie_claim = connection.execute(
    """
    UPDATE recovery_enrollment_challenges
    SET consumed_at = ?
    WHERE enrollment_id_hash = ?
      AND account_uuid = ?
      AND session_token_hash = ?
      AND consumed_at IS NULL
      AND expires_at > ?
    """,
    (challenge_now + 1, "W" * 43, "legacy-recovery-account", "Y" * 43, challenge_now + 1),
).rowcount
assert wrong_cookie_claim == 0, "A session-bound enrollment challenge must reject a different cookie"

connection.execute(
    "DELETE FROM recovery_enrollment_challenges WHERE enrollment_id_hash = ?",
    ("W" * 43,),
)
connection.commit()

assert connection.execute(
    "SELECT recovery_public_key FROM accounts WHERE account_uuid = ?",
    ("legacy-recovery-account",),
).fetchone() == ("M" * 43,)

# Replay cannot claim the removed challenge or overwrite an already enrolled key.
connection.execute("BEGIN")
replayed_enrollment = connection.execute(
    """
    UPDATE recovery_enrollment_challenges
    SET consumed_at = ?
    WHERE enrollment_id_hash = ? AND account_uuid = ?
      AND consumed_at IS NULL AND expires_at > ?
    """,
    (challenge_now + 1, "M" * 43, "legacy-recovery-account", challenge_now + 1),
).rowcount
overwrite = connection.execute(
    "UPDATE accounts SET recovery_public_key = ? WHERE account_uuid = ? AND recovery_public_key IS NULL",
    ("O" * 43, "legacy-recovery-account"),
).rowcount
connection.rollback()
assert (replayed_enrollment, overwrite) == (0, 0), "Enrollment challenge must be single-use and key must be immutable"

# Enrollment challenges are account-bound and have a maximum five-minute TTL.
try:
    connection.execute(
        """
        INSERT INTO recovery_enrollment_challenges (
            enrollment_id_hash, account_uuid, challenge_nonce, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?)
        """,
        ("P" * 43, "missing-account", "Q" * 43, challenge_now, challenge_now + 300_001),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Enrollment challenge must reference an existing account and respect its TTL")

print("SKY session-bound recovery enrollment challenge checks passed.")

key_package_columns = {
    row[1]: row[2] for row in connection.execute("PRAGMA table_info(mls_key_packages)").fetchall()
}
delivery_columns = {
    row[1]: row[2] for row in connection.execute("PRAGMA table_info(mls_deliveries)").fetchall()
}
assert key_package_columns["payload"].upper() == "BLOB"
assert delivery_columns["payload"].upper() == "BLOB"
assert "plaintext" not in key_package_columns
assert "private_key" not in key_package_columns
assert "plaintext" not in delivery_columns
assert "message_text" not in delivery_columns

# Create one direct conversation for migration-level authorization checks.
insert_account("legacy-member-account", "777777777", "legacy-member-login-hmac")
connection.execute(
    "INSERT INTO conversations (conversation_uuid, kind, direct_key, created_by, created_at) VALUES (?, 'direct', ?, ?, ?)",
    ("conversation-mls-test", "owner-account:regular-account", "owner-account", challenge_now),
)
connection.executemany(
    "INSERT INTO conversation_members (conversation_uuid, account_uuid, joined_at) VALUES (?, ?, ?)",
    [
        ("conversation-mls-test", "owner-account", challenge_now),
        ("conversation-mls-test", "regular-account", challenge_now),
        ("conversation-mls-test", "legacy-member-account", challenge_now),
    ],
)

# Register a second active device for the regular account.
connection.execute(
    """
    INSERT INTO account_devices (
        device_uuid, account_uuid, signing_public_key,
        signing_key_fingerprint, created_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    (
        "device-user-one",
        "regular-account",
        "L" * 43,
        "M" * 43,
        challenge_now,
        challenge_now,
    ),
)

package_bytes = b"\x01\x02opaque-public-key-package"
connection.execute(
    """
    INSERT INTO mls_key_packages (
        package_uuid, account_uuid, device_uuid, payload, payload_sha256,
        attestation_signature, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "package-mls-test",
        "owner-account",
        "device-owner-one",
        sqlite3.Binary(package_bytes),
        "N" * 43,
        "O" * 86,
        challenge_now,
        challenge_now + 7 * 24 * 60 * 60 * 1000,
    ),
)
stored_package = connection.execute(
    "SELECT typeof(payload), payload FROM mls_key_packages WHERE package_uuid = ?",
    ("package-mls-test",),
).fetchone()
assert stored_package == ("blob", package_bytes), "Public MLS KeyPackage must be stored as binary BLOB"

# Reject non-BLOB payloads, oversized payloads, unknown devices and a device owned by another account.
invalid_package_inserts = [
    (
        "package-text",
        "owner-account",
        "device-owner-one",
        "not-a-binary-blob",
        "P" * 43,
        "Q" * 86,
        challenge_now,
        challenge_now + 60_000,
    ),
    (
        "package-oversized",
        "owner-account",
        "device-owner-one",
        sqlite3.Binary(b"x" * (256 * 1024 + 1)),
        "R" * 43,
        "S" * 86,
        challenge_now,
        challenge_now + 60_000,
    ),
    (
        "package-unknown-device",
        "owner-account",
        "missing-device",
        sqlite3.Binary(b"x"),
        "T" * 43,
        "U" * 86,
        challenge_now,
        challenge_now + 60_000,
    ),
    (
        "package-cross-account-device",
        "owner-account",
        "device-user-one",
        sqlite3.Binary(b"x"),
        "V" * 43,
        "W" * 86,
        challenge_now,
        challenge_now + 60_000,
    ),
]
for values in invalid_package_inserts:
    try:
        connection.execute(
            """
            INSERT INTO mls_key_packages (
                package_uuid, account_uuid, device_uuid, payload, payload_sha256,
                attestation_signature, created_at, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            values,
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("Invalid MLS KeyPackage payload/device ownership must be rejected")

# A revoked device must not retain unclaimed public KeyPackages.
connection.execute(
    "UPDATE account_devices SET revoked_at = ? WHERE device_uuid = ?",
    (challenge_now + 1, "device-owner-one"),
)
assert connection.execute(
    "SELECT COUNT(*) FROM mls_key_packages WHERE device_uuid = ?",
    ("device-owner-one",),
).fetchone() == (0,)

# Re-register a test package from a different still-active owner device to test claim semantics.
connection.execute(
    """
    INSERT INTO account_devices (
        device_uuid, account_uuid, signing_public_key,
        signing_key_fingerprint, created_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    (
        "device-owner-two",
        "owner-account",
        "X" * 43,
        "Y" * 43,
        challenge_now,
        challenge_now,
    ),
)
connection.execute(
    """
    INSERT INTO mls_key_packages (
        package_uuid, account_uuid, device_uuid, payload, payload_sha256,
        attestation_signature, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "00000000-0000-4000-8000-000000000002",
        "owner-account",
        "device-owner-two",
        sqlite3.Binary(package_bytes),
        "Z" * 43,
        "a" * 86,
        challenge_now,
        challenge_now + 7 * 24 * 60 * 60 * 1000,
    ),
)

claim_sql = """
UPDATE mls_key_packages
SET claimed_by_account_uuid = ?, claimed_at = ?
WHERE package_uuid = ?
  AND claimed_at IS NULL
  AND expires_at > ?
  AND account_uuid <> ?
  AND EXISTS (
    SELECT 1 FROM conversation_members requester
    WHERE requester.conversation_uuid = ?
      AND requester.account_uuid = ?
  )
  AND EXISTS (
    SELECT 1 FROM conversation_members owner
    WHERE owner.conversation_uuid = ?
      AND owner.account_uuid = mls_key_packages.account_uuid
  )
"""
claim_values = (
    "regular-account",
    challenge_now + 2,
    "00000000-0000-4000-8000-000000000002",
    challenge_now + 2,
    "regular-account",
    "conversation-mls-test",
    "regular-account",
    "conversation-mls-test",
)
first_claim = connection.execute(claim_sql, claim_values).rowcount
second_claim = connection.execute(claim_sql, claim_values).rowcount
assert first_claim == 1 and second_claim == 0, "MLS KeyPackage may be claimed only once"

# Opaque deliveries are BLOB-only, conversation-scoped and idempotent per sender.
delivery_bytes = b"\x03\x04opaque-mls-application"
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid, client_message_id,
        packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "delivery-mls-test",
        "conversation-mls-test",
        "owner-account",
        None,
        None,
        "client-message-id-0001",
        "application",
        sqlite3.Binary(delivery_bytes),
        "b" * 43,
        challenge_now,
        challenge_now + 30 * 24 * 60 * 60 * 1000,
    ),
)
stored_delivery = connection.execute(
    "SELECT typeof(payload), payload FROM mls_deliveries WHERE delivery_uuid = ?",
    ("delivery-mls-test",),
).fetchone()
assert stored_delivery == ("blob", delivery_bytes), "MLS delivery must remain opaque binary data"

try:
    connection.execute(
        """
        INSERT INTO mls_deliveries (
            delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
            client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "delivery-not-member",
            "conversation-mls-test",
            "missing-account",
            None,
            None,
            "client-message-id-0002",
            "application",
            sqlite3.Binary(b"x"),
            "c" * 43,
            challenge_now,
            challenge_now + 60_000,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Non-member must not insert MLS deliveries")

try:
    connection.execute(
        """
        INSERT INTO mls_deliveries (
            delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
            client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "delivery-duplicate-id",
            "conversation-mls-test",
            "owner-account",
            None,
            None,
            "client-message-id-0001",
            "application",
            sqlite3.Binary(b"different"),
            "d" * 43,
            challenge_now,
            challenge_now + 60_000,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Duplicate sender/client message ID must be rejected")

# MLS Welcome deliveries are strictly recipient-scoped.
try:
    connection.execute(
        """
        INSERT INTO mls_deliveries (
            delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid, client_message_id,
            packet_type, payload, payload_sha256, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "welcome-missing-recipient",
            "conversation-mls-test",
            "owner-account",
            None,
            None,
            "welcome-without-recipient",
            "welcome",
            sqlite3.Binary(b"welcome"),
            "e" * 43,
            challenge_now,
            challenge_now + 60_000,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("MLS Welcome must have an explicit recipient")

connection.execute(
    """
    INSERT INTO mls_key_packages (
        package_uuid, account_uuid, device_uuid, payload, payload_sha256,
        attestation_signature, created_at, expires_at, claimed_by_account_uuid, claimed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "00000000-0000-4000-8000-000000000001",
        "regular-account",
        "device-user-one",
        sqlite3.Binary(b"welcome-recipient-key-package"),
        "h" * 43,
        "i" * 86,
        challenge_now,
        challenge_now + 7 * 24 * 60 * 60 * 1000,
        "owner-account",
        challenge_now + 1,
    ),
)

connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid, client_message_id,
        packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "welcome-targeted",
        "conversation-mls-test",
        "owner-account",
        "regular-account",
        "00000000-0000-4000-8000-000000000001",
        "welcome-targeted-0001",
        "welcome",
        sqlite3.Binary(b"targeted-welcome"),
        "f" * 43,
        challenge_now,
        challenge_now + 60_000,
    ),
)

connection.execute(
    """
    INSERT INTO mls_delivery_receipts (delivery_uuid, account_uuid)
    SELECT ?, account_uuid
    FROM conversation_members
    WHERE conversation_uuid = ?
      AND account_uuid <> ?
      AND (? IS NULL OR account_uuid = ?)
    """,
    ("welcome-targeted", "conversation-mls-test", "owner-account", "regular-account", "regular-account"),
)
assert connection.execute(
    "SELECT account_uuid FROM mls_delivery_receipts WHERE delivery_uuid = ?",
    ("welcome-targeted",),
).fetchall() == [("regular-account",)], "Welcome receipt must target only the new member"

# A newly invited member joins the new epoch through Welcome. Its preceding
# Commit must reach existing members but must not be replayed after the join.
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "commit-with-exclusion",
        "conversation-mls-test",
        "owner-account",
        None,
        None,
        "commit-exclusion-client-0001",
        "commit",
        sqlite3.Binary(b"previous-epoch-commit"),
        "k" * 43,
        challenge_now + 10,
        challenge_now + 30 * 24 * 60 * 60 * 1000,
    ),
)
connection.execute(
    """
    INSERT INTO mls_delivery_exclusions (
        delivery_uuid, excluded_account_uuid, key_package_uuid, created_at
    ) VALUES (?, ?, ?, ?)
    """,
    ("commit-with-exclusion", "regular-account", "00000000-0000-4000-8000-000000000001", challenge_now + 10),
)
connection.execute(
    """
    INSERT INTO mls_delivery_receipts (delivery_uuid, account_uuid)
    SELECT ?, account_uuid
    FROM conversation_members
    WHERE conversation_uuid = ?
      AND account_uuid <> ?
      AND (? IS NULL OR account_uuid = ?)
      AND (? IS NULL OR account_uuid <> ?)
    """,
    (
        "commit-with-exclusion",
        "conversation-mls-test",
        "owner-account",
        None,
        None,
        "regular-account",
        "regular-account",
    ),
)
assert connection.execute(
    "SELECT account_uuid FROM mls_delivery_receipts WHERE delivery_uuid = ? ORDER BY account_uuid",
    ("commit-with-exclusion",),
).fetchall() == [("legacy-member-account",)], (
    "Commit must skip the new member while preserving delivery to existing conversation members"
)

# The exclusion trigger rejects a KeyPackage that is not owned by the excluded
# account and claimed by the sender of this Commit.
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "commit-invalid-exclusion",
        "conversation-mls-test",
        "owner-account",
        None,
        None,
        "commit-exclusion-client-0002",
        "commit",
        sqlite3.Binary(b"invalid-exclusion"),
        "l" * 43,
        challenge_now + 20,
        challenge_now + 30 * 24 * 60 * 60 * 1000,
    ),
)
try:
    connection.execute(
        """
        INSERT INTO mls_delivery_exclusions (
            delivery_uuid, excluded_account_uuid, key_package_uuid, created_at
        ) VALUES (?, ?, ?, ?)
        """,
        ("commit-invalid-exclusion", "regular-account", "00000000-0000-4000-8000-000000000002", challenge_now + 20),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Commit exclusion must use a KeyPackage owned by the excluded member and claimed by the sender")

# A regular Commit without an exclusion still fans out to all non-sending members.
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "commit-normal-broadcast",
        "conversation-mls-test",
        "owner-account",
        None,
        None,
        "commit-broadcast-client-0001",
        "commit",
        sqlite3.Binary(b"normal-broadcast-commit"),
        "m" * 43,
        challenge_now + 30,
        challenge_now + 30 * 24 * 60 * 60 * 1000,
    ),
)
connection.execute(
    """
    INSERT INTO mls_delivery_receipts (delivery_uuid, account_uuid)
    SELECT ?, account_uuid
    FROM conversation_members
    WHERE conversation_uuid = ? AND account_uuid <> ?
      AND (? IS NULL OR account_uuid = ?)
      AND (? IS NULL OR account_uuid <> ?)
    """,
    ("commit-normal-broadcast", "conversation-mls-test", "owner-account", None, None, None, None),
)
assert connection.execute(
    "SELECT COUNT(*) FROM mls_delivery_receipts WHERE delivery_uuid = ?",
    ("commit-normal-broadcast",),
).fetchone() == (2,), "Unexcluded Commit must reach every other conversation member"

# The exclusion is durable after a one-time KeyPackage is consumed or pruned.
connection.execute(
    "DELETE FROM mls_key_packages WHERE package_uuid = ?",
    ("00000000-0000-4000-8000-000000000001",),
)
assert connection.execute(
    "SELECT excluded_account_uuid, key_package_uuid FROM mls_delivery_exclusions WHERE delivery_uuid = ?",
    ("commit-with-exclusion",),
).fetchone() == ("regular-account", "00000000-0000-4000-8000-000000000001"), (
    "Commit exclusion must survive deletion of the one-time KeyPackage row"
)

try:
    connection.execute(
        """
        INSERT INTO mls_deliveries (
            delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid, client_message_id,
            packet_type, payload, payload_sha256, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "welcome-to-outsider",
            "conversation-mls-test",
            "owner-account",
            "missing-account",
            "00000000-0000-4000-8000-000000000001",
            "welcome-outsider-0001",
            "welcome",
            sqlite3.Binary(b"invalid"),
            "g" * 43,
            challenge_now,
            challenge_now + 60_000,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("MLS Welcome recipient must be a conversation member")

try:
    connection.execute(
        """
        INSERT INTO mls_deliveries (
            delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid, client_message_id,
            packet_type, payload, payload_sha256, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "delivery-application-with-recipient",
            "conversation-mls-test",
            "owner-account",
            "regular-account",
            "00000000-0000-4000-8000-000000000001",
            "application-with-recipient-0001",
            "application",
            sqlite3.Binary(b"invalid-routing"),
            "j" * 43,
            challenge_now,
            challenge_now + 60_000,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Non-Welcome MLS delivery must not have a recipient or KeyPackage")

# Receipts are account-scoped and limited to conversation participants.
connection.execute(
    "INSERT INTO mls_delivery_receipts (delivery_uuid, account_uuid) VALUES (?, ?)",
    ("delivery-mls-test", "regular-account"),
)
try:
    connection.execute(
        "INSERT INTO mls_delivery_receipts (delivery_uuid, account_uuid) VALUES (?, ?)",
        ("delivery-mls-test", "missing-account"),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("MLS delivery receipt must reference a conversation member")

try:
    connection.execute(
        "UPDATE mls_delivery_receipts SET read_at = ? WHERE delivery_uuid = ? AND account_uuid = ?",
        (challenge_now + 100, "delivery-mls-test", "regular-account"),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Read receipt cannot precede delivery receipt")

connection.execute(
    "UPDATE mls_delivery_receipts SET delivered_at = ? WHERE delivery_uuid = ? AND account_uuid = ?",
    (challenge_now + 50, "delivery-mls-test", "regular-account"),
)
connection.execute(
    "UPDATE mls_delivery_receipts SET read_at = ? WHERE delivery_uuid = ? AND account_uuid = ?",
    (challenge_now + 100, "delivery-mls-test", "regular-account"),
)

print("SKY opaque MLS transport schema checks passed.")

# Apply the opaque MLS history backup migration. Only encrypted ciphertext chunks
# and signed manifest metadata are stored; message content and private MLS state
# have no columns in this schema.
history_backup_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0009_mls_history_backups.sql"
).read_text(encoding="utf-8")
connection.executescript(history_backup_sql)

history_backup_revision_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0010_mls_history_backup_manifest_revision.sql"
).read_text(encoding="utf-8")
connection.executescript(history_backup_revision_sql)

active_backup_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(mls_history_backup_active)").fetchall()
}
staging_backup_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(mls_history_backup_staging)").fetchall()
}
chunk_backup_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(mls_history_backup_chunks)").fetchall()
}
assert "plaintext" not in active_backup_columns
assert "message_text" not in active_backup_columns
assert "client_state" not in active_backup_columns
assert "private_key" not in active_backup_columns
assert "payload" in chunk_backup_columns
assert "payload" not in active_backup_columns
assert "manifest_signature" in staging_backup_columns
assert "signing_public_key" in active_backup_columns
assert "expected_revision" in active_backup_columns

backup_snapshot_id = "123e4567-e89b-42d3-a456-426614174900"
backup_now = challenge_now + 200
backup_expiry = backup_now + 300_000
backup_manifest = (
    backup_snapshot_id,
    "owner-account",
    "device-owner-two",
    1,
    None,
    1,
    1,
    6,
    "A" * 43,
    "B" * 22,
    "C" * 16,
    "D" * 86,
    "Y" * 43,
    backup_now,
    backup_expiry,
)
connection.execute(
    """
    INSERT INTO mls_history_backup_staging (
        snapshot_uuid, account_uuid, device_uuid, revision, expected_revision,
        schema_version, chunk_count, total_bytes, total_sha256,
        envelope_salt, envelope_nonce, manifest_signature, signing_public_key,
        created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    backup_manifest,
)
connection.execute(
    """
    INSERT INTO mls_history_backup_chunks (snapshot_uuid, chunk_index, payload, payload_sha256)
    VALUES (?, ?, ?, ?)
    """,
    (backup_snapshot_id, 0, sqlite3.Binary(b"cipher"), "E" * 43),
)
stored_backup_chunk = connection.execute(
    "SELECT typeof(payload), payload FROM mls_history_backup_chunks WHERE snapshot_uuid = ? AND chunk_index = 0",
    (backup_snapshot_id,),
).fetchone()
assert stored_backup_chunk == ("blob", b"cipher"), "History backup chunks must remain opaque binary BLOBs"

# A staging upload is unique per account and its device must be active.
try:
    connection.execute(
        """
        INSERT INTO mls_history_backup_staging (
            snapshot_uuid, account_uuid, device_uuid, revision, expected_revision,
            schema_version, chunk_count, total_bytes, total_sha256,
            envelope_salt, envelope_nonce, manifest_signature, signing_public_key,
            created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "223e4567-e89b-42d3-a456-426614174901",
            "owner-account",
            "device-owner-two",
            1,
            None,
            1,
            1,
            6,
            "F" * 43,
            "G" * 22,
            "H" * 16,
            "I" * 86,
            "Y" * 43,
            backup_now,
            backup_expiry,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Only one staging backup per account may exist")

try:
    connection.execute(
        """
        INSERT INTO mls_history_backup_staging (
            snapshot_uuid, account_uuid, device_uuid, revision, expected_revision,
            schema_version, chunk_count, total_bytes, total_sha256,
            envelope_salt, envelope_nonce, manifest_signature, signing_public_key,
            created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "323e4567-e89b-42d3-a456-426614174902",
            "owner-account",
            "device-owner-one",
            1,
            None,
            1,
            1,
            6,
            "J" * 43,
            "K" * 22,
            "L" * 16,
            "M" * 86,
            "B" * 43,
            backup_now,
            backup_expiry,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A revoked device cannot open an MLS history backup staging upload")

# Staging cleanup removes abandoned chunks. Active snapshot chunks survive
# revocation of the device which originally signed the backup.
connection.execute(
    "DELETE FROM mls_history_backup_staging WHERE snapshot_uuid = ?",
    (backup_snapshot_id,),
)
assert connection.execute(
    "SELECT COUNT(*) FROM mls_history_backup_chunks WHERE snapshot_uuid = ?",
    (backup_snapshot_id,),
).fetchone() == (0,), "Deleting a staging upload must remove its orphan chunks"

active_snapshot_id = "423e4567-e89b-42d3-a456-426614174903"
connection.execute(
    """
    INSERT INTO mls_history_backup_active (
        account_uuid, snapshot_uuid, device_uuid, revision, expected_revision, schema_version,
        chunk_count, total_bytes, total_sha256, envelope_salt, envelope_nonce,
        manifest_signature, signing_public_key, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "owner-account",
        active_snapshot_id,
        "device-owner-two",
        1,
        None,
        1,
        1,
        6,
        "N" * 43,
        "O" * 22,
        "P" * 16,
        "Q" * 86,
        "Y" * 43,
        backup_now,
    ),
)
connection.execute(
    """
    INSERT INTO mls_history_backup_chunks (snapshot_uuid, chunk_index, payload, payload_sha256)
    VALUES (?, ?, ?, ?)
    """,
    (active_snapshot_id, 0, sqlite3.Binary(b"cipher"), "R" * 43),
)
connection.execute(
    "UPDATE account_devices SET revoked_at = ? WHERE device_uuid = ?",
    (backup_now + 1, "device-owner-two"),
)
assert connection.execute(
    "SELECT revision, signing_public_key FROM mls_history_backup_active WHERE account_uuid = ?",
    ("owner-account",),
).fetchone() == (1, "Y" * 43), "Revoking the original device must not revoke the signed encrypted archive"
assert connection.execute(
    "SELECT COUNT(*) FROM mls_history_backup_chunks WHERE snapshot_uuid = ?",
    (active_snapshot_id,),
).fetchone() == (1,), "Active archive chunks must survive original-device revocation"

# Invalid sizes, chunk indexes, and rate-limit actions are rejected by constraints.
for invalid_values in [
    (
        "523e4567-e89b-42d3-a456-426614174904",
        "regular-account",
        "device-user-one",
        1,
        None,
        1,
        33,
        6,
        "S" * 43,
        "T" * 22,
        "U" * 16,
        "V" * 86,
        "L" * 43,
        backup_now,
        backup_expiry,
    ),
    (
        "623e4567-e89b-42d3-a456-426614174905",
        "regular-account",
        "device-user-one",
        2,
        None,
        1,
        1,
        6,
        "W" * 43,
        "X" * 22,
        "Y" * 16,
        "Z" * 86,
        "L" * 43,
        backup_now,
        backup_expiry,
    ),
]:
    try:
        connection.execute(
            """
            INSERT INTO mls_history_backup_staging (
                snapshot_uuid, account_uuid, device_uuid, revision, expected_revision,
                schema_version, chunk_count, total_bytes, total_sha256,
                envelope_salt, envelope_nonce, manifest_signature, signing_public_key,
                created_at, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            invalid_values,
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("Invalid history backup chunk counts or revision transitions must be rejected")

try:
    connection.execute(
        """
        INSERT INTO mls_history_backup_chunks (snapshot_uuid, chunk_index, payload, payload_sha256)
        VALUES (?, ?, ?, ?)
        """,
        (active_snapshot_id, 32, sqlite3.Binary(b"x"), "a" * 43),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("History backup chunk index must stay inside the 32-chunk limit")

try:
    connection.execute(
        """
        INSERT INTO mls_history_backup_rate_limits (account_uuid, action, window_start, hits)
        VALUES (?, ?, ?, ?)
        """,
        ("owner-account", "unrecognized-action", backup_now, 1),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("History backup rate limit action must be allowlisted")

print("SKY encrypted MLS history backup schema checks passed.")

# The signed expectedRevision is stored with the active manifest so a clean
# device can reconstruct exactly the metadata which was originally signed.
connection.execute(
    """
    INSERT INTO mls_history_backup_active (
        account_uuid, snapshot_uuid, device_uuid, revision, expected_revision, schema_version,
        chunk_count, total_bytes, total_sha256, envelope_salt, envelope_nonce,
        manifest_signature, signing_public_key, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "regular-account",
        "723e4567-e89b-42d3-a456-426614174906",
        "device-user-one",
        2,
        1,
        1,
        1,
        6,
        "b" * 43,
        "c" * 22,
        "d" * 16,
        "e" * 86,
        "L" * 43,
        backup_now + 2,
    ),
)
assert connection.execute(
    "SELECT revision, expected_revision FROM mls_history_backup_active WHERE account_uuid = ?",
    ("regular-account",),
).fetchone() == (2, 1)

try:
    connection.execute(
        """
        INSERT INTO mls_history_backup_active (
            account_uuid, snapshot_uuid, device_uuid, revision, expected_revision, schema_version,
            chunk_count, total_bytes, total_sha256, envelope_salt, envelope_nonce,
            manifest_signature, signing_public_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "legacy-member-account",
            "823e4567-e89b-42d3-a456-426614174907",
            "missing-device",
            2,
            None,
            1,
            1,
            6,
            "f" * 43,
            "g" * 22,
            "h" * 16,
            "i" * 86,
            "J" * 43,
            backup_now + 3,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("An active backup revision must retain its exact signed expectedRevision")



# Apply per-device MLS delivery, request-proof nonce and targeted Commit exclusion migration.
device_delivery_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0011_mls_device_delivery_receipts.sql"
).read_text(encoding="utf-8")
connection.executescript(device_delivery_sql)

device_bound_sessions_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0012_device_bound_sessions.sql"
).read_text(encoding="utf-8")
connection.executescript(device_bound_sessions_sql)

device_revocation_coordination_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0013_mls_device_revocation_coordination.sql"
).read_text(encoding="utf-8")
connection.executescript(device_revocation_coordination_sql)
session_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(sessions)").fetchall()
}
assert "device_uuid" in session_columns


device_receipt_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(mls_device_delivery_receipts)").fetchall()
}
exclusion_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(mls_delivery_exclusions)").fetchall()
}
assert {"delivery_uuid", "account_uuid", "device_uuid", "delivered_at", "read_at"}.issubset(device_receipt_columns)
assert "excluded_device_uuid" in exclusion_columns
assert connection.execute(
    "SELECT COUNT(*) FROM mls_device_delivery_receipts WHERE delivery_uuid = ? AND device_uuid = ?",
    ("delivery-mls-test", "device-user-one"),
).fetchone() == (1,), "Existing account-level receipts must be carried over to active registered devices"

# A newly invited device skips the previous-epoch Commit, while a sibling device
# of the same account receives it and can advance its existing MLS group.
connection.execute(
    """
    INSERT INTO account_devices (
        device_uuid, account_uuid, signing_public_key,
        signing_key_fingerprint, created_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("device-user-two", "regular-account", "N" * 43, "O" * 43, backup_now + 4, backup_now + 4),
)
connection.execute(
    """
    INSERT INTO mls_key_packages (
        package_uuid, account_uuid, device_uuid, payload, payload_sha256,
        attestation_signature, created_at, expires_at, claimed_by_account_uuid, claimed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "00000000-0000-4000-8000-000000000003",
        "regular-account",
        "device-user-one",
        sqlite3.Binary(b"per-device-commit-key-package"),
        "r" * 43,
        "s" * 86,
        backup_now,
        backup_expiry,
        "owner-account",
        backup_now + 2,
    ),
)

connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "commit-device-exclusion",
        "conversation-mls-test",
        "owner-account",
        None,
        None,
        "commit-device-exclusion-0001",
        "commit",
        sqlite3.Binary(b"device-specific-commit"),
        "p" * 43,
        backup_now + 5,
        backup_now + 5 + 30 * 24 * 60 * 60 * 1000,
    ),
)
connection.execute(
    """
    INSERT INTO mls_delivery_exclusions (
        delivery_uuid, excluded_account_uuid, excluded_device_uuid, key_package_uuid, created_at
    ) VALUES (?, ?, ?, ?, ?)
    """,
    (
        "commit-device-exclusion",
        "regular-account",
        "device-user-one",
        "00000000-0000-4000-8000-000000000003",
        backup_now + 5,
    ),
)
connection.execute(
    """
    INSERT INTO mls_device_delivery_receipts (delivery_uuid, account_uuid, device_uuid)
    SELECT ?, member.account_uuid, device.device_uuid
    FROM conversation_members member
    INNER JOIN account_devices device ON device.account_uuid = member.account_uuid
    WHERE member.conversation_uuid = ?
      AND device.revoked_at IS NULL
      AND device.device_uuid <> ?
      AND device.device_uuid <> ?
    """,
    (
        "commit-device-exclusion",
        "conversation-mls-test",
        "device-owner-two",
        "device-user-one",
    ),
)
assert connection.execute(
    "SELECT device_uuid FROM mls_device_delivery_receipts WHERE delivery_uuid = ?",
    ("commit-device-exclusion",),
).fetchall() == [("device-user-two",)], (
    "Only the sibling active device should receive the Commit; the invited device must be excluded"
)

connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "commit-device-invalid-exclusion",
        "conversation-mls-test",
        "owner-account",
        None,
        None,
        "commit-device-exclusion-0002",
        "commit",
        sqlite3.Binary(b"device-specific-commit-invalid"),
        "q" * 43,
        backup_now + 6,
        backup_now + 6 + 30 * 24 * 60 * 60 * 1000,
    ),
)

try:
    connection.execute(
        """
        INSERT INTO mls_delivery_exclusions (
            delivery_uuid, excluded_account_uuid, excluded_device_uuid, key_package_uuid, created_at
        ) VALUES (?, ?, ?, ?, ?)
        """,
        (
            "commit-device-invalid-exclusion",
            "regular-account",
            "device-user-two",
            "00000000-0000-4000-8000-000000000003",
            backup_now + 7,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A delivery cannot have a second, mismatched device exclusion")

try:
    connection.execute(
        """
        INSERT INTO mls_device_delivery_receipts (delivery_uuid, account_uuid, device_uuid)
        VALUES (?, ?, ?)
        """,
        ("commit-device-exclusion", "owner-account", "device-user-two"),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A device receipt must reference the account which owns that active device")

connection.execute(
    """
    INSERT INTO mls_device_request_nonces (device_uuid, nonce, created_at)
    VALUES (?, ?, ?)
    """,
    ("device-user-two", "123e4567-e89b-42d3-a456-426614174908", backup_now + 7),
)
try:
    connection.execute(
        """
        INSERT INTO mls_device_request_nonces (device_uuid, nonce, created_at)
        VALUES (?, ?, ?)
        """,
        ("device-user-two", "123e4567-e89b-42d3-a456-426614174908", backup_now + 8),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A device request nonce must be single-use")

connection.execute(
    """
    INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at, device_uuid)
    VALUES (?, ?, ?, ?, ?)
    """,
    ("session-device-user-one", "regular-account", backup_now + 7, backup_expiry, "device-user-one"),
)
connection.execute(
    """
    INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at, device_uuid)
    VALUES (?, ?, ?, ?, ?)
    """,
    ("session-device-user-two", "regular-account", backup_now + 8, backup_expiry, "device-user-two"),
)

connection.execute(
    "UPDATE account_devices SET revoked_at = ? WHERE device_uuid = ?",
    (backup_now + 9, "device-user-two"),
)
assert connection.execute(
    "SELECT COUNT(*) FROM sessions WHERE token_hash = ?",
    ("session-device-user-two",),
).fetchone() == (0,), "Revoking a device must delete its bound authentication sessions"
assert connection.execute(
    "SELECT COUNT(*) FROM sessions WHERE token_hash = ?",
    ("session-device-user-one",),
).fetchone() == (1,), "Revoking one device must retain sibling-device sessions"
assert connection.execute(
    "SELECT COUNT(*) FROM mls_device_delivery_receipts WHERE device_uuid = ?",
    ("device-user-two",),
).fetchone() == (0,), "Revoking a device must clear its pending delivery receipts"
assert connection.execute(
    "SELECT COUNT(*) FROM mls_device_request_nonces WHERE device_uuid = ?",
    ("device-user-two",),
).fetchone() == (0,), "Revoking a device must clear its one-time request nonces"

try:
    connection.execute(
        """
        INSERT INTO sessions (token_hash, account_uuid, created_at, expires_at, device_uuid)
        VALUES (?, ?, ?, ?, ?)
        """,
        ("revoked-device-session", "regular-account", backup_now + 10, backup_expiry, "device-user-two"),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A revoked device must not receive a new bound authentication session")


print("SKY per-device MLS delivery, Commit routing and replay-protection schema checks passed.")

# Durable same-account revocation coordination: only one device may prepare a
# Remove Commit for a given conversation/target pair. No wall-clock TTL exists.
coordinator_columns = {
    row[1] for row in connection.execute(
        "PRAGMA table_info(mls_device_revocation_coordinators)"
    ).fetchall()
}
assert {
    "conversation_uuid", "account_uuid", "revoked_device_uuid",
    "coordinator_device_uuid", "claim_generation", "delivery_uuid", "committed_at",
}.issubset(coordinator_columns)
assert not {
    "plaintext", "client_state", "private_key", "ratchet_tree", "expires_at",
}.intersection(coordinator_columns), "Coordinator metadata must never contain MLS secrets or a TTL"

connection.execute(
    """
    INSERT INTO account_devices (
        device_uuid, account_uuid, signing_public_key,
        signing_key_fingerprint, created_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("device-user-three", "regular-account", "P" * 43, "Q" * 43, backup_now + 11, backup_now + 11),
)
connection.execute(
    """
    INSERT INTO mls_device_revocation_coordinators (
        conversation_uuid, account_uuid, revoked_device_uuid,
        coordinator_device_uuid, claim_generation, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    (
        "conversation-mls-test", "regular-account", "device-user-two",
        "device-user-one", 1, backup_now + 12,
    ),
)
assert connection.execute(
    """
    SELECT coordinator_device_uuid, claim_generation, delivery_uuid
    FROM mls_device_revocation_coordinators
    WHERE conversation_uuid = ? AND revoked_device_uuid = ?
    """,
    ("conversation-mls-test", "device-user-two"),
).fetchone() == ("device-user-one", 1, None), "The first valid device must own the pending claim"

# A competing active device cannot replace a live coordinator.
try:
    connection.execute(
        """
        UPDATE mls_device_revocation_coordinators
        SET coordinator_device_uuid = ?, claim_generation = claim_generation + 1
        WHERE conversation_uuid = ? AND revoked_device_uuid = ?
        """,
        ("device-user-three", "conversation-mls-test", "device-user-two"),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("An active coordinator cannot be displaced by a competing device")

# Normal duplicate claim insertion is idempotent and preserves the first owner.
connection.execute(
    """
    INSERT OR IGNORE INTO mls_device_revocation_coordinators (
        conversation_uuid, account_uuid, revoked_device_uuid,
        coordinator_device_uuid, claim_generation, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    (
        "conversation-mls-test", "regular-account", "device-user-two",
        "device-user-three", 1, backup_now + 13,
    ),
)
assert connection.execute(
    """
    SELECT coordinator_device_uuid FROM mls_device_revocation_coordinators
    WHERE conversation_uuid = ? AND revoked_device_uuid = ?
    """,
    ("conversation-mls-test", "device-user-two"),
).fetchone() == ("device-user-one",), "Concurrent claims must preserve exactly one initial owner"

# A coordinator can be handed off only after its own device is revoked. The
# database trigger releases the pending claim but never a committed one.
connection.execute(
    "UPDATE account_devices SET revoked_at = ? WHERE device_uuid = ?",
    (backup_now + 14, "device-user-one"),
)
assert connection.execute(
    """
    SELECT coordinator_device_uuid, claim_generation, delivery_uuid
    FROM mls_device_revocation_coordinators
    WHERE conversation_uuid = ? AND revoked_device_uuid = ?
    """,
    ("conversation-mls-test", "device-user-two"),
).fetchone() == (None, 2, None), "Revoking a coordinator must release only its uncommitted claim"
connection.execute(
    """
    UPDATE mls_device_revocation_coordinators
    SET coordinator_device_uuid = ?, claim_generation = claim_generation + 1
    WHERE conversation_uuid = ? AND account_uuid = ? AND revoked_device_uuid = ?
      AND coordinator_device_uuid IS NULL AND delivery_uuid IS NULL
    """,
    ("device-user-three", "conversation-mls-test", "regular-account", "device-user-two"),
)
assert connection.execute(
    """
    SELECT coordinator_device_uuid, claim_generation FROM mls_device_revocation_coordinators
    WHERE conversation_uuid = ? AND revoked_device_uuid = ?
    """,
    ("conversation-mls-test", "device-user-two"),
).fetchone() == ("device-user-three", 3), "A new active device may claim after the previous coordinator is revoked"

# A committed marker is linked to an opaque MLS Commit and survives transport
# retention cleanup; it must never be claimable by another coordinator.
committed_delivery_id = "revocation-coordinator-commit"
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        committed_delivery_id, "conversation-mls-test", "regular-account", None, None,
        "revocation-coordinator-commit-01", "commit",
        sqlite3.Binary(b"opaque-remove-commit"), "R" * 43,
        backup_now + 15, backup_now + 15 + 30 * 24 * 60 * 60 * 1000,
    ),
)
connection.execute(
    """
    UPDATE mls_device_revocation_coordinators
    SET delivery_uuid = ?, committed_at = ?
    WHERE conversation_uuid = ? AND account_uuid = ?
      AND revoked_device_uuid = ? AND coordinator_device_uuid = ?
      AND delivery_uuid IS NULL
    """,
    (
        committed_delivery_id, backup_now + 16,
        "conversation-mls-test", "regular-account", "device-user-two", "device-user-three",
    ),
)
assert connection.execute(
    """
    SELECT delivery_uuid, committed_at FROM mls_device_revocation_coordinators
    WHERE conversation_uuid = ? AND revoked_device_uuid = ?
    """,
    ("conversation-mls-test", "device-user-two"),
).fetchone() == (committed_delivery_id, backup_now + 16)

try:
    connection.execute(
        """
        UPDATE mls_device_revocation_coordinators
        SET delivery_uuid = NULL, committed_at = NULL
        WHERE conversation_uuid = ? AND revoked_device_uuid = ?
        """,
        ("conversation-mls-test", "device-user-two"),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("An accepted Remove Commit marker must be immutable")

try:
    connection.execute(
        """
        UPDATE mls_device_revocation_coordinators
        SET coordinator_device_uuid = ?, claim_generation = claim_generation + 1
        WHERE conversation_uuid = ? AND revoked_device_uuid = ?
        """,
        ("device-user-one", "conversation-mls-test", "device-user-two"),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A committed revocation cannot be reassigned to another coordinator")

connection.execute(
    "DELETE FROM mls_deliveries WHERE delivery_uuid = ?",
    (committed_delivery_id,),
)
assert connection.execute(
    """
    SELECT delivery_uuid FROM mls_device_revocation_coordinators
    WHERE conversation_uuid = ? AND revoked_device_uuid = ?
    """,
    ("conversation-mls-test", "device-user-two"),
).fetchone() == (committed_delivery_id,), "Committed exclusion history must outlive opaque delivery retention"

# Claims cannot be created for an active target or for a different account.
try:
    connection.execute(
        """
        INSERT INTO mls_device_revocation_coordinators (
            conversation_uuid, account_uuid, revoked_device_uuid,
            coordinator_device_uuid, claim_generation, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        """,
        (
            "conversation-mls-test", "regular-account", "device-user-three",
            "device-user-three", 1, backup_now + 17,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("An active device cannot be the revoked target of a coordination claim")

try:
    connection.execute(
        """
        INSERT INTO mls_device_revocation_coordinators (
            conversation_uuid, account_uuid, revoked_device_uuid,
            coordinator_device_uuid, claim_generation, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        """,
        (
            "conversation-mls-test", "owner-account", "device-user-two",
            "device-owner-one", 1, backup_now + 18,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A coordinator claim cannot cross account ownership boundaries")

print("SKY durable MLS device revocation coordination schema checks passed.")


# Named MLS groups bind their initial epoch to one active creator device.
group_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0014_group_conversations.sql"
).read_text(encoding="utf-8")
connection.executescript(group_sql)

insert_account("third-account", "333333333", "third-login-hmac")
connection.execute(
    """
    INSERT INTO account_devices (
        device_uuid, account_uuid, signing_public_key,
        signing_key_fingerprint, created_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("group-owner-device", "owner-account", "K" * 43, "L" * 43, backup_now + 19, backup_now + 19),
)
connection.execute(
    """
    INSERT INTO account_devices (
        device_uuid, account_uuid, signing_public_key,
        signing_key_fingerprint, created_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("group-owner-sibling-device", "owner-account", "M" * 43, "N" * 43, backup_now + 19, backup_now + 19),
)
connection.execute(
    """
    INSERT INTO conversations (
        conversation_uuid, kind, direct_key, created_by, created_at
    ) VALUES (?, 'group', NULL, ?, ?)
    """,
    ("group-conversation", "owner-account", backup_now + 20),
)
connection.executemany(
    """
    INSERT INTO conversation_members (conversation_uuid, account_uuid, joined_at)
    VALUES (?, ?, ?)
    """,
    [
        ("group-conversation", "owner-account", backup_now + 20),
        ("group-conversation", "regular-account", backup_now + 20),
        ("group-conversation", "third-account", backup_now + 20),
    ],
)
connection.execute(
    """
    INSERT INTO conversation_groups
      (conversation_uuid, group_name, created_by_device_uuid, created_at)
    VALUES (?, ?, ?, ?)
    """,
    ("group-conversation", "SKY test group", "group-owner-device", backup_now + 20),
)
assert connection.execute(
    """
    SELECT g.group_name, c.created_by, g.created_by_device_uuid,
      (SELECT COUNT(*) FROM conversation_members m
       WHERE m.conversation_uuid = c.conversation_uuid)
    FROM conversation_groups g
    JOIN conversations c ON c.conversation_uuid = g.conversation_uuid
    WHERE g.conversation_uuid = ?
    """,
    ("group-conversation",),
).fetchone() == ("SKY test group", "owner-account", "group-owner-device", 3)

# Metadata cannot be attached to a direct conversation.
try:
    connection.execute(
        """
        INSERT INTO conversation_groups
          (conversation_uuid, group_name, created_by_device_uuid, created_at)
        VALUES (?, ?, ?, ?)
        """,
        ("direct-conversation", "not a group", "group-owner-device", backup_now + 21),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Group metadata must not be attachable to direct conversations")

# A creator with no conversation membership must not publish group metadata.
connection.execute(
    """
    INSERT INTO conversations (
        conversation_uuid, kind, direct_key, created_by, created_at
    ) VALUES (?, 'group', NULL, ?, ?)
    """,
    ("group-without-owner", "owner-account", backup_now + 22),
)
try:
    connection.execute(
        """
        INSERT INTO conversation_groups
          (conversation_uuid, group_name, created_by_device_uuid, created_at)
        VALUES (?, ?, ?, ?)
        """,
        ("group-without-owner", "Invalid group", "group-owner-device", backup_now + 22),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A group cannot be created before its creator is a member")

try:
    connection.execute(
        """
        INSERT INTO conversation_groups
          (conversation_uuid, group_name, created_by_device_uuid, created_at)
        VALUES (?, ?, ?, ?)
        """,
        ("group-without-owner", "   ", "group-owner-device", backup_now + 23),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A group name must contain 1–64 non-whitespace characters")

print("SKY named MLS group conversation schema checks passed.")


# Group MLS state is tracked per joined device. An invitee becomes an active
# group device only through the durable pending Welcome acknowledgement path.
group_device_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0015_group_mls_device_membership.sql"
).read_text(encoding="utf-8")
connection.executescript(group_device_sql)

connection.execute(
    """
    INSERT INTO account_devices (
        device_uuid, account_uuid, signing_public_key,
        signing_key_fingerprint, created_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    ("group-third-device", "third-account", "T" * 43, "U" * 43, backup_now + 24, backup_now + 24),
)
connection.execute(
    """
    INSERT INTO conversation_group_devices (
        conversation_uuid, account_uuid, device_uuid, joined_at
    ) VALUES (?, ?, ?, ?)
    """,
    ("group-conversation", "owner-account", "group-owner-device", backup_now + 25),
)
assert connection.execute(
    """
    SELECT account_uuid, device_uuid
    FROM conversation_group_devices
    WHERE conversation_uuid = ? ORDER BY account_uuid
    """,
    ("group-conversation",),
).fetchall() == [
    ("owner-account", "group-owner-device"),
], "Only the exact active creator device starts the group's MLS delivery set"

# An active sibling device has no copy of the creator's current MLS state and
# cannot be inserted as the initial group device.
try:
    connection.execute(
        """
        INSERT INTO conversation_group_devices (
            conversation_uuid, account_uuid, device_uuid, joined_at
        ) VALUES (?, ?, ?, ?)
        """,
        ("group-conversation", "owner-account", "group-owner-sibling-device", backup_now + 25),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A sibling device must not inherit the creator's MLS group state")

# The third account is a conversation member but has not accepted a Welcome.
connection.execute(
    """
    INSERT INTO conversation_group_pending_invites (
        conversation_uuid, account_uuid, created_at
    ) VALUES (?, ?, ?)
    """,
    ("group-conversation", "third-account", backup_now + 26),
)
assert connection.execute(
    """
    SELECT account_uuid, device_uuid, key_package_uuid, commit_delivery_uuid, welcome_delivery_uuid
    FROM conversation_group_pending_invites WHERE conversation_uuid = ?
    """,
    ("group-conversation",),
).fetchone() == ("third-account", None, None, None, None)

# A second outstanding invite cannot be created for the same group.
try:
    connection.execute(
        """
        INSERT INTO conversation_group_pending_invites (
            conversation_uuid, account_uuid, created_at
        ) VALUES (?, ?, ?)
        """,
        ("group-conversation", "regular-account", backup_now + 27),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A group must not have two concurrent pending member invitations")

# A device cannot join before its KeyPackage, Commit and Welcome are recorded.
try:
    connection.execute(
        """
        INSERT INTO conversation_group_devices (
            conversation_uuid, account_uuid, device_uuid, joined_at
        ) VALUES (?, ?, ?, ?)
        """,
        ("group-conversation", "third-account", "group-third-device", backup_now + 28),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A pending group account cannot become an MLS device before Welcome acknowledgement")

connection.execute(
    """
    INSERT INTO mls_key_packages (
        package_uuid, account_uuid, device_uuid, payload, payload_sha256,
        attestation_signature, created_at, expires_at, claimed_by_account_uuid, claimed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        "70000000-0000-4000-8000-000000000003", "third-account", "group-third-device",
        sqlite3.Binary(b"group-key-package"), "V" * 43, "W" * 86,
        backup_now + 26, backup_now + 26 + 86_400_000,
        "owner-account", backup_now + 27,
    ),
)
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, NULL, NULL, ?, 'commit', ?, ?, ?, ?)
    """,
    (
        "70000000-0000-4000-8000-000000000001",
        "group-conversation", "owner-account", "group-commit-client-0001",
        sqlite3.Binary(b"group-commit"), "X" * 43, backup_now + 27,
        backup_now + 27 + 86_400_000,
    ),
)
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'welcome', ?, ?, ?, ?)
    """,
    (
        "70000000-0000-4000-8000-000000000002",
        "group-conversation", "owner-account", "third-account",
        "70000000-0000-4000-8000-000000000003",
        "group-welcome-client-0001", sqlite3.Binary(b"group-welcome"),
        "Y" * 43, backup_now + 27, backup_now + 27 + 86_400_000,
    ),
)
connection.execute(
    """
    INSERT INTO mls_device_delivery_receipts (
        delivery_uuid, account_uuid, device_uuid, delivered_at
    ) VALUES (?, ?, ?, ?)
    """,
    (
        "70000000-0000-4000-8000-000000000002",
        "third-account", "group-third-device", backup_now + 28,
    ),
)
connection.execute(
    """
    UPDATE conversation_group_pending_invites
    SET device_uuid = ?, key_package_uuid = ?, commit_delivery_uuid = ?, welcome_delivery_uuid = ?
    WHERE conversation_uuid = ?
    """,
    (
        "group-third-device",
        "70000000-0000-4000-8000-000000000003",
        "70000000-0000-4000-8000-000000000001",
        "70000000-0000-4000-8000-000000000002",
        "group-conversation",
    ),
)
connection.execute(
    """
    INSERT INTO conversation_group_devices (
        conversation_uuid, account_uuid, device_uuid, joined_at
    ) VALUES (?, ?, ?, ?)
    """,
    ("group-conversation", "third-account", "group-third-device", backup_now + 29),
)
assert connection.execute(
    """
    SELECT account_uuid, device_uuid
    FROM conversation_group_devices
    WHERE conversation_uuid = ? ORDER BY account_uuid
    """,
    ("group-conversation",),
).fetchall() == [
    ("owner-account", "group-owner-device"),
    ("third-account", "group-third-device"),
], "A target device joins only after the actual targeted Welcome was acknowledged"

# The acknowledged Welcome clears the single-flight invitation gate.
connection.execute(
    "DELETE FROM conversation_group_pending_invites WHERE conversation_uuid = ?",
    ("group-conversation",),
)
assert connection.execute(
    "SELECT COUNT(*) FROM conversation_group_pending_invites WHERE conversation_uuid = ?",
    ("group-conversation",),
).fetchone() == (0,)

try:
    connection.execute(
        """
        INSERT INTO conversation_group_devices (
            conversation_uuid, account_uuid, device_uuid, joined_at
        ) VALUES (?, ?, ?, ?)
        """,
        ("direct-conversation", "owner-account", "group-owner-device", backup_now + 30),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Direct conversations must not use the group-device membership table")

print("SKY MLS group device membership and serialized invitation schema checks passed.")

# Group member removal uses one durable creator claim for exactly one Remove Commit.
# A later invitation of the removed account clears only its committed marker so
# that the account can rejoin and be removed again in a subsequent MLS epoch.
group_removal_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0016_group_member_removal_coordination.sql"
).read_text(encoding="utf-8")
connection.executescript(group_removal_sql)

# Group descriptions are bounded display metadata and default to an empty value
# for groups created before this migration.
group_description_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0017_group_description.sql"
).read_text(encoding="utf-8")
connection.executescript(group_description_sql)
description_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(conversation_groups)").fetchall()
}
assert "description" in description_columns
assert connection.execute(
    "SELECT description FROM conversation_groups WHERE conversation_uuid = ?",
    ("group-conversation",),
).fetchone() == ("",), "Existing groups must receive an empty description without losing metadata"

group_description = "Обсуждаем планы и делимся новостями."
connection.execute(
    "UPDATE conversation_groups SET description = ? WHERE conversation_uuid = ?",
    (group_description, "group-conversation"),
)
assert connection.execute(
    "SELECT group_name, description FROM conversation_groups WHERE conversation_uuid = ?",
    ("group-conversation",),
).fetchone() == ("SKY test group", group_description), "Saving a description must preserve the group name"

try:
    connection.execute(
        "UPDATE conversation_groups SET description = ? WHERE conversation_uuid = ?",
        ("x" * 281, "group-conversation"),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Group descriptions must be limited to 280 characters")

# Group admin roles are grantable only by the original creator to an already joined member.
group_admin_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0018_group_admin_roles.sql"
).read_text(encoding="utf-8")
connection.executescript(group_admin_sql)

connection.execute(
    """
    INSERT INTO conversation_group_admins
      (conversation_uuid, account_uuid, granted_by_account_uuid, granted_at)
    VALUES (?, ?, ?, ?)
    """,
    ("group-conversation", "third-account", "owner-account", backup_now + 30),
)
assert connection.execute(
    """
    SELECT granted_by_account_uuid FROM conversation_group_admins
    WHERE conversation_uuid = ? AND account_uuid = ?
    """,
    ("group-conversation", "third-account"),
).fetchone() == ("owner-account",), "The original creator may grant admin to a joined member"

# A member without an accepted MLS Welcome must not receive admin rights.
try:
    connection.execute(
        """
        INSERT INTO conversation_group_admins
          (conversation_uuid, account_uuid, granted_by_account_uuid, granted_at)
        VALUES (?, ?, ?, ?)
        """,
        ("group-conversation", "regular-account", "owner-account", backup_now + 30),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A not-yet-joined member must not receive group admin rights")

# The group owner is implicit owner, never a separately grantable admin.
try:
    connection.execute(
        """
        INSERT INTO conversation_group_admins
          (conversation_uuid, account_uuid, granted_by_account_uuid, granted_at)
        VALUES (?, ?, ?, ?)
        """,
        ("group-conversation", "owner-account", "owner-account", backup_now + 30),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("The group owner must not be added as an admin role")

# A non-owner cannot forge the grantor identity.
try:
    connection.execute(
        """
        INSERT INTO conversation_group_admins
          (conversation_uuid, account_uuid, granted_by_account_uuid, granted_at)
        VALUES (?, ?, ?, ?)
        """,
        ("group-conversation", "third-account", "regular-account", backup_now + 30),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Only the original group owner may grant admin roles")

# Explicit demotion removes only the role; group membership remains intact.
connection.execute(
    "DELETE FROM conversation_group_admins WHERE conversation_uuid = ? AND account_uuid = ?",
    ("group-conversation", "third-account"),
)
assert connection.execute(
    "SELECT COUNT(*) FROM conversation_group_admins WHERE conversation_uuid = ? AND account_uuid = ?",
    ("group-conversation", "third-account"),
).fetchone() == (0,), "The original creator can revoke a group admin role"
connection.execute(
    """
    INSERT INTO conversation_group_admins
      (conversation_uuid, account_uuid, granted_by_account_uuid, granted_at)
    VALUES (?, ?, ?, ?)
    """,
    ("group-conversation", "third-account", "owner-account", backup_now + 30),
)

print("SKY group admin role schema checks passed.")

# Group invite links store only a token digest, expire within 30 days,
# can be revoked, and create requests without granting group membership.
group_invite_links_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0019_group_invite_links.sql"
).read_text(encoding="utf-8")
connection.executescript(group_invite_links_sql)

invite_link_id = "80000000-0000-4000-8000-000000000001"
invite_token_digest = "Z" * 43
invite_created_at = backup_now + 30
invite_expires_at = invite_created_at + 7 * 24 * 60 * 60 * 1000
connection.execute(
    """
    INSERT INTO conversation_group_invite_links (
      invite_link_uuid, conversation_uuid, token_digest,
      created_by_account_uuid, created_by_device_uuid,
      created_at, expires_at, max_uses
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        invite_link_id, "group-conversation", invite_token_digest,
        "owner-account", "group-owner-device",
        invite_created_at, invite_expires_at, 100,
    ),
)
assert connection.execute(
    """
    SELECT conversation_uuid, token_digest, uses_count, max_uses, revoked_at
    FROM conversation_group_invite_links WHERE invite_link_uuid = ?
    """,
    (invite_link_id,),
).fetchone() == (
    "group-conversation", invite_token_digest, 0, 100, None
), "A group invite link stores a digest and starts unused/active"

try:
    connection.execute(
        "UPDATE conversation_group_invite_links SET token_digest = ? WHERE invite_link_uuid = ?",
        ("A" * 43, invite_link_id),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("An issued group invite token digest must be immutable")


# A sibling owner device cannot create a link even if it belongs to the owner account.
try:
    connection.execute(
        """
        INSERT INTO conversation_group_invite_links (
          invite_link_uuid, conversation_uuid, token_digest,
          created_by_account_uuid, created_by_device_uuid,
          created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "80000000-0000-4000-8000-000000000002",
            "group-conversation", "Y" * 43,
            "owner-account", "group-owner-sibling-device",
            invite_created_at, invite_expires_at,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Only the exact original creator device may issue a group invite link")

# Invite links cannot live longer than 30 days or have an invalid expiry.
try:
    connection.execute(
        """
        INSERT INTO conversation_group_invite_links (
          invite_link_uuid, conversation_uuid, token_digest,
          created_by_account_uuid, created_by_device_uuid,
          created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "80000000-0000-4000-8000-000000000003",
            "group-conversation", "X" * 43,
            "owner-account", "group-owner-device",
            invite_created_at, invite_created_at + 30 * 24 * 60 * 60 * 1000 + 1,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A group invite link must expire within 30 days")

# A link creates a join request for an account outside the group; it does not
# insert a conversation member or an MLS joined-device row.
insert_account("fourth-account", "444444444", "fourth-login-hmac")
join_request_id = "80000000-0000-4000-8000-000000000004"
connection.execute(
    """
    INSERT INTO conversation_group_join_requests (
      request_uuid, conversation_uuid, account_uuid, invite_link_uuid,
      status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'pending', ?, ?)
    """,
    (
        join_request_id, "group-conversation", "fourth-account",
        invite_link_id, invite_created_at, invite_created_at,
    ),
)
assert connection.execute(
    """
    SELECT status FROM conversation_group_join_requests
    WHERE request_uuid = ?
    """,
    (join_request_id,),
).fetchone() == ("pending",)
assert connection.execute(
    """
    SELECT COUNT(*) FROM conversation_members
    WHERE conversation_uuid = ? AND account_uuid = ?
    """,
    ("group-conversation", "fourth-account"),
).fetchone() == (0,), "Requesting membership must not grant conversation membership"
assert connection.execute(
    """
    SELECT COUNT(*) FROM conversation_group_devices
    WHERE conversation_uuid = ? AND account_uuid = ?
    """,
    ("group-conversation", "fourth-account"),
).fetchone() == (0,), "Requesting membership must not grant MLS device membership"

# One account may have only one pending request per group.
try:
    connection.execute(
        """
        INSERT INTO conversation_group_join_requests (
          request_uuid, conversation_uuid, account_uuid, invite_link_uuid,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'pending', ?, ?)
        """,
        (
            "80000000-0000-4000-8000-000000000005",
            "group-conversation", "fourth-account",
            invite_link_id, invite_created_at + 1, invite_created_at + 1,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A user cannot create duplicate pending requests for one group")

# Existing members cannot request to join through an invite link.
try:
    connection.execute(
        """
        INSERT INTO conversation_group_join_requests (
          request_uuid, conversation_uuid, account_uuid, invite_link_uuid,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'pending', ?, ?)
        """,
        (
            "80000000-0000-4000-8000-000000000006",
            "group-conversation", "third-account",
            invite_link_id, invite_created_at + 2, invite_created_at + 2,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A current group member cannot create a join request")

# Declining closes the pending request without membership; the person can
# submit a fresh request later using an active link.
connection.execute(
    """
    UPDATE conversation_group_join_requests
    SET status = 'declined', updated_at = ?
    WHERE request_uuid = ? AND status = 'pending'
    """,
    (invite_created_at + 3, join_request_id),
)
try:
    connection.execute(
        """
        UPDATE conversation_group_join_requests
        SET status = 'pending', updated_at = ?
        WHERE request_uuid = ?
        """,
        (invite_created_at + 4, join_request_id),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A declined group join request cannot be reopened")

connection.execute(
    """
    INSERT INTO conversation_group_join_requests (
      request_uuid, conversation_uuid, account_uuid, invite_link_uuid,
      status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'pending', ?, ?)
    """,
    (
        "80000000-0000-4000-8000-000000000007",
        "group-conversation", "fourth-account",
        invite_link_id, invite_created_at + 4, invite_created_at + 4,
    ),
)
connection.execute(
    """
    UPDATE conversation_group_invite_links
    SET uses_count = uses_count + 1
    WHERE invite_link_uuid = ?
    """,
    (invite_link_id,),
)
assert connection.execute(
    """
    SELECT uses_count, max_uses FROM conversation_group_invite_links
    WHERE invite_link_uuid = ?
    """,
    (invite_link_id,),
).fetchone() == (1, 100)

try:
    connection.execute(
        """
        UPDATE conversation_group_invite_links
        SET uses_count = uses_count + 2
        WHERE invite_link_uuid = ?
        """,
        (invite_link_id,),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Invite link usage must advance only once per accepted join request")


connection.execute(
    """
    UPDATE conversation_group_invite_links
    SET revoked_at = ?
    WHERE invite_link_uuid = ? AND revoked_at IS NULL
    """,
    (invite_created_at + 5, invite_link_id),
)
assert connection.execute(
    "SELECT revoked_at IS NOT NULL FROM conversation_group_invite_links WHERE invite_link_uuid = ?",
    (invite_link_id,),
).fetchone() == (1,), "A group owner must be able to revoke the active invite link"

try:
    connection.execute(
        "UPDATE conversation_group_invite_links SET revoked_at = NULL WHERE invite_link_uuid = ?",
        (invite_link_id,),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A revoked group invite link cannot be reactivated")

print("SKY expiring group invite link and join request schema checks passed.")

removal_created_at = backup_now + 31
try:
    connection.execute(
        """
        INSERT INTO mls_group_member_removal_coordinators (
            conversation_uuid, removed_account_uuid, removed_device_uuid,
            coordinator_account_uuid, coordinator_device_uuid, claim_generation, created_at
        ) VALUES (?, ?, ?, ?, ?, 1, ?)
        """,
        (
            "group-conversation", "third-account", "group-third-device",
            "owner-account", "group-owner-sibling-device", removal_created_at,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A sibling creator device must not claim group member removal")

try:
    connection.execute(
        """
        INSERT INTO mls_group_member_removal_coordinators (
            conversation_uuid, removed_account_uuid, removed_device_uuid,
            coordinator_account_uuid, coordinator_device_uuid, claim_generation, created_at
        ) VALUES (?, ?, ?, ?, ?, 1, ?)
        """,
        (
            "group-conversation", "owner-account", "group-owner-device",
            "owner-account", "group-owner-device", removal_created_at,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("The group creator cannot remove its own MLS identity")

connection.execute(
    """
    INSERT INTO mls_group_member_removal_coordinators (
        conversation_uuid, removed_account_uuid, removed_device_uuid,
        coordinator_account_uuid, coordinator_device_uuid, claim_generation, created_at
    ) VALUES (?, ?, ?, ?, ?, 1, ?)
    """,
    (
        "group-conversation", "third-account", "group-third-device",
        "owner-account", "group-owner-device", removal_created_at,
    ),
)
assert connection.execute(
    """
    SELECT removed_device_uuid, coordinator_device_uuid, delivery_uuid, claim_generation
    FROM mls_group_member_removal_coordinators
    WHERE conversation_uuid = ? AND removed_account_uuid = ?
    """,
    ("group-conversation", "third-account"),
).fetchone() == (
    "group-third-device", "group-owner-device", None, 1
), "The original creator device must own the pending removal claim"

# No other membership-changing operation can start before this claim is committed.
try:
    connection.execute(
        """
        INSERT INTO conversation_group_pending_invites (
            conversation_uuid, account_uuid, created_at
        ) VALUES (?, ?, ?)
        """,
        ("group-conversation", "regular-account", removal_created_at + 1),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A pending member removal must block a new invitation")

removal_delivery_id = "70000000-0000-4000-8000-000000000016"
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, NULL, NULL, ?, 'commit', ?, ?, ?, ?)
    """,
    (
        removal_delivery_id,
        "group-conversation",
        "owner-account",
        "group-member-removal-commit-0001",
        sqlite3.Binary(b"group-member-removal-commit"),
        "Z" * 43,
        removal_created_at + 2,
        removal_created_at + 2 + 86_400_000,
    ),
)
commit_update = connection.execute(
    """
    UPDATE mls_group_member_removal_coordinators
    SET delivery_uuid = ?, committed_at = ?
    WHERE conversation_uuid = ? AND removed_account_uuid = ?
      AND coordinator_account_uuid = ? AND coordinator_device_uuid = ?
      AND delivery_uuid IS NULL
      AND EXISTS (
        SELECT 1 FROM mls_deliveries delivery
        WHERE delivery.delivery_uuid = ?
          AND delivery.conversation_uuid = ?
          AND delivery.sender_uuid = ?
          AND delivery.packet_type = 'commit'
      )
    """,
    (
        removal_delivery_id, removal_created_at + 2,
        "group-conversation", "third-account",
        "owner-account", "group-owner-device",
        removal_delivery_id, "group-conversation", "owner-account",
    ),
)
assert commit_update.rowcount == 1, "The claimed creator may commit exactly one Remove packet"
assert connection.execute(
    """
    SELECT delivery_uuid, committed_at
    FROM mls_group_member_removal_coordinators
    WHERE conversation_uuid = ? AND removed_account_uuid = ?
    """,
    ("group-conversation", "third-account"),
).fetchone() == (removal_delivery_id, removal_created_at + 2)

try:
    connection.execute(
        """
        UPDATE mls_group_member_removal_coordinators
        SET delivery_uuid = ?, committed_at = ?
        WHERE conversation_uuid = ? AND removed_account_uuid = ?
        """,
        ("70000000-0000-4000-8000-000000000099", removal_created_at + 3,
         "group-conversation", "third-account"),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A committed group member removal must not be replaced by a second Commit")

# Mirror the Worker's membership retirement after the Remove Commit is accepted.
connection.execute(
    "DELETE FROM conversation_group_devices WHERE conversation_uuid = ? AND account_uuid = ?",
    ("group-conversation", "third-account"),
)
connection.execute(
    "DELETE FROM conversation_members WHERE conversation_uuid = ? AND account_uuid = ?",
    ("group-conversation", "third-account"),
)
assert connection.execute(
    "SELECT COUNT(*) FROM conversation_group_devices WHERE conversation_uuid = ? AND account_uuid = ?",
    ("group-conversation", "third-account"),
).fetchone() == (0,)
assert connection.execute(
    "SELECT COUNT(*) FROM conversation_members WHERE conversation_uuid = ? AND account_uuid = ?",
    ("group-conversation", "third-account"),
).fetchone() == (0,)

# The user can later be invited back. Creating that invite clears the old
# committed coordinator row, but does not permit an uncommitted claim to expire.
connection.execute(
    "INSERT INTO conversation_members (conversation_uuid, account_uuid, joined_at) VALUES (?, ?, ?)",
    ("group-conversation", "third-account", removal_created_at + 4),
)
connection.execute(
    """
    INSERT INTO conversation_group_pending_invites (conversation_uuid, account_uuid, created_at)
    VALUES (?, ?, ?)
    """,
    ("group-conversation", "third-account", removal_created_at + 4),
)
assert connection.execute(
    """
    SELECT COUNT(*) FROM mls_group_member_removal_coordinators
    WHERE conversation_uuid = ? AND removed_account_uuid = ?
    """,
    ("group-conversation", "third-account"),
).fetchone() == (0,), "A fresh invite must clear the prior committed removal coordinator"

# Complete a fresh targeted Welcome for the re-invited account. Its new
# membership must be able to claim another removal in the later MLS epoch.
rejoin_package_id = "70000000-0000-4000-8000-000000000017"
rejoin_commit_id = "70000000-0000-4000-8000-000000000018"
rejoin_welcome_id = "70000000-0000-4000-8000-000000000019"
rejoin_created_at = removal_created_at + 5
connection.execute(
    """
    INSERT INTO mls_key_packages (
        package_uuid, account_uuid, device_uuid, payload, payload_sha256,
        attestation_signature, created_at, expires_at, claimed_by_account_uuid, claimed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        rejoin_package_id, "third-account", "group-third-device",
        sqlite3.Binary(b"rejoin-key-package"), "A" * 43, "B" * 86,
        rejoin_created_at, rejoin_created_at + 86_400_000,
        "owner-account", rejoin_created_at + 1,
    ),
)
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, NULL, NULL, ?, 'commit', ?, ?, ?, ?)
    """,
    (
        rejoin_commit_id, "group-conversation", "owner-account",
        "group-rejoin-commit-0001", sqlite3.Binary(b"rejoin-commit"),
        "C" * 43, rejoin_created_at + 1, rejoin_created_at + 1 + 86_400_000,
    ),
)
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'welcome', ?, ?, ?, ?)
    """,
    (
        rejoin_welcome_id, "group-conversation", "owner-account", "third-account",
        rejoin_package_id, "group-rejoin-welcome-0001",
        sqlite3.Binary(b"rejoin-welcome"), "D" * 43,
        rejoin_created_at + 1, rejoin_created_at + 1 + 86_400_000,
    ),
)
connection.execute(
    """
    INSERT INTO mls_device_delivery_receipts (
        delivery_uuid, account_uuid, device_uuid, delivered_at
    ) VALUES (?, ?, ?, ?)
    """,
    (rejoin_welcome_id, "third-account", "group-third-device", rejoin_created_at + 2),
)
connection.execute(
    """
    UPDATE conversation_group_pending_invites
    SET device_uuid = ?, key_package_uuid = ?, commit_delivery_uuid = ?, welcome_delivery_uuid = ?
    WHERE conversation_uuid = ?
    """,
    (
        "group-third-device", rejoin_package_id, rejoin_commit_id,
        rejoin_welcome_id, "group-conversation",
    ),
)
connection.execute(
    """
    INSERT INTO conversation_group_devices (
        conversation_uuid, account_uuid, device_uuid, joined_at
    ) VALUES (?, ?, ?, ?)
    """,
    ("group-conversation", "third-account", "group-third-device", rejoin_created_at + 3),
)
connection.execute(
    "DELETE FROM conversation_group_pending_invites WHERE conversation_uuid = ?",
    ("group-conversation",),
)
assert connection.execute(
    """
    SELECT COUNT(*) FROM conversation_group_devices
    WHERE conversation_uuid = ? AND account_uuid = ?
    """,
    ("group-conversation", "third-account"),
).fetchone() == (1,), "The removed account must be able to rejoin after a fresh targeted Welcome"

connection.execute(
    """
    INSERT INTO mls_group_member_removal_coordinators (
        conversation_uuid, removed_account_uuid, removed_device_uuid,
        coordinator_account_uuid, coordinator_device_uuid, claim_generation, created_at
    ) VALUES (?, ?, ?, ?, ?, 1, ?)
    """,
    (
        "group-conversation", "third-account", "group-third-device",
        "owner-account", "group-owner-device", rejoin_created_at + 4,
    ),
)
assert connection.execute(
    """
    SELECT claim_generation, delivery_uuid
    FROM mls_group_member_removal_coordinators
    WHERE conversation_uuid = ? AND removed_account_uuid = ?
    """,
    ("group-conversation", "third-account"),
).fetchone() == (1, None), "A rejoined account must be removable again in the new group epoch"

print("SKY MLS group member removal coordination and re-invite schema checks passed.")

# Public user avatars are stored separately from private message ciphertext and
# are bounded, account-scoped profile metadata.
avatar_migration_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0028_user_profile_avatars.sql"
).read_text(encoding="utf-8")
connection.executescript(avatar_migration_sql)
avatar_bytes = sqlite3.Binary(b"\xff\xd8sky-avatar\xff\xd9")
connection.execute(
    """
    INSERT INTO account_profile_avatars (account_uuid, image_data, byte_size, updated_at)
    VALUES (?, ?, ?, ?)
    """,
    ("regular-account", avatar_bytes, len(avatar_bytes), challenge_now),
)
assert connection.execute(
    "SELECT byte_size, updated_at FROM account_profile_avatars WHERE account_uuid = ?",
    ("regular-account",),
).fetchone() == (len(avatar_bytes), challenge_now)

try:
    connection.execute(
        """
        INSERT INTO account_profile_avatars (account_uuid, image_data, byte_size, updated_at)
        VALUES (?, ?, ?, ?)
        """,
        ("owner-account", sqlite3.Binary(b"x" * (256 * 1024 + 1)), 256 * 1024 + 1, challenge_now),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Profile avatars above 256 KiB must be rejected")

try:
    connection.execute(
        """
        INSERT INTO account_profile_avatars (account_uuid, image_data, byte_size, updated_at)
        VALUES (?, ?, ?, ?)
        """,
        ("missing-profile-account", avatar_bytes, len(avatar_bytes), challenge_now),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Profile avatars must reference an existing messenger account")

print("SKY public profile avatar storage constraints passed.")

# KeyPackage publishing quotas follow registered devices, not whole accounts.
device_rate_limit_migration_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0029_mls_device_key_package_rate_limits.sql"
).read_text(encoding="utf-8")
connection.executescript(device_rate_limit_migration_sql)
connection.executemany(
    """
    INSERT INTO mls_device_rate_limits (account_uuid, device_uuid, action, window_start, hits)
    VALUES (?, ?, ?, ?, ?)
    """,
    (
        ("regular-account", "device-user-one", "key-package-publish", challenge_now, 1),
        ("regular-account", "device-user-two", "key-package-publish", challenge_now, 1),
    ),
)
assert connection.execute(
    "SELECT COUNT(*) FROM mls_device_rate_limits WHERE account_uuid = ? AND action = ? AND window_start = ?",
    ("regular-account", "key-package-publish", challenge_now),
).fetchone()[0] == 2, "Two devices on one account must have independent KeyPackage rate-limit buckets"

try:
    connection.execute(
        """
        INSERT INTO mls_device_rate_limits (account_uuid, device_uuid, action, window_start, hits)
        VALUES (?, ?, ?, ?, ?)
        """,
        ("regular-account", "device-user-one", "key-package-publish", challenge_now, 1),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A device must have only one KeyPackage rate-limit counter per window")

print("SKY per-device MLS KeyPackage rate-limit migration constraints passed.")


# Seed one legacy in-flight named-group invitation using the pre-0031 schema.
# Migration 0031 must infer its source device from the unique old group membership
# and preserve retry/finalize semantics after adding sender-device binding columns.
connection.execute(
    "DELETE FROM mls_group_member_removal_coordinators WHERE conversation_uuid = ? AND removed_account_uuid = ?",
    ("group-conversation", "third-account"),
)
connection.execute(
    "DELETE FROM conversation_group_devices WHERE conversation_uuid = ? AND account_uuid = ?",
    ("group-conversation", "third-account"),
)
legacy_package_id = "70000000-0000-4000-8000-000000000034"
legacy_commit_id = "70000000-0000-4000-8000-000000000035"
legacy_welcome_id = "70000000-0000-4000-8000-000000000036"
legacy_invite_time = rejoin_created_at + 10
connection.execute(
    "INSERT INTO conversation_group_pending_invites (conversation_uuid, account_uuid, created_at) VALUES (?, ?, ?)",
    ("group-conversation", "third-account", legacy_invite_time),
)
connection.execute(
    """
    INSERT INTO mls_key_packages (
        package_uuid, account_uuid, device_uuid, payload, payload_sha256,
        attestation_signature, created_at, expires_at, claimed_by_account_uuid, claimed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        legacy_package_id, "third-account", "group-third-device",
        sqlite3.Binary(b"legacy-group-key-package"), "E" * 43, "F" * 86,
        legacy_invite_time, legacy_invite_time + 86_400_000,
        "owner-account", legacy_invite_time + 1,
    ),
)
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, NULL, NULL, ?, 'commit', ?, ?, ?, ?)
    """,
    (
        legacy_commit_id, "group-conversation", "owner-account",
        "legacy-group-commit-0031", sqlite3.Binary(b"legacy-group-commit"),
        "G" * 43, legacy_invite_time + 1, legacy_invite_time + 1 + 86_400_000,
    ),
)
connection.execute(
    """
    INSERT INTO mls_delivery_exclusions (
        delivery_uuid, excluded_account_uuid, excluded_device_uuid, key_package_uuid, created_at
    ) VALUES (?, ?, ?, ?, ?)
    """,
    (
        legacy_commit_id, "third-account", "group-third-device",
        legacy_package_id, legacy_invite_time + 1,
    ),
)
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, recipient_uuid, key_package_uuid,
        client_message_id, packet_type, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'welcome', ?, ?, ?, ?)
    """,
    (
        legacy_welcome_id, "group-conversation", "owner-account", "third-account",
        legacy_package_id, "legacy-group-welcome-0031",
        sqlite3.Binary(b"legacy-group-welcome"), "H" * 43,
        legacy_invite_time + 1, legacy_invite_time + 1 + 86_400_000,
    ),
)
connection.execute(
    """
    UPDATE conversation_group_pending_invites
    SET device_uuid = ?, key_package_uuid = ?, commit_delivery_uuid = ?, welcome_delivery_uuid = ?
    WHERE conversation_uuid = ? AND account_uuid = ?
    """,
    (
        "group-third-device", legacy_package_id, legacy_commit_id, legacy_welcome_id,
        "group-conversation", "third-account",
    ),
)

# Migration 0031: add separately authorized MLS membership for each account device.
# All pre-existing group/device memberships, group conversations, and pending
# invitations must survive the table rebuild unchanged.
existing_group_device_rows = connection.execute(
    "SELECT conversation_uuid, account_uuid, device_uuid, joined_at "
    "FROM conversation_group_devices ORDER BY conversation_uuid, account_uuid, device_uuid"
).fetchall()
existing_group_pending_rows = connection.execute(
    "SELECT conversation_uuid, account_uuid, device_uuid, key_package_uuid, "
    "commit_delivery_uuid, welcome_delivery_uuid, created_at "
    "FROM conversation_group_pending_invites ORDER BY conversation_uuid"
).fetchall()
device_membership_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0031_mls_device_scoped_group_membership.sql"
).read_text(encoding="utf-8")
connection.executescript(device_membership_sql)

# Cross-table epoch guards must survive rebuilding both MLS membership tables.
required_group_epoch_triggers = {
    "conversation_group_devices_require_creator_or_accepted_welcome",
    "conversation_group_admins_require_joined_non_owner",
    "conversation_group_invite_links_require_creator_device",
    "conversation_group_pending_invites_require_matching_commit_and_welcome",
    "conversation_group_pending_invites_block_member_removal",
    "conversation_group_pending_invites_reset_committed_member_removal",
    "mls_group_member_removal_coordinators_require_valid_claim",
    "mls_group_member_removal_coordinators_commit_once",
    "mls_device_revocation_coordinators_block_group_epoch_conflicts",
}
installed_group_epoch_triggers = {
    row[0] for row in connection.execute(
        "SELECT name FROM sqlite_master WHERE type = 'trigger'"
    ).fetchall()
}
missing_group_epoch_triggers = required_group_epoch_triggers - installed_group_epoch_triggers
assert not missing_group_epoch_triggers, (
    "Migration 0031 must restore every cross-table group epoch guard: "
    + ", ".join(sorted(missing_group_epoch_triggers))
)

assert connection.execute(
    "SELECT conversation_uuid, account_uuid, device_uuid, joined_at "
    "FROM conversation_group_devices ORDER BY conversation_uuid, account_uuid, device_uuid"
).fetchall() == existing_group_device_rows, "Migration 0031 must preserve every existing MLS group device membership"
assert connection.execute(
    "SELECT conversation_uuid, account_uuid, device_uuid, key_package_uuid, "
    "commit_delivery_uuid, welcome_delivery_uuid, created_at "
    "FROM conversation_group_pending_invites ORDER BY conversation_uuid"
).fetchall() == existing_group_pending_rows, "Migration 0031 must preserve any outstanding group invitation state"

assert connection.execute(
    "SELECT sender_device_uuid FROM mls_deliveries WHERE delivery_uuid = ?",
    (legacy_commit_id,),
).fetchone() == ("group-owner-device",), "Migration 0031 must backfill the legacy group Commit sender device"
assert connection.execute(
    "SELECT claimed_by_device_uuid FROM mls_key_packages WHERE package_uuid = ?",
    (legacy_package_id,),
).fetchone() == ("group-owner-device",), "Migration 0031 must backfill the legacy claimed KeyPackage source device"

# Remove only this migration-test fixture; no real group state is ever cleared.
connection.execute(
    "DELETE FROM conversation_group_pending_invites WHERE conversation_uuid = ? AND account_uuid = ?",
    ("group-conversation", "third-account"),
)

group_device_pk = [
    row[1] for row in sorted(
        connection.execute("PRAGMA table_info(conversation_group_devices)").fetchall(),
        key=lambda item: item[5] if item[5] else 999,
    ) if row[5]
]
assert group_device_pk == [
    "conversation_uuid", "account_uuid", "device_uuid"
], "MLS group membership must be unique per device, not per account"

package_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(mls_key_packages)").fetchall()
}
delivery_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(mls_deliveries)").fetchall()
}
pending_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(conversation_group_pending_invites)").fetchall()
}
assert "claimed_by_device_uuid" in package_columns
assert "sender_device_uuid" in delivery_columns
assert "device_welcome_delivery_uuid" in pending_columns

# Register a second active device for the owner. It is not a group member yet.
secondary_device_id = "group-owner-secondary-device-v2"
connection.execute(
    """
    INSERT INTO account_devices (
        device_uuid, account_uuid, signing_public_key,
        signing_key_fingerprint, created_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    (
        secondary_device_id, "owner-account", "P" * 43, "sky-owner-secondary-device-fingerprint-0031",
        backup_now + 100, backup_now + 100,
    ),
)

# The already-joined primary device requests a serialized, same-account rejoin.
connection.execute(
    """
    INSERT INTO conversation_group_pending_invites (
        conversation_uuid, account_uuid, created_at
    ) VALUES (?, ?, ?)
    """,
    ("group-conversation", "owner-account", backup_now + 101),
)

self_package_id = "70000000-0000-4000-8000-000000000031"
self_commit_id = "70000000-0000-4000-8000-000000000032"
self_welcome_id = "70000000-0000-4000-8000-000000000033"
self_delivery_time = backup_now + 102
connection.execute(
    """
    INSERT INTO mls_key_packages (
        package_uuid, account_uuid, device_uuid, payload, payload_sha256,
        attestation_signature, created_at, expires_at, claimed_by_account_uuid,
        claimed_by_device_uuid, claimed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        self_package_id, "owner-account", secondary_device_id,
        sqlite3.Binary(b"secondary-device-key-package"), "A" * 43, "B" * 86,
        self_delivery_time, self_delivery_time + 86_400_000,
        "owner-account", "group-owner-device", self_delivery_time + 1,
    ),
)
connection.execute(
    """
    INSERT INTO mls_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, sender_device_uuid,
        recipient_uuid, key_package_uuid, client_message_id, packet_type,
        payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, NULL, NULL, ?, 'commit', ?, ?, ?, ?)
    """,
    (
        self_commit_id, "group-conversation", "owner-account", "group-owner-device",
        "self-device-commit-0031", sqlite3.Binary(b"secondary-device-commit"),
        "C" * 43, self_delivery_time + 2, self_delivery_time + 2 + 86_400_000,
    ),
)
connection.execute(
    """
    INSERT INTO mls_delivery_exclusions (
        delivery_uuid, excluded_account_uuid, excluded_device_uuid, key_package_uuid, created_at
    ) VALUES (?, ?, ?, ?, ?)
    """,
    (
        self_commit_id, "owner-account", secondary_device_id,
        self_package_id, self_delivery_time + 2,
    ),
)
connection.execute(
    """
    INSERT INTO mls_device_welcome_deliveries (
        delivery_uuid, conversation_uuid, sender_uuid, sender_device_uuid,
        recipient_uuid, recipient_device_uuid, key_package_uuid,
        client_message_id, payload, payload_sha256, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """,
    (
        self_welcome_id, "group-conversation", "owner-account", "group-owner-device",
        "owner-account", secondary_device_id, self_package_id,
        "self-device-welcome-0031", sqlite3.Binary(b"secondary-device-welcome"),
        "D" * 43, self_delivery_time + 3, self_delivery_time + 3 + 86_400_000,
    ),
)
connection.execute(
    """
    UPDATE conversation_group_pending_invites
    SET device_uuid = ?, key_package_uuid = ?, commit_delivery_uuid = ?,
        device_welcome_delivery_uuid = ?
    WHERE conversation_uuid = ? AND account_uuid = ?
    """,
    (
        secondary_device_id, self_package_id, self_commit_id, self_welcome_id,
        "group-conversation", "owner-account",
    ),
)

# Before this exact target device accepts its Welcome, it must not be a member.
try:
    connection.execute(
        """
        INSERT INTO conversation_group_devices (
            conversation_uuid, account_uuid, device_uuid, joined_at
        ) VALUES (?, ?, ?, ?)
        """,
        ("group-conversation", "owner-account", secondary_device_id, self_delivery_time + 4),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A sibling device must not join its group before accepting its own Welcome")

# The ACK path records acceptance first, then adds a separate MLS device leaf.
connection.execute(
    "UPDATE mls_device_welcome_deliveries SET delivered_at = ? WHERE delivery_uuid = ?",
    (self_delivery_time + 5, self_welcome_id),
)
connection.execute(
    """
    INSERT INTO conversation_group_devices (
        conversation_uuid, account_uuid, device_uuid, joined_at
    )
    SELECT pending.conversation_uuid, pending.account_uuid, pending.device_uuid, ?
    FROM conversation_group_pending_invites pending
    INNER JOIN mls_device_welcome_deliveries welcome
      ON welcome.delivery_uuid = pending.device_welcome_delivery_uuid
     AND welcome.conversation_uuid = pending.conversation_uuid
     AND welcome.recipient_uuid = pending.account_uuid
     AND welcome.recipient_device_uuid = pending.device_uuid
     AND welcome.key_package_uuid = pending.key_package_uuid
     AND welcome.delivered_at IS NOT NULL
    WHERE pending.conversation_uuid = ?
      AND pending.account_uuid = ?
      AND pending.device_uuid = ?
      AND pending.device_welcome_delivery_uuid = ?
    """,
    (
        self_delivery_time + 6, "group-conversation", "owner-account",
        secondary_device_id, self_welcome_id,
    ),
)
assert connection.execute(
    """
    SELECT COUNT(*) FROM conversation_group_devices
    WHERE conversation_uuid = ? AND account_uuid = ?
    """,
    ("group-conversation", "owner-account"),
).fetchone() == (2,), "The same account must retain distinct, independently joined MLS device leaves"

connection.execute(
    "DELETE FROM conversation_group_pending_invites WHERE conversation_uuid = ? AND account_uuid = ?",
    ("group-conversation", "owner-account"),
)
assert connection.execute(
    """
    SELECT COUNT(*) FROM conversation_group_devices
    WHERE conversation_uuid = ? AND account_uuid = ?
    """,
    ("group-conversation", "owner-account"),
).fetchone() == (2,), "Clearing the pending slot must not remove joined device leaves"

print("SKY same-account MLS device Welcome/ACK membership checks passed.")


# Migration 0032: persist only authenticated 1:1 call state and opaque WebRTC
# signaling. The media stream itself must never be written to PostgreSQL.
voice_calls_sql = (
    Path(__file__).resolve().parents[1] / "migrations" / "0032_voice_calls.sql"
).read_text(encoding="utf-8")
connection.executescript(voice_calls_sql)

voice_caller_device = "70000000-0000-4000-8000-000000000101"
voice_callee_device = "70000000-0000-4000-8000-000000000102"
connection.executemany(
    """
    INSERT INTO account_devices (
        device_uuid, account_uuid, signing_public_key,
        signing_key_fingerprint, created_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    """,
    [
        (
            voice_caller_device, "owner-account", "V" * 43,
            "voice-caller-0032-" + "0" * 25,
            backup_now + 200, backup_now + 200,
        ),
        (
            voice_callee_device, "regular-account", "W" * 43,
            "voice-callee-0032-" + "0" * 25,
            backup_now + 200, backup_now + 200,
        ),
    ],
)

voice_call_id = "70000000-0000-4000-8000-000000000103"
voice_call_now = backup_now + 300
connection.execute(
    """
    INSERT INTO voice_calls (
        call_uuid, conversation_uuid, caller_account_uuid, caller_device_uuid,
        callee_account_uuid, media_kind, status, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, 'audio', 'ringing', ?, ?)
    """,
    (
        voice_call_id, "direct-conversation", "owner-account", voice_caller_device,
        "regular-account", voice_call_now, voice_call_now + 45_000,
    ),
)
connection.execute(
    """
    INSERT INTO voice_call_signals (
        signal_uuid, call_uuid, sender_account_uuid, sender_device_uuid,
        signal_type, payload_json, created_at
    ) VALUES (?, ?, ?, ?, 'offer', ?, ?)
    """,
    (
        "70000000-0000-4000-8000-000000000104", voice_call_id,
        "owner-account", voice_caller_device,
        '{"type":"offer","sdp":"v=0\\r\\no=- 1 1 IN IP4 127.0.0.1\\r\\ns=SKY voice test"}',
        voice_call_now,
    ),
)

try:
    connection.execute(
        """
        INSERT INTO voice_calls (
            call_uuid, conversation_uuid, caller_account_uuid, caller_device_uuid,
            callee_account_uuid, media_kind, status, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, 'audio', 'ringing', ?, ?)
        """,
        (
            "70000000-0000-4000-8000-000000000105", "direct-conversation",
            "owner-account", voice_caller_device, "regular-account",
            voice_call_now + 1, voice_call_now + 45_001,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("One account must not have two concurrent active voice calls")

# The separate caller/callee unique indexes are not enough on their own:
# the same two users must not be able to create a crossed pair of active calls.
try:
    connection.execute(
        """
        INSERT INTO voice_calls (
            call_uuid, conversation_uuid, caller_account_uuid, caller_device_uuid,
            callee_account_uuid, media_kind, status, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, 'audio', 'ringing', ?, ?)
        """,
        (
            "70000000-0000-4000-8000-000000000110", "direct-conversation",
            "regular-account", voice_callee_device, "owner-account",
            voice_call_now + 2, voice_call_now + 45_002,
        ),
    )
except sqlite3.IntegrityError as error:
    assert "voice_call_participant_already_active" in str(error), str(error)
else:
    raise AssertionError("The same two users must not join two crossed active calls")

try:
    connection.execute(
        """
        INSERT INTO voice_calls (
            call_uuid, conversation_uuid, caller_account_uuid, caller_device_uuid,
            callee_account_uuid, media_kind, status, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, 'audio', 'ringing', ?, ?)
        """,
        (
            "70000000-0000-4000-8000-000000000106", "group-conversation",
            "owner-account", voice_caller_device, "third-account",
            voice_call_now + 2, voice_call_now + 45_002,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("Voice calls must be restricted to 1:1 direct conversations")

connection.execute(
    """
    UPDATE voice_calls
    SET status = 'accepted', callee_device_uuid = ?, accepted_at = ?
    WHERE call_uuid = ? AND status = 'ringing'
    """,
    (voice_callee_device, voice_call_now + 1, voice_call_id),
)
connection.execute(
    """
    INSERT INTO voice_call_signals (
        signal_uuid, call_uuid, sender_account_uuid, sender_device_uuid,
        signal_type, payload_json, created_at
    ) VALUES (?, ?, ?, ?, 'answer', ?, ?)
    """,
    (
        "70000000-0000-4000-8000-000000000107", voice_call_id,
        "regular-account", voice_callee_device,
        '{"type":"answer","sdp":"v=0\\r\\no=- 2 2 IN IP4 127.0.0.1\\r\\ns=SKY voice test"}',
        voice_call_now + 1,
    ),
)
connection.execute(
    """
    INSERT INTO voice_call_signals (
        signal_uuid, call_uuid, sender_account_uuid, sender_device_uuid,
        signal_type, payload_json, created_at
    ) VALUES (?, ?, ?, ?, 'ice', ?, ?)
    """,
    (
        "70000000-0000-4000-8000-000000000108", voice_call_id,
        "owner-account", voice_caller_device,
        '{"candidate":"candidate:1 1 UDP 1 127.0.0.1 50000 typ host"}',
        voice_call_now + 2,
    ),
)

try:
    connection.execute(
        """
        INSERT INTO voice_call_signals (
            signal_uuid, call_uuid, sender_account_uuid, sender_device_uuid,
            signal_type, payload_json, created_at
        ) VALUES (?, ?, ?, ?, 'ice', ?, ?)
        """,
        (
            "70000000-0000-4000-8000-000000000109", voice_call_id,
            "owner-account", voice_callee_device,
            '{"candidate":"forged"}', voice_call_now + 3,
        ),
    )
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("A call signal must be bound to the exact registered participant device")

assert connection.execute(
    "SELECT media_kind, status, caller_device_uuid, callee_device_uuid "
    "FROM voice_calls WHERE call_uuid = ?",
    (voice_call_id,),
).fetchone() == (
    "audio", "accepted", voice_caller_device, voice_callee_device
)
assert connection.execute(
    "SELECT COUNT(*) FROM voice_call_signals WHERE call_uuid = ?",
    (voice_call_id,),
).fetchone() == (3,)

call_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(voice_calls)").fetchall()
}
assert "audio_data" not in call_columns and "recording_data" not in call_columns, (
    "Voice calls must store signaling metadata only, never audio or recordings"
)
print("SKY one-to-one voice call state, device binding and signaling schema checks passed.")

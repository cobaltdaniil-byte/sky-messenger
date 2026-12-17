#!/usr/bin/env python3
"""Exercise the additive Stories schema and its constraints in SQLite."""

from pathlib import Path
import sqlite3

migration_dir = Path(__file__).resolve().parents[1] / "migrations"
migration = (
    (migration_dir / "0037_stories.sql").read_text(encoding="utf-8")
    + "\\n"
    + (migration_dir / "0038_story_author_identity.sql").read_text(encoding="utf-8")
)

db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
db.executescript("""
CREATE TABLE accounts (
  account_uuid TEXT PRIMARY KEY
);
INSERT INTO accounts(account_uuid) VALUES
  ('author-account'), ('viewer-account'), ('excluded-account');
""")
db.executescript(migration)

db.execute("""
INSERT INTO stories (
  story_uuid, author_account_uuid, author_public_id_at_creation,
  story_kind, content_type, content_envelope_json, thumbnail_envelope_json,
  caption_envelope_json, audience_mode, byte_size, created_at, expires_at
) VALUES (?, ?, ?, 'text', 'text/plain', ?, NULL, NULL, 'contacts', 24, 1000, 86500000)
""", ("story-one", "author-account", "123456789", '{"encrypted":true}'))

db.execute("""
INSERT INTO story_audience(story_uuid, viewer_account_uuid, added_at)
VALUES ('story-one', 'viewer-account', 1001)
""")
db.execute("""
INSERT INTO story_views(story_uuid, viewer_account_uuid, viewed_at)
VALUES ('story-one', 'viewer-account', 1002)
""")
db.execute("""
INSERT INTO story_reactions(story_uuid, viewer_account_uuid, reaction, created_at, updated_at)
VALUES ('story-one', 'viewer-account', '❤️', 1003, 1003)
""")
db.execute("""
INSERT INTO story_exclusions(author_account_uuid, excluded_account_uuid, created_at)
VALUES ('author-account', 'excluded-account', 1004)
""")

assert db.execute(
    "SELECT COUNT(*) FROM story_audience WHERE story_uuid = 'story-one'"
).fetchone() == (1,)
assert db.execute(
    "SELECT COUNT(*) FROM story_views WHERE story_uuid = 'story-one'"
).fetchone() == (1,)
assert db.execute(
    "SELECT reaction FROM story_reactions WHERE story_uuid = 'story-one'"
).fetchone() == ('❤️',)
assert db.execute(
    "SELECT author_public_id_at_creation FROM stories WHERE story_uuid = 'story-one'"
).fetchone() == ("123456789",)

def must_reject(sql: str, values: tuple, message: str) -> None:
    try:
        db.execute(sql, values)
    except sqlite3.IntegrityError:
        return
    raise AssertionError(message)

must_reject(
    """INSERT INTO stories (
      story_uuid, author_account_uuid, story_kind, content_type,
      content_envelope_json, audience_mode, byte_size, created_at, expires_at
    ) VALUES (?, ?, 'video', 'image/jpeg', '{}', 'contacts', 10, 100, 200)""",
    ("story-bad-type", "author-account"),
    "Story media kind/type mismatch must be rejected",
)
must_reject(
    """INSERT INTO stories (
      story_uuid, author_account_uuid, story_kind, content_type,
      content_envelope_json, audience_mode, byte_size, created_at, expires_at
    ) VALUES (?, ?, 'photo', 'image/jpeg', '{}', 'contacts', 0, 100, 200)""",
    ("story-bad-size", "author-account"),
    "Empty or oversized story media must be rejected",
)
must_reject(
    """INSERT INTO stories (
      story_uuid, author_account_uuid, story_kind, content_type,
      content_envelope_json, audience_mode, byte_size, created_at, expires_at
    ) VALUES (?, ?, 'photo', 'image/jpeg', '{}', 'contacts', 10, 200, 200)""",
    ("story-bad-expiry", "author-account"),
    "Story expiry must be after creation",
)
must_reject(
    """INSERT INTO story_reactions(story_uuid, viewer_account_uuid, reaction, created_at, updated_at)
       VALUES ('story-one', 'viewer-account', '🚀', 1005, 1005)""",
    (),
    "Unsupported story reactions must be rejected",
)
must_reject(
    """INSERT INTO story_exclusions(author_account_uuid, excluded_account_uuid, created_at)
       VALUES ('author-account', 'author-account', 1005)""",
    (),
    "Users must not exclude themselves",
)

db.execute("DELETE FROM stories WHERE story_uuid = 'story-one'")
for table in ("story_audience", "story_views", "story_reactions"):
    assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone() == (0,), (
        f"{table} rows must cascade when a story is deleted"
    )

db.execute("DELETE FROM accounts WHERE account_uuid = 'author-account'")
assert db.execute("SELECT COUNT(*) FROM story_exclusions").fetchone() == (0,)

print("SKY Stories migration checks passed.")

-- Metadata for named MLS group conversations. The conversation and member rows
-- remain authoritative for access; this table stores only the visible group name.
CREATE TABLE IF NOT EXISTS conversation_groups (
  conversation_uuid TEXT PRIMARY KEY
    REFERENCES conversations(conversation_uuid) ON DELETE CASCADE,
  group_name TEXT NOT NULL
    CHECK (length(trim(group_name)) BETWEEN 1 AND 64),
  created_at INTEGER NOT NULL
);

CREATE TRIGGER IF NOT EXISTS conversation_groups_require_group_kind
BEFORE INSERT ON conversation_groups
WHEN (SELECT kind FROM conversations WHERE conversation_uuid = NEW.conversation_uuid) <> 'group'
BEGIN
  SELECT RAISE(ABORT, 'conversation_groups_requires_group');
END;

CREATE TRIGGER IF NOT EXISTS conversation_groups_owner_must_be_member
BEFORE INSERT ON conversation_groups
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations c
  JOIN conversation_members m
    ON m.conversation_uuid = c.conversation_uuid
   AND m.account_uuid = c.created_by
  WHERE c.conversation_uuid = NEW.conversation_uuid
    AND c.kind = 'group'
)
BEGIN
  SELECT RAISE(ABORT, 'conversation_group_owner_must_be_member');
END;

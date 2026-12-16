-- Named MLS group conversations are bound to the exact device that created
-- the initial MLS epoch. The server never substitutes another sibling device.
CREATE TABLE IF NOT EXISTS conversation_groups (
  conversation_uuid TEXT PRIMARY KEY
    REFERENCES conversations(conversation_uuid) ON DELETE CASCADE,
  group_name TEXT NOT NULL
    CHECK (length(trim(group_name)) BETWEEN 1 AND 64),
  created_by_device_uuid TEXT NOT NULL
    REFERENCES account_devices(device_uuid),
  created_at INTEGER NOT NULL
);

CREATE TRIGGER IF NOT EXISTS conversation_groups_require_group_kind
BEFORE INSERT ON conversation_groups
WHEN (SELECT kind FROM conversations WHERE conversation_uuid = NEW.conversation_uuid) <> 'group'
BEGIN
  SELECT RAISE(ABORT, 'conversation_groups_requires_group');
END;

CREATE TRIGGER IF NOT EXISTS conversation_groups_require_creator_device
BEFORE INSERT ON conversation_groups
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations c
  JOIN account_devices d
    ON d.device_uuid = NEW.created_by_device_uuid
   AND d.account_uuid = c.created_by
   AND d.revoked_at IS NULL
  WHERE c.conversation_uuid = NEW.conversation_uuid
    AND c.kind = 'group'
)
BEGIN
  SELECT RAISE(ABORT, 'conversation_group_creator_device_must_be_active');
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

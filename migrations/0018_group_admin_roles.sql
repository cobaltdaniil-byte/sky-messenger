-- Group administrators are account roles, but every privileged request must still
-- come from that member's exact active device which joined the MLS group.
-- The original creator remains the sole authority for granting/revoking roles.
CREATE TABLE IF NOT EXISTS conversation_group_admins (
  conversation_uuid TEXT NOT NULL
    REFERENCES conversation_groups(conversation_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL,
  granted_by_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid),
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_uuid, account_uuid),
  FOREIGN KEY (conversation_uuid, account_uuid)
    REFERENCES conversation_members(conversation_uuid, account_uuid)
    ON DELETE CASCADE
);

CREATE TRIGGER IF NOT EXISTS conversation_group_admins_require_joined_non_owner
BEFORE INSERT ON conversation_group_admins
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations c
  INNER JOIN conversation_group_devices joined
    ON joined.conversation_uuid = c.conversation_uuid
   AND joined.account_uuid = NEW.account_uuid
  INNER JOIN account_devices device
    ON device.device_uuid = joined.device_uuid
   AND device.account_uuid = joined.account_uuid
   AND device.revoked_at IS NULL
  WHERE c.conversation_uuid = NEW.conversation_uuid
    AND c.kind = 'group'
    AND c.created_by = NEW.granted_by_account_uuid
    AND c.created_by <> NEW.account_uuid
)
BEGIN
  SELECT RAISE(ABORT, 'conversation_group_admin_requires_joined_non_owner');
END;

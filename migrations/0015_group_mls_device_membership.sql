-- MLS group membership is device-scoped. Conversation membership grants access to
-- the pending invitation/key-package flow, but only acknowledged Welcome devices
-- receive subsequent Commit/application deliveries for a group.
CREATE TABLE IF NOT EXISTS conversation_group_devices (
  conversation_uuid TEXT NOT NULL
    REFERENCES conversation_groups(conversation_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  device_uuid TEXT NOT NULL REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_uuid, account_uuid),
  UNIQUE (conversation_uuid, device_uuid)
);

CREATE TRIGGER IF NOT EXISTS conversation_group_devices_require_active_member_device
BEFORE INSERT ON conversation_group_devices
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations c
  JOIN conversation_members m
    ON m.conversation_uuid = c.conversation_uuid
   AND m.account_uuid = NEW.account_uuid
  JOIN account_devices d
    ON d.device_uuid = NEW.device_uuid
   AND d.account_uuid = NEW.account_uuid
   AND d.revoked_at IS NULL
  WHERE c.conversation_uuid = NEW.conversation_uuid
    AND c.kind = 'group'
)
BEGIN
  SELECT RAISE(ABORT, 'conversation_group_device_must_be_active_member_device');
END;

CREATE TRIGGER IF NOT EXISTS conversation_group_devices_require_owner_or_welcome
BEFORE INSERT ON conversation_group_devices
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations c
  WHERE c.conversation_uuid = NEW.conversation_uuid
    AND c.created_by = NEW.account_uuid
)
AND NOT EXISTS (
  SELECT 1
  FROM conversation_group_pending_invites pending
  WHERE pending.conversation_uuid = NEW.conversation_uuid
    AND pending.account_uuid = NEW.account_uuid
    AND pending.device_uuid = NEW.device_uuid
    AND pending.key_package_uuid IS NOT NULL
    AND pending.commit_delivery_uuid IS NOT NULL
    AND pending.welcome_delivery_uuid IS NOT NULL
)
BEGIN
  SELECT RAISE(ABORT, 'conversation_group_device_requires_owner_or_acknowledged_welcome');
END;

-- Only one account/device invitation may be outstanding for a group at a time.
-- This prevents an invitee from receiving a Welcome for an epoch that has already
-- advanced due to a second, not-yet-accepted member invitation.
CREATE TABLE IF NOT EXISTS conversation_group_pending_invites (
  conversation_uuid TEXT PRIMARY KEY
    REFERENCES conversation_groups(conversation_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  device_uuid TEXT REFERENCES account_devices(device_uuid) ON DELETE SET NULL,
  key_package_uuid TEXT REFERENCES mls_key_packages(package_uuid) ON DELETE SET NULL,
  commit_delivery_uuid TEXT,
  welcome_delivery_uuid TEXT,
  created_at INTEGER NOT NULL,
  CHECK (
    (device_uuid IS NULL AND key_package_uuid IS NULL AND
     commit_delivery_uuid IS NULL AND welcome_delivery_uuid IS NULL)
    OR
    (device_uuid IS NOT NULL AND key_package_uuid IS NOT NULL AND
     commit_delivery_uuid IS NOT NULL)
  )
);

CREATE TRIGGER IF NOT EXISTS conversation_group_pending_invites_require_unjoined_member
BEFORE INSERT ON conversation_group_pending_invites
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations c
  JOIN conversation_members m
    ON m.conversation_uuid = c.conversation_uuid
   AND m.account_uuid = NEW.account_uuid
  WHERE c.conversation_uuid = NEW.conversation_uuid
    AND c.kind = 'group'
    AND c.created_by <> NEW.account_uuid
)
OR EXISTS (
  SELECT 1 FROM conversation_group_devices joined
  WHERE joined.conversation_uuid = NEW.conversation_uuid
    AND joined.account_uuid = NEW.account_uuid
)
BEGIN
  SELECT RAISE(ABORT, 'conversation_group_pending_invite_requires_unjoined_member');
END;

CREATE TRIGGER IF NOT EXISTS conversation_group_pending_invites_require_claimed_key_package
BEFORE UPDATE OF device_uuid, key_package_uuid, commit_delivery_uuid
ON conversation_group_pending_invites
WHEN NEW.device_uuid IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM mls_key_packages kp
    JOIN conversations c ON c.conversation_uuid = NEW.conversation_uuid
    JOIN account_devices d
      ON d.device_uuid = kp.device_uuid
     AND d.account_uuid = kp.account_uuid
     AND d.revoked_at IS NULL
    WHERE kp.package_uuid = NEW.key_package_uuid
      AND kp.account_uuid = NEW.account_uuid
      AND kp.device_uuid = NEW.device_uuid
      AND kp.claimed_by_account_uuid = c.created_by
      AND kp.claimed_at IS NOT NULL
  )
BEGIN
  SELECT RAISE(ABORT, 'conversation_group_pending_invite_requires_claimed_key_package');
END;

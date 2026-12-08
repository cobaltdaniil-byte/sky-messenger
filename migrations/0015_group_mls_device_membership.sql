-- MLS group membership is device-scoped. Conversation membership grants access to
-- the pending invitation/key-package flow, but only devices with an accepted
-- targeted Welcome receive subsequent Commit/application deliveries.
CREATE TABLE IF NOT EXISTS conversation_group_devices (
  conversation_uuid TEXT NOT NULL
    REFERENCES conversation_groups(conversation_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  device_uuid TEXT NOT NULL REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_uuid, account_uuid),
  UNIQUE (conversation_uuid, device_uuid)
);

-- Exactly the device that created the initial MLS epoch starts the group.
-- A sibling device for the same account cannot inherit an MLS state it never had.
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

CREATE TRIGGER IF NOT EXISTS conversation_group_devices_require_creator_or_accepted_welcome
BEFORE INSERT ON conversation_group_devices
WHEN NOT EXISTS (
  SELECT 1
  FROM conversation_groups g
  JOIN conversations c ON c.conversation_uuid = g.conversation_uuid
  WHERE g.conversation_uuid = NEW.conversation_uuid
    AND c.created_by = NEW.account_uuid
    AND g.created_by_device_uuid = NEW.device_uuid
)
AND NOT EXISTS (
  SELECT 1
  FROM conversation_group_pending_invites pending
  JOIN mls_device_delivery_receipts receipt
    ON receipt.delivery_uuid = pending.welcome_delivery_uuid
   AND receipt.account_uuid = pending.account_uuid
   AND receipt.device_uuid = pending.device_uuid
   AND receipt.delivered_at IS NOT NULL
  WHERE pending.conversation_uuid = NEW.conversation_uuid
    AND pending.account_uuid = NEW.account_uuid
    AND pending.device_uuid = NEW.device_uuid
    AND pending.key_package_uuid IS NOT NULL
    AND pending.commit_delivery_uuid IS NOT NULL
    AND pending.welcome_delivery_uuid IS NOT NULL
)
BEGIN
  SELECT RAISE(ABORT, 'conversation_group_device_requires_creator_or_accepted_welcome');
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
  commit_delivery_uuid TEXT REFERENCES mls_deliveries(delivery_uuid) ON DELETE SET NULL,
  welcome_delivery_uuid TEXT REFERENCES mls_deliveries(delivery_uuid) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  CHECK (
    (device_uuid IS NULL AND key_package_uuid IS NULL AND
     commit_delivery_uuid IS NULL AND welcome_delivery_uuid IS NULL)
    OR
    (device_uuid IS NOT NULL AND key_package_uuid IS NOT NULL AND
     commit_delivery_uuid IS NOT NULL AND welcome_delivery_uuid IS NOT NULL)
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

-- The invitation may be marked ready only when the package was claimed by the
-- group creator and the opaque Commit/Welcome rows match the target group/device.
CREATE TRIGGER IF NOT EXISTS conversation_group_pending_invites_require_matching_commit_and_welcome
BEFORE UPDATE OF device_uuid, key_package_uuid, commit_delivery_uuid, welcome_delivery_uuid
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
    JOIN mls_deliveries commit_delivery
      ON commit_delivery.delivery_uuid = NEW.commit_delivery_uuid
     AND commit_delivery.conversation_uuid = NEW.conversation_uuid
     AND commit_delivery.sender_uuid = c.created_by
     AND commit_delivery.packet_type = 'commit'
    JOIN mls_deliveries welcome_delivery
      ON welcome_delivery.delivery_uuid = NEW.welcome_delivery_uuid
     AND welcome_delivery.conversation_uuid = NEW.conversation_uuid
     AND welcome_delivery.sender_uuid = c.created_by
     AND welcome_delivery.packet_type = 'welcome'
     AND welcome_delivery.recipient_uuid = NEW.account_uuid
     AND welcome_delivery.key_package_uuid = NEW.key_package_uuid
    WHERE kp.package_uuid = NEW.key_package_uuid
      AND kp.account_uuid = NEW.account_uuid
      AND kp.device_uuid = NEW.device_uuid
      AND kp.claimed_by_account_uuid = c.created_by
      AND kp.claimed_at IS NOT NULL
  )
BEGIN
  SELECT RAISE(ABORT, 'conversation_group_pending_invite_requires_matching_commit_welcome_and_claim');
END;

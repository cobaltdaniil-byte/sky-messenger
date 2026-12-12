-- Track which registered devices have actually participated in direct-chat MLS.
-- A newly installed app is a new device and must receive a targeted Welcome from
-- an existing device before it can send into an already-established direct chat.
CREATE TABLE IF NOT EXISTS mls_direct_device_memberships (
  conversation_uuid TEXT NOT NULL REFERENCES conversations(conversation_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  device_uuid TEXT NOT NULL REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_uuid, device_uuid)
);

CREATE INDEX IF NOT EXISTS mls_direct_device_memberships_account
  ON mls_direct_device_memberships(account_uuid, device_uuid, conversation_uuid);

CREATE TRIGGER IF NOT EXISTS mls_direct_device_memberships_require_active_direct_member
BEFORE INSERT ON mls_direct_device_memberships
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations conversation
  INNER JOIN conversation_members member
    ON member.conversation_uuid = conversation.conversation_uuid
   AND member.account_uuid = NEW.account_uuid
  INNER JOIN account_devices device
    ON device.device_uuid = NEW.device_uuid
   AND device.account_uuid = NEW.account_uuid
   AND device.revoked_at IS NULL
  WHERE conversation.conversation_uuid = NEW.conversation_uuid
    AND conversation.kind = 'direct'
)
BEGIN
  SELECT RAISE(ABORT, 'MLS direct device membership requires an active direct-chat member device');
END;

-- There is at most one pending direct-chat epoch change per conversation.
-- The first row is only a request. The source device, claimed KeyPackage,
-- Commit and targeted Welcome are attached as one durable invitation progresses.
CREATE TABLE IF NOT EXISTS mls_direct_device_pending_invites (
  conversation_uuid TEXT PRIMARY KEY
    REFERENCES conversations(conversation_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  device_uuid TEXT NOT NULL REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  source_device_uuid TEXT REFERENCES account_devices(device_uuid) ON DELETE SET NULL,
  key_package_uuid TEXT REFERENCES mls_key_packages(package_uuid) ON DELETE SET NULL,
  commit_delivery_uuid TEXT REFERENCES mls_deliveries(delivery_uuid) ON DELETE SET NULL,
  device_welcome_delivery_uuid TEXT REFERENCES mls_device_welcome_deliveries(delivery_uuid) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  CHECK (
    (source_device_uuid IS NULL AND key_package_uuid IS NULL AND
     commit_delivery_uuid IS NULL AND device_welcome_delivery_uuid IS NULL)
    OR
    (source_device_uuid IS NOT NULL AND key_package_uuid IS NOT NULL AND
     commit_delivery_uuid IS NOT NULL)
  ),
  CHECK (device_uuid <> COALESCE(source_device_uuid, ''))
);

CREATE INDEX IF NOT EXISTS mls_direct_device_pending_invites_target
  ON mls_direct_device_pending_invites(account_uuid, device_uuid, conversation_uuid);

CREATE TRIGGER IF NOT EXISTS mls_direct_device_pending_invites_require_sibling_source
BEFORE INSERT ON mls_direct_device_pending_invites
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations conversation
  INNER JOIN conversation_members member
    ON member.conversation_uuid = conversation.conversation_uuid
   AND member.account_uuid = NEW.account_uuid
  INNER JOIN account_devices target
    ON target.device_uuid = NEW.device_uuid
   AND target.account_uuid = NEW.account_uuid
   AND target.revoked_at IS NULL
  INNER JOIN mls_direct_device_memberships source_membership
    ON source_membership.conversation_uuid = conversation.conversation_uuid
   AND source_membership.account_uuid = NEW.account_uuid
   AND source_membership.device_uuid <> NEW.device_uuid
  INNER JOIN account_devices source
    ON source.device_uuid = source_membership.device_uuid
   AND source.account_uuid = NEW.account_uuid
   AND source.revoked_at IS NULL
  WHERE conversation.conversation_uuid = NEW.conversation_uuid
    AND conversation.kind = 'direct'
)
BEGIN
  SELECT RAISE(ABORT, 'MLS direct device rejoin requires an active sibling device already in the direct conversation');
END;

CREATE TRIGGER IF NOT EXISTS mls_direct_device_pending_invites_validate_welcome
BEFORE UPDATE OF source_device_uuid, key_package_uuid, commit_delivery_uuid,
  device_welcome_delivery_uuid ON mls_direct_device_pending_invites
WHEN NEW.source_device_uuid IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM conversations conversation
    INNER JOIN mls_direct_device_memberships source_membership
      ON source_membership.conversation_uuid = NEW.conversation_uuid
     AND source_membership.account_uuid = NEW.account_uuid
     AND source_membership.device_uuid = NEW.source_device_uuid
    INNER JOIN account_devices source
      ON source.device_uuid = NEW.source_device_uuid
     AND source.account_uuid = NEW.account_uuid
     AND source.revoked_at IS NULL
    INNER JOIN account_devices target
      ON target.device_uuid = NEW.device_uuid
     AND target.account_uuid = NEW.account_uuid
     AND target.revoked_at IS NULL
    INNER JOIN mls_key_packages package
      ON package.package_uuid = NEW.key_package_uuid
     AND package.account_uuid = NEW.account_uuid
     AND package.device_uuid = NEW.device_uuid
     AND package.claimed_by_account_uuid = NEW.account_uuid
     AND package.claimed_by_device_uuid = NEW.source_device_uuid
     AND package.claimed_at IS NOT NULL
    INNER JOIN mls_deliveries commit_delivery
      ON commit_delivery.delivery_uuid = NEW.commit_delivery_uuid
     AND commit_delivery.conversation_uuid = NEW.conversation_uuid
     AND commit_delivery.sender_uuid = NEW.account_uuid
     AND commit_delivery.sender_device_uuid = NEW.source_device_uuid
     AND commit_delivery.packet_type = 'commit'
    INNER JOIN mls_delivery_exclusions exclusion
      ON exclusion.delivery_uuid = NEW.commit_delivery_uuid
     AND exclusion.excluded_account_uuid = NEW.account_uuid
     AND exclusion.excluded_device_uuid = NEW.device_uuid
     AND exclusion.key_package_uuid = NEW.key_package_uuid
    WHERE conversation.conversation_uuid = NEW.conversation_uuid
      AND conversation.kind = 'direct'
      AND (
        NEW.device_welcome_delivery_uuid IS NULL
        OR EXISTS (
          SELECT 1
          FROM mls_device_welcome_deliveries welcome
          WHERE welcome.delivery_uuid = NEW.device_welcome_delivery_uuid
            AND welcome.conversation_uuid = NEW.conversation_uuid
            AND welcome.sender_uuid = NEW.account_uuid
            AND welcome.sender_device_uuid = NEW.source_device_uuid
            AND welcome.recipient_uuid = NEW.account_uuid
            AND welcome.recipient_device_uuid = NEW.device_uuid
            AND welcome.key_package_uuid = NEW.key_package_uuid
        )
      )
  )
BEGIN
  SELECT RAISE(ABORT, 'MLS direct device rejoin requires the matching source Commit, claimed KeyPackage and targeted Welcome');
END;

-- Existing direct-chat senders and devices which ACKed encrypted deliveries are
-- known MLS members. This safely seeds source devices for the new rejoin flow.
INSERT OR IGNORE INTO mls_direct_device_memberships (
  conversation_uuid, account_uuid, device_uuid, joined_at
)
SELECT delivery.conversation_uuid, delivery.sender_uuid, delivery.sender_device_uuid,
  MIN(delivery.created_at)
FROM mls_deliveries delivery
INNER JOIN conversations conversation
  ON conversation.conversation_uuid = delivery.conversation_uuid
 AND conversation.kind = 'direct'
INNER JOIN conversation_members member
  ON member.conversation_uuid = delivery.conversation_uuid
 AND member.account_uuid = delivery.sender_uuid
INNER JOIN account_devices device
  ON device.device_uuid = delivery.sender_device_uuid
 AND device.account_uuid = delivery.sender_uuid
 AND device.revoked_at IS NULL
WHERE delivery.sender_device_uuid IS NOT NULL
GROUP BY delivery.conversation_uuid, delivery.sender_uuid, delivery.sender_device_uuid
UNION
SELECT delivery.conversation_uuid, receipt.account_uuid, receipt.device_uuid,
  MIN(receipt.delivered_at)
FROM mls_device_delivery_receipts receipt
INNER JOIN mls_deliveries delivery ON delivery.delivery_uuid = receipt.delivery_uuid
INNER JOIN conversations conversation
  ON conversation.conversation_uuid = delivery.conversation_uuid
 AND conversation.kind = 'direct'
INNER JOIN account_devices device
  ON device.device_uuid = receipt.device_uuid
 AND device.account_uuid = receipt.account_uuid
 AND device.revoked_at IS NULL
WHERE receipt.delivered_at IS NOT NULL
GROUP BY delivery.conversation_uuid, receipt.account_uuid, receipt.device_uuid;

-- Record the sender's active direct MLS leaf whenever it creates a valid packet.
CREATE TRIGGER IF NOT EXISTS mls_deliveries_register_direct_sender_device
AFTER INSERT ON mls_deliveries
WHEN EXISTS (
  SELECT 1 FROM conversations conversation
  WHERE conversation.conversation_uuid = NEW.conversation_uuid
    AND conversation.kind = 'direct'
)
AND NEW.sender_device_uuid IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO mls_direct_device_memberships (
    conversation_uuid, account_uuid, device_uuid, joined_at
  )
  SELECT NEW.conversation_uuid, NEW.sender_uuid, NEW.sender_device_uuid, NEW.created_at
  WHERE EXISTS (
    SELECT 1 FROM account_devices device
    WHERE device.device_uuid = NEW.sender_device_uuid
      AND device.account_uuid = NEW.sender_uuid
      AND device.revoked_at IS NULL
  )
  ON CONFLICT DO NOTHING;
END;

-- An acknowledged direct Welcome/application/Commit is proof that this exact
-- device successfully processed the corresponding MLS delivery.
CREATE TRIGGER IF NOT EXISTS mls_device_delivery_receipts_register_direct_member
AFTER UPDATE OF delivered_at ON mls_device_delivery_receipts
WHEN OLD.delivered_at IS NULL AND NEW.delivered_at IS NOT NULL
AND EXISTS (
  SELECT 1
  FROM mls_deliveries delivery
  INNER JOIN conversations conversation
    ON conversation.conversation_uuid = delivery.conversation_uuid
   AND conversation.kind = 'direct'
  WHERE delivery.delivery_uuid = NEW.delivery_uuid
)
BEGIN
  INSERT OR IGNORE INTO mls_direct_device_memberships (
    conversation_uuid, account_uuid, device_uuid, joined_at
  )
  SELECT delivery.conversation_uuid, NEW.account_uuid, NEW.device_uuid, NEW.delivered_at
  FROM mls_deliveries delivery
  INNER JOIN account_devices device
    ON device.device_uuid = NEW.device_uuid
   AND device.account_uuid = NEW.account_uuid
   AND device.revoked_at IS NULL
  WHERE delivery.delivery_uuid = NEW.delivery_uuid
  ON CONFLICT DO NOTHING;
END;

-- The shared targeted-Welcome table now supports both named groups and direct
-- chats. Group policy is unchanged; direct-chat Welcome requires a pending
-- same-account device request and its exact claimed KeyPackage.
DROP TRIGGER IF EXISTS mls_device_welcome_deliveries_require_targeted_claim;

CREATE TRIGGER mls_device_welcome_deliveries_require_targeted_claim
BEFORE INSERT ON mls_device_welcome_deliveries
WHEN NOT (
  EXISTS (
    SELECT 1
    FROM conversations conversation
    INNER JOIN conversation_members member
      ON member.conversation_uuid = conversation.conversation_uuid
     AND member.account_uuid = NEW.sender_uuid
    INNER JOIN conversation_group_devices joined_sender
      ON joined_sender.conversation_uuid = conversation.conversation_uuid
     AND joined_sender.account_uuid = NEW.sender_uuid
     AND joined_sender.device_uuid = NEW.sender_device_uuid
    INNER JOIN account_devices sender_device
      ON sender_device.device_uuid = NEW.sender_device_uuid
     AND sender_device.account_uuid = NEW.sender_uuid
     AND sender_device.revoked_at IS NULL
    INNER JOIN account_devices target_device
      ON target_device.device_uuid = NEW.recipient_device_uuid
     AND target_device.account_uuid = NEW.recipient_uuid
     AND target_device.revoked_at IS NULL
    INNER JOIN mls_key_packages package
      ON package.package_uuid = NEW.key_package_uuid
     AND package.account_uuid = NEW.recipient_uuid
     AND package.device_uuid = NEW.recipient_device_uuid
     AND package.claimed_by_account_uuid = NEW.sender_uuid
     AND package.claimed_by_device_uuid = NEW.sender_device_uuid
     AND package.claimed_at IS NOT NULL
    WHERE conversation.conversation_uuid = NEW.conversation_uuid
      AND conversation.kind = 'group'
      AND NEW.sender_uuid = NEW.recipient_uuid
      AND NEW.sender_device_uuid <> NEW.recipient_device_uuid
      AND EXISTS (
        SELECT 1 FROM conversation_group_pending_invites pending
        WHERE pending.conversation_uuid = NEW.conversation_uuid
          AND pending.account_uuid = NEW.recipient_uuid
          AND pending.device_uuid IS NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM conversation_group_devices already_joined
        WHERE already_joined.conversation_uuid = NEW.conversation_uuid
          AND already_joined.account_uuid = NEW.recipient_uuid
          AND already_joined.device_uuid = NEW.recipient_device_uuid
      )
  )
  OR
  EXISTS (
    SELECT 1
    FROM conversations conversation
    INNER JOIN conversation_members member
      ON member.conversation_uuid = conversation.conversation_uuid
     AND member.account_uuid = NEW.sender_uuid
    INNER JOIN mls_direct_device_memberships joined_sender
      ON joined_sender.conversation_uuid = conversation.conversation_uuid
     AND joined_sender.account_uuid = NEW.sender_uuid
     AND joined_sender.device_uuid = NEW.sender_device_uuid
    INNER JOIN mls_direct_device_pending_invites pending
      ON pending.conversation_uuid = conversation.conversation_uuid
     AND pending.account_uuid = NEW.recipient_uuid
     AND pending.device_uuid = NEW.recipient_device_uuid
     AND pending.source_device_uuid = NEW.sender_device_uuid
     AND pending.key_package_uuid = NEW.key_package_uuid
     AND pending.commit_delivery_uuid IS NOT NULL
    INNER JOIN account_devices sender_device
      ON sender_device.device_uuid = NEW.sender_device_uuid
     AND sender_device.account_uuid = NEW.sender_uuid
     AND sender_device.revoked_at IS NULL
    INNER JOIN account_devices target_device
      ON target_device.device_uuid = NEW.recipient_device_uuid
     AND target_device.account_uuid = NEW.recipient_uuid
     AND target_device.revoked_at IS NULL
    INNER JOIN mls_key_packages package
      ON package.package_uuid = NEW.key_package_uuid
     AND package.account_uuid = NEW.recipient_uuid
     AND package.device_uuid = NEW.recipient_device_uuid
     AND package.claimed_by_account_uuid = NEW.sender_uuid
     AND package.claimed_by_device_uuid = NEW.sender_device_uuid
     AND package.claimed_at IS NOT NULL
    WHERE conversation.conversation_uuid = NEW.conversation_uuid
      AND conversation.kind = 'direct'
      AND NEW.sender_uuid = NEW.recipient_uuid
      AND NEW.sender_device_uuid <> NEW.recipient_device_uuid
  )
)
BEGIN
  SELECT RAISE(ABORT, 'MLS device Welcome must target an active, claimed sibling device with a pending same-account join');
END;

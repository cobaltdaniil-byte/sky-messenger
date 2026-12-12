-- Give every registered device its own MLS group leaf.
-- Existing account memberships are retained verbatim; new device leaves require
-- a targeted Welcome and an ACK from that exact device before the composer opens.

ALTER TABLE mls_key_packages
  ADD COLUMN claimed_by_device_uuid TEXT REFERENCES account_devices(device_uuid) ON DELETE SET NULL;

ALTER TABLE mls_deliveries
  ADD COLUMN sender_device_uuid TEXT REFERENCES account_devices(device_uuid) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS mls_device_welcome_deliveries (
  delivery_uuid TEXT PRIMARY KEY,
  conversation_uuid TEXT NOT NULL REFERENCES conversations(conversation_uuid) ON DELETE CASCADE,
  sender_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  sender_device_uuid TEXT NOT NULL REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  recipient_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  recipient_device_uuid TEXT NOT NULL REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  key_package_uuid TEXT NOT NULL REFERENCES mls_key_packages(package_uuid) ON DELETE CASCADE,
  client_message_id TEXT NOT NULL
    CHECK (
      length(client_message_id) BETWEEN 16 AND 80
      AND client_message_id NOT GLOB '*[^A-Za-z0-9_-]*'
    ),
  payload BLOB NOT NULL
    CHECK (typeof(payload) = 'blob' AND length(payload) BETWEEN 1 AND 262144),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 43),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  delivered_at INTEGER,
  UNIQUE(sender_uuid, client_message_id),
  CHECK (sender_uuid = recipient_uuid),
  CHECK (sender_device_uuid <> recipient_device_uuid),
  CHECK (expires_at > created_at AND expires_at <= created_at + 2592000000)
);

CREATE INDEX IF NOT EXISTS mls_device_welcome_deliveries_recipient
  ON mls_device_welcome_deliveries(conversation_uuid, recipient_device_uuid, created_at, delivery_uuid);

-- The pending invitation supports either a normal account Welcome stored in
-- mls_deliveries or a same-account, device-addressed Welcome in the new table.
CREATE TABLE conversation_group_pending_invites_new (
  conversation_uuid TEXT PRIMARY KEY
    REFERENCES conversation_groups(conversation_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  device_uuid TEXT REFERENCES account_devices(device_uuid) ON DELETE SET NULL,
  key_package_uuid TEXT REFERENCES mls_key_packages(package_uuid) ON DELETE SET NULL,
  commit_delivery_uuid TEXT REFERENCES mls_deliveries(delivery_uuid) ON DELETE SET NULL,
  welcome_delivery_uuid TEXT REFERENCES mls_deliveries(delivery_uuid) ON DELETE SET NULL,
  device_welcome_delivery_uuid TEXT REFERENCES mls_device_welcome_deliveries(delivery_uuid) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  CHECK (
    (device_uuid IS NULL AND key_package_uuid IS NULL AND
     commit_delivery_uuid IS NULL AND welcome_delivery_uuid IS NULL AND
     device_welcome_delivery_uuid IS NULL)
    OR
    (device_uuid IS NOT NULL AND key_package_uuid IS NOT NULL AND
     commit_delivery_uuid IS NOT NULL AND
     ((welcome_delivery_uuid IS NOT NULL AND device_welcome_delivery_uuid IS NULL)
      OR (welcome_delivery_uuid IS NULL AND device_welcome_delivery_uuid IS NOT NULL)))
  )
);

INSERT INTO conversation_group_pending_invites_new (
  conversation_uuid, account_uuid, device_uuid, key_package_uuid,
  commit_delivery_uuid, welcome_delivery_uuid, created_at
)
SELECT
  conversation_uuid, account_uuid, device_uuid, key_package_uuid,
  commit_delivery_uuid, welcome_delivery_uuid, created_at
FROM conversation_group_pending_invites;

-- This cross-table trigger on conversation_group_devices references the invite
-- table being rebuilt below. Remove it before the drop and restore the new
-- device-aware version only after both tables have been rebuilt.
DROP TRIGGER IF EXISTS conversation_group_devices_require_creator_or_accepted_welcome;
DROP TRIGGER IF EXISTS conversation_group_admins_require_joined_non_owner;
DROP TRIGGER IF EXISTS mls_group_member_removal_coordinators_require_valid_claim;
DROP TRIGGER IF EXISTS mls_group_member_removal_coordinators_commit_once;
DROP TRIGGER IF EXISTS mls_device_revocation_coordinators_block_group_epoch_conflicts;
DROP TRIGGER IF EXISTS conversation_group_admins_require_joined_non_owner;
DROP TRIGGER IF EXISTS conversation_group_invite_links_require_creator_device;

DROP TABLE conversation_group_pending_invites;
ALTER TABLE conversation_group_pending_invites_new
  RENAME TO conversation_group_pending_invites;

CREATE TRIGGER conversation_group_pending_invites_require_unjoined_member
BEFORE INSERT ON conversation_group_pending_invites
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations c
  JOIN conversation_members m
    ON m.conversation_uuid = c.conversation_uuid
   AND m.account_uuid = NEW.account_uuid
  WHERE c.conversation_uuid = NEW.conversation_uuid
    AND c.kind = 'group'
)
BEGIN
  SELECT RAISE(ABORT, 'conversation_group_pending_invite_requires_group_member');
END;


-- Preserve the existing epoch-serialization guards from migration 0016 after
-- rebuilding conversation_group_pending_invites. A new member/device invite
-- must never race a pending Remove Commit or device revocation.
CREATE TRIGGER conversation_group_pending_invites_block_member_removal
BEFORE INSERT ON conversation_group_pending_invites
WHEN EXISTS (
  SELECT 1 FROM mls_group_member_removal_coordinators removal
  WHERE removal.conversation_uuid = NEW.conversation_uuid
    AND removal.delivery_uuid IS NULL
)
OR EXISTS (
  SELECT 1 FROM mls_device_revocation_coordinators removal
  WHERE removal.conversation_uuid = NEW.conversation_uuid
    AND removal.delivery_uuid IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'An MLS group epoch change is already coordinating this group');
END;


-- The target device is proven independently from every other device on the
-- account. The same account can therefore have multiple authenticated MLS leaves.
CREATE TABLE conversation_group_devices_new (
  conversation_uuid TEXT NOT NULL
    REFERENCES conversation_groups(conversation_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  device_uuid TEXT NOT NULL REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_uuid, account_uuid, device_uuid),
  UNIQUE (conversation_uuid, device_uuid)
);

INSERT INTO conversation_group_devices_new (
  conversation_uuid, account_uuid, device_uuid, joined_at
)
SELECT conversation_uuid, account_uuid, device_uuid, joined_at
FROM conversation_group_devices;

DROP TABLE conversation_group_devices;
ALTER TABLE conversation_group_devices_new RENAME TO conversation_group_devices;

CREATE INDEX IF NOT EXISTS conversation_group_devices_account
  ON conversation_group_devices(account_uuid, device_uuid, conversation_uuid);

-- Backfill exact sender-device attribution for legacy named-group packets. Before
-- migration 0031 each account could have only one device leaf per group, so the
-- old membership row identifies the correct device without guessing.
UPDATE mls_deliveries
SET sender_device_uuid = (
  SELECT joined.device_uuid
  FROM conversation_group_devices joined
  WHERE joined.conversation_uuid = mls_deliveries.conversation_uuid
    AND joined.account_uuid = mls_deliveries.sender_uuid
  ORDER BY joined.device_uuid ASC
  LIMIT 1
)
WHERE sender_device_uuid IS NULL
  AND EXISTS (
    SELECT 1 FROM conversations conversation
    WHERE conversation.conversation_uuid = mls_deliveries.conversation_uuid
      AND conversation.kind = 'group'
  );

-- Existing group Commit exclusions identify the sender device and the exact
-- claimed KeyPackage. Preserve idempotent finalization of any invite which was
-- already in flight when migration 0031 is applied.
UPDATE mls_key_packages
SET claimed_by_device_uuid = (
  SELECT delivery.sender_device_uuid
  FROM mls_delivery_exclusions exclusion
  INNER JOIN mls_deliveries delivery
    ON delivery.delivery_uuid = exclusion.delivery_uuid
  WHERE exclusion.key_package_uuid = mls_key_packages.package_uuid
    AND delivery.sender_uuid = mls_key_packages.claimed_by_account_uuid
    AND delivery.sender_device_uuid IS NOT NULL
    AND delivery.packet_type = 'commit'
  ORDER BY delivery.created_at DESC
  LIMIT 1
)
WHERE claimed_by_account_uuid IS NOT NULL
  AND claimed_at IS NOT NULL
  AND claimed_by_device_uuid IS NULL
  AND EXISTS (
    SELECT 1
    FROM mls_delivery_exclusions exclusion
    INNER JOIN mls_deliveries delivery
      ON delivery.delivery_uuid = exclusion.delivery_uuid
    WHERE exclusion.key_package_uuid = mls_key_packages.package_uuid
      AND delivery.sender_uuid = mls_key_packages.claimed_by_account_uuid
      AND delivery.sender_device_uuid IS NOT NULL
      AND delivery.packet_type = 'commit'
  );

CREATE TRIGGER conversation_group_pending_invites_require_matching_commit_and_welcome
BEFORE UPDATE OF device_uuid, key_package_uuid, commit_delivery_uuid,
  welcome_delivery_uuid, device_welcome_delivery_uuid
ON conversation_group_pending_invites
WHEN NEW.device_uuid IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM mls_key_packages kp
    JOIN conversations c ON c.conversation_uuid = NEW.conversation_uuid
    JOIN conversation_groups group_info ON group_info.conversation_uuid = NEW.conversation_uuid
    JOIN account_devices target_device
      ON target_device.device_uuid = kp.device_uuid
     AND target_device.account_uuid = kp.account_uuid
     AND target_device.revoked_at IS NULL
    JOIN mls_deliveries commit_delivery
      ON commit_delivery.delivery_uuid = NEW.commit_delivery_uuid
     AND commit_delivery.conversation_uuid = NEW.conversation_uuid
     AND commit_delivery.packet_type = 'commit'
     AND commit_delivery.sender_device_uuid IS NOT NULL
    JOIN conversation_group_devices sender_membership
      ON sender_membership.conversation_uuid = NEW.conversation_uuid
     AND sender_membership.account_uuid = commit_delivery.sender_uuid
     AND sender_membership.device_uuid = commit_delivery.sender_device_uuid
    WHERE kp.package_uuid = NEW.key_package_uuid
      AND kp.account_uuid = NEW.account_uuid
      AND kp.device_uuid = NEW.device_uuid
      AND kp.claimed_by_account_uuid = commit_delivery.sender_uuid
      AND kp.claimed_by_device_uuid = commit_delivery.sender_device_uuid
      AND kp.claimed_at IS NOT NULL
      AND (
        (commit_delivery.sender_uuid = c.created_by
          AND commit_delivery.sender_device_uuid = group_info.created_by_device_uuid)
        OR commit_delivery.sender_uuid = NEW.account_uuid
      )
      AND (
        (NEW.welcome_delivery_uuid IS NOT NULL
          AND NEW.device_welcome_delivery_uuid IS NULL
          AND EXISTS (
            SELECT 1
            FROM mls_deliveries welcome_delivery
            WHERE welcome_delivery.delivery_uuid = NEW.welcome_delivery_uuid
              AND welcome_delivery.conversation_uuid = NEW.conversation_uuid
              AND welcome_delivery.sender_uuid = commit_delivery.sender_uuid
              AND welcome_delivery.sender_device_uuid = commit_delivery.sender_device_uuid
              AND welcome_delivery.packet_type = 'welcome'
              AND welcome_delivery.recipient_uuid = NEW.account_uuid
              AND welcome_delivery.key_package_uuid = NEW.key_package_uuid
          ))
        OR
        (NEW.welcome_delivery_uuid IS NULL
          AND NEW.device_welcome_delivery_uuid IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM mls_device_welcome_deliveries welcome_delivery
            WHERE welcome_delivery.delivery_uuid = NEW.device_welcome_delivery_uuid
              AND welcome_delivery.conversation_uuid = NEW.conversation_uuid
              AND welcome_delivery.sender_uuid = commit_delivery.sender_uuid
              AND welcome_delivery.sender_device_uuid = commit_delivery.sender_device_uuid
              AND welcome_delivery.recipient_uuid = NEW.account_uuid
              AND welcome_delivery.recipient_device_uuid = NEW.device_uuid
              AND welcome_delivery.key_package_uuid = NEW.key_package_uuid
          ))
      )
  )
BEGIN
  SELECT RAISE(ABORT, 'conversation_group_pending_invite_requires_matching_device_commit_and_welcome');
END;


CREATE TRIGGER conversation_group_devices_require_active_member_device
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

CREATE TRIGGER conversation_group_devices_require_creator_or_accepted_welcome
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
AND NOT EXISTS (
  SELECT 1
  FROM conversation_group_pending_invites pending
  JOIN mls_device_welcome_deliveries welcome
    ON welcome.delivery_uuid = pending.device_welcome_delivery_uuid
   AND welcome.conversation_uuid = pending.conversation_uuid
   AND welcome.recipient_uuid = pending.account_uuid
   AND welcome.recipient_device_uuid = pending.device_uuid
   AND welcome.delivered_at IS NOT NULL
  WHERE pending.conversation_uuid = NEW.conversation_uuid
    AND pending.account_uuid = NEW.account_uuid
    AND pending.device_uuid = NEW.device_uuid
    AND pending.key_package_uuid = welcome.key_package_uuid
    AND pending.commit_delivery_uuid IS NOT NULL
    AND pending.device_welcome_delivery_uuid IS NOT NULL
)
BEGIN
  SELECT RAISE(ABORT, 'conversation_group_device_requires_creator_or_accepted_welcome');
END;

-- A device Welcome is created only by an already-joined device of that account,
-- and is delivered only to the exact active sibling device that owns the package.
CREATE TRIGGER mls_device_welcome_deliveries_require_targeted_claim
BEFORE INSERT ON mls_device_welcome_deliveries
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations c
  JOIN conversation_members member
    ON member.conversation_uuid = c.conversation_uuid
   AND member.account_uuid = NEW.sender_uuid
  JOIN conversation_group_devices joined_sender
    ON joined_sender.conversation_uuid = c.conversation_uuid
   AND joined_sender.account_uuid = NEW.sender_uuid
   AND joined_sender.device_uuid = NEW.sender_device_uuid
  JOIN account_devices sender_device
    ON sender_device.device_uuid = NEW.sender_device_uuid
   AND sender_device.account_uuid = NEW.sender_uuid
   AND sender_device.revoked_at IS NULL
  JOIN account_devices target_device
    ON target_device.device_uuid = NEW.recipient_device_uuid
   AND target_device.account_uuid = NEW.recipient_uuid
   AND target_device.revoked_at IS NULL
  JOIN mls_key_packages kp
    ON kp.package_uuid = NEW.key_package_uuid
   AND kp.account_uuid = NEW.recipient_uuid
   AND kp.device_uuid = NEW.recipient_device_uuid
   AND kp.claimed_by_account_uuid = NEW.sender_uuid
   AND kp.claimed_by_device_uuid = NEW.sender_device_uuid
   AND kp.claimed_at IS NOT NULL
  WHERE c.conversation_uuid = NEW.conversation_uuid
    AND c.kind = 'group'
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
BEGIN
  SELECT RAISE(ABORT, 'MLS device Welcome must target an active, claimed sibling device');
END;


-- Every named-group packet is attributed to one active device already present
-- in the MLS epoch. The server cannot create packets on behalf of an arbitrary
-- sibling device or forge the sender identity attached to a leaf.
CREATE TRIGGER mls_deliveries_require_active_group_sender_device
BEFORE INSERT ON mls_deliveries
WHEN EXISTS (
  SELECT 1 FROM conversations conversation
  WHERE conversation.conversation_uuid = NEW.conversation_uuid
    AND conversation.kind = 'group'
)
AND (
  NEW.sender_device_uuid IS NULL
  OR NOT EXISTS (
    SELECT 1
    FROM conversation_group_devices joined
    INNER JOIN account_devices device
      ON device.device_uuid = joined.device_uuid
     AND device.account_uuid = joined.account_uuid
     AND device.revoked_at IS NULL
    WHERE joined.conversation_uuid = NEW.conversation_uuid
      AND joined.account_uuid = NEW.sender_uuid
      AND joined.device_uuid = NEW.sender_device_uuid
  )
  OR (
    NEW.packet_type = 'welcome'
    AND NOT EXISTS (
      SELECT 1 FROM mls_key_packages package
      WHERE package.package_uuid = NEW.key_package_uuid
        AND package.claimed_by_account_uuid = NEW.sender_uuid
        AND package.claimed_by_device_uuid = NEW.sender_device_uuid
        AND package.claimed_at IS NOT NULL
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'MLS group delivery must be bound to the joined sender device and claimed KeyPackage');
END;

CREATE TRIGGER mls_delivery_exclusions_require_claimed_commit_package_device_bound
BEFORE INSERT ON mls_delivery_exclusions
WHEN NOT EXISTS (
  SELECT 1
  FROM mls_deliveries delivery
  INNER JOIN mls_key_packages package
    ON package.package_uuid = NEW.key_package_uuid
  INNER JOIN account_devices device
    ON device.device_uuid = package.device_uuid
   AND device.account_uuid = package.account_uuid
   AND device.revoked_at IS NULL
  INNER JOIN conversation_members member
    ON member.conversation_uuid = delivery.conversation_uuid
   AND member.account_uuid = NEW.excluded_account_uuid
  WHERE delivery.delivery_uuid = NEW.delivery_uuid
    AND delivery.packet_type = 'commit'
    AND delivery.recipient_uuid IS NULL
    AND delivery.key_package_uuid IS NULL
    AND package.account_uuid = NEW.excluded_account_uuid
    AND package.claimed_by_account_uuid = delivery.sender_uuid
    AND package.claimed_by_device_uuid = delivery.sender_device_uuid
    AND delivery.sender_device_uuid IS NOT NULL
    AND package.claimed_at IS NOT NULL
    AND package.expires_at > NEW.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'MLS Commit exclusion must match a claimed KeyPackage bound to the exact sender device');
END;

-- Preserve the existing re-invite behavior: a successfully removed member can
-- be invited again, and the next removal gets a fresh coordinator generation.
CREATE TRIGGER conversation_group_pending_invites_reset_committed_member_removal
AFTER INSERT ON conversation_group_pending_invites
WHEN EXISTS (
  SELECT 1 FROM mls_group_member_removal_coordinators removal
  WHERE removal.conversation_uuid = NEW.conversation_uuid
    AND removal.removed_account_uuid = NEW.account_uuid
    AND removal.delivery_uuid IS NOT NULL
)
BEGIN
  DELETE FROM mls_group_member_removal_coordinators
  WHERE conversation_uuid = NEW.conversation_uuid
    AND removed_account_uuid = NEW.account_uuid
    AND delivery_uuid IS NOT NULL;
END;

-- Restore the cross-table group-epoch guards only after both member and
-- pending-invite tables have their new schemas. These guards keep removal,
-- revocation and invitation operations serialized for one MLS epoch.

CREATE TRIGGER IF NOT EXISTS mls_group_member_removal_coordinators_require_valid_claim
BEFORE INSERT ON mls_group_member_removal_coordinators
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations conversation
  INNER JOIN conversation_groups group_info
    ON group_info.conversation_uuid = conversation.conversation_uuid
  INNER JOIN account_devices coordinator
    ON coordinator.device_uuid = NEW.coordinator_device_uuid
   AND coordinator.account_uuid = NEW.coordinator_account_uuid
   AND coordinator.revoked_at IS NULL
  INNER JOIN conversation_group_devices coordinator_membership
    ON coordinator_membership.conversation_uuid = conversation.conversation_uuid
   AND coordinator_membership.account_uuid = NEW.coordinator_account_uuid
   AND coordinator_membership.device_uuid = NEW.coordinator_device_uuid
  INNER JOIN conversation_members target_member
    ON target_member.conversation_uuid = conversation.conversation_uuid
   AND target_member.account_uuid = NEW.removed_account_uuid
  INNER JOIN conversation_group_devices target_membership
    ON target_membership.conversation_uuid = conversation.conversation_uuid
   AND target_membership.account_uuid = NEW.removed_account_uuid
   AND target_membership.device_uuid = NEW.removed_device_uuid
  INNER JOIN account_devices target_device
    ON target_device.device_uuid = NEW.removed_device_uuid
   AND target_device.account_uuid = NEW.removed_account_uuid
   AND target_device.revoked_at IS NULL
  WHERE conversation.conversation_uuid = NEW.conversation_uuid
    AND conversation.kind = 'group'
    AND conversation.created_by = NEW.coordinator_account_uuid
    AND group_info.created_by_device_uuid = NEW.coordinator_device_uuid
    AND NEW.removed_account_uuid <> NEW.coordinator_account_uuid
    AND NOT EXISTS (
      SELECT 1 FROM conversation_group_pending_invites pending
      WHERE pending.conversation_uuid = conversation.conversation_uuid
    )
    AND NOT EXISTS (
      SELECT 1 FROM mls_group_member_removal_coordinators pending_removal
      WHERE pending_removal.conversation_uuid = conversation.conversation_uuid
        AND pending_removal.removed_account_uuid <> NEW.removed_account_uuid
        AND pending_removal.delivery_uuid IS NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM mls_device_revocation_coordinators pending_device_removal
      WHERE pending_device_removal.conversation_uuid = conversation.conversation_uuid
        AND pending_device_removal.delivery_uuid IS NULL
    )
)
BEGIN
  SELECT RAISE(ABORT, 'MLS group member removal requires the active original creator device and a joined target');
END;

CREATE TRIGGER IF NOT EXISTS mls_group_member_removal_coordinators_commit_once
BEFORE UPDATE OF delivery_uuid, committed_at ON mls_group_member_removal_coordinators
WHEN (
    OLD.delivery_uuid IS NOT NULL
    AND (NEW.delivery_uuid IS NOT OLD.delivery_uuid OR NEW.committed_at IS NOT OLD.committed_at)
  )
  OR (
    OLD.delivery_uuid IS NULL
    AND NEW.delivery_uuid IS NOT NULL
    AND (
      NEW.committed_at IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM conversations conversation
        INNER JOIN conversation_groups group_info
          ON group_info.conversation_uuid = conversation.conversation_uuid
        INNER JOIN account_devices coordinator
          ON coordinator.device_uuid = NEW.coordinator_device_uuid
         AND coordinator.account_uuid = NEW.coordinator_account_uuid
         AND coordinator.revoked_at IS NULL
        INNER JOIN conversation_group_devices coordinator_membership
          ON coordinator_membership.conversation_uuid = conversation.conversation_uuid
         AND coordinator_membership.account_uuid = NEW.coordinator_account_uuid
         AND coordinator_membership.device_uuid = NEW.coordinator_device_uuid
        INNER JOIN conversation_group_devices target_membership
          ON target_membership.conversation_uuid = conversation.conversation_uuid
         AND target_membership.account_uuid = NEW.removed_account_uuid
         AND target_membership.device_uuid = NEW.removed_device_uuid
        INNER JOIN account_devices target_device
          ON target_device.device_uuid = NEW.removed_device_uuid
         AND target_device.account_uuid = NEW.removed_account_uuid
         AND target_device.revoked_at IS NULL
        INNER JOIN mls_deliveries delivery
          ON delivery.delivery_uuid = NEW.delivery_uuid
         AND delivery.conversation_uuid = NEW.conversation_uuid
         AND delivery.sender_uuid = NEW.coordinator_account_uuid
         AND delivery.packet_type = 'commit'
        WHERE conversation.conversation_uuid = NEW.conversation_uuid
          AND conversation.kind = 'group'
          AND conversation.created_by = NEW.coordinator_account_uuid
          AND group_info.created_by_device_uuid = NEW.coordinator_device_uuid
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'MLS group member removal may accept exactly one authorized Remove Commit');
END;

CREATE TRIGGER IF NOT EXISTS mls_device_revocation_coordinators_block_group_epoch_conflicts
BEFORE INSERT ON mls_device_revocation_coordinators
WHEN EXISTS (
  SELECT 1 FROM conversation_group_pending_invites pending
  WHERE pending.conversation_uuid = NEW.conversation_uuid
)
OR EXISTS (
  SELECT 1 FROM mls_group_member_removal_coordinators removal
  WHERE removal.conversation_uuid = NEW.conversation_uuid
    AND removal.delivery_uuid IS NULL
)
OR EXISTS (
  SELECT 1 FROM mls_device_revocation_coordinators existing
  WHERE existing.conversation_uuid = NEW.conversation_uuid
    AND existing.revoked_device_uuid <> NEW.revoked_device_uuid
    AND existing.delivery_uuid IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'Another MLS group epoch change is already pending');
END;

-- Restore account-level group administration and invitation-link guards after
-- the per-device group membership table has been rebuilt.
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

CREATE TRIGGER IF NOT EXISTS conversation_group_invite_links_require_creator_device
BEFORE INSERT ON conversation_group_invite_links
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations c
  INNER JOIN conversation_groups group_info
    ON group_info.conversation_uuid = c.conversation_uuid
  INNER JOIN conversation_group_devices joined
    ON joined.conversation_uuid = c.conversation_uuid
   AND joined.account_uuid = c.created_by
   AND joined.device_uuid = group_info.created_by_device_uuid
  INNER JOIN account_devices device
    ON device.device_uuid = NEW.created_by_device_uuid
   AND device.account_uuid = c.created_by
   AND device.revoked_at IS NULL
  WHERE c.conversation_uuid = NEW.conversation_uuid
    AND c.kind = 'group'
    AND c.created_by = NEW.created_by_account_uuid
    AND group_info.created_by_device_uuid = NEW.created_by_device_uuid
)
BEGIN
  SELECT RAISE(ABORT, 'group_invite_link_requires_original_creator_device');
END;


-- Restore the group-admin membership guard after rebuilding the device table.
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

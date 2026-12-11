-- Coordinates one MLS Remove/Commit for removing a joined account from a named group.
-- The exact creator device is the only coordinator until administrator roles exist.
-- Claims never expire: a new epoch must not be built concurrently from the same source epoch.
CREATE TABLE IF NOT EXISTS mls_group_member_removal_coordinators (
  conversation_uuid TEXT NOT NULL
    REFERENCES conversation_groups(conversation_uuid) ON DELETE CASCADE,
  removed_account_uuid TEXT NOT NULL
    REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  removed_device_uuid TEXT NOT NULL
    REFERENCES account_devices(device_uuid),
  coordinator_account_uuid TEXT NOT NULL
    REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  coordinator_device_uuid TEXT NOT NULL
    REFERENCES account_devices(device_uuid),
  claim_generation INTEGER NOT NULL DEFAULT 1 CHECK (claim_generation >= 1),
  delivery_uuid TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  committed_at INTEGER,
  PRIMARY KEY (conversation_uuid, removed_account_uuid),
  CHECK (removed_account_uuid <> coordinator_account_uuid),
  CHECK (
    (delivery_uuid IS NULL AND committed_at IS NULL)
    OR
    (delivery_uuid IS NOT NULL AND committed_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS mls_group_member_removal_coordinators_owner
  ON mls_group_member_removal_coordinators(coordinator_device_uuid, delivery_uuid);
CREATE INDEX IF NOT EXISTS mls_group_member_removal_coordinators_group_state
  ON mls_group_member_removal_coordinators(conversation_uuid, delivery_uuid);

-- The requester must be the original active creator device, and the target must
-- still be a joined account/device in this group. A pending invite blocks removal
-- so no invite Welcome and Remove Commit can race across the same group epoch.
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

CREATE TRIGGER IF NOT EXISTS mls_group_member_removal_coordinators_identity_immutable
BEFORE UPDATE OF conversation_uuid, removed_account_uuid, removed_device_uuid,
  coordinator_account_uuid, coordinator_device_uuid ON mls_group_member_removal_coordinators
WHEN NEW.conversation_uuid IS NOT OLD.conversation_uuid
  OR NEW.removed_account_uuid IS NOT OLD.removed_account_uuid
  OR NEW.removed_device_uuid IS NOT OLD.removed_device_uuid
  OR NEW.coordinator_account_uuid IS NOT OLD.coordinator_account_uuid
  OR NEW.coordinator_device_uuid IS NOT OLD.coordinator_device_uuid
BEGIN
  SELECT RAISE(ABORT, 'MLS group member removal identity is immutable');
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

-- Do not start a new invite while a member removal has claimed the group epoch.
-- Once the Remove Commit is accepted (delivery_uuid is set), normal invitations may resume.
CREATE TRIGGER IF NOT EXISTS conversation_group_pending_invites_block_member_removal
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


-- A removed account may be invited back later. Once a fresh invitation is
-- created, discard only the old committed coordinator marker so a later
-- removal can claim a new epoch. An in-flight (uncommitted) removal is never
-- cleared by an invite attempt.
CREATE TRIGGER IF NOT EXISTS conversation_group_pending_invites_reset_committed_member_removal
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

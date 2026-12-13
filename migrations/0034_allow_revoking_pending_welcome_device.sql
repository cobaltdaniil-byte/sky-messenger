-- Permit revoking a device that owns the one pending device Welcome for a
-- group. Other pending invitations and every other epoch change still serialize.
DROP TRIGGER IF EXISTS mls_device_revocation_coordinators_block_group_epoch_conflicts;

CREATE TRIGGER mls_device_revocation_coordinators_block_group_epoch_conflicts
BEFORE INSERT ON mls_device_revocation_coordinators
WHEN EXISTS (
  SELECT 1 FROM conversation_group_pending_invites pending
  WHERE pending.conversation_uuid = NEW.conversation_uuid
    AND NOT (
      pending.account_uuid = NEW.account_uuid
      AND COALESCE(pending.device_uuid, '') = NEW.revoked_device_uuid
    )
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

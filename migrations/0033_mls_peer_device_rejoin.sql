-- Permit a device rejoin to receive a fresh MLS Welcome from another
-- already-joined participant when the account's previous device is unavailable.
-- First-time group invitations remain creator-issued only.

DROP TRIGGER IF EXISTS conversation_group_pending_invites_require_matching_commit_and_welcome;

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
        OR NEW.account_uuid = c.created_by
        OR EXISTS (
          SELECT 1 FROM conversation_group_devices prior
          WHERE prior.conversation_uuid = NEW.conversation_uuid
            AND prior.account_uuid = NEW.account_uuid
            AND prior.device_uuid <> NEW.device_uuid
        )
        OR EXISTS (
          SELECT 1 FROM mls_device_revocation_coordinators revoked
          WHERE revoked.conversation_uuid = NEW.conversation_uuid
            AND revoked.account_uuid = NEW.account_uuid
            AND revoked.committed_at IS NOT NULL
        )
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

-- A direct chat has exactly two account members. Either side may issue the
-- targeted Commit + Welcome for the other side's newly registered device, but
-- only from a device already admitted to that direct MLS conversation.
DROP TRIGGER IF EXISTS mls_direct_device_pending_invites_require_sibling_source;

CREATE TRIGGER mls_direct_device_pending_invites_require_sibling_source
BEFORE INSERT ON mls_direct_device_pending_invites
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations conversation
  INNER JOIN conversation_members target_member
    ON target_member.conversation_uuid = conversation.conversation_uuid
   AND target_member.account_uuid = NEW.account_uuid
  INNER JOIN account_devices target
    ON target.device_uuid = NEW.device_uuid
   AND target.account_uuid = NEW.account_uuid
   AND target.revoked_at IS NULL
  INNER JOIN mls_direct_device_memberships source_membership
    ON source_membership.conversation_uuid = conversation.conversation_uuid
   AND source_membership.device_uuid <> NEW.device_uuid
  INNER JOIN conversation_members source_member
    ON source_member.conversation_uuid = conversation.conversation_uuid
   AND source_member.account_uuid = source_membership.account_uuid
  INNER JOIN account_devices source
    ON source.device_uuid = source_membership.device_uuid
   AND source.account_uuid = source_membership.account_uuid
   AND source.revoked_at IS NULL
  WHERE conversation.conversation_uuid = NEW.conversation_uuid
    AND conversation.kind = 'direct'
)
BEGIN
  SELECT RAISE(ABORT, 'MLS direct device rejoin requires an active member device already in the direct conversation');
END;

DROP TRIGGER IF EXISTS mls_direct_device_pending_invites_validate_welcome;

CREATE TRIGGER mls_direct_device_pending_invites_validate_welcome
BEFORE UPDATE OF source_device_uuid, key_package_uuid, commit_delivery_uuid,
  device_welcome_delivery_uuid ON mls_direct_device_pending_invites
WHEN NEW.source_device_uuid IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM conversations conversation
    INNER JOIN mls_direct_device_memberships source_membership
      ON source_membership.conversation_uuid = NEW.conversation_uuid
     AND source_membership.device_uuid = NEW.source_device_uuid
    INNER JOIN conversation_members source_member
      ON source_member.conversation_uuid = conversation.conversation_uuid
     AND source_member.account_uuid = source_membership.account_uuid
    INNER JOIN account_devices source
      ON source.device_uuid = NEW.source_device_uuid
     AND source.account_uuid = source_membership.account_uuid
     AND source.revoked_at IS NULL
    INNER JOIN account_devices target
      ON target.device_uuid = NEW.device_uuid
     AND target.account_uuid = NEW.account_uuid
     AND target.revoked_at IS NULL
    INNER JOIN mls_key_packages package
      ON package.package_uuid = NEW.key_package_uuid
     AND package.account_uuid = NEW.account_uuid
     AND package.device_uuid = NEW.device_uuid
     AND package.claimed_by_account_uuid = source_membership.account_uuid
     AND package.claimed_by_device_uuid = NEW.source_device_uuid
     AND package.claimed_at IS NOT NULL
    INNER JOIN mls_deliveries commit_delivery
      ON commit_delivery.delivery_uuid = NEW.commit_delivery_uuid
     AND commit_delivery.conversation_uuid = NEW.conversation_uuid
     AND commit_delivery.sender_uuid = source_membership.account_uuid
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
            AND welcome.sender_uuid = source_membership.account_uuid
            AND welcome.sender_device_uuid = NEW.source_device_uuid
            AND welcome.recipient_uuid = NEW.account_uuid
            AND welcome.recipient_device_uuid = NEW.device_uuid
            AND welcome.key_package_uuid = NEW.key_package_uuid
        )
      )
  )
BEGIN
  SELECT RAISE(ABORT, 'MLS direct device rejoin requires the matching source Commit, claimed KeyPackage and Welcome');
END;

-- A normal peer-issued direct Welcome is acknowledged through the ordinary
-- delivery receipt path (the same-account device-Welcome path remains intact).
-- On that ACK, admit the exact target device to the direct MLS membership and
-- remove its pending join so future device joins are not blocked.
CREATE TRIGGER mls_direct_device_pending_invites_finish_peer_welcome
AFTER UPDATE OF delivered_at ON mls_device_delivery_receipts
WHEN OLD.delivered_at IS NULL AND NEW.delivered_at IS NOT NULL
BEGIN
  INSERT INTO mls_direct_device_memberships (
    conversation_uuid, account_uuid, device_uuid, joined_at
  )
  SELECT welcome.conversation_uuid, NEW.account_uuid, NEW.device_uuid, NEW.delivered_at
  FROM mls_deliveries welcome
  INNER JOIN conversations conversation
    ON conversation.conversation_uuid = welcome.conversation_uuid
   AND conversation.kind = 'direct'
  INNER JOIN account_devices device
    ON device.device_uuid = NEW.device_uuid
   AND device.account_uuid = NEW.account_uuid
   AND device.revoked_at IS NULL
  WHERE welcome.delivery_uuid = NEW.delivery_uuid
    AND welcome.packet_type = 'welcome'
    AND welcome.recipient_uuid = NEW.account_uuid
  ON CONFLICT DO NOTHING;

  DELETE FROM mls_direct_device_pending_invites
  WHERE conversation_uuid = (
      SELECT welcome.conversation_uuid
      FROM mls_deliveries welcome
      WHERE welcome.delivery_uuid = NEW.delivery_uuid
        AND welcome.packet_type = 'welcome'
        AND welcome.recipient_uuid = NEW.account_uuid
    )
    AND account_uuid = NEW.account_uuid
    AND device_uuid = NEW.device_uuid
    AND source_device_uuid IS NOT NULL
    AND key_package_uuid IS NOT NULL
    AND commit_delivery_uuid IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM mls_deliveries welcome
      INNER JOIN mls_key_packages package
        ON package.package_uuid = welcome.key_package_uuid
       AND package.account_uuid = NEW.account_uuid
       AND package.device_uuid = NEW.device_uuid
       AND package.claimed_by_account_uuid = welcome.sender_uuid
       AND package.claimed_by_device_uuid = welcome.sender_device_uuid
       AND package.claimed_at IS NOT NULL
      INNER JOIN mls_delivery_exclusions exclusion
        ON exclusion.delivery_uuid = mls_direct_device_pending_invites.commit_delivery_uuid
       AND exclusion.excluded_account_uuid = NEW.account_uuid
       AND exclusion.excluded_device_uuid = NEW.device_uuid
       AND exclusion.key_package_uuid = package.package_uuid
      INNER JOIN mls_deliveries commit_delivery
        ON commit_delivery.delivery_uuid = exclusion.delivery_uuid
       AND commit_delivery.conversation_uuid = welcome.conversation_uuid
       AND commit_delivery.sender_uuid = welcome.sender_uuid
       AND commit_delivery.sender_device_uuid = welcome.sender_device_uuid
       AND commit_delivery.packet_type = 'commit'
      WHERE welcome.delivery_uuid = NEW.delivery_uuid
        AND welcome.packet_type = 'welcome'
        AND welcome.conversation_uuid = mls_direct_device_pending_invites.conversation_uuid
        AND welcome.sender_device_uuid = mls_direct_device_pending_invites.source_device_uuid
        AND welcome.key_package_uuid = mls_direct_device_pending_invites.key_package_uuid
    )
    AND EXISTS (
      SELECT 1 FROM mls_direct_device_memberships joined
      WHERE joined.conversation_uuid = mls_direct_device_pending_invites.conversation_uuid
        AND joined.device_uuid = mls_direct_device_pending_invites.device_uuid
    );
END;

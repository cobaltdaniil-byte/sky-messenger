-- Durable, per-conversation coordination for removing a revoked sibling device.
-- Claims have no time-based expiry: an expired lease could permit a second Commit
-- from the same source epoch after the first client persisted its new local state.
CREATE TABLE IF NOT EXISTS mls_device_revocation_coordinators (
  conversation_uuid TEXT NOT NULL REFERENCES conversations(conversation_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  revoked_device_uuid TEXT NOT NULL,
  coordinator_device_uuid TEXT,
  claim_generation INTEGER NOT NULL DEFAULT 1 CHECK (claim_generation >= 1),
  delivery_uuid TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  committed_at INTEGER,
  PRIMARY KEY (conversation_uuid, revoked_device_uuid),
  CHECK (
    (delivery_uuid IS NULL AND committed_at IS NULL)
    OR
    (delivery_uuid IS NOT NULL AND committed_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS mls_device_revocation_coordinators_owner
  ON mls_device_revocation_coordinators(coordinator_device_uuid, delivery_uuid);

CREATE TRIGGER IF NOT EXISTS mls_device_revocation_coordinators_require_valid_claim
BEFORE INSERT ON mls_device_revocation_coordinators
WHEN NEW.coordinator_device_uuid IS NULL OR NOT EXISTS (
  SELECT 1
  FROM account_devices revoked
  INNER JOIN account_devices coordinator
    ON coordinator.account_uuid = revoked.account_uuid
  INNER JOIN conversation_members member
    ON member.account_uuid = revoked.account_uuid
  WHERE revoked.device_uuid = NEW.revoked_device_uuid
    AND revoked.account_uuid = NEW.account_uuid
    AND revoked.revoked_at IS NOT NULL
    AND coordinator.device_uuid = NEW.coordinator_device_uuid
    AND coordinator.revoked_at IS NULL
    AND member.conversation_uuid = NEW.conversation_uuid
)
BEGIN
  SELECT RAISE(ABORT, 'MLS revocation claim requires an active same-account member device and a revoked target');
END;

CREATE TRIGGER IF NOT EXISTS mls_device_revocation_coordinators_validate_owner
BEFORE UPDATE OF coordinator_device_uuid ON mls_device_revocation_coordinators
WHEN NEW.coordinator_device_uuid IS NOT NULL AND NOT EXISTS (
  SELECT 1
  FROM account_devices revoked
  INNER JOIN account_devices coordinator
    ON coordinator.account_uuid = revoked.account_uuid
  INNER JOIN conversation_members member
    ON member.account_uuid = revoked.account_uuid
  WHERE revoked.device_uuid = NEW.revoked_device_uuid
    AND revoked.account_uuid = NEW.account_uuid
    AND revoked.revoked_at IS NOT NULL
    AND coordinator.device_uuid = NEW.coordinator_device_uuid
    AND coordinator.revoked_at IS NULL
    AND member.conversation_uuid = NEW.conversation_uuid
)
BEGIN
  SELECT RAISE(ABORT, 'MLS revocation coordinator must be an active member device for the revoked target');
END;

CREATE TRIGGER IF NOT EXISTS mls_device_revocation_coordinators_no_live_handoff
BEFORE UPDATE OF coordinator_device_uuid ON mls_device_revocation_coordinators
WHEN OLD.coordinator_device_uuid IS NOT NULL
  AND NEW.coordinator_device_uuid IS NOT OLD.coordinator_device_uuid
  AND EXISTS (
    SELECT 1 FROM account_devices previous
    WHERE previous.device_uuid = OLD.coordinator_device_uuid
      AND previous.revoked_at IS NULL
  )
BEGIN
  SELECT RAISE(ABORT, 'MLS revocation coordinator cannot be replaced while its device remains active');
END;

CREATE TRIGGER IF NOT EXISTS mls_device_revocation_coordinators_generation_monotonic
BEFORE UPDATE OF claim_generation ON mls_device_revocation_coordinators
WHEN NEW.claim_generation <> OLD.claim_generation + 1
BEGIN
  SELECT RAISE(ABORT, 'MLS revocation claim generation must increase by exactly one');
END;

CREATE TRIGGER IF NOT EXISTS mls_device_revocation_coordinators_commit_once
BEFORE UPDATE OF delivery_uuid, committed_at ON mls_device_revocation_coordinators
WHEN (
    OLD.delivery_uuid IS NOT NULL
    AND (NEW.delivery_uuid IS NOT OLD.delivery_uuid OR NEW.committed_at IS NOT OLD.committed_at)
  )
  OR (
    OLD.delivery_uuid IS NULL
    AND NEW.delivery_uuid IS NOT NULL
    AND (
      NEW.committed_at IS NULL
      OR NEW.coordinator_device_uuid IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM account_devices coordinator
        WHERE coordinator.device_uuid = NEW.coordinator_device_uuid
          AND coordinator.account_uuid = NEW.account_uuid
          AND coordinator.revoked_at IS NULL
      )
      OR NOT EXISTS (
        SELECT 1 FROM account_devices revoked
        WHERE revoked.device_uuid = NEW.revoked_device_uuid
          AND revoked.account_uuid = NEW.account_uuid
          AND revoked.revoked_at IS NOT NULL
      )
      OR NOT EXISTS (
        SELECT 1 FROM mls_deliveries delivery
        WHERE delivery.delivery_uuid = NEW.delivery_uuid
          AND delivery.conversation_uuid = NEW.conversation_uuid
          AND delivery.sender_uuid = NEW.account_uuid
          AND delivery.packet_type = 'commit'
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'MLS revocation coordinator may accept exactly one matching Commit delivery');
END;

CREATE TRIGGER IF NOT EXISTS mls_device_revocation_coordinators_release_revoked_owner
AFTER UPDATE OF revoked_at ON account_devices
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
BEGIN
  UPDATE mls_device_revocation_coordinators
  SET coordinator_device_uuid = NULL,
      claim_generation = claim_generation + 1
  WHERE coordinator_device_uuid = NEW.device_uuid
    AND delivery_uuid IS NULL;
END;

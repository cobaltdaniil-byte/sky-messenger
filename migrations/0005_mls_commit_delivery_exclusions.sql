-- Preserve the identity of the newly invited MLS member on its Commit delivery.
-- The invitee is already a contact/conversation member, but joins the MLS epoch via Welcome.
-- Keep the KeyPackage UUID as immutable audit/routing metadata; do not FK it because
-- one-time packages are deleted after use while this exclusion must remain durable.

CREATE TABLE IF NOT EXISTS mls_delivery_exclusions (
  delivery_uuid TEXT PRIMARY KEY
    REFERENCES mls_deliveries(delivery_uuid) ON DELETE CASCADE,
  excluded_account_uuid TEXT NOT NULL
    REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  key_package_uuid TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (created_at >= 0),
  CHECK (length(key_package_uuid) = 36)
);

CREATE INDEX IF NOT EXISTS mls_delivery_exclusions_account
  ON mls_delivery_exclusions(excluded_account_uuid, created_at);

CREATE TRIGGER IF NOT EXISTS mls_delivery_exclusions_require_claimed_commit_package
BEFORE INSERT ON mls_delivery_exclusions
WHEN NOT EXISTS (
  SELECT 1
  FROM mls_deliveries d
  INNER JOIN mls_key_packages kp
    ON kp.package_uuid = NEW.key_package_uuid
  INNER JOIN account_devices device
    ON device.device_uuid = kp.device_uuid
  INNER JOIN conversation_members member
    ON member.conversation_uuid = d.conversation_uuid
   AND member.account_uuid = NEW.excluded_account_uuid
  WHERE d.delivery_uuid = NEW.delivery_uuid
    AND d.packet_type = 'commit'
    AND d.recipient_uuid IS NULL
    AND d.key_package_uuid IS NULL
    AND kp.account_uuid = NEW.excluded_account_uuid
    AND kp.claimed_by_account_uuid = d.sender_uuid
    AND kp.claimed_at IS NOT NULL
    AND kp.expires_at > NEW.created_at
    AND device.revoked_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'MLS Commit exclusion must match a claimed KeyPackage for a conversation member');
END;

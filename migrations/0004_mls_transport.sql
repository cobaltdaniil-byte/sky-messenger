-- Opaque MLS public KeyPackages and encrypted wire deliveries.
-- This migration stores only public protocol bytes; private MLS state never leaves clients.

CREATE TABLE IF NOT EXISTS mls_key_packages (
  package_uuid TEXT PRIMARY KEY,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  device_uuid TEXT NOT NULL REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  payload BLOB NOT NULL
    CHECK (typeof(payload) = 'blob' AND length(payload) BETWEEN 1 AND 262144),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 43),
  attestation_signature TEXT NOT NULL CHECK (length(attestation_signature) = 86),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  claimed_by_account_uuid TEXT, -- historical claim owner; no FK so deleting an account cannot unclaim a package
  claimed_at INTEGER,
  CHECK (expires_at > created_at AND expires_at <= created_at + 604800000),
  CHECK (
    (claimed_by_account_uuid IS NULL AND claimed_at IS NULL)
    OR
    (claimed_by_account_uuid IS NOT NULL AND claimed_at IS NOT NULL AND claimed_at >= created_at)
  )
);

CREATE INDEX IF NOT EXISTS mls_key_packages_available
  ON mls_key_packages(account_uuid, expires_at, created_at)
  WHERE claimed_at IS NULL;

CREATE INDEX IF NOT EXISTS mls_key_packages_device
  ON mls_key_packages(device_uuid, created_at DESC);

CREATE TRIGGER IF NOT EXISTS mls_key_packages_require_active_owner_device
BEFORE INSERT ON mls_key_packages
WHEN NOT EXISTS (
  SELECT 1
  FROM account_devices d
  WHERE d.device_uuid = NEW.device_uuid
    AND d.account_uuid = NEW.account_uuid
    AND d.revoked_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'MLS KeyPackage device is not active for account');
END;

CREATE TRIGGER IF NOT EXISTS mls_key_packages_revoke_with_device
AFTER UPDATE OF revoked_at ON account_devices
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
BEGIN
  DELETE FROM mls_key_packages WHERE device_uuid = NEW.device_uuid;
END;

CREATE TABLE IF NOT EXISTS mls_deliveries (
  delivery_uuid TEXT PRIMARY KEY,
  conversation_uuid TEXT NOT NULL REFERENCES conversations(conversation_uuid) ON DELETE CASCADE,
  sender_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  recipient_uuid TEXT REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  key_package_uuid TEXT REFERENCES mls_key_packages(package_uuid) ON DELETE CASCADE,
  client_message_id TEXT NOT NULL
    CHECK (
      length(client_message_id) BETWEEN 16 AND 80
      AND client_message_id NOT GLOB '*[^A-Za-z0-9_-]*'
    ),
  packet_type TEXT NOT NULL
    CHECK (packet_type IN ('proposal', 'commit', 'welcome', 'application')),
  payload BLOB NOT NULL
    CHECK (typeof(payload) = 'blob' AND length(payload) BETWEEN 1 AND 262144),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 43),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  CHECK (expires_at > created_at AND expires_at <= created_at + 2592000000),
  CHECK (
    (packet_type = 'welcome' AND recipient_uuid IS NOT NULL AND key_package_uuid IS NOT NULL)
    OR
    (packet_type <> 'welcome' AND recipient_uuid IS NULL AND key_package_uuid IS NULL)
  ),
  CHECK (recipient_uuid IS NULL OR recipient_uuid <> sender_uuid),
  UNIQUE(sender_uuid, client_message_id)
);

CREATE INDEX IF NOT EXISTS mls_deliveries_conversation_cursor
  ON mls_deliveries(conversation_uuid, created_at, delivery_uuid);

CREATE INDEX IF NOT EXISTS mls_deliveries_expiry
  ON mls_deliveries(expires_at);

CREATE TRIGGER IF NOT EXISTS mls_deliveries_require_conversation_member
BEFORE INSERT ON mls_deliveries
WHEN NOT EXISTS (
  SELECT 1
  FROM conversation_members m
  WHERE m.conversation_uuid = NEW.conversation_uuid
    AND m.account_uuid = NEW.sender_uuid
)
BEGIN
  SELECT RAISE(ABORT, 'MLS delivery sender is not a conversation member');
END;

CREATE TRIGGER IF NOT EXISTS mls_deliveries_require_conversation_recipient
BEFORE INSERT ON mls_deliveries
WHEN NEW.recipient_uuid IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM conversation_members m
    WHERE m.conversation_uuid = NEW.conversation_uuid
      AND m.account_uuid = NEW.recipient_uuid
  )
BEGIN
  SELECT RAISE(ABORT, 'MLS delivery recipient is not a conversation member');
END;

CREATE TRIGGER IF NOT EXISTS mls_deliveries_require_claimed_key_package
BEFORE INSERT ON mls_deliveries
WHEN NEW.packet_type = 'welcome'
  AND NOT EXISTS (
    SELECT 1
    FROM mls_key_packages kp
    INNER JOIN account_devices device
      ON device.device_uuid = kp.device_uuid
    WHERE kp.package_uuid = NEW.key_package_uuid
      AND kp.account_uuid = NEW.recipient_uuid
      AND kp.claimed_by_account_uuid = NEW.sender_uuid
      AND kp.claimed_at IS NOT NULL
      AND device.revoked_at IS NULL
  )
BEGIN
  SELECT RAISE(ABORT, 'MLS Welcome must match a claimed KeyPackage from its recipient');
END;

CREATE TABLE IF NOT EXISTS mls_delivery_receipts (
  delivery_uuid TEXT NOT NULL REFERENCES mls_deliveries(delivery_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  delivered_at INTEGER,
  read_at INTEGER,
  PRIMARY KEY (delivery_uuid, account_uuid),
  CHECK (read_at IS NULL OR (delivered_at IS NOT NULL AND read_at >= delivered_at))
);

CREATE INDEX IF NOT EXISTS mls_delivery_receipts_account_pending
  ON mls_delivery_receipts(account_uuid, delivered_at, read_at, delivery_uuid);

CREATE TRIGGER IF NOT EXISTS mls_delivery_receipts_require_conversation_member
BEFORE INSERT ON mls_delivery_receipts
WHEN NOT EXISTS (
  SELECT 1
  FROM mls_deliveries d
  INNER JOIN conversation_members m
    ON m.conversation_uuid = d.conversation_uuid
  WHERE d.delivery_uuid = NEW.delivery_uuid
    AND m.account_uuid = NEW.account_uuid
)
BEGIN
  SELECT RAISE(ABORT, 'MLS receipt account is not a conversation member');
END;

CREATE TABLE IF NOT EXISTS mls_rate_limits (
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('key-package-publish', 'key-package-claim', 'delivery-send', 'delivery-poll')),
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL CHECK (hits > 0),
  PRIMARY KEY (account_uuid, action, window_start)
);

CREATE INDEX IF NOT EXISTS mls_rate_limits_window
  ON mls_rate_limits(window_start);

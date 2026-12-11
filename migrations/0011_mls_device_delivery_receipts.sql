-- Bind MLS opaque delivery and acknowledgement state to the registered device.
-- A user's other active devices must continue receiving MLS Commit/Application packets.
ALTER TABLE mls_delivery_exclusions
  ADD COLUMN excluded_device_uuid TEXT REFERENCES account_devices(device_uuid);

CREATE TABLE IF NOT EXISTS mls_device_delivery_receipts (
  delivery_uuid TEXT NOT NULL REFERENCES mls_deliveries(delivery_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  device_uuid TEXT NOT NULL REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  delivered_at INTEGER,
  read_at INTEGER,
  PRIMARY KEY (delivery_uuid, device_uuid),
  CHECK (read_at IS NULL OR (delivered_at IS NOT NULL AND read_at >= delivered_at))
);
CREATE INDEX IF NOT EXISTS mls_device_delivery_receipts_pending
  ON mls_device_delivery_receipts(device_uuid, delivered_at, delivery_uuid);

CREATE TRIGGER IF NOT EXISTS mls_device_delivery_receipts_require_active_member
BEFORE INSERT ON mls_device_delivery_receipts
WHEN NOT EXISTS (
  SELECT 1
  FROM account_devices device
  INNER JOIN conversation_members member ON member.account_uuid = device.account_uuid
  INNER JOIN mls_deliveries delivery ON delivery.conversation_uuid = member.conversation_uuid
  WHERE delivery.delivery_uuid = NEW.delivery_uuid
    AND device.device_uuid = NEW.device_uuid
    AND device.account_uuid = NEW.account_uuid
    AND device.revoked_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'MLS device receipt must target an active conversation member device');
END;

CREATE TRIGGER IF NOT EXISTS mls_delivery_exclusions_require_targeted_device
BEFORE INSERT ON mls_delivery_exclusions
WHEN NEW.excluded_device_uuid IS NULL OR NOT EXISTS (
  SELECT 1
  FROM mls_key_packages package
  INNER JOIN account_devices device ON device.device_uuid = package.device_uuid
  WHERE package.package_uuid = NEW.key_package_uuid
    AND package.account_uuid = NEW.excluded_account_uuid
    AND package.device_uuid = NEW.excluded_device_uuid
    AND package.claimed_by_account_uuid = (
      SELECT sender_uuid FROM mls_deliveries WHERE delivery_uuid = NEW.delivery_uuid
    )
    AND package.claimed_at IS NOT NULL
    AND device.revoked_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'MLS Commit exclusion must match the claimed target device');
END;

CREATE TABLE IF NOT EXISTS mls_device_request_nonces (
  device_uuid TEXT NOT NULL REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  nonce TEXT NOT NULL CHECK (length(nonce) = 36),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (device_uuid, nonce)
);
CREATE INDEX IF NOT EXISTS mls_device_request_nonces_expiry
  ON mls_device_request_nonces(device_uuid, created_at);

CREATE TRIGGER IF NOT EXISTS mls_device_revoke_clears_delivery_state
AFTER UPDATE OF revoked_at ON account_devices
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
BEGIN
  DELETE FROM mls_device_delivery_receipts WHERE device_uuid = NEW.device_uuid;
  DELETE FROM mls_device_request_nonces WHERE device_uuid = NEW.device_uuid;
END;

INSERT OR IGNORE INTO mls_device_delivery_receipts (
  delivery_uuid, account_uuid, device_uuid, delivered_at, read_at
)
SELECT receipt.delivery_uuid, receipt.account_uuid, device.device_uuid,
  receipt.delivered_at, receipt.read_at
FROM mls_delivery_receipts receipt
INNER JOIN account_devices device ON device.account_uuid = receipt.account_uuid
WHERE device.revoked_at IS NULL;

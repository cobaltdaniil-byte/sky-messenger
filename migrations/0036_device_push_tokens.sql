-- Per-device Android FCM registrations. The provider token is AES-GCM
-- encrypted by the Worker with PUSH_TOKEN_ENCRYPTION_KEY; plaintext is never
-- stored in D1. A token is only routable through its registered active device.
CREATE TABLE IF NOT EXISTS device_push_tokens (
  device_uuid TEXT PRIMARY KEY NOT NULL
    REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL
    REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  token_ciphertext TEXT NOT NULL
    CHECK (length(token_ciphertext) BETWEEN 24 AND 8192),
  token_iv TEXT NOT NULL CHECK (length(token_iv) = 16),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (account_uuid, device_uuid)
);

CREATE INDEX IF NOT EXISTS device_push_tokens_account
  ON device_push_tokens(account_uuid, updated_at DESC);

CREATE TRIGGER IF NOT EXISTS device_push_tokens_require_active_device
BEFORE INSERT ON device_push_tokens
WHEN NOT EXISTS (
  SELECT 1 FROM account_devices device
  WHERE device.device_uuid = NEW.device_uuid
    AND device.account_uuid = NEW.account_uuid
    AND device.revoked_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'FCM token must belong to an active registered device');
END;

CREATE TRIGGER IF NOT EXISTS device_push_tokens_update_require_active_device
BEFORE UPDATE OF device_uuid, account_uuid ON device_push_tokens
WHEN NOT EXISTS (
  SELECT 1 FROM account_devices device
  WHERE device.device_uuid = NEW.device_uuid
    AND device.account_uuid = NEW.account_uuid
    AND device.revoked_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'FCM token must belong to an active registered device');
END;

CREATE TRIGGER IF NOT EXISTS device_push_tokens_clear_on_device_revoke
AFTER UPDATE OF revoked_at ON account_devices
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
BEGIN
  DELETE FROM device_push_tokens
  WHERE device_uuid = NEW.device_uuid AND account_uuid = NEW.account_uuid;
END;

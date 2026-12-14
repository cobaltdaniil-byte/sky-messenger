-- Per-device Android FCM registrations. Provider tokens are AES-GCM
-- encrypted by the SKY server; plaintext is never stored in PostgreSQL.
-- A token is only routable through its registered active Android device.
CREATE TABLE IF NOT EXISTS device_push_tokens (
  device_uuid TEXT PRIMARY KEY NOT NULL
    REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL
    REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  token_ciphertext TEXT NOT NULL
    CHECK (length(token_ciphertext) BETWEEN 24 AND 8192),
  token_iv TEXT NOT NULL CHECK (length(token_iv) = 16),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE (account_uuid, device_uuid)
);

CREATE INDEX IF NOT EXISTS device_push_tokens_account
  ON device_push_tokens(account_uuid, updated_at DESC);

CREATE OR REPLACE FUNCTION device_push_tokens_require_active_device_fn()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM account_devices device
    WHERE device.device_uuid = NEW.device_uuid
      AND device.account_uuid = NEW.account_uuid
      AND device.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION USING MESSAGE = 'FCM token must belong to an active registered device';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS device_push_tokens_require_active_device ON device_push_tokens;
CREATE TRIGGER device_push_tokens_require_active_device
BEFORE INSERT OR UPDATE OF device_uuid, account_uuid ON device_push_tokens
FOR EACH ROW EXECUTE FUNCTION device_push_tokens_require_active_device_fn();

CREATE OR REPLACE FUNCTION device_push_tokens_clear_on_device_revoke_fn()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
    DELETE FROM device_push_tokens
    WHERE device_uuid = NEW.device_uuid AND account_uuid = NEW.account_uuid;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS device_push_tokens_clear_on_device_revoke ON account_devices;
CREATE TRIGGER device_push_tokens_clear_on_device_revoke
AFTER UPDATE OF revoked_at ON account_devices
FOR EACH ROW EXECUTE FUNCTION device_push_tokens_clear_on_device_revoke_fn();

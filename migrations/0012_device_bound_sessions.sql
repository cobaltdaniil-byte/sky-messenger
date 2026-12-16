-- Bind authenticated cookies to their registered signing device.
-- Legacy/unregistered sessions remain NULL until a successful device registration.
ALTER TABLE sessions
  ADD COLUMN device_uuid TEXT REFERENCES account_devices(device_uuid) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS sessions_by_device
  ON sessions(device_uuid, expires_at)
  WHERE device_uuid IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS sessions_require_active_device_on_insert
BEFORE INSERT ON sessions
WHEN NEW.device_uuid IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM account_devices device
  WHERE device.device_uuid = NEW.device_uuid
    AND device.account_uuid = NEW.account_uuid
    AND device.revoked_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'session device must be active and owned by the account');
END;

CREATE TRIGGER IF NOT EXISTS sessions_require_active_device_on_update
BEFORE UPDATE OF device_uuid ON sessions
WHEN NEW.device_uuid IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM account_devices device
  WHERE device.device_uuid = NEW.device_uuid
    AND device.account_uuid = NEW.account_uuid
    AND device.revoked_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'session device must be active and owned by the account');
END;

CREATE TRIGGER IF NOT EXISTS account_devices_revoke_bound_sessions
AFTER UPDATE OF revoked_at ON account_devices
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
BEGIN
  DELETE FROM sessions WHERE device_uuid = NEW.device_uuid;
END;

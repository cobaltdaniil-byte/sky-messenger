-- Rate KeyPackage publication per registered device, matching the device-owned package pool.
-- A device must not exhaust the publishing budget of another device on the same account.

CREATE TABLE IF NOT EXISTS mls_device_rate_limits (
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  device_uuid TEXT NOT NULL REFERENCES account_devices(device_uuid) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('key-package-publish')),
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL CHECK (hits > 0),
  PRIMARY KEY (account_uuid, device_uuid, action, window_start)
);

CREATE INDEX IF NOT EXISTS mls_device_rate_limits_window
  ON mls_device_rate_limits(account_uuid, device_uuid, window_start);

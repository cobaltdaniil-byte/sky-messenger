-- Store only human-readable, non-secret device labels for the user's
-- "My devices" screen. Signing fingerprints and internal UUIDs remain internal.
ALTER TABLE account_devices
  ADD COLUMN device_type TEXT NOT NULL DEFAULT 'unknown'
  CHECK (device_type IN ('unknown', 'phone', 'tablet', 'computer', 'browser'));

ALTER TABLE account_devices
  ADD COLUMN platform_name TEXT NOT NULL DEFAULT ''
  CHECK (length(platform_name) <= 80);

ALTER TABLE account_devices
  ADD COLUMN model_name TEXT NOT NULL DEFAULT ''
  CHECK (length(model_name) <= 100);

ALTER TABLE account_devices
  ADD COLUMN browser_name TEXT NOT NULL DEFAULT ''
  CHECK (length(browser_name) <= 80);

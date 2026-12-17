-- Additive client metadata for the device management screen.
-- The browser cannot read a computer hostname; device_label is user-editable.
-- IP is recorded only from the server-observed reverse-proxy header.
ALTER TABLE account_devices ADD COLUMN device_label TEXT NOT NULL DEFAULT '';
ALTER TABLE account_devices ADD COLUMN browser_name TEXT NOT NULL DEFAULT '';
ALTER TABLE account_devices ADD COLUMN platform_name TEXT NOT NULL DEFAULT '';
ALTER TABLE account_devices ADD COLUMN timezone_name TEXT NOT NULL DEFAULT '';
ALTER TABLE account_devices ADD COLUMN ip_address TEXT;
ALTER TABLE account_devices ADD COLUMN location_latitude REAL;
ALTER TABLE account_devices ADD COLUMN location_longitude REAL;
ALTER TABLE account_devices ADD COLUMN location_updated_at INTEGER;

-- Phone-based contact discovery stores only a server-keyed HMAC digest.
-- Raw phone numbers are accepted only in the authenticated HTTPS request and are
-- never written to this table or to account profile columns.
CREATE TABLE IF NOT EXISTS account_phone_discovery (
  account_uuid TEXT PRIMARY KEY REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  phone_digest TEXT NOT NULL UNIQUE
    CHECK (length(phone_digest) = 43),
  discoverable INTEGER NOT NULL DEFAULT 1
    CHECK (discoverable IN (0, 1)),
  phone_ownership_verified_at INTEGER,
  updated_at INTEGER NOT NULL,
  CHECK (discoverable = 0 OR phone_ownership_verified_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS account_phone_discovery_enabled
  ON account_phone_discovery(discoverable, phone_digest);

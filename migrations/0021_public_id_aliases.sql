-- Preserve identifiers embedded in signed MLS device credentials when an owner
-- changes a user's public SKY ID. Old IDs remain aliases and continue resolving.
CREATE TABLE IF NOT EXISTS account_public_id_aliases (
  alias_public_id TEXT PRIMARY KEY
    CHECK (length(alias_public_id) = 9 AND alias_public_id NOT GLOB '*[^0-9]*'),
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  UNIQUE (account_uuid, alias_public_id)
);

CREATE INDEX IF NOT EXISTS account_public_id_aliases_account
  ON account_public_id_aliases(account_uuid);

CREATE TRIGGER IF NOT EXISTS account_public_id_aliases_no_current_collision
BEFORE INSERT ON account_public_id_aliases
WHEN EXISTS (
  SELECT 1 FROM accounts
  WHERE public_id = NEW.alias_public_id AND account_uuid <> NEW.account_uuid
)
BEGIN
  SELECT RAISE(ABORT, 'public_id_alias_conflicts_with_current_id');
END;

CREATE TRIGGER IF NOT EXISTS accounts_public_id_no_alias_collision
BEFORE UPDATE OF public_id ON accounts
WHEN EXISTS (
  SELECT 1 FROM account_public_id_aliases
  WHERE alias_public_id = NEW.public_id AND account_uuid <> NEW.account_uuid
)
BEGIN
  SELECT RAISE(ABORT, 'public_id_conflicts_with_existing_alias');
END;

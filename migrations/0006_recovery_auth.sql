-- Recovery authentication stores only an Ed25519 public key derived locally
-- from the user's BIP-39 recovery phrase. The phrase and private seed never leave
-- the client. Existing accounts keep NULL until they explicitly enroll a key.
ALTER TABLE accounts
  ADD COLUMN recovery_public_key TEXT
  CHECK (recovery_public_key IS NULL OR length(recovery_public_key) = 43);

CREATE UNIQUE INDEX IF NOT EXISTS accounts_recovery_public_key_unique
  ON accounts(recovery_public_key)
  WHERE recovery_public_key IS NOT NULL;

-- The account UUID may be a dummy identifier for unknown logins so the initial
-- recovery challenge response has the same shape without an account FK lookup leak.
CREATE TABLE IF NOT EXISTS recovery_challenges (
  challenge_id_hash TEXT PRIMARY KEY
    CHECK (length(challenge_id_hash) = 43),
  account_uuid TEXT NOT NULL,
  challenge_nonce TEXT NOT NULL
    CHECK (length(challenge_nonce) = 43),
  is_dummy INTEGER NOT NULL DEFAULT 0
    CHECK (is_dummy IN (0, 1)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  CHECK (expires_at > created_at AND expires_at <= created_at + 600000),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);

CREATE INDEX IF NOT EXISTS recovery_challenges_expiry
  ON recovery_challenges(expires_at);

CREATE INDEX IF NOT EXISTS recovery_challenges_account
  ON recovery_challenges(account_uuid, created_at DESC);

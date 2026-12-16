-- Session-bound one-time challenges for enrolling a legacy account's
-- recovery public key. The account must have a recent authenticated session;
-- the client proves possession of the phrase-derived private key by signing
-- the challenge before the NULL recovery key can be set.
CREATE TABLE IF NOT EXISTS recovery_enrollment_challenges (
  enrollment_id_hash TEXT PRIMARY KEY
    CHECK (length(enrollment_id_hash) = 43),
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  challenge_nonce TEXT NOT NULL
    CHECK (length(challenge_nonce) = 43),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  CHECK (expires_at > created_at AND expires_at <= created_at + 300000),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);

CREATE INDEX IF NOT EXISTS recovery_enrollment_challenges_expiry
  ON recovery_enrollment_challenges(expires_at);

CREATE INDEX IF NOT EXISTS recovery_enrollment_challenges_account
  ON recovery_enrollment_challenges(account_uuid, created_at DESC);

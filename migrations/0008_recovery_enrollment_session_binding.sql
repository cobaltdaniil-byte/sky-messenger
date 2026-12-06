-- Bind each legacy recovery enrollment challenge to the exact authenticated
-- session that requested it. A different cookie from the same account cannot
-- complete the challenge.
ALTER TABLE recovery_enrollment_challenges
  ADD COLUMN session_token_hash TEXT
  CHECK (session_token_hash IS NULL OR length(session_token_hash) = 43);

CREATE INDEX IF NOT EXISTS recovery_enrollment_challenges_session
  ON recovery_enrollment_challenges(session_token_hash, expires_at);

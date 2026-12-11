-- PostgreSQL-only schema correction.
-- Regular accounts may be manually verified by the platform administrator.
-- The owner identity remains fixed and always verified.
ALTER TABLE accounts
  DROP CONSTRAINT IF EXISTS accounts_check;

ALTER TABLE accounts
  ADD CONSTRAINT accounts_owner_identity_check CHECK (
    (is_owner = 1 AND role = 'owner' AND public_id = '1' AND is_verified = 1)
    OR
    (is_owner = 0 AND role = 'user' AND length(public_id) = 9 AND is_verified IN (0, 1))
  );

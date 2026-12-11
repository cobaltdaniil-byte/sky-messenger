-- Retire the legacy messenger-side shadow rows for migrated admin principals.
-- Credentials now live in admin_principals/admin_sessions; the old account rows
-- are locked from normal login while all historical ciphertext, contacts,
-- device records and MLS material remain intact.
INSERT INTO account_controls (
  account_uuid, status, reason, expires_at,
  updated_by_account_uuid, updated_by_admin_id, updated_at
)
SELECT
  principal.opaque_user_identifier,
  'banned',
  'administrative_identity_migrated',
  NULL,
  NULL,
  principal.admin_id,
  CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
FROM admin_principals principal
WHERE EXISTS (
  SELECT 1 FROM accounts account
  WHERE account.account_uuid = principal.opaque_user_identifier
)
ON CONFLICT(account_uuid) DO UPDATE SET
  status = 'banned',
  reason = 'administrative_identity_migrated',
  expires_at = NULL,
  updated_by_account_uuid = NULL,
  updated_by_admin_id = excluded.updated_by_admin_id,
  updated_at = excluded.updated_at;

-- Revoke only messenger sessions for the old shadow account. The separate
-- admin_sessions table and its cookie remain valid and independent.
DELETE FROM sessions
WHERE account_uuid IN (
  SELECT opaque_user_identifier
  FROM admin_principals
);

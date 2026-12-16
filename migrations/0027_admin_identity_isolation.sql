-- Finish the transition from account-backed admin shadows to independent control-plane identities.
-- Legacy OPAQUE identifiers remain available for admin login, but their old messenger
-- accounts are permanently excluded from user sessions and their device credentials are revoked.
-- Ciphertext, account records, contacts and conversation membership/history are preserved.

-- Only one active owner can exist, including during simultaneous invitation completion.
CREATE UNIQUE INDEX IF NOT EXISTS admin_principals_single_active_owner
  ON admin_principals(role)
  WHERE role = 'owner' AND disabled_at IS NULL;

-- Stop legacy account-role writes from creating or changing an administrative identity.
DROP TRIGGER IF EXISTS account_admin_roles_sync_admin_insert;
DROP TRIGGER IF EXISTS account_admin_roles_sync_admin_update;
DROP TRIGGER IF EXISTS account_admin_roles_sync_admin_delete;

-- Legacy admin principals that were copied from messenger accounts stay usable only
-- through admin_principals/admin_sessions. Their shadow user accounts are locked.
UPDATE account_controls
SET status = 'banned',
    reason = 'administrative_identity_migrated',
    expires_at = NULL,
    updated_by_account_uuid = NULL,
    updated_by_admin_id = (
      SELECT principal.admin_id
      FROM admin_principals principal
      WHERE principal.opaque_user_identifier = account_controls.account_uuid
      LIMIT 1
    ),
    updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE account_uuid IN (
  SELECT principal.opaque_user_identifier
  FROM admin_principals principal
  INNER JOIN accounts account
    ON account.account_uuid = principal.opaque_user_identifier
);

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
  CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM admin_principals principal
INNER JOIN accounts account
  ON account.account_uuid = principal.opaque_user_identifier
WHERE NOT EXISTS (
  SELECT 1 FROM account_controls control
  WHERE control.account_uuid = principal.opaque_user_identifier
)
ON CONFLICT(account_uuid) DO UPDATE SET
  status = 'banned',
  reason = 'administrative_identity_migrated',
  expires_at = NULL,
  updated_by_account_uuid = NULL,
  updated_by_admin_id = excluded.updated_by_admin_id,
  updated_at = excluded.updated_at;

-- Revoke old messenger sessions and device credentials, but preserve their rows
-- and all history so this migration never cascades into user data.
DELETE FROM sessions
WHERE account_uuid IN (
  SELECT principal.opaque_user_identifier
  FROM admin_principals principal
  INNER JOIN accounts account
    ON account.account_uuid = principal.opaque_user_identifier
);

UPDATE account_devices
SET revoked_at = COALESCE(revoked_at, CAST(strftime('%s', 'now') AS INTEGER) * 1000)
WHERE account_uuid IN (
  SELECT principal.opaque_user_identifier
  FROM admin_principals principal
  INNER JOIN accounts account
    ON account.account_uuid = principal.opaque_user_identifier
)
  AND revoked_at IS NULL;

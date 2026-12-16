-- Store the platform owner as a separately granted administrative role.
-- The owner is still a normal account with a collision-checked nine-digit SKY ID.
-- Rebuild the role table to make the bootstrap grantor nullable and reserve the
-- owner role for the one-time setup route; existing role assignments are copied.
CREATE TABLE account_admin_roles_replacement (
  account_uuid TEXT PRIMARY KEY REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'moderator', 'support')),
  granted_by_account_uuid TEXT REFERENCES accounts(account_uuid),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (
    (role = 'owner' AND granted_by_account_uuid IS NULL)
    OR
    (role <> 'owner' AND granted_by_account_uuid IS NOT NULL
      AND account_uuid <> granted_by_account_uuid)
  )
);

INSERT INTO account_admin_roles_replacement (
  account_uuid, role, granted_by_account_uuid, created_at, updated_at
)
SELECT account_uuid, role, granted_by_account_uuid, created_at, updated_at
FROM account_admin_roles;

DROP TABLE account_admin_roles;
ALTER TABLE account_admin_roles_replacement RENAME TO account_admin_roles;

CREATE INDEX IF NOT EXISTS account_admin_roles_role
  ON account_admin_roles(role, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS account_admin_roles_single_owner
  ON account_admin_roles(role) WHERE role = 'owner';

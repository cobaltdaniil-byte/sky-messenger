-- Group join links are bearer capabilities. Persist only an HMAC digest of the
-- random token; never store the token itself. A link creates a join request,
-- not group membership or MLS membership.
CREATE TABLE IF NOT EXISTS conversation_group_invite_links (
  invite_link_uuid TEXT PRIMARY KEY,
  conversation_uuid TEXT NOT NULL
    REFERENCES conversation_groups(conversation_uuid) ON DELETE CASCADE,
  token_digest TEXT NOT NULL UNIQUE CHECK (length(token_digest) = 43),
  created_by_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid),
  created_by_device_uuid TEXT NOT NULL REFERENCES account_devices(device_uuid),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (
    expires_at > created_at AND expires_at <= created_at + 2592000000
  ),
  revoked_at INTEGER,
  uses_count INTEGER NOT NULL DEFAULT 0 CHECK (uses_count BETWEEN 0 AND max_uses),
  max_uses INTEGER NOT NULL DEFAULT 100 CHECK (max_uses BETWEEN 1 AND 100)
);

CREATE INDEX IF NOT EXISTS conversation_group_invite_links_active
  ON conversation_group_invite_links(conversation_uuid, expires_at DESC)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS conversation_group_join_requests (
  request_uuid TEXT PRIMARY KEY,
  conversation_uuid TEXT NOT NULL
    REFERENCES conversation_groups(conversation_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  invite_link_uuid TEXT NOT NULL
    REFERENCES conversation_group_invite_links(invite_link_uuid),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'declined')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS conversation_group_join_requests_one_pending
  ON conversation_group_join_requests(conversation_uuid, account_uuid)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS conversation_group_join_requests_group_status
  ON conversation_group_join_requests(conversation_uuid, status, created_at);

-- A link can only be issued by the exact original creator device while that
-- device remains active and joined to the MLS group.
CREATE TRIGGER IF NOT EXISTS conversation_group_invite_links_require_creator_device
BEFORE INSERT ON conversation_group_invite_links
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations c
  INNER JOIN conversation_groups group_info
    ON group_info.conversation_uuid = c.conversation_uuid
  INNER JOIN conversation_group_devices joined
    ON joined.conversation_uuid = c.conversation_uuid
   AND joined.account_uuid = c.created_by
   AND joined.device_uuid = group_info.created_by_device_uuid
  INNER JOIN account_devices device
    ON device.device_uuid = NEW.created_by_device_uuid
   AND device.account_uuid = c.created_by
   AND device.revoked_at IS NULL
  WHERE c.conversation_uuid = NEW.conversation_uuid
    AND c.kind = 'group'
    AND c.created_by = NEW.created_by_account_uuid
    AND group_info.created_by_device_uuid = NEW.created_by_device_uuid
)
BEGIN
  SELECT RAISE(ABORT, 'group_invite_link_requires_original_creator_device');
END;

-- The applicant must remain outside the group until its owner approves the
-- request and the normal addressed MLS Welcome is accepted.
CREATE TRIGGER IF NOT EXISTS conversation_group_join_requests_require_external_account
BEFORE INSERT ON conversation_group_join_requests
WHEN EXISTS (
  SELECT 1 FROM conversation_members member
  WHERE member.conversation_uuid = NEW.conversation_uuid
    AND member.account_uuid = NEW.account_uuid
)
OR NOT EXISTS (
  SELECT 1
  FROM conversation_group_invite_links link
  WHERE link.invite_link_uuid = NEW.invite_link_uuid
    AND link.conversation_uuid = NEW.conversation_uuid
)
BEGIN
  SELECT RAISE(ABORT, 'group_join_request_requires_non_member_and_link');
END;

-- Bearer tokens and link ownership/limits cannot be rewritten after issuance.
-- Usage can only advance one at a time; revocation is irreversible.
CREATE TRIGGER IF NOT EXISTS conversation_group_invite_links_immutable
BEFORE UPDATE ON conversation_group_invite_links
WHEN NEW.invite_link_uuid <> OLD.invite_link_uuid
  OR NEW.conversation_uuid <> OLD.conversation_uuid
  OR NEW.token_digest <> OLD.token_digest
  OR NEW.created_by_account_uuid <> OLD.created_by_account_uuid
  OR NEW.created_by_device_uuid <> OLD.created_by_device_uuid
  OR NEW.created_at <> OLD.created_at
  OR NEW.expires_at <> OLD.expires_at
  OR NEW.max_uses <> OLD.max_uses
  OR NEW.uses_count < OLD.uses_count
  OR NEW.uses_count > OLD.uses_count + 1
  OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NULL)
  OR (NEW.revoked_at IS NOT NULL AND NEW.revoked_at < OLD.created_at)
BEGIN
  SELECT RAISE(ABORT, 'group_invite_link_lifecycle_is_immutable');
END;

-- Join request identity and origin are immutable. A request can be decided
-- exactly once; it cannot be re-opened after approval or decline.
CREATE TRIGGER IF NOT EXISTS conversation_group_join_requests_immutable
BEFORE UPDATE ON conversation_group_join_requests
WHEN NEW.request_uuid <> OLD.request_uuid
  OR NEW.conversation_uuid <> OLD.conversation_uuid
  OR NEW.account_uuid <> OLD.account_uuid
  OR NEW.invite_link_uuid <> OLD.invite_link_uuid
  OR NEW.created_at <> OLD.created_at
  OR NEW.updated_at < OLD.updated_at
  OR OLD.status <> 'pending'
  OR NEW.status NOT IN ('approved', 'declined')
BEGIN
  SELECT RAISE(ABORT, 'group_join_request_decision_is_immutable');
END;


-- Private messaging storage. Message bodies are opaque client-encrypted envelopes;
-- this schema deliberately has no plaintext body or attachment columns.
CREATE TABLE IF NOT EXISTS contact_requests (
  requester_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  recipient_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'blocked')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (requester_uuid, recipient_uuid),
  CHECK (requester_uuid <> recipient_uuid)
);

CREATE INDEX IF NOT EXISTS contact_requests_recipient_status
  ON contact_requests(recipient_uuid, status, created_at);

CREATE TABLE IF NOT EXISTS conversations (
  conversation_uuid TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('direct', 'group')),
  direct_key TEXT UNIQUE,
  created_by TEXT NOT NULL REFERENCES accounts(account_uuid),
  created_at INTEGER NOT NULL,
  CHECK (
    (kind = 'direct' AND direct_key IS NOT NULL)
    OR (kind = 'group' AND direct_key IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_uuid TEXT NOT NULL REFERENCES conversations(conversation_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  last_read_at INTEGER,
  PRIMARY KEY (conversation_uuid, account_uuid)
);

CREATE INDEX IF NOT EXISTS conversation_members_account
  ON conversation_members(account_uuid, joined_at DESC);

CREATE TABLE IF NOT EXISTS encrypted_messages (
  message_uuid TEXT PRIMARY KEY,
  conversation_uuid TEXT NOT NULL REFERENCES conversations(conversation_uuid) ON DELETE CASCADE,
  sender_uuid TEXT NOT NULL REFERENCES accounts(account_uuid),
  client_message_id TEXT NOT NULL,
  envelope_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER,
  UNIQUE(sender_uuid, client_message_id)
);

CREATE INDEX IF NOT EXISTS encrypted_messages_conversation_time
  ON encrypted_messages(conversation_uuid, created_at DESC, message_uuid DESC);

CREATE TABLE IF NOT EXISTS message_receipts (
  message_uuid TEXT NOT NULL REFERENCES encrypted_messages(message_uuid) ON DELETE CASCADE,
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  delivered_at INTEGER,
  read_at INTEGER,
  PRIMARY KEY (message_uuid, account_uuid)
);

CREATE INDEX IF NOT EXISTS message_receipts_account
  ON message_receipts(account_uuid, delivered_at, read_at);

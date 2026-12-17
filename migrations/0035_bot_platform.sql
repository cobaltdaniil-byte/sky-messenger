-- Independent admin identities may create bots without having messenger-account
-- rows. Keep historical creator account references when present, but make the
-- legacy FK nullable and use created_by_admin_id as the authoritative creator.
-- This rebuild happens before bot_chats is created below, so no child table is
-- dropped or cascaded while preserving every existing bot row.
CREATE TABLE managed_bots_rebuild (
  bot_uuid TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 64),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  status TEXT NOT NULL DEFAULT 'disabled'
    CHECK (status IN ('active', 'disabled', 'blocked')),
  token_digest TEXT NOT NULL UNIQUE,
  webhook_url TEXT,
  commands_json TEXT NOT NULL DEFAULT '[]',
  permissions_json TEXT NOT NULL DEFAULT '[]',
  rate_limit_per_minute INTEGER NOT NULL DEFAULT 30
    CHECK (rate_limit_per_minute BETWEEN 1 AND 600),
  created_by_account_uuid TEXT REFERENCES accounts(account_uuid),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  created_by_admin_id TEXT REFERENCES admin_principals(admin_id),
  CHECK (webhook_url IS NULL OR length(webhook_url) <= 2048)
);

INSERT INTO managed_bots_rebuild (
  bot_uuid, bot_id, display_name, description, status, token_digest,
  webhook_url, commands_json, permissions_json, rate_limit_per_minute,
  created_by_account_uuid, created_at, updated_at, created_by_admin_id
)
SELECT
  bot_uuid, bot_id, display_name, description, status, token_digest,
  webhook_url, commands_json, permissions_json, rate_limit_per_minute,
  created_by_account_uuid, created_at, updated_at, created_by_admin_id
FROM managed_bots;

DROP TABLE managed_bots;
ALTER TABLE managed_bots_rebuild RENAME TO managed_bots;

CREATE INDEX IF NOT EXISTS managed_bots_status_created
  ON managed_bots(status, created_at DESC);

-- First-party bot platform. Bot conversations are a separate, explicit trust boundary:
-- only messages sent inside a bot chat are stored as plaintext for the bot operator.
-- Ordinary user conversations and MLS/E2EE tables are not modified.
CREATE TABLE IF NOT EXISTS bot_chats (
  chat_uuid TEXT PRIMARY KEY,
  bot_uuid TEXT NOT NULL REFERENCES managed_bots(bot_uuid) ON DELETE CASCADE,
  user_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  bot_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_message_at INTEGER NOT NULL,
  UNIQUE (bot_uuid, user_account_uuid),
  UNIQUE (bot_uuid, bot_user_id)
);

CREATE INDEX IF NOT EXISTS bot_chats_user_recent
  ON bot_chats(user_account_uuid, last_message_at DESC);

CREATE INDEX IF NOT EXISTS bot_chats_bot_recent
  ON bot_chats(bot_uuid, last_message_at DESC);

CREATE TABLE IF NOT EXISTS bot_messages (
  message_uuid TEXT PRIMARY KEY,
  chat_uuid TEXT NOT NULL REFERENCES bot_chats(chat_uuid) ON DELETE CASCADE,
  sender_kind TEXT NOT NULL CHECK (sender_kind IN ('user', 'bot')),
  client_message_id TEXT NOT NULL,
  text TEXT NOT NULL CHECK (length(trim(text)) BETWEEN 1 AND 4000),
  created_at INTEGER NOT NULL,
  bot_acknowledged_at INTEGER,
  UNIQUE (chat_uuid, sender_kind, client_message_id)
);

CREATE INDEX IF NOT EXISTS bot_messages_chat_time
  ON bot_messages(chat_uuid, created_at, message_uuid);

CREATE INDEX IF NOT EXISTS bot_messages_pending_updates
  ON bot_messages(chat_uuid, bot_acknowledged_at, created_at)
  WHERE sender_kind = 'user' AND bot_acknowledged_at IS NULL;

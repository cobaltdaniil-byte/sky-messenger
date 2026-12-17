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

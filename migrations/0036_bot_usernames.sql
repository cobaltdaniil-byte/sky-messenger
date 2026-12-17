-- Give every managed bot a Telegram-style, unique public username.
-- Existing bots receive deterministic handles; new bots choose an available one.
ALTER TABLE managed_bots ADD COLUMN bot_username TEXT;

UPDATE managed_bots
SET bot_username = 'sky_' || lower(substr(bot_id, 8)) || '_bot'
WHERE bot_username IS NULL OR bot_username = '';

CREATE UNIQUE INDEX IF NOT EXISTS managed_bots_username_unique
  ON managed_bots(bot_username);

CREATE INDEX IF NOT EXISTS managed_bots_creator_recent
  ON managed_bots(created_by_account_uuid, created_at DESC);

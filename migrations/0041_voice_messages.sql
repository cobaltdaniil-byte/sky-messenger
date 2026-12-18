-- Optional encrypted voice attachment metadata lives beside the encrypted
-- message envelope. Old text-only rows remain unchanged with NULL media fields.
ALTER TABLE encrypted_messages ADD COLUMN media_id TEXT;
ALTER TABLE encrypted_messages ADD COLUMN media_content_type TEXT;
ALTER TABLE encrypted_messages ADD COLUMN media_duration_ms INTEGER;
ALTER TABLE encrypted_messages ADD COLUMN media_size_bytes INTEGER;
ALTER TABLE encrypted_messages ADD COLUMN media_envelope_json TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS encrypted_messages_media_id_unique
  ON encrypted_messages(media_id)
  WHERE media_id IS NOT NULL;

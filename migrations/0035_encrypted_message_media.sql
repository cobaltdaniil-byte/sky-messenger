-- Voice attachments are stored as authenticated server-encrypted envelopes.
-- Plain media bytes are decrypted only in memory for an authorised conversation download.
CREATE TABLE IF NOT EXISTS encrypted_message_media (
  message_uuid TEXT PRIMARY KEY NOT NULL
    REFERENCES encrypted_messages(message_uuid) ON DELETE CASCADE,
  media_id TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL
    CHECK (content_type IN ('audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg')),
  duration_ms INTEGER NOT NULL
    CHECK (duration_ms BETWEEN 1000 AND 120000),
  size_bytes INTEGER NOT NULL
    CHECK (size_bytes BETWEEN 1 AND 6291456),
  envelope_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS encrypted_message_media_media_id
  ON encrypted_message_media(media_id);

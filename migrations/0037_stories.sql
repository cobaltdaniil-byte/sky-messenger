-- Stories use the server-managed cloud encryption boundary. The database
-- stores encrypted payload envelopes; only the VDS runtime holds the private key.
-- Content is explicitly separate from ordinary messages and bot conversations.
CREATE TABLE IF NOT EXISTS stories (
  story_uuid TEXT PRIMARY KEY,
  author_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  story_kind TEXT NOT NULL CHECK (story_kind IN ('photo', 'video', 'text')),
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'text/plain')),
  content_envelope_json TEXT NOT NULL,
  thumbnail_envelope_json TEXT,
  caption_envelope_json TEXT,
  audience_mode TEXT NOT NULL DEFAULT 'contacts'
    CHECK (audience_mode IN ('contacts', 'selected')),
  byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 6291456),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  CHECK (
    (story_kind = 'photo' AND content_type IN ('image/jpeg', 'image/png', 'image/webp')) OR
    (story_kind = 'video' AND content_type IN ('video/mp4', 'video/webm')) OR
    (story_kind = 'text' AND content_type = 'text/plain')
  )
);

CREATE INDEX IF NOT EXISTS stories_author_recent
  ON stories(author_account_uuid, created_at DESC);

CREATE INDEX IF NOT EXISTS stories_expiry
  ON stories(expires_at);

CREATE TABLE IF NOT EXISTS story_audience (
  story_uuid TEXT NOT NULL REFERENCES stories(story_uuid) ON DELETE CASCADE,
  viewer_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (story_uuid, viewer_account_uuid)
);

CREATE INDEX IF NOT EXISTS story_audience_viewer
  ON story_audience(viewer_account_uuid, story_uuid);

CREATE TABLE IF NOT EXISTS story_exclusions (
  author_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  excluded_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (author_account_uuid, excluded_account_uuid),
  CHECK (author_account_uuid <> excluded_account_uuid)
);

CREATE TABLE IF NOT EXISTS story_views (
  story_uuid TEXT NOT NULL REFERENCES stories(story_uuid) ON DELETE CASCADE,
  viewer_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  viewed_at INTEGER NOT NULL,
  PRIMARY KEY (story_uuid, viewer_account_uuid)
);

CREATE INDEX IF NOT EXISTS story_views_author_time
  ON story_views(story_uuid, viewed_at DESC);

CREATE TABLE IF NOT EXISTS story_reactions (
  story_uuid TEXT NOT NULL REFERENCES stories(story_uuid) ON DELETE CASCADE,
  viewer_account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  reaction TEXT NOT NULL CHECK (reaction IN ('❤️', '👍', '😂', '🔥', '👏', '😮', '😢')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (story_uuid, viewer_account_uuid)
);

CREATE INDEX IF NOT EXISTS story_reactions_story
  ON story_reactions(story_uuid, updated_at DESC);

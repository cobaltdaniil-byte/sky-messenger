-- Bot visibility is independent from whether SKY curators list a bot in the directory.
-- All existing bots intentionally remain hidden until their owner opts into public access
-- and an administrator publishes them.
ALTER TABLE managed_bots
  ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'
  CHECK (visibility IN ('private', 'public'));

ALTER TABLE managed_bots
  ADD COLUMN catalog_published INTEGER NOT NULL DEFAULT 0
  CHECK (catalog_published IN (0, 1));

CREATE INDEX IF NOT EXISTS managed_bots_public_catalog
  ON managed_bots(status, visibility, catalog_published, display_name);

-- Store a short, user-visible group description alongside the group name.
-- Descriptions are metadata only; message content and MLS keys remain client-side.
ALTER TABLE conversation_groups
  ADD COLUMN description TEXT NOT NULL DEFAULT ''
  CHECK (length(trim(description)) <= 280);

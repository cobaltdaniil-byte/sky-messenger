-- Preserve the immutable public identity used in each story's encrypted AAD.
-- Administrative SKY ID changes must not make previously published stories unreadable.
ALTER TABLE stories
  ADD COLUMN author_public_id_at_creation TEXT NOT NULL DEFAULT '';

UPDATE stories
SET author_public_id_at_creation = (
  SELECT account.public_id
  FROM accounts account
  WHERE account.account_uuid = stories.author_account_uuid
)
WHERE author_public_id_at_creation = '';

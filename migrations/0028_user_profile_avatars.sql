CREATE TABLE IF NOT EXISTS account_profile_avatars (
  account_uuid TEXT PRIMARY KEY REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  image_data BLOB NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 4 AND 262144),
  updated_at INTEGER NOT NULL
);
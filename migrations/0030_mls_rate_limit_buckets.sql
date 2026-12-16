-- Split background MLS polling, delivery acknowledgements and read/receipt
-- metadata into independent buckets. Rebuild is compatible with D1 SQLite
-- and PostgreSQL migration conversion; existing counters are preserved.
CREATE TABLE mls_rate_limits_new (
  account_uuid TEXT NOT NULL REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN (
    'key-package-publish',
    'key-package-claim',
    'delivery-send',
    'delivery-poll',
    'delivery-ack',
    'conversation-read',
    'message-receipts',
    'unread-counts'
  )),
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL CHECK (hits > 0),
  PRIMARY KEY (account_uuid, action, window_start)
);

INSERT INTO mls_rate_limits_new (account_uuid, action, window_start, hits)
SELECT account_uuid, action, window_start, hits
FROM mls_rate_limits;

DROP TABLE mls_rate_limits;

ALTER TABLE mls_rate_limits_new RENAME TO mls_rate_limits;

CREATE INDEX mls_rate_limits_window
  ON mls_rate_limits(window_start);

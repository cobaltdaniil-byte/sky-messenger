-- Durable hourly application traffic counters for VDS admin analytics.
CREATE TABLE IF NOT EXISTS runtime_usage_hourly (
  hour_start INTEGER PRIMARY KEY CHECK (hour_start > 0),
  requests INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
  http_request_bytes INTEGER NOT NULL DEFAULT 0 CHECK (http_request_bytes >= 0),
  http_response_bytes INTEGER NOT NULL DEFAULT 0 CHECK (http_response_bytes >= 0),
  websocket_in_bytes INTEGER NOT NULL DEFAULT 0 CHECK (websocket_in_bytes >= 0),
  websocket_out_bytes INTEGER NOT NULL DEFAULT 0 CHECK (websocket_out_bytes >= 0),
  client_errors INTEGER NOT NULL DEFAULT 0 CHECK (client_errors >= 0),
  server_errors INTEGER NOT NULL DEFAULT 0 CHECK (server_errors >= 0),
  duration_ms_total INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms_total >= 0),
  duration_ms_max INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms_max >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at > 0)
);
CREATE INDEX IF NOT EXISTS runtime_usage_hourly_updated ON runtime_usage_hourly(updated_at);

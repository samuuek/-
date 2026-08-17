CREATE TABLE trending_discovery_snapshots (
  id TEXT PRIMARY KEY,
  request_key TEXT NOT NULL,
  request_json TEXT NOT NULL CHECK(json_valid(request_json)),
  snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
  status TEXT NOT NULL CHECK(status IN ('completed', 'paused', 'cancelled')),
  captured_at TEXT NOT NULL
);

CREATE INDEX idx_trending_discovery_snapshots_request_captured
  ON trending_discovery_snapshots(request_key, captured_at DESC);

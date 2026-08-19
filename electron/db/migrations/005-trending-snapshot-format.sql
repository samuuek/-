ALTER TABLE trending_discovery_snapshots
  ADD COLUMN format_version INTEGER NOT NULL DEFAULT 1 CHECK(format_version IN (1, 2));

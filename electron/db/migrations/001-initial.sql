CREATE TABLE IF NOT EXISTS platform_accounts (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL UNIQUE,
  login_status TEXT NOT NULL,
  session_identifier TEXT,
  last_verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS search_jobs (
  id TEXT PRIMARY KEY,
  query TEXT NOT NULL,
  hashtags_json TEXT NOT NULL,
  filters_json TEXT NOT NULL,
  platforms_json TEXT NOT NULL,
  status TEXT NOT NULL,
  scanned_count INTEGER NOT NULL DEFAULT 0,
  matched_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS authors (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_author_id TEXT,
  name TEXT NOT NULL,
  author_url TEXT NOT NULL,
  followers INTEGER,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_authors_platform_author_id
  ON authors(platform, platform_author_id)
  WHERE platform_author_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_authors_platform_author_url
  ON authors(platform, author_url);

CREATE TABLE IF NOT EXISTS videos (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_video_id TEXT,
  canonical_url TEXT NOT NULL,
  author_id INTEGER NOT NULL REFERENCES authors(id),
  title TEXT NOT NULL,
  body TEXT,
  content_type TEXT,
  hashtags_json TEXT NOT NULL,
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_videos_platform_video_id
  ON videos(platform, platform_video_id)
  WHERE platform_video_id IS NOT NULL;

DROP INDEX IF EXISTS idx_videos_platform_canonical_url;

CREATE UNIQUE INDEX IF NOT EXISTS idx_videos_platform_canonical_url
  ON videos(platform, canonical_url)
  WHERE platform_video_id IS NULL;

CREATE TABLE IF NOT EXISTS video_metrics (
  id INTEGER PRIMARY KEY,
  video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  likes INTEGER,
  comments INTEGER,
  collections INTEGER,
  shares INTEGER,
  followers INTEGER,
  like_follower_ratio REAL,
  captured_at TEXT NOT NULL,
  UNIQUE(video_id, captured_at)
);

CREATE INDEX IF NOT EXISTS idx_video_metrics_video_captured_at
  ON video_metrics(video_id, captured_at DESC);

CREATE TABLE IF NOT EXISTS search_job_results (
  job_id TEXT NOT NULL REFERENCES search_jobs(id) ON DELETE CASCADE,
  video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  matched INTEGER NOT NULL CHECK(matched IN (0, 1)),
  position INTEGER NOT NULL,
  PRIMARY KEY(job_id, video_id)
);

CREATE INDEX IF NOT EXISTS idx_search_job_results_job_match_position
  ON search_job_results(job_id, matched, position);

CREATE TABLE IF NOT EXISTS analyses (
  id TEXT PRIMARY KEY,
  video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  recognized_text TEXT,
  structured_breakdown_json TEXT,
  local_model TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trending_snapshots (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  scope TEXT NOT NULL,
  window_start TEXT,
  window_end TEXT,
  topic TEXT,
  platform_video_id TEXT,
  raw_metrics_json TEXT NOT NULL,
  normalized_score REAL,
  rank INTEGER,
  completeness TEXT,
  captured_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exports (
  id TEXT PRIMARY KEY,
  scope_json TEXT NOT NULL,
  file_path TEXT NOT NULL,
  record_count INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

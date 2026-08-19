ALTER TABLE search_jobs ADD COLUMN terminal_reason TEXT;

ALTER TABLE search_job_results ADD COLUMN snapshot_followers INTEGER;
ALTER TABLE search_job_results ADD COLUMN snapshot_likes INTEGER;
ALTER TABLE search_job_results ADD COLUMN snapshot_comments INTEGER;
ALTER TABLE search_job_results ADD COLUMN snapshot_collections INTEGER;
ALTER TABLE search_job_results ADD COLUMN snapshot_shares INTEGER;
ALTER TABLE search_job_results ADD COLUMN snapshot_captured_at TEXT;
ALTER TABLE search_job_results ADD COLUMN match_type TEXT NOT NULL DEFAULT 'related'
  CHECK(match_type IN ('direct-topic', 'hashtag', 'related'));
ALTER TABLE search_job_results ADD COLUMN matched_terms_json TEXT NOT NULL DEFAULT '[]';

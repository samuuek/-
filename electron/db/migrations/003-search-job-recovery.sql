CREATE TABLE search_job_recovery (
  job_id TEXT PRIMARY KEY REFERENCES search_jobs(id) ON DELETE CASCADE,
  current_platform TEXT NOT NULL CHECK(current_platform IN ('douyin', 'xiaohongshu')),
  resume_cursor_json TEXT NOT NULL CHECK(json_valid(resume_cursor_json)),
  completed_platforms_json TEXT NOT NULL CHECK(json_valid(completed_platforms_json)),
  platform_states_json TEXT NOT NULL CHECK(json_valid(platform_states_json)),
  stop_reason TEXT NOT NULL CHECK(stop_reason IN (
    'login-expired', 'verification-required', 'unsupported-page', 'platform-error'
  )),
  sanitized_page_url TEXT,
  selector_diagnostic TEXT NOT NULL,
  resumable INTEGER NOT NULL CHECK(resumable IN (0, 1)),
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_search_job_recovery_resumable_updated
  ON search_job_recovery(resumable, updated_at DESC);

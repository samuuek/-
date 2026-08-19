ALTER TABLE analyses ADD COLUMN video_key TEXT;
ALTER TABLE analyses ADD COLUMN schema_version INTEGER;
ALTER TABLE analyses ADD COLUMN completeness TEXT;
ALTER TABLE analyses ADD COLUMN source_mode TEXT;
ALTER TABLE analyses ADD COLUMN validated_json TEXT;
ALTER TABLE analyses ADD COLUMN model_identifier TEXT;
ALTER TABLE analyses ADD COLUMN updated_at TEXT;

CREATE INDEX IF NOT EXISTS idx_analyses_video_created_at
  ON analyses(video_id, created_at DESC, id DESC);

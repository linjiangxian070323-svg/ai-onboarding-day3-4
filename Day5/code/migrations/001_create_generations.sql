CREATE TABLE IF NOT EXISTS generations (
  id TEXT PRIMARY KEY,
  output_file_name TEXT NOT NULL UNIQUE,
  model TEXT NOT NULL,
  video_url TEXT NOT NULL,
  audio_url TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'REJECTED')),
  progress REAL,
  output_url TEXT NOT NULL DEFAULT '',
  output_duration REAL,
  error TEXT NOT NULL DEFAULT '',
  error_code TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_generations_created_at
ON generations(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_generations_active_status
ON generations(status, updated_at DESC)
WHERE status IN ('PENDING', 'PROCESSING');

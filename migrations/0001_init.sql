CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_hash TEXT NOT NULL,
  target_hash TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reports_target ON reports(target_hash, created_at);

CREATE TABLE IF NOT EXISTS bans (
  ip_hash TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  strike_count INTEGER NOT NULL DEFAULT 1
);

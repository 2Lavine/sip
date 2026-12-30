CREATE TABLE IF NOT EXISTS plugin_metrics (
  plugin_id TEXT PRIMARY KEY,
  views INTEGER NOT NULL DEFAULT 0,
  installs INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_metric_dedupe (
  dedupe_key TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plugin_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  contact TEXT,
  created_at INTEGER NOT NULL
);

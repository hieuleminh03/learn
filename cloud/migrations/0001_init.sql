-- D1 schema for learn-user (matches local data/user.db Migration v3 + cloud device role)

CREATE TABLE IF NOT EXISTS progress (
  doc_key TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'none' CHECK (status IN ('none', 'reading', 'done')),
  scroll REAL NOT NULL DEFAULT 0,
  heading TEXT,
  page INTEGER,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS progress_updated ON progress (updated_at);

CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_key TEXT NOT NULL,
  page INTEGER,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  rev REAL
);
CREATE INDEX IF NOT EXISTS notes_doc ON notes (doc_key);
CREATE INDEX IF NOT EXISTS notes_updated ON notes (updated_at);

CREATE TABLE IF NOT EXISTS bookmarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_key TEXT NOT NULL,
  page INTEGER,
  heading TEXT,
  label TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS bookmarks_doc ON bookmarks (doc_key);
CREATE INDEX IF NOT EXISTS bookmarks_updated ON bookmarks (updated_at);

CREATE TABLE IF NOT EXISTS practice (
  problem_id TEXT PRIMARY KEY,
  answer TEXT NOT NULL DEFAULT '',
  revealed INTEGER NOT NULL DEFAULT 0,
  grades TEXT NOT NULL DEFAULT '[]',
  next_review_at TEXT,
  updated_at TEXT NOT NULL,
  rev REAL
);
CREATE INDEX IF NOT EXISTS practice_updated ON practice (updated_at);

CREATE TABLE IF NOT EXISTS activity (
  date TEXT PRIMARY KEY,
  seconds INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS activity_updated ON activity (updated_at);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS settings_updated ON settings (updated_at);

CREATE TABLE IF NOT EXISTS queue (
  doc_key TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS queue_pos ON queue (position);
CREATE INDEX IF NOT EXISTS queue_updated ON queue (updated_at);

CREATE TABLE IF NOT EXISTS highlights (
  id TEXT PRIMARY KEY,
  doc_key TEXT NOT NULL,
  page INTEGER,
  quote TEXT NOT NULL,
  prefix TEXT,
  suffix TEXT,
  note TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'accent',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS highlights_doc ON highlights (doc_key);
CREATE INDEX IF NOT EXISTS highlights_updated ON highlights (updated_at);

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  doc_key TEXT,
  front TEXT NOT NULL,
  back TEXT NOT NULL,
  ease REAL NOT NULL DEFAULT 2.5,
  interval_days REAL NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  due_at TEXT NOT NULL,
  last_reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cards_due ON cards (due_at);
CREATE INDEX IF NOT EXISTS cards_doc ON cards (doc_key);
CREATE INDEX IF NOT EXISTS cards_updated ON cards (updated_at);

CREATE TABLE IF NOT EXISTS sync_devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'device',
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS sync_devices_token ON sync_devices (token_hash);

CREATE TABLE IF NOT EXISTS sync_pair_tokens (
  token_hash TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS sync_pair_code ON sync_pair_tokens (code);

CREATE TABLE IF NOT EXISTS sync_tombstones (
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  PRIMARY KEY (entity, entity_id)
);
CREATE INDEX IF NOT EXISTS sync_tombstones_deleted ON sync_tombstones (deleted_at);

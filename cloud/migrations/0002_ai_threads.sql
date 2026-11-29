-- D1 migration 0002: persistent AI Study Buddy threads & messages (synced across devices & MPA navs)

CREATE TABLE IF NOT EXISTS ai_threads (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  scope_type TEXT NOT NULL DEFAULT 'library',
  scope_key TEXT,
  model TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_threads_updated ON ai_threads (pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS ai_threads_scope ON ai_threads (scope_key, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  model TEXT,
  mode TEXT,
  tool_trace TEXT,
  citations TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (thread_id) REFERENCES ai_threads(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ai_messages_thread ON ai_messages (thread_id, created_at ASC);

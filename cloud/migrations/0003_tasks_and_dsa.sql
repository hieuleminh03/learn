-- Wave 2: AI Task Workspace Files, DSA Arena Progress/Submissions, and Strict Blind Rubric Grades.
-- Strictly additive; never drops or alters existing user tables.

CREATE TABLE IF NOT EXISTS ai_task_files (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  path TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'text',
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'agent',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_task_files_thread_path ON ai_task_files (thread_id, path);
CREATE INDEX IF NOT EXISTS ai_task_files_thread ON ai_task_files (thread_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS dsa_progress (
  problem_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  best_lang TEXT,
  best_runtime_ms INTEGER,
  best_memory_kb INTEGER,
  solved_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dsa_submissions (
  id TEXT PRIMARY KEY,
  problem_id TEXT NOT NULL,
  language TEXT NOT NULL,
  code TEXT NOT NULL,
  verdict TEXT NOT NULL,
  passed_count INTEGER NOT NULL,
  total_count INTEGER NOT NULL,
  runtime_ms INTEGER,
  memory_kb INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dsa_submissions_problem ON dsa_submissions (problem_id, created_at DESC);
CREATE INDEX IF NOT EXISTS dsa_submissions_problem_lang ON dsa_submissions (problem_id, language, created_at DESC);

CREATE TABLE IF NOT EXISTS problem_grades (
  id TEXT PRIMARY KEY,
  problem_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  score INTEGER NOT NULL,
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS problem_grades_problem ON problem_grades (problem_id, kind, created_at DESC);

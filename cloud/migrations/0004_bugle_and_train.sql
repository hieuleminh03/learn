-- Migration 0004: The Daily Bugle (10-day rolling editions) & Train RPG persistence
-- Additive only — preserves all existing user tables untouched.

CREATE TABLE IF NOT EXISTS bugle_editions (
  edition_date TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'ready',
  edition_json TEXT NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 0,
  sources_meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS bugle_editions_date ON bugle_editions (edition_date DESC);

CREATE TABLE IF NOT EXISTS train_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  hero_class TEXT NOT NULL DEFAULT 'systems-architect',
  level INTEGER NOT NULL DEFAULT 1,
  xp INTEGER NOT NULL DEFAULT 0,
  gold INTEGER NOT NULL DEFAULT 50,
  relics_json TEXT NOT NULL DEFAULT '[]',
  stats_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS train_stage_progress (
  stage_key TEXT PRIMARY KEY,
  realm_id TEXT NOT NULL,
  stage_id TEXT NOT NULL,
  stars INTEGER NOT NULL DEFAULT 0,
  best_score INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  cleared_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS train_stage_realm ON train_stage_progress (realm_id, stage_id);

CREATE TABLE IF NOT EXISTS train_arcade_scores (
  game_id TEXT PRIMARY KEY,
  high_score INTEGER NOT NULL DEFAULT 0,
  plays INTEGER NOT NULL DEFAULT 0,
  total_gold INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

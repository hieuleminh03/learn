import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from './paths';

/** Bump when the derived schema changes; derived tables are then dropped and rebuilt. */
const INDEX_SCHEMA = 2;

let db: DatabaseSync | null = null;

/**
 * `data/index.db`: derived data only, safe to delete.
 * - `docs`, `doc_sources`: the doc registry (rebuilt per source when its lock changes);
 * - `chunks` (FTS5) and `files`: the search index written by `npm run index`. Each file's chunks have
 *   contiguous rowids [first_row, last_row], so re-indexing a file deletes by rowid range;
 * - `meta`: `files_version` changes whenever the indexer commits, so the app can refresh PDF page counts.
 */
export function indexDb(): DatabaseSync {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(path.join(DATA_DIR, 'index.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (version !== INDEX_SCHEMA) {
    db.exec(`
      DROP TABLE IF EXISTS docs;
      DROP TABLE IF EXISTS doc_sources;
      DROP TABLE IF EXISTS chunks;
      DROP TABLE IF EXISTS files;
      DROP TABLE IF EXISTS meta;
      CREATE TABLE docs (
        source_id TEXT NOT NULL,
        path TEXT NOT NULL,
        title TEXT NOT NULL,
        format TEXT NOT NULL,
        ord INTEGER NOT NULL,
        parent TEXT,
        words INTEGER NOT NULL,
        pages INTEGER,
        PRIMARY KEY (source_id, path)
      );
      CREATE INDEX docs_order ON docs (source_id, ord);
      CREATE TABLE doc_sources (
        source_id TEXT PRIMARY KEY,
        stamp TEXT NOT NULL,
        toc TEXT NOT NULL,
        built_at TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE chunks USING fts5(
        source_id UNINDEXED, path UNINDEXED, page UNINDEXED, title, heading, body,
        kind UNINDEXED, anchor UNINDEXED,
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TABLE files (
        source_id TEXT NOT NULL,
        file TEXT NOT NULL,
        size INTEGER NOT NULL,
        mtime REAL NOT NULL,
        stamp TEXT NOT NULL,
        pages INTEGER,
        first_row INTEGER,
        last_row INTEGER,
        indexed_at TEXT NOT NULL,
        PRIMARY KEY (source_id, file)
      );
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      PRAGMA user_version = ${INDEX_SCHEMA};
    `);
  }
  return db;
}

let versionCache = { at: 0, value: '' };

/** `meta.files_version`, re-read at most once a second. */
export function filesVersion(): string {
  const now = Date.now();
  if (now - versionCache.at < 1000) return versionCache.value;
  const row = indexDb().prepare("SELECT value FROM meta WHERE key = 'files_version'").get() as { value: string } | undefined;
  versionCache = { at: now, value: row?.value ?? '' };
  return versionCache.value;
}

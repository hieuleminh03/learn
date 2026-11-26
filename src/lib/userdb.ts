import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from './paths';
import type {
  Activity,
  Bookmark,
  GoalSetting,
  GoalsSummary,
  Highlight,
  HighlightColor,
  Note,
  Position,
  Progress,
  ProgressStatus,
  QueueItem,
  SyncEntity,
  SyncTombstone,
} from './types';

/**
 * `data/user.db`: personal state. Migrations are additive only (new tables, columns, indexes);
 * PRAGMA user_version counts the ones applied. Never drop or rewrite user data here.
 */
const MIGRATIONS: string[] = [
  `CREATE TABLE progress (
     doc_key TEXT PRIMARY KEY,
     status TEXT NOT NULL DEFAULT 'none' CHECK (status IN ('none', 'reading', 'done')),
     scroll REAL NOT NULL DEFAULT 0,
     heading TEXT,
     page INTEGER,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX progress_updated ON progress (updated_at);
   CREATE TABLE notes (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     doc_key TEXT NOT NULL,
     page INTEGER,
     body TEXT NOT NULL DEFAULT '',
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX notes_doc ON notes (doc_key);
   CREATE TABLE bookmarks (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     doc_key TEXT NOT NULL,
     page INTEGER,
     heading TEXT,
     label TEXT,
     created_at TEXT NOT NULL
   );
   CREATE INDEX bookmarks_doc ON bookmarks (doc_key);
   CREATE TABLE practice (
     problem_id TEXT PRIMARY KEY,
     answer TEXT NOT NULL DEFAULT '',
     revealed INTEGER NOT NULL DEFAULT 0,
     grades TEXT NOT NULL DEFAULT '[]',
     next_review_at TEXT,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE activity (
     date TEXT PRIMARY KEY,
     seconds INTEGER NOT NULL DEFAULT 0
   );`,
  // The client's revision of a note body / practice answer: an older save arriving late is ignored.
  `ALTER TABLE notes ADD COLUMN rev REAL;
   ALTER TABLE practice ADD COLUMN rev REAL;`,
  // Daily learning (goals/settings, reading queue, inline highlights, SM-2 cards) & bidirectional sync.
  `CREATE TABLE IF NOT EXISTS settings (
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
   ALTER TABLE bookmarks ADD COLUMN updated_at TEXT;
   UPDATE bookmarks SET updated_at = created_at WHERE updated_at IS NULL;
   CREATE INDEX IF NOT EXISTS bookmarks_updated ON bookmarks (updated_at);
   ALTER TABLE activity ADD COLUMN updated_at TEXT;
   UPDATE activity SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE updated_at IS NULL;
   CREATE INDEX IF NOT EXISTS activity_updated ON activity (updated_at);`,
];

let db: DatabaseSync | null = null;

export function userDb(): DatabaseSync {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(path.join(DATA_DIR, 'user.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}

const now = () => new Date().toISOString();

/** Local calendar date, YYYY-MM-DD. */
export function today(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const docKey = (sourceId: string, docPath: string) => `${sourceId}:${docPath}`;

// ---------- tombstones ----------

export function recordTombstone(entity: SyncEntity, entityId: string, deletedAt = now()): void {
  userDb()
    .prepare(
      `INSERT INTO sync_tombstones (entity, entity_id, deleted_at) VALUES (?, ?, ?)
       ON CONFLICT (entity, entity_id) DO UPDATE SET deleted_at = CASE WHEN excluded.deleted_at > deleted_at THEN excluded.deleted_at ELSE deleted_at END`,
    )
    .run(entity, entityId, deletedAt);
}

export function clearTombstone(entity: SyncEntity, entityId: string): void {
  userDb().prepare('DELETE FROM sync_tombstones WHERE entity = ? AND entity_id = ?').run(entity, entityId);
}

export function listTombstones(since?: string | null): SyncTombstone[] {
  const rows = since
    ? userDb().prepare('SELECT entity, entity_id, deleted_at FROM sync_tombstones WHERE deleted_at > ? ORDER BY deleted_at').all(since)
    : userDb().prepare('SELECT entity, entity_id, deleted_at FROM sync_tombstones ORDER BY deleted_at').all();
  return (rows as { entity: SyncEntity; entity_id: string; deleted_at: string }[]).map((r) => ({
    entity: r.entity,
    entityId: r.entity_id,
    deletedAt: r.deleted_at,
  }));
}

// ---------- progress ----------

interface ProgressRow {
  doc_key: string;
  status: ProgressStatus;
  scroll: number;
  heading: string | null;
  page: number | null;
  updated_at: string;
}

function toProgress(r: ProgressRow): Progress {
  const position: Position = { scroll: r.scroll };
  if (r.heading !== null) position.heading = r.heading;
  if (r.page !== null) position.page = r.page;
  return { docKey: r.doc_key, status: r.status, position, updatedAt: r.updated_at };
}

export function getProgress(key: string): Progress | null {
  const r = userDb().prepare('SELECT * FROM progress WHERE doc_key = ?').get(key) as ProgressRow | undefined;
  return r ? toProgress(r) : null;
}

/** Most recently updated first. */
export function recentProgress(limit: number): Progress[] {
  return (userDb().prepare('SELECT * FROM progress ORDER BY updated_at DESC LIMIT ?').all(limit) as unknown as ProgressRow[]).map(toProgress);
}

/** All progress rows of one source (doc keys start with `${sourceId}:`). */
export function sourceProgress(sourceId: string): Progress[] {
  const prefix = `${sourceId}:`;
  return (
    userDb()
      .prepare('SELECT * FROM progress WHERE substr(doc_key, 1, ?) = ? ORDER BY updated_at DESC')
      .all(prefix.length, prefix) as unknown as ProgressRow[]
  ).map(toProgress);
}

/** Upsert; fields left undefined keep their stored value. */
export function saveProgress(key: string, patch: { status?: ProgressStatus; position?: Partial<Position> }): Progress {
  const cur = getProgress(key);
  const status = patch.status ?? cur?.status ?? 'reading';
  const pos = { ...(cur?.position ?? { scroll: 0 }), ...patch.position };
  userDb()
    .prepare(
      `INSERT INTO progress (doc_key, status, scroll, heading, page, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (doc_key) DO UPDATE SET status = excluded.status, scroll = excluded.scroll, heading = excluded.heading,
         page = excluded.page, updated_at = excluded.updated_at`,
    )
    .run(key, status, pos.scroll ?? 0, pos.heading ?? null, pos.page ?? null, now());
  return getProgress(key)!;
}

// ---------- notes ----------

interface NoteRow {
  id: number;
  doc_key: string;
  page: number | null;
  body: string;
  created_at: string;
  updated_at: string;
  rev: number | null;
}
const toNote = (r: NoteRow): Note => ({
  id: r.id,
  docKey: r.doc_key,
  page: r.page,
  body: r.body,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  rev: r.rev,
});

export function listNotes(opts: { docKey?: string; limit?: number }): Note[] {
  const rows = opts.docKey
    ? userDb().prepare('SELECT * FROM notes WHERE doc_key = ? ORDER BY page, created_at').all(opts.docKey)
    : userDb()
        .prepare('SELECT * FROM notes ORDER BY updated_at DESC LIMIT ?')
        .all(opts.limit ?? 500);
  return (rows as unknown as NoteRow[]).map(toNote);
}

export function getNote(id: number): Note | null {
  const r = userDb().prepare('SELECT * FROM notes WHERE id = ?').get(id) as NoteRow | undefined;
  return r ? toNote(r) : null;
}

export function createNote(key: string, body: string, page: number | null, rev: number | null = null): Note {
  const t = now();
  const r = userDb().prepare('INSERT INTO notes (doc_key, page, body, created_at, updated_at, rev) VALUES (?, ?, ?, ?, ?, ?)').run(key, page, body, t, t, rev);
  return getNote(Number(r.lastInsertRowid))!;
}

/**
 * The note of a doc (page null) or of a PDF page is one row: saving again updates it. Returns whether a
 * row was created. (Older duplicate rows, if any, are left alone; the oldest one is the one updated.)
 */
export function upsertNote(key: string, body: string, page: number | null, rev: number | null = null): { note: Note & { stale?: true }; created: boolean } {
  const db = userDb();
  const existing = db.prepare('SELECT id FROM notes WHERE doc_key = ? AND page IS ? ORDER BY id LIMIT 1').get(key, page) as { id: number } | undefined;
  if (existing) return { note: updateNote(existing.id, body, rev)!, created: false };
  return { note: createNote(key, body, page, rev), created: true };
}

/**
 * With a `rev`, a save older than the stored one (lower rev) changes nothing and the current note comes
 * back marked `stale`. Without one, the body is always written.
 */
export function updateNote(id: number, body: string, rev: number | null = null): (Note & { stale?: true }) | null {
  const r = userDb()
    .prepare('UPDATE notes SET body = ?, rev = coalesce(?, rev), updated_at = ? WHERE id = ? AND (? IS NULL OR rev IS NULL OR rev <= ?)')
    .run(body, rev, now(), id, rev, rev);
  const note = getNote(id);
  return note && !r.changes ? { ...note, stale: true } : note;
}

export function deleteNote(id: number): boolean {
  const ok = Number(userDb().prepare('DELETE FROM notes WHERE id = ?').run(id).changes) > 0;
  if (ok) recordTombstone('notes', String(id));
  return ok;
}

// ---------- bookmarks ----------

interface BookmarkRow {
  id: number;
  doc_key: string;
  page: number | null;
  heading: string | null;
  label: string | null;
  created_at: string;
  updated_at?: string | null;
}
const toBookmark = (r: BookmarkRow): Bookmark => ({
  id: r.id,
  docKey: r.doc_key,
  page: r.page,
  heading: r.heading,
  label: r.label,
  createdAt: r.created_at,
  updatedAt: r.updated_at ?? r.created_at,
});

export function listBookmarks(key?: string): Bookmark[] {
  const rows = key
    ? userDb().prepare('SELECT * FROM bookmarks WHERE doc_key = ? ORDER BY created_at DESC').all(key)
    : userDb().prepare('SELECT * FROM bookmarks ORDER BY created_at DESC').all();
  return (rows as unknown as BookmarkRow[]).map(toBookmark);
}

/** Adds a bookmark; the same doc/page/heading is only stored once. */
export function addBookmark(key: string, page: number | null, heading: string | null, label: string | null): Bookmark {
  const db = userDb();
  const existing = db.prepare('SELECT * FROM bookmarks WHERE doc_key = ? AND page IS ? AND heading IS ?').get(key, page, heading) as BookmarkRow | undefined;
  if (existing) return toBookmark(existing);
  const t = now();
  const r = db
    .prepare('INSERT INTO bookmarks (doc_key, page, heading, label, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(key, page, heading, label, t, t);
  return toBookmark(db.prepare('SELECT * FROM bookmarks WHERE id = ?').get(Number(r.lastInsertRowid)) as unknown as BookmarkRow);
}

export function deleteBookmark(id: number): boolean {
  const ok = Number(userDb().prepare('DELETE FROM bookmarks WHERE id = ?').run(id).changes) > 0;
  if (ok) recordTombstone('bookmarks', String(id));
  return ok;
}

// ---------- activity & streak ----------

interface ActivityRow {
  date: string;
  seconds: number;
  updated_at?: string | null;
}

/** Adds reading seconds to a day (today by default); returns that day's total. */
export function addActivity(seconds: number, date = today()): Activity {
  const t = now();
  userDb()
    .prepare(
      `INSERT INTO activity (date, seconds, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (date) DO UPDATE SET seconds = seconds + excluded.seconds, updated_at = excluded.updated_at`,
    )
    .run(date, seconds, t);
  const row = userDb().prepare('SELECT date, seconds, updated_at FROM activity WHERE date = ?').get(date) as unknown as ActivityRow;
  return { date: row.date, seconds: row.seconds, updatedAt: row.updated_at ?? t };
}

/** Days with activity among the last `days` days (today included), oldest first. */
export function recentActivity(days: number): Activity[] {
  const from = new Date();
  from.setDate(from.getDate() - (days - 1));
  return (userDb().prepare('SELECT date, seconds, updated_at FROM activity WHERE date >= ? ORDER BY date').all(today(from)) as unknown as ActivityRow[]).map(
    (r) => ({ date: r.date, seconds: r.seconds, ...(r.updated_at ? { updatedAt: r.updated_at } : {}) }),
  );
}

function dayEpoch(ymd: string): number | null {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

/**
 * Consecutive active reading days from the `activity` table (local calendar days).
 * Current streak counts today if active, else yesterday (grace until end of today).
 */
export function computeStreak(nowDate = new Date()): { current: number; longest: number; todaySeconds: number } {
  const rows = userDb().prepare('SELECT date, seconds FROM activity WHERE seconds > 0 ORDER BY date ASC').all() as { date: string; seconds: number }[];
  const todayKey = today(nowDate);
  const todayDay = dayEpoch(todayKey)!;
  let todaySeconds = 0;

  const days: number[] = [];
  for (const r of rows) {
    if (r.date === todayKey) todaySeconds = r.seconds;
    const ep = dayEpoch(r.date);
    if (ep !== null) days.push(ep);
  }
  if (!days.length) return { current: 0, longest: 0, todaySeconds };

  let longest = 1;
  let run = 1;
  for (let i = 1; i < days.length; i++) {
    if (days[i]! === days[i - 1]! + 1) {
      run++;
      if (run > longest) longest = run;
    } else if (days[i]! > days[i - 1]! + 1) {
      run = 1;
    }
  }

  const daySet = new Set(days);
  let anchor = daySet.has(todayDay) ? todayDay : daySet.has(todayDay - 1) ? todayDay - 1 : null;
  let current = 0;
  while (anchor !== null && daySet.has(anchor)) {
    current++;
    anchor--;
  }
  return { current, longest, todaySeconds };
}

// ---------- goals / settings ----------

export const DEFAULT_DAILY_GOAL_MINUTES = 30;
export const DAILY_GOAL_KEY = 'daily_goal_minutes';

interface SettingRow {
  key: string;
  value: string;
  updated_at: string;
}

const toSetting = (r: SettingRow): GoalSetting => ({ key: r.key, value: r.value, updatedAt: r.updated_at });

export function getSetting(key: string): GoalSetting | null {
  const r = userDb().prepare('SELECT * FROM settings WHERE key = ?').get(key) as SettingRow | undefined;
  return r ? toSetting(r) : null;
}

export function listSettings(): GoalSetting[] {
  return (userDb().prepare('SELECT * FROM settings ORDER BY key').all() as unknown as SettingRow[]).map(toSetting);
}

export function setSetting(key: string, value: string, updatedAt = now()): GoalSetting {
  userDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, value, updatedAt);
  clearTombstone('goals', key);
  return getSetting(key)!;
}

export function setSettings(entries: Record<string, string>): GoalSetting[] {
  const t = now();
  const db = userDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const stmt = db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    const clear = db.prepare("DELETE FROM sync_tombstones WHERE entity = 'goals' AND entity_id = ?");
    for (const [k, v] of Object.entries(entries)) {
      stmt.run(k, v, t);
      clear.run(k);
    }
    db.exec('COMMIT');
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }
  return listSettings();
}

export function getGoalsSummary(nowDate = new Date()): GoalsSummary {
  const all = listSettings();
  const settings: Record<string, string> = {};
  let latest: string | null = null;
  for (const s of all) {
    settings[s.key] = s.value;
    if (!latest || s.updatedAt > latest) latest = s.updatedAt;
  }
  const parsed = Number(settings[DAILY_GOAL_KEY]);
  const dailyGoalMinutes = Number.isFinite(parsed) && parsed >= 5 && parsed <= 600 ? Math.round(parsed) : DEFAULT_DAILY_GOAL_MINUTES;
  const { current, longest, todaySeconds } = computeStreak(nowDate);
  const todayMinutes = Math.round(todaySeconds / 60);
  return {
    dailyGoalMinutes,
    todaySeconds,
    todayMinutes,
    goalMetToday: todaySeconds >= dailyGoalMinutes * 60,
    streakDays: current,
    longestStreak: longest,
    settings,
    updatedAt: latest,
  };
}

// ---------- reading queue ----------

interface QueueRowDb {
  doc_key: string;
  position: number;
  added_at: string;
  updated_at: string;
}

const toQueueItem = (r: QueueRowDb): QueueItem => ({
  docKey: r.doc_key,
  position: r.position,
  addedAt: r.added_at,
  updatedAt: r.updated_at,
});

export function listQueue(): QueueItem[] {
  return (userDb().prepare('SELECT * FROM queue ORDER BY position ASC, added_at ASC').all() as unknown as QueueRowDb[]).map(toQueueItem);
}

export function getQueueItem(key: string): QueueItem | null {
  const r = userDb().prepare('SELECT * FROM queue WHERE doc_key = ?').get(key) as QueueRowDb | undefined;
  return r ? toQueueItem(r) : null;
}

export function addToQueue(key: string, position?: number): QueueItem {
  const db = userDb();
  const existing = getQueueItem(key);
  const t = now();
  if (existing && position === undefined) return existing;
  const pos =
    position !== undefined
      ? position
      : Number((db.prepare('SELECT coalesce(max(position), -1) AS m FROM queue').get() as { m: number }).m) + 1;
  db.prepare(
    `INSERT INTO queue (doc_key, position, added_at, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (doc_key) DO UPDATE SET position = excluded.position, updated_at = excluded.updated_at`,
  ).run(key, pos, existing?.addedAt ?? t, t);
  clearTombstone('queue', key);
  return getQueueItem(key)!;
}

export function reorderQueue(docKeys: string[]): QueueItem[] {
  const db = userDb();
  const t = now();
  const existing = new Set(listQueue().map((q) => q.docKey));
  const ordered = docKeys.filter((k) => existing.has(k));
  for (const k of existing) if (!ordered.includes(k)) ordered.push(k);
  db.exec('BEGIN IMMEDIATE');
  try {
    const stmt = db.prepare('UPDATE queue SET position = ?, updated_at = ? WHERE doc_key = ?');
    ordered.forEach((k, i) => stmt.run(i, t, k));
    db.exec('COMMIT');
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }
  return listQueue();
}

export function removeFromQueue(key: string): boolean {
  const ok = Number(userDb().prepare('DELETE FROM queue WHERE doc_key = ?').run(key).changes) > 0;
  if (ok) recordTombstone('queue', key);
  return ok;
}

// ---------- highlights ----------

export const HIGHLIGHT_COLORS: HighlightColor[] = ['accent', 'yellow', 'green', 'rose'];

interface HighlightRowDb {
  id: string;
  doc_key: string;
  page: number | null;
  quote: string;
  prefix: string | null;
  suffix: string | null;
  note: string;
  color: HighlightColor;
  created_at: string;
  updated_at: string;
}

const toHighlight = (r: HighlightRowDb): Highlight => ({
  id: r.id,
  docKey: r.doc_key,
  page: r.page,
  quote: r.quote,
  prefix: r.prefix,
  suffix: r.suffix,
  note: r.note,
  color: HIGHLIGHT_COLORS.includes(r.color) ? r.color : 'accent',
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function listHighlights(opts: { docKey?: string; limit?: number } = {}): Highlight[] {
  const rows = opts.docKey
    ? userDb().prepare('SELECT * FROM highlights WHERE doc_key = ? ORDER BY page, created_at').all(opts.docKey)
    : userDb()
        .prepare('SELECT * FROM highlights ORDER BY updated_at DESC LIMIT ?')
        .all(opts.limit ?? 500);
  return (rows as unknown as HighlightRowDb[]).map(toHighlight);
}

export function countHighlights(): number {
  return (userDb().prepare('SELECT count(*) AS n FROM highlights').get() as { n: number }).n;
}

export function getHighlight(id: string): Highlight | null {
  const r = userDb().prepare('SELECT * FROM highlights WHERE id = ?').get(id) as HighlightRowDb | undefined;
  return r ? toHighlight(r) : null;
}

export function createHighlight(input: {
  id?: string;
  docKey: string;
  page?: number | null;
  quote: string;
  prefix?: string | null;
  suffix?: string | null;
  note?: string;
  color?: HighlightColor;
}): Highlight {
  const id = input.id?.trim() || crypto.randomUUID();
  const t = now();
  const color: HighlightColor = input.color && HIGHLIGHT_COLORS.includes(input.color) ? input.color : 'accent';
  userDb()
    .prepare(
      `INSERT INTO highlights (id, doc_key, page, quote, prefix, suffix, note, color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET quote = excluded.quote, prefix = excluded.prefix, suffix = excluded.suffix,
         note = excluded.note, color = excluded.color, updated_at = excluded.updated_at`,
    )
    .run(id, input.docKey, input.page ?? null, input.quote, input.prefix ?? null, input.suffix ?? null, input.note ?? '', color, t, t);
  clearTombstone('highlights', id);
  return getHighlight(id)!;
}

export function updateHighlight(id: string, patch: { note?: string; color?: HighlightColor; quote?: string }): Highlight | null {
  const cur = getHighlight(id);
  if (!cur) return null;
  const note = patch.note !== undefined ? patch.note : cur.note;
  const color = patch.color !== undefined && HIGHLIGHT_COLORS.includes(patch.color) ? patch.color : cur.color;
  const quote = patch.quote !== undefined ? patch.quote : cur.quote;
  userDb()
    .prepare('UPDATE highlights SET quote = ?, note = ?, color = ?, updated_at = ? WHERE id = ?')
    .run(quote, note, color, now(), id);
  return getHighlight(id);
}

export function deleteHighlight(id: string): boolean {
  const ok = Number(userDb().prepare('DELETE FROM highlights WHERE id = ?').run(id).changes) > 0;
  if (ok) recordTombstone('highlights', id);
  return ok;
}

import type {
  Activity,
  Bookmark,
  Card,
  CardGrade,
  GoalSetting,
  GoalsSummary,
  Grade,
  Highlight,
  HighlightColor,
  Note,
  Position,
  Progress,
  ProgressStatus,
  QueueItem,
  Source,
  SyncEntity,
  SyncPullResponse,
  SyncPushPayload,
  SyncTombstone,
} from '../../src/lib/types';
import type { CatalogData, CatalogSource, Env, PathStep, ProblemCategory, SourceTocData } from './env';
import { docHref, getSourceToc, resumeHref, splitDocPath } from './r2';

export const DEFAULT_DAILY_GOAL_MINUTES = 30;
export const DAILY_GOAL_KEY = 'daily_goal_minutes';
export const HIGHLIGHT_COLORS: HighlightColor[] = ['accent', 'yellow', 'green', 'rose'];

export type GradeName = Grade['grade'];
export const GRADES: GradeName[] = ['again', 'hard', 'good', 'easy'];
export type PracticeStatus = 'new' | 'attempted' | 'solid';

export interface PracticeState {
  id: string;
  answer: string;
  revealed: number;
  history: Grade[];
  nextReviewAt: string | null;
  status: PracticeStatus;
  updatedAt: string | null;
  rev: number | null;
}

export interface DueItem {
  id: string;
  title: string;
  category: ProblemCategory;
  nextReviewAt: string;
  status: PracticeStatus;
}

const nowIso = () => new Date().toISOString();
const DAY_MS = 86_400_000;
const START_EASE = 2.5;
const MIN_EASE = 1.3;
const AGAIN_MINUTES = 10;
const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** YYYY-MM-DD (UTC in Workers runtime). */
export function today(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

const sourceOfKey = (key: string) => key.slice(0, key.indexOf(':'));
const pathOfKey = (key: string) => key.slice(key.indexOf(':') + 1);

// ---------- tombstones ----------

export async function recordTombstone(env: Env, entity: SyncEntity, entityId: string, deletedAt = nowIso()): Promise<void> {
  await env.USER_DB.prepare(
    `INSERT INTO sync_tombstones (entity, entity_id, deleted_at) VALUES (?, ?, ?)
     ON CONFLICT (entity, entity_id) DO UPDATE SET deleted_at = CASE WHEN excluded.deleted_at > deleted_at THEN excluded.deleted_at ELSE deleted_at END`,
  )
    .bind(entity, entityId, deletedAt)
    .run();
}

export async function clearTombstone(env: Env, entity: SyncEntity, entityId: string): Promise<void> {
  await env.USER_DB.prepare('DELETE FROM sync_tombstones WHERE entity = ? AND entity_id = ?').bind(entity, entityId).run();
}

export async function listTombstones(env: Env, since?: string | null): Promise<SyncTombstone[]> {
  const res = since
    ? await env.USER_DB.prepare('SELECT entity, entity_id, deleted_at FROM sync_tombstones WHERE deleted_at > ? ORDER BY deleted_at')
        .bind(since)
        .all<{ entity: SyncEntity; entity_id: string; deleted_at: string }>()
    : await env.USER_DB.prepare('SELECT entity, entity_id, deleted_at FROM sync_tombstones ORDER BY deleted_at').all<{
        entity: SyncEntity;
        entity_id: string;
        deleted_at: string;
      }>();
  return res.results.map((r) => ({ entity: r.entity, entityId: r.entity_id, deletedAt: r.deleted_at }));
}

// ---------- progress ----------

interface ProgressRowDb {
  doc_key: string;
  status: ProgressStatus;
  scroll: number;
  heading: string | null;
  page: number | null;
  updated_at: string;
}

function toProgress(r: ProgressRowDb): Progress {
  const position: Position = { scroll: r.scroll };
  if (r.heading !== null) position.heading = r.heading;
  if (r.page !== null) position.page = r.page;
  return { docKey: r.doc_key, status: r.status, position, updatedAt: r.updated_at };
}

export async function getProgress(env: Env, key: string): Promise<Progress | null> {
  const r = await env.USER_DB.prepare('SELECT * FROM progress WHERE doc_key = ?').bind(key).first<ProgressRowDb>();
  return r ? toProgress(r) : null;
}

export async function recentProgress(env: Env, limit: number): Promise<Progress[]> {
  const { results } = await env.USER_DB.prepare('SELECT * FROM progress ORDER BY updated_at DESC LIMIT ?').bind(limit).all<ProgressRowDb>();
  return results.map(toProgress);
}

export async function allProgress(env: Env): Promise<Progress[]> {
  const { results } = await env.USER_DB.prepare('SELECT * FROM progress ORDER BY updated_at DESC').all<ProgressRowDb>();
  return results.map(toProgress);
}

export async function sourceProgress(env: Env, sourceId: string): Promise<Progress[]> {
  const prefix = `${sourceId}:`;
  const { results } = await env.USER_DB.prepare('SELECT * FROM progress WHERE substr(doc_key, 1, ?) = ? ORDER BY updated_at DESC')
    .bind(prefix.length, prefix)
    .all<ProgressRowDb>();
  return results.map(toProgress);
}

export async function saveProgress(env: Env, key: string, patch: { status?: ProgressStatus; position?: Partial<Position> }): Promise<Progress> {
  const cur = await getProgress(env, key);
  const status = patch.status ?? cur?.status ?? 'reading';
  const pos = { ...(cur?.position ?? { scroll: 0 }), ...patch.position };
  const ts = nowIso();
  await env.USER_DB.prepare(
    `INSERT INTO progress (doc_key, status, scroll, heading, page, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (doc_key) DO UPDATE SET status = excluded.status, scroll = excluded.scroll, heading = excluded.heading,
       page = excluded.page, updated_at = excluded.updated_at`,
  )
    .bind(key, status, pos.scroll ?? 0, pos.heading ?? null, pos.page ?? null, ts)
    .run();
  return { docKey: key, status, position: { scroll: pos.scroll ?? 0, ...(pos.heading !== undefined ? { heading: pos.heading } : {}), ...(pos.page !== undefined ? { page: pos.page } : {}) }, updatedAt: ts };
}

// ---------- notes ----------

interface NoteRowDb {
  id: number;
  doc_key: string;
  page: number | null;
  body: string;
  created_at: string;
  updated_at: string;
  rev: number | null;
}

const toNote = (r: NoteRowDb): Note => ({
  id: r.id,
  docKey: r.doc_key,
  page: r.page,
  body: r.body,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  rev: r.rev,
});

export async function listNotes(env: Env, opts: { docKey?: string; limit?: number } = {}): Promise<Note[]> {
  const res = opts.docKey
    ? await env.USER_DB.prepare('SELECT * FROM notes WHERE doc_key = ? ORDER BY page, created_at').bind(opts.docKey).all<NoteRowDb>()
    : await env.USER_DB.prepare('SELECT * FROM notes ORDER BY updated_at DESC LIMIT ?').bind(opts.limit ?? 500).all<NoteRowDb>();
  return res.results.map(toNote);
}

export async function getNote(env: Env, id: number): Promise<Note | null> {
  const r = await env.USER_DB.prepare('SELECT * FROM notes WHERE id = ?').bind(id).first<NoteRowDb>();
  return r ? toNote(r) : null;
}

export async function createNote(env: Env, key: string, body: string, page: number | null, rev: number | null = null): Promise<Note> {
  const t = nowIso();
  const r = await env.USER_DB.prepare('INSERT INTO notes (doc_key, page, body, created_at, updated_at, rev) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(key, page, body, t, t, rev)
    .run();
  const id = Number(r.meta.last_row_id);
  return (await getNote(env, id)) ?? { id, docKey: key, page, body, createdAt: t, updatedAt: t, rev };
}

export async function updateNote(env: Env, id: number, body: string, rev: number | null = null): Promise<(Note & { stale?: true }) | null> {
  const r = await env.USER_DB.prepare(
    'UPDATE notes SET body = ?, rev = coalesce(?, rev), updated_at = ? WHERE id = ? AND (? IS NULL OR rev IS NULL OR rev <= ?)',
  )
    .bind(body, rev, nowIso(), id, rev, rev)
    .run();
  const note = await getNote(env, id);
  return note && !(r.meta.changes ?? 0) ? { ...note, stale: true } : note;
}

export async function upsertNote(
  env: Env,
  key: string,
  body: string,
  page: number | null,
  rev: number | null = null,
): Promise<{ note: Note & { stale?: true }; created: boolean }> {
  const existing = await env.USER_DB.prepare('SELECT id FROM notes WHERE doc_key = ? AND page IS ? ORDER BY id LIMIT 1')
    .bind(key, page)
    .first<{ id: number }>();
  if (existing) return { note: (await updateNote(env, existing.id, body, rev))!, created: false };
  return { note: await createNote(env, key, body, page, rev), created: true };
}

/** Appends a block cleanly to an existing `(doc_key, page)` note, or creates a new note if none exists. */
export async function appendNote(
  env: Env,
  key: string,
  addition: string,
  page: number | null,
): Promise<{ note: Note; created: boolean }> {
  const existing = await env.USER_DB.prepare('SELECT * FROM notes WHERE doc_key = ? AND page IS ? ORDER BY id LIMIT 1')
    .bind(key, page)
    .first<NoteRowDb>();
  const cleanAdd = addition.trim();
  if (!existing) {
    return { note: await createNote(env, key, cleanAdd, page, null), created: true };
  }
  const nextBody = existing.body.trim() ? `${existing.body.replace(/\s+$/, '')}\n\n${cleanAdd}` : cleanAdd;
  const updated = await updateNote(env, existing.id, nextBody, null);
  return { note: updated ?? toNote({ ...existing, body: nextBody, updated_at: nowIso() }), created: false };
}

export async function deleteNote(env: Env, id: number): Promise<boolean> {
  const r = await env.USER_DB.prepare('DELETE FROM notes WHERE id = ?').bind(id).run();
  const ok = (r.meta.changes ?? 0) > 0;
  if (ok) await recordTombstone(env, 'notes', String(id));
  return ok;
}

// ---------- bookmarks ----------

interface BookmarkRowDb {
  id: number;
  doc_key: string;
  page: number | null;
  heading: string | null;
  label: string | null;
  created_at: string;
  updated_at?: string | null;
}

const toBookmark = (r: BookmarkRowDb): Bookmark => ({
  id: r.id,
  docKey: r.doc_key,
  page: r.page,
  heading: r.heading,
  label: r.label,
  createdAt: r.created_at,
  updatedAt: r.updated_at ?? r.created_at,
});

export async function listBookmarks(env: Env, key?: string): Promise<Bookmark[]> {
  const res = key
    ? await env.USER_DB.prepare('SELECT * FROM bookmarks WHERE doc_key = ? ORDER BY created_at DESC').bind(key).all<BookmarkRowDb>()
    : await env.USER_DB.prepare('SELECT * FROM bookmarks ORDER BY created_at DESC').all<BookmarkRowDb>();
  return res.results.map(toBookmark);
}

export async function addBookmark(
  env: Env,
  key: string,
  page: number | null,
  heading: string | null,
  label: string | null,
): Promise<Bookmark> {
  const existing = await env.USER_DB.prepare('SELECT * FROM bookmarks WHERE doc_key = ? AND page IS ? AND heading IS ?')
    .bind(key, page, heading)
    .first<BookmarkRowDb>();
  if (existing) return toBookmark(existing);
  const t = nowIso();
  const r = await env.USER_DB.prepare('INSERT INTO bookmarks (doc_key, page, heading, label, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(key, page, heading, label, t, t)
    .run();
  const id = Number(r.meta.last_row_id);
  const created = await env.USER_DB.prepare('SELECT * FROM bookmarks WHERE id = ?').bind(id).first<BookmarkRowDb>();
  return created ? toBookmark(created) : { id, docKey: key, page, heading, label, createdAt: t, updatedAt: t };
}

export async function deleteBookmark(env: Env, id: number): Promise<boolean> {
  const r = await env.USER_DB.prepare('DELETE FROM bookmarks WHERE id = ?').bind(id).run();
  const ok = (r.meta.changes ?? 0) > 0;
  if (ok) await recordTombstone(env, 'bookmarks', String(id));
  return ok;
}

// ---------- practice (SM-2-lite parity with src/lib/practice.ts) ----------

export function schedulePractice(history: Pick<Grade, 'grade'>[], grade: GradeName): { interval: number; ease: number } {
  let ease = START_EASE;
  let interval = 0;
  let reps = 0;
  for (const g of [...history.map((h) => h.grade), grade]) {
    if (g === 'again') {
      interval = 1;
      ease -= 0.2;
      reps = 0;
    } else if (g === 'hard') {
      interval = Math.max(1, Math.round((interval || 1) * 1.2));
      ease -= 0.15;
      reps++;
    } else {
      const good = reps === 0 ? 1 : Math.max(reps === 1 ? 3 : interval, Math.round(interval * ease));
      if (g === 'good') interval = good;
      else {
        interval = reps === 0 ? 4 : Math.max(good + 1, Math.round(interval * ease * 1.3));
        ease += 0.15;
      }
      reps++;
    }
    ease = Math.max(MIN_EASE, ease);
  }
  return { interval, ease: round2(ease) };
}

function practiceStatusOf(answer: string, revealed: number, history: Grade[]): PracticeStatus {
  const last2 = history.slice(-2);
  if (last2.length === 2 && last2.every((g) => g.grade === 'good' || g.grade === 'easy')) return 'solid';
  return answer.trim() || revealed > 0 || history.length ? 'attempted' : 'new';
}

interface PracticeRowDb {
  problem_id: string;
  answer: string;
  revealed: number;
  grades: string;
  next_review_at: string | null;
  updated_at: string;
  rev: number | null;
}

function toPracticeState(id: string, r: PracticeRowDb | null | undefined): PracticeState {
  const history = r ? (JSON.parse(r.grades) as Grade[]) : [];
  const answer = r?.answer ?? '';
  const revealed = r?.revealed ?? 0;
  return {
    id,
    answer,
    revealed,
    history,
    nextReviewAt: r?.next_review_at ?? null,
    status: practiceStatusOf(answer, revealed, history),
    updatedAt: r?.updated_at ?? null,
    rev: r?.rev ?? null,
  };
}

export async function getPractice(env: Env, id: string): Promise<PracticeState> {
  const r = await env.USER_DB.prepare('SELECT * FROM practice WHERE problem_id = ?').bind(id).first<PracticeRowDb>();
  return toPracticeState(id, r);
}

export async function allPractice(env: Env): Promise<Map<string, PracticeState>> {
  const { results } = await env.USER_DB.prepare('SELECT * FROM practice').all<PracticeRowDb>();
  return new Map(results.map((r) => [r.problem_id, toPracticeState(r.problem_id, r)]));
}

export async function savePractice(
  env: Env,
  id: string,
  patch: { answer?: string; revealed?: number; grade?: GradeName; rev?: number | null },
  now = new Date(),
): Promise<PracticeState & { stale?: true }> {
  const cur = await getPractice(env, id);
  const stale = patch.answer !== undefined && patch.rev != null && cur.rev !== null && patch.rev < cur.rev;
  if (stale) {
    if (!patch.grade && (patch.revealed ?? 0) <= cur.revealed) return { ...cur, stale: true };
    patch = { ...patch, answer: undefined };
  }
  const rev = patch.answer !== undefined && patch.rev != null ? patch.rev : cur.rev;
  const history = [...cur.history];
  let next = cur.nextReviewAt;
  if (patch.grade) {
    const { interval, ease } = schedulePractice(history, patch.grade);
    history.push({ grade: patch.grade, at: now.toISOString(), interval, ease });
    next = new Date(now.getTime() + interval * DAY_MS).toISOString();
  }
  await env.USER_DB.prepare(
    `INSERT INTO practice (problem_id, answer, revealed, grades, next_review_at, updated_at, rev) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (problem_id) DO UPDATE SET answer = excluded.answer, revealed = excluded.revealed, grades = excluded.grades,
       next_review_at = excluded.next_review_at, updated_at = excluded.updated_at, rev = excluded.rev`,
  )
    .bind(id, patch.answer ?? cur.answer, Math.max(cur.revealed, patch.revealed ?? 0), JSON.stringify(history), next, now.toISOString(), rev)
    .run();
  const state = await getPractice(env, id);
  return stale ? { ...state, stale: true } : state;
}

export async function duePractice(env: Env, catalog: CatalogData, now = new Date()): Promise<DueItem[]> {
  const { results } = await env.USER_DB.prepare('SELECT * FROM practice WHERE next_review_at IS NOT NULL AND next_review_at <= ? ORDER BY next_review_at')
    .bind(now.toISOString())
    .all<PracticeRowDb>();
  const problems = new Map(catalog.problems.map((p) => [p.id, p]));
  return results.flatMap((r): DueItem[] => {
    const p = problems.get(r.problem_id);
    const s = toPracticeState(r.problem_id, r);
    return p ? [{ id: p.id, title: p.title, category: p.category, nextReviewAt: r.next_review_at!, status: s.status }] : [];
  });
}

// ---------- activity & streak ----------

interface ActivityRowDb {
  date: string;
  seconds: number;
  updated_at?: string | null;
}

export async function addActivity(env: Env, seconds: number, date = today()): Promise<Activity> {
  const t = nowIso();
  await env.USER_DB.prepare(
    `INSERT INTO activity (date, seconds, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (date) DO UPDATE SET seconds = seconds + excluded.seconds, updated_at = excluded.updated_at`,
  )
    .bind(date, seconds, t)
    .run();
  const row = await env.USER_DB.prepare('SELECT date, seconds, updated_at FROM activity WHERE date = ?').bind(date).first<ActivityRowDb>();
  return { date, seconds: row?.seconds ?? seconds, updatedAt: row?.updated_at ?? t };
}

export async function recentActivity(env: Env, days: number): Promise<Activity[]> {
  const from = new Date();
  from.setUTCDate(from.getUTCDate() - (days - 1));
  const { results } = await env.USER_DB.prepare('SELECT date, seconds, updated_at FROM activity WHERE date >= ? ORDER BY date')
    .bind(today(from))
    .all<ActivityRowDb>();
  return results.map((r) => ({ date: r.date, seconds: r.seconds, ...(r.updated_at ? { updatedAt: r.updated_at } : {}) }));
}

function dayEpoch(ymd: string): number | null {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
}

export async function computeStreak(env: Env, nowDate = new Date()): Promise<{ current: number; longest: number; todaySeconds: number }> {
  const { results } = await env.USER_DB.prepare('SELECT date, seconds FROM activity WHERE seconds > 0 ORDER BY date ASC').all<{
    date: string;
    seconds: number;
  }>();
  const todayKey = today(nowDate);
  const todayDay = dayEpoch(todayKey)!;
  let todaySeconds = 0;

  const days: number[] = [];
  for (const r of results) {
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

interface SettingRowDb {
  key: string;
  value: string;
  updated_at: string;
}

const toSetting = (r: SettingRowDb): GoalSetting => ({ key: r.key, value: r.value, updatedAt: r.updated_at });

export async function getSetting(env: Env, key: string): Promise<GoalSetting | null> {
  const r = await env.USER_DB.prepare('SELECT * FROM settings WHERE key = ?').bind(key).first<SettingRowDb>();
  return r ? toSetting(r) : null;
}

export async function listSettings(env: Env): Promise<GoalSetting[]> {
  const { results } = await env.USER_DB.prepare('SELECT * FROM settings ORDER BY key').all<SettingRowDb>();
  return results.map(toSetting);
}

export async function setSetting(env: Env, key: string, value: string, updatedAt = nowIso()): Promise<GoalSetting> {
  await env.USER_DB.batch([
    env.USER_DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(key, value, updatedAt),
    env.USER_DB.prepare("DELETE FROM sync_tombstones WHERE entity = 'goals' AND entity_id = ?").bind(key),
  ]);
  return { key, value, updatedAt };
}

export async function setSettings(env: Env, entries: Record<string, string>): Promise<GoalSetting[]> {
  const t = nowIso();
  const stmts: D1PreparedStatement[] = [];
  for (const [k, v] of Object.entries(entries)) {
    stmts.push(
      env.USER_DB.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).bind(k, v, t),
    );
    stmts.push(env.USER_DB.prepare("DELETE FROM sync_tombstones WHERE entity = 'goals' AND entity_id = ?").bind(k));
  }
  if (stmts.length) await env.USER_DB.batch(stmts);
  return listSettings(env);
}

export async function getGoalsSummary(env: Env, nowDate = new Date()): Promise<GoalsSummary> {
  const [all, streak] = await Promise.all([listSettings(env), computeStreak(env, nowDate)]);
  const settings: Record<string, string> = {};
  let latest: string | null = null;
  for (const s of all) {
    settings[s.key] = s.value;
    if (!latest || s.updatedAt > latest) latest = s.updatedAt;
  }
  const parsed = Number(settings[DAILY_GOAL_KEY]);
  const dailyGoalMinutes = Number.isFinite(parsed) && parsed >= 5 && parsed <= 600 ? Math.round(parsed) : DEFAULT_DAILY_GOAL_MINUTES;
  const todayMinutes = Math.round(streak.todaySeconds / 60);
  return {
    dailyGoalMinutes,
    todaySeconds: streak.todaySeconds,
    todayMinutes,
    goalMetToday: streak.todaySeconds >= dailyGoalMinutes * 60,
    streakDays: streak.current,
    longestStreak: streak.longest,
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

export async function listQueue(env: Env): Promise<QueueItem[]> {
  const { results } = await env.USER_DB.prepare('SELECT * FROM queue ORDER BY position ASC, added_at ASC').all<QueueRowDb>();
  return results.map(toQueueItem);
}

export async function getQueueItem(env: Env, key: string): Promise<QueueItem | null> {
  const r = await env.USER_DB.prepare('SELECT * FROM queue WHERE doc_key = ?').bind(key).first<QueueRowDb>();
  return r ? toQueueItem(r) : null;
}

export async function addToQueue(env: Env, key: string, position?: number): Promise<QueueItem> {
  const existing = await getQueueItem(env, key);
  const t = nowIso();
  if (existing && position === undefined) return existing;
  let pos = position;
  if (pos === undefined) {
    const m = await env.USER_DB.prepare('SELECT coalesce(max(position), -1) AS m FROM queue').first<{ m: number }>();
    pos = Number(m?.m ?? -1) + 1;
  }
  await env.USER_DB.batch([
    env.USER_DB.prepare(
      `INSERT INTO queue (doc_key, position, added_at, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (doc_key) DO UPDATE SET position = excluded.position, updated_at = excluded.updated_at`,
    ).bind(key, pos, existing?.addedAt ?? t, t),
    env.USER_DB.prepare("DELETE FROM sync_tombstones WHERE entity = 'queue' AND entity_id = ?").bind(key),
  ]);
  return { docKey: key, position: pos, addedAt: existing?.addedAt ?? t, updatedAt: t };
}

export async function reorderQueue(env: Env, docKeys: string[]): Promise<QueueItem[]> {
  const cur = await listQueue(env);
  const existing = new Set(cur.map((q) => q.docKey));
  const ordered = docKeys.filter((k) => existing.has(k));
  for (const k of existing) if (!ordered.includes(k)) ordered.push(k);
  const t = nowIso();
  if (ordered.length) {
    await env.USER_DB.batch(
      ordered.map((k, i) => env.USER_DB.prepare('UPDATE queue SET position = ?, updated_at = ? WHERE doc_key = ?').bind(i, t, k)),
    );
  }
  return listQueue(env);
}

export async function removeFromQueue(env: Env, key: string): Promise<boolean> {
  const r = await env.USER_DB.prepare('DELETE FROM queue WHERE doc_key = ?').bind(key).run();
  const ok = (r.meta.changes ?? 0) > 0;
  if (ok) await recordTombstone(env, 'queue', key);
  return ok;
}

// ---------- highlights ----------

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

export async function listHighlights(env: Env, opts: { docKey?: string; limit?: number } = {}): Promise<Highlight[]> {
  const res = opts.docKey
    ? await env.USER_DB.prepare('SELECT * FROM highlights WHERE doc_key = ? ORDER BY page, created_at').bind(opts.docKey).all<HighlightRowDb>()
    : await env.USER_DB.prepare('SELECT * FROM highlights ORDER BY updated_at DESC LIMIT ?').bind(opts.limit ?? 500).all<HighlightRowDb>();
  return res.results.map(toHighlight);
}

export async function countHighlights(env: Env): Promise<number> {
  const r = await env.USER_DB.prepare('SELECT count(*) AS n FROM highlights').first<{ n: number }>();
  return Number(r?.n ?? 0);
}

export async function getHighlight(env: Env, id: string): Promise<Highlight | null> {
  const r = await env.USER_DB.prepare('SELECT * FROM highlights WHERE id = ?').bind(id).first<HighlightRowDb>();
  return r ? toHighlight(r) : null;
}

export async function createHighlight(
  env: Env,
  input: {
    id?: string;
    docKey: string;
    page?: number | null;
    quote: string;
    prefix?: string | null;
    suffix?: string | null;
    note?: string;
    color?: HighlightColor;
  },
): Promise<Highlight> {
  const id = input.id?.trim() || crypto.randomUUID();
  const t = nowIso();
  const color: HighlightColor = input.color && HIGHLIGHT_COLORS.includes(input.color) ? input.color : 'accent';
  await env.USER_DB.batch([
    env.USER_DB.prepare(
      `INSERT INTO highlights (id, doc_key, page, quote, prefix, suffix, note, color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET quote = excluded.quote, prefix = excluded.prefix, suffix = excluded.suffix,
         note = excluded.note, color = excluded.color, updated_at = excluded.updated_at`,
    ).bind(id, input.docKey, input.page ?? null, input.quote, input.prefix ?? null, input.suffix ?? null, input.note ?? '', color, t, t),
    env.USER_DB.prepare("DELETE FROM sync_tombstones WHERE entity = 'highlights' AND entity_id = ?").bind(id),
  ]);
  return (await getHighlight(env, id))!;
}

export async function updateHighlight(
  env: Env,
  id: string,
  patch: { note?: string; color?: HighlightColor; quote?: string },
): Promise<Highlight | null> {
  const cur = await getHighlight(env, id);
  if (!cur) return null;
  const note = patch.note !== undefined ? patch.note : cur.note;
  const color = patch.color !== undefined && HIGHLIGHT_COLORS.includes(patch.color) ? patch.color : cur.color;
  const quote = patch.quote !== undefined ? patch.quote : cur.quote;
  await env.USER_DB.prepare('UPDATE highlights SET quote = ?, note = ?, color = ?, updated_at = ? WHERE id = ?')
    .bind(quote, note, color, nowIso(), id)
    .run();
  return getHighlight(env, id);
}

export async function deleteHighlight(env: Env, id: string): Promise<boolean> {
  const r = await env.USER_DB.prepare('DELETE FROM highlights WHERE id = ?').bind(id).run();
  const ok = (r.meta.changes ?? 0) > 0;
  if (ok) await recordTombstone(env, 'highlights', id);
  return ok;
}

// ---------- cards (SM-2 parity with src/lib/cards.ts) ----------

interface CardRowDb {
  id: string;
  doc_key: string | null;
  front: string;
  back: string;
  ease: number;
  interval_days: number;
  reps: number;
  lapses: number;
  due_at: string;
  last_reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

const toCard = (r: CardRowDb): Card => ({
  id: r.id,
  docKey: r.doc_key,
  front: r.front,
  back: r.back,
  ease: r.ease,
  intervalDays: r.interval_days,
  reps: r.reps,
  lapses: r.lapses,
  dueAt: r.due_at,
  lastReviewedAt: r.last_reviewed_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function parseCardGrade(v: unknown): CardGrade | null {
  if (v === 1 || v === 2 || v === 3 || v === 4) return v;
  if (v === 'again') return 1;
  if (v === 'hard') return 2;
  if (v === 'good') return 3;
  if (v === 'easy') return 4;
  return null;
}

export function scheduleCardSm2(card: Pick<Card, 'ease' | 'intervalDays' | 'reps' | 'lapses'>, grade: CardGrade, now = new Date()) {
  let ease = Math.max(MIN_EASE, card.ease || START_EASE);
  let intervalDays = Math.max(0, card.intervalDays || 0);
  let reps = Math.max(0, card.reps || 0);
  let lapses = Math.max(0, card.lapses || 0);

  if (grade === 1) {
    lapses += 1;
    reps = 0;
    ease = Math.max(MIN_EASE, round2(ease - 0.2));
    intervalDays = round4(AGAIN_MINUTES / 1440);
  } else if (grade === 2) {
    ease = Math.max(MIN_EASE, round2(ease - 0.15));
    intervalDays = reps === 0 ? 1 : Math.max(1, round2(Math.max(intervalDays, 1) * 1.2));
    reps += 1;
  } else if (grade === 3) {
    if (reps === 0) intervalDays = 1;
    else if (reps === 1) intervalDays = 6;
    else intervalDays = Math.max(Math.round(intervalDays) + 1, Math.round(intervalDays * ease));
    reps += 1;
  } else {
    ease = round2(ease + 0.15);
    if (reps === 0) intervalDays = 4;
    else if (reps === 1) intervalDays = 8;
    else {
      const good = Math.max(Math.round(intervalDays) + 1, Math.round(intervalDays * ease));
      intervalDays = Math.max(good + 1, Math.round(intervalDays * ease * 1.3));
    }
    reps += 1;
  }

  const lastReviewedAt = now.toISOString();
  const dueAt = new Date(now.getTime() + intervalDays * DAY_MS).toISOString();
  return { ease, intervalDays, reps, lapses, dueAt, lastReviewedAt };
}

export async function getCard(env: Env, id: string): Promise<Card | null> {
  const r = await env.USER_DB.prepare('SELECT * FROM cards WHERE id = ?').bind(id).first<CardRowDb>();
  return r ? toCard(r) : null;
}

export async function listCards(env: Env, opts: { due?: boolean; docKey?: string; limit?: number; now?: Date } = {}): Promise<Card[]> {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (opts.due) {
    where.push('due_at <= ?');
    args.push((opts.now ?? new Date()).toISOString());
  }
  if (opts.docKey) {
    where.push('doc_key = ?');
    args.push(opts.docKey);
  }
  const sql =
    `SELECT * FROM cards${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ` +
    `ORDER BY ${opts.due ? 'due_at ASC' : 'updated_at DESC'} LIMIT ?`;
  const { results } = await env.USER_DB.prepare(sql)
    .bind(...args, opts.limit ?? 500)
    .all<CardRowDb>();
  return results.map(toCard);
}

export async function countDueCards(_env: Env, _now = new Date()): Promise<number> {
  // Flashcards removed from active UI; keep `cards` table intact without leaking due counts.
  return 0;
}

export async function countCards(env: Env): Promise<number> {
  const r = await env.USER_DB.prepare('SELECT count(*) AS n FROM cards').first<{ n: number }>();
  return Number(r?.n ?? 0);
}

export async function createCard(
  env: Env,
  input: { id?: string; docKey?: string | null; front: string; back: string; dueAt?: string },
): Promise<Card> {
  const id = input.id?.trim() || crypto.randomUUID();
  const t = nowIso();
  const dueAt = input.dueAt ?? t;
  await env.USER_DB.batch([
    env.USER_DB.prepare(
      `INSERT INTO cards (id, doc_key, front, back, ease, interval_days, reps, lapses, due_at, last_reviewed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, NULL, ?, ?)
       ON CONFLICT (id) DO UPDATE SET doc_key = excluded.doc_key, front = excluded.front, back = excluded.back, updated_at = excluded.updated_at`,
    ).bind(id, input.docKey ?? null, input.front, input.back, START_EASE, dueAt, t, t),
    env.USER_DB.prepare("DELETE FROM sync_tombstones WHERE entity = 'cards' AND entity_id = ?").bind(id),
  ]);
  return (await getCard(env, id))!;
}

export async function updateCard(
  env: Env,
  id: string,
  patch: { front?: string; back?: string; docKey?: string | null; grade?: CardGrade },
  now = new Date(),
): Promise<Card | null> {
  const cur = await getCard(env, id);
  if (!cur) return null;
  const front = patch.front !== undefined ? patch.front : cur.front;
  const back = patch.back !== undefined ? patch.back : cur.back;
  const docKey = patch.docKey !== undefined ? patch.docKey : cur.docKey;
  const sched = patch.grade
    ? scheduleCardSm2(cur, patch.grade, now)
    : {
        ease: cur.ease,
        intervalDays: cur.intervalDays,
        reps: cur.reps,
        lapses: cur.lapses,
        dueAt: cur.dueAt,
        lastReviewedAt: cur.lastReviewedAt,
      };
  await env.USER_DB.prepare(
    `UPDATE cards SET doc_key = ?, front = ?, back = ?, ease = ?, interval_days = ?, reps = ?, lapses = ?,
       due_at = ?, last_reviewed_at = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(docKey, front, back, sched.ease, sched.intervalDays, sched.reps, sched.lapses, sched.dueAt, sched.lastReviewedAt, now.toISOString(), id)
    .run();
  return getCard(env, id);
}

export async function createCardsBatch(
  env: Env,
  items: { id?: string; docKey?: string | null; front: string; back: string; dueAt?: string }[],
): Promise<Card[]> {
  if (!items.length) return [];
  const t = nowIso();
  const stmts: D1PreparedStatement[] = [];
  const created: Card[] = [];

  for (const input of items) {
    const id = input.id?.trim() || crypto.randomUUID();
    const dueAt = input.dueAt ?? t;
    const front = input.front.trim();
    const back = input.back.trim();
    const docKey = input.docKey ?? null;
    stmts.push(
      env.USER_DB.prepare(
        `INSERT INTO cards (id, doc_key, front, back, ease, interval_days, reps, lapses, due_at, last_reviewed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, NULL, ?, ?)
         ON CONFLICT (id) DO UPDATE SET doc_key = excluded.doc_key, front = excluded.front, back = excluded.back, updated_at = excluded.updated_at`,
      ).bind(id, docKey, front, back, START_EASE, dueAt, t, t),
    );
    stmts.push(env.USER_DB.prepare("DELETE FROM sync_tombstones WHERE entity = 'cards' AND entity_id = ?").bind(id));
    created.push({
      id,
      docKey,
      front,
      back,
      ease: START_EASE,
      intervalDays: 0,
      reps: 0,
      lapses: 0,
      dueAt,
      lastReviewedAt: null,
      createdAt: t,
      updatedAt: t,
    });
  }

  await env.USER_DB.batch(stmts);
  return created;
}

export async function deleteCard(env: Env, id: string): Promise<boolean> {
  const r = await env.USER_DB.prepare('DELETE FROM cards WHERE id = ?').bind(id).run();
  const ok = (r.meta.changes ?? 0) > 0;
  if (ok) await recordTombstone(env, 'cards', id);
  return ok;
}

// ---------- Sync Pull / Push / Export / Import ----------

export async function pullSyncData(env: Env, since?: string | null): Promise<SyncPullResponse> {
  const serverTime = nowIso();
  const cut = since?.trim() || null;

  const [progR, noteR, bmR, pracR, actR, hlR, cardR, queueR, goalR, tombstones] = await Promise.all([
    cut
      ? env.USER_DB.prepare('SELECT * FROM progress WHERE updated_at > ? ORDER BY updated_at ASC').bind(cut).all<ProgressRowDb>()
      : env.USER_DB.prepare('SELECT * FROM progress ORDER BY updated_at ASC').all<ProgressRowDb>(),
    cut
      ? env.USER_DB.prepare('SELECT * FROM notes WHERE updated_at > ? ORDER BY updated_at ASC').bind(cut).all<NoteRowDb>()
      : env.USER_DB.prepare('SELECT * FROM notes ORDER BY updated_at ASC').all<NoteRowDb>(),
    cut
      ? env.USER_DB.prepare('SELECT * FROM bookmarks WHERE coalesce(updated_at, created_at) > ? ORDER BY coalesce(updated_at, created_at) ASC')
          .bind(cut)
          .all<BookmarkRowDb>()
      : env.USER_DB.prepare('SELECT * FROM bookmarks ORDER BY created_at ASC').all<BookmarkRowDb>(),
    cut
      ? env.USER_DB.prepare('SELECT * FROM practice WHERE updated_at > ? ORDER BY updated_at ASC').bind(cut).all<PracticeRowDb>()
      : env.USER_DB.prepare('SELECT * FROM practice ORDER BY updated_at ASC').all<PracticeRowDb>(),
    cut
      ? env.USER_DB.prepare('SELECT date, seconds, updated_at FROM activity WHERE updated_at > ? ORDER BY date ASC').bind(cut).all<ActivityRowDb>()
      : env.USER_DB.prepare('SELECT date, seconds, updated_at FROM activity ORDER BY date ASC').all<ActivityRowDb>(),
    cut
      ? env.USER_DB.prepare('SELECT * FROM highlights WHERE updated_at > ? ORDER BY updated_at ASC').bind(cut).all<HighlightRowDb>()
      : env.USER_DB.prepare('SELECT * FROM highlights ORDER BY updated_at ASC').all<HighlightRowDb>(),
    cut
      ? env.USER_DB.prepare('SELECT * FROM cards WHERE updated_at > ? ORDER BY updated_at ASC').bind(cut).all<CardRowDb>()
      : env.USER_DB.prepare('SELECT * FROM cards ORDER BY updated_at ASC').all<CardRowDb>(),
    cut
      ? env.USER_DB.prepare('SELECT * FROM queue WHERE updated_at > ? ORDER BY position ASC').bind(cut).all<QueueRowDb>()
      : env.USER_DB.prepare('SELECT * FROM queue ORDER BY position ASC').all<QueueRowDb>(),
    cut
      ? env.USER_DB.prepare('SELECT * FROM settings WHERE updated_at > ? ORDER BY key ASC').bind(cut).all<SettingRowDb>()
      : env.USER_DB.prepare('SELECT * FROM settings ORDER BY key ASC').all<SettingRowDb>(),
    listTombstones(env, cut),
  ]);

  return {
    serverTime,
    since: cut,
    progress: progR.results.map(toProgress),
    notes: noteR.results.map(toNote),
    bookmarks: bmR.results.map(toBookmark),
    practice: pracR.results.map((r) => ({
      problemId: r.problem_id,
      answer: r.answer,
      revealed: r.revealed,
      grades: JSON.parse(r.grades) as Grade[],
      nextReviewAt: r.next_review_at,
      updatedAt: r.updated_at,
      rev: r.rev,
    })),
    activity: actR.results.map((r) => ({ date: r.date, seconds: r.seconds, ...(r.updated_at ? { updatedAt: r.updated_at } : {}) })),
    highlights: hlR.results.map(toHighlight),
    cards: cardR.results.map(toCard),
    queue: queueR.results.map(toQueueItem),
    goals: goalR.results.map(toSetting),
    tombstones,
  };
}

function mergeGrades(a: Grade[], b: Grade[]): Grade[] {
  const byAt = new Map<string, Grade>();
  for (const g of a) byAt.set(`${g.at}|${g.grade}`, g);
  for (const g of b) byAt.set(`${g.at}|${g.grade}`, g);
  return [...byAt.values()].sort((x, y) => x.at.localeCompare(y.at));
}

export async function pushSyncData(
  env: Env,
  payload: SyncPushPayload,
): Promise<{ ok: true; applied: Record<SyncEntity, number>; serverTime: string }> {
  const serverTime = nowIso();
  const applied: Record<SyncEntity, number> = {
    progress: 0,
    notes: 0,
    bookmarks: 0,
    practice: 0,
    activity: 0,
    highlights: 0,
    cards: 0,
    queue: 0,
    goals: 0,
  };

  const isDeletedNewer = async (entity: SyncEntity, entityId: string, incomingUpdatedAt: string): Promise<boolean> => {
    const t = await env.USER_DB.prepare('SELECT deleted_at FROM sync_tombstones WHERE entity = ? AND entity_id = ?')
      .bind(entity, entityId)
      .first<{ deleted_at: string }>();
    if (!t) return false;
    if (t.deleted_at >= incomingUpdatedAt) return true;
    await env.USER_DB.prepare('DELETE FROM sync_tombstones WHERE entity = ? AND entity_id = ?').bind(entity, entityId).run();
    return false;
  };

  // 1. Tombstones
  for (const tb of payload.tombstones ?? []) {
    if (!tb || typeof tb.entity !== 'string' || typeof tb.entityId !== 'string' || typeof tb.deletedAt !== 'string') continue;
    await recordTombstone(env, tb.entity, tb.entityId, tb.deletedAt);
    if (tb.entity === 'highlights') {
      const r = await env.USER_DB.prepare('DELETE FROM highlights WHERE id = ? AND updated_at <= ?').bind(tb.entityId, tb.deletedAt).run();
      if (r.meta.changes) applied.highlights++;
    } else if (tb.entity === 'cards') {
      const r = await env.USER_DB.prepare('DELETE FROM cards WHERE id = ? AND updated_at <= ?').bind(tb.entityId, tb.deletedAt).run();
      if (r.meta.changes) applied.cards++;
    } else if (tb.entity === 'queue') {
      const r = await env.USER_DB.prepare('DELETE FROM queue WHERE doc_key = ? AND updated_at <= ?').bind(tb.entityId, tb.deletedAt).run();
      if (r.meta.changes) applied.queue++;
    } else if (tb.entity === 'notes' && Number.isInteger(Number(tb.entityId))) {
      const r = await env.USER_DB.prepare('DELETE FROM notes WHERE id = ? AND updated_at <= ?').bind(Number(tb.entityId), tb.deletedAt).run();
      if (r.meta.changes) applied.notes++;
    } else if (tb.entity === 'bookmarks' && Number.isInteger(Number(tb.entityId))) {
      const r = await env.USER_DB.prepare('DELETE FROM bookmarks WHERE id = ? AND coalesce(updated_at, created_at) <= ?')
        .bind(Number(tb.entityId), tb.deletedAt)
        .run();
      if (r.meta.changes) applied.bookmarks++;
    }
  }

  // 2. Progress
  for (const p of payload.progress ?? []) {
    if (!p?.docKey || typeof p.updatedAt !== 'string') continue;
    const cur = await env.USER_DB.prepare('SELECT updated_at FROM progress WHERE doc_key = ?').bind(p.docKey).first<{ updated_at: string }>();
    if (cur && cur.updated_at >= p.updatedAt) continue;
    const status = p.status === 'none' || p.status === 'reading' || p.status === 'done' ? p.status : 'reading';
    const scroll = typeof p.position?.scroll === 'number' && p.position.scroll >= 0 && p.position.scroll <= 1 ? p.position.scroll : 0;
    await env.USER_DB.prepare(
      `INSERT INTO progress (doc_key, status, scroll, heading, page, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (doc_key) DO UPDATE SET status = excluded.status, scroll = excluded.scroll, heading = excluded.heading,
         page = excluded.page, updated_at = excluded.updated_at`,
    )
      .bind(p.docKey, status, scroll, p.position?.heading ?? null, p.position?.page ?? null, p.updatedAt)
      .run();
    applied.progress++;
  }

  // 3. Notes
  for (const n of payload.notes ?? []) {
    if (!n?.docKey || typeof n.body !== 'string' || typeof n.updatedAt !== 'string') continue;
    if (n.id !== undefined && (await isDeletedNewer('notes', String(n.id), n.updatedAt))) continue;
    const page = n.page ?? null;
    const cur = await env.USER_DB.prepare('SELECT id, updated_at, rev FROM notes WHERE doc_key = ? AND page IS ? ORDER BY id LIMIT 1')
      .bind(n.docKey, page)
      .first<{ id: number; updated_at: string; rev: number | null }>();
    if (cur) {
      if (cur.updated_at >= n.updatedAt) continue;
      if (n.rev != null && cur.rev != null && n.rev < cur.rev) continue;
      await env.USER_DB.prepare('UPDATE notes SET body = ?, rev = coalesce(?, rev), updated_at = ? WHERE id = ?')
        .bind(n.body, n.rev ?? null, n.updatedAt, cur.id)
        .run();
    } else {
      await env.USER_DB.prepare('INSERT INTO notes (doc_key, page, body, created_at, updated_at, rev) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(n.docKey, page, n.body, n.createdAt || n.updatedAt, n.updatedAt, n.rev ?? null)
        .run();
    }
    applied.notes++;
  }

  // 4. Bookmarks
  for (const b of payload.bookmarks ?? []) {
    if (!b?.docKey) continue;
    const ts = b.updatedAt || b.createdAt || serverTime;
    if (b.id !== undefined && (await isDeletedNewer('bookmarks', String(b.id), ts))) continue;
    const page = b.page ?? null;
    const heading = b.heading ?? null;
    const cur = await env.USER_DB.prepare('SELECT id, label, coalesce(updated_at, created_at) AS u FROM bookmarks WHERE doc_key = ? AND page IS ? AND heading IS ?')
      .bind(b.docKey, page, heading)
      .first<{ id: number; label: string | null; u: string }>();
    if (cur) {
      if (ts > cur.u && b.label !== undefined && b.label !== cur.label) {
        await env.USER_DB.prepare('UPDATE bookmarks SET label = ?, updated_at = ? WHERE id = ?').bind(b.label, ts, cur.id).run();
        applied.bookmarks++;
      }
    } else {
      await env.USER_DB.prepare('INSERT INTO bookmarks (doc_key, page, heading, label, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(b.docKey, page, heading, b.label ?? null, b.createdAt || ts, ts)
        .run();
      applied.bookmarks++;
    }
  }

  // 5. Practice
  for (const pr of payload.practice ?? []) {
    if (!pr?.problemId || typeof pr.updatedAt !== 'string') continue;
    const cur = await env.USER_DB.prepare('SELECT * FROM practice WHERE problem_id = ?').bind(pr.problemId).first<PracticeRowDb>();
    if (cur) {
      const curGrades = JSON.parse(cur.grades) as Grade[];
      const mergedGrades = mergeGrades(curGrades, Array.isArray(pr.grades) ? pr.grades : []);
      const incomingNewer = pr.updatedAt > cur.updated_at && !(pr.rev != null && cur.rev != null && pr.rev < cur.rev);
      const answer = incomingNewer ? pr.answer : cur.answer;
      const revealed = Math.max(cur.revealed, pr.revealed ?? 0);
      const nextReviewAt = incomingNewer ? pr.nextReviewAt : cur.next_review_at;
      const updatedAt = pr.updatedAt > cur.updated_at ? pr.updatedAt : cur.updated_at;
      const rev = incomingNewer ? (pr.rev ?? cur.rev) : cur.rev;
      if (!incomingNewer && revealed === cur.revealed && mergedGrades.length === curGrades.length) continue;
      await env.USER_DB.prepare('UPDATE practice SET answer = ?, revealed = ?, grades = ?, next_review_at = ?, updated_at = ?, rev = ? WHERE problem_id = ?')
        .bind(answer, revealed, JSON.stringify(mergedGrades), nextReviewAt, updatedAt, rev, pr.problemId)
        .run();
    } else {
      await env.USER_DB.prepare('INSERT INTO practice (problem_id, answer, revealed, grades, next_review_at, updated_at, rev) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(pr.problemId, pr.answer ?? '', pr.revealed ?? 0, JSON.stringify(Array.isArray(pr.grades) ? pr.grades : []), pr.nextReviewAt ?? null, pr.updatedAt, pr.rev ?? null)
        .run();
    }
    applied.practice++;
  }

  // 6. Activity
  for (const a of payload.activity ?? []) {
    if (!a?.date || typeof a.seconds !== 'number' || a.seconds < 0) continue;
    const secs = Math.round(a.seconds);
    const cur = await env.USER_DB.prepare('SELECT seconds FROM activity WHERE date = ?').bind(a.date).first<{ seconds: number }>();
    if (cur && cur.seconds >= secs) continue;
    await env.USER_DB.prepare(
      `INSERT INTO activity (date, seconds, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (date) DO UPDATE SET seconds = max(seconds, excluded.seconds), updated_at = excluded.updated_at`,
    )
      .bind(a.date, secs, a.updatedAt || serverTime)
      .run();
    applied.activity++;
  }

  // 7. Highlights
  for (const h of payload.highlights ?? []) {
    if (!h?.id || !h.docKey || typeof h.quote !== 'string' || typeof h.updatedAt !== 'string') continue;
    if (await isDeletedNewer('highlights', h.id, h.updatedAt)) continue;
    const cur = await env.USER_DB.prepare('SELECT updated_at FROM highlights WHERE id = ?').bind(h.id).first<{ updated_at: string }>();
    if (cur && cur.updated_at >= h.updatedAt) continue;
    const color: HighlightColor = HIGHLIGHT_COLORS.includes(h.color) ? h.color : 'accent';
    await env.USER_DB.prepare(
      `INSERT INTO highlights (id, doc_key, page, quote, prefix, suffix, note, color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET doc_key = excluded.doc_key, page = excluded.page, quote = excluded.quote,
         prefix = excluded.prefix, suffix = excluded.suffix, note = excluded.note, color = excluded.color,
         updated_at = excluded.updated_at`,
    )
      .bind(h.id, h.docKey, h.page ?? null, h.quote, h.prefix ?? null, h.suffix ?? null, h.note ?? '', color, h.createdAt || h.updatedAt, h.updatedAt)
      .run();
    applied.highlights++;
  }

  // 8. Cards
  for (const c of payload.cards ?? []) {
    if (!c?.id || typeof c.front !== 'string' || typeof c.back !== 'string' || typeof c.updatedAt !== 'string') continue;
    if (await isDeletedNewer('cards', c.id, c.updatedAt)) continue;
    const cur = await env.USER_DB.prepare('SELECT updated_at FROM cards WHERE id = ?').bind(c.id).first<{ updated_at: string }>();
    if (cur && cur.updated_at >= c.updatedAt) continue;
    await env.USER_DB.prepare(
      `INSERT INTO cards (id, doc_key, front, back, ease, interval_days, reps, lapses, due_at, last_reviewed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET doc_key = excluded.doc_key, front = excluded.front, back = excluded.back,
         ease = excluded.ease, interval_days = excluded.interval_days, reps = excluded.reps, lapses = excluded.lapses,
         due_at = excluded.due_at, last_reviewed_at = excluded.last_reviewed_at, updated_at = excluded.updated_at`,
    )
      .bind(
        c.id,
        c.docKey ?? null,
        c.front,
        c.back,
        typeof c.ease === 'number' ? c.ease : START_EASE,
        typeof c.intervalDays === 'number' ? c.intervalDays : 0,
        typeof c.reps === 'number' ? c.reps : 0,
        typeof c.lapses === 'number' ? c.lapses : 0,
        c.dueAt || c.updatedAt,
        c.lastReviewedAt ?? null,
        c.createdAt || c.updatedAt,
        c.updatedAt,
      )
      .run();
    applied.cards++;
  }

  // 9. Queue
  for (const q of payload.queue ?? []) {
    if (!q?.docKey || typeof q.updatedAt !== 'string') continue;
    if (await isDeletedNewer('queue', q.docKey, q.updatedAt)) continue;
    const cur = await env.USER_DB.prepare('SELECT updated_at FROM queue WHERE doc_key = ?').bind(q.docKey).first<{ updated_at: string }>();
    if (cur && cur.updated_at >= q.updatedAt) continue;
    await env.USER_DB.prepare(
      `INSERT INTO queue (doc_key, position, added_at, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (doc_key) DO UPDATE SET position = excluded.position, updated_at = excluded.updated_at`,
    )
      .bind(q.docKey, typeof q.position === 'number' ? q.position : 0, q.addedAt || q.updatedAt, q.updatedAt)
      .run();
    applied.queue++;
  }

  // 10. Goals / settings
  for (const g of payload.goals ?? []) {
    if (!g?.key || typeof g.value !== 'string' || typeof g.updatedAt !== 'string') continue;
    const cur = await env.USER_DB.prepare('SELECT updated_at FROM settings WHERE key = ?').bind(g.key).first<{ updated_at: string }>();
    if (cur && cur.updated_at >= g.updatedAt) continue;
    await env.USER_DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
      .bind(g.key, g.value, g.updatedAt)
      .run();
    applied.goals++;
  }

  return { ok: true, applied, serverTime };
}

export async function exportSnapshot(env: Env) {
  return {
    version: 1,
    app: 'learn',
    exportedAt: nowIso(),
    data: await pullSyncData(env, null),
  };
}

export async function importSnapshot(env: Env, raw: Record<string, unknown>) {
  const data = (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : raw) as SyncPushPayload;
  return pushSyncData(env, data);
}

// ---------- High-level Cloud Aggregators (exact parity with src/lib/aggregate.ts) ----------

export interface LibraryRow extends Source {
  docCount: number;
  doneCount: number;
  pdfPage: number | null;
  pdfPages: number | null;
  lastOpened: string | null;
  href: string;
}

export type StepStatus = 'none' | 'reading' | 'done';

export interface StepProgress extends PathStep {
  title: string;
  href: string;
  status: StepStatus;
  sourceStatus: Source['status'] | 'unknown';
  done: number;
  total: number;
}

export interface PathProgress {
  id: string;
  title: string;
  steps: StepProgress[];
  done: number;
  total: number;
}

export interface PaperRow {
  id: string;
  title: string;
  year: number | null;
  domain: string;
  sourceStatus: Source['status'];
  status: StepStatus;
  page: number | null;
  pages: number | null;
  href: string;
}

export interface QueueRow {
  docKey: string;
  position: number;
  sourceId: string;
  sourceTitle: string;
  path: string;
  title: string;
  status: ProgressStatus;
  progress: number;
  href: string;
  addedAt: string;
  updatedAt: string;
}

export interface HighlightRow extends Highlight {
  sourceId: string;
  sourceTitle: string;
  path: string;
  docTitle: string;
  href: string;
}

export interface CardRow extends Card {
  sourceId?: string;
  sourceTitle?: string;
  path?: string;
  docTitle?: string;
  href?: string;
}

export interface BookmarkRow {
  id: number;
  docKey: string;
  sourceId: string;
  sourceTitle: string;
  path: string;
  docTitle: string;
  page: number | null;
  heading: string | null;
  label: string | null;
  createdAt: string;
  href: string;
}

export interface NoteRow {
  id: number;
  docKey: string;
  sourceId: string;
  sourceTitle: string;
  path: string;
  docTitle: string;
  page: number | null;
  body: string;
  createdAt: string;
  updatedAt: string;
  href: string;
}

export interface ContinueItem {
  docKey: string;
  sourceId: string;
  sourceTitle: string;
  path: string;
  title: string;
  status: ProgressStatus;
  progress: number;
  position: Position;
  updatedAt: string;
  href: string;
}

export interface DeskData {
  continue: ContinueItem[];
  reviewDue: DueItem[];
  paths: PathProgress[];
  paperOfDay: PaperRow | null;
  activity: Activity[];
  bookmarks: BookmarkRow[];
  doneDocs: number;
  solidProblems: number;
  readPapers: number;
  goals: GoalsSummary;
  dailyGoalMinutes: number;
  todaySeconds: number;
  streakDays: number;
  longestStreak: number;
  queue: QueueRow[];
  dueCardsCount: number;
  totalCardsCount: number;
  highlightsCount: number;
}

const sourceHref = (s: Source) => (s.kind === 'link' ? (s.urls[0] ?? `/s/${s.id}`) : `/s/${s.id}`);

async function loadTocsForKeys(
  env: Env,
  ctx: ExecutionContext | undefined,
  docKeys: string[],
  maxSources = 24,
): Promise<Map<string, SourceTocData>> {
  const sids = [...new Set(docKeys.filter((k) => k.includes(':')).map(sourceOfKey))].slice(0, maxSources);
  const entries = await Promise.all(sids.map(async (id) => [id, await getSourceToc(env, ctx, id)] as const));
  const out = new Map<string, SourceTocData>();
  for (const [id, toc] of entries) if (toc) out.set(id, toc);
  return out;
}

function docTitleFrom(tocs: Map<string, SourceTocData>, sourceId: string, docPath: string): string {
  const doc = tocs.get(sourceId)?.docs.find((d) => d.path === docPath);
  return doc?.title ?? docPath.split('/').pop() ?? docPath;
}

function pdfPagesFrom(tocs: Map<string, SourceTocData>, src: CatalogSource | undefined, docPath: string): number | null {
  const file = splitDocPath(docPath).file;
  const doc = tocs.get(src?.id ?? '')?.docs.find((d) => d.path === file || d.path === docPath);
  return doc?.pages ?? src?.pdfPages ?? null;
}

export async function getLibraryRows(env: Env, catalog: CatalogData): Promise<LibraryRow[]> {
  const rows = await allProgress(env);
  const bySource = new Map<string, Progress[]>();
  for (const r of rows) {
    const sid = sourceOfKey(r.docKey);
    const list = bySource.get(sid);
    if (list) list.push(r);
    else bySource.set(sid, [r]);
  }
  return catalog.sources.map((s) => {
    const list = bySource.get(s.id) ?? [];
    const pdfPage = s.kind === 'file' ? (list.find((r) => r.position.page)?.position.page ?? null) : null;
    return {
      ...s,
      docCount: s.docCount,
      doneCount: list.filter((r) => r.status === 'done').length,
      pdfPage,
      pdfPages: s.kind === 'file' ? s.pdfPages : null,
      lastOpened: list.reduce<string | null>((m, r) => (m && m > r.updatedAt ? m : r.updatedAt), null),
      href: sourceHref(s),
    };
  });
}

function buildStepProgress(
  step: PathStep,
  srcMap: Map<string, CatalogSource>,
  progMap: Map<string, Progress>,
  tocs: Map<string, SourceTocData>,
): StepProgress {
  const src = srcMap.get(step.source);
  const toc = tocs.get(step.source);
  const title = step.title ?? (step.doc ? toc?.docs.find((d) => d.path === step.doc)?.title : undefined) ?? src?.title ?? step.source;
  const base = { ...step, title, sourceStatus: src?.status ?? ('unknown' as const) };
  if (!src) return { ...base, href: `/s/${step.source}`, status: 'none', done: 0, total: 0 };
  if (src.kind === 'link') return { ...base, href: sourceHref(src), status: 'none', done: 0, total: 0 };

  const docs = step.doc
    ? (toc?.docs.filter((d) => d.path === step.doc) ?? null)
    : step.prefix && toc
      ? toc.docs.filter((d) => d.path.startsWith(`${step.prefix}/`) || d.path === `${step.prefix}.md`)
      : null;
  const keys = docs ? docs.map((d) => `${src.id}:${d.path}`) : [...progMap.keys()].filter((k) => sourceOfKey(k) === src.id);
  const rows = keys.map((k) => progMap.get(k)).filter((r): r is Progress => !!r);
  const done = rows.filter((r) => r.status === 'done').length;
  const total = docs ? docs.length : src.docCount;
  const last = rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const first = docs?.[0]?.path ?? step.doc;
  const href = last
    ? resumeHref(src.id, pathOfKey(last.docKey), last.position)
    : first
      ? docHref(src.id, first)
      : `/s/${src.id}`;
  const status: StepStatus = total > 0 && done >= total ? 'done' : rows.length ? 'reading' : 'none';
  return { ...base, href, status, done, total };
}

export async function getPathProgress(env: Env, catalog: CatalogData, id: string, ctx?: ExecutionContext): Promise<PathProgress | null> {
  const p = catalog.paths.find((x) => x.id === id);
  if (!p) return null;
  const [progList, tocs] = await Promise.all([
    allProgress(env),
    loadTocsForKeys(
      env,
      ctx,
      p.steps.filter((s) => s.doc || s.prefix).map((s) => `${s.source}:${s.doc ?? s.prefix}`),
      40,
    ),
  ]);
  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));
  const progMap = new Map(progList.map((r) => [r.docKey, r]));
  const steps = p.steps.map((s) => buildStepProgress(s, srcMap, progMap, tocs));
  return { id: p.id, title: p.title, steps, done: steps.filter((s) => s.status === 'done').length, total: steps.length };
}

export async function getPathsWithProgress(env: Env, catalog: CatalogData, ctx?: ExecutionContext, preloadedProg?: Progress[]): Promise<PathProgress[]> {
  const progList = preloadedProg ?? (await allProgress(env));
  const stepKeys = catalog.paths.flatMap((p) => p.steps.filter((s) => s.doc || s.prefix).map((s) => `${s.source}:${s.doc ?? s.prefix}`));
  const tocs = await loadTocsForKeys(env, ctx, stepKeys, 40);
  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));
  const progMap = new Map(progList.map((r) => [r.docKey, r]));
  return catalog.paths.map((p) => {
    const steps = p.steps.map((s) => buildStepProgress(s, srcMap, progMap, tocs));
    return { id: p.id, title: p.title, steps, done: steps.filter((s) => s.status === 'done').length, total: steps.length };
  });
}

export function computePapers(catalog: CatalogData, progMap: Map<string, Progress>): PaperRow[] {
  return catalog.sources
    .filter((s) => s.domain.startsWith('papers/'))
    .map((s) => {
      const docPath = s.status === 'ok' ? s.firstDocPath : null;
      const key = docPath ? `${s.id}:${docPath}` : null;
      const p = key ? progMap.get(key) : undefined;
      return {
        id: s.id,
        title: s.title,
        year: s.year,
        domain: s.domain,
        sourceStatus: s.status,
        status: (p?.status === 'done' ? 'done' : p ? 'reading' : 'none') as StepStatus,
        page: p?.position.page ?? null,
        pages: s.pdfPages,
        href: docPath ? resumeHref(s.id, docPath, { page: p?.position.page }) : `/s/${s.id}`,
      };
    })
    .sort((a, b) => (a.year ?? 0) - (b.year ?? 0) || a.title.localeCompare(b.title));
}

export async function getPapers(env: Env, catalog: CatalogData): Promise<PaperRow[]> {
  const progList = await allProgress(env);
  return computePapers(catalog, new Map(progList.map((r) => [r.docKey, r])));
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

export function pickPaperOfDay(papers: PaperRow[], date = today()): PaperRow | null {
  const unread = papers.filter((p) => p.sourceStatus === 'ok' && p.status !== 'done');
  return unread.length ? unread[fnv1a(date) % unread.length]! : null;
}

export async function getContinueItems(
  env: Env,
  catalog: CatalogData,
  limit = 8,
  ctx?: ExecutionContext,
  preloadedRecent?: Progress[],
): Promise<ContinueItem[]> {
  const list = preloadedRecent ? preloadedRecent.slice(0, limit) : await recentProgress(env, limit);
  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));
  const tocs = await loadTocsForKeys(env, ctx, list.map((p) => p.docKey));
  return list.map((p): ContinueItem => {
    const sourceId = sourceOfKey(p.docKey);
    const path = pathOfKey(p.docKey);
    const src = srcMap.get(sourceId);
    const total = p.position.page ? pdfPagesFrom(tocs, src, path) : null;
    return {
      docKey: p.docKey,
      sourceId,
      sourceTitle: src?.title ?? sourceId,
      path,
      title: docTitleFrom(tocs, sourceId, path),
      status: p.status,
      progress: p.status === 'done' ? 1 : p.position.page && total ? Math.min(1, p.position.page / total) : p.position.scroll,
      position: p.position,
      updatedAt: p.updatedAt,
      href: resumeHref(sourceId, path, p.position),
    };
  });
}

export async function getQueueRows(
  env: Env,
  catalog: CatalogData,
  ctx?: ExecutionContext,
  preloadedProg?: Map<string, Progress>,
): Promise<QueueRow[]> {
  const items = await listQueue(env);
  if (!items.length) return [];
  const progMap = preloadedProg ?? new Map((await allProgress(env)).map((r) => [r.docKey, r]));
  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));
  const tocs = await loadTocsForKeys(env, ctx, items.map((q) => q.docKey));
  return items.map((q): QueueRow => {
    const sourceId = sourceOfKey(q.docKey);
    const path = pathOfKey(q.docKey);
    const src = srcMap.get(sourceId);
    const p = progMap.get(q.docKey);
    const total = p?.position.page ? pdfPagesFrom(tocs, src, path) : null;
    const prog = p ? (p.status === 'done' ? 1 : p.position.page && total ? Math.min(1, p.position.page / total) : p.position.scroll) : 0;
    return {
      docKey: q.docKey,
      position: q.position,
      sourceId,
      sourceTitle: src?.title ?? sourceId,
      path,
      title: docTitleFrom(tocs, sourceId, path),
      status: p?.status ?? 'none',
      progress: prog,
      href: resumeHref(sourceId, path, p?.position ?? null),
      addedAt: q.addedAt,
      updatedAt: q.updatedAt,
    };
  });
}

export async function getHighlightsRows(
  env: Env,
  catalog: CatalogData,
  opts: { docKey?: string; limit?: number } = {},
  ctx?: ExecutionContext,
): Promise<HighlightRow[]> {
  const list = await listHighlights(env, opts);
  if (!list.length) return [];
  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));
  const tocs = await loadTocsForKeys(env, ctx, list.map((h) => h.docKey));
  return list.map((h) => {
    const sourceId = sourceOfKey(h.docKey);
    const path = pathOfKey(h.docKey);
    return {
      ...h,
      sourceId,
      sourceTitle: srcMap.get(sourceId)?.title ?? sourceId,
      path,
      docTitle: docTitleFrom(tocs, sourceId, path),
      href: resumeHref(sourceId, path, { page: h.page ?? undefined }),
    };
  });
}

export async function getCardsRows(
  env: Env,
  catalog: CatalogData,
  opts: { due?: boolean; docKey?: string; limit?: number } = {},
  ctx?: ExecutionContext,
): Promise<CardRow[]> {
  const list = await listCards(env, opts);
  if (!list.length) return [];
  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));
  const keys = list.map((c) => c.docKey).filter((k): k is string => Boolean(k && k.includes(':')));
  const tocs = await loadTocsForKeys(env, ctx, keys);
  return list.map((c): CardRow => {
    if (!c.docKey || !c.docKey.includes(':')) return c;
    const sourceId = sourceOfKey(c.docKey);
    const path = pathOfKey(c.docKey);
    return {
      ...c,
      sourceId,
      sourceTitle: srcMap.get(sourceId)?.title ?? sourceId,
      path,
      docTitle: docTitleFrom(tocs, sourceId, path),
      href: docHref(sourceId, path),
    };
  });
}

export async function getBookmarksRows(
  env: Env,
  catalog: CatalogData,
  limit = 500,
  ctx?: ExecutionContext,
): Promise<BookmarkRow[]> {
  const list = (await listBookmarks(env)).slice(0, limit);
  if (!list.length) return [];
  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));
  const tocs = await loadTocsForKeys(env, ctx, list.map((b) => b.docKey));
  return list.map((b) => {
    const sourceId = sourceOfKey(b.docKey);
    const path = pathOfKey(b.docKey);
    return {
      id: b.id,
      docKey: b.docKey,
      sourceId,
      sourceTitle: srcMap.get(sourceId)?.title ?? sourceId,
      path,
      docTitle: docTitleFrom(tocs, sourceId, path),
      page: b.page,
      heading: b.heading,
      label: b.label,
      createdAt: b.createdAt,
      href: resumeHref(sourceId, path, { page: b.page ?? undefined, heading: b.heading ?? undefined }),
    };
  });
}

export async function getNotesRows(env: Env, catalog: CatalogData, limit = 500, ctx?: ExecutionContext): Promise<NoteRow[]> {
  const list = await listNotes(env, { limit });
  if (!list.length) return [];
  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));
  const tocs = await loadTocsForKeys(env, ctx, list.map((n) => n.docKey));
  return list.map((n) => {
    const sourceId = sourceOfKey(n.docKey);
    const path = pathOfKey(n.docKey);
    return {
      id: n.id,
      docKey: n.docKey,
      sourceId,
      sourceTitle: srcMap.get(sourceId)?.title ?? sourceId,
      path,
      docTitle: docTitleFrom(tocs, sourceId, path),
      page: n.page,
      body: n.body,
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
      href: resumeHref(sourceId, path, { page: n.page ?? undefined }),
    };
  });
}

export async function getDeskData(env: Env, catalog: CatalogData, ctx?: ExecutionContext): Promise<DeskData> {
  const [progList, pracMap, reviewDue, activity, bookmarks, goals, highlightsCount] = await Promise.all([
    allProgress(env),
    allPractice(env),
    duePractice(env, catalog),
    recentActivity(env, 371),
    getBookmarksRows(env, catalog, 6, ctx),
    getGoalsSummary(env),
    countHighlights(env),
  ]);

  const progMap = new Map(progList.map((r) => [r.docKey, r]));
  const [cont, queue, paths] = await Promise.all([
    getContinueItems(env, catalog, 8, ctx, progList),
    getQueueRows(env, catalog, ctx, progMap),
    getPathsWithProgress(env, catalog, ctx, progList),
  ]);

  const papers = computePapers(catalog, progMap);
  let doneDocs = 0;
  for (const r of progList) if (r.status === 'done') doneDocs++;
  let solidProblems = 0;
  for (const st of pracMap.values()) if (st.status === 'solid') solidProblems++;
  const readPapers = papers.filter((p) => p.status === 'done').length;

  return {
    continue: cont,
    reviewDue,
    paths,
    paperOfDay: pickPaperOfDay(papers),
    activity,
    bookmarks,
    doneDocs,
    solidProblems,
    readPapers,
    goals,
    dailyGoalMinutes: goals.dailyGoalMinutes,
    todaySeconds: goals.todaySeconds,
    streakDays: goals.streakDays,
    longestStreak: goals.longestStreak,
    queue,
    dueCardsCount: 0,
    totalCardsCount: 0,
    highlightsCount,
  };
}

// ---------- AI Study Buddy Persistent Threads & Messages ----------

export interface AiToolTraceEntry {
  id: string;
  name: string;
  label: string;
  count: number;
  summary: string;
}

export interface AiCitationItem {
  index: number;
  sourceId: string;
  sourceTitle: string;
  title: string;
  heading?: string;
  page?: number;
  href: string;
  external?: boolean;
}

export interface AiThread {
  id: string;
  title: string;
  scopeType: string;
  scopeKey: string | null;
  model: string | null;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AiMessage {
  id: string;
  threadId: string;
  role: 'user' | 'assistant';
  content: string;
  model: string | null;
  mode: string | null;
  toolTrace: AiToolTraceEntry[];
  citations: AiCitationItem[];
  createdAt: string;
}

interface AiThreadRowDb {
  id: string;
  title: string;
  scope_type: string;
  scope_key: string | null;
  model: string | null;
  pinned: number;
  created_at: string;
  updated_at: string;
}

interface AiMessageRowDb {
  id: string;
  thread_id: string;
  role: 'user' | 'assistant';
  content: string;
  model: string | null;
  mode: string | null;
  tool_trace: string | null;
  citations: string | null;
  created_at: string;
}

const toAiThread = (r: AiThreadRowDb): AiThread => ({
  id: r.id,
  title: r.title,
  scopeType: r.scope_type,
  scopeKey: r.scope_key,
  model: r.model,
  pinned: Boolean(r.pinned),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

function safeJsonArray<T>(raw: string | null): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

const toAiMessage = (r: AiMessageRowDb): AiMessage => ({
  id: r.id,
  threadId: r.thread_id,
  role: r.role,
  content: r.content,
  model: r.model,
  mode: r.mode,
  toolTrace: safeJsonArray<AiToolTraceEntry>(r.tool_trace),
  citations: safeJsonArray<AiCitationItem>(r.citations),
  createdAt: r.created_at,
});

let aiTablesReady = false;

export interface AiTaskFile {
  id: string;
  threadId: string;
  path: string;
  language: string;
  content: string;
  source: 'agent' | 'user' | string;
  createdAt: string;
  updatedAt: string;
}

interface AiTaskFileRowDb {
  id: string;
  thread_id: string;
  path: string;
  language: string;
  content: string;
  source: string;
  created_at: string;
  updated_at: string;
}

const toAiTaskFile = (r: AiTaskFileRowDb): AiTaskFile => ({
  id: r.id,
  threadId: r.thread_id,
  path: r.path,
  language: r.language,
  content: r.content,
  source: r.source,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export async function ensureAiTables(env: Env): Promise<void> {
  if (aiTablesReady) return;
  await env.USER_DB.batch([
    env.USER_DB.prepare(
      `CREATE TABLE IF NOT EXISTS ai_threads (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        scope_type TEXT NOT NULL DEFAULT 'library',
        scope_key TEXT,
        model TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    ),
    env.USER_DB.prepare('CREATE INDEX IF NOT EXISTS ai_threads_updated ON ai_threads (pinned DESC, updated_at DESC)'),
    env.USER_DB.prepare('CREATE INDEX IF NOT EXISTS ai_threads_scope ON ai_threads (scope_key, updated_at DESC)'),
    env.USER_DB.prepare(
      `CREATE TABLE IF NOT EXISTS ai_messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        model TEXT,
        mode TEXT,
        tool_trace TEXT,
        citations TEXT,
        created_at TEXT NOT NULL
      )`,
    ),
    env.USER_DB.prepare('CREATE INDEX IF NOT EXISTS ai_messages_thread ON ai_messages (thread_id, created_at ASC)'),
    env.USER_DB.prepare(
      `CREATE TABLE IF NOT EXISTS ai_task_files (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        path TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'text',
        content TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'agent',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    ),
    env.USER_DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS ai_task_files_thread_path ON ai_task_files (thread_id, path)'),
    env.USER_DB.prepare('CREATE INDEX IF NOT EXISTS ai_task_files_thread ON ai_task_files (thread_id, updated_at DESC)'),
  ]);
  aiTablesReady = true;
}

export async function listAiTaskFiles(env: Env, threadId: string): Promise<AiTaskFile[]> {
  await ensureAiTables(env);
  const res = await env.USER_DB.prepare('SELECT * FROM ai_task_files WHERE thread_id = ? ORDER BY updated_at DESC LIMIT 60')
    .bind(threadId)
    .all<AiTaskFileRowDb>();
  return res.results.map(toAiTaskFile);
}

export async function upsertAiTaskFile(
  env: Env,
  input: { threadId: string; path: string; language?: string; content: string; source?: 'agent' | 'user' },
): Promise<AiTaskFile> {
  await ensureAiTables(env);
  const cleanPath = input.path.trim().replace(/^\/+/, '').replace(/\\/g, '/').slice(0, 180) || 'untitled.txt';
  const ext = cleanPath.split('.').pop()?.toLowerCase() ?? '';
  const inferredLang =
    input.language?.trim() ||
    ({
      py: 'python',
      cpp: 'cpp',
      cc: 'cpp',
      h: 'cpp',
      hpp: 'cpp',
      java: 'java',
      ts: 'typescript',
      tsx: 'typescript',
      js: 'javascript',
      html: 'html',
      css: 'css',
      json: 'json',
      sql: 'sql',
      md: 'markdown',
      svg: 'svg',
      sh: 'bash',
    }[ext] ??
      'text');
  const source = input.source === 'user' ? 'user' : 'agent';
  const now = nowIso();
  const existing = await env.USER_DB.prepare('SELECT * FROM ai_task_files WHERE thread_id = ? AND path = ?')
    .bind(input.threadId, cleanPath)
    .first<AiTaskFileRowDb>();

  if (existing) {
    await env.USER_DB.prepare('UPDATE ai_task_files SET language = ?, content = ?, source = ?, updated_at = ? WHERE id = ?')
      .bind(inferredLang, input.content, source, now, existing.id)
      .run();
    return {
      id: existing.id,
      threadId: input.threadId,
      path: cleanPath,
      language: inferredLang,
      content: input.content,
      source,
      createdAt: existing.created_at,
      updatedAt: now,
    };
  }

  const id = crypto.randomUUID();
  await env.USER_DB.prepare(
    'INSERT INTO ai_task_files (id, thread_id, path, language, content, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, input.threadId, cleanPath, inferredLang, input.content, source, now, now)
    .run();
  return {
    id,
    threadId: input.threadId,
    path: cleanPath,
    language: inferredLang,
    content: input.content,
    source,
    createdAt: now,
    updatedAt: now,
  };
}

export async function deleteAiTaskFile(env: Env, id: string): Promise<boolean> {
  await ensureAiTables(env);
  const res = await env.USER_DB.prepare('DELETE FROM ai_task_files WHERE id = ?').bind(id).run();
  return (res.meta.changes ?? 0) > 0;
}

export async function listAiThreads(env: Env, opts: { scopeKey?: string; limit?: number } = {}): Promise<AiThread[]> {
  await ensureAiTables(env);
  const limit = Math.min(100, Math.max(1, opts.limit ?? 40));
  const res = opts.scopeKey
    ? await env.USER_DB.prepare('SELECT * FROM ai_threads WHERE scope_key = ? ORDER BY pinned DESC, updated_at DESC LIMIT ?')
        .bind(opts.scopeKey, limit)
        .all<AiThreadRowDb>()
    : await env.USER_DB.prepare('SELECT * FROM ai_threads ORDER BY pinned DESC, updated_at DESC LIMIT ?').bind(limit).all<AiThreadRowDb>();
  return res.results.map(toAiThread);
}

export async function getAiThreadWithMessages(
  env: Env,
  id: string,
): Promise<{ thread: AiThread; messages: AiMessage[]; files: AiTaskFile[] } | null> {
  await ensureAiTables(env);
  const [tRow, mRes, fRes] = await Promise.all([
    env.USER_DB.prepare('SELECT * FROM ai_threads WHERE id = ?').bind(id).first<AiThreadRowDb>(),
    env.USER_DB.prepare('SELECT * FROM ai_messages WHERE thread_id = ? ORDER BY created_at ASC LIMIT 200').bind(id).all<AiMessageRowDb>(),
    env.USER_DB.prepare('SELECT * FROM ai_task_files WHERE thread_id = ? ORDER BY updated_at DESC LIMIT 60').bind(id).all<AiTaskFileRowDb>(),
  ]);
  if (!tRow) return null;
  return {
    thread: toAiThread(tRow),
    messages: mRes.results.map(toAiMessage),
    files: fRes.results.map(toAiTaskFile),
  };
}

export async function createAiThread(
  env: Env,
  input: { id?: string; title?: string; scopeType?: string; scopeKey?: string | null; model?: string | null },
): Promise<AiThread> {
  await ensureAiTables(env);
  const id = input.id?.trim() || crypto.randomUUID();
  const t = nowIso();
  const title = (input.title?.trim() || 'New conversation').slice(0, 140);
  const scopeType = (input.scopeType?.trim() || 'library').slice(0, 40);
  const scopeKey = input.scopeKey?.trim() || null;
  const model = input.model?.trim() || null;
  await env.USER_DB.prepare(
    'INSERT INTO ai_threads (id, title, scope_type, scope_key, model, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
  )
    .bind(id, title, scopeType, scopeKey, model, t, t)
    .run();
  return { id, title, scopeType, scopeKey, model, pinned: false, createdAt: t, updatedAt: t };
}

export async function updateAiThread(
  env: Env,
  id: string,
  patch: { title?: string; pinned?: boolean; model?: string | null },
): Promise<AiThread | null> {
  await ensureAiTables(env);
  const cur = await env.USER_DB.prepare('SELECT * FROM ai_threads WHERE id = ?').bind(id).first<AiThreadRowDb>();
  if (!cur) return null;
  const title = patch.title !== undefined ? patch.title.trim().slice(0, 140) || cur.title : cur.title;
  const pinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : cur.pinned;
  const model = patch.model !== undefined ? patch.model : cur.model;
  const updatedAt = nowIso();
  await env.USER_DB.prepare('UPDATE ai_threads SET title = ?, pinned = ?, model = ?, updated_at = ? WHERE id = ?')
    .bind(title, pinned, model, updatedAt, id)
    .run();
  return toAiThread({ ...cur, title, pinned, model, updated_at: updatedAt });
}

export async function deleteAiThread(env: Env, id: string): Promise<boolean> {
  await ensureAiTables(env);
  const [, , res] = await env.USER_DB.batch([
    env.USER_DB.prepare('DELETE FROM ai_task_files WHERE thread_id = ?').bind(id),
    env.USER_DB.prepare('DELETE FROM ai_messages WHERE thread_id = ?').bind(id),
    env.USER_DB.prepare('DELETE FROM ai_threads WHERE id = ?').bind(id),
  ]);
  return (res?.meta.changes ?? 0) > 0;
}

export async function appendAiMessage(
  env: Env,
  input: {
    id?: string;
    threadId: string;
    role: 'user' | 'assistant';
    content: string;
    model?: string | null;
    mode?: string | null;
    toolTrace?: AiToolTraceEntry[];
    citations?: AiCitationItem[];
  },
): Promise<AiMessage> {
  await ensureAiTables(env);
  const id = input.id?.trim() || crypto.randomUUID();
  const createdAt = nowIso();
  const toolTraceJson = input.toolTrace?.length ? JSON.stringify(input.toolTrace) : null;
  const citationsJson = input.citations?.length ? JSON.stringify(input.citations) : null;

  await env.USER_DB.batch([
    env.USER_DB.prepare(
      'INSERT INTO ai_messages (id, thread_id, role, content, model, mode, tool_trace, citations, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, input.threadId, input.role, input.content, input.model ?? null, input.mode ?? null, toolTraceJson, citationsJson, createdAt),
    env.USER_DB.prepare('UPDATE ai_threads SET updated_at = ?, model = coalesce(?, model) WHERE id = ?').bind(
      createdAt,
      input.model ?? null,
      input.threadId,
    ),
  ]);

  return {
    id,
    threadId: input.threadId,
    role: input.role,
    content: input.content,
    model: input.model ?? null,
    mode: input.mode ?? null,
    toolTrace: input.toolTrace ?? [],
    citations: input.citations ?? [],
    createdAt,
  };
}

// ---------- DSA Progress, Submissions & Problem Blind Rubric Grades ----------

export interface DsaProgressRow {
  problemId: string;
  status: 'solved' | 'attempted' | string;
  bestLang: string | null;
  bestRuntimeMs: number | null;
  bestMemoryKb: number | null;
  solvedAt: string | null;
  updatedAt: string;
}

export interface DsaSubmissionRow {
  id: string;
  problemId: string;
  language: string;
  code: string;
  verdict: string;
  passedCount: number;
  totalCount: number;
  runtimeMs: number | null;
  memoryKb: number | null;
  createdAt: string;
}

export interface ProblemGradeRow {
  id: string;
  problemId: string;
  kind: 'design' | 'dsa' | string;
  score: number;
  report: Record<string, unknown>;
  createdAt: string;
}

let dsaTablesReady = false;

export async function ensureDsaAndGradeTables(env: Env): Promise<void> {
  if ((env.USER_DB as unknown as { __isGuestStub?: boolean }).__isGuestStub) return;
  if (dsaTablesReady) return;
  await env.USER_DB.batch([
    env.USER_DB.prepare(
      `CREATE TABLE IF NOT EXISTS dsa_progress (
        problem_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        best_lang TEXT,
        best_runtime_ms INTEGER,
        best_memory_kb INTEGER,
        solved_at TEXT,
        updated_at TEXT NOT NULL
      )`,
    ),
    env.USER_DB.prepare(
      `CREATE TABLE IF NOT EXISTS dsa_submissions (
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
      )`,
    ),
    env.USER_DB.prepare('CREATE INDEX IF NOT EXISTS dsa_submissions_problem ON dsa_submissions (problem_id, created_at DESC)'),
    env.USER_DB.prepare('CREATE INDEX IF NOT EXISTS dsa_submissions_problem_lang ON dsa_submissions (problem_id, language, created_at DESC)'),
    env.USER_DB.prepare(
      `CREATE TABLE IF NOT EXISTS problem_grades (
        id TEXT PRIMARY KEY,
        problem_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        score INTEGER NOT NULL,
        report_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
    ),
    env.USER_DB.prepare('CREATE INDEX IF NOT EXISTS problem_grades_problem ON problem_grades (problem_id, kind, created_at DESC)'),
  ]);
  dsaTablesReady = true;
}

export async function listDsaProgress(env: Env): Promise<Map<string, DsaProgressRow>> {
  await ensureDsaAndGradeTables(env);
  const { results } = await env.USER_DB.prepare('SELECT * FROM dsa_progress').all<{
    problem_id: string;
    status: string;
    best_lang: string | null;
    best_runtime_ms: number | null;
    best_memory_kb: number | null;
    solved_at: string | null;
    updated_at: string;
  }>();
  const map = new Map<string, DsaProgressRow>();
  for (const r of results) {
    map.set(r.problem_id, {
      problemId: r.problem_id,
      status: r.status,
      bestLang: r.best_lang,
      bestRuntimeMs: r.best_runtime_ms,
      bestMemoryKb: r.best_memory_kb,
      solvedAt: r.solved_at,
      updatedAt: r.updated_at,
    });
  }
  return map;
}

export async function getLatestDsaCodeByLang(env: Env, problemId: string): Promise<Record<string, string>> {
  await ensureDsaAndGradeTables(env);
  const { results } = await env.USER_DB.prepare(
    'SELECT language, code FROM dsa_submissions WHERE problem_id = ? ORDER BY created_at DESC LIMIT 30',
  )
    .bind(problemId)
    .all<{ language: string; code: string }>();
  const out: Record<string, string> = {};
  for (const r of results) {
    if (!out[r.language]) out[r.language] = r.code;
  }
  return out;
}

export async function listDsaSubmissions(env: Env, problemId: string, limit = 15): Promise<DsaSubmissionRow[]> {
  await ensureDsaAndGradeTables(env);
  const { results } = await env.USER_DB.prepare(
    'SELECT * FROM dsa_submissions WHERE problem_id = ? ORDER BY created_at DESC LIMIT ?',
  )
    .bind(problemId, Math.min(50, Math.max(1, limit)))
    .all<{
      id: string;
      problem_id: string;
      language: string;
      code: string;
      verdict: string;
      passed_count: number;
      total_count: number;
      runtime_ms: number | null;
      memory_kb: number | null;
      created_at: string;
    }>();
  return results.map((r) => ({
    id: r.id,
    problemId: r.problem_id,
    language: r.language,
    code: r.code,
    verdict: r.verdict,
    passedCount: r.passed_count,
    totalCount: r.total_count,
    runtimeMs: r.runtime_ms,
    memoryKb: r.memory_kb,
    createdAt: r.created_at,
  }));
}

export async function recordDsaSubmission(
  env: Env,
  input: {
    problemId: string;
    language: string;
    code: string;
    verdict: string;
    passedCount: number;
    totalCount: number;
    runtimeMs: number | null;
    memoryKb: number | null;
  },
): Promise<{ submission: DsaSubmissionRow; progress: DsaProgressRow }> {
  await ensureDsaAndGradeTables(env);
  const id = crypto.randomUUID();
  const now = nowIso();
  const accepted = input.verdict === 'Accepted';

  const cur = await env.USER_DB.prepare('SELECT * FROM dsa_progress WHERE problem_id = ?')
    .bind(input.problemId)
    .first<{
      problem_id: string;
      status: string;
      best_lang: string | null;
      best_runtime_ms: number | null;
      best_memory_kb: number | null;
      solved_at: string | null;
      updated_at: string;
    }>();

  const nextStatus = accepted || cur?.status === 'solved' ? 'solved' : 'attempted';
  const solvedAt = cur?.solved_at ?? (accepted ? now : null);
  let bestLang = cur?.best_lang ?? null;
  let bestRuntimeMs = cur?.best_runtime_ms ?? null;
  let bestMemoryKb = cur?.best_memory_kb ?? null;

  if (accepted) {
    const isFaster =
      bestRuntimeMs === null ||
      (input.runtimeMs !== null && input.runtimeMs < bestRuntimeMs);
    if (isFaster || !bestLang) {
      bestLang = input.language;
      if (input.runtimeMs !== null) bestRuntimeMs = input.runtimeMs;
      if (input.memoryKb !== null) bestMemoryKb = input.memoryKb;
    }
  }

  await env.USER_DB.batch([
    env.USER_DB.prepare(
      'INSERT INTO dsa_submissions (id, problem_id, language, code, verdict, passed_count, total_count, runtime_ms, memory_kb, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      id,
      input.problemId,
      input.language,
      input.code,
      input.verdict,
      input.passedCount,
      input.totalCount,
      input.runtimeMs,
      input.memoryKb,
      now,
    ),
    env.USER_DB.prepare(
      `INSERT INTO dsa_progress (problem_id, status, best_lang, best_runtime_ms, best_memory_kb, solved_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (problem_id) DO UPDATE SET
         status = excluded.status,
         best_lang = excluded.best_lang,
         best_runtime_ms = excluded.best_runtime_ms,
         best_memory_kb = excluded.best_memory_kb,
         solved_at = excluded.solved_at,
         updated_at = excluded.updated_at`,
    ).bind(input.problemId, nextStatus, bestLang, bestRuntimeMs, bestMemoryKb, solvedAt, now),
  ]);

  return {
    submission: {
      id,
      problemId: input.problemId,
      language: input.language,
      code: input.code,
      verdict: input.verdict,
      passedCount: input.passedCount,
      totalCount: input.totalCount,
      runtimeMs: input.runtimeMs,
      memoryKb: input.memoryKb,
      createdAt: now,
    },
    progress: {
      problemId: input.problemId,
      status: nextStatus,
      bestLang,
      bestRuntimeMs,
      bestMemoryKb,
      solvedAt,
      updatedAt: now,
    },
  };
}

export async function saveProblemGrade(
  env: Env,
  input: { problemId: string; kind: 'design' | 'dsa'; score: number; report: Record<string, unknown> },
): Promise<ProblemGradeRow> {
  await ensureDsaAndGradeTables(env);
  const id = crypto.randomUUID();
  const now = nowIso();
  const score = Math.max(0, Math.min(100, Math.round(input.score)));
  await env.USER_DB.prepare(
    'INSERT INTO problem_grades (id, problem_id, kind, score, report_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(id, input.problemId, input.kind, score, JSON.stringify(input.report), now)
    .run();
  return { id, problemId: input.problemId, kind: input.kind, score, report: input.report, createdAt: now };
}

export async function getLatestProblemGrade(
  env: Env,
  problemId: string,
  kind?: string,
): Promise<ProblemGradeRow | null> {
  await ensureDsaAndGradeTables(env);
  const row = kind
    ? await env.USER_DB.prepare('SELECT * FROM problem_grades WHERE problem_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 1')
        .bind(problemId, kind)
        .first<{ id: string; problem_id: string; kind: string; score: number; report_json: string; created_at: string }>()
    : await env.USER_DB.prepare('SELECT * FROM problem_grades WHERE problem_id = ? ORDER BY created_at DESC LIMIT 1')
        .bind(problemId)
        .first<{ id: string; problem_id: string; kind: string; score: number; report_json: string; created_at: string }>();
  if (!row) return null;
  let report: Record<string, unknown> = {};
  try {
    report = JSON.parse(row.report_json) as Record<string, unknown>;
  } catch {}
  return {
    id: row.id,
    problemId: row.problem_id,
    kind: row.kind,
    score: row.score,
    report,
    createdAt: row.created_at,
  };
}

// ---------- The Daily Bugle (10-Day Rolling Editions) ----------

export interface BugleEditionDbRow {
  edition_date: string;
  status: string;
  edition_json: string;
  item_count: number;
  sources_meta: string;
  created_at: string;
  updated_at: string;
}

let bugleTablesReady = false;

export async function ensureBugleTables(env: Env): Promise<void> {
  if ((env.USER_DB as unknown as { __isGuestStub?: boolean }).__isGuestStub) return;
  if (bugleTablesReady) return;
  await env.USER_DB.batch([
    env.USER_DB.prepare(
      `CREATE TABLE IF NOT EXISTS bugle_editions (
        edition_date TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'ready',
        edition_json TEXT NOT NULL,
        item_count INTEGER NOT NULL DEFAULT 0,
        sources_meta TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    ),
    env.USER_DB.prepare('CREATE INDEX IF NOT EXISTS bugle_editions_date ON bugle_editions (edition_date DESC)'),
  ]);
  bugleTablesReady = true;
}

export async function pruneExpiredBugleEditions(env: Env): Promise<number> {
  await ensureBugleTables(env);
  const res = await env.USER_DB.prepare(
    "DELETE FROM bugle_editions WHERE edition_date < date('now', '+7 hours', '-9 days')",
  ).run();
  return Number(res.meta.changes ?? 0);
}

export async function saveBugleEditionRow(
  env: Env,
  input: {
    editionDate: string;
    status?: string;
    editionJson: string;
    itemCount: number;
    sourcesMeta: string;
  },
): Promise<void> {
  await ensureBugleTables(env);
  const now = nowIso();
  await env.USER_DB.batch([
    env.USER_DB.prepare(
      `INSERT INTO bugle_editions (edition_date, status, edition_json, item_count, sources_meta, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (edition_date) DO UPDATE SET
         status = excluded.status,
         edition_json = excluded.edition_json,
         item_count = excluded.item_count,
         sources_meta = excluded.sources_meta,
         updated_at = excluded.updated_at`,
    ).bind(
      input.editionDate,
      input.status ?? 'ready',
      input.editionJson,
      input.itemCount,
      input.sourcesMeta,
      now,
      now,
    ),
    env.USER_DB.prepare("DELETE FROM bugle_editions WHERE edition_date < date('now', '+7 hours', '-9 days')"),
  ]);
}

export async function getBugleEditionRow(env: Env, editionDate?: string | null): Promise<BugleEditionDbRow | null> {
  await pruneExpiredBugleEditions(env);
  if (editionDate && /^\d{4}-\d{2}-\d{2}$/.test(editionDate)) {
    return env.USER_DB.prepare('SELECT * FROM bugle_editions WHERE edition_date = ?')
      .bind(editionDate)
      .first<BugleEditionDbRow>();
  }
  return env.USER_DB.prepare('SELECT * FROM bugle_editions ORDER BY edition_date DESC LIMIT 1').first<BugleEditionDbRow>();
}

export async function listBugleArchiveRows(env: Env): Promise<BugleEditionDbRow[]> {
  await pruneExpiredBugleEditions(env);
  const { results } = await env.USER_DB.prepare(
    'SELECT * FROM bugle_editions ORDER BY edition_date DESC LIMIT 10',
  ).all<BugleEditionDbRow>();
  return results;
}

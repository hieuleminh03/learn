import { countCards, countDueCards, listCards } from './cards';
import { getPaths, type PathStep } from './curation';
import { docHref, getDoc, getDocs, splitDocPath } from './docs';
import { indexDb } from './indexdb';
import { duePractice, practiceStates, type DueItem } from './practice';
import { getSource, getSources } from './registry';
import type { Activity, Card, GoalsSummary, Highlight, Position, ProgressStatus, Source } from './types';
import {
  countHighlights,
  getGoalsSummary,
  listBookmarks,
  listHighlights,
  listNotes,
  listQueue,
  recentActivity,
  recentProgress,
  today,
  userDb,
} from './userdb';

// ---------- shared lookups (cheap: one query each, cached for a second) ----------

interface ProgressRow {
  doc_key: string;
  status: ProgressStatus;
  scroll: number;
  heading: string | null;
  page: number | null;
  updated_at: string;
}

let snap: { at: number; counts: Map<string, number>; pages: Map<string, number>; progress: Map<string, ProgressRow> } | null = null;

/** Stored doc counts and PDF page counts from index.db, and all progress rows from user.db. */
function snapshot() {
  if (snap && Date.now() - snap.at < 1000) return snap;
  const idx = indexDb();
  const counts = new Map((idx.prepare('SELECT source_id, count(*) AS n FROM docs GROUP BY source_id').all() as { source_id: string; n: number }[]).map((r) => [r.source_id, r.n]));
  const pages = new Map(
    (idx.prepare('SELECT source_id, file, pages FROM files WHERE pages IS NOT NULL').all() as { source_id: string; file: string; pages: number }[]).map((r) => [`${r.source_id}:${r.file}`, r.pages]),
  );
  const progress = new Map((userDb().prepare('SELECT * FROM progress').all() as unknown as ProgressRow[]).map((r) => [r.doc_key, r]));
  snap = { at: Date.now(), counts, pages, progress };
  return snap;
}

export function invalidateSnapshot(): void {
  snap = null;
}

const sourceOfKey = (key: string) => key.slice(0, key.indexOf(':'));
const pathOfKey = (key: string) => key.slice(key.indexOf(':') + 1);

/** Reader URL that resumes a doc: `?page=N` for PDFs, `#heading` otherwise. */
export function resumeHref(sourceId: string, path: string, position?: Partial<Position> | null): string {
  if (position?.page) return `${docHref(sourceId, path)}?page=${position.page}`;
  return docHref(sourceId, path, position?.heading ?? undefined);
}

/** Where a source opens: its overview, or the original site for link-only sources. */
const sourceHref = (s: Source) => (s.kind === 'link' ? (s.urls[0] ?? `/s/${s.id}`) : `/s/${s.id}`);

// ---------- library ----------

export interface LibraryRow extends Source {
  docCount: number;
  doneCount: number;
  /** Single-PDF sources: the saved page and the page count (null until indexed / opened). */
  pdfPage: number | null;
  pdfPages: number | null;
  lastOpened: string | null;
  href: string;
}

/** Every source with counts from index.db and progress from user.db; never builds a doc registry. */
export function getLibraryRows(): LibraryRow[] {
  const { counts, pages, progress } = snapshot();
  const bySource = new Map<string, ProgressRow[]>();
  for (const r of progress.values()) {
    const sid = sourceOfKey(r.doc_key);
    bySource.set(sid, [...(bySource.get(sid) ?? []), r]);
  }
  return getSources().map((s) => {
    const rows = bySource.get(s.id) ?? [];
    let pdfPage: number | null = null;
    let pdfPages: number | null = null;
    if (s.kind === 'file') {
      const key = [...pages.keys()].find((k) => k.startsWith(`${s.id}:`));
      pdfPages = key ? pages.get(key)! : null;
      pdfPage = rows.find((r) => r.page)?.page ?? null;
    }
    return {
      ...s,
      docCount: counts.get(s.id) ?? 0,
      doneCount: rows.filter((r) => r.status === 'done').length,
      pdfPage,
      pdfPages,
      lastOpened: rows.reduce<string | null>((m, r) => (m && m > r.updated_at ? m : r.updated_at), null),
      href: sourceHref(s),
    };
  });
}

// ---------- paths ----------

export type StepStatus = 'none' | 'reading' | 'done';

export interface StepProgress extends PathStep {
  title: string;
  href: string;
  /** Progress status of the step; `sourceStatus` is the download status. */
  status: StepStatus;
  sourceStatus: Source['status'] | 'unknown';
  done: number;
  total: number;
}

export interface PathProgress {
  id: string;
  title: string;
  steps: StepProgress[];
  /** Steps done / step count. */
  done: number;
  total: number;
}

function stepProgress(step: PathStep): StepProgress {
  const src = getSource(step.source);
  const { progress } = snapshot();
  const title = step.title ?? (step.doc ? getDoc(step.source, step.doc)?.title : undefined) ?? src?.title ?? step.source;
  const base = { ...step, title, sourceStatus: src?.status ?? ('unknown' as const) };
  if (!src) return { ...base, href: `/s/${step.source}`, status: 'none', done: 0, total: 0 };
  if (src.kind === 'link') return { ...base, href: sourceHref(src), status: 'none', done: 0, total: 0 };
  // Docs in scope: one doc, a path prefix, or the whole source.
  const docs = step.doc
    ? getDocs(src.id).filter((d) => d.path === step.doc)
    : step.prefix
      ? getDocs(src.id).filter((d) => d.path.startsWith(`${step.prefix}/`) || d.path === `${step.prefix}.md`)
      : null;
  const keys = docs ? docs.map((d) => `${src.id}:${d.path}`) : [...progress.keys()].filter((k) => sourceOfKey(k) === src.id);
  const rows = keys.map((k) => progress.get(k)).filter((r): r is ProgressRow => !!r);
  const done = rows.filter((r) => r.status === 'done').length;
  const total = docs ? docs.length : (snapshot().counts.get(src.id) ?? 0);
  const last = rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
  const first = docs?.[0]?.path ?? step.doc;
  const href = last
    ? resumeHref(src.id, pathOfKey(last.doc_key), { page: last.page ?? undefined, heading: last.heading ?? undefined })
    : first
      ? docHref(src.id, first)
      : `/s/${src.id}`;
  const status: StepStatus = total > 0 && done >= total ? 'done' : rows.length ? 'reading' : 'none';
  return { ...base, href, status, done, total };
}

export function getPathProgress(id: string): PathProgress | null {
  const p = getPaths().find((x) => x.id === id);
  if (!p) return null;
  const steps = p.steps.map(stepProgress);
  return { id: p.id, title: p.title, steps, done: steps.filter((s) => s.status === 'done').length, total: steps.length };
}

export function getPathsWithProgress(): PathProgress[] {
  return getPaths().map((p) => getPathProgress(p.id)!);
}

// ---------- papers ----------

export interface PaperRow {
  id: string;
  title: string;
  year: number | null;
  /** `papers/systems` or `papers/ml`. */
  domain: string;
  /** Download status of the source. */
  sourceStatus: Source['status'];
  /** Reading status. */
  status: StepStatus;
  page: number | null;
  pages: number | null;
  href: string;
}

export function getPapers(): PaperRow[] {
  const { pages, progress } = snapshot();
  return getSources()
    .filter((s) => s.domain.startsWith('papers/'))
    .map((s) => {
      const doc = s.status === 'ok' ? getDocs(s.id)[0] : undefined;
      const key = doc ? `${s.id}:${doc.path}` : null;
      const p = key ? progress.get(key) : undefined;
      return {
        id: s.id,
        title: s.title,
        year: s.year,
        domain: s.domain,
        sourceStatus: s.status,
        status: (p?.status === 'done' ? 'done' : p ? 'reading' : 'none') as StepStatus,
        page: p?.page ?? null,
        pages: key ? (pages.get(key) ?? null) : null,
        href: doc ? resumeHref(s.id, doc.path, { page: p?.page ?? undefined }) : `/s/${s.id}`,
      };
    })
    .sort((a, b) => (a.year ?? 0) - (b.year ?? 0) || a.title.localeCompare(b.title));
}

// ---------- queue, highlights & cards ----------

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

export function getQueueRows(): QueueRow[] {
  const { pages, progress } = snapshot();
  return listQueue().map((q): QueueRow => {
    const sourceId = sourceOfKey(q.docKey);
    const path = pathOfKey(q.docKey);
    const p = progress.get(q.docKey);
    const total = p?.page ? pages.get(`${sourceId}:${splitDocPath(path).file}`) : undefined;
    const prog = p ? (p.status === 'done' ? 1 : p.page && total ? Math.min(1, p.page / total) : p.scroll) : 0;
    return {
      docKey: q.docKey,
      position: q.position,
      sourceId,
      sourceTitle: getSource(sourceId)?.title ?? sourceId,
      path,
      title: getDoc(sourceId, path)?.title ?? path.split('/').pop() ?? path,
      status: p?.status ?? 'none',
      progress: prog,
      href: resumeHref(sourceId, path, p ? { page: p.page ?? undefined, heading: p.heading ?? undefined } : null),
      addedAt: q.addedAt,
      updatedAt: q.updatedAt,
    };
  });
}

export interface HighlightRow extends Highlight {
  sourceId: string;
  sourceTitle: string;
  path: string;
  docTitle: string;
  href: string;
}

export function enrichHighlight(h: Highlight): HighlightRow {
  const sourceId = sourceOfKey(h.docKey);
  const path = pathOfKey(h.docKey);
  return {
    ...h,
    sourceId,
    sourceTitle: getSource(sourceId)?.title ?? sourceId,
    path,
    docTitle: getDoc(sourceId, path)?.title ?? path.split('/').pop() ?? path,
    href: resumeHref(sourceId, path, { page: h.page ?? undefined }),
  };
}

export function getHighlightsList(opts: { docKey?: string; limit?: number } = {}): HighlightRow[] {
  return listHighlights(opts).map(enrichHighlight);
}

export interface CardRow extends Card {
  sourceId?: string;
  sourceTitle?: string;
  path?: string;
  docTitle?: string;
  href?: string;
}

export function enrichCard(c: Card): CardRow {
  if (!c.docKey || !c.docKey.includes(':')) return c;
  const sourceId = sourceOfKey(c.docKey);
  const path = pathOfKey(c.docKey);
  return {
    ...c,
    sourceId,
    sourceTitle: getSource(sourceId)?.title ?? sourceId,
    path,
    docTitle: getDoc(sourceId, path)?.title ?? path.split('/').pop() ?? path,
    href: docHref(sourceId, path),
  };
}

export function getCardsList(opts: { due?: boolean; docKey?: string; limit?: number } = {}): CardRow[] {
  return listCards(opts).map(enrichCard);
}

// ---------- desk ----------

export interface ContinueItem {
  docKey: string;
  sourceId: string;
  sourceTitle: string;
  path: string;
  title: string;
  status: ProgressStatus;
  /** 0–1: scroll position, or page / pages for PDFs. */
  progress: number;
  position: Position;
  updatedAt: string;
  href: string;
}

export interface Desk {
  continue: ContinueItem[];
  reviewDue: DueItem[];
  paths: PathProgress[];
  paperOfDay: PaperRow | null;
  activity: Activity[];
  bookmarks: BookmarkRow[];
  doneDocs: number;
  solidProblems: number;
  readPapers: number;
  // Daily learning additions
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

/** FNV-1a, for a stable pick from a date string. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/** Deterministic for the date: the same unread, downloaded paper all day. */
export function paperOfDay(date = today()): PaperRow | null {
  const unread = getPapers().filter((p) => p.sourceStatus === 'ok' && p.status !== 'done');
  return unread.length ? unread[hash(date) % unread.length]! : null;
}

export function getContinueItems(limit = 8): ContinueItem[] {
  const { pages } = snapshot();
  return recentProgress(limit).map((p): ContinueItem => {
    const sourceId = sourceOfKey(p.docKey);
    const path = pathOfKey(p.docKey);
    const total = p.position.page ? pages.get(`${sourceId}:${splitDocPath(path).file}`) : undefined;
    return {
      docKey: p.docKey,
      sourceId,
      sourceTitle: getSource(sourceId)?.title ?? sourceId,
      path,
      title: getDoc(sourceId, path)?.title ?? path.split('/').pop() ?? path,
      status: p.status,
      progress: p.status === 'done' ? 1 : p.position.page && total ? Math.min(1, p.position.page / total) : p.position.scroll,
      position: p.position,
      updatedAt: p.updatedAt,
      href: resumeHref(sourceId, path, p.position),
    };
  });
}

export function getDesk(): Desk {
  const { progress } = snapshot();
  const items = getContinueItems(8);
  let doneDocs = 0;
  for (const r of progress.values()) if (r.status === 'done') doneDocs++;
  let solidProblems = 0;
  for (const st of practiceStates().values()) if (st.status === 'solid') solidProblems++;
  const readPapers = getPapers().filter((p) => p.status === 'done').length;
  const goals = getGoalsSummary();
  return {
    continue: items,
    reviewDue: duePractice(),
    paths: getPathsWithProgress(),
    paperOfDay: paperOfDay(),
    activity: recentActivity(371),
    bookmarks: getBookmarksList(6),
    doneDocs,
    solidProblems,
    readPapers,
    goals,
    dailyGoalMinutes: goals.dailyGoalMinutes,
    todaySeconds: goals.todaySeconds,
    streakDays: goals.streakDays,
    longestStreak: goals.longestStreak,
    queue: getQueueRows(),
    dueCardsCount: countDueCards(),
    totalCardsCount: countCards(),
    highlightsCount: countHighlights(),
  };
}

// ---------- bookmarks & notes ----------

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

export function getBookmarksList(limit = 500): BookmarkRow[] {
  return listBookmarks()
    .slice(0, limit)
    .map((b) => {
      const sourceId = sourceOfKey(b.docKey);
      const path = pathOfKey(b.docKey);
      return {
        ...b,
        sourceId,
        sourceTitle: getSource(sourceId)?.title ?? sourceId,
        path,
        docTitle: getDoc(sourceId, path)?.title ?? path.split('/').pop() ?? path,
        href: resumeHref(sourceId, path, { page: b.page ?? undefined, heading: b.heading ?? undefined }),
      };
    });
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

export function getNotesList(limit = 500): NoteRow[] {
  return listNotes({ limit }).map((n) => {
    const sourceId = sourceOfKey(n.docKey);
    const path = pathOfKey(n.docKey);
    return {
      ...n,
      sourceId,
      sourceTitle: getSource(sourceId)?.title ?? sourceId,
      path,
      docTitle: getDoc(sourceId, path)?.title ?? path.split('/').pop() ?? path,
      href: resumeHref(sourceId, path, { page: n.page ?? undefined }),
    };
  });
}

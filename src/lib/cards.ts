import crypto from 'node:crypto';
import type { Card, CardGrade } from './types';
import { clearTombstone, recordTombstone, userDb } from './userdb';

const DAY_MS = 86_400_000;
const AGAIN_MINUTES = 10;
const MIN_EASE = 1.3;
const DEFAULT_EASE = 2.5;

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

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

function toCard(r: CardRowDb): Card {
  return {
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
  };
}

/** Normalizes numeric (1|2|3|4) or string ('again'|'hard'|'good'|'easy') grades. */
export function parseCardGrade(v: unknown): CardGrade | null {
  if (v === 1 || v === 2 || v === 3 || v === 4) return v;
  if (v === 'again') return 1;
  if (v === 'hard') return 2;
  if (v === 'good') return 3;
  if (v === 'easy') return 4;
  return null;
}

export interface Sm2Result {
  ease: number;
  intervalDays: number;
  reps: number;
  lapses: number;
  dueAt: string;
  lastReviewedAt: string;
}

/**
 * Standard SM-2 spaced repetition with 4 grades:
 * - 1 (Again): lapses +1, reps -> 0, ease -0.20 (min 1.3), re-queue in 10 minutes.
 * - 2 (Hard):  ease -0.15 (min 1.3), 1 day on first rep else max(1, interval * 1.2), reps +1.
 * - 3 (Good):  ease unchanged, 1d -> 6d -> round(interval * ease), reps +1.
 * - 4 (Easy):  ease +0.15, 4d -> 8d -> max(good + 1, round(interval * ease * 1.3)), reps +1.
 */
export function scheduleCardSm2(
  card: Pick<Card, 'ease' | 'intervalDays' | 'reps' | 'lapses'>,
  grade: CardGrade,
  now = new Date(),
): Sm2Result {
  let ease = Math.max(MIN_EASE, card.ease || DEFAULT_EASE);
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

export function previewCardIntervals(card: Pick<Card, 'ease' | 'intervalDays' | 'reps' | 'lapses'>): Record<CardGrade, number> {
  const ref = new Date(0);
  return {
    1: scheduleCardSm2(card, 1, ref).intervalDays,
    2: scheduleCardSm2(card, 2, ref).intervalDays,
    3: scheduleCardSm2(card, 3, ref).intervalDays,
    4: scheduleCardSm2(card, 4, ref).intervalDays,
  };
}

export function getCard(id: string): Card | null {
  const r = userDb().prepare('SELECT * FROM cards WHERE id = ?').get(id) as CardRowDb | undefined;
  return r ? toCard(r) : null;
}

export function listCards(opts: { due?: boolean; docKey?: string; limit?: number; now?: Date } = {}): Card[] {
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
  const rows = userDb()
    .prepare(sql)
    .all(...args, opts.limit ?? 500) as unknown as CardRowDb[];
  return rows.map(toCard);
}

export function countDueCards(now = new Date()): number {
  return (userDb().prepare('SELECT count(*) AS n FROM cards WHERE due_at <= ?').get(now.toISOString()) as { n: number }).n;
}

export function countCards(): number {
  return (userDb().prepare('SELECT count(*) AS n FROM cards').get() as { n: number }).n;
}

export function createCard(input: { id?: string; docKey?: string | null; front: string; back: string; dueAt?: string }): Card {
  const id = input.id?.trim() || crypto.randomUUID();
  const t = new Date().toISOString();
  const dueAt = input.dueAt ?? t;
  userDb()
    .prepare(
      `INSERT INTO cards (id, doc_key, front, back, ease, interval_days, reps, lapses, due_at, last_reviewed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, NULL, ?, ?)
       ON CONFLICT (id) DO UPDATE SET doc_key = excluded.doc_key, front = excluded.front, back = excluded.back, updated_at = excluded.updated_at`,
    )
    .run(id, input.docKey ?? null, input.front, input.back, DEFAULT_EASE, dueAt, t, t);
  clearTombstone('cards', id);
  return getCard(id)!;
}

export function updateCard(
  id: string,
  patch: { front?: string; back?: string; docKey?: string | null; grade?: CardGrade },
  now = new Date(),
): Card | null {
  const cur = getCard(id);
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
  userDb()
    .prepare(
      `UPDATE cards SET doc_key = ?, front = ?, back = ?, ease = ?, interval_days = ?, reps = ?, lapses = ?,
         due_at = ?, last_reviewed_at = ?, updated_at = ? WHERE id = ?`,
    )
    .run(docKey, front, back, sched.ease, sched.intervalDays, sched.reps, sched.lapses, sched.dueAt, sched.lastReviewedAt, now.toISOString(), id);
  return getCard(id);
}

export function deleteCard(id: string): boolean {
  const ok = Number(userDb().prepare('DELETE FROM cards WHERE id = ?').run(id).changes) > 0;
  if (ok) recordTombstone('cards', id);
  return ok;
}

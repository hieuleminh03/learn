import { getProblems, type ProblemCategory } from './problems';
import type { Grade } from './types';
import { userDb } from './userdb';

export type GradeName = Grade['grade'];
export const GRADES: GradeName[] = ['again', 'hard', 'good', 'easy'];
export type PracticeStatus = 'new' | 'attempted' | 'solid';

export interface PracticeState {
  id: string;
  answer: string;
  /** Reveal steps shown so far. */
  revealed: number;
  /** Grades, oldest first, each with the interval (days) and ease it produced. */
  history: Grade[];
  nextReviewAt: string | null;
  status: PracticeStatus;
  updatedAt: string | null;
  /** The client revision of the last answer saved with one. */
  rev: number | null;
}

export interface DueItem {
  id: string;
  title: string;
  category: ProblemCategory;
  nextReviewAt: string;
  status: PracticeStatus;
}

const DAY = 86_400_000;
const START_EASE = 2.5;
const MIN_EASE = 1.3;

/**
 * SM-2-lite. Ease starts at 2.5 (never below 1.3); `reps` counts successful reviews in a row.
 * - again: 1 day; ease −0.20; reps reset to 0.
 * - hard:  max(1, previous interval × 1.2) days (1 day the first time); ease −0.15.
 * - good:  1 day at first; once reps ≥ 1, max(3, previous interval × ease) on the second success and
 *          previous interval × ease after that, so `good` never schedules sooner than the last interval.
 * - easy:  4 days the first time, else previous interval × ease × 1.3, and always at least a day more
 *          than `good` would give; ease +0.15.
 * Intervals are rounded to whole days; the next review is the grade time plus the interval.
 */
export function schedule(history: Pick<Grade, 'grade'>[], grade: GradeName): { interval: number; ease: number } {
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
  return { interval, ease: Math.round(ease * 100) / 100 };
}

function statusOf(answer: string, revealed: number, history: Grade[]): PracticeStatus {
  const last2 = history.slice(-2);
  if (last2.length === 2 && last2.every((g) => g.grade === 'good' || g.grade === 'easy')) return 'solid';
  return answer.trim() || revealed > 0 || history.length ? 'attempted' : 'new';
}

interface Row {
  problem_id: string;
  answer: string;
  revealed: number;
  grades: string;
  next_review_at: string | null;
  updated_at: string;
  rev: number | null;
}

function toState(id: string, r: Row | undefined): PracticeState {
  const history = r ? (JSON.parse(r.grades) as Grade[]) : [];
  const answer = r?.answer ?? '';
  const revealed = r?.revealed ?? 0;
  return {
    id,
    answer,
    revealed,
    history,
    nextReviewAt: r?.next_review_at ?? null,
    status: statusOf(answer, revealed, history),
    updatedAt: r?.updated_at ?? null,
    rev: r?.rev ?? null,
  };
}

export function getPractice(id: string): PracticeState {
  return toState(id, userDb().prepare('SELECT * FROM practice WHERE problem_id = ?').get(id) as Row | undefined);
}

/**
 * Saves an answer and/or reveal count, and schedules the next review when a grade is given. An answer sent
 * with a `rev` lower than the stored one is an older save arriving late: it is dropped (a grade or reveal in
 * the same request still applies) and the state comes back marked `stale`.
 */
export function savePractice(
  id: string,
  patch: { answer?: string; revealed?: number; grade?: GradeName; rev?: number | null },
  now = new Date(),
): PracticeState & { stale?: true } {
  const cur = getPractice(id);
  const stale = patch.answer !== undefined && patch.rev != null && cur.rev !== null && patch.rev < cur.rev;
  if (stale) {
    if (!patch.grade && (patch.revealed ?? 0) <= cur.revealed) return { ...cur, stale: true };
    patch = { ...patch, answer: undefined };
  }
  const rev = patch.answer !== undefined && patch.rev != null ? patch.rev : cur.rev;
  const history = [...cur.history];
  let next = cur.nextReviewAt;
  if (patch.grade) {
    const { interval, ease } = schedule(history, patch.grade);
    history.push({ grade: patch.grade, at: now.toISOString(), interval, ease });
    next = new Date(now.getTime() + interval * DAY).toISOString();
  }
  userDb()
    .prepare(
      `INSERT INTO practice (problem_id, answer, revealed, grades, next_review_at, updated_at, rev) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (problem_id) DO UPDATE SET answer = excluded.answer, revealed = excluded.revealed, grades = excluded.grades,
         next_review_at = excluded.next_review_at, updated_at = excluded.updated_at, rev = excluded.rev`,
    )
    .run(id, patch.answer ?? cur.answer, Math.max(cur.revealed, patch.revealed ?? 0), JSON.stringify(history), next, now.toISOString(), rev);
  const state = getPractice(id);
  return stale ? { ...state, stale: true } : state;
}

/** Problems whose next review is due (at or before `now`), soonest first. */
export function duePractice(now = new Date()): DueItem[] {
  const rows = userDb()
    .prepare('SELECT * FROM practice WHERE next_review_at IS NOT NULL AND next_review_at <= ? ORDER BY next_review_at')
    .all(now.toISOString()) as unknown as Row[];
  const problems = new Map(getProblems().map((p) => [p.id, p]));
  return rows.flatMap((r): DueItem[] => {
    const p = problems.get(r.problem_id);
    const s = toState(r.problem_id, r);
    return p ? [{ id: p.id, title: p.title, category: p.category, nextReviewAt: r.next_review_at!, status: s.status }] : [];
  });
}

/** Status and next review of every practiced problem, by id. */
export function practiceStates(): Map<string, PracticeState> {
  const rows = userDb().prepare('SELECT * FROM practice').all() as unknown as Row[];
  return new Map(rows.map((r) => [r.problem_id, toState(r.problem_id, r)]));
}

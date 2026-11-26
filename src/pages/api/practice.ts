import type { APIRoute } from 'astro';
import { fail, isInt, json, readJson } from '../../lib/api';
import { duePractice, getPractice, GRADES, savePractice, type GradeName } from '../../lib/practice';
import { problemDefs } from '../../lib/problems';
import { notifySyncChange } from '../../lib/sync';

const known = (id: unknown): id is string => typeof id === 'string' && problemDefs().some((p) => p.id === id);

/** `?id=` -> `{ answer, revealed, history, nextReviewAt, status }` · `?due=1` -> problems due for review. */
export const GET: APIRoute = ({ url }) => {
  if (url.searchParams.get('due')) return json(duePractice());
  const id = url.searchParams.get('id');
  return known(id) ? json(getPractice(id)) : fail(404, 'unknown problem');
};

/**
 * `{ id, answer?, revealed?, grade?: again|hard|good|easy, rev? }`; a grade schedules the next review (SM-2-lite).
 * `rev` is the client revision of the answer: one older than the stored rev is ignored (`stale: true`).
 */
export const POST: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  if (!known(b.id)) return fail(404, 'unknown problem');
  if (b.answer !== undefined && (typeof b.answer !== 'string' || b.answer.length > 1_000_000)) return fail(400, 'answer must be a string');
  if (b.revealed !== undefined && !(isInt(b.revealed) && b.revealed >= 0)) return fail(400, 'revealed must be a non-negative integer');
  if (b.grade !== undefined && !GRADES.includes(b.grade as GradeName)) return fail(400, `grade must be one of ${GRADES.join(', ')}`);
  if (b.rev !== undefined && b.rev !== null && !(typeof b.rev === 'number' && Number.isFinite(b.rev))) return fail(400, 'rev must be a number');
  const saved = savePractice(b.id, {
    answer: b.answer as string | undefined,
    revealed: b.revealed as number | undefined,
    grade: b.grade as GradeName | undefined,
    rev: b.rev as number | null | undefined,
  });
  notifySyncChange('practice', 'upsert', b.id);
  return json(saved);
};

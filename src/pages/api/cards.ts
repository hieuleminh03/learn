import type { APIRoute } from 'astro';
import { enrichCard, getCardsList } from '../../lib/aggregate';
import { fail, intParam, isDocKey, json, readJson } from '../../lib/api';
import { createCard, deleteCard, getCard, parseCardGrade, updateCard } from '../../lib/cards';
import { notifySyncChange } from '../../lib/sync';

const MAX_TEXT = 50_000;

/** `?id=` one card · `?due=1` due cards (soonest first) · `?docKey=` cards for a doc · else all cards. */
export const GET: APIRoute = ({ url }) => {
  const id = url.searchParams.get('id');
  if (id !== null) {
    const c = getCard(id);
    return c ? json(enrichCard(c)) : fail(404, 'card not found');
  }
  const due = url.searchParams.get('due') === '1' || url.searchParams.get('due') === 'true';
  const docKey = url.searchParams.get('docKey');
  if (docKey !== null && !isDocKey(docKey)) return fail(400, 'invalid docKey');
  const limit = intParam(url.searchParams.get('limit'), 1, 5000, 500);
  return json(getCardsList({ due, docKey: docKey ?? undefined, limit }));
};

/** Create `{ id?, docKey?, front, back, dueAt? }`. */
export const POST: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  if (b.docKey !== undefined && b.docKey !== null && !isDocKey(b.docKey)) return fail(400, 'invalid docKey');
  if (typeof b.front !== 'string' || !b.front.trim() || b.front.length > MAX_TEXT) return fail(400, 'front must be a non-empty string');
  if (typeof b.back !== 'string' || !b.back.trim() || b.back.length > MAX_TEXT) return fail(400, 'back must be a non-empty string');
  if (b.id !== undefined && (typeof b.id !== 'string' || b.id.length > 128)) return fail(400, 'invalid id');
  if (b.dueAt !== undefined && typeof b.dueAt !== 'string') return fail(400, 'dueAt must be an ISO string');

  const card = createCard({
    id: b.id as string | undefined,
    docKey: (b.docKey as string | null | undefined) ?? null,
    front: b.front.trim(),
    back: b.back.trim(),
    dueAt: b.dueAt as string | undefined,
  });
  notifySyncChange('cards', 'upsert', card.id);
  return json(enrichCard(card), 201);
};

/** Update content and/or grade SM-2 `{ id, front?, back?, docKey?, grade?: 1|2|3|4 }`. */
const update: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  if (typeof b.id !== 'string' || !b.id.trim()) return fail(400, 'id is required');
  if (b.docKey !== undefined && b.docKey !== null && !isDocKey(b.docKey)) return fail(400, 'invalid docKey');
  if (b.front !== undefined && (typeof b.front !== 'string' || !b.front.trim() || b.front.length > MAX_TEXT)) return fail(400, 'invalid front');
  if (b.back !== undefined && (typeof b.back !== 'string' || !b.back.trim() || b.back.length > MAX_TEXT)) return fail(400, 'invalid back');

  let grade = undefined;
  if (b.grade !== undefined) {
    const g = parseCardGrade(b.grade);
    if (!g) return fail(400, 'grade must be 1 (again), 2 (hard), 3 (good), or 4 (easy)');
    grade = g;
  }

  const card = updateCard(b.id, {
    front: typeof b.front === 'string' ? b.front.trim() : undefined,
    back: typeof b.back === 'string' ? b.back.trim() : undefined,
    docKey: b.docKey !== undefined ? ((b.docKey as string | null) ?? null) : undefined,
    grade,
  });
  if (!card) return fail(404, 'card not found');
  notifySyncChange('cards', 'upsert', card.id);
  return json(enrichCard(card));
};

export const PATCH = update;
export const PUT = update;

/** `?id=` */
export const DELETE: APIRoute = ({ url }) => {
  const id = url.searchParams.get('id')?.trim();
  if (!id) return fail(400, 'id is required');
  if (!deleteCard(id)) return fail(404, 'card not found');
  notifySyncChange('cards', 'delete', id);
  return new Response(null, { status: 204 });
};

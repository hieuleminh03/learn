import type { APIRoute } from 'astro';
import { fail, intParam, isDocKey, isInt, json, readJson } from '../../lib/api';
import { notifySyncChange } from '../../lib/sync';
import { deleteNote, getNote, listNotes, updateNote, upsertNote } from '../../lib/userdb';

const MAX_BODY = 1_000_000;
/** `rev`, the optional client revision of a save, must be a finite number when given. */
const badRev = (rev: unknown) => rev !== undefined && rev !== null && !(typeof rev === 'number' && Number.isFinite(rev));

/** `?id=` one note · `?docKey=` notes of a doc (by page, then creation) · else the latest `?limit=N`. */
export const GET: APIRoute = ({ url }) => {
  const id = url.searchParams.get('id');
  if (id !== null) {
    const note = getNote(Number(id));
    return note ? json(note) : fail(404, 'note not found');
  }
  const docKey = url.searchParams.get('docKey');
  if (docKey !== null) return isDocKey(docKey) ? json(listNotes({ docKey })) : fail(400, 'invalid docKey');
  return json(listNotes({ limit: intParam(url.searchParams.get('limit'), 1, 5000, 500) }));
};

/**
 * Save `{ docKey, body, page?, rev? }`: one note per doc (page null) or per PDF page; 201 when created, 200 when
 * updated, or 200 with the stored note and `stale: true` when `rev` is older than the stored one.
 */
export const POST: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  if (!isDocKey(b.docKey)) return fail(400, 'invalid docKey');
  if (typeof b.body !== 'string' || b.body.length > MAX_BODY) return fail(400, 'body must be a string');
  if (b.page !== undefined && b.page !== null && !(isInt(b.page) && b.page >= 1)) return fail(400, 'page must be a positive integer');
  if (badRev(b.rev)) return fail(400, 'rev must be a number');
  const { note, created } = upsertNote(b.docKey, b.body, (b.page as number | null | undefined) ?? null, (b.rev as number | null | undefined) ?? null);
  if (!note.stale) notifySyncChange('notes', 'upsert', String(note.id));
  return json(note, created ? 201 : 200);
};

/** Update `{ id, body, rev? }` (`rev` as in POST). */
const update: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  if (!isInt(b.id)) return fail(400, 'id must be an integer');
  if (typeof b.body !== 'string' || b.body.length > MAX_BODY) return fail(400, 'body must be a string');
  if (badRev(b.rev)) return fail(400, 'rev must be a number');
  const note = updateNote(b.id, b.body, (b.rev as number | null | undefined) ?? null);
  if (note && !note.stale) notifySyncChange('notes', 'upsert', String(note.id));
  return note ? json(note) : fail(404, 'note not found');
};
export const PUT = update;
export const PATCH = update;

/** `?id=` */
export const DELETE: APIRoute = ({ url }) => {
  const id = Number(url.searchParams.get('id'));
  if (!Number.isInteger(id)) return fail(400, 'id must be an integer');
  if (!deleteNote(id)) return fail(404, 'note not found');
  notifySyncChange('notes', 'delete', String(id));
  return new Response(null, { status: 204 });
};

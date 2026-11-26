import type { APIRoute } from 'astro';
import { fail, isDocKey, isInt, json, readJson } from '../../lib/api';
import { notifySyncChange } from '../../lib/sync';
import { addBookmark, deleteBookmark, listBookmarks } from '../../lib/userdb';

/** `?docKey=` bookmarks of a doc · else all, newest first. */
export const GET: APIRoute = ({ url }) => {
  const docKey = url.searchParams.get('docKey');
  if (docKey !== null && !isDocKey(docKey)) return fail(400, 'invalid docKey');
  return json(listBookmarks(docKey ?? undefined));
};

/** Add `{ docKey, page?, heading?, label? }`; an existing doc/page/heading bookmark is returned as is. */
export const POST: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  if (!isDocKey(b.docKey)) return fail(400, 'invalid docKey');
  if (b.page !== undefined && b.page !== null && !(isInt(b.page) && b.page >= 1)) return fail(400, 'page must be a positive integer');
  for (const k of ['heading', 'label'] as const) {
    if (b[k] !== undefined && b[k] !== null && typeof b[k] !== 'string') return fail(400, `${k} must be a string`);
  }
  const bookmark = addBookmark(
    b.docKey,
    (b.page as number | null | undefined) ?? null,
    (b.heading as string | null | undefined) ?? null,
    (b.label as string | null | undefined) ?? null,
  );
  notifySyncChange('bookmarks', 'upsert', String(bookmark.id));
  return json(bookmark, 201);
};

/** `?id=` */
export const DELETE: APIRoute = ({ url }) => {
  const id = Number(url.searchParams.get('id'));
  if (!Number.isInteger(id)) return fail(400, 'id must be an integer');
  if (!deleteBookmark(id)) return fail(404, 'bookmark not found');
  notifySyncChange('bookmarks', 'delete', String(id));
  return new Response(null, { status: 204 });
};

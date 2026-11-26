import type { APIRoute } from 'astro';
import { getQueueRows } from '../../lib/aggregate';
import { fail, isDocKey, isInt, json, readJson } from '../../lib/api';
import { notifySyncChange } from '../../lib/sync';
import { addToQueue, removeFromQueue, reorderQueue } from '../../lib/userdb';

/** Enriched reading queue ordered by position. */
export const GET: APIRoute = () => json(getQueueRows());

/** Pin `{ docKey, position? }` to today's reading queue. */
export const POST: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  if (!isDocKey(b.docKey)) return fail(400, 'invalid docKey');
  if (b.position !== undefined && (!isInt(b.position) || b.position < 0)) return fail(400, 'position must be a non-negative integer');
  addToQueue(b.docKey, b.position as number | undefined);
  notifySyncChange('queue', 'upsert', b.docKey);
  const row = getQueueRows().find((r) => r.docKey === b.docKey);
  return json(row ?? { docKey: b.docKey }, 201);
};

/** Reorder `{ docKeys: string[] }` (or `{ order: string[] }`). */
export const PATCH: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  const list = b.docKeys ?? b.order;
  if (!Array.isArray(list) || !list.every((k) => isDocKey(k))) return fail(400, 'docKeys must be an array of docKeys');
  reorderQueue(list);
  notifySyncChange('queue', 'upsert');
  return json(getQueueRows());
};

/** Remove `?docKey=` from reading queue. */
export const DELETE: APIRoute = ({ url }) => {
  const docKey = url.searchParams.get('docKey');
  if (!isDocKey(docKey)) return fail(400, 'invalid docKey');
  const ok = removeFromQueue(docKey);
  if (!ok) return fail(404, 'queue item not found');
  notifySyncChange('queue', 'delete', docKey);
  return new Response(null, { status: 204 });
};

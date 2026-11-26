import type { APIRoute } from 'astro';
import { fail, intParam, isDocKey, isInt, json, readJson } from '../../lib/api';
import { notifySyncChange } from '../../lib/sync';
import type { Position, ProgressStatus } from '../../lib/types';
import { getProgress, recentProgress, saveProgress, sourceProgress } from '../../lib/userdb';

const STATUSES: ProgressStatus[] = ['none', 'reading', 'done'];

/** `?docKey=` one doc (null if never opened) · `?source=` all docs of a source · else `?recent=N` (default 8). */
export const GET: APIRoute = ({ url }) => {
  const key = url.searchParams.get('docKey');
  if (key !== null) return isDocKey(key) ? json(getProgress(key)) : fail(400, 'invalid docKey');
  const source = url.searchParams.get('source');
  if (source !== null) return json(sourceProgress(source));
  return json(recentProgress(intParam(url.searchParams.get('recent'), 1, 1000, 8)));
};

/** Upsert `{ docKey, status?, position?: { scroll, heading?, page? } }`; omitted fields keep their value. */
export const POST: APIRoute = async ({ request }) => {
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const { docKey, status, position } = body;
  if (!isDocKey(docKey)) return fail(400, 'invalid docKey');
  if (status !== undefined && !STATUSES.includes(status as ProgressStatus)) return fail(400, 'status must be none, reading or done');
  const pos: Partial<Position> = {};
  if (position !== undefined) {
    if (!position || typeof position !== 'object') return fail(400, 'position must be an object');
    const { scroll, heading, page } = position as Record<string, unknown>;
    if (scroll !== undefined) {
      if (typeof scroll !== 'number' || !(scroll >= 0 && scroll <= 1)) return fail(400, 'position.scroll must be a number from 0 to 1');
      pos.scroll = scroll;
    }
    if (heading !== undefined && heading !== null && typeof heading !== 'string') return fail(400, 'position.heading must be a string');
    if (heading !== undefined) pos.heading = (heading as string | null) ?? undefined;
    if (page !== undefined && page !== null && !(isInt(page) && page >= 1)) return fail(400, 'position.page must be a positive integer');
    if (page !== undefined) pos.page = (page as number | null) ?? undefined;
  }
  const saved = saveProgress(docKey, { status: status as ProgressStatus | undefined, position: pos });
  notifySyncChange('progress', 'upsert', docKey);
  return json(saved);
};

import type { APIRoute } from 'astro';
import { fail, intParam, json, readJson } from '../../lib/api';
import { notifySyncChange } from '../../lib/sync';
import { addActivity, recentActivity } from '../../lib/userdb';

/** One heartbeat can add at most this many seconds. */
const MAX_HEARTBEAT = 300;

/** Days with reading time among the last `?days=N` (default 182, i.e. 26 weeks), oldest first. */
export const GET: APIRoute = ({ url }) => json(recentActivity(intParam(url.searchParams.get('days'), 1, 3660, 182)));

/** Heartbeat `{ seconds }` added to today (local date). */
export const POST: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  if (typeof b.seconds !== 'number' || !Number.isFinite(b.seconds) || b.seconds <= 0 || b.seconds > MAX_HEARTBEAT) {
    return fail(400, `seconds must be a number from 1 to ${MAX_HEARTBEAT}`);
  }
  const saved = addActivity(Math.round(b.seconds));
  notifySyncChange('activity', 'upsert', saved.date);
  return json(saved);
};

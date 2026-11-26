import type { APIRoute } from 'astro';
import { json, readJson } from '../../../lib/api';
import { pushSyncData } from '../../../lib/sync';
import type { SyncPushPayload } from '../../../lib/types';

/** Idempotent LWW + tombstone merge across all user learning tables. */
export const POST: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  return json(pushSyncData(b as SyncPushPayload));
};

import type { APIRoute } from 'astro';
import { fail, json } from '../../../lib/api';
import { isLoopbackRequest, listSyncDevices, revokeSyncDevice } from '../../../lib/auth';

export const GET: APIRoute = () => json(listSyncDevices(false));

/** Loopback-only: revokes a paired device by `?id=`. */
export const DELETE: APIRoute = (ctx) => {
  let clientAddress: string | undefined;
  try {
    clientAddress = ctx.clientAddress;
  } catch {}
  if (!isLoopbackRequest(ctx.request, clientAddress)) {
    return fail(403, 'device revocation is loopback-only');
  }
  const id = ctx.url.searchParams.get('id')?.trim();
  if (!id) return fail(400, 'id is required');
  return revokeSyncDevice(id) ? new Response(null, { status: 204 }) : fail(404, 'device not found');
};

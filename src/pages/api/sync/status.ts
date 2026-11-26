import type { APIRoute } from 'astro';
import { json } from '../../../lib/api';
import { isLoopbackRequest } from '../../../lib/auth';
import { getSyncStatus } from '../../../lib/sync';

export const GET: APIRoute = async (ctx) => {
  let clientAddress: string | undefined;
  try {
    clientAddress = ctx.clientAddress;
  } catch {}
  const status = await getSyncStatus({
    isLoopback: isLoopbackRequest(ctx.request, clientAddress),
    hostHeader: ctx.request.headers.get('host'),
  });
  return json(status);
};

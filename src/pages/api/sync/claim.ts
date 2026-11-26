import type { APIRoute } from 'astro';
import { fail, readJson } from '../../../lib/api';
import { buildDeviceCookieHeader, claimPairToken, isHttpsRequest } from '../../../lib/auth';

/** Exchanges a single-use pairing token or 6-char code for an HttpOnly device cookie + bearer token. */
export const POST: APIRoute = async ({ request, url }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;

  const token = typeof b.token === 'string' ? b.token : undefined;
  const code = typeof b.code === 'string' ? b.code : undefined;
  const deviceName = typeof b.deviceName === 'string' ? b.deviceName : undefined;

  const res = claimPairToken({ token, code, deviceName });
  if ('error' in res) return fail(res.status, res.error);

  const cookie = buildDeviceCookieHeader(res.bearerToken, isHttpsRequest(request, url));
  return new Response(
    JSON.stringify({
      ok: true,
      device: res.device,
      token: res.bearerToken,
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Set-Cookie': cookie,
      },
    },
  );
};

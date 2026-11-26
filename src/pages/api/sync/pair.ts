import type { APIRoute } from 'astro';
import { fail, json } from '../../../lib/api';
import { createPairToken, isLoopbackRequest } from '../../../lib/auth';
import { qrToSvg } from '../../../lib/qr';
import { getSyncStatus, pickBestRemoteUrl } from '../../../lib/sync';

/** Loopback-only: mints a single-use 10-minute pairing token, 6-char code, and pure-TS SVG QR code. */
export const POST: APIRoute = async (ctx) => {
  let clientAddress: string | undefined;
  try {
    clientAddress = ctx.clientAddress;
  } catch {}
  if (!isLoopbackRequest(ctx.request, clientAddress)) {
    return fail(403, 'pairing tokens can only be generated from loopback');
  }

  let preferredUrl: string | undefined;
  if (/^application\/json\b/i.test(ctx.request.headers.get('content-type') ?? '')) {
    try {
      const b = (await ctx.request.json()) as Record<string, unknown>;
      if (typeof b?.preferredUrl === 'string') preferredUrl = b.preferredUrl;
    } catch {}
  }

  const status = await getSyncStatus({ isLoopback: true, hostHeader: ctx.request.headers.get('host') });
  const { token, code, expiresAt } = createPairToken();
  const baseUrl = pickBestRemoteUrl(status, preferredUrl);
  const pairUrl = `${baseUrl}/pair?token=${encodeURIComponent(token)}`;
  const qrSvg = qrToSvg(pairUrl);

  return json({
    token,
    code,
    expiresAt,
    pairUrl,
    qrSvg,
    urls: {
      localUrl: status.localUrl,
      lanUrls: status.lanUrls,
      tailscaleIpUrl: status.tailscaleIpUrl,
      tailscaleHttpsUrl: status.tailscaleHttpsUrl,
    },
  });
};

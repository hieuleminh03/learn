import { defineMiddleware } from 'astro:middleware';
import { classifyRequestHost, isPublicRemotePath, isRemoteAccessEnabled, verifyRequestDevice } from './lib/auth';

/**
 * Local-first + authenticated LAN/Tailscale access control:
 * - Loopback (`127.0.0.1`, `localhost`, `[::1]`): 100% frictionless, no login required.
 * - Private LAN (`10/8`, `172.16/12`, `192.168/16`) & Tailscale (`100.64/10`, `*.ts.net`):
 *   allowed for public pairing/PWA paths OR with a valid paired device cookie / Bearer token.
 * - Any unknown external host: 403 Forbidden (DNS-rebinding protection).
 */
export const onRequest = defineMiddleware((ctx, next) => {
  let clientAddress: string | undefined;
  try {
    clientAddress = ctx.clientAddress;
  } catch {}

  const hostClass = classifyRequestHost(ctx.request, clientAddress);
  if (hostClass === 'forbidden') return new Response('Forbidden host', { status: 403 });
  if (hostClass === 'loopback') return next();

  if (!isRemoteAccessEnabled()) return new Response('Remote access disabled', { status: 403 });

  const { pathname, search } = ctx.url;
  if (isPublicRemotePath(pathname)) return next();

  const device = verifyRequestDevice(ctx.request);
  if (device) return next();

  if (pathname.startsWith('/api/')) {
    return new Response(JSON.stringify({ error: 'device authentication required', pairUrl: '/pair' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  if (pathname.startsWith('/raw/') || pathname.startsWith('/pdfjs/')) {
    return new Response('Unauthorized', { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }
  const dest = pathname === '/' && !search ? '/pair' : `/pair?next=${encodeURIComponent(pathname + search)}`;
  return new Response(null, { status: 302, headers: { Location: dest, 'Cache-Control': 'no-store' } });
});

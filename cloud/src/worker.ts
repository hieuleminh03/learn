import { handleApiRequest, json } from './api';
import { authenticateRequest, buildCspHeader, isPublicCloudPath } from './auth';
import type { Env } from './env';
import { handlePageRequest } from './pages';
import { serveRawObject } from './r2';

function isStaticClientAsset(pathname: string): boolean {
  return (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/pdfjs/') ||
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/fonts/') ||
    pathname === '/theme-init.js' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/sw.js' ||
    pathname === '/favicon.ico'
  );
}

const HASHED_ASSET = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i;

async function serveStaticAsset(request: Request, url: URL, env: Env): Promise<Response> {
  const res = await env.ASSETS.fetch(request);
  if (!res.ok) return res;
  const headers = new Headers(res.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  if (url.pathname === '/sw.js') {
    headers.set('Cache-Control', 'no-cache');
  } else if (
    url.pathname.startsWith('/pdfjs/') ||
    url.pathname.startsWith('/fonts/') ||
    (url.pathname.startsWith('/assets/') && HASHED_ASSET.test(url.pathname))
  ) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (url.pathname.startsWith('/assets/')) {
    headers.set('Cache-Control', 'public, max-age=300, must-revalidate');
  } else {
    headers.set('Cache-Control', 'public, max-age=3600');
  }
  return new Response(res.body, { status: res.status, headers });
}

function attachHtmlSecurityHeaders(res: Response): Response {
  const ct = res.headers.get('content-type') ?? '';
  if (!ct.includes('text/html')) return res;
  const headers = new Headers(res.headers);
  if (!headers.has('Content-Security-Policy')) headers.set('Content-Security-Policy', buildCspHeader());
  if (!headers.has('X-Content-Type-Options')) headers.set('X-Content-Type-Options', 'nosniff');
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'no-referrer');
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'private, no-store');
  return new Response(res.body, { status: res.status, headers });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname, search } = url;

    // 1. Public static client assets (Vite bundles, fonts, icons, pdf.js workers, PWA shell).
    if ((request.method === 'GET' || request.method === 'HEAD') && isStaticClientAsset(pathname)) {
      return serveStaticAsset(request, url, env);
    }

    // 2. Authenticate request via Cloudflare Access JWT, paired device cookie, or Bearer token.
    const auth = await authenticateRequest(request, env, ctx);

    // 3. Enforce private gate on all non-public routes.
    if (!auth.authenticated && !isPublicCloudPath(pathname)) {
      if (pathname.startsWith('/api/') || pathname.startsWith('/raw/')) {
        return json({ error: 'device authentication required', pairUrl: '/pair' }, 401);
      }
      const dest = pathname === '/' && !search ? '/pair' : `/pair?next=${encodeURIComponent(pathname + search)}`;
      return new Response(null, { status: 302, headers: { Location: dest, 'Cache-Control': 'no-store' } });
    }

    // 4. REST API routes.
    if (pathname.startsWith('/api/')) {
      return handleApiRequest(request, url, env, ctx, auth);
    }

    // 5. Private raw assets & PDF Range 206 streaming from R2.
    if (pathname.startsWith('/raw/')) {
      return serveRawObject(request, url, env);
    }

    // 6. SSR HTML pages (implemented by cloud/src/pages.ts).
    const pageRes = await handlePageRequest(request, url, env, auth, ctx);
    if (pageRes) return attachHtmlSecurityHeaders(pageRes);

    // 7. Fallback to static asset lookup or clean 404.
    const assetRes = await env.ASSETS.fetch(request);
    if (assetRes.status !== 404) return assetRes;
    return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  },
} satisfies ExportedHandler<Env>;

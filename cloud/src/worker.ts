import { resolveRequestLang } from '../../src/lib/i18n';
import { GeminiRelay } from './ai';
import { handleApiRequest, json } from './api';
import { runScheduledBugleCrawl } from './bugle';

export { GeminiRelay };
import { authenticateRequest, buildCspHeader, isPublicCloudPath } from './auth';
import type { Env } from './env';
import { handlePageRequest } from './pages';
import { serveRawObject } from './r2';

function isStaticClientAsset(pathname: string): boolean {
  return (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/pdfjs/') ||
    pathname.startsWith('/excalidraw/') ||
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
  if (
    url.pathname === '/sw.js' ||
    url.pathname === '/theme-init.js' ||
    url.pathname === '/manifest.webmanifest' ||
    (url.pathname.startsWith('/assets/') && !HASHED_ASSET.test(url.pathname))
  ) {
    headers.set('Cache-Control', 'no-cache');
  } else if (
    url.pathname.startsWith('/pdfjs/') ||
    url.pathname.startsWith('/fonts/') ||
    (url.pathname.startsWith('/assets/') && HASHED_ASSET.test(url.pathname))
  ) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else {
    headers.set('Cache-Control', 'public, max-age=3600');
  }
  return new Response(res.body, { status: res.status, headers });
}

function attachHtmlSecurityHeaders(res: Response, setLangCookie?: string): Response {
  const ct = res.headers.get('content-type') ?? '';
  if (!ct.includes('text/html')) return res;
  const headers = new Headers(res.headers);
  if (!headers.has('Content-Security-Policy')) headers.set('Content-Security-Policy', buildCspHeader());
  if (!headers.has('X-Content-Type-Options')) headers.set('X-Content-Type-Options', 'nosniff');
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'no-referrer');
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'private, no-store');
  if (!headers.has('Vary')) headers.set('Vary', 'Cookie');
  if (setLangCookie) headers.append('Set-Cookie', setLangCookie);
  return new Response(res.body, { status: res.status, headers });
}

const CANVAS_SANDBOX_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https:; font-src data:; connect-src 'none'";

const CANVAS_SANDBOX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; padding: 0; min-height: 100%; background: transparent; font-family: system-ui, -apple-system, sans-serif; }
  body[data-theme="dark"] { color: #f2f4f7; background: #131417; }
  body[data-theme="light"] { color: #111318; background: #ffffff; }
  #stage { width: 100%; min-height: 120px; box-sizing: border-box; }
  #err { display: none; margin: 12px; padding: 10px 12px; border-radius: 8px; border: 1px solid #ef4444; background: rgba(239,68,68,0.1); color: #ef4444; font: 12px/1.45 ui-monospace, monospace; white-space: pre-wrap; }
</style>
</head>
<body data-theme="dark">
<div id="stage"></div>
<pre id="err"></pre>
<script>
(() => {
  const stage = document.getElementById('stage');
  const errEl = document.getElementById('err');
  let ro = null;

  function showErr(msg) {
    errEl.textContent = String(msg || 'Canvas error');
    errEl.style.display = 'block';
  }
  window.__libCanvasErr = showErr;

  function postHeight() {
    try {
      const h = Math.max(160, Math.min(1800, Math.ceil(document.documentElement.scrollHeight || stage.scrollHeight || 240)));
      window.parent.postMessage({ type: 'lib-canvas:resize', height: h }, '*');
    } catch {}
  }

  window.addEventListener('error', (ev) => {
    showErr(ev.message || 'Runtime error');
    postHeight();
  });
  window.addEventListener('unhandledrejection', (ev) => {
    showErr(ev.reason?.message || ev.reason || 'Unhandled rejection');
    postHeight();
  });

  function renderHtml(rawHtml, theme) {
    errEl.style.display = 'none';
    errEl.textContent = '';
    if (theme === 'light' || theme === 'dark') {
      document.body.dataset.theme = theme;
      document.documentElement.dataset.theme = theme;
    }
    try {
      const doc = new DOMParser().parseFromString(String(rawHtml || ''), 'text/html');
      stage.innerHTML = '';
      // Inject styles from parsed head/body
      const styles = [...doc.querySelectorAll('style')];
      for (const st of styles) {
        const s = document.createElement('style');
        s.textContent = st.textContent || '';
        stage.appendChild(s);
        st.remove();
      }
      // Extract inline scripts to execute via real <script> elements (strictly works under script-src 'unsafe-inline' with ZERO 'unsafe-eval')
      const scripts = [...doc.querySelectorAll('script')].map((sc) => sc.textContent || '');
      doc.querySelectorAll('script').forEach((sc) => sc.remove());

      const bodyWrap = document.createElement('div');
      bodyWrap.innerHTML = doc.body ? doc.body.innerHTML : String(rawHtml || '');
      stage.appendChild(bodyWrap);

      for (const code of scripts) {
        if (!code.trim()) continue;
        const sc = document.createElement('script');
        // Block-scoped try/catch prevents const/let re-declaration collisions on re-render while keeping function declarations accessible to inline onclick handlers.
        sc.textContent = 'try {\\n' + code + '\\n} catch (__libErr) { window.__libCanvasErr(__libErr && __libErr.stack ? __libErr.stack : String(__libErr)); }';
        stage.appendChild(sc);
      }
      postHeight();
      setTimeout(postHeight, 120);
      setTimeout(postHeight, 400);
    } catch (e) {
      showErr(e && e.stack ? e.stack : String(e));
      postHeight();
    }
  }

  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => postHeight());
    ro.observe(stage);
  }

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'lib-canvas:render') {
      renderHtml(d.html, d.theme);
    } else if (d.type === 'lib-canvas:theme' && (d.theme === 'light' || d.theme === 'dark')) {
      document.body.dataset.theme = d.theme;
      document.documentElement.dataset.theme = d.theme;
    }
  });

  try { window.parent.postMessage({ type: 'lib-canvas:ready' }, '*'); } catch {}
})();
</script>
</body>
</html>`;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname, search } = url;

    // 0a. Isolated opaque-origin HTML/JS Canvas sandbox for AI artifacts (strictly no cookies/DOM/API access).
    if ((request.method === 'GET' || request.method === 'HEAD') && pathname === '/canvas-sandbox') {
      return new Response(CANVAS_SANDBOX_HTML, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': CANVAS_SANDBOX_CSP,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-cache',
        },
      });
    }

    // 0b. Block search crawlers on private library.
    if ((request.method === 'GET' || request.method === 'HEAD') && pathname === '/robots.txt') {
      return new Response('User-agent: *\nDisallow: /\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=86400',
        },
      });
    }

    // 1. Public static client assets (Vite bundles, fonts, icons, pdf.js workers, PWA shell).
    if ((request.method === 'GET' || request.method === 'HEAD') && isStaticClientAsset(pathname)) {
      return serveStaticAsset(request, url, env);
    }

    // 2. Authenticate request via Cloudflare Access JWT, paired device cookie, or Bearer token.
    const auth = await authenticateRequest(request, env, ctx);
    const { lang, setCookie: setLangCookie } = resolveRequestLang(request, url);

    // 3. Enforce private gate on all non-public routes.
    if (!auth.authenticated && !isPublicCloudPath(pathname)) {
      if (pathname.startsWith('/api/') || pathname.startsWith('/raw/')) {
        return json({ error: 'device authentication required', pairUrl: '/pair' }, 401);
      }
      const dest = pathname === '/' && !search ? '/pair' : `/pair?next=${encodeURIComponent(pathname + search)}`;
      const headers = new Headers({ Location: dest, 'Cache-Control': 'no-store' });
      if (setLangCookie) headers.append('Set-Cookie', setLangCookie);
      return new Response(null, { status: 302, headers });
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
    const pageRes = await handlePageRequest(request, url, env, auth, ctx, lang);
    if (pageRes) return attachHtmlSecurityHeaders(pageRes, setLangCookie);

    // 7. Fallback to static asset lookup or clean 404.
    const assetRes = await env.ASSETS.fetch(request);
    if (assetRes.status !== 404) return assetRes;
    return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runScheduledBugleCrawl(env));
  },
} satisfies ExportedHandler<Env>;

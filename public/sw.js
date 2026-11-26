// Service Worker for `learn`: offline-first reading, PDF Range support, and explicit offline packs.
const CACHE_STATIC = 'learn-static-v1';
const CACHE_PAGES = 'learn-pages-v1';
const CACHE_API = 'learn-api-v1';
const CACHE_PACKS = 'learn-packs-v1';
const VALID_CACHES = new Set([CACHE_STATIC, CACHE_PAGES, CACHE_API, CACHE_PACKS]);

const PRECACHE_URLS = ['/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/theme-init.js'];
const MAX_AUTO_CACHE_BYTES = 15 * 1024 * 1024;

const NEVER_CACHE_API = new Set([
  '/api/sync/events',
  '/api/sync/health',
  '/api/sync/pair',
  '/api/sync/claim',
  '/api/sync/devices',
  '/api/sync/export',
]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_STATIC)
      .then((c) => c.addAll(PRECACHE_URLS).catch(() => {}))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('learn-') && !VALID_CACHES.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function isStaticAsset(pathname) {
  return (
    pathname.startsWith('/_astro/') ||
    pathname.startsWith('/fonts/') ||
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/pdfjs/') ||
    pathname === '/theme-init.js' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/favicon.ico'
  );
}

async function fetchWithTimeout(request, ms) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(request, { signal: ctrl.signal });
  } finally {
    clearTimeout(id);
  }
}

/** Slices a cached 200 OK binary response (e.g. a PDF) to answer pdf.js HTTP Range requests offline. */
async function sliceRangeResponse(cached, rangeHeader) {
  const m = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!m) return cached;
  const buf = await cached.arrayBuffer();
  const size = buf.byteLength;
  const a = m[1];
  const b = m[2];
  let start = 0;
  let end = size - 1;
  if (!a && b) {
    start = Math.max(0, size - Number(b));
  } else {
    start = Number(a || 0);
    end = b ? Math.min(Number(b), size - 1) : size - 1;
  }
  if (start > end || start >= size) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  const chunk = buf.slice(start, end + 1);
  const headers = new Headers(cached.headers);
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  headers.set('Content-Length', String(chunk.byteLength));
  headers.set('Accept-Ranges', 'bytes');
  return new Response(chunk, { status: 206, headers });
}

async function handleStatic(request) {
  const hit = await caches.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.status === 200) {
    const cache = await caches.open(CACHE_STATIC);
    cache.put(request, res.clone()).catch(() => {});
  }
  return res;
}

async function handleRaw(request) {
  const range = request.headers.get('range');
  const bareUrl = new URL(request.url);
  const packCache = await caches.open(CACHE_PACKS);
  const staticCache = await caches.open(CACHE_STATIC);
  const hit = (await packCache.match(bareUrl.href)) || (await staticCache.match(bareUrl.href));
  if (hit) {
    return range ? sliceRangeResponse(hit, range) : hit;
  }

  try {
    const res = await fetch(request);
    if (res.ok && res.status === 200 && !range) {
      const len = Number(res.headers.get('content-length') || 0);
      if (len > 0 && len <= MAX_AUTO_CACHE_BYTES) {
        staticCache.put(bareUrl.href, res.clone()).catch(() => {});
      }
    }
    return res;
  } catch (err) {
    const fallback = (await packCache.match(bareUrl.href)) || (await staticCache.match(bareUrl.href));
    if (fallback) return range ? sliceRangeResponse(fallback, range) : fallback;
    throw err;
  }
}

async function handleApiGet(request) {
  const cache = await caches.open(CACHE_API);
  try {
    const res = await fetchWithTimeout(request, 4500);
    if (res.ok && res.status === 200) {
      cache.put(request, res.clone()).catch(() => {});
    }
    return res;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    return new Response(JSON.stringify({ error: 'offline', offline: true }), {
      status: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
}

function offlineHtmlFallback(pathname) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline · learn</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0e10;color:#f2f4f7;font:15px/1.5 system-ui,sans-serif;padding:24px}main{max-width:420px;border:1px solid #23252a;border-radius:10px;padding:24px;background:#131417}h1{margin:0 0 8px;font-size:18px;font-weight:600}p{margin:0 0 16px;color:#a9b0ba;font-size:14px}a{color:#6ea1ff;text-decoration:none;font-weight:500}</style></head><body><main><h1>Offline</h1><p>This page (${pathname.replace(/[<>&"]/g, '')}) is not cached on this device yet. Open a previously cached page or return to Desk.</p><a href="/">← Back to Desk</a></main></body></html>`,
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

async function handlePage(request, url) {
  const pageCache = await caches.open(CACHE_PAGES);
  const packCache = await caches.open(CACHE_PACKS);
  try {
    const res = await fetchWithTimeout(request, 5000);
    if (res.ok && res.status === 200 && res.type === 'basic' && !res.redirected && new URL(res.url).pathname !== '/pair') {
      pageCache.put(request, res.clone()).catch(() => {});
    }
    return res;
  } catch {
    const hit =
      (await packCache.match(request)) ||
      (await pageCache.match(request)) ||
      (await packCache.match(url.pathname)) ||
      (await pageCache.match(url.pathname));
    return hit || offlineHtmlFallback(url.pathname);
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/api/sync/events' || NEVER_CACHE_API.has(url.pathname)) return;
  if (url.pathname === '/pair') return;

  if (isStaticAsset(url.pathname)) {
    event.respondWith(handleStatic(request));
  } else if (url.pathname.startsWith('/raw/')) {
    event.respondWith(handleRaw(request));
  } else if (url.pathname.startsWith('/api/')) {
    event.respondWith(handleApiGet(request));
  } else {
    event.respondWith(handlePage(request, url));
  }
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  const port = event.ports && event.ports[0];

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (data.type === 'CACHE_PACK') {
    const urls = Array.isArray(data.urls) ? data.urls : [];
    event.waitUntil(
      (async () => {
        const cache = await caches.open(CACHE_PACKS);
        let cached = 0;
        let failed = 0;
        let totalBytes = 0;
        // Fetch in small batches of 4 to stay gentle on mobile radios & memory.
        for (let i = 0; i < urls.length; i += 4) {
          const batch = urls.slice(i, i + 4);
          await Promise.all(
            batch.map(async (rawUrl) => {
              try {
                const abs = new URL(rawUrl, self.location.origin).href;
                const res = await fetch(abs, { credentials: 'same-origin', cache: 'no-cache' });
                if (!res.ok || res.redirected || new URL(res.url).pathname === '/pair') {
                  failed++;
                  return;
                }
                const len = Number(res.headers.get('content-length') || 0);
                if (len > 0) {
                  totalBytes += len;
                  await cache.put(abs, res);
                } else {
                  const clone = res.clone();
                  const buf = await clone.arrayBuffer();
                  totalBytes += buf.byteLength;
                  await cache.put(abs, res);
                }
                cached++;
              } catch {
                failed++;
              }
            }),
          );
        }
        port?.postMessage({ ok: failed === 0 || cached > 0, cached, failed, totalBytes });
      })(),
    );
    return;
  }

  if (data.type === 'REMOVE_PACK') {
    const urls = Array.isArray(data.urls) ? data.urls : [];
    event.waitUntil(
      (async () => {
        const cache = await caches.open(CACHE_PACKS);
        for (const rawUrl of urls) {
          try {
            const abs = new URL(rawUrl, self.location.origin).href;
            await cache.delete(abs);
          } catch {}
        }
        port?.postMessage({ ok: true });
      })(),
    );
  }
});

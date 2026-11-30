// Service Worker for `learn`: offline-first reading, language-aware page cache, PDF Range support, and offline packs.
const CACHE_STATIC = 'learn-static-v15';
const CACHE_PAGES = 'learn-pages-v15';
const CACHE_API = 'learn-api-v15';
const CACHE_PACKS = 'learn-packs-v1'; // Keep v1 intact so user-saved offline PDFs/chapters survive upgrades.
const VALID_CACHES = new Set([CACHE_STATIC, CACHE_PAGES, CACHE_API, CACHE_PACKS]);

const PRECACHE_URLS = ['/icons/icon.svg', '/icons/icon-192.png'];
const HASHED_ASSET = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i;
const MAX_AUTO_CACHE_BYTES = 15 * 1024 * 1024;
const WARM_TTL_MS = 18_000;
const warmPrefetches = new Map();

function isNeverCacheApi(pathname) {
  return (
    pathname.startsWith('/api/ai/') ||
    pathname.startsWith('/api/dsa/') ||
    pathname.startsWith('/api/code/') ||
    pathname.startsWith('/api/sync/') ||
    pathname.startsWith('/api/releases/') ||
    pathname === '/api/translate-doc/status' ||
    pathname === '/api/bugle' ||
    pathname.startsWith('/api/bugle/') ||
    pathname === '/api/preview' ||
    pathname === '/api/problems/grade'
  );
}

let activeLang = 'en';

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

function isNetworkFirstStatic(pathname) {
  if (
    pathname === '/theme-init.js' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/assets/app.js' ||
    pathname === '/assets/app.css' ||
    pathname === '/assets/pair.js'
  ) {
    return true;
  }
  if (pathname.startsWith('/assets/') && !HASHED_ASSET.test(pathname)) return true;
  return false;
}

function isImmutableStatic(pathname) {
  return (
    pathname.startsWith('/_astro/') ||
    (pathname.startsWith('/assets/') && HASHED_ASSET.test(pathname)) ||
    pathname.startsWith('/fonts/') ||
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/pdfjs/') ||
    pathname === '/favicon.ico'
  );
}

async function fetchWithTimeout(request, ms, init) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(request, { ...(init || {}), signal: ctrl.signal });
  } finally {
    clearTimeout(id);
  }
}

async function resolveSwLang(url) {
  const q = url.searchParams.get('lang');
  if (q === 'vi' || q === 'en') {
    activeLang = q;
    return q;
  }
  try {
    if (typeof self.cookieStore !== 'undefined' && self.cookieStore && typeof self.cookieStore.get === 'function') {
      const c = await self.cookieStore.get('learn_lang');
      if (c && (c.value === 'vi' || c.value === 'en')) {
        activeLang = c.value;
        return c.value;
      }
    }
  } catch {}
  return activeLang;
}

function pageCacheKey(url, lang) {
  return `${url.origin}/__page_cache/${lang}${url.pathname}${url.search}`;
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

async function handleImmutableStatic(request) {
  const cache = await caches.open(CACHE_STATIC);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.status === 200) {
    cache.put(request, res.clone()).catch(() => {});
  }
  return res;
}

async function handleNetworkFirstStatic(request) {
  const cache = await caches.open(CACHE_STATIC);
  try {
    const res = await fetchWithTimeout(request, 2000, { cache: 'no-cache' });
    if (res.ok && res.status === 200) {
      cache.put(request, res.clone()).catch(() => {});
    }
    return res;
  } catch {
    const hit = await cache.match(request);
    if (hit) return hit;
    return fetch(request);
  }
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

function offlineHtmlFallback(pathname, lang) {
  const safePath = pathname.replace(/[<>&"]/g, '');
  const vi = lang === 'vi';
  const title = vi ? 'Ngoại tuyến · lib' : 'Offline · lib';
  const heading = vi ? 'Ngoại tuyến' : 'Offline';
  const desc = vi
    ? `Trang này (${safePath}) chưa được lưu ngoại tuyến trên thiết bị. Hãy mở trang đã lưu trước đó hoặc quay về Bàn học.`
    : `This page (${safePath}) is not cached on this device yet. Open a previously cached page or return to Desk.`;
  const back = vi ? '← Quay về Bàn học' : '← Back to Desk';
  return new Response(
    `<!doctype html><html lang="${vi ? 'vi' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0e10;color:#f2f4f7;font:15px/1.5 system-ui,sans-serif;padding:24px}main{max-width:420px;border:1px solid #23252a;border-radius:16px;padding:24px;background:#131417}h1{margin:0 0 8px;font-size:18px;font-weight:600}p{margin:0 0 16px;color:#a9b0ba;font-size:14px}a{color:#6ea1ff;text-decoration:none;font-weight:500}</style></head><body><main><h1>${heading}</h1><p>${desc}</p><a href="/">${back}</a></main></body></html>`,
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

async function handlePage(request, url) {
  const pageCache = await caches.open(CACHE_PAGES);
  const packCache = await caches.open(CACHE_PACKS);
  const lang = await resolveSwLang(url);
  const langKey = pageCacheKey(url, lang);
  const pathKey = `${url.origin}/__page_cache/${lang}${url.pathname}`;

  const warm = warmPrefetches.get(url.href);
  if (warm) {
    warmPrefetches.delete(url.href);
    if (Date.now() - warm.at < WARM_TTL_MS) {
      try {
        const warmRes = await warm.promise;
        if (warmRes && warmRes.ok && warmRes.status === 200 && !warmRes.redirected && new URL(warmRes.url).pathname !== '/pair') {
          pageCache.put(langKey, warmRes.clone()).catch(() => {});
          return warmRes;
        }
      } catch {}
    }
  }

  try {
    const res = await fetchWithTimeout(request, 5000);
    if (res.ok && res.status === 200 && res.type === 'basic' && !res.redirected && new URL(res.url).pathname !== '/pair') {
      pageCache.put(langKey, res.clone()).catch(() => {});
    }
    return res;
  } catch {
    const hit =
      (await pageCache.match(langKey)) ||
      (await pageCache.match(pathKey)) ||
      (await packCache.match(request)) ||
      (await packCache.match(url.pathname));
    return hit || offlineHtmlFallback(url.pathname, lang);
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    warmPrefetches.clear();
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isNeverCacheApi(url.pathname)) return;
  if (url.pathname === '/pair' || url.pathname === '/canvas-sandbox') return;

  if (isNetworkFirstStatic(url.pathname)) {
    event.respondWith(handleNetworkFirstStatic(request));
  } else if (isImmutableStatic(url.pathname)) {
    event.respondWith(handleImmutableStatic(request));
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

  if (data.type === 'WARM_PAGE' && typeof data.url === 'string') {
    try {
      const target = new URL(data.url, self.location.origin);
      if (target.origin !== self.location.origin || target.pathname === '/pair') return;
      const existing = warmPrefetches.get(target.href);
      if (existing && Date.now() - existing.at < WARM_TTL_MS) return;
      if (warmPrefetches.size >= 8) {
        const oldestKey = warmPrefetches.keys().next().value;
        if (oldestKey) warmPrefetches.delete(oldestKey);
      }
      const p = fetchWithTimeout(new Request(target.href, { credentials: 'same-origin' }), 4500)
        .then((r) => (r.ok && r.status === 200 ? r : null))
        .catch(() => null);
      warmPrefetches.set(target.href, { promise: p, at: Date.now() });
    } catch {}
    return;
  }

  if (data.type === 'CLEAR_PAGE_CACHE') {
    warmPrefetches.clear();
    if (data.lang === 'vi' || data.lang === 'en') activeLang = data.lang;
    event.waitUntil(
      caches
        .delete(CACHE_PAGES)
        .catch(() => {})
        .finally(() => port?.postMessage({ ok: true })),
    );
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

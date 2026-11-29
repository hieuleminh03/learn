// Offline-first PWA sync engine: IndexedDB mutation outbox, live SSE updates, and offline chapter/PDF packs.

export type SyncClientState = 'synced' | 'syncing' | 'offline' | 'pending' | 'error';

export type SyncErrorCode = 'auth' | 'network' | 'http';

export interface SyncClientStatus {
  state: SyncClientState;
  pending: number;
  pendingCount: number;
  lastSyncedAt: string | null;
  online: boolean;
  error?: string;
  errorCode?: SyncErrorCode;
}

export interface SyncChangeDetail {
  seq?: number;
  entity: string;
  action: 'upsert' | 'delete' | 'sync';
  id?: string;
  at: string;
}

export interface OfflinePackRecord {
  key: string;
  id: string;
  kind: 'doc' | 'source';
  title: string;
  sourceId: string;
  docKey?: string;
  urls: string[];
  docCount: number;
  assetCount: number;
  bytes: number;
  savedAt: string;
}

export type SaveOfflineInput = string | { docKey?: string; source?: string; title?: string };

interface QueuedMutation {
  id?: number;
  url: string;
  method: string;
  body: string | null;
  headers: Record<string, string>;
  createdAt: string;
  tries: number;
}

export interface LearnSyncClient {
  readonly state: SyncClientState;
  readonly pendingCount: number;
  readonly lastSyncedAt: string | null;
  getStatus(): SyncClientStatus;
  subscribe(fn: (status: SyncClientStatus) => void): () => void;
  apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  syncNow(opts?: { silent?: boolean }): Promise<boolean>;
  saveOffline(opts: SaveOfflineInput): Promise<OfflinePackRecord>;
  removeOffline(key: string): Promise<boolean>;
  listOffline(): Promise<OfflinePackRecord[]>;
  isOffline(key: string): Promise<boolean>;
  setBearerToken(token: string | null): void;
}

const DB_NAME = 'learn-sync-v1';
const DB_VERSION = 1;
const STORE_OUTBOX = 'outbox';
const STORE_PACKS = 'packs';
const LAST_SYNC_KEY = 'learn:lastSyncedAt';
const TOKEN_KEY = 'learn:deviceToken';
const PACK_CACHE_NAME = 'learn-packs-v1';

const NON_QUEUEABLE_PATHS = new Set(['/api/sync/pair', '/api/sync/claim', '/api/sync/devices', '/api/sync/import']);

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        db.createObjectStore(STORE_OUTBOX, { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(STORE_PACKS)) {
        db.createObjectStore(STORE_PACKS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
  return dbPromise;
}

async function txRun<T>(storeName: string, mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return await new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const req = fn(tx.objectStore(storeName));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const outboxAll = () => txRun<QueuedMutation[]>(STORE_OUTBOX, 'readonly', (s) => s.getAll()).catch(() => []);
const outboxAdd = (m: QueuedMutation) => txRun(STORE_OUTBOX, 'readwrite', (s) => s.add(m));
const outboxDel = (id: number) => txRun(STORE_OUTBOX, 'readwrite', (s) => s.delete(id));
const outboxPut = (m: QueuedMutation) => txRun(STORE_OUTBOX, 'readwrite', (s) => s.put(m));

const packsAll = () => txRun<OfflinePackRecord[]>(STORE_PACKS, 'readonly', (s) => s.getAll()).catch(() => []);
const packsPut = (p: OfflinePackRecord) => txRun(STORE_PACKS, 'readwrite', (s) => s.put(p));
const packsDel = (id: string) => txRun(STORE_PACKS, 'readwrite', (s) => s.delete(id));

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, val: string | null) {
  try {
    if (val === null) localStorage.removeItem(key);
    else localStorage.setItem(key, val);
  } catch {}
}

function swMessage<T>(payload: Record<string, unknown>): Promise<T | null> {
  return new Promise((resolve) => {
    const sw = navigator.serviceWorker?.controller;
    if (!sw) {
      resolve(null);
      return;
    }
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 120_000);
    ch.port1.onmessage = (ev) => {
      clearTimeout(timer);
      resolve(ev.data as T);
    };
    sw.postMessage(payload, [ch.port2]);
  });
}

class SyncClient implements LearnSyncClient {
  state: SyncClientState = typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'synced';
  pendingCount = 0;
  lastSyncedAt: string | null = readStorage(LAST_SYNC_KEY);

  private listeners = new Set<(status: SyncClientStatus) => void>();
  private es: EventSource | null = null;
  private esRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private sseDisabled = false;
  private swReg: ServiceWorkerRegistration | null = null;
  private lastSwUpdateCheck = 0;
  private syncing: Promise<boolean> | null = null;
  private started = false;
  private lastError: string | undefined;
  private lastErrorCode: SyncErrorCode | undefined;

  constructor() {
    this.getStatus = this.getStatus.bind(this);
    this.subscribe = this.subscribe.bind(this);
    this.apiFetch = this.apiFetch.bind(this);
    this.syncNow = this.syncNow.bind(this);
    this.saveOffline = this.saveOffline.bind(this);
    this.removeOffline = this.removeOffline.bind(this);
    this.listOffline = this.listOffline.bind(this);
    this.isOffline = this.isOffline.bind(this);
    this.setBearerToken = this.setBearerToken.bind(this);
  }

  getStatus(): SyncClientStatus {
    return {
      state: this.state,
      pending: this.pendingCount,
      pendingCount: this.pendingCount,
      lastSyncedAt: this.lastSyncedAt,
      online: typeof navigator === 'undefined' ? true : navigator.onLine,
      ...(this.lastError ? { error: this.lastError } : {}),
      ...(this.lastErrorCode ? { errorCode: this.lastErrorCode } : {}),
    };
  }

  private emit() {
    const snap = this.getStatus();
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {}
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent<SyncClientStatus>('learn:sync-status', { detail: snap }));
    }
  }

  private setState(next: SyncClientState, error?: string, errorCode?: SyncErrorCode) {
    this.state = next;
    this.lastError = error;
    this.lastErrorCode = error ? errorCode : undefined;
    this.emit();
  }

  subscribe(fn: (status: SyncClientStatus) => void): () => void {
    this.listeners.add(fn);
    try {
      fn(this.getStatus());
    } catch {}
    return () => {
      this.listeners.delete(fn);
    };
  }

  setBearerToken(token: string | null): void {
    writeStorage(TOKEN_KEY, token);
  }

  private buildHeaders(initHeaders?: HeadersInit): Record<string, string> {
    const out: Record<string, string> = {};
    if (initHeaders) {
      const h = new Headers(initHeaders);
      h.forEach((v, k) => {
        out[k] = v;
      });
    }
    const token =
      readStorage(TOKEN_KEY) ||
      (() => {
        try {
          const t = (window as unknown as { learnAndroid?: { getBearerToken?: () => string } }).learnAndroid?.getBearerToken?.();
          return t ? t : null;
        } catch {
          return null;
        }
      })();
    if (token && !out['authorization']) out['authorization'] = `Bearer ${token}`;
    return out;
  }

  async apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers = this.buildHeaders(init.headers ?? (input instanceof Request ? input.headers : undefined));
    const body = typeof init.body === 'string' ? init.body : null;
    const isMutation = method !== 'GET' && method !== 'HEAD';
    const parsedUrl = new URL(urlStr, window.location.origin);
    const queueable = isMutation && parsedUrl.pathname.startsWith('/api/') && !NON_QUEUEABLE_PATHS.has(parsedUrl.pathname);

    if (queueable && !navigator.onLine) {
      await this.enqueueMutation({ url: parsedUrl.pathname + parsedUrl.search, method, body, headers });
      return new Response(JSON.stringify({ queued: true, offline: true }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    try {
      const res = await fetch(input, { ...init, method, headers, credentials: 'same-origin' });
      if (res.status === 401 && parsedUrl.pathname.startsWith('/api/') && window.location.pathname !== '/pair') {
        this.setState('error', 'Device needs pairing', 'auth');
      }
      return res;
    } catch (err) {
      if (queueable) {
        await this.enqueueMutation({ url: parsedUrl.pathname + parsedUrl.search, method, body, headers });
        return new Response(JSON.stringify({ queued: true, offline: true }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      this.setState(navigator.onLine ? 'error' : 'offline', err instanceof Error ? err.message : 'Network error', 'network');
      throw err;
    }
  }

  private async enqueueMutation(m: Omit<QueuedMutation, 'createdAt' | 'tries'>) {
    await outboxAdd({ ...m, createdAt: new Date().toISOString(), tries: 0 });
    const all = await outboxAll();
    this.pendingCount = all.length;
    this.setState(navigator.onLine ? 'pending' : 'offline');
  }

  async syncNow(opts?: { silent?: boolean }): Promise<boolean> {
    if (this.syncing) return this.syncing;
    this.syncing = this.doSync(Boolean(opts?.silent)).finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }

  private async doSync(silent = false): Promise<boolean> {
    if (typeof document !== 'undefined' && document.documentElement.dataset.guest === '1') {
      this.setState(navigator.onLine ? 'synced' : 'offline');
      return true;
    }
    if (!navigator.onLine) {
      this.pendingCount = (await outboxAll()).length;
      this.setState('offline');
      return false;
    }

    const queue = await outboxAll();
    this.pendingCount = queue.length;
    // Avoid flashing "Syncing" in the topbar on routine background tab focus when there is nothing queued.
    if (!silent || queue.length > 0) {
      this.setState('syncing');
    }

    // 1. Drain offline outbox mutations in FIFO order.
    for (const item of queue) {
      if (item.id === undefined) continue;
      try {
        const res = await fetch(item.url, {
          method: item.method,
          headers: this.buildHeaders(item.headers),
          body: item.body ?? undefined,
          credentials: 'same-origin',
        });
        if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 429)) {
          await outboxDel(item.id);
        } else {
          await outboxPut({ ...item, tries: item.tries + 1 });
          this.pendingCount = (await outboxAll()).length;
          this.setState(res.status === 401 ? 'error' : 'pending', `HTTP ${res.status}`, res.status === 401 ? 'auth' : 'http');
          return false;
        }
      } catch {
        this.pendingCount = (await outboxAll()).length;
        this.setState(navigator.onLine ? 'pending' : 'offline');
        return false;
      }
    }

    this.pendingCount = (await outboxAll()).length;

    // 2. Pull delta since last sync to confirm connectivity and notify open views.
    try {
      const since = this.lastSyncedAt;
      const pullUrl = since ? `/api/sync/pull?since=${encodeURIComponent(since)}` : '/api/sync/health';
      const res = await fetch(pullUrl, { headers: this.buildHeaders(), credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) {
        this.setState(res.status === 401 ? 'error' : 'pending', `HTTP ${res.status}`, res.status === 401 ? 'auth' : 'http');
        return false;
      }
      const data = (await res.json()) as {
        serverTime?: string;
        progress?: unknown[];
        notes?: unknown[];
        bookmarks?: unknown[];
        practice?: unknown[];
        activity?: unknown[];
        highlights?: unknown[];
        cards?: unknown[];
        queue?: unknown[];
        goals?: unknown[];
        tombstones?: unknown[];
      };
      const ts = data.serverTime || new Date().toISOString();
      this.lastSyncedAt = ts;
      writeStorage(LAST_SYNC_KEY, ts);

      const hasDelta =
        since &&
        ((data.progress?.length ?? 0) +
          (data.notes?.length ?? 0) +
          (data.bookmarks?.length ?? 0) +
          (data.practice?.length ?? 0) +
          (data.activity?.length ?? 0) +
          (data.highlights?.length ?? 0) +
          (data.cards?.length ?? 0) +
          (data.queue?.length ?? 0) +
          (data.goals?.length ?? 0) +
          (data.tombstones?.length ?? 0) >
          0);
      if (hasDelta) {
        window.dispatchEvent(
          new CustomEvent<SyncChangeDetail>('learn:sync-change', {
            detail: { entity: 'all', action: 'sync', at: ts },
          }),
        );
      }

      this.setState(this.pendingCount > 0 ? 'pending' : 'synced');
      return true;
    } catch {
      this.setState(navigator.onLine ? 'error' : 'offline', 'Network error', 'network');
      return false;
    }
  }

  async saveOffline(opts: SaveOfflineInput): Promise<OfflinePackRecord> {
    const params = new URLSearchParams();
    let customTitle: string | undefined;
    if (typeof opts === 'string') {
      if (opts.includes(':')) params.set('docKey', opts);
      else params.set('source', opts);
    } else if (opts.docKey) {
      params.set('docKey', opts.docKey);
      customTitle = opts.title;
    } else if (opts.source) {
      params.set('source', opts.source);
      customTitle = opts.title;
    } else {
      throw new Error('docKey or source is required');
    }

    const res = await this.apiFetch(`/api/offline-pack?${params.toString()}`);
    if (!res.ok) throw new Error(`Offline pack failed (HTTP ${res.status})`);
    const pack = (await res.json()) as Omit<OfflinePackRecord, 'key' | 'bytes' | 'savedAt'>;

    let totalBytes = 0;
    const swRes = await swMessage<{ ok: boolean; cached: number; failed: number; totalBytes: number }>({
      type: 'CACHE_PACK',
      packId: pack.id,
      urls: pack.urls,
    });

    if (swRes) {
      totalBytes = swRes.totalBytes ?? 0;
    } else if (typeof caches !== 'undefined') {
      const cache = await caches.open(PACK_CACHE_NAME);
      for (const rawUrl of pack.urls) {
        try {
          const abs = new URL(rawUrl, window.location.origin).href;
          const r = await fetch(abs, { credentials: 'same-origin', cache: 'no-cache' });
          if (r.ok && !r.redirected && new URL(r.url).pathname !== '/pair') {
            const len = Number(r.headers.get('content-length') || 0);
            if (len > 0) totalBytes += len;
            else totalBytes += (await r.clone().arrayBuffer()).byteLength;
            await cache.put(abs, r);
          }
        } catch {}
      }
    }

    const record: OfflinePackRecord = {
      ...pack,
      key: pack.docKey ?? pack.sourceId ?? pack.id,
      title: customTitle || pack.title,
      bytes: totalBytes,
      savedAt: new Date().toISOString(),
    };
    await packsPut(record);
    window.dispatchEvent(new CustomEvent('learn:offline-change', { detail: { action: 'save', pack: record } }));
    return record;
  }

  async removeOffline(key: string): Promise<boolean> {
    const all = await packsAll();
    const match = all.find((p) => p.key === key || p.id === key || p.docKey === key || p.sourceId === key);
    if (!match) return false;
    await packsDel(match.id);

    const remaining = all.filter((p) => p.id !== match.id);
    const keepUrls = new Set(remaining.flatMap((p) => p.urls));
    const toDelete = match.urls.filter((u) => !keepUrls.has(u));

    const swDone = await swMessage<{ ok: boolean }>({ type: 'REMOVE_PACK', urls: toDelete });
    if (!swDone && typeof caches !== 'undefined') {
      const cache = await caches.open(PACK_CACHE_NAME);
      for (const u of toDelete) {
        try {
          await cache.delete(new URL(u, window.location.origin).href);
        } catch {}
      }
    }
    window.dispatchEvent(new CustomEvent('learn:offline-change', { detail: { action: 'remove', id: match.id, key: match.key } }));
    return true;
  }

  async listOffline(): Promise<OfflinePackRecord[]> {
    const all = await packsAll();
    return all
      .map((p) => ({ ...p, key: p.key || p.docKey || p.sourceId || p.id }))
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  async isOffline(key: string): Promise<boolean> {
    const all = await packsAll();
    return all.some((p) => p.key === key || p.id === key || p.docKey === key || p.sourceId === key);
  }

  private connectSse() {
    if (typeof document !== 'undefined' && document.documentElement.dataset.guest === '1') return;
    if (this.sseDisabled || typeof EventSource === 'undefined' || !navigator.onLine || document.visibilityState === 'hidden') return;
    if (window.location.pathname === '/pair') return;
    if (this.es) return;

    try {
      const es = new EventSource('/api/sync/events', { withCredentials: true });
      this.es = es;
      es.addEventListener('hello', () => {
        if (this.state === 'error' || this.state === 'offline') {
          this.setState(this.pendingCount > 0 ? 'pending' : 'synced');
        }
      });
      es.addEventListener('change', (ev) => {
        try {
          const detail = JSON.parse((ev as MessageEvent<string>).data) as SyncChangeDetail;
          if (detail.at) {
            this.lastSyncedAt = detail.at;
            writeStorage(LAST_SYNC_KEY, detail.at);
          }
          window.dispatchEvent(new CustomEvent<SyncChangeDetail>('learn:sync-change', { detail }));
        } catch {}
      });
      es.onerror = () => {
        // Per WHATWG EventSource spec, HTTP 204 (used on Cloudflare Workers to disable SSE) permanently sets CLOSED.
        const permanentlyClosed = es.readyState === EventSource.CLOSED;
        this.closeSse();
        if (permanentlyClosed) {
          this.sseDisabled = true;
          return;
        }
        if (!navigator.onLine) {
          this.setState('offline');
          return;
        }
        if (this.esRetryTimer) clearTimeout(this.esRetryTimer);
        this.esRetryTimer = setTimeout(() => {
          this.esRetryTimer = null;
          this.connectSse();
        }, 8000);
      };
    } catch {}
  }

  private closeSse() {
    if (this.es) {
      this.es.close();
      this.es = null;
    }
    if (this.esRetryTimer) {
      clearTimeout(this.esRetryTimer);
      this.esRetryTimer = null;
    }
  }

  start() {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;

    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((reg) => {
          this.swReg = reg;
          this.lastSwUpdateCheck = Date.now();
          reg.update().catch(() => {});
        })
        .catch(() => {});
    }

    outboxAll().then((q) => {
      this.pendingCount = q.length;
      if (!navigator.onLine) this.setState('offline');
      else if (q.length > 0) void this.syncNow();
      else this.emit();
    });

    window.addEventListener('online', () => {
      this.connectSse();
      void this.syncNow({ silent: true });
    });
    window.addEventListener('offline', () => {
      this.closeSse();
      this.setState('offline');
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.connectSse();
        if (navigator.onLine) void this.syncNow({ silent: true });
        if (this.swReg && Date.now() - this.lastSwUpdateCheck > 5 * 60_000) {
          this.lastSwUpdateCheck = Date.now();
          this.swReg.update().catch(() => {});
        }
      } else {
        this.closeSse();
      }
    });

    this.connectSse();
  }
}

export const learnSync: LearnSyncClient = new SyncClient();

export function initSyncClient(): LearnSyncClient {
  if (typeof window !== 'undefined') {
    window.learnSync = learnSync;
    (learnSync as SyncClient).start();
  }
  return learnSync;
}

if (typeof window !== 'undefined') {
  initSyncClient();
}

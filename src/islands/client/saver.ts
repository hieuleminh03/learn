// Autosave queue: at most one request in flight, always ending with the latest text. Unsaved text stays
// pending until a save is confirmed; failures retry. Unload: a normal flush when the tab hides, and on
// pagehide one keepalive request with the latest text, only while every in-flight keepalive body on the page
// fits the browser's 64 KiB total (a request over it is rejected without notice). Every request carries a
// monotonic `rev`, so the server can ignore an older save that lands after a newer one.

export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

export interface SaveRequest {
  url: string;
  method: string;
  /** JSON body fields; the saver adds `rev`. */
  data: Record<string, unknown>;
}

interface Options<T> {
  delay: number;
  /** Builds the request for the latest value. */
  request: (value: T, extra: Record<string, unknown>) => SaveRequest;
  onState: (state: SaveState, error?: string) => void;
  /** `stale`: the server kept a newer write (higher rev); the response may describe that one. */
  onSaved?: (response: unknown, value: T, stale: boolean) => void;
  /** Runs before each normal save; throwing aborts it (the text stays pending). */
  before?: () => Promise<void>;
}

const KEEPALIVE_BUDGET = 60_000; // all in-flight keepalive bodies together, under the 64 KiB cap
const RETRY_MS = 4000;
const headers = { 'Content-Type': 'application/json' };
/** Bytes of keepalive bodies this page has in flight, across all savers. */
let keepaliveBytes = 0;
let lastRev = 0;
/**
 * Increases with every save, also across reloads: microsecond-scaled wall time, bumped past the last value.
 * Stays below Number.MAX_SAFE_INTEGER until the year 2255.
 */
const nextRev = () => (lastRev = Math.max(Date.now() * 1000, lastRev + 1));
const encode = (req: SaveRequest) => JSON.stringify({ ...req.data, rev: nextRev() });

export interface Saver<T> {
  /** New text (and optional extra fields merged into the next request); saves after the delay. */
  set(value: T, extra?: Record<string, unknown>): void;
  /** Saves now; resolves true once the latest value is confirmed saved. */
  flush(): Promise<boolean>;
  dispose(): void;
}

export function createSaver<T>(o: Options<T>): Saver<T> {
  let latest: { value: T } | null = null;
  let extra: Record<string, unknown> = {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight: Promise<boolean> | null = null;
  /** The value and extras the in-flight request carries. */
  let sending: { sent: { value: T }; extra: Record<string, unknown> } | null = null;

  const schedule = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void flush(), ms);
  };

  async function once(): Promise<boolean> {
    const sent = latest!;
    const ex = extra;
    extra = {};
    sending = { sent, extra: ex };
    o.onState('saving');
    try {
      await o.before?.();
      const req = o.request(sent.value, ex);
      const init = { method: req.method, headers, body: encode(req) };
      const r = await (window.learnSync ? window.learnSync.apiFetch(req.url, init) : fetch(req.url, init));
      if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${r.status}`);
      const res = (await r.json().catch(() => null)) as { stale?: boolean } | null;
      // Stale: a newer write already won on the server. That settles this request, not newer pending text.
      o.onSaved?.(res, sent.value, res?.stale === true);
      // Cleared only if nothing newer arrived while this request was out.
      if (latest === sent) {
        latest = null;
        o.onState('saved');
      } else o.onState('dirty');
      return true;
    } catch (e) {
      extra = { ...ex, ...extra };
      o.onState('error', (e as Error).message);
      schedule(RETRY_MS);
      return false;
    } finally {
      sending = null;
    }
  }

  async function flush(): Promise<boolean> {
    if (leaving) return false;
    if (timer) clearTimeout(timer);
    timer = null;
    while (inflight) await inflight;
    if (!latest) return true;
    inflight = once();
    let ok: boolean;
    try {
      ok = await inflight;
    } finally {
      inflight = null;
    }
    return ok && latest ? flush() : ok && !latest;
  }

  // After pagehide's keepalive request the page is going away: a later visibilitychange must not send the
  // same text again (Chrome fires pagehide first). A page restored from the back/forward cache resumes.
  let leaving = false;
  const onVisibility = () => {
    if (document.visibilityState === 'hidden' && latest && !leaving) void flush();
  };
  const onPageShow = () => {
    if (!leaving) return;
    leaving = false;
    if (latest) schedule(o.delay);
  };
  const onPageHide = () => {
    if (!latest) return;
    // Always sent, even if the in-flight request carries the same text: the browser may abort that one on
    // unload, and with `rev` a duplicate is harmless (the later-landing copy is stale; POST upserts).
    // Extras moved into an in-flight request go along again (the server keeps the max), in case it aborts.
    const req = o.request(latest.value, { ...sending?.extra, ...extra });
    const body = encode(req);
    const size = new Blob([body]).size;
    // Over the shared budget the browser would refuse it: leave it to the hidden-tab flush, best effort.
    if (keepaliveBytes + size > KEEPALIVE_BUDGET) return;
    leaving = true;
    if (timer) clearTimeout(timer);
    keepaliveBytes += size;
    // Pending stays set: nothing confirms a keepalive request.
    void fetch(req.url, { method: req.method, headers, body, keepalive: true })
      .catch(() => {})
      .finally(() => (keepaliveBytes -= size));
  };
  document.addEventListener('visibilitychange', onVisibility);
  addEventListener('pagehide', onPageHide);
  addEventListener('pageshow', onPageShow);

  return {
    set(value, ex) {
      latest = { value };
      if (ex) Object.assign(extra, ex);
      o.onState('dirty');
      schedule(o.delay);
    },
    flush,
    dispose() {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      removeEventListener('pagehide', onPageHide);
      removeEventListener('pageshow', onPageShow);
    },
  };
}

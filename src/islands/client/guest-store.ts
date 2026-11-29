// Client-side localStorage persistence for Guest Mode (`<html data-guest="1">`).
// Zero server tracking, zero owner D1 reads/writes; full local convenience for reading, notes, highlights, practice, and DSA.
import type { Bookmark, Grade, Highlight, HighlightColor, Note, Position, Progress, ProgressStatus } from '../../lib/types';

const STORAGE_KEY = 'learn_guest_state_v1';

interface GuestDocMeta {
  title: string;
  sourceTitle: string;
  href: string;
}

interface GuestPracticeEntry {
  id: string;
  answer: string;
  revealed: number;
  history: Grade[];
  nextReviewAt: string | null;
  status: 'new' | 'attempted' | 'solid';
  updatedAt: string | null;
  rev: number;
}

interface GuestDsaProgress {
  problemId: string;
  status: 'solved' | 'attempted';
  bestLang: string | null;
  bestRuntimeMs: number | null;
  bestMemoryKb: number | null;
  solvedAt: string | null;
  updatedAt: string;
}

interface GuestDsaSubmission {
  id: string;
  problemId: string;
  language: string;
  code: string;
  verdict: string;
  passedCount: number;
  totalCount: number;
  runtimeMs: number | null;
  memoryKb: number | null;
  createdAt: string;
}

interface GuestStoreData {
  nextNoteId: number;
  nextBookmarkId: number;
  dailyGoalMinutes: number;
  docMeta: Record<string, GuestDocMeta>;
  progress: Record<string, Progress>;
  notes: Note[];
  bookmarks: Bookmark[];
  highlights: Highlight[];
  queue: { docKey: string; position: number; addedAt: string }[];
  practice: Record<string, GuestPracticeEntry>;
  activity: Record<string, number>;
  dsaProgress: Record<string, GuestDsaProgress>;
  dsaSubmissions: Record<string, GuestDsaSubmission[]>;
}

const EMPTY_STORE = (): GuestStoreData => ({
  nextNoteId: 1,
  nextBookmarkId: 1,
  dailyGoalMinutes: 30,
  docMeta: {},
  progress: {},
  notes: [],
  bookmarks: [],
  highlights: [],
  queue: [],
  practice: {},
  activity: {},
  dsaProgress: {},
  dsaSubmissions: {},
});

export function isGuestMode(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.guest === '1';
}

let memStore: GuestStoreData | null = null;

function loadStore(): GuestStoreData {
  if (memStore) return memStore;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<GuestStoreData>;
      memStore = { ...EMPTY_STORE(), ...parsed };
      return memStore;
    }
  } catch {}
  memStore = EMPTY_STORE();
  return memStore;
}

function saveStore(store: GuestStoreData): void {
  memStore = store;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {}
}

function docHrefFromKey(docKey: string): string {
  const colon = docKey.indexOf(':');
  if (colon <= 0) return '/library';
  const sourceId = docKey.slice(0, colon);
  const docPath = docKey.slice(colon + 1);
  return `/read/${encodeURIComponent(sourceId)}/${docPath.split('/').map(encodeURIComponent).join('/')}`;
}

function captureCurrentDocMeta(store: GuestStoreData, docKey: string): GuestDocMeta {
  const colon = docKey.indexOf(':');
  const sourceId = colon > 0 ? docKey.slice(0, colon) : docKey;
  const docPath = colon > 0 ? docKey.slice(colon + 1) : docKey;
  const reader = typeof document !== 'undefined' ? document.getElementById('appReader') : null;
  const existing = store.docMeta[docKey];
  if (reader && reader.dataset.docKey === docKey) {
    const title = reader.dataset.title || document.querySelector('.doc-title')?.textContent?.trim() || existing?.title || docPath;
    const sourceTitle = reader.dataset.sourceTitle || existing?.sourceTitle || sourceId;
    const meta: GuestDocMeta = { title, sourceTitle, href: docHrefFromKey(docKey) };
    store.docMeta[docKey] = meta;
    return meta;
  }
  if (existing) return existing;
  const fallback: GuestDocMeta = {
    title: docPath.split('/').pop() || docPath,
    sourceTitle: sourceId,
    href: docHrefFromKey(docKey),
  };
  store.docMeta[docKey] = fallback;
  return fallback;
}

function jsonResp(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function parseReqBody(input: RequestInfo | URL, init?: RequestInit): Promise<Record<string, unknown>> {
  try {
    if (typeof init?.body === 'string') return JSON.parse(init.body) as Record<string, unknown>;
    if (input instanceof Request) return (await input.clone().json()) as Record<string, unknown>;
  } catch {}
  return {};
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function enrichHighlight(store: GuestStoreData, h: Highlight): Record<string, unknown> {
  const meta = captureCurrentDocMeta(store, h.docKey);
  const colon = h.docKey.indexOf(':');
  const sourceId = colon > 0 ? h.docKey.slice(0, colon) : h.docKey;
  return {
    ...h,
    sourceId,
    sourceTitle: meta.sourceTitle,
    docTitle: meta.title,
    href: h.page ? `${meta.href}?page=${h.page}` : meta.href,
  };
}

let fetchInstalled = false;

export function installGuestFetchInterceptor(): void {
  if (!isGuestMode() || fetchInstalled || typeof window === 'undefined') return;
  fetchInstalled = true;

  const origFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let url: URL;
    try {
      url = new URL(rawUrl, window.location.origin);
    } catch {
      return origFetch(input, init);
    }

    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) {
      return origFetch(input, init);
    }

    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const { pathname, searchParams } = url;
    const store = loadStore();
    const now = new Date().toISOString();

    // ---- /api/progress ----
    if (pathname === '/api/progress') {
      if (method === 'GET') {
        const key = searchParams.get('docKey');
        if (key !== null) return jsonResp(store.progress[key] ?? null);
        const source = searchParams.get('source');
        if (source !== null) {
          const prefix = `${source}:`;
          return jsonResp(Object.values(store.progress).filter((p) => p.docKey.startsWith(prefix)));
        }
        const limit = Math.max(1, Number(searchParams.get('recent') ?? 8) || 8);
        const list = Object.values(store.progress)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, limit);
        return jsonResp(list);
      }
      if (method === 'POST') {
        const b = await parseReqBody(input, init);
        const docKey = String(b.docKey ?? '');
        if (!docKey) return jsonResp({ error: 'invalid docKey' }, 400);
        captureCurrentDocMeta(store, docKey);
        const prev = store.progress[docKey];
        const status = (b.status as ProgressStatus | undefined) ?? prev?.status ?? 'reading';
        const inPos = (b.position as Partial<Position> | undefined) ?? {};
        const position: Position = {
          scroll: typeof inPos.scroll === 'number' ? inPos.scroll : (prev?.position.scroll ?? 0),
          ...(inPos.heading !== undefined ? (inPos.heading ? { heading: inPos.heading } : {}) : prev?.position.heading ? { heading: prev.position.heading } : {}),
          ...(inPos.page !== undefined ? (inPos.page ? { page: inPos.page } : {}) : prev?.position.page ? { page: prev.position.page } : {}),
        };
        const next: Progress = { docKey, status, position, updatedAt: now };
        store.progress[docKey] = next;
        saveStore(store);
        return jsonResp(next);
      }
    }

    // ---- /api/notes ----
    if (pathname === '/api/notes') {
      if (method === 'GET') {
        const id = searchParams.get('id');
        if (id !== null) {
          const n = store.notes.find((x) => x.id === Number(id));
          return n ? jsonResp(n) : jsonResp({ error: 'not found' }, 404);
        }
        const docKey = searchParams.get('docKey');
        if (docKey !== null) {
          return jsonResp(store.notes.filter((x) => x.docKey === docKey));
        }
        return jsonResp([...store.notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
      }
      if (method === 'POST') {
        const b = await parseReqBody(input, init);
        const docKey = String(b.docKey ?? '');
        const body = typeof b.body === 'string' ? b.body : '';
        const page = typeof b.page === 'number' ? b.page : null;
        captureCurrentDocMeta(store, docKey);
        const existing = store.notes.find((x) => x.docKey === docKey && x.page === page);
        if (existing) {
          existing.body = b.append === true && existing.body.trim() ? `${existing.body}\n\n${body}` : body;
          existing.updatedAt = now;
          existing.rev = (existing.rev ?? 0) + 1;
          saveStore(store);
          return jsonResp(existing, 200);
        }
        const created: Note = {
          id: store.nextNoteId++,
          docKey,
          page,
          body,
          createdAt: now,
          updatedAt: now,
          rev: 1,
        };
        store.notes.push(created);
        saveStore(store);
        return jsonResp(created, 201);
      }
      if (method === 'PUT' || method === 'PATCH') {
        const b = await parseReqBody(input, init);
        const n = store.notes.find((x) => x.id === Number(b.id));
        if (!n) return jsonResp({ error: 'not found' }, 404);
        if (typeof b.body === 'string') n.body = b.body;
        n.updatedAt = now;
        n.rev = (n.rev ?? 0) + 1;
        saveStore(store);
        return jsonResp(n);
      }
      if (method === 'DELETE') {
        const id = Number(searchParams.get('id'));
        store.notes = store.notes.filter((x) => x.id !== id);
        saveStore(store);
        return new Response(null, { status: 204 });
      }
    }

    // ---- /api/bookmarks ----
    if (pathname === '/api/bookmarks') {
      if (method === 'GET') {
        const docKey = searchParams.get('docKey');
        return jsonResp(docKey ? store.bookmarks.filter((x) => x.docKey === docKey) : store.bookmarks);
      }
      if (method === 'POST') {
        const b = await parseReqBody(input, init);
        const docKey = String(b.docKey ?? '');
        captureCurrentDocMeta(store, docKey);
        const bm: Bookmark = {
          id: store.nextBookmarkId++,
          docKey,
          page: typeof b.page === 'number' ? b.page : null,
          heading: typeof b.heading === 'string' ? b.heading : null,
          label: typeof b.label === 'string' ? b.label : null,
          createdAt: now,
        };
        store.bookmarks.unshift(bm);
        saveStore(store);
        return jsonResp(bm, 201);
      }
      if (method === 'DELETE') {
        const id = Number(searchParams.get('id'));
        store.bookmarks = store.bookmarks.filter((x) => x.id !== id);
        saveStore(store);
        return new Response(null, { status: 204 });
      }
    }

    // ---- /api/highlights ----
    if (pathname === '/api/highlights') {
      if (method === 'GET') {
        const id = searchParams.get('id');
        if (id !== null) {
          const h = store.highlights.find((x) => x.id === id);
          return h ? jsonResp(enrichHighlight(store, h)) : jsonResp({ error: 'not found' }, 404);
        }
        const docKey = searchParams.get('docKey');
        const list = docKey ? store.highlights.filter((x) => x.docKey === docKey) : store.highlights;
        return jsonResp(list.map((h) => enrichHighlight(store, h)));
      }
      if (method === 'POST') {
        const b = await parseReqBody(input, init);
        const docKey = String(b.docKey ?? '');
        captureCurrentDocMeta(store, docKey);
        const hl: Highlight = {
          id: typeof b.id === 'string' && b.id ? b.id : crypto.randomUUID(),
          docKey,
          page: typeof b.page === 'number' ? b.page : null,
          quote: String(b.quote ?? ''),
          prefix: typeof b.prefix === 'string' ? b.prefix : null,
          suffix: typeof b.suffix === 'string' ? b.suffix : null,
          note: typeof b.note === 'string' ? b.note : '',
          color: (b.color as HighlightColor) || 'accent',
          createdAt: now,
          updatedAt: now,
        };
        store.highlights.unshift(hl);
        saveStore(store);
        return jsonResp(enrichHighlight(store, hl), 201);
      }
      if (method === 'PATCH' || method === 'PUT') {
        const b = await parseReqBody(input, init);
        const hl = store.highlights.find((x) => x.id === String(b.id ?? ''));
        if (!hl) return jsonResp({ error: 'not found' }, 404);
        if (typeof b.note === 'string') hl.note = b.note;
        if (typeof b.quote === 'string') hl.quote = b.quote;
        if (typeof b.color === 'string') hl.color = b.color as HighlightColor;
        hl.updatedAt = now;
        saveStore(store);
        return jsonResp(enrichHighlight(store, hl));
      }
      if (method === 'DELETE') {
        const id = searchParams.get('id') ?? '';
        store.highlights = store.highlights.filter((x) => x.id !== id);
        saveStore(store);
        return new Response(null, { status: 204 });
      }
    }

    // ---- /api/queue ----
    if (pathname === '/api/queue') {
      const toRows = () =>
        store.queue.map((q, idx) => {
          const meta = captureCurrentDocMeta(store, q.docKey);
          const colon = q.docKey.indexOf(':');
          const sourceId = colon > 0 ? q.docKey.slice(0, colon) : q.docKey;
          return {
            docKey: q.docKey,
            position: idx,
            addedAt: q.addedAt,
            sourceId,
            sourceTitle: meta.sourceTitle,
            title: meta.title,
            href: meta.href,
            status: store.progress[q.docKey]?.status ?? 'none',
          };
        });
      if (method === 'GET') return jsonResp(toRows());
      if (method === 'POST') {
        const b = await parseReqBody(input, init);
        const docKey = String(b.docKey ?? '');
        if (!docKey) return jsonResp({ error: 'invalid docKey' }, 400);
        captureCurrentDocMeta(store, docKey);
        if (!store.queue.some((q) => q.docKey === docKey)) {
          store.queue.push({ docKey, position: store.queue.length, addedAt: now });
          saveStore(store);
        }
        return jsonResp(toRows().find((r) => r.docKey === docKey) ?? { docKey }, 201);
      }
      if (method === 'PATCH') {
        const b = await parseReqBody(input, init);
        const list = (b.docKeys ?? b.order) as string[] | undefined;
        if (Array.isArray(list)) {
          const map = new Map(store.queue.map((q) => [q.docKey, q]));
          store.queue = list
            .filter((k) => map.has(k))
            .map((k, idx) => ({ ...map.get(k)!, position: idx }));
          saveStore(store);
        }
        return jsonResp(toRows());
      }
      if (method === 'DELETE') {
        const docKey = searchParams.get('docKey') ?? '';
        store.queue = store.queue.filter((q) => q.docKey !== docKey);
        saveStore(store);
        return new Response(null, { status: 204 });
      }
    }

    // ---- /api/practice ----
    if (pathname === '/api/practice') {
      if (method === 'GET') {
        if (searchParams.get('due')) {
          const nowMs = Date.now();
          const due = Object.values(store.practice).filter((p) => p.nextReviewAt && Date.parse(p.nextReviewAt) <= nowMs);
          return jsonResp(due);
        }
        const id = searchParams.get('id') ?? '';
        return jsonResp(
          store.practice[id] ?? {
            id,
            answer: '',
            revealed: 0,
            history: [],
            nextReviewAt: null,
            status: 'new',
            updatedAt: null,
            rev: 0,
          },
        );
      }
      if (method === 'POST') {
        const b = await parseReqBody(input, init);
        const id = String(b.id ?? '');
        const prev = store.practice[id] ?? {
          id,
          answer: '',
          revealed: 0,
          history: [],
          nextReviewAt: null,
          status: 'new' as const,
          updatedAt: null,
          rev: 0,
        };
        if (typeof b.answer === 'string') prev.answer = b.answer;
        if (typeof b.revealed === 'number') prev.revealed = b.revealed;
        if (typeof b.grade === 'string') {
          const g = b.grade as Grade['grade'];
          const days = g === 'easy' ? 7 : g === 'good' ? 3 : g === 'hard' ? 1 : 0;
          const nextMs = days === 0 ? Date.now() + 10 * 60_000 : Date.now() + days * 86_400_000;
          prev.history = [...prev.history, { at: now, grade: g }];
          prev.nextReviewAt = new Date(nextMs).toISOString();
          prev.status = g === 'good' || g === 'easy' ? 'solid' : 'attempted';
        } else if (prev.status === 'new' && (prev.answer.trim() || prev.revealed > 0)) {
          prev.status = 'attempted';
        }
        prev.updatedAt = now;
        prev.rev = (prev.rev ?? 0) + 1;
        store.practice[id] = prev;
        saveStore(store);
        return jsonResp(prev);
      }
    }

    // ---- /api/activity & /api/goals ----
    if (pathname === '/api/activity') {
      if (method === 'GET') {
        return jsonResp(Object.entries(store.activity).map(([date, seconds]) => ({ date, seconds })));
      }
      if (method === 'POST') {
        const b = await parseReqBody(input, init);
        const sec = Math.max(0, Math.min(300, Math.round(Number(b.seconds ?? 0))));
        const k = todayKey();
        store.activity[k] = (store.activity[k] ?? 0) + sec;
        saveStore(store);
        return jsonResp({ date: k, seconds: store.activity[k] });
      }
    }
    if (pathname === '/api/goals') {
      if (method !== 'GET') {
        const b = await parseReqBody(input, init);
        if (typeof b.dailyGoalMinutes === 'number') {
          store.dailyGoalMinutes = Math.max(5, Math.min(600, Math.round(b.dailyGoalMinutes)));
          saveStore(store);
        }
      }
      const todaySec = store.activity[todayKey()] ?? 0;
      return jsonResp({
        dailyGoalMinutes: store.dailyGoalMinutes,
        todaySeconds: todaySec,
        streakDays: todaySec > 0 ? 1 : 0,
        longestStreak: todaySec > 0 ? 1 : 0,
        settings: {},
      });
    }

    // ---- /api/quick ----
    if (pathname === '/api/quick' && method === 'GET') {
      const recent = Object.values(store.progress)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 5)
        .map((p) => {
          const meta = captureCurrentDocMeta(store, p.docKey);
          return {
            docKey: p.docKey,
            sourceTitle: meta.sourceTitle,
            title: meta.title,
            href: p.position.page ? `${meta.href}?page=${p.position.page}` : meta.href,
            position: p.position,
            progress: p.status === 'done' ? 1 : (p.position.scroll ?? 0),
          };
        });
      const bookmarks = store.bookmarks.slice(0, 5).map((bm) => {
        const meta = captureCurrentDocMeta(store, bm.docKey);
        return {
          id: bm.id,
          sourceTitle: meta.sourceTitle,
          docTitle: meta.title,
          label: bm.label,
          page: bm.page,
          href: bm.page ? `${meta.href}?page=${bm.page}` : meta.href,
        };
      });
      return jsonResp({
        recent,
        bookmarks,
        queue: [],
        dueCount: 0,
        dueCardsCount: 0,
        dueProblemsCount: 0,
      });
    }

    // ---- /api/dsa/submit: run judge on server, persist result locally ----
    if (pathname === '/api/dsa/submit' && method === 'POST') {
      const res = await origFetch(input, init);
      if (res.ok) {
        try {
          const data = (await res.clone().json()) as {
            submission?: GuestDsaSubmission;
            progress?: GuestDsaProgress;
          };
          if (data.submission && data.progress) {
            const pid = data.submission.problemId;
            const prevSubs = store.dsaSubmissions[pid] ?? [];
            store.dsaSubmissions[pid] = [data.submission, ...prevSubs].slice(0, 20);
            const prevProg = store.dsaProgress[pid];
            const solved = data.progress.status === 'solved' || prevProg?.status === 'solved';
            const bestRuntime =
              data.progress.status === 'solved' && data.progress.bestRuntimeMs != null
                ? prevProg?.bestRuntimeMs != null
                  ? Math.min(prevProg.bestRuntimeMs, data.progress.bestRuntimeMs)
                  : data.progress.bestRuntimeMs
                : (prevProg?.bestRuntimeMs ?? null);
            store.dsaProgress[pid] = {
              problemId: pid,
              status: solved ? 'solved' : 'attempted',
              bestLang: data.progress.bestLang ?? prevProg?.bestLang ?? null,
              bestRuntimeMs: bestRuntime,
              bestMemoryKb: data.progress.bestMemoryKb ?? prevProg?.bestMemoryKb ?? null,
              solvedAt: prevProg?.solvedAt ?? data.progress.solvedAt ?? null,
              updatedAt: now,
            };
            saveStore(store);
          }
        } catch {}
      }
      return res;
    }

    // ---- /api/dsa/problem: merge local guest progress & submissions ----
    if (pathname === '/api/dsa/problem' && method === 'GET') {
      const res = await origFetch(input, init);
      if (!res.ok) return res;
      try {
        const data = (await res.json()) as Record<string, unknown> & { problem?: { id: string } };
        const pid = data.problem?.id ?? searchParams.get('id') ?? '';
        const subs = store.dsaSubmissions[pid] ?? [];
        const latestCode: Record<string, string> = {};
        for (const s of subs) {
          if (!latestCode[s.language]) latestCode[s.language] = s.code;
        }
        return jsonResp({
          ...data,
          progress: store.dsaProgress[pid] ?? null,
          latestCode,
          submissions: subs,
          latestGrade: null,
        });
      } catch {
        return res;
      }
    }

    // ---- /api/dsa/problems: merge local guest solved/attempted badges ----
    if (pathname === '/api/dsa/problems' && method === 'GET') {
      const res = await origFetch(input, init);
      if (!res.ok) return res;
      try {
        const data = (await res.json()) as {
          total: number;
          counts: unknown;
          topics: unknown;
          problems: (Record<string, unknown> & { id: string })[];
        };
        let solvedCount = 0;
        let attemptedCount = 0;
        const problems = (data.problems ?? []).map((p) => {
          const st = store.dsaProgress[p.id];
          if (st?.status === 'solved') solvedCount++;
          else if (st?.status === 'attempted') attemptedCount++;
          return st
            ? {
                ...p,
                status: st.status,
                ...(st.bestLang ? { bestLang: st.bestLang } : {}),
                ...(st.bestRuntimeMs !== null ? { bestRuntimeMs: st.bestRuntimeMs } : {}),
                ...(st.solvedAt ? { solvedAt: st.solvedAt } : {}),
              }
            : p;
        });
        return jsonResp({ ...data, solvedCount, attemptedCount, problems });
      } catch {
        return res;
      }
    }

    return origFetch(input, init);
  };
}

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Hydrate SSR DOM & island `data-props` from local guest store BEFORE Preact islands mount. */
export function hydrateGuestDom(): void {
  if (!isGuestMode() || typeof document === 'undefined') return;
  const store = loadStore();

  // 1. Patch Practice island initial state
  const practiceHost = document.querySelector<HTMLElement>('[data-island="Practice"]');
  if (practiceHost?.dataset.props) {
    try {
      const props = JSON.parse(practiceHost.dataset.props) as { id?: string; initial?: unknown };
      if (props.id && store.practice[props.id]) {
        props.initial = store.practice[props.id];
        practiceHost.dataset.props = JSON.stringify(props);
      }
    } catch {}
  }

  // 2. Patch DsaWorkspace island initial state
  const dsaHost = document.querySelector<HTMLElement>('[data-island="DsaWorkspace"]');
  if (dsaHost?.dataset.props) {
    try {
      const props = JSON.parse(dsaHost.dataset.props) as {
        id?: string;
        problemId?: string;
        initialProgress?: unknown;
        initialCode?: Record<string, string>;
        initialSubmissions?: unknown[];
      };
      const pid = props.problemId || props.id || '';
      if (pid && (store.dsaProgress[pid] || store.dsaSubmissions[pid])) {
        const subs = store.dsaSubmissions[pid] ?? [];
        const latestCode: Record<string, string> = {};
        for (const s of subs) {
          if (!latestCode[s.language]) latestCode[s.language] = s.code;
        }
        props.initialProgress = store.dsaProgress[pid] ?? null;
        props.initialCode = latestCode;
        props.initialSubmissions = subs;
        dsaHost.dataset.props = JSON.stringify(props);
      }
    } catch {}
  }

  // 3. Patch Reader page state & sidebar ticks
  const reader = document.getElementById('appReader');
  if (reader?.dataset.docKey) {
    const docKey = reader.dataset.docKey;
    captureCurrentDocMeta(store, docKey);
    saveStore(store);
    const mine = store.progress[docKey];
    if (mine) {
      reader.dataset.status = mine.status;
      if (mine.position.scroll !== undefined) reader.dataset.scroll = String(mine.position.scroll);
      if (mine.position.heading) reader.dataset.heading = mine.position.heading;
      if (mine.status === 'done') {
        document.querySelectorAll<HTMLElement>('[data-act="done"]').forEach((b) => {
          b.dataset.state = 'done';
          b.setAttribute('aria-pressed', 'true');
        });
      }
    }
    const bm = store.bookmarks.find((x) => x.docKey === docKey);
    if (bm) {
      document.querySelectorAll<HTMLElement>('[data-act="bookmark"]').forEach((b) => {
        b.dataset.bookmarkId = String(bm.id);
        b.setAttribute('aria-pressed', 'true');
      });
    }
    if (store.queue.some((q) => q.docKey === docKey)) {
      reader.dataset.queued = '1';
      document.querySelectorAll<HTMLElement>('[data-act="queue"]').forEach((b) => {
        b.dataset.queued = 'true';
        b.setAttribute('aria-pressed', 'true');
      });
    }
    if (store.notes.some((n) => n.docKey === docKey && n.body.trim().length > 0)) {
      document.querySelectorAll<HTMLElement>('[data-act="notes"]').forEach((b) => {
        b.dataset.hasNote = 'true';
      });
    }
    const sourceId = reader.dataset.sourceId;
    if (sourceId) {
      document.querySelectorAll<HTMLAnchorElement>('#appNavTree a[data-path]').forEach((a) => {
        const p = store.progress[`${sourceId}:${a.dataset.path}`];
        const tick = a.querySelector('.tick');
        if (p && tick) {
          tick.className = `tick tick-${p.status}`;
        }
      });
    }
  }

  // 4. Patch Source Overview (`/s/:source`) ticks & progress bar
  const srcPage = document.querySelector<HTMLElement>('.src-page[data-source]');
  if (srcPage?.dataset.source) {
    const sid = srcPage.dataset.source;
    let doneCount = 0;
    const links = [...document.querySelectorAll<HTMLAnchorElement>('#src-tree a[data-path]')];
    for (const a of links) {
      const p = store.progress[`${sid}:${a.dataset.path}`];
      if (p) {
        const tick = a.querySelector('.tick');
        if (tick) tick.className = `tick tick-${p.status}`;
        if (p.status === 'done') doneCount++;
      }
    }
    if (doneCount > 0 && links.length > 0) {
      const progWrap = srcPage.querySelector('.src-prog');
      const bold = progWrap?.querySelector('.count b');
      const barSpan = progWrap?.querySelector<HTMLElement>('.bar > span');
      if (bold) bold.textContent = String(doneCount);
      if (barSpan) barSpan.style.width = `${Math.min(100, Math.round((doneCount / links.length) * 100))}%`;
    }
  }

  // 5. Patch `/problems` DSA & Design statuses
  const dsaList = document.getElementById('prob-dsa-list');
  if (dsaList) {
    let solved = 0;
    dsaList.querySelectorAll<HTMLLIElement>('li.dsa-item[data-dsa-id]').forEach((li) => {
      const pid = li.dataset.dsaId!;
      const st = store.dsaProgress[pid];
      if (!st) return;
      li.dataset.status = st.status;
      if (st.status === 'solved') solved++;
      const tick = li.querySelector('.tick');
      if (tick) tick.className = `tick tick-${st.status === 'solved' ? 'done' : 'reading'}`;
      const perf = li.querySelector('.dsa-row-perf');
      if (perf) {
        perf.textContent =
          st.status === 'solved'
            ? [st.bestLang?.toUpperCase(), st.bestRuntimeMs != null ? `${Math.round(st.bestRuntimeMs)}ms` : ''].filter(Boolean).join(' · ') || 'SOLVED'
            : 'Attempted';
        perf.classList.toggle('s-solid', st.status === 'solved');
      }
    });
    if (solved > 0) {
      const total = dsaList.querySelectorAll('li.dsa-item').length;
      const countEl = document.getElementById('prob-dsa-count');
      const isVi = document.documentElement.dataset.lang === 'vi';
      if (countEl) {
        countEl.textContent = isVi ? `${total} / ${total} bài · Đã giải ${solved}` : `${total} of ${total} · ${solved} solved`;
      }
    }
  }
  document.querySelectorAll<HTMLLIElement>('li.prob-item').forEach((li) => {
    const a = li.querySelector<HTMLAnchorElement>('a.prob-row');
    const id = a?.getAttribute('href')?.split('/problems/')[1];
    if (!id) return;
    const st = store.practice[decodeURIComponent(id)];
    if (!st) return;
    li.dataset.status = st.status;
    const tick = li.querySelector('.tick');
    if (tick) tick.className = `tick tick-${st.status === 'solid' ? 'done' : st.status === 'attempted' ? 'reading' : 'none'}`;
  });

  // 6. Patch `/notes` page with local guest notes, highlights & bookmarks
  const notesPanel = document.getElementById('nb-panel-notes');
  const hlsPanel = document.getElementById('nb-panel-highlights');
  const bmsPanel = document.getElementById('nb-panel-bookmarks');
  if (notesPanel && hlsPanel && bmsPanel) {
    const activeNotes = store.notes.filter((n) => n.body.trim().length > 0);
    if (activeNotes.length > 0) {
      notesPanel.querySelector('[data-empty="notes"]')?.setAttribute('hidden', '');
      const ol = document.createElement('ol');
      ol.className = 'rows';
      ol.id = 'nb-notes-list';
      ol.setAttribute('role', 'list');
      ol.innerHTML = activeNotes
        .map((n) => {
          const meta = captureCurrentDocMeta(store, n.docKey);
          const search = `${meta.sourceTitle} ${meta.title} ${n.body}`.toLowerCase();
          return `<li class="note-item" data-id="${n.id}" data-kind="note" data-search="${escHtml(search)}">
            <div class="note-row">
              <a class="note-head" href="${escHtml(n.page ? `${meta.href}?page=${n.page}` : meta.href)}">
                <span class="kicker">${escHtml(meta.sourceTitle)}${n.page ? ` · p. ${n.page}` : ''}</span>
                <span class="row-title">${escHtml(meta.title)}</span>
              </a>
              <button type="button" class="icon-btn nb-del" data-del-kind="note" data-del-id="${n.id}" aria-label="Delete">×</button>
            </div>
            <div class="note-plain">${escHtml(n.body.length > 600 ? `${n.body.slice(0, 600)}…` : n.body)}</div>
          </li>`;
        })
        .join('');
      notesPanel.append(ol);
      const badge = document.querySelector('[data-count="notes"]');
      if (badge) badge.textContent = String(activeNotes.length);
    }

    if (store.highlights.length > 0) {
      hlsPanel.querySelector('[data-empty="highlights"]')?.setAttribute('hidden', '');
      const ol = document.createElement('ol');
      ol.className = 'rows';
      ol.id = 'nb-hls-list';
      ol.setAttribute('role', 'list');
      ol.innerHTML = store.highlights
        .map((h) => {
          const meta = captureCurrentDocMeta(store, h.docKey);
          const search = `${meta.sourceTitle} ${meta.title} ${h.quote} ${h.note}`.toLowerCase();
          return `<li class="note-item" data-id="${escHtml(h.id)}" data-kind="highlight" data-search="${escHtml(search)}">
            <div class="note-row">
              <a class="note-head" href="${escHtml(h.page ? `${meta.href}?page=${h.page}` : meta.href)}">
                <span class="kicker">${escHtml(meta.sourceTitle)}</span>
                <span class="row-title">${escHtml(meta.title)}</span>
              </a>
              <button type="button" class="icon-btn nb-del" data-del-kind="highlight" data-del-id="${escHtml(h.id)}" aria-label="Delete">×</button>
            </div>
            <blockquote class="hl-quote hl-c-${escHtml(h.color)}">${escHtml(h.quote)}</blockquote>
            ${h.note.trim() ? `<div class="note-plain" style="margin-top:8px">${escHtml(h.note)}</div>` : ''}
          </li>`;
        })
        .join('');
      hlsPanel.append(ol);
      const badge = document.querySelector('[data-count="highlights"]');
      if (badge) badge.textContent = String(store.highlights.length);
    }

    if (store.bookmarks.length > 0) {
      bmsPanel.querySelector('[data-empty="bookmarks"]')?.setAttribute('hidden', '');
      const ol = document.createElement('ol');
      ol.className = 'rows';
      ol.id = 'nb-bms-list';
      ol.setAttribute('role', 'list');
      ol.innerHTML = store.bookmarks
        .map((b) => {
          const meta = captureCurrentDocMeta(store, b.docKey);
          const search = `${meta.sourceTitle} ${meta.title} ${b.label ?? ''}`.toLowerCase();
          return `<li class="bm-item" data-id="${b.id}" data-kind="bookmark" data-search="${escHtml(search)}">
            <div class="bm-row">
              <a class="bm-link" href="${escHtml(b.page ? `${meta.href}?page=${b.page}` : meta.href)}">
                <span class="bm-main">
                  <span class="kicker">${escHtml(meta.sourceTitle)}</span>
                  <span class="row-title">${escHtml(b.label || meta.title)}</span>
                </span>
              </a>
              <button type="button" class="icon-btn nb-del" data-del-kind="bookmark" data-del-id="${b.id}" aria-label="Delete">×</button>
            </div>
          </li>`;
        })
        .join('');
      bmsPanel.append(ol);
      const badge = document.querySelector('[data-count="bookmarks"]');
      if (badge) badge.textContent = String(store.bookmarks.length);
    }
  }
}

if (typeof window !== 'undefined' && isGuestMode()) {
  installGuestFetchInterceptor();
}

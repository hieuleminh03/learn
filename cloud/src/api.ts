import katex from 'katex';
import { qrToSvg } from '../../src/lib/qr';
import type { HighlightColor, OfflinePack, Position, ProgressStatus, SyncPushPayload, SyncStatus } from '../../src/lib/types';
import {
  buildDeviceCookieHeader,
  buildGuestCookieHeader,
  claimCloudAuth,
  clearCookieHeader,
  createCloudPairToken,
  DEVICE_COOKIE,
  GUEST_COOKIE,
  guestSafeEnv,
  listCloudSyncDevices,
  revokeCloudSyncDevice,
} from './auth';
import {
  addActivity,
  addBookmark,
  addToQueue,
  appendNote,
  countDueCards,
  createCard,
  createCardsBatch,
  createHighlight,
  DAILY_GOAL_KEY,
  deleteBookmark,
  deleteCard,
  deleteHighlight,
  deleteNote,
  duePractice,
  exportSnapshot,
  getBookmarksRows,
  getCard,
  getCardsRows,
  getContinueItems,
  getGoalsSummary,
  getHighlight,
  getHighlightsRows,
  getNote,
  getPractice,
  getProgress,
  getQueueRows,
  GRADES,
  HIGHLIGHT_COLORS,
  importSnapshot,
  listBookmarks,
  listNotes,
  parseCardGrade,
  pullSyncData,
  pushSyncData,
  recentActivity,
  recentProgress,
  removeFromQueue,
  reorderQueue,
  savePractice,
  saveProgress,
  setSetting,
  setSettings,
  sourceProgress,
  today,
  updateCard,
  updateHighlight,
  updateNote,
  upsertNote,
  type GradeName,
} from './d1';
import type { AuthContext, Env } from './env';
import {
  docHref,
  getCatalog,
  getRenderedDoc,
  getSourceById,
  getSourceToc,
  getTocChildren,
  getTocSlice,
  rawHref,
  splitDocPath,
} from './r2';
import { CLOUD_SEARCH_KINDS, cloudSearch, type CloudSearchKind } from './search';
import { handleReleasesDownload, handleReleasesLatest } from './releases';
import {
  handleAiChat,
  handleAiConfig,
  handleAiStatus,
  handleAiTaskFiles,
  handleAiThreadById,
  handleAiThreads,
  handleAiTranslate,
} from './ai';
import { isSupportedCodeLang, MAX_CODE_BYTES, MAX_STDIN_BYTES, runCode } from './code-runner';
import {
  handleDsaProblem,
  handleDsaProblems,
  handleDsaRun,
  handleDsaSubmit,
  handleProblemsGrade,
} from './dsa';
import { handleBugleGet, handleBugleRefresh } from './bugle';
import { handleDocTranslate, handleDocTranslateStatus } from './doc-translate';
import { handleLinkPreview } from './preview';

const APP_VERSION = '0.1.0';
const STATUSES: ProgressStatus[] = ['none', 'reading', 'done'];
const MAX_BODY = 1_000_000;
const MAX_QUOTE = 20_000;
const MAX_NOTE = 100_000;
const MAX_CARD_TEXT = 50_000;
const MAX_HEARTBEAT = 300;
const MAX_PREVIEW_MD = 250_000;

export const json = (data: unknown, status = 200, extraHeaders?: Record<string, string>) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });

export const fail = (status: number, error: string) => json({ error }, status);

async function readJson(request: Request): Promise<Record<string, unknown> | Response> {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return fail(415, 'expected application/json');
  try {
    const body: unknown = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : fail(400, 'expected a JSON object');
  } catch {
    return fail(400, 'invalid JSON');
  }
}

const isDocKey = (v: unknown): v is string => typeof v === 'string' && v.length < 4096 && /^[\w.-]+:.+/.test(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const badRev = (rev: unknown) => rev !== undefined && rev !== null && !(typeof rev === 'number' && Number.isFinite(rev));
const intParam = (v: string | null, min: number, max: number, fallback: number): number => {
  const n = Number(v);
  return v !== null && Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

// ---------- Cloud Sync Status (shared with /sync SSR page) ----------

export interface CloudSyncStatus extends SyncStatus {
  cloudMode: true;
  cloudUrl: string;
  canAdmin: boolean;
  role: 'owner' | 'device';
}

export async function getCloudSyncStatus(url: URL, env: Env, auth: AuthContext): Promise<CloudSyncStatus> {
  const devices = await listCloudSyncDevices(env, false);
  return {
    cloudMode: true,
    cloudUrl: url.origin,
    canAdmin: auth.isOwner,
    role: auth.isOwner ? 'owner' : 'device',
    localUrl: url.origin,
    lanUrls: [],
    tailscaleIpUrl: null,
    tailscaleHttpsUrl: url.origin,
    tailscaleServeActive: true,
    remoteEnabled: true,
    isLoopback: auth.isOwner,
    pairedDevices: devices,
    serverTime: new Date().toISOString(),
  };
}

// ---------- Safe Lightweight Markdown + KaTeX + Code Preview ----------

const escHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function renderMathTex(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex.trim(), { displayMode, throwOnError: false, strict: 'ignore' });
  } catch {
    return displayMode ? `<pre><code>${escHtml(tex)}</code></pre>` : `<code>${escHtml(tex)}</code>`;
  }
}

function renderInlineMarkdown(raw: string): string {
  const tokens: string[] = [];
  const stash = (html: string) => {
    const id = tokens.length;
    tokens.push(html);
    return `\u0000T${id}\u0000`;
  };

  // 1. Inline code
  let s = raw.replace(/`([^`\n]+)`/g, (_, code: string) => stash(`<code>${escHtml(code)}</code>`));
  // 2. Inline math $...$
  s = s.replace(/(?<!\\)\$([^\n$]+?)(?<!\\)\$/g, (_, tex: string) => stash(renderMathTex(tex, false)));
  // 3. Escape all remaining raw HTML so XSS is impossible
  s = escHtml(s);
  // 4. Safe links [label](https://... or /...)
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g, (_, label: string, href: string) => {
    const ext = href.startsWith('http') ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${href}"${ext}>${label}</a>`;
  });
  // 5. Bold, italic, strikethrough
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  return s.replace(/\u0000T(\d+)\u0000/g, (_, idx: string) => tokens[Number(idx)] ?? '');
}

function renderLightweightPreview(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = line.match(/^```([\w.+-]*)\s*$/);
    if (fence) {
      const lang = fence[1] || 'text';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      out.push(
        `<div class="codeblock"><div class="codeblock-head"><span class="codeblock-lang">${escHtml(lang)}</span></div><pre><code class="language-${escHtml(lang)}">${escHtml(codeLines.join('\n'))}</code></pre></div>`,
      );
      continue;
    }

    // Display math $$...$$
    if (line.trim().startsWith('$$')) {
      const single = line.trim().match(/^\$\$(.+)\$\$$/);
      if (single) {
        out.push(`<div class="math-display">${renderMathTex(single[1]!, true)}</div>`);
        i++;
        continue;
      }
      const mathLines: string[] = [line.trim().slice(2)];
      i++;
      while (i < lines.length && !lines[i]!.trim().endsWith('$$')) {
        mathLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) {
        mathLines.push(lines[i]!.trim().slice(0, -2));
        i++;
      }
      out.push(`<div class="math-display">${renderMathTex(mathLines.join('\n'), true)}</div>`);
      continue;
    }

    // Headings
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const lvl = heading[1]!.length;
      out.push(`<h${lvl}>${renderInlineMarkdown(heading[2]!.trim())}</h${lvl}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
      out.push('<hr />');
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i]!.startsWith('>')) {
        qLines.push(lines[i]!.replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote><p>${renderInlineMarkdown(qLines.join('\n')).replace(/\n/g, '<br />')}</p></blockquote>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) {
        items.push(`<li>${renderInlineMarkdown(lines[i]!.replace(/^\s*[-*+]\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(`<li>${renderInlineMarkdown(lines[i]!.replace(/^\s*\d+\.\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Paragraph
    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !/^(?:```|\$\$|#{1,6}\s|>|\s*[-*+]\s+|\s*\d+\.\s+)/.test(lines[i]!)
    ) {
      pLines.push(lines[i]!);
      i++;
    }
    out.push(`<p>${renderInlineMarkdown(pLines.join('\n')).replace(/\n/g, '<br />')}</p>`);
  }

  return out.join('\n');
}

function extractRawAssets(html: string): string[] {
  const out = new Set<string>();
  const re = /(?:src|href)=["'](\/raw\/[^"'\s#?]+(?:\?[^"'\s#]*)?)["']/gi;
  for (const m of html.matchAll(re)) if (m[1]) out.add(m[1]);
  return [...out];
}

// ---------- Main API Router ----------

export async function handleApiRequest(
  request: Request,
  url: URL,
  env: Env,
  ctx: ExecutionContext,
  auth: AuthContext,
): Promise<Response> {
  const { pathname, searchParams } = url;
  const method = request.method.toUpperCase();

  // ---- /api/sync/health (public) ----
  if (pathname === '/api/sync/health') {
    if (method !== 'GET') return fail(405, 'method not allowed');
    return json({ ok: true, app: 'learn', version: APP_VERSION, cloudMode: true, serverTime: new Date().toISOString() });
  }

  // ---- /api/sync/claim (public: passcode OR token OR 6-char code) ----
  if (pathname === '/api/sync/claim') {
    if (method !== 'POST') return fail(405, 'method not allowed');
    const b = await readJson(request);
    if (b instanceof Response) return b;
    const res = await claimCloudAuth(env, {
      passcode: typeof b.passcode === 'string' ? b.passcode : undefined,
      token: typeof b.token === 'string' ? b.token : undefined,
      code: typeof b.code === 'string' ? b.code : undefined,
      deviceName: typeof b.deviceName === 'string' ? b.deviceName : undefined,
    });
    if ('error' in res) return fail(res.status, res.error);
    const headers = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    headers.append('Set-Cookie', buildDeviceCookieHeader(res.bearerToken, url));
    headers.append('Set-Cookie', clearCookieHeader(GUEST_COOKIE, url));
    return new Response(JSON.stringify({ ok: true, device: res.device, token: res.bearerToken }), { status: 200, headers });
  }

  // ---- /api/sync/guest (public: enter public library as guest) ----
  if (pathname === '/api/sync/guest') {
    if (method !== 'POST') return fail(405, 'method not allowed');
    return json({ ok: true, guest: true }, 200, {
      'Set-Cookie': buildGuestCookieHeader(url),
    });
  }

  // ---- /api/sync/logout (public: clear device & guest cookies) ----
  if (pathname === '/api/sync/logout') {
    if (method !== 'POST') return fail(405, 'method not allowed');
    const headers = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    headers.append('Set-Cookie', clearCookieHeader(DEVICE_COOKIE, url));
    headers.append('Set-Cookie', clearCookieHeader(GUEST_COOKIE, url));
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  }

  // Everything below requires authentication (enforced in worker.ts too; defense-in-depth).
  if (!auth.authenticated) return fail(401, 'device authentication required');

  // ---- Guest mode isolation: zero owner D1 reads/writes, zero quota/AI/APK endpoints ----
  if (auth.isGuest) {
    // Public Bugle editions are shared read-only content in D1.
    if (pathname === '/api/bugle' && method === 'GET') {
      return handleBugleGet(request, url, env);
    }
    if (
      pathname.startsWith('/api/ai/') ||
      pathname.startsWith('/api/releases/') ||
      pathname === '/api/bugle/refresh' ||
      pathname === '/api/sync/pair' ||
      pathname === '/api/sync/devices' ||
      pathname === '/api/sync/export' ||
      pathname === '/api/sync/import' ||
      pathname === '/api/sync/push'
    ) {
      return fail(403, 'sign-in required for this feature');
    }
    if (pathname === '/api/problems/grade') {
      if (method === 'GET') return json({ grade: null });
      return fail(403, 'sign-in required for AI grading');
    }
    if (pathname === '/api/sync/status') {
      return json({
        cloudMode: true,
        cloudUrl: url.origin,
        canAdmin: false,
        role: 'guest',
        guest: true,
        localUrl: url.origin,
        lanUrls: [],
        tailscaleIpUrl: null,
        tailscaleHttpsUrl: url.origin,
        tailscaleServeActive: false,
        remoteEnabled: false,
        isLoopback: false,
        pairedDevices: [],
        serverTime: new Date().toISOString(),
      });
    }
    if (pathname === '/api/sync/pull') {
      return json({
        serverTime: new Date().toISOString(),
        progress: [],
        notes: [],
        bookmarks: [],
        highlights: [],
        cards: [],
        queue: [],
        practice: [],
        activity: [],
        settings: [],
        tombstones: [],
      });
    }
    if (
      method !== 'GET' &&
      (pathname === '/api/progress' ||
        pathname === '/api/notes' ||
        pathname === '/api/bookmarks' ||
        pathname === '/api/practice' ||
        pathname === '/api/activity' ||
        pathname === '/api/goals' ||
        pathname === '/api/queue' ||
        pathname === '/api/highlights' ||
        pathname === '/api/cards')
    ) {
      return json({ ok: true, guest: true });
    }
    env = guestSafeEnv(env);
  }

  // ---- /api/sync/status ----
  if (pathname === '/api/sync/status') {
    if (method !== 'GET') return fail(405, 'method not allowed');
    return json(await getCloudSyncStatus(url, env, auth));
  }

  // ---- /api/sync/pair (owner-only) ----
  if (pathname === '/api/sync/pair') {
    if (method !== 'POST') return fail(405, 'method not allowed');
    if (!auth.isOwner) return fail(403, 'pairing tokens require owner authentication');
    const { token, code, expiresAt } = await createCloudPairToken(env);
    const pairUrl = `${url.origin}/pair?token=${encodeURIComponent(token)}`;
    const qrSvg = qrToSvg(pairUrl);
    return json({
      token,
      code,
      expiresAt,
      pairUrl,
      qrSvg,
      urls: {
        localUrl: url.origin,
        lanUrls: [],
        tailscaleIpUrl: null,
        tailscaleHttpsUrl: url.origin,
      },
    });
  }

  // ---- /api/sync/devices ----
  if (pathname === '/api/sync/devices') {
    if (method === 'GET') return json(await listCloudSyncDevices(env, false));
    if (method === 'DELETE') {
      if (!auth.isOwner) return fail(403, 'device revocation requires owner authentication');
      const id = searchParams.get('id')?.trim();
      if (!id) return fail(400, 'id is required');
      return (await revokeCloudSyncDevice(env, id)) ? new Response(null, { status: 204 }) : fail(404, 'device not found');
    }
    return fail(405, 'method not allowed');
  }

  // ---- /api/sync/pull ----
  if (pathname === '/api/sync/pull') {
    if (method !== 'GET') return fail(405, 'method not allowed');
    return json(await pullSyncData(env, searchParams.get('since')));
  }

  // ---- /api/sync/push ----
  if (pathname === '/api/sync/push') {
    if (method !== 'POST') return fail(405, 'method not allowed');
    const b = await readJson(request);
    if (b instanceof Response) return b;
    return json(await pushSyncData(env, b as SyncPushPayload));
  }

  // ---- /api/sync/events (clean 204 stops EventSource retry storms on Workers) ----
  if (pathname === '/api/sync/events') {
    if (method !== 'GET') return fail(405, 'method not allowed');
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  }

  // ---- /api/sync/export ----
  if (pathname === '/api/sync/export') {
    if (method !== 'GET') return fail(405, 'method not allowed');
    const snap = await exportSnapshot(env);
    return new Response(JSON.stringify(snap, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="lib-backup-${today()}.json"`,
      },
    });
  }

  // ---- /api/sync/import ----
  if (pathname === '/api/sync/import') {
    if (method !== 'POST') return fail(405, 'method not allowed');
    const b = await readJson(request);
    if (b instanceof Response) return b;
    return json(await importSnapshot(env, b));
  }

  // ---- /api/progress ----
  if (pathname === '/api/progress') {
    if (method === 'GET') {
      const key = searchParams.get('docKey');
      if (key !== null) return isDocKey(key) ? json(await getProgress(env, key)) : fail(400, 'invalid docKey');
      const source = searchParams.get('source');
      if (source !== null) return json(await sourceProgress(env, source));
      return json(await recentProgress(env, intParam(searchParams.get('recent'), 1, 1000, 8)));
    }
    if (method === 'POST') {
      const body = await readJson(request);
      if (body instanceof Response) return body;
      const { docKey, status, position } = body;
      if (!isDocKey(docKey)) return fail(400, 'invalid docKey');
      if (status !== undefined && !STATUSES.includes(status as ProgressStatus)) return fail(400, 'status must be none, reading or done');
      const pos: Partial<Position> = {};
      if (position !== undefined) {
        if (!position || typeof position !== 'object') return fail(400, 'position must be an object');
        const { scroll, heading, page } = position as Record<string, unknown>;
        if (scroll !== undefined) {
          if (typeof scroll !== 'number' || !(scroll >= 0 && scroll <= 1)) return fail(400, 'position.scroll must be a number from 0 to 1');
          pos.scroll = scroll;
        }
        if (heading !== undefined && heading !== null && typeof heading !== 'string') return fail(400, 'position.heading must be a string');
        if (heading !== undefined) pos.heading = (heading as string | null) ?? undefined;
        if (page !== undefined && page !== null && !(isInt(page) && page >= 1)) return fail(400, 'position.page must be a positive integer');
        if (page !== undefined) pos.page = (page as number | null) ?? undefined;
      }
      return json(await saveProgress(env, docKey, { status: status as ProgressStatus | undefined, position: pos }));
    }
    return fail(405, 'method not allowed');
  }

  // ---- /api/notes ----
  if (pathname === '/api/notes') {
    if (method === 'GET') {
      const id = searchParams.get('id');
      if (id !== null) {
        const note = await getNote(env, Number(id));
        return note ? json(note) : fail(404, 'note not found');
      }
      const docKey = searchParams.get('docKey');
      if (docKey !== null) return isDocKey(docKey) ? json(await listNotes(env, { docKey })) : fail(400, 'invalid docKey');
      return json(await listNotes(env, { limit: intParam(searchParams.get('limit'), 1, 5000, 500) }));
    }
    if (method === 'POST') {
      const b = await readJson(request);
      if (b instanceof Response) return b;
      if (!isDocKey(b.docKey)) return fail(400, 'invalid docKey');
      if (typeof b.body !== 'string' || b.body.length > MAX_BODY) return fail(400, 'body must be a string');
      if (b.page !== undefined && b.page !== null && !(isInt(b.page) && b.page >= 1)) return fail(400, 'page must be a positive integer');
      if (badRev(b.rev)) return fail(400, 'rev must be a number');
      if (b.append === true) {
        const { note, created } = await appendNote(env, b.docKey, b.body, (b.page as number | null | undefined) ?? null);
        return json(note, created ? 201 : 200);
      }
      const { note, created } = await upsertNote(
        env,
        b.docKey,
        b.body,
        (b.page as number | null | undefined) ?? null,
        (b.rev as number | null | undefined) ?? null,
      );
      return json(note, created ? 201 : 200);
    }
    if (method === 'PUT' || method === 'PATCH') {
      const b = await readJson(request);
      if (b instanceof Response) return b;
      if (!isInt(b.id)) return fail(400, 'id must be an integer');
      if (typeof b.body !== 'string' || b.body.length > MAX_BODY) return fail(400, 'body must be a string');
      if (badRev(b.rev)) return fail(400, 'rev must be a number');
      const note = await updateNote(env, b.id, b.body, (b.rev as number | null | undefined) ?? null);
      return note ? json(note) : fail(404, 'note not found');
    }
    if (method === 'DELETE') {
      const id = Number(searchParams.get('id'));
      if (!Number.isInteger(id)) return fail(400, 'id must be an integer');
      return (await deleteNote(env, id)) ? new Response(null, { status: 204 }) : fail(404, 'note not found');
    }
    return fail(405, 'method not allowed');
  }

  // ---- /api/bookmarks ----
  if (pathname === '/api/bookmarks') {
    if (method === 'GET') {
      const docKey = searchParams.get('docKey');
      if (docKey !== null && !isDocKey(docKey)) return fail(400, 'invalid docKey');
      return json(await listBookmarks(env, docKey ?? undefined));
    }
    if (method === 'POST') {
      const b = await readJson(request);
      if (b instanceof Response) return b;
      if (!isDocKey(b.docKey)) return fail(400, 'invalid docKey');
      if (b.page !== undefined && b.page !== null && !(isInt(b.page) && b.page >= 1)) return fail(400, 'page must be a positive integer');
      for (const k of ['heading', 'label'] as const) {
        if (b[k] !== undefined && b[k] !== null && typeof b[k] !== 'string') return fail(400, `${k} must be a string`);
      }
      const bm = await addBookmark(
        env,
        b.docKey,
        (b.page as number | null | undefined) ?? null,
        (b.heading as string | null | undefined) ?? null,
        (b.label as string | null | undefined) ?? null,
      );
      return json(bm, 201);
    }
    if (method === 'DELETE') {
      const id = Number(searchParams.get('id'));
      if (!Number.isInteger(id)) return fail(400, 'id must be an integer');
      return (await deleteBookmark(env, id)) ? new Response(null, { status: 204 }) : fail(404, 'bookmark not found');
    }
    return fail(405, 'method not allowed');
  }

  // ---- /api/practice ----
  if (pathname === '/api/practice') {
    const catalog = await getCatalog(env, ctx);
    const known = (id: unknown): id is string => typeof id === 'string' && catalog.problems.some((p) => p.id === id);
    if (method === 'GET') {
      if (searchParams.get('due')) return json(await duePractice(env, catalog));
      const id = searchParams.get('id');
      return known(id) ? json(await getPractice(env, id)) : fail(404, 'unknown problem');
    }
    if (method === 'POST') {
      const b = await readJson(request);
      if (b instanceof Response) return b;
      if (!known(b.id)) return fail(404, 'unknown problem');
      if (b.answer !== undefined && (typeof b.answer !== 'string' || b.answer.length > MAX_BODY)) return fail(400, 'answer must be a string');
      if (b.revealed !== undefined && !(isInt(b.revealed) && b.revealed >= 0)) return fail(400, 'revealed must be a non-negative integer');
      if (b.grade !== undefined && !GRADES.includes(b.grade as GradeName)) return fail(400, `grade must be one of ${GRADES.join(', ')}`);
      if (badRev(b.rev)) return fail(400, 'rev must be a number');
      return json(
        await savePractice(env, b.id, {
          answer: b.answer as string | undefined,
          revealed: b.revealed as number | undefined,
          grade: b.grade as GradeName | undefined,
          rev: b.rev as number | null | undefined,
        }),
      );
    }
    return fail(405, 'method not allowed');
  }

  // ---- /api/activity ----
  if (pathname === '/api/activity') {
    if (method === 'GET') return json(await recentActivity(env, intParam(searchParams.get('days'), 1, 3660, 182)));
    if (method === 'POST') {
      const b = await readJson(request);
      if (b instanceof Response) return b;
      if (typeof b.seconds !== 'number' || !Number.isFinite(b.seconds) || b.seconds <= 0 || b.seconds > MAX_HEARTBEAT) {
        return fail(400, `seconds must be a number from 1 to ${MAX_HEARTBEAT}`);
      }
      return json(await addActivity(env, Math.round(b.seconds)));
    }
    return fail(405, 'method not allowed');
  }

  // ---- /api/goals ----
  if (pathname === '/api/goals') {
    if (method === 'GET') return json(await getGoalsSummary(env));
    if (method === 'PUT' || method === 'POST' || method === 'PATCH') {
      const b = await readJson(request);
      if (b instanceof Response) return b;
      const updates: Record<string, string> = {};
      if (b.dailyGoalMinutes !== undefined) {
        if (!isInt(b.dailyGoalMinutes) || b.dailyGoalMinutes < 5 || b.dailyGoalMinutes > 600) {
          return fail(400, 'dailyGoalMinutes must be an integer from 5 to 600');
        }
        updates[DAILY_GOAL_KEY] = String(b.dailyGoalMinutes);
      }
      if (b.key !== undefined) {
        if (typeof b.key !== 'string' || !b.key.trim() || b.key.length > 128) return fail(400, 'invalid key');
        if (typeof b.value !== 'string' || b.value.length > 4096) return fail(400, 'value must be a string');
        updates[b.key.trim()] = b.value;
      }
      if (b.settings !== undefined) {
        if (!b.settings || typeof b.settings !== 'object' || Array.isArray(b.settings)) return fail(400, 'settings must be an object');
        for (const [k, v] of Object.entries(b.settings as Record<string, unknown>)) {
          if (!k.trim() || k.length > 128 || typeof v !== 'string' || v.length > 4096) return fail(400, `invalid setting ${k}`);
          updates[k.trim()] = v;
        }
      }
      const keys = Object.keys(updates);
      if (!keys.length) return fail(400, 'no updates provided');
      if (keys.length === 1) await setSetting(env, keys[0]!, updates[keys[0]!]!);
      else await setSettings(env, updates);
      return json(await getGoalsSummary(env));
    }
    return fail(405, 'method not allowed');
  }

  // ---- /api/queue ----
  if (pathname === '/api/queue') {
    const catalog = await getCatalog(env, ctx);
    if (method === 'GET') return json(await getQueueRows(env, catalog, ctx));
    if (method === 'POST') {
      const b = await readJson(request);
      if (b instanceof Response) return b;
      if (!isDocKey(b.docKey)) return fail(400, 'invalid docKey');
      if (b.position !== undefined && (!isInt(b.position) || b.position < 0)) return fail(400, 'position must be a non-negative integer');
      await addToQueue(env, b.docKey, b.position as number | undefined);
      const row = (await getQueueRows(env, catalog, ctx)).find((r) => r.docKey === b.docKey);
      return json(row ?? { docKey: b.docKey }, 201);
    }
    if (method === 'PATCH') {
      const b = await readJson(request);
      if (b instanceof Response) return b;
      const list = b.docKeys ?? b.order;
      if (!Array.isArray(list) || !list.every((k) => isDocKey(k))) return fail(400, 'docKeys must be an array of docKeys');
      await reorderQueue(env, list);
      return json(await getQueueRows(env, catalog, ctx));
    }
    if (method === 'DELETE') {
      const docKey = searchParams.get('docKey');
      if (!isDocKey(docKey)) return fail(400, 'invalid docKey');
      return (await removeFromQueue(env, docKey)) ? new Response(null, { status: 204 }) : fail(404, 'queue item not found');
    }
    return fail(405, 'method not allowed');
  }

  // ---- /api/highlights ----
  if (pathname === '/api/highlights') {
    const catalog = await getCatalog(env, ctx);
    if (method === 'GET') {
      const id = searchParams.get('id');
      if (id !== null) {
        const h = await getHighlight(env, id);
        if (!h) return fail(404, 'highlight not found');
        const rows = await getHighlightsRows(env, catalog, { docKey: h.docKey }, ctx);
        return json(rows.find((r) => r.id === h.id) ?? h);
      }
      const docKey = searchParams.get('docKey');
      if (docKey !== null) {
        if (!isDocKey(docKey)) return fail(400, 'invalid docKey');
        return json(await getHighlightsRows(env, catalog, { docKey }, ctx));
      }
      return json(await getHighlightsRows(env, catalog, { limit: intParam(searchParams.get('limit'), 1, 5000, 500) }, ctx));
    }
    if (method === 'POST') {
      const b = await readJson(request);
      if (b instanceof Response) return b;
      if (!isDocKey(b.docKey)) return fail(400, 'invalid docKey');
      if (typeof b.quote !== 'string' || !b.quote.trim() || b.quote.length > MAX_QUOTE) return fail(400, 'quote must be a non-empty string');
      if (b.page !== undefined && b.page !== null && !(isInt(b.page) && b.page >= 1)) return fail(400, 'page must be a positive integer');
      if (b.prefix !== undefined && b.prefix !== null && (typeof b.prefix !== 'string' || b.prefix.length > 500)) return fail(400, 'invalid prefix');
      if (b.suffix !== undefined && b.suffix !== null && (typeof b.suffix !== 'string' || b.suffix.length > 500)) return fail(400, 'invalid suffix');
      if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > MAX_NOTE)) return fail(400, 'invalid note');
      if (b.color !== undefined && !HIGHLIGHT_COLORS.includes(b.color as HighlightColor)) {
        return fail(400, `color must be one of ${HIGHLIGHT_COLORS.join(', ')}`);
      }
      if (b.id !== undefined && (typeof b.id !== 'string' || b.id.length > 128)) return fail(400, 'invalid id');
      const hl = await createHighlight(env, {
        id: b.id as string | undefined,
        docKey: b.docKey,
        page: (b.page as number | null | undefined) ?? null,
        quote: b.quote,
        prefix: (b.prefix as string | null | undefined) ?? null,
        suffix: (b.suffix as string | null | undefined) ?? null,
        note: (b.note as string | undefined) ?? '',
        color: (b.color as HighlightColor | undefined) ?? 'accent',
      });
      const rows = await getHighlightsRows(env, catalog, { docKey: hl.docKey }, ctx);
      return json(rows.find((r) => r.id === hl.id) ?? hl, 201);
    }
    if (method === 'PATCH' || method === 'PUT') {
      const b = await readJson(request);
      if (b instanceof Response) return b;
      if (typeof b.id !== 'string' || !b.id.trim()) return fail(400, 'id is required');
      if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > MAX_NOTE)) return fail(400, 'invalid note');
      if (b.quote !== undefined && (typeof b.quote !== 'string' || !b.quote.trim() || b.quote.length > MAX_QUOTE)) return fail(400, 'invalid quote');
      if (b.color !== undefined && !HIGHLIGHT_COLORS.includes(b.color as HighlightColor)) {
        return fail(400, `color must be one of ${HIGHLIGHT_COLORS.join(', ')}`);
      }
      const hl = await updateHighlight(env, b.id, {
        note: b.note as string | undefined,
        color: b.color as HighlightColor | undefined,
        quote: b.quote as string | undefined,
      });
      if (!hl) return fail(404, 'highlight not found');
      const rows = await getHighlightsRows(env, catalog, { docKey: hl.docKey }, ctx);
      return json(rows.find((r) => r.id === hl.id) ?? hl);
    }
    if (method === 'DELETE') {
      const id = searchParams.get('id')?.trim();
      if (!id) return fail(400, 'id is required');
      return (await deleteHighlight(env, id)) ? new Response(null, { status: 204 }) : fail(404, 'highlight not found');
    }
    return fail(405, 'method not allowed');
  }

  // ---- /api/cards ----
  if (pathname === '/api/cards') {
    const catalog = await getCatalog(env, ctx);
    if (method === 'GET') {
      const id = searchParams.get('id');
      if (id !== null) {
        const c = await getCard(env, id);
        if (!c) return fail(404, 'card not found');
        const rows = await getCardsRows(env, catalog, { limit: 500 }, ctx);
        return json(rows.find((r) => r.id === c.id) ?? c);
      }
      const due = searchParams.get('due') === '1' || searchParams.get('due') === 'true';
      const docKey = searchParams.get('docKey');
      if (docKey !== null && !isDocKey(docKey)) return fail(400, 'invalid docKey');
      const limit = intParam(searchParams.get('limit'), 1, 5000, 500);
      return json(await getCardsRows(env, catalog, { due, docKey: docKey ?? undefined, limit }, ctx));
    }
    if (method === 'POST') {
      const b = await readJson(request);
      if (b instanceof Response) return b;
      if (Array.isArray(b.cards)) {
        if (b.cards.length === 0 || b.cards.length > 50) return fail(400, 'cards batch must contain 1 to 50 items');
        const cleaned: { id?: string; docKey?: string | null; front: string; back: string; dueAt?: string }[] = [];
        for (const rawItem of b.cards) {
          if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) return fail(400, 'each card must be an object');
          const item = rawItem as Record<string, unknown>;
          if (item.docKey !== undefined && item.docKey !== null && !isDocKey(item.docKey)) return fail(400, 'invalid docKey');
          if (typeof item.front !== 'string' || !item.front.trim() || item.front.length > MAX_CARD_TEXT) return fail(400, 'front must be a non-empty string');
          if (typeof item.back !== 'string' || !item.back.trim() || item.back.length > MAX_CARD_TEXT) return fail(400, 'back must be a non-empty string');
          cleaned.push({
            id: typeof item.id === 'string' && item.id.length <= 128 ? item.id : undefined,
            docKey: (item.docKey as string | null | undefined) ?? null,
            front: item.front.trim(),
            back: item.back.trim(),
            dueAt: typeof item.dueAt === 'string' ? item.dueAt : undefined,
          });
        }
        const created = await createCardsBatch(env, cleaned);
        return json({ ok: true, created }, 201);
      }
      if (b.docKey !== undefined && b.docKey !== null && !isDocKey(b.docKey)) return fail(400, 'invalid docKey');
      if (typeof b.front !== 'string' || !b.front.trim() || b.front.length > MAX_CARD_TEXT) return fail(400, 'front must be a non-empty string');
      if (typeof b.back !== 'string' || !b.back.trim() || b.back.length > MAX_CARD_TEXT) return fail(400, 'back must be a non-empty string');
      if (b.id !== undefined && (typeof b.id !== 'string' || b.id.length > 128)) return fail(400, 'invalid id');
      if (b.dueAt !== undefined && typeof b.dueAt !== 'string') return fail(400, 'dueAt must be an ISO string');
      const card = await createCard(env, {
        id: b.id as string | undefined,
        docKey: (b.docKey as string | null | undefined) ?? null,
        front: b.front.trim(),
        back: b.back.trim(),
        dueAt: b.dueAt as string | undefined,
      });
      const rows = await getCardsRows(env, catalog, { docKey: card.docKey ?? undefined, limit: 100 }, ctx);
      return json(rows.find((r) => r.id === card.id) ?? card, 201);
    }
    if (method === 'PATCH' || method === 'PUT') {
      const b = await readJson(request);
      if (b instanceof Response) return b;
      if (typeof b.id !== 'string' || !b.id.trim()) return fail(400, 'id is required');
      if (b.docKey !== undefined && b.docKey !== null && !isDocKey(b.docKey)) return fail(400, 'invalid docKey');
      if (b.front !== undefined && (typeof b.front !== 'string' || !b.front.trim() || b.front.length > MAX_CARD_TEXT)) return fail(400, 'invalid front');
      if (b.back !== undefined && (typeof b.back !== 'string' || !b.back.trim() || b.back.length > MAX_CARD_TEXT)) return fail(400, 'invalid back');
      let grade = undefined;
      if (b.grade !== undefined) {
        const g = parseCardGrade(b.grade);
        if (!g) return fail(400, 'grade must be 1 (again), 2 (hard), 3 (good), or 4 (easy)');
        grade = g;
      }
      const card = await updateCard(env, b.id, {
        front: typeof b.front === 'string' ? b.front.trim() : undefined,
        back: typeof b.back === 'string' ? b.back.trim() : undefined,
        docKey: b.docKey !== undefined ? ((b.docKey as string | null) ?? null) : undefined,
        grade,
      });
      if (!card) return fail(404, 'card not found');
      const rows = await getCardsRows(env, catalog, { docKey: card.docKey ?? undefined, limit: 100 }, ctx);
      return json(rows.find((r) => r.id === card.id) ?? card);
    }
    if (method === 'DELETE') {
      const id = searchParams.get('id')?.trim();
      if (!id) return fail(400, 'id is required');
      return (await deleteCard(env, id)) ? new Response(null, { status: 204 }) : fail(404, 'card not found');
    }
    return fail(405, 'method not allowed');
  }

  // ---- /api/search ----
  if (pathname === '/api/search') {
    if (method !== 'GET') return fail(405, 'method not allowed');
    const q = (searchParams.get('q') ?? '').slice(0, 500);
    const kind = (searchParams.get('kind') ?? 'all') as CloudSearchKind;
    if (!CLOUD_SEARCH_KINDS.includes(kind)) return fail(400, `kind must be one of ${CLOUD_SEARCH_KINDS.join(', ')}`);
    return json(
      await cloudSearch(env, ctx, q, {
        kind,
        source: searchParams.get('source') || undefined,
        limit: intParam(searchParams.get('limit'), 1, 100, 20),
        offset: intParam(searchParams.get('offset'), 0, 10_000, 0),
      }),
    );
  }

  // ---- /api/quick ----
  if (pathname === '/api/quick') {
    if (method !== 'GET') return fail(405, 'method not allowed');
    const catalog = await getCatalog(env, ctx);
    const [recent, bookmarks, queue, dueProbs] = await Promise.all([
      getContinueItems(env, catalog, 5, ctx),
      getBookmarksRows(env, catalog, 5, ctx),
      getQueueRows(env, catalog, ctx),
      duePractice(env, catalog),
    ]);
    return json({
      recent,
      bookmarks,
      queue: queue.slice(0, 5),
      dueCount: dueProbs.length,
      dueCardsCount: 0,
      dueProblemsCount: dueProbs.length,
    });
  }

  // ---- /api/doc ----
  if (pathname === '/api/doc') {
    if (method !== 'GET') return fail(405, 'method not allowed');
    const doc = await getRenderedDoc(env, ctx, searchParams.get('source') ?? '', searchParams.get('path') ?? '');
    return doc ? json(doc) : fail(404, 'unknown doc');
  }

  // ---- /api/docs ----
  if (pathname === '/api/docs') {
    if (method !== 'GET') return fail(405, 'method not allowed');
    const source = searchParams.get('source') ?? '';
    const src = await getSourceById(env, ctx, source);
    if (!src) return fail(404, 'unknown source');
    const tocData = await getSourceToc(env, ctx, source);
    const all = tocData?.docs ?? [];
    const offset = intParam(searchParams.get('offset'), 0, 1_000_000, 0);
    const limit = intParam(searchParams.get('limit'), 1, 20_000, 500);
    return json({ source, total: all.length, docs: all.slice(offset, offset + limit) });
  }

  // ---- /api/toc ----
  if (pathname === '/api/toc') {
    if (method !== 'GET') return fail(405, 'method not allowed');
    const source = searchParams.get('source') ?? '';
    const src = await getSourceById(env, ctx, source);
    if (!src) return fail(404, 'unknown source');
    const tocData = await getSourceToc(env, ctx, source);
    const p = searchParams.get('path');
    if (p !== null) return json({ source, path: p, toc: getTocSlice(tocData, p) });
    const node = searchParams.get('node') ?? undefined;
    const children = getTocChildren(tocData, node);
    return children ? json({ source, node: node ?? null, children }) : fail(404, 'unknown node');
  }

  // ---- /api/preview (GET = SSRF-safe external link reader preview, POST = lightweight markdown preview) ----
  if (pathname === '/api/preview') {
    if (method === 'GET') return handleLinkPreview(request, url, env, ctx);
    if (method !== 'POST') return fail(405, 'method not allowed');
    const b = await readJson(request);
    if (b instanceof Response) return b;
    if (typeof b.markdown !== 'string') return fail(400, 'markdown must be a string');
    if (b.markdown.length > MAX_PREVIEW_MD) return fail(400, 'markdown too large');
    return json({ html: renderLightweightPreview(b.markdown) });
  }

  // ---- /api/offline-pack ----
  if (pathname === '/api/offline-pack') {
    if (method !== 'GET') return fail(405, 'method not allowed');
    const docKeyParam = searchParams.get('docKey');
    const sourceParam = searchParams.get('source');

    if (docKeyParam) {
      if (!isDocKey(docKeyParam)) return fail(400, 'invalid docKey');
      const colon = docKeyParam.indexOf(':');
      const sourceId = docKeyParam.slice(0, colon);
      const docPath = docKeyParam.slice(colon + 1);
      const [src, tocData, rendered] = await Promise.all([
        getSourceById(env, ctx, sourceId),
        getSourceToc(env, ctx, sourceId),
        getRenderedDoc(env, ctx, sourceId, docPath),
      ]);
      if (!src) return fail(404, 'unknown source');
      const doc = tocData?.docs.find((d) => d.path === docPath);
      if (!doc && !rendered) return fail(404, 'unknown doc');

      const urls = new Set<string>([
        docHref(sourceId, docPath),
        `/api/doc?source=${encodeURIComponent(sourceId)}&path=${encodeURIComponent(docPath)}`,
      ]);
      const assets = new Set<string>();
      if (doc?.format === 'pdf' || rendered?.meta.render === 'pdf') {
        const pdfUrl = rawHref(sourceId, splitDocPath(docPath).file);
        urls.add(pdfUrl);
        assets.add(pdfUrl);
      } else if (rendered?.html) {
        for (const a of extractRawAssets(rendered.html)) {
          urls.add(a);
          assets.add(a);
        }
      }
      const pack: OfflinePack = {
        id: `doc:${docKeyParam}`,
        kind: 'doc',
        title: doc?.title ?? rendered?.title ?? docPath,
        sourceId,
        docKey: docKeyParam,
        urls: [...urls],
        docCount: 1,
        assetCount: assets.size,
      };
      return json(pack);
    }

    if (sourceParam) {
      const src = await getSourceById(env, ctx, sourceParam);
      if (!src || src.kind === 'link') return fail(404, 'unknown or link-only source');
      const tocData = await getSourceToc(env, ctx, sourceParam);
      const limit = intParam(searchParams.get('limit'), 1, 500, 120);
      const docs = (tocData?.docs ?? []).slice(0, limit);
      const urls = new Set<string>([`/s/${encodeURIComponent(src.id)}`]);
      const assets = new Set<string>();
      const extractHtmlAssets = docs.length <= 25;

      for (const d of docs) {
        urls.add(docHref(src.id, d.path));
        if (d.format === 'pdf') {
          const pdfUrl = rawHref(src.id, splitDocPath(d.path).file);
          urls.add(pdfUrl);
          assets.add(pdfUrl);
        } else if (extractHtmlAssets) {
          const rendered = await getRenderedDoc(env, ctx, src.id, d.path);
          if (rendered?.html) {
            for (const a of extractRawAssets(rendered.html)) {
              urls.add(a);
              assets.add(a);
            }
          }
        }
      }
      const pack: OfflinePack = {
        id: `source:${src.id}`,
        kind: 'source',
        title: src.title,
        sourceId: src.id,
        urls: [...urls],
        docCount: docs.length,
        assetCount: assets.size,
      };
      return json(pack);
    }

    return fail(400, 'docKey or source is required');
  }

  // ---- /api/code/run (Triple-redundant isolated C++20 / Python 3 / Java 21 sandbox) ----
  if (pathname === '/api/code/run') {
    if (method !== 'POST') return fail(405, 'method not allowed');
    if (!auth.authenticated) return fail(401, 'unauthorized');
    const b = await readJson(request);
    if (b instanceof Response) return b;
    if (!isSupportedCodeLang(b.language)) return fail(400, 'language must be one of cpp, python, java');
    if (typeof b.code !== 'string' || !b.code.trim()) return fail(400, 'code is required');
    const enc = new TextEncoder();
    if (enc.encode(b.code).byteLength > MAX_CODE_BYTES) return fail(400, 'code exceeds 64 KiB limit');
    const stdin = typeof b.stdin === 'string' ? b.stdin : '';
    if (enc.encode(stdin).byteLength > MAX_STDIN_BYTES) return fail(400, 'stdin exceeds 128 KiB limit');
    const res = await runCode({ language: b.language, code: b.code, stdin });
    return json(res, res.status === 'engine_error' ? 503 : 200);
  }

  // ---- /api/ai/* (AI Study Buddy: Gemini 4 Agentic Interactions + Task Mode + Workers AI fallback + D1 Threads) ----
  if (pathname === '/api/ai/status') {
    return handleAiStatus(request, env, ctx);
  }
  if (pathname === '/api/ai/config') {
    return handleAiConfig(request, env, auth);
  }
  if (pathname === '/api/ai/translate') {
    return handleAiTranslate(request, env);
  }
  if (pathname === '/api/ai/chat') {
    return handleAiChat(request, env, ctx);
  }
  if (pathname === '/api/ai/threads') {
    return handleAiThreads(request, url, env);
  }
  if (pathname.startsWith('/api/ai/threads/')) {
    const id = decodeURIComponent(pathname.slice('/api/ai/threads/'.length));
    return handleAiThreadById(request, env, id);
  }
  if (pathname === '/api/ai/task-files') {
    return handleAiTaskFiles(request, url, env);
  }

  // ---- /api/dsa/* & /api/problems/grade (DSA 200-Problem Judge + Strict Blind Rubric Grader) ----
  if (pathname === '/api/dsa/problems') {
    return handleDsaProblems(request, env, ctx);
  }
  if (pathname === '/api/dsa/problem') {
    return handleDsaProblem(request, url, env, ctx);
  }
  if (pathname === '/api/dsa/run') {
    return handleDsaRun(request, env, ctx);
  }
  if (pathname === '/api/dsa/submit') {
    return handleDsaSubmit(request, env, ctx, { guest: Boolean(auth.isGuest) });
  }
  if (pathname === '/api/problems/grade') {
    return handleProblemsGrade(request, url, env, ctx);
  }

  // ---- /api/translate-doc* (Cached full-page & batch chapter technical Vietnamese translation) ----
  if (pathname === '/api/translate-doc/status') {
    return handleDocTranslateStatus(request, url, env);
  }
  if (pathname === '/api/translate-doc') {
    return handleDocTranslate(request, url, env, ctx, auth);
  }

  // ---- /api/bugle* (The Daily Bugle 10-Day Rolling Broadsheet) ----
  if (pathname === '/api/bugle') {
    return handleBugleGet(request, url, env);
  }
  if (pathname === '/api/bugle/refresh') {
    return handleBugleRefresh(request, env);
  }

  // ---- /api/releases/* (Desktop & Android auto-update feed via R2) ----
  if (pathname === '/api/releases/latest') {
    return handleReleasesLatest(request, env);
  }
  if (pathname.startsWith('/api/releases/download/')) {
    return handleReleasesDownload(request, url, env);
  }

  return fail(404, 'unknown API route');
}

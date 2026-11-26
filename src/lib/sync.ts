import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import { isPrivateLanIp, isRemoteAccessEnabled, isTailscaleIp, listSyncDevices, parseHostPort } from './auth';
import type {
  Activity,
  Bookmark,
  Card,
  GoalSetting,
  Grade,
  Highlight,
  HighlightColor,
  Note,
  Progress,
  QueueItem,
  SyncEntity,
  SyncPullResponse,
  SyncPushPayload,
  SyncStatus,
} from './types';
import { HIGHLIGHT_COLORS, listTombstones, userDb } from './userdb';

const execFileAsync = promisify(execFile);

// ---------- SSE change event bus (globalThis so dev HMR shares one bus) ----------

export interface SyncChangeEvent {
  seq: number;
  entity: SyncEntity;
  action: 'upsert' | 'delete' | 'sync';
  id?: string;
  at: string;
}

type SyncListener = (ev: SyncChangeEvent) => void;

interface SyncBus {
  seq: number;
  listeners: Set<SyncListener>;
}

const BUS_KEY = '__learnSyncBus__';
function getBus(): SyncBus {
  const g = globalThis as unknown as Record<string, SyncBus | undefined>;
  if (!g[BUS_KEY]) g[BUS_KEY] = { seq: 0, listeners: new Set() };
  return g[BUS_KEY]!;
}

export function notifySyncChange(entity: SyncEntity, action: 'upsert' | 'delete' | 'sync' = 'upsert', id?: string): SyncChangeEvent {
  const bus = getBus();
  const ev: SyncChangeEvent = {
    seq: ++bus.seq,
    entity,
    action,
    ...(id !== undefined ? { id } : {}),
    at: new Date().toISOString(),
  };
  for (const fn of bus.listeners) {
    try {
      fn(ev);
    } catch {}
  }
  return ev;
}

export function subscribeSyncEvents(fn: SyncListener): () => void {
  const bus = getBus();
  bus.listeners.add(fn);
  return () => {
    bus.listeners.delete(fn);
  };
}

// ---------- network & Tailscale discovery ----------

interface TailscaleInfo {
  checkedAt: number;
  ip: string | null;
  dnsName: string | null;
  hasCert: boolean;
  serveActive: boolean;
  servePort: number | null;
}

let tsCache: TailscaleInfo | null = null;
const TS_TTL_MS = 30_000;

async function detectTailscale(port: number): Promise<TailscaleInfo> {
  const now = Date.now();
  if (tsCache && now - tsCache.checkedAt < TS_TTL_MS && tsCache.servePort === port) return tsCache;
  const info: TailscaleInfo = { checkedAt: now, ip: null, dnsName: null, hasCert: false, serveActive: false, servePort: port };

  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], { timeout: 2000, windowsHide: true });
    const parsed = JSON.parse(stdout) as {
      BackendState?: string;
      TailscaleIPs?: string[];
      Self?: { DNSName?: string; TailscaleIPs?: string[] };
      CertDomains?: string[];
    };
    if (parsed.BackendState === 'Running') {
      const ips = parsed.Self?.TailscaleIPs ?? parsed.TailscaleIPs ?? [];
      info.ip = ips.find((x) => isTailscaleIp(x) && x.includes('.')) ?? null;
      const rawDns = parsed.Self?.DNSName?.replace(/\.$/, '') ?? null;
      info.dnsName = rawDns || null;
      const certs = parsed.CertDomains ?? [];
      info.hasCert = Boolean(info.dnsName && certs.some((c) => c.replace(/\.$/, '').toLowerCase() === info.dnsName!.toLowerCase()));
    }
  } catch {}

  if (info.dnsName) {
    try {
      const { stdout } = await execFileAsync('tailscale', ['serve', 'status', '--json'], { timeout: 2000, windowsHide: true });
      const text = stdout.trim();
      if (text.startsWith('{')) {
        const serve = JSON.parse(text) as { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> };
        for (const hostCfg of Object.values(serve.Web ?? {})) {
          for (const h of Object.values(hostCfg?.Handlers ?? {})) {
            if (h?.Proxy && h.Proxy.includes(`:${port}`)) {
              info.serveActive = true;
              break;
            }
          }
        }
      }
    } catch {}
  }

  tsCache = info;
  return info;
}

const VIRTUAL_IFACE = /(vethernet|wsl|docker|hyper-v|virtualbox|vmware|vbox|loopback|tailscale|wireguard|nordlynx)/i;

function detectLanAndTailscaleIps(): { lanIps: string[]; tailscaleIp: string | null } {
  const ifaces = os.networkInterfaces();
  const realLan: string[] = [];
  const otherLan: string[] = [];
  let tailscaleIp: string | null = null;

  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const a of addrs ?? []) {
      if (a.internal || a.family !== 'IPv4') continue;
      if (isTailscaleIp(a.address)) {
        if (!tailscaleIp) tailscaleIp = a.address;
      } else if (isPrivateLanIp(a.address)) {
        if (VIRTUAL_IFACE.test(name)) otherLan.push(a.address);
        else realLan.push(a.address);
      }
    }
  }

  // Prefer 192.168.x.x (home Wi-Fi/LAN) -> 10.x.x.x -> 172.16-31.x.x, real adapters before virtual bridges.
  const rank = (ip: string) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);
  realLan.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  otherLan.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const lanIps = [...new Set([...realLan, ...(realLan.length ? [] : otherLan)])];
  return { lanIps, tailscaleIp };
}

export async function getSyncStatus(opts: { port?: number; isLoopback?: boolean; hostHeader?: string | null } = {}): Promise<SyncStatus> {
  const port = opts.port ?? parseHostPort(opts.hostHeader ?? null) ?? (Number(process.env.PORT) || 4321);
  const { lanIps, tailscaleIp: ifaceTsIp } = detectLanAndTailscaleIps();
  const ts = await detectTailscale(port);
  const tsIp = ts.ip ?? ifaceTsIp;
  const lanUrls = lanIps.map((ip) => `http://${ip}:${port}`);
  const tailscaleIpUrl = tsIp ? `http://${tsIp}:${port}` : null;
  const tailscaleHttpsUrl = ts.dnsName && (ts.hasCert || ts.serveActive) ? `https://${ts.dnsName}` : null;

  return {
    localUrl: `http://127.0.0.1:${port}`,
    lanUrls,
    tailscaleIpUrl,
    tailscaleHttpsUrl,
    tailscaleServeActive: ts.serveActive,
    remoteEnabled: isRemoteAccessEnabled(),
    isLoopback: opts.isLoopback ?? false,
    pairedDevices: listSyncDevices(false),
    serverTime: new Date().toISOString(),
  };
}

export function pickBestRemoteUrl(status: SyncStatus, preferredUrl?: string | null): string {
  if (preferredUrl) {
    const allowed = [status.tailscaleHttpsUrl, ...status.lanUrls, status.tailscaleIpUrl, status.localUrl].filter((x): x is string => Boolean(x));
    const clean = preferredUrl.replace(/\/+$/, '');
    if (allowed.includes(clean)) return clean;
  }
  if (status.tailscaleServeActive && status.tailscaleHttpsUrl) return status.tailscaleHttpsUrl;
  if (status.lanUrls[0]) return status.lanUrls[0];
  if (status.tailscaleIpUrl) return status.tailscaleIpUrl;
  if (status.tailscaleHttpsUrl) return status.tailscaleHttpsUrl;
  return status.localUrl;
}

// ---------- delta pull ----------

export function pullSyncData(since?: string | null): SyncPullResponse {
  const db = userDb();
  const serverTime = new Date().toISOString();
  const cut = since?.trim() || null;

  const progressRows = (
    cut
      ? db.prepare('SELECT * FROM progress WHERE updated_at > ? ORDER BY updated_at ASC').all(cut)
      : db.prepare('SELECT * FROM progress ORDER BY updated_at ASC').all()
  ) as { doc_key: string; status: Progress['status']; scroll: number; heading: string | null; page: number | null; updated_at: string }[];
  const progress: Progress[] = progressRows.map((r) => ({
    docKey: r.doc_key,
    status: r.status,
    position: {
      scroll: r.scroll,
      ...(r.heading !== null ? { heading: r.heading } : {}),
      ...(r.page !== null ? { page: r.page } : {}),
    },
    updatedAt: r.updated_at,
  }));

  const noteRows = (
    cut
      ? db.prepare('SELECT * FROM notes WHERE updated_at > ? ORDER BY updated_at ASC').all(cut)
      : db.prepare('SELECT * FROM notes ORDER BY updated_at ASC').all()
  ) as { id: number; doc_key: string; page: number | null; body: string; created_at: string; updated_at: string; rev: number | null }[];
  const notes: Note[] = noteRows.map((r) => ({
    id: r.id,
    docKey: r.doc_key,
    page: r.page,
    body: r.body,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    rev: r.rev,
  }));

  const bookmarkRows = (
    cut
      ? db.prepare('SELECT * FROM bookmarks WHERE coalesce(updated_at, created_at) > ? ORDER BY coalesce(updated_at, created_at) ASC').all(cut)
      : db.prepare('SELECT * FROM bookmarks ORDER BY created_at ASC').all()
  ) as { id: number; doc_key: string; page: number | null; heading: string | null; label: string | null; created_at: string; updated_at: string | null }[];
  const bookmarks: Bookmark[] = bookmarkRows.map((r) => ({
    id: r.id,
    docKey: r.doc_key,
    page: r.page,
    heading: r.heading,
    label: r.label,
    createdAt: r.created_at,
    updatedAt: r.updated_at ?? r.created_at,
  }));

  const practiceRows = (
    cut
      ? db.prepare('SELECT * FROM practice WHERE updated_at > ? ORDER BY updated_at ASC').all(cut)
      : db.prepare('SELECT * FROM practice ORDER BY updated_at ASC').all()
  ) as { problem_id: string; answer: string; revealed: number; grades: string; next_review_at: string | null; updated_at: string; rev: number | null }[];
  const practice = practiceRows.map((r) => ({
    problemId: r.problem_id,
    answer: r.answer,
    revealed: r.revealed,
    grades: JSON.parse(r.grades) as Grade[],
    nextReviewAt: r.next_review_at,
    updatedAt: r.updated_at,
    rev: r.rev,
  }));

  const activityRows = (
    cut
      ? db.prepare('SELECT date, seconds, updated_at FROM activity WHERE updated_at > ? ORDER BY date ASC').all(cut)
      : db.prepare('SELECT date, seconds, updated_at FROM activity ORDER BY date ASC').all()
  ) as { date: string; seconds: number; updated_at: string | null }[];
  const activity: Activity[] = activityRows.map((r) => ({
    date: r.date,
    seconds: r.seconds,
    ...(r.updated_at ? { updatedAt: r.updated_at } : {}),
  }));

  const hlRows = (
    cut
      ? db.prepare('SELECT * FROM highlights WHERE updated_at > ? ORDER BY updated_at ASC').all(cut)
      : db.prepare('SELECT * FROM highlights ORDER BY updated_at ASC').all()
  ) as {
    id: string;
    doc_key: string;
    page: number | null;
    quote: string;
    prefix: string | null;
    suffix: string | null;
    note: string;
    color: HighlightColor;
    created_at: string;
    updated_at: string;
  }[];
  const highlights: Highlight[] = hlRows.map((r) => ({
    id: r.id,
    docKey: r.doc_key,
    page: r.page,
    quote: r.quote,
    prefix: r.prefix,
    suffix: r.suffix,
    note: r.note,
    color: HIGHLIGHT_COLORS.includes(r.color) ? r.color : 'accent',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));

  const cardRows = (
    cut
      ? db.prepare('SELECT * FROM cards WHERE updated_at > ? ORDER BY updated_at ASC').all(cut)
      : db.prepare('SELECT * FROM cards ORDER BY updated_at ASC').all()
  ) as {
    id: string;
    doc_key: string | null;
    front: string;
    back: string;
    ease: number;
    interval_days: number;
    reps: number;
    lapses: number;
    due_at: string;
    last_reviewed_at: string | null;
    created_at: string;
    updated_at: string;
  }[];
  const cards: Card[] = cardRows.map((r) => ({
    id: r.id,
    docKey: r.doc_key,
    front: r.front,
    back: r.back,
    ease: r.ease,
    intervalDays: r.interval_days,
    reps: r.reps,
    lapses: r.lapses,
    dueAt: r.due_at,
    lastReviewedAt: r.last_reviewed_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));

  const queueRows = (
    cut
      ? db.prepare('SELECT * FROM queue WHERE updated_at > ? ORDER BY position ASC').all(cut)
      : db.prepare('SELECT * FROM queue ORDER BY position ASC').all()
  ) as { doc_key: string; position: number; added_at: string; updated_at: string }[];
  const queue: QueueItem[] = queueRows.map((r) => ({
    docKey: r.doc_key,
    position: r.position,
    addedAt: r.added_at,
    updatedAt: r.updated_at,
  }));

  const goalRows = (
    cut
      ? db.prepare('SELECT * FROM settings WHERE updated_at > ? ORDER BY key ASC').all(cut)
      : db.prepare('SELECT * FROM settings ORDER BY key ASC').all()
  ) as { key: string; value: string; updated_at: string }[];
  const goals: GoalSetting[] = goalRows.map((r) => ({ key: r.key, value: r.value, updatedAt: r.updated_at }));

  const tombstones = listTombstones(cut);

  return { serverTime, since: cut, progress, notes, bookmarks, practice, activity, highlights, cards, queue, goals, tombstones };
}

// ---------- idempotent push merge ----------

function mergeGrades(a: Grade[], b: Grade[]): Grade[] {
  const byAt = new Map<string, Grade>();
  for (const g of a) byAt.set(`${g.at}|${g.grade}`, g);
  for (const g of b) byAt.set(`${g.at}|${g.grade}`, g);
  return [...byAt.values()].sort((x, y) => x.at.localeCompare(y.at));
}

export function pushSyncData(payload: SyncPushPayload): { ok: true; applied: Record<SyncEntity, number>; serverTime: string } {
  const db = userDb();
  const serverTime = new Date().toISOString();
  const applied: Record<SyncEntity, number> = {
    progress: 0,
    notes: 0,
    bookmarks: 0,
    practice: 0,
    activity: 0,
    highlights: 0,
    cards: 0,
    queue: 0,
    goals: 0,
  };

  const getTombstone = db.prepare('SELECT deleted_at FROM sync_tombstones WHERE entity = ? AND entity_id = ?');
  const upsertTombstone = db.prepare(
    `INSERT INTO sync_tombstones (entity, entity_id, deleted_at) VALUES (?, ?, ?)
     ON CONFLICT (entity, entity_id) DO UPDATE SET deleted_at = CASE WHEN excluded.deleted_at > deleted_at THEN excluded.deleted_at ELSE deleted_at END`,
  );
  const delTombstone = db.prepare('DELETE FROM sync_tombstones WHERE entity = ? AND entity_id = ?');

  const isDeletedNewer = (entity: SyncEntity, entityId: string, incomingUpdatedAt: string): boolean => {
    const t = getTombstone.get(entity, entityId) as { deleted_at: string } | undefined;
    if (!t) return false;
    if (t.deleted_at >= incomingUpdatedAt) return true;
    delTombstone.run(entity, entityId);
    return false;
  };

  db.exec('BEGIN IMMEDIATE');
  try {
    // 1. Tombstones first so older deletes settle cleanly.
    for (const tb of payload.tombstones ?? []) {
      if (!tb || typeof tb.entity !== 'string' || typeof tb.entityId !== 'string' || typeof tb.deletedAt !== 'string') continue;
      upsertTombstone.run(tb.entity, tb.entityId, tb.deletedAt);
      if (tb.entity === 'highlights') {
        const cur = db.prepare('SELECT updated_at FROM highlights WHERE id = ?').get(tb.entityId) as { updated_at: string } | undefined;
        if (cur && cur.updated_at <= tb.deletedAt) {
          db.prepare('DELETE FROM highlights WHERE id = ?').run(tb.entityId);
          applied.highlights++;
        }
      } else if (tb.entity === 'cards') {
        const cur = db.prepare('SELECT updated_at FROM cards WHERE id = ?').get(tb.entityId) as { updated_at: string } | undefined;
        if (cur && cur.updated_at <= tb.deletedAt) {
          db.prepare('DELETE FROM cards WHERE id = ?').run(tb.entityId);
          applied.cards++;
        }
      } else if (tb.entity === 'queue') {
        const cur = db.prepare('SELECT updated_at FROM queue WHERE doc_key = ?').get(tb.entityId) as { updated_at: string } | undefined;
        if (cur && cur.updated_at <= tb.deletedAt) {
          db.prepare('DELETE FROM queue WHERE doc_key = ?').run(tb.entityId);
          applied.queue++;
        }
      } else if (tb.entity === 'notes') {
        const id = Number(tb.entityId);
        if (Number.isInteger(id)) {
          const cur = db.prepare('SELECT updated_at FROM notes WHERE id = ?').get(id) as { updated_at: string } | undefined;
          if (cur && cur.updated_at <= tb.deletedAt) {
            db.prepare('DELETE FROM notes WHERE id = ?').run(id);
            applied.notes++;
          }
        }
      } else if (tb.entity === 'bookmarks') {
        const id = Number(tb.entityId);
        if (Number.isInteger(id)) {
          const cur = db.prepare('SELECT coalesce(updated_at, created_at) AS u FROM bookmarks WHERE id = ?').get(id) as { u: string } | undefined;
          if (cur && cur.u <= tb.deletedAt) {
            db.prepare('DELETE FROM bookmarks WHERE id = ?').run(id);
            applied.bookmarks++;
          }
        }
      }
    }

    // 2. Progress
    for (const p of payload.progress ?? []) {
      if (!p?.docKey || typeof p.updatedAt !== 'string') continue;
      const cur = db.prepare('SELECT updated_at FROM progress WHERE doc_key = ?').get(p.docKey) as { updated_at: string } | undefined;
      if (cur && cur.updated_at >= p.updatedAt) continue;
      const status = p.status === 'none' || p.status === 'reading' || p.status === 'done' ? p.status : 'reading';
      const scroll = typeof p.position?.scroll === 'number' && p.position.scroll >= 0 && p.position.scroll <= 1 ? p.position.scroll : 0;
      db.prepare(
        `INSERT INTO progress (doc_key, status, scroll, heading, page, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (doc_key) DO UPDATE SET status = excluded.status, scroll = excluded.scroll, heading = excluded.heading,
           page = excluded.page, updated_at = excluded.updated_at`,
      ).run(p.docKey, status, scroll, p.position?.heading ?? null, p.position?.page ?? null, p.updatedAt);
      applied.progress++;
    }

    // 3. Notes (match by doc_key + page to preserve single-note-per-doc/page invariant across devices)
    for (const n of payload.notes ?? []) {
      if (!n?.docKey || typeof n.body !== 'string' || typeof n.updatedAt !== 'string') continue;
      if (n.id !== undefined && isDeletedNewer('notes', String(n.id), n.updatedAt)) continue;
      const page = n.page ?? null;
      const cur = db
        .prepare('SELECT id, updated_at, rev FROM notes WHERE doc_key = ? AND page IS ? ORDER BY id LIMIT 1')
        .get(n.docKey, page) as { id: number; updated_at: string; rev: number | null } | undefined;
      if (cur) {
        if (cur.updated_at >= n.updatedAt) continue;
        if (n.rev != null && cur.rev != null && n.rev < cur.rev) continue;
        db.prepare('UPDATE notes SET body = ?, rev = coalesce(?, rev), updated_at = ? WHERE id = ?').run(n.body, n.rev ?? null, n.updatedAt, cur.id);
      } else {
        db.prepare('INSERT INTO notes (doc_key, page, body, created_at, updated_at, rev) VALUES (?, ?, ?, ?, ?, ?)').run(
          n.docKey,
          page,
          n.body,
          n.createdAt || n.updatedAt,
          n.updatedAt,
          n.rev ?? null,
        );
      }
      applied.notes++;
    }

    // 4. Bookmarks (deduplicated by doc_key, page, heading)
    for (const b of payload.bookmarks ?? []) {
      if (!b?.docKey) continue;
      const ts = b.updatedAt || b.createdAt || serverTime;
      if (b.id !== undefined && isDeletedNewer('bookmarks', String(b.id), ts)) continue;
      const page = b.page ?? null;
      const heading = b.heading ?? null;
      const cur = db
        .prepare('SELECT id, label, coalesce(updated_at, created_at) AS u FROM bookmarks WHERE doc_key = ? AND page IS ? AND heading IS ?')
        .get(b.docKey, page, heading) as { id: number; label: string | null; u: string } | undefined;
      if (cur) {
        if (ts > cur.u && b.label !== undefined && b.label !== cur.label) {
          db.prepare('UPDATE bookmarks SET label = ?, updated_at = ? WHERE id = ?').run(b.label, ts, cur.id);
          applied.bookmarks++;
        }
      } else {
        db.prepare('INSERT INTO bookmarks (doc_key, page, heading, label, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
          b.docKey,
          page,
          heading,
          b.label ?? null,
          b.createdAt || ts,
          ts,
        );
        applied.bookmarks++;
      }
    }

    // 5. Practice
    for (const pr of payload.practice ?? []) {
      if (!pr?.problemId || typeof pr.updatedAt !== 'string') continue;
      const cur = db.prepare('SELECT * FROM practice WHERE problem_id = ?').get(pr.problemId) as
        | { answer: string; revealed: number; grades: string; next_review_at: string | null; updated_at: string; rev: number | null }
        | undefined;
      if (cur) {
        const curGrades = JSON.parse(cur.grades) as Grade[];
        const mergedGrades = mergeGrades(curGrades, Array.isArray(pr.grades) ? pr.grades : []);
        const incomingNewer = pr.updatedAt > cur.updated_at && !(pr.rev != null && cur.rev != null && pr.rev < cur.rev);
        const answer = incomingNewer ? pr.answer : cur.answer;
        const revealed = Math.max(cur.revealed, pr.revealed ?? 0);
        const nextReviewAt = incomingNewer ? pr.nextReviewAt : cur.next_review_at;
        const updatedAt = pr.updatedAt > cur.updated_at ? pr.updatedAt : cur.updated_at;
        const rev = incomingNewer ? (pr.rev ?? cur.rev) : cur.rev;
        if (!incomingNewer && revealed === cur.revealed && mergedGrades.length === curGrades.length) continue;
        db.prepare('UPDATE practice SET answer = ?, revealed = ?, grades = ?, next_review_at = ?, updated_at = ?, rev = ? WHERE problem_id = ?').run(
          answer,
          revealed,
          JSON.stringify(mergedGrades),
          nextReviewAt,
          updatedAt,
          rev,
          pr.problemId,
        );
      } else {
        db.prepare('INSERT INTO practice (problem_id, answer, revealed, grades, next_review_at, updated_at, rev) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          pr.problemId,
          pr.answer ?? '',
          pr.revealed ?? 0,
          JSON.stringify(Array.isArray(pr.grades) ? pr.grades : []),
          pr.nextReviewAt ?? null,
          pr.updatedAt,
          pr.rev ?? null,
        );
      }
      applied.practice++;
    }

    // 6. Activity (idempotent MAX per date)
    for (const a of payload.activity ?? []) {
      if (!a?.date || typeof a.seconds !== 'number' || a.seconds < 0) continue;
      const secs = Math.round(a.seconds);
      const cur = db.prepare('SELECT seconds FROM activity WHERE date = ?').get(a.date) as { seconds: number } | undefined;
      if (cur && cur.seconds >= secs) continue;
      db.prepare(
        `INSERT INTO activity (date, seconds, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (date) DO UPDATE SET seconds = max(seconds, excluded.seconds), updated_at = excluded.updated_at`,
      ).run(a.date, secs, a.updatedAt || serverTime);
      applied.activity++;
    }

    // 7. Highlights
    for (const h of payload.highlights ?? []) {
      if (!h?.id || !h.docKey || typeof h.quote !== 'string' || typeof h.updatedAt !== 'string') continue;
      if (isDeletedNewer('highlights', h.id, h.updatedAt)) continue;
      const cur = db.prepare('SELECT updated_at FROM highlights WHERE id = ?').get(h.id) as { updated_at: string } | undefined;
      if (cur && cur.updated_at >= h.updatedAt) continue;
      const color: HighlightColor = HIGHLIGHT_COLORS.includes(h.color) ? h.color : 'accent';
      db.prepare(
        `INSERT INTO highlights (id, doc_key, page, quote, prefix, suffix, note, color, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET doc_key = excluded.doc_key, page = excluded.page, quote = excluded.quote,
           prefix = excluded.prefix, suffix = excluded.suffix, note = excluded.note, color = excluded.color,
           updated_at = excluded.updated_at`,
      ).run(h.id, h.docKey, h.page ?? null, h.quote, h.prefix ?? null, h.suffix ?? null, h.note ?? '', color, h.createdAt || h.updatedAt, h.updatedAt);
      applied.highlights++;
    }

    // 8. Cards
    for (const c of payload.cards ?? []) {
      if (!c?.id || typeof c.front !== 'string' || typeof c.back !== 'string' || typeof c.updatedAt !== 'string') continue;
      if (isDeletedNewer('cards', c.id, c.updatedAt)) continue;
      const cur = db.prepare('SELECT updated_at FROM cards WHERE id = ?').get(c.id) as { updated_at: string } | undefined;
      if (cur && cur.updated_at >= c.updatedAt) continue;
      db.prepare(
        `INSERT INTO cards (id, doc_key, front, back, ease, interval_days, reps, lapses, due_at, last_reviewed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET doc_key = excluded.doc_key, front = excluded.front, back = excluded.back,
           ease = excluded.ease, interval_days = excluded.interval_days, reps = excluded.reps, lapses = excluded.lapses,
           due_at = excluded.due_at, last_reviewed_at = excluded.last_reviewed_at, updated_at = excluded.updated_at`,
      ).run(
        c.id,
        c.docKey ?? null,
        c.front,
        c.back,
        typeof c.ease === 'number' ? c.ease : 2.5,
        typeof c.intervalDays === 'number' ? c.intervalDays : 0,
        typeof c.reps === 'number' ? c.reps : 0,
        typeof c.lapses === 'number' ? c.lapses : 0,
        c.dueAt || c.updatedAt,
        c.lastReviewedAt ?? null,
        c.createdAt || c.updatedAt,
        c.updatedAt,
      );
      applied.cards++;
    }

    // 9. Queue
    for (const q of payload.queue ?? []) {
      if (!q?.docKey || typeof q.updatedAt !== 'string') continue;
      if (isDeletedNewer('queue', q.docKey, q.updatedAt)) continue;
      const cur = db.prepare('SELECT updated_at FROM queue WHERE doc_key = ?').get(q.docKey) as { updated_at: string } | undefined;
      if (cur && cur.updated_at >= q.updatedAt) continue;
      db.prepare(
        `INSERT INTO queue (doc_key, position, added_at, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (doc_key) DO UPDATE SET position = excluded.position, updated_at = excluded.updated_at`,
      ).run(q.docKey, typeof q.position === 'number' ? q.position : 0, q.addedAt || q.updatedAt, q.updatedAt);
      applied.queue++;
    }

    // 10. Goals / settings
    for (const g of payload.goals ?? []) {
      if (!g?.key || typeof g.value !== 'string' || typeof g.updatedAt !== 'string') continue;
      const cur = db.prepare('SELECT updated_at FROM settings WHERE key = ?').get(g.key) as { updated_at: string } | undefined;
      if (cur && cur.updated_at >= g.updatedAt) continue;
      db.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(g.key, g.value, g.updatedAt);
      applied.goals++;
    }

    db.exec('COMMIT');
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }

  for (const [entity, count] of Object.entries(applied) as [SyncEntity, number][]) {
    if (count > 0) notifySyncChange(entity, 'sync');
  }

  return { ok: true, applied, serverTime };
}

export function exportSnapshot() {
  return {
    version: 1,
    app: 'learn',
    exportedAt: new Date().toISOString(),
    data: pullSyncData(null),
  };
}

export function importSnapshot(raw: Record<string, unknown>) {
  const data = (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : raw) as SyncPushPayload;
  return pushSyncData(data);
}

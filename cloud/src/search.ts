import type { SearchHit } from '../../src/lib/types';
import { getCardsRows, getHighlightsRows } from './d1';
import type { CatalogData, ChunkTuple, Env, SearchMeta, SearchShard } from './env';
import { docHref, getCatalog, getR2Json, splitDocPath } from './r2';

export type CloudSearchKind = 'all' | 'docs' | 'pdfs' | 'papers' | 'problems' | 'notes' | 'highlights' | 'cards';
export const CLOUD_SEARCH_KINDS: CloudSearchKind[] = ['all', 'docs', 'pdfs', 'papers', 'problems', 'notes', 'highlights', 'cards'];

export interface CloudSearchOptions {
  kind?: CloudSearchKind;
  source?: string;
  limit?: number;
  offset?: number;
}

export interface CloudSearchResult {
  q: string;
  total: number;
  hits: SearchHit[];
}

const CHUNK_KIND: Partial<Record<CloudSearchKind, string>> = {
  docs: 'doc',
  pdfs: 'pdf',
  papers: 'paper',
  problems: 'problem',
};

const WORD = /[\p{L}\p{N}]+/gu;

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function normalizeText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

interface QueryTerm {
  raw: string;
  norm: string;
  prefix: boolean;
}

function parseQuery(q: string): { terms: QueryTerm[]; phrases: string[] } {
  const terms: QueryTerm[] = [];
  const phrases: string[] = [];
  const seen = new Set<string>();

  for (const m of q.matchAll(/"([^"]*)"?|(\S+)/g)) {
    const isPhrase = m[1] !== undefined;
    const raw = (m[1] ?? m[2] ?? '').trim();
    const isPrefix = !isPhrase && raw.endsWith('*');
    const words = normalizeText(raw).match(/[a-z0-9]+/g) ?? [];
    if (isPhrase && words.length > 1) phrases.push(words.join(' '));
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      if (w.length < 2) continue;
      const pref = isPrefix && i === words.length - 1;
      const key = `${w}${pref ? '*' : ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      terms.push({ raw: w, norm: w, prefix: pref });
    }
  }
  return { terms: terms.slice(0, 8), phrases };
}

function shardPrefix(term: string): string {
  return /^[a-z0-9]{2}/.test(term) ? term.slice(0, 2) : '_other';
}

function highlightTerms(raw: string, words: string[]): string {
  if (!words.length) return escapeHtml(raw);
  const uniq = [...new Set(words.filter((w) => w.length >= 2))];
  if (!uniq.length) return escapeHtml(raw);
  const re = new RegExp(uniq.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  let out = '';
  let last = 0;
  for (const m of raw.matchAll(re)) {
    out += `${escapeHtml(raw.slice(last, m.index))}<mark>${escapeHtml(m[0])}</mark>`;
    last = m.index + m[0].length;
  }
  return out + escapeHtml(raw.slice(last));
}

function excerptAround(body: string, terms: string[], maxLen = 220): string {
  const clean = body.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const low = clean.toLowerCase();
  let at = -1;
  for (const t of terms) {
    const idx = low.indexOf(t.toLowerCase());
    if (idx !== -1 && (at === -1 || idx < at)) at = idx;
  }
  const start = at > 60 ? at - 60 : 0;
  const slice = clean.slice(start, start + maxLen);
  return (start > 0 ? '…' : '') + slice + (clean.length > start + maxLen ? '…' : '');
}

function hitHref(kind: string, sourceId: string, path: string, page: number | null, anchor: string | null): string {
  if (kind === 'problem') return `/problems/${encodeURIComponent(path)}`;
  if (page) return `${docHref(sourceId, path)}?page=${page}`;
  return docHref(sourceId, path, anchor || undefined);
}

// ---------- R2 Prefix-Sharded BM25 Search ----------

async function searchR2Chunks(
  env: Env,
  ctx: ExecutionContext | undefined,
  catalog: CatalogData,
  q: string,
  kind: CloudSearchKind,
  source: string | undefined,
  limit: number,
  offset: number,
): Promise<{ total: number; hits: SearchHit[] }> {
  const { terms, phrases } = parseQuery(q);
  if (!terms.length) return { total: 0, hits: [] };

  const prefixes = [...new Set(terms.map((t) => shardPrefix(t.norm)))];
  const [meta, ...shards] = await Promise.all([
    getR2Json<SearchMeta>(env, ctx, 'search/meta.json', 3600),
    ...prefixes.map((p2) => getR2Json<SearchShard>(env, ctx, `search/idx/${p2}.json`, 3600)),
  ]);
  if (!meta || meta.totalChunks <= 0) return { total: 0, hits: [] };

  const shardByPrefix = new Map<string, SearchShard | null>();
  prefixes.forEach((p2, i) => shardByPrefix.set(p2, shards[i] ?? null));

  const N = meta.totalChunks;
  const k1 = meta.k1 ?? 1.2;
  const blockSize = meta.blockSize || 256;

  // Score each term and intersect across all terms (AND semantics).
  const termScoreMaps: Map<number, number>[] = [];
  for (const t of terms) {
    const shard = shardByPrefix.get(shardPrefix(t.norm));
    if (!shard) return { total: 0, hits: [] };

    const matchingKeys: string[] = [];
    if (t.prefix) {
      for (const k of Object.keys(shard)) {
        if (k.startsWith(t.norm)) {
          matchingKeys.push(k);
          if (matchingKeys.length >= 24) break;
        }
      }
    } else if (shard[t.norm]) {
      matchingKeys.push(t.norm);
    }

    if (!matchingKeys.length) return { total: 0, hits: [] };

    const scores = new Map<number, number>();
    for (const key of matchingKeys) {
      const entry = shard[key];
      if (!entry?.p?.length) continue;
      const idf = Math.log(1 + (N - entry.df + 0.5) / (entry.df + 0.5));
      for (const [chunkId, titleTf, headingTf, bodyTf] of entry.p) {
        const wtf = titleTf * 8.0 + headingTf * 3.0 + bodyTf * 1.0;
        const sc = idf * ((wtf * (k1 + 1)) / (wtf + k1));
        const prev = scores.get(chunkId);
        if (prev === undefined || sc > prev) scores.set(chunkId, sc);
      }
    }
    if (!scores.size) return { total: 0, hits: [] };
    termScoreMaps.push(scores);
  }

  // Intersect starting from the smallest posting set.
  termScoreMaps.sort((a, b) => a.size - b.size);
  const [smallest, ...rest] = termScoreMaps as [Map<number, number>, ...Map<number, number>[]];
  const candidates: [chunkId: number, score: number][] = [];
  for (const [chunkId, baseScore] of smallest) {
    let totalScore = baseScore;
    let ok = true;
    for (const m of rest) {
      const s = m.get(chunkId);
      if (s === undefined) {
        ok = false;
        break;
      }
      totalScore += s;
    }
    if (ok) candidates.push([chunkId, totalScore]);
  }
  if (!candidates.length) return { total: 0, hits: [] };

  candidates.sort((a, b) => b[1] - a[1]);

  const wantedKind = CHUNK_KIND[kind];
  const needsFilter = Boolean(wantedKind || source || phrases.length);
  const maxInspect = needsFilter ? Math.min(candidates.length, Math.max(offset + limit + 120, 240)) : Math.min(candidates.length, offset + limit);
  const slice = candidates.slice(0, maxInspect);

  // Fetch required chunk blocks in parallel (capped cleanly for edge latency).
  const blockIds = [...new Set(slice.map(([id]) => Math.floor(id / blockSize)))];
  const blocksArr = await Promise.all(
    blockIds.map((b) => getR2Json<ChunkTuple[]>(env, ctx, `search/chunks/${b}.json`, 3600)),
  );
  const blockMap = new Map<number, ChunkTuple[]>();
  blockIds.forEach((b, i) => {
    if (blocksArr[i]) blockMap.set(b, blocksArr[i]!);
  });

  const srcTitle = new Map(catalog.sources.map((s) => [s.id, s.title]));
  const rawWords = terms.map((t) => t.raw);
  const matched: SearchHit[] = [];

  for (const [chunkId, score] of slice) {
    const blk = blockMap.get(Math.floor(chunkId / blockSize));
    const tuple = blk?.[chunkId % blockSize];
    if (!tuple) continue;
    const [sourceId, path, page, title, heading, chunkKind, anchor, body] = tuple;
    if (wantedKind && chunkKind !== wantedKind) continue;
    if (source && sourceId !== source) continue;
    if (phrases.length) {
      const hay = normalizeText(`${title} ${heading} ${body}`);
      if (!phrases.every((ph) => hay.includes(ph))) continue;
    }
    const excerpt = excerptAround(body || heading || title, rawWords);
    matched.push({
      kind: chunkKind,
      sourceId,
      sourceTitle: chunkKind === 'problem' ? 'Problems' : (srcTitle.get(sourceId) ?? sourceId),
      path,
      ...(page ? { page } : {}),
      title,
      ...(heading ? { heading } : {}),
      snippet: highlightTerms(excerpt, rawWords),
      href: hitHref(chunkKind, sourceId, path, page, anchor),
      score,
    });
  }

  const total = needsFilter ? matched.length : candidates.length;
  const pageHits = needsFilter ? matched.slice(offset, offset + limit) : matched.slice(offset, offset + limit);
  return { total, hits: pageHits };
}

// ---------- Live D1 Search (Notes, Highlights, Cards) ----------

async function searchD1Notes(env: Env, catalog: CatalogData, q: string, limit: number, offset: number): Promise<{ total: number; hits: SearchHit[] }> {
  const words = [...new Set((q.match(WORD) ?? []).map((w) => w.toLowerCase()))];
  if (!words.length) return { total: 0, hits: [] };
  const where = words.map(() => "lower(body) LIKE ? ESCAPE '\\'").join(' AND ');
  const args = words.map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`);

  const [cnt, rows] = await Promise.all([
    env.USER_DB.prepare(`SELECT count(*) AS n FROM notes WHERE ${where}`).bind(...args).first<{ n: number }>(),
    env.USER_DB.prepare(`SELECT id, doc_key, page, body FROM notes WHERE ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
      .bind(...args, limit, offset)
      .all<{ id: number; doc_key: string; page: number | null; body: string }>(),
  ]);

  const srcTitle = new Map(catalog.sources.map((s) => [s.id, s.title]));
  const hits: SearchHit[] = rows.results.map((r) => {
    const colon = r.doc_key.indexOf(':');
    const sourceId = r.doc_key.slice(0, colon);
    const path = r.doc_key.slice(colon + 1);
    return {
      kind: 'note',
      sourceId,
      sourceTitle: srcTitle.get(sourceId) ?? sourceId,
      path,
      ...(r.page ? { page: r.page } : {}),
      title: splitDocPath(path).file.split('/').pop() ?? path,
      snippet: highlightTerms(excerptAround(r.body, words, 200), words),
      href: r.page ? `${docHref(sourceId, path)}?page=${r.page}` : docHref(sourceId, path),
      score: 0,
    };
  });
  return { total: Number(cnt?.n ?? 0), hits };
}

async function searchD1Highlights(
  env: Env,
  ctx: ExecutionContext | undefined,
  catalog: CatalogData,
  q: string,
  limit: number,
  offset: number,
): Promise<{ total: number; hits: SearchHit[] }> {
  const words = [...new Set((q.match(WORD) ?? []).map((w) => w.toLowerCase()))];
  if (!words.length) return { total: 0, hits: [] };
  const where = words.map(() => "(lower(quote) LIKE ? ESCAPE '\\' OR lower(note) LIKE ? ESCAPE '\\')").join(' AND ');
  const args = words.flatMap((w) => {
    const pat = `%${w.replace(/[\\%_]/g, '\\$&')}%`;
    return [pat, pat];
  });

  const [cnt, rows] = await Promise.all([
    env.USER_DB.prepare(`SELECT count(*) AS n FROM highlights WHERE ${where}`).bind(...args).first<{ n: number }>(),
    env.USER_DB.prepare(`SELECT id FROM highlights WHERE ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
      .bind(...args, limit, offset)
      .all<{ id: string }>(),
  ]);
  if (!rows.results.length) return { total: Number(cnt?.n ?? 0), hits: [] };
  const ids = new Set(rows.results.map((r) => r.id));
  const enriched = (await getHighlightsRows(env, catalog, { limit: 500 }, ctx)).filter((h) => ids.has(h.id));
  const hits: SearchHit[] = enriched.map((e) => {
    const text = e.note ? `${e.quote} — ${e.note}` : e.quote;
    return {
      kind: 'highlight',
      sourceId: e.sourceId,
      sourceTitle: e.sourceTitle,
      path: e.path,
      ...(e.page ? { page: e.page } : {}),
      title: e.docTitle,
      snippet: highlightTerms(text.slice(0, 220), words),
      href: e.href,
      score: 0,
    };
  });
  return { total: Number(cnt?.n ?? 0), hits };
}

async function searchD1Cards(
  env: Env,
  ctx: ExecutionContext | undefined,
  catalog: CatalogData,
  q: string,
  limit: number,
  offset: number,
): Promise<{ total: number; hits: SearchHit[] }> {
  const words = [...new Set((q.match(WORD) ?? []).map((w) => w.toLowerCase()))];
  if (!words.length) return { total: 0, hits: [] };
  const where = words.map(() => "(lower(front) LIKE ? ESCAPE '\\' OR lower(back) LIKE ? ESCAPE '\\')").join(' AND ');
  const args = words.flatMap((w) => {
    const pat = `%${w.replace(/[\\%_]/g, '\\$&')}%`;
    return [pat, pat];
  });

  const [cnt, rows] = await Promise.all([
    env.USER_DB.prepare(`SELECT count(*) AS n FROM cards WHERE ${where}`).bind(...args).first<{ n: number }>(),
    env.USER_DB.prepare(`SELECT id FROM cards WHERE ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
      .bind(...args, limit, offset)
      .all<{ id: string }>(),
  ]);
  if (!rows.results.length) return { total: Number(cnt?.n ?? 0), hits: [] };
  const ids = new Set(rows.results.map((r) => r.id));
  const enriched = (await getCardsRows(env, catalog, { limit: 500 }, ctx)).filter((c) => ids.has(c.id));
  const hits: SearchHit[] = enriched.map((e) => ({
    kind: 'card',
    sourceId: e.sourceId ?? 'cards',
    sourceTitle: e.sourceTitle ?? 'Flashcards',
    path: e.id,
    title: e.front.slice(0, 120),
    snippet: highlightTerms(e.back.slice(0, 220), words),
    href: `/review?card=${encodeURIComponent(e.id)}`,
    score: 0,
  }));
  return { total: Number(cnt?.n ?? 0), hits };
}

/** Full-text search across R2 sharded BM25 index + live D1 notes/highlights/cards. */
export async function cloudSearch(
  env: Env,
  ctx: ExecutionContext | undefined,
  q: string,
  opts: CloudSearchOptions = {},
): Promise<CloudSearchResult> {
  const kind = opts.kind ?? 'all';
  const limit = Math.min(100, Math.max(1, opts.limit ?? 20));
  const offset = Math.max(0, opts.offset ?? 0);
  const catalog = await getCatalog(env, ctx);

  if (kind === 'notes') return { q, ...(await searchD1Notes(env, catalog, q, limit, offset)) };
  if (kind === 'highlights') return { q, ...(await searchD1Highlights(env, ctx, catalog, q, limit, offset)) };
  if (kind === 'cards') return { q, ...(await searchD1Cards(env, ctx, catalog, q, limit, offset)) };

  const docs = await searchR2Chunks(env, ctx, catalog, q, kind, opts.source, limit, offset);
  if (kind !== 'all' || opts.source) return { q, ...docs };

  const [notes, hl, cards] = await Promise.all([
    searchD1Notes(env, catalog, q, 3, 0),
    searchD1Highlights(env, ctx, catalog, q, 3, 0),
    searchD1Cards(env, ctx, catalog, q, 3, 0),
  ]);
  const personal = [...hl.hits, ...cards.hits, ...notes.hits];
  return {
    q,
    total: docs.total + personal.length,
    hits: offset === 0 ? [...personal, ...docs.hits] : docs.hits,
  };
}

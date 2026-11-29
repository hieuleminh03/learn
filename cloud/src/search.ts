import type { SearchHit } from '../../src/lib/types';
import { getCardsRows, getHighlightsRows, listBookmarks, listNotes, recentProgress } from './d1';
import type { CatalogData, CatalogSource, ChunkTuple, Env, SearchMeta, SearchShard } from './env';
import { docHref, getCatalog, getR2Json, getRenderedDoc, getSourceToc, resumeHref, splitDocPath } from './r2';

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

export interface DocMapEntry {
  start: number;
  count: number;
  /** Sorted [pageNumber, chunkId] pairs for PDF documents. */
  pages?: [number, number][];
}

export type DocMap = Record<string, Record<string, DocMapEntry>>;

export interface AiSearchHit {
  chunkId: number;
  kind: string;
  sourceId: string;
  sourceTitle: string;
  path: string;
  title: string;
  heading?: string;
  page?: number;
  anchor?: string;
  href: string;
  body: string;
  score: number;
}

export interface AiReadSectionResult {
  sourceId: string;
  sourceTitle: string;
  path: string;
  title: string;
  heading?: string;
  page?: number;
  href: string;
  text: string;
  chunks: { chunkId: number; page?: number; heading?: string; anchor?: string; href: string }[];
}

export interface AiPersonalItem {
  kind: 'note' | 'highlight' | 'card' | 'bookmark' | 'progress';
  id: string;
  title: string;
  sourceId?: string;
  sourceTitle?: string;
  docKey?: string;
  page?: number;
  href: string;
  text: string;
  updatedAt: string;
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
    .replace(/đ/gi, 'd')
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

// ---------- R2 Prefix-Sharded BM25 Search (Strict AND for /api/search & Ctrl+K) ----------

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

  const blockIds = [...new Set(slice.map(([id]) => Math.floor(id / blockSize)))];
  const blocksArr = await Promise.all(blockIds.map((b) => getR2Json<ChunkTuple[]>(env, ctx, `search/chunks/${b}.json`, 3600)));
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
  const pageHits = matched.slice(offset, offset + limit);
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
  if (kind === 'cards') return { q, total: 0, hits: [] };

  const docs = await searchR2Chunks(env, ctx, catalog, q, kind, opts.source, limit, offset);
  if (kind !== 'all' || opts.source) return { q, ...docs };

  const [notes, hl] = await Promise.all([
    searchD1Notes(env, catalog, q, 3, 0),
    searchD1Highlights(env, ctx, catalog, q, 3, 0),
  ]);
  const personal = [...hl.hits, ...notes.hits];
  return {
    q,
    total: docs.total + personal.length,
    hits: offset === 0 ? [...personal, ...docs.hits] : docs.hits,
  };
}

// ======================================================================================
// AI-Optimized Retrieval Engine: Stopword Stripping, Disjunctive OR+IDF BM25, Doc-Map O(1)
// ======================================================================================

const AI_STOPWORDS = new Set([
  // English stopwords + meta-question words
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'any', 'can', 'had', 'her', 'was', 'one', 'our', 'out',
  'has', 'have', 'been', 'were', 'they', 'this', 'that', 'with', 'from', 'into', 'onto', 'over', 'then', 'than',
  'when', 'what', 'which', 'where', 'who', 'why', 'how', 'does', 'did', 'will', 'would', 'could', 'should', 'may',
  'might', 'must', 'about', 'above', 'after', 'before', 'between', 'under', 'also', 'just', 'only', 'some', 'more',
  'most', 'such', 'very', 'much', 'many', 'each', 'other', 'their', 'there', 'here', 'these', 'those', 'your', 'mine',
  'explain', 'describe', 'tell', 'show', 'give', 'list', 'compare', 'difference', 'differences', 'versus', 'work',
  'works', 'working', 'mean', 'means', 'meaning', 'book', 'books', 'library', 'chapter', 'section', 'page', 'please',
  // Vietnamese (diacritic-stripped) stopwords + meta-question words
  'trong', 'thu', 'vien', 'cua', 'toi', 'minh', 'ban', 'sach', 'nao', 'noi', 've', 'va', 'hay', 'hoac', 'la', 'gi',
  'nhu', 'the', 'sao', 'tai', 'vi', 'khi', 'neu', 'thi', 'cho', 'giai', 'thich', 'so', 'sanh', 'giua', 'voi', 'nhung',
  'cac', 'mot', 'hai', 'ba', 'duoc', 'bi', 'khong', 'co', 'phai', 'nen', 'can', 'lam', 'hoat', 'dong', 'cach', 'tom',
  'tat', 'phan', 'chuong', 'trang', 'nay', 'do', 'day', 'tu', 'den', 'bang', 'de', 'ma', 'ra', 'vao', 'len', 'xuong',
  'het', 'hon', 'nhat', 'rat', 'nhieu', 'it', 'nhau', 'con', 'xem', 'giup', 'em', 'anh', 'chi', 'ong', 'biet', 'hieu',
  'ro', 'chi', 'tiet', 'cu', 'vi', 'du', 'bai', 'hoc', 'ghi', 'chu', 'tai', 'lieu', 'thuat', 'toan', 'he', 'thong',
  'phan', 'tan', 'co', 'che', 'nguyen', 'ly',
]);

// Light bilingual fallback hints for Workers AI / non-tool paths when a user writes pure Vietnamese CS concepts.
const VI_TECH_HINTS: [RegExp, string[]][] = [
  [/\bhe\s+phan\s+tan\b/i, ['distributed', 'systems']],
  [/\bdong\s+thuan\b/i, ['consensus', 'raft', 'paxos']],
  [/\bbau\s+cu\b|\bleader\b/i, ['leader', 'election']],
  [/\bcay\s+tien\s+to\b/i, ['trie', 'prefix']],
  [/\bquy\s+hoach\s+dong\b/i, ['dynamic', 'programming']],
  [/\bdo\s+thi\b/i, ['graph']],
  [/\bduong\s+di\s+ngan\s+nhat\b/i, ['shortest', 'path', 'dijkstra']],
  [/\bchi\s+muc\b/i, ['index', 'btree']],
  [/\bgiao\s+dich\b/i, ['transaction', 'isolation']],
  [/\bmang\s+no\s*ron\b/i, ['neural', 'network']],
  [/\bhoi\s+quy\b/i, ['regression']],
  [/\bphan\s+tan\b/i, ['distributed']],
  [/\bbo\s+nho\b/i, ['memory', 'virtual']],
  [/\bphan\s+trang\b/i, ['paging']],
];

/** Extracts high-signal search tokens (<= 6) for AI RAG, stripping EN + VI stopwords cleanly. */
export function extractAiKeywords(rawQuery: string): { terms: string[]; phrases: string[] } {
  const phrases: string[] = [];
  for (const m of rawQuery.matchAll(/"([^"]+)"/g)) {
    const p = normalizeText(m[1]!).match(/[a-z0-9]+/g)?.join(' ');
    if (p && p.includes(' ')) phrases.push(p);
  }

  const norm = normalizeText(rawQuery);
  const allWords = norm.match(/[a-z0-9]+/g) ?? [];
  const filtered: string[] = [];
  const seen = new Set<string>();
  const add = (w: string) => {
    if (w.length < 2 || seen.has(w)) return;
    seen.add(w);
    filtered.push(w);
  };

  for (const w of allWords) {
    if (!AI_STOPWORDS.has(w)) add(w);
  }
  for (const [re, hints] of VI_TECH_HINTS) {
    if (re.test(norm)) {
      for (const h of hints) add(h);
    }
  }

  // Fallback if everything was stripped (e.g., very short query)
  if (!filtered.length) {
    for (const w of allWords) {
      if (w.length >= 2) add(w);
    }
  }

  // Prefer longer/more specific technical tokens when > 6 terms exist, keeping order for ties.
  if (filtered.length > 6) {
    const ranked = filtered
      .map((w, idx) => ({ w, idx, prio: w.length >= 5 ? 2 : w.length >= 3 ? 1 : 0 }))
      .sort((a, b) => b.prio - a.prio || a.idx - b.idx)
      .slice(0, 6)
      .map((x) => x.w);
    return { terms: ranked, phrases };
  }
  return { terms: filtered, phrases };
}

export async function getDocMap(env: Env, ctx?: ExecutionContext): Promise<DocMap | null> {
  return getR2Json<DocMap>(env, ctx, 'search/doc-map.json', 3600);
}

/** Fuzzy matches library sources by id, title, author, domain, or common CS/ML abbreviations. */
export function findSources(catalog: CatalogData, query: string, limit = 10): CatalogSource[] {
  const qNorm = normalizeText(query).trim();
  if (!qNorm) return catalog.sources.slice(0, limit);
  const tokens = (qNorm.match(/[a-z0-9]+/g) ?? []).filter((t) => t.length >= 2 && !AI_STOPWORDS.has(t));

  // Common shorthand aliases users type in chat
  const aliasBoost = new Map<string, string[]>([
    ['ddia', ['designing', 'data-intensive', 'distsysbook', 'system-design-primer']],
    ['ostep', ['ostep', 'operating', 'three-easy-pieces']],
    ['raft', ['paper-raft-2014', 'mit-6-5840']],
    ['6824', ['mit-6-5840']],
    ['65840', ['mit-6-5840']],
    ['murphy', ['murphy-pml1', 'murphy-pml2']],
    ['esl', ['esl']],
    ['islp', ['islp']],
    ['d2l', ['d2l-en']],
  ]);
  const boostedIds = new Set<string>();
  for (const t of tokens) {
    const list = aliasBoost.get(t);
    if (list) list.forEach((id) => boostedIds.add(id));
  }

  const scored: { s: CatalogSource; score: number }[] = [];
  for (const s of catalog.sources) {
    const idNorm = normalizeText(s.id);
    const titleNorm = normalizeText(s.title);
    const authorNorm = normalizeText(s.author ?? '');
    const domainNorm = normalizeText(s.domain);
    const hay = `${idNorm} ${titleNorm} ${authorNorm} ${domainNorm}`;

    let score = 0;
    if (idNorm === qNorm) score += 100;
    else if (idNorm.includes(qNorm)) score += 45;
    if (titleNorm.includes(qNorm)) score += 35;
    if (boostedIds.has(s.id)) score += 30;
    for (const t of tokens) {
      if (idNorm.includes(t)) score += 12;
      else if (titleNorm.includes(t)) score += 9;
      else if (authorNorm.includes(t)) score += 6;
      else if (domainNorm.includes(t)) score += 4;
      else if (hay.includes(t)) score += 2;
    }
    if (score > 0) scored.push({ s, score });
  }
  scored.sort((a, b) => b.score - a.score || a.s.title.localeCompare(b.s.title));
  return scored.slice(0, limit).map((x) => x.s);
}

function buildAllowedChunkRanges(docMap: DocMap | null, sourceIds: string[]): [number, number][] | null {
  if (!docMap || !sourceIds.length) return null;
  const ranges: [number, number][] = [];
  for (const sid of sourceIds) {
    const docs = docMap[sid];
    if (!docs) continue;
    for (const entry of Object.values(docs)) {
      if (entry.count > 0) ranges.push([entry.start, entry.start + entry.count - 1]);
    }
  }
  if (!ranges.length) return null;
  ranges.sort((a, b) => a[0] - b[0]);
  // Merge contiguous/overlapping ranges for fast binary search
  const merged: [number, number][] = [ranges[0]!];
  for (let i = 1; i < ranges.length; i++) {
    const cur = ranges[i]!;
    const last = merged[merged.length - 1]!;
    if (cur[0] <= last[1] + 1) last[1] = Math.max(last[1], cur[1]);
    else merged.push([cur[0], cur[1]]);
  }
  return merged;
}

function inRanges(id: number, ranges: [number, number][]): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [s, e] = ranges[mid]!;
    if (id < s) hi = mid - 1;
    else if (id > e) lo = mid + 1;
    else return true;
  }
  return false;
}

/**
 * Disjunctive (OR) IDF-weighted BM25 retrieval tailored for AI grounding & tool calling:
 * - Strips EN/VI stopwords so natural-language questions never collapse to 0 hits.
 * - Rewards term coverage + exact phrases + multi-source diversity.
 * - Respects strict CF Workers Free subrequest caps (<= 6 idx shards, <= 8 chunk blocks).
 * - Returns full chunk body (up to 1,800 chars) instead of 220-char snippets.
 */
export async function searchLibraryForAi(
  env: Env,
  ctx: ExecutionContext | undefined,
  opts: {
    query: string;
    source?: string;
    sources?: string[];
    kind?: CloudSearchKind;
    limit?: number;
  },
): Promise<{ query: string; terms: string[]; hits: AiSearchHit[]; totalCandidates: number }> {
  const limit = Math.min(10, Math.max(1, opts.limit ?? 6));
  const { terms, phrases } = extractAiKeywords(opts.query);
  if (!terms.length) return { query: opts.query, terms: [], hits: [], totalCandidates: 0 };

  const sourceFilterList = [...new Set([...(opts.sources ?? []), ...(opts.source ? [opts.source] : [])].filter(Boolean))];
  const sourceFilterSet = sourceFilterList.length ? new Set(sourceFilterList) : null;

  const prefixes = [...new Set(terms.map((t) => shardPrefix(t)))].slice(0, 6);
  const [catalog, meta, docMap, ...shards] = await Promise.all([
    getCatalog(env, ctx),
    getR2Json<SearchMeta>(env, ctx, 'search/meta.json', 3600),
    sourceFilterList.length ? getDocMap(env, ctx) : Promise.resolve(null),
    ...prefixes.map((p2) => getR2Json<SearchShard>(env, ctx, `search/idx/${p2}.json`, 3600)),
  ]);
  if (!meta || meta.totalChunks <= 0) return { query: opts.query, terms, hits: [], totalCandidates: 0 };

  const allowedRanges = sourceFilterList.length ? buildAllowedChunkRanges(docMap, sourceFilterList) : null;
  const shardByPrefix = new Map<string, SearchShard | null>();
  prefixes.forEach((p2, i) => shardByPrefix.set(p2, shards[i] ?? null));

  const N = meta.totalChunks;
  const k1 = meta.k1 ?? 1.2;
  const blockSize = meta.blockSize || 256;

  const chunkScores = new Map<number, { score: number; matched: number }>();
  let activeTerms = 0;

  for (const term of terms) {
    const shard = shardByPrefix.get(shardPrefix(term));
    if (!shard) continue;

    // Exact match first; if missing and term >= 4 chars, fall back to prefix variants (stemming/plurals).
    const keys: string[] = [];
    if (shard[term]) {
      keys.push(term);
    } else if (term.length >= 4) {
      const stem = term.endsWith('s') && term.length >= 5 ? term.slice(0, -1) : term;
      if (shard[stem]) keys.push(stem);
      else {
        for (const k of Object.keys(shard)) {
          if (k.startsWith(term.slice(0, Math.min(term.length, 6)))) {
            keys.push(k);
            if (keys.length >= 6) break;
          }
        }
      }
    }
    if (!keys.length) continue;
    activeTerms++;

    const perTermBest = new Map<number, number>();
    for (const key of keys) {
      const entry = shard[key];
      if (!entry?.p?.length) continue;
      const idf = Math.log(1 + (N - entry.df + 0.5) / (entry.df + 0.5));
      for (const [chunkId, titleTf, headingTf, bodyTf] of entry.p) {
        if (allowedRanges && !inRanges(chunkId, allowedRanges)) continue;
        const wtf = titleTf * 8.0 + headingTf * 3.0 + bodyTf * 1.0;
        const sc = idf * ((wtf * (k1 + 1)) / (wtf + k1));
        const prev = perTermBest.get(chunkId);
        if (prev === undefined || sc > prev) perTermBest.set(chunkId, sc);
      }
    }

    for (const [chunkId, sc] of perTermBest) {
      const acc = chunkScores.get(chunkId);
      if (acc) {
        acc.score += sc;
        acc.matched += 1;
      } else {
        chunkScores.set(chunkId, { score: sc, matched: 1 });
      }
    }
  }

  if (!chunkScores.size || activeTerms === 0) {
    return { query: opts.query, terms, hits: [], totalCandidates: 0 };
  }

  const ranked: [chunkId: number, score: number][] = [];
  for (const [chunkId, st] of chunkScores) {
    const coverage = st.matched / activeTerms;
    const allBoost = st.matched === activeTerms && activeTerms > 1 ? 1.35 : 1.0;
    ranked.push([chunkId, st.score * (0.35 + 0.65 * coverage) * allBoost]);
  }
  ranked.sort((a, b) => b[1] - a[1]);

  // Select top candidates covering at most 8 distinct chunk blocks to keep latency & CF subrequests lean.
  const selectedIds: [number, number][] = [];
  const blockSet = new Set<number>();
  const wantedKind = opts.kind ? CHUNK_KIND[opts.kind] : undefined;
  const targetPool = Math.max(limit * 4, 24);

  for (const item of ranked) {
    const blk = Math.floor(item[0] / blockSize);
    if (!blockSet.has(blk) && blockSet.size >= 8) continue;
    blockSet.add(blk);
    selectedIds.push(item);
    if (selectedIds.length >= targetPool && blockSet.size >= Math.min(8, limit)) break;
  }

  const blockIds = [...blockSet];
  const blocksArr = await Promise.all(blockIds.map((b) => getR2Json<ChunkTuple[]>(env, ctx, `search/chunks/${b}.json`, 3600)));
  const blockMap = new Map<number, ChunkTuple[]>();
  blockIds.forEach((b, i) => {
    if (blocksArr[i]) blockMap.set(b, blocksArr[i]!);
  });

  const srcTitle = new Map(catalog.sources.map((s) => [s.id, s.title]));
  const rawHits: AiSearchHit[] = [];

  for (const [chunkId, baseScore] of selectedIds) {
    const blk = blockMap.get(Math.floor(chunkId / blockSize));
    const tuple = blk?.[chunkId % blockSize];
    if (!tuple) continue;
    const [sourceId, path, page, title, heading, chunkKind, anchor, body] = tuple;
    if (wantedKind && chunkKind !== wantedKind) continue;
    if (sourceFilterSet && !sourceFilterSet.has(sourceId)) continue;

    let score = baseScore;
    if (phrases.length) {
      const hay = normalizeText(`${title} ${heading} ${body}`);
      for (const ph of phrases) {
        if (hay.includes(ph)) score *= 1.4;
      }
    }

    rawHits.push({
      chunkId,
      kind: chunkKind,
      sourceId,
      sourceTitle: chunkKind === 'problem' ? 'Problems' : (srcTitle.get(sourceId) ?? sourceId),
      path,
      title,
      ...(heading ? { heading } : {}),
      ...(page ? { page } : {}),
      ...(anchor ? { anchor } : {}),
      href: hitHref(chunkKind, sourceId, path, page, anchor),
      body: (body || '').replace(/\s+/g, ' ').trim().slice(0, 1800),
      score,
    });
  }

  rawHits.sort((a, b) => b.score - a.score);

  // When multiple sources are explicitly pinned (e.g. Compare mode), guarantee balanced hits across each matching pinned source.
  const finalHits: AiSearchHit[] = [];
  const usedChunkIds = new Set<number>();
  const perDoc = new Map<string, number>();
  const capPerDoc = sourceFilterList.length === 1 ? limit : 2;

  if (sourceFilterList.length > 1) {
    const quota = Math.max(1, Math.floor(limit / sourceFilterList.length));
    for (const sid of sourceFilterList) {
      let taken = 0;
      for (const h of rawHits) {
        if (h.sourceId !== sid || usedChunkIds.has(h.chunkId)) continue;
        const dk = `${h.sourceId}:${h.path}`;
        const n = perDoc.get(dk) ?? 0;
        if (n >= capPerDoc) continue;
        perDoc.set(dk, n + 1);
        usedChunkIds.add(h.chunkId);
        finalHits.push(h);
        taken++;
        if (taken >= quota || finalHits.length >= limit) break;
      }
    }
  }

  for (const h of rawHits) {
    if (finalHits.length >= limit) break;
    if (usedChunkIds.has(h.chunkId)) continue;
    const dk = `${h.sourceId}:${h.path}`;
    const n = perDoc.get(dk) ?? 0;
    if (n >= capPerDoc) continue;
    perDoc.set(dk, n + 1);
    usedChunkIds.add(h.chunkId);
    finalHits.push(h);
  }

  finalHits.sort((a, b) => b.score - a.score);

  return { query: opts.query, terms, hits: finalHits, totalCandidates: ranked.length };
}

/** Strips rendered HTML cleanly while preserving KaTeX `<annotation encoding="application/x-tex">` formulas. */
function htmlToStudyText(html: string): string {
  // Replace KaTeX math blocks with their original LaTeX source so formulas stay readable.
  let s = html.replace(/<span[^>]*class="[^"]*katex[^"]*"[^>]*>[\s\S]*?<annotation[^>]*encoding="application\/x-tex"[^>]*>([\s\S]*?)<\/annotation>[\s\S]*?<\/span>/gi, (_, tex: string) => {
    return ` $${tex.trim()}$ `;
  });
  s = s
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre|section)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s;
}

/**
 * O(1) full-section / PDF-page reader for AI tool calls and automatic PDF context hydration.
 * Uses `search/doc-map.json` + `search/chunks/<blk>.json` first (clean TeX, exact PDF `page ± 1`),
 * falling back to rendered `packs/<sourceId>/<n>.json` when needed.
 */
export async function readDocSectionForAi(
  env: Env,
  ctx: ExecutionContext | undefined,
  opts: {
    sourceId: string;
    path?: string;
    heading?: string;
    page?: number;
    chunkId?: number;
    maxChars?: number;
  },
): Promise<AiReadSectionResult | null> {
  const maxChars = Math.min(12_000, Math.max(1000, opts.maxChars ?? 7500));
  const [catalog, meta, docMap] = await Promise.all([
    getCatalog(env, ctx),
    getR2Json<SearchMeta>(env, ctx, 'search/meta.json', 3600),
    getDocMap(env, ctx),
  ]);

  const src = catalog.sources.find((s) => s.id === opts.sourceId);
  const sourceTitle = src?.title ?? opts.sourceId;
  const blockSize = meta?.blockSize || 256;

  // Helper to fetch arbitrary chunk IDs in <= 4 block reads
  const fetchChunksByIds = async (ids: number[]): Promise<{ chunkId: number; tuple: ChunkTuple }[]> => {
    const cleanIds = [...new Set(ids.filter((n) => Number.isInteger(n) && n >= 0))];
    if (!cleanIds.length) return [];
    const blockIds = [...new Set(cleanIds.map((id) => Math.floor(id / blockSize)))].slice(0, 4);
    const blocks = await Promise.all(blockIds.map((b) => getR2Json<ChunkTuple[]>(env, ctx, `search/chunks/${b}.json`, 3600)));
    const blockMap = new Map<number, ChunkTuple[]>();
    blockIds.forEach((b, i) => {
      if (blocks[i]) blockMap.set(b, blocks[i]!);
    });
    const out: { chunkId: number; tuple: ChunkTuple }[] = [];
    for (const id of cleanIds) {
      const tuple = blockMap.get(Math.floor(id / blockSize))?.[id % blockSize];
      if (tuple) out.push({ chunkId: id, tuple });
    }
    return out;
  };

  // Path 1: Direct chunkId expansion (chunkId - 1 .. chunkId + 2 inside same doc)
  if (typeof opts.chunkId === 'number' && Number.isInteger(opts.chunkId) && opts.chunkId >= 0) {
    const raw = await fetchChunksByIds([opts.chunkId - 1, opts.chunkId, opts.chunkId + 1, opts.chunkId + 2]);
    const center = raw.find((r) => r.chunkId === opts.chunkId);
    if (center) {
      const [cSrc, cPath, cPage, cTitle, cHeading, cKind, cAnchor] = center.tuple;
      const sameDoc = raw.filter((r) => r.tuple[0] === cSrc && r.tuple[1] === cPath);
      const text = sameDoc
        .map((r) => {
          const prefix = r.tuple[2] ? `[Page ${r.tuple[2]}]` : r.tuple[4] ? `## ${r.tuple[4]}` : '';
          return `${prefix ? `${prefix}\n` : ''}${r.tuple[7]}`;
        })
        .join('\n\n')
        .slice(0, maxChars);
      return {
        sourceId: cSrc,
        sourceTitle: catalog.sources.find((s) => s.id === cSrc)?.title ?? cSrc,
        path: cPath,
        title: cTitle,
        ...(cHeading ? { heading: cHeading } : {}),
        ...(cPage ? { page: cPage } : {}),
        href: hitHref(cKind, cSrc, cPath, cPage, cAnchor),
        text,
        chunks: sameDoc.map((r) => ({
          chunkId: r.chunkId,
          ...(r.tuple[2] ? { page: r.tuple[2] } : {}),
          ...(r.tuple[4] ? { heading: r.tuple[4] } : {}),
          ...(r.tuple[6] ? { anchor: r.tuple[6] } : {}),
          href: hitHref(r.tuple[5], r.tuple[0], r.tuple[1], r.tuple[2], r.tuple[6]),
        })),
      };
    }
  }

  // Resolve docPath from opts.path or catalog firstDocPath
  const srcDocsMap = docMap?.[opts.sourceId];
  let resolvedPath = opts.path || src?.firstDocPath || (srcDocsMap ? Object.keys(srcDocsMap)[0] : undefined);
  if (resolvedPath) {
    try {
      resolvedPath = decodeURIComponent(resolvedPath);
    } catch {}
    resolvedPath = resolvedPath.replace(/^\/+/, '');
  }
  if (!resolvedPath && src) {
    const toc = await getSourceToc(env, ctx, src.id);
    resolvedPath = toc?.docs[0]?.path;
  }
  if (!resolvedPath) return null;

  let entry = srcDocsMap?.[resolvedPath];
  if (!entry && srcDocsMap) {
    const matchedEntry = Object.entries(srcDocsMap).find(([k]) => k.endsWith(resolvedPath!));
    if (matchedEntry) {
      resolvedPath = matchedEntry[0];
      entry = matchedEntry[1];
    }
  }

  // Path 2: PDF page ± 1 lookup via doc-map.json `pages`
  if (entry?.pages?.length && typeof opts.page === 'number' && opts.page >= 1) {
    const target = opts.page;
    // Pick pages in [target - 1, target + 1]; if target isn't indexed (e.g. blank/diagram page), pick nearest pages
    let chosen = entry.pages.filter(([p]) => p >= target - 1 && p <= target + 1);
    if (!chosen.length) {
      const sorted = [...entry.pages].sort((a, b) => Math.abs(a[0] - target) - Math.abs(b[0] - target));
      chosen = sorted.slice(0, 3).sort((a, b) => a[0] - b[0]);
    }
    const fetched = await fetchChunksByIds(chosen.map(([, cid]) => cid));
    if (fetched.length) {
      const first = fetched[0]!.tuple;
      const exact = fetched.find((f) => f.tuple[2] === target) ?? fetched[0]!;
      const text = fetched
        .map((f) => `[Page ${f.tuple[2] ?? target}]\n${f.tuple[7]}`)
        .join('\n\n')
        .slice(0, maxChars);
      return {
        sourceId: opts.sourceId,
        sourceTitle,
        path: resolvedPath,
        title: first[3] || sourceTitle,
        page: exact.tuple[2] ?? target,
        href: `${docHref(opts.sourceId, resolvedPath)}?page=${exact.tuple[2] ?? target}`,
        text,
        chunks: fetched.map((f) => ({
          chunkId: f.chunkId,
          ...(f.tuple[2] ? { page: f.tuple[2] } : {}),
          href: `${docHref(opts.sourceId, resolvedPath!)}?page=${f.tuple[2] ?? target}`,
        })),
      };
    }
  }

  // Path 3: Markdown/book section chunks via doc-map.json
  if (entry && entry.count > 0) {
    const cap = Math.min(entry.count, opts.heading ? 24 : 8);
    const ids = Array.from({ length: cap }, (_, i) => entry.start + i);
    const fetched = await fetchChunksByIds(ids);
    if (fetched.length) {
      let chosen = fetched;
      if (opts.heading) {
        const hNorm = normalizeText(opts.heading);
        const hWords = hNorm.match(/[a-z0-9]+/g) ?? [];
        const matchIdx = fetched.findIndex((f) => {
          const fh = normalizeText(f.tuple[4] || '');
          const fa = normalizeText(f.tuple[6] || '');
          return fh.includes(hNorm) || fa === hNorm || (hWords.length > 0 && hWords.every((w) => fh.includes(w)));
        });
        if (matchIdx !== -1) chosen = fetched.slice(matchIdx, matchIdx + 4);
        else chosen = fetched.slice(0, 5);
      } else {
        chosen = fetched.slice(0, 6);
      }
      const lead = chosen[0]!.tuple;
      const text = chosen
        .map((f) => {
          const hdr = f.tuple[2] ? `[Page ${f.tuple[2]}]` : f.tuple[4] ? `## ${f.tuple[4]}` : '';
          return `${hdr ? `${hdr}\n` : ''}${f.tuple[7]}`;
        })
        .join('\n\n')
        .slice(0, maxChars);
      return {
        sourceId: opts.sourceId,
        sourceTitle,
        path: resolvedPath,
        title: lead[3] || resolvedPath,
        ...(lead[4] ? { heading: lead[4] } : {}),
        ...(lead[2] ? { page: lead[2] } : {}),
        href: hitHref(lead[5], opts.sourceId, resolvedPath, lead[2], lead[6]),
        text,
        chunks: chosen.map((f) => ({
          chunkId: f.chunkId,
          ...(f.tuple[2] ? { page: f.tuple[2] } : {}),
          ...(f.tuple[4] ? { heading: f.tuple[4] } : {}),
          ...(f.tuple[6] ? { anchor: f.tuple[6] } : {}),
          href: hitHref(f.tuple[5], opts.sourceId, resolvedPath!, f.tuple[2], f.tuple[6]),
        })),
      };
    }
  }

  // Path 4: Fallback to rendered doc pack from R2
  const rendered = await getRenderedDoc(env, ctx, opts.sourceId, resolvedPath);
  if (!rendered) return null;
  let plain = rendered.html ? htmlToStudyText(rendered.html) : '';
  let matchedAnchor: string | undefined;
  if (opts.heading && rendered.headings.length) {
    const hNorm = normalizeText(opts.heading);
    const h = rendered.headings.find((x) => normalizeText(x.text).includes(hNorm) || normalizeText(x.id) === hNorm);
    if (h) {
      matchedAnchor = h.id;
      const pos = normalizeText(plain).indexOf(normalizeText(h.text));
      if (pos > 0) plain = plain.slice(Math.max(0, pos - 200));
    }
  }
  return {
    sourceId: opts.sourceId,
    sourceTitle,
    path: resolvedPath,
    title: rendered.title,
    ...(opts.heading ? { heading: opts.heading } : {}),
    href: docHref(opts.sourceId, resolvedPath, matchedAnchor),
    text: plain.slice(0, maxChars),
    chunks: [],
  };
}

/** Searches user's personal D1 data (notes, highlights, cards, bookmarks, recent reading progress) for AI tools. */
export async function searchPersonalForAi(
  env: Env,
  ctx: ExecutionContext | undefined,
  opts: { query?: string; kind?: 'all' | 'notes' | 'highlights' | 'cards' | 'progress'; limit?: number },
): Promise<AiPersonalItem[]> {
  const kind = opts.kind ?? 'all';
  const limit = Math.min(12, Math.max(1, opts.limit ?? 8));
  const rawQuery = (opts.query ?? '').trim();
  const { terms } = extractAiKeywords(rawQuery);
  const rawWords = (rawQuery.match(WORD) ?? []).map((w) => w.toLowerCase()).filter((w) => w.length >= 2);
  const matchTokens = [...new Set([...terms, ...rawWords])];

  const catalog = await getCatalog(env, ctx);
  const srcTitle = new Map(catalog.sources.map((s) => [s.id, s.title]));

  const scoreText = (text: string): number => {
    if (!matchTokens.length) return 1;
    const low = normalizeText(text);
    const orig = text.toLowerCase();
    let score = 0;
    if (rawQuery.length >= 3 && (orig.includes(rawQuery.toLowerCase()) || low.includes(normalizeText(rawQuery)))) {
      score += 5;
    }
    for (const t of matchTokens) {
      if (low.includes(t) || orig.includes(t)) score += 1;
    }
    return score;
  };

  const results: (AiPersonalItem & { _score: number })[] = [];

  if (kind === 'all' || kind === 'notes') {
    const notes = await listNotes(env, { limit: 120 });
    for (const n of notes) {
      const sid = n.docKey.slice(0, n.docKey.indexOf(':'));
      const p = n.docKey.slice(n.docKey.indexOf(':') + 1);
      const st = srcTitle.get(sid) ?? sid;
      const sc = scoreText(`${st} ${p} ${n.body}`);
      if (matchTokens.length > 0 && sc === 0) continue;
      results.push({
        kind: 'note',
        id: String(n.id),
        title: `Note · ${st}`,
        sourceId: sid,
        sourceTitle: st,
        docKey: n.docKey,
        ...(n.page ? { page: n.page } : {}),
        href: resumeHref(sid, p, { page: n.page ?? undefined }),
        text: n.body.slice(0, 1200),
        updatedAt: n.updatedAt,
        _score: sc + 0.5,
      });
    }
  }

  if (kind === 'all' || kind === 'highlights') {
    const hls = await getHighlightsRows(env, catalog, { limit: 120 }, ctx);
    for (const h of hls) {
      const combined = h.note ? `"${h.quote}" — Note: ${h.note}` : `"${h.quote}"`;
      const sc = scoreText(`${h.sourceTitle} ${h.docTitle} ${combined}`);
      if (matchTokens.length > 0 && sc === 0) continue;
      results.push({
        kind: 'highlight',
        id: h.id,
        title: `Highlight · ${h.docTitle}`,
        sourceId: h.sourceId,
        sourceTitle: h.sourceTitle,
        docKey: h.docKey,
        ...(h.page ? { page: h.page } : {}),
        href: h.href,
        text: combined.slice(0, 1200),
        updatedAt: h.updatedAt,
        _score: sc + 0.5,
      });
    }
  }

  // Legacy `cards` table is retained in D1 for backup compatibility only and omitted from active AI personal search.
  if (kind === 'cards') {
    return [];
  }

  if (kind === 'all' || kind === 'progress') {
    const [prog, bms] = await Promise.all([recentProgress(env, 25), listBookmarks(env)]);
    for (const p of prog) {
      const sid = p.docKey.slice(0, p.docKey.indexOf(':'));
      const dp = p.docKey.slice(p.docKey.indexOf(':') + 1);
      const st = srcTitle.get(sid) ?? sid;
      const sc = scoreText(`${st} ${dp} ${p.position.heading ?? ''}`);
      if (matchTokens.length > 0 && sc === 0) continue;
      results.push({
        kind: 'progress',
        id: p.docKey,
        title: `${p.status === 'done' ? 'Completed' : 'Reading'} · ${st}`,
        sourceId: sid,
        sourceTitle: st,
        docKey: p.docKey,
        ...(p.position.page ? { page: p.position.page } : {}),
        href: resumeHref(sid, dp, p.position),
        text: `Status: ${p.status}${p.position.page ? `, page ${p.position.page}` : `, ${Math.round(p.position.scroll * 100)}%`}${p.position.heading ? ` (§${p.position.heading})` : ''}`,
        updatedAt: p.updatedAt,
        _score: sc,
      });
    }
    for (const b of bms.slice(0, 40)) {
      const sid = b.docKey.slice(0, b.docKey.indexOf(':'));
      const dp = b.docKey.slice(b.docKey.indexOf(':') + 1);
      const st = srcTitle.get(sid) ?? sid;
      const sc = scoreText(`${st} ${dp} ${b.label ?? ''} ${b.heading ?? ''}`);
      if (matchTokens.length > 0 && sc === 0) continue;
      results.push({
        kind: 'bookmark',
        id: String(b.id),
        title: `Bookmark · ${b.label || st}`,
        sourceId: sid,
        sourceTitle: st,
        docKey: b.docKey,
        ...(b.page ? { page: b.page } : {}),
        href: resumeHref(sid, dp, { page: b.page ?? undefined, heading: b.heading ?? undefined }),
        text: b.label || b.heading || dp,
        updatedAt: b.updatedAt ?? b.createdAt,
        _score: sc,
      });
    }
  }

  results.sort((a, b) => b._score - a._score || b.updatedAt.localeCompare(a.updatedAt));
  return results.slice(0, limit).map(({ _score: _, ...rest }) => rest);
}

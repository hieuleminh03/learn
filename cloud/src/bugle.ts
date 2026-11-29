// Wave 3: The Daily Bugle — Authentic Dev/Systems/AI Research Broadsheet Crawler,
// Chief Editor Synthesis (GeminiRelay -> deterministic bilingual fallback), & 10-Day Rolling Archive.
import {
  getBugleEditionRow,
  listBugleArchiveRows,
  saveBugleEditionRow,
  type BugleEditionDbRow,
} from './d1';
import type { Env } from './env';

export type BugleSectionId = 'systems' | 'ai' | 'languages' | 'opensource' | 'community';
export type BugleCategory = 'lead' | BugleSectionId;

export interface BugleArticle {
  id: string;
  category: BugleCategory;
  headlineEn: string;
  headlineVi: string;
  summaryEn: string;
  summaryVi: string;
  whyItMattersEn?: string;
  whyItMattersVi?: string;
  imageUrl?: string;
  sourceName: string;
  sourceUrl: string;
  discussionUrl?: string;
  metricsLabel?: string;
  tags: string[];
}

export interface BugleLeadStory extends BugleArticle {
  subheadEn: string;
  subheadVi: string;
  bodyEn: string[];
  bodyVi: string[];
  keyTakeawaysEn?: string[];
  keyTakeawaysVi?: string[];
}

export interface BugleEdition {
  editionDate: string; // YYYY-MM-DD (Asia/Ho_Chi_Minh UTC+7)
  volumeLabel: string; // e.g. "VOL. II · NO. 333"
  generatedAt: string;
  editorNoteEn?: string;
  editorNoteVi?: string;
  totalCrawled: number;
  sourceCounts: Record<string, number>;
  lead: BugleLeadStory;
  frontDispatches: BugleArticle[]; // 2 secondary front-page stories
  sections: {
    id: BugleSectionId;
    items: BugleArticle[]; // 3-4 stories each
  }[];
}

export interface BugleArchiveMeta {
  date: string;
  itemCount: number;
  leadHeadlineEn?: string;
  leadHeadlineVi?: string;
}

const SECTION_ORDER: readonly BugleSectionId[] = ['systems', 'ai', 'languages', 'opensource', 'community'];
const MAX_FEED_BYTES = 65_536;
const FETCH_TIMEOUT_MS = 7_000;
const USER_AGENT = 'TheDailyBugle/2.0 (learn-library; +https://lib.hieuleminh.com)';

const bugleJson = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

// ---------- Vietnam Date & Edition Numbering (UTC+7) ----------

export function getVietnamDateString(now = new Date()): string {
  const vnMs = now.getTime() + 7 * 3600_000;
  return new Date(vnMs).toISOString().slice(0, 10);
}

function getDateDaysAgo(dateStr: string, days: number): string {
  const dt = new Date(`${dateStr}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() - days);
  return dt.toISOString().slice(0, 10);
}

export function computeVolumeLabel(dateStr: string): string {
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return 'VOL. II · NO. 1';
  const year = Number(m[1]);
  const dt = new Date(Date.UTC(year, Number(m[2]) - 1, Number(m[3])));
  const startOfYear = new Date(Date.UTC(year, 0, 1));
  const dayOfYear = Math.floor((dt.getTime() - startOfYear.getTime()) / 86_400_000) + 1;
  const volNum = Math.max(1, year - 2024);
  const romans = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
  const vol = romans[Math.min(romans.length - 1, volNum - 1)] ?? String(volNum);
  return `VOL. ${vol} · NO. ${dayOfYear}`;
}

// ---------- Safe Capped HTTP Fetch & XML / Entity Helpers ----------

async function fetchCappedText(url: string, headers: Record<string, string> = {}, maxBytes = MAX_FEED_BYTES): Promise<string | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, ...headers },
      signal: ac.signal,
    });
    if (!res.ok) {
      clearTimeout(timer);
      return null;
    }
    if (!res.body) {
      const txt = await res.text();
      clearTimeout(timer);
      return txt.slice(0, maxBytes);
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < maxBytes) {
        const { value, done } = await reader.read();
        if (done || !value) break;
        const need = maxBytes - total;
        if (value.byteLength > need) {
          chunks.push(value.subarray(0, need));
          total += need;
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
    } finally {
      reader.cancel().catch(() => {});
      clearTimeout(timer);
    }
    const merged = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(merged);
  } catch {
    clearTimeout(timer);
    return null;
  }
}

async function fetchJsonSafe<T>(url: string, headers: Record<string, string> = {}): Promise<T | null> {
  const txt = await fetchCappedText(url, { Accept: 'application/json', ...headers }, 512_000);
  if (!txt) return null;
  try {
    return JSON.parse(txt) as T;
  } catch {
    return null;
  }
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&rsquo;|&lsquo;/g, "'")
    .replace(/&rdquo;|&ldquo;/g, '"');
}

function stripTagsAndClean(raw: string, maxLen = 500): string {
  const decoded = decodeHtmlEntities(raw);
  return decoded
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function canonicalUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|ref|source|fbclid|gclid)/i.test(k)) u.searchParams.delete(k);
    }
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    const p = u.pathname.replace(/\/+$/, '') || '/';
    const qs = u.searchParams.toString();
    return `${host}${p}${qs ? `?${qs}` : ''}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

function extractHost(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, '');
  } catch {
    return 'web';
  }
}

function formatCompactCount(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(n));
}

// ---------- Crawled Candidate Schema & Source Parsers ----------

interface CrawledCandidate {
  cid: string;
  sourceBucket: string; // hn, lobsters, huggingface, arxiv, github, cloudflare, simonwillison, lwn, rust, postgres, go
  sourceName: string;
  title: string;
  excerpt: string;
  sourceUrl: string;
  discussionUrl?: string;
  imageUrl?: string;
  metricsLabel?: string;
  signalScore: number;
  tags: string[];
  suggestedSection: BugleSectionId;
}

function inferNativeImageUrl(sourceUrl: string): string | undefined {
  try {
    const u = new URL(sourceUrl);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'github.com') {
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && !['topics', 'explore', 'trending', 'search', 'orgs'].includes(parts[0]!.toLowerCase())) {
        return `https://opengraph.githubassets.com/1/${encodeURIComponent(parts[0]!)}/${encodeURIComponent(parts[1]!.replace(/\.git$/i, ''))}`;
      }
    }
    if (host === 'arxiv.org') {
      const m = u.pathname.match(/\/(?:abs|pdf)\/([0-9]{4}\.[0-9]{4,5})/i);
      if (m?.[1]) return `https://cdn-thumbnails.huggingface.co/social-thumbnails/papers/${m[1]}.png`;
    }
  } catch {}
  return undefined;
}

function resolveHttpsImage(raw: string | undefined | null, baseUrl: string): string | undefined {
  if (!raw) return undefined;
  const s = decodeHtmlEntities(raw).trim();
  if (!s || /^(?:data|javascript|blob):/i.test(s)) return undefined;
  try {
    const abs = new URL(s, baseUrl);
    if (abs.protocol === 'http:') abs.protocol = 'https:';
    if (abs.protocol !== 'https:') return undefined;
    if (/\b(favicon|1x1|pixel|spacer|blank\.gif|gravatar\.com\/avatar)\b/i.test(abs.toString())) return undefined;
    return abs.toString();
  } catch {
    return undefined;
  }
}

function extractFeedImageUrl(block: string, baseUrl: string): string | undefined {
  const mediaM =
    block.match(/<media:(?:content|thumbnail)\b[^>]*url=["']([^"']+)["'][^>]*\/?>/i) ||
    block.match(/<enclosure\b[^>]*type=["']image\/[^"']+["'][^>]*url=["']([^"']+)["'][^>]*\/?>/i) ||
    block.match(/<enclosure\b[^>]*url=["']([^"']+)["'][^>]*type=["']image\/[^"']+["'][^>]*\/?>/i);
  if (mediaM?.[1]) {
    const resolved = resolveHttpsImage(mediaM[1], baseUrl);
    if (resolved) return resolved;
  }
  const decoded = decodeHtmlEntities(block);
  const imgM = decoded.match(/<img\b[^>]*src=["'](https?:\/\/[^"']+)["']/i);
  if (imgM?.[1]) return resolveHttpsImage(imgM[1], baseUrl);
  return undefined;
}

function inferSection(text: string, bucket: string, tags: string[]): BugleSectionId {
  const hay = `${text} ${tags.join(' ')}`.toLowerCase();
  if (bucket === 'huggingface' || bucket === 'arxiv') {
    if (/\b(distributed|consensus|raft|database|sql|storage|kernel|linux|os|ebpf|tcp|quic|network|cache|lock)\b/.test(hay)) {
      return 'systems';
    }
    if (/\b(compiler|type system|wasm|rust|cryptograph|zero-knowledge|security|exploit|cve|sandbox)\b/.test(hay)) {
      return 'languages';
    }
    return 'ai';
  }
  if (bucket === 'github') return 'opensource';
  if (bucket === 'cloudflare' || bucket === 'postgres' || bucket === 'lwn') return 'systems';
  if (bucket === 'rust' || bucket === 'go') return 'languages';

  if (/\b(llm|transformer|diffusion|neural|inference|cuda|triton|vllm|pytorch|benchmark|reasoning|agent|model|embedding|kv cache|rlhf|fine-tun|ai|gpt|claude|gemini|deepseek|qwen)\b/.test(hay)) {
    return 'ai';
  }
  if (/\b(rust|zig|golang|\bgo\b|c\+\+|llvm|compiler|wasm|webassembly|typescript|python|security|cve|vulnerability|tls|crypto|zero-day|memory safety|borrow|sandbox|auth)\b/.test(hay)) {
    return 'languages';
  }
  if (/\b(kernel|linux|postgres|sqlite|duckdb|database|storage|raft|consensus|distributed|ebpf|kubernetes|docker|cloud|tcp|http|quic|network|latency|cache|ssd|nvme|memory|allocator|cpu|simd|perf)\b/.test(hay)) {
    return 'systems';
  }
  if (/\b(open[- ]source|github|release|v\d+\.\d+|library|cli|tool|framework|repo|license)\b/.test(hay)) {
    return 'opensource';
  }
  return bucket === 'hn' || bucket === 'lobsters' ? 'community' : 'systems';
}

function parseFeedEntries(xml: string, bucket: string, sourceName: string, limit = 5): CrawledCandidate[] {
  const out: CrawledCandidate[] = [];
  const itemMatches = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  const entryMatches = itemMatches.length > 0 ? itemMatches : [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)];
  const isAtom = itemMatches.length === 0;

  for (const m of entryMatches.slice(0, limit)) {
    const block = m[1] || '';
    const titleM = block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    const title = stripTagsAndClean(titleM?.[1] || '', 180);
    if (!title) continue;

    let link = '';
    if (isAtom) {
      const altLink =
        block.match(/<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i) ||
        block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["']alternate["'][^>]*\/?>/i) ||
        block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
      link = decodeHtmlEntities(altLink?.[1] || '').trim();
    } else {
      const rssLink = block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
      link = decodeHtmlEntities(rssLink?.[1] || '').trim();
    }
    if (!/^https?:\/\//i.test(link)) continue;

    const descM =
      block.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i) ||
      block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i) ||
      block.match(/<content\b[^>]*>([\s\S]*?)<\/content>/i);
    const excerpt = stripTagsAndClean(descM?.[1] || '', 380);

    const catMatches = [...block.matchAll(/<category\b[^>]*(?:term=["']([^"']+)["'][^>]*\/?>|>([\s\S]*?)<\/category>)/gi)];
    const tags = catMatches
      .map((cm) => stripTagsAndClean(cm[1] || cm[2] || '', 28))
      .filter((t) => t.length >= 2)
      .slice(0, 3);

    const suggestedSection = inferSection(`${title} ${excerpt}`, bucket, tags);
    const imageUrl = extractFeedImageUrl(block, link) ?? inferNativeImageUrl(link);
    out.push({
      cid: '',
      sourceBucket: bucket,
      sourceName,
      title,
      excerpt,
      sourceUrl: link,
      ...(imageUrl ? { imageUrl } : {}),
      metricsLabel: sourceName,
      signalScore: 140 - out.length * 12,
      tags: tags.length ? tags : [bucket],
      suggestedSection,
    });
  }
  return out;
}

async function crawlAllAuthenticSources(editionDate: string): Promise<{
  candidates: CrawledCandidate[];
  totalCrawled: number;
  sourceCounts: Record<string, number>;
}> {
  const sevenDaysAgo = getDateDaysAgo(editionDate, 7);

  // Strictly <= 11 external HTTP subrequests in parallel (zero Reddit, 7s timeout each, RSS/Atom <= 64 KiB)
  const [
    hnData,
    lobstersData,
    hfData,
    arxivXml,
    ghData,
    cfXml,
    simonXml,
    lwnXml,
    rustXml,
    pgXml,
    goXml,
  ] = await Promise.all([
    fetchJsonSafe<{
      hits?: {
        objectID?: string;
        title?: string;
        url?: string;
        points?: number;
        num_comments?: number;
        story_text?: string;
      }[];
    }>('https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=25'),
    fetchJsonSafe<
      {
        short_id?: string;
        title?: string;
        url?: string;
        comments_url?: string;
        score?: number;
        comment_count?: number;
        description_plain?: string;
        tags?: string[];
      }[]
    >('https://lobste.rs/hottest.json'),
    fetchJsonSafe<
      {
        title?: string;
        summary?: string;
        paper?: { id?: string; title?: string; summary?: string; upvotes?: number };
      }[]
    >('https://huggingface.co/api/daily_papers'),
    fetchCappedText(
      'https://export.arxiv.org/api/query?search_query=cat:cs.DC+OR+cat:cs.DB+OR+cat:cs.OS+OR+cat:cs.LG+OR+cat:cs.PL+OR+cat:cs.CR&sortBy=submittedDate&sortOrder=descending&max_results=20',
      { Accept: 'application/atom+xml,text/xml' },
      MAX_FEED_BYTES,
    ),
    fetchJsonSafe<{
      items?: {
        full_name?: string;
        html_url?: string;
        description?: string;
        stargazers_count?: number;
        language?: string;
        topics?: string[];
      }[];
    }>(
      `https://api.github.com/search/repositories?q=created:>${sevenDaysAgo}+stars:>40&sort=stars&order=desc&per_page=15`,
      { Accept: 'application/vnd.github+json' },
    ),
    fetchCappedText('https://blog.cloudflare.com/rss/'),
    fetchCappedText('https://simonwillison.net/atom/everything/'),
    fetchCappedText('https://lwn.net/headlines/rss'),
    fetchCappedText('https://blog.rust-lang.org/feed.xml'),
    fetchCappedText('https://www.postgresql.org/news.rss'),
    fetchCappedText('https://go.dev/blog/feed.atom'),
  ]);

  const raw: CrawledCandidate[] = [];
  const sourceCounts: Record<string, number> = {};
  const recordCount = (k: string, n: number) => {
    if (n > 0) sourceCounts[k] = n;
  };

  // 1. Hacker News
  const hnHits = (hnData?.hits ?? []).filter((h) => h.title && !(h.url || '').includes('reddit.com'));
  recordCount('Hacker News', hnHits.length);
  for (const h of hnHits) {
    const pts = h.points ?? 0;
    const cmts = h.num_comments ?? 0;
    const discUrl = h.objectID ? `https://news.ycombinator.com/item?id=${h.objectID}` : undefined;
    const url = h.url && /^https?:\/\//i.test(h.url) ? h.url : discUrl || '';
    if (!url) continue;
    const title = h.title!.trim();
    const excerpt = stripTagsAndClean(h.story_text || '', 320);
    raw.push({
      cid: '',
      sourceBucket: 'hn',
      sourceName: h.url ? `HN · ${extractHost(h.url)}` : 'Hacker News',
      title,
      excerpt,
      sourceUrl: url,
      ...(discUrl && discUrl !== url ? { discussionUrl: discUrl } : {}),
      metricsLabel: `${formatCompactCount(pts)} pts · ${formatCompactCount(cmts)} comments`,
      signalScore: pts + cmts * 1.4,
      tags: ['HN'],
      suggestedSection: inferSection(`${title} ${excerpt}`, 'hn', []),
    });
  }

  // 2. Lobste.rs
  const lobItems = Array.isArray(lobstersData) ? lobstersData.slice(0, 20) : [];
  recordCount('Lobsters', lobItems.length);
  for (const l of lobItems) {
    if (!l.title) continue;
    const url = l.url && /^https?:\/\//i.test(l.url) ? l.url : l.comments_url || '';
    if (!url || url.includes('reddit.com')) continue;
    const tags = (l.tags ?? []).slice(0, 3);
    const score = l.score ?? 0;
    const cmts = l.comment_count ?? 0;
    raw.push({
      cid: '',
      sourceBucket: 'lobsters',
      sourceName: l.url ? `Lobsters · ${extractHost(l.url)}` : 'Lobsters',
      title: l.title.trim(),
      excerpt: stripTagsAndClean(l.description_plain || '', 320),
      sourceUrl: url,
      ...(l.comments_url && l.comments_url !== url ? { discussionUrl: l.comments_url } : {}),
      metricsLabel: `${score} pts · ${cmts} comments`,
      signalScore: 95 + score * 3.5 + cmts * 2.2,
      tags: tags.length ? tags : ['lobsters'],
      suggestedSection: inferSection(`${l.title} ${l.description_plain || ''}`, 'lobsters', tags),
    });
  }

  // 3. HuggingFace Daily Papers
  const hfItems = Array.isArray(hfData) ? hfData.slice(0, 14) : [];
  recordCount('HF Daily Papers', hfItems.length);
  for (const item of hfItems) {
    const p = item.paper;
    const pid = p?.id?.trim();
    const title = (p?.title || item.title || '').replace(/\s+/g, ' ').trim();
    if (!pid || !title) continue;
    const upvotes = p?.upvotes ?? 0;
    const excerpt = (p?.summary || item.summary || '').replace(/\s+/g, ' ').trim().slice(0, 380);
    raw.push({
      cid: '',
      sourceBucket: 'huggingface',
      sourceName: 'HF Daily Papers',
      title,
      excerpt,
      sourceUrl: `https://arxiv.org/abs/${pid}`,
      discussionUrl: `https://huggingface.co/papers/${pid}`,
      metricsLabel: `▲ ${upvotes} upvotes · arXiv`,
      signalScore: 110 + upvotes * 3,
      tags: ['AI Paper', 'arXiv'],
      suggestedSection: inferSection(`${title} ${excerpt}`, 'huggingface', ['ai']),
    });
  }

  // 4. arXiv CS Recent
  if (arxivXml) {
    const entries = [...arxivXml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)];
    recordCount('arXiv CS', entries.length);
    for (const m of entries.slice(0, 12)) {
      const block = m[1] || '';
      const idM = block.match(/<id>\s*(https?:\/\/[^<\s]+)\s*<\/id>/i);
      const titleM = block.match(/<title>([\s\S]*?)<\/title>/i);
      const sumM = block.match(/<summary>([\s\S]*?)<\/summary>/i);
      const cats = [...block.matchAll(/<category[^>]*term=["']([^"']+)["']/gi)].map((c) => c[1]!).slice(0, 3);
      const url = idM?.[1]?.trim() || '';
      const title = stripTagsAndClean(titleM?.[1] || '', 180);
      const excerpt = stripTagsAndClean(sumM?.[1] || '', 380);
      if (!url || !title) continue;
      raw.push({
        cid: '',
        sourceBucket: 'arxiv',
        sourceName: `arXiv · ${cats[0] || 'CS'}`,
        title,
        excerpt,
        sourceUrl: url,
        metricsLabel: cats.slice(0, 2).join(' · ') || 'arXiv CS',
        signalScore: 105,
        tags: cats.length ? cats : ['arXiv'],
        suggestedSection: inferSection(`${title} ${excerpt}`, 'arxiv', cats),
      });
    }
  }

  // 5. GitHub Trending New Repos
  const ghItems = ghData?.items ?? [];
  recordCount('GitHub Radar', ghItems.length);
  for (const repo of ghItems.slice(0, 12)) {
    if (!repo.full_name || !repo.html_url) continue;
    const stars = repo.stargazers_count ?? 0;
    const lang = repo.language || 'Code';
    const desc = (repo.description || '').trim().slice(0, 320);
    raw.push({
      cid: '',
      sourceBucket: 'github',
      sourceName: 'GitHub',
      title: `${repo.full_name}${desc ? `: ${desc.slice(0, 90)}` : ''}`,
      excerpt: desc || `Trending open-source ${lang} repository on GitHub.`,
      sourceUrl: repo.html_url,
      metricsLabel: `★ ${formatCompactCount(stars)} · ${lang}`,
      signalScore: 90 + Math.min(400, stars * 0.4),
      tags: [lang, ...(repo.topics ?? []).slice(0, 2)].filter(Boolean),
      suggestedSection: 'opensource',
    });
  }

  // 6. Authoritative Engineering Blogs (6 RSS/Atom feeds)
  const feedDefs: [string, string, string | null, number][] = [
    ['cloudflare', 'Cloudflare Blog', cfXml, 4],
    ['simonwillison', 'Simon Willison', simonXml, 4],
    ['lwn', 'LWN.net', lwnXml, 4],
    ['rust', 'Rust Blog', rustXml, 3],
    ['postgres', 'PostgreSQL News', pgXml, 3],
    ['go', 'Go Blog', goXml, 3],
  ];
  for (const [bucket, label, xml, lim] of feedDefs) {
    if (!xml) continue;
    const items = parseFeedEntries(xml, bucket, label, lim);
    recordCount(label, items.length);
    raw.push(...items);
  }

  // Deduplicate by canonical URL (merging metrics, native images & discussion links)
  const byCanon = new Map<string, CrawledCandidate>();
  for (const c of raw) {
    if (!c.imageUrl) c.imageUrl = inferNativeImageUrl(c.sourceUrl);
    const key = canonicalUrl(c.sourceUrl);
    const existing = byCanon.get(key);
    if (!existing) {
      byCanon.set(key, c);
    } else {
      existing.signalScore = Math.max(existing.signalScore, c.signalScore) + 35;
      if (!existing.discussionUrl && c.discussionUrl) existing.discussionUrl = c.discussionUrl;
      if (!existing.imageUrl && c.imageUrl) existing.imageUrl = c.imageUrl;
      if (c.excerpt.length > existing.excerpt.length) existing.excerpt = c.excerpt;
      if (c.metricsLabel && (!existing.metricsLabel || c.metricsLabel.includes('pts'))) {
        existing.metricsLabel = c.metricsLabel;
      }
      existing.tags = [...new Set([...existing.tags, ...c.tags])].slice(0, 4);
    }
  }

  const deduped = [...byCanon.values()].sort((a, b) => b.signalScore - a.signalScore);

  // Select a diverse, balanced pool of up to 30 top candidates across all 5 sections so no section ever starves
  const bySec: Record<BugleSectionId, CrawledCandidate[]> = {
    systems: [],
    ai: [],
    languages: [],
    opensource: [],
    community: [],
  };
  for (const c of deduped) {
    bySec[c.suggestedSection].push(c);
  }

  const selected: CrawledCandidate[] = [];
  const used = new Set<string>();
  const pick = (c: CrawledCandidate) => {
    const key = canonicalUrl(c.sourceUrl);
    if (used.has(key)) return;
    used.add(key);
    selected.push(c);
  };

  // Take top 6 from each section first
  for (const sec of SECTION_ORDER) {
    for (const c of bySec[sec].slice(0, 6)) pick(c);
  }
  // Fill remaining up to 32 by highest overall signal
  for (const c of deduped) {
    if (selected.length >= 32) break;
    pick(c);
  }

  selected.forEach((c, i) => {
    c.cid = `C${i + 1}`;
  });

  return {
    candidates: selected,
    totalCrawled: raw.length,
    sourceCounts,
  };
}

// ---------- Parallel Real Photo (`og:image` / `twitter:image`) Enrichment ----------

async function scrapeOgImage(sourceUrl: string): Promise<string | undefined> {
  const native = inferNativeImageUrl(sourceUrl);
  if (native) return native;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 4_000);
  try {
    const res = await fetch(sourceUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'follow',
      signal: ac.signal,
    });
    if (!res.ok || !res.body) {
      clearTimeout(timer);
      return undefined;
    }
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('html') && !ct.includes('xml')) {
      res.body.cancel().catch(() => {});
      clearTimeout(timer);
      return undefined;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    const MAX_HEAD = 65_536;
    try {
      while (total < MAX_HEAD) {
        const { value, done } = await reader.read();
        if (done || !value) break;
        const need = MAX_HEAD - total;
        chunks.push(value.byteLength > need ? value.subarray(0, need) : value);
        total += Math.min(value.byteLength, need);
      }
    } finally {
      reader.cancel().catch(() => {});
      clearTimeout(timer);
    }
    const merged = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.byteLength;
    }
    const headHtml = new TextDecoder('utf-8', { fatal: false }).decode(merged);
    const finalUrl = res.url || sourceUrl;
    const metaKeys = ['og:image', 'og:image:secure_url', 'twitter:image', 'twitter:image:src'];
    for (const key of metaKeys) {
      const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m =
        headHtml.match(new RegExp(`<meta\\b[^>]*(?:property|name)=["']${esc}["'][^>]*content=["']([^"']+)["'][^>]*>`, 'i')) ||
        headHtml.match(new RegExp(`<meta\\b[^>]*content=["']([^"']+)["'][^>]*(?:property|name)=["']${esc}["'][^>]*>`, 'i'));
      if (m?.[1]) {
        const resolved = resolveHttpsImage(m[1], finalUrl);
        if (resolved) return resolved;
      }
    }
    // Secondary fallback for indie engineering blogs lacking og:image: pick first real content photo (png/jpg/webp)
    const imgMatches = headHtml.matchAll(/<img\b[^>]*src=["']([^"']+)["'][^>]*>/gi);
    for (const im of imgMatches) {
      const candidate = im[1] || '';
      if (/\.(?:svg|ico)(?:[?#]|$)/i.test(candidate)) continue;
      if (/\b(logo|icon|avatar|badge|button|banner-ad|emoji|gravatar)\b/i.test(candidate)) continue;
      const resolved = resolveHttpsImage(candidate, finalUrl);
      if (resolved) return resolved;
    }
    return undefined;
  } catch {
    clearTimeout(timer);
    return undefined;
  }
}

async function enrichCandidateImages(candidates: CrawledCandidate[], maxScrape = 14): Promise<void> {
  const needScrape = candidates.filter((c) => !c.imageUrl && /^https?:\/\//i.test(c.sourceUrl)).slice(0, maxScrape);
  if (needScrape.length === 0) return;
  await Promise.allSettled(
    needScrape.map(async (cand) => {
      const img = await scrapeOgImage(cand.sourceUrl);
      if (img) cand.imageUrl = img;
    }),
  );
}

async function enrichEditionImages(edition: BugleEdition, maxScrape = 10): Promise<void> {
  const ordered: BugleArticle[] = [
    edition.lead,
    ...edition.frontDispatches,
    ...edition.sections.flatMap((s) => s.items),
  ];
  const needScrape = ordered.filter((a) => !a.imageUrl && /^https?:\/\//i.test(a.sourceUrl)).slice(0, maxScrape);
  if (needScrape.length === 0) return;

  await Promise.allSettled(
    needScrape.map(async (article) => {
      const img = await scrapeOgImage(article.sourceUrl);
      if (img) article.imageUrl = img;
    }),
  );
}

function ensureLeadHasPhoto(edition: BugleEdition): void {
  if (edition.lead.imageUrl) return;
  const dispatchIdx = edition.frontDispatches.findIndex((d) => Boolean(d.imageUrl));
  if (dispatchIdx !== -1) {
    const promoted = edition.frontDispatches[dispatchIdx]!;
    const prevLeadAsDispatch: BugleArticle = {
      id: edition.lead.id,
      category: edition.lead.category === 'lead' ? 'systems' : edition.lead.category,
      headlineEn: edition.lead.headlineEn,
      headlineVi: edition.lead.headlineVi,
      summaryEn: edition.lead.summaryEn || edition.lead.bodyEn?.[0] || '',
      summaryVi: edition.lead.summaryVi || edition.lead.bodyVi?.[0] || '',
      ...(edition.lead.imageUrl ? { imageUrl: edition.lead.imageUrl } : {}),
      sourceName: edition.lead.sourceName,
      sourceUrl: edition.lead.sourceUrl,
      ...(edition.lead.discussionUrl ? { discussionUrl: edition.lead.discussionUrl } : {}),
      ...(edition.lead.metricsLabel ? { metricsLabel: edition.lead.metricsLabel } : {}),
      tags: [],
    };
    edition.frontDispatches[dispatchIdx] = prevLeadAsDispatch;
    edition.lead = {
      ...promoted,
      category: 'lead',
      subheadEn: `Via ${promoted.sourceName}${promoted.metricsLabel ? ` · ${promoted.metricsLabel}` : ''}`,
      subheadVi: `Từ ${promoted.sourceName}${promoted.metricsLabel ? ` · ${promoted.metricsLabel}` : ''}`,
      bodyEn: [
        promoted.summaryEn,
        `Open the full dispatch in the split-pane preview to inspect original benchmarks, implementation notes, and community engineering discussion.`,
      ].filter(Boolean),
      bodyVi: [
        promoted.summaryVi,
        `Nhấp vào tiêu đề hoặc ảnh để mở khung đọc song song xem toàn văn bài gốc, số liệu thực nghiệm và thảo luận kỹ thuật.`,
      ].filter(Boolean),
    };
  }
}

// ---------- Chief Editor LLM Synthesis (GeminiRelay -> Deterministic Bilingual Fallback) ----------

function extractInteractionText(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const obj = data as Record<string, unknown>;
  if (typeof obj.output_text === 'string' && obj.output_text.trim()) return obj.output_text.trim();
  const list = (obj.outputs ?? obj.steps) as unknown;
  if (!Array.isArray(list)) return '';
  const parts: string[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const st = item as Record<string, unknown>;
    if ((st.type === 'text' || st.type === 'model_output') && typeof st.text === 'string') {
      parts.push(st.text);
    } else if (Array.isArray(st.content)) {
      for (const c of st.content as Record<string, unknown>[]) {
        if (c?.type === 'text' && typeof c.text === 'string') parts.push(c.text);
      }
    }
  }
  return parts.join('').trim();
}

function extractJsonFromModelText(text: string): Record<string, unknown> | null {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? (obj as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function callBugleEditorLlm(
  env: Env,
  candidates: CrawledCandidate[],
  editionDate: string,
): Promise<Record<string, unknown> | null> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey || candidates.length === 0) return null;

  const dossier = candidates
    .map((c) =>
      [
        `[${c.cid}] (${c.suggestedSection} | ${c.sourceName}${c.metricsLabel ? ` | ${c.metricsLabel}` : ''}${c.imageUrl ? ' | HAS_PHOTO' : ''})`,
        `Title: ${c.title}`,
        c.excerpt ? `Excerpt: ${c.excerpt.slice(0, 260)}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');

  const systemInstruction = [
    'You are the Chief Editor of "The Daily Bugle", a spirited, high-craft world engineering newspaper (inspired by classic print broadsheets and the World Economy News Paper).',
    'From the REAL crawled candidate items below, write today\'s bilingual (English + natural, vivid Vietnamese) newspaper edition.',
    'STRICT EDITORIAL RULES:',
    '- Every story MUST reference an exact candidate `cid` from the dossier (never invent stories, facts, metrics, or URLs; never duplicate a `cid`).',
    '- For `lead`, ALWAYS select a high-signal candidate marked `HAS_PHOTO` (whenever any candidate has `HAS_PHOTO`) so the front-page hero frame showcases a real photograph.',
    '- Write punchy, vivid newspaper headlines and crisp, substantive journalistic copy (2-3 rich sentences per story; 2-3 vivid paragraphs on the Lead Story).',
    '- ZERO AI-slop filler: NO "Why it matters", NO "Key takeaways", NO generic desk overview blurbs, NO emoji.',
    '- Vietnamese prose must read like a top Vietnamese tech/science journalist (keeping standard CS/engineering terms like kernel, Raft, LLM, WebAssembly, Rust, Postgres, GPU intact).',
    'Return ONLY a single valid JSON object matching this exact schema (no markdown fences):',
    JSON.stringify({
      lead: {
        cid: 'C1',
        headlineEn: 'Punchy broadsheet lead headline',
        headlineVi: 'Tiêu đề báo chính sắc bén bằng tiếng Việt',
        subheadEn: '1-sentence vivid newspaper deck',
        subheadVi: 'Câu dẫn báo chí súc tích tiếng Việt',
        summaryEn: '2-3 crisp journalistic sentences',
        summaryVi: '2-3 câu báo chí tiếng Việt tự nhiên',
        bodyEn: ['Paragraph 1 (3-4 sentences reporting what happened and the technical core)', 'Paragraph 2 (3-4 sentences reporting concrete details, impact, and reactions)'],
        bodyVi: ['Đoạn 1 (3-4 câu tường thuật sự kiện và lõi kỹ thuật bằng tiếng Việt)', 'Đoạn 2 (3-4 câu chi tiết thực tế và phản ứng cộng đồng kỹ sư)'],
      },
      frontDispatches: [
        {
          cid: 'C2',
          category: 'systems',
          headlineEn: '...',
          headlineVi: '...',
          summaryEn: '2-3 crisp journalistic sentences',
          summaryVi: '2-3 câu báo chí tiếng Việt',
        },
      ],
      sections: [
        {
          id: 'systems',
          items: [
            {
              cid: 'C4',
              headlineEn: '...',
              headlineVi: '...',
              summaryEn: '2-3 crisp journalistic sentences',
              summaryVi: '2-3 câu báo chí tiếng Việt',
            },
          ],
        },
      ],
    }),
    'Select: 1 lead story, 2 frontDispatches, and all 5 sections ("systems", "ai", "languages", "opensource", "community") with 3 items each (18 distinct stories total).',
  ].join('\n');

  const userPrompt = `Edition Date: ${editionDate} (Asia/Ho_Chi_Minh)\n\n--- CRAWLED DOSSIER (${candidates.length} candidates) ---\n${dossier}`;

  for (const model of ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']) {
    const body = {
      model,
      store: false,
      system_instruction: systemInstruction,
      input: userPrompt,
      generation_config: { thinking_level: 'low' },
    };
    const timeoutMs = 38_000;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs + 2_000);
    try {
      let res: Response;
      if (env.GEMINI_RELAY) {
        const id = env.GEMINI_RELAY.idFromName('gemini-wnam-v1');
        const stub = env.GEMINI_RELAY.get(id, { locationHint: 'wnam' });
        res = await stub.fetch('https://gemini-relay.internal/interactions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apiKey, body, stream: false, timeoutMs }),
          signal: ac.signal,
        });
      } else {
        res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
          method: 'POST',
          headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: ac.signal,
        });
      }
      clearTimeout(timer);
      if (!res.ok) continue;
      const parsed = (await res.json().catch(() => null)) as unknown;
      const text = extractInteractionText(parsed);
      const jsonObj = extractJsonFromModelText(text);
      if (jsonObj && jsonObj.lead && Array.isArray(jsonObj.sections)) {
        return jsonObj;
      }
    } catch {
      clearTimeout(timer);
    }
  }
  return null;
}

function candidateToDeterministicArticle(c: CrawledCandidate, category: BugleCategory, idx: number): BugleArticle {
  const cleanExcerpt = c.excerpt ? c.excerpt.slice(0, 280) : '';
  const summaryEn = cleanExcerpt
    ? `${cleanExcerpt}${cleanExcerpt.endsWith('.') ? '' : '.'}`
    : `Reported via ${c.sourceName}${c.metricsLabel ? ` (${c.metricsLabel})` : ''}, drawing strong attention across engineering circles.`;
  const summaryVi = cleanExcerpt
    ? `${cleanExcerpt.slice(0, 220)}${cleanExcerpt.length > 220 ? '…' : ''}`
    : `Ghi nhận từ ${c.sourceName}${c.metricsLabel ? ` (${c.metricsLabel})` : ''}, đang thu hút thảo luận sôi nổi trong giới kỹ sư.`;

  return {
    id: `bugle-${category}-${idx + 1}`,
    category,
    headlineEn: c.title,
    headlineVi: c.title,
    summaryEn,
    summaryVi,
    ...(c.imageUrl ? { imageUrl: c.imageUrl } : {}),
    sourceName: c.sourceName,
    sourceUrl: c.sourceUrl,
    ...(c.discussionUrl ? { discussionUrl: c.discussionUrl } : {}),
    ...(c.metricsLabel ? { metricsLabel: c.metricsLabel } : {}),
    tags: [],
  };
}

function buildDeterministicEdition(
  candidates: CrawledCandidate[],
  editionDate: string,
  totalCrawled: number,
  sourceCounts: Record<string, number>,
): BugleEdition {
  const fallbackCandidate: CrawledCandidate = {
    cid: 'C0',
    sourceBucket: 'systems',
    sourceName: 'The Daily Bugle',
    title: 'Special Edition Awaiting Next Wire Dispatch',
    excerpt: 'Press Refresh at the bottom of the paper to pull the latest dispatches from Hacker News, Lobsters, arXiv, HuggingFace, GitHub, and core engineering blogs.',
    sourceUrl: 'https://news.ycombinator.com/',
    metricsLabel: 'Press Wire',
    signalScore: 1,
    tags: [],
    suggestedSection: 'systems',
  };

  const pool = candidates.length > 0 ? [...candidates] : [fallbackCandidate];
  const used = new Set<string>();
  const take = (predicate?: (c: CrawledCandidate) => boolean): CrawledCandidate | null => {
    const idx = pool.findIndex((c) => !used.has(c.cid) && (!predicate || predicate(c)));
    if (idx === -1) return null;
    const item = pool[idx]!;
    used.add(item.cid);
    return item;
  };

  // Prefer a high-signal candidate with an excerpt & native photo for Lead Story
  const leadCand = take((c) => c.excerpt.length >= 60 && Boolean(c.imageUrl)) ?? take((c) => c.excerpt.length >= 60) ?? take() ?? fallbackCandidate;
  const leadBase = candidateToDeterministicArticle(leadCand, 'lead', 0);

  const lead: BugleLeadStory = {
    ...leadBase,
    subheadEn: `Via ${leadCand.sourceName}${leadCand.metricsLabel ? ` · ${leadCand.metricsLabel}` : ''}`,
    subheadVi: `Từ ${leadCand.sourceName}${leadCand.metricsLabel ? ` · ${leadCand.metricsLabel}` : ''}`,
    bodyEn: [
      leadCand.excerpt
        ? `${leadCand.excerpt}${leadCand.excerpt.endsWith('.') ? '' : '.'}`
        : `"${leadCand.title}" broke onto the front page of ${leadCand.sourceName}, sparking rapid technical discussion across engineers.`,
      `Open the full article in the side reader to examine original benchmarks, code walkthroughs, and community debate.`,
    ],
    bodyVi: [
      leadCand.excerpt
        ? `${leadCand.excerpt.slice(0, 280)}${leadCand.excerpt.length > 280 ? '…' : ''}`
        : `"${leadCand.title}" nhanh chóng chiếm vị trí nổi bật trên ${leadCand.sourceName} với nhiều phân tích kỹ thuật chuyên sâu.`,
      `Nhấp vào bài viết để mở trực tiếp khung đọc song song kèm toàn văn bài gốc và luồng thảo luận.`,
    ],
  };

  const frontDispatches: BugleArticle[] = [];
  for (let i = 0; i < 2; i++) {
    const c = take((x) => x.sourceBucket !== leadCand.sourceBucket) ?? take();
    if (c) frontDispatches.push(candidateToDeterministicArticle(c, c.suggestedSection, i));
  }

  const sections = SECTION_ORDER.map((secId) => {
    const items: BugleArticle[] = [];
    for (let i = 0; i < 3; i++) {
      const c = take((x) => x.suggestedSection === secId) ?? take();
      if (c) items.push(candidateToDeterministicArticle(c, secId, i));
    }
    return { id: secId, items };
  });

  return {
    editionDate,
    volumeLabel: computeVolumeLabel(editionDate),
    generatedAt: new Date().toISOString(),
    totalCrawled,
    sourceCounts,
    lead,
    frontDispatches,
    sections,
  };
}

function hydrateLlmEdition(
  raw: Record<string, unknown>,
  candidates: CrawledCandidate[],
  editionDate: string,
  totalCrawled: number,
  sourceCounts: Record<string, number>,
): BugleEdition {
  const fallback = buildDeterministicEdition(candidates, editionDate, totalCrawled, sourceCounts);
  const byCid = new Map(candidates.map((c) => [c.cid.toUpperCase(), c]));
  const usedCids = new Set<string>();

  const toStr = (v: unknown, fb: string) => (typeof v === 'string' && v.trim() ? v.trim() : fb);
  const toStrList = (v: unknown, fb: string[], max = 4) => {
    if (!Array.isArray(v)) return fb;
    const cleaned = v.map((x) => String(x || '').trim()).filter(Boolean).slice(0, max);
    return cleaned.length > 0 ? cleaned : fb;
  };

  const mapArticle = (item: unknown, cat: BugleCategory, idPrefix: string): BugleArticle | null => {
    if (!item || typeof item !== 'object') return null;
    const obj = item as Record<string, unknown>;
    const cid = typeof obj.cid === 'string' ? obj.cid.trim().toUpperCase() : '';
    const cand = byCid.get(cid);
    if (!cand || usedCids.has(cand.cid)) return null;
    usedCids.add(cand.cid);
    const det = candidateToDeterministicArticle(cand, cat, 0);
    return {
      id: `${idPrefix}-${cand.cid.toLowerCase()}`,
      category: cat,
      headlineEn: toStr(obj.headlineEn, det.headlineEn),
      headlineVi: toStr(obj.headlineVi, det.headlineVi),
      summaryEn: toStr(obj.summaryEn, det.summaryEn),
      summaryVi: toStr(obj.summaryVi, det.summaryVi),
      ...(cand.imageUrl ? { imageUrl: cand.imageUrl } : {}),
      sourceName: cand.sourceName,
      sourceUrl: cand.sourceUrl,
      ...(cand.discussionUrl ? { discussionUrl: cand.discussionUrl } : {}),
      ...(cand.metricsLabel ? { metricsLabel: cand.metricsLabel } : {}),
      tags: [],
    };
  };

  // Lead
  const rawLead = (raw.lead && typeof raw.lead === 'object' ? raw.lead : {}) as Record<string, unknown>;
  const mappedLeadBase = mapArticle(rawLead, 'lead', 'lead');
  const lead: BugleLeadStory = mappedLeadBase
    ? {
        ...mappedLeadBase,
        subheadEn: toStr(rawLead.subheadEn, fallback.lead.subheadEn),
        subheadVi: toStr(rawLead.subheadVi, fallback.lead.subheadVi),
        bodyEn: toStrList(rawLead.bodyEn, fallback.lead.bodyEn, 3),
        bodyVi: toStrList(rawLead.bodyVi, fallback.lead.bodyVi, 3),
      }
    : fallback.lead;

  // Front dispatches (2)
  const frontDispatches: BugleArticle[] = [];
  if (Array.isArray(raw.frontDispatches)) {
    for (const fd of raw.frontDispatches) {
      if (frontDispatches.length >= 2) break;
      const fdObj = (fd && typeof fd === 'object' ? fd : {}) as Record<string, unknown>;
      const cat = SECTION_ORDER.includes(fdObj.category as BugleSectionId)
        ? (fdObj.category as BugleSectionId)
        : 'systems';
      const art = mapArticle(fd, cat, `front-${frontDispatches.length + 1}`);
      if (art) frontDispatches.push(art);
    }
  }
  while (frontDispatches.length < 2) {
    const spare = candidates.find((c) => !usedCids.has(c.cid));
    if (!spare) break;
    usedCids.add(spare.cid);
    frontDispatches.push(candidateToDeterministicArticle(spare, spare.suggestedSection, frontDispatches.length));
  }

  // 5 Sections (3-4 items each)
  const rawSecs = Array.isArray(raw.sections) ? (raw.sections as Record<string, unknown>[]) : [];
  const secById = new Map<string, unknown[]>();
  for (const s of rawSecs) {
    if (s && typeof s.id === 'string' && Array.isArray(s.items)) {
      secById.set(s.id, s.items);
    }
  }

  const sections = SECTION_ORDER.map((secId) => {
    const items: BugleArticle[] = [];
    for (const rawItem of secById.get(secId) ?? []) {
      if (items.length >= 4) break;
      const art = mapArticle(rawItem, secId, secId);
      if (art) items.push(art);
    }
    while (items.length < 3) {
      const spare =
        candidates.find((c) => !usedCids.has(c.cid) && c.suggestedSection === secId) ??
        candidates.find((c) => !usedCids.has(c.cid));
      if (!spare) break;
      usedCids.add(spare.cid);
      items.push(candidateToDeterministicArticle(spare, secId, items.length));
    }
    return { id: secId, items };
  });

  return {
    editionDate,
    volumeLabel: computeVolumeLabel(editionDate),
    generatedAt: new Date().toISOString(),
    totalCrawled,
    sourceCounts,
    lead,
    frontDispatches,
    sections,
  };
}

function countEditionArticles(ed: BugleEdition): number {
  return 1 + ed.frontDispatches.length + ed.sections.reduce((acc, s) => acc + s.items.length, 0);
}

// ---------- Public Orchestration, D1 Storage & HTTP Handlers ----------

export async function crawlAndBuildBugleEdition(
  env: Env,
  opts: { editionDate?: string; skipLlm?: boolean } = {},
): Promise<BugleEdition> {
  const editionDate = opts.editionDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.editionDate)
    ? opts.editionDate
    : getVietnamDateString();

  const { candidates, totalCrawled, sourceCounts } = await crawlAllAuthenticSources(editionDate);
  await enrichCandidateImages(candidates, 14);

  let edition: BugleEdition;
  if (!opts.skipLlm && env.GEMINI_API_KEY?.trim() && candidates.length > 0) {
    const llmRaw = await callBugleEditorLlm(env, candidates, editionDate);
    edition = llmRaw
      ? hydrateLlmEdition(llmRaw, candidates, editionDate, totalCrawled, sourceCounts)
      : buildDeterministicEdition(candidates, editionDate, totalCrawled, sourceCounts);
  } else {
    edition = buildDeterministicEdition(candidates, editionDate, totalCrawled, sourceCounts);
  }

  // Scrape real og:image / twitter:image photos in parallel for any remaining selected stories without a native image!
  await enrichEditionImages(edition, 10);
  ensureLeadHasPhoto(edition);

  const itemCount = countEditionArticles(edition);
  await saveBugleEditionRow(env, {
    editionDate: edition.editionDate,
    status: 'ready',
    editionJson: JSON.stringify(edition),
    itemCount,
    sourcesMeta: JSON.stringify(sourceCounts),
  });

  return edition;
}

export async function runScheduledBugleCrawl(env: Env): Promise<void> {
  try {
    await crawlAndBuildBugleEdition(env);
  } catch (err) {
    console.error('[bugle-cron] failed:', err);
  }
}

function parseEditionRow(row: BugleEditionDbRow | null): BugleEdition | null {
  if (!row?.edition_json) return null;
  try {
    return JSON.parse(row.edition_json) as BugleEdition;
  } catch {
    return null;
  }
}

export async function getBuglePageData(
  env: Env,
  requestedDate?: string | null,
): Promise<{
  edition: BugleEdition | null;
  availableDates: BugleArchiveMeta[];
  activeDate: string;
}> {
  const cleanDate = requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate.trim()) ? requestedDate.trim() : null;
  const rows = await listBugleArchiveRows(env);
  const availableDates: BugleArchiveMeta[] = rows.map((r) => {
    const parsed = parseEditionRow(r);
    return {
      date: r.edition_date,
      itemCount: r.item_count,
      ...(parsed?.lead?.headlineEn ? { leadHeadlineEn: parsed.lead.headlineEn } : {}),
      ...(parsed?.lead?.headlineVi ? { leadHeadlineVi: parsed.lead.headlineVi } : {}),
    };
  });

  let selectedRow: BugleEditionDbRow | null = null;
  if (cleanDate) {
    selectedRow = rows.find((r) => r.edition_date === cleanDate) ?? (await getBugleEditionRow(env, cleanDate));
  }
  if (!selectedRow && rows.length > 0) {
    selectedRow = rows[0]!;
  }

  const edition = parseEditionRow(selectedRow);
  const activeDate = edition?.editionDate ?? cleanDate ?? getVietnamDateString();
  return { edition, availableDates, activeDate };
}

export async function handleBugleGet(request: Request, url: URL, env: Env): Promise<Response> {
  if (request.method !== 'GET') return bugleJson({ error: 'method not allowed' }, 405);
  const dateParam = url.searchParams.get('date');
  const data = await getBuglePageData(env, dateParam);
  return bugleJson(data);
}

export async function handleBugleRefresh(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return bugleJson({ error: 'method not allowed' }, 405);
  const edition = await crawlAndBuildBugleEdition(env);
  const archive = await getBuglePageData(env, edition.editionDate);
  return bugleJson({
    ok: true,
    edition,
    availableDates: archive.availableDates,
    activeDate: edition.editionDate,
  });
}

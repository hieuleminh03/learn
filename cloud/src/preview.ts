// Sprint Lib 2.1: SSRF-Safe External Link & News Reader Preview API (`GET /api/preview?url=...`)
// with R2 write-through caching (`previews/<sha256>.json`), GitHub README rendering,
// YouTube oEmbed card, PDF metadata, and automatic Wayback Machine fallback for dead blog links.
import type { Env } from './env';

export interface LinkPreviewPayload {
  ok: boolean;
  url: string;
  finalUrl: string;
  domain: string;
  kind: 'article' | 'github' | 'pdf' | 'video' | 'fallback';
  title: string;
  byline?: string;
  publishedAt?: string;
  readingMinutes?: number;
  image?: string;
  excerpt?: string;
  contentHtml: string;
  plainText?: string;
  archivedViaWayback?: boolean;
  error?: string;
}

const PREVIEW_MEM_TTL_MS = 90_000;
const PREVIEW_MEM_MAX = 40;
const MAX_HTML_BYTES = 524_288; // 512 KiB
const FETCH_TIMEOUT_MS = 8_000;
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const memCache = new Map<string, { at: number; val: LinkPreviewPayload }>();

function memGet(key: string): LinkPreviewPayload | null {
  const hit = memCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > PREVIEW_MEM_TTL_MS) {
    memCache.delete(key);
    return null;
  }
  memCache.delete(key);
  memCache.set(key, hit);
  return hit.val;
}

function memSet(key: string, val: LinkPreviewPayload): void {
  memCache.set(key, { at: Date.now(), val });
  if (memCache.size > PREVIEW_MEM_MAX) {
    const first = memCache.keys().next().value;
    if (first !== undefined) memCache.delete(first);
  }
}

const previewJson = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

// ---------- Strict SSRF Hostname & URL Guard ----------

function isPrivateOrBlockedHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!h || h.length > 253) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.arpa') ||
    h.endsWith('.home.arpa') ||
    h === 'metadata.google.internal'
  ) {
    return true;
  }
  // Reject any IPv6 literal (bracketed or raw colon address)
  if (h.startsWith('[') || h.includes(':')) return true;
  // Reject pure integer / hex / octal IP representations (e.g., 2130706433, 0x7f000001)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(h)) return true;

  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b, c, d] = ipv4.slice(1).map(Number) as [number, number, number, number];
    if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }

  // Must contain a valid dot-separated public TLD
  if (!h.includes('.')) return true;
  return false;
}

export function validatePublicPreviewUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (isPrivateOrBlockedHost(u.hostname)) return null;
  u.hash = '';
  return u;
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function normalizeUrlForCache(u: URL): string {
  const copy = new URL(u.toString());
  copy.hash = '';
  for (const k of [...copy.searchParams.keys()]) {
    if (/^(utm_|fbclid|gclid|mc_cid|mc_eid)/i.test(k)) copy.searchParams.delete(k);
  }
  return copy.toString();
}

// ---------- HTML & Text Helpers ----------

const escHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function decodeEntities(raw: string): string {
  return raw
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

function resolveAbsUrl(raw: string | undefined | null, baseUrl: string): string | undefined {
  if (!raw) return undefined;
  const s = decodeEntities(raw).trim();
  if (!s || /^(?:javascript|data|mailto|tel|blob):/i.test(s)) return undefined;
  try {
    const abs = new URL(s, baseUrl);
    if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return undefined;
    if (isPrivateOrBlockedHost(abs.hostname)) return undefined;
    return abs.toString();
  } catch {
    return undefined;
  }
}

async function fetchCapped(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = FETCH_TIMEOUT_MS,
  maxBytes = MAX_HTML_BYTES,
): Promise<{ res: Response; text: string; finalUrl: string } | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, ...headers },
      redirect: 'follow',
      signal: ac.signal,
    });
    const finalUrl = res.url || url;
    const checkedFinal = validatePublicPreviewUrl(finalUrl);
    if (!checkedFinal) {
      clearTimeout(timer);
      return null;
    }
    if (!res.body) {
      const txt = await res.text();
      clearTimeout(timer);
      return { res, text: txt.slice(0, maxBytes), finalUrl: checkedFinal.toString() };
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
    const text = new TextDecoder('utf-8', { fatal: false }).decode(merged);
    return { res, text, finalUrl: checkedFinal.toString() };
  } catch {
    clearTimeout(timer);
    return null;
  }
}

// ---------- Lightweight Markdown -> Sanitized Reader HTML (for GitHub README) ----------

function renderInlineMd(raw: string, baseBlobUrl: string, baseRawUrl: string): string {
  const stash: string[] = [];
  const hold = (h: string) => {
    const idx = stash.length;
    stash.push(h);
    return `\u0000M${idx}\u0000`;
  };
  let s = raw.replace(/`([^`\n]+)`/g, (_, code: string) => hold(`<code>${escHtml(code)}</code>`));
  // Images ![alt](url)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, alt: string, href: string) => {
    const abs = resolveAbsUrl(href, baseRawUrl);
    if (!abs) return '';
    return hold(`<img src="${escHtml(abs)}" alt="${escHtml(alt)}" loading="lazy" />`);
  });
  // Links [label](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, label: string, href: string) => {
    const abs = resolveAbsUrl(href, baseBlobUrl);
    if (!abs) return escHtml(label);
    return hold(`<a href="${escHtml(abs)}" target="_blank" rel="noopener noreferrer">${escHtml(label)}</a>`);
  });
  s = escHtml(s);
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  return s.replace(/\u0000M(\d+)\u0000/g, (_, idx: string) => stash[Number(idx)] ?? '');
}

function renderGithubMarkdownToHtml(md: string, owner: string, repo: string, branch: string): { html: string; plain: string } {
  const baseBlob = `https://github.com/${owner}/${repo}/blob/${branch}/`;
  const baseRaw = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/`;
  const lines = md.replace(/\r\n/g, '\n').split('\n').slice(0, 650);
  const out: string[] = [];
  const plainParts: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = line.match(/^\s*(?:```|~~~)([\w.+-]*)/);
    if (fence) {
      const lang = (fence[1] || 'text').replace(/[^\w.+-]/g, '');
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^\s*(?:```|~~~)\s*$/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      const codeStr = codeLines.join('\n');
      out.push(`<pre><code data-lang="${escHtml(lang)}">${escHtml(codeStr)}</code></pre>`);
      plainParts.push(codeStr.slice(0, 600));
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.+)$/);
    if (h) {
      const lvl = Math.min(4, Math.max(2, h[1]!.length + 1));
      const text = h[2]!.replace(/\s+#+\s*$/, '').trim();
      out.push(`<h${lvl}>${renderInlineMd(text, baseBlob, baseRaw)}</h${lvl}>`);
      plainParts.push(text);
      i++;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        q.push(lines[i]!.replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push(`<blockquote><p>${renderInlineMd(q.join(' '), baseBlob, baseRaw)}</p></blockquote>`);
      plainParts.push(q.join(' '));
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) {
        const txt = lines[i]!.replace(/^\s*[-*+]\s+/, '').trim();
        items.push(`<li>${renderInlineMd(txt, baseBlob, baseRaw)}</li>`);
        plainParts.push(`- ${txt}`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        const txt = lines[i]!.replace(/^\s*\d+\.\s+/, '').trim();
        items.push(`<li>${renderInlineMd(txt, baseBlob, baseRaw)}</li>`);
        plainParts.push(txt);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }
    // Skip raw HTML blocks/badges lines quietly
    if (/^\s*<[a-z!/]/i.test(line) && !/^\s*<img\b/i.test(line)) {
      const stripped = line.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (stripped.length >= 20) {
        out.push(`<p>${escHtml(stripped)}</p>`);
        plainParts.push(stripped);
      }
      i++;
      continue;
    }
    const p: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !/^\s*(?:```|~~~|#{1,4}\s|>\s?|[-*+]\s|\d+\.\s|<[a-z!/])/i.test(lines[i]!)
    ) {
      p.push(lines[i]!.trim());
      i++;
    }
    const joined = p.join(' ');
    if (joined) {
      out.push(`<p>${renderInlineMd(joined, baseBlob, baseRaw)}</p>`);
      plainParts.push(joined);
    }
  }

  return {
    html: out.join('\n').slice(0, 60_000),
    plain: plainParts.join('\n').replace(/\s+/g, ' ').trim().slice(0, 8000),
  };
}

// ---------- HTML Metadata & Semantic Article Sanitizer ----------

function extractMetaContent(html: string, names: string[]): string | undefined {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re1 = new RegExp(`<meta\\b[^>]*(?:property|name)=["']${escaped}["'][^>]*content=["']([^"']+)["'][^>]*>`, 'i');
    const re2 = new RegExp(`<meta\\b[^>]*content=["']([^"']+)["'][^>]*(?:property|name)=["']${escaped}["'][^>]*>`, 'i');
    const m = html.match(re1) || html.match(re2);
    if (m?.[1]?.trim()) return decodeEntities(m[1].trim());
  }
  return undefined;
}

function extractTitle(html: string): string {
  const og = extractMetaContent(html, ['og:title', 'twitter:title']);
  if (og) return og.slice(0, 220);
  const tM = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (tM?.[1]) return decodeEntities(tM[1].replace(/\s+/g, ' ').trim()).slice(0, 220);
  const h1M = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1M?.[1]) return decodeEntities(h1M[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 220);
  return '';
}

function findLargestBalancedTag(html: string, tagName: string): string | null {
  const openRe = new RegExp(`<${tagName}\\b[^>]*>`, 'gi');
  const closeRe = new RegExp(`</${tagName}\\s*>`, 'gi');
  let best = '';
  let bestLen = 0;

  let m: RegExpExecArray | null;
  while ((m = openRe.exec(html)) !== null) {
    const start = m.index;
    let depth = 1;
    let cursor = start + m[0].length;
    while (depth > 0 && cursor < html.length) {
      openRe.lastIndex = cursor;
      closeRe.lastIndex = cursor;
      const nextOpen = openRe.exec(html);
      const nextClose = closeRe.exec(html);
      if (!nextClose) break;
      if (nextOpen && nextOpen.index < nextClose.index) {
        depth++;
        cursor = nextOpen.index + nextOpen[0].length;
      } else {
        depth--;
        cursor = nextClose.index + nextClose[0].length;
      }
    }
    const candidate = html.slice(start, cursor);
    const textLen = candidate.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length;
    if (textLen > bestLen) {
      bestLen = textLen;
      best = candidate;
    }
    openRe.lastIndex = cursor;
  }
  return bestLen >= 180 ? best : null;
}

function stripNoiseBlocks(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template|iframe|svg|canvas|form|nav|header|footer|aside|button|select|input|textarea)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(?:link|meta|base|object|embed)\b[^>]*\/?>/gi, '');
}

function sanitizeInlineHtml(fragment: string, baseUrl: string): string {
  const stash: string[] = [];
  const hold = (h: string) => {
    const idx = stash.length;
    stash.push(h);
    return `\u0000I${idx}\u0000`;
  };
  let s = fragment;
  // Preserve <code>
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner: string) => {
    const txt = decodeEntities(inner.replace(/<[^>]+>/g, ''));
    return hold(`<code>${escHtml(txt)}</code>`);
  });
  // Preserve <a href="...">
  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs: string, inner: string) => {
    const hrefM = attrs.match(/\bhref=["']([^"']+)["']/i);
    const abs = resolveAbsUrl(hrefM?.[1], baseUrl);
    const label = decodeEntities(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    if (!label) return '';
    if (!abs) return hold(escHtml(label));
    return hold(`<a href="${escHtml(abs)}" target="_blank" rel="noopener noreferrer">${escHtml(label)}</a>`);
  });
  // Preserve <strong>/<b> and <em>/<i>
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t: string, inner: string) => {
    const txt = decodeEntities(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    return txt ? hold(`<strong>${escHtml(txt)}</strong>`) : '';
  });
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t: string, inner: string) => {
    const txt = decodeEntities(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    return txt ? hold(`<em>${escHtml(txt)}</em>`) : '';
  });
  s = s.replace(/<br\s*\/?>/gi, () => hold('<br />'));
  // Strip all remaining tags and escape
  const plain = decodeEntities(s.replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ').trim();
  return escHtml(plain).replace(/\u0000I(\d+)\u0000/g, (_, idx: string) => stash[Number(idx)] ?? '');
}

function extractSanitizedReaderBody(rawHtml: string, baseUrl: string): { contentHtml: string; plainText: string; firstImg?: string } {
  const cleaned = stripNoiseBlocks(rawHtml);
  const focused =
    findLargestBalancedTag(cleaned, 'article') ||
    findLargestBalancedTag(cleaned, 'main') ||
    cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ||
    cleaned;

  const out: string[] = [];
  const plainParts: string[] = [];
  let firstImg: string | undefined;

  // Tokenize major semantic blocks in document order
  const blockRe =
    /<(h[1-4]|p|pre|blockquote|ul|ol|table|figure)\b([^>]*)>([\s\S]*?)<\/\1>|<img\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  let blockCount = 0;

  while ((m = blockRe.exec(focused)) !== null && blockCount < 140) {
    if (!m[1]) {
      // Standalone <img>
      const attrs = m[4] || '';
      const srcM = attrs.match(/\b(?:src|data-src)=["']([^"']+)["']/i);
      const altM = attrs.match(/\balt=["']([^"']*)["']/i);
      const abs = resolveAbsUrl(srcM?.[1], baseUrl);
      if (abs && !/\b(avatar|icon|logo|badge|pixel|spacer|1x1)\b/i.test(abs)) {
        if (!firstImg) firstImg = abs;
        const alt = decodeEntities(altM?.[1] || '').slice(0, 140);
        out.push(`<figure><img src="${escHtml(abs)}" alt="${escHtml(alt)}" loading="lazy" /></figure>`);
        blockCount++;
      }
      continue;
    }

    const tag = m[1].toLowerCase();
    const inner = m[3] || '';

    if (tag === 'pre') {
      const langM = inner.match(/class=["'][^"']*(?:language-|lang-)([\w.+-]+)/i);
      const lang = (langM?.[1] || 'text').replace(/[^\w.+-]/g, '');
      const codeTxt = decodeEntities(inner.replace(/<[^>]+>/g, '')).trimEnd();
      if (codeTxt.trim()) {
        out.push(`<pre><code data-lang="${escHtml(lang)}">${escHtml(codeTxt.slice(0, 8000))}</code></pre>`);
        plainParts.push(codeTxt.slice(0, 800));
        blockCount++;
      }
    } else if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
      const lvl = tag === 'h1' ? 'h2' : tag;
      const cleanTxt = sanitizeInlineHtml(inner, baseUrl);
      const plain = cleanTxt.replace(/<[^>]+>/g, '').trim();
      if (plain.length >= 2 && plain.length <= 240) {
        out.push(`<${lvl}>${cleanTxt}</${lvl}>`);
        plainParts.push(plain);
        blockCount++;
      }
    } else if (tag === 'p') {
      const cleanTxt = sanitizeInlineHtml(inner, baseUrl);
      const plain = cleanTxt.replace(/<[^>]+>/g, '').trim();
      if (plain.length >= 20) {
        out.push(`<p>${cleanTxt}</p>`);
        plainParts.push(plain);
        blockCount++;
      }
    } else if (tag === 'blockquote') {
      const cleanTxt = sanitizeInlineHtml(inner, baseUrl);
      const plain = cleanTxt.replace(/<[^>]+>/g, '').trim();
      if (plain.length >= 12) {
        out.push(`<blockquote><p>${cleanTxt}</p></blockquote>`);
        plainParts.push(plain);
        blockCount++;
      }
    } else if (tag === 'ul' || tag === 'ol') {
      const liItems: string[] = [];
      for (const lm of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        const cleanLi = sanitizeInlineHtml(lm[1] || '', baseUrl);
        const plain = cleanLi.replace(/<[^>]+>/g, '').trim();
        if (plain.length >= 4) {
          liItems.push(`<li>${cleanLi}</li>`);
          plainParts.push(`- ${plain}`);
        }
        if (liItems.length >= 30) break;
      }
      if (liItems.length > 0) {
        out.push(`<${tag}>${liItems.join('')}</${tag}>`);
        blockCount++;
      }
    } else if (tag === 'figure') {
      const imgM = inner.match(/<img\b([^>]*)\/?>/i);
      const srcM = imgM?.[1]?.match(/\b(?:src|data-src)=["']([^"']+)["']/i);
      const altM = imgM?.[1]?.match(/\balt=["']([^"']*)["']/i);
      const capM = inner.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i);
      const abs = resolveAbsUrl(srcM?.[1], baseUrl);
      if (abs) {
        if (!firstImg) firstImg = abs;
        const alt = decodeEntities(altM?.[1] || '').slice(0, 140);
        const cap = capM?.[1] ? sanitizeInlineHtml(capM[1], baseUrl) : '';
        out.push(
          `<figure><img src="${escHtml(abs)}" alt="${escHtml(alt)}" loading="lazy" />${cap ? `<figcaption>${cap}</figcaption>` : ''}</figure>`,
        );
        blockCount++;
      }
    } else if (tag === 'table') {
      const rows: string[] = [];
      for (const rm of inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const cells: string[] = [];
        for (const cm of (rm[1] || '').matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
          const ct = cm[1]!.toLowerCase();
          cells.push(`<${ct}>${sanitizeInlineHtml(cm[2] || '', baseUrl)}</${ct}>`);
        }
        if (cells.length > 0) rows.push(`<tr>${cells.join('')}</tr>`);
        if (rows.length >= 25) break;
      }
      if (rows.length > 0) {
        out.push(`<table><tbody>${rows.join('')}</tbody></table>`);
        blockCount++;
      }
    }
  }

  return {
    contentHtml: out.join('\n').slice(0, 70_000),
    plainText: plainParts.join('\n').replace(/\s+/g, ' ').trim().slice(0, 8000),
    firstImg,
  };
}

// ---------- Special-Case Builders (GitHub, YouTube, PDF, Wayback Article) ----------

async function buildGithubPreview(urlObj: URL): Promise<LinkPreviewPayload | null> {
  const parts = urlObj.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/i, '');
  if (['features', 'pricing', 'enterprise', 'topics', 'explore', 'trending', 'search', 'settings', 'orgs'].includes(owner.toLowerCase())) {
    return null;
  }

  const metaRes = await fetchCapped(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { Accept: 'application/vnd.github+json' },
    5_000,
    65_536,
  );
  let repoMeta: {
    full_name?: string;
    description?: string;
    stargazers_count?: number;
    language?: string;
    default_branch?: string;
    homepage?: string;
    updated_at?: string;
  } = {};
  if (metaRes?.res.ok) {
    try {
      repoMeta = JSON.parse(metaRes.text);
    } catch {}
  }

  const branch = repoMeta.default_branch || 'main';
  let readmeRes = await fetchCapped(
    `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/README.md`,
    { Accept: 'text/plain' },
    5_000,
    180_000,
  );
  if (!readmeRes?.res.ok && branch === 'main') {
    readmeRes = await fetchCapped(
      `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/master/README.md`,
      { Accept: 'text/plain' },
      5_000,
      180_000,
    );
  }

  const md = readmeRes?.res.ok ? readmeRes.text : '';
  const rendered = md
    ? renderGithubMarkdownToHtml(md, owner, repo, branch)
    : {
        html: repoMeta.description ? `<p>${escHtml(repoMeta.description)}</p>` : '<p>Repository overview on GitHub.</p>',
        plain: repoMeta.description || `${owner}/${repo}`,
      };

  const stars = typeof repoMeta.stargazers_count === 'number' ? `★ ${repoMeta.stargazers_count.toLocaleString()}` : '';
  const byline = [owner, stars, repoMeta.language].filter(Boolean).join(' · ');
  const words = rendered.plain.split(/\s+/).filter(Boolean).length;

  return {
    ok: true,
    url: urlObj.toString(),
    finalUrl: `https://github.com/${owner}/${repo}`,
    domain: 'github.com',
    kind: 'github',
    title: repoMeta.full_name || `${owner}/${repo}`,
    ...(byline ? { byline } : {}),
    ...(repoMeta.updated_at ? { publishedAt: repoMeta.updated_at.slice(0, 10) } : {}),
    readingMinutes: Math.max(1, Math.round(words / 220)),
    image: `https://opengraph.githubassets.com/1/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    ...(repoMeta.description ? { excerpt: repoMeta.description.slice(0, 300) } : {}),
    contentHtml: rendered.html,
    plainText: `${repoMeta.full_name || `${owner}/${repo}`}\n${repoMeta.description || ''}\n\n${rendered.plain}`.trim().slice(0, 8000),
  };
}

async function buildYoutubePreview(urlObj: URL): Promise<LinkPreviewPayload> {
  const urlStr = urlObj.toString();
  const res = await fetchCapped(`https://noembed.com/embed?url=${encodeURIComponent(urlStr)}`, { Accept: 'application/json' }, 5_000, 32_768);
  let title = 'YouTube Video';
  let author = 'YouTube';
  let thumb: string | undefined;
  if (res?.res.ok) {
    try {
      const data = JSON.parse(res.text) as { title?: string; author_name?: string; thumbnail_url?: string };
      if (data.title) title = data.title;
      if (data.author_name) author = data.author_name;
      if (data.thumbnail_url && /^https?:\/\//i.test(data.thumbnail_url)) thumb = data.thumbnail_url;
    } catch {}
  }
  const contentHtml = [
    thumb ? `<figure><img src="${escHtml(thumb)}" alt="${escHtml(title)}" loading="lazy" /></figure>` : '',
    `<p><strong>${escHtml(title)}</strong></p>`,
    `<p>Video hosted on YouTube by ${escHtml(author)}. Open in a new tab to watch with full playback controls.</p>`,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    ok: true,
    url: urlStr,
    finalUrl: urlStr,
    domain: urlObj.hostname.replace(/^www\./, ''),
    kind: 'video',
    title,
    byline: author,
    ...(thumb ? { image: thumb } : {}),
    excerpt: `${title} — ${author}`,
    contentHtml,
    plainText: `YouTube Video: ${title} by ${author} (${urlStr})`,
  };
}

async function lookupWaybackSnapshot(rawUrl: string): Promise<string | null> {
  const res = await fetchCapped(
    `https://archive.org/wayback/available?url=${encodeURIComponent(rawUrl)}`,
    { Accept: 'application/json' },
    5_000,
    16_384,
  );
  if (!res?.res.ok) return null;
  try {
    const data = JSON.parse(res.text) as {
      archived_snapshots?: { closest?: { available?: boolean; url?: string } };
    };
    const snapUrl = data.archived_snapshots?.closest?.available ? data.archived_snapshots.closest.url : null;
    if (!snapUrl || !/^https?:\/\//i.test(snapUrl)) return null;
    // Use `id_` raw snapshot URL so Archive.org doesn't inject its heavy banner HTML
    return snapUrl.replace(/^http:\/\//i, 'https://').replace(/\/web\/(\d+)\//, '/web/$1id_/');
  } catch {
    return null;
  }
}

// ---------- Main Preview Resolver & HTTP Handler ----------

export async function fetchLinkPreview(
  rawUrl: string,
  env: Env,
  ctx?: ExecutionContext,
  opts: { fresh?: boolean } = {},
): Promise<{ status: number; payload: LinkPreviewPayload }> {
  const urlObj = validatePublicPreviewUrl(rawUrl);
  if (!urlObj) {
    return {
      status: 400,
      payload: {
        ok: false,
        url: rawUrl,
        finalUrl: rawUrl,
        domain: '',
        kind: 'fallback',
        title: 'Invalid or restricted URL',
        contentHtml: '<p>Only public http/https URLs can be previewed.</p>',
        error: 'Only public http/https URLs are allowed',
      },
    };
  }

  const normalized = normalizeUrlForCache(urlObj);
  const hash = await sha256Hex(normalized);
  const r2Key = `previews/${hash}.json`;

  if (!opts.fresh) {
    const mem = memGet(hash);
    if (mem) return { status: 200, payload: mem };
    try {
      const obj = await env.CONTENT.get(r2Key);
      if (obj) {
        const cached = JSON.parse(await obj.text()) as LinkPreviewPayload;
        if (cached && typeof cached.contentHtml === 'string') {
          memSet(hash, cached);
          return { status: 200, payload: cached };
        }
      }
    } catch {}
  }

  const host = urlObj.hostname.replace(/^www\./, '').toLowerCase();
  const saveCache = (payload: LinkPreviewPayload) => {
    memSet(hash, payload);
    if (payload.ok && env.CONTENT && typeof env.CONTENT.put === 'function') {
      const put = env.CONTENT.put(r2Key, JSON.stringify(payload), {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
      }).catch(() => {});
      if (ctx) ctx.waitUntil(put);
    }
  };

  // 1. GitHub repository special handler
  if (host === 'github.com' && urlObj.pathname.split('/').filter(Boolean).length === 2) {
    const gh = await buildGithubPreview(urlObj);
    if (gh) {
      saveCache(gh);
      return { status: 200, payload: gh };
    }
  }

  // 2. YouTube special handler
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be') {
    const yt = await buildYoutubePreview(urlObj);
    saveCache(yt);
    return { status: 200, payload: yt };
  }

  // 3. Direct PDF URL special handler
  if (/\.pdf(?:$|[?#])/i.test(urlObj.pathname)) {
    const fname = decodeURIComponent(urlObj.pathname.split('/').pop() || 'Document.pdf');
    const payload: LinkPreviewPayload = {
      ok: true,
      url: urlObj.toString(),
      finalUrl: urlObj.toString(),
      domain: host,
      kind: 'pdf',
      title: fname,
      excerpt: `PDF document hosted at ${host}`,
      contentHtml: `<p><strong>${escHtml(fname)}</strong> is a remote PDF hosted on <code>${escHtml(host)}</code>.</p><p>Use the open-in-new-tab icon in the top-right header to read or download the full PDF.</p>`,
      plainText: `Remote PDF: ${fname} (${urlObj.toString()})`,
    };
    saveCache(payload);
    return { status: 200, payload };
  }

  // 4. Standard Article Fetch (with http -> https upgrade + Wayback Machine fallback on dead pages!)
  let fetched = await fetchCapped(urlObj.toString(), {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  });
  if ((!fetched || !fetched.res.ok) && urlObj.protocol === 'http:') {
    const httpsUrl = urlObj.toString().replace(/^http:\/\//i, 'https://');
    const retry = await fetchCapped(httpsUrl, {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    });
    if (retry?.res.ok) fetched = retry;
  }

  let archivedViaWayback = false;
  if (!fetched || !fetched.res.ok) {
    const waybackUrl = await lookupWaybackSnapshot(urlObj.toString());
    if (waybackUrl) {
      const wb = await fetchCapped(waybackUrl, { Accept: 'text/html,application/xhtml+xml' }, 7_000);
      if (wb?.res.ok) {
        fetched = { res: wb.res, text: wb.text, finalUrl: waybackUrl };
        archivedViaWayback = true;
      }
    }
  }

  if (!fetched || !fetched.res.ok) {
    const statusText = fetched ? `HTTP ${fetched.res.status}` : 'Network timeout or blocked host';
    const fallback: LinkPreviewPayload = {
      ok: false,
      url: urlObj.toString(),
      finalUrl: urlObj.toString(),
      domain: host,
      kind: 'fallback',
      title: host,
      excerpt: `Preview unavailable (${statusText}).`,
      contentHtml: `<p>This site could not be fetched directly for inline reading (<code>${escHtml(statusText)}</code>).</p><p>Use the open-in-new-tab icon above to open the original page directly.</p>`,
      error: statusText,
    };
    return { status: 200, payload: fallback };
  }

  const ct = (fetched.res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('application/pdf')) {
    const fname = decodeURIComponent(urlObj.pathname.split('/').pop() || 'Document.pdf');
    const payload: LinkPreviewPayload = {
      ok: true,
      url: urlObj.toString(),
      finalUrl: fetched.finalUrl,
      domain: host,
      kind: 'pdf',
      title: fname,
      contentHtml: `<p><strong>${escHtml(fname)}</strong> is a PDF document hosted on <code>${escHtml(host)}</code>.</p>`,
      plainText: `Remote PDF: ${fname} (${fetched.finalUrl})`,
    };
    saveCache(payload);
    return { status: 200, payload };
  }

  const html = fetched.text;
  const baseForRelative = archivedViaWayback ? urlObj.toString() : fetched.finalUrl;
  const title = extractTitle(html) || host;
  const byline = extractMetaContent(html, ['author', 'article:author', 'twitter:creator', 'og:site_name']);
  const publishedAt = extractMetaContent(html, ['article:published_time', 'og:published_time', 'date', 'pubdate'])?.slice(0, 10);
  const metaDesc = extractMetaContent(html, ['og:description', 'description', 'twitter:description']);
  const ogImg = resolveAbsUrl(
    extractMetaContent(html, ['og:image', 'og:image:secure_url', 'twitter:image', 'twitter:image:src']),
    baseForRelative,
  );

  const extracted = extractSanitizedReaderBody(html, baseForRelative);
  const image = ogImg || extracted.firstImg;
  const plainText = extracted.plainText || metaDesc || '';
  const words = plainText.split(/\s+/).filter(Boolean).length;

  const contentHtml =
    extracted.contentHtml.trim() ||
    (metaDesc
      ? `<p>${escHtml(metaDesc)}</p><p><em>Full inline extraction was limited by this site's layout. Open the original article via the icon above for full details.</em></p>`
      : `<p>Open the original link via the icon above to read the full page on <code>${escHtml(host)}</code>.</p>`);

  const payload: LinkPreviewPayload = {
    ok: true,
    url: urlObj.toString(),
    finalUrl: fetched.finalUrl,
    domain: host,
    kind: extracted.contentHtml.trim() ? 'article' : 'fallback',
    title,
    ...(byline ? { byline: byline.slice(0, 120) } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    readingMinutes: Math.max(1, Math.round(words / 220)),
    ...(image ? { image } : {}),
    ...(metaDesc ? { excerpt: metaDesc.slice(0, 300) } : plainText ? { excerpt: plainText.slice(0, 260) } : {}),
    contentHtml,
    ...(plainText ? { plainText } : {}),
    ...(archivedViaWayback ? { archivedViaWayback: true } : {}),
  };

  saveCache(payload);
  return { status: 200, payload };
}

export async function handleLinkPreview(request: Request, url: URL, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (request.method !== 'GET') return previewJson({ error: 'method not allowed' }, 405);
  const target = url.searchParams.get('url')?.trim() || '';
  if (!target) return previewJson({ error: 'url query parameter is required' }, 400);
  const fresh = url.searchParams.get('fresh') === '1';
  const { status, payload } = await fetchLinkPreview(target, env, ctx, { fresh });
  return previewJson(payload, status);
}

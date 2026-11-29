#!/usr/bin/env node
/**
 * Sprint Lib 2.1 (Item #6): Full-Text Anthology Crawler & R2 Exporter for `awesome-scalability`
 *
 * 1. Parses `sources/git/awesome-scalability/README.md` across all sections
 *    (`Principle`, `Scalability`, `Availability`, `Stability`, `Performance`,
 *     `Intelligence`, `Architecture`, `Interview`, `Organization`, `Talk`).
 * 2. Crawls candidate engineering articles in parallel (concurrency 16, 8s timeout,
 *    browser User-Agent, automatic http->https upgrade + Wayback Machine snapshot fallback).
 * 3. Keeps ONLY substantive, cleanly extracted engineering articles (`>= 350` words, zero paywall/bot stubs).
 * 4. Writes:
 *    - Local Markdown chapters under `sources/git/awesome-scalability/articles/<section>/<slug>.md`
 *    - Sanitized `LinkPreviewPayload` JSON files matching `cloud/src/preview.ts` byte-for-byte
 *      under `cloud/out/r2/previews/<sha256(normalizeUrlForCache(url))>.json`
 * 5. Invalidates `awesome-scalability` cache row in `data/index.db` (NEVER touching `data/user.db`),
 *    runs `node cloud/scripts/export-content.mjs --sources=awesome-scalability`,
 *    patches ONLY `awesome-scalability` in live R2 `meta/catalog.json` (preserving all 244 sources & 52 problems),
 *    and uploads `meta/toc/awesome-scalability.json`, `packs/awesome-scalability/*`,
 *    `meta/catalog.json`, and `previews/*` to R2 `learn-content`.
 */

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SOURCE_DIR = path.join(ROOT_DIR, 'sources', 'git', 'awesome-scalability');
const README_PATH = path.join(SOURCE_DIR, 'README.md');
const ARTICLES_DIR = path.join(SOURCE_DIR, 'articles');
const INDEX_DB_PATH = path.join(ROOT_DIR, 'data', 'index.db');
const CLOUD_DIR = path.join(ROOT_DIR, 'cloud');
const R2_OUT_DIR = path.join(CLOUD_DIR, 'out', 'r2');
const PREVIEWS_OUT_DIR = path.join(R2_OUT_DIR, 'previews');

const ACCOUNT_ID = process.env.CF_ACCOUNT_ID || '2af49d7e0e0ade5b46b8b4c9d4f4a95f';
const BUCKET_NAME = process.env.R2_BUCKET || 'learn-content';

const CRAWL_CONCURRENCY = 16;
const UPLOAD_CONCURRENCY = 20;
const FETCH_TIMEOUT_MS = 8_500;
const MAX_HTML_BYTES = 750_000;
const MIN_ARTICLE_WORDS = 350;
const TARGET_ARTICLES = 115;
const MAX_CANDIDATES_TO_TRY = 290;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SECTION_MAP = new Map([
  ['principle', { folder: '01-Principle', label: 'Principle' }],
  ['scalability', { folder: '02-Scalability', label: 'Scalability' }],
  ['availability', { folder: '03-Availability', label: 'Availability' }],
  ['stability', { folder: '04-Stability', label: 'Stability' }],
  ['performance', { folder: '05-Performance', label: 'Performance' }],
  ['intelligence', { folder: '06-Intelligence', label: 'Intelligence' }],
  ['architecture', { folder: '07-Architecture', label: 'Architecture' }],
  ['interview', { folder: '08-Interview', label: 'Interview' }],
  ['organization', { folder: '09-Organization', label: 'Organization' }],
  ['talk', { folder: '10-Talk', label: 'Talk' }],
]);

// High-yield open engineering domains prioritized first within each section
const PRIORITY_DOMAINS = [
  'martinfowler.com',
  '12factor.net',
  'stripe.com',
  'dropbox.tech',
  'blog.cloudflare.com',
  'cloudflare.com',
  'martin.kleppmann.com',
  'brendangregg.com',
  'slack.engineering',
  'github.blog',
  'githubengineering.com',
  'codeascraft.com',
  'etsy.com',
  'engineeringblog.yelp.com',
  'doordash.engineering',
  'shopify.engineering',
  'engineering.shopify.com',
  'highscalability.com',
  'lethain.com',
  'somethingsimilar.com',
  'blog.codinghorror.com',
  'discord.com',
  'blog.discord.com',
  'monzo.com',
  'allegro.tech',
  'engineering.zalando.com',
  'engineering.atspotify.com',
  'labs.spotify.com',
  'developers.soundcloud.com',
  'engineering.riotgames.com',
  'technology.riotgames.com',
  'code.fb.com',
  'engineering.fb.com',
  'code.facebook.com',
  'uber.com',
  'eng.uber.com',
  'netflixtechblog.com',
  'blog.janestreet.com',
  'netlify.com',
  'zapier.com',
  'veithen.github.io',
  'igvita.com',
  'allthingsdistributed.com',
  'aws.amazon.com',
  'cloud.google.com',
  'developers.google.com',
  'research.google.com',
  'engineering.linkedin.com',
  'tech.ebayinc.com',
  'ebayinc.com',
  'tech.grammarly.com',
  'grammarly.com',
];

const SKIP_HOST_SUBSTRINGS = [
  'youtube.com',
  'youtu.be',
  'vimeo.com',
  'slideshare.net',
  'speakerdeck.com',
  'udemy.com',
  'coursera.org',
  'edx.org',
  'amazon.com',
  'goodreads.com',
  'oreilly.com',
  'glassdoor.com',
  'quora.com',
  'researchgate.net',
  'salesforce.com/video',
  'atscaleconference.com/videos',
  'infoq.com/presentations',
  'usenix.org/conference',
];

// ---------- URL & Hash Helpers (matching cloud/src/preview.ts byte-for-byte) ----------

function validatePublicUrl(raw) {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u;
  } catch {
    return null;
  }
}

function normalizeUrlForCache(u) {
  const copy = new URL(u.toString());
  copy.hash = '';
  for (const k of [...copy.searchParams.keys()]) {
    if (/^(utm_|fbclid|gclid|mc_cid|mc_eid)/i.test(k)) copy.searchParams.delete(k);
  }
  return copy.toString();
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function slugify(input, maxLen = 68) {
  const s = input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
  return (s.slice(0, maxLen).replace(/-+$/g, '') || 'article');
}

// ---------- HTML Entity & Sanitization Helpers ----------

const escHtml = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function decodeEntities(raw) {
  if (!raw) return '';
  return raw
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&lsquo;|&rsquo;|&apos;|&#0*39;/gi, "'")
    .replace(/&ldquo;|&rdquo;|&quot;/gi, '"')
    .replace(/&hellip;/gi, '…')
    .replace(/&rarr;/gi, '→')
    .replace(/&larr;/gi, '←')
    .replace(/&times;/gi, '×')
    .replace(/&le;/gi, '≤')
    .replace(/&ge;/gi, '≥')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function unwrapWaybackUrl(u) {
  if (!u) return u;
  const m = u.match(/^https?:\/\/web\.archive\.org\/web\/\d+(?:[a-z_]+)?\/(https?:\/\/.+)$/i);
  if (m) return m[1];
  const rel = u.match(/^\/web\/\d+(?:[a-z_]+)?\/(https?:\/\/.+)$/i);
  if (rel) return rel[1];
  return u;
}

function resolveAbsHttpUrl(href, base) {
  if (!href) return '';
  const cleaned = unwrapWaybackUrl(decodeEntities(href).trim());
  if (!cleaned || /^(javascript|data|mailto|tel|vbscript|#):/i.test(cleaned)) return '';
  try {
    const resolved = unwrapWaybackUrl(new URL(cleaned, base).toString());
    const u = new URL(resolved);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.toString();
  } catch {
    return '';
  }
}

function extractMeta(html, names) {
  const headSlice = html.slice(0, 60_000);
  for (const name of names) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const r1 = new RegExp(
      `<meta\\b[^>]*?(?:property|name|itemprop)\\s*=\\s*["']${esc}["'][^>]*?content\\s*=\\s*["']([^"']+)["'][^>]*>`,
      'i',
    );
    const m1 = headSlice.match(r1);
    if (m1?.[1]) return decodeEntities(m1[1]).trim();
    const r2 = new RegExp(
      `<meta\\b[^>]*?content\\s*=\\s*["']([^"']+)["'][^>]*?(?:property|name|itemprop)\\s*=\\s*["']${esc}["'][^>]*>`,
      'i',
    );
    const m2 = headSlice.match(r2);
    if (m2?.[1]) return decodeEntities(m2[1]).trim();
  }
  return '';
}

function extractPageTitle(html) {
  const og = extractMeta(html, ['og:title', 'twitter:title']);
  if (og && og.length > 3) return og.replace(/\s+[|\-–—]\s+[^|\-–—]{2,40}$/, '').trim() || og;
  const h1 = html.match(/<h1\b[^>]*>([\s\S]{3,300}?)<\/h1>/i);
  if (h1?.[1]) {
    const t = decodeEntities(h1[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (t.length > 3) return t;
  }
  const titleTag = html.match(/<title\b[^>]*>([\s\S]{2,300}?)<\/title>/i);
  if (titleTag?.[1]) {
    return decodeEntities(titleTag[1].replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .replace(/\s+[|\-–—]\s+[^|\-–—]{2,45}$/, '')
      .trim();
  }
  return '';
}

// ---------- README Parser ----------

function parseReadmeCandidates(md) {
  const lines = md.split(/\r?\n/);
  let currentSection = null;
  const seenUrls = new Set();
  const candidates = [];

  for (const line of lines) {
    const h2 = line.match(/^##\s+(.+?)\s*$/);
    if (h2) {
      const key = h2[1].trim().toLowerCase();
      currentSection = SECTION_MAP.get(key) || null;
      continue;
    }
    if (!currentSection) continue;

    const linkRe = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
    let m;
    while ((m = linkRe.exec(line)) !== null) {
      const rawTitle = m[1].replace(/\*\*|\*|`/g, '').trim();
      const rawUrl = m[2].trim().replace(/[.,;]+$/, '');
      if (!rawTitle || rawTitle.length < 4) continue;
      const u = validatePublicUrl(rawUrl);
      if (!u) continue;
      const lowerUrl = u.toString().toLowerCase();
      if (/\.pdf(?:$|[?#])|\.(?:ppt|pptx|zip|tar|gz)(?:$|[?#])/i.test(u.pathname)) continue;
      if (SKIP_HOST_SUBSTRINGS.some((sub) => lowerUrl.includes(sub))) continue;
      // Skip bare github repo homepages when not an article, except github.io / github.blog
      const host = u.hostname.replace(/^www\./, '').toLowerCase();
      if (host === 'github.com' && u.pathname.split('/').filter(Boolean).length <= 2) continue;
      // Skip bare homepages with `/` pathname unless it's 12factor.net or similar single-page manifesto
      if ((u.pathname === '/' || u.pathname === '') && host !== '12factor.net') continue;

      const norm = normalizeUrlForCache(u);
      if (seenUrls.has(norm)) continue;
      seenUrls.add(norm);

      let priority = 10;
      const pIdx = PRIORITY_DOMAINS.findIndex((d) => host === d || host.endsWith(`.${d}`));
      if (pIdx !== -1) priority = 100 - Math.min(60, pIdx);
      else if (host.includes('engineering') || host.includes('tech') || host.includes('blog')) priority = 35;
      else if (host === 'medium.com') priority = 12;

      candidates.push({
        sectionFolder: currentSection.folder,
        sectionLabel: currentSection.label,
        curatedTitle: rawTitle,
        url: u.toString(),
        normUrl: norm,
        host,
        priority,
      });
    }
  }
  return candidates;
}

/**
 * Interleave top-priority candidates across all sections round-robin so every section
 * (`01-Principle` .. `09-Organization`) gets balanced representation!
 */
function selectBalancedCandidateQueue(allCandidates, limit) {
  const bySec = new Map();
  for (const c of allCandidates) {
    if (!bySec.has(c.sectionFolder)) bySec.set(c.sectionFolder, []);
    bySec.get(c.sectionFolder).push(c);
  }
  for (const list of bySec.values()) {
    list.sort((a, b) => b.priority - a.priority);
  }
  const out = [];
  let idx = 0;
  const keys = [...bySec.keys()].sort();
  while (out.length < limit) {
    let added = false;
    for (const k of keys) {
      const arr = bySec.get(k);
      if (idx < arr.length) {
        out.push(arr[idx]);
        added = true;
        if (out.length >= limit) break;
      }
    }
    if (!added) break;
    idx++;
  }
  return out;
}

// ---------- HTML -> Clean Structured Blocks -> Markdown + Reader HTML ----------

function stripNoisyContainers(rawHtml) {
  let h = rawHtml
    // Wayback toolbar
    .replace(/<!--\s*BEGIN WAYBACK TOOLBAR INSERT\s*-->[\s\S]*?<!--\s*END WAYBACK TOOLBAR INSERT\s*-->/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|canvas|iframe|form|button|input|select|textarea|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  // Remove common boilerplate divs/sections by class or id (single non-nested pass + common wrappers)
  const noisyAttr =
    /\b(?:class|id)\s*=\s*["'][^"']*\b(?:cookie|consent|gdpr|newsletter|subscribe|sidebar|related-posts|share-buttons|social-share|comments-area|disqus|site-header|site-footer|global-nav|navbar|popup|modal|promo-banner|breadcrumbs|toc-container|table-of-contents|author-card|author-bio|metabar|js-postShareWidget|wm-ipp)\b[^"']*["']/i;

  h = h.replace(/<(div|section|header|ul)\b([^>]*)>([\s\S]{0,6000}?)<\/\1>/gi, (full, _tag, attrs) => {
    if (noisyAttr.test(attrs)) return ' ';
    return full;
  });
  return h;
}

function pickArticleContainer(cleanedHtml) {
  // 1. Explicit <article> tags (pick longest prose one)
  const articles = [...cleanedHtml.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)];
  if (articles.length > 0) {
    articles.sort((a, b) => b[1].length - a[1].length);
    if (articles[0][1].replace(/<[^>]+>/g, ' ').trim().length > 1200) {
      return articles[0][1];
    }
  }
  // 2. Explicit <main>
  const mains = [...cleanedHtml.matchAll(/<main\b[^>]*>([\s\S]*?)<\/main>/gi)];
  if (mains.length > 0) {
    mains.sort((a, b) => b[1].length - a[1].length);
    if (mains[0][1].replace(/<[^>]+>/g, ' ').trim().length > 1200) {
      return mains[0][1];
    }
  }
  // 3. Common blog content containers (High Scalability / WordPress / Ghost / Jekyll / Hugo)
  const contentContainerRe =
    /<(div|section)\b[^>]*?\b(?:class|id)\s*=\s*["'][^"']*\b(?:post-content|article-content|entry-content|post-body|article-body|markdown-body|journal-entry-text|blog-post-content|story-content|post__content|content-body)\b[^"']*["'][^>]*>([\s\S]*?)<\/\1>/gi;
  const containers = [...cleanedHtml.matchAll(contentContainerRe)];
  if (containers.length > 0) {
    containers.sort((a, b) => b[2].length - a[2].length);
    if (containers[0][2].replace(/<[^>]+>/g, ' ').trim().length > 1200) {
      return containers[0][2];
    }
  }
  // 4. Fallback to <body>
  const bodyMatch = cleanedHtml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  return bodyMatch ? bodyMatch[1] : cleanedHtml;
}

function inlineHtmlToPair(fragment, baseUrl) {
  if (!fragment) return { md: '', html: '', text: '' };

  // Stash <code> inline spans first so inner chars aren't mangled
  const codeSpans = [];
  let work = fragment.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
    const clean = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const idx = codeSpans.length;
    const tick = clean.includes('`') ? '``' : '`';
    const pad = clean.startsWith('`') || clean.endsWith('`') ? ' ' : '';
    codeSpans.push({
      md: `${tick}${pad}${clean}${pad}${tick}`,
      html: `<code>${escHtml(clean)}</code>`,
      text: clean,
    });
    return `\u0000CODE${idx}\u0000`;
  });

  // Convert <br>
  work = work.replace(/<br\s*\/?>/gi, ' ');

  // Stash <a href="...">text</a>
  const links = [];
  work = work.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs, inner) => {
    const hrefMatch = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    const abs = hrefMatch ? resolveAbsHttpUrl(hrefMatch[1], baseUrl) : '';
    const labelText = decodeEntities(inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!labelText) return '';
    if (!abs) return labelText;
    const idx = links.length;
    const safeLabelMd = labelText.replace(/\[/g, '\\[').replace(/\]/g, '\\]');
    links.push({
      md: `[${safeLabelMd}](${abs})`,
      html: `<a href="${escHtml(abs)}" target="_blank" rel="noopener noreferrer">${escHtml(labelText)}</a>`,
      text: labelText,
    });
    return `\u0000LINK${idx}\u0000`;
  });

  // Bold & Italic markers
  work = work
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, inner) => {
      const t = decodeEntities(inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      return t ? `\u0000B_OPEN\u0000${t}\u0000B_CLOSE\u0000` : '';
    })
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, inner) => {
      const t = decodeEntities(inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      return t ? `\u0000I_OPEN\u0000${t}\u0000I_CLOSE\u0000` : '';
    });

  // Strip remaining HTML tags
  const plainWithTokens = decodeEntities(work.replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, ' ').trim();

  let md = plainWithTokens
    .replace(/\u0000B_OPEN\u0000([\s\S]*?)\u0000B_CLOSE\u0000/g, '**$1**')
    .replace(/\u0000I_OPEN\u0000([\s\S]*?)\u0000I_CLOSE\u0000/g, '*$1*');

  let html = escHtml(plainWithTokens)
    .replace(/\u0000B_OPEN\u0000([\s\S]*?)\u0000B_CLOSE\u0000/g, '<strong>$1</strong>')
    .replace(/\u0000I_OPEN\u0000([\s\S]*?)\u0000I_CLOSE\u0000/g, '<em>$1</em>');

  let text = plainWithTokens
    .replace(/\u0000(?:B_OPEN|B_CLOSE|I_OPEN|I_CLOSE)\u0000/g, '');

  md = md
    .replace(/\u0000LINK(\d+)\u0000/g, (_, i) => links[Number(i)]?.md ?? '')
    .replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSpans[Number(i)]?.md ?? '');

  html = html
    .replace(/\u0000LINK(\d+)\u0000/g, (_, i) => links[Number(i)]?.html ?? '')
    .replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSpans[Number(i)]?.html ?? '');

  text = text
    .replace(/\u0000LINK(\d+)\u0000/g, (_, i) => links[Number(i)]?.text ?? '')
    .replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSpans[Number(i)]?.text ?? '')
    .replace(/\s+/g, ' ')
    .trim();

  return { md: md.trim(), html: html.trim(), text };
}

function detectCodeLang(attrsAndInner) {
  const m = attrsAndInner.match(/\b(?:language-|lang-|highlight-source-|brush:\s*)([a-z0-9_+#-]+)/i);
  if (!m?.[1]) return '';
  const raw = m[1].toLowerCase();
  if (raw === 'c++' || raw === 'cxx') return 'cpp';
  if (raw === 'py') return 'python';
  if (raw === 'js') return 'javascript';
  if (raw === 'ts') return 'typescript';
  if (raw === 'shell' || raw === 'bash' || raw === 'zsh') return 'sh';
  return raw.slice(0, 16);
}

function extractArticleStructured(rawHtml, baseUrl, pageTitle) {
  const cleaned = stripNoisyContainers(rawHtml);
  let container = pickArticleContainer(cleaned);

  // Convert double <br><br> inside older blogs (e.g. High Scalability / Coding Horror / Martin Kleppmann) into paragraph breaks
  container = container.replace(/(?:<br\s*\/?>\s*){2,}/gi, '</p><p>');

  // Stash <pre>...</pre> first so inner newlines and tags are preserved intact
  const preStash = [];
  container = container.replace(/<pre\b([^>]*)>([\s\S]*?)<\/pre>/gi, (full, attrs, inner) => {
    const lang = detectCodeLang(`${attrs} ${inner.slice(0, 180)}`);
    const codeText = decodeEntities(
      inner
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:div|p|li|tr)>/gi, '\n')
        .replace(/<[^>]+>/g, ''),
    )
      .replace(/\r\n/g, '\n')
      .replace(/^\n+|\n+$/g, '');
    if (!codeText.trim() || codeText.length > 16_000) return ' ';
    const idx = preStash.length;
    preStash.push({ lang, code: codeText });
    return `\n<p>__PRE_BLOCK_${idx}__</p>\n`;
  });

  const blockRe = /<(h1|h2|h3|h4|p|blockquote|ul|ol|img)\b([^>]*)>([\s\S]*?)<\/\1>|<img\b([^>]*?)\/?>/gi;
  const mdBlocks = [];
  const htmlBlocks = [];
  const plainChunks = [];
  let firstImg = '';
  let paragraphCount = 0;
  let wordCount = 0;
  const seenParagraphs = new Set();
  const normTitle = (pageTitle || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  let m;
  while ((m = blockRe.exec(container)) !== null) {
    if (!m[1] && m[4]) {
      // Standalone <img ... />
      const srcM = m[4].match(/\b(?:src|data-src)\s*=\s*["']([^"']+)["']/i);
      const absImg = srcM ? resolveAbsHttpUrl(srcM[1], baseUrl) : '';
      if (
        absImg &&
        absImg.startsWith('https://') &&
        !/\b(?:avatar|icon|logo|pixel|spacer|badge|emoji|1x1|tracking)\b/i.test(absImg) &&
        !firstImg
      ) {
        firstImg = absImg;
      }
      continue;
    }

    const tag = m[1].toLowerCase();
    const inner = m[3] || '';

    const preMatch = inner.trim().match(/^__PRE_BLOCK_(\d+)__$/);
    if (preMatch) {
      const item = preStash[Number(preMatch[1])];
      if (item) {
        const fence = item.code.includes('```') ? '~~~~' : '```';
        mdBlocks.push(`${fence}${item.lang}\n${item.code}\n${fence}`);
        htmlBlocks.push(
          `<pre><code${item.lang ? ` data-lang="${escHtml(item.lang)}"` : ''}>${escHtml(item.code)}</code></pre>`,
        );
        plainChunks.push(item.code.slice(0, 600));
      }
      continue;
    }

    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
      const { md, html, text } = inlineHtmlToPair(inner, baseUrl);
      if (!text || text.length < 2 || text.length > 200) continue;
      const normH = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (normH === normTitle) continue; // Avoid repeating top H1
      if (/^(?:share|related|comments|subscribe|tags|newsletter|recommended|further reading|sign up)$/i.test(text.trim())) {
        continue;
      }
      const depth = tag === 'h1' || tag === 'h2' ? 2 : tag === 'h3' ? 3 : 4;
      const hashes = '#'.repeat(depth);
      mdBlocks.push(`${hashes} ${md.replace(/\n+/g, ' ')}`);
      htmlBlocks.push(`<h${depth}>${html}</h${depth}>`);
      plainChunks.push(text);
      continue;
    }

    if (tag === 'ul' || tag === 'ol') {
      const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)];
      if (!items.length || items.length > 45) continue;
      const mdItems = [];
      const htmlItems = [];
      let listWords = 0;
      items.forEach((li, idx) => {
        // Strip nested ul/ol inside single li to avoid duplication
        const liClean = li[1].replace(/<(ul|ol)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
        const parsed = inlineHtmlToPair(liClean, baseUrl);
        if (!parsed.text || parsed.text.length < 2) return;
        const w = parsed.text.split(/\s+/).length;
        listWords += w;
        mdItems.push(`${tag === 'ol' ? `${idx + 1}.` : '-'} ${parsed.md}`);
        htmlItems.push(`<li>${parsed.html}</li>`);
        plainChunks.push(parsed.text);
      });
      // Skip pure navigation link lists (many short items with almost no prose)
      if (mdItems.length >= 4 && listWords / mdItems.length < 3.5) continue;
      if (mdItems.length > 0) {
        mdBlocks.push(mdItems.join('\n'));
        htmlBlocks.push(`<${tag}>${htmlItems.join('')}</${tag}>`);
        wordCount += listWords;
      }
      continue;
    }

    if (tag === 'blockquote') {
      const parsed = inlineHtmlToPair(inner, baseUrl);
      if (!parsed.text || parsed.text.length < 8) continue;
      const w = parsed.text.split(/\s+/).length;
      wordCount += w;
      mdBlocks.push(`> ${parsed.md}`);
      htmlBlocks.push(`<blockquote><p>${parsed.html}</p></blockquote>`);
      plainChunks.push(parsed.text);
      continue;
    }

    if (tag === 'p') {
      // Check for embedded image inside <p>
      const imgM = inner.match(/<img\b[^>]*?\b(?:src|data-src)\s*=\s*["']([^"']+)["'][^>]*>/i);
      if (imgM && !firstImg) {
        const absImg = resolveAbsHttpUrl(imgM[1], baseUrl);
        if (absImg && absImg.startsWith('https://') && !/\b(?:avatar|icon|logo|pixel|spacer|badge)\b/i.test(absImg)) {
          firstImg = absImg;
        }
      }
      const parsed = inlineHtmlToPair(inner, baseUrl);
      if (!parsed.text || parsed.text.length < 18) continue;
      if (
        /^(?:cookie|we use cookies|accept all cookies|sign in|sign up|member-only story|follow us on|share this post|read more:|advertisement|sponsored)\b/i.test(
          parsed.text,
        )
      ) {
        continue;
      }
      const dedupKey = parsed.text.slice(0, 120).toLowerCase();
      if (seenParagraphs.has(dedupKey)) continue;
      seenParagraphs.add(dedupKey);

      const w = parsed.text.split(/\s+/).filter(Boolean).length;
      paragraphCount++;
      wordCount += w;
      mdBlocks.push(parsed.md);
      htmlBlocks.push(`<p>${parsed.html}</p>`);
      plainChunks.push(parsed.text);

      // Keep chapters comfortably below 100 KB / 1500 lines so splitMarkdown keeps each chapter 1 doc
      if (wordCount >= 6500) break;
    }
  }

  // Fallback for pages that put prose directly inside <div> leaves instead of <p>
  if (wordCount < MIN_ARTICLE_WORDS) {
    const divLeaves = [...container.matchAll(/<div\b[^>]*>((?:(?!<div\b)[\s\S]){60,2500}?)<\/div>/gi)];
    for (const d of divLeaves) {
      const parsed = inlineHtmlToPair(d[1], baseUrl);
      if (!parsed.text || parsed.text.length < 65) continue;
      if (/^(?:cookie|sign in|copyright|all rights reserved)/i.test(parsed.text)) continue;
      const dedupKey = parsed.text.slice(0, 120).toLowerCase();
      if (seenParagraphs.has(dedupKey)) continue;
      seenParagraphs.add(dedupKey);
      const w = parsed.text.split(/\s+/).filter(Boolean).length;
      paragraphCount++;
      wordCount += w;
      mdBlocks.push(parsed.md);
      htmlBlocks.push(`<p>${parsed.html}</p>`);
      plainChunks.push(parsed.text);
      if (wordCount >= 5500) break;
    }
  }

  return {
    mdBody: mdBlocks.join('\n\n').trim(),
    contentHtml: htmlBlocks.join('\n').trim(),
    plainText: plainChunks.join('\n\n').slice(0, 8000).trim(),
    firstImg,
    paragraphCount,
    wordCount,
  };
}

function isBotOrPaywallStub(html, plainText, wordCount) {
  const head = html.slice(0, 12_000);
  if (/Just a moment\.\.\.|cf-browser-verification|Attention Required! \| Cloudflare|Enable JavaScript and cookies to continue/i.test(head)) {
    return true;
  }
  if (/Access Denied|403 Forbidden|404 Not Found|Page Not Found/i.test(head) && wordCount < 500) {
    return true;
  }
  if (/Member-only story|Continue reading on Medium/i.test(html) && wordCount < 650) {
    return true;
  }
  if (!plainText || wordCount < MIN_ARTICLE_WORDS) return true;
  return false;
}

// ---------- Network Fetching + Wayback Fallback ----------

async function fetchHtmlCapped(targetUrl, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!res.ok) return { ok: false, status: res.status, html: '', finalUrl: res.url || targetUrl };
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.includes('text/html') && !ct.includes('application/xhtml') && !ct.includes('text/plain')) {
      return { ok: false, status: 415, html: '', finalUrl: res.url || targetUrl };
    }
    const reader = res.body?.getReader();
    if (!reader) {
      const text = (await res.text()).slice(0, MAX_HTML_BYTES);
      return { ok: true, status: res.status, html: text, finalUrl: res.url || targetUrl };
    }
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
      if (total >= MAX_HTML_BYTES) {
        try {
          await reader.cancel();
        } catch {}
        break;
      }
    }
    const merged = new Uint8Array(Math.min(total, MAX_HTML_BYTES));
    let off = 0;
    for (const c of chunks) {
      const slice = c.subarray(0, Math.min(c.byteLength, merged.byteLength - off));
      merged.set(slice, off);
      off += slice.byteLength;
      if (off >= merged.byteLength) break;
    }
    const html = new TextDecoder('utf-8', { fatal: false }).decode(merged);
    return { ok: true, status: res.status, html, finalUrl: res.url || targetUrl };
  } catch {
    return { ok: false, status: 0, html: '', finalUrl: targetUrl };
  } finally {
    clearTimeout(timer);
  }
}

async function lookupWaybackUrl(originalUrl) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5_500);
  try {
    const api = `https://archive.org/wayback/available?url=${encodeURIComponent(originalUrl)}`;
    const res = await fetch(api, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) return '';
    const data = await res.json();
    const snap = data?.archived_snapshots?.closest;
    if (snap?.available && typeof snap.url === 'string') {
      return snap.url.replace(/^http:\/\//i, 'https://');
    }
    return '';
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function crawlCandidate(cand) {
  let res = await fetchHtmlCapped(cand.url);
  if (!res.ok && cand.url.startsWith('http://')) {
    res = await fetchHtmlCapped(cand.url.replace(/^http:\/\//i, 'https://'));
  }

  let archivedViaWayback = false;
  let extracted = null;
  let pageTitle = '';

  const tryParse = (fetched, viaWb) => {
    if (!fetched.ok || !fetched.html) return null;
    const baseForRel = viaWb ? cand.url : fetched.finalUrl;
    const pTitle = extractPageTitle(fetched.html) || cand.curatedTitle;
    const ext = extractArticleStructured(fetched.html, baseForRel, pTitle);
    if (ext.paragraphCount < 3 || isBotOrPaywallStub(fetched.html, ext.plainText, ext.wordCount)) {
      return null;
    }
    return { ext, pTitle, baseForRel, fetched };
  };

  let good = tryParse(res, false);

  // Try Wayback Machine snapshot if live fetch failed OR moved to a paywall/404 stub!
  if (!good) {
    const wbUrl = await lookupWaybackUrl(cand.url);
    if (wbUrl) {
      const wbRes = await fetchHtmlCapped(wbUrl, 8_000);
      good = tryParse(wbRes, true);
      if (good) archivedViaWayback = true;
    }
  }

  if (!good) return null;

  extracted = good.ext;
  pageTitle = good.pTitle;
  const html = good.fetched.html;
  const finalUrl = archivedViaWayback ? good.fetched.finalUrl : good.fetched.finalUrl || cand.url;
  const baseForRel = good.baseForRel;

  const byline = extractMeta(html, ['author', 'article:author', 'twitter:creator', 'og:site_name']);
  const publishedAt = extractMeta(html, ['article:published_time', 'og:published_time', 'date', 'pubdate'])?.slice(0, 10);
  const metaDesc = extractMeta(html, ['og:description', 'description', 'twitter:description']);
  const rawOgImg = extractMeta(html, ['og:image', 'og:image:secure_url', 'twitter:image', 'twitter:image:src']);
  const ogImg = resolveAbsHttpUrl(rawOgImg, baseForRel);
  const image = (ogImg && ogImg.startsWith('https://') ? ogImg : '') || extracted.firstImg || '';
  const readingMinutes = Math.max(2, Math.round(extracted.wordCount / 220));

  const displayTitle = cand.curatedTitle.length >= 8 ? cand.curatedTitle : pageTitle;

  const previewPayload = {
    ok: true,
    url: cand.url,
    finalUrl,
    domain: cand.host,
    kind: 'article',
    title: pageTitle || displayTitle,
    ...(byline ? { byline: byline.slice(0, 120) } : {}),
    ...(publishedAt && /^\d{4}-\d{2}-\d{2}$/.test(publishedAt) ? { publishedAt } : {}),
    readingMinutes,
    ...(image ? { image } : {}),
    excerpt: (metaDesc || extracted.plainText).slice(0, 280),
    contentHtml: extracted.contentHtml,
    plainText: extracted.plainText,
    ...(archivedViaWayback ? { archivedViaWayback: true } : {}),
  };

  const sourceLabel = pageTitle && pageTitle.toLowerCase() !== displayTitle.toLowerCase()
    ? `${cand.host} — ${pageTitle}`
    : cand.host;

  const mdHeader = [
    `# ${displayTitle}`,
    '',
    `> **Original Source:** [${sourceLabel.replace(/\[/g, '\\[').replace(/\]/g, '\\]')}](${cand.url}) · *Section: ${cand.sectionLabel}* · *~${readingMinutes} min read (${extracted.wordCount.toLocaleString()} words)*${archivedViaWayback ? ' · *Archived Snapshot*' : ''}`,
    '',
  ].join('\n');

  let fullMarkdown = `${mdHeader}\n${extracted.mdBody}\n`;
  // Guarantee well below splitMarkdown thresholds (100_000 bytes / 1500 lines)
  if (Buffer.byteLength(fullMarkdown, 'utf8') > 90_000) {
    fullMarkdown = fullMarkdown.slice(0, 88_000);
    const lastBreak = fullMarkdown.lastIndexOf('\n\n');
    if (lastBreak > 20_000) fullMarkdown = `${fullMarkdown.slice(0, lastBreak)}\n`;
  }

  return {
    cand,
    displayTitle,
    pageTitle,
    wordCount: extracted.wordCount,
    readingMinutes,
    archivedViaWayback,
    fullMarkdown,
    previewPayload,
  };
}

// ---------- Cloudflare R2 REST Helpers (In-Memory OAuth Token Only) ----------

function resolveWranglerConfigPaths() {
  const paths = [];
  if (process.env.APPDATA) {
    paths.push(path.join(process.env.APPDATA, 'xdg.config', '.wrangler', 'config', 'default.toml'));
  }
  const home = os.homedir();
  paths.push(
    path.join(home, '.wrangler', 'config', 'default.toml'),
    path.join(home, '.config', '.wrangler', 'config', 'default.toml'),
  );
  return paths;
}

function readWranglerTokenInMemory() {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN.trim();
  for (const p of resolveWranglerConfigPaths()) {
    if (!fs.existsSync(p)) continue;
    const raw = fs.readFileSync(p, 'utf8');
    const m = raw.match(/^\s*oauth_token\s*=\s*"([^"]+)"/m);
    if (m?.[1]) return m[1].trim();
  }
  throw new Error('Wrangler OAuth token not found in default.toml');
}

async function refreshWranglerToken() {
  const wranglerJs = path.join(CLOUD_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  try {
    if (fs.existsSync(wranglerJs)) {
      await execFileAsync(process.execPath, [wranglerJs, 'whoami'], { cwd: CLOUD_DIR, windowsHide: true, timeout: 25_000 });
    }
  } catch {}
  return readWranglerTokenInMemory();
}

const encodeR2Key = (key) => key.split('/').map((s) => encodeURIComponent(s)).join('/');

async function r2GetJson(key, tokenRef) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${BUCKET_NAME}/objects/${encodeR2Key(key)}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${tokenRef.token}` },
    });
    if (res.status === 401 || res.status === 403) {
      tokenRef.token = await refreshWranglerToken();
      continue;
    }
    if (!res.ok) throw new Error(`R2 GET ${key} failed with HTTP ${res.status}`);
    return await res.json();
  }
  throw new Error(`R2 GET ${key} exhausted retries`);
}

async function r2PutBuffer(key, buf, contentType, tokenRef) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${BUCKET_NAME}/objects/${encodeR2Key(key)}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${tokenRef.token}`,
          'Content-Type': contentType,
        },
        body: buf,
      });
      if (res.status === 401 || res.status === 403) {
        tokenRef.token = await refreshWranglerToken();
        continue;
      }
      if (res.ok) return;
      if (attempt === 3) throw new Error(`R2 PUT ${key} failed HTTP ${res.status}`);
    } catch (err) {
      if (attempt === 3) throw err;
    }
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
}

// ---------- Main Execution ----------

async function main() {
  const t0 = Date.now();
  if (!fs.existsSync(README_PATH)) {
    throw new Error(`Missing ${README_PATH}`);
  }

  const readmeMd = fs.readFileSync(README_PATH, 'utf8');
  const allCandidates = parseReadmeCandidates(readmeMd);
  const queue = selectBalancedCandidateQueue(allCandidates, MAX_CANDIDATES_TO_TRY);
  console.log(
    `[awesome-scalability] Parsed ${allCandidates.length} article links across README.md; queued top ${queue.length} balanced candidates...`,
  );

  const accepted = [];
  let cursor = 0;
  let tried = 0;

  async function worker() {
    while (true) {
      if (accepted.length >= TARGET_ARTICLES) return;
      const idx = cursor++;
      if (idx >= queue.length) return;
      const cand = queue[idx];
      const hit = await crawlCandidate(cand);
      tried++;
      if (hit && accepted.length < TARGET_ARTICLES + CRAWL_CONCURRENCY) {
        accepted.push(hit);
        if (accepted.length % 15 === 0) {
          console.log(
            `  ... extracted ${accepted.length} full-text articles (tried ${tried}/${queue.length}, latest: [${hit.cand.sectionFolder}] ${hit.displayTitle.slice(0, 52)})`,
          );
        }
      }
    }
  }

  await Promise.all(Array.from({ length: CRAWL_CONCURRENCY }, () => worker()));

  if (accepted.length < 80) {
    throw new Error(`Expected >= 80 full-text articles, only extracted ${accepted.length}`);
  }

  // Sort deterministically by section folder then original README appearance order
  const candOrder = new Map(allCandidates.map((c, i) => [c.normUrl, i]));
  accepted.sort((a, b) => {
    const s = a.cand.sectionFolder.localeCompare(b.cand.sectionFolder);
    if (s !== 0) return s;
    return (candOrder.get(a.cand.normUrl) ?? 0) - (candOrder.get(b.cand.normUrl) ?? 0);
  });

  // Clean and write local Markdown chapters + preview JSONs
  fs.rmSync(ARTICLES_DIR, { recursive: true, force: true });
  fs.mkdirSync(ARTICLES_DIR, { recursive: true });
  fs.mkdirSync(PREVIEWS_OUT_DIR, { recursive: true });

  const perSectionCounts = new Map();
  const usedSlugsBySec = new Map();
  const previewUploadTasks = new Map(); // r2Key -> localPath
  let totalWords = 0;
  let waybackCount = 0;

  for (const item of accepted) {
    const sec = item.cand.sectionFolder;
    const secIdx = (perSectionCounts.get(sec) || 0) + 1;
    perSectionCounts.set(sec, secIdx);

    if (!usedSlugsBySec.has(sec)) usedSlugsBySec.set(sec, new Set());
    const used = usedSlugsBySec.get(sec);

    const prefix = String(secIdx).padStart(2, '0');
    let baseSlug = `${prefix}-${slugify(item.displayTitle, 60)}`;
    if (used.has(baseSlug)) baseSlug = `${baseSlug}-${secIdx}`;
    used.add(baseSlug);

    const secDir = path.join(ARTICLES_DIR, sec);
    fs.mkdirSync(secDir, { recursive: true });
    const mdPath = path.join(secDir, `${baseSlug}.md`);
    fs.writeFileSync(mdPath, item.fullMarkdown, 'utf8');

    totalWords += item.wordCount;
    if (item.archivedViaWayback) waybackCount++;

    // Write preview JSON keyed by original README URL hash (and finalUrl hash if redirected cleanly)
    const hashes = new Set([sha256Hex(item.cand.normUrl)]);
    if (item.previewPayload.finalUrl && !item.previewPayload.finalUrl.includes('web.archive.org')) {
      const fu = validatePublicUrl(item.previewPayload.finalUrl);
      if (fu) hashes.add(sha256Hex(normalizeUrlForCache(fu)));
    }
    const previewJsonStr = JSON.stringify(item.previewPayload);
    for (const h of hashes) {
      const pFile = path.join(PREVIEWS_OUT_DIR, `${h}.json`);
      fs.writeFileSync(pFile, previewJsonStr, 'utf8');
      previewUploadTasks.set(`previews/${h}.json`, pFile);
    }
  }

  console.log(
    `[awesome-scalability] Wrote ${accepted.length} full-text Markdown chapters (${totalWords.toLocaleString()} words, ${waybackCount} via Wayback) & ${previewUploadTasks.size} preview JSONs.`,
  );
  for (const [sec, cnt] of [...perSectionCounts.entries()].sort()) {
    console.log(`  - ${sec}: ${cnt} chapters`);
  }

  const anthologyIndexLines = [
    '# Full-Text Engineering Anthology',
    '',
    `> **${accepted.length} Full-Text Distributed Systems & Scalability Engineering Articles** · *${totalWords.toLocaleString()} words across ${perSectionCounts.size} canonical engineering domains, curated from \`awesome-scalability\` for offline & inline reading.*`,
    '',
    '## Sections in This Anthology',
    '',
    ...[...perSectionCounts.entries()].sort().map(([sec, cnt], idx) => `${idx + 1}. **${sec}** (${cnt} chapters)`),
    '',
  ];
  fs.writeFileSync(path.join(ARTICLES_DIR, 'README.md'), anthologyIndexLines.join('\n'), 'utf8');

  // Invalidate ONLY `awesome-scalability` cached doc_sources/docs in `data/index.db` (NEVER touching `data/user.db`!)
  if (fs.existsSync(INDEX_DB_PATH)) {
    const resolvedIdx = path.resolve(INDEX_DB_PATH);
    if (!resolvedIdx.endsWith(path.join('data', 'index.db'))) {
      throw new Error(`Safety check failed for index.db path: ${resolvedIdx}`);
    }
    const db = new DatabaseSync(resolvedIdx);
    try {
      db.prepare('DELETE FROM docs WHERE source_id = ?').run('awesome-scalability');
      db.prepare('DELETE FROM doc_sources WHERE source_id = ?').run('awesome-scalability');
      console.log(`[awesome-scalability] Cleared stale doc_sources cache for 'awesome-scalability' in data/index.db.`);
    } finally {
      db.close();
    }
  }

  // Run `node cloud/scripts/export-content.mjs --sources=awesome-scalability`
  console.log(`[awesome-scalability] Running export-content.mjs --sources=awesome-scalability...`);
  const exportScript = path.join(CLOUD_DIR, 'scripts', 'export-content.mjs');
  const { stdout, stderr } = await execFileAsync(
    process.execPath,
    [exportScript, '--sources=awesome-scalability'],
    { cwd: ROOT_DIR, maxBuffer: 32 * 1024 * 1024, timeout: 300_000 },
  );
  if (stdout.trim()) console.log(stdout.trim());
  if (stderr.trim()) console.error(stderr.trim());

  // Verify generated TOC & Packs
  const tocLocalPath = path.join(R2_OUT_DIR, 'meta', 'toc', 'awesome-scalability.json');
  const packsLocalDir = path.join(R2_OUT_DIR, 'packs', 'awesome-scalability');
  if (!fs.existsSync(tocLocalPath)) throw new Error(`Missing generated TOC at ${tocLocalPath}`);
  const tocJson = JSON.parse(fs.readFileSync(tocLocalPath, 'utf8'));
  const docCount = Array.isArray(tocJson.docs) ? tocJson.docs.length : 0;
  const firstDocPath = tocJson.docs?.[0]?.path ?? 'README.md';
  if (docCount < accepted.length + 1) {
    throw new Error(`Expected TOC docs >= ${accepted.length + 1}, got ${docCount}`);
  }
  const packFiles = fs.readdirSync(packsLocalDir).filter((f) => f.endsWith('.json'));
  console.log(
    `[awesome-scalability] Export verified: ${docCount} total docs in TOC (firstDocPath=${firstDocPath}), ${packFiles.length} pack file(s).`,
  );

  // Fetch live `meta/catalog.json` from R2, verify 244 sources & 52 problems, patch ONLY `awesome-scalability`
  const tokenRef = { token: await refreshWranglerToken() };
  const liveCatalog = await r2GetJson('meta/catalog.json', tokenRef);
  if (!Array.isArray(liveCatalog.sources) || liveCatalog.sources.length !== 244) {
    throw new Error(`Safety abort: live catalog.sources.length=${liveCatalog.sources?.length} (expected 244)`);
  }
  if (!Array.isArray(liveCatalog.problems) || liveCatalog.problems.length !== 52) {
    throw new Error(`Safety abort: live catalog.problems.length=${liveCatalog.problems?.length} (expected 52)`);
  }
  const targetEntry = liveCatalog.sources.find((s) => s.id === 'awesome-scalability');
  if (!targetEntry) throw new Error(`awesome-scalability not found in live meta/catalog.json`);
  const prevDocCount = targetEntry.docCount;
  targetEntry.docCount = docCount;
  targetEntry.firstDocPath = firstDocPath;

  const catalogLocalPath = path.join(R2_OUT_DIR, 'meta', 'catalog.json');
  fs.mkdirSync(path.dirname(catalogLocalPath), { recursive: true });
  fs.writeFileSync(catalogLocalPath, JSON.stringify(liveCatalog), 'utf8');
  console.log(
    `[awesome-scalability] Patched meta/catalog.json: awesome-scalability docCount ${prevDocCount} -> ${docCount} (all 244 sources & 52 problems intact).`,
  );

  // Assemble exact upload list (ONLY awesome-scalability TOC, awesome-scalability packs, patched catalog, and previews)
  const uploads = [];
  uploads.push({ key: 'meta/toc/awesome-scalability.json', localPath: tocLocalPath });
  for (const pf of packFiles) {
    uploads.push({ key: `packs/awesome-scalability/${pf}`, localPath: path.join(packsLocalDir, pf) });
  }
  uploads.push({ key: 'meta/catalog.json', localPath: catalogLocalPath });
  for (const [key, localPath] of previewUploadTasks.entries()) {
    uploads.push({ key, localPath });
  }

  console.log(`[awesome-scalability] Uploading ${uploads.length} JSON objects to R2 '${BUCKET_NAME}' (concurrency=${UPLOAD_CONCURRENCY})...`);
  let upIdx = 0;
  let upDone = 0;
  async function uploadWorker() {
    while (true) {
      const i = upIdx++;
      if (i >= uploads.length) return;
      const u = uploads[i];
      const buf = fs.readFileSync(u.localPath);
      await r2PutBuffer(u.key, buf, 'application/json; charset=utf-8', tokenRef);
      upDone++;
    }
  }
  await Promise.all(Array.from({ length: UPLOAD_CONCURRENCY }, () => uploadWorker()));

  // Round-trip GET verification from remote R2
  const verifyToc = await r2GetJson('meta/toc/awesome-scalability.json', tokenRef);
  const verifyCatalog = await r2GetJson('meta/catalog.json', tokenRef);
  const verifyPack = await r2GetJson(`packs/awesome-scalability/${packFiles[0]}`, tokenRef);
  const firstPreviewKey = [...previewUploadTasks.keys()][0];
  const verifyPreview = await r2GetJson(firstPreviewKey, tokenRef);

  const catEntry = verifyCatalog.sources.find((s) => s.id === 'awesome-scalability');
  if (
    verifyToc.docs?.length !== docCount ||
    verifyCatalog.sources?.length !== 244 ||
    verifyCatalog.problems?.length !== 52 ||
    catEntry?.docCount !== docCount ||
    !verifyPack ||
    typeof verifyPack !== 'object' ||
    !verifyPreview?.ok
  ) {
    throw new Error('Round-trip R2 verification failed!');
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `[awesome-scalability] SUCCESS in ${elapsed}s! Live R2 verified: TOC=${verifyToc.docs.length} docs, Packs=${packFiles.length}, Previews=${previewUploadTasks.size}, Catalog=244 sources / 52 problems (awesome-scalability docCount=${catEntry.docCount}).`,
  );
}

main().catch((err) => {
  console.error('[awesome-scalability] FATAL:', err);
  process.exit(1);
});

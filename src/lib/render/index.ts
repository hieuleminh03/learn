import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Root as HastRoot } from 'hast';
import { assetsStamp } from '../assets';
import { getDoc, getNeighbors, resolveDocFile, splitDocPath, type ResolvedDoc } from '../docs';
import { adapterFor, type AnchorTarget } from '../docs/adapters';
import { realFileWithin } from '../docs/contain';
import { codeLang, isMarkdownFamily, readerFormat } from '../docs/formats';
import { partText } from '../docs/split';
import { DATA_DIR } from '../paths';
import { getLock, getSource, lockStamp, sourceRoots } from '../registry';
import type { DocFormat, RenderedDoc, Source } from '../types';
import { asciidocToHast } from './asciidoc';
import { renderCode, renderText } from './code';
import { decodeHtml, htmlToHast } from './html';
import { remoteImages, type LinkContext } from './links';
import { prepareMdx } from './mdx';
import { notebookToHast } from './notebook';
import { cleanHast, finishHast, markdownToHast, normalizeFences, sectionsOf, type Body, type Section } from './pipeline';
import { prepareQmd } from './quarto';
import { rstToMarkdown } from './rst';

/** Bump when rendered HTML changes, to invalidate the disk cache. */
export const RENDERER_VERSION = 20;

const CACHE_DIR = path.join(DATA_DIR, 'cache');
const CACHE_MAX_BYTES = 1024 ** 3;
const LRU_MAX = 64;
const lru = new Map<string, Body>();
const inflight = new Map<string, Promise<Body>>();

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ---------- disk cache (LRU by mtime, capped at 1 GB) ----------

let diskBytes: number | null = null;

function diskFile(key: string): string {
  return path.join(CACHE_DIR, `${crypto.createHash('sha1').update(key).digest('hex')}.json`);
}

/** Deletes least-recently-used cache files (reads touch mtime) until the cache is under 90% of the cap. */
function evict(): void {
  const files = fs
    .readdirSync(CACHE_DIR)
    .map((f) => {
      const p = path.join(CACHE_DIR, f);
      const st = fs.statSync(p);
      return { p, size: st.size, mtime: st.mtimeMs };
    })
    .sort((a, b) => a.mtime - b.mtime);
  let total = files.reduce((n, f) => n + f.size, 0);
  for (const f of files) {
    if (total <= CACHE_MAX_BYTES * 0.9) break;
    fs.rmSync(f.p, { force: true });
    total -= f.size;
  }
  diskBytes = total;
}

function diskRead(file: string): Body | null {
  try {
    const body = JSON.parse(fs.readFileSync(file, 'utf8')) as Body;
    const now = new Date();
    fs.utimesSync(file, now, now);
    return body;
  } catch {
    return null;
  }
}

function diskWrite(file: string, body: Body): void {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const data = JSON.stringify(body);
  fs.writeFileSync(file, data);
  if (diskBytes === null) diskBytes = fs.readdirSync(CACHE_DIR).reduce((n, f) => n + fs.statSync(path.join(CACHE_DIR, f)).size, 0);
  else diskBytes += Buffer.byteLength(data);
  if (diskBytes > CACHE_MAX_BYTES) evict();
}

async function cached(key: string, make: () => Promise<Body>): Promise<Body> {
  const hit = lru.get(key);
  if (hit) {
    lru.delete(key);
    lru.set(key, hit);
    return hit;
  }
  const running = inflight.get(key);
  if (running) return running;
  const p = (async () => {
    const file = diskFile(key);
    let body = diskRead(file);
    if (!body) {
      body = await make();
      diskWrite(file, body);
    }
    lru.set(key, body);
    if (lru.size > LRU_MAX) lru.delete(lru.keys().next().value!);
    return body;
  })();
  inflight.set(key, p);
  try {
    return await p;
  } finally {
    inflight.delete(key);
  }
}

// ---------- per-source link data ----------

interface SiteData {
  stamp: string;
  /** Normalized original URL -> source-relative path (saved pages). */
  urls: Map<string, string>;
  /** Source-relative path -> URL it was saved from. */
  pageUrl: Map<string, string>;
  anchors: Map<string, AnchorTarget> | undefined;
}
const sites = new Map<string, SiteData>();

/** host + path without protocol, query, `index.html`, `.md` or trailing slash. */
function normUrl(u: URL): string {
  let p = u.pathname;
  try {
    p = decodeURI(p);
  } catch {
    // Malformed escapes (`caf%E9`, `50%-off`): compare the raw path.
  }
  return u.host.toLowerCase() + p.replace(/\/index\.html?$/i, '/').replace(/\.md$/i, '').replace(/\/$/, '');
}

function siteData(src: Source): SiteData {
  const stamp = lockStamp(src.id);
  const hit = sites.get(src.id);
  if (hit?.stamp === stamp) return hit;
  const urls = new Map<string, string>();
  const pageUrl = new Map<string, string>();
  if (src.kind === 'index' || src.kind === 'md-sitemap') {
    const prefixes = [`web/${src.id}/`, `files/${src.id}/`];
    for (const item of getLock(src.id)?.items ?? []) {
      const prefix = prefixes.find((p) => item.path.startsWith(p));
      if (!prefix) continue;
      const rel = item.path.slice(prefix.length);
      for (const u of [item.url, item.final_url]) {
        if (!u) continue;
        try {
          urls.set(normUrl(new URL(u)), rel);
        } catch {}
      }
      pageUrl.set(rel, item.final_url ?? item.url);
    }
  }
  const adapter = adapterFor(src);
  const root = sourceRoots(src)[0];
  const anchors = adapter.anchors && root ? adapter.anchors(src, root) : undefined;
  const data = { stamp, urls, pageUrl, anchors };
  sites.set(src.id, data);
  return data;
}

function linkContext(src: Source, docPath: string, r: ResolvedDoc): LinkContext {
  const adapter = adapterFor(src);
  const site = siteData(src);
  const root = sourceRoots(src)[0] ?? '';
  return {
    src,
    file: r.file,
    docPath,
    split: r.split,
    baseUrl: site.pageUrl.get(r.file),
    siteBase: adapter.siteBase,
    urlToPath: (u) => adapter.urlToPath?.(u, root) ?? site.urls.get(normUrl(u)) ?? null,
    assetUrl: adapter.assetUrl,
    anchors: site.anchors,
  };
}

// ---------- formats ----------

type Prepared = { tree: HastRoot; fmTitle: string | null; isPart: boolean } | { code: string; lang: string };

/** A doc as a hast tree (before sanitizing), with adapter fixes applied; code and text files stay raw. */
async function prepare(src: Source, r: ResolvedDoc): Promise<Prepared> {
  const adapter = adapterFor(src);
  const root = sourceRoots(src)[0] ?? '';
  const read = () => fs.readFileSync(r.abs, 'utf8');
  if (adapter.loadMarkdown) {
    const md = adapter.loadMarkdown(src, r.file, root);
    if (md !== null) {
      const text = adapter.preprocess ? adapter.preprocess(md, { src, file: r.file, format: 'md', root }) : md;
      const { tree, fmTitle } = await markdownToHast(normalizeFences(text));
      return { tree, fmTitle, isPart: false };
    }
  }
  if (isMarkdownFamily(r.format) || r.format === 'rst') {
    let text = r.split && r.part ? partText(r.split, r.part) : read();
    if (r.format === 'rst') text = rstToMarkdown(text);
    if (adapter.preprocess) text = adapter.preprocess(text, { src, file: r.file, format: r.format, root });
    if (r.format === 'mdx') text = prepareMdx(text);
    if (r.format === 'qmd') text = prepareQmd(text, siteData(src).anchors);
    const { tree, fmTitle } = await markdownToHast(normalizeFences(text));
    return { tree, fmTitle, isPart: !!r.part && r.part.title !== '' };
  }
  if (r.format === 'ipynb') return { tree: await notebookToHast(read()), fmTitle: null, isPart: false };
  if (r.format === 'html') return { tree: htmlToHast(decodeHtml(fs.readFileSync(r.abs)), adapter.html), fmTitle: null, isPart: false };
  if (r.format === 'asciidoc') {
    const srcRoot = sourceRoots(src).find((d) => realFileWithin(d, r.abs)) ?? root;
    return { tree: await asciidocToHast(read(), r.abs, srcRoot), fmTitle: null, isPart: false };
  }
  return { code: read(), lang: codeLang(r.file) ?? 'text' };
}

async function renderBody(src: Source, docPath: string, r: ResolvedDoc): Promise<Body> {
  const p = await prepare(src, r);
  if ('code' in p) return p.lang === 'text' ? renderText(p.code) : renderCode(p.code, p.lang);
  return finishHast(p.tree, linkContext(src, docPath, r), p.isPart, p.fmTitle, getDoc(src.id, docPath)?.title);
}

function resolve(sourceId: string, docPath: string): { src: Source; r: ResolvedDoc; format: DocFormat } | null {
  const src = getSource(sourceId);
  if (!src || src.kind === 'link') return null;
  const format: DocFormat | null = getDoc(sourceId, docPath)?.format ?? readerFormat(splitDocPath(docPath).file);
  const r = format ? resolveDocFile(src, docPath, format) : null;
  return r && format ? { src, r, format } : null;
}

/**
 * Renders any readable file of a source (registered doc or not; virtual docs included).
 * Returns null when the source, file or format is unknown. Bodies are cached in memory and in `data/cache`
 * (LRU, 1 GB), keyed by path, size, mtime, lock and RENDERER_VERSION.
 */
export async function renderDoc(sourceId: string, docPath: string): Promise<RenderedDoc | null> {
  const found = resolve(sourceId, docPath);
  if (!found) return null;
  const { src, r, format } = found;
  const doc = getDoc(sourceId, docPath);
  const { prev, next } = getNeighbors(sourceId, docPath);
  const nav = {
    ...(prev ? { prev: { path: prev.path, title: prev.title } } : {}),
    ...(next ? { next: { path: next.path, title: next.title } } : {}),
  };
  const fallbackTitle = doc?.title ?? path.posix.basename(r.file);
  const meta = (render: RenderedDoc['meta']['render']) => ({ format, updated: src.provenance.commit_date ?? src.provenance.retrieved_at, render });
  if (format === 'pdf') return { html: '', title: fallbackTitle, headings: [], words: 0, ...nav, meta: meta('pdf') };

  const st = fs.statSync(r.abs);
  // The image mirror map is part of the key: a mirror run switches images to their local copies.
  const key = [RENDERER_VERSION, sourceId, docPath, st.size, st.mtimeMs, lockStamp(sourceId), assetsStamp()].join('|');
  try {
    const body = await cached(key, () => renderBody(src, docPath, r));
    // Registry titles come from the TOC (book's own labels), so they win over the page heading.
    return { ...body, title: doc?.title ?? body.title ?? fallbackTitle, ...nav, meta: meta('ok') };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { html: `<pre class="render-error">${escapeHtml(msg)}</pre>`, title: fallbackTitle, headings: [], words: 0, ...nav, meta: meta('error') };
  }
}

/** Remote image URLs a doc would load (before mirroring); empty for PDFs, code and unknown docs. */
export async function docRemoteImages(sourceId: string, docPath: string): Promise<string[]> {
  const found = resolve(sourceId, docPath);
  if (!found || found.format === 'pdf') return [];
  const p = await prepare(found.src, found.r);
  if ('code' in p) return [];
  const { tree } = await cleanHast(p.tree, p.isPart, p.fmTitle);
  return remoteImages(tree, linkContext(found.src, docPath, found.r));
}

/** Title and h1–h3 sections of a doc as plain text, for the search index; null for PDFs, code and unknown docs. */
export async function docSections(sourceId: string, docPath: string): Promise<{ title: string | null; sections: Section[] } | null> {
  const found = resolve(sourceId, docPath);
  if (!found || found.format === 'pdf') return null;
  const p = await prepare(found.src, found.r);
  if ('code' in p) return found.format === 'text' ? { title: null, sections: [{ heading: '', anchor: '', text: p.code }] } : null;
  return sectionsOf(p.tree, p.isPart, p.fmTitle, getDoc(sourceId, docPath)?.title);
}

/**
 * Renders a markdown fragment as if it were part of `file` in the source (links and images resolve
 * relative to it). Used for problem prompts and reveal sections.
 */
export async function renderFragment(sourceId: string, file: string, markdown: string): Promise<Body | null> {
  const src = getSource(sourceId);
  const r = src ? resolveDocFile(src, file, readerFormat(file)) : null;
  if (!src || !r) return null;
  const adapter = adapterFor(src);
  let text = adapter.preprocess ? adapter.preprocess(markdown, { src, file: r.file, format: r.format, root: sourceRoots(src)[0] ?? '' }) : markdown;
  if (r.format === 'mdx') text = prepareMdx(text);
  const { tree } = await markdownToHast(normalizeFences(text));
  return finishHast(tree, linkContext(src, file, { ...r, split: null, part: null }), false);
}

/** Renders arbitrary markdown (e.g. practice editor preview) through the sanitized pipeline, keeping leading headings. */
export async function renderMarkdownPreview(markdown: string): Promise<string> {
  const { tree } = await markdownToHast(normalizeFences(markdown));
  return (await finishHast(tree, null, false, null, undefined, true)).html;
}

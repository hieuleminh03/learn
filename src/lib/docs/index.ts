import fs from 'node:fs';
import path from 'node:path';
import { filesVersion, indexDb } from '../indexdb';
import { getLock, getSource, lockStamp, sourceRoots } from '../registry';
import type { DocFormat, DocRef, Source, TocNode } from '../types';
import { adapterFor, type TocSpec } from './adapters';
import { realFileWithin } from './contain';
import { docFormat, isMarkdownFamily } from './formats';
import { decodeEntities, markdownTitle, markdownWords, stripFrontmatter, stripTags, textMeta } from './meta';
import { partText, splitMarkdown, type Split, type SplitPart } from './split';
import { dropBuiltOutputs, walkDocs } from './walk';

/** Bump when doc listing, ordering or titles change, so persisted registries rebuild. */
const ADAPTER_VERSION = 16;

/** Sources with more docs than this never ship their whole TOC in a page; use getTocSlice. */
export const TOC_FULL_LIMIT = 400;

interface SourceDocs {
  stamp: string;
  docs: DocRef[];
  byPath: Map<string, DocRef>;
  toc: TocNode[];
  /** `files_version` of the search index when PDF page counts were filled in. */
  pagesVersion: string;
  /** When saving it to index.db last failed (0: saved); served from memory meanwhile. */
  unsavedAt: number;
}

const mem = new Map<string, SourceDocs>();
const SAVE_RETRY_MS = 30_000;
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const README = /^(readme|index)\.(md|markdown|mdx|qmd|ipynb|rst|adoc|asc)$/i;

// ---------- file resolution ----------

/**
 * Real path of an existing file at `rel` (posix, relative to the source root), or null. Symlinks are
 * resolved and must stay inside the source directory.
 */
export function resolveFile(src: Source, rel: string): string | null {
  for (const root of sourceRoots(src)) {
    const abs = path.resolve(root, ...rel.split('/'));
    if (!abs.startsWith(root + path.sep)) continue;
    const real = realFileWithin(root, abs);
    if (real) return real;
  }
  return null;
}

/** `README.md#slug` -> file `README.md`, fragment `slug`. */
export function splitDocPath(p: string): { file: string; fragment: string | null } {
  const slash = p.lastIndexOf('/');
  const hash = p.indexOf('#', slash + 1);
  return hash === -1 ? { file: p, fragment: null } : { file: p.slice(0, hash), fragment: p.slice(hash + 1) };
}

const splitCache = new Map<string, { key: string; split: Split | null }>();

/** Split plan of a markdown file (cached by size and mtime), or null when it is one doc. */
export function getSplit(abs: string): Split | null {
  const fmt = docFormat(abs);
  if (!fmt || !isMarkdownFamily(fmt)) return null;
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    return null;
  }
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = splitCache.get(abs);
  if (hit?.key === key) {
    splitCache.delete(abs);
    splitCache.set(abs, hit);
    return hit.split;
  }
  const split = splitMarkdown(path.basename(abs), fs.readFileSync(abs, 'utf8'));
  splitCache.set(abs, { key, split });
  if (splitCache.size > 24) splitCache.delete(splitCache.keys().next().value!);
  return split;
}

export interface ResolvedDoc {
  abs: string;
  file: string;
  format: DocFormat;
  split: Split | null;
  part: SplitPart | null;
}

/**
 * Maps a doc path (possibly virtual) to its file. Part paths inside a Split are relative to the file's
 * basename; `part.path` there is rewritten to the full doc path by the caller.
 */
export function resolveDocFile(src: Source, docPath: string, format: DocFormat | null): ResolvedDoc | null {
  const direct = resolveFile(src, docPath);
  if (direct && format) {
    const split = isMarkdownFamily(format) ? getSplit(direct) : null;
    return { abs: direct, file: docPath, format, split, part: split ? split.parts[0]! : null };
  }
  const { file, fragment } = splitDocPath(docPath);
  const fmt = docFormat(file);
  if (fragment === null || !fmt || !isMarkdownFamily(fmt)) return null;
  const abs = resolveFile(src, file);
  const split = abs ? getSplit(abs) : null;
  const base = path.posix.basename(file);
  const part = split?.parts.find((p) => p.path === `${base}#${fragment}`);
  return abs && split && part ? { abs, file, format: fmt, split, part } : null;
}

// ---------- ordering ----------

function comparePaths(a: string, b: string): number {
  const A = a.split('/');
  const B = b.split('/');
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    if (A[i] === B[i]) continue;
    const ra = i === A.length - 1 && README.test(A[i]!);
    const rb = i === B.length - 1 && README.test(B[i]!);
    if (ra !== rb) return ra ? -1 : 1;
    return collator.compare(A[i]!, B[i]!) || (A[i]! < B[i]! ? -1 : 1);
  }
  return A.length - B.length;
}

/** Doc paths a README links to, in link order. */
function readmeLinks(root: string, readme: string, docs: Set<string>): string[] {
  let text: string;
  try {
    text = fs.readFileSync(path.join(root, readme), 'utf8');
  } catch {
    return [];
  }
  const dir = path.posix.dirname(readme);
  const out: string[] = [];
  const re = /\]\(\s*<?([^)\s>]+)|href\s*=\s*["']([^"']+)["']|^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)/gm;
  for (const m of text.matchAll(re)) {
    let t = (m[1] ?? m[2] ?? m[3] ?? '').replace(/[?#].*$/, '');
    if (!t || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('//')) continue;
    try {
      t = decodeURIComponent(t);
    } catch {}
    t = t.startsWith('/') ? t.slice(1) : path.posix.join(dir, t);
    t = path.posix.normalize(t).replace(/^\.\/?/, '').replace(/\/$/, '');
    if (!t || t.startsWith('..')) continue;
    const hit = [t, t.replace(/\.html?$/i, '.md'), `${t}/README.md`, `${t}/readme.md`, `${t}/index.md`].find((c) => docs.has(c));
    if (hit) out.push(hit);
  }
  return out;
}

/** Generic adapter: root README, then the README's link order, then natural path order (README first). */
function genericOrder(root: string, files: string[]): string[] {
  const set = new Set(files);
  const readme =
    files.find((f) => !f.includes('/') && /^readme\.(md|markdown|mdx)$/i.test(f)) ?? files.find((f) => !f.includes('/') && README.test(f));
  const linked = readme ? readmeLinks(root, readme, set) : [];
  const rest = [...files].sort(comparePaths);
  return [...new Set([...(readme ? [readme] : []), ...linked, ...rest])];
}

// ---------- building ----------

const basenameTitle = (p: string) => path.posix.basename(p).replace(/\.[^.]+$/, '');
const prettyDirTitle = (rel: string) => {
  const dir = path.posix.basename(path.posix.dirname(rel));
  return dir && dir !== '.' ? dir.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase()) : basenameTitle(rel);
};

interface Entry {
  rel: string;
  /** Title from an index page's link text. */
  linkTitle?: string;
}

/** Link text per absolute URL in a saved `_index.html`. */
function indexLinkTitles(src: Source): Map<string, string> {
  const lock = getLock(src.id);
  const page = lock?.items[0];
  const out = new Map<string, string>();
  if (!page || !page.path.endsWith('/_index.html')) return out;
  let html: string;
  try {
    html = fs.readFileSync(path.join(sourceRoots(src)[0] ?? '', '_index.html'), 'utf8');
  } catch {
    return out;
  }
  const base = page.final_url ?? page.url;
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))[^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const u = new URL(decodeEntities(m[1] ?? m[2] ?? m[3] ?? ''), base);
      u.hash = '';
      const text = stripTags(m[4]!);
      if (text && !out.has(u.href)) out.set(u.href, text);
    } catch {}
  }
  return out;
}

function listEntries(src: Source): { entries: Entry[]; tree: boolean } {
  const roots = sourceRoots(src);
  if (!roots.length) return { entries: [], tree: false };
  const lock = getLock(src.id);
  if (src.kind === 'git' || !lock) {
    let files = [...new Set(roots.flatMap((r) => walkDocs(r)))];
    if (src.kind === 'git') files = dropBuiltOutputs(roots[0]!, files).kept;
    return { entries: genericOrder(roots[0]!, files).map((rel) => ({ rel })), tree: true };
  }
  if (src.kind === 'file') {
    const p = lock.items[0]?.path ?? lock.target;
    return { entries: p ? [{ rel: path.posix.basename(p) }] : [], tree: false };
  }
  const titles = src.kind === 'index' ? indexLinkTitles(src) : new Map<string, string>();
  const prefixes = [`web/${src.id}/`, `files/${src.id}/`];
  const entries: Entry[] = [];
  const seen = new Set<string>();
  for (const item of lock.items) {
    const prefix = prefixes.find((p) => item.path.startsWith(p));
    if (!prefix) continue;
    const rel = item.path.slice(prefix.length);
    if (rel === '_index.html' || seen.has(rel) || !(docFormat(rel) || (src.kind === 'index' && /\.txt$/i.test(rel)))) continue;
    seen.add(rel);
    entries.push({ rel, linkTitle: titles.get(item.url) });
  }
  return { entries, tree: false };
}

function buildDocs(src: Source): { docs: DocRef[]; toc: TocNode[] } {
  const docs: DocRef[] = [];
  const add = (d: Omit<DocRef, 'sourceId' | 'order' | 'pages'>) => {
    const doc: DocRef = { sourceId: src.id, order: docs.length, pages: null, ...d };
    docs.push(doc);
    return doc;
  };
  const GENERIC_LINK_TITLE = /^(?:download(?:\s+pdf)?|pdf|full\s+text(?:\b.*)?|slides|notes)$/i;
  const UGLY_DOC_TITLE = /^(?:readme|index|_index)$/i;
  /** Adds one file (and its parts when it splits); null when it is missing or not a document. */
  const addFile = (rel: string, title: string | undefined, parent: string | null, singleEntry = false): { doc: DocRef; parts: DocRef[] } | null => {
    const format = docFormat(rel) ?? (/\.txt$/i.test(rel) ? 'text' : null);
    const abs = format && resolveFile(src, rel);
    if (!format || !abs) return null;
    const cleanTitle = title && GENERIC_LINK_TITLE.test(title.trim()) ? undefined : title;
    if (format === 'pdf') {
      const pdfTitle = cleanTitle ?? (src.kind === 'file' || singleEntry ? src.title : basenameTitle(rel));
      return { doc: add({ path: rel, title: pdfTitle, format, parent, words: 0 }), parts: [] };
    }
    let text: string;
    try {
      text = fs.readFileSync(abs, 'utf8');
    } catch {
      return null;
    }
    // Empty files and frontmatter-only site config pages are not documents.
    if (!(isMarkdownFamily(format) ? stripFrontmatter(text) : text).trim()) return null;
    const split = isMarkdownFamily(format) ? splitMarkdown(path.posix.basename(rel), text) : null;
    if (split) {
      const dir = rel.slice(0, rel.length - path.posix.basename(rel).length);
      // A book's own table of contents or tiny license/sponsor footer duplicates chrome, so that part is not a doc.
      const parts = split.parts.filter((p, i) => {
        if (i === 0) return true;
        const pt = p.title.trim();
        if (/^(table of contents|contents?|toc)$/i.test(pt)) return false;
        if (/^(license|sponsors?)$/i.test(pt) && markdownWords(partText(split, p)) < 40) return false;
        return true;
      });
      const made = parts.map((part, i) => {
        const body = partText(split, part);
        const p = dir + part.path;
        const rawT = (i === 0 ? cleanTitle : undefined) || part.title || markdownTitle(body) || (!rel.includes('/') && README.test(rel) ? src.title : basenameTitle(rel));
        const t = !rel.includes('/') && i === 0 && UGLY_DOC_TITLE.test(rawT.trim()) ? src.title : rawT;
        return add({ path: p, title: t, format, parent: p === rel ? parent : rel, words: markdownWords(body) });
      });
      return { doc: made[0]!, parts: made.slice(1) };
    }
    const meta = textMeta(text, format);
    const txtTitle = format === 'text' ? text.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 120) : null;
    let resolvedTitle = cleanTitle ?? meta.title ?? txtTitle ?? basenameTitle(rel);
    if (UGLY_DOC_TITLE.test(resolvedTitle.trim())) {
      resolvedTitle = !rel.includes('/') ? src.title : prettyDirTitle(rel);
    }
    return { doc: add({ path: rel, title: resolvedTitle, format, parent, words: meta.words }), parts: [] };
  };

  const roots = sourceRoots(src);
  const adapter = adapterFor(src);
  const specs = roots.length && adapter.toc ? adapter.toc(src, roots[0]!) : null;
  let toc: TocNode[];
  if (specs) {
    const seen = new Set<string>();
    const walk = (list: TocSpec[], parent: string | null): TocNode[] =>
      list.flatMap((s): TocNode[] => {
        let node: TocNode | null = null;
        let own = parent;
        if (s.path && !seen.has(s.path)) {
          seen.add(s.path);
          const made = addFile(s.path, s.title, parent);
          if (made) {
            own = made.doc.path;
            node = { title: s.title ?? made.doc.title, path: made.doc.path, children: made.parts.map((p) => ({ title: p.title, path: p.path, children: [] })) };
          }
        }
        const kids = walk(s.children ?? [], own);
        if (node) node.children.push(...kids);
        else if (kids.length) node = { title: s.title ?? '', children: kids };
        if (node && s.number) node.number = s.number;
        return node ? [node] : [];
      });
    toc = walk(specs, null);
  } else {
    const { entries, tree } = listEntries(src);
    for (const { rel, linkTitle } of entries) addFile(rel, linkTitle, null, entries.length === 1);
    toc = tree ? dirTree(docs) : docs.map((d) => ({ title: d.title, path: d.path, children: [] }));
  }
  if (!toc.some((n) => n.number)) numbered(toc);
  annotate(toc, []);
  return { docs, toc };
}

/** Mono chapter numbers `01 02 …` on top-level entries, when there is more than one. */
function numbered(top: TocNode[]): TocNode[] {
  if (top.length > 1) top.forEach((n, i) => (n.number = String(i + 1).padStart(2, '0')));
  return top;
}

/** Gives every node a stable `key` (its path, or `g:` + index path for groups) and its doc `count`. */
function annotate(nodes: TocNode[], at: number[]): number {
  let total = 0;
  nodes.forEach((n, i) => {
    n.key = n.path ?? `g:${[...at, i].join('.')}`;
    n.count = annotate(n.children, [...at, i]) + (n.path ? 1 : 0);
    total += n.count;
  });
  return total;
}

interface TreeNode extends TocNode {
  children: TreeNode[];
  dirs?: Map<string, TreeNode>;
}

/** Directory tree in doc order; a folder's README is its landing page. Parts of a split file nest under it. */
function dirTree(docs: DocRef[]): TocNode[] {
  const root: TreeNode = { title: '', children: [], dirs: new Map() };
  const nodes = new Map<string, TreeNode>();
  for (const d of docs) {
    if (d.parent) {
      // Parts of a root-level split file read as chapters, so they sit at the top level.
      const owner = d.parent.includes('/') ? nodes.get(d.parent) : root;
      (owner ?? root).children.push({ title: d.title, path: d.path, children: [] });
      continue;
    }
    const segs = d.path.split('/');
    const name = segs.pop()!;
    let node = root;
    for (const s of segs) {
      let child = node.dirs!.get(s);
      if (!child) {
        child = { title: s, children: [], dirs: new Map() };
        node.dirs!.set(s, child);
        node.children.push(child);
      }
      node = child;
    }
    if (node !== root && !node.path && README.test(name)) {
      node.path = d.path;
      node.title = d.title;
      nodes.set(d.path, node);
    } else {
      const leaf: TreeNode = { title: d.title, path: d.path, children: [] };
      node.children.push(leaf);
      nodes.set(d.path, leaf);
    }
  }
  const byPath = new Map(docs.map((d) => [d.path, d]));
  const finish = (n: TreeNode, parentPath: string | null): TocNode => {
    const children = n.children.map((c) => finish(c, n.path ?? parentPath));
    if (n.path) {
      const doc = byPath.get(n.path)!;
      if (!doc.parent) doc.parent = parentPath;
    }
    if (!n.path && children.length === 1) {
      const only = children[0]!;
      return only.path ? only : { ...only, title: `${n.title}/${only.title}` };
    }
    return n.path ? { title: n.title, path: n.path, children } : { title: n.title, children };
  };
  return root.children.map((c) => finish(c, null));
}

// ---------- persistence ----------

function stampFor(src: Source): string {
  // Sources still downloading (no lock yet) are re-listed at most once a minute.
  const pending = src.status === 'pending' ? `:${Math.floor(Date.now() / 60_000)}` : '';
  return `${ADAPTER_VERSION}|${lockStamp(src.id)}${pending}`;
}

/** PDF page counts come from the search index (`npm run index`). */
function fillPages(entry: SourceDocs, sourceId: string): void {
  const version = filesVersion();
  if (entry.pagesVersion === version) return;
  entry.pagesVersion = version;
  if (!entry.docs.some((d) => d.format === 'pdf')) return;
  const rows = indexDb().prepare('SELECT file, pages FROM files WHERE source_id = ? AND pages IS NOT NULL').all(sourceId) as { file: string; pages: number }[];
  const pages = new Map(rows.map((r) => [r.file, r.pages]));
  for (const d of entry.docs) if (d.format === 'pdf') d.pages = pages.get(d.path) ?? null;
}

function load(sourceId: string): SourceDocs | null {
  const src = getSource(sourceId);
  if (!src || src.kind === 'link') return null;
  const stamp = stampFor(src);
  const cached = mem.get(sourceId);
  if (cached?.stamp === stamp) {
    if (cached.unsavedAt && Date.now() - cached.unsavedAt > SAVE_RETRY_MS) cached.unsavedAt = saveRegistry(sourceId, stamp, cached.docs, cached.toc) ? 0 : Date.now();
    fillPages(cached, sourceId);
    return cached;
  }

  const db = indexDb();
  const row = db.prepare('SELECT stamp, toc FROM doc_sources WHERE source_id = ?').get(sourceId) as { stamp: string; toc: string } | undefined;
  let docs: DocRef[];
  let toc: TocNode[];
  let unsavedAt = 0;
  if (row?.stamp === stamp) {
    const rows = db.prepare('SELECT path, title, format, ord, parent, words, pages FROM docs WHERE source_id = ? ORDER BY ord').all(sourceId) as {
      path: string;
      title: string;
      format: DocFormat;
      ord: number;
      parent: string | null;
      words: number;
      pages: number | null;
    }[];
    docs = rows.map((r) => ({ sourceId, path: r.path, title: r.title, format: r.format, order: r.ord, parent: r.parent, words: r.words, pages: r.pages }));
    toc = JSON.parse(row.toc) as TocNode[];
  } else {
    ({ docs, toc } = buildDocs(src));
    if (!saveRegistry(sourceId, stamp, docs, toc)) unsavedAt = Date.now();
  }
  const entry: SourceDocs = { stamp, docs, byPath: new Map(docs.map((d) => [d.path, d])), toc, pagesVersion: '', unsavedAt };
  fillPages(entry, sourceId);
  mem.set(sourceId, entry);
  return entry;
}

/**
 * Stores a rebuilt registry. If index.db stays locked past its busy timeout (another writer), the
 * registry is served from memory and saving is retried later, instead of failing the request.
 */
function saveRegistry(sourceId: string, stamp: string, docs: DocRef[], toc: TocNode[]): boolean {
  const db = indexDb();
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM docs WHERE source_id = ?').run(sourceId);
      const ins = db.prepare('INSERT INTO docs (source_id, path, title, format, ord, parent, words, pages) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const d of docs) ins.run(sourceId, d.path, d.title, d.format, d.order, d.parent, d.words, d.pages);
      db.prepare('INSERT OR REPLACE INTO doc_sources (source_id, stamp, toc, built_at) VALUES (?, ?, ?, ?)').run(sourceId, stamp, JSON.stringify(toc), new Date().toISOString());
      db.exec('COMMIT');
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw e;
    }
    return true;
  } catch (e) {
    console.warn(`doc registry for ${sourceId} not saved (${e instanceof Error ? e.message : String(e)}); serving it from memory`);
    return false;
  }
}

// ---------- public API ----------

/** Docs of a source in reading order (empty for link-only or not-downloaded sources). */
export function getDocs(sourceId: string): DocRef[] {
  return load(sourceId)?.docs ?? [];
}

export function getDoc(sourceId: string, docPath: string): DocRef | undefined {
  return load(sourceId)?.byPath.get(docPath);
}

/** The whole TOC tree. For sources over TOC_FULL_LIMIT docs, pages should use getTocSlice instead. */
export function getToc(sourceId: string): TocNode[] {
  return load(sourceId)?.toc ?? [];
}

const collapse = (n: TocNode): TocNode => (n.children.length ? { ...n, children: [], collapsed: true } : n);

/**
 * TOC sized for a page. Sources up to TOC_FULL_LIMIT docs get the full tree. Larger ones get the top level,
 * with the ancestors of `docPath` expanded (so its siblings show); every other group is collapsed to
 * `{ collapsed: true, count }` and can be expanded with getTocChildren / `GET /api/toc`.
 */
export function getTocSlice(sourceId: string, docPath?: string): TocNode[] {
  const s = load(sourceId);
  if (!s) return [];
  if (s.docs.length <= TOC_FULL_LIMIT) return s.toc;
  const chain = new Set<string>();
  const find = (nodes: TocNode[]): boolean =>
    nodes.some((n) => {
      if (n.path === docPath || find(n.children)) {
        chain.add(n.key!);
        return true;
      }
      return false;
    });
  if (docPath) find(s.toc);
  const cut = (nodes: TocNode[]): TocNode[] => nodes.map((n) => (chain.has(n.key!) ? { ...n, children: cut(n.children) } : collapse(n)));
  return cut(s.toc);
}

/** Children of the TOC node with `key` (top level when omitted), each collapsed; null for an unknown key. */
export function getTocChildren(sourceId: string, key?: string): TocNode[] | null {
  const s = load(sourceId);
  if (!s) return null;
  if (!key) return s.toc.map(collapse);
  const find = (nodes: TocNode[]): TocNode | null => {
    for (const n of nodes) {
      if (n.key === key) return n;
      const hit = find(n.children);
      if (hit) return hit;
    }
    return null;
  };
  return find(s.toc)?.children.map(collapse) ?? null;
}

export function getNeighbors(sourceId: string, docPath: string): { prev?: DocRef; next?: DocRef } {
  const s = load(sourceId);
  const d = s?.byPath.get(docPath);
  if (!s || !d) return {};
  return { prev: s.docs[d.order - 1], next: s.docs[d.order + 1] };
}

/** Reader URL of a doc; each segment is encoded, so a virtual doc's `#` becomes `%23`. */
export function docHref(sourceId: string, docPath: string, anchor?: string): string {
  const enc = docPath.split('/').map(encodeURIComponent).join('/');
  return `/read/${encodeURIComponent(sourceId)}/${enc}${anchor ? `#${encodeURIComponent(anchor)}` : ''}`;
}

export function rawHref(sourceId: string, rel: string): string {
  return `/raw/${encodeURIComponent(sourceId)}/${rel.split('/').map(encodeURIComponent).join('/')}`;
}

/** Decodes the `[...path]` part of a `/read` or `/raw` URL pathname (Astro keeps `%23` encoded). */
export function pathFromUrl(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(prefix)) return null;
  try {
    return pathname
      .slice(prefix.length)
      .split('/')
      .filter(Boolean)
      .map((s) => decodeURIComponent(s))
      .join('/');
  } catch {
    return null;
  }
}

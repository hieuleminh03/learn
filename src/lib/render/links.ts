import path from 'node:path';
import type { Element, Root } from 'hast';
import { SKIP, visit } from 'unist-util-visit';
import { isTracker, mirrorHref } from '../assets';
import { docHref, getDocs, getSplit, rawHref, resolveFile } from '../docs';
import type { AnchorTarget } from '../docs/adapters';
import { isMarkdownFamily, readerFormat } from '../docs/formats';
import type { Split } from '../docs/split';
import type { Source } from '../types';

export interface LinkContext {
  src: Source;
  /** Posix path of the rendered file, relative to the source root. */
  file: string;
  /** Doc path being rendered (differs from `file` for a virtual doc). */
  docPath: string;
  split: Split | null;
  /** Saved web page: the URL it was downloaded from. Relative links resolve against it. */
  baseUrl?: string;
  /** Base for site-absolute links (`/course/…`) in repos that mirror a website. */
  siteBase?: string;
  /** Original-site URL -> source-relative path (saved pages, adapter mappings). */
  urlToPath?: (url: URL) => string | null;
  /** Fallback upstream asset URL when a relative asset is missing locally. */
  assetUrl?: (src: string, file: string) => string | null;
  /** Ids defined in other docs of the source (d2l labels, AsciiDoc section ids). */
  anchors?: Map<string, AnchorTarget>;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[a-z0-9+/=\s]+$/i;
const LANDINGS = ['README.md', 'readme.md', 'index.md', '_index.md', 'README.mdx', 'index.mdx', 'README.ipynb', 'index.html', 'index.qmd'];

const dirOf = (p: string) => {
  const d = path.posix.dirname(p);
  return d === '.' ? '' : d;
};

function splitUrl(url: string): { p: string; hash: string } {
  const hashAt = url.indexOf('#');
  const hash = hashAt === -1 ? '' : url.slice(hashAt + 1);
  let p = (hashAt === -1 ? url : url.slice(0, hashAt)).replace(/\?.*$/, '');
  try {
    p = decodeURIComponent(p);
  } catch {}
  return { p, hash };
}

/** Resolves a relative URL against the rendered file; null when it leaves the source root. */
function resolveRel(ctx: LinkContext, p: string): string | null {
  const joined = path.posix.normalize(p.startsWith('/') ? p.replace(/^\/+/, '') : path.posix.join(dirOf(ctx.file), p));
  if (joined === '..' || joined.startsWith('../')) return null;
  return joined.replace(/^\.(\/|$)/, '').replace(/\/$/, '');
}

/** Reader URL for a file, mapping the anchor into the right part when the file is split. */
function readHref(ctx: LinkContext, rel: string, abs: string, hash: string): string {
  const fmt = readerFormat(rel);
  const split = fmt && isMarkdownFamily(fmt) ? (rel === ctx.file ? ctx.split : getSplit(abs)) : null;
  if (split) {
    const dir = rel.slice(0, rel.length - path.posix.basename(rel).length);
    const target = hash ? split.anchors.get(hash) : undefined;
    if (target) return dir + target.path === ctx.docPath ? `#${target.id}` : docHref(ctx.src.id, dir + target.path, target.id);
    return docHref(ctx.src.id, dir + split.parts[0]!.path, hash || undefined);
  }
  if (rel === ctx.file && hash) return `#${hash}`;
  return docHref(ctx.src.id, rel, hash || undefined);
}

/** A local file for `rel`: the file itself, a folder landing page, or the markup twin of an .html link. */
function localTarget(ctx: LinkContext, rel: string, hash: string): string | null {
  const abs = resolveFile(ctx.src, rel);
  if (abs) return readerFormat(rel) ? readHref(ctx, rel, abs, hash) : rawHref(ctx.src.id, rel) + (hash ? `#${hash}` : '');
  const stem = rel.replace(/\.html?$/i, '');
  const candidates = [
    ...LANDINGS.map((l) => (rel ? `${rel}/${l}` : l)),
    `${stem}.md`,
    `${stem}.mdx`,
    `${stem}.asc`,
    `${stem}.adoc`,
    `${stem}.rst`,
    `${stem}.qmd`,
    `${stem}.ipynb`,
    `${rel}.md`,
    `${rel}.mdx`,
    `${rel}.rst`,
    `${rel}.ipynb`,
    path.posix.basename(stem) !== stem ? `${path.posix.basename(stem)}.asc` : '',
  ].filter(Boolean);
  for (const c of candidates) {
    const a = resolveFile(ctx.src, c);
    if (a) return readHref(ctx, c, a, hash);
  }
  if (hash && ctx.anchors) {
    const anch = ctx.anchors.get(hash) ?? ctx.anchors.get(hash.toLowerCase());
    if (anch) return anch.path === ctx.file ? `#${anch.id}` : docHref(ctx.src.id, anch.path, anch.id);
  }
  // Directory link with no README: open the first registered doc under that directory.
  if (rel && !/\.[a-z0-9]{1,5}$/i.test(rel)) {
    const first = getDocs(ctx.src.id).find((d) => d.path === rel || d.path.startsWith(`${rel}/`));
    if (first) return docHref(ctx.src.id, first.path, hash || undefined);
  }
  return null;
}

const BARE_DOMAIN = /^(?:www\.[\w.-]+\.[a-z]{2,}|(?:youtube\.com|github\.com|hf\.co|huggingface\.co|wikipedia\.org|arxiv\.org)(?:\/|$))/i;
const BARE_EMAIL = /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i;

type Target = { href: string; external: boolean } | null;

function linkTarget(ctx: LinkContext, raw: string): Target {
  if (BARE_EMAIL.test(raw)) return { href: `mailto:${raw}`, external: false };
  if (BARE_DOMAIN.test(raw)) return { href: `https://${raw}`, external: true };
  const absolute = /^https?:\/\//i.test(raw) || raw.startsWith('//');
  let url: URL | null = null;
  try {
    if (absolute) url = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
    else if (ctx.baseUrl) url = new URL(raw, ctx.baseUrl);
    else if (raw.startsWith('/') && ctx.siteBase) url = new URL(raw, ctx.siteBase);
  } catch {}
  if (url) {
    const mapped = ctx.urlToPath?.(url);
    const hash = url.hash.slice(1);
    const local = mapped !== null && mapped !== undefined ? localTarget(ctx, mapped, hash) : null;
    if (local) return { href: local, external: false };
    // A relative link in a saved page whose target is not saved goes to the original site.
    if (!absolute && !ctx.baseUrl) return { href: url.href, external: true };
    if (!absolute) {
      const rel = resolveRel(ctx, splitUrl(raw).p);
      const here = rel !== null ? localTarget(ctx, rel, hash) : null;
      if (here) return { href: here, external: false };
    }
    return { href: url.href, external: true };
  }
  const { p, hash } = splitUrl(raw);
  const rel = resolveRel(ctx, p);
  if (rel === null) {
    if (ctx.siteBase) {
      try {
        const up = new URL(raw, ctx.siteBase);
        return { href: up.href, external: true };
      } catch {}
    }
    return null;
  }
  if (rel === '') return { href: `/s/${encodeURIComponent(ctx.src.id)}`, external: false };
  const found = localTarget(ctx, rel, hash);
  if (found) return { href: found, external: false };
  if (ctx.siteBase) {
    try {
      return { href: new URL(rel + (hash ? `#${hash}` : ''), ctx.siteBase).href, external: true };
    } catch {}
  }
  return null;
}

function anchorTarget(ctx: LinkContext, hash: string, ids: Set<string>): string {
  let frag = hash;
  try {
    frag = decodeURIComponent(hash);
  } catch {}
  if (ids.has(frag)) return `#${hash}`;
  if (ids.has(`user-content-${frag}`)) return `#user-content-${frag}`;
  const dir = ctx.file.slice(0, ctx.file.length - path.posix.basename(ctx.file).length);
  const target = ctx.split?.anchors.get(frag);
  if (target) {
    const part = dir + target.path;
    return part === ctx.docPath ? `#${target.id}` : docHref(ctx.src.id, part, target.id);
  }
  const elsewhere = ctx.anchors?.get(frag);
  if (elsewhere && elsewhere.path !== ctx.file) return docHref(ctx.src.id, elsewhere.path, elsewhere.id);
  return `#${hash}`;
}

const addClass = (el: Element, c: string) => {
  const cur = el.properties.className;
  el.properties.className = Array.isArray(cur) ? [...cur, c] : typeof cur === 'string' ? [cur, c] : [c];
};

/**
 * The remote URL an image would load from: absolute URLs, and (saved pages) relative ones with no local
 * file, resolved against the page's original URL. Null when the image is local or not http(s).
 */
export function remoteImageUrl(ctx: LinkContext, src: string): string | null {
  if (/^https?:\/\//i.test(src) || src.startsWith('//')) return src.startsWith('//') ? `https:${src}` : src;
  if (SCHEME.test(src)) return null;
  const rel = resolveRel(ctx, splitUrl(src).p);
  if (rel !== null && resolveFile(ctx.src, rel)) return null;
  const mappedAsset = ctx.assetUrl?.(src, ctx.file);
  if (mappedAsset) return mappedAsset;
  if (!ctx.baseUrl) return null;
  try {
    return new URL(src, ctx.baseUrl).href;
  } catch {
    return null;
  }
}

/** Image source: local file, else the mirrored copy (`npm run mirror-images`), else the original URL. */
function imageSrc(ctx: LinkContext, src: string): string | null {
  const remote = remoteImageUrl(ctx, src);
  if (remote && isTracker(remote)) return null;
  if (remote) return mirrorHref(remote) ?? remote;
  const rel = resolveRel(ctx, splitUrl(src).p);
  return rel !== null && resolveFile(ctx.src, rel) ? rawHref(ctx.src.id, rel) : null;
}

/** Remote image URLs of a cleaned doc tree (mirror ignored); used by the image mirror script. */
export function remoteImages(tree: Root, ctx: LinkContext): string[] {
  const out = new Set<string>();
  visit(tree, 'element', (el) => {
    if (el.tagName !== 'img' || typeof el.properties.src !== 'string') return;
    const url = remoteImageUrl(ctx, el.properties.src.trim());
    if (url && !isTracker(url)) out.add(url);
  });
  return [...out];
}

/** Rewrites links and images (DESIGN.md "Rendering rules"). Runs after sanitizing. */
export function rewriteLinks(tree: Root, ctx: LinkContext): void {
  const ids = new Set<string>();
  visit(tree, 'element', (el) => {
    const { id, name } = el.properties;
    if (typeof id === 'string') ids.add(id);
    if (el.tagName === 'a' && typeof name === 'string') ids.add(name);
  });
  visit(tree, 'element', (el, index, parent) => {
    if (el.tagName === 'a' && typeof el.properties.href === 'string') {
      const href = el.properties.href.trim();
      if (href.startsWith('#')) {
        el.properties.href = anchorTarget(ctx, href.slice(1), ids);
      } else if (SCHEME.test(href) && !/^https?:/i.test(href)) {
        // mailto: and other schemes the sanitizer allowed stay as they are.
      } else {
        const t = linkTarget(ctx, href);
        if (t === null) delete el.properties.href;
        else {
          el.properties.href = t.href;
          if (t.external) {
            el.properties.rel = ['noopener', 'noreferrer'];
            addClass(el, 'ext');
          }
        }
      }
    } else if (el.tagName === 'img') {
      const src = typeof el.properties.src === 'string' ? el.properties.src.trim() : '';
      if (!src) {
        if (parent && index !== undefined) {
          parent.children.splice(index, 1);
          return [SKIP, index];
        }
        return;
      }
      if (/^data:/i.test(src)) {
        if (!SAFE_DATA_IMAGE.test(src)) delete el.properties.src;
      } else if (!SCHEME.test(src) || /^https?:/i.test(src)) {
        const s = imageSrc(ctx, src);
        if (s === null) delete el.properties.src;
        else el.properties.src = s;
        // Remote-only image: DESIGN.md allows loading the original URL when no local copy exists.
        if (s && /^https?:/i.test(s)) el.properties.referrerPolicy = 'no-referrer';
      }
      if (!el.properties.src && parent && index !== undefined) {
        parent.children.splice(index, 1);
        return [SKIP, index];
      }
      el.properties.loading = 'lazy';
    }
  });
}

import fs from 'node:fs';
import path from 'node:path';
import type { DocFormat, Source } from '../../types';
import { realFileWithin } from '../contain';

/** One TOC entry an adapter declares; `path` is relative to the source root. */
export interface TocSpec {
  title?: string;
  path?: string;
  number?: string;
  children?: TocSpec[];
}

export interface PreprocessInfo {
  src: Source;
  /** Doc file, relative to the source root. */
  file: string;
  format: DocFormat;
  root: string;
}

export interface AnchorTarget {
  path: string;
  id: string;
  title: string;
}

/** Main-content extraction for saved web pages and HTML books. */
export interface HtmlSite {
  /** First selector that matches is the content root. */
  main: string[];
  /** Removed from the content root (scripts, styles and forms always are). */
  drop?: string[];
  /** Text contains MathJax-style TeX ($…$, $$…$$, \(…\), \[…\]). */
  math?: boolean;
  /** MIT htmlbook markup: every section level uses <h1>; depth comes from nesting. */
  nestedH1?: boolean;
  /** O'Reilly HTMLBook markup: heading levels come from `<section data-type="sect1|sect2|…">`. */
  dataTypeLevels?: boolean;
  /** Promote first heading to <h1> when no <h1> exists in the HTML doc. */
  promoteFirstHeading?: boolean;
}

export interface Adapter {
  /** TOC in reading order; null falls back to the generic adapter. */
  toc?(src: Source, root: string): TocSpec[] | null;
  /** Source-specific markup fixes applied to a doc's text before rendering and indexing. */
  preprocess?(text: string, info: PreprocessInfo): string;
  /** Labels / ids that other docs reference -> where they live. */
  anchors?(src: Source, root: string): Map<string, AnchorTarget>;
  /** Base for site-absolute links (`/course/…`); unset means they are relative to the source root. */
  siteBase?: string;
  /** Absolute URL of the original site -> source-relative path (existence is checked by the caller). */
  urlToPath?(url: URL, root: string): string | null;
  /** Resolve a missing local asset (e.g. uncloned git submodule media) to an upstream URL. */
  assetUrl?(src: string, file: string): string | null;
  /** Alternate Markdown content generator for non-Markdown source paths (e.g. literate .py files behind .html routes). */
  loadMarkdown?(src: Source, file: string, root: string): string | null;
  html?: HtmlSite;
}

/** Existing file `rel` under `root` (no escaping the root, symlinks included), else null. */
export function fileIn(root: string, rel: string): string | null {
  const abs = path.resolve(root, ...rel.split('/'));
  if (!abs.startsWith(root + path.sep)) return null;
  return realFileWithin(root, abs);
}

export function readIn(root: string, rel: string): string | null {
  const abs = fileIn(root, rel);
  try {
    return abs ? fs.readFileSync(abs, 'utf8') : null;
  } catch {
    return null;
  }
}

/** First candidate that exists under `root`. */
export const firstFile = (root: string, candidates: string[]) => candidates.find((c) => fileIn(root, c)) ?? null;

/** Splits markdown into prose and fenced-code chunks; `fn` rewrites prose, `code` (optional) rewrites whole fences. */
export function mapProse(text: string, fn: (prose: string) => string, code?: (fence: string, info: string) => string | null): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let buf: string[] = [];
  let fence: { mark: string; info: string; lines: string[] } | null = null;
  const flush = () => {
    if (buf.length) out.push(fn(buf.join('\n')));
    buf = [];
  };
  for (const line of lines) {
    const f = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!fence && f) {
      flush();
      fence = { mark: f[1]!, info: f[2]!.trim(), lines: [line] };
    } else if (fence) {
      fence.lines.push(line);
      if (f && f[1]![0] === fence.mark[0] && f[1]!.length >= fence.mark.length && !f[2]!.trim()) {
        const block = fence.lines.join('\n');
        const repl = code ? code(block, fence.info) : block;
        if (repl !== null) out.push(repl);
        fence = null;
      }
    } else buf.push(line);
  }
  if (fence) out.push(fence.lines.join('\n'));
  flush();
  return out.join('\n');
}

/** `ai-red-teaming` -> `AI Red Teaming`. */
export function prettyName(slug: string): string {
  const UPPER = new Set(['ai', 'api', 'aws', 'css', 'html', 'ios', 'qa', 'sql', 'ux', 'ui', 'ml', 'llm', 'gcp', 'php', 'cpp', 'bi']);
  return slug
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => (UPPER.has(w.toLowerCase()) ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1)))
    .join(' ');
}

/** Simple frontmatter fields (`key: value` lines) of a markdown file. */
export function frontmatter(text: string): Record<string, string> {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const out: Record<string, string> = {};
  for (const line of m?.[1]?.split(/\r?\n/) ?? []) {
    const kv = line.match(/^([\w-]+):\s*(.*?)\s*$/);
    if (kv) out[kv[1]!] = kv[2]!.replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

/** Walks `dir` (relative to root) and returns posix paths of files matching `re`. */
export function listFiles(root: string, dir: string, re: RegExp): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, ...rel.split('/')), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory() && !e.name.startsWith('.')) walk(child);
      else if (e.isFile() && re.test(e.name)) out.push(child);
    }
  };
  walk(dir);
  return out;
}

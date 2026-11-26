import { plainHeading, scanHeadings } from './split';
import type { DocFormat } from '../types';

const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

export function countWords(text: string): number {
  let n = 0;
  for (const _ of text.matchAll(WORD)) n++;
  return n;
}

/** A numeric character reference's character; out-of-range values, NUL and lone surrogates become U+FFFD. */
const codePoint = (n: number) => (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) ? '�' : String.fromCodePoint(n));

export const decodeEntities = (s: string) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&#(\d{1,10});/g, (_, d: string) => codePoint(Number(d)))
    .replace(/&#[xX]([0-9a-fA-F]{1,8});/g, (_, h: string) => codePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');

export const stripTags = (s: string) => decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

function frontmatterTitle(text: string): string | null {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/);
  const t = m?.[1]!.match(/^title:\s*(.+?)\s*$/m)?.[1];
  if (!t) return null;
  const raw = t.replace(/^(["'])(.*)\1$/, '$2').trim();
  return raw ? plainHeading(raw).text || null : null;
}

export const stripFrontmatter = (text: string) => text.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, '');

/** Prose word count of markdown: drops frontmatter, code blocks, tags and link targets. */
export function markdownWords(text: string): number {
  return countWords(
    stripFrontmatter(text)
      .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n {0,3}\1[^\n]*$/gm, '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\]\([^)]*\)/g, ']'),
  );
}

export function markdownTitle(text: string): string | null {
  const fm = frontmatterTitle(text);
  if (fm) return fm;
  const hs = scanHeadings(text.split(/\r?\n/));
  const h1 = hs.find((x) => x.depth === 1);
  if (h1?.text) return h1.text;
  const htmlH1 = text.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  if (htmlH1) {
    const clean = stripTags(htmlH1);
    if (clean) return clean;
  }
  const setext = text.match(/^(\S[^\n]*)\r?\n=+\s*$/m);
  if (setext) return plainHeading(setext[1]!).text || setext[1]!.trim();
  const sub = hs.find((x) => x.depth === 2) ?? hs.find((x) => x.depth === 3);
  return sub?.text || null;
}

interface NbCell {
  cell_type: string;
  source?: string | string[];
  input?: string | string[];
  level?: number;
}
interface Notebook {
  cells?: NbCell[];
  worksheets?: { cells: NbCell[] }[];
}

export const joinSource = (s: string | string[] | undefined) => (Array.isArray(s) ? s.join('') : (s ?? ''));

/** Parses a `.ipynb` JSON string, tolerating concatenated JSON objects left by broken merges. */
export function parseNotebook<T extends Notebook = Notebook>(json: string): T {
  try {
    return JSON.parse(json) as T;
  } catch (e) {
    const m = e instanceof SyntaxError ? e.message.match(/position (\d+)/) : null;
    if (!m) throw e;
    const pos = Number(m[1]);
    const first = JSON.parse(json.slice(0, pos)) as T;
    try {
      const rest = parseNotebook<T>(json.slice(pos).trimStart());
      first.cells = [...notebookCells(first), ...notebookCells(rest)];
    } catch {}
    return first;
  }
}

/** Cells of an nbformat 4 notebook, or of the first worksheet of an nbformat 3 one. */
export function notebookCells(nb: Notebook): NbCell[] {
  return nb.cells ?? nb.worksheets?.[0]?.cells ?? [];
}

/** Code cells count at this weight in a notebook's word count (reading code is slower than skimming it). */
export const NOTEBOOK_CODE_WEIGHT = 1 / 3;

/** Words of a notebook's code cells. */
export function notebookCodeWords(json: string): number {
  return notebookCells(parseNotebook(json))
    .filter((c) => c.cell_type === 'code')
    .reduce((n, c) => n + countWords(joinSource(c.source ?? c.input)), 0);
}

/** Markdown text of a notebook's markdown (and nbformat 3 heading) cells. */
export function notebookMarkdown(json: string): string {
  const nb = parseNotebook(json);
  return notebookCells(nb)
    .map((c) =>
      c.cell_type === 'markdown'
        ? joinSource(c.source ?? c.input)
        : c.cell_type === 'heading'
          ? `${'#'.repeat(c.level ?? 1)} ${joinSource(c.source ?? c.input)}`
          : '',
    )
    .filter(Boolean)
    .join('\n\n');
}

/** Title and word count of a doc's text, best effort. */
export function textMeta(text: string, format: DocFormat): { title: string | null; words: number } {
  switch (format) {
    case 'md':
    case 'mdx':
    case 'qmd':
      return { title: markdownTitle(text), words: markdownWords(text) };
    case 'ipynb': {
      let md = '';
      let code = 0;
      try {
        md = notebookMarkdown(text);
        code = notebookCodeWords(text);
      } catch {
        return { title: null, words: 0 };
      }
      return { title: markdownTitle(md), words: markdownWords(md) + Math.round(code * NOTEBOOK_CODE_WEIGHT) };
    }
    case 'html': {
      const body = text.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, ' ');
      const h1 = text.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
      const title = text.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
      return { title: (h1 && stripTags(h1)) || (title && stripTags(title)) || null, words: countWords(stripTags(body)) };
    }
    case 'asciidoc':
      return { title: text.match(/^={1,2} (\S.*)$/m)?.[1]!.trim() ?? null, words: countWords(text) };
    case 'rst': {
      const m = text.match(/^(?:([=\-~^"'`#*+]{3,})\r?\n)?(\S[^\r\n]*)\r?\n([=\-~^"'`#*+]{3,})\s*$/m);
      const title = m?.[2]!.replace(/:[\w-]+:`([^`]*)`/g, '$1').replace(/\s+/g, ' ').trim();
      return { title: title || null, words: countWords(text) };
    }
    default:
      return { title: null, words: countWords(text) };
  }
}

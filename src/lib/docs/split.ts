import GithubSlugger from 'github-slugger';

/**
 * Splits one huge markdown file into virtual docs at H1 (or at H2 when the file has at most one H1).
 * The brief's ~3000 lines / ~300 KB threshold misses the system-design-primer README (1840 lines,
 * 110 KB), which must split, so the threshold is lower.
 */
const SPLIT_MIN_LINES = 1500;
const SPLIT_MIN_BYTES = 100_000;

export interface SplitPart {
  /** `file` for the first part, else `file#slug`. */
  path: string;
  title: string;
  /** Line range [start, end). */
  start: number;
  end: number;
}

export interface Split {
  parts: SplitPart[];
  /** Link reference definitions from the whole file, appended to every part. */
  defs: string;
  /** Whole-file heading slug -> the part holding it and the heading's id inside that part. */
  anchors: Map<string, { path: string; id: string }>;
  lines: string[];
}

interface ScannedHeading {
  line: number;
  depth: number;
  text: string;
  explicitId: string | null;
}

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const ATTRS = /\s*\{([#.][^}]*)\}\s*$/;
/** Hugging Face docs write explicit anchors as a trailing `[[id]]`. */
const HF_ANCHOR = /\s*\[\[([\w-]+)\]\]\s*$/;
const DEF = /^ {0,3}\[[^\]]+\]:\s*\S/;

/** Heading text roughly as it renders (what rehype-slug slugs), plus a pandoc `{#id}` if present. */
export function plainHeading(raw: string): { text: string; explicitId: string | null } {
  let explicitId: string | null = null;
  const attrs = raw.match(ATTRS);
  if (attrs) {
    explicitId = attrs[1]!.match(/#([^\s}]+)/)?.[1] ?? null;
    raw = raw.slice(0, attrs.index);
  }
  const hf = raw.match(HF_ANCHOR);
  if (hf) {
    explicitId ??= hf[1]!;
    raw = raw.slice(0, hf.index);
  }
  const text = raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/`/g, '')
    .replace(/\*\*|\*/g, '')
    .replace(/^[\p{Extended_Pictographic}\uFE0F\u200D]+\s*/gu, '')
    .trim()
    // d2l wraps some titles in brackets (`## [**Kernels and Data**]`).
    .replace(/^\[([^\]]*)\]$/, '$1');
  return { text, explicitId };
}

export function scanHeadings(lines: string[]): ScannedHeading[] {
  const out: ScannedHeading[] = [];
  let fence: string | null = null;
  let inComment = false;
  let i = 0;
  if (lines[0]?.trim() === '---') {
    const close = lines.findIndex((l, j) => j > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (close > 0) i = close + 1;
  }
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const f = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (!inComment && f) {
      if (!fence) fence = f[1]!;
      else if (f[1]![0] === fence[0] && f[1]!.length >= fence.length && line.trim() === f[1]) fence = null;
      continue;
    }
    if (fence) continue;
    let check = line;
    if (inComment) {
      const end = check.indexOf('-->');
      if (end === -1) continue;
      inComment = false;
      check = check.slice(end + 3);
    }
    check = check.replace(/<!--[\s\S]*?-->/g, '');
    const open = check.indexOf('<!--');
    if (open !== -1) {
      inComment = true;
      check = check.slice(0, open);
    }
    const m = check.match(ATX);
    if (m) out.push({ line: i, depth: m[1]!.length, ...plainHeading(m[2] ?? '') });
  }
  return out;
}

export function isHuge(text: string): boolean {
  if (text.length > SPLIT_MIN_BYTES) return true;
  let n = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) if (++n > SPLIT_MIN_LINES) return true;
  return false;
}

/** Split plan for a huge markdown file, or null when it stays one doc. */
export function splitMarkdown(file: string, text: string): Split | null {
  if (!isHuge(text)) return null;
  const lines = text.split(/\r?\n/);
  const headings = scanHeadings(lines);
  const h1s = headings.filter((h) => h.depth === 1).length;
  const level = h1s >= 2 ? 1 : 2;
  const cuts = headings.filter((h) => h.depth === level);
  if (cuts.length < 3) return null;

  const global = new GithubSlugger();
  const slugs = headings.map((h) => h.explicitId ?? global.slug(h.text));
  const parts: SplitPart[] = [];
  // Text before the first cut becomes its own intro doc only when it carries substantial prose;
  // otherwise merge it with the first section so opening the file does not show a stub header page.
  const preText = lines
    .slice(0, cuts[0]!.line)
    .join('\n')
    .replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n {0,3}\1[^\n]*$/gm, '')
    .replace(/^ {0,3}#{1,6}[ \t]+.*$/gm, '')
    .replace(/^ {0,3}:{3,}.*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)(?:\{[^{}]*\})?/g, '')
    .replace(/\{[^{}\n]*\}/g, '')
    .replace(/\\[A-Za-z]+\b/g, '');
  let preWords = 0;
  for (const _ of preText.matchAll(/[\p{L}\p{N}]+/gu)) if (++preWords >= 40) break;
  const preamble = preWords >= 40;
  if (preamble) parts.push({ path: file, title: '', start: 0, end: cuts[0]!.line });
  cuts.forEach((h, i) => {
    const slug = slugs[headings.indexOf(h)]!;
    const isRootMerged = parts.length === 0;
    parts.push({
      path: isRootMerged ? file : `${file}#${slug}`,
      title: isRootMerged ? '' : h.text,
      start: isRootMerged ? 0 : h.line,
      end: i + 1 < cuts.length ? cuts[i + 1]!.line : lines.length,
    });
  });

  const anchors = new Map<string, { path: string; id: string }>();
  let p = 0;
  let local = new GithubSlugger();
  headings.forEach((h, i) => {
    while (p + 1 < parts.length && h.line >= parts[p + 1]!.start) {
      p++;
      local = new GithubSlugger();
    }
    anchors.set(slugs[i]!, { path: parts[p]!.path, id: h.explicitId ?? local.slug(h.text) });
  });

  const defs = lines.filter((l) => DEF.test(l)).join('\n');
  return { parts, defs, anchors, lines };
}

/** Markdown source of one part. */
export function partText(split: Split, part: SplitPart): string {
  const body = split.lines.slice(part.start, part.end).join('\n');
  return split.defs ? `${body}\n\n${split.defs}\n` : body;
}

import type { AnchorTarget } from '../docs/adapters';
import { mapProse } from '../docs/adapters/util';

const REF_WORDS: Record<string, string> = {
  fig: 'Figure',
  tbl: 'Table',
  eq: 'Equation',
  lst: 'Listing',
  thm: 'Theorem',
  lem: 'Lemma',
  cor: 'Corollary',
  prp: 'Proposition',
  def: 'Definition',
  exm: 'Example',
  exmp: 'Example',
  exr: 'Exercise',
  sol: 'Solution',
  rem: 'Remark',
  sec: 'Section',
  ws: 'War story',
  chk: 'Checkpoint',
  nte: 'Note',
  wrn: 'Warning',
  tip: 'Tip',
  imp: 'Important',
  cau: 'Caution',
  pri: 'Principle',
  alg: 'Algorithm',
  vid: 'Video',
};
const REF = new RegExp(`(^|[\\s(\\[;])@((${Object.keys(REF_WORDS).join('|')})-[\\w-]*\\w)`, 'gi');

interface Div {
  open: number;
  close: number;
  height: number;
  drop: boolean;
}

/** Content Quarto shows only in PDF output or empty auto-bib placeholders. */
const pdfOnly = (attrs: string) =>
  (/\.content-visible/.test(attrs) && (/when-format="?(pdf|latex|tex|beamer)/.test(attrs) || /unless-format="?html/.test(attrs))) ||
  (/\.content-hidden/.test(attrs) && /when-format="?html/.test(attrs)) ||
  /^\{#refs\b/.test(attrs.trim());

/**
 * Fenced divs: pdf-only ones are dropped, and colon counts are rewritten so an outer div always has more
 * colons than the divs inside it (pandoc matches fences by nesting; the markdown directive parser by count).
 */
function fixDivs(text: string): string {
  const lines = text.split('\n');
  const divs: Div[] = [];
  const stack: { div: Div; inner: number }[] = [];
  let fence: string | null = null;
  lines.forEach((line, i) => {
    const f = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (f) fence = fence ? (f[1]![0] === fence[0] ? null : fence) : f[1]!;
    if (fence || f) return;
    const open = line.match(/^:{3,}\s*(\{[^}]*\}|[A-Za-z][\w-]*.*)$/);
    if (open) {
      const div: Div = { open: i, close: -1, height: 0, drop: open[1]!.startsWith('{') && pdfOnly(open[1]!) };
      divs.push(div);
      stack.push({ div, inner: 0 });
    } else if (/^:{3,}\s*$/.test(line) && stack.length) {
      const { div, inner } = stack.pop()!;
      div.close = i;
      div.height = inner;
      if (stack.length) stack[stack.length - 1]!.inner = Math.max(stack[stack.length - 1]!.inner, inner + 1);
    }
  });
  const skip = new Set<number>();
  for (const d of divs) {
    if (d.close === -1) continue;
    if (d.drop) for (let i = d.open; i <= d.close; i++) skip.add(i);
    const colons = ':'.repeat(3 + d.height);
    lines[d.open] = lines[d.open]!.replace(/^:{3,}/, colons);
    lines[d.close] = colons;
  }
  return lines.filter((_, i) => !skip.has(i)).join('\n');
}

/**
 * Quarto markdown: drops pdf-only divs, `{{< shortcodes >}}`, `#|` cell options and attribute blocks after
 * images and links; turns `@sec-…` cross-refs into the section title (`@fig-…` into "Figure", …); unwraps
 * `{=html}` raw blocks. Fenced divs (`::: {.callout-note}`) then go through normalizeFences.
 */
export function prepareQmd(text: string, anchors?: Map<string, AnchorTarget>): string {
  return mapProse(
    fixDivs(text),
    (prose) =>
      prose
        .replace(/\{\{\{?<[\s\S]*?>\}?\}\}/g, '')
        .replace(/\\(?:index\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|chapterminitoc|noindent|newpage|clearpage|ExampleLabel)\b[ \t]*/g, '')
        .replace(/^[ \t]*\$\$([^\n]+?)\$\$[ \t]*\{#([\w-]+)\}[ \t]*$/gm, (_, math: string, id: string) => `\n<a id="${id}"></a>\n\n$$\n${math.trim()}\n$$\n`)
        .replace(/^([ \t]*[^\n]*?\$\$)[ \t]*\{#([\w-]+)\}[ \t]*$/gm, (_, fence: string, id: string) => `${fence}\n\n<a id="${id}"></a>`)
        .replace(/\\ref\{(pri|alg|eq|sec|fig|tbl)-[\w-]+\}/gi, (_, k: string) => REF_WORDS[k.toLowerCase()] ?? k)
        .replace(/!\[([^\]]*)\]\(([^)]*)\)\{[^}\n]*?fig-alt="([^"]*)"[^}\n]*\}/g, (_, alt: string, src: string, figAlt: string) => `![${alt || figAlt}](${src})`)
        .replace(/(\]\([^)\s]*(?:\s+"[^"]*")?\))\{[^}\n]*\}/g, '$1')
        .replace(/^:[ \t]+(.+?)(?:\s*\{#[\w-]+\})?[ \t]*$/gm, '*Table: $1*')
        .replace(/`\{python\}\s+[^`\n]+`/g, '(computed)')
        .replace(/\[@([\w:-]+(?:\s*;\s*@[\w:-]+)*)\]/g, (_, c: string) => `(${c.replace(/@/g, '').trim()})`)
        .replace(REF, (_, pre: string, id: string, kind: string) => pre + (anchors?.get(id.toLowerCase())?.title ?? anchors?.get(id)?.title ?? REF_WORDS[kind.toLowerCase()] ?? id)),
    (block, info) => {
      const lines = block.split('\n');
      const body = lines.slice(1, -1);
      if (/^\{?\.?(?:tikz|=latex|=tex)\b/.test(info) || body.some((l) => /^#\|\s*(?:echo|include):\s*false\b/.test(l))) return null;
      if (/^\{=html\}/.test(info)) return body.join('\n');
      if (/^\{=/.test(info)) return null;
      const langMatch = info.match(/^\{(\w+)(?:[\s,}].*)?\}$/);
      const open = langMatch ? `${lines[0]!.match(/^(\s*[`~]{3,})/)?.[1] ?? '```'}${langMatch[1]}` : lines[0]!;
      return [open, ...body.filter((l) => !/^#\|/.test(l)), lines[lines.length - 1]].join('\n');
    },
  );
}

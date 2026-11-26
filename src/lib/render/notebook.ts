import type { Element, ElementContent, Root } from 'hast';
import { joinSource, notebookCells, parseNotebook } from '../docs/meta';
import { markdownToHast, normalizeFences } from './pipeline';

type MimeBundle = Record<string, string | string[] | undefined>;

interface Output {
  output_type: string;
  text?: string | string[];
  traceback?: string[];
  data?: MimeBundle;
  // nbformat 3 keeps mime data on the output itself.
  png?: string;
  jpeg?: string;
  html?: string | string[];
  svg?: string | string[];
}

interface Cell {
  cell_type: string;
  source?: string | string[];
  input?: string | string[];
  level?: number;
  metadata?: { tags?: string[] };
  outputs?: Output[];
}

interface Notebook {
  cells?: Cell[];
  worksheets?: { cells: Cell[] }[];
  metadata?: { kernelspec?: { language?: string }; language_info?: { name?: string }; language?: string };
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

const el = (tagName: string, className: string[], children: ElementContent[], properties: Element['properties'] = {}): Element => ({
  type: 'element',
  tagName,
  properties: { className, ...properties },
  children,
});
const text = (value: string): ElementContent => ({ type: 'text', value });
const pre = (cls: string, value: string) => el('pre', [cls], [text(value.replace(ANSI, ''))]);
const img = (mime: string, b64: string) => el('img', [], [], { src: `data:${mime};base64,${b64.replace(/\s+/g, '')}`, alt: '' });

function renderOutput(o: Output): ElementContent | null {
  switch (o.output_type) {
    case 'stream':
      return pre('nb-stream', joinSource(o.text));
    case 'error':
    case 'pyerr':
      return pre('nb-error', (o.traceback ?? []).join('\n'));
    case 'execute_result':
    case 'display_data':
    case 'pyout': {
      const d: MimeBundle = o.data ?? { 'image/png': o.png, 'image/jpeg': o.jpeg, 'text/html': o.html, 'image/svg+xml': o.svg, 'text/plain': o.text };
      const png = d['image/png'];
      const jpeg = d['image/jpeg'];
      const svg = d['image/svg+xml'];
      if (png) return img('image/png', joinSource(png));
      if (jpeg) return img('image/jpeg', joinSource(jpeg));
      if (svg) return img('image/svg+xml', Buffer.from(joinSource(svg), 'utf8').toString('base64'));
      // Raw HTML output is parsed and sanitized with the rest of the doc.
      if (d['text/html']) return el('div', ['nb-html'], [{ type: 'raw', value: cleanNotebookHtml(joinSource(d['text/html'])) } as unknown as ElementContent]);
      if (d['text/plain']) return pre('nb-result', joinSource(d['text/plain']));
      return null;
    }
    default:
      return null;
  }
}

const PROMO_CELL = /^(?:You can order print and ebook versions|The \w+ edition of \*[^*]+\* is available now from \[Bookshop\.org\]|\[Click here to run this notebook on Colab\])/i;

const RST_HTML_LABELS: Record<string, string> = {
  note: 'Note',
  warning: 'Warning',
  tip: 'Tip',
  important: 'Important',
  versionadded: 'Added in version',
  versionchanged: 'Changed in version',
  deprecated: 'Deprecated since version',
};

function cleanNotebookHtml(html: string): string {
  return html
    .replace(
      /(^|<br\s*\/?>)[ \t]*\.\.[ \t]+(note|warning|tip|important|versionadded|versionchanged|deprecated)::[ \t]*([^\n<]*)/gi,
      (_, br: string, kind: string, rest: string) => {
        const label = RST_HTML_LABELS[kind.toLowerCase()] ?? kind;
        return `${br}<strong>${label}${rest.trim() ? ` ${rest.trim()}` : ''}:</strong> `;
      },
    )
    .replace(/``([^`<]+)``/g, '<code>$1</code>')
    .replace(/:(?:ref|numref|eq|term|func|class|meth|mod):`(?:([^`<]*?)\s*<([^>]+)>|([^`]+))`/g, (_, label: string | undefined, _target: string | undefined, bare: string | undefined) => (label?.trim() || bare?.trim() || 'section'));
}

function cleanNotebookMarkdown(md: string): string {
  return md
    .replace(/^[ \t]*\.\.[ \t]+(note|warning|tip|important)::[ \t]*(.*)$/gim, (_, kind: string, rest: string) => `> [!${kind.toUpperCase()}]\n${rest ? `> ${rest}` : '>'}`)
    .replace(/:(?:ref|numref|eq):`(?:([^`<]*?)\s*<([^>]+)>|([^`]+))`/g, (_, label: string | undefined, _target: string | undefined, bare: string | undefined) => (label?.trim() || bare?.trim() || 'section'));
}

/** Markdown cells through the markdown pipeline, code cells as code (Shiki later), outputs per DESIGN.md. */
export async function notebookToHast(json: string): Promise<Root> {
  const nb = parseNotebook<Notebook>(json);
  const lang = (nb.metadata?.kernelspec?.language ?? nb.metadata?.language_info?.name ?? nb.metadata?.language ?? 'python').toLowerCase();
  const root: Root = { type: 'root', children: [] };
  for (const cell of notebookCells(nb) as Cell[]) {
    const tags = cell.metadata?.tags ?? [];
    if (tags.includes('remove-cell') || tags.includes('hide-cell')) continue;
    const src = joinSource(cell.source ?? cell.input);
    if (cell.cell_type === 'markdown' || cell.cell_type === 'heading') {
      if (PROMO_CELL.test(src.trim())) continue;
      const md = cleanNotebookMarkdown(cell.cell_type === 'heading' ? `${'#'.repeat(cell.level ?? 1)} ${src}` : src);
      const { tree } = await markdownToHast(normalizeFences(md));
      if (tree.children.length) root.children.push(el('div', ['nb-cell', 'nb-md'], tree.children as ElementContent[]));
    } else if (cell.cell_type === 'code') {
      const outputs = (cell.outputs ?? []).map(renderOutput).filter((o): o is ElementContent => o !== null);
      root.children.push(
        el('div', ['nb-cell', 'nb-code'], [
          el('pre', [], [el('code', [`language-${lang}`], [text(src)])]),
          ...(outputs.length ? [el('div', ['nb-outputs'], outputs)] : []),
        ]),
      );
    }
  }
  return root;
}

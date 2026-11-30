import type { Element, ElementContent, Root as HastRoot, RootContent } from 'hast';
import type { Blockquote, Paragraph, PhrasingContent, Root as MdastRoot, RootContent as MdastContent } from 'mdast';
import { toString as hastToString } from 'hast-util-to-string';
import { toHtml } from 'hast-util-to-html';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeSlug from 'rehype-slug';
import remarkDirective from 'remark-directive';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import rehypeShikiFromHighlighter from '@shikijs/rehype/core';
import { unified } from 'unified';
import { SKIP, visit } from 'unist-util-visit';
import YAML from 'yaml';
import { mapProse } from '../docs/adapters/util';
import { plainHeading } from '../docs/split';
import { countWords, NOTEBOOK_CODE_WEIGHT } from '../docs/meta';
import type { Heading } from '../types';
import { enhanceTree } from './enhance';
import { rewriteLinks, type LinkContext } from './links';
import { highlighter, langAttr, MAX_HIGHLIGHT_CHARS, THEMES } from './shiki';

export interface Body {
  html: string;
  /** Frontmatter title, else the leading heading removed from the body. */
  title: string | null;
  headings: Heading[];
  words: number;
}

const CALLOUTS: Record<string, string> = {
  note: 'note',
  info: 'note',
  tip: 'tip',
  important: 'important',
  warning: 'warning',
  caution: 'caution',
  danger: 'danger',
};
const calloutLabel = (t: string) => t[0]!.toUpperCase() + t.slice(1);

// ---------- mdast ----------

function calloutTitle(label: string): Paragraph {
  return { type: 'paragraph', data: { hProperties: { className: ['callout-title'] } }, children: [{ type: 'text', value: label }] };
}

/** GitHub alert: a blockquote starting with `[!NOTE]` and friends. */
function githubAlert(node: Blockquote): void {
  const first = node.children[0];
  if (first?.type !== 'paragraph') return;
  const text = first.children[0];
  if (text?.type !== 'text') return;
  const m = text.value.match(/^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\r?\n?/i);
  if (!m) return;
  const kind = m[1]!.toLowerCase();
  text.value = text.value.slice(m[0].length);
  if (!text.value) first.children.shift();
  if (first.children[0]?.type === 'break') first.children.shift();
  if (!first.children.length) node.children.shift();
  node.data = { hName: 'div', hProperties: { className: ['callout', `callout-${kind}`] } };
  node.children.unshift(calloutTitle(calloutLabel(kind)));
}

function directiveToText(node: { name: string; children: PhrasingContent[] }, marker: string): PhrasingContent[] {
  const label = node.children.length ? [{ type: 'text', value: '[' } as PhrasingContent, ...node.children, { type: 'text', value: ']' } as PhrasingContent] : [];
  return [{ type: 'text', value: `${marker}${node.name}` }, ...label];
}

/** Admonitions, heading `{#id}` attributes, and stray directives turned back into text. */
function remarkContent() {
  return (tree: MdastRoot) => {
    visit(tree, (node, index, parent) => {
      switch (node.type) {
        case 'heading': {
          const last = node.children[node.children.length - 1];
          if (last?.type === 'text' && /(\{[#.][^}]*\}|\[\[[\w-]+\]\])\s*$/.test(last.value)) {
            const { explicitId } = plainHeading(last.value);
            last.value = last.value.replace(/\s*\{[#.][^}]*\}\s*$/, '').replace(/\s*\[\[[\w-]+\]\]\s*$/, '');
            if (explicitId) node.data = { ...node.data, hProperties: { ...node.data?.hProperties, id: explicitId } };
          }
          return;
        }
        case 'blockquote':
          githubAlert(node);
          return;
        case 'containerDirective': {
          const lower = node.name.toLowerCase();
          const name = lower.replace(/^callout-/, '');
          // Quarto callouts may be custom (`callout-war-story`); they keep their own type.
          const kind = CALLOUTS[name] ?? (lower.startsWith('callout-') && /^[a-z][\w-]*$/.test(name) ? name : undefined);
          const labelIdx = node.children.findIndex((c) => c.type === 'paragraph' && c.data?.directiveLabel);
          const label = labelIdx === -1 ? null : (node.children.splice(labelIdx, 1)[0] as Paragraph);
          if (kind) {
            node.data = { hName: 'div', hProperties: { className: ['callout', `callout-${kind}`] } };
            // Without a title attribute, Quarto uses the callout's leading heading as its title.
            const head = !label && node.children[0]?.type === 'heading' ? (node.children.shift() as { children: PhrasingContent[] }) : null;
            const title = label
              ? { ...label, data: { hProperties: { className: ['callout-title'] } } }
              : head
                ? ({ type: 'paragraph', data: { hProperties: { className: ['callout-title'] } }, children: head.children } as Paragraph)
                : calloutTitle(calloutLabel(kind.replace(/-/g, ' ')));
            node.children.unshift(title);
          } else {
            node.data = { hName: 'div' };
            if (label) node.children.unshift(label);
          }
          return;
        }
        case 'leafDirective':
          if (parent && index !== undefined) {
            parent.children.splice(index, 1, { type: 'paragraph', children: directiveToText(node, '::') } as MdastContent as never);
            return [SKIP, index + 1];
          }
          return;
        case 'textDirective':
          if (parent && index !== undefined) {
            const repl = directiveToText(node, ':');
            parent.children.splice(index, 1, ...(repl as never[]));
            return [SKIP, index + repl.length];
          }
          return;
      }
    });
  };
}

/**
 * Display math must have its `$$` delimiters on lines of their own, or the markdown parser opens a math
 * block that runs to the end of the doc. Rewrites `$$x = y$$`, `$$\begin{aligned}` … `\end{aligned}$$`,
 * inline `$$x$$` mid-sentence, trailing `$$` after prose (`Return the sum $$`), closing `$$` with trailing
 * punctuation/labels (`$$, where ...`), and bare MathJax `\begin{equation|align|gather|multline}` blocks.
 */
function dedentMath(s: string): string {
  const lines = s.trim().split('\n');
  return lines.map((l) => l.replace(/^[ \t]{2,}/, '  ')).join('\n');
}

function wrapBareMathEnvs(prose: string): string {
  // First pass: convert \[...\] and \(...\) outside existing $$...$$ blocks.
  const step1 = prose
    .split(/(\$\$[\s\S]*?\$\$)/g)
    .map((chunk, idx) => {
      if (idx % 2 === 1) return chunk;
      return chunk
        .replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `\n\n$$\n${dedentMath(m)}\n$$\n\n`)
        .replace(/\\\(\s*(\\begin\{[A-Za-z*]+\}[\s\S]+?\\end\{[A-Za-z*]+\})\s*\\\)/g, (_, m: string) => `\n\n$$\n${dedentMath(m)}\n$$\n\n`)
        .replace(/(?<![\\\w])\\\(\s*([^\n]+?)\s*\\\)/g, (all, m: string) => (/\\[A-Za-z]|[_^=]/.test(m) ? `$${m.trim()}$` : all));
    })
    .join('');

  // Second pass: re-split on $$...$$ so newly wrapped blocks are never double-wrapped.
  return step1
    .split(/(\$\$[\s\S]*?\$\$)/g)
    .map((chunk, idx) => {
      if (idx % 2 === 1) return chunk;
      return chunk.replace(
        /(^|\n)([ \t]*)(\\begin\{(equation|align|aligned|gather|eqnarray|multline|pmatrix|bmatrix|vmatrix|cases)(\*?)\}[\s\S]*?\\end\{\4\5\})([ \t]*[,.;:]?[ \t]*)(?=\n|$)/g,
        (_, pre: string, _indent: string, env: string, _kind: string, _star: string, punct: string) => `${pre}$$\n${dedentMath(env)}${punct.trim()}\n$$`,
      );
    })
    .join('');
}

/** Protects inline backtick code spans while rewriting math/currency delimiters in prose. */
function withCodeSpansProtected(prose: string, fn: (s: string) => string): string {
  const spans: string[] = [];
  const masked = prose.replace(/(`+)([^`]|(?!\1)`)*\1/g, (m) => `\u0000CODE${spans.push(m) - 1}\u0000`);
  return fn(masked).replace(/\u0000CODE(\d+)\u0000/g, (_, i: string) => spans[Number(i)]!);
}

function splitDisplayMath(text: string): string {
  return mapProse(text, (fullProse) =>
    withCodeSpansProtected(fullProse, (rawProse) => {
      // Escape slang `$$$`+, table `| $$ |` cells, `\$$` inside inline `$...\$$`, and prose currency `$100` using `&#36;` (never `\$`, which remark-math misparses across pairs).
      const preCleaned = rawProse
        .replace(/(?<!\\)\${3,}/g, (m) => '&#36;'.repeat(m.length))
        .replace(/(?<=\|[ \t]*)\$\$(?=[ \t]*\|)/g, '&#36;&#36;')
        .replace(/(?<![\\$])\$((?:\\\$|[^$\n])+?)(?<!\\)\$(?!\$)/g, (all, inner: string) => {
          if (inner.includes('\\$')) return `$${inner.replace(/\\\$/g, '\\textdollar ')}$`;
          return all;
        })
        .replace(
          /(?<![\\$\w])\$(\d[\d,]*(?:\.\d+)?(?:\s*(?:[kKmMbBtT]\b|million|billion|trillion)|\b))(?!\$|[\d,.\s]*\$|[ \t]*[+\-*/^_=\\<>]|[^$\n]*\\[A-Za-z])/g,
          '&#36;$1',
        );

      // Convert single-line `$$...$$` pairs FIRST so `$$x$$, $$y$$` and `$$f(x)$$` are never mistaken for prose `$$`.
      const inlineCleaned = preCleaned.replace(/(?<!\\)\$\$((?:(?!\$\$)[^\n])+?)\$\$/g, (all, inner: string, offset: number, str: string) => {
        const lineStart = str.lastIndexOf('\n', offset - 1) + 1;
        const lineEndIdx = str.indexOf('\n', offset + all.length);
        const lineEnd = lineEndIdx === -1 ? str.length : lineEndIdx;
        const before = str.slice(lineStart, offset).trim();
        const after = str.slice(offset + all.length, lineEnd).trim();
        if (!before && !after) return `\n$$\n${inner.trim()}\n$$\n`;
        if (!before && /^[,.;:]\s*$/.test(after)) return `\n$$\n${inner.trim()}${after}\n$$\n`;
        return `$${inner.trim()}$`;
      });

      const out: string[] = [];
      let pendingRaw: string[] = [];
      let pendingFormatted: string[] = [];
      let open = false;

      const abandonPending = () => {
        if (pendingRaw.length) {
          out.push(pendingRaw[0]!.replace(/(?<!\\)\$\$/, '&#36;&#36;'), ...pendingRaw.slice(1));
        }
        pendingRaw = [];
        pendingFormatted = [];
        open = false;
      };

      for (const line of inlineCleaned.split('\n')) {
        const mOpen = !open ? line.match(/^([ \t]*)(.*?)(?<!\\)\$\$(.*)$/) : null;
        if (!open && mOpen) {
          const indent = mOpen[1]!;
          const fenceIndent = indent.replace(/\t/g, '  ').slice(0, 2);
          const before = mOpen[2]!;
          const after = mOpen[3]!;
          // A lone `$$` mid-sentence with prose on both sides (`wasted $$ and`, `$$-discount`, `lost $$, slower`) is money slang, not display math.
          if (before.trim() && after.trim() && !/[\\={^_]/.test(after)) {
            out.push(line.replace(/(?<!\\)\$\$/, '&#36;&#36;'));
            continue;
          }
          pendingRaw = [line];
          pendingFormatted = [];
          if (before.trim()) pendingFormatted.push(indent + before.trimEnd(), '');
          pendingFormatted.push(`${fenceIndent}$$`);
          if (after.trim()) pendingFormatted.push(fenceIndent + after.trimStart());
          open = true;
        } else if (open) {
          if (/^[ \t]*#{1,6}[ \t]/.test(line)) {
            abandonPending();
            out.push(line);
            continue;
          }
          const mClose = line.match(/^([ \t]*)(.*?)(?<!\\)\$\$(.*)$/);
          if (mClose) {
            const fenceIndent = mClose[1]!.replace(/\t/g, '  ').slice(0, 2);
            const mathTail = mClose[2]!;
            const rest = mClose[3]!.trim();
            const punct = rest.match(/^([,.;:])\s*(.*)$/);
            if (punct) {
              pendingFormatted.push(`${fenceIndent}${mathTail.trimStart()}${punct[1]}`.trimEnd(), `${fenceIndent}$$`);
              if (punct[2]) pendingFormatted.push('', fenceIndent + punct[2]);
            } else {
              if (mathTail.trim()) pendingFormatted.push(fenceIndent + mathTail.trimStart());
              pendingFormatted.push(`${fenceIndent}$$`);
              if (rest) pendingFormatted.push('', fenceIndent + rest);
            }
            out.push(...pendingFormatted);
            pendingRaw = [];
            pendingFormatted = [];
            open = false;
          } else {
            pendingRaw.push(line);
            pendingFormatted.push(line.replace(/^[ \t]{4,}/, '  '));
          }
        } else {
          out.push(line);
        }
      }
      if (open) abandonPending();
      return wrapBareMathEnvs(out.join('\n'));
    }),
  );
}

/** MkDocs / Python-Markdown `!!! kind "Title"` indented blocks -> `:::kind[Title]`. */
function mkdocsAdmonitions(prose: string): string {
  const lines = prose.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(/^( {0,3})(?:!!!|\?\?\?\+?)[ \t]+([\w-]+)(?:[ \t]+"([^"]*)")?[ \t]*$/);
    if (!m) {
      out.push(lines[i]!);
      continue;
    }
    const base = m[1]!;
    const minIndent = base.length + 4;
    const body: string[] = [];
    let j = i + 1;
    while (j < lines.length) {
      const l = lines[j]!;
      const exp = l.replace(/\t/g, '    ');
      if (!l.trim()) body.push('');
      else if (exp.length - exp.trimStart().length >= minIndent) body.push(exp.slice(minIndent));
      else break;
      j++;
    }
    while (body.length && !body[body.length - 1]!.trim()) body.pop();
    if (!body.length) {
      out.push(lines[i]!);
      continue;
    }
    const head = m[3] ? `${base}:::${m[2]}[${m[3]}]` : `${base}:::${m[2]}`;
    out.push(head, ...body.map((b) => (b ? base + b : '')), `${base}:::`);
    i = j - 1;
  }
  return out.join('\n');
}

/** Docusaurus `:::tip Title` (legacy) -> `:::tip[Title]`; pandoc/Quarto `::: {.callout-note}` -> `:::callout-note`. */
export function normalizeFences(text: string): string {
  const cleaned = mapProse(text, (prose) =>
    mkdocsAdmonitions(
      prose
        .replace(/<script\b[^>]*type\s*=\s*["']math\/tex;\s*mode=display["'][^>]*>([\s\S]*?)<\/script>/gi, (_, m: string) => `\n\n$$\n${m.trim()}\n$$\n\n`)
        .replace(/<script\b[^>]*type\s*=\s*["']math\/tex["'][^>]*>([\s\S]*?)<\/script>/gi, (_, m: string) => `$${m.trim()}$`)
        .replace(/\{:[ \t]*[.#a-zA-Z][^}\n]*\}/g, ''),
    ),
  );
  return splitDisplayMath(cleaned).replace(/^( {0,3})(:{3,})[ \t]*(\{[^}\n]*\}|[A-Za-z][\w-]*)[ \t]*([^\n]*)$/gm, (all, indent: string, colons: string, head: string, rest: string) => {
    if (head.startsWith('{')) {
      const cls = head.match(/\.([\w-]+)/)?.[1];
      const title = head.match(/title\s*=\s*"([^"]*)"/)?.[1];
      return `${indent}${colons}${cls ?? 'div'}${title ? `[${title}]` : ''}`;
    }
    if (!rest || rest.startsWith('[') || rest.startsWith('{')) return all;
    return `${indent}${colons}${head}[${rest.trim()}]`;
  });
}

const mdProcessor = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ['yaml', 'toml'])
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkDirective)
  .use(remarkContent)
  .use(remarkRehype, { allowDangerousHtml: true, clobberPrefix: '' });

/** Markdown -> hast (raw HTML still unparsed) and the frontmatter title. */
export async function markdownToHast(text: string): Promise<{ tree: HastRoot; fmTitle: string | null }> {
  const mdast = mdProcessor.parse(text);
  let fmTitle: string | null = null;
  const yamlNode = mdast.children.find((c) => c.type === 'yaml');
  if (yamlNode && 'value' in yamlNode) {
    try {
      const fm = YAML.parse(yamlNode.value, { logLevel: 'silent' }) as { title?: unknown } | null;
      if (fm && typeof fm.title === 'string') fmTitle = plainHeading(fm.title).text || null;
    } catch {}
  }
  const tree = (await mdProcessor.run(mdast)) as HastRoot;
  return { tree, fmTitle };
}

// ---------- hast ----------

const SELF_CLOSING_JSX = /<([A-Z][\w.]*)((?:\s(?:[^<>"'{}/]|\/(?!>)|"[^"]*"|'[^']*'|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})*)?)\s*\/>/g;

/** `<Youtube id="x" />` would swallow the rest of the doc in an HTML parser; close it explicitly. */
function closeJsx(tree: HastRoot): void {
  visit(tree, 'raw', (node) => {
    node.value = node.value.replace(SELF_CLOSING_JSX, '<$1$2></$1>');
  });
}

const el = (tagName: string, properties: Element['properties'], children: ElementContent[]): Element => ({ type: 'element', tagName, properties, children });

/** Known MDX components get explicit mappings; unknown ones are unwrapped by the sanitizer. */
function mapComponents(tree: HastRoot): void {
  visit(tree, 'element', (node, index, parent) => {
    if (!parent || index === undefined) return;
    if (node.tagName === 'tip') {
      const warning = 'warning' in node.properties && String(node.properties.warning) !== 'false';
      const kind = warning ? 'warning' : 'tip';
      node.tagName = 'div';
      node.properties = { className: ['callout', `callout-${kind}`] };
      node.children.unshift(el('p', { className: ['callout-title'] }, [{ type: 'text', value: calloutLabel(kind) }]));
    } else if (node.tagName === 'youtube') {
      const id = String(node.properties.id ?? '').replace(/[^\w-]/g, '');
      const url = `https://www.youtube.com/watch?v=${id}`;
      parent.children.splice(index, 1, ...(id ? [el('a', { href: url }, [{ type: 'text', value: url }])] : []));
      return [SKIP, index + 1];
    } else if (node.tagName === 'frameworkswitchcourse') {
      parent.children.splice(index, 1);
      return [SKIP, index];
    } else if (node.tagName === 'listing') {
      // mdBook <Listing number="4-1" file-name="src/main.rs" caption="…"> -> figure with its caption.
      const p = node.properties;
      const label = [p.number ? `Listing ${String(p.number)}` : '', p.caption ? String(p.caption) : ''].filter(Boolean).join(': ');
      const file = p.fileName ?? p['file-name'];
      node.tagName = 'figure';
      node.properties = {};
      if (file) node.children.unshift(el('p', {}, [el('code', {}, [{ type: 'text', value: `Filename: ${String(file)}` }])]));
      if (label) node.children.push(el('figcaption', {}, [{ type: 'text', value: label }]));
    }
  });
}

const MATHML_TAGS = [
  'math',
  'mi',
  'mn',
  'mo',
  'mrow',
  'msup',
  'msub',
  'msubsup',
  'mfrac',
  'msqrt',
  'mroot',
  'mtable',
  'mtr',
  'mtd',
  'mtext',
  'mspace',
  'mover',
  'munder',
  'munderover',
  'mpadded',
  'mstyle',
  'menclose',
  'mphantom',
  'mfenced',
  'semantics',
  'annotation',
];
const MATHML_ATTRS = [
  'mathvariant',
  'stretchy',
  'fence',
  'separator',
  'accent',
  'accentunder',
  'columnalign',
  'rowalign',
  'columnspacing',
  'rowspacing',
  'linethickness',
  'scriptlevel',
  'displaystyle',
  'width',
  'height',
  'depth',
  'lspace',
  'rspace',
  'minsize',
  'maxsize',
  'encoding',
];

const SVG_PRIMITIVES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'image']);

function sanitizeSvgNode(node: Element): boolean {
  let hasShape = false;
  const clean = (elNode: Element) => {
    if (elNode.properties) {
      for (const k of Object.keys(elNode.properties)) {
        if (/^on/i.test(k)) delete elNode.properties[k];
        else if (/^(href|xLinkHref|xlinkHref|src)$/i.test(k) && /^\s*(?:javascript|vbscript|data:text)/i.test(String(elNode.properties[k]))) {
          delete elNode.properties[k];
        }
      }
    }
    elNode.children = elNode.children.filter((c) => {
      if (c.type !== 'element') return true;
      const tag = c.tagName.toLowerCase();
      if (tag === 'script' || tag === 'foreignobject') return false;
      if (SVG_PRIMITIVES.has(tag)) hasShape = true;
      clean(c);
      return true;
    });
  };
  clean(node);
  return hasShape;
}

/** Turns non-icon inline diagram `<svg>` elements into sandboxed base64 SVG `<img>` elements before sanitizing. */
function svgToDataImg(tree: HastRoot): void {
  visit(tree, 'element', (node, index, parent) => {
    if (!parent || index === undefined || node.tagName.toLowerCase() !== 'svg') return;
    const clsList = Array.isArray(node.properties?.className) ? node.properties.className.map(String) : [];
    if (clsList.some((c) => /\bicon\b|^icon-/i.test(c))) return;
    const px = (v: unknown) => {
      const s = String(v ?? '').trim();
      return /^\d+(?:\.\d+)?(?:px)?$/i.test(s) ? parseFloat(s) : NaN;
    };
    const w = px(node.properties?.width);
    const h = px(node.properties?.height);
    if ((Number.isFinite(w) && w > 0 && w <= 36) || (Number.isFinite(h) && h > 0 && h <= 36)) return;
    if (!sanitizeSvgNode(node)) return;
    node.properties = { ...node.properties, xmlns: 'http://www.w3.org/2000/svg' };
    const src = `data:image/svg+xml;base64,${Buffer.from(toHtml(node), 'utf8').toString('base64')}`;
    parent.children.splice(index, 1, el('img', { src, alt: '' }, []));
    return [SKIP, index + 1];
  });
}

const schema = {
  ...defaultSchema,
  tagNames: [...new Set([...defaultSchema.tagNames!, 'figure', 'figcaption', 'caption', 'colgroup', 'col', 'mark', 'small', 'u', 'abbr', 'cite', 'details', 'summary', 'aside', 'kbd', 'dl', 'dt', 'dd', ...MATHML_TAGS])],
  strip: [
    ...(defaultSchema.strip ?? []),
    'style',
    'template',
    'noscript',
    'iframe',
    'svg',
    'head',
    'title',
    'textarea',
    'select',
    'button',
    'object',
    'embed',
    'canvas',
    'video',
    'audio',
  ],
  attributes: {
    ...defaultSchema.attributes,
    code: [['className', /^language-./, 'math-inline', 'math-display']],
    div: [...(defaultSchema.attributes!.div ?? []), ['className', /^callout(-[\w-]+)?$/, /^nb-[\w-]+$/]],
    p: [['className', 'callout-title']],
    pre: [['className', /^nb-[\w-]+$/]],
    math: ['xmlns', 'display', 'alttext'],
    ...Object.fromEntries(MATHML_TAGS.filter((t) => t !== 'math').map((t) => [t, MATHML_ATTRS])),
  },
  protocols: { ...defaultSchema.protocols, src: ['http', 'https', 'data'] },
} as typeof defaultSchema;

const BADGE_SRC = /(shields\.io|trendshift\.io|star-history\.com|badgen\.net|badge\.fury\.io|codecov\.io|travis-ci\.(org|com)|buymeacoffee\.com|ko-fi\.com|patreon\.com|opencollective\.com|colab-badge\.svg|codespaces\/badge\.svg|dcbadge\.vercel\.app|contributor-overtime-api\.apiseven\.com|external-logos\/(?:coddy|fem)_logo|\/workflows\/[^/]+\/badge\.svg|\.github\/banner)/i;

function hasMedia(node: Element): boolean {
  return node.children.some((c) => c.type === 'element' && (c.tagName === 'img' || hasMedia(c)));
}

/** Removes repo promo badges, sponsor images, and banner links left empty after stripping them. */
function stripRepoNoise(tree: HastRoot): void {
  visit(tree, 'element', (node, index, parent) => {
    if (!parent || index === undefined) return;
    if (node.tagName === 'img' && typeof node.properties.src === 'string' && BADGE_SRC.test(node.properties.src)) {
      parent.children.splice(index, 1);
      return [SKIP, index];
    }
  });
  visit(tree, 'element', (node, index, parent) => {
    if (!parent || index === undefined || node.tagName !== 'a') return;
    const href = typeof node.properties.href === 'string' ? node.properties.href.trim() : '';
    const hasAnchor = typeof node.properties.id === 'string' || typeof node.properties.name === 'string';
    if (!hasAnchor && href && !hasMedia(node) && !hastToString(node).trim()) {
      parent.children.splice(index, 1);
      return [SKIP, index];
    }
  });
}

const RESERVED_IDS = new Set(['appShell', 'appMain', 'appReadBar', 'readerToc', 'readerOutline', 'notesPanel', 'cmdPalette', 'readPrefsMenu', 'readPrefsBtn']);

/**
 * Heading and anchor ids belong to third-party docs inside `.prose`; drop the `user-content-` clobber
 * prefix on non-reserved ids so cross-references (`#eq_...`, `#sec_...`) resolve cleanly. Also drops empty `<p>`s.
 */
function tidy(tree: HastRoot): void {
  visit(tree, 'element', (node, index, parent) => {
    const id = node.properties.id;
    if (typeof id === 'string' && id.startsWith('user-content-')) {
      const cleanId = id.slice(13);
      if (cleanId && !RESERVED_IDS.has(cleanId)) node.properties.id = cleanId;
    }
    const name = node.properties.name;
    if (node.tagName === 'a' && typeof name === 'string' && name.startsWith('user-content-')) {
      const cleanName = name.slice(13);
      if (cleanName && !RESERVED_IDS.has(cleanName)) node.properties.name = cleanName;
    }
    if (node.tagName === 'p' && parent && index !== undefined && node.children.every((c) => c.type === 'text' && !c.value.trim())) {
      parent.children.splice(index, 1);
      return [SKIP, index];
    }
  });
}

/** `{.python .input}`, `python3`, `c++` and the like -> a Shiki language id. */
const LANG_ALIASES: Record<string, string> = { python3: 'python', py3: 'python', ipython: 'python', ipython3: 'python', 'c++': 'cpp', 'objective-c': 'objc', golang: 'go', console: 'shellsession' };
function normalizeCodeLang(tree: HastRoot): void {
  visit(tree, 'element', (node) => {
    if (node.tagName !== 'code' || !Array.isArray(node.properties.className)) return;
    node.properties.className = node.properties.className.map((c) => {
      const m = String(c).match(/^language-\{?\.?([\w+#-]+)/);
      if (!m || c === 'language-math') return c;
      const lang = m[1]!.toLowerCase();
      return `language-${LANG_ALIASES[lang] ?? lang}`;
    });
  });
}

const isElement = (n: RootContent | ElementContent | undefined): n is Element => n?.type === 'element';
const hasClass = (n: Element, c: string) => Array.isArray(n.properties.className) && n.properties.className.includes(c);

/**
 * Removes the heading that duplicates the doc title: the only top-level h1, or a leading h2 when there is
 * no h1 (or the doc is a virtual part). A notebook's first markdown cell counts as top level.
 */
const looseText = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function takeTitle(tree: HastRoot, isPart: boolean, fmTitle: string | null, expect?: string): string | null {
  let container: HastRoot | Element = tree;
  const firstEl = tree.children.find(isElement);
  if (firstEl && hasClass(firstEl, 'nb-md')) {
    // Notebooks may have a short preamble cell before the heading cell (before any code cell).
    for (const child of tree.children) {
      if (!isElement(child)) continue;
      if (hasClass(child, 'nb-code')) break;
      if (hasClass(child, 'nb-md') && child.children.some((c) => isElement(c) && /^h[1-3]$/.test(c.tagName))) {
        container = child;
        break;
      }
    }
  } else if (firstEl?.tagName === 'div' && !hasClass(firstEl, 'callout') && !hasClass(firstEl, 'codeblock') && !hasClass(firstEl, 'nb-code')) {
    const inner = firstEl.children.filter(isElement);
    if (inner[0]?.tagName === 'h1' && inner.length <= 2) container = firstEl;
  }
  const els = (container.children as (RootContent | ElementContent)[]).filter(isElement);
  const headings = els.filter((e) => /^h[1-6]$/.test(e.tagName));
  const first = headings[0];
  if (!first) return null;
  const h1s = headings.filter((h) => h.tagName === 'h1').length;
  const leading = els[0] === first && (first.tagName === 'h1' || first.tagName === 'h2');
  const text = hastToString(first).trim();
  // Flat pages that reuse h1 for sections: a leading heading matching the TOC title is still the title.
  const matches = !!expect && !!text && (looseText(expect).includes(looseText(text)) || looseText(text).includes(looseText(expect)));
  const ok = (first.tagName === 'h1' && (h1s === 1 || leading)) || (leading && (isPart || h1s === 0 || matches));
  // A frontmatter title wins; the heading is only dropped when it repeats it, and never when it is all there is.
  const alone = tree.children.filter(isElement).length === 1 && els.length === 1 && hastToString(tree).trim() === text;
  const fmMatches = !fmTitle || looseText(text) === looseText(fmTitle) || (!!expect && looseText(text) === looseText(expect)) || (fmTitle && looseText(fmTitle).startsWith(looseText(text)));
  if (!ok || !text || alone || !fmMatches) return null;
  (container.children as unknown[]).splice((container.children as unknown[]).indexOf(first), 1);
  // If a series banner H1 ("Kernel initialization. Part 3.") was followed immediately by an H2 matching `expect`, drop that duplicate subtitle too.
  if (expect) {
    const rem = (container.children as (RootContent | ElementContent)[]).filter(isElement);
    const next = rem[0];
    if (next && /^h[12]$/.test(next.tagName) && looseText(hastToString(next)) === looseText(expect) && rem.length > 1) {
      (container.children as unknown[]).splice((container.children as unknown[]).indexOf(next), 1);
    }
  }
  return text;
}

function collect(tree: HastRoot): { headings: Heading[]; words: number } {
  const headings: Heading[] = [];
  let words = 0;
  // Notebook code cells count at NOTEBOOK_CODE_WEIGHT; other code blocks and math not at all.
  let code = 0;
  for (const cell of tree.children) {
    if (cell.type === 'element' && hasClass(cell, 'nb-code')) {
      const pre = cell.children.find((c): c is Element => c.type === 'element' && c.tagName === 'pre');
      if (pre) code += countWords(hastToString(pre));
    }
  }
  words += Math.round(code * NOTEBOOK_CODE_WEIGHT);
  visit(tree, (node) => {
    if (node.type === 'text') {
      words += countWords(node.value);
      return;
    }
    if (node.type !== 'element') return;
    if (node.tagName === 'pre' || (node.tagName === 'code' && hasClass(node, 'language-math'))) return SKIP;
    const m = node.tagName.match(/^h([1-4])$/);
    if (m && typeof node.properties.id === 'string') headings.push({ depth: Number(m[1]), text: hastToString(node).trim(), id: node.properties.id });
  });
  return { headings, words };
}

const rawProcessor = unified().use(rehypeRaw);
const sanitizeProcessor = unified().use(rehypeSanitize, schema);
const slugProcessor = unified().use(rehypeSlug);
const katexProcessor = unified().use(rehypeKatex, { strict: 'ignore' });
let shikiTransform: Promise<(tree: HastRoot) => unknown> | null = null;

async function highlight(tree: HastRoot): Promise<void> {
  shikiTransform ??= highlighter().then((h) =>
    rehypeShikiFromHighlighter(h, {
      themes: THEMES,
      defaultColor: false,
      lazy: true,
      defaultLanguage: 'text',
      fallbackLanguage: 'text',
      transformers: [langAttr],
      onError: () => {},
    }) as (tree: HastRoot) => unknown,
  );
  // Huge blocks or pathological single lines stay plain: TextMate regexes stall on 10k+ char lines.
  visit(tree, 'element', (node) => {
    if (node.tagName === 'pre') {
      const text = hastToString(node);
      if (text.length > MAX_HIGHLIGHT_CHARS || /[^\n]{4000}/.test(text)) {
        node.properties.className = ['plain'];
        const code = node.children.find(isElement);
        if (code) code.properties.className = [];
        return SKIP;
      }
    }
  });
  await (await shikiTransform)(tree);
}

/** Normalizes MathJax-era / non-KaTeX TeX constructs so KaTeX renders equations cleanly across all books. */
export function normalizeTex(tex: string): string {
  let out = tex
    .replace(/(?<!\\)\\\[|(?<!\\)\\\]/g, '')
    .replace(/\\textdollar\s?/g, '\\$')
    .replace(/>\{\\displaystyle\}/g, '')
    .replace(/\\(begin|end)\{(?:eqnarray|align)\*?\}/g, '\\$1{aligned}')
    .replace(/\\(?:label|tag)\{[^{}]*\}|\\nonumber\b|\\notag\b/g, '')
    .replace(/\\(text(?:rm|tt|bf|it|sf)?|mathrm|operatorname)\{([^{}]*)\}/g, (_, cmd: string, body: string) => {
      const escaped = body
        .replace(/\$([^$]+)\$/g, (_, m: string) => `}${m}\\${cmd}{`)
        .replace(/(?<!\\)_/g, '\\_')
        .replace(/(?<!\\)#/g, '\\#')
        .replace(/(?<!\\)&/g, '\\&');
      return `\\${cmd}{${escaped}}`
        .replace(/[\u00b5\u03bc]/g, `}\\mu\\${cmd}{`)
        .replace(/\u03bb/g, `}\\lambda\\${cmd}{`)
        .replace(new RegExp(`\\\\${cmd}\\{\\}`, 'g'), '');
    })
    .replace(/[\u00b5\u03bc]/g, '\\mu ')
    .replace(/\u03bb/g, '\\lambda ')
    .replace(/([_^])(\\(?:bar|hat|tilde|dot|ddot|vec|overline|underline|text(?:rm|tt|bf|it|sf)?|mathrm|mathbf|mathcal|operatorname)(?:\{[^{}]*\}|\\[A-Za-z]+))/g, '$1{$2}')
    .replace(/([_^])(\\(?:max|min|sup|inf|lim|log|exp|arg|det|dim|ker|deg|hom|Pr|sin|cos|tan))\b/g, '$1{$2}')
    .replace(/(\\(?:big|Big|bigg|Bigg)[lr]?)\{(\\\||[|()[\].])\}/g, '$1$2')
    .replace(/\\mod(?=\s*(?:$|[}\\)]))/g, '\\mathrm{mod}')
    .replace(/\^'/g, '^{\\prime}')
    .replace(/^\s*\\\s*$/, '');
  const lefts = (out.match(/\\left\b/g) ?? []).length;
  const rights = (out.match(/\\right\b/g) ?? []).length;
  if (rights === lefts + 1) out = out.replace(/\\right\)\s*$/, '');
  return out;
}

/** Parse raw HTML, map components, convert diagram SVGs, sanitize, slug headings and take the title heading. */
export async function cleanHast(
  tree: HastRoot,
  isPart: boolean,
  fmTitle: string | null,
  expect?: string,
  keepTitle = false,
): Promise<{ tree: HastRoot; title: string | null }> {
  closeJsx(tree);
  let t = (await rawProcessor.run(tree)) as HastRoot;
  mapComponents(t);
  svgToDataImg(t);
  t = (await sanitizeProcessor.run(t)) as HastRoot;
  stripRepoNoise(t);
  tidy(t);
  t = (await slugProcessor.run(t)) as HastRoot;
  const title = keepTitle ? fmTitle : (fmTitle ?? takeTitle(t, isPart, null, expect));
  if (!keepTitle && fmTitle) takeTitle(t, isPart, fmTitle, expect);
  return { tree: t, title };
}

const PREVIEW_DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[a-z0-9+/=\s]+$/i;

function sanitizePreviewLinks(tree: HastRoot): void {
  visit(tree, 'element', (el) => {
    if (el.tagName === 'a' && typeof el.properties.href === 'string') {
      const href = el.properties.href.trim();
      if (/^https?:\/\//i.test(href) || href.startsWith('//')) {
        el.properties.rel = ['noopener', 'noreferrer'];
        const cur = el.properties.className;
        el.properties.className = Array.isArray(cur) ? [...cur, 'ext'] : typeof cur === 'string' ? [cur, 'ext'] : ['ext'];
      }
    } else if (el.tagName === 'img' && typeof el.properties.src === 'string') {
      const src = el.properties.src.trim();
      if (/^data:/i.test(src)) {
        if (!PREVIEW_DATA_IMAGE.test(src)) delete el.properties.src;
      } else if (/^https?:\/\//i.test(src) || src.startsWith('//')) {
        el.properties.referrerPolicy = 'no-referrer';
      }
      el.properties.loading = 'lazy';
    }
  });
}

/**
 * Shared tail of every HTML-producing renderer: clean (sanitize, slug, title), rewrite links, then KaTeX and
 * Shiki (their output is trusted, so they run after sanitizing).
 */
export async function finishHast(
  tree: HastRoot,
  ctx: LinkContext | null,
  isPart: boolean,
  fmTitle: string | null = null,
  expect?: string,
  keepTitle = false,
): Promise<Body> {
  const clean = await cleanHast(tree, isPart, fmTitle, expect, keepTitle);
  let t = clean.tree;
  const { headings, words } = collect(t);
  if (ctx) rewriteLinks(t, ctx);
  else sanitizePreviewLinks(t);
  visit(t, 'element', (node) => {
    if (node.tagName === 'code' && (hasClass(node, 'language-math') || hasClass(node, 'math-inline') || hasClass(node, 'math-display'))) {
      for (const c of node.children) if (c.type === 'text') c.value = normalizeTex(c.value);
    }
  });
  t = (await katexProcessor.run(t)) as HastRoot;
  normalizeCodeLang(t);
  await highlight(t);
  enhanceTree(t);
  return { html: toHtml(t), title: clean.title, headings, words };
}

export interface Section {
  /** Heading text; empty for the text before the first heading. */
  heading: string;
  /** Heading id for a `#` deep link. */
  anchor: string;
  text: string;
}

const BLOCK = /^(p|li|pre|div|blockquote|tr|h[1-6]|dd|dt|figcaption|table|ul|ol|section)$/;

/** Plain text with line breaks between blocks (math kept as its TeX source). */
function plainText(nodes: (RootContent | ElementContent)[]): string {
  let out = '';
  const walk = (list: (RootContent | ElementContent)[]) => {
    for (const n of list) {
      if (n.type === 'text') out += n.value;
      else if (n.type === 'element') {
        if (n.tagName === 'img' && typeof n.properties.alt === 'string') out += ` ${n.properties.alt} `;
        walk(n.children);
        if (BLOCK.test(n.tagName)) out += '\n';
      }
    }
  };
  walk(nodes);
  return out.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

/**
 * Search-index view of a doc: its title and its text split at h1–h3 headings, from the same cleaned tree
 * the reader renders (no links, KaTeX or Shiki).
 */
export async function sectionsOf(tree: HastRoot, isPart: boolean, fmTitle: string | null = null, expect?: string): Promise<{ title: string | null; sections: Section[] }> {
  const { tree: t, title } = await cleanHast(tree, isPart, fmTitle, expect);
  const sections: Section[] = [];
  let cur: Section = { heading: '', anchor: '', text: '' };
  let buf: (RootContent | ElementContent)[] = [];
  const flush = () => {
    cur.text = plainText(buf);
    if (cur.text || cur.heading) sections.push(cur);
    buf = [];
  };
  // Top-level headings split sections; a notebook's cells are unwrapped first.
  const top = t.children.flatMap((n) => (n.type === 'element' && hasClass(n, 'nb-cell') ? n.children : [n]));
  for (const n of top) {
    if (n.type === 'element' && /^h[1-3]$/.test(n.tagName)) {
      flush();
      cur = { heading: hastToString(n).trim(), anchor: typeof n.properties.id === 'string' ? n.properties.id : '', text: '' };
    } else buf.push(n);
  }
  flush();
  return { title, sections };
}

import type { Element, ElementContent, Root, RootContent } from 'hast';
import rehypeParse from 'rehype-parse';
import { unified } from 'unified';
import { SKIP, visit } from 'unist-util-visit';
import { iconSvg } from '../../components/icons';

/**
 * Presentation markup around rendered docs, built on the hast tree (never by rewriting HTML text, where
 * attribute values could be mistaken for tags): code blocks get a language bar and copy button, headings
 * hover anchors, tables a scroll wrapper, and a paragraph holding only a titled image becomes a figure.
 * Class names and structure match what the page styles expect (`.codeblock`, `.anchor`, `.table-wrap`).
 */

const el = (tagName: string, properties: Element['properties'], children: ElementContent[]): Element => ({ type: 'element', tagName, properties, children });
const text = (value: string): ElementContent => ({ type: 'text', value });
function classes(n: Element): string[] {
  const c: unknown = n.properties.className;
  return Array.isArray(c) ? c.map(String) : typeof c === 'string' ? c.split(/\s+/) : [];
}

let copyIcon: Element | null = null;

function copyButton(): Element {
  if (!copyIcon) {
    const parsed = unified().use(rehypeParse, { fragment: true }).parse(iconSvg('copy')) as Root;
    copyIcon = parsed.children.find((c: RootContent): c is Element => c.type === 'element') ?? null;
  }
  return el('button', { type: 'button', className: ['codeblock-copy'], dataCopy: true, ariaLabel: 'Copy code' }, [
    ...(copyIcon ? [structuredClone(copyIcon)] : []),
    el('span', {}, [text('Copy')]),
  ]);
}

/** Notebook outputs and render errors are plain `<pre>`, not code blocks. */
const isCodeBlock = (pre: Element) => !classes(pre).some((c) => c.startsWith('nb-') || c === 'render-error');

/** Whitespace-only text between elements. */
const blank = (n: RootContent | ElementContent) => n.type === 'text' && !n.value.trim();

export function enhanceTree(tree: Root): void {
  visit(tree, 'element', (node, index, parent) => {
    if (!parent || index === undefined) return;
    if (node.tagName === 'pre') {
      if (!isCodeBlock(node)) return SKIP;
      const lang = String(node.properties['data-lang'] ?? node.properties.dataLang ?? '');
      const label = !lang || lang === 'text' ? 'text' : lang;
      parent.children[index] = el('div', { className: ['codeblock'] }, [el('div', { className: ['codeblock-bar'] }, [el('span', {}, [text(label)]), copyButton()]), node]);
      return SKIP;
    }
    if (/^h[1-4]$/.test(node.tagName) && typeof node.properties.id === 'string' && node.properties.id) {
      node.children.unshift(el('a', { className: ['anchor'], href: `#${node.properties.id}`, ariaHidden: 'true', tabIndex: -1 }, [text('#')]));
      return;
    }
    if (node.tagName === 'table') {
      // Wrapped in place; the table's own children are still visited.
      parent.children[index] = el('div', { className: ['table-wrap'] }, [node]);
      return;
    }
    if (node.tagName === 'p') {
      const kids = node.children.filter((c) => !blank(c));
      const img = kids.length === 1 && kids[0]!.type === 'element' && kids[0]!.tagName === 'img' ? kids[0] : null;
      const title = img && typeof img.properties.title === 'string' ? img.properties.title : '';
      if (img && title) parent.children[index] = el('figure', {}, [img, el('figcaption', {}, [text(title)])]);
    }
  });
}

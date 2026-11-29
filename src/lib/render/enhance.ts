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
      const isEmptyAnchor = (c: ElementContent): boolean =>
        c.type === 'element' && c.tagName === 'a' && typeof c.properties.id === 'string' && c.properties.id.length > 0 && c.children.every(blank);
      const anchors: Element[] = [];
      const nonAnchors: ElementContent[] = [];
      for (const c of kids) {
        if (isEmptyAnchor(c)) anchors.push(c as Element);
        else nonAnchors.push(c);
      }
      const first = nonAnchors.length === 1 ? nonAnchors[0] : null;
      const img = first && first.type === 'element' && first.tagName === 'img' ? first : null;
      if (img) {
        const title = typeof img.properties.title === 'string' ? img.properties.title.trim() : '';
        const alt = typeof img.properties.alt === 'string' ? img.properties.alt.trim() : '';
        const caption = title || (anchors.length > 0 ? alt : '');
        if (caption || anchors.length > 0) {
          const firstId = anchors[0] ? String(anchors[0].properties.id) : undefined;
          const extraAnchors = anchors.slice(1);
          parent.children[index] = el('figure', firstId ? { id: firstId } : {}, [
            ...extraAnchors,
            img,
            ...(caption ? [el('figcaption', {}, [text(caption)])] : []),
          ]);
        }
      }
    }
  });
}

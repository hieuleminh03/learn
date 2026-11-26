import type { Root } from 'hast';
import { toHtml } from 'hast-util-to-html';
import { countWords } from '../docs/meta';
import { enhanceTree } from './enhance';
import type { Body } from './pipeline';
import { ensureLang, highlighter, langAttr, MAX_HIGHLIGHT_CHARS, THEMES } from './shiki';

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Plain-text documents (e.g. lecture notes): readable wrapped prose without codeblock copy chrome. */
export function renderText(text: string): Body {
  return { html: `<div class="text-doc"><pre>${escapeHtml(text)}</pre></div>`, title: null, headings: [], words: countWords(text) };
}

/** Code files: one Shiki block (code-block markup included), language from the file extension. */
export async function renderCode(text: string, lang: string): Promise<Body> {
  let tree: Root;
  if (text.length > MAX_HIGHLIGHT_CHARS) {
    // Too large to highlight in reasonable time: plain text.
    tree = {
      type: 'root',
      children: [{ type: 'element', tagName: 'pre', properties: { className: ['plain'], 'data-lang': lang }, children: [{ type: 'element', tagName: 'code', properties: {}, children: [{ type: 'text', value: text }] }] }],
    };
  } else {
    const h = await highlighter();
    tree = h.codeToHast(text, { lang: await ensureLang(lang), themes: THEMES, defaultColor: false, transformers: [langAttr] }) as Root;
  }
  enhanceTree(tree);
  return { html: toHtml(tree), title: null, headings: [], words: lang === 'text' ? countWords(text) : 0 };
}

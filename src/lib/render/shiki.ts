import { bundledLanguages, createHighlighter, type BundledLanguage, type Highlighter, type ShikiTransformer } from 'shiki';

export const THEMES = { light: 'github-light', dark: 'github-dark' } as const;

/** Above this, code is shown as plain text: highlighting would take seconds. */
export const MAX_HIGHLIGHT_CHARS = 400_000;

let instance: Promise<Highlighter> | null = null;

/** One highlighter for the process; languages load on first use. */
export function highlighter(): Promise<Highlighter> {
  return (instance ??= createHighlighter({ themes: [THEMES.light, THEMES.dark], langs: [] }));
}

/** Adds `data-lang` to every highlighted `<pre>` (for a language label). */
export const langAttr: ShikiTransformer = {
  name: 'lang-attr',
  pre(node) {
    node.properties['data-lang'] = this.options.lang;
  },
};

/** Loads `lang` if Shiki bundles it; returns the language to use (`text` when unknown). */
export async function ensureLang(lang: string): Promise<string> {
  const h = await highlighter();
  if (lang === 'text' || h.getLoadedLanguages().includes(lang)) return lang;
  if (!(lang in bundledLanguages)) return 'text';
  await h.loadLanguage(lang as BundledLanguage);
  return lang;
}

import fs from 'node:fs';
import path from 'node:path';
import { docFormat } from './formats';

/** Tooling, vendored code, build output and site templates. Hidden dirs are skipped too. */
const SKIP_DIRS = new Set([
  'node_modules',
  '__pycache__',
  '_book',
  '_build',
  '_site',
  'build',
  'dist',
  'target',
  'venv',
  '_includes',
  '_layouts',
  '_sass',
  '_templates',
  'translations',
  'translation',
  'translation_agreements',
  'i18n',
  'vendor',
]);
/** Directories whose PDFs and HTML files are figures and demos, not documents. */
const ASSET_DIRS = new Set(['images', 'image', 'img', 'imgs', 'fig', 'figs', 'figures', 'assets', 'static', '_static', 'media']);
const META_FILE =
  /^(code_of_conduct|contributing|changelog|security|pull_request_template|issue_template|claude|agents|gemini|license|copying|authors|contributors|translations|summary|_sidebar|_navbar)\.(md|markdown|mdx|rst|adoc|asc|txt)$/i;

// ---------- built outputs ----------

/** Folders build tools write to (`html/` only counts in a repo with a book's worth of sources). */
const OUTPUT_DIRS = new Set(['output', 'site', 'out', '_book', '_build', '_site', 'build', 'dist', 'html']);
/** Template and partial folders: their HTML is page chrome, never content. */
const TEMPLATE_DIRS = new Set(['layouts', 'templates', 'mustache', 'partials', 'includes', '_layouts', '_includes']);
const PARTIAL_FILE = /^(header|footer|nav|navbar|sidebar|head|layout|base|default|404)\.x?html?$/i;
const AGGREGATE_FILE = /^(ebook|single[-_]?page|print|all|complete|full[-_]?book|book)\.(x?html?|pdf|epub)$/i;
const GENERATOR = /<meta\s+name=["']generator["']\s+content=["'](pandoc|nbconvert|quarto|jupyter[- ]?book|mkdocs|sphinx|docusaurus|mdbook|gitbook|hugo|jekyll|hexo|vuepress|docsify)/i;
const SOURCE = /\.(md|markdown|mdown|mkd|mdx|qmd|rst|adoc|asc|asciidoc|ipynb)$/i;
const stem = (p: string) => path.posix.basename(p).replace(/\.[^.]+$/, '').toLowerCase();

/**
 * Drops HTML and PDF files that a repo builds from its own markup sources (so a chapter is not listed and
 * indexed twice): files in output folders, HTML twins of a source (`output/replication.html` for
 * `input/replication.md`), aggregate builds (`ebook.html`, `single-page.html`), template partials, and
 * pages stamped by a doc generator. HTML that is the real source (HTML-only books) has none of these.
 */
export function dropBuiltOutputs(root: string, files: string[]): { kept: string[]; dropped: string[] } {
  const sources = files.filter((f) => SOURCE.test(f));
  const content = sources.filter((f) => !/^(readme|index|license|contributing|changelog)$/i.test(stem(f)));
  const book = content.length >= 5;
  const notebooks = sources.some((f) => f.toLowerCase().endsWith('.ipynb'));
  // Twins are HTML built from a markup chapter; a notebook next to an HTML page is usually different content.
  const stems = new Set(content.filter((f) => !f.toLowerCase().endsWith('.ipynb')).map(stem));
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const f of files) {
    const isHtml = /\.x?html?$/i.test(f);
    const isPdf = /\.pdf$/i.test(f);
    if (!isHtml && !isPdf) {
      kept.push(f);
      continue;
    }
    const dirs = f.split('/').slice(0, -1).map((d) => d.toLowerCase());
    const name = path.posix.basename(f);
    let built =
      (book && dirs.some((d) => OUTPUT_DIRS.has(d))) ||
      (isHtml && dirs.some((d) => TEMPLATE_DIRS.has(d))) ||
      (isHtml && book && PARTIAL_FILE.test(name)) ||
      (book && AGGREGATE_FILE.test(name)) ||
      (isHtml && stems.has(stem(f)));
    if (!built && isHtml && (book || notebooks)) {
      try {
        const fd = fs.openSync(path.join(root, ...f.split('/')), 'r');
        const head = Buffer.alloc(4096);
        fs.readSync(fd, head, 0, head.length, 0);
        fs.closeSync(fd);
        built = GENERATOR.test(head.toString('latin1'));
      } catch {}
    }
    (built ? dropped : kept).push(f);
  }
  return { kept, dropped };
}

const LANG_CODES =
  'ar|az|be|bg|bn|bs|ca|cs|da|de|el|eo|es|et|eu|fa|fi|fil|fr|gl|gj|gu|he|hi|hr|hu|hy|id|is|it|ja|jp|ka|kk|km|kn|ko|kr|ku|lt|lv|mk|ml|mn|mr|ms|my|ne|nl|no|nb|nn|pa|pl|pt|ro|ru|si|sk|sl|sq|sr|sv|sw|ta|te|th|tl|tr|uk|ur|uz|vi|zh|cn|tw';
const LANG_DIR = new RegExp(`^(${LANG_CODES})([-_][a-z]{2,4})?$`, 'i');
const LANG_FILE = new RegExp(`^(.+?)[-_.](${LANG_CODES})([-_][a-z]{2,4})?(\\.(?:md|markdown|mdx))$`, 'i');

/**
 * Posix paths (relative to `root`) of the files a source TOC lists, skipping junk and
 * obvious non-English translations.
 */
export function walkDocs(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string, inAssets: boolean) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const dirs = entries.filter((e) => e.isDirectory());
    const isEnDir = (name: string) => /^en(?:[-_][a-z]{2,4})?$/i.test(name);
    const langDirs = dirs.filter((e) => !isEnDir(e.name) && LANG_DIR.test(e.name));
    // A language folder is a translation when an `en`/`en-US` sibling exists or several languages sit side by side.
    const skipLang = dirs.some((e) => isEnDir(e.name)) || langDirs.length >= 2;
    const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name.toLowerCase()));
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        const lower = e.name.toLowerCase();
        if (e.name.startsWith('.') || SKIP_DIRS.has(lower)) continue;
        if (skipLang && langDirs.includes(e)) continue;
        walk(path.join(dir, e.name), childRel, inAssets || ASSET_DIRS.has(lower));
      } else if (e.isFile()) {
        const fmt = docFormat(e.name);
        if (!fmt || META_FILE.test(e.name)) continue;
        // PDFs in asset folders are figures; HTML there is demos and templates.
        if ((fmt === 'pdf' || fmt === 'html') && inAssets) continue;
        const m = e.name.match(LANG_FILE);
        if (m && m[2]!.toLowerCase() !== 'en') {
          const base = m[1]!.toLowerCase();
          const ext = m[4]!.toLowerCase();
          if (names.has(base + ext) || names.has(`${base}-en${ext}`) || names.has(`${base}_en${ext}`) || names.has(`${base}.en${ext}`)) continue;
        }
        out.push(childRel);
      }
    }
  };
  walk(root, '', false);
  return out;
}

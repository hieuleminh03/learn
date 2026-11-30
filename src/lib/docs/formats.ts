import path from 'node:path';
import { bundledLanguages } from 'shiki';
import type { DocFormat } from '../types';

/** Formats listed in a source TOC. */
const DOC_EXT: Record<string, DocFormat> = {
  md: 'md',
  markdown: 'md',
  mdown: 'md',
  mkd: 'md',
  mdx: 'mdx',
  qmd: 'qmd',
  ipynb: 'ipynb',
  adoc: 'asciidoc',
  asc: 'asciidoc',
  asciidoc: 'asciidoc',
  html: 'html',
  htm: 'html',
  xhtml: 'html',
  rst: 'rst',
  pdf: 'pdf',
};

const TEXT_EXT = new Set(['txt', 'text', 'log', 'csv', 'tsv', 'srt', 'sbv', 'vtt', 'tla']);

const LANG_BY_EXT: Record<string, string> = {
  bib: 'bibtex',
  tex: 'latex',
  h: 'c',
  hh: 'cpp',
  hpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  cu: 'cpp',
  cuh: 'cpp',
  mjs: 'javascript',
  cjs: 'javascript',
  pyi: 'python',
  gohtml: 'html',
  slurm: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  sbt: 'scala',
  scm: 'scheme',
  rkt: 'racket',
  pl: 'perl',
  ex: 'elixir',
  cfg: 'ini',
  conf: 'ini',
  gradle: 'groovy',
  iml: 'xml',
  sdf: 'xml',
  urdf: 'xml',
  lox: 'text',
};

const LANG_BY_NAME: Record<string, string> = {
  makefile: 'make',
  dockerfile: 'docker',
  'cmakelists.txt': 'cmake',
  license: 'text',
  'license.txt': 'text',
  copying: 'text',
  authors: 'text',
  notice: 'text',
};

const ext = (p: string) => path.posix.extname(p).slice(1).toLowerCase();

/** The format of a file listed in a source TOC, or null. */
export function docFormat(p: string): DocFormat | null {
  return DOC_EXT[ext(p)] ?? null;
}

/** Shiki language for a code or text file, or null when the file is not text we can show. */
export function codeLang(p: string): string | null {
  const name = path.posix.basename(p).toLowerCase();
  if (LANG_BY_NAME[name]) return LANG_BY_NAME[name];
  const e = ext(p);
  if (!e) return null;
  if (TEXT_EXT.has(e)) return 'text';
  if (LANG_BY_EXT[e]) return LANG_BY_EXT[e];
  return e in bundledLanguages ? e : null;
}

/** The reader format of any file (TOC formats plus code and text), or null to open it raw. */
export function readerFormat(p: string): DocFormat | null {
  const f = docFormat(p);
  if (f) return f;
  const lang = codeLang(p);
  return lang === null ? null : lang === 'text' ? 'text' : 'code';
}

export const isMarkdownFamily = (f: DocFormat) => f === 'md' || f === 'mdx' || f === 'qmd';

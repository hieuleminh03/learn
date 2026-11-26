import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { getDocs, resolveDocFile, resolveFile, splitDocPath } from './docs';
import { realDirWithin } from './docs/contain';
import { readerFormat } from './docs/formats';
import { joinSource, notebookCells } from './docs/meta';
import { partText, scanHeadings } from './docs/split';
import { CURATION_DIR } from './paths';
import { getSource } from './registry';
import { renderFragment } from './render';

export type ProblemCategory = 'system-design' | 'object-oriented-design' | 'low-level-design';
export const PROBLEM_CATEGORIES: ProblemCategory[] = ['system-design', 'object-oriented-design', 'low-level-design'];

/**
 * One section of a problem, taken from its source doc:
 * - `{ heading }`: the doc section with that heading text, subsections included;
 * - `{ before }`: everything before the first heading starting with `before` (the doc title excluded);
 * - `{ cells }`: notebook markdown cells before the first code cell, or every cell from it on;
 * - `{ file }`: a solution source file, shown as code (`heading` is its label).
 */
export interface SectionSpec {
  heading?: string;
  before?: string;
  cells?: 'before-code' | 'from-code';
  file?: string;
}

/** An entry of curation/problems.yaml. */
export interface ProblemDef {
  id: string;
  title: string;
  category: ProblemCategory;
  sourceId: string;
  docPath: string;
  prompt: SectionSpec[];
  reveal: SectionSpec[];
  /** `npm run problems` never overwrites a locked entry. */
  locked?: boolean;
}

export interface ProblemSummary {
  id: string;
  title: string;
  category: ProblemCategory;
  sourceId: string;
  sourceTitle: string;
  docPath: string;
  /** Number of reveal steps. */
  sections: number;
}

export interface Problem {
  id: string;
  title: string;
  category: ProblemCategory;
  sourceId: string;
  docPath: string;
  promptHtml: string;
  sections: { heading: string; html: string }[];
}

export const PROBLEMS_FILE = path.join(CURATION_DIR, 'problems.yaml');

let cache: { mtime: number; defs: ProblemDef[] } | null = null;

/** curation/problems.yaml, re-read when it changes; empty when it does not exist yet. */
export function problemDefs(): ProblemDef[] {
  let mtime: number;
  try {
    mtime = fs.statSync(PROBLEMS_FILE).mtimeMs;
  } catch {
    return [];
  }
  if (cache?.mtime !== mtime) cache = { mtime, defs: (YAML.parse(fs.readFileSync(PROBLEMS_FILE, 'utf8')) as ProblemDef[] | null) ?? [] };
  return cache.defs;
}

export function getProblems(): ProblemSummary[] {
  return problemDefs().map((p) => ({
    id: p.id,
    title: p.title,
    category: p.category,
    sourceId: p.sourceId,
    sourceTitle: getSource(p.sourceId)?.title ?? p.sourceId,
    docPath: p.docPath,
    sections: p.reveal.length,
  }));
}

// ---------- extraction ----------

/** The doc's markdown: a virtual part's own text, or a notebook flattened into markdown. */
function docMarkdown(sourceId: string, docPath: string): { file: string; text: string; cells: { md: boolean; text: string }[] | null } | null {
  const src = getSource(sourceId);
  const fmt = readerFormat(splitDocPath(docPath).file);
  const r = src && fmt ? resolveDocFile(src, docPath, fmt) : null;
  if (!r) return null;
  if (r.format === 'ipynb') {
    const nb = JSON.parse(fs.readFileSync(r.abs, 'utf8')) as Parameters<typeof notebookCells>[0];
    const cells = notebookCells(nb).flatMap((c) => {
      const text = joinSource(c.source ?? c.input).trim();
      if (!text) return [];
      return [{ md: c.cell_type !== 'code', text: c.cell_type === 'code' ? `\`\`\`python\n${text}\n\`\`\`` : text }];
    });
    return { file: r.file, text: cells.map((c) => c.text).join('\n\n'), cells };
  }
  const text = r.split && r.part ? partText(r.split, r.part) : fs.readFileSync(r.abs, 'utf8');
  return { file: r.file, text, cells: null };
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** Markdown of one section spec, with the label it is shown under. */
function sectionMarkdown(doc: { file: string; text: string; cells: { md: boolean; text: string }[] | null }, spec: SectionSpec, sourceId: string): string {
  if (spec.file) {
    const src = getSource(sourceId);
    const abs = src && resolveFile(src, spec.file);
    if (!abs) return '';
    const ext = path.extname(spec.file).slice(1);
    return `\`\`\`${ext === 'py' ? 'python' : ext}\n${fs.readFileSync(abs, 'utf8').replace(/\n+$/, '')}\n\`\`\``;
  }
  if (spec.cells && doc.cells) {
    const first = doc.cells.findIndex((c) => !c.md);
    const cut = first === -1 ? doc.cells.length : first;
    const cells = spec.cells === 'before-code' ? doc.cells.slice(0, cut) : doc.cells.slice(cut);
    // The notebook's own title heading is the problem title.
    return cells
      .map((c) => c.text)
      .join('\n\n')
      .replace(/^#\s+.*\n?/, '');
  }
  const lines = doc.text.split(/\r?\n/);
  const heads = scanHeadings(lines);
  if (spec.before !== undefined) {
    const stop = heads.find((h) => norm(h.text).startsWith(norm(spec.before!)));
    const titleH1 = heads.find((h) => h.depth === 1);
    const start = titleH1 && (!stop || titleH1.line < stop.line) ? titleH1.line + 1 : 0;
    return lines.slice(start, stop ? stop.line : lines.length).join('\n');
  }
  const i = heads.findIndex((h) => norm(h.text) === norm(spec.heading ?? ''));
  if (i === -1) return '';
  const h = heads[i]!;
  const end = heads.slice(i + 1).find((x) => x.depth <= h.depth);
  return lines.slice(h.line + 1, end ? end.line : lines.length).join('\n');
}

const sectionLabel = (spec: SectionSpec) => spec.heading ?? (spec.file ? path.posix.basename(spec.file) : spec.cells === 'from-code' ? 'Solution' : '');

const rendered = new Map<string, { key: string; problem: Problem }>();

/** A problem with its prompt and reveal sections rendered (links and images resolved like the reader). */
export async function getProblem(id: string): Promise<Problem | null> {
  const def = problemDefs().find((p) => p.id === id);
  if (!def) return null;
  const src = getSource(def.sourceId);
  const abs = src && resolveFile(src, splitDocPath(def.docPath).file);
  if (!abs) return null;
  const key = `${cache?.mtime}:${fs.statSync(abs).mtimeMs}`;
  const hit = rendered.get(id);
  if (hit?.key === key) return hit.problem;
  const doc = docMarkdown(def.sourceId, def.docPath);
  if (!doc) return null;
  const html = async (md: string) => (md.trim() ? ((await renderFragment(def.sourceId, doc.file, md))?.html ?? '') : '');
  const promptMd = def.prompt.map((s) => (s.heading && !s.file ? `## ${s.heading}\n\n` : '') + sectionMarkdown(doc, s, def.sourceId)).join('\n\n');
  const problem: Problem = {
    id: def.id,
    title: def.title,
    category: def.category,
    sourceId: def.sourceId,
    docPath: def.docPath,
    promptHtml: await html(promptMd),
    sections: await Promise.all(def.reveal.map(async (s) => ({ heading: sectionLabel(s), html: await html(sectionMarkdown(doc, s, def.sourceId)) }))),
  };
  rendered.set(id, { key, problem });
  return problem;
}

/** Plain text of a problem's title and prompt, for the search index. */
export function problemPromptText(def: ProblemDef): string {
  const doc = docMarkdown(def.sourceId, def.docPath);
  return doc ? def.prompt.map((s) => sectionMarkdown(doc, s, def.sourceId)).join('\n\n') : '';
}

// ---------- generation (npm run problems) ----------

const CLEAN_TITLES: Record<string, string> = {
  'karan-whatsapp': 'Real-Time Messaging System',
  'karan-twitter': 'Microblogging & Timeline Feed',
  'karan-netflix': 'Video Streaming Platform',
  'karan-uber': 'Ride-Sharing Dispatch System',
  'sdp-pastebin': 'Text Paste & URL Shortening Service',
  'sdp-twitter': 'Social Timeline and Search',
  'sdp-mint': 'Personal Finance Aggregator',
  'sdp-sales-rank': 'E-Commerce Sales Rank by Category',
  'sdp-scaling-aws': 'Cloud-Scale Web Architecture',
  'lld-stack-overflow': 'Technical Q&A Platform',
  'lld-linkedin': 'Professional Networking Platform',
  'lld-splitwise': 'Expense-Sharing & Bill-Splitting System',
};

function cleanProblemTitle(id: string, raw: string): string {
  if (CLEAN_TITLES[id]) return CLEAN_TITLES[id]!;
  return raw
    .replace(/\s+like\s+[\w.]+$/i, '')
    .replace(/\s+in\s+(?:Java|Python|C\+\+|Go)$/i, '')
    .trim();
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

function headingsOf(text: string) {
  return scanHeadings(text.split(/\r?\n/));
}

/** karan-system-design case studies: prompt "What is X?" + "Requirements"; reveal the other H2 sections. */
function karanProblems(): ProblemDef[] {
  const sourceId = 'karan-system-design';
  return getDocs(sourceId).flatMap((d): ProblemDef[] => {
    const md = docMarkdown(sourceId, d.path);
    if (!md) return [];
    const h2 = headingsOf(md.text).filter((h) => h.depth === 2);
    const what = h2.find((h) => /^what is /i.test(h.text));
    const req = h2.find((h) => /^requirements$/i.test(h.text));
    if (!what || !req) return [];
    const id = `karan-${slug(d.title)}`;
    return [
      {
        id,
        title: cleanProblemTitle(id, d.title),
        category: 'system-design',
        sourceId,
        docPath: d.path,
        prompt: [{ heading: what.text }, { heading: req.text }],
        reveal: h2.filter((h) => h !== what && h !== req).map((h) => ({ heading: h.text })),
      },
    ];
  });
}

/** system-design-primer: system design READMEs (prompt before Step 2) and OOD notebooks. */
function primerProblems(): ProblemDef[] {
  const sourceId = 'system-design-primer';
  return getDocs(sourceId).flatMap((d): ProblemDef[] => {
    const sd = d.path.match(/^solutions\/system_design\/([^/]+)\/README\.md$/);
    if (sd) {
      const md = docMarkdown(sourceId, d.path);
      const steps = md ? headingsOf(md.text).filter((h) => /^step [2-9]/i.test(h.text)) : [];
      if (!steps.length) return [];
      const id = `sdp-${slug(sd[1]!)}`;
      return [{ id, title: cleanProblemTitle(id, d.title), category: 'system-design', sourceId, docPath: d.path, prompt: [{ before: 'Step 2' }], reveal: steps.map((h) => ({ heading: h.text })) }];
    }
    const ood = d.path.match(/^solutions\/object_oriented_design\/([^/]+)\/[^/]+\.ipynb$/);
    if (ood) {
      const id = `sdp-ood-${slug(ood[1]!)}`;
      return [
        {
          id,
          title: cleanProblemTitle(id, d.title),
          category: 'object-oriented-design',
          sourceId,
          docPath: d.path,
          prompt: [{ cells: 'before-code' }],
          reveal: [{ heading: 'Solution', cells: 'from-code' }],
        },
      ];
    }
    return [];
  });
}

/** awesome-low-level-design: problems/*.md requirements; reveal one section per Java (else Python) file. */
function lldProblems(): ProblemDef[] {
  const sourceId = 'awesome-low-level-design';
  const src = getSource(sourceId);
  const root = src && resolveFile(src, 'README.md') ? path.dirname(resolveFile(src, 'README.md')!) : null;
  if (!root) return [];
  return getDocs(sourceId).flatMap((d): ProblemDef[] => {
    if (!/^problems\/[^/]+\.md$/.test(d.path)) return [];
    const text = fs.readFileSync(path.join(root, ...d.path.split('/')), 'utf8');
    const req = headingsOf(text).find((h) => /^requirements$/i.test(h.text));
    if (!req) return [];
    // Solution folders come from the doc's own "Java Implementation" / "Python Implementation" links.
    const dirFor = (lang: string) => text.match(new RegExp(`\\[${lang} Implementation\\]\\(([^)]+)\\)`, 'i'))?.[1];
    let files: string[] = [];
    let base = '';
    for (const [lang, ext] of [
      ['Java', '.java'],
      ['Python', '.py'],
    ] as const) {
      const rel = dirFor(lang);
      if (!rel) continue;
      const dir = path.posix.normalize(path.posix.join('problems', rel)).replace(/\/$/, '');
      // The link is the README's: it must lead to a real directory inside the source (no `../..`, no links out).
      if (!realDirWithin(root, path.join(root, ...dir.split('/')))) continue;
      const walk = (d: string): string[] => {
        let entries: fs.Dirent[] = [];
        try {
          entries = fs.readdirSync(path.join(root, ...d.split('/')), { withFileTypes: true });
        } catch {}
        return entries.flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : e.name.endsWith(ext) && !/^__init__/.test(e.name) ? [`${d}/${e.name}`] : []));
      };
      files = walk(dir).sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
      base = dir;
      if (files.length) break;
    }
    if (!files.length) return [];
    const id = `lld-${slug(path.posix.basename(d.path, '.md'))}`;
    return [
      {
        id,
        title: cleanProblemTitle(id, d.title.replace(/^Designing (?:an? )?/i, '')),
        category: 'low-level-design',
        sourceId,
        docPath: d.path,
        prompt: [{ heading: req.text }],
        reveal: files.map((f) => ({ heading: f.slice(base.length + 1), file: f })),
      },
    ];
  });
}

/** Freshly generated problem definitions from the sources (before merging with problems.yaml). */
export function generateProblems(): ProblemDef[] {
  return [...karanProblems(), ...primerProblems(), ...lldProblems()];
}

/** Merges generated entries into problems.yaml by id; locked entries and hand-added ones are kept. */
export function writeProblems(generated: ProblemDef[]): { added: number; updated: number; kept: number; total: number } {
  const existing = problemDefs();
  const byId = new Map(existing.map((p) => [p.id, p]));
  let added = 0;
  let updated = 0;
  let kept = 0;
  for (const g of generated) {
    const cur = byId.get(g.id);
    if (cur?.locked) kept++;
    else {
      if (cur) updated++;
      else added++;
      byId.set(g.id, g);
    }
  }
  const order = (c: ProblemCategory) => PROBLEM_CATEGORIES.indexOf(c);
  const all = [...byId.values()].sort((a, b) => order(a.category) - order(b.category));
  const header =
    '# Practice problems. Generated by `npm run problems`, then hand-editable.\n' +
    '# Re-running merges by id and never overwrites an entry with `locked: true`.\n';
  fs.writeFileSync(PROBLEMS_FILE, header + YAML.stringify(all, { lineWidth: 0 }));
  cache = null;
  return { added, updated, kept, total: all.length };
}

/** For a doc page: the problem drawn from it, if any. */
export function problemForDoc(sourceId: string, docPath: string): ProblemSummary | undefined {
  return getProblems().find((p) => p.sourceId === sourceId && p.docPath === docPath);
}

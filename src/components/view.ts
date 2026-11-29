// Presentation helpers shared by pages. Pure functions over lib data; no data is invented here.
import type { Lang } from '../lib/i18n';
import type { Progress, ProgressStatus, Source, TocNode } from '../lib/types';

// ---------- domains ----------

const DOMAIN_HUE: Record<string, number> = {
  'system-design': 1,
  'distributed-systems': 1,
  'software-engineering': 1,
  platform: 1,
  'papers/systems': 1,
  ml: 2,
  'deep-learning': 2,
  rl: 2,
  'papers/ml': 2,
  llm: 3,
  'ml-systems': 3,
  'math/graph-theory': 4,
  math: 4,
  'cs-fundamentals': 5,
  algorithms: 5,
  programming: 6,
  security: 6,
  interview: 7,
  catalog: 8,
  robotics: 8,
};

const DOMAIN_LABEL: Record<string, string> = {
  'system-design': 'System design',
  'distributed-systems': 'Distributed systems',
  'software-engineering': 'Software engineering',
  platform: 'Engineering notes',
  'papers/systems': 'Systems papers',
  'papers/ml': 'ML papers',
  ml: 'Machine learning',
  'deep-learning': 'Deep learning',
  rl: 'Reinforcement learning',
  llm: 'LLMs & agents',
  'ml-systems': 'ML systems',
  'cs-fundamentals': 'CS fundamentals',
  algorithms: 'Algorithms',
  programming: 'Programming',
  security: 'Security',
  interview: 'Interviews',
  catalog: 'Reference indexes',
  robotics: 'Robotics',
  'math/ml-math': 'Math for ML',
  'math/graph-theory': 'Graph theory',
  'math/probability-statistics': 'Probability & stats',
  'math/linear-algebra': 'Linear algebra',
  'math/discrete': 'Discrete math',
  'math/optimization': 'Optimization',
  'math/calculus': 'Calculus',
  'math/analysis': 'Real analysis',
  'math/algebra': 'Abstract algebra',
  'math/information-theory': 'Information theory',
};

const DOMAIN_LABEL_VI: Record<string, string> = {
  'system-design': 'Thiết kế hệ thống',
  'distributed-systems': 'Hệ phân tán',
  'software-engineering': 'Kỹ thuật phần mềm',
  platform: 'Sổ tay kỹ thuật',
  'papers/systems': 'Bài báo Hệ thống',
  'papers/ml': 'Bài báo Học máy',
  ml: 'Học máy',
  'deep-learning': 'Học sâu',
  rl: 'Học tăng cường',
  llm: 'LLM & Tác tử',
  'ml-systems': 'Hệ thống ML',
  'cs-fundamentals': 'Nền tảng KHMT',
  algorithms: 'Thuật toán',
  programming: 'Lập trình',
  security: 'Bảo mật',
  interview: 'Phỏng vấn',
  catalog: 'Danh mục tham khảo',
  robotics: 'Robot học',
  'math/ml-math': 'Toán cho ML',
  'math/graph-theory': 'Lý thuyết đồ thị',
  'math/probability-statistics': 'Xác suất & Thống kê',
  'math/linear-algebra': 'Đại số tuyến tính',
  'math/discrete': 'Toán rời rạc',
  'math/optimization': 'Tối ưu hóa',
  'math/calculus': 'Giải tích',
  'math/analysis': 'Giải tích thực',
  'math/algebra': 'Đại số đại cương',
  'math/information-theory': 'Lý thuyết thông tin',
};

export function domainHue(domain: string): number {
  return DOMAIN_HUE[domain] ?? DOMAIN_HUE[domain.split('/')[0]!] ?? 8;
}
export const domainDot = (domain: string) => `--dot: var(--d${domainHue(domain)})`;

export function domainLabel(domain: string, lang: Lang = 'en'): string {
  if (lang === 'vi') return DOMAIN_LABEL_VI[domain] ?? DOMAIN_LABEL[domain] ?? domain.replace(/-/g, ' ');
  return DOMAIN_LABEL[domain] ?? domain.replace(/-/g, ' ');
}

/** `papers/ml` -> `ML`, `papers/systems` -> `Systems` / `Hệ thống`. */
export function paperDomain(domain: string, lang: Lang = 'en'): string {
  if (domain === 'papers/ml') return 'ML';
  if (domain === 'papers/systems') return lang === 'vi' ? 'Hệ thống' : 'Systems';
  return domainLabel(domain, lang);
}

// ---------- licenses and status ----------

export type LicenseClass = 'open' | 'ncnd' | 'free' | 'unstated';
export const LICENSE_CLASS_LABEL: Record<LicenseClass, string> = {
  open: 'Open',
  ncnd: 'NC/ND',
  free: 'Free online',
  unstated: 'Not stated',
};
const LICENSE_CLASS_LABEL_VI: Record<LicenseClass, string> = {
  open: 'Mở',
  ncnd: 'NC/ND',
  free: 'Đọc miễn phí',
  unstated: 'Chưa rõ',
};
export function licenseClassLabel(cls: LicenseClass, lang: Lang = 'en'): string {
  return lang === 'vi' ? LICENSE_CLASS_LABEL_VI[cls] : LICENSE_CLASS_LABEL[cls];
}
export function licenseClass(license: string | null): LicenseClass {
  if (!license) return 'unstated';
  if (/\b(NC|ND)\b/.test(license)) return 'ncnd';
  if (/^(free-online|arxiv)$/i.test(license) || /rights reserved/i.test(license)) return 'free';
  return 'open';
}

export const AVAILABILITY: Record<Source['status'], string> = {
  ok: 'Downloaded',
  partial: 'Partly downloaded',
  failed: 'Download failed',
  manual: 'Not downloaded',
  link: 'Link only',
  pending: 'Downloading',
};
const AVAILABILITY_VI: Record<Source['status'], string> = {
  ok: 'Đã tải',
  partial: 'Tải một phần',
  failed: 'Lỗi tải',
  manual: 'Chưa tải',
  link: 'Liên kết ngoài',
  pending: 'Đang tải',
};
export function availabilityLabel(status: Source['status'], lang: Lang = 'en'): string {
  return lang === 'vi' ? (AVAILABILITY_VI[status] ?? status) : (AVAILABILITY[status] ?? status);
}

export const READING_LABEL: Record<ProgressStatus, string> = {
  none: 'Not started',
  reading: 'In progress',
  done: 'Done',
};
const READING_LABEL_VI: Record<ProgressStatus, string> = {
  none: 'Chưa đọc',
  reading: 'Đang đọc',
  done: 'Đã xong',
};
export function readingLabel(status: ProgressStatus, lang: Lang = 'en'): string {
  return lang === 'vi' ? (READING_LABEL_VI[status] ?? status) : (READING_LABEL[status] ?? status);
}

// ---------- progress ----------

export type ProgressIndex = Map<string, Progress>;

/** Splits a doc key `source:path`. Source ids never contain `:`. */
export function splitKey(key: string): { sourceId: string; path: string } {
  const i = key.indexOf(':');
  return { sourceId: key.slice(0, i), path: key.slice(i + 1) };
}

/** Per-source progress rows keyed by doc path. */
export function bySource(all: Progress[]): Map<string, Map<string, Progress>> {
  const out = new Map<string, Map<string, Progress>>();
  for (const p of all) {
    const { sourceId, path } = splitKey(p.docKey);
    let m = out.get(sourceId);
    if (!m) out.set(sourceId, (m = new Map()));
    m.set(path, p);
  }
  return out;
}

export interface Tally {
  done: number;
  started: number;
  total: number;
}

export function tally(paths: string[], progress: Map<string, Progress> | undefined): Tally {
  let done = 0;
  let started = 0;
  for (const p of paths) {
    const s = progress?.get(p)?.status;
    if (s === 'done') done++;
    if (s === 'done' || s === 'reading') started++;
  }
  return { done, started, total: paths.length };
}

export function tickOf(t: Tally): ProgressStatus {
  if (t.total > 0 && t.done === t.total) return 'done';
  return t.started > 0 ? 'reading' : 'none';
}

export const pad2 = (n: number) => String(n).padStart(2, '0');
export const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);

// ---------- TOC ----------

/** All doc paths in a TOC subtree (node first). */
export function nodePaths(n: TocNode): string[] {
  const out: string[] = [];
  const walk = (x: TocNode) => {
    if (x.path) out.push(x.path);
    x.children.forEach(walk);
  };
  walk(n);
  return out;
}

/** Done/total per node key over a full TOC tree (only group nodes are recorded). */
export function tocCounts(toc: TocNode[], progress: Map<string, Progress> | undefined): Map<string, Tally> {
  const out = new Map<string, Tally>();
  const walk = (n: TocNode): Tally => {
    const own = n.path ? tally([n.path], progress) : { done: 0, started: 0, total: 0 };
    const t = n.children.map(walk).reduce((a, b) => ({ done: a.done + b.done, started: a.started + b.started, total: a.total + b.total }), own);
    if (n.children.length && n.key) out.set(n.key, t);
    return t;
  };
  toc.forEach(walk);
  return out;
}

export function containsPath(n: TocNode, path: string | undefined): boolean {
  if (!path) return false;
  if (n.path === path) return true;
  return n.children.some((c) => containsPath(c, path));
}

// ---------- time ----------

export function relTime(iso: string, now = Date.now(), lang: Lang = 'en'): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (lang === 'vi') {
    if (s < 60) return 'vừa xong';
    if (s < 3600) return `${Math.round(s / 60)} phút trước`;
    if (s < 86400) return `${Math.round(s / 3600)} giờ trước`;
    const d = Math.round(s / 86400);
    if (d === 1) return 'hôm qua';
    if (d < 30) return `${d} ngày trước`;
    return iso.slice(0, 10);
  }
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  if (d === 1) return 'yesterday';
  if (d < 30) return `${d} d ago`;
  return iso.slice(0, 10);
}

export function fmtBytes(n: number): string {
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(1)} GB`;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

// Code-block bars, heading anchors, table wrappers and figures are built by the renderer on the hast
// tree (src/lib/render/enhance.ts); rendered HTML is never rewritten with regexes here.

// ---------- problems and search ----------

export const CATEGORY_LABEL: Record<string, string> = {
  'system-design': 'System design',
  'object-oriented-design': 'Object-oriented design',
  'low-level-design': 'Low-level design',
};
const CATEGORY_LABEL_VI: Record<string, string> = {
  'system-design': 'Thiết kế hệ thống',
  'object-oriented-design': 'Thiết kế hướng đối tượng',
  'low-level-design': 'Thiết kế chi tiết',
};
export function categoryLabel(cat: string, lang: Lang = 'en'): string {
  if (lang === 'vi') return CATEGORY_LABEL_VI[cat] ?? CATEGORY_LABEL[cat] ?? cat;
  return CATEGORY_LABEL[cat] ?? cat;
}

/** `due today`, `3 days overdue`, or `in 4 days` for a review date. */
export function dueLabel(iso: string, now = Date.now(), lang: Lang = 'en'): string {
  const days = Math.round((Date.parse(iso) - now) / 86_400_000);
  if (lang === 'vi') {
    if (days > 1) return `sau ${days} ngày`;
    if (days === 1) return 'ngày mai';
    if (days === 0) return 'hôm nay';
    return days === -1 ? 'trễ 1 ngày' : `trễ ${-days} ngày`;
  }
  if (days > 1) return `in ${days} days`;
  if (days === 1) return 'tomorrow';
  if (days === 0) return 'due today';
  return days === -1 ? '1 day overdue' : `${-days} days overdue`;
}

/** Search snippets are escaped HTML with <mark>; keep only <mark> tags in case anything else slipped in. */
export const safeSnippet = (html: string) => html.replace(/<(?!\/?mark>)[^>]*>/gi, '');

const VI_NOUN: Record<string, string> = {
  day: 'ngày',
  doc: 'tài liệu',
  source: 'nguồn',
  paper: 'bài báo',
  problem: 'bài tập',
  card: 'thẻ',
  flashcard: 'thẻ',
  note: 'ghi chú',
  highlight: 'đánh dấu',
  bookmark: 'dấu trang',
  path: 'lộ trình',
  step: 'bước',
  item: 'mục',
  result: 'kết quả',
  word: 'từ',
  page: 'trang',
  chapter: 'chương',
  section: 'phần',
  device: 'thiết bị',
  week: 'tuần',
};

export function plural(n: number, word: string, lang: Lang = 'en', viWord?: string): string {
  if (lang === 'vi') return `${n} ${viWord ?? VI_NOUN[word] ?? word}`;
  return `${n} ${n === 1 ? word : `${word}s`}`;
}

/** `10 min`, `2 h`, `1 h 5 min`: zero units dropped. */
export function fmtMinutes(total: number, lang: Lang = 'en'): string {
  const h = Math.floor(total / 60);
  const m = Math.round(total % 60);
  if (lang === 'vi') {
    if (!h) return `${m} phút`;
    return m ? `${h} giờ ${m} phút` : `${h} giờ`;
  }
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

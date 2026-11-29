// Canonical 6 Topic Hubs grouping the 28 fine-grained manifest domains for Library UX (Concept A).
import type { Lang } from './i18n';

export interface TopicHubDef {
  id: 'ai' | 'sys' | 'math' | 'algo' | 'papers' | 'catalog';
  label: string;
  labelVi: string;
  desc: string;
  descVi: string;
  i18nKey: string;
  dotVar: string;
  domains: string[];
}

export const TOPIC_HUBS: TopicHubDef[] = [
  {
    id: 'ai',
    label: 'AI & Machine Learning',
    labelVi: 'AI & Học máy',
    desc: 'Deep learning, LLMs, reinforcement learning, ML systems, and robotics.',
    descVi: 'Học sâu, LLM & tác tử, học tăng cường, hệ thống ML và robot học.',
    i18nKey: 'hub.ai',
    dotVar: 'var(--d1)',
    domains: ['deep-learning', 'llm', 'ml', 'ml-systems', 'rl', 'robotics'],
  },
  {
    id: 'sys',
    label: 'Systems & Architecture',
    labelVi: 'Hệ thống & Kiến trúc',
    desc: 'Distributed systems, system design, operating systems, networking, and security.',
    descVi: 'Hệ phân tán, thiết kế hệ thống, hệ điều hành, mạng và bảo mật.',
    i18nKey: 'hub.sys',
    dotVar: 'var(--d2)',
    domains: ['system-design', 'distributed-systems', 'cs-fundamentals', 'security', 'platform'],
  },
  {
    id: 'math',
    label: 'Math & Foundations',
    labelVi: 'Toán & Nền tảng',
    desc: 'Linear algebra, calculus, probability, optimization, discrete math, and information theory.',
    descVi: 'Đại số tuyến tính, giải tích, xác suất, tối ưu hóa, toán rời rạc và lý thuyết thông tin.',
    i18nKey: 'hub.math',
    dotVar: 'var(--d4)',
    domains: [
      'math/linear-algebra',
      'math/calculus',
      'math/probability-statistics',
      'math/discrete',
      'math/graph-theory',
      'math/ml-math',
      'math/optimization',
      'math/information-theory',
      'math/analysis',
      'math/algebra',
    ],
  },
  {
    id: 'algo',
    label: 'Algorithms & Code',
    labelVi: 'Thuật toán & Lập trình',
    desc: 'Data structures, competitive algorithms, languages, software craft, and interviews.',
    descVi: 'Cấu trúc dữ liệu, thuật toán, ngôn ngữ lập trình, kỹ thuật phần mềm và phỏng vấn.',
    i18nKey: 'hub.algo',
    dotVar: 'var(--d3)',
    domains: ['algorithms', 'programming', 'interview', 'software-engineering'],
  },
  {
    id: 'papers',
    label: 'Research Papers',
    labelVi: 'Bài báo khoa học',
    desc: 'Seminal systems and machine learning papers in full-text PDF.',
    descVi: 'Tuyển tập bài báo kinh điển về hệ thống và học máy (PDF toàn văn).',
    i18nKey: 'hub.papers',
    dotVar: 'var(--d5)',
    domains: ['papers/ml', 'papers/systems'],
  },
  {
    id: 'catalog',
    label: 'Curricula & Lists',
    labelVi: 'Giáo trình & Danh mục',
    desc: 'University reading lists, CS curricula, and curated engineering indexes.',
    descVi: 'Lộ trình đại học, danh mục đọc chọn lọc và sổ tay tra cứu kỹ thuật.',
    i18nKey: 'hub.catalog',
    dotVar: 'var(--d6)',
    domains: ['catalog'],
  },
];

const DOMAIN_TO_HUB = new Map<string, TopicHubDef['id']>();
for (const hub of TOPIC_HUBS) {
  for (const d of hub.domains) DOMAIN_TO_HUB.set(d, hub.id);
}

export function hubForDomain(domain: string): TopicHubDef['id'] {
  if (DOMAIN_TO_HUB.has(domain)) return DOMAIN_TO_HUB.get(domain)!;
  if (domain.startsWith('math/')) return 'math';
  if (domain.startsWith('papers/')) return 'papers';
  return 'catalog';
}

export function hubLabel(hub: TopicHubDef, lang: Lang = 'en'): string {
  return lang === 'vi' ? hub.labelVi : hub.label;
}

export function hubDesc(hub: TopicHubDef, lang: Lang = 'en'): string {
  return lang === 'vi' ? hub.descVi : hub.desc;
}

const SUB_DOMAIN_LABELS: Record<string, { en: string; vi: string }> = {
  'deep-learning': { en: 'Deep Learning', vi: 'Học sâu' },
  llm: { en: 'LLMs & Agents', vi: 'LLM & Tác tử' },
  ml: { en: 'Machine Learning', vi: 'Học máy' },
  'ml-systems': { en: 'ML Systems', vi: 'Hệ thống ML' },
  rl: { en: 'Reinforcement Learning', vi: 'Học tăng cường' },
  robotics: { en: 'Robotics', vi: 'Robot học' },
  'system-design': { en: 'System Design', vi: 'Thiết kế hệ thống' },
  'distributed-systems': { en: 'Distributed Systems', vi: 'Hệ phân tán' },
  'cs-fundamentals': { en: 'CS Fundamentals', vi: 'Nền tảng KHMT' },
  security: { en: 'Security', vi: 'Bảo mật' },
  platform: { en: 'Engineering Notes', vi: 'Sổ tay kỹ thuật' },
  'math/linear-algebra': { en: 'Linear Algebra', vi: 'Đại số tuyến tính' },
  'math/calculus': { en: 'Calculus', vi: 'Giải tích' },
  'math/probability-statistics': { en: 'Probability & Stats', vi: 'Xác suất & Thống kê' },
  'math/discrete': { en: 'Discrete Math', vi: 'Toán rời rạc' },
  'math/graph-theory': { en: 'Graph Theory', vi: 'Lý thuyết đồ thị' },
  'math/ml-math': { en: 'Math for ML', vi: 'Toán cho ML' },
  'math/optimization': { en: 'Optimization', vi: 'Tối ưu hóa' },
  'math/information-theory': { en: 'Information Theory', vi: 'Lý thuyết thông tin' },
  'math/analysis': { en: 'Real Analysis', vi: 'Giải tích thực' },
  'math/algebra': { en: 'Abstract Algebra', vi: 'Đại số' },
  algorithms: { en: 'Algorithms', vi: 'Thuật toán' },
  programming: { en: 'Programming', vi: 'Lập trình' },
  interview: { en: 'Interviews', vi: 'Phỏng vấn' },
  'software-engineering': { en: 'Software Engineering', vi: 'Kỹ thuật phần mềm' },
  'papers/ml': { en: 'ML Papers', vi: 'Bài báo ML' },
  'papers/systems': { en: 'Systems Papers', vi: 'Bài báo Hệ thống' },
  catalog: { en: 'Curricula & Indexes', vi: 'Giáo trình & Danh mục' },
};

export function shortSubDomain(domain: string, lang?: Lang): string;
export function shortSubDomain(domain: string, index: number, array: string[]): string;
export function shortSubDomain(domain: string, langOrIdx?: Lang | number): string {
  const lang: Lang = langOrIdx === 'vi' ? 'vi' : 'en';
  const entry = SUB_DOMAIN_LABELS[domain];
  if (entry) return entry[lang];
  return domain
    .replace(/^(math|papers)\//, '')
    .replace(/-/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

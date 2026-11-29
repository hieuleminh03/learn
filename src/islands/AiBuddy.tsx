import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { iconBody } from '../components/icons';
import {
  parseAiMessageSegments,
  renderAiMarkdown,
  safeHref,
  type AiCitation,
  type QuestionWidgetData,
  type WidgetKind,
} from './client/ai-markdown';
import { getLang, L, t, useLang, type Lang } from './client/i18n';
import { toast } from './client/toast';

export type AiMode = 'chat' | 'explain' | 'compare' | 'quiz' | 'design-review' | 'summarize' | 'diagram' | 'canvas' | 'translate';
export type AiScope = 'auto' | 'doc' | 'library' | 'personal';
export type AiModelPref =
  | 'auto'
  | 'gemini-4-carbon'
  | 'gemini-4-argon'
  | 'gemini-4-hydrogen'
  | 'gemini-3.5-flash-lite'
  | 'workers-ai';
export type AiEffort = 'low' | 'medium' | 'high';
type SlashDirective = '' | 'diagram' | 'canvas' | 'translate';

export interface AiBuddyProps {
  variant?: 'drawer' | 'page';
  initialThreadId?: string;
}

interface ToolTraceItem {
  id: string;
  name: string;
  label: string;
  status: 'running' | 'done';
  count?: number;
  summary?: string;
}

interface TaskPlanStep {
  title: string;
  status: 'pending' | 'in_progress' | 'done';
}

interface AiTaskFile {
  id: string;
  path: string;
  language: string;
  content: string;
  source: 'agent' | 'user';
  pending?: boolean;
}

interface SandboxRunItem {
  id: string;
  language: string;
  stdout: string;
  stderr: string;
  status: string;
  timeMs?: number;
}

interface FileRunResult {
  ok: boolean;
  status: string;
  stdout: string;
  stderr: string;
  compileOutput?: string;
  timeMs?: number;
  engine?: string;
}

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model?: string;
  mode?: AiMode;
  toolTrace?: ToolTraceItem[];
  citations?: AiCitation[];
  taskPlan?: TaskPlanStep[];
  sandboxRuns?: SandboxRunItem[];
}

interface ThreadSummary {
  id: string;
  title: string;
  scopeType?: string | null;
  scopeKey?: string | null;
  model?: string | null;
  pinned?: boolean | number;
  createdAt: string;
  updatedAt: string;
}

interface SourceSummary {
  id: string;
  title: string;
  domain: string;
  format: string;
}

interface AiStatus {
  hasGeminiKey: boolean;
  hasWorkersAi: boolean;
  defaultModel: string;
  sources?: SourceSummary[];
}

interface PdfLiveState {
  docKey?: string;
  page?: number;
  total?: number;
  pageText?: string;
}

interface PracticeLiveState {
  problemId?: string;
  title?: string;
  promptText?: string;
  revealedHeadings?: string[];
  diagramSummary?: string;
  notes?: string;
}

interface AskEventDetail {
  mode?: AiMode;
  quote?: string;
  docKey?: string;
  docTitle?: string;
  page?: number;
  problemTitle?: string;
  promptText?: string;
  diagramSummary?: string;
  notes?: string;
}

interface PreviewOpenDetail {
  url: string;
  title?: string;
  sourceName?: string;
  image?: string;
}

interface LinkPreviewPayload {
  ok: boolean;
  url: string;
  finalUrl: string;
  domain: string;
  kind: 'article' | 'github' | 'pdf' | 'video' | 'fallback';
  title: string;
  byline?: string;
  publishedAt?: string;
  readingMinutes?: number;
  image?: string;
  excerpt?: string;
  contentHtml: string;
  plainText?: string;
  archivedViaWayback?: boolean;
  error?: string;
}

interface PreviewAiContext {
  title: string;
  url: string;
  domain: string;
  text: string;
}

function hostFromUrl(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, '');
  } catch {
    return raw;
  }
}

function shortDateLabel(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  const iso = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1]!;
  return trimmed.slice(0, 24);
}

interface PageStudyContext {
  pageType: 'reader' | 'pdf' | 'problem' | 'ask' | 'general';
  docKey: string;
  sourceId: string;
  title: string;
  heading?: string;
  page?: number;
  pageTotal?: number;
  quote?: string;
  sectionText: string;
  diagramSummary?: string;
  notes?: string;
}

interface SlashCommandDef {
  cmd: string;
  en: string;
  vi: string;
}

type LearnWindow = Window & {
  __learnPdfState?: PdfLiveState;
  __learnPracticeState?: () => PracticeLiveState;
};

const learnWin = (): LearnWindow | null => (typeof window !== 'undefined' ? (window as unknown as LearnWindow) : null);

// Phosphor regular `chat-circle-text` (256x256, monochrome — zero sparkle)
const CHAT_ICON_PATH =
  '<path d="M168,112a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,112Zm-8,24H96a8,8,0,0,0,0,16h64a8,8,0,0,0,0-16Zm72-8A104,104,0,0,1,79.12,219.82L45.07,231.17a16,16,0,0,1-20.24-20.24l11.35-34.05A104,104,0,1,1,232,128Zm-16,0A88,88,0,1,0,51.81,172.06a8,8,0,0,1,.66,6.54L40,216,77.4,203.53a7.85,7.85,0,0,1,2.53-.42,8,8,0,0,1,4,1.08A88,88,0,0,0,216,128Z"/>';

// Minimal monochrome play triangle (256x256) for sandbox Run button
const PLAY_ICON_PATH =
  '<path d="M232.4,114.49,88.32,26.35a16,16,0,0,0-16.2-.3A15.86,15.86,0,0,0,64,39.87V216.13A15.94,15.94,0,0,0,80,232a16.07,16.07,0,0,0,8.36-2.35L232.4,141.51a15.81,15.81,0,0,0,0-27ZM80,215.94V40l143.83,88Z"/>';

const SLASH_COMMANDS: SlashCommandDef[] = [
  { cmd: 'explain', en: 'Deep intuition, mechanics & concrete trace', vi: 'Giải thích trực giác, cơ chế & ví dụ cụ thể' },
  { cmd: 'compare', en: 'Cross-source comparison table & trade-offs', vi: 'So sánh đa nguồn bằng bảng đánh đổi' },
  { cmd: 'notes', en: 'Search personal notes & highlights', vi: 'Tra cứu ghi chú & đánh dấu cá nhân' },
  { cmd: 'lib', en: 'Search across all 244 library sources', vi: 'Tra cứu toàn bộ 244 nguồn thư viện' },
  { cmd: 'doc', en: 'Focus strictly on active chapter or PDF', vi: 'Tập trung vào chương hoặc PDF đang mở' },
  { cmd: 'web', en: 'Enable live web search grounding', vi: 'Bật tra cứu web trực tiếp' },
  { cmd: 'diagram', en: 'Generate crisp inline SVG diagram', vi: 'Vẽ sơ đồ SVG kỹ thuật trực tiếp' },
  { cmd: 'canvas', en: 'Build interactive HTML/JS visual sandbox', vi: 'Dựng khung mô phỏng HTML/JS tương tác' },
  { cmd: 'quiz', en: 'Start a 3-question Socratic recall drill', vi: 'Đố Socratic 3 câu kiểm tra hiểu sâu' },
  { cmd: 'translate', en: 'Translate accurately preserving CS terms', vi: 'Dịch chính xác, giữ nguyên thuật ngữ gốc' },
  { cmd: 'task', en: 'Switch to Task mode (plan, files & sandbox)', vi: 'Chuyển chế độ Task (kế hoạch, tệp & chạy mã)' },
];

const THREAD_STORAGE_KEY = 'aiActiveThread';
const DRAWER_SESSION_KEY = 'aiDrawerThreadV2';
const DRAWER_SESSION_TTL_MS = 20 * 60 * 1000;
const WIDTH_STORAGE_KEY = 'aiPaneWidth';
const MODEL_STORAGE_KEY = 'aiModel';
const EFFORT_STORAGE_KEY = 'aiEffort';
const MAX_UPLOAD_BYTES = 120 * 1024;
const MIN_PANE_W = 360;
const MAX_PANE_W = 620;
const DEFAULT_PANE_W = 420;
const DESKTOP_BP = 1024;

function readSavedDrawerThreadId(): string | null {
  try {
    // Purge legacy global localStorage key so reopening /ask or drawer never forces a stale old session
    localStorage.removeItem(THREAD_STORAGE_KEY);
    sessionStorage.removeItem(THREAD_STORAGE_KEY);
    const raw = sessionStorage.getItem(DRAWER_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: string; path?: string; at?: number };
    if (!parsed?.id || typeof parsed.at !== 'number') return null;
    if (Date.now() - parsed.at > DRAWER_SESSION_TTL_MS) {
      sessionStorage.removeItem(DRAWER_SESSION_KEY);
      return null;
    }
    if (parsed.path && parsed.path !== location.pathname) {
      return null;
    }
    return parsed.id;
  } catch {
    return null;
  }
}

function persistThreadId(id: string | null, isPage = false): void {
  try {
    localStorage.removeItem(THREAD_STORAGE_KEY);
    sessionStorage.removeItem(THREAD_STORAGE_KEY);
    if (isPage) return;
    if (id) {
      sessionStorage.setItem(DRAWER_SESSION_KEY, JSON.stringify({ id, path: location.pathname, at: Date.now() }));
    } else {
      sessionStorage.removeItem(DRAWER_SESSION_KEY);
    }
  } catch {}
}

function readDocumentTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  const attr = document.documentElement.dataset.theme;
  if (attr === 'dark' || attr === 'light') return attr;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
  return 'light';
}

function inferLanguageFromPath(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'py':
      return 'python';
    case 'cpp':
    case 'cc':
    case 'cxx':
    case 'hpp':
    case 'h':
      return 'cpp';
    case 'c':
      return 'c';
    case 'java':
      return 'java';
    case 'ts':
    case 'tsx':
      return 'typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
      return 'javascript';
    case 'json':
      return 'json';
    case 'sql':
      return 'sql';
    case 'html':
    case 'htm':
      return 'html';
    case 'css':
      return 'css';
    case 'md':
      return 'markdown';
    case 'go':
      return 'go';
    case 'rs':
      return 'rust';
    case 'sh':
      return 'bash';
    default:
      return 'text';
  }
}

function inferRunnableLanguage(file: AiTaskFile): 'python' | 'cpp' | 'java' | null {
  const lang = (file.language || '').toLowerCase().trim();
  if (lang === 'python' || lang === 'py') return 'python';
  if (lang === 'cpp' || lang === 'c++' || lang === 'cc' || lang === 'cxx') return 'cpp';
  if (lang === 'java') return 'java';
  const ext = file.path.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'py') return 'python';
  if (ext === 'cpp' || ext === 'cc' || ext === 'cxx') return 'cpp';
  if (ext === 'java') return 'java';
  return null;
}

/** Extract clean TeX-preserving text from #appDocBody (avoiding KaTeX MathML/HTML duplication). */
function extractCleanProseText(root: HTMLElement): string {
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.codeblock-bar, .anchor, script, style').forEach((el) => el.remove());
  clone.querySelectorAll('.katex').forEach((kEl) => {
    const tex = kEl.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
    if (tex) {
      const isDisplay = Boolean(kEl.closest('.katex-display, .math-display'));
      kEl.replaceWith(document.createTextNode(isDisplay ? `\n$$${tex}$$\n` : `$${tex}$`));
    }
  });
  return (clone.innerText || clone.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

function dedupeTitle(sourceTitle: string, docTitle: string): string {
  const s = sourceTitle.trim();
  const d = docTitle.trim();
  if (!s) return d;
  if (!d) return s;
  const sl = s.toLowerCase();
  const dl = d.toLowerCase();
  if (sl === dl || dl.startsWith(sl)) return d;
  if (sl.startsWith(dl)) return s;
  return `${s} · ${d}`;
}

function readPageStudyContext(variant: 'drawer' | 'page', pdfLive: PdfLiveState | null): PageStudyContext {
  if (variant === 'page') {
    return { pageType: 'ask', docKey: '', sourceId: '', title: '', sectionText: '' };
  }

  const reader = document.getElementById('appReader');
  if (reader) {
    const docKey = reader.dataset.docKey || '';
    const sourceId = reader.dataset.sourceId || (docKey.includes(':') ? docKey.slice(0, docKey.indexOf(':')) : '');
    const title = dedupeTitle(reader.dataset.sourceTitle || '', reader.dataset.title || '');
    const isPdf = reader.hasAttribute('data-pdf');

    if (isPdf) {
      const live = pdfLive ?? learnWin()?.__learnPdfState ?? null;
      const urlPage = Number(new URLSearchParams(location.search).get('page'));
      const page = live?.page || (Number.isInteger(urlPage) && urlPage >= 1 ? urlPage : 1);
      const pageTotal = live?.total;
      return {
        pageType: 'pdf',
        docKey,
        sourceId,
        title,
        page,
        ...(pageTotal ? { pageTotal } : {}),
        sectionText: (live?.pageText || '').slice(0, 12000),
      };
    }

    const docBody = document.getElementById('appDocBody');
    let sectionText = '';
    if (docBody) {
      const full = extractCleanProseText(docBody);
      if (full.length <= 12000) {
        sectionText = full;
      } else {
        const ratio = Math.max(0, Math.min(1, window.scrollY / Math.max(1, document.documentElement.scrollHeight - window.innerHeight)));
        const start = Math.max(0, Math.floor(full.length * ratio) - 3000);
        sectionText = full.slice(start, start + 11500);
      }
    }
    const activeHeadingEl = document.querySelector<HTMLAnchorElement>('#appOnPage a.is-active');
    const heading = activeHeadingEl?.dataset.id || (location.hash ? decodeURIComponent(location.hash.slice(1)) : undefined);
    return {
      pageType: 'reader',
      docKey,
      sourceId,
      title,
      ...(heading ? { heading } : {}),
      sectionText,
    };
  }

  const practiceGetter = learnWin()?.__learnPracticeState;
  if (typeof practiceGetter === 'function') {
    try {
      const st = practiceGetter();
      if (st && (st.problemId || st.title)) {
        return {
          pageType: 'problem',
          docKey: st.problemId ? `problem:${st.problemId}` : '',
          sourceId: '',
          title: st.title || st.problemId || 'Problem',
          sectionText: (st.promptText || '').slice(0, 10000),
          ...(st.diagramSummary ? { diagramSummary: st.diagramSummary } : {}),
          ...(st.notes ? { notes: st.notes } : {}),
        };
      }
    } catch {}
  }

  const practiceShell = document.querySelector('.practice-shell');
  if (practiceShell) {
    const title =
      document.querySelector<HTMLElement>('.prob-inline-title, .practice-topbar [aria-current="page"]')?.textContent?.trim() ||
      document.title.replace(/\s*·\s*(Problems|lib|learn).*$/, '');
    return { pageType: 'problem', docKey: '', sourceId: '', title, sectionText: '' };
  }

  return {
    pageType: 'general',
    docKey: '',
    sourceId: '',
    title: document.title.replace(/\s*·\s*(lib|learn)$/, ''),
    sectionText: '',
  };
}

function isSameLocalDay(iso: string): boolean {
  const d = Date.parse(iso);
  if (Number.isNaN(d)) return false;
  const now = new Date();
  const then = new Date(d);
  return now.getFullYear() === then.getFullYear() && now.getMonth() === then.getMonth() && now.getDate() === then.getDate();
}

function relShort(iso: string, lang: Lang): string {
  const tMs = Date.parse(iso);
  if (Number.isNaN(tMs)) return '';
  const s = Math.max(0, Math.round((Date.now() - tMs) / 1000));
  if (s < 60) return L(lang, 'now', 'vừa xong');
  if (s < 3600) return L(lang, `${Math.round(s / 60)}m`, `${Math.round(s / 60)}p`);
  if (s < 86400) return L(lang, `${Math.round(s / 3600)}h`, `${Math.round(s / 3600)}g`);
  return L(lang, `${Math.round(s / 86400)}d`, `${Math.round(s / 86400)}ng`);
}

function renderLocalizedAiMarkdown(md: string, citations: AiCitation[] | undefined, lang: Lang): string {
  const html = renderAiMarkdown(md, citations ?? []);
  if (lang !== 'vi') return html;
  return html.replace(/data-ai-copy aria-label="Copy code">Copy<\/button>/g, 'data-ai-copy aria-label="Sao chép mã">Chép</button>');
}

function parseTraceSafe(raw: unknown): ToolTraceItem[] {
  if (!raw) return [];
  const arr = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return []; } })() : raw;
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((x) => x && typeof x === 'object')
    .map((x: Record<string, unknown>, i: number) => ({
      id: String(x.id ?? `t-${i}`),
      name: String(x.name ?? 'tool'),
      label: String(x.label ?? x.name ?? 'Tool'),
      status: 'done' as const,
      count: typeof x.count === 'number' ? x.count : undefined,
      summary: typeof x.summary === 'string' ? x.summary : undefined,
    }));
}

function parseCitationsSafe(raw: unknown): AiCitation[] {
  if (!raw) return [];
  const arr = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return []; } })() : raw;
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((x) => x && typeof x === 'object' && typeof (x as Record<string, unknown>).href === 'string')
    .map((x: Record<string, unknown>, i: number) => ({
      index: typeof x.index === 'number' ? x.index : i + 1,
      sourceId: String(x.sourceId ?? ''),
      sourceTitle: String(x.sourceTitle ?? ''),
      title: String(x.title ?? ''),
      heading: typeof x.heading === 'string' ? x.heading : undefined,
      page: typeof x.page === 'number' ? x.page : undefined,
      href: String(x.href ?? ''),
      external: Boolean(x.external),
    }));
}

function parseTaskFilesSafe(raw: unknown): AiTaskFile[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x) => x && typeof x === 'object')
    .map((x: Record<string, unknown>, i: number) => ({
      id: String(x.id ?? `file-${i}`),
      path: String(x.path ?? 'untitled.txt'),
      language: String(x.language ?? inferLanguageFromPath(String(x.path ?? ''))),
      content: String(x.content ?? ''),
      source: x.source === 'user' ? 'user' : 'agent',
    }));
}

function parseTaskPlanSafe(raw: unknown): TaskPlanStep[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x) => x && typeof x === 'object' && typeof (x as Record<string, unknown>).title === 'string')
    .map((x: Record<string, unknown>): TaskPlanStep => {
      const st = x.status;
      return {
        title: String(x.title).trim(),
        status: st === 'done' || st === 'in_progress' ? st : 'pending',
      };
    })
    .filter((s) => s.title.length > 0);
}

// ---------------------------------------------------------------------------
// Interactive Response Widget Components
// ---------------------------------------------------------------------------

function QuestionWidget({
  data,
  lang,
  disabled,
  onAnswer,
}: {
  data: QuestionWidgetData;
  lang: Lang;
  disabled: boolean;
  onAnswer: (answer: string) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [customVal, setCustomVal] = useState('');

  const submitChoice = (choice: string) => {
    const clean = choice.trim();
    if (!clean || disabled || picked) return;
    setPicked(clean);
    onAnswer(clean);
  };

  return (
    <div class="ai-widget ai-w-question" role="group" aria-label={data.question}>
      <p class="ai-wq-title">{data.question}</p>
      <div class="ai-wq-opts">
        {data.options.map((opt, i) => (
          <button
            key={i}
            type="button"
            class={`ai-wq-opt${picked === opt ? ' is-picked' : ''}`}
            disabled={disabled || picked !== null}
            onClick={() => submitChoice(opt)}
          >
            <span class="ai-wq-idx mono">{String.fromCharCode(65 + i)}</span>
            <span class="ai-wq-lbl">{opt}</span>
          </button>
        ))}
      </div>
      {data.allowCustom && !picked && (
        <div class="ai-wq-custom">
          <input
            class="field"
            type="text"
            value={customVal}
            disabled={disabled}
            onInput={(e) => setCustomVal((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submitChoice(customVal);
              }
            }}
            placeholder={L(lang, 'Or type a custom answer…', 'Hoặc nhập câu trả lời khác…')}
          />
          <button
            type="button"
            class="btn btn-sm"
            disabled={disabled || !customVal.trim()}
            onClick={() => submitChoice(customVal)}
          >
            {L(lang, 'Send', 'Gửi')}
          </button>
        </div>
      )}
    </div>
  );
}

function DiagramWidget({ svg, rawSvg, lang }: { svg: string; rawSvg: string; lang: Lang }) {
  const [zoomed, setZoomed] = useState(false);
  const [copied, setCopied] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);

  // Auto-fit SVG viewBox to rendered bounding box (`getBBox`) so labels & arrowheads never clip
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const svgEl = stage.querySelector('svg');
    if (!svgEl) return;
    const fit = () => {
      try {
        const bbox = svgEl.getBBox();
        if (!bbox || !Number.isFinite(bbox.width) || !Number.isFinite(bbox.height) || bbox.width <= 4 || bbox.height <= 4) {
          return;
        }
        const pad = 20;
        const curVb = (svgEl.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
        if (curVb.length === 4 && curVb.every((n) => Number.isFinite(n))) {
          const [vx, vy, vw, vh] = curVb as [number, number, number, number];
          const minX = Math.min(vx, Math.floor(bbox.x - pad));
          const minY = Math.min(vy, Math.floor(bbox.y - pad));
          const maxX = Math.max(vx + vw, Math.ceil(bbox.x + bbox.width + pad));
          const maxY = Math.max(vy + vh, Math.ceil(bbox.y + bbox.height + pad));
          if (minX !== vx || minY !== vy || maxX - minX !== vw || maxY - minY !== vh) {
            svgEl.setAttribute('viewBox', `${minX} ${minY} ${maxX - minX} ${maxY - minY}`);
          }
        } else {
          svgEl.setAttribute(
            'viewBox',
            `${Math.floor(bbox.x - pad)} ${Math.floor(bbox.y - pad)} ${Math.ceil(bbox.width + pad * 2)} ${Math.ceil(bbox.height + pad * 2)}`,
          );
        }
      } catch {}
    };
    fit();
    const raf = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(raf);
  }, [svg]);

  const copySvg = () => {
    void navigator.clipboard.writeText(rawSvg || svg).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      },
      () => toast(L(lang, 'Copy failed', 'Không sao chép được'), 'error'),
    );
  };

  return (
    <div class="ai-widget ai-w-diagram">
      <div class="ai-widget-head">
        <span class="ai-widget-lbl mono">{L(lang, 'Diagram', 'Sơ đồ')}</span>
        <div class="ai-widget-acts">
          <button
            type="button"
            class="ai-w-btn mono"
            aria-pressed={zoomed ? 'true' : 'false'}
            onClick={() => setZoomed((z) => !z)}
          >
            {zoomed ? L(lang, 'Fit', 'Vừa khung') : L(lang, 'Zoom', 'Phóng to')}
          </button>
          <button type="button" class="ai-w-btn mono" onClick={copySvg}>
            {copied ? L(lang, 'Copied', 'Đã chép') : L(lang, 'Copy SVG', 'Chép SVG')}
          </button>
        </div>
      </div>
      <div ref={stageRef} class={`ai-wd-stage${zoomed ? ' is-zoomed' : ''}`} dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}

function CanvasWidget({ html, title, lang }: { html: string; title?: string; lang: Lang }) {
  const [tab, setTab] = useState<'preview' | 'code'>('preview');
  const [expanded, setExpanded] = useState(false);
  const [frameHeight, setFrameHeight] = useState(320);
  const [copied, setCopied] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => readDocumentTheme());
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const postRender = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage({ type: 'lib-canvas:render', html, theme }, '*');
    } catch {}
  }, [html, theme]);

  // Sync theme attribute changes live to the sandboxed canvas
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const obs = new MutationObserver(() => {
      setTheme(readDocumentTheme());
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (tab === 'preview') postRender();
  }, [tab, postRender]);

  // Listen to auto-height messages from the isolated /canvas-sandbox iframe
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!iframeRef.current || e.source !== iframeRef.current.contentWindow) return;
      const d = e.data as { type?: string; height?: unknown } | null;
      if (d && d.type === 'lib-canvas:resize' && typeof d.height === 'number' && Number.isFinite(d.height)) {
        const clamped = Math.max(180, Math.min(680, Math.round(d.height)));
        setFrameHeight(clamped);
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  const copyHtml = () => {
    void navigator.clipboard.writeText(html).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      },
      () => toast(L(lang, 'Copy failed', 'Không sao chép được'), 'error'),
    );
  };

  return (
    <div class="ai-widget ai-w-canvas">
      <div class="ai-widget-head">
        <span class="ai-widget-lbl mono truncate">{title || L(lang, 'Interactive canvas', 'Khung tương tác')}</span>
        <div class="ai-widget-acts">
          <div class="tabs ai-w-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'preview' ? 'true' : 'false'}
              class={tab === 'preview' ? 'is-active' : ''}
              onClick={() => setTab('preview')}
            >
              {L(lang, 'Preview', 'Xem')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'code' ? 'true' : 'false'}
              class={tab === 'code' ? 'is-active' : ''}
              onClick={() => setTab('code')}
            >
              {L(lang, 'Code', 'Mã')}
            </button>
          </div>
          {tab === 'preview' && (
            <button type="button" class="ai-w-btn mono" onClick={() => setExpanded((v) => !v)}>
              {expanded ? L(lang, 'Compact', 'Thu gọn') : L(lang, 'Expand', 'Mở rộng')}
            </button>
          )}
          <button type="button" class="ai-w-btn mono" onClick={copyHtml}>
            {copied ? L(lang, 'Copied', 'Đã chép') : L(lang, 'Copy', 'Chép')}
          </button>
        </div>
      </div>

      {tab === 'preview' ? (
        <div class="ai-wc-stage">
          <iframe
            ref={iframeRef}
            class="ai-wc-frame"
            sandbox="allow-scripts"
            src="/canvas-sandbox"
            title={title || L(lang, 'Interactive canvas preview', 'Xem trước khung tương tác')}
            style={{ height: `${expanded ? 620 : frameHeight}px` }}
            onLoad={postRender}
          />
        </div>
      ) : (
        <pre class="ai-wc-code">
          <code>{html}</code>
        </pre>
      )}
    </div>
  );
}

function WidgetLoadingCard({ kind, lang }: { kind: WidgetKind; lang: Lang }) {
  const label =
    kind === 'question'
      ? L(lang, 'Preparing options…', 'Đang tạo lựa chọn…')
      : kind === 'diagram'
        ? L(lang, 'Drawing SVG diagram…', 'Đang vẽ sơ đồ SVG…')
        : L(lang, 'Building interactive canvas…', 'Đang dựng khung tương tác…');
  return (
    <div class="ai-widget ai-w-loading mono" aria-live="polite">
      <span class="ai-trace-dot is-running" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

/** Memoized segment renderer so completed turns never re-parse KaTeX during 60fps streaming. */
function AssistantMessageBody({
  content,
  citations,
  lang,
  isStreaming,
  onAnswer,
}: {
  content: string;
  citations?: AiCitation[];
  lang: Lang;
  isStreaming: boolean;
  onAnswer: (answer: string) => void;
}) {
  const rendered = useMemo(() => {
    const segs = parseAiMessageSegments(content);
    return segs.map((seg) =>
      seg.type === 'markdown'
        ? { type: 'markdown' as const, html: renderLocalizedAiMarkdown(seg.text, citations, lang) }
        : seg,
    );
  }, [content, citations, lang]);

  if (!content) {
    return isStreaming ? (
      <div class="ai-prose">
        <span class="faint mono">…</span>
      </div>
    ) : null;
  }

  return (
    <div class="ai-segments">
      {rendered.map((seg, i) => {
        if (seg.type === 'markdown') {
          return <div key={`m-${i}`} class="ai-prose" dangerouslySetInnerHTML={{ __html: seg.html }} />;
        }
        if (seg.type === 'question') {
          return <QuestionWidget key={`q-${i}`} data={seg.data} lang={lang} disabled={isStreaming} onAnswer={onAnswer} />;
        }
        if (seg.type === 'diagram') {
          return <DiagramWidget key={`d-${i}`} svg={seg.svg} rawSvg={seg.rawSvg} lang={lang} />;
        }
        if (seg.type === 'canvas') {
          return <CanvasWidget key={`c-${i}`} html={seg.html} title={seg.title} lang={lang} />;
        }
        return <WidgetLoadingCard key={`l-${i}`} kind={seg.kind} lang={lang} />;
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main AiBuddy Workspace Component
// ---------------------------------------------------------------------------

export default function AiBuddy({ variant = 'drawer', initialThreadId }: AiBuddyProps) {
  const isPage = variant === 'page';
  const lang = useLang();

  const [open, setOpen] = useState(isPage);
  const [paneWidth, setPaneWidth] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
      if (Number.isFinite(n) && n >= MIN_PANE_W && n <= MAX_PANE_W) return n;
    } catch {}
    return DEFAULT_PANE_W;
  });

  const [threadId, setThreadId] = useState<string | null>(() => {
    if (initialThreadId) return initialThreadId;
    if (typeof window !== 'undefined') {
      const fromUrl = new URLSearchParams(location.search).get('thread');
      if (fromUrl) return fromUrl;
      // On /ask page without ?thread=, ALWAYS start a clean New Session!
      if (isPage) {
        persistThreadId(null, true);
        return null;
      }
      return readSavedDrawerThreadId();
    }
    return null;
  });
  const [threadTitle, setThreadTitle] = useState<string>('');
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [threadFilter, setThreadFilter] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [taskMode, setTaskMode] = useState(false);
  const [mode, setMode] = useState<AiMode>('chat');
  const [scope, setScope] = useState<AiScope>('auto');
  const [webSearch, setWebSearch] = useState(false);
  const [directive, setDirective] = useState<SlashDirective>('');
  const [pinnedSources, setPinnedSources] = useState<SourceSummary[]>([]);

  // @source & /slash popovers
  const [atOpen, setAtOpen] = useState(false);
  const [atQuery, setAtQuery] = useState('');
  const [atIndex, setAtIndex] = useState(0);
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashQuery, setSlashQuery] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);

  // Task workspace files & inline code runner
  const [taskFiles, setTaskFiles] = useState<AiTaskFile[]>([]);
  const [activeFileId, setActiveFileId] = useState<string | null>(null);
  const [fileRunningId, setFileRunningId] = useState<string | null>(null);
  const [fileRunOutputs, setFileRunOutputs] = useState<Record<string, FileRunResult>>({});

  // Model & Effort preferences
  const [modelPref, setModelPref] = useState<AiModelPref>(() => {
    try {
      const m = localStorage.getItem(MODEL_STORAGE_KEY);
      if (m === 'gemini-3.8-flash') return 'gemini-4-argon';
      if (
        m === 'gemini-4-carbon' ||
        m === 'gemini-4-argon' ||
        m === 'gemini-4-hydrogen' ||
        m === 'gemini-3.5-flash-lite' ||
        m === 'workers-ai'
      ) {
        return m;
      }
    } catch {}
    return 'auto';
  });
  const [effort, setEffort] = useState<AiEffort>(() => {
    try {
      const e = localStorage.getItem(EFFORT_STORAGE_KEY);
      if (e === 'low' || e === 'medium' || e === 'high') return e;
    } catch {}
    return 'medium';
  });

  // Right Split-Pane Link & News Preview Drawer state
  const [drawerTab, setDrawerTab] = useState<'chat' | 'preview'>('chat');
  const [previewReq, setPreviewReq] = useState<PreviewOpenDetail | null>(null);
  const [previewData, setPreviewData] = useState<LinkPreviewPayload | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewImgHidden, setPreviewImgHidden] = useState(false);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [previewAiContext, setPreviewAiContext] = useState<PreviewAiContext | null>(null);

  const [status, setStatus] = useState<AiStatus | null>(null);
  const [pendingQuote, setPendingQuote] = useState<string>('');
  const [pdfLive, setPdfLive] = useState<PdfLiveState | null>(() => learnWin()?.__learnPdfState ?? null);
  const [showJump, setShowJump] = useState(false);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const slashListRef = useRef<HTMLUListElement | null>(null);
  const atListRef = useRef<HTMLUListElement | null>(null);
  const previewBodyRef = useRef<HTMLDivElement | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const stickBottomRef = useRef(true);
  const loadedThreadRef = useRef<string | null>(null);
  const taskFilesRef = useRef<AiTaskFile[]>(taskFiles);
  taskFilesRef.current = taskFiles;

  const sendRef = useRef<
    (
      rawText: string,
      opts?: { mode?: AiMode; explicitCtx?: Partial<PageStudyContext>; baseHistory?: ChatTurn[]; directive?: SlashDirective; forceTask?: boolean },
    ) => Promise<void>
  >(async () => {});

  const loadStatus = useCallback(async () => {
    try {
      const r = await fetch('/api/ai/status', { credentials: 'same-origin' });
      if (r.ok) setStatus((await r.json()) as AiStatus);
    } catch {}
  }, []);

  const loadThreads = useCallback(async () => {
    setThreadsLoading(true);
    try {
      const r = await fetch('/api/ai/threads?limit=50', { credentials: 'same-origin' });
      if (r.ok) {
        const data = (await r.json()) as { threads?: ThreadSummary[] };
        setThreads(Array.isArray(data.threads) ? data.threads : []);
      }
    } catch {}
    setThreadsLoading(false);
  }, []);

  const loadThreadMessages = useCallback(
    async (id: string) => {
      try {
        const r = await fetch(`/api/ai/threads/${encodeURIComponent(id)}`, { credentials: 'same-origin' });
        if (!r.ok) {
          if (r.status === 404) {
            persistThreadId(null);
            setThreadId(null);
            setTurns([]);
            setTaskFiles([]);
            setActiveFileId(null);
          }
          return;
        }
        const data = (await r.json()) as {
          thread?: ThreadSummary;
          messages?: {
            id: string;
            role: 'user' | 'assistant';
            content: string;
            model?: string | null;
            mode?: string | null;
            toolTrace?: unknown;
            citations?: unknown;
          }[];
          files?: unknown;
        };
        loadedThreadRef.current = id;
        setThreadId(id);
        setThreadTitle(data.thread?.title || '');
        persistThreadId(id, isPage);
        if (isPage) {
          const u = new URL(location.href);
          u.searchParams.set('thread', id);
          history.replaceState(null, '', u);
        }
        const mapped: ChatTurn[] = (data.messages ?? []).map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          model: m.model || undefined,
          mode: (m.mode as AiMode) || undefined,
          toolTrace: parseTraceSafe(m.toolTrace),
          citations: parseCitationsSafe(m.citations),
        }));
        const files = parseTaskFilesSafe(data.files);
        setTurns(mapped);
        setTaskFiles(files);
        setActiveFileId(null);
        setFileRunOutputs({});
        setTaskMode(data.thread?.scopeType === 'task' || files.length > 0);
        stickBottomRef.current = true;
        setShowJump(false);
      } catch {}
    },
    [isPage],
  );

  // Initial load for /ask page or when drawer opens
  useEffect(() => {
    if (!open && !isPage) return;
    if (!status) void loadStatus();
    void loadThreads();
    if (threadId && loadedThreadRef.current !== threadId && turns.length === 0) {
      void loadThreadMessages(threadId);
    }
  }, [open, isPage, status, threadId, turns.length, loadStatus, loadThreads, loadThreadMessages]);

  // Sync desktop docked split-pane vs mobile sheet overlay attributes
  useEffect(() => {
    if (isPage) return;
    const root = document.documentElement;
    const applyDockAttr = () => {
      if (!open) {
        root.removeAttribute('data-ai-dock');
        if (root.getAttribute('data-overlay') === 'ai') root.removeAttribute('data-overlay');
        return;
      }
      if (window.innerWidth >= DESKTOP_BP) {
        const effW =
          drawerTab === 'preview'
            ? previewExpanded
              ? Math.min(760, Math.round(window.innerWidth * 0.58))
              : Math.max(paneWidth, 480)
            : paneWidth;
        root.style.setProperty('--ai-pane-w', `${effW}px`);
        root.setAttribute('data-ai-dock', 'open');
        if (root.getAttribute('data-overlay') === 'ai') root.removeAttribute('data-overlay');
      } else {
        root.removeAttribute('data-ai-dock');
        window.dispatchEvent(new CustomEvent('overlays:close', { detail: 'ai' }));
        root.setAttribute('data-overlay', 'ai');
      }
    };
    applyDockAttr();
    if (open && drawerTab === 'chat') setTimeout(() => inputRef.current?.focus(), 60);
    window.addEventListener('resize', applyDockAttr);
    return () => {
      window.removeEventListener('resize', applyDockAttr);
      root.removeAttribute('data-ai-dock');
      if (root.getAttribute('data-overlay') === 'ai') root.removeAttribute('data-overlay');
    };
  }, [open, isPage, paneWidth, drawerTab, previewExpanded]);

  // Abort any in-flight preview fetch on unmount
  useEffect(() => {
    return () => {
      previewAbortRef.current?.abort();
    };
  }, []);

  // Subscribe to PDF live page state
  useEffect(() => {
    const onPdfPage = (e: Event) => {
      const detail = (e as CustomEvent<PdfLiveState>).detail;
      if (detail) {
        setPdfLive((prev) => ({
          ...prev,
          ...detail,
          docKey: detail.docKey || learnWin()?.__learnPdfState?.docKey || prev?.docKey,
        }));
      }
    };
    window.addEventListener('pdf:page', onPdfPage);
    return () => window.removeEventListener('pdf:page', onPdfPage);
  }, []);

  // Auto-grow composer textarea
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 40), 160)}px`;
  }, [input, open, drawerTab]);

  // Keep keyboard-selected slash / @ popover item scrolled into view
  useEffect(() => {
    if (!slashOpen) return;
    slashListRef.current?.querySelector<HTMLElement>('.is-selected')?.scrollIntoView({ block: 'nearest' });
  }, [slashOpen, slashIndex]);

  useEffect(() => {
    if (!atOpen) return;
    atListRef.current?.querySelector<HTMLElement>('.is-selected')?.scrollIntoView({ block: 'nearest' });
  }, [atOpen, atIndex]);

  // Smart stick-to-bottom scrolling
  useEffect(() => {
    if (turns.length === 0) {
      stickBottomRef.current = true;
      setShowJump(false);
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
      return;
    }
    const el = bodyRef.current;
    if (!el) return;
    if (stickBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setShowJump(false);
    }
  }, [turns, streaming]);

  // Open an external article/link in the Right Split-Pane Preview Drawer
  const openPreviewUrl = useCallback(
    async (detail: PreviewOpenDetail) => {
      const safe = safeHref(detail.url);
      if (!safe || !safe.external) return;

      previewAbortRef.current?.abort();
      const ctrl = new AbortController();
      previewAbortRef.current = ctrl;

      setPreviewReq({ ...detail, url: safe.href });
      setPreviewData(null);
      setPreviewError('');
      setPreviewImgHidden(false);
      setPreviewLoading(true);
      setDrawerTab('preview');
      if (!isPage) setOpen(true);
      if (previewBodyRef.current) previewBodyRef.current.scrollTop = 0;

      try {
        const r = await fetch(`/api/preview?url=${encodeURIComponent(safe.href)}`, {
          credentials: 'same-origin',
          signal: ctrl.signal,
        });
        const data = (await r.json().catch(() => null)) as LinkPreviewPayload | null;
        if (ctrl.signal.aborted) return;
        if (!r.ok || !data) {
          setPreviewError(data?.error || `HTTP ${r.status}`);
        } else {
          setPreviewData(data);
          if (!data.ok && data.error) setPreviewError(data.error);
        }
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
        setPreviewError(L(getLang(), 'Could not load article preview.', 'Không tải được bản xem trước bài viết.'));
      } finally {
        if (!ctrl.signal.aborted) setPreviewLoading(false);
      }
    },
    [isPage],
  );

  function askAboutPreview() {
    if (!previewReq) return;
    const title = previewData?.title || previewReq.title || hostFromUrl(previewReq.url);
    const url = previewData?.finalUrl || previewReq.url;
    const domain = previewData?.domain || previewReq.sourceName || hostFromUrl(url);
    const text = (previewData?.plainText || previewData?.excerpt || '').slice(0, 11000);
    setPreviewAiContext({ title, url, domain, text });
    setDrawerTab('chat');
    setTimeout(() => inputRef.current?.focus(), 40);
  }

  // Drag resize handle for desktop docked split-pane
  const startResize = (e: PointerEvent) => {
    if (isPage || window.innerWidth < DESKTOP_BP) return;
    e.preventDefault();
    const root = document.documentElement;
    root.dataset.aiResizing = '1';
    const maxW = drawerTab === 'preview' ? Math.min(820, Math.round(window.innerWidth * 0.68)) : MAX_PANE_W;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(MIN_PANE_W, Math.min(maxW, Math.round(window.innerWidth - ev.clientX)));
      if (drawerTab === 'preview' && previewExpanded) setPreviewExpanded(false);
      setPaneWidth(next);
      root.style.setProperty('--ai-pane-w', `${next}px`);
    };
    const onUp = () => {
      delete root.dataset.aiResizing;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        const cur = Number.parseInt(root.style.getPropertyValue('--ai-pane-w'), 10);
        if (Number.isFinite(cur) && drawerTab === 'chat') {
          localStorage.setItem(WIDTH_STORAGE_KEY, String(Math.min(MAX_PANE_W, cur)));
        }
      } catch {}
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  function startNewThread() {
    abortRef.current?.abort();
    setStreaming(false);
    loadedThreadRef.current = null;
    setThreadId(null);
    setThreadTitle('');
    setTurns([]);
    setTaskMode(false);
    setTaskFiles([]);
    setActiveFileId(null);
    setFileRunOutputs({});
    setPendingQuote('');
    setPreviewAiContext(null);
    setMode('chat');
    setScope('auto');
    setWebSearch(false);
    setDirective('');
    setPinnedSources([]);
    stickBottomRef.current = true;
    setShowJump(false);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    persistThreadId(null, isPage);
    if (isPage) {
      const u = new URL(location.href);
      u.searchParams.delete('thread');
      history.replaceState(null, '', u);
    }
    setThreadsOpen(false);
    setTimeout(() => inputRef.current?.focus(), 40);
  }

  async function renameThread(id: string, nextTitle: string) {
    const trimmed = nextTitle.trim();
    setRenamingId(null);
    if (!trimmed) return;
    try {
      const r = await fetch(`/api/ai/threads/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ title: trimmed }),
      });
      if (!r.ok) throw new Error();
      setThreads((prev) => prev.map((th) => (th.id === id ? { ...th, title: trimmed } : th)));
      if (threadId === id) setThreadTitle(trimmed);
      toast(L(lang, 'Thread renamed', 'Đã đổi tên hội thoại'));
    } catch {
      toast(L(lang, 'Could not rename thread', 'Không đổi tên được hội thoại'), 'error');
    }
  }

  async function deleteThread(id: string) {
    try {
      const r = await fetch(`/api/ai/threads/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!r.ok && r.status !== 404) throw new Error();
      setThreads((prev) => prev.filter((th) => th.id !== id));
      if (threadId === id) startNewThread();
      toast(L(lang, 'Thread deleted', 'Đã xóa hội thoại'));
    } catch {
      toast(L(lang, 'Could not delete thread', 'Không xóa được hội thoại'), 'error');
    }
  }

  // Upload a workspace file to D1 via POST /api/ai/task-files
  const uploadTaskFileToServer = useCallback(async (tid: string, file: AiTaskFile): Promise<AiTaskFile | null> => {
    try {
      const r = await fetch('/api/ai/task-files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          threadId: tid,
          path: file.path,
          language: file.language,
          content: file.content,
        }),
      });
      if (!r.ok) return null;
      const data = (await r.json()) as { file?: Record<string, unknown>; id?: string };
      const raw = data.file ?? (data.id ? data : null);
      if (raw && typeof raw === 'object') {
        return {
          id: String((raw as Record<string, unknown>).id ?? file.id),
          path: String((raw as Record<string, unknown>).path ?? file.path),
          language: String((raw as Record<string, unknown>).language ?? file.language),
          content: String((raw as Record<string, unknown>).content ?? file.content),
          source: 'user',
          pending: false,
        };
      }
      return { ...file, pending: false };
    } catch {
      return null;
    }
  }, []);

  const syncPendingFilesForThread = useCallback(
    async (tid: string) => {
      const pending = taskFilesRef.current.filter((f) => f.pending);
      if (!pending.length) return;
      for (const pf of pending) {
        const saved = await uploadTaskFileToServer(tid, pf);
        if (saved) {
          setTaskFiles((prev) => prev.map((x) => (x.id === pf.id ? saved : x)));
          setActiveFileId((cur) => (cur === pf.id ? saved.id : cur));
        }
      }
    },
    [uploadTaskFileToServer],
  );

  async function handleFileSelect(filesList: FileList | null) {
    if (!filesList || filesList.length === 0) return;
    const curLang = getLang();
    for (const file of Array.from(filesList).slice(0, 4)) {
      if (file.size > MAX_UPLOAD_BYTES) {
        toast(L(curLang, `${file.name} exceeds 120KB limit`, `${file.name} vượt giới hạn 120KB`), 'error');
        continue;
      }
      try {
        const content = await file.text();
        const language = inferLanguageFromPath(file.name);
        const localFile: AiTaskFile = {
          id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          path: file.name,
          language,
          content,
          source: 'user',
          pending: true,
        };
        if (threadId) {
          const uploaded = await uploadTaskFileToServer(threadId, localFile);
          const finalFile = uploaded ?? localFile;
          setTaskFiles((prev) => {
            const idx = prev.findIndex((f) => f.path === finalFile.path);
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = finalFile;
              return next;
            }
            return [...prev, finalFile];
          });
          setActiveFileId(finalFile.id);
          toast(
            uploaded
              ? L(curLang, `Attached ${file.name}`, `Đã đính kèm ${file.name}`)
              : L(curLang, `Attached ${file.name} locally`, `Đã đính kèm ${file.name} cục bộ`),
          );
        } else {
          setTaskFiles((prev) => [...prev.filter((f) => f.path !== localFile.path), localFile]);
          setActiveFileId(localFile.id);
          toast(L(curLang, `Attached ${file.name}`, `Đã đính kèm ${file.name}`));
        }
      } catch {
        toast(L(curLang, `Could not read ${file.name}`, `Không đọc được ${file.name}`), 'error');
      }
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function deleteTaskFile(file: AiTaskFile) {
    setTaskFiles((prev) => prev.filter((f) => f.id !== file.id));
    if (activeFileId === file.id) setActiveFileId(null);
    if (!file.pending) {
      try {
        await fetch(`/api/ai/task-files?id=${encodeURIComponent(file.id)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
        });
      } catch {}
    }
  }

  async function runTaskFile(file: AiTaskFile) {
    const runLang = inferRunnableLanguage(file);
    if (!runLang || fileRunningId) return;
    setFileRunningId(file.id);
    try {
      const r = await fetch('/api/code/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ language: runLang, code: file.content }),
      });
      const data = (await r.json().catch(() => ({}))) as Partial<FileRunResult> & { error?: string };
      if (!r.ok) {
        setFileRunOutputs((prev) => ({
          ...prev,
          [file.id]: {
            ok: false,
            status: `HTTP ${r.status}`,
            stdout: '',
            stderr: data.error || L(getLang(), 'Execution failed', 'Chạy mã thất bại'),
          },
        }));
        return;
      }
      setFileRunOutputs((prev) => ({
        ...prev,
        [file.id]: {
          ok: Boolean(data.ok),
          status: data.status || (data.ok ? 'OK' : 'Error'),
          stdout: data.stdout || '',
          stderr: data.stderr || '',
          compileOutput: data.compileOutput,
          timeMs: typeof data.timeMs === 'number' ? data.timeMs : undefined,
          engine: data.engine,
        },
      }));
    } catch {
      setFileRunOutputs((prev) => ({
        ...prev,
        [file.id]: {
          ok: false,
          status: 'Error',
          stdout: '',
          stderr: L(getLang(), 'Network error running sandbox', 'Lỗi mạng khi chạy sandbox'),
        },
      }));
    } finally {
      setFileRunningId(null);
    }
  }

  function downloadTaskFile(file: AiTaskFile) {
    const blob = new Blob([file.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.path.split('/').pop() || 'file.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  }

  // Apply a slash command cleanly (from popover click, keyboard Enter, or leading `/cmd ` on submit)
  function applySlashCommand(cmd: string): { mode?: AiMode; scope?: AiScope; web?: boolean; directive?: SlashDirective; task?: boolean } {
    switch (cmd) {
      case 'explain':
        setMode('explain');
        setDirective('');
        return { mode: 'explain', directive: '' };
      case 'compare':
        setMode('compare');
        setDirective('');
        return { mode: 'compare', directive: '' };
      case 'quiz':
        setMode('quiz');
        setDirective('');
        return { mode: 'quiz', directive: '' };
      case 'notes':
        setScope('personal');
        return { scope: 'personal' };
      case 'lib':
        setScope('library');
        return { scope: 'library' };
      case 'doc':
        setScope('doc');
        return { scope: 'doc' };
      case 'web':
        setWebSearch(true);
        return { web: true };
      case 'diagram':
        setMode('chat');
        setDirective('diagram');
        return { mode: 'chat', directive: 'diagram' };
      case 'canvas':
        setMode('chat');
        setDirective('canvas');
        return { mode: 'chat', directive: 'canvas' };
      case 'translate':
        setMode('chat');
        setDirective('translate');
        return { mode: 'chat', directive: 'translate' };
      case 'task':
        if (turns.length > 0 || threadId) return {};
        setTaskMode(true);
        return { task: true };
      default:
        return {};
    }
  }

  const sendPrompt = async (
    rawText: string,
    opts?: {
      mode?: AiMode;
      explicitCtx?: Partial<PageStudyContext>;
      baseHistory?: ChatTurn[];
      directive?: SlashDirective;
      forceTask?: boolean;
    },
  ) => {
    let text = rawText.trim();
    if (!text || streaming) return;

    let activeMode = opts?.mode ?? mode;
    let activeScope = scope;
    let activeWeb = webSearch;
    let activeDirective: SlashDirective = opts?.directive ?? directive;
    let activeTaskMode = opts?.forceTask ?? taskMode;

    // Support power-user inline leading slash command (e.g. "/explain Raft consensus")
    const inlineSlash = text.match(/^\/([a-z]+)(?:\s+([\s\S]+))?$/i);
    if (inlineSlash) {
      const cmdName = inlineSlash[1]!.toLowerCase();
      const known = SLASH_COMMANDS.some((c) => c.cmd === cmdName);
      if (known) {
        const applied = applySlashCommand(cmdName);
        if (applied.mode) activeMode = applied.mode;
        if (applied.scope) activeScope = applied.scope;
        if (applied.web) activeWeb = true;
        if (applied.directive !== undefined) activeDirective = applied.directive;
        if (applied.task) activeTaskMode = true;
        const rest = (inlineSlash[2] ?? '').trim();
        if (!rest) {
          setInput('');
          setSlashOpen(false);
          return;
        }
        text = rest;
      }
    }

    const baseCtx = readPageStudyContext(variant, pdfLive);
    const previewBlock = previewAiContext
      ? `Article: ${previewAiContext.title}\nSource: ${previewAiContext.url}\n\n${previewAiContext.text}`
      : '';
    const ctx: PageStudyContext = {
      ...baseCtx,
      ...opts?.explicitCtx,
      ...(previewAiContext && !opts?.explicitCtx?.title ? { title: previewAiContext.title } : {}),
      ...(previewBlock
        ? {
            sectionText: [previewBlock, opts?.explicitCtx?.sectionText ?? baseCtx.sectionText]
              .filter(Boolean)
              .join('\n\n---\n\n')
              .slice(0, 12000),
          }
        : {}),
      ...(pendingQuote && !opts?.explicitCtx?.quote ? { quote: pendingQuote } : {}),
    };

    setPendingQuote('');
    setInput('');
    setAtOpen(false);
    setSlashOpen(false);

    // One-shot directives clear after submission and map directly to API `mode` (zero prompt-wrapper leakage into thread titles/bubbles)
    const effectiveMode: AiMode = activeDirective || activeMode;
    if (activeDirective) setDirective('');

    const userDisplayContent = ctx.quote ? `> ${ctx.quote.slice(0, 320)}${ctx.quote.length > 320 ? '…' : ''}\n\n${text}` : text;
    const userTurn: ChatTurn = { id: `u-${Date.now()}`, role: 'user', content: userDisplayContent, mode: effectiveMode };
    const assistantId = `a-${Date.now() + 1}`;
    const prior = opts?.baseHistory ?? turns;
    const nextHistory = [...prior, userTurn];

    // Keep wire messages 100% pure user text; pass Turn-1 local attached files via context.notes until persisted to ai_task_files
    const pendingLocalFiles = taskFilesRef.current.filter((f) => f.pending);
    const pendingFilesBlock =
      pendingLocalFiles.length > 0 && !threadId
        ? pendingLocalFiles
            .map((f) => `Attached file: ${f.path} (${f.language})\n${f.content.slice(0, 5000)}`)
            .join('\n\n')
        : '';
    const mergedNotes = [ctx.notes, pendingFilesBlock].filter(Boolean).join('\n\n') || undefined;

    const wireMessages = nextHistory.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    stickBottomRef.current = true;
    setTurns([
      ...nextHistory,
      { id: assistantId, role: 'assistant', content: '', mode: effectiveMode, toolTrace: [], citations: [], taskPlan: [], sandboxRuns: [] },
    ]);
    setStreaming(true);

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    let acc = '';
    let activeModel = '';
    let activeTid = threadId;
    let dirtyDelta = false;
    let rafId: number | null = null;
    let syncedPending = false;

    const flushDelta = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (!dirtyDelta) return;
      dirtyDelta = false;
      const snapText = acc;
      const snapModel = activeModel;
      setTurns((prev) => prev.map((it) => (it.id === assistantId ? { ...it, content: snapText, model: snapModel || it.model } : it)));
    };

    const scheduleDeltaFlush = () => {
      dirtyDelta = true;
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (!dirtyDelta) return;
        dirtyDelta = false;
        const snapText = acc;
        const snapModel = activeModel;
        setTurns((prev) => prev.map((it) => (it.id === assistantId ? { ...it, content: snapText, model: snapModel || it.model } : it)));
      });
    };

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        signal: ctrl.signal,
        body: JSON.stringify({
          threadId,
          messages: wireMessages,
          model: modelPref,
          effort,
          taskMode: activeTaskMode,
          lang: getLang(),
          mode: effectiveMode,
          scope: activeScope,
          pinnedSources: pinnedSources.map((s) => s.id),
          webSearch: activeWeb,
          context: {
            pageType: ctx.pageType,
            docKey: ctx.docKey || undefined,
            sourceId: ctx.sourceId || undefined,
            title: ctx.title || undefined,
            heading: ctx.heading || undefined,
            page: ctx.page,
            pageTotal: ctx.pageTotal,
            quote: ctx.quote || undefined,
            sectionText: ctx.sectionText || undefined,
            diagramSummary: ctx.diagramSummary || undefined,
            notes: mergedNotes,
          },
        }),
      });

      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          try {
            const ev = JSON.parse(payload) as {
              type?: string;
              threadId?: string;
              title?: string;
              model?: string;
              id?: string;
              name?: string;
              label?: string;
              count?: number;
              summary?: string;
              text?: string;
              items?: AiCitation[];
              steps?: unknown;
              file?: Record<string, unknown>;
              language?: string;
              stdout?: string;
              stderr?: string;
              status?: string;
              timeMs?: number;
              error?: string;
            };

            if (ev.type === 'thread' && ev.threadId) {
              activeTid = ev.threadId;
              loadedThreadRef.current = ev.threadId;
              setThreadId(ev.threadId);
              persistThreadId(ev.threadId, isPage);
              if (ev.title) setThreadTitle(ev.title);
              if (isPage) {
                const u = new URL(location.href);
                u.searchParams.set('thread', ev.threadId);
                history.replaceState(null, '', u);
              }
              if (!syncedPending) {
                syncedPending = true;
                void syncPendingFilesForThread(ev.threadId);
              }
            } else if (ev.type === 'meta') {
              if (ev.model) {
                activeModel = ev.model;
                setTurns((prev) => prev.map((it) => (it.id === assistantId ? { ...it, model: activeModel } : it)));
              }
              if (ev.threadId && ev.threadId !== activeTid) {
                activeTid = ev.threadId;
                loadedThreadRef.current = ev.threadId;
                setThreadId(ev.threadId);
                persistThreadId(ev.threadId, isPage);
                if (!syncedPending) {
                  syncedPending = true;
                  void syncPendingFilesForThread(ev.threadId);
                }
              }
            } else if (ev.type === 'tool_start' && ev.id) {
              const step: ToolTraceItem = {
                id: ev.id,
                name: ev.name || 'tool',
                label: ev.label || ev.name || L(getLang(), 'Searching…', 'Đang tra cứu…'),
                status: 'running',
              };
              setTurns((prev) =>
                prev.map((it) => (it.id === assistantId ? { ...it, toolTrace: [...(it.toolTrace ?? []), step] } : it)),
              );
            } else if (ev.type === 'tool_result' && ev.id) {
              setTurns((prev) =>
                prev.map((it) =>
                  it.id === assistantId
                    ? {
                        ...it,
                        toolTrace: (it.toolTrace ?? []).map((st) =>
                          st.id === ev.id
                            ? { ...st, status: 'done', count: ev.count, summary: ev.summary || st.summary }
                            : st,
                        ),
                      }
                    : it,
                ),
              );
            } else if (ev.type === 'task_plan') {
              const steps = parseTaskPlanSafe(ev.steps);
              if (steps.length > 0) {
                setTurns((prev) => prev.map((it) => (it.id === assistantId ? { ...it, taskPlan: steps } : it)));
              }
            } else if (ev.type === 'task_file' && ev.file && typeof ev.file === 'object') {
              const f = ev.file;
              const incoming: AiTaskFile = {
                id: String(f.id ?? `agent-${Date.now()}`),
                path: String(f.path ?? 'output.txt'),
                language: String(f.language ?? inferLanguageFromPath(String(f.path ?? ''))),
                content: String(f.content ?? ''),
                source: f.source === 'user' ? 'user' : 'agent',
                pending: false,
              };
              setTaskFiles((prev) => {
                const idx = prev.findIndex((x) => x.id === incoming.id || x.path === incoming.path);
                if (idx >= 0) {
                  const next = [...prev];
                  next[idx] = incoming;
                  return next;
                }
                return [...prev, incoming];
              });
            } else if (ev.type === 'sandbox_run') {
              const runEntry: SandboxRunItem = {
                id: `run-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                language: String(ev.language ?? 'python'),
                stdout: String(ev.stdout ?? ''),
                stderr: String(ev.stderr ?? ''),
                status: String(ev.status ?? 'OK'),
                timeMs: typeof ev.timeMs === 'number' ? ev.timeMs : undefined,
              };
              setTurns((prev) =>
                prev.map((it) => (it.id === assistantId ? { ...it, sandboxRuns: [...(it.sandboxRuns ?? []), runEntry] } : it)),
              );
            } else if (ev.type === 'delta' && ev.text) {
              acc += ev.text;
              scheduleDeltaFlush();
            } else if (ev.type === 'citations' && Array.isArray(ev.items)) {
              const cites = parseCitationsSafe(ev.items);
              setTurns((prev) => prev.map((it) => (it.id === assistantId ? { ...it, citations: cites } : it)));
            } else if (ev.type === 'done') {
              flushDelta();
              if (ev.threadId) {
                activeTid = ev.threadId;
                loadedThreadRef.current = ev.threadId;
                setThreadId(ev.threadId);
                persistThreadId(ev.threadId);
              }
            } else if (ev.type === 'error' && ev.error) {
              acc += (acc ? '\n\n' : '') + `[${L(getLang(), 'Error', 'Lỗi')}: ${ev.error}]`;
              dirtyDelta = true;
              flushDelta();
            }
          } catch {}
        }
      }

      flushDelta();
      if (activeTid) void loadThreads();
    } catch (e) {
      flushDelta();
      if ((e as Error)?.name !== 'AbortError') {
        const msg = (e as Error)?.message || L(getLang(), 'Request failed', 'Yêu cầu thất bại');
        setTurns((prev) =>
          prev.map((it) => (it.id === assistantId ? { ...it, content: acc || `[${L(getLang(), 'Error', 'Lỗi')}: ${msg}]` } : it)),
        );
      }
    } finally {
      if (rafId !== null) cancelAnimationFrame(rafId);
      setStreaming(false);
      abortRef.current = null;
    }
  };

  sendRef.current = sendPrompt;

  // Global event listeners (`ai:toggle`, `ai:ask`, `preview:open`, `overlays:close`, `Escape`)
  useEffect(() => {
    const onToggle = () => {
      if (isPage) {
        inputRef.current?.focus();
        return;
      }
      if (!open) {
        setDrawerTab('chat');
        setOpen(true);
      } else if (drawerTab === 'preview') {
        setDrawerTab('chat');
      } else {
        setOpen(false);
      }
    };
    const onPreviewOpen = (e: Event) => {
      const detail = (e as CustomEvent<PreviewOpenDetail>).detail;
      if (detail && typeof detail.url === 'string') {
        void openPreviewUrl(detail);
      }
    };
    const onCloseOther = (e: Event) => {
      if (isPage) return;
      const other = (e as CustomEvent<string>).detail;
      if (other !== 'ai') {
        if (window.innerWidth < DESKTOP_BP || other === 'notes') setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (slashOpen) {
        setSlashOpen(false);
        return;
      }
      if (atOpen) {
        setAtOpen(false);
        return;
      }
      if (activeFileId) {
        setActiveFileId(null);
        return;
      }
      if (threadsOpen) {
        setThreadsOpen(false);
        return;
      }
      if (isPage && previewReq) {
        previewAbortRef.current?.abort();
        setPreviewReq(null);
        setPreviewData(null);
        return;
      }
      if (!isPage && open && drawerTab === 'preview') {
        previewAbortRef.current?.abort();
        setOpen(false);
        return;
      }
      if (!isPage && open && window.innerWidth < DESKTOP_BP) setOpen(false);
    };
    const onAsk = (e: Event) => {
      const detail = (e as CustomEvent<AskEventDetail>).detail || {};
      setDrawerTab('chat');
      if (!isPage) setOpen(true);
      if (detail.mode === 'design-review') {
        setMode('design-review');
        const prompt =
          getLang() === 'vi'
            ? `Nhận xét thiết kế hệ thống "${detail.problemTitle || ''}" (sơ đồ Excalidraw + ghi chú), chỉ ra điểm nghẽn, SPOF và đặt 2 câu hỏi đào sâu.`
            : `Review my system design for "${detail.problemTitle || ''}" (diagram + notes), highlight bottlenecks/SPOFs, and ask 2 follow-up probe questions.`;
        void sendRef.current(prompt, {
          mode: 'design-review',
          explicitCtx: {
            pageType: 'problem',
            title: detail.problemTitle,
            sectionText: detail.promptText,
            diagramSummary: detail.diagramSummary,
            notes: detail.notes,
          },
        });
        return;
      }
      if (detail.quote) {
        setPendingQuote(detail.quote);
        const prompt =
          getLang() === 'vi'
            ? 'Giải thích rõ đoạn này (trực giác + chi tiết kỹ thuật):'
            : 'Explain this passage clearly (intuition + technical mechanics):';
        void sendRef.current(prompt, {
          mode: detail.mode || 'explain',
          explicitCtx: {
            quote: detail.quote,
            ...(detail.docKey ? { docKey: detail.docKey } : {}),
            ...(detail.docTitle ? { title: detail.docTitle } : {}),
            ...(detail.page ? { page: detail.page, pageType: 'pdf' as const } : {}),
          },
        });
      }
    };

    window.addEventListener('ai:toggle', onToggle);
    window.addEventListener('preview:open', onPreviewOpen);
    window.addEventListener('overlays:close', onCloseOther);
    window.addEventListener('keydown', onKey);
    window.addEventListener('ai:ask', onAsk);
    return () => {
      window.removeEventListener('ai:toggle', onToggle);
      window.removeEventListener('preview:open', onPreviewOpen);
      window.removeEventListener('overlays:close', onCloseOther);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('ai:ask', onAsk);
    };
  }, [isPage, open, drawerTab, previewReq, slashOpen, atOpen, activeFileId, threadsOpen, openPreviewUrl]);

  const pageCtx =
    open || isPage
      ? readPageStudyContext(variant, pdfLive)
      : { pageType: 'general' as const, docKey: '', sourceId: '', title: '', sectionText: '' };
  const hasDocContext = pageCtx.pageType === 'reader' || pageCtx.pageType === 'pdf' || pageCtx.pageType === 'problem';

  // Filterable @source autocomplete over all 244 sources
  const atMatches = useMemo(() => {
    const all = status?.sources ?? [];
    if (!all.length) return [];
    const pinnedSet = new Set(pinnedSources.map((s) => s.id));
    const q = atQuery.trim().toLowerCase();
    const list = all.filter((s) => {
      if (pinnedSet.has(s.id)) return false;
      if (!q) return true;
      return `${s.id} ${s.title} ${s.domain}`.toLowerCase().includes(q);
    });
    return list.slice(0, 8);
  }, [status?.sources, pinnedSources, atQuery]);

  const isNewSession = turns.length === 0 && !threadId;

  // Filterable /slash commands
  const slashMatches = useMemo(() => {
    const q = slashQuery.trim().toLowerCase();
    return SLASH_COMMANDS.filter((c) => {
      if (c.cmd === 'doc' && !hasDocContext) return false;
      if (c.cmd === 'task' && !isNewSession) return false;
      if (!q) return true;
      return c.cmd.includes(q) || c.en.toLowerCase().includes(q) || c.vi.toLowerCase().includes(q);
    });
  }, [slashQuery, hasDocContext, isNewSession]);

  function pinSource(src: SourceSummary) {
    if (pinnedSources.length >= 4) {
      toast(L(lang, 'Max 4 pinned sources', 'Tối đa 4 nguồn cùng lúc'));
      return;
    }
    setPinnedSources((prev) => (prev.some((x) => x.id === src.id) ? prev : [...prev, src]));
    setInput((prev) => prev.replace(/(?:^|\s)@[\w.-]*$/, (m) => (m.startsWith(' ') ? ' ' : '')));
    setAtOpen(false);
    setAtQuery('');
    setAtIndex(0);
    inputRef.current?.focus();
  }

  function pickSlashCommand(cmd: SlashCommandDef) {
    applySlashCommand(cmd.cmd);
    setInput((prev) => prev.replace(/(?:^|\s)\/[a-z-]*$/i, (m) => (m.startsWith(' ') ? ' ' : '')));
    setSlashOpen(false);
    setSlashQuery('');
    setSlashIndex(0);
    inputRef.current?.focus();
  }

  function handleInputChange(val: string) {
    setInput(val);
    const slashMatch = val.match(/(?:^|\s)\/([a-z-]{0,16})$/i);
    if (slashMatch) {
      setSlashQuery(slashMatch[1] ?? '');
      setSlashIndex(0);
      setSlashOpen(true);
      setAtOpen(false);
      return;
    }
    if (slashOpen) setSlashOpen(false);

    const atMatch = val.match(/(?:^|\s)@([\w.-]{0,40})$/);
    if (atMatch) {
      setAtQuery(atMatch[1] ?? '');
      setAtIndex(0);
      setAtOpen(true);
    } else if (atOpen && !val.includes('@')) {
      setAtOpen(false);
    }
  }

  // Delegated click handler inside rendered AI prose (code Copy buttons + same-doc citation smooth jump)
  function handleProseClick(e: MouseEvent) {
    const target = e.target as HTMLElement;

    const copyBtn = target.closest<HTMLButtonElement>('[data-ai-copy]');
    if (copyBtn) {
      const code = copyBtn.closest('.ai-code')?.querySelector('pre code')?.textContent ?? '';
      void navigator.clipboard.writeText(code).then(
        () => {
          copyBtn.textContent = L(lang, 'Copied', 'Đã chép');
          copyBtn.dataset.copied = '1';
          setTimeout(() => {
            copyBtn.textContent = L(lang, 'Copy', 'Chép');
            delete copyBtn.dataset.copied;
          }, 1400);
        },
        () => toast(L(lang, 'Copy failed', 'Không sao chép được'), 'error'),
      );
      return;
    }

    const link = target.closest<HTMLAnchorElement>('a[data-ai-link], a[data-ai-cite]');
    if (!link) return;
    const hrefAttr = link.getAttribute('href') || '';
    const safe = safeHref(hrefAttr);
    if (!safe || safe.external) return;

    try {
      const dest = new URL(safe.href, location.href);
      if (dest.origin === location.origin && dest.pathname === location.pathname) {
        const destPage = Number(dest.searchParams.get('page'));
        if (Number.isInteger(destPage) && destPage >= 1 && document.getElementById('appReader')?.hasAttribute('data-pdf')) {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent('pdf:jump', { detail: { page: destPage } }));
          return;
        }
        if (dest.hash && dest.hash.length > 1) {
          const anchorId = decodeURIComponent(dest.hash.slice(1));
          const el = document.getElementById(anchorId);
          if (el) {
            e.preventDefault();
            el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            history.replaceState(null, '', `#${encodeURIComponent(anchorId)}`);
            return;
          }
        }
      }
      if (threadId) persistThreadId(threadId);
    } catch {}
  }

  async function appendTurnToNote(turn: ChatTurn, idx: number) {
    if (!pageCtx.docKey) {
      toast(L(lang, 'Open a chapter or PDF to append notes', 'Mở một chương/PDF để lưu vào ghi chú'));
      return;
    }
    const prevUser = turns.slice(0, idx).reverse().find((m) => m.role === 'user');
    const q = (prevUser?.content.replace(/^>.*\n+/, '').trim() || '').slice(0, 180);
    // Plain-text note format (zero Markdown headings)
    const block = q ? `${q}\n\n${turn.content}` : turn.content;

    try {
      const r = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          docKey: pageCtx.docKey,
          page: pageCtx.pageType === 'pdf' ? (pageCtx.page ?? 1) : null,
          body: block,
          append: true,
        }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      window.dispatchEvent(new CustomEvent('learn:notes-changed'));
      toast(L(lang, 'Appended to notes', 'Đã thêm vào ghi chú'));
    } catch {
      toast(L(lang, 'Could not append note', 'Không lưu được ghi chú'), 'error');
    }
  }

  function regenerateTurn(idx: number) {
    if (streaming) return;
    const prevUserIdx = turns.slice(0, idx).map((m) => m.role).lastIndexOf('user');
    if (prevUserIdx === -1) return;
    const userTurn = turns[prevUserIdx]!;
    const trimmedHistory = turns.slice(0, prevUserIdx);
    const cleanText = userTurn.content.replace(/^>[^\n]*\n\n/, '');
    void sendPrompt(cleanText, { mode: userTurn.mode ?? mode, baseHistory: trimmedHistory });
  }

  const filteredThreads = useMemo(() => {
    const q = threadFilter.trim().toLowerCase();
    return q ? threads.filter((th) => th.title.toLowerCase().includes(q)) : threads;
  }, [threads, threadFilter]);

  const todayThreads = filteredThreads.filter((th) => isSameLocalDay(th.updatedAt));
  const earlierThreads = filteredThreads.filter((th) => !isSameLocalDay(th.updatedAt));

  const activeFile = useMemo(() => taskFiles.find((f) => f.id === activeFileId) ?? null, [taskFiles, activeFileId]);
  const activeFileRunLang = activeFile ? inferRunnableLanguage(activeFile) : null;
  const activeFileRunRes = activeFile ? fileRunOutputs[activeFile.id] ?? null : null;

  // Build active composer chips (shown only when non-default slash/source/file overrides exist)
  const activeBadges: { key: string; label: string; onClear: () => void }[] = [];
  if (mode !== 'chat') {
    activeBadges.push({ key: `mode-${mode}`, label: `/${mode}`, onClear: () => setMode('chat') });
  }
  if (directive) {
    activeBadges.push({ key: `dir-${directive}`, label: `/${directive}`, onClear: () => setDirective('') });
  }
  if (scope !== 'auto') {
    const lbl = scope === 'personal' ? '/notes' : scope === 'library' ? '/lib' : '/doc';
    activeBadges.push({ key: `scope-${scope}`, label: lbl, onClear: () => setScope('auto') });
  }
  if (webSearch) {
    activeBadges.push({ key: 'web', label: '/web', onClear: () => setWebSearch(false) });
  }
  const hasComposerChips =
    activeBadges.length > 0 || pinnedSources.length > 0 || Boolean(pendingQuote) || Boolean(previewAiContext);

  const renderThreadList = () => (
    <div class="ai-threads-inner">
      <div class="ai-threads-top">
        <button type="button" class="btn btn-primary btn-sm ai-new-btn" onClick={startNewThread}>
          <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('plus') }} />
          <span>{t('ai.newThread', 'New thread')}</span>
        </button>
        {isPage && (
          <button
            type="button"
            class="icon-btn ai-rail-close"
            onClick={() => setThreadsOpen(false)}
            aria-label={L(lang, 'Close threads', 'Đóng danh sách hội thoại')}
          >
            <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('x') }} />
          </button>
        )}
      </div>
      <input
        class="field ai-threads-search"
        type="search"
        value={threadFilter}
        onInput={(e) => setThreadFilter((e.target as HTMLInputElement).value)}
        placeholder={t('ai.searchThreads', 'Filter threads…')}
        aria-label={t('ai.searchThreads', 'Filter threads…')}
      />
      <div class="ai-threads-scroll">
        {threadsLoading && threads.length === 0 ? (
          <p class="muted ai-threads-empty mono">…</p>
        ) : filteredThreads.length === 0 ? (
          <p class="muted ai-threads-empty">{t('ai.noThreads', 'No saved threads yet.')}</p>
        ) : (
          <>
            {[
              { label: t('ai.today', 'Today'), items: todayThreads },
              { label: t('ai.earlier', 'Earlier'), items: earlierThreads },
            ]
              .filter((g) => g.items.length > 0)
              .map((g) => (
                <div key={g.label} class="ai-thread-group">
                  <p class="label ai-thread-group-lbl">{g.label}</p>
                  <ul class="ai-thread-list" role="list">
                    {g.items.map((th) => (
                      <li key={th.id} class={`ai-thread-item${th.id === threadId ? ' is-active' : ''}`}>
                        {renamingId === th.id ? (
                          <form
                            class="ai-thread-rename"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void renameThread(th.id, renameDraft);
                            }}
                          >
                            <input
                              class="field"
                              type="text"
                              value={renameDraft}
                              autoFocus
                              onInput={(e) => setRenameDraft((e.target as HTMLInputElement).value)}
                              onBlur={() => void renameThread(th.id, renameDraft)}
                            />
                          </form>
                        ) : (
                          <>
                            <button
                              type="button"
                              class="ai-thread-btn"
                              onClick={() => {
                                void loadThreadMessages(th.id);
                                setThreadsOpen(false);
                              }}
                            >
                              <span class="ai-thread-title">{th.title}</span>
                              <span class="count mono">{relShort(th.updatedAt, lang)}</span>
                            </button>
                            <div class="ai-thread-acts">
                              <button
                                type="button"
                                class="icon-btn"
                                title={L(lang, 'Rename', 'Đổi tên')}
                                aria-label={L(lang, 'Rename thread', 'Đổi tên hội thoại')}
                                onClick={() => {
                                  setRenamingId(th.id);
                                  setRenameDraft(th.title);
                                }}
                              >
                                <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('pencil') }} />
                              </button>
                              <button
                                type="button"
                                class="icon-btn"
                                title={L(lang, 'Delete', 'Xóa')}
                                aria-label={L(lang, 'Delete thread', 'Xóa hội thoại')}
                                onClick={() => void deleteThread(th.id)}
                              >
                                <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('trash') }} />
                              </button>
                            </div>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
          </>
        )}
      </div>
    </div>
  );

  const expandHref = threadId ? `/ask?thread=${encodeURIComponent(threadId)}` : '/ask';

  const workspaceContent = (
    <div class="ai-main-col">
      <div class="ai-head">
        <div class="ai-head-title">
          {isPage && (
            <button
              type="button"
              class="icon-btn ai-rail-toggle"
              onClick={() => setThreadsOpen((v) => !v)}
              aria-label={t('ai.threads', 'Threads')}
              title={t('ai.threads', 'Threads')}
            >
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('sidebar') }} />
            </button>
          )}
          <svg class="icon ai-brand-ico" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: CHAT_ICON_PATH }} />
          <strong class="ai-head-name">{threadTitle || (taskMode ? L(lang, 'Task', 'Tác vụ') : t('ai.title', 'Ask'))}</strong>
          {!isNewSession && taskMode && <span class="count mono">{L(lang, 'Task', 'Tác vụ')}</span>}
        </div>

        <div class="ai-head-acts">
          {!isPage && previewReq && (
            <button
              type="button"
              class="icon-btn"
              onClick={() => setDrawerTab('preview')}
              title={L(lang, 'Back to article preview', 'Quay lại bản xem trước bài viết')}
              aria-label={L(lang, 'Back to article preview', 'Quay lại bản xem trước bài viết')}
            >
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('article') }} />
            </button>
          )}
          {!isPage && (
            <button
              type="button"
              class="icon-btn"
              onClick={() => {
                setThreadsOpen((v) => !v);
                if (!threadsOpen) void loadThreads();
              }}
              aria-expanded={threadsOpen ? 'true' : 'false'}
              title={t('ai.threads', 'Threads')}
              aria-label={t('ai.threads', 'Threads')}
            >
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('clock') }} />
            </button>
          )}
          <button type="button" class="icon-btn" onClick={startNewThread} title={t('ai.newThread', 'New thread')} aria-label={t('ai.newThread', 'New thread')}>
            <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('plus') }} />
          </button>
          {!isPage && (
            <a class="icon-btn" href={expandHref} title={t('ai.expand', 'Open in /ask')} aria-label={t('ai.expand', 'Open in /ask')}>
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('corners-out') }} />
            </a>
          )}
          {!isPage && (
            <button
              type="button"
              class="icon-btn"
              onClick={() => setOpen(false)}
              aria-label={L(lang, 'Close', 'Đóng')}
              title={L(lang, 'Close (a)', 'Đóng (a)')}
            >
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('x') }} />
            </button>
          )}
        </div>
      </div>

      {!isPage && threadsOpen && <div class="ai-drawer-threads">{renderThreadList()}</div>}

      {hasDocContext && pageCtx.title && (
        <div class="ai-ctx-bar mono">
          <span class="ai-ctx-dot" aria-hidden="true" />
          <span class="truncate">{pageCtx.title}</span>
          {pageCtx.pageType === 'pdf' && pageCtx.page && (
            <span class="ai-ctx-loc">
              {L(lang, 'p.', 'tr.')} {pageCtx.page}
              {pageCtx.pageTotal ? `/${pageCtx.pageTotal}` : ''}
            </span>
          )}
          {pageCtx.pageType === 'reader' && pageCtx.heading && <span class="ai-ctx-loc">§ {pageCtx.heading}</span>}
        </div>
      )}

      {/* Workspace Files Strip & Collapsible File Viewer (Task & uploaded files) */}
      {taskFiles.length > 0 && (
        <div class="ai-files-dock">
          <div class="ai-files-bar">
            <span class="ai-files-lbl mono">{L(lang, 'Files', 'Tệp')} · {taskFiles.length}</span>
            <div class="ai-files-list">
              {taskFiles.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  class={`ai-file-chip mono${activeFileId === f.id ? ' is-active' : ''}`}
                  onClick={() => setActiveFileId((cur) => (cur === f.id ? null : f.id))}
                  title={`${f.path} (${f.source})`}
                >
                  <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('file-text') }} />
                  <span class="truncate">{f.path}</span>
                  <span class={`ai-file-src${f.source === 'agent' ? ' is-agent' : ''}`}>
                    {f.source === 'agent' ? 'AI' : L(lang, 'you', 'tải')}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {activeFile && (
            <div class="ai-file-viewer">
              <div class="ai-fv-head">
                <div class="ai-fv-meta mono">
                  <strong class="truncate">{activeFile.path}</strong>
                  <span class="count">{activeFile.language}</span>
                </div>
                <div class="ai-fv-acts">
                  {activeFileRunLang && (
                    <button
                      type="button"
                      class="ai-w-btn ai-w-btn-run mono"
                      disabled={fileRunningId === activeFile.id}
                      onClick={() => void runTaskFile(activeFile)}
                    >
                      <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: PLAY_ICON_PATH }} />
                      <span>{fileRunningId === activeFile.id ? '…' : L(lang, 'Run', 'Chạy')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    class="ai-w-btn mono"
                    onClick={() => {
                      void navigator.clipboard.writeText(activeFile.content).then(
                        () => toast(t('ai.copied', 'Copied')),
                        () => toast(L(lang, 'Copy failed', 'Không sao chép được'), 'error'),
                      );
                    }}
                  >
                    {L(lang, 'Copy', 'Chép')}
                  </button>
                  <button type="button" class="ai-w-btn mono" onClick={() => downloadTaskFile(activeFile)}>
                    {L(lang, 'Save', 'Tải')}
                  </button>
                  <button
                    type="button"
                    class="ai-w-btn mono"
                    onClick={() => void deleteTaskFile(activeFile)}
                    title={L(lang, 'Remove file', 'Xóa tệp')}
                  >
                    {L(lang, 'Del', 'Xóa')}
                  </button>
                  <button
                    type="button"
                    class="icon-btn ai-fv-close"
                    onClick={() => setActiveFileId(null)}
                    aria-label={L(lang, 'Close viewer', 'Đóng xem tệp')}
                  >
                    <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('x') }} />
                  </button>
                </div>
              </div>
              <pre class="ai-fv-code">
                <code>{activeFile.content}</code>
              </pre>
              {activeFileRunRes && (
                <div class={`ai-fv-out${activeFileRunRes.ok ? ' is-ok' : ' is-err'}`}>
                  <div class="ai-fv-out-head mono">
                    <span>{activeFileRunRes.status}</span>
                    {activeFileRunRes.timeMs !== undefined && <span class="count">{activeFileRunRes.timeMs}ms</span>}
                  </div>
                  {activeFileRunRes.compileOutput && <pre class="ai-sb-err">{activeFileRunRes.compileOutput}</pre>}
                  {activeFileRunRes.stdout && <pre class="ai-sb-stdout">{activeFileRunRes.stdout}</pre>}
                  {activeFileRunRes.stderr && <pre class="ai-sb-err">{activeFileRunRes.stderr}</pre>}
                  {!activeFileRunRes.stdout && !activeFileRunRes.stderr && !activeFileRunRes.compileOutput && (
                    <pre class="ai-sb-empty">{L(lang, '(no output)', '(không có đầu ra)')}</pre>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div
        class="ai-body"
        ref={bodyRef}
        onScroll={() => {
          const el = bodyRef.current;
          if (!el) return;
          const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          stickBottomRef.current = nearBottom;
          setShowJump(!nearBottom && turns.length > 0);
        }}
        onClick={(e) => handleProseClick(e as unknown as MouseEvent)}
      >
        <div class="ai-body-inner">
          {turns.length === 0 ? (
            <div class="ai-empty">
              {isPage ? (
                <div class="ai-welcome">
                  <p class="kicker">lib · {taskMode ? L(lang, 'Task Agent Workspace', 'Không gian Tác vụ AI') : t('ai.workspace', 'Research & Q&A')}</p>
                  <h1 class="ai-welcome-title">
                    {taskMode
                      ? L(lang, 'Plan, code, run, and build artifacts', 'Lập kế hoạch, viết mã, chạy thử và tạo tệp')
                      : L(lang, 'Research across all 244 sources', 'Tra cứu & hỏi đáp trên toàn bộ 244 nguồn')}
                  </h1>
                  <p class="muted ai-welcome-sub">
                    {taskMode
                      ? L(
                          lang,
                          'Attach files with [+], inspect live step plans, run Python/C++/Java in the sandbox, or render interactive visualizations.',
                          'Đính kèm tệp bằng [+], theo dõi kế hoạch từng bước, chạy Python/C++/Java trong sandbox hoặc dựng khung mô phỏng tương tác.',
                        )
                      : L(
                          lang,
                          'Type / for commands or @ to pin a book — ask in Vietnamese or English with verified page & section citations.',
                          'Gõ / để chọn lệnh hoặc @ để ghim sách — hỏi tiếng Việt hoặc tiếng Anh với trích dẫn số trang và mục chính xác.',
                        )}
                  </p>
                </div>
              ) : (
                <p class="ai-empty-hint muted">
                  {taskMode
                    ? L(lang, 'Describe a task, attach files, or type / for commands.', 'Mô tả tác vụ, đính kèm tệp, hoặc gõ / để chọn lệnh.')
                    : L(lang, 'Type / for commands or @ to pin a library book.', 'Gõ / để chọn lệnh hoặc @ để ghim sách thư viện.')}
                </p>
              )}
            </div>
          ) : (
            <div class="ai-turns">
              {turns.map((turn, idx) => {
                const isLast = idx === turns.length - 1;
                const isStreamingThis = streaming && isLast && turn.role === 'assistant';
                const trace = turn.toolTrace ?? [];
                const anyRunning = trace.some((st) => st.status === 'running');
                const totalHits = trace.reduce((sum, st) => sum + (st.count ?? 0), 0);
                const plan = turn.taskPlan ?? [];
                const planDone = plan.filter((s) => s.status === 'done').length;
                const runs = turn.sandboxRuns ?? [];

                return (
                  <div key={turn.id} class={`ai-msg ai-msg-${turn.role}`}>
                    {turn.role === 'user' ? (
                      <div class="ai-user-bubble">{turn.content}</div>
                    ) : (
                      <div class="ai-assistant-box">
                        {plan.length > 0 && (
                          <div class="ai-task-plan">
                            <div class="ai-tp-head mono">
                              <span>{L(lang, 'Task plan', 'Kế hoạch tác vụ')}</span>
                              <span class="count">
                                {planDone}/{plan.length}
                              </span>
                            </div>
                            <ol class="ai-tp-list">
                              {plan.map((st, sIdx) => (
                                <li key={sIdx} class={`ai-tp-step is-${st.status}`}>
                                  <span class="ai-tp-mark mono" aria-hidden="true">
                                    {st.status === 'done' ? '✓' : st.status === 'in_progress' ? '●' : '○'}
                                  </span>
                                  <span class="ai-tp-title">{st.title}</span>
                                </li>
                              ))}
                            </ol>
                          </div>
                        )}

                        {trace.length > 0 && (
                          <details class="ai-trace" open={anyRunning || (!turn.content && isStreamingThis)}>
                            <summary class="ai-trace-summary mono">
                              <span class={`ai-trace-dot${anyRunning ? ' is-running' : ''}`} aria-hidden="true" />
                              <span>
                                {anyRunning
                                  ? trace[trace.length - 1]!.label
                                  : lang === 'vi'
                                    ? `Đã tra cứu ${trace.length} bước${totalHits > 0 ? ` · ${totalHits} kết quả` : ''}`
                                    : `Checked ${trace.length} ${trace.length === 1 ? 'step' : 'steps'}${totalHits > 0 ? ` · ${totalHits} results` : ''}`}
                              </span>
                            </summary>
                            <ul class="ai-trace-list mono" role="list">
                              {trace.map((st) => (
                                <li key={st.id} class={`ai-trace-item${st.status === 'running' ? ' is-running' : ''}`}>
                                  <span class="ai-trace-mark" aria-hidden="true">
                                    {st.status === 'running' ? '…' : '✓'}
                                  </span>
                                  <span class="ai-trace-lbl">{st.label}</span>
                                  {st.summary && <span class="ai-trace-res">{st.summary}</span>}
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}

                        {runs.length > 0 && (
                          <div class="ai-sandbox-list">
                            {runs.map((run) => {
                              const isOk = /^(ok|ac|accepted|0|success|passed)$/i.test(run.status.trim());
                              return (
                                <details key={run.id} class={`ai-sandbox-run${isOk ? ' is-ok' : ' is-err'}`} open>
                                  <summary class="ai-sb-summary mono">
                                    <span class="ai-sb-lang">{run.language}</span>
                                    <span class="ai-sb-status">{run.status}</span>
                                    {run.timeMs !== undefined && <span class="count">{run.timeMs}ms</span>}
                                  </summary>
                                  <div class="ai-sb-body">
                                    {run.stdout && <pre class="ai-sb-stdout">{run.stdout}</pre>}
                                    {run.stderr && <pre class="ai-sb-err">{run.stderr}</pre>}
                                    {!run.stdout && !run.stderr && (
                                      <pre class="ai-sb-empty">{L(lang, '(no output)', '(không có đầu ra)')}</pre>
                                    )}
                                  </div>
                                </details>
                              );
                            })}
                          </div>
                        )}

                        <AssistantMessageBody
                          content={turn.content}
                          citations={turn.citations}
                          lang={lang}
                          isStreaming={isStreamingThis}
                          onAnswer={(ans) => void sendPrompt(ans)}
                        />

                        {turn.citations && turn.citations.length > 0 && (
                          <details class="ai-sources" aria-label={t('ai.sources', 'Sources')}>
                            <summary class="ai-sources-summary mono">
                              <svg
                                class="icon ai-sources-chev"
                                viewBox="0 0 256 256"
                                fill="currentColor"
                                aria-hidden="true"
                                dangerouslySetInnerHTML={{ __html: iconBody('caret-right') }}
                              />
                              <span>
                                {t('ai.sources', 'Sources')} · {turn.citations.length}
                              </span>
                            </summary>
                            <div class="ai-sources-chips">
                              {turn.citations.map((c) => {
                                const safe = safeHref(c.href);
                                if (!safe) return null;
                                const shortTitle = dedupeTitle(c.sourceTitle, c.title);
                                const loc = c.page ? `${L(lang, 'p.', 'tr.')} ${c.page}` : c.heading ? `§ ${c.heading}` : '';
                                return (
                                  <a
                                    key={`${c.index}-${c.href}`}
                                    class="ai-source-chip"
                                    href={safe.href}
                                    data-ai-cite={c.index}
                                    data-ai-link={safe.external ? undefined : '1'}
                                    target={safe.external ? '_blank' : undefined}
                                    rel={safe.external ? 'noopener noreferrer' : undefined}
                                    title={`${shortTitle}${loc ? ` · ${loc}` : ''}`}
                                  >
                                    <span class="ai-source-num mono">{c.index}</span>
                                    <span class="ai-source-txt">{shortTitle}</span>
                                    {loc && <span class="ai-source-loc mono">{loc}</span>}
                                  </a>
                                );
                              })}
                            </div>
                          </details>
                        )}

                        {turn.content && !isStreamingThis && (
                          <div class="ai-msg-foot">
                            <span class="count mono">{turn.model || ''}</span>
                            <div class="ai-msg-acts">
                              <button
                                type="button"
                                class="ai-mini-btn"
                                onClick={() => {
                                  void navigator.clipboard.writeText(turn.content).then(
                                    () => toast(t('ai.copied', 'Copied')),
                                    () => toast(L(lang, 'Copy failed', 'Không sao chép được'), 'error'),
                                  );
                                }}
                              >
                                {t('ai.copy', 'Copy')}
                              </button>
                              {pageCtx.docKey && (
                                <button type="button" class="ai-mini-btn" onClick={() => void appendTurnToNote(turn, idx)}>
                                  {t('ai.addNote', '+ Note')}
                                </button>
                              )}
                              <button type="button" class="ai-mini-btn" onClick={() => regenerateTurn(idx)}>
                                {t('ai.regenerate', 'Regenerate')}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {showJump && turns.length > 0 && (
          <button
            type="button"
            class="ai-jump-btn mono"
            onClick={() => {
              stickBottomRef.current = true;
              if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
              setShowJump(false);
            }}
          >
            {t('ai.jumpLatest', 'Latest ↓')}
          </button>
        )}
      </div>

      <form
        class="ai-foot"
        onSubmit={(e) => {
          e.preventDefault();
          void sendPrompt(input);
        }}
      >
        <div class="ai-foot-inner">
          <div class="ai-composer-card">
            {hasComposerChips && (
              <div class="ai-chips-area">
                {(activeBadges.length > 0 || pinnedSources.length > 0 || previewAiContext) && (
                  <div class="ai-pinned-row">
                    {activeBadges.map((b) => (
                      <span key={b.key} class="ai-slash-chip mono">
                        <span>{b.label}</span>
                        <button type="button" aria-label={L(lang, `Remove ${b.label}`, `Bỏ ${b.label}`)} onClick={b.onClear}>
                          ×
                        </button>
                      </span>
                    ))}
                    {pinnedSources.map((s) => (
                      <span key={s.id} class="ai-pin-chip mono">
                        <span>@{s.id}</span>
                        <button
                          type="button"
                          aria-label={L(lang, `Unpin ${s.title}`, `Bỏ ghim ${s.title}`)}
                          onClick={() => setPinnedSources((prev) => prev.filter((x) => x.id !== s.id))}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                    {previewAiContext && (
                      <span class="ai-pin-chip mono" title={previewAiContext.url}>
                        <span class="truncate">
                          {L(lang, 'Article', 'Bài')}: {previewAiContext.title.slice(0, 38)}
                          {previewAiContext.title.length > 38 ? '…' : ''}
                        </span>
                        <button
                          type="button"
                          aria-label={L(lang, 'Remove article context', 'Bỏ ngữ cảnh bài viết')}
                          onClick={() => setPreviewAiContext(null)}
                        >
                          ×
                        </button>
                      </span>
                    )}
                  </div>
                )}

                {pendingQuote && (
                  <div class="ai-quote-chip">
                    <span class="ai-quote-chip-txt">
                      {pendingQuote.slice(0, 220)}
                      {pendingQuote.length > 220 ? '…' : ''}
                    </span>
                    <button
                      type="button"
                      class="icon-btn"
                      onClick={() => setPendingQuote('')}
                      aria-label={L(lang, 'Remove quote', 'Bỏ đoạn trích')}
                    >
                      <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('x') }} />
                    </button>
                  </div>
                )}
              </div>
            )}

            <div class="ai-composer-wrap">
              {slashOpen && slashMatches.length > 0 && (
                <div class="ai-slash-pop overlay" role="listbox" aria-label={L(lang, 'Slash commands', 'Lệnh nhanh')}>
                  <ul class="ai-at-list" role="list" ref={slashListRef}>
                    {slashMatches.map((c, idx) => (
                      <li key={c.cmd}>
                        <button
                          type="button"
                          class={`ai-at-item${idx === slashIndex ? ' is-selected' : ''}`}
                          onClick={() => pickSlashCommand(c)}
                        >
                          <span class="ai-slash-name mono">/{c.cmd}</span>
                          <span class="ai-slash-desc">{lang === 'vi' ? c.vi : c.en}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {atOpen && (
                <div class="ai-at-pop overlay" role="listbox" aria-label={L(lang, 'Pin source', 'Chọn sách')}>
                  <input
                    class="field ai-at-search"
                    type="search"
                    value={atQuery}
                    onInput={(e) => {
                      setAtQuery((e.target as HTMLInputElement).value);
                      setAtIndex(0);
                    }}
                    placeholder={L(lang, 'Filter 244 sources (e.g. ddia, raft, murphy)…', 'Lọc trong 244 nguồn (vd: ddia, raft, murphy)…')}
                  />
                  {atMatches.length === 0 ? (
                    <p class="muted ai-at-empty">{L(lang, 'No matching source', 'Không tìm thấy nguồn')}</p>
                  ) : (
                    <ul class="ai-at-list" role="list" ref={atListRef}>
                      {atMatches.map((s, idx) => (
                        <li key={s.id}>
                          <button
                            type="button"
                            class={`ai-at-item${idx === atIndex ? ' is-selected' : ''}`}
                            onClick={() => pinSource(s)}
                          >
                            <span class="ai-at-title">{s.title}</span>
                            <span class="count mono">@{s.id}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <textarea
                ref={inputRef}
                rows={1}
                value={input}
                onInput={(e) => handleInputChange((e.target as HTMLTextAreaElement).value)}
                onKeyDown={(e) => {
                  if (slashOpen && slashMatches.length > 0) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setSlashIndex((i) => (i + 1) % slashMatches.length);
                      return;
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length);
                      return;
                    }
                    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                      e.preventDefault();
                      const picked = slashMatches[slashIndex];
                      if (picked) pickSlashCommand(picked);
                      return;
                    }
                  }
                  if (atOpen && atMatches.length > 0) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setAtIndex((i) => (i + 1) % atMatches.length);
                      return;
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setAtIndex((i) => (i - 1 + atMatches.length) % atMatches.length);
                      return;
                    }
                    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                      e.preventDefault();
                      const picked = atMatches[atIndex];
                      if (picked) pinSource(picked);
                      return;
                    }
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void sendPrompt(input);
                  }
                }}
                placeholder={
                  taskMode
                    ? L(lang, 'Describe a task, attach files, or type / for commands…', 'Mô tả tác vụ, đính kèm tệp, hoặc gõ / chọn lệnh…')
                    : L(lang, 'Type / for commands, @ to pin a book…', 'Gõ / chọn lệnh, @ ghim sách…')
                }
              />
            </div>

            <div class="ai-composer-bar">
              <div class="ai-composer-left">
                {isNewSession && (
                  <div class="ai-composer-mode-seg mono" role="tablist" aria-label={L(lang, 'Session mode', 'Chế độ phiên')}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!taskMode ? 'true' : 'false'}
                      class={!taskMode ? 'is-active' : ''}
                      onClick={() => setTaskMode(false)}
                    >
                      {L(lang, 'Ask', 'Hỏi')}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={taskMode ? 'true' : 'false'}
                      class={taskMode ? 'is-active' : ''}
                      onClick={() => setTaskMode(true)}
                    >
                      {L(lang, 'Task', 'Tác vụ')}
                    </button>
                  </div>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  class="sr-only"
                  multiple
                  accept=".txt,.md,.py,.cpp,.cc,.cxx,.c,.h,.hpp,.java,.js,.jsx,.ts,.tsx,.json,.csv,.sql,.html,.css,.xml,.yaml,.yml,.sh,.rs,.go"
                  onChange={(e) => void handleFileSelect((e.target as HTMLInputElement).files)}
                />
                <button
                  type="button"
                  class="ai-tool-btn"
                  title={L(lang, 'Attach file (<= 120KB)', 'Đính kèm tệp (<= 120KB)')}
                  aria-label={L(lang, 'Attach file', 'Đính kèm tệp')}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('plus') }} />
                </button>
                <button
                  type="button"
                  class={`ai-tool-btn mono${atOpen ? ' is-active' : ''}`}
                  title={L(lang, 'Pin a library book (@)', 'Ghim sách thư viện (@)')}
                  aria-label={L(lang, 'Pin a library book', 'Ghim sách thư viện')}
                  aria-expanded={atOpen ? 'true' : 'false'}
                  onClick={() => {
                    setSlashOpen(false);
                    setAtOpen((v) => !v);
                    setAtQuery('');
                    setAtIndex(0);
                  }}
                >
                  @
                </button>

                <select
                  class="ai-model-select mono"
                  aria-label={L(lang, 'Model', 'Mô hình')}
                  value={modelPref}
                  onChange={(e) => {
                    const v = (e.target as HTMLSelectElement).value as AiModelPref;
                    setModelPref(v);
                    try {
                      localStorage.setItem(MODEL_STORAGE_KEY, v);
                    } catch {}
                  }}
                >
                  <option value="auto">{L(lang, 'Auto', 'Tự động')}</option>
                  <option value="gemini-4-carbon">Gemini 4 Carbon</option>
                  <option value="gemini-4-argon">Gemini 4 Argon</option>
                  <option value="gemini-4-hydrogen">Gemini 4 Hydrogen</option>
                  <option value="gemini-3.5-flash-lite">Gemini 3.5 Lite</option>
                  <option value="workers-ai">Workers AI</option>
                </select>

                <div class="ai-effort-seg mono" role="group" aria-label={L(lang, 'Reasoning effort', 'Mức suy luận')}>
                  {(
                    [
                      { id: 'low', en: 'Low', vi: 'Thấp' },
                      { id: 'medium', en: 'Med', vi: 'Vừa' },
                      { id: 'high', en: 'High', vi: 'Cao' },
                    ] as const
                  ).map((ef) => (
                    <button
                      key={ef.id}
                      type="button"
                      class={`ai-ef-btn${effort === ef.id ? ' is-active' : ''}`}
                      aria-pressed={effort === ef.id ? 'true' : 'false'}
                      onClick={() => {
                        setEffort(ef.id);
                        try {
                          localStorage.setItem(EFFORT_STORAGE_KEY, ef.id);
                        } catch {}
                      }}
                    >
                      {lang === 'vi' ? ef.vi : ef.en}
                    </button>
                  ))}
                </div>
              </div>

              <div class="ai-composer-right">
                {streaming ? (
                  <button type="button" class="btn btn-sm" onClick={() => abortRef.current?.abort()}>
                    {t('ai.stop', 'Stop')}
                  </button>
                ) : (
                  <button type="submit" class="btn btn-primary btn-sm" disabled={!input.trim()}>
                    {t('ai.send', 'Send')}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </form>
    </div>
  );

  // Right Split-Pane Link & News Preview surface (strictly icon-only external-tab button)
  const previewExternalSafe = safeHref(previewData?.finalUrl || previewReq?.url || '');
  const previewExternalUrl = previewExternalSafe?.href || '#';
  const previewHeroSafe = !previewImgHidden ? safeHref(previewData?.image || previewReq?.image || '') : null;
  const previewTitle = previewData?.title || previewReq?.title || (previewReq ? hostFromUrl(previewReq.url) : '');
  const previewDomain = previewData?.domain || previewReq?.sourceName || (previewReq ? hostFromUrl(previewReq.url) : '');
  const previewMetaParts = [
    previewData?.byline || '',
    previewDomain,
    shortDateLabel(previewData?.publishedAt),
    previewData?.readingMinutes
      ? L(lang, `~${previewData.readingMinutes} min read`, `~${previewData.readingMinutes} phút đọc`)
      : '',
  ].filter(Boolean);

  const previewContent = previewReq ? (
    <div class="ai-main-col ai-preview-col">
      <div class="ai-head ai-preview-head">
        <div class="ai-preview-head-left">
          {!isPage && (
            <div class="tabs ai-mode-seg" role="tablist" aria-label={L(lang, 'Panel mode', 'Chế độ khung')}>
              <button
                type="button"
                role="tab"
                aria-selected="true"
                class="is-active"
                onClick={() => setDrawerTab('preview')}
              >
                {L(lang, 'Preview', 'Đọc')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected="false"
                onClick={() => setDrawerTab('chat')}
              >
                {L(lang, 'AI', 'AI')}
              </button>
            </div>
          )}
          <span class="ai-preview-domain mono truncate" title={previewExternalUrl}>
            {previewDomain}
          </span>
        </div>

        <div class="ai-head-acts ai-preview-head-acts">
          <button
            type="button"
            class="icon-btn"
            onClick={askAboutPreview}
            title={L(lang, 'Ask AI about this article', 'Hỏi AI về bài viết này')}
            aria-label={L(lang, 'Ask AI about this article', 'Hỏi AI về bài viết này')}
          >
            <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: CHAT_ICON_PATH }} />
          </button>
          <a
            class="icon-btn"
            href={previewExternalUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-direct-ext="1"
            title={L(lang, 'Open in new tab', 'Mở trong tab mới')}
            aria-label={L(lang, 'Open in new tab', 'Mở trong tab mới')}
          >
            <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('arrow-up-right') }} />
          </a>
          <button
            type="button"
            class="icon-btn ai-preview-expand-btn"
            onClick={() => setPreviewExpanded((v) => !v)}
            aria-pressed={previewExpanded ? 'true' : 'false'}
            title={previewExpanded ? L(lang, 'Collapse width', 'Thu gọn khung') : L(lang, 'Expand width', 'Mở rộng khung')}
            aria-label={previewExpanded ? L(lang, 'Collapse width', 'Thu gọn khung') : L(lang, 'Expand width', 'Mở rộng khung')}
          >
            <svg
              class="icon"
              viewBox="0 0 256 256"
              fill="currentColor"
              aria-hidden="true"
              dangerouslySetInnerHTML={{ __html: iconBody(previewExpanded ? 'corners-in' : 'corners-out') }}
            />
          </button>
          <button
            type="button"
            class="icon-btn"
            onClick={() => {
              previewAbortRef.current?.abort();
              if (isPage) {
                setPreviewReq(null);
                setPreviewData(null);
              } else {
                setOpen(false);
              }
            }}
            title={L(lang, 'Close preview', 'Đóng xem trước')}
            aria-label={L(lang, 'Close preview', 'Đóng xem trước')}
          >
            <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('x') }} />
          </button>
        </div>
      </div>

      <div class="ai-preview-body" ref={previewBodyRef}>
        <article class="ai-preview-article">
          {previewHeroSafe && (
            <figure class="ai-preview-hero">
              <img
                src={previewHeroSafe.href}
                alt={previewTitle}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setPreviewImgHidden(true)}
              />
            </figure>
          )}

          <header class="ai-preview-meta-head">
            {(previewData?.archivedViaWayback || (previewData?.kind && previewData.kind !== 'article' && previewData.kind !== 'fallback')) && (
              <div class="ai-preview-badges mono">
                {previewData.kind === 'github' && <span class="ai-preview-badge">GitHub</span>}
                {previewData.kind === 'pdf' && <span class="ai-preview-badge">PDF</span>}
                {previewData.kind === 'video' && <span class="ai-preview-badge">{L(lang, 'Video', 'Video')}</span>}
                {previewData.archivedViaWayback && (
                  <span class="ai-preview-badge">{L(lang, 'Archived via Wayback', 'Lưu trữ Wayback')}</span>
                )}
              </div>
            )}
            {previewTitle && <h2 class="ai-preview-title">{previewTitle}</h2>}
            {previewMetaParts.length > 0 && <p class="ai-preview-meta mono">{previewMetaParts.join(' · ')}</p>}
          </header>

          {previewLoading ? (
            <div class="ai-preview-skeleton" aria-live="polite" aria-label={L(lang, 'Loading article preview…', 'Đang tải bản xem trước…')}>
              <span class="ai-pv-sk" style={{ width: '92%' }} />
              <span class="ai-pv-sk" style={{ width: '84%' }} />
              <span class="ai-pv-sk" style={{ width: '68%' }} />
              <span class="ai-pv-sk ai-pv-sk-gap" style={{ width: '96%' }} />
              <span class="ai-pv-sk" style={{ width: '88%' }} />
              <span class="ai-pv-sk" style={{ width: '74%' }} />
            </div>
          ) : (
            <>
              {previewData?.kind === 'pdf' && previewExternalSafe && (
                <iframe class="ai-preview-pdf" src={previewExternalSafe.href} title={previewTitle || 'PDF preview'} />
              )}

              {previewData?.contentHtml ? (
                <div class="prose ai-preview-prose" dangerouslySetInnerHTML={{ __html: previewData.contentHtml }} />
              ) : (
                <div class="ai-preview-fallback">
                  <p class="muted">
                    {previewData?.excerpt ||
                      previewError ||
                      L(
                        lang,
                        'This page blocks reader extraction. Use the external link icon above to open it directly.',
                        'Trang này chặn trích xuất nội dung đọc nhanh. Dùng biểu tượng mở tab mới ở góc trên để xem trực tiếp.',
                      )}
                  </p>
                  <button type="button" class="btn btn-sm" onClick={() => void openPreviewUrl(previewReq)}>
                    <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('arrows-clockwise') }} />
                    <span>{L(lang, 'Retry', 'Thử lại')}</span>
                  </button>
                </div>
              )}
            </>
          )}
        </article>
      </div>
    </div>
  ) : null;

  if (isPage) {
    return (
      <div
        class={`ask-shell${threadsOpen ? ' rail-open' : ''}${previewReq ? ' has-preview' : ''}${previewReq && previewExpanded ? ' preview-expanded' : ''}`}
      >
        <div class="ask-rail-scrim" onClick={() => setThreadsOpen(false)} />
        <aside class="ask-rail" aria-label={t('ai.threads', 'Threads')}>
          {renderThreadList()}
        </aside>
        <section class="ask-stage" aria-label={t('ai.workspace', 'Research & Q&A')}>
          {workspaceContent}
        </section>
        {previewContent && (
          <aside class="ask-preview-pane" aria-label={L(lang, 'Article preview', 'Xem trước bài viết')}>
            {previewContent}
          </aside>
        )}
      </div>
    );
  }

  return (
    <aside
      class={`panel overlay ai-drawer${open ? ' is-open' : ''}${drawerTab === 'preview' && previewReq ? ' is-preview' : ''}`}
      aria-label={
        drawerTab === 'preview' && previewReq
          ? L(lang, 'Article preview', 'Xem trước bài viết')
          : L(lang, 'AI Study Buddy', 'Trợ lý học tập AI')
      }
      aria-hidden={!open}
    >
      <div
        class="ai-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label={L(lang, 'Resize panel', 'Kéo chỉnh độ rộng khung')}
        onPointerDown={(e) => startResize(e as unknown as PointerEvent)}
      />
      {drawerTab === 'preview' && previewContent ? previewContent : workspaceContent}
    </aside>
  );
}

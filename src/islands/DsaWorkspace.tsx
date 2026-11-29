import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { iconBody } from '../components/icons';
import { escapeHtml, renderAiMarkdown, type AiCitation } from './client/ai-markdown';
import { highlightCodeHtml, SYNTAX_HIGHLIGHT_CSS } from './client/code-highlight';
import { L, useLang } from './client/i18n';

export type DsaCodeLang = 'cpp' | 'python' | 'java';

export interface DsaExampleItem {
  input: string;
  output: string;
  explanationEn?: string;
  explanationVi?: string;
}

export interface DsaProblemData {
  id: string;
  number: number;
  slug: string;
  title: string;
  titleVi: string;
  difficulty: 'Easy' | 'Medium' | 'Hard' | string;
  topic: string;
  topicVi: string;
  topicId: string;
  tags: string[];
  statementEn: string;
  statementVi: string;
  inputFormatEn: string;
  inputFormatVi: string;
  outputFormatEn: string;
  outputFormatVi: string;
  constraints: string;
  examples: DsaExampleItem[];
  hintsEn?: string[];
  hintsVi?: string[];
  starterCode: { cpp: string; python: string; java: string };
  timeLimitMs: number;
  memoryLimitMb: number;
  targetComplexity?: {
    time?: string;
    space?: string;
    rationaleEn?: string;
    rationaleVi?: string;
  };
  sourceRef?: { sourceId: string; path?: string };
}

export interface DsaProgressRecord {
  problemId?: string;
  status: 'solved' | 'attempted' | 'none' | string;
  bestLang?: string | null;
  bestRuntimeMs?: number | null;
  bestMemoryKb?: number | null;
  solvedAt?: string | null;
}

export interface DsaSubmissionRecord {
  id: string;
  problemId: string;
  language: string;
  code: string;
  verdict: string;
  passedCount: number;
  totalCount: number;
  runtimeMs?: number | null;
  memoryKb?: number | null;
  createdAt: string;
}

export interface DsaRunCaseResult {
  index: number;
  input: string;
  expected?: string;
  actual: string;
  passed: boolean;
  status: string;
  timeMs?: number | null;
  compileOutput?: string;
  error?: string;
}

export interface DsaRunResponse {
  ok: boolean;
  custom?: boolean;
  engine?: string;
  status: string;
  compileOutput?: string;
  stderr?: string;
  error?: string;
  runtimeMs?: number | null;
  memoryKb?: number | null;
  passedCount?: number;
  totalCount?: number;
  cases?: DsaRunCaseResult[];
}

export interface DsaSubmitResponse {
  ok: boolean;
  verdict: string;
  passedCount: number;
  totalCount: number;
  runtimeMs?: number | null;
  memoryKb?: number | null;
  engine?: string;
  compileOutput?: string;
  stderr?: string;
  failedCase?: {
    index: number;
    isHidden: boolean;
    inputPreview: string;
    expectedPreview: string;
    actualPreview: string;
    error?: string;
  };
  submission?: DsaSubmissionRecord;
  progress?: DsaProgressRecord;
  error?: string;
}

export interface RubricDimension {
  name: string;
  score: number;
  maxScore: number;
  feedback: string;
}

export interface ProblemGradeReport {
  totalScore: number;
  verdict: string;
  summary: string;
  dimensions: RubricDimension[];
  strengths: string[];
  flaws: string[];
  fixes: string[];
  model?: string;
}

export interface DsaWorkspaceProps {
  id?: string;
  problemId?: string;
  problem?: DsaProblemData | null;
  initialProgress?: DsaProgressRecord | null;
  initialCode?: Partial<Record<DsaCodeLang, string>>;
  initialSubmissions?: DsaSubmissionRecord[];
  initialGrade?: { score?: number; report?: ProblemGradeReport; createdAt?: string } | ProblemGradeReport | null;
}

interface DiscussTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: AiCitation[];
  model?: string;
  streaming?: boolean;
  error?: string;
}

export interface LearnDsaState {
  problemId: string;
  title: string;
  language: DsaCodeLang;
  code: string;
  verdictSummary: string;
}

declare global {
  interface Window {
    __learnDsaState?: () => LearnDsaState | null;
  }
}

const LANG_OPTIONS: { id: DsaCodeLang; label: string }[] = [
  { id: 'cpp', label: 'C++20' },
  { id: 'python', label: 'Python 3' },
  { id: 'java', label: 'Java 21' },
];

function isCodeLang(v: unknown): v is DsaCodeLang {
  return v === 'cpp' || v === 'python' || v === 'java';
}

function unwrapGradeReport(raw: DsaWorkspaceProps['initialGrade']): ProblemGradeReport | null {
  if (!raw || typeof raw !== 'object') return null;
  if ('report' in raw && raw.report && typeof raw.report === 'object') {
    return raw.report;
  }
  if ('totalScore' in raw && typeof raw.totalScore === 'number') {
    return raw as ProblemGradeReport;
  }
  return null;
}

function draftKey(problemId: string, codeLang: DsaCodeLang): string {
  return `dsa_draft_v1:${problemId}:${codeLang}`;
}

function readLocalDraft(problemId: string, codeLang: DsaCodeLang): string | null {
  if (typeof window === 'undefined' || !problemId) return null;
  try {
    return localStorage.getItem(draftKey(problemId, codeLang));
  } catch {
    return null;
  }
}

function writeLocalDraft(problemId: string, codeLang: DsaCodeLang, code: string): void {
  if (typeof window === 'undefined' || !problemId) return;
  try {
    localStorage.setItem(draftKey(problemId, codeLang), code);
  } catch {}
}

function clearLocalDraft(problemId: string, codeLang: DsaCodeLang): void {
  if (typeof window === 'undefined' || !problemId) return;
  try {
    localStorage.removeItem(draftKey(problemId, codeLang));
  } catch {}
}

function formatDiffLabel(diff: string, lang: 'en' | 'vi'): string {
  if (lang !== 'vi') return diff;
  if (diff === 'Easy') return 'Dễ';
  if (diff === 'Medium') return 'Trung bình';
  if (diff === 'Hard') return 'Khó';
  return diff;
}

function formatStatementHtml(raw: string): string {
  if (!raw) return '';
  return raw
    .split(/\n{2,}/)
    .map((para) => {
      const escaped = escapeHtml(para.trim()).replace(/`([^`\n]+)`/g, '<code class="mono">$1</code>');
      return `<p>${escaped.replace(/\n/g, '<br/>')}</p>`;
    })
    .join('');
}

function buildNeighborHref(targetNumber: number): string {
  const padded = `dsa-${String(targetNumber).padStart(3, '0')}`;
  if (typeof window === 'undefined') return `/problems/${padded}`;
  const path = window.location.pathname;
  if (path.startsWith('/dsa/')) return `/dsa/${padded}`;
  if (path.startsWith('/problems/')) return `/problems/${padded}`;
  const url = new URL(window.location.href);
  url.searchParams.set('id', padded);
  return `${url.pathname}${url.search}`;
}

const DSA_WS_CSS = `
.dsa-ws {
  display: grid;
  grid-template-columns: 44fr 6px 56fr;
  gap: 0;
  min-height: calc(100dvh - 116px);
  align-items: stretch;
}
.dsa-ws.is-dragging { user-select: none; cursor: col-resize; }
.dsa-ws .dsa-mobile-tabs,
.dsa-ws .dsa-mobile-bar { display: none; }
.dsa-pane-left, .dsa-pane-right {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.dsa-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-panel, 16px);
  corner-shape: superellipse(2);
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
}
.dsa-pane-left > .dsa-card { flex: 1; min-height: 540px; }
.dsa-pane-right > .dsa-card { flex: 1; min-height: 540px; }
.dsa-head-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
}
.dsa-left-body {
  padding: 16px 18px 20px;
  overflow-y: auto;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.dsa-title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.dsa-prob-title {
  margin: 0;
  font-size: 1.2rem;
  line-height: 1.32;
  font-weight: 650;
  letter-spacing: -0.015em;
}
.dsa-badges {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.dsa-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  font-size: 11.5px;
  font-weight: 550;
  border-radius: var(--r-pill, 999px);
  border: 1px solid var(--border);
  background: var(--surface-2, var(--bg));
  color: var(--muted);
  white-space: nowrap;
}
.dsa-pill.diff-Easy { color: var(--ok, #16a34a); border-color: color-mix(in srgb, var(--ok, #16a34a) 36%, var(--border)); }
.dsa-pill.diff-Medium { color: var(--warn, #d97706); border-color: color-mix(in srgb, var(--warn, #d97706) 36%, var(--border)); }
.dsa-pill.diff-Hard { color: var(--danger, #dc2626); border-color: color-mix(in srgb, var(--danger, #dc2626) 36%, var(--border)); }
.dsa-pill.status-solved { color: var(--ok, #16a34a); background: color-mix(in srgb, var(--ok, #16a34a) 10%, transparent); border-color: color-mix(in srgb, var(--ok, #16a34a) 40%, var(--border)); }
.dsa-sec-label {
  margin: 4px 0 4px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}
.dsa-prose p { margin: 0 0 10px; line-height: 1.62; font-size: 14px; }
.dsa-prose p:last-child { margin-bottom: 0; }
.dsa-prose code {
  padding: 1px 5px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface-2, var(--bg));
  font-size: 0.88em;
}
.dsa-io-box {
  background: var(--surface-2, var(--bg));
  border: 1px solid var(--border);
  border-radius: var(--r-control, 10px);
  corner-shape: superellipse(2);
  padding: 10px 12px;
  font-size: 12.5px;
  line-height: 1.5;
}
.dsa-ex-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 6px;
}
.dsa-pre {
  margin: 4px 0 0;
  padding: 8px 10px;
  border-radius: var(--r-sm, 8px);
  border: 1px solid var(--border);
  background: var(--bg);
  font-size: 12.5px;
  line-height: 1.48;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-x: auto;
}
.dsa-editor-wrap {
  position: relative;
  flex: 1;
  min-height: 270px;
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  background: var(--bg);
  border-bottom: 1px solid var(--border);
  overflow: hidden;
}
.dsa-gutter {
  padding: 12px 8px 28px 4px;
  text-align: right;
  color: var(--muted);
  font-family: var(--font-mono, 'IBM Plex Mono', ui-monospace, monospace);
  font-size: 13px;
  line-height: 1.6;
  background: var(--surface);
  border-right: 1px solid var(--border);
  user-select: none;
  overflow: hidden;
  opacity: 0.72;
}
.dsa-editor-stage {
  position: relative;
  min-width: 0;
  min-height: 270px;
  overflow: hidden;
}
.dsa-code-hl,
.dsa-code-ta {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 12px 24px 28px 14px;
  border: 0;
  box-sizing: border-box;
  font-family: var(--font-mono, 'IBM Plex Mono', ui-monospace, monospace);
  font-size: 13px;
  font-weight: 400;
  font-variant-ligatures: none;
  line-height: 1.6;
  letter-spacing: 0;
  tab-size: 4;
  -moz-tab-size: 4;
  white-space: pre;
  word-wrap: normal;
  overflow-wrap: normal;
}
.dsa-code-hl {
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  color: var(--fg, inherit);
  background: transparent;
}
.dsa-code-hl > code {
  font: inherit;
  letter-spacing: inherit;
  line-height: inherit;
  tab-size: inherit;
  background: transparent !important;
  padding: 0 !important;
  border: 0 !important;
}
.dsa-code-hl .tok-kw {
  font-weight: 400;
}
.dsa-code-ta {
  z-index: 1;
  outline: none;
  resize: none;
  background: transparent;
  color: transparent;
  -webkit-text-fill-color: transparent;
  caret-color: var(--fg, currentColor);
  overflow: auto;
}
.dsa-code-ta::selection {
  background: color-mix(in srgb, var(--accent, #3b82f6) 28%, transparent);
  color: transparent;
  -webkit-text-fill-color: transparent;
}
.dsa-console {
  display: flex;
  flex-direction: column;
  min-height: 210px;
  max-height: 320px;
  background: var(--surface);
}
.dsa-console-body {
  padding: 12px 14px;
  overflow-y: auto;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dsa-verdict-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--r-control, 10px);
  border: 1px solid var(--border);
  background: var(--surface-2, var(--bg));
  flex-wrap: wrap;
}
.dsa-verdict-banner.is-ok {
  border-color: color-mix(in srgb, var(--ok, #16a34a) 45%, var(--border));
  background: color-mix(in srgb, var(--ok, #16a34a) 9%, var(--surface));
}
.dsa-verdict-banner.is-err {
  border-color: color-mix(in srgb, var(--danger, #dc2626) 45%, var(--border));
  background: color-mix(in srgb, var(--danger, #dc2626) 8%, var(--surface));
}
.dsa-dim-bar {
  height: 6px;
  border-radius: 999px;
  background: var(--border);
  overflow: hidden;
  margin: 5px 0;
}
.dsa-dim-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent, currentColor);
  transition: width 220ms ease;
}
.dsa-discuss-log {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  min-height: 220px;
}
.dsa-msg {
  padding: 10px 12px;
  border-radius: var(--r-control, 12px);
  border: 1px solid var(--border);
  font-size: 13.5px;
  line-height: 1.56;
  min-width: 0;
  overflow-x: hidden;
}
.dsa-msg.role-user {
  background: var(--surface-2, var(--bg));
  align-self: flex-end;
  max-width: 90%;
}
.dsa-msg.role-assistant {
  background: var(--bg);
}
.dsa-discuss-form {
  display: flex;
  gap: 8px;
  align-items: flex-end;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.dsa-discuss-input {
  flex: 1;
  min-height: 42px;
  max-height: 120px;
  padding: 9px 12px;
  border-radius: var(--r-control, 10px);
  border: 1px solid var(--border);
  background: var(--bg);
  color: inherit;
  font: inherit;
  font-size: 13.5px;
  resize: vertical;
}
.dsa-lang-select {
  min-height: 32px;
  padding: 4px 10px;
  border-radius: var(--r-control, 9px);
  border: 1px solid var(--border);
  background: var(--bg);
  color: inherit;
  font-size: 12.5px;
  font-weight: 550;
}
@media (max-width: 1023px) {
  .dsa-ws {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-bottom: 68px;
    min-height: auto;
  }
  .dsa-ws .practice-resizer { display: none; }
  .dsa-ws .dsa-mobile-tabs {
    display: flex;
    width: 100%;
    max-width: 100%;
    overflow: hidden;
    gap: 2px;
    padding: 3px;
  }
  .dsa-ws .dsa-mobile-tabs button {
    flex: 1 1 0;
    min-width: 0;
    min-height: 44px;
    padding: 6px 4px;
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dsa-ws .dsa-left-tabs { display: none !important; }
  .dsa-ws .dsa-left-head { justify-content: flex-end; padding: 6px 12px; }
  .dsa-ws .dsa-hide-mobile { display: none !important; }
  .dsa-ws[data-mtab="code"] .dsa-pane-left,
  .dsa-ws[data-mtab="result"] .dsa-pane-left { display: none; }
  .dsa-ws[data-mtab="problem"] .dsa-pane-right,
  .dsa-ws[data-mtab="grade"] .dsa-pane-right,
  .dsa-ws[data-mtab="discuss"] .dsa-pane-right { display: none; }
  .dsa-ws[data-mtab="code"] .dsa-console { display: none; }
  .dsa-ws[data-mtab="result"] .dsa-editor-wrap,
  .dsa-ws[data-mtab="result"] .dsa-editor-head { display: none; }
  .dsa-ws[data-mtab="result"] .dsa-console { max-height: none; flex: 1; min-height: 420px; }
  .dsa-ex-grid { grid-template-columns: minmax(0, 1fr); }
  .dsa-ws .dsa-mobile-bar {
    display: flex;
    position: fixed;
    left: 0;
    right: 0;
    bottom: 56px;
    z-index: 25;
    gap: 8px;
    padding: 8px 12px;
    background: color-mix(in srgb, var(--surface) 94%, transparent);
    backdrop-filter: blur(8px);
    border-top: 1px solid var(--border);
  }
  .dsa-ws .dsa-mobile-bar button {
    flex: 1;
    min-height: 44px;
  }
}
`;

export function DsaWorkspace(props: DsaWorkspaceProps) {
  const lang = useLang();
  const resolvedId = (props.problem?.id || props.problemId || props.id || '').trim();

  const [problem, setProblem] = useState<DsaProblemData | null>(props.problem ?? null);
  const [loadingProblem, setLoadingProblem] = useState<boolean>(!props.problem && Boolean(resolvedId));
  const [loadError, setLoadError] = useState<string>('');

  const [progress, setProgress] = useState<DsaProgressRecord | null>(props.initialProgress ?? null);
  const [submissions, setSubmissions] = useState<DsaSubmissionRecord[]>(props.initialSubmissions ?? []);

  const [codeLang, setCodeLang] = useState<DsaCodeLang>(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('dsa_pref_lang');
        if (isCodeLang(saved)) return saved;
      } catch {}
    }
    if (isCodeLang(props.initialProgress?.bestLang)) return props.initialProgress.bestLang;
    return 'cpp';
  });

  const [codeByLang, setCodeByLang] = useState<Record<DsaCodeLang, string>>(() => {
    const pid = props.problem?.id || resolvedId;
    const starter = props.problem?.starterCode ?? { cpp: '', python: '', java: '' };
    const init = props.initialCode ?? {};
    return {
      cpp: readLocalDraft(pid, 'cpp') ?? init.cpp ?? starter.cpp,
      python: readLocalDraft(pid, 'python') ?? init.python ?? starter.python,
      java: readLocalDraft(pid, 'java') ?? init.java ?? starter.java,
    };
  });

  const [leftTab, setLeftTab] = useState<'problem' | 'grade' | 'discuss'>('problem');
  const [consoleTab, setConsoleTab] = useState<'samples' | 'custom' | 'verdict' | 'history'>('samples');
  const [mobileTab, setMobileTab] = useState<'problem' | 'code' | 'result' | 'grade' | 'discuss'>('problem');
  const [activeCaseIdx, setActiveCaseIdx] = useState<number>(0);

  const [customStdin, setCustomStdin] = useState<string>(() => props.problem?.examples?.[0]?.input ?? '');
  const [running, setRunning] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [runResult, setRunResult] = useState<DsaRunResponse | null>(null);
  const [submitResult, setSubmitResult] = useState<DsaSubmitResponse | null>(null);
  const [copiedKey, setCopiedKey] = useState<string>('');
  const [revealedHints, setRevealedHints] = useState<number>(0);
  const [showComplexity, setShowComplexity] = useState<boolean>(false);

  const [gradeReport, setGradeReport] = useState<ProblemGradeReport | null>(() => unwrapGradeReport(props.initialGrade));
  const [grading, setGrading] = useState<boolean>(false);
  const [gradeError, setGradeError] = useState<string>('');

  const [discussTurns, setDiscussTurns] = useState<DiscussTurn[]>([]);
  const [discussInput, setDiscussInput] = useState<string>('');
  const [discussStreaming, setDiscussStreaming] = useState<boolean>(false);
  const [discussThreadId, setDiscussThreadId] = useState<string | null>(null);
  const discussAbortRef = useRef<AbortController | null>(null);

  const [splitPct, setSplitPct] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('dsaSplitPct'));
      if (v >= 26 && v <= 64) return v;
    } catch {}
    return 44;
  });
  const [draggingSplit, setDraggingSplit] = useState<boolean>(false);

  const [previewSubId, setPreviewSubId] = useState<string | null>(null);

  const splitBoxRef = useRef<HTMLDivElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const hlRef = useRef<HTMLPreElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);

  const currentCode = codeByLang[codeLang] ?? '';
  const highlightedCodeHtml = useMemo(() => `${highlightCodeHtml(currentCode, codeLang)}\n`, [currentCode, codeLang]);
  const lineCount = useMemo(() => Math.max(1, currentCode.split('\n').length), [currentCode]);

  useLayoutEffect(() => {
    const ta = editorRef.current;
    if (!ta) return;
    if (hlRef.current) {
      hlRef.current.scrollTop = ta.scrollTop;
      hlRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  }, [currentCode, codeLang]);

  // Hydrate problem + user progress/latestCode/submissions/grade from /api/dsa/problem
  useEffect(() => {
    const pid = problem?.id || resolvedId;
    if (!pid) return;
    let cancelled = false;
    if (!problem) setLoadingProblem(true);

    fetch(`/api/dsa/problem?id=${encodeURIComponent(pid)}`, { credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok) {
          const err = ((await res.json().catch(() => null)) as { error?: string } | null)?.error || `HTTP ${res.status}`;
          throw new Error(err);
        }
        return (await res.json()) as {
          problem: DsaProblemData;
          progress?: DsaProgressRecord | null;
          latestCode?: Partial<Record<DsaCodeLang, string>>;
          submissions?: DsaSubmissionRecord[];
          latestGrade?: DsaWorkspaceProps['initialGrade'];
        };
      })
      .then((data) => {
        if (cancelled) return;
        const p = data.problem;
        setProblem(p);
        setLoadingProblem(false);
        setLoadError('');
        if (data.progress !== undefined) setProgress(data.progress ?? null);
        if (Array.isArray(data.submissions)) setSubmissions(data.submissions);
        const unwrapped = unwrapGradeReport(data.latestGrade);
        if (unwrapped) setGradeReport(unwrapped);

        setCustomStdin((prev) => prev || p.examples?.[0]?.input || '');
        setCodeByLang((prev) => ({
          cpp: readLocalDraft(p.id, 'cpp') ?? data.latestCode?.cpp ?? (prev.cpp || p.starterCode.cpp),
          python: readLocalDraft(p.id, 'python') ?? data.latestCode?.python ?? (prev.python || p.starterCode.python),
          java: readLocalDraft(p.id, 'java') ?? data.latestCode?.java ?? (prev.java || p.starterCode.java),
        }));
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setLoadingProblem(false);
        if (!problem) setLoadError(err.message);
      });

    return () => {
      cancelled = true;
    };
  }, [resolvedId]);

  // Draggable split pane resizer
  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const box = splitBoxRef.current;
      if (!box) return;
      const rect = box.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = Math.min(64, Math.max(26, Math.round(((e.clientX - rect.left) / rect.width) * 100)));
      setSplitPct(pct);
      try {
        localStorage.setItem('dsaSplitPct', String(pct));
      } catch {}
    };
    const onUp = () => setDraggingSplit(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [draggingSplit]);

  const verdictSummary = useMemo(() => {
    if (submitResult) {
      return `Submit Verdict: ${submitResult.verdict} (${submitResult.passedCount}/${submitResult.totalCount} cases${
        submitResult.runtimeMs != null ? `, ${submitResult.runtimeMs}ms` : ''
      })${submitResult.compileOutput ? `\nCompile output: ${submitResult.compileOutput.slice(0, 400)}` : ''}${
        submitResult.failedCase
          ? `\nFailed case #${submitResult.failedCase.index}: actual="${submitResult.failedCase.actualPreview}" vs expected="${submitResult.failedCase.expectedPreview}"`
          : ''
      }`;
    }
    if (runResult) {
      return `Sample Run: ${runResult.status} (${runResult.passedCount ?? 0}/${runResult.totalCount ?? runResult.cases?.length ?? 0} passed)${
        runResult.compileOutput ? `\nCompile output: ${runResult.compileOutput.slice(0, 400)}` : ''
      }`;
    }
    return '';
  }, [submitResult, runResult]);

  // Expose live state to global Copilot drawer if opened
  useEffect(() => {
    window.__learnDsaState = () =>
      problem
        ? {
            problemId: problem.id,
            title: `#${problem.number}. ${problem.title}`,
            language: codeLang,
            code: currentCode,
            verdictSummary,
          }
        : null;
    return () => {
      delete window.__learnDsaState;
    };
  }, [problem, codeLang, currentCode, verdictSummary]);

  useEffect(() => () => discussAbortRef.current?.abort(), []);

  function updateCode(next: string) {
    setCodeByLang((prev) => ({ ...prev, [codeLang]: next }));
    if (problem?.id) writeLocalDraft(problem.id, codeLang, next);
  }

  function selectLanguage(next: DsaCodeLang) {
    setCodeLang(next);
    try {
      localStorage.setItem('dsa_pref_lang', next);
    } catch {}
  }

  function resetStarterCode() {
    if (!problem) return;
    const starter = problem.starterCode[codeLang] ?? '';
    clearLocalDraft(problem.id, codeLang);
    setCodeByLang((prev) => ({ ...prev, [codeLang]: starter }));
  }

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? '' : cur)), 1400);
    } catch {}
  }

  function handleEditorKeyDown(e: KeyboardEvent) {
    const ta = e.currentTarget as HTMLTextAreaElement;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) void handleSubmit();
      else void handleRun();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const val = ta.value;
      if (e.shiftKey) {
        const lineStart = val.lastIndexOf('\n', start - 1) + 1;
        const prefix = val.slice(lineStart, start);
        const trimCount = prefix.startsWith('    ') ? 4 : prefix.startsWith('\t') ? 1 : prefix.match(/^ +/)?.[0].length ?? 0;
        if (trimCount > 0) {
          const next = val.slice(0, lineStart) + val.slice(lineStart + trimCount);
          updateCode(next);
          requestAnimationFrame(() => {
            ta.selectionStart = Math.max(lineStart, start - trimCount);
            ta.selectionEnd = Math.max(lineStart, end - trimCount);
          });
        }
      } else {
        const next = `${val.slice(0, start)}    ${val.slice(end)}`;
        updateCode(next);
        requestAnimationFrame(() => {
          ta.selectionStart = ta.selectionEnd = start + 4;
        });
      }
      return;
    }
    if (e.key === 'Enter') {
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      if (start !== end) return;
      const val = ta.value;
      const lineStart = val.lastIndexOf('\n', start - 1) + 1;
      const currentLine = val.slice(lineStart, start);
      const indent = currentLine.match(/^[ \t]*/)?.[0] ?? '';
      const trimmedEnd = currentLine.trimEnd();
      const extra = trimmedEnd.endsWith('{') || trimmedEnd.endsWith(':') ? '    ' : '';
      if (indent || extra) {
        e.preventDefault();
        const ins = `\n${indent}${extra}`;
        const next = val.slice(0, start) + ins + val.slice(end);
        updateCode(next);
        requestAnimationFrame(() => {
          ta.selectionStart = ta.selectionEnd = start + ins.length;
        });
      }
    }
  }

  async function handleRun(forceCustom?: boolean) {
    if (!problem || running || submitting) return;
    setRunning(true);
    const useCustom = forceCustom ?? consoleTab === 'custom';
    setMobileTab('result');
    if (!useCustom) setConsoleTab('samples');

    try {
      const res = await fetch('/api/dsa/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          problemId: problem.id,
          language: codeLang,
          code: currentCode,
          ...(useCustom ? { customStdin: customStdin || '\n' } : {}),
        }),
      });
      const data = (await res.json()) as DsaRunResponse;
      setRunResult(data);
      setActiveCaseIdx(0);
    } catch (err) {
      setRunResult({
        ok: false,
        status: 'network_error',
        error: (err as Error).message,
      });
    } finally {
      setRunning(false);
    }
  }

  async function handleSubmit() {
    if (!problem || running || submitting) return;
    setSubmitting(true);
    setConsoleTab('verdict');
    setMobileTab('result');

    try {
      const res = await fetch('/api/dsa/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          problemId: problem.id,
          language: codeLang,
          code: currentCode,
        }),
      });
      const data = (await res.json()) as DsaSubmitResponse;
      setSubmitResult(data);
      if (data.progress) setProgress(data.progress);
      if (data.submission) {
        setSubmissions((prev) => [data.submission!, ...prev.filter((s) => s.id !== data.submission!.id)].slice(0, 12));
      }
    } catch (err) {
      setSubmitResult({
        ok: false,
        verdict: 'Network Error',
        passedCount: 0,
        totalCount: 0,
        error: (err as Error).message,
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleGrade() {
    if (!problem || grading) return;
    setGrading(true);
    setGradeError('');
    setLeftTab('grade');
    setMobileTab('grade');

    try {
      const res = await fetch('/api/problems/grade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          kind: 'dsa',
          problemId: problem.id,
          language: codeLang,
          code: currentCode,
          verdictSummary,
          lang,
        }),
      });
      const data = (await res.json()) as ProblemGradeReport & { error?: string };
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      setGradeReport(data);
    } catch (err) {
      setGradeError((err as Error).message);
    } finally {
      setGrading(false);
    }
  }

  async function sendDiscussMessage(promptOverride?: string) {
    const text = (promptOverride ?? discussInput).trim();
    if (!problem || !text || discussStreaming) return;
    if (!promptOverride) setDiscussInput('');

    const userTurn: DiscussTurn = { id: `u-${Date.now()}`, role: 'user', content: text, citations: [] };
    const asstId = `a-${Date.now() + 1}`;
    const asstTurn: DiscussTurn = { id: asstId, role: 'assistant', content: '', citations: [], streaming: true };

    const historyPayload = [...discussTurns, userTurn].map((m) => ({ role: m.role, content: m.content }));
    setDiscussTurns((prev) => [...prev, userTurn, asstTurn]);
    setDiscussStreaming(true);

    const ac = new AbortController();
    discussAbortRef.current = ac;

    const specText = [
      `Problem #${problem.number}: ${problem.title} (${problem.difficulty}, ${problem.topic})`,
      `Statement:\n${problem.statementEn}`,
      `Input Format:\n${problem.inputFormatEn}`,
      `Output Format:\n${problem.outputFormatEn}`,
      `Constraints:\n${problem.constraints}`,
      problem.targetComplexity?.time ? `Target Complexity: Time ${problem.targetComplexity.time}, Space ${problem.targetComplexity.space ?? ''}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        signal: ac.signal,
        body: JSON.stringify({
          threadId: discussThreadId,
          messages: historyPayload,
          mode: 'discuss',
          model: 'auto',
          effort: 'low',
          lang,
          context: {
            pageType: 'dsa',
            title: `#${problem.number}. ${problem.title}`,
            sourceId: problem.sourceRef?.sourceId,
            sectionText: specText,
            code: currentCode,
            codeLang,
            verdictSummary,
          },
        }),
      });

      if (!res.ok || !res.body) {
        const errTxt = ((await res.json().catch(() => null)) as { error?: string } | null)?.error || `HTTP ${res.status}`;
        throw new Error(errTxt);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let sseBuf = '';
      let accText = '';
      let accCitations: AiCitation[] = [];
      let usedModel = '';
      let rafPending = false;

      const flushDelta = () => {
        rafPending = false;
        setDiscussTurns((prev) =>
          prev.map((t) => (t.id === asstId ? { ...t, content: accText, citations: accCitations, model: usedModel || t.model } : t)),
        );
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        let nlIdx: number;
        while ((nlIdx = sseBuf.indexOf('\n')) !== -1) {
          const line = sseBuf.slice(0, nlIdx).trim();
          sseBuf = sseBuf.slice(nlIdx + 1);
          if (!line.startsWith('data:')) continue;
          const rawJson = line.slice(5).trim();
          if (!rawJson || rawJson === '[DONE]') continue;
          try {
            const evt = JSON.parse(rawJson) as {
              type?: string;
              text?: string;
              model?: string;
              threadId?: string;
              citations?: AiCitation[];
              message?: string;
            };
            if (evt.type === 'meta') {
              if (evt.model) usedModel = evt.model;
              if (evt.threadId) setDiscussThreadId(evt.threadId);
            } else if (evt.type === 'citations' && Array.isArray(evt.citations)) {
              accCitations = evt.citations;
            } else if (evt.type === 'delta' && typeof evt.text === 'string') {
              accText += evt.text;
              if (!rafPending) {
                rafPending = true;
                requestAnimationFrame(flushDelta);
              }
            } else if (evt.type === 'error' && evt.message) {
              throw new Error(evt.message);
            }
          } catch (innerErr) {
            if ((innerErr as Error).message && !rawJson.startsWith('{')) throw innerErr;
          }
        }
      }

      setDiscussTurns((prev) =>
        prev.map((t) =>
          t.id === asstId ? { ...t, content: accText || L(lang, '(No response)', '(Không có phản hồi)'), citations: accCitations, model: usedModel, streaming: false } : t,
        ),
      );
    } catch (err) {
      const aborted = (err as Error)?.name === 'AbortError';
      setDiscussTurns((prev) =>
        prev.map((t) =>
          t.id === asstId
            ? {
                ...t,
                streaming: false,
                error: aborted ? undefined : (err as Error).message,
                content: t.content || (aborted ? L(lang, '(Stopped)', '(Đã dừng)') : ''),
              }
            : t,
        ),
      );
    } finally {
      setDiscussStreaming(false);
      discussAbortRef.current = null;
    }
  }

  if (loadingProblem) {
    return (
      <div class="panel" style="padding: 28px; text-align: center;">
        <style id="dsa-ws-css">{SYNTAX_HIGHLIGHT_CSS + DSA_WS_CSS}</style>
        <p class="meta mono">{L(lang, 'Loading DSA problem…', 'Đang tải đề bài thuật toán…')}</p>
      </div>
    );
  }

  if (!problem) {
    return (
      <div class="panel" style="padding: 28px;">
        <style id="dsa-ws-css">{SYNTAX_HIGHLIGHT_CSS + DSA_WS_CSS}</style>
        <p class="meta">{loadError || L(lang, 'DSA problem not found.', 'Không tìm thấy bài toán.')}</p>
        <a href="/problems" class="btn btn-sm" style="margin-top: 10px;">
          {L(lang, '← Back to Problems', '← Quay lại danh sách bài')}
        </a>
      </div>
    );
  }

  const hints = (lang === 'vi' ? problem.hintsVi : problem.hintsEn) ?? problem.hintsEn ?? [];
  const isGuest = typeof document !== 'undefined' && document.documentElement.dataset.guest === '1';
  const activeLeftTab =
    !isGuest && mobileTab === 'discuss'
      ? 'discuss'
      : !isGuest && mobileTab === 'grade'
        ? 'grade'
        : mobileTab === 'problem'
          ? leftTab
          : leftTab;
  const gridStyle = `grid-template-columns: ${splitPct}fr 6px ${100 - splitPct}fr`;

  return (
    <div
      ref={splitBoxRef}
      class={`dsa-ws${draggingSplit ? ' is-dragging' : ''}`}
      data-mtab={mobileTab}
      style={gridStyle}
    >
      <style id="dsa-ws-css">{SYNTAX_HIGHLIGHT_CSS + DSA_WS_CSS}</style>

      {/* Mobile 5-way Unified Segmented Switcher (< 1024px) */}
      <div class="tabs dsa-mobile-tabs" role="tablist" aria-label={L(lang, 'Workspace view', 'Chế độ hiển thị')}>
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === 'problem'}
          onClick={() => {
            setMobileTab('problem');
            setLeftTab('problem');
          }}
        >
          {L(lang, 'Problem', 'Đề bài')}
        </button>
        <button type="button" role="tab" aria-selected={mobileTab === 'code'} onClick={() => setMobileTab('code')}>
          {L(lang, 'Code', 'Code')}
        </button>
        <button type="button" role="tab" aria-selected={mobileTab === 'result'} onClick={() => setMobileTab('result')}>
          {L(lang, 'Result', 'Kết quả')}
        </button>
        {!isGuest && (
          <>
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === 'grade'}
              onClick={() => {
                setMobileTab('grade');
                setLeftTab('grade');
              }}
            >
              {L(lang, 'Grade', 'Chấm')}
              {gradeReport && <span class="mono" style="margin-left: 3px; opacity: 0.82;">{gradeReport.totalScore}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === 'discuss'}
              onClick={() => {
                setMobileTab('discuss');
                setLeftTab('discuss');
              }}
            >
              {L(lang, 'Discuss', 'Hỏi AI')}
            </button>
          </>
        )}
      </div>

      {/* LEFT PANE: Problem | Grade | Discuss */}
      <section class="dsa-pane-left" aria-label={L(lang, 'Problem & Evaluation', 'Đề bài & Đánh giá')}>
        <div class="dsa-card">
          <div class="dsa-head-bar dsa-left-head">
            <div class="tabs dsa-left-tabs" role="tablist" aria-label={L(lang, 'Problem tabs', 'Thẻ đề bài')}>
              <button
                type="button"
                role="tab"
                aria-selected={activeLeftTab === 'problem'}
                onClick={() => {
                  setLeftTab('problem');
                  setMobileTab('problem');
                }}
              >
                {L(lang, 'Problem', 'Đề bài')}
              </button>
              {!isGuest && (
                <>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeLeftTab === 'grade'}
                    onClick={() => {
                      setLeftTab('grade');
                      setMobileTab('grade');
                    }}
                  >
                    {L(lang, 'Grade', 'Chấm điểm')}
                    {gradeReport && <span class="mono" style="margin-left: 5px; opacity: 0.8;">{gradeReport.totalScore}</span>}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeLeftTab === 'discuss'}
                    onClick={() => {
                      setLeftTab('discuss');
                      setMobileTab('discuss');
                    }}
                  >
                    {L(lang, 'Discuss', 'Thảo luận AI')}
                  </button>
                </>
              )}
            </div>

            <div style="display: flex; align-items: center; gap: 4px;">
              {problem.number > 1 && (
                <a
                  href={buildNeighborHref(problem.number - 1)}
                  class="icon-btn bordered"
                  title={L(lang, `Previous (#${problem.number - 1})`, `Bài trước (#${problem.number - 1})`)}
                  aria-label={L(lang, 'Previous problem', 'Bài trước')}
                >
                  <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('caret-left') }} />
                </a>
              )}
              <span class="mono meta" style="font-size: 12px; padding: 0 4px;">
                #{String(problem.number).padStart(3, '0')}/200
              </span>
              {problem.number < 200 && (
                <a
                  href={buildNeighborHref(problem.number + 1)}
                  class="icon-btn bordered"
                  title={L(lang, `Next (#${problem.number + 1})`, `Bài tiếp (#${problem.number + 1})`)}
                  aria-label={L(lang, 'Next problem', 'Bài tiếp')}
                >
                  <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('caret-right') }} />
                </a>
              )}
            </div>
          </div>

          <div class="dsa-left-body">
            {activeLeftTab === 'problem' && (
              <>
                <div class="dsa-title-row">
                  <h1 class="dsa-prob-title">
                    {problem.number}. {L(lang, problem.title, problem.titleVi || problem.title)}
                  </h1>
                </div>

                <div class="dsa-badges">
                  <span class={`dsa-pill diff-${problem.difficulty}`}>{formatDiffLabel(problem.difficulty, lang)}</span>
                  <span class="dsa-pill">{L(lang, problem.topic, problem.topicVi || problem.topic)}</span>
                  <span class="dsa-pill mono">{problem.timeLimitMs} ms</span>
                  <span class="dsa-pill mono">{problem.memoryLimitMb} MB</span>
                  {progress?.status === 'solved' && (
                    <span class="dsa-pill status-solved">
                      ✓ {L(lang, 'Solved', 'Đã giải')}
                      {progress.bestRuntimeMs != null ? ` · ${progress.bestRuntimeMs}ms` : ''}
                    </span>
                  )}
                </div>

                <div
                  class="dsa-prose"
                  dangerouslySetInnerHTML={{
                    __html: formatStatementHtml(L(lang, problem.statementEn, problem.statementVi || problem.statementEn)),
                  }}
                />

                <div>
                  <p class="dsa-sec-label">{L(lang, 'Input Format', 'Định dạng Đầu vào (`stdin`)')}</p>
                  <div class="dsa-io-box">{L(lang, problem.inputFormatEn, problem.inputFormatVi || problem.inputFormatEn)}</div>
                </div>

                <div>
                  <p class="dsa-sec-label">{L(lang, 'Output Format', 'Định dạng Đầu ra (`stdout`)')}</p>
                  <div class="dsa-io-box">{L(lang, problem.outputFormatEn, problem.outputFormatVi || problem.outputFormatEn)}</div>
                </div>

                <div>
                  <p class="dsa-sec-label">{L(lang, 'Constraints', 'Ràng buộc')}</p>
                  <pre class="dsa-pre mono" style="margin: 0;">{problem.constraints}</pre>
                </div>

                {(problem.examples ?? []).map((ex, idx) => {
                  const expl = L(lang, ex.explanationEn ?? '', ex.explanationVi ?? ex.explanationEn ?? '');
                  return (
                    <div key={idx} class="dsa-io-box">
                      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                        <strong style="font-size: 12.5px;">
                          {L(lang, `Sample ${idx + 1}`, `Ví dụ ${idx + 1}`)}
                        </strong>
                        <div style="display: flex; gap: 6px;">
                          <button
                            type="button"
                            class="btn btn-ghost btn-sm mono"
                            onClick={() => void copyText(ex.input, `ex-${idx}`)}
                          >
                            {copiedKey === `ex-${idx}` ? L(lang, 'Copied', 'Đã chép') : L(lang, 'Copy in', 'Chép input')}
                          </button>
                          <button
                            type="button"
                            class="btn btn-ghost btn-sm mono"
                            onClick={() => {
                              setCustomStdin(ex.input);
                              setConsoleTab('custom');
                              setMobileTab('result');
                            }}
                          >
                            {L(lang, 'Use in Custom', 'Nạp thử')}
                          </button>
                        </div>
                      </div>

                      <div class="dsa-ex-grid">
                        <div>
                          <span class="meta mono" style="font-size: 11px;">stdin</span>
                          <pre class="dsa-pre mono">{ex.input.replace(/\n$/, '')}</pre>
                        </div>
                        <div>
                          <span class="meta mono" style="font-size: 11px;">stdout</span>
                          <pre class="dsa-pre mono">{ex.output.replace(/\n$/, '')}</pre>
                        </div>
                      </div>

                      {expl && (
                        <p class="meta" style="margin: 8px 0 0; font-size: 12.5px; line-height: 1.5;">
                          {expl}
                        </p>
                      )}
                    </div>
                  );
                })}

                {/* Progressive Hints & Target Complexity */}
                <div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding-top: 4px;">
                  {revealedHints < hints.length && (
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() => setRevealedHints((n) => Math.min(hints.length, n + 1))}
                    >
                      {L(lang, `Reveal Hint (${revealedHints + 1}/${hints.length})`, `Xem gợi ý (${revealedHints + 1}/${hints.length})`)}
                    </button>
                  )}
                  {problem.targetComplexity?.time && (
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      onClick={() => setShowComplexity((v) => !v)}
                    >
                      {showComplexity
                        ? L(lang, 'Hide Target Complexity', 'Ẩn độ phức tạp mục tiêu')
                        : L(lang, 'Target Complexity', 'Độ phức tạp mục tiêu')}
                    </button>
                  )}
                  {problem.sourceRef?.sourceId && (
                    <a href={`/source/${problem.sourceRef.sourceId}`} class="btn btn-ghost btn-sm">
                      {L(lang, 'Library Reference ↗', 'Tài liệu Thư viện ↗')}
                    </a>
                  )}
                </div>

                {hints.slice(0, revealedHints).map((h, i) => (
                  <div key={i} class="dsa-io-box">
                    <span class="dsa-sec-label" style="display: block; margin: 0 0 4px;">
                      {L(lang, `Hint ${i + 1}`, `Gợi ý ${i + 1}`)}
                    </span>
                    <div style="font-size: 13px; line-height: 1.52;">{h}</div>
                  </div>
                ))}

                {showComplexity && problem.targetComplexity && (
                  <div class="dsa-io-box mono" style="font-size: 12.5px;">
                    <strong>{L(lang, 'Optimal Bound', 'Độ phức tạp tối ưu')}:</strong>{' '}
                    {L(lang, 'Time', 'Thời gian')} {problem.targetComplexity.time ?? '—'} ·{' '}
                    {L(lang, 'Space', 'Bộ nhớ')} {problem.targetComplexity.space ?? '—'}
                  </div>
                )}
              </>
            )}

            {activeLeftTab === 'grade' && (
              <div style="display: flex; flex-direction: column; gap: 14px;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;">
                  <div>
                    <h2 style="margin: 0; font-size: 1rem;">
                      {L(lang, 'Blind Staff Rubric Scorecard', 'Bảng chấm điểm Rubric độc lập')}
                    </h2>
                    <p class="meta" style="margin: 2px 0 0; font-size: 12.5px;">
                      {L(
                        lang,
                        'Evaluates your current editor code strictly against problem constraints & optimal complexity.',
                        'Chấm trực tiếp mã nguồn hiện tại theo độ đúng đắn, độ phức tạp tối ưu và an toàn biên.',
                      )}
                    </p>
                  </div>
                  <button type="button" class="btn btn-primary btn-sm" disabled={grading} onClick={() => void handleGrade()}>
                    {grading
                      ? L(lang, 'Grading…', 'Đang chấm…')
                      : gradeReport
                        ? L(lang, 'Re-grade Code', 'Chấm lại mã')
                        : L(lang, 'Grade Solution', 'Chấm điểm bài làm')}
                  </button>
                </div>

                {gradeError && (
                  <div class="dsa-verdict-banner is-err">
                    <span>{gradeError}</span>
                  </div>
                )}

                {!gradeReport && !grading && (
                  <div class="dsa-io-box">
                    <p class="meta" style="margin: 0;">
                      {L(
                        lang,
                        'Implement your solution in C++20, Python 3, or Java 21, run/submit against testcases, then click "Grade Solution" for a 4-dimension /100 review.',
                        'Hãy viết lời giải bằng C++20, Python 3 hoặc Java 21, chạy kiểm tra rồi nhấn "Chấm điểm bài làm" để nhận đánh giá 4 tiêu chí trên thang 100.',
                      )}
                    </p>
                  </div>
                )}

                {gradeReport && (
                  <>
                    <div class={`dsa-verdict-banner ${gradeReport.totalScore >= 65 ? 'is-ok' : gradeReport.totalScore === 0 ? 'is-err' : ''}`}>
                      <div style="display: flex; align-items: baseline; gap: 10px;">
                        <span class="mono" style="font-size: 1.65rem; font-weight: 700;">
                          {gradeReport.totalScore}
                          <span style="font-size: 0.95rem; font-weight: 400; opacity: 0.7;">/100</span>
                        </span>
                        <span class="dsa-pill">{gradeReport.verdict}</span>
                      </div>
                      {gradeReport.model && <span class="meta mono" style="font-size: 11px;">{gradeReport.model}</span>}
                    </div>

                    {gradeReport.summary && (
                      <p style="margin: 0; font-size: 13.5px; line-height: 1.58;">{gradeReport.summary}</p>
                    )}

                    <div style="display: flex; flex-direction: column; gap: 10px;">
                      {(gradeReport.dimensions ?? []).map((d, idx) => {
                        const pct = d.maxScore > 0 ? Math.min(100, Math.round((d.score / d.maxScore) * 100)) : 0;
                        return (
                          <div key={idx} class="dsa-io-box">
                            <div style="display: flex; justify-content: space-between; gap: 8px; font-size: 12.5px; font-weight: 600;">
                              <span>{d.name}</span>
                              <span class="mono">
                                {d.score}/{d.maxScore}
                              </span>
                            </div>
                            <div class="dsa-dim-bar">
                              <div class="dsa-dim-fill" style={`width: ${pct}%`} />
                            </div>
                            {d.feedback && <p class="meta" style="margin: 4px 0 0; font-size: 12.5px;">{d.feedback}</p>}
                          </div>
                        );
                      })}
                    </div>

                    {gradeReport.strengths?.length > 0 && (
                      <div>
                        <p class="dsa-sec-label">{L(lang, 'Strengths', 'Điểm mạnh')}</p>
                        <ul style="margin: 4px 0 0; padding-left: 18px; font-size: 13px; line-height: 1.55;">
                          {gradeReport.strengths.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {gradeReport.flaws?.length > 0 && (
                      <div>
                        <p class="dsa-sec-label">{L(lang, 'Gaps & Flaws', 'Điểm hổng & Lỗi tiềm ẩn')}</p>
                        <ul style="margin: 4px 0 0; padding-left: 18px; font-size: 13px; line-height: 1.55;">
                          {gradeReport.flaws.map((f, i) => (
                            <li key={i}>{f}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {gradeReport.fixes?.length > 0 && (
                      <div>
                        <p class="dsa-sec-label">{L(lang, 'Concrete Fixes', 'Hướng khắc phục cụ thể')}</p>
                        <ul style="margin: 4px 0 0; padding-left: 18px; font-size: 13px; line-height: 1.55;">
                          {gradeReport.fixes.map((fx, i) => (
                            <li key={i}>{fx}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {activeLeftTab === 'discuss' && (
              <div style="display: flex; flex-direction: column; gap: 10px; flex: 1;">
                <div style="display: flex; flex-wrap: wrap; gap: 6px; align-items: center; justify-content: space-between;">
                  <div style="display: flex; flex-wrap: wrap; gap: 6px;">
                    {[
                      {
                        en: 'Give a non-spoiler hint',
                        vi: 'Gợi ý hướng tiếp cận không lộ code',
                      },
                      {
                        en: 'Analyze my time & space complexity',
                        vi: 'Phân tích độ phức tạp code hiện tại',
                      },
                      {
                        en: 'Why could my code fail edge cases?',
                        vi: 'Tìm test biên dễ làm sai code hiện tại',
                      },
                    ].map((chip, idx) => (
                      <button
                        key={idx}
                        type="button"
                        class="btn btn-sm"
                        disabled={discussStreaming}
                        onClick={() => void sendDiscussMessage(L(lang, chip.en, chip.vi))}
                      >
                        {L(lang, chip.en, chip.vi)}
                      </button>
                    ))}
                  </div>
                  {discussTurns.length > 0 && !discussStreaming && (
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      onClick={() => {
                        setDiscussTurns([]);
                        setDiscussThreadId(null);
                      }}
                    >
                      {L(lang, 'Clear', 'Xóa hội thoại')}
                    </button>
                  )}
                </div>

                <div class="dsa-discuss-log">
                  {discussTurns.length === 0 && (
                    <div class="dsa-io-box">
                      <p class="meta" style="margin: 0;">
                        {L(
                          lang,
                          'Ask about invariants, complexity bounds, or why a testcase failed—your live problem, code, language, and latest verdict are attached automatically.',
                          'Trao đổi về bất biến thuật toán, độ phức tạp hoặc nguyên nhân sai test—đề bài, mã nguồn đang gõ và kết quả chấm gần nhất được đính kèm tự động.',
                        )}
                      </p>
                    </div>
                  )}

                  {discussTurns.map((turn) => (
                    <div key={turn.id} class={`dsa-msg role-${turn.role}`}>
                      {turn.role === 'user' ? (
                        <div style="white-space: pre-wrap;">{turn.content}</div>
                      ) : (
                        <>
                          {turn.content ? (
                            <div
                              class="prose ai-prose"
                              dangerouslySetInnerHTML={{ __html: renderAiMarkdown(turn.content, turn.citations) }}
                            />
                          ) : turn.streaming ? (
                            <span class="meta mono">{L(lang, 'Thinking…', 'Đang suy nghĩ…')}</span>
                          ) : null}
                          {turn.error && <p style="color: var(--danger); margin: 6px 0 0; font-size: 12.5px;">{turn.error}</p>}
                          {turn.citations.length > 0 && (
                            <details class="ai-sources" style="margin-top: 8px; font-size: 12px;">
                              <summary class="mono meta" style="cursor: pointer;">
                                {L(lang, `Sources · ${turn.citations.length}`, `Nguồn · ${turn.citations.length}`)}
                              </summary>
                              <ul style="margin: 6px 0 0; padding-left: 18px;">
                                {turn.citations.map((c) => (
                                  <li key={c.index}>
                                    <a href={c.href} target={c.external ? '_blank' : undefined} rel={c.external ? 'noopener noreferrer' : undefined}>
                                      [{c.index}] {c.sourceTitle || c.title}
                                    </a>
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                          {turn.model && !turn.streaming && (
                            <div class="meta mono" style="margin-top: 6px; font-size: 11px; opacity: 0.72;">
                              {turn.model}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>

                <form
                  class="dsa-discuss-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendDiscussMessage();
                  }}
                >
                  <textarea
                    class="dsa-discuss-input"
                    rows={2}
                    value={discussInput}
                    onInput={(e) => setDiscussInput((e.target as HTMLTextAreaElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void sendDiscussMessage();
                      }
                    }}
                    placeholder={L(lang, 'Ask AI tutor about your approach or bug…', 'Hỏi trợ giảng AI về hướng giải hoặc lỗi sai…')}
                  />
                  {discussStreaming ? (
                    <button type="button" class="btn btn-sm" onClick={() => discussAbortRef.current?.abort()}>
                      {L(lang, 'Stop', 'Dừng')}
                    </button>
                  ) : (
                    <button type="submit" class="btn btn-primary btn-sm" disabled={!discussInput.trim()}>
                      {L(lang, 'Send', 'Gửi')}
                    </button>
                  )}
                </form>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Desktop Draggable Resizer */}
      <div
        class="practice-resizer"
        role="separator"
        aria-orientation="vertical"
        title={L(lang, 'Drag to resize panes', 'Kéo để chỉnh độ rộng hai khung')}
        onPointerDown={(e) => {
          e.preventDefault();
          setDraggingSplit(true);
        }}
      />

      {/* RIGHT PANE: C++20 | Python 3 | Java 21 Editor + Test Console */}
      <section class="dsa-pane-right" aria-label={L(lang, 'Code Editor & Judge Console', 'Trình soạn mã & Khung chấm test')}>
        <div class="dsa-card">
          {/* Editor Toolbar */}
          <div class="dsa-head-bar dsa-editor-head">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <label class="sr-only" for="dsa-lang-sel">
                {L(lang, 'Language', 'Ngôn ngữ')}
              </label>
              <select
                id="dsa-lang-sel"
                class="dsa-lang-select mono"
                value={codeLang}
                onChange={(e) => selectLanguage((e.target as HTMLSelectElement).value as DsaCodeLang)}
              >
                {LANG_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <button type="button" class="btn btn-ghost btn-sm" onClick={() => void copyText(currentCode, 'code')}>
                {copiedKey === 'code' ? L(lang, 'Copied', 'Đã chép') : L(lang, 'Copy', 'Sao chép')}
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                title={L(lang, 'Restore starter template', 'Khôi phục mã khung ban đầu')}
                onClick={resetStarterCode}
              >
                {L(lang, 'Reset', 'Đặt lại')}
              </button>
            </div>

            <div class="dsa-hide-mobile" style="display: flex; align-items: center; gap: 8px;">
              <button
                type="button"
                class="btn btn-sm"
                disabled={running || submitting}
                title={L(lang, 'Run sample / custom input (Ctrl+Enter)', 'Chạy thử test mẫu / tùy chỉnh (Ctrl+Enter)')}
                onClick={() => void handleRun()}
              >
                {running ? L(lang, 'Running…', 'Đang chạy…') : L(lang, 'Run', 'Chạy thử')}
              </button>
              <button
                type="button"
                class="btn btn-primary btn-sm"
                disabled={running || submitting}
                title={L(lang, 'Judge against all hidden tests (Ctrl+Shift+Enter)', 'Nộp chấm toàn bộ test ẩn (Ctrl+Shift+Enter)')}
                onClick={() => void handleSubmit()}
              >
                {submitting ? L(lang, 'Judging…', 'Đang chấm…') : L(lang, 'Submit', 'Nộp bài')}
              </button>
            </div>
          </div>

          {/* Line-numbered + Syntax-Highlighted Code Editor */}
          <div class="dsa-editor-wrap">
            <div ref={gutterRef} class="dsa-gutter mono" aria-hidden="true">
              {Array.from({ length: lineCount }, (_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
            <div class="dsa-editor-stage">
              <pre ref={hlRef} class="dsa-code-hl mono" aria-hidden="true">
                <code dangerouslySetInnerHTML={{ __html: highlightedCodeHtml }} />
              </pre>
              <textarea
                ref={editorRef}
                class="dsa-code-ta mono"
                value={currentCode}
                onInput={(e) => updateCode((e.target as HTMLTextAreaElement).value)}
                onKeyDown={handleEditorKeyDown}
                onScroll={(e) => {
                  const ta = e.currentTarget as HTMLTextAreaElement;
                  if (gutterRef.current) gutterRef.current.scrollTop = ta.scrollTop;
                  if (hlRef.current) {
                    hlRef.current.scrollTop = ta.scrollTop;
                    hlRef.current.scrollLeft = ta.scrollLeft;
                  }
                }}
                spellcheck={false}
                autocapitalize="off"
                autocomplete="off"
                autocorrect="off"
                aria-label={L(lang, 'Solution source code', 'Mã nguồn lời giải')}
              />
            </div>
          </div>

          {/* Bottom Console: Sample Cases | Custom Input | Verdict | History */}
          <div class="dsa-console">
            <div class="dsa-head-bar" style="padding: 8px 14px;">
              <div class="tabs" role="tablist" aria-label={L(lang, 'Judge console', 'Bảng kết quả chạy')}>
                <button type="button" role="tab" aria-selected={consoleTab === 'samples'} onClick={() => setConsoleTab('samples')}>
                  {L(lang, 'Sample Cases', 'Test mẫu')}
                </button>
                <button type="button" role="tab" aria-selected={consoleTab === 'custom'} onClick={() => setConsoleTab('custom')}>
                  {L(lang, 'Custom Input', 'Tự nhập test')}
                </button>
                <button type="button" role="tab" aria-selected={consoleTab === 'verdict'} onClick={() => setConsoleTab('verdict')}>
                  {L(lang, 'Verdict', 'Kết quả nộp')}
                </button>
                {submissions.length > 0 && (
                  <button type="button" role="tab" aria-selected={consoleTab === 'history'} onClick={() => setConsoleTab('history')}>
                    {L(lang, `History (${submissions.length})`, `Lịch sử (${submissions.length})`)}
                  </button>
                )}
              </div>

              <span class="meta mono dsa-hide-mobile" style="font-size: 11px;">
                Ctrl+Enter {L(lang, 'Run', 'Chạy')} · Ctrl+Shift+Enter {L(lang, 'Submit', 'Nộp')}
              </span>
            </div>

            <div class="dsa-console-body">
              {consoleTab === 'samples' && (
                <>
                  {!runResult || runResult.custom ? (
                    <div style="display: flex; flex-direction: column; gap: 8px;">
                      <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                        {(problem.examples ?? []).map((_, idx) => (
                          <button
                            key={idx}
                            type="button"
                            class={`btn btn-sm${activeCaseIdx === idx ? ' btn-primary' : ''}`}
                            onClick={() => setActiveCaseIdx(idx)}
                          >
                            {L(lang, `Case ${idx + 1}`, `Test ${idx + 1}`)}
                          </button>
                        ))}
                      </div>
                      {problem.examples?.[activeCaseIdx] && (
                        <div class="dsa-ex-grid">
                          <div>
                            <span class="meta mono" style="font-size: 11px;">stdin</span>
                            <pre class="dsa-pre mono">{problem.examples[activeCaseIdx]!.input.replace(/\n$/, '')}</pre>
                          </div>
                          <div>
                            <span class="meta mono" style="font-size: 11px;">{L(lang, 'Expected stdout', 'Kết quả chuẩn')}</span>
                            <pre class="dsa-pre mono">{problem.examples[activeCaseIdx]!.output.replace(/\n$/, '')}</pre>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div style="display: flex; flex-direction: column; gap: 10px;">
                      <div class={`dsa-verdict-banner ${runResult.ok ? 'is-ok' : 'is-err'}`}>
                        <strong>
                          {runResult.ok
                            ? L(lang, `All Sample Cases Passed (${runResult.passedCount}/${runResult.totalCount})`, `Đạt toàn bộ test mẫu (${runResult.passedCount}/${runResult.totalCount})`)
                            : runResult.status === 'compile_error'
                              ? L(lang, 'Compilation Error', 'Lỗi biên dịch')
                              : L(lang, `Sample Check: ${runResult.passedCount ?? 0}/${runResult.totalCount ?? 0} Passed`, `Test mẫu: đạt ${runResult.passedCount ?? 0}/${runResult.totalCount ?? 0}`)}
                        </strong>
                        {runResult.runtimeMs != null && <span class="mono meta">{Math.round(runResult.runtimeMs)} ms</span>}
                      </div>

                      {(runResult.compileOutput || runResult.error) && (
                        <pre class="dsa-pre mono" style="color: var(--danger);">{runResult.compileOutput || runResult.error}</pre>
                      )}

                      {Array.isArray(runResult.cases) && runResult.cases.length > 0 && (
                        <>
                          <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                            {runResult.cases.map((c, idx) => (
                              <button
                                key={idx}
                                type="button"
                                class={`btn btn-sm mono${activeCaseIdx === idx ? ' btn-primary' : ''}`}
                                onClick={() => setActiveCaseIdx(idx)}
                              >
                                {c.passed ? '✓' : '✗'} {L(lang, `Case ${idx + 1}`, `Test ${idx + 1}`)}
                                {c.timeMs != null ? ` (${Math.round(c.timeMs)}ms)` : ''}
                              </button>
                            ))}
                          </div>

                          {runResult.cases[activeCaseIdx] && (
                            <div class="dsa-ex-grid">
                              <div>
                                <span class="meta mono" style="font-size: 11px;">{L(lang, 'Your stdout', 'Đầu ra code')}</span>
                                <pre class="dsa-pre mono">
                                  {runResult.cases[activeCaseIdx]!.error || runResult.cases[activeCaseIdx]!.actual || L(lang, '(empty)', '(trống)')}
                                </pre>
                              </div>
                              <div>
                                <span class="meta mono" style="font-size: 11px;">{L(lang, 'Expected stdout', 'Đầu ra chuẩn')}</span>
                                <pre class="dsa-pre mono">{runResult.cases[activeCaseIdx]!.expected ?? ''}</pre>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </>
              )}

              {consoleTab === 'custom' && (
                <div style="display: flex; flex-direction: column; gap: 8px;">
                  <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <span class="meta mono" style="font-size: 11.5px;">{L(lang, 'Custom stdin', 'Dữ liệu đầu vào tùy chỉnh (`stdin`)')}</span>
                    <button type="button" class="btn btn-sm" disabled={running || submitting} onClick={() => void handleRun(true)}>
                      {running ? L(lang, 'Running…', 'Đang chạy…') : L(lang, 'Run Custom Input', 'Chạy dữ liệu này')}
                    </button>
                  </div>
                  <textarea
                    class="dsa-pre mono"
                    rows={4}
                    style="width: 100%; resize: vertical;"
                    value={customStdin}
                    onInput={(e) => setCustomStdin((e.target as HTMLTextAreaElement).value)}
                    placeholder={L(lang, 'Enter custom stdin…', 'Nhập dữ liệu stdin thử nghiệm…')}
                  />
                  {runResult?.custom && (
                    <div>
                      <span class="meta mono" style="font-size: 11px;">
                        stdout {runResult.runtimeMs != null ? `· ${Math.round(runResult.runtimeMs)} ms` : ''}
                      </span>
                      <pre class="dsa-pre mono">
                        {runResult.compileOutput || runResult.stderr || runResult.cases?.[0]?.actual || runResult.error || L(lang, '(empty stdout)', '(đầu ra trống)')}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {consoleTab === 'verdict' && (
                <>
                  {submitting && (
                    <p class="meta mono">{L(lang, 'Compiling & running against full hidden test suite…', 'Đang biên dịch và chấm trên toàn bộ bộ test ẩn…')}</p>
                  )}

                  {!submitting && !submitResult && (
                    <p class="meta">
                      {L(
                        lang,
                        'Click Submit to judge your solution against all public + hidden edge/stress testcases.',
                        'Nhấn "Nộp bài" để chấm mã nguồn trên toàn bộ các test mẫu lẫn bộ test ẩn & biên.',
                      )}
                    </p>
                  )}

                  {!submitting && submitResult && (
                    <div style="display: flex; flex-direction: column; gap: 10px;">
                      <div class={`dsa-verdict-banner ${submitResult.ok ? 'is-ok' : 'is-err'}`}>
                        <div>
                          <strong style="font-size: 14.5px;">
                            {submitResult.ok ? `✓ ${submitResult.verdict}` : `✗ ${submitResult.verdict}`}
                          </strong>
                          <span class="mono meta" style="margin-left: 10px;">
                            {submitResult.passedCount}/{submitResult.totalCount} {L(lang, 'testcases', 'test')}
                          </span>
                        </div>
                        <div class="mono meta" style="font-size: 12px;">
                          {submitResult.runtimeMs != null ? `${Math.round(submitResult.runtimeMs)} ms` : ''}
                          {submitResult.memoryKb != null ? ` · ${(submitResult.memoryKb / 1024).toFixed(1)} MB` : ''}
                        </div>
                      </div>

                      {(submitResult.compileOutput || submitResult.error) && (
                        <pre class="dsa-pre mono" style="color: var(--danger);">{submitResult.compileOutput || submitResult.error}</pre>
                      )}

                      {submitResult.failedCase && (
                        <div class="dsa-io-box">
                          <strong class="mono" style="font-size: 12px;">
                            {L(
                              lang,
                              `First Failed Testcase #${submitResult.failedCase.index}${submitResult.failedCase.isHidden ? ' (Hidden)' : ' (Sample)'}`,
                              `Test sai đầu tiên #${submitResult.failedCase.index}${submitResult.failedCase.isHidden ? ' (Test ẩn)' : ' (Test mẫu)'}`,
                            )}
                          </strong>
                          {submitResult.failedCase.error && (
                            <pre class="dsa-pre mono" style="color: var(--danger);">{submitResult.failedCase.error}</pre>
                          )}
                          <div class="dsa-ex-grid" style="margin-top: 6px;">
                            <div>
                              <span class="meta mono" style="font-size: 11px;">stdin</span>
                              <pre class="dsa-pre mono">{submitResult.failedCase.inputPreview}</pre>
                            </div>
                            <div>
                              <span class="meta mono" style="font-size: 11px;">
                                {L(lang, 'Actual vs Expected', 'Đầu ra vs Chuẩn')}
                              </span>
                              <pre class="dsa-pre mono">
                                {`${L(lang, 'Actual', 'Ra')}: ${submitResult.failedCase.actualPreview || '(empty)'}\n${L(lang, 'Expected', 'Chuẩn')}: ${submitResult.failedCase.expectedPreview}`}
                              </pre>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {consoleTab === 'history' && (
                <div style="display: flex; flex-direction: column; gap: 6px;">
                  {submissions.map((sub) => {
                    const expanded = previewSubId === sub.id;
                    return (
                      <div key={sub.id} class="dsa-io-box" style="display: flex; flex-direction: column; gap: 6px;">
                        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                            <strong style={`color: ${sub.verdict === 'Accepted' ? 'var(--ok, #16a34a)' : 'var(--danger, #dc2626)'}; font-size: 12.5px;`}>
                              {sub.verdict}
                            </strong>
                            <span class="dsa-pill mono">{sub.language}</span>
                            <span class="mono meta" style="font-size: 12px;">
                              {sub.passedCount}/{sub.totalCount}
                              {sub.runtimeMs != null ? ` · ${Math.round(sub.runtimeMs)}ms` : ''}
                            </span>
                          </div>
                          <div style="display: flex; gap: 6px;">
                            <button
                              type="button"
                              class="btn btn-ghost btn-sm"
                              onClick={() => setPreviewSubId(expanded ? null : sub.id)}
                            >
                              {expanded ? L(lang, 'Hide', 'Ẩn mã') : L(lang, 'Preview', 'Xem mã')}
                            </button>
                            <button
                              type="button"
                              class="btn btn-ghost btn-sm"
                              onClick={() => {
                                if (isCodeLang(sub.language)) {
                                  selectLanguage(sub.language);
                                  setCodeByLang((prev) => ({ ...prev, [sub.language]: sub.code }));
                                  writeLocalDraft(problem.id, sub.language, sub.code);
                                  setMobileTab('code');
                                }
                              }}
                            >
                              {L(lang, 'Load Code', 'Nạp lại mã')}
                            </button>
                          </div>
                        </div>
                        {expanded && (
                          <pre class="dsa-pre mono" style="margin: 2px 0 0; max-height: 220px;">
                            <code dangerouslySetInnerHTML={{ __html: highlightCodeHtml(sub.code, sub.language) }} />
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Sticky Mobile Action Bar (< 1024px) */}
      <div class="dsa-mobile-bar">
        <button type="button" class="btn" disabled={running || submitting} onClick={() => void handleRun()}>
          {running ? L(lang, 'Running…', 'Đang chạy…') : L(lang, 'Run', 'Chạy thử')}
        </button>
        <button type="button" class="btn btn-primary" disabled={running || submitting} onClick={() => void handleSubmit()}>
          {submitting ? L(lang, 'Judging…', 'Đang chấm…') : L(lang, 'Submit', 'Nộp bài')}
        </button>
      </div>
    </div>
  );
}

export default DsaWorkspace;

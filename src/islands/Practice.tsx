import { useEffect, useRef, useState } from 'preact/hooks';
import { iconBody } from '../components/icons';
import { renderAiMarkdown } from './client/ai-markdown';
import { getLang, L, t, useLang, type Lang } from './client/i18n';
import { createSaver, type Saver } from './client/saver';
import { toast } from './client/toast';

type GradeName = 'again' | 'hard' | 'good' | 'easy';
interface Grade {
  grade: GradeName;
  at: string;
}
interface State {
  answer: string;
  revealed: number;
  history: Grade[];
  nextReviewAt: string | null;
  status: 'new' | 'attempted' | 'solid';
  updatedAt: string | null;
  rev: number | null;
}
interface Props {
  id: string;
  title?: string;
  promptHtml: string;
  sections: { heading: string; html: string }[];
  initial: State;
}
type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';
type WorkspaceMode = 'canvas' | 'notes' | 'grade' | 'discuss';

interface WorkspacePayload {
  v: 2;
  notes: string;
  elements: unknown[];
  files: Record<string, unknown>;
  summary: string;
}

interface RubricDimension {
  name: string;
  score: number;
  maxScore: number;
  feedback: string;
}

interface ProblemGradeReport {
  totalScore: number;
  verdict: string;
  summary: string;
  dimensions: RubricDimension[];
  strengths: string[];
  flaws: string[];
  fixes: string[];
  model?: string;
  createdAt?: string;
}

interface DiscussTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model?: string;
}

export interface LearnPracticeState {
  problemId: string;
  title: string;
  promptText: string;
  revealedHeadings: string[];
  diagramSummary: string;
  notes: string;
}

declare global {
  interface Window {
    __learnPracticeState?: () => LearnPracticeState;
  }
}

interface RawExcalidrawEl {
  id?: string;
  type?: string;
  isDeleted?: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  text?: string;
  originalText?: string;
  label?: { text?: string };
  containerId?: string | null;
  boundElements?: { id?: string; type?: string }[] | null;
  startBinding?: { elementId?: string } | null;
  endBinding?: { elementId?: string } | null;
  startArrowhead?: string | null;
  endArrowhead?: string | null;
  points?: [number, number][];
}

const NODE_SHAPES = new Set(['rectangle', 'diamond', 'ellipse', 'frame', 'magicframe', 'image', 'iframe', 'embeddable']);

function cleanOneLine(s: string | undefined | null): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

function htmlToPlainText(html: string): string {
  if (!html) return '';
  if (typeof document !== 'undefined') {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    return (tmp.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  }
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Extracts a human-readable architecture graph (`Components: ...` + `Connections: A -> B`)
 * directly from Excalidraw scene elements so Blind Rubric Grading & AI Discuss see actual boxes, labels, and arrows.
 */
export function serializeExcalidrawTopology(elements: unknown[], fallbackSummary = ''): string {
  const active = (Array.isArray(elements) ? elements : []).filter(
    (e): e is RawExcalidrawEl => Boolean(e && typeof e === 'object' && !(e as RawExcalidrawEl).isDeleted),
  );

  if (active.length === 0) {
    const fb = fallbackSummary.trim();
    return fb && !/^\(Elements count:/i.test(fb) ? fb : '';
  }

  const byId = new Map<string, RawExcalidrawEl>();
  const containerTexts = new Map<string, string[]>();
  const standaloneTexts: RawExcalidrawEl[] = [];

  for (const el of active) {
    if (el.id) byId.set(el.id, el);
    if (el.type === 'text') {
      const val = cleanOneLine(el.originalText ?? el.text);
      if (!val) continue;
      if (el.containerId) {
        const list = containerTexts.get(el.containerId) ?? [];
        list.push(val);
        containerTexts.set(el.containerId, list);
      } else {
        standaloneTexts.push(el);
      }
    }
  }

  const consumedTextIds = new Set<string>();
  const shapes = active
    .filter((el) => el.type && NODE_SHAPES.has(el.type))
    .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0));

  const nodeNames = new Map<string, string>();
  const componentList: string[] = [];
  let unnamedIdx = 1;

  for (const sh of shapes) {
    const id = sh.id ?? `shape-${unnamedIdx}`;
    const parts: string[] = [];

    if (sh.id && containerTexts.has(sh.id)) {
      parts.push(...containerTexts.get(sh.id)!);
    }
    if (parts.length === 0 && Array.isArray(sh.boundElements)) {
      for (const b of sh.boundElements) {
        if (b?.type === 'text' && b.id) {
          const tEl = byId.get(b.id);
          const val = cleanOneLine(tEl?.originalText ?? tEl?.text);
          if (val) {
            parts.push(val);
            consumedTextIds.add(b.id);
          }
        }
      }
    }
    const inlineLabel = cleanOneLine(sh.label?.text ?? sh.text);
    if (inlineLabel && !parts.includes(inlineLabel)) parts.push(inlineLabel);

    if (parts.length === 0 && typeof sh.x === 'number' && typeof sh.y === 'number') {
      const w = sh.width ?? 120;
      const h = sh.height ?? 60;
      for (const tEl of standaloneTexts) {
        if (tEl.id && consumedTextIds.has(tEl.id)) continue;
        const tx = (tEl.x ?? 0) + (tEl.width ?? 0) / 2;
        const ty = (tEl.y ?? 0) + (tEl.height ?? 0) / 2;
        if (tx >= sh.x - 14 && tx <= sh.x + w + 14 && ty >= sh.y - 14 && ty <= sh.y + h + 14) {
          const val = cleanOneLine(tEl.originalText ?? tEl.text);
          if (val) {
            parts.push(val);
            if (tEl.id) consumedTextIds.add(tEl.id);
          }
        }
      }
    }

    const label = parts.join(' / ') || `${(sh.type ?? 'Node')[0]!.toUpperCase()}${(sh.type ?? 'node').slice(1)} #${unnamedIdx++}`;
    nodeNames.set(id, label);
    componentList.push(label);
  }

  const findNearestShapeId = (px: number, py: number): string | null => {
    let bestId: string | null = null;
    let bestDist = Infinity;
    const MARGIN = 40;
    for (const sh of shapes) {
      if (!sh.id || typeof sh.x !== 'number' || typeof sh.y !== 'number') continue;
      const w = sh.width ?? 120;
      const h = sh.height ?? 60;
      const dx = px < sh.x ? sh.x - px : px > sh.x + w ? px - (sh.x + w) : 0;
      const dy = py < sh.y ? sh.y - py : py > sh.y + h ? py - (sh.y + h) : 0;
      const dist = Math.hypot(dx, dy);
      if (dist <= MARGIN && dist < bestDist) {
        bestDist = dist;
        bestId = sh.id;
      }
    }
    return bestId;
  };

  const connections: string[] = [];
  for (const el of active) {
    if (el.type !== 'arrow' && el.type !== 'line') continue;
    let fromId = el.startBinding?.elementId ?? null;
    let toId = el.endBinding?.elementId ?? null;

    if ((!fromId || !toId) && typeof el.x === 'number' && typeof el.y === 'number' && Array.isArray(el.points) && el.points.length >= 2) {
      const pStart = el.points[0]!;
      const pEnd = el.points[el.points.length - 1]!;
      if (!fromId) fromId = findNearestShapeId(el.x + pStart[0], el.y + pStart[1]);
      if (!toId) toId = findNearestShapeId(el.x + pEnd[0], el.y + pEnd[1]);
    }

    if (!fromId && !toId) continue;
    const fromName = (fromId && nodeNames.get(fromId)) || (fromId ? cleanOneLine(byId.get(fromId)?.text) || fromId : '?');
    const toName = (toId && nodeNames.get(toId)) || (toId ? cleanOneLine(byId.get(toId)?.text) || toId : '?');
    if (fromName === toName && fromName !== '?') continue;

    const edgeLabels: string[] = [];
    if (el.id && containerTexts.has(el.id)) edgeLabels.push(...containerTexts.get(el.id)!);
    const inlineEdge = cleanOneLine(el.label?.text ?? el.text);
    if (inlineEdge && !edgeLabels.includes(inlineEdge)) edgeLabels.push(inlineEdge);

    const arrowOp = el.type === 'line' && !el.endArrowhead ? '---' : el.startArrowhead && el.endArrowhead ? '<->' : '->';
    const edgeStr = edgeLabels.length > 0 ? `${fromName} --[${edgeLabels.join(', ')}]--> ${toName}` : `${fromName} ${arrowOp} ${toName}`;
    if (!connections.includes(edgeStr)) connections.push(edgeStr);
  }

  const notesList: string[] = [];
  for (const tEl of standaloneTexts) {
    if (tEl.id && consumedTextIds.has(tEl.id)) continue;
    const val = cleanOneLine(tEl.originalText ?? tEl.text);
    if (val) notesList.push(val);
  }

  const lines: string[] = [];
  if (componentList.length > 0) lines.push(`Components (${componentList.length}): ${componentList.join(', ')}`);
  if (connections.length > 0) lines.push(`Connections (${connections.length}): ${connections.join('; ')}`);
  if (notesList.length > 0) lines.push(`Canvas labels: ${notesList.join(' | ')}`);

  if (lines.length > 0) return lines.join('\n');
  const fb = fallbackSummary.trim();
  return fb && !/^\(Elements count:/i.test(fb) ? fb : `Canvas elements: ${active.length}`;
}

const NOTES_SCAFFOLD = [
  'REQUIREMENTS & CONSTRAINTS\n- ',
  'CAPACITY & BACK-OF-ENVELOPE\n- ',
  'CORE APIS & DATA MODEL\n- ',
  'BOTTLENECKS & TRADE-OFFS\n- ',
].join('\n\n');

const GRADES: { g: GradeName; en: string; vi: string }[] = [
  { g: 'again', en: 'Again', vi: 'Quên' },
  { g: 'hard', en: 'Hard', vi: 'Khó' },
  { g: 'good', en: 'Good', vi: 'Ổn' },
  { g: 'easy', en: 'Easy', vi: 'Vững' },
];
const GRADE_VI: Record<GradeName, string> = {
  again: 'Quên',
  hard: 'Khó',
  good: 'Ổn',
  easy: 'Vững',
};
const SAVE_LABEL: Record<SaveState, { en: string; vi: string }> = {
  idle: { en: 'Saved', vi: 'Đã lưu' },
  dirty: { en: 'Unsaved', vi: 'Chưa lưu' },
  saving: { en: 'Saving…', vi: 'Đang lưu…' },
  saved: { en: 'Saved', vi: 'Đã lưu' },
  error: { en: 'Save error', vi: 'Lỗi lưu' },
};
const TIMER = 45 * 60;

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-CA');
const inDays = (iso: string) => Math.round((Date.parse(iso) - Date.now()) / 86_400_000);
const mmss = (s: number) => `${String(Math.floor(Math.abs(s) / 60)).padStart(2, '0')}:${String(Math.abs(s) % 60).padStart(2, '0')}`;

function parseInitialAnswer(raw: string, updatedAt: string | null): WorkspacePayload {
  if (raw && raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Partial<WorkspacePayload>;
      if (parsed && parsed.v === 2) {
        return {
          v: 2,
          notes: typeof parsed.notes === 'string' ? parsed.notes : NOTES_SCAFFOLD,
          elements: Array.isArray(parsed.elements) ? parsed.elements : [],
          files: parsed.files && typeof parsed.files === 'object' ? (parsed.files as Record<string, unknown>) : {},
          summary: typeof parsed.summary === 'string' ? parsed.summary : '',
        };
      }
    } catch {}
  }
  return {
    v: 2,
    notes: updatedAt === null && !raw ? NOTES_SCAFFOLD : raw || NOTES_SCAFFOLD,
    elements: [],
    files: {},
    summary: '',
  };
}

function getResolvedTheme(): 'dark' | 'light' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function normalizeClientGrade(raw: Record<string, unknown>, createdAt?: string): ProblemGradeReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawDims = Array.isArray(raw.dimensions) ? (raw.dimensions as Record<string, unknown>[]) : [];
  const dimensions: RubricDimension[] = rawDims.map((d, i) => ({
    name: typeof d.name === 'string' && d.name.trim() ? d.name.trim() : `Dimension ${i + 1}`,
    score: typeof d.score === 'number' && Number.isFinite(d.score) ? Math.round(d.score) : 0,
    maxScore: typeof d.maxScore === 'number' && d.maxScore > 0 ? Math.round(d.maxScore) : 25,
    feedback: typeof d.feedback === 'string' ? d.feedback.trim() : '',
  }));
  const rawScore = typeof raw.totalScore === 'number' ? raw.totalScore : typeof raw.score === 'number' ? raw.score : null;
  if (rawScore === null && dimensions.length === 0) return null;
  const totalScore = Math.max(0, Math.min(100, Math.round(rawScore ?? dimensions.reduce((s, d) => s + d.score, 0))));
  const toList = (v: unknown) =>
    Array.isArray(v)
      ? v.map((x) => String(x || '').trim()).filter(Boolean)
      : [];
  return {
    totalScore,
    verdict: typeof raw.verdict === 'string' && raw.verdict.trim() ? raw.verdict.trim() : `${totalScore}/100`,
    summary: typeof raw.summary === 'string' ? raw.summary.trim() : '',
    dimensions,
    strengths: toList(raw.strengths),
    flaws: toList(raw.flaws ?? raw.missing),
    fixes: toList(raw.fixes ?? raw.concreteFixes),
    model: typeof raw.model === 'string' ? raw.model : undefined,
    createdAt,
  };
}

function scoreTone(score: number): 'ok' | 'accent' | 'warn' | 'danger' {
  if (score >= 80) return 'ok';
  if (score >= 55) return 'accent';
  if (score >= 30) return 'warn';
  return 'danger';
}

function renderDiscussMarkdown(md: string, lang: Lang): string {
  const html = renderAiMarkdown(md, []);
  if (lang !== 'vi') return html;
  return html.replace(/data-ai-copy aria-label="Copy code">Copy<\/button>/g, 'data-ai-copy aria-label="Sao chép mã">Chép</button>');
}

export default function Practice({ id, title, promptHtml, sections, initial }: Props) {
  const lang = useLang();

  const initWs = parseInitialAnswer(initial.answer, initial.updatedAt);
  const [notes, setNotes] = useState<string>(initWs.notes);
  const [revealed, setRevealed] = useState(Math.min(initial.revealed, sections.length));
  const [history, setHistory] = useState(initial.history);
  const [next, setNext] = useState(initial.nextReviewAt);
  const [save, setSave] = useState<SaveState>('idle');
  const [error, setError] = useState('');
  const [mobilePane, setMobilePane] = useState<'problem' | 'answer'>('answer');
  const [mode, setMode] = useState<WorkspaceMode>('canvas');
  const [fullCanvas, setFullCanvas] = useState(false);
  const [splitPct, setSplitPct] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('practiceSplit'));
      if (n >= 22 && n <= 60) return n;
    } catch {}
    return 34;
  });
  const [draggingSplit, setDraggingSplit] = useState(false);

  const [left, setLeft] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [iframeTheme] = useState<'dark' | 'light'>(() => getResolvedTheme());

  // Blind Rubric Grader state
  const [gradeReport, setGradeReport] = useState<ProblemGradeReport | null>(null);
  const [grading, setGrading] = useState(false);
  const [gradeErr, setGradeErr] = useState('');

  // Embedded AI Discuss state
  const [discussTurns, setDiscussTurns] = useState<DiscussTurn[]>([]);
  const [discussInput, setDiscussInput] = useState('');
  const [discussStreaming, setDiscussStreaming] = useState(false);

  const wsRef = useRef<WorkspacePayload>(initWs);
  const revealedRef = useRef<number>(revealed);
  revealedRef.current = revealed;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const splitBoxRef = useRef<HTMLDivElement | null>(null);
  const revealRef = useRef<HTMLElement | null>(null);
  const saverRef = useRef<Saver<string> | null>(null);
  const discussBodyRef = useRef<HTMLDivElement | null>(null);
  const discussAbortRef = useRef<AbortController | null>(null);

  const saver = () =>
    (saverRef.current ??= createSaver<string>({
      delay: 750,
      request: (serialized, extra) => ({ url: '/api/practice', method: 'POST', data: { id, answer: serialized, ...extra } }),
      onState: (st, err) => {
        setSave(st);
        if (err) setError(err);
      },
    }));

  useEffect(() => () => {
    saverRef.current?.dispose();
    discussAbortRef.current?.abort();
  }, []);

  // Load last saved rubric scorecard on mount
  useEffect(() => {
    let alive = true;
    fetch(`/api/problems/grade?problemId=${encodeURIComponent(id)}&kind=design`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { grade?: { score?: number; report?: Record<string, unknown>; createdAt?: string } | null } | null) => {
        if (!alive || !data?.grade?.report) return;
        const parsed = normalizeClientGrade(data.grade.report, data.grade.createdAt);
        if (parsed) setGradeReport(parsed);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [id]);

  // Keep embedded Discuss pane scrolled to bottom while streaming
  useEffect(() => {
    const el = discussBodyRef.current;
    if (!el || mode !== 'discuss') return;
    el.scrollTop = el.scrollHeight;
  }, [discussTurns, discussStreaming, mode]);

  const persistWorkspace = (patch: Partial<WorkspacePayload>) => {
    const nextWs: WorkspacePayload = { ...wsRef.current, ...patch, v: 2 };
    wsRef.current = nextWs;
    saver().set(JSON.stringify(nextWs));
  };

  // Bridge to self-hosted Excalidraw iframe
  useEffect(() => {
    const pushInitialScene = () => {
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      win.postMessage(
        {
          type: 'lib-excalidraw:load',
          elements: wsRef.current.elements,
          files: wsRef.current.files,
          theme: getResolvedTheme(),
        },
        window.location.origin,
      );
    };

    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const msg = ev.data as {
        type?: string;
        elements?: unknown[];
        files?: Record<string, unknown>;
        summary?: string;
      } | null;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'lib-excalidraw:api-ready') {
        pushInitialScene();
        return;
      }
      if (msg.type === 'lib-excalidraw:change') {
        persistWorkspace({
          elements: Array.isArray(msg.elements) ? msg.elements : [],
          files: msg.files && typeof msg.files === 'object' ? msg.files : {},
          summary: typeof msg.summary === 'string' ? msg.summary : '',
        });
      }
    };

    const onTheme = () => {
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'lib-excalidraw:set-theme', theme: getResolvedTheme() },
        window.location.origin,
      );
    };

    window.addEventListener('message', onMessage);
    window.addEventListener('learn:theme', onTheme);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('learn:theme', onTheme);
    };
  }, []);

  // Draggable split resizer
  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const box = splitBoxRef.current;
      if (!box) return;
      const rect = box.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = Math.min(58, Math.max(22, Math.round(((e.clientX - rect.left) / rect.width) * 100)));
      setSplitPct(pct);
      try {
        localStorage.setItem('practiceSplit', String(pct));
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

  const post = async (body: Record<string, unknown>) => {
    const r = await fetch('/api/practice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...body }),
    });
    if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${r.status}`);
    return (await r.json()) as State;
  };

  const flush = () => saverRef.current?.flush() ?? Promise.resolve(true);

  const onNotesInput = (v: string) => {
    setNotes(v);
    persistWorkspace({ notes: v });
  };

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setLeft((s) => (s ?? TIMER) - 1), 1000);
    return () => clearInterval(timer);
  }, [running]);

  async function reveal() {
    const n = revealed + 1;
    setRevealed(n);
    requestAnimationFrame(() => revealRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    saver().set(JSON.stringify(wsRef.current), { revealed: n });
    await flush();
  }

  async function grade(g: GradeName) {
    try {
      await flush();
      const s = await post({ grade: g });
      setHistory(s.history);
      setNext(s.nextReviewAt);
    } catch (e) {
      setError((e as Error).message);
      setSave('error');
    }
  }

  const buildPracticeState = (): LearnPracticeState => {
    const promptText = htmlToPlainText(promptHtml).slice(0, 5000);
    const revCount = revealedRef.current;
    const revealedHeadings = sections.slice(0, revCount).map((s) => s.heading);
    const diagramSummary = serializeExcalidrawTopology(wsRef.current.elements, wsRef.current.summary);
    return {
      problemId: id,
      title: title || id,
      promptText,
      revealedHeadings,
      diagramSummary,
      notes: wsRef.current.notes,
    };
  };

  useEffect(() => {
    window.__learnPracticeState = buildPracticeState;
    return () => {
      delete window.__learnPracticeState;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, title, promptHtml, sections]);

  async function runBlindGrade() {
    if (grading) return;
    setMobilePane('answer');
    setMode('grade');
    setGrading(true);
    setGradeErr('');
    try {
      await flush();
      const st = buildPracticeState();
      const r = await fetch('/api/problems/grade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          kind: 'design',
          problemId: id,
          diagramSummary: st.diagramSummary,
          notes: st.notes,
          lang: getLang(),
        }),
      });
      const data = (await r.json().catch(() => null)) as
        | (Record<string, unknown> & { error?: string; grade?: { createdAt?: string; report?: Record<string, unknown> } })
        | null;
      if (!r.ok || !data) {
        throw new Error(data?.error || `HTTP ${r.status}`);
      }
      const parsed = normalizeClientGrade(data.grade?.report ?? data, data.grade?.createdAt ?? new Date().toISOString());
      if (!parsed) throw new Error(L(getLang(), 'Invalid rubric response', 'Phản hồi chấm điểm không hợp lệ'));
      setGradeReport(parsed);
    } catch (e) {
      setGradeErr((e as Error)?.message || L(getLang(), 'Could not grade submission', 'Không thể chấm bài thiết kế'));
    } finally {
      setGrading(false);
    }
  }

  async function sendDiscussPrompt(rawText: string) {
    const text = rawText.trim();
    if (!text || discussStreaming) return;
    setDiscussInput('');
    const st = buildPracticeState();
    const userTurn: DiscussTurn = { id: `du-${Date.now()}`, role: 'user', content: text };
    const assistantId = `da-${Date.now() + 1}`;
    const nextHistory = [...discussTurns, userTurn];
    setDiscussTurns([...nextHistory, { id: assistantId, role: 'assistant', content: '' }]);
    setDiscussStreaming(true);

    const ctrl = new AbortController();
    discussAbortRef.current = ctrl;

    let acc = '';
    let activeModel = '';
    let dirty = false;
    let rafId: number | null = null;

    const flushDelta = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (!dirty) return;
      dirty = false;
      const snap = acc;
      const snapModel = activeModel;
      setDiscussTurns((prev) => prev.map((it) => (it.id === assistantId ? { ...it, content: snap, model: snapModel || it.model } : it)));
    };

    const scheduleFlush = () => {
      dirty = true;
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (!dirty) return;
        dirty = false;
        const snap = acc;
        const snapModel = activeModel;
        setDiscussTurns((prev) => prev.map((it) => (it.id === assistantId ? { ...it, content: snap, model: snapModel || it.model } : it)));
      });
    };

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        signal: ctrl.signal,
        body: JSON.stringify({
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          model: 'auto',
          effort: 'medium',
          lang: getLang(),
          mode: 'discuss',
          scope: 'doc',
          context: {
            pageType: 'problem',
            docKey: `problem:${id}`,
            title: st.title,
            sectionText: st.promptText,
            diagramSummary: st.diagramSummary || 'No diagram components drawn yet.',
            notes: st.notes,
          },
          practiceContext: st,
        }),
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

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
            const ev = JSON.parse(payload) as { type?: string; text?: string; model?: string; error?: string };
            if (ev.type === 'meta' && ev.model) {
              activeModel = ev.model;
              setDiscussTurns((prev) => prev.map((it) => (it.id === assistantId ? { ...it, model: activeModel } : it)));
            } else if (ev.type === 'delta' && ev.text) {
              acc += ev.text;
              scheduleFlush();
            } else if (ev.type === 'done') {
              flushDelta();
            } else if (ev.type === 'error' && ev.error) {
              acc += (acc ? '\n\n' : '') + `[${L(getLang(), 'Error', 'Lỗi')}: ${ev.error}]`;
              dirty = true;
              flushDelta();
            }
          } catch {}
        }
      }
      flushDelta();
    } catch (e) {
      flushDelta();
      if ((e as Error)?.name !== 'AbortError') {
        const msg = (e as Error)?.message || L(getLang(), 'Request failed', 'Yêu cầu thất bại');
        setDiscussTurns((prev) => prev.map((it) => (it.id === assistantId ? { ...it, content: acc || `[${L(getLang(), 'Error', 'Lỗi')}: ${msg}]` } : it)));
      }
    } finally {
      if (rafId !== null) cancelAnimationFrame(rafId);
      setDiscussStreaming(false);
      discussAbortRef.current = null;
    }
  }

  function handleDiscussProseClick(e: MouseEvent) {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-ai-copy]');
    if (!btn) return;
    const code = btn.closest('.ai-code')?.querySelector('pre code')?.textContent ?? '';
    void navigator.clipboard.writeText(code).then(
      () => {
        btn.textContent = L(lang, 'Copied', 'Đã chép');
        btn.dataset.copied = '1';
        setTimeout(() => {
          btn.textContent = L(lang, 'Copy', 'Chép');
          delete btn.dataset.copied;
        }, 1400);
      },
      () => toast(L(lang, 'Copy failed', 'Không sao chép được'), 'error'),
    );
  }

  const last = history[history.length - 1];
  const all = revealed >= sections.length;
  const isGuest = typeof document !== 'undefined' && document.documentElement.dataset.guest === '1';
  const gridStyle = fullCanvas ? undefined : `grid-template-columns: ${splitPct}fr 6px ${100 - splitPct}fr`;

  return (
    <div
      ref={splitBoxRef}
      class={`practice practice-split${fullCanvas ? ' is-full-canvas' : ''}${draggingSplit ? ' is-dragging' : ''}`}
      data-tab={mobilePane}
      style={gridStyle}
    >
      <div class="tabs practice-tabs" role="tablist" aria-label={L(lang, 'Pane', 'Khung hiển thị')}>
        <button type="button" role="tab" aria-selected={mobilePane === 'problem'} onClick={() => setMobilePane('problem')}>
          {t('prac.problem', 'Problem')}
        </button>
        <button type="button" role="tab" aria-selected={mobilePane === 'answer'} onClick={() => setMobilePane('answer')}>
          {t('prac.workspace', 'Workspace')}
        </button>
      </div>

      {!fullCanvas && (
        <section class="pane pane-problem" aria-label={t('prac.problem', 'Problem')}>
          <div class="panel pane-card">
            <h1 class="prob-inline-title">{title || id}</h1>
            <div class="prose" dangerouslySetInnerHTML={{ __html: promptHtml }} />
          </div>

          {sections.slice(0, revealed).map((s, i) => (
            <article
              key={i}
              class="panel pane-card reveal"
              ref={i === revealed - 1 ? (el) => void (revealRef.current = el) : undefined}
            >
              <p class="label">
                <span>
                  {L(lang, 'Solution', 'Lời giải')} · {String(i + 1).padStart(2, '0')}/{String(sections.length).padStart(2, '0')}
                </span>
              </p>
              <h2 class="reveal-h">{s.heading}</h2>
              <div class="prose" dangerouslySetInnerHTML={{ __html: s.html || `<p>${L(lang, '(Empty section)', '(Phần trống)')}</p>` }} />
            </article>
          ))}

          <div class="reveal-bar">
            {!all ? (
              <>
                <button type="button" class="btn btn-primary btn-sm" onClick={() => void reveal()}>
                  {L(lang, 'Reveal', 'Xem phần')}: {sections[revealed]!.heading}
                </button>
                <span class="count">
                  {String(revealed).padStart(2, '0')}/{String(sections.length).padStart(2, '0')}
                </span>
              </>
            ) : (
              <div class="grade">
                <p class="label">
                  <span>{t('prac.gradeTitle', 'Self-grade')}</span>
                  {last && <span class="count">{L(lang, `last: ${last.grade}`, `lần trước: ${GRADE_VI[last.grade]}`)}</span>}
                </p>
                <div class="grade-btns">
                  {GRADES.map(({ g, en, vi }) => (
                    <button
                      key={g}
                      type="button"
                      class={`btn btn-sm grade-${g}`}
                      aria-pressed={last?.grade === g && next !== null}
                      onClick={() => void grade(g)}
                    >
                      {L(lang, en, vi)}
                    </button>
                  ))}
                </div>
                {next && (
                  <p class="meta grade-next">
                    {L(lang, `Next review ${fmtDate(next)}`, `Ôn lại ngày ${fmtDate(next)}`)} ·{' '}
                    {inDays(next) <= 0 ? L(lang, 'today', 'hôm nay') : L(lang, `in ${inDays(next)}d`, `sau ${inDays(next)} ngày`)}
                  </p>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {!fullCanvas && (
        <div
          class="practice-resizer"
          role="separator"
          aria-orientation="vertical"
          title={L(lang, 'Drag to resize panes', 'Kéo để chỉnh độ rộng khung')}
          onPointerDown={(e) => {
            e.preventDefault();
            setDraggingSplit(true);
          }}
        />
      )}

      <section class="pane pane-answer" aria-label={t('prac.workspace', 'Design workspace')}>
        <div class="panel answer">
          <div class="answer-head">
            <div class="answer-head-left">
              <button
                type="button"
                class="icon-btn bordered hide-mobile-split"
                onClick={() => setFullCanvas((v) => !v)}
                aria-pressed={fullCanvas}
                title={fullCanvas ? t('prac.showPrompt', 'Show problem') : t('prac.fullCanvas', 'Full canvas')}
                aria-label={fullCanvas ? t('prac.showPrompt', 'Show problem') : t('prac.fullCanvas', 'Full canvas')}
              >
                <svg
                  class="icon"
                  viewBox="0 0 256 256"
                  fill="currentColor"
                  aria-hidden="true"
                  dangerouslySetInnerHTML={{ __html: iconBody(fullCanvas ? 'corners-in' : 'corners-out') }}
                />
              </button>

              <div class="tabs prac-mode-tabs" role="tablist" aria-label={L(lang, 'Workspace mode', 'Chế độ làm việc')}>
                <button type="button" role="tab" aria-selected={mode === 'canvas'} onClick={() => setMode('canvas')}>
                  {L(lang, 'Canvas', 'Bảng vẽ')}
                </button>
                <button type="button" role="tab" aria-selected={mode === 'notes'} onClick={() => setMode('notes')}>
                  {L(lang, 'Notes', 'Ghi chú')}
                </button>
                {!isGuest && (
                  <>
                    <button type="button" role="tab" aria-selected={mode === 'grade'} onClick={() => setMode('grade')}>
                      {L(lang, 'Grade', 'Chấm điểm')}
                      {gradeReport && <span class={`prac-tab-score mono is-${scoreTone(gradeReport.totalScore)}`}>{gradeReport.totalScore}</span>}
                    </button>
                    <button type="button" role="tab" aria-selected={mode === 'discuss'} onClick={() => setMode('discuss')}>
                      {L(lang, 'Discuss', 'Thảo luận AI')}
                    </button>
                  </>
                )}
              </div>
            </div>

            <div class="answer-timer">
              {!isGuest && (
                <button
                  type="button"
                  class="btn btn-sm ai-review-btn"
                  disabled={grading}
                  onClick={() => void runBlindGrade()}
                  title={L(lang, 'Blind rubric grading on your diagram & notes (0–100)', 'Chấm điểm mù theo thang 100 cho sơ đồ & ghi chú')}
                >
                  <svg
                    class="icon"
                    viewBox="0 0 256 256"
                    fill="currentColor"
                    aria-hidden="true"
                    dangerouslySetInnerHTML={{ __html: iconBody('check-circle') }}
                  />
                  <span>{grading ? L(lang, 'Grading…', 'Đang chấm…') : L(lang, 'Grade', 'Chấm điểm')}</span>
                </button>
              )}

              {left === null ? (
                <button
                  type="button"
                  class="btn btn-sm hide-sm"
                  title={L(lang, 'Start 45-minute mock timer', 'Bấm giờ luyện tập 45 phút')}
                  onClick={() => (setLeft(TIMER), setRunning(true))}
                >
                  45:00
                </button>
              ) : (
                <>
                  <span class={`timer mono${left <= 0 ? ' is-over' : ''}`} role="timer">
                    {left < 0 ? '−' : ''}
                    {mmss(left)}
                  </span>
                  <button type="button" class="btn btn-ghost btn-sm" onClick={() => setRunning((r) => !r)}>
                    {running ? L(lang, 'Pause', 'Tạm dừng') : L(lang, 'Resume', 'Tiếp tục')}
                  </button>
                  <button type="button" class="btn btn-ghost btn-sm" onClick={() => (setRunning(false), setLeft(null))}>
                    {L(lang, 'Reset', 'Đặt lại')}
                  </button>
                </>
              )}

              <span class="save-state mono" data-state={save} title={error || SAVE_LABEL[save][lang]}>
                {SAVE_LABEL[save][lang]}
              </span>
            </div>
          </div>

          <div class="answer-stage">
            <iframe
              ref={iframeRef}
              class="excalidraw-frame"
              src={`/excalidraw/?theme=${iframeTheme}`}
              title={L(lang, 'System Design Canvas', 'Bảng vẽ thiết kế hệ thống')}
              hidden={mode !== 'canvas'}
            />

            {mode === 'notes' && (
              <textarea
                value={notes}
                onInput={(e) => onNotesInput((e.target as HTMLTextAreaElement).value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    void flush();
                  }
                }}
                aria-label={L(lang, 'Requirements, capacity estimates, and API notes', 'Ghi chú yêu cầu, ước lượng tải và API')}
                placeholder={L(lang, 'Plain text notes & back-of-envelope math · Saved automatically', 'Ghi chú văn bản thuần & ước lượng tải · Tự động lưu')}
                spellcheck
              />
            )}

            {mode === 'grade' && (
              <div class="prac-grade">
                {grading ? (
                  <div class="prac-grade-loading">
                    <span class="ai-trace-dot is-running" aria-hidden="true" />
                    <div>
                      <strong>{L(lang, 'Evaluating design against blind Staff rubric…', 'Đang chấm thiết kế theo bộ tiêu chí Staff độc lập…')}</strong>
                      <p class="muted">
                        {L(
                          lang,
                          'Checking requirements math, architecture topology, data model & scaling, and failure trade-offs.',
                          'Đánh giá ước lượng tải, kiến trúc luồng dữ liệu, mô hình lưu trữ & mở rộng, và độ tin cậy.',
                        )}
                      </p>
                    </div>
                  </div>
                ) : gradeErr ? (
                  <div class="notice notice-danger prac-grade-err">
                    <div>
                      <strong>{L(lang, 'Grading failed', 'Chấm điểm thất bại')}</strong>
                      <p>{gradeErr}</p>
                      <button type="button" class="btn btn-sm" onClick={() => void runBlindGrade()}>
                        {L(lang, 'Retry', 'Thử lại')}
                      </button>
                    </div>
                  </div>
                ) : !gradeReport ? (
                  <div class="prac-grade-empty">
                    <p class="kicker">{L(lang, 'Blind Rubric Grader · 0–100', 'Chấm điểm mù theo tiêu chí · 0–100')}</p>
                    <h2>{L(lang, 'Ready to grade this architecture?', 'Sẵn sàng chấm thiết kế này?')}</h2>
                    <p class="muted">
                      {L(
                        lang,
                        'Scores your live Excalidraw topology and plain-text notes across 4 equal 25-point Staff interview dimensions with zero reference peeking.',
                        'Chấm trực tiếp sơ đồ Excalidraw và ghi chú thuần trên 4 tiêu chí phỏng vấn Staff (25 điểm/tiêu chí), hoàn toàn khách quan không dựa lời giải mẫu.',
                      )}
                    </p>
                    <button type="button" class="btn btn-primary" onClick={() => void runBlindGrade()}>
                      <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('check-circle') }} />
                      <span>{L(lang, 'Grade my design', 'Chấm thiết kế')}</span>
                    </button>
                  </div>
                ) : (
                  <div class="prac-scorecard">
                    <header class="prac-sc-head">
                      <div class="prac-sc-score-wrap">
                        <div class={`prac-sc-badge mono is-${scoreTone(gradeReport.totalScore)}`}>
                          <span class="prac-sc-num">{gradeReport.totalScore}</span>
                          <span class="prac-sc-den">/100</span>
                        </div>
                        <div class="prac-sc-meta">
                          <span class={`prac-sc-verdict is-${scoreTone(gradeReport.totalScore)}`}>{gradeReport.verdict}</span>
                          <span class="count mono">
                            {gradeReport.model ? `${gradeReport.model}` : ''}
                            {gradeReport.createdAt ? `${gradeReport.model ? ' · ' : ''}${fmtDate(gradeReport.createdAt)}` : ''}
                          </span>
                        </div>
                      </div>
                      <button type="button" class="btn btn-sm" disabled={grading} onClick={() => void runBlindGrade()}>
                        <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('arrows-clockwise') }} />
                        <span>{L(lang, 'Re-grade', 'Chấm lại')}</span>
                      </button>
                    </header>

                    {gradeReport.summary && <p class="prac-sc-summary">{gradeReport.summary}</p>}

                    {gradeReport.dimensions.length > 0 && (
                      <div class="prac-dims">
                        {gradeReport.dimensions.map((d, i) => {
                          const pct = Math.max(0, Math.min(100, Math.round((d.score / Math.max(1, d.maxScore)) * 100)));
                          const tone = scoreTone(pct);
                          return (
                            <div key={i} class="prac-dim-card">
                              <div class="prac-dim-top">
                                <span class="prac-dim-name">{d.name}</span>
                                <span class={`prac-dim-val mono is-${tone}`}>
                                  {d.score}/{d.maxScore}
                                </span>
                              </div>
                              <div class="prac-dim-track" aria-hidden="true">
                                <div class={`prac-dim-fill is-${tone}`} style={{ width: `${pct}%` }} />
                              </div>
                              {d.feedback && <p class="prac-dim-fb">{d.feedback}</p>}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div class="prac-lists">
                      {gradeReport.strengths.length > 0 && (
                        <div class="prac-list-box is-ok">
                          <p class="label">{L(lang, 'Strengths', 'Điểm mạnh')}</p>
                          <ul>
                            {gradeReport.strengths.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {gradeReport.flaws.length > 0 && (
                        <div class="prac-list-box is-danger">
                          <p class="label">{L(lang, 'Gaps & Flaws', 'Lỗ hổng & Thiếu sót')}</p>
                          <ul>
                            {gradeReport.flaws.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {gradeReport.fixes.length > 0 && (
                        <div class="prac-list-box is-accent">
                          <p class="label">{L(lang, 'Concrete Fixes', 'Cần bổ sung ngay')}</p>
                          <ul>
                            {gradeReport.fixes.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {mode === 'discuss' && (
              <div class="prac-discuss">
                <div
                  class="prac-discuss-body"
                  ref={discussBodyRef}
                  onClick={(e) => handleDiscussProseClick(e as unknown as MouseEvent)}
                >
                  {discussTurns.length === 0 ? (
                    <div class="prac-discuss-empty">
                      <p class="kicker">{L(lang, 'Problem Partner · Context-Aware', 'Thảo luận AI · Đọc trực tiếp bài & sơ đồ')}</p>
                      <p class="muted">
                        {L(
                          lang,
                          'Debate trade-offs, validate back-of-envelope capacity math, or stress-test failure modes using your live Excalidraw diagram and notes.',
                          'Trao đổi phương án kiến trúc, kiểm tra tính toán QPS/băng thông hoặc rà soát SPOF dựa trên sơ đồ Excalidraw và ghi chú hiện tại.',
                        )}
                      </p>
                      <div class="prac-discuss-chips">
                        <button
                          type="button"
                          class="ai-chip"
                          onClick={() =>
                            void sendDiscussPrompt(
                              L(
                                lang,
                                'Inspect my current diagram and notes for Single Points of Failure (SPOFs) and hot-partition bottlenecks.',
                                'Rà soát sơ đồ và ghi chú hiện tại để tìm Single Point of Failure (SPOF) và nút thắt hot-partition.',
                              ),
                            )
                          }
                        >
                          {L(lang, 'Check SPOFs', 'Kiểm tra SPOF')}
                        </button>
                        <button
                          type="button"
                          class="ai-chip"
                          onClick={() =>
                            void sendDiscussPrompt(
                              L(
                                lang,
                                'Verify my QPS, bandwidth, memory cache, and storage growth back-of-envelope numbers.',
                                'Kiểm tra lại tính toán QPS, băng thông, bộ nhớ cache và tốc độ tăng lưu trữ.',
                              ),
                            )
                          }
                        >
                          {L(lang, 'Verify QPS math', 'Kiểm tra tính toán QPS')}
                        </button>
                        <button
                          type="button"
                          class="ai-chip"
                          onClick={() =>
                            void sendDiscussPrompt(
                              L(
                                lang,
                                'Critique my data model, indexing strategy, and sharding key choice for this workload.',
                                'Phản biện mô hình dữ liệu, chiến lược đánh index và khóa sharding cho tải này.',
                              ),
                            )
                          }
                        >
                          {L(lang, 'Critique data model', 'Phản biện mô hình dữ liệu')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div class="prac-discuss-turns">
                      {discussTurns.map((turn, idx) => {
                        const isStreamingThis = discussStreaming && idx === discussTurns.length - 1 && turn.role === 'assistant';
                        return (
                          <div key={turn.id} class={`ai-msg ai-msg-${turn.role}`}>
                            {turn.role === 'user' ? (
                              <div class="ai-user-bubble">{turn.content}</div>
                            ) : (
                              <div class="ai-assistant-box">
                                <div
                                  class="ai-prose"
                                  dangerouslySetInnerHTML={{
                                    __html: turn.content
                                      ? renderDiscussMarkdown(turn.content, lang)
                                      : isStreamingThis
                                        ? '<span class="faint mono">…</span>'
                                        : '',
                                  }}
                                />
                                {turn.model && !isStreamingThis && <span class="count mono">{turn.model}</span>}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <form
                  class="prac-discuss-foot"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendDiscussPrompt(discussInput);
                  }}
                >
                  <textarea
                    rows={1}
                    value={discussInput}
                    onInput={(e) => setDiscussInput((e.target as HTMLTextAreaElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void sendDiscussPrompt(discussInput);
                      }
                    }}
                    placeholder={L(lang, 'Ask about bottlenecks, consistency, sharding, or capacity…', 'Hỏi về nút thắt, nhất quán dữ liệu, sharding hoặc ước lượng tải…')}
                  />
                  <div class="prac-discuss-acts">
                    {discussTurns.length > 0 && !discussStreaming && (
                      <button type="button" class="btn btn-ghost btn-sm" onClick={() => setDiscussTurns([])}>
                        {L(lang, 'Clear', 'Xóa')}
                      </button>
                    )}
                    {discussStreaming ? (
                      <button type="button" class="btn btn-sm" onClick={() => discussAbortRef.current?.abort()}>
                        {L(lang, 'Stop', 'Dừng')}
                      </button>
                    ) : (
                      <button type="submit" class="btn btn-primary btn-sm" disabled={!discussInput.trim()}>
                        {L(lang, 'Send', 'Gửi')}
                      </button>
                    )}
                  </div>
                </form>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

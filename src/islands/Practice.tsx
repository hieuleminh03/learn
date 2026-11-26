import { useEffect, useRef, useState } from 'preact/hooks';
import { createSaver, type Saver } from './client/saver';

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
  /** Revision of the last saved answer (the server ignores older ones). */
  rev: number | null;
}
interface Props {
  id: string;
  promptHtml: string;
  sections: { heading: string; html: string }[];
  initial: State;
}
type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

/** The only UI-authored text in an answer (DESIGN.md §1, Problems). */
const SCAFFOLD = ['Requirements', 'Core entities', 'API', 'High-level design', 'Deep dives'].map((h) => `## ${h}\n\n\n`).join('');
const GRADES: { g: GradeName; label: string }[] = [
  { g: 'again', label: 'Again' },
  { g: 'hard', label: 'Hard' },
  { g: 'good', label: 'Good' },
  { g: 'easy', label: 'Easy' },
];
const SAVE_LABEL: Record<SaveState, string> = { idle: 'No changes', dirty: 'Unsaved', saving: 'Saving', saved: 'Saved', error: 'Not saved' };
const TIMER = 45 * 60;

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-CA');
const inDays = (iso: string) => Math.round((Date.parse(iso) - Date.now()) / 86_400_000);
const mmss = (s: number) => `${String(Math.floor(Math.abs(s) / 60)).padStart(2, '0')}:${String(Math.abs(s) % 60).padStart(2, '0')}`;

export default function Practice({ id, promptHtml, sections, initial }: Props) {
  // Pre-filled once: only while nothing was ever saved for this problem.
  const [answer, setAnswer] = useState(initial.updatedAt === null && !initial.answer ? SCAFFOLD : initial.answer);
  const [revealed, setRevealed] = useState(Math.min(initial.revealed, sections.length));
  const [history, setHistory] = useState(initial.history);
  const [next, setNext] = useState(initial.nextReviewAt);
  const [save, setSave] = useState<SaveState>('idle');
  const [savedAt, setSavedAt] = useState(initial.updatedAt);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'problem' | 'answer'>('problem');
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const [previewHtml, setPreviewHtml] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const answerRef = useRef(answer);
  const revealRef = useRef<HTMLElement | null>(null);
  const saverRef = useRef<Saver<string> | null>(null);
  const saver = () =>
    (saverRef.current ??= createSaver<string>({
      delay: 800,
      request: (a, extra) => ({ url: '/api/practice', method: 'POST', data: { id, answer: a, ...extra } }),
      onSaved: (res) => {
        const at = (res as Partial<State> | null)?.updatedAt;
        if (at) setSavedAt(at);
      },
      onState: (st, err) => {
        setSave(st);
        if (err) setError(err);
      },
    }));
  useEffect(() => () => saverRef.current?.dispose(), []);

  const post = async (body: Record<string, unknown>) => {
    const r = await fetch('/api/practice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ...body }) });
    if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${r.status}`);
    return (await r.json()) as State;
  };

  const flush = () => saverRef.current?.flush() ?? Promise.resolve(true);

  const onInput = (v: string) => {
    setAnswer(v);
    answerRef.current = v;
    saver().set(v);
  };

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setLeft((s) => (s ?? TIMER) - 1), 1000);
    return () => clearInterval(t);
  }, [running]);

  async function openPreview() {
    setMode('preview');
    setPreviewLoading(true);
    try {
      const r = await fetch('/api/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ markdown: answerRef.current }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = (await r.json()) as { html: string };
      setPreviewHtml(data.html || '<p class="faint">(Empty)</p>');
    } catch {
      setPreviewHtml('<p class="faint">Could not render preview.</p>');
    } finally {
      setPreviewLoading(false);
    }
  }

  async function reveal() {
    const n = revealed + 1;
    setRevealed(n);
    requestAnimationFrame(() => revealRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    saver().set(answerRef.current, { revealed: n });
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

  const last = history[history.length - 1];
  const all = revealed >= sections.length;

  return (
    <div class="practice" data-tab={tab}>
      <div class="tabs practice-tabs" role="tablist" aria-label="Pane">
        <button type="button" role="tab" aria-selected={tab === 'problem'} onClick={() => setTab('problem')}>
          Problem
        </button>
        <button type="button" role="tab" aria-selected={tab === 'answer'} onClick={() => setTab('answer')}>
          My answer
        </button>
      </div>

      <section class="pane pane-problem" aria-label="Problem">
        <div class="panel pane-card">
          <p class="label">Problem</p>
          <div class="prose" dangerouslySetInnerHTML={{ __html: promptHtml }} />
        </div>

        {sections.slice(0, revealed).map((s, i) => (
          <article class="panel pane-card reveal" ref={i === revealed - 1 ? (el) => void (revealRef.current = el) : undefined}>
            <p class="label">
              <span>
                Solution · {String(i + 1).padStart(2, '0')}/{String(sections.length).padStart(2, '0')}
              </span>
            </p>
            <h2 class="reveal-h">{s.heading}</h2>
            <div class="prose" dangerouslySetInnerHTML={{ __html: s.html || '<p>(This section is empty in the source.)</p>' }} />
          </article>
        ))}

        <div class="reveal-bar">
          {!all ? (
            <>
              <button type="button" class="btn btn-primary" onClick={() => void reveal()}>
                Reveal: {sections[revealed]!.heading}
              </button>
              <span class="count">
                {String(revealed).padStart(2, '0')}/{String(sections.length).padStart(2, '0')} revealed
              </span>
            </>
          ) : (
            <div class="grade">
              <p class="label">
                <span>Grade your answer</span>
                {last && <span class="count">last: {last.grade}</span>}
              </p>
              <div class="grade-btns">
                {GRADES.map(({ g, label }) => (
                  <button type="button" class={`btn grade-${g}`} aria-pressed={last?.grade === g && next !== null} onClick={() => void grade(g)}>
                    {label}
                  </button>
                ))}
              </div>
              {next && (
                <p class="meta grade-next">
                  Next review {fmtDate(next)} · {inDays(next) <= 0 ? 'today' : `in ${inDays(next)} ${inDays(next) === 1 ? 'day' : 'days'}`}
                </p>
              )}
            </div>
          )}
        </div>
      </section>

      <section class="pane pane-answer" aria-label="My answer">
        <div class="panel answer">
          <div class="answer-head">
            <div class="answer-head-left">
              <h2>My answer</h2>
              <div class="tabs" role="tablist" aria-label="Editor mode">
                <button type="button" role="tab" aria-selected={mode === 'write'} onClick={() => setMode('write')}>
                  Write
                </button>
                <button type="button" role="tab" aria-selected={mode === 'preview'} onClick={() => void openPreview()}>
                  Preview
                </button>
              </div>
            </div>
            <div class="answer-timer">
              {left === null ? (
                <button type="button" class="btn btn-sm" onClick={() => (setLeft(TIMER), setRunning(true))}>
                  45:00 timer
                </button>
              ) : (
                <>
                  <span class={`timer mono${left <= 0 ? ' is-over' : ''}`} role="timer" aria-label="Time left">
                    {left < 0 ? '−' : ''}
                    {mmss(left)}
                  </span>
                  <button type="button" class="btn btn-ghost btn-sm" onClick={() => setRunning((r) => !r)}>
                    {running ? 'Pause' : 'Resume'}
                  </button>
                  <button type="button" class="btn btn-ghost btn-sm" onClick={() => (setRunning(false), setLeft(null))}>
                    Reset
                  </button>
                </>
              )}
            </div>
          </div>
          {mode === 'write' ? (
            <textarea
              value={answer}
              onInput={(e) => onInput((e.target as HTMLTextAreaElement).value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  void flush();
                }
              }}
              aria-label="My answer (markdown)"
              spellcheck
            />
          ) : (
            <div
              class="prose practice-preview"
              dangerouslySetInnerHTML={{ __html: previewLoading ? '<p class="faint">Rendering…</p>' : previewHtml }}
            />
          )}
          <div class="notes-foot">
            <span class="save-state" data-state={save} title={save === 'error' ? error : undefined}>
              {SAVE_LABEL[save]}
              {save === 'error' && error ? `: ${error}` : ''}
            </span>
            <span>{savedAt ? `Last saved ${new Date(savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Markdown · saved as you type'}</span>
          </div>
        </div>
      </section>
    </div>
  );
}

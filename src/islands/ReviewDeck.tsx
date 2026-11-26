import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { iconBody } from '../components/icons';
import type { Card, CardGrade } from '../lib/types';
import { overlayOpen, plainKey } from './client/keys';
import { toast } from './client/toast';

export interface DueProblemRow {
  id: string;
  title: string;
  category: string;
  dueLabel: string;
  nextReviewAt: string;
}

export interface CardView extends Card {
  sourceTitle?: string;
  docTitle?: string;
  href?: string;
}

interface Props {
  initialDueCards: CardView[];
  initialAllCards: CardView[];
  dueProblems: DueProblemRow[];
}

const apiFetch = (input: RequestInfo | URL, init?: RequestInit) =>
  window.learnSync ? window.learnSync.apiFetch(input, init) : fetch(input, init);

/** Mirror of SM-2 intervals in src/lib/cards.ts for instant button hints. */
function previewIntervals(c: Pick<Card, 'ease' | 'intervalDays' | 'reps'>): Record<CardGrade, string> {
  const ease = Math.max(1.3, c.ease || 2.5);
  const iv = Math.max(0, c.intervalDays || 0);
  const reps = Math.max(0, c.reps || 0);
  const hard = reps === 0 ? 1 : Math.max(1, Math.round(Math.max(iv, 1) * 1.2));
  const good = reps === 0 ? 1 : reps === 1 ? 6 : Math.max(Math.round(iv) + 1, Math.round(iv * ease));
  const easy =
    reps === 0
      ? 4
      : reps === 1
        ? 8
        : Math.max(good + 1, Math.round(iv * (ease + 0.15) * 1.3));
  const fmt = (d: number) => (d < 1 ? '10m' : d === 1 ? '1d' : d < 30 ? `${d}d` : `${Math.round(d / 30)}mo`);
  return { 1: '10m', 2: fmt(hard), 3: fmt(good), 4: fmt(easy) };
}

function fmtDue(iso: string): string {
  const diffMs = Date.parse(iso) - Date.now();
  if (diffMs <= 0) return 'due now';
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `in ${mins}m`;
  const hrs = Math.round(diffMs / 3_600_000);
  if (hrs < 24) return `in ${hrs}h`;
  const days = Math.round(diffMs / 86_400_000);
  return days === 1 ? 'tomorrow' : `in ${days}d`;
}

const GRADES: { grade: CardGrade; key: string; label: string; tone: string }[] = [
  { grade: 1, key: '1', label: 'Again', tone: 'again' },
  { grade: 2, key: '2', label: 'Hard', tone: 'hard' },
  { grade: 3, key: '3', label: 'Good', tone: 'good' },
  { grade: 4, key: '4', label: 'Easy', tone: 'easy' },
];

export default function ReviewDeck({ initialDueCards, initialAllCards, dueProblems }: Props) {
  const [tab, setTab] = useState<'drill' | 'all'>('drill');
  const [queue, setQueue] = useState<CardView[]>(initialDueCards);
  const [allCards, setAllCards] = useState<CardView[]>(initialAllCards);
  const [revealed, setRevealed] = useState(false);
  const [reviewedCount, setReviewedCount] = useState(0);
  const [sessionTotal, setSessionTotal] = useState(initialDueCards.length);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const [rendered, setRendered] = useState<Record<string, { front: string; back: string }>>({});
  const rendering = useRef(new Set<string>());

  const current = queue[0] ?? null;

  // Render Markdown/KaTeX/Shiki for current + next card smoothly via /api/preview
  const ensureRendered = useCallback(async (card: CardView | undefined) => {
    if (!card) return;
    const cacheKey = `${card.id}:${card.updatedAt}`;
    if (rendering.current.has(cacheKey)) return;
    rendering.current.add(cacheKey);
    try {
      const render = async (md: string) => {
        const r = await fetch('/api/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ markdown: md }),
        });
        if (!r.ok) return null;
        return ((await r.json()) as { html?: string }).html ?? null;
      };
      const [front, back] = await Promise.all([render(card.front), render(card.back)]);
      if (front !== null && back !== null) {
        setRendered((cur) => ({ ...cur, [cacheKey]: { front, back } }));
      }
    } catch {
      rendering.current.delete(cacheKey);
    }
  }, []);

  useEffect(() => {
    void ensureRendered(queue[0]);
    void ensureRendered(queue[1]);
  }, [queue, ensureRendered]);

  const reloadCards = useCallback(async () => {
    try {
      const [dueR, allR] = await Promise.all([apiFetch('/api/cards?due=1'), apiFetch('/api/cards')]);
      if (dueR.ok) {
        const d = (await dueR.json()) as CardView[] | { cards?: CardView[] };
        const dueList = Array.isArray(d) ? d : (d.cards ?? []);
        setQueue(dueList);
        setSessionTotal((prev) => Math.max(prev, dueList.length + reviewedCount));
      }
      if (allR.ok) {
        const a = (await allR.json()) as CardView[] | { cards?: CardView[] };
        setAllCards(Array.isArray(a) ? a : (a.cards ?? []));
      }
    } catch {}
  }, [reviewedCount]);

  useEffect(() => {
    const onChanged = () => void reloadCards();
    const onSync = (e: Event) => {
      const entity = (e as CustomEvent<{ entity?: string }>).detail?.entity;
      if (!entity || entity === 'cards' || entity === 'all') void reloadCards();
    };
    window.addEventListener('learn:cards-changed', onChanged);
    window.addEventListener('learn:sync-change', onSync);
    if (new URLSearchParams(location.search).get('new') === '1') {
      const u = new URL(location.href);
      u.searchParams.delete('new');
      history.replaceState(null, '', u);
      requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('card:compose', { detail: {} })));
    }
    return () => {
      window.removeEventListener('learn:cards-changed', onChanged);
      window.removeEventListener('learn:sync-change', onSync);
    };
  }, [reloadCards]);

  const gradeCard = useCallback(
    async (grade: CardGrade) => {
      if (!current || busy) return;
      setBusy(true);
      const card = current;
      // Optimistic transition for silky 90Hz feel
      setRevealed(false);
      setQueue((q) => q.slice(1));
      setReviewedCount((n) => n + 1);
      window.learnAndroid?.haptic?.(grade === 1 ? 'medium' : 'tick');
      try {
        const r = await apiFetch('/api/cards', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: card.id, grade }),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const updated = (await r.json()) as CardView;
        setAllCards((list) => list.map((x) => (x.id === updated.id ? { ...x, ...updated } : x)));
        window.dispatchEvent(new CustomEvent('learn:cards-changed'));
      } catch {
        setQueue((q) => [card, ...q]);
        setReviewedCount((n) => Math.max(0, n - 1));
        toast('Could not save review', 'error');
      } finally {
        setBusy(false);
      }
    },
    [current, busy],
  );

  const openNewCard = useCallback(() => {
    window.dispatchEvent(new CustomEvent('card:compose', { detail: {} }));
  }, []);

  const openEditCard = useCallback((card: CardView) => {
    window.dispatchEvent(
      new CustomEvent('card:compose', {
        detail: {
          id: card.id,
          docKey: card.docKey,
          docLabel: card.sourceTitle && card.docTitle ? `${card.sourceTitle} · ${card.docTitle}` : card.docKey ?? undefined,
          front: card.front,
          back: card.back,
        },
      }),
    );
  }, []);

  const deleteCardById = useCallback(async (id: string) => {
    try {
      const r = await apiFetch(`/api/cards?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
      setQueue((q) => q.filter((c) => c.id !== id));
      setAllCards((a) => a.filter((c) => c.id !== id));
      window.dispatchEvent(new CustomEvent('learn:cards-changed'));
      toast('Card deleted');
    } catch {
      toast('Could not delete card', 'error');
    }
  }, []);

  // Keyboard-first drill shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!plainKey(e) || overlayOpen()) return;
      if (e.key === 'n') {
        e.preventDefault();
        openNewCard();
        return;
      }
      if (tab !== 'drill' || !current) return;
      if (e.key === ' ' || e.key === 'Enter') {
        if (!revealed) {
          e.preventDefault();
          setRevealed(true);
          window.learnAndroid?.haptic?.('tick');
        }
      } else if (e.key === 'e') {
        e.preventDefault();
        openEditCard(current);
      } else if (revealed && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        void gradeCard(Number(e.key) as CardGrade);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab, current, revealed, gradeCard, openNewCard, openEditCard]);

  const filteredCards = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return allCards;
    const terms = q.split(/\s+/).filter(Boolean);
    return allCards.filter((c) => {
      const hay = `${c.front} ${c.back} ${c.sourceTitle ?? ''} ${c.docTitle ?? ''}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [allCards, filter]);

  const intervals = current ? previewIntervals(current) : null;
  const html = current ? rendered[`${current.id}:${current.updatedAt}`] : undefined;
  const pct = sessionTotal > 0 ? Math.min(100, Math.round((reviewedCount / sessionTotal) * 100)) : 100;

  return (
    <div class="rv-root">
      <div class="rv-toolbar">
        <div class="tabs" role="tablist" aria-label="Review view">
          <button type="button" role="tab" aria-selected={tab === 'drill'} onClick={() => setTab('drill')}>
            Due ({queue.length + dueProblems.length})
          </button>
          <button type="button" role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>
            All cards ({allCards.length})
          </button>
        </div>
        <button type="button" class="btn btn-primary btn-sm" onClick={openNewCard}>
          <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('plus') }} />
          New card
          <kbd class="kbd hide-sm">n</kbd>
        </button>
      </div>

      {tab === 'drill' ? (
        <div class="rv-session">
          {current ? (
            <section class="rv-stage" aria-label="Flashcard review">
              <div class="rv-prog">
                <span class="count">
                  {reviewedCount + 1} / {Math.max(sessionTotal, reviewedCount + queue.length)} due cards
                </span>
                <span class="bar" style="flex:1">
                  <span style={`width:${pct}%`} />
                </span>
                <button type="button" class="icon-btn" onClick={() => openEditCard(current)} aria-label="Edit card (e)" title="Edit (e)">
                  <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('pencil') }} />
                </button>
              </div>

              <article class="panel rv-card">
                {(current.sourceTitle || current.docKey) && (
                  <p class="kicker rv-src">
                    {current.href ? (
                      <a href={current.href}>
                        {current.sourceTitle ?? current.docKey}
                        {current.docTitle ? ` · ${current.docTitle}` : ''}
                      </a>
                    ) : (
                      <span>{current.sourceTitle ?? current.docKey}</span>
                    )}
                  </p>
                )}

                <div class="rv-front">
                  {html ? (
                    <div class="prose" dangerouslySetInnerHTML={{ __html: html.front }} />
                  ) : (
                    <div class="prose" style="white-space:pre-wrap">
                      {current.front}
                    </div>
                  )}
                </div>

                {revealed && (
                  <div class="rv-back">
                    <p class="label">Answer</p>
                    {html ? (
                      <div class="prose" dangerouslySetInnerHTML={{ __html: html.back }} />
                    ) : (
                      <div class="prose" style="white-space:pre-wrap">
                        {current.back}
                      </div>
                    )}
                  </div>
                )}
              </article>

              <div class="rv-controls">
                {!revealed ? (
                  <button
                    type="button"
                    class="btn btn-primary rv-reveal-btn"
                    onClick={() => {
                      setRevealed(true);
                      window.learnAndroid?.haptic?.('tick');
                    }}
                  >
                    Show answer
                    <kbd class="kbd hide-sm">Space</kbd>
                  </button>
                ) : (
                  <div class="rv-grades" role="group" aria-label="Grade recall">
                    {GRADES.map((g) => (
                      <button key={g.grade} type="button" class={`btn rv-grade rv-grade-${g.tone}`} disabled={busy} onClick={() => void gradeCard(g.grade)}>
                        <span class="rv-grade-top">
                          <span>{g.label}</span>
                          <kbd class="kbd hide-sm">{g.key}</kbd>
                        </span>
                        <span class="count">{intervals?.[g.grade]}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </section>
          ) : (
            <div class="empty rv-done">
              <p class="empty-title">
                {reviewedCount > 0 ? `Session complete · ${reviewedCount} reviewed.` : allCards.length > 0 ? 'All flashcards caught up.' : 'No flashcards yet.'}
              </p>
              <p>
                {allCards.length > 0
                  ? 'Cards reappear here on their scheduled SM-2 interval. Add another card anytime.'
                  : 'Create cards from any chapter, selected text highlight, or the New card button below.'}
              </p>
              <div class="empty-actions">
                <button type="button" class="btn btn-primary btn-sm" onClick={openNewCard}>
                  New card
                </button>
                <a class="btn btn-sm" href="/">
                  Back to Desk
                </a>
              </div>
            </div>
          )}

          {dueProblems.length > 0 && (
            <section class="section" aria-labelledby="rv-prob-h">
              <h2 class="label" id="rv-prob-h">
                <span>Due design problems</span>
                <span class="count">{dueProblems.length}</span>
              </h2>
              <ol class="rows" role="list">
                {dueProblems.map((p) => (
                  <li key={p.id}>
                    <a class="row rv-prob-row" href={`/problems/${p.id}`}>
                      <span class="rv-prob-main">
                        <span class="row-title">{p.title}</span>
                        <span class="count">
                          {p.category} · {p.dueLabel}
                        </span>
                      </span>
                      <span class="btn btn-sm">Practice →</span>
                    </a>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      ) : (
        <section class="rv-all" aria-label="All flashcards">
          <div class="rv-filter-row">
            <input
              class="field"
              type="search"
              value={filter}
              onInput={(e) => setFilter((e.target as HTMLInputElement).value)}
              placeholder="Filter cards by front, back, or source…"
              style="width:100%;max-width:360px"
            />
            <span class="count">
              {filteredCards.length} of {allCards.length}
            </span>
          </div>

          {filteredCards.length === 0 ? (
            <div class="empty">
              <p class="empty-title">{allCards.length === 0 ? 'No cards yet.' : 'No cards match this filter.'}</p>
            </div>
          ) : (
            <ol class="rows" role="list">
              {filteredCards.map((c) => (
                <li key={c.id} class="rv-list-item">
                  <div class="rv-list-row">
                    <div class="rv-list-main">
                      <div class="row-title" style="white-space:normal">
                        {c.front}
                      </div>
                      <div class="row-sub" style="white-space:normal;margin-top:3px">
                        {c.back.length > 180 ? `${c.back.slice(0, 180)}…` : c.back}
                      </div>
                      <div class="count" style="margin-top:6px">
                        {c.sourceTitle ? `${c.sourceTitle} · ` : ''}
                        reps {c.reps} · ease {c.ease.toFixed(2)} · {fmtDue(c.dueAt)}
                      </div>
                    </div>
                    <div class="rv-list-acts">
                      <button type="button" class="icon-btn" onClick={() => openEditCard(c)} aria-label="Edit card" title="Edit">
                        <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('pencil') }} />
                      </button>
                      <button type="button" class="icon-btn" onClick={() => void deleteCardById(c.id)} aria-label="Delete card" title="Delete">
                        <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('trash') }} />
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
    </div>
  );
}

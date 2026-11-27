// Cloudflare Workers SSR page router — 1:1 UI/UX parity with local Astro pages (strict CSP, zero inline scripts).
import type { SearchHit, SourceFormat } from '../../src/lib/types';
import {
  AVAILABILITY,
  CATEGORY_LABEL,
  domainLabel,
  dueLabel,
  fmtMinutes,
  pad2,
  paperDomain,
  plural,
  relTime,
  safeSnippet,
  tally,
  tocCounts,
} from '../../src/components/view';
import { getCloudSyncStatus } from './api';
import {
  allPractice,
  countDueCards,
  duePractice,
  getBookmarksRows,
  getCardsRows,
  getDeskData,
  getHighlightsRows,
  getLibraryRows,
  getNotesRows,
  getPapers,
  getPathProgress,
  getPathsWithProgress,
  getPractice,
  getQueueItem,
  listBookmarks,
  listNotes,
  pickPaperOfDay,
  sourceProgress,
  today,
} from './d1';
import type { AuthContext, CatalogData, Env, ProblemCategory } from './env';
import {
  docHref,
  getCatalog,
  getDocNeighbors,
  getRenderedDoc,
  getSourceToc,
  getTocSlice,
  pathFromUrl,
  rawHref,
  splitDocPath,
  TOC_FULL_LIMIT,
} from './r2';
import {
  breadcrumbs,
  countHtml,
  emptyState,
  esc,
  htmlResponse,
  icon,
  island,
  kbd,
  progressBar,
  renderAppShell,
  renderPairPage,
  statusTick,
  tagHtml,
  tocTree,
  type IconName,
} from './render-html';
import { CLOUD_SEARCH_KINDS, cloudSearch, type CloudSearchKind } from './search';

const PROBLEM_CATEGORIES: ProblemCategory[] = ['system-design', 'object-oriented-design', 'low-level-design'];
const FORMATS: SourceFormat[] = ['REPO', 'PDF', 'PAPER', 'WEB', 'PAGES'];
const SEARCH_LABEL: Record<string, string> = {
  all: 'All',
  docs: 'Docs',
  pdfs: 'PDFs',
  papers: 'Papers',
  problems: 'Problems',
  notes: 'Notes',
  highlights: 'Highlights',
  cards: 'Cards',
};
const SEARCH_ICON: Record<string, IconName> = {
  doc: 'file-text',
  pdf: 'file-pdf',
  paper: 'scroll',
  problem: 'graduation-cap',
  note: 'note-pencil',
  highlight: 'highlighter',
  card: 'cards',
};
const FORMAT_NAME: Record<string, string> = {
  html: 'saved web page',
  asciidoc: 'AsciiDoc',
  rst: 'reStructuredText',
  pdf: 'PDF',
};

const safeDecode = (s: string): string | null => {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
};

async function loadDueCounts(env: Env, catalog: CatalogData): Promise<{ dueProblems: number; dueCards: number }> {
  const [probs, cards] = await Promise.all([duePractice(env, catalog), countDueCards(env)]);
  return { dueProblems: probs.length, dueCards: cards };
}

const headingHint = (h?: string) => (h ? h.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 42) : '');

// ---------- Desk (/) ----------

async function renderDeskPage(env: Env, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const desk = await getDeskData(env, catalog, ctx);
  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));

  const firstRun = desk.continue.length === 0;
  const paths = desk.paths.map((p) => {
    const next = p.steps.find((s) => s.status !== 'done');
    return { ...p, href: next?.href ?? `/paths/${encodeURIComponent(p.id)}` };
  });
  const paper = desk.paperOfDay;
  const kickerOf = (sourceId: string, sourceTitle: string, title: string) => {
    const src = srcMap.get(sourceId);
    return src && (sourceTitle === title || sourceTitle.startsWith(title) || title.startsWith(sourceTitle))
      ? `${paperDomain(src.domain)} · ${src.format}`
      : sourceTitle;
  };
  const sidePaths = [...paths]
    .sort((a, b) => Number(b.steps.some((s) => s.status !== 'none')) - Number(a.steps.some((s) => s.status !== 'none')))
    .slice(0, 6);

  const todayMin = Math.round(desk.todaySeconds / 60);
  const goalMin = desk.dailyGoalMinutes;
  const goalPct = goalMin > 0 ? Math.min(100, Math.round((todayMin / goalMin) * 100)) : 0;
  const totalDue = desk.dueCardsCount + desk.reviewDue.length;

  // Heatmap: 26 week columns (Monday first, UTC consistent with d1.today())
  const WEEKS = 26;
  const minutes = new Map(desk.activity.map((a) => [a.date, a.seconds / 60]));
  const now = new Date();
  const todayKey = today(now);
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7) - (WEEKS - 1) * 7);
  const cells: { date: string; min: number; future: boolean }[] = [];
  for (let i = 0; i < WEEKS * 7; i++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + i);
    const key = today(d);
    cells.push({ date: key, min: minutes.get(key) ?? 0, future: key > todayKey });
  }
  const level = (m: number) => (m <= 0 ? 0 : m < 15 ? 1 : m < 30 ? 2 : m < 60 ? 3 : 4);
  const totalMin = Math.round(cells.reduce((n, c) => n + c.min, 0));
  const activeDays = cells.filter((c) => c.min > 0).length;
  const months = cells
    .filter((_, i) => i % 7 === 0)
    .map((c, w, all) =>
      w === 0 || c.date.slice(5, 7) !== all[w - 1]!.date.slice(5, 7)
        ? new Date(`${c.date}T00:00:00Z`).toLocaleString('en', { month: 'short', timeZone: 'UTC' })
        : '',
    );

  const queueHtml =
    desk.queue.length > 0
      ? `<section class="desk-section" aria-labelledby="queue-h" id="desk-queue-sec">
          <h2 class="label" id="queue-h">
            <span>Up next · today’s queue</span>
            <a href="/sync">Cache offline →</a>
          </h2>
          <ol class="rows" id="desk-queue-list" role="list">
            ${desk.queue
              .map(
                (q) => `<li data-queue-key="${esc(q.docKey)}">
                  <div class="row q-row">
                    ${statusTick(q.status)}
                    <a class="q-main" href="${esc(q.href)}">
                      <span class="kicker cont-src">${esc(kickerOf(q.sourceId, q.sourceTitle, q.title))}</span>
                      <span class="row-title">${esc(q.title)}</span>
                    </a>
                    <span class="q-acts">
                      <button type="button" class="icon-btn" data-q-offline="${esc(q.docKey)}" data-q-title="${esc(`${q.sourceTitle} · ${q.title}`)}" aria-label="Save offline" title="Save offline">${icon('cloud-down')}</button>
                      <button type="button" class="icon-btn" data-q-remove="${esc(q.docKey)}" aria-label="Remove from queue" title="Remove from queue">${icon('x')}</button>
                    </span>
                  </div>
                </li>`,
              )
              .join('')}
          </ol>
        </section>`
      : '';

  const mainSectionHtml = firstRun
    ? `<section class="desk-section" aria-labelledby="start-h">
        <h2 class="label" id="start-h">
          <span>Nothing read yet · pick a path</span>
          <a href="/library">Library →</a>
        </h2>
        <ol class="rows" role="list">
          ${paths
            .map(
              (p, i) => `<li>
                <div class="row desk-path-row">
                  <span class="num">${pad2(i + 1)}</span>
                  <a class="row-title" href="/paths/${encodeURIComponent(p.id)}">${esc(p.title)}</a>
                  <span class="kicker desk-n">${p.total} sources</span>
                  <a class="btn btn-sm" href="${esc(p.href)}">Start ${icon('arrow-right')}</a>
                </div>
              </li>`,
            )
            .join('')}
        </ol>
      </section>`
    : `<section class="desk-section" aria-labelledby="cont-h">
        <h2 class="label" id="cont-h">
          <span>Continue reading</span>
          <a href="/library?sort=last&amp;group=flat">All recent →</a>
        </h2>
        <ol class="rows" id="desk-cont-list" role="list">
          ${desk.continue
            .map((c, idx) => {
              const pctNum = Math.round(c.progress * 100);
              const hint = c.position.page ? `p. ${c.position.page}` : c.position.heading ? headingHint(c.position.heading) : '';
              const effectiveTick = c.status === 'done' ? 'done' : 'reading';
              return `<li${idx >= 4 ? ' class="cont-extra"' : ''}>
                <a class="row cont-row" href="${esc(c.href)}">
                  ${statusTick(effectiveTick)}
                  <span class="cont-main">
                    <span class="kicker cont-src">${esc(kickerOf(c.sourceId, c.sourceTitle, c.title))}${hint ? ` · ${esc(hint)}` : ''}</span>
                    <span class="row-title">${esc(c.title)}</span>
                    ${pctNum > 0 ? progressBar(pctNum, 100, 'Position in doc') : ''}
                  </span>
                  <span class="cont-side">
                    <span class="count">${c.position.page ? `p. ${c.position.page}` : pctNum > 0 ? `${pctNum}%` : 'started'}</span>
                    <span class="count">${esc(relTime(c.updatedAt))}</span>
                  </span>
                </a>
              </li>`;
            })
            .join('')}
        </ol>
        ${
          desk.continue.length > 4
            ? `<button type="button" class="btn btn-ghost btn-sm cont-more-btn" id="desk-cont-more" data-total="${desk.continue.length}">Show all ${desk.continue.length} recent</button>`
            : ''
        }
      </section>`;

  const dueHtml =
    totalDue > 0
      ? `<div class="desk-due-box">
          <div class="desk-due-counts mono">
            <span>${desk.dueCardsCount} ${desk.dueCardsCount === 1 ? 'card' : 'cards'}</span>
            <span class="faint">·</span>
            <span>${desk.reviewDue.length} ${desk.reviewDue.length === 1 ? 'problem' : 'problems'}</span>
          </div>
          ${
            desk.reviewDue.length > 0
              ? `<ul class="desk-due" role="list">${desk.reviewDue
                  .slice(0, 4)
                  .map(
                    (d) => `<li>
                      <a href="/problems/${encodeURIComponent(d.id)}">
                        <span class="desk-due-title">${esc(d.title)}</span>
                        <span class="count">${esc(CATEGORY_LABEL[d.category] ?? d.category)} · ${esc(dueLabel(d.nextReviewAt))}</span>
                      </a>
                    </li>`,
                  )
                  .join('')}</ul>`
              : ''
          }
          <a class="btn btn-primary btn-sm" href="/review">Start review ${icon('arrow-right')}</a>
        </div>`
      : `<p class="desk-empty">All caught up. Add flashcards from any chapter or the <a href="/review">Review</a> screen, or practice a <a href="/problems">design problem →</a></p>`;

  const sidePathsHtml = !firstRun
    ? `<section class="panel desk-block" aria-labelledby="paths-h">
        <h2 class="label" id="paths-h">
          <span>Paths</span>
          <a href="/paths">All ${paths.length} →</a>
        </h2>
        <ul class="desk-paths" role="list">
          ${sidePaths
            .map(
              (p) => `<li>
                <a href="/paths/${encodeURIComponent(p.id)}">
                  <span class="desk-path-top">
                    <span class="desk-path-title">${esc(p.title)}</span>
                    ${countHtml(p.done, p.total)}
                  </span>
                  ${progressBar(p.done, p.total, `${p.title}: steps done`)}
                </a>
              </li>`,
            )
            .join('')}
        </ul>
      </section>`
    : '';

  const bookmarksHtml =
    desk.bookmarks.length > 0
      ? `<section class="panel desk-block" aria-labelledby="bm-h">
          <h2 class="label" id="bm-h">
            <span>Bookmarks</span>
            <a href="/notes?tab=bookmarks">All →</a>
          </h2>
          <ul class="desk-due" role="list">
            ${desk.bookmarks
              .slice(0, 5)
              .map(
                (b) => `<li>
                  <a href="${esc(b.href)}">
                    <span class="desk-due-title">${esc(b.label || b.docTitle)}</span>
                    <span class="count">${esc(b.sourceTitle)}${b.page ? ` · p. ${b.page}` : ''}</span>
                  </a>
                </li>`,
              )
              .join('')}
          </ul>
        </section>`
      : '';

  const podHtml = paper
    ? `<div class="pod">
        <a class="pod-title serif" href="${esc(paper.href)}">${esc(paper.title)}</a>
        <p class="pod-meta">
          <span class="mono">${paper.year ?? 'n.d.'}</span>
          ${tagHtml(paper.domain, paperDomain(paper.domain))}
          ${paper.pages ? `<span class="count">${paper.pages} pp.</span>` : ''}
        </p>
        <a class="btn btn-sm" href="${esc(paper.href)}">${
          paper.status === 'reading' ? `Continue${paper.page ? ` at p. ${paper.page}` : ''}` : 'Open PDF'
        } ${icon('arrow-right')}</a>
      </div>`
    : `<p class="desk-empty">No unread downloaded papers. <a href="/papers">Papers →</a></p>`;

  const bodyHtml = `<main class="page">
    <header class="page-head desk-head">
      <div class="desk-title-row">
        <div>
          <p class="kicker">Desk · ${esc(todayKey)}</p>
          <h1 class="page-title">Desk</h1>
        </div>
      </div>

      <div class="desk-telemetry" role="region" aria-label="Daily study telemetry">
        <div class="tel-goal-wrap">
          <button type="button" class="tel-item tel-goal-btn" id="desk-goal-btn" data-goal="${goalMin}" data-today="${todayMin}" aria-expanded="false" aria-controls="desk-goal-pop" title="Click to adjust daily reading goal">
            ${icon('clock')}
            <span class="mono" id="desk-goal-text">${todayMin}/${goalMin}m</span>
            <span class="bar tel-bar${goalPct >= 100 ? ' is-ok' : ''}" aria-hidden="true"><span id="desk-goal-fill" style="width:${goalPct}%"></span></span>
          </button>
          <form class="popover overlay goal-pop" id="desk-goal-pop" hidden>
            <p class="label" style="margin:0">Daily reading goal</p>
            <div class="goal-presets">
              ${[15, 30, 45, 60, 90]
                .map((m) => `<button type="button" class="btn btn-sm" data-goal-preset="${m}" aria-pressed="${m === goalMin ? 'true' : 'false'}">${m}m</button>`)
                .join('')}
            </div>
            <div class="goal-custom">
              <input class="field mono" type="number" id="desk-goal-input" min="5" max="600" step="5" value="${goalMin}" aria-label="Minutes per day" />
              <button type="submit" class="btn btn-primary btn-sm">Save</button>
            </div>
          </form>
        </div>

        <span class="tel-sep" aria-hidden="true">·</span>
        <span class="tel-item mono" title="Longest streak: ${desk.longestStreak}d">
          ${icon('flame', 16, desk.streakDays > 0 ? 'tel-ok' : '')}
          <span>${desk.streakDays}d streak</span>
        </span>
        <span class="tel-sep" aria-hidden="true">·</span>
        <a class="tel-item mono${totalDue > 0 ? ' tel-accent' : ''}" href="/review">
          ${icon('cards')}
          <span>${totalDue} due</span>
        </a>
        <span class="tel-sep" aria-hidden="true">·</span>
        <a class="tel-item mono" href="#queue-h">
          ${icon('pin')}
          <span id="desk-queue-count">${desk.queue.length} queued</span>
        </a>
        <span class="tel-sep" aria-hidden="true">·</span>
        <span class="tel-item mono">${desk.doneDocs} done</span>
        <span class="tel-sep" aria-hidden="true">·</span>
        <span class="tel-item mono">${desk.solidProblems} solid</span>
        <span class="tel-sep" aria-hidden="true">·</span>
        <span class="tel-item mono">${desk.readPapers} papers</span>
      </div>
    </header>

    <div class="desk-grid">
      <div class="desk-main">
        ${queueHtml}
        ${mainSectionHtml}
      </div>

      <aside class="desk-side">
        <section class="panel desk-block" aria-labelledby="due-h">
          <h2 class="label" id="due-h">
            <span>Due today</span>
            <a href="/review">Drill (${totalDue}) →</a>
          </h2>
          ${dueHtml}
        </section>
        ${sidePathsHtml}
        ${bookmarksHtml}
        <section class="panel desk-block" aria-labelledby="pod-h">
          <h2 class="label" id="pod-h">
            <span>Paper of the day</span>
            <a href="/papers">Timeline →</a>
          </h2>
          ${podHtml}
        </section>
      </aside>
    </div>

    <section class="section" aria-labelledby="heat-h">
      <h2 class="label" id="heat-h">
        <span>Reading time · last 26 weeks</span>
        <span class="count">${esc(plural(activeDays, 'day'))} · ${esc(fmtMinutes(totalMin))}</span>
      </h2>
      <div class="panel heat-panel">
        <div class="heat-wrap">
          <div class="heat-days count" aria-hidden="true">
            <span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span><span></span>
          </div>
          <div>
            <div class="heat-months count" aria-hidden="true">${months.map((m) => `<span>${esc(m)}</span>`).join('')}</div>
            <div class="heat" role="img" aria-label="${esc(`Reading time per day, last 26 weeks: ${fmtMinutes(totalMin)} on ${plural(activeDays, 'day')}`)}">
              ${cells
                .map((c) => `<i data-l="${level(c.min)}"${c.future ? ' class="is-future"' : ''} title="${esc(`${c.date}: ${Math.round(c.min)} min`)}"></i>`)
                .join('')}
            </div>
          </div>
        </div>
        <div class="heat-legend count">
          <span>less</span>
          <span class="heat">${[0, 1, 2, 3, 4].map((l) => `<i data-l="${l}"></i>`).join('')}</span>
          <span>more · 15 / 30 / 60 min</span>
        </div>
      </div>
    </section>
  </main>`;

  return htmlResponse(
    renderAppShell({
      title: 'Desk',
      nav: 'desk',
      dueProblems: desk.reviewDue.length,
      dueCards: desk.dueCardsCount,
      bodyHtml,
    }),
  );
}

// ---------- Library (/library) ----------

async function renderLibraryPage(env: Env, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [sources, due] = await Promise.all([getLibraryRows(env, catalog), loadDueCounts(env, catalog)]);

  const rows = sources.map((s, i) => {
    const t = { done: s.doneCount, total: s.docCount };
    const pdf = s.kind === 'file';
    const unavailable = s.status === 'manual' || s.status === 'failed' || s.status === 'pending';
    const reading = t.total > 0 && t.done >= t.total ? 'done' : s.lastOpened ? 'reading' : 'none';
    let progressText = '';
    let pct = 0;
    if (pdf) {
      progressText = s.pdfPage ? `p. ${s.pdfPage}${s.pdfPages ? `/${s.pdfPages}` : ''}` : s.pdfPages ? `${s.pdfPages} pp.` : '';
      pct = reading === 'done' ? 100 : s.pdfPage && s.pdfPages ? Math.min(100, Math.round((s.pdfPage / s.pdfPages) * 100)) : 0;
    } else if (t.total > 0) {
      progressText = t.done > 0 ? `${t.done}/${t.total}` : `${t.total} docs`;
      pct = Math.round((t.done / t.total) * 100);
    }
    return { s, i, title: s.title, t, last: s.lastOpened ?? '', reading, unavailable, progressText, pct } as const;
  });

  const domains = [...new Set(sources.map((s) => s.domain))].sort();
  const groups = domains.map((d) => ({
    d,
    rows: rows.filter((r) => r.s.domain === d).sort((a, b) => Number(a.unavailable) - Number(b.unavailable) || a.i - b.i),
  }));
  const totalDocs = rows.reduce((n, r) => n + r.t.total, 0);
  const doneDocs = rows.reduce((n, r) => n + r.t.done, 0);

  const groupsHtml = groups
    .map(
      (g) => `<li class="lib-group" data-group-head="${esc(g.d)}">
          ${tagHtml(g.d)}
          <span class="count">${g.rows.length}</span>
        </li>
        ${g.rows
          .map((r) => {
            const unavailHtml = r.unavailable
              ? `<span class="row-sub">${
                  r.s.status === 'manual'
                    ? '<span class="state-warn">Not downloaded</span>'
                    : r.s.status === 'failed'
                      ? '<span class="state-danger">Unavailable</span>'
                      : '<span>Downloading</span>'
                }</span>`
              : '';
            const tickHtml =
              r.s.status === 'failed'
                ? statusTick('failed')
                : r.s.status === 'manual' || r.s.status === 'pending'
                  ? statusTick('missing', AVAILABILITY[r.s.status])
                  : statusTick(r.reading);
            return `<li class="lib-item" data-i="${r.i}" data-title="${esc(`${r.s.title} ${r.s.id}`.toLowerCase())}" data-sort-title="${esc(r.title.toLowerCase())}" data-domain="${esc(r.s.domain)}" data-format="${esc(r.s.format)}" data-status="${r.unavailable ? 'unavailable' : r.reading}" data-last="${esc(r.last)}" data-progress="${r.pct}" data-unavail="${r.unavailable ? '1' : '0'}" data-size="${r.s.sizeBytes}">
              <a class="row lib-row" href="${esc(r.s.href)}">
                <span class="num">${String(r.i + 1).padStart(3, '0')}</span>
                <span class="lib-main">
                  <span class="row-title lib-title">${esc(r.title)}</span>
                  <span class="lib-mobile-meta count">${esc(r.s.format)}${r.progressText ? ` · ${esc(r.progressText)}` : ''}</span>
                  ${unavailHtml}
                </span>
                <span class="lib-fmt"><span class="fmt">${esc(r.s.format)}</span></span>
                <span class="lib-domain">${tagHtml(r.s.domain)}</span>
                <span class="lib-prog">
                  <span class="count">${esc(r.progressText)}</span>
                  ${r.pct > 0 && !r.unavailable ? progressBar(r.pct, 100, `${r.title}: progress`) : ''}
                </span>
                <span class="lib-tick">${tickHtml}</span>
              </a>
            </li>`;
          })
          .join('')}`,
    )
    .join('');

  const bodyHtml = `<main class="page">
    <header class="page-head">
      <p class="kicker">Library</p>
      <h1 class="page-title">All sources</h1>
      <p class="meta page-sub">${sources.length} sources · ${totalDocs.toLocaleString('en')} docs · ${doneDocs.toLocaleString('en')} done</p>
    </header>

    <form class="lib-tools" id="lib-tools" role="search">
      <div class="lib-search-row">
        <label class="lib-q">
          ${icon('search')}
          <span class="sr-only">Filter by title</span>
          <input class="field" type="search" name="q" placeholder="Filter by title…" autocomplete="off" />
        </label>
        <button type="button" class="btn btn-sm lib-filter-toggle" id="lib-filter-toggle" aria-expanded="false" aria-controls="lib-filter-panel">
          ${icon('sliders')}
          <span>Filters</span>
          <span class="count" id="lib-filter-badge" hidden></span>
        </button>
      </div>
      <div class="lib-filters" id="lib-filter-panel">
        <select class="select" name="domain" aria-label="Domain">
          <option value="">All domains</option>
          ${domains.map((d) => `<option value="${esc(d)}">${esc(domainLabel(d))}</option>`).join('')}
        </select>
        <select class="select" name="format" aria-label="Format">
          <option value="">All formats</option>
          ${FORMATS.map((f) => `<option value="${f}">${f}</option>`).join('')}
        </select>
        <select class="select" name="status" aria-label="Status">
          <option value="">Any status</option>
          <option value="none">Not started</option>
          <option value="reading">In progress</option>
          <option value="done">Done</option>
          <option value="unavailable">Unavailable</option>
        </select>
        <span class="lib-tools-gap"></span>
        <select class="select" name="sort" aria-label="Sort">
          <option value="">Default order</option>
          <option value="title">Title</option>
          <option value="last">Last opened</option>
          <option value="progress">Progress</option>
          <option value="size">Size</option>
        </select>
        <div class="tabs" role="group" aria-label="Grouping">
          <button type="button" data-group="domain" aria-pressed="true">By domain</button>
          <button type="button" data-group="flat" aria-pressed="false">Flat</button>
        </div>
      </div>
    </form>
    <p class="meta lib-count" id="lib-count" aria-live="polite">${sources.length} of ${sources.length}</p>

    <ol class="rows lib-rows" id="lib-rows" role="list">${groupsHtml}</ol>
    <div id="lib-empty" hidden>
      <div class="empty">
        <p class="empty-title">No sources match these filters.</p>
        <p>Change a filter or clear them all.</p>
        <div class="empty-actions"><button type="button" class="btn" id="lib-clear">Clear filters</button></div>
      </div>
    </div>
  </main>`;

  return htmlResponse(renderAppShell({ title: 'Library', nav: 'library', ...due, bodyHtml }));
}

// ---------- Paths (/paths & /paths/:id) ----------

async function renderPathsIndexPage(env: Env, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [rawPaths, due] = await Promise.all([getPathsWithProgress(env, catalog, ctx), loadDueCounts(env, catalog)]);
  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));

  const paths = rawPaths.map((p) => {
    const next = p.steps.find((s) => s.status !== 'done' && srcMap.get(s.source)?.kind !== 'link') ?? p.steps.find((s) => s.status !== 'done');
    return { ...p, continueHref: next?.href ?? null, started: p.steps.some((s) => s.status !== 'none') };
  });

  const listHtml =
    paths.length === 0
      ? emptyState('No paths yet.', '<p>Add ordered steps to <code>curation/paths.yaml</code> and reload.</p>')
      : `<ol class="rows" role="list">${paths
          .map(
            (p, i) => `<li>
              <div class="row path-row">
                <span class="num">${pad2(i + 1)}</span>
                <a class="path-title" href="/paths/${encodeURIComponent(p.id)}">
                  <span class="row-title">${esc(p.title)}</span>
                  <span class="kicker path-n">${p.total} sources</span>
                </a>
                <span class="path-prog">
                  ${countHtml(p.done, p.total)}
                  ${progressBar(p.done, p.total, `${p.title}: steps done`)}
                </span>
                ${
                  p.continueHref
                    ? `<a class="btn btn-sm" href="${esc(p.continueHref)}">${p.started ? 'Continue' : 'Start'} ${icon('arrow-right')}</a>`
                    : '<span class="count">Done</span>'
                }
              </div>
            </li>`,
          )
          .join('')}</ol>`;

  const bodyHtml = `<main class="page">
    <header class="page-head">
      <p class="kicker">Paths</p>
      <h1 class="page-title">Learning paths</h1>
      <p class="meta page-sub">${paths.length} paths · from curation/paths.yaml</p>
    </header>
    ${listHtml}
  </main>`;

  return htmlResponse(renderAppShell({ title: 'Paths', nav: 'paths', ...due, bodyHtml }));
}

async function renderPathDetailPage(env: Env, id: string, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [found, due] = await Promise.all([getPathProgress(env, catalog, id, ctx), loadDueCounts(env, catalog)]);
  if (!found) return new Response('Not found', { status: 404 });

  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));
  const steps = found.steps.map((st) => ({ st, src: srcMap.get(st.source), t: { done: st.done, total: st.total } }));
  const next = steps.find((s) => s.st.status !== 'done');
  const continueHref = next?.st.href ?? null;
  const started = found.steps.some((s) => s.status !== 'none');

  const bodyHtml = `<main class="page">
    ${breadcrumbs([{ label: 'Paths', href: '/paths' }, { label: found.title }])}
    <header class="page-head pd-head">
      <p class="kicker">Path · ${found.total} sources</p>
      <h1 class="page-title">${esc(found.title)}</h1>
      <div class="pd-prog">
        ${countHtml(found.done, found.total)}
        ${progressBar(found.done, found.total, 'Steps done')}
      </div>
      ${
        continueHref
          ? `<div class="page-actions"><a class="btn btn-primary" href="${esc(continueHref)}">${started ? 'Continue' : 'Start'} ${icon('arrow-right')}</a></div>`
          : ''
      }
    </header>

    <ol class="rows" role="list">
      ${steps
        .map((s, i) => {
          const unavailable = s.src && (s.src.status === 'manual' || s.src.status === 'failed' || s.src.status === 'pending');
          return `<li>
            <a class="row step-row" href="${esc(s.st.href)}">
              <span class="num">${pad2(i + 1)}</span>
              <span class="step-main">
                <span class="row-title">${esc(s.st.title)}</span>
                <span class="row-sub">
                  ${s.src ? tagHtml(s.src.domain) : `<span>Unknown source: ${esc(s.st.source)}</span>`}
                  ${s.src ? `<span class="mono faint">${esc(s.src.format)}</span>` : ''}
                  ${unavailable && s.src ? `<span class="warn">${esc(AVAILABILITY[s.src.status])}</span>` : ''}
                </span>
              </span>
              <span class="step-count">${s.t.total > 1 ? countHtml(s.t.done, s.t.total) : ''}</span>
              <span class="step-tick">${unavailable && s.src ? statusTick(s.src.status === 'failed' ? 'failed' : 'missing') : statusTick(s.st.status)}</span>
            </a>
          </li>`;
        })
        .join('')}
    </ol>
  </main>`;

  return htmlResponse(renderAppShell({ title: found.title, nav: 'paths', ...due, bodyHtml }));
}

// ---------- Problems (/problems & /problems/:id) ----------

async function renderProblemsPage(env: Env, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [states, dueCards] = await Promise.all([allPractice(env), countDueCards(env)]);
  const problems = catalog.problems;
  const groups = PROBLEM_CATEGORIES.map((c) => ({ c, rows: problems.filter((p) => p.category === c) })).filter((g) => g.rows.length);
  const TICK = { new: 'none', attempted: 'reading', solid: 'done' } as const;
  const now = Date.now();
  const dueItems = problems.filter((p) => {
    const s = states.get(p.id);
    return s?.nextReviewAt && Date.parse(s.nextReviewAt) <= now;
  });
  const nextDue = [...dueItems].sort((a, b) => Date.parse(states.get(a.id)!.nextReviewAt!) - Date.parse(states.get(b.id)!.nextReviewAt!))[0];
  const unstartedIds = problems.filter((p) => (states.get(p.id)?.status ?? 'new') === 'new').map((p) => p.id);
  const practiced = [...states.values()].filter((s) => s.status !== 'new').length;

  const contentHtml =
    problems.length === 0
      ? emptyState('No problems listed.', '<p>Generate <code>curation/problems.yaml</code> with <code>npm run problems</code>, then reload.</p>')
      : `<div class="prob-tools" id="prob-tools">
          <label class="prob-q">
            ${icon('search')}
            <span class="sr-only">Filter problems</span>
            <input class="field" type="search" id="prob-filter" placeholder="Filter problems…" autocomplete="off" />
          </label>
          <div class="tabs" role="group" aria-label="Status">
            <button type="button" data-prob-status="" aria-pressed="true">All</button>
            <button type="button" data-prob-status="due" aria-pressed="false">Due</button>
            <button type="button" data-prob-status="attempted" aria-pressed="false">In progress</button>
            <button type="button" data-prob-status="new" aria-pressed="false">New</button>
            <button type="button" data-prob-status="solid" aria-pressed="false">Solid</button>
          </div>
          <span class="prob-gap"></span>
          ${
            nextDue
              ? `<a class="btn btn-primary btn-sm" href="/problems/${encodeURIComponent(nextDue.id)}">Practice next due ${icon('arrow-right')}</a>`
              : unstartedIds.length > 0
                ? `<button type="button" class="btn btn-sm" id="prob-random" data-ids="${esc(JSON.stringify(unstartedIds))}">${icon('shuffle')} Random unstarted</button>`
                : ''
          }
        </div>
        <p class="meta prob-count" id="prob-count" aria-live="polite">${problems.length} of ${problems.length}</p>

        <div id="prob-groups">
          ${groups
            .map(
              (g) => `<section class="section prob-group" aria-labelledby="cat-${esc(g.c)}">
                <h2 class="label" id="cat-${esc(g.c)}">
                  <span>${esc(CATEGORY_LABEL[g.c] ?? g.c)}</span>
                  <span class="count" data-cat-count>${g.rows.length}</span>
                </h2>
                <ol class="rows" role="list">
                  ${g.rows
                    .map((p, i) => {
                      const s = states.get(p.id);
                      const status = s?.status ?? 'new';
                      const isDue = Boolean(s?.nextReviewAt && Date.parse(s.nextReviewAt) <= now);
                      return `<li class="prob-item" data-title="${esc(p.title.toLowerCase())}" data-status="${status}" data-due="${isDue ? '1' : '0'}">
                        <a class="row prob-row" href="/problems/${encodeURIComponent(p.id)}">
                          <span class="num">${pad2(i + 1)}</span>
                          <span class="prob-main">
                            <span class="row-title">${esc(p.title)}</span>
                            <span class="row-sub">${p.sections.length} steps</span>
                          </span>
                          <span class="count prob-status s-${status}">${status}</span>
                          <span class="count prob-next${isDue ? ' is-due' : ''}">${s?.nextReviewAt ? esc(dueLabel(s.nextReviewAt)) : '—'}</span>
                          ${statusTick(TICK[status], status)}
                        </a>
                      </li>`;
                    })
                    .join('')}
                </ol>
              </section>`,
            )
            .join('')}
        </div>
        <div id="prob-empty" hidden>
          <div class="empty">
            <p class="empty-title">No problems match these filters.</p>
            <div class="empty-actions"><button type="button" class="btn" id="prob-clear">Clear filters</button></div>
          </div>
        </div>`;

  const bodyHtml = `<main class="page">
    <header class="page-head">
      <p class="kicker">Problems</p>
      <h1 class="page-title">Design problems</h1>
      <p class="meta page-sub">${problems.length} problems · ${practiced} practiced · ${dueItems.length} due for review</p>
    </header>
    ${contentHtml}
  </main>`;

  return htmlResponse(renderAppShell({ title: 'Problems', nav: 'problems', dueProblems: dueItems.length, dueCards, bodyHtml }));
}

async function renderProblemDetailPage(env: Env, id: string, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const problem = catalog.problems.find((p) => p.id === id);
  if (!problem) return new Response('Not found', { status: 404 });

  const [state, due] = await Promise.all([getPractice(env, problem.id), loadDueCounts(env, catalog)]);
  const sections = problem.sections.map((s) => ({ heading: s.heading, html: s.html }));

  const bodyHtml = `<main class="page practice-page">
    ${breadcrumbs([{ label: 'Problems', href: '/problems' }, { label: problem.title }])}
    <header class="practice-head">
      <p class="kicker">${esc(CATEGORY_LABEL[problem.category] ?? problem.category)} · ${sections.length} steps</p>
      <h1 class="page-title">${esc(problem.title)}</h1>
      <p class="meta">
        <a href="${esc(docHref(problem.sourceId, problem.docPath))}">Reference chapter →</a> · status ${esc(state.status)}
      </p>
    </header>
    ${island('Practice', { id: problem.id, promptHtml: problem.promptHtml, sections, initial: state })}
  </main>`;

  return htmlResponse(renderAppShell({ title: `${problem.title} · Problems`, nav: 'problems', ...due, bodyHtml }));
}

// ---------- Papers (/papers) ----------

async function renderPapersPage(url: URL, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [all, due] = await Promise.all([getPapers(env, catalog), loadDueCounts(env, catalog)]);

  const q = url.searchParams;
  const domain = q.get('domain') === 'systems' || q.get('domain') === 'ml' ? q.get('domain')! : '';
  const unread = q.get('unread') === '1';
  const order = q.get('order') === 'old' ? 'old' : 'new';

  const papers = all.filter((p) => (!domain || p.domain === `papers/${domain}`) && (!unread || p.status !== 'done'));
  const years = [...new Set(papers.map((p) => p.year))].sort((a, b) => (order === 'new' ? (b ?? 0) - (a ?? 0) : (a ?? 0) - (b ?? 0)));
  const pod = pickPaperOfDay(all);
  const read = all.filter((p) => p.status === 'done').length;

  const link = (patch: Record<string, string>) => {
    const p = new URLSearchParams({
      ...(domain ? { domain } : {}),
      ...(unread ? { unread: '1' } : {}),
      ...(order === 'old' ? { order } : {}),
      ...patch,
    });
    for (const [k, v] of [...p]) if (!v) p.delete(k);
    const s = p.toString();
    return s ? `/papers?${s}` : '/papers';
  };

  const podHtml = pod
    ? `<section class="panel pod papers-pod" aria-labelledby="pod-h">
        <p class="label" id="pod-h">Paper of the day</p>
        <a class="pod-title serif" href="${esc(pod.href)}">${esc(pod.title)}</a>
        <p class="pod-meta">
          <span class="mono">${pod.year ?? 'n.d.'}</span>
          ${tagHtml(pod.domain, paperDomain(pod.domain))}
          ${pod.pages ? `<span class="count">${pod.pages} pp.</span>` : ''}
        </p>
        <a class="btn btn-primary btn-sm" href="${esc(pod.href)}">${
          pod.status === 'reading' ? `Continue${pod.page ? ` at p. ${pod.page}` : ''}` : 'Open PDF'
        } ${icon('arrow-right')}</a>
      </section>`
    : '';

  const timelineHtml =
    papers.length === 0
      ? emptyState('No papers match these filters.', '', '<a class="btn" href="/papers">Show all papers</a>')
      : `<div class="timeline" id="papers-timeline">
          ${years
            .map(
              (y) => `<section class="year" data-year-group>
                <h2 class="year-h mono">${y ?? 'n.d.'}</h2>
                <ol class="rows" role="list">
                  ${papers
                    .filter((p) => p.year === y)
                    .map((p) => {
                      const missing = p.sourceStatus !== 'ok';
                      const progStr = missing
                        ? AVAILABILITY[p.sourceStatus]
                        : p.page
                          ? `p. ${p.page}${p.pages ? `/${p.pages}` : ''}`
                          : p.pages
                            ? `${p.pages} pp.`
                            : '';
                      const mobMeta = `${paperDomain(p.domain)}${progStr ? ` · ${progStr}` : ''}`;
                      return `<li class="paper-item" data-search="${esc(`${p.title} ${p.year ?? ''}`.toLowerCase())}">
                        <a class="row paper-row" href="${esc(missing ? `/s/${encodeURIComponent(p.id)}` : p.href)}">
                          <span class="paper-main">
                            <span class="paper-title serif">${esc(p.title)}</span>
                            <span class="paper-mobile-meta count">${esc(mobMeta)}</span>
                          </span>
                          <span class="paper-domain">${tagHtml(p.domain, paperDomain(p.domain))}</span>
                          <span class="count paper-prog">${esc(progStr)}</span>
                          ${missing ? statusTick(p.sourceStatus === 'failed' ? 'failed' : 'missing') : statusTick(p.status)}
                          <span class="paper-open">${missing ? 'Details' : p.status === 'reading' ? 'Continue' : 'Open'}</span>
                        </a>
                      </li>`;
                    })
                    .join('')}
                </ol>
              </section>`,
            )
            .join('')}
        </div>
        <div id="papers-empty" hidden>
          <div class="empty">
            <p class="empty-title">No papers match this search.</p>
            <div class="empty-actions"><button type="button" class="btn" id="papers-clear">Clear search</button></div>
          </div>
        </div>`;

  const bodyHtml = `<main class="page">
    <header class="page-head">
      <p class="kicker">Papers</p>
      <h1 class="page-title">Papers</h1>
      <p class="meta page-sub">${all.length} papers · ${read} read</p>
    </header>
    ${podHtml}
    <nav class="papers-tools" aria-label="Filters">
      <label class="papers-q">
        ${icon('search')}
        <span class="sr-only">Filter papers</span>
        <input class="field" type="search" id="papers-filter" placeholder="Filter by title or year…" autocomplete="off" />
      </label>
      <div class="tabs" role="group" aria-label="Domain">
        <a href="${esc(link({ domain: '' }))}"${domain === '' ? ' aria-current="true"' : ''}>All</a>
        <a href="${esc(link({ domain: 'systems' }))}"${domain === 'systems' ? ' aria-current="true"' : ''}>Systems</a>
        <a href="${esc(link({ domain: 'ml' }))}"${domain === 'ml' ? ' aria-current="true"' : ''}>ML</a>
      </div>
      <div class="tabs" role="group" aria-label="Status">
        <a href="${esc(link({ unread: unread ? '' : '1' }))}"${unread ? ' aria-current="true"' : ''}>Unread only</a>
      </div>
      <span class="papers-gap"></span>
      <div class="tabs" role="group" aria-label="Order">
        <a href="${esc(link({ order: '' }))}"${order === 'new' ? ' aria-current="true"' : ''}>Newest first</a>
        <a href="${esc(link({ order: 'old' }))}"${order === 'old' ? ' aria-current="true"' : ''}>Oldest first</a>
      </div>
    </nav>
    ${timelineHtml}
  </main>`;

  return htmlResponse(renderAppShell({ title: 'Papers', nav: 'papers', ...due, bodyHtml }));
}

// ---------- Notes (/notes) ----------

async function renderNotesPage(url: URL, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [rawNotes, highlights, bookmarks, cards, due] = await Promise.all([
    getNotesRows(env, catalog, 500, ctx),
    getHighlightsRows(env, catalog, { limit: 500 }, ctx),
    getBookmarksRows(env, catalog, 500, ctx),
    getCardsRows(env, catalog, { limit: 500 }, ctx),
    loadDueCounts(env, catalog),
  ]);
  const notes = rawNotes.filter((n) => n.body.trim());

  const tabParam = url.searchParams.get('tab');
  const initialTab = tabParam === 'highlights' || tabParam === 'bookmarks' || tabParam === 'cards' ? tabParam : 'notes';

  const bodyHtml = `<main class="page">
    <header class="page-head">
      <p class="kicker">Personal study log</p>
      <h1 class="page-title">Notes &amp; highlights</h1>
      <p class="meta page-sub" id="nb-sub">
        <span id="nb-note-count">${notes.length}</span> notes ·
        <span id="nb-hl-count">${highlights.length}</span> highlights ·
        <span id="nb-bm-count">${bookmarks.length}</span> bookmarks ·
        <span id="nb-card-count">${cards.length}</span> cards
      </p>
    </header>

    <div class="nb-tools">
      <div class="tabs nb-tabs" role="tablist" aria-label="View">
        <button type="button" role="tab" data-nb-tab="notes" aria-selected="${initialTab === 'notes' ? 'true' : 'false'}">
          <span>Notes</span><span class="mono nb-tab-n" data-count="notes">${notes.length}</span>
        </button>
        <button type="button" role="tab" data-nb-tab="highlights" aria-selected="${initialTab === 'highlights' ? 'true' : 'false'}">
          <span>Highlights</span><span class="mono nb-tab-n" data-count="highlights">${highlights.length}</span>
        </button>
        <button type="button" role="tab" data-nb-tab="bookmarks" aria-selected="${initialTab === 'bookmarks' ? 'true' : 'false'}">
          <span>Bookmarks</span><span class="mono nb-tab-n" data-count="bookmarks">${bookmarks.length}</span>
        </button>
        <button type="button" role="tab" data-nb-tab="cards" aria-selected="${initialTab === 'cards' ? 'true' : 'false'}">
          <span>Cards</span><span class="mono nb-tab-n" data-count="cards">${cards.length}</span>
        </button>
      </div>
      <label class="nb-q">
        ${icon('search')}
        <span class="sr-only">Filter study items</span>
        <input class="field" type="search" id="nb-filter" placeholder="Filter notes, highlights, bookmarks, cards…" autocomplete="off" />
      </label>
    </div>

    <section id="nb-panel-notes" role="tabpanel"${initialTab !== 'notes' ? ' hidden' : ''}>
      <div data-empty="notes"${notes.length > 0 ? ' hidden' : ''}>
        ${emptyState('No notes yet.', `<p>Open any document and tap Notes (or press ${kbd('n')} on desktop) to write beside it. Notes save as you type.</p>`, '<a class="btn btn-sm" href="/library">Open the library</a>')}
      </div>
      ${
        notes.length > 0
          ? `<ol class="rows" id="nb-notes-list" role="list">${notes
              .map(
                (n) => `<li class="note-item" data-id="${n.id}" data-kind="note" data-search="${esc(`${n.sourceTitle} ${n.docTitle} ${n.body}`.toLowerCase())}">
                  <div class="note-row">
                    <a class="note-head" href="${esc(n.href)}">
                      <span class="kicker">${esc(n.sourceTitle)}${n.page ? ` · p. ${n.page}` : ''}</span>
                      <span class="row-title">${esc(n.docTitle)}</span>
                      <span class="count">${esc(relTime(n.updatedAt))}</span>
                    </a>
                    <button type="button" class="icon-btn nb-del" data-del-kind="note" data-del-id="${n.id}" aria-label="Delete note" title="Delete note">${icon('trash')}</button>
                  </div>
                  <p class="note-body">${esc(n.body.length > 600 ? `${n.body.slice(0, 600)}…` : n.body)}</p>
                </li>`,
              )
              .join('')}</ol>`
          : ''
      }
    </section>

    <section id="nb-panel-highlights" role="tabpanel"${initialTab !== 'highlights' ? ' hidden' : ''}>
      <div data-empty="highlights"${highlights.length > 0 ? ' hidden' : ''}>
        ${emptyState('No highlights yet.', '<p>Select any passage while reading a chapter to highlight it, annotate it, or turn it into a flashcard.</p>', '<a class="btn btn-sm" href="/library">Open the library</a>')}
      </div>
      ${
        highlights.length > 0
          ? `<ol class="rows" id="nb-hls-list" role="list">${highlights
              .map(
                (h) => `<li class="note-item" data-id="${esc(h.id)}" data-kind="highlight" data-search="${esc(`${h.sourceTitle} ${h.docTitle} ${h.quote} ${h.note}`.toLowerCase())}">
                  <div class="note-row">
                    <a class="note-head" href="${esc(h.href)}">
                      <span class="kicker">${esc(h.sourceTitle)}${h.page ? ` · p. ${h.page}` : ''}</span>
                      <span class="row-title">${esc(h.docTitle)}</span>
                      <span class="count">${esc(relTime(h.updatedAt))}</span>
                    </a>
                    <button type="button" class="icon-btn nb-del" data-del-kind="highlight" data-del-id="${esc(h.id)}" aria-label="Delete highlight" title="Delete highlight">${icon('trash')}</button>
                  </div>
                  <blockquote class="hl-quote hl-c-${esc(h.color)}">${esc(h.quote)}</blockquote>
                  ${h.note.trim() ? `<p class="note-body" style="margin-top:8px">${esc(h.note)}</p>` : ''}
                </li>`,
              )
              .join('')}</ol>`
          : ''
      }
    </section>

    <section id="nb-panel-bookmarks" role="tabpanel"${initialTab !== 'bookmarks' ? ' hidden' : ''}>
      <div data-empty="bookmarks"${bookmarks.length > 0 ? ' hidden' : ''}>
        ${emptyState('No bookmarks yet.', '<p>Use the bookmark button in any document or PDF to save your place.</p>', '<a class="btn btn-sm" href="/library">Open the library</a>')}
      </div>
      ${
        bookmarks.length > 0
          ? `<ol class="rows" id="nb-bms-list" role="list">${bookmarks
              .map(
                (b) => `<li class="bm-item" data-id="${b.id}" data-kind="bookmark" data-search="${esc(`${b.sourceTitle} ${b.docTitle} ${b.label ?? ''}`.toLowerCase())}">
                  <div class="bm-row">
                    <a class="bm-link" href="${esc(b.href)}">
                      ${icon('bookmark')}
                      <span class="bm-main">
                        <span class="kicker">${esc(b.sourceTitle)}${b.page ? ` · p. ${b.page}` : ''}</span>
                        <span class="row-title">${esc(b.label || b.docTitle)}</span>
                        ${b.label && b.label !== b.docTitle ? `<span class="row-sub">${esc(b.docTitle)}</span>` : ''}
                      </span>
                      <span class="count">${esc(relTime(b.createdAt))}</span>
                    </a>
                    <button type="button" class="icon-btn nb-del" data-del-kind="bookmark" data-del-id="${b.id}" aria-label="Remove bookmark" title="Remove bookmark">${icon('trash')}</button>
                  </div>
                </li>`,
              )
              .join('')}</ol>`
          : ''
      }
    </section>

    <section id="nb-panel-cards" role="tabpanel"${initialTab !== 'cards' ? ' hidden' : ''}>
      <div data-empty="cards"${cards.length > 0 ? ' hidden' : ''}>
        ${emptyState('No flashcards yet.', '<p>Add cards from any document or on the <a href="/review" style="color:var(--accent)">Review</a> screen.</p>', '<a class="btn btn-sm" href="/review">Open Review</a>')}
      </div>
      ${
        cards.length > 0
          ? `<ol class="rows" id="nb-cards-list" role="list">${cards
              .map(
                (c) => `<li class="note-item" data-id="${esc(c.id)}" data-kind="card" data-search="${esc(`${c.front} ${c.back} ${c.sourceTitle ?? ''} ${c.docTitle ?? ''}`.toLowerCase())}">
                  <div class="note-row">
                    <a class="note-head" href="${esc(c.href ?? '/review')}">
                      <span class="kicker">${esc(c.sourceTitle ? `${c.sourceTitle} · ${c.docTitle ?? ''}` : 'Flashcard')}</span>
                      <span class="row-title" style="white-space:normal">${esc(c.front)}</span>
                      <span class="count">reps ${c.reps}</span>
                    </a>
                    <button type="button" class="icon-btn nb-del" data-del-kind="card" data-del-id="${esc(c.id)}" aria-label="Delete card" title="Delete card">${icon('trash')}</button>
                  </div>
                  <p class="note-body">${esc(c.back.length > 360 ? `${c.back.slice(0, 360)}…` : c.back)}</p>
                </li>`,
              )
              .join('')}</ol>`
          : ''
      }
    </section>

    <div id="nb-filter-empty" hidden>
      <div class="empty"><p class="empty-title">No matches for this filter.</p></div>
    </div>
  </main>`;

  return htmlResponse(renderAppShell({ title: 'Notes & highlights', nav: 'notes', ...due, bodyHtml }));
}

// ---------- Review (/review) ----------

async function renderReviewPage(env: Env, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [dueCards, allCards, dueProbList] = await Promise.all([
    getCardsRows(env, catalog, { due: true, limit: 200 }, ctx),
    getCardsRows(env, catalog, { limit: 500 }, ctx),
    duePractice(env, catalog),
  ]);
  const dueProblems = dueProbList.map((d) => ({
    id: d.id,
    title: d.title,
    category: CATEGORY_LABEL[d.category] ?? d.category,
    dueLabel: dueLabel(d.nextReviewAt),
    nextReviewAt: d.nextReviewAt,
  }));
  const totalDue = dueCards.length + dueProblems.length;

  const bodyHtml = `<main class="page rv-page">
    <header class="page-head">
      <p class="kicker">Spaced repetition · SM-2</p>
      <h1 class="page-title">Review</h1>
      <p class="meta page-sub rv-sub">
        <span class="nowrap">${totalDue} due today</span>
        <span aria-hidden="true">·</span>
        <span class="nowrap">${dueCards.length} ${dueCards.length === 1 ? 'card' : 'cards'}</span>
        <span aria-hidden="true">·</span>
        <span class="nowrap">${dueProblems.length} ${dueProblems.length === 1 ? 'problem' : 'problems'}</span>
        <span aria-hidden="true">·</span>
        <span class="nowrap">${allCards.length} total cards</span>
      </p>
    </header>
    ${island('ReviewDeck', { initialDueCards: dueCards, initialAllCards: allCards, dueProblems })}
    ${island('CardComposer', {})}
  </main>`;

  return htmlResponse(
    renderAppShell({
      title: 'Review',
      nav: 'review',
      dueProblems: dueProblems.length,
      dueCards: dueCards.length,
      bodyHtml,
    }),
  );
}

// ---------- Sync (/sync) ----------

async function renderSyncPage(url: URL, env: Env, auth: AuthContext, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [initialStatus, due] = await Promise.all([getCloudSyncStatus(url, env, auth), loadDueCounts(env, catalog)]);

  const bodyHtml = `<main class="page sync-page">
    <header class="page-head">
      <p class="kicker">Cross-device · offline-first</p>
      <h1 class="page-title">Sync &amp; offline</h1>
      <p class="page-sub">
        Pair your Android phone with a QR code or 6-character code, pre-cache chapters for commuting, and manage JSON backups.
      </p>
    </header>
    ${island('SyncHub', { initialStatus })}
  </main>`;

  return htmlResponse(renderAppShell({ title: 'Sync & offline', nav: 'sync', ...due, bodyHtml }));
}

// ---------- Search (/search) ----------

async function renderSearchPage(url: URL, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const PER = 20;
  const p = url.searchParams;
  const q = (p.get('q') ?? '').slice(0, 500).trim();
  const kindParam = p.get('kind') as CloudSearchKind | null;
  const kind: CloudSearchKind = kindParam && CLOUD_SEARCH_KINDS.includes(kindParam) ? kindParam : 'all';
  const source = p.get('source') ?? '';
  const pageNo = Math.max(1, Number.parseInt(p.get('page') ?? '1', 10) || 1);

  const catalog = await getCatalog(env, ctx);
  const [res, due] = await Promise.all([
    q ? cloudSearch(env, ctx, q, { kind, source: source || undefined, limit: PER, offset: (pageNo - 1) * PER }) : Promise.resolve(null),
    loadDueCounts(env, catalog),
  ]);

  const pages = res ? Math.max(1, Math.ceil(res.total / PER)) : 1;
  const link = (patch: Record<string, string | number>) => {
    const u = new URLSearchParams({ q, ...(kind !== 'all' ? { kind } : {}), ...(source ? { source } : {}) });
    for (const [k, v] of Object.entries(patch)) {
      if (v === '' || v === 'all' || (k === 'page' && v === 1)) u.delete(k);
      else u.set(k, String(v));
    }
    return `/search?${u}`;
  };

  const sources = catalog.sources.filter((s) => s.kind !== 'link');
  const first = (pageNo - 1) * PER + 1;
  const grouped = new Map<string, SearchHit[]>();
  for (const h of res?.hits ?? []) {
    const k = `${h.kind === 'note' ? 'note' : h.sourceId}:${h.path}`;
    const g = grouped.get(k) ?? [];
    if (!g.some((x) => x.href === h.href)) grouped.set(k, [...g, h]);
  }
  const groups = [...grouped.values()];

  let resultsHtml = '';
  if (!q) {
    resultsHtml = emptyState(
      'Type a query.',
      `<p>Words are matched together; use "quotes" for a phrase and a trailing * for a prefix. ${kbd('Ctrl K')} opens the same search anywhere.</p>`,
    );
  } else if (res && res.hits.length === 0) {
    resultsHtml = emptyState(
      `No results for “${q}”.`,
      `<p>${kind !== 'all' || source ? 'Try All kinds or all sources.' : 'Try fewer or different words.'}</p>`,
      kind !== 'all' || source ? `<a class="btn" href="/search?q=${encodeURIComponent(q)}">Search everything</a>` : '',
    );
  } else if (res) {
    const rowsHtml = groups
      .map(([h, ...rest]) => {
        if (!h) return '';
        const moreHtml =
          rest.length > 0
            ? `<details class="hit-more">
                <summary>+${rest.length} more in this doc</summary>
                <ul role="list">
                  ${rest
                    .map(
                      (r) => `<li>
                        <a href="${esc(r.href)}">
                          <span class="hit-more-at mono">${esc(r.page ? `p. ${r.page}` : (r.heading ?? r.title))}</span>
                          <span class="search-snippet">${safeSnippet(r.snippet)}</span>
                        </a>
                      </li>`,
                    )
                    .join('')}
                </ul>
              </details>`
            : '';
        return `<li>
          <a class="row hit" href="${esc(h.href)}">
            ${icon(SEARCH_ICON[h.kind] ?? 'file-text')}
            <span class="hit-main">
              <span class="row-title">
                ${esc(h.title)}${h.heading && h.heading !== h.title ? `<span class="hit-heading"> · ${esc(h.heading)}</span>` : ''}
              </span>
              <span class="hit-path mono">${h.sourceTitle !== h.title ? `${esc(h.sourceTitle)} / ` : ''}${esc(h.path)}${h.page ? ` · p. ${h.page}` : ''}</span>
              <span class="hit-snippet search-snippet">${safeSnippet(h.snippet)}</span>
            </span>
            <span class="fmt">${esc(h.kind.toUpperCase())}</span>
          </a>
          ${moreHtml}
        </li>`;
      })
      .join('');

    const pagerHtml =
      pages > 1
        ? `<nav class="pager-nav" aria-label="Pages">
            ${pageNo > 1 ? `<a class="btn" href="${esc(link({ page: pageNo - 1 }))}" rel="prev">${icon('arrow-left')} Previous</a>` : '<span></span>'}
            <span class="count">page ${pageNo} / ${pages}</span>
            ${pageNo < pages ? `<a class="btn" href="${esc(link({ page: pageNo + 1 }))}" rel="next">Next ${icon('arrow-right')}</a>` : '<span></span>'}
          </nav>`
        : '';

    resultsHtml = `<p class="meta search-count">${first}–${first + res.hits.length - 1} of ${res.total.toLocaleString('en')} results · ${groups.length} ${groups.length === 1 ? 'doc' : 'docs'} on this page</p>
      <ol class="rows" role="list">${rowsHtml}</ol>
      ${pagerHtml}`;
  }

  const bodyHtml = `<main class="page search-page">
    <header class="page-head">
      <p class="kicker">Search</p>
      <form class="search-form" action="/search" method="get" role="search">
        <label class="search-q">
          ${icon('search', 18)}
          <span class="sr-only">Search</span>
          <input class="field" type="search" name="q" value="${esc(q)}" placeholder="Search docs, PDFs, papers, problems, notes"${!q ? ' autofocus' : ''} />
        </label>
        ${kind !== 'all' ? `<input type="hidden" name="kind" value="${esc(kind)}" />` : ''}
        <select class="select" name="source" aria-label="Source">
          <option value="">All sources</option>
          ${sources.map((s) => `<option value="${esc(s.id)}"${s.id === source ? ' selected' : ''}>${esc(s.title)}</option>`).join('')}
        </select>
        <button class="btn btn-primary" type="submit">Search</button>
      </form>
      ${
        q
          ? `<nav class="tabs search-kinds" aria-label="Kind">${CLOUD_SEARCH_KINDS.map(
              (k) => `<a href="${esc(link({ kind: k, page: 1 }))}"${k === kind ? ' aria-current="true"' : ''}>${esc(SEARCH_LABEL[k] ?? k)}</a>`,
            ).join('')}</nav>`
          : ''
      }
    </header>
    ${resultsHtml}
  </main>`;

  return htmlResponse(renderAppShell({ title: q ? `${q} · Search` : 'Search', ...due, bodyHtml }));
}

// ---------- Source Overview (/s/:source) ----------

async function renderSourcePage(env: Env, sourceId: string, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const src = catalog.sources.find((s) => s.id === sourceId);
  if (!src) return new Response('Not found', { status: 404 });

  const [tocData, rows, due] = await Promise.all([getSourceToc(env, ctx, src.id), sourceProgress(env, src.id), loadDueCounts(env, catalog)]);
  const docs = tocData?.docs ?? [];
  const fullToc = tocData?.toc ?? [];
  const docByPath = new Map(docs.map((d) => [d.path, d]));
  const progress = new Map(rows.map((p) => [p.docKey.slice(src.id.length + 1), p]));
  const lastRow = rows.find((p) => docByPath.has(p.docKey.slice(src.id.length + 1)));
  const last = lastRow ? docByPath.get(lastRow.docKey.slice(src.id.length + 1)) : undefined;
  const toc = getTocSlice(tocData, last?.path);
  const t = tally(
    docs.map((d) => d.path),
    progress,
  );
  const title = src.title;
  const pdf = docs.length === 1 && docs[0]!.format === 'pdf' ? docs[0]! : null;
  const pdfPage = pdf ? progress.get(pdf.path)?.position.page : undefined;
  const totalWords = docs.reduce((n, d) => n + d.words, 0);
  const openAll = docs.length <= 24;
  const counts = tocCounts(fullToc, progress);
  const hasLazy = docs.length > TOC_FULL_LIMIT;

  let noticeHtml = '';
  if (src.status === 'manual') {
    noticeHtml = `<div class="notice notice-warn"><div><strong>Not downloaded.</strong> Place the file under <code>sources/${esc(src.target ?? `files/${src.id}/`)}</code> and reload.</div></div>`;
  } else if (src.status === 'pending') {
    noticeHtml = `<div class="notice"><div><strong>Downloading.</strong> The fetch script has not finished this source yet.</div></div>`;
  } else if (src.status === 'failed' || src.status === 'partial') {
    noticeHtml = `<div class="notice ${src.status === 'failed' ? 'notice-danger' : 'notice-warn'}"><div><strong>${esc(AVAILABILITY[src.status])}.</strong>${src.error ? `<pre>${esc(src.error)}</pre>` : ''}</div></div>`;
  }

  let tocBodyHtml = '';
  if (toc.length > 0 && !pdf) {
    tocBodyHtml = `<div id="src-tree">${tocTree({
      nodes: toc,
      sourceId: src.id,
      progress,
      counts,
      variant: 'lg',
      focus: last?.path,
      openAll,
    })}</div><ul class="tree tree-lg" id="src-search" role="list" hidden></ul>`;
  } else if (pdf) {
    tocBodyHtml = `<ul class="rows" role="list">
      <li>
        <a class="row pdf-row" href="${esc(docHref(src.id, pdf.path))}">
          ${icon('file-pdf')}
          <span class="row-title">${esc(pdf.title)}</span>
          <span class="count">${pdfPage ? `p. ${pdfPage}${pdf.pages ? `/${pdf.pages}` : ''}` : pdf.pages ? `${pdf.pages} pages` : 'PDF'}</span>
        </a>
      </li>
    </ul>`;
  } else {
    tocBodyHtml = emptyState(
      'No readable documents.',
      `<p>${src.status === 'ok' || src.status === 'partial' ? 'This source holds no files in a readable format.' : 'Documents appear here once the source is downloaded.'}</p>`,
    );
  }

  const bodyHtml = `<main class="page src-page" data-source="${esc(src.id)}" data-status="${esc(src.status)}">
    ${breadcrumbs([{ label: 'Library', href: '/library' }, { label: title }])}

    <header class="src-head">
      <p class="kicker src-kicker">
        ${tagHtml(src.domain)}
        <span aria-hidden="true">·</span>
        <span>${esc(src.format)}</span>
        ${
          pdf
            ? `<span aria-hidden="true">·</span><span>${pdf.pages ? `${pdf.pages} pages` : 'PDF'}</span>`
            : docs.length > 0
              ? `<span aria-hidden="true">·</span><span>${docs.length} ${docs.length === 1 ? 'doc' : 'chapters'}</span>`
              : ''
        }
        ${totalWords > 0 ? `<span aria-hidden="true">·</span><span>~${esc(fmtMinutes(Math.max(1, Math.round(totalWords / 230))))} read</span>` : ''}
      </p>
      <h1 class="page-title">${esc(title)}</h1>

      ${
        docs.length > 0 && !pdf
          ? `<div class="src-prog">${countHtml(t.done, t.total, false)}${progressBar(t.done, t.total, 'Docs done')}</div>`
          : ''
      }

      ${
        docs.length > 0
          ? `<div class="src-actions">
              ${
                last
                  ? `<a class="btn btn-primary" href="${esc(docHref(src.id, last.path))}">${
                      pdf ? `Continue${pdfPage ? ` at p. ${pdfPage}` : ''}` : 'Continue'
                    }${!pdf ? `<span class="src-actions-doc">${esc(last.title)}</span>` : ''} ${icon('arrow-right')}</a>`
                  : ''
              }
              <a class="btn ${last ? '' : 'btn-primary'}" href="${esc(docHref(src.id, docs[0]!.path))}">${pdf ? 'Open PDF' : 'Start'}${!last ? ` ${icon('arrow-right')}` : ''}</a>
              ${pdf ? `<a class="btn btn-ghost" href="${esc(rawHref(src.id, pdf.path))}">Raw file</a>` : ''}
              ${
                pdf || docs.length <= 120
                  ? `<button type="button" class="btn btn-ghost" id="src-offline-btn" data-source-id="${esc(src.id)}" data-source-title="${esc(title)}">${icon('cloud-down')} Save offline</button>`
                  : ''
              }
            </div>`
          : ''
      }
    </header>

    ${noticeHtml}

    <section class="src-toc" aria-labelledby="toc-h">
      <div class="src-toc-bar">
        <h2 class="label" id="toc-h">
          <span>Contents</span>
          ${docs.length > 0 && !pdf ? countHtml(t.done, t.total) : ''}
        </h2>
        ${
          docs.length > 10 && !pdf
            ? `<div class="src-toc-tools">
                <label class="src-filter-box">
                  ${icon('search')}
                  <span class="sr-only">Filter chapters</span>
                  <input class="field" type="search" id="src-filter" placeholder="Filter chapters…" autocomplete="off" />
                </label>
                ${!hasLazy ? `<button type="button" class="btn btn-sm" id="src-expand">${openAll ? 'Collapse all' : 'Expand all'}</button>` : ''}
              </div>`
            : ''
        }
      </div>
      ${tocBodyHtml}
    </section>
  </main>`;

  return htmlResponse(renderAppShell({ title: src.title, nav: 'library', ...due, bodyHtml }));
}

// ---------- Reader (/read/:source/*) ----------

async function renderReaderPage(url: URL, env: Env, sourceId: string, rawSourceSeg: string, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const src = catalog.sources.find((s) => s.id === sourceId);
  if (!src) return new Response('Not found', { status: 404 });

  const docPath = pathFromUrl(url.pathname, `/read/${rawSourceSeg}/`);
  if (!docPath) {
    return new Response(null, { status: 302, headers: { Location: `/s/${encodeURIComponent(src.id)}` } });
  }

  const key = `${src.id}:${docPath}`;
  const [doc, tocData, rows, bookmarks, queueItem, notes] = await Promise.all([
    getRenderedDoc(env, ctx, src.id, docPath),
    getSourceToc(env, ctx, src.id),
    sourceProgress(env, src.id),
    listBookmarks(env, key),
    getQueueItem(env, key),
    listNotes(env, { docKey: key }),
  ]);
  if (!doc) return new Response('Not found', { status: 404 });

  const docs = tocData?.docs ?? [];
  const fullToc = tocData?.toc ?? [];
  const docByPath = new Map(docs.map((d) => [d.path, d]));
  const ref = docByPath.get(docPath);
  const parentDoc = ref?.parent ? docByPath.get(ref.parent) : undefined;
  const toc = getTocSlice(tocData, docPath);
  const progress = new Map(rows.map((p) => [p.docKey.slice(src.id.length + 1), p]));
  const mine = progress.get(docPath);
  const counts = tocCounts(fullToc, progress);
  const t = tally(
    docs.map((d) => d.path),
    progress,
  );

  const bookmarked = bookmarks.length > 0;
  const bookmarkId = bookmarks[0]?.id ?? '';
  const isQueued = Boolean(queueItem);
  const hasNote = notes.some((n) => n.body.trim().length > 0);
  const practiceProblem = catalog.problems.find((p) => p.sourceId === src.id && p.docPath === docPath);

  const render = doc.meta.render;
  const file = splitDocPath(docPath).file;
  const raw = rawHref(src.id, file);
  const isCode = render === 'ok' && (doc.meta.format === 'code' || doc.meta.format === 'text');
  const html = render === 'ok' ? doc.html : '';
  const srcTitle = src.title;
  const section = parentDoc && parentDoc.title !== srcTitle && parentDoc.title !== doc.title ? parentDoc : undefined;
  const meta = [
    ...(doc.words > 0 ? [`~${Math.max(1, Math.round(doc.words / 230))} min read`, `${doc.words.toLocaleString('en')} words`] : []),
    ...(docs.length > 1 && ref ? [`${ref.order + 1} / ${docs.length}`] : []),
  ];
  const onPage = doc.headings.filter((h) => h.depth >= 2 && h.depth <= 4);

  const neighbors = getDocNeighbors(tocData, docPath);
  const prevDoc = doc.prev ?? (neighbors.prev ? { path: neighbors.prev.path, title: neighbors.prev.title } : undefined);
  const nextDoc = doc.next ?? (neighbors.next ? { path: neighbors.next.path, title: neighbors.next.title } : undefined);
  const prevHref = prevDoc ? docHref(src.id, prevDoc.path) : undefined;
  const nextHref = nextDoc ? docHref(src.id, nextDoc.path) : undefined;

  const done = mine?.status === 'done';
  const isPdf = render === 'pdf';
  const single = docs.length === 1;
  const qPage = Number(url.searchParams.get('page'));
  const initialPage = Number.isInteger(qPage) && qPage >= 1 ? qPage : (mine?.position.page ?? 1);

  const barStartHtml = `<button type="button" class="icon-btn nav-toggle" data-nav-toggle aria-label="Contents (t)" title="Contents (t)">${icon('sidebar', 18)}</button>`;

  const barHtml = `<div class="reader-bar">
    ${breadcrumbs([
      { label: 'Library', href: '/library' },
      ...(single ? [] : [{ label: srcTitle, href: `/s/${encodeURIComponent(src.id)}` }]),
      ...(section ? [{ label: section.title, href: docHref(src.id, section.path) }] : []),
      { label: doc.title },
    ])}
    <a class="icon-btn bar-back" href="/s/${encodeURIComponent(src.id)}" aria-label="${esc(`Back to ${srcTitle}`)}" title="${esc(srcTitle)}">${icon('caret-left', 18)}</a>
    <span class="bar-title" aria-hidden="true">${esc(doc.title)}</span>
  </div>`;

  const barBottomHtml = !isPdf ? '<div class="read-progress" id="appReadBar" aria-hidden="true"></div>' : '';

  const prefsHtml = !isPdf
    ? `<div class="prefs-wrap">
        <button type="button" class="icon-btn" data-prefs-toggle aria-label="Reading settings" aria-expanded="false" aria-controls="appReaderPrefs" title="Reading settings">${icon('text-aa', 18)}</button>
        <div class="popover overlay prefs-pop" id="appReaderPrefs" role="group" aria-label="Reading settings" hidden>
          <div class="prefs-row">
            <span class="label">Font</span>
            <div class="tabs">
              <button type="button" data-pref="readerFont" data-val="sans" aria-pressed="true">Sans</button>
              <button type="button" data-pref="readerFont" data-val="serif" aria-pressed="false">Serif</button>
            </div>
          </div>
          <div class="prefs-row">
            <span class="label">Size</span>
            <div class="tabs">
              <button type="button" data-pref="readerSize" data-val="sm" aria-pressed="false">Compact</button>
              <button type="button" data-pref="readerSize" data-val="md" aria-pressed="true">Default</button>
              <button type="button" data-pref="readerSize" data-val="lg" aria-pressed="false">Relaxed</button>
            </div>
          </div>
          <div class="prefs-row">
            <span class="label">Width</span>
            <div class="tabs">
              <button type="button" data-pref="readerWidth" data-val="narrow" aria-pressed="false">68ch</button>
              <button type="button" data-pref="readerWidth" data-val="normal" aria-pressed="true">76ch</button>
              <button type="button" data-pref="readerWidth" data-val="wide" aria-pressed="false">Wide</button>
            </div>
          </div>
          <div class="prefs-row">
            <span class="label">Surface</span>
            <div class="tabs">
              <button type="button" data-pref="readingTheme" data-val="match" aria-pressed="true">Match theme</button>
              <button type="button" data-pref="readingTheme" data-val="sepia" aria-pressed="false">Warm paper</button>
            </div>
          </div>
        </div>
      </div>`
    : '';

  const actionsHtml = `<div class="reader-actions">
    <button type="button" class="icon-btn hide-sm" data-act="done" data-state="${done ? 'done' : 'open'}" aria-pressed="${done ? 'true' : 'false'}" aria-label="${done ? 'Done (m to undo)' : 'Mark done (m)'}" title="${done ? 'Done (m to undo)' : 'Mark done (m)'}">${icon('check-circle', 18)}</button>
    <button type="button" class="icon-btn hide-sm" data-act="bookmark" data-bookmark-id="${esc(String(bookmarkId))}" aria-pressed="${bookmarked ? 'true' : 'false'}" aria-label="${bookmarked ? 'Remove bookmark (b)' : 'Bookmark (b)'}" title="${bookmarked ? 'Remove bookmark (b)' : 'Bookmark (b)'}">${icon('bookmark', 18)}</button>
    <button type="button" class="icon-btn hide-sm" data-act="queue" data-queued="${isQueued ? 'true' : 'false'}" aria-pressed="${isQueued ? 'true' : 'false'}" aria-label="${isQueued ? 'Remove from Up Next queue (q)' : 'Pin to Up Next queue (q)'}" title="${isQueued ? 'Remove from Up Next queue (q)' : 'Pin to Up Next queue (q)'}">${icon('pin', 18)}</button>
    <button type="button" class="icon-btn hide-sm" data-act="offline" data-offline="none" aria-pressed="false" aria-label="Save chapter offline" title="Save chapter offline">${icon('cloud-down', 18)}</button>
    <button type="button" class="icon-btn" data-act="notes"${hasNote ? ' data-has-note="true"' : ''} aria-label="Notes (n)" title="Notes (n)">${icon('note-pencil', 18)}</button>
    <button type="button" class="icon-btn hide-sm" data-act="card" aria-label="New flashcard (c)" title="New flashcard (c)">${icon('cards', 18)}</button>
    ${prefsHtml}
    <button type="button" class="icon-btn hide-sm" data-act="focus" aria-pressed="false" aria-label="Focus mode (f)" title="Focus mode (f)">${icon('corners-out', 18)}</button>
    <span class="vsep hide-sm" aria-hidden="true"></span>
    ${
      prevHref && prevDoc
        ? `<a class="icon-btn hide-sm" href="${esc(prevHref)}" rel="prev" aria-label="${esc(`Previous: ${prevDoc.title} ([)`)}" title="${esc(`Previous: ${prevDoc.title} ([)`)}">${icon('arrow-left', 18)}</a>`
        : `<span class="icon-btn hide-sm is-disabled" aria-hidden="true">${icon('arrow-left', 18)}</span>`
    }
    ${
      nextHref && nextDoc
        ? `<a class="icon-btn hide-sm" href="${esc(nextHref)}" rel="next" aria-label="${esc(`Next: ${nextDoc.title} (])`)}" title="${esc(`Next: ${nextDoc.title} (])`)}">${icon('arrow-right', 18)}</a>`
        : `<span class="icon-btn hide-sm is-disabled" aria-hidden="true">${icon('arrow-right', 18)}</span>`
    }
    ${
      onPage.length > 0
        ? `<button type="button" class="icon-btn aside-toggle" data-aside-toggle aria-label="On this page" title="On this page">${icon('list-bullets', 18)}</button>`
        : ''
    }
    <span class="vsep hide-sm" aria-hidden="true"></span>
  </div>`;

  let mainStageHtml = '';
  if (isPdf) {
    mainStageHtml = `<main class="pdf-stage">
      ${island('PdfViewer', { src: raw, docKey: key, title: doc.title, initialPage })}
      <div class="pdf-more">
        <button type="button" class="icon-btn pdf-more-btn" data-pdf-more aria-label="More PDF controls" aria-expanded="false" aria-controls="appPdfMorePop" title="Zoom, fit width, dark pages">${icon('dots-three', 18)}</button>
        <div class="pdf-more-pop overlay" id="appPdfMorePop" role="group" aria-label="PDF view" hidden>
          <div class="pdf-more-zoom">
            <span class="label">Zoom</span>
            <button type="button" class="icon-btn bordered" data-proxy=".pdfv-zoom-out" aria-label="Zoom out">−</button>
            <span class="mono pdf-more-level" data-zoom-level>—</span>
            <button type="button" class="icon-btn bordered" data-proxy=".pdfv-zoom-in" aria-label="Zoom in">+</button>
          </div>
          <button type="button" class="btn btn-sm" data-proxy=".pdfv-fit">Fit width</button>
          <button type="button" class="btn btn-sm" data-proxy=".pdfv-dark-toggle" data-mirror-pressed aria-pressed="false">Dark pages</button>
          <button type="button" class="btn btn-sm" data-act="done">${done ? 'Marked done' : 'Mark done'}</button>
          <button type="button" class="btn btn-sm" data-act="offline">Save PDF offline</button>
        </div>
      </div>
    </main>`;
  } else {
    let docContentHtml = '';
    if (render === 'ok' && !isCode) {
      docContentHtml = `<div class="prose" id="appDocBody">${html}</div>`;
    } else if (render === 'ok' && isCode) {
      docContentHtml = `<div class="doc-code" id="appDocBody">${html}</div>`;
    } else if (render === 'unsupported') {
      docContentHtml = `<div class="state">
        ${icon('file-text', 18)}
        <div>
          <p class="state-title">This ${esc(FORMAT_NAME[doc.meta.format] ?? doc.meta.format)} is not rendered in the reader yet.</p>
          <p>Open the stored file directly.</p>
          <div class="state-actions"><a class="btn" href="${esc(raw)}">Open stored file</a></div>
          <p class="meta state-path">sources/…/${esc(file)}</p>
        </div>
      </div>`;
    } else if (render === 'error') {
      docContentHtml = `<div class="notice notice-danger">
        <div>
          <strong>This document could not be rendered.</strong> The parser reported:
          ${doc.html}
          <p class="state-actions"><a class="btn btn-sm" href="${esc(raw)}">Open raw file</a></p>
        </div>
      </div>`;
    }

    mainStageHtml = `<main class="reader-main">
      <div class="reader-col">
        <article class="doc-panel" data-format="${esc(doc.meta.format)}" data-render="${esc(render)}" data-doc-key="${esc(key)}">
          <header class="doc-head">
            <p class="kicker">
              ${
                single
                  ? `<a href="/s/${encodeURIComponent(src.id)}">${esc(domainLabel(src.domain))} · ${esc(src.format)}</a>`
                  : `<a href="/s/${encodeURIComponent(src.id)}">${esc(srcTitle)}</a>`
              }${section ? ` · ${esc(section.title)}` : ''}
            </p>
            <h1 class="doc-title">${esc(doc.title)}</h1>
            ${meta.length > 0 ? `<p class="meta doc-meta">${meta.map((m) => `<span>${esc(m)}</span>`).join('')}</p>` : ''}
            ${
              practiceProblem
                ? `<div class="doc-practice"><a class="btn btn-sm" href="/problems/${encodeURIComponent(practiceProblem.id)}">Practice problem ${icon('arrow-right')}</a></div>`
                : ''
            }
            ${
              onPage.length > 0
                ? `<details class="toc-dropdown">
                    <summary>On this page ${icon('caret-down')}</summary>
                    <nav class="onpage" aria-label="On this page">
                      <ul>${onPage.map((h) => `<li class="d${h.depth}"><a href="#${esc(h.id)}">${esc(h.text)}</a></li>`).join('')}</ul>
                    </nav>
                  </details>`
                : ''
            }
          </header>
          ${docContentHtml}
        </article>

        <footer class="doc-foot">
          ${
            prevDoc && prevHref
              ? `<a class="pager pager-prev" href="${esc(prevHref)}" rel="prev">
                  <span class="kicker">${icon('arrow-left')} Previous ${kbd('[')}</span>
                  <span class="pager-title">${esc(prevDoc.title)}</span>
                </a>`
              : ''
          }
          ${
            nextDoc && nextHref
              ? `<a class="pager pager-next" href="${esc(nextHref)}" rel="next">
                  <span class="kicker">${kbd(']')} Next ${icon('arrow-right')}</span>
                  <span class="pager-title">${esc(nextDoc.title)}</span>
                </a>`
              : ''
          }
          <div class="doc-foot-actions">
            <a class="btn" href="${esc(raw)}">Raw</a>
            ${
              nextDoc
                ? `<button type="button" class="btn btn-primary" data-act="done-next">Mark done &amp; next ${icon('arrow-right')}</button>`
                : `<button type="button" class="btn btn-primary" data-act="done-only">${done ? 'Done' : 'Mark done'}</button>`
            }
          </div>
        </footer>
      </div>
    </main>`;
  }

  const asideHtml = !isPdf
    ? `<aside class="reader-aside" aria-label="On this page">
        ${
          onPage.length > 0
            ? `<p class="label">On this page</p>
               <nav class="onpage" id="appOnPage">
                 <ul>${onPage.map((h) => `<li class="d${h.depth}"><a href="#${esc(h.id)}" data-id="${esc(h.id)}">${esc(h.text)}</a></li>`).join('')}</ul>
               </nav>`
            : ''
        }
      </aside>`
    : '';

  const mobileBarHtml = !isPdf
    ? `<div class="mobile-reader-bar" role="toolbar" aria-label="Reader actions">
        <div class="mrb-group">
          ${prevHref ? `<a class="icon-btn" href="${esc(prevHref)}" rel="prev" aria-label="Previous chapter">${icon('arrow-left', 18)}</a>` : `<span class="icon-btn is-disabled" aria-hidden="true">${icon('arrow-left', 18)}</span>`}
          ${nextHref ? `<a class="icon-btn" href="${esc(nextHref)}" rel="next" aria-label="Next chapter">${icon('arrow-right', 18)}</a>` : `<span class="icon-btn is-disabled" aria-hidden="true">${icon('arrow-right', 18)}</span>`}
          <span class="mrb-pct" id="appMobilePct">0%</span>
        </div>
        <div class="mrb-group">
          <button type="button" class="icon-btn" data-act="done" data-state="${done ? 'done' : 'open'}" aria-pressed="${done ? 'true' : 'false'}" aria-label="Mark done">${icon('check-circle', 18)}</button>
          <button type="button" class="icon-btn" data-act="bookmark" data-bookmark-id="${esc(String(bookmarkId))}" aria-pressed="${bookmarked ? 'true' : 'false'}" aria-label="Bookmark">${icon('bookmark', 18)}</button>
          <button type="button" class="icon-btn" data-act="queue" data-queued="${isQueued ? 'true' : 'false'}" aria-pressed="${isQueued ? 'true' : 'false'}" aria-label="Pin to queue">${icon('pin', 18)}</button>
          <button type="button" class="icon-btn" data-act="offline" data-offline="none" aria-pressed="false" aria-label="Save offline">${icon('cloud-down', 18)}</button>
          <button type="button" class="icon-btn" data-act="card" aria-label="Add flashcard">${icon('cards', 18)}</button>
        </div>
      </div>`
    : '';

  const bodyHtml = `<div class="reader${isPdf ? ' reader-pdf' : ''}${isPdf && docs.length <= 1 ? ' reader-solo' : ''}" id="appReader"${isPdf ? ' data-pdf=""' : ''} data-source-id="${esc(src.id)}" data-source-title="${esc(srcTitle)}" data-doc-key="${esc(key)}" data-status="${esc(mine?.status ?? 'none')}" data-queued="${isQueued ? '1' : '0'}" data-scroll="${mine?.position.scroll ?? 0}" data-heading="${esc(mine?.position.heading ?? '')}"${prevHref ? ` data-prev="${esc(prevHref)}"` : ''}${nextHref ? ` data-next="${esc(nextHref)}"` : ''} data-title="${esc(doc.title)}">
    <nav class="reader-nav" aria-label="Contents">
      <div class="reader-nav-head">
        <a class="src-title" href="/s/${encodeURIComponent(src.id)}">${esc(srcTitle)}</a>
        ${docs.length > 1 ? `<div class="nav-prog">${countHtml(t.done, t.total)}${progressBar(t.done, t.total, 'Docs done in this source')}</div>` : ''}
      </div>
      ${
        docs.length > 10
          ? '<div class="nav-filter-wrap"><input class="field nav-filter" type="search" placeholder="Filter contents…" aria-label="Filter contents" data-toc-filter autocomplete="off" /></div>'
          : ''
      }
      <p class="label">Contents</p>
      <div id="appNavTree">${toc.length > 0 ? tocTree({ nodes: toc, sourceId: src.id, current: docPath, progress, counts, openAll: docs.length <= 24 }) : ''}</div>
      <ul class="tree" id="appNavSearch" role="list" hidden></ul>
    </nav>
    ${mainStageHtml}
    ${asideHtml}
  </div>
  ${mobileBarHtml}
  <div class="scrim" id="appReaderScrim"></div>
  ${island('NotesPanel', { docKey: key, docTitle: doc.title, sourceTitle: srcTitle, paged: isPdf, ...(isPdf ? { initialPage } : {}) })}
  ${island('CardComposer', { defaultDocKey: key, defaultDocLabel: `${srcTitle} · ${doc.title}` })}
  ${!isPdf && render === 'ok' && !isCode ? island('HighlightsLayer', { docKey: key, docTitle: doc.title, sourceTitle: srcTitle }) : ''}`;

  return htmlResponse(
    renderAppShell({
      title: single ? doc.title : `${doc.title} · ${srcTitle}`,
      variant: 'reader',
      barStartHtml,
      barHtml,
      actionsHtml,
      barBottomHtml,
      bodyHtml,
    }),
  );
}

// ---------- Main Page Router ----------

export async function handlePageRequest(
  request: Request,
  url: URL,
  env: Env,
  auth: AuthContext,
  ctx?: ExecutionContext,
): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;

  const rawPath = url.pathname;
  const pathname = rawPath.length > 1 && rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath;

  if (pathname === '/pair') {
    const next = url.searchParams.get('next') ?? '/';
    const token = url.searchParams.get('token') ?? '';
    const defaultMode = url.searchParams.get('mode') === 'code' || url.searchParams.has('code') ? 'code' : 'passcode';
    return htmlResponse(renderPairPage({ next, token, defaultMode }));
  }

  if (pathname === '/') return renderDeskPage(env, ctx);
  if (pathname === '/library') return renderLibraryPage(env, ctx);
  if (pathname === '/paths') return renderPathsIndexPage(env, ctx);
  if (pathname === '/problems') return renderProblemsPage(env, ctx);
  if (pathname === '/papers') return renderPapersPage(url, env, ctx);
  if (pathname === '/notes') return renderNotesPage(url, env, ctx);
  if (pathname === '/review') return renderReviewPage(env, ctx);
  if (pathname === '/sync') return renderSyncPage(url, env, auth, ctx);
  if (pathname === '/search') return renderSearchPage(url, env, ctx);

  const pathMatch = pathname.match(/^\/paths\/([^/]+)$/);
  if (pathMatch) {
    const id = safeDecode(pathMatch[1]!);
    return id ? renderPathDetailPage(env, id, ctx) : new Response('Bad Request', { status: 400 });
  }

  const probMatch = pathname.match(/^\/problems\/([^/]+)$/);
  if (probMatch) {
    const id = safeDecode(probMatch[1]!);
    return id ? renderProblemDetailPage(env, id, ctx) : new Response('Bad Request', { status: 400 });
  }

  const srcMatch = pathname.match(/^\/s\/([^/]+)$/);
  if (srcMatch) {
    const sourceId = safeDecode(srcMatch[1]!);
    return sourceId ? renderSourcePage(env, sourceId, ctx) : new Response('Bad Request', { status: 400 });
  }

  const readMatch = rawPath.match(/^\/read\/([^/]+)(?:\/.*)?$/);
  if (readMatch) {
    const rawSeg = readMatch[1]!;
    const sourceId = safeDecode(rawSeg);
    return sourceId ? renderReaderPage(url, env, sourceId, rawSeg, ctx) : new Response('Bad Request', { status: 400 });
  }

  return null;
}

export const renderPage = handlePageRequest;

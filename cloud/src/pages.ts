// Cloudflare Workers SSR page router — 1:1 UI/UX parity with local Astro pages (0ms bilingual SSR, strict CSP, zero inline scripts).
import type { SearchHit, SourceFormat } from '../../src/lib/types';
import {
  availabilityLabel,
  categoryLabel,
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
import { hubForDomain, shortSubDomain, TOPIC_HUBS } from '../../src/lib/hubs';
import {
  i18nAria,
  i18nAttrs,
  i18nPlaceholder,
  L,
  resolveRequestLang,
  tr,
  tx,
  type Lang,
} from '../../src/lib/i18n';
import { renderBugleBroadsheetHtml } from '../../src/components/bugle-renderer';
import { getCloudSyncStatus } from './api';
import { guestSafeEnv, isGuestEnv } from './auth';
import { getBuglePageData } from './bugle';
import {
  allPractice,
  duePractice,
  getBookmarksRows,
  getDeskData,
  getHighlightsRows,
  getLatestDsaCodeByLang,
  getLatestProblemGrade,
  getLibraryRows,
  getNotesRows,
  getPapers,
  getPathProgress,
  getPathsWithProgress,
  getPractice,
  getQueueItem,
  listBookmarks,
  listDsaProgress,
  listDsaSubmissions,
  listNotes,
  pickPaperOfDay,
  sourceProgress,
  today,
} from './d1';
import { getDsaIndex, getDsaProblemById } from './dsa';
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
const SEARCH_LABEL: Record<string, { en: string; vi: string }> = {
  all: { en: 'All', vi: 'Tất cả' },
  docs: { en: 'Docs', vi: 'Tài liệu' },
  pdfs: { en: 'PDFs', vi: 'PDF' },
  papers: { en: 'Papers', vi: 'Bài báo' },
  problems: { en: 'Problems', vi: 'Thiết kế' },
  notes: { en: 'Notes', vi: 'Ghi chú' },
  highlights: { en: 'Highlights', vi: 'Tô sáng' },
};
const SEARCH_ICON: Record<string, IconName> = {
  doc: 'file-text',
  pdf: 'file-pdf',
  paper: 'scroll',
  problem: 'graduation-cap',
  note: 'note-pencil',
  highlight: 'highlighter',
};
const FORMAT_NAME: Record<string, { en: string; vi: string }> = {
  html: { en: 'saved web page', vi: 'trang web đã lưu' },
  asciidoc: { en: 'AsciiDoc', vi: 'AsciiDoc' },
  rst: { en: 'reStructuredText', vi: 'reStructuredText' },
  pdf: { en: 'PDF', vi: 'PDF' },
};
const PRACTICE_STATUS_LABEL: Record<string, { en: string; vi: string }> = {
  new: { en: 'New', vi: 'Mới' },
  attempted: { en: 'In progress', vi: 'Đang làm' },
  solid: { en: 'Solid', vi: 'Vững' },
};
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_VI = ['Th1', 'Th2', 'Th3', 'Th4', 'Th5', 'Th6', 'Th7', 'Th8', 'Th9', 'Th10', 'Th11', 'Th12'];

const safeDecode = (s: string): string | null => {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
};

async function loadDueCounts(env: Env, catalog: CatalogData): Promise<{ dueProblems: number }> {
  const probs = await duePractice(env, catalog);
  return { dueProblems: probs.length };
}

const headingHint = (h?: string) => (h ? h.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 42) : '');

// ---------- Desk (/) ----------

async function renderDeskPage(env: Env, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const desk = await getDeskData(env, catalog, ctx);
  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));

  const firstRun = desk.continue.length === 0;
  const paths = desk.paths.map((p) => {
    const next = p.steps.find((s) => s.status !== 'done');
    return { ...p, href: next?.href ?? `/paths/${encodeURIComponent(p.id)}` };
  });
  const paper = desk.paperOfDay;
  const kickerOf = (sourceId: string, sourceTitle: string, title: string): { en: string; vi: string } => {
    const src = srcMap.get(sourceId);
    if (src && (sourceTitle === title || sourceTitle.startsWith(title) || title.startsWith(sourceTitle))) {
      return {
        en: `${paperDomain(src.domain, 'en')} · ${src.format}`,
        vi: `${paperDomain(src.domain, 'vi')} · ${src.format}`,
      };
    }
    return { en: sourceTitle, vi: sourceTitle };
  };
  const sidePaths = [...paths]
    .sort((a, b) => Number(b.steps.some((s) => s.status !== 'none')) - Number(a.steps.some((s) => s.status !== 'none')))
    .slice(0, 6);

  const todayMin = Math.round(desk.todaySeconds / 60);
  const goalMin = desk.dailyGoalMinutes;
  const goalPct = goalMin > 0 ? Math.min(100, Math.round((todayMin / goalMin) * 100)) : 0;
  const dueProbCount = desk.reviewDue.length;

  // Full-width 52-week heatmap (364 Monday-first cells, UTC aligned with d1.today())
  const WEEKS = 52;
  const minutes = new Map(desk.activity.map((a) => [a.date, a.seconds / 60]));
  const now = new Date();
  const nowMs = now.getTime();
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
  const weekStarts = cells.filter((_, i) => i % 7 === 0);
  const monthsHtml = weekStarts
    .map((c, w) => {
      if (w === 0 || c.date.slice(5, 7) !== weekStarts[w - 1]!.date.slice(5, 7)) {
        const mIdx = Number(c.date.slice(5, 7)) - 1;
        const enM = MONTHS_EN[mIdx] ?? '';
        const viM = MONTHS_VI[mIdx] ?? '';
        return tx(lang, enM, viM);
      }
      return '<span></span>';
    })
    .join('');

  const completedSubEnParts: string[] = [];
  const completedSubViParts: string[] = [];
  if (desk.solidProblems > 0) {
    completedSubEnParts.push(`${desk.solidProblems} solid`);
    completedSubViParts.push(`${desk.solidProblems} bài vững`);
  }
  if (desk.readPapers > 0) {
    completedSubEnParts.push(plural(desk.readPapers, 'paper', 'en'));
    completedSubViParts.push(plural(desk.readPapers, 'paper', 'vi'));
  }
  const completedSubEn = completedSubEnParts.length > 0 ? completedSubEnParts.join(' · ') : 'docs finished';
  const completedSubVi = completedSubViParts.length > 0 ? completedSubViParts.join(' · ') : 'tài liệu đã xong';

  const queueHtml =
    desk.queue.length > 0
      ? `<section class="desk-section" aria-labelledby="queue-h" id="desk-queue-sec">
          <h2 class="label" id="queue-h">
            <span data-i18n="desk.queue">${esc(tr(lang, 'desk.queue', 'Up next · today’s queue'))}</span>
            <a href="/sync" data-i18n="desk.cacheOffline">${esc(tr(lang, 'desk.cacheOffline', 'Cache offline →'))}</a>
          </h2>
          <ol class="rows" id="desk-queue-list" role="list">
            ${desk.queue
              .map((q) => {
                const k = kickerOf(q.sourceId, q.sourceTitle, q.title);
                return `<li data-queue-key="${esc(q.docKey)}">
                  <div class="row q-row">
                    ${statusTick(q.status, undefined, lang)}
                    <a class="q-main" href="${esc(q.href)}">
                      ${tx(lang, k.en, k.vi, 'span', 'kicker cont-src')}
                      <span class="row-title">${esc(q.title)}</span>
                    </a>
                    <span class="q-acts">
                      <button type="button" class="icon-btn" data-q-offline="${esc(q.docKey)}" data-q-title="${esc(`${q.sourceTitle} · ${q.title}`)}" ${i18nAria(lang, 'Save offline', 'Lưu offline')}>${icon('cloud-down')}</button>
                      <button type="button" class="icon-btn" data-q-remove="${esc(q.docKey)}" ${i18nAria(lang, 'Remove from queue', 'Gỡ khỏi hàng đợi')}>${icon('x')}</button>
                    </span>
                  </div>
                </li>`;
              })
              .join('')}
          </ol>
        </section>`
      : '';

  const mainSectionHtml = firstRun
    ? `<section class="desk-section" aria-labelledby="start-h">
        <h2 class="label" id="start-h">
          ${tx(lang, 'Nothing read yet · pick a path', 'Chưa có bài đang đọc · chọn lộ trình')}
          <a href="/library" ${i18nAttrs('Library →', 'Thư viện →')}>${esc(L(lang, 'Library →', 'Thư viện →'))}</a>
        </h2>
        <ol class="rows" role="list">
          ${paths
            .map(
              (p, i) => `<li>
                <div class="row desk-path-row">
                  <span class="num">${pad2(i + 1)}</span>
                  <a class="row-title" href="/paths/${encodeURIComponent(p.id)}">${esc(p.title)}</a>
                  ${tx(lang, `${p.total} sources`, `${p.total} học liệu`, 'span', 'kicker desk-n')}
                  <a class="btn btn-sm" href="${esc(p.href)}">${tx(lang, 'Start', 'Bắt đầu')} ${icon('arrow-right')}</a>
                </div>
              </li>`,
            )
            .join('')}
        </ol>
      </section>`
    : `<section class="desk-section" aria-labelledby="cont-h">
        <h2 class="label" id="cont-h">
          <span data-i18n="desk.continue">${esc(tr(lang, 'desk.continue', 'Continue reading'))}</span>
          <a href="/library?sort=last&amp;group=flat" data-i18n="desk.allRecent">${esc(tr(lang, 'desk.allRecent', 'All recent →'))}</a>
        </h2>
        <ol class="rows" id="desk-cont-list" role="list">
          ${desk.continue
            .map((c, idx) => {
              const pctNum = Math.round(c.progress * 100);
              const k = kickerOf(c.sourceId, c.sourceTitle, c.title);
              const hintEn = c.position.page ? `p. ${c.position.page}` : c.position.heading ? headingHint(c.position.heading) : '';
              const hintVi = c.position.page ? `tr. ${c.position.page}` : c.position.heading ? headingHint(c.position.heading) : '';
              const kickerEn = `${k.en}${hintEn ? ` · ${hintEn}` : ''}`;
              const kickerVi = `${k.vi}${hintVi ? ` · ${hintVi}` : ''}`;
              const posEn = c.position.page ? `p. ${c.position.page}` : pctNum > 0 ? `${pctNum}%` : 'started';
              const posVi = c.position.page ? `tr. ${c.position.page}` : pctNum > 0 ? `${pctNum}%` : 'đang đọc';
              const effectiveTick = c.status === 'done' ? 'done' : 'reading';
              return `<li${idx >= 4 ? ' class="cont-extra"' : ''}>
                <a class="row cont-row" href="${esc(c.href)}">
                  ${statusTick(effectiveTick, undefined, lang)}
                  <span class="cont-main">
                    ${tx(lang, kickerEn, kickerVi, 'span', 'kicker cont-src')}
                    <span class="row-title">${esc(c.title)}</span>
                    ${pctNum > 0 ? progressBar(pctNum, 100, L(lang, 'Position in doc', 'Vị trí trong bài')) : ''}
                  </span>
                  <span class="cont-side">
                    ${tx(lang, posEn, posVi, 'span', 'count')}
                    ${tx(lang, relTime(c.updatedAt, nowMs, 'en'), relTime(c.updatedAt, nowMs, 'vi'), 'span', 'count')}
                  </span>
                </a>
              </li>`;
            })
            .join('')}
        </ol>
        ${
          desk.continue.length > 4
            ? `<button type="button" class="btn btn-ghost btn-sm cont-more-btn" id="desk-cont-more" data-total="${desk.continue.length}">${esc(L(lang, `Show all ${desk.continue.length} recent`, `Xem cả ${desk.continue.length} mục gần đây`))}</button>`
            : ''
        }
      </section>`;

  const dueHtml = `<div class="desk-due-box">
    ${
      dueProbCount > 0
        ? `<div class="desk-due-counts mono">
            ${tx(lang, `${plural(dueProbCount, 'problem', 'en')} due`, `${dueProbCount} bài thiết kế đến hạn`)}
          </div>
          <ul class="desk-due" role="list">${desk.reviewDue
            .slice(0, 4)
            .map(
              (d) => `<li>
                <a href="/problems/${encodeURIComponent(d.id)}">
                  <span class="desk-due-title">${esc(d.title)}</span>
                  ${tx(
                    lang,
                    `${categoryLabel(d.category, 'en')} · ${dueLabel(d.nextReviewAt, nowMs, 'en')}`,
                    `${categoryLabel(d.category, 'vi')} · ${dueLabel(d.nextReviewAt, nowMs, 'vi')}`,
                    'span',
                    'count',
                  )}
                </a>
              </li>`,
            )
            .join('')}</ul>`
        : `<p class="desk-empty">${tx(
            lang,
            'All caught up. Practice a ',
            'Đã ôn hết. Làm một ',
          )}<a href="/problems" ${i18nAttrs('design problem →', 'bài thiết kế →')}>${esc(L(lang, 'design problem →', 'bài thiết kế →'))}</a></p>`
    }
  </div>`;

  const sidePathsHtml = !firstRun
    ? `<section class="panel desk-block" aria-labelledby="paths-h">
        <h2 class="label" id="paths-h">
          <span data-i18n="desk.paths">${esc(tr(lang, 'desk.paths', 'Paths'))}</span>
          <a href="/paths" ${i18nAttrs(`All ${paths.length} →`, `Xem cả ${paths.length} →`)}>${esc(L(lang, `All ${paths.length} →`, `Xem cả ${paths.length} →`))}</a>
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
                  ${progressBar(p.done, p.total, `${p.title}: ${L(lang, 'steps done', 'bước hoàn thành')}`)}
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
            <span data-i18n="desk.bookmarks">${esc(tr(lang, 'desk.bookmarks', 'Bookmarks'))}</span>
            <a href="/notes?tab=bookmarks" ${i18nAttrs('All →', 'Tất cả →')}>${esc(L(lang, 'All →', 'Tất cả →'))}</a>
          </h2>
          <ul class="desk-due" role="list">
            ${desk.bookmarks
              .slice(0, 5)
              .map(
                (b) => `<li>
                  <a href="${esc(b.href)}">
                    <span class="desk-due-title">${esc(b.label || b.docTitle)}</span>
                    ${tx(
                      lang,
                      `${b.sourceTitle}${b.page ? ` · p. ${b.page}` : ''}`,
                      `${b.sourceTitle}${b.page ? ` · tr. ${b.page}` : ''}`,
                      'span',
                      'count',
                    )}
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
          ${tagHtml(paper.domain, paperDomain(paper.domain, 'en'), lang, paperDomain(paper.domain, 'vi'))}
          ${paper.pages ? tx(lang, `${paper.pages} pp.`, `${paper.pages} trang`, 'span', 'count') : ''}
        </p>
        <a class="btn btn-sm" href="${esc(paper.href)}">${
          paper.status === 'reading'
            ? tx(lang, `Continue${paper.page ? ` at p. ${paper.page}` : ''}`, `Đọc tiếp${paper.page ? ` tr. ${paper.page}` : ''}`)
            : tx(lang, 'Open PDF', 'Mở PDF')
        } ${icon('arrow-right')}</a>
      </div>`
    : `<p class="desk-empty">${tx(lang, 'No unread downloaded papers.', 'Không còn bài báo chưa đọc.')} <a href="/papers" ${i18nAttrs('Papers →', 'Bài báo →')}>${esc(L(lang, 'Papers →', 'Bài báo →'))}</a></p>`;

  const bodyHtml = `<main class="page">
    <h1 class="sr-only" data-i18n="nav.desk">${esc(tr(lang, 'nav.desk', 'Desk'))}</h1>

    <section class="desk-top-heat" aria-labelledby="heat-h">
      <div class="panel activity-card">
        <div class="act-head">
          <div class="act-title-group">
            <h2 class="act-title" id="heat-h" data-i18n="desk.heatmap">${esc(tr(lang, 'desk.heatmap', 'Study activity'))}</h2>
            <p class="act-sub">${tx(
              lang,
              `Last 52 weeks · ${plural(activeDays, 'day', 'en')} · ${fmtMinutes(totalMin, 'en')}`,
              `52 tuần qua · ${activeDays} ngày đọc · ${fmtMinutes(totalMin, 'vi')}`,
            )}</p>
          </div>

          <div class="act-goal-wrap">
            <button type="button" class="act-goal-btn" id="desk-goal-btn" data-goal="${goalMin}" data-today="${todayMin}" aria-expanded="false" aria-controls="desk-goal-pop" ${i18nAria(lang, 'Daily reading goal — click to adjust', 'Mục tiêu đọc mỗi ngày — nhấn để chỉnh')}>
              ${icon('clock')}
              <span class="mono" id="desk-goal-text" ${i18nAttrs(`${todayMin}/${goalMin}m`, `${todayMin}/${goalMin}p`)}>${esc(L(lang, `${todayMin}/${goalMin}m`, `${todayMin}/${goalMin}p`))}</span>
              <span class="bar bar-hero act-goal-bar${goalPct >= 100 ? ' is-ok' : ''}" aria-hidden="true"><span id="desk-goal-fill" style="width:${goalPct}%"></span></span>
              ${icon('caret-down', 16, 'act-caret')}
            </button>
            <form class="popover overlay goal-pop" id="desk-goal-pop" hidden>
              <p class="label" style="margin:0" data-i18n="desk.goalTitle">${esc(tr(lang, 'desk.goalTitle', 'Daily reading goal'))}</p>
              <div class="goal-presets">
                ${[15, 30, 45, 60, 90]
                  .map(
                    (m) =>
                      `<button type="button" class="btn btn-sm" data-goal-preset="${m}" aria-pressed="${m === goalMin ? 'true' : 'false'}" ${i18nAttrs(`${m}m`, `${m}p`)}>${esc(L(lang, `${m}m`, `${m}p`))}</button>`,
                  )
                  .join('')}
              </div>
              <div class="goal-custom">
                <input class="field mono" type="number" id="desk-goal-input" min="5" max="600" step="5" value="${goalMin}" ${i18nAria(lang, 'Minutes per day', 'Số phút mỗi ngày', false)} />
                <button type="submit" class="btn btn-primary btn-sm" data-i18n="desk.save">${esc(tr(lang, 'desk.save', 'Save'))}</button>
              </div>
            </form>
          </div>
        </div>

        <div class="act-body">
          <div class="act-grid-shell">
            <div class="act-days mono" aria-hidden="true">
              ${tx(lang, 'Mon', 'T2')}<span></span>${tx(lang, 'Wed', 'T4')}<span></span>${tx(lang, 'Fri', 'T6')}<span></span><span></span>
            </div>
            <div class="act-scroll" id="desk-act-scroll">
              <div class="act-canvas">
                <div class="act-months mono" aria-hidden="true">${monthsHtml}</div>
                <div class="act-matrix" role="img" ${i18nAria(
                  lang,
                  `Study activity over the last 52 weeks: ${fmtMinutes(totalMin, 'en')} across ${plural(activeDays, 'day', 'en')}`,
                  `Hoạt động học tập 52 tuần qua: ${fmtMinutes(totalMin, 'vi')} trong ${activeDays} ngày`,
                  false,
                )}>
                  ${cells
                    .map((c) => {
                      const mins = Math.round(c.min);
                      const tEn = `${c.date}: ${mins} min`;
                      const tVi = `${c.date}: ${mins} phút`;
                      return `<i data-l="${level(c.min)}"${c.future ? ' class="is-future"' : ''} title="${esc(L(lang, tEn, tVi))}"></i>`;
                    })
                    .join('')}
                </div>
              </div>
            </div>
          </div>

          <div class="act-legend count">
            <span data-i18n="desk.less">${esc(tr(lang, 'desk.less', 'Less'))}</span>
            <span class="act-legend-swatches" aria-hidden="true">${[0, 1, 2, 3, 4].map((l) => `<i data-l="${l}"></i>`).join('')}</span>
            <span data-i18n="desk.more">${esc(tr(lang, 'desk.more', 'More · 15 / 30 / 60m'))}</span>
          </div>
        </div>

        <div class="act-stats" role="region" ${i18nAria(lang, 'Study summary', 'Tổng quan học tập', false)}>
          <div class="act-stat">
            <span class="act-stat-lbl">${icon('flame', 16, desk.streakDays > 0 ? 'tel-ok' : '')} ${tx(lang, 'Streak', 'Chuỗi ngày')}</span>
            ${tx(lang, `${desk.streakDays}d`, `${desk.streakDays} ngày`, 'span', 'act-stat-val')}
            ${tx(lang, `Best: ${desk.longestStreak}d`, `Kỷ lục: ${desk.longestStreak} ngày`, 'span', 'act-stat-sub')}
          </div>
          <a class="act-stat" href="/problems">
            <span class="act-stat-lbl">${icon('clock')} ${tx(lang, 'Due', 'Đến hạn')}</span>
            <span class="act-stat-val${dueProbCount > 0 ? ' is-accent' : ''}">${dueProbCount}</span>
            ${tx(
              lang,
              dueProbCount > 0 ? `${plural(dueProbCount, 'problem', 'en')} due` : 'Practice a problem →',
              dueProbCount > 0 ? `${dueProbCount} bài đến hạn` : 'Làm bài thiết kế →',
              'span',
              'act-stat-sub',
            )}
          </a>
          <a class="act-stat" href="${desk.queue.length > 0 ? '#queue-h' : '/library'}">
            <span class="act-stat-lbl">${icon('pin')} ${tx(lang, 'Queue', 'Hàng đợi')}</span>
            <span class="act-stat-val" id="desk-queue-count">${desk.queue.length}</span>
            ${tx(
              lang,
              desk.queue.length > 0 ? 'Pinned for today' : 'Browse library →',
              desk.queue.length > 0 ? 'Đã ghim hôm nay' : 'Mở thư viện →',
              'span',
              'act-stat-sub',
            )}
          </a>
          <div class="act-stat">
            <span class="act-stat-lbl">${icon('check-circle')} ${tx(lang, 'Completed', 'Hoàn thành')}</span>
            <span class="act-stat-val">${desk.doneDocs.toLocaleString('en')}</span>
            ${tx(lang, completedSubEn, completedSubVi, 'span', 'act-stat-sub')}
          </div>
        </div>
      </div>
    </section>

    <div class="desk-grid">
      <div class="desk-main">
        ${queueHtml}
        ${mainSectionHtml}
      </div>

      <aside class="desk-side">
        <section class="panel desk-block" aria-labelledby="due-h">
          <h2 class="label" id="due-h">
            <span data-i18n="desk.dueToday">${esc(tr(lang, 'desk.dueToday', 'Due today'))}</span>
            <a href="/problems" ${i18nAttrs('Open →', 'Mở →')}>${esc(L(lang, 'Open →', 'Mở →'))}</a>
          </h2>
          ${dueHtml}
        </section>
        ${sidePathsHtml}
        ${bookmarksHtml}
        <section class="panel desk-block" aria-labelledby="pod-h">
          <h2 class="label" id="pod-h">
            <span data-i18n="desk.pod">${esc(tr(lang, 'desk.pod', 'Paper of the day'))}</span>
            <a href="/papers" data-i18n="desk.timeline">${esc(tr(lang, 'desk.timeline', 'Timeline →'))}</a>
          </h2>
          ${podHtml}
        </section>
      </aside>
    </div>
  </main>`;

  return htmlResponse(
    renderAppShell({ isGuest: isGuestEnv(env),
      title: L(lang, 'Desk', 'Bàn học'),
      nav: 'desk',
      lang,
      dueProblems: desk.reviewDue.length,
      bodyHtml,
    }),
  );
}

// ---------- Library (/library) ----------

async function renderLibraryPage(env: Env, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [sources, due] = await Promise.all([getLibraryRows(env, catalog), loadDueCounts(env, catalog)]);

  const rows = sources.map((s, i) => {
    const t = { done: s.doneCount, total: s.docCount };
    const pdf = s.kind === 'file';
    const unavailable = s.status === 'manual' || s.status === 'failed' || s.status === 'pending';
    const reading = t.total > 0 && t.done >= t.total ? 'done' : s.lastOpened ? 'reading' : 'none';
    let progressEn = '';
    let progressVi = '';
    let pct = 0;
    if (pdf) {
      progressEn = s.pdfPage ? `p. ${s.pdfPage}${s.pdfPages ? `/${s.pdfPages}` : ''}` : s.pdfPages ? `${s.pdfPages} pp.` : '';
      progressVi = s.pdfPage ? `tr. ${s.pdfPage}${s.pdfPages ? `/${s.pdfPages}` : ''}` : s.pdfPages ? `${s.pdfPages} trang` : '';
      pct = reading === 'done' ? 100 : s.pdfPage && s.pdfPages ? Math.min(100, Math.round((s.pdfPage / s.pdfPages) * 100)) : 0;
    } else if (t.total > 0) {
      progressEn = t.done > 0 ? `${t.done.toLocaleString('en')}/${t.total.toLocaleString('en')}` : `${t.total.toLocaleString('en')} docs`;
      progressVi = t.done > 0 ? `${t.done.toLocaleString('en')}/${t.total.toLocaleString('en')}` : `${t.total.toLocaleString('en')} chương`;
      pct = Math.round((t.done / t.total) * 100);
    }
    return { s, i, title: s.title, t, last: s.lastOpened ?? '', reading, unavailable, progressEn, progressVi, pct } as const;
  });

  const domains = [...new Set(sources.map((s) => s.domain))].sort();
  const groups = domains.map((d) => ({
    d,
    rows: rows.filter((r) => r.s.domain === d).sort((a, b) => Number(a.unavailable) - Number(b.unavailable) || a.i - b.i),
  }));

  const groupsHtml = groups
    .map(
      (g) => `<li class="lib-group" data-group-head="${esc(g.d)}" data-hub="${esc(hubForDomain(g.d))}">
          ${tagHtml(g.d, undefined, lang)}
          <span class="count">${g.rows.length}</span>
        </li>
        ${g.rows
          .map((r) => {
            const hubId = hubForDomain(r.s.domain);
            const unavailHtml = r.unavailable
              ? `<span class="row-sub">${
                  r.s.status === 'manual'
                    ? tx(lang, 'Not downloaded', 'Chưa tải', 'span', 'state-warn')
                    : r.s.status === 'failed'
                      ? tx(lang, 'Unavailable', 'Lỗi tải', 'span', 'state-danger')
                      : tx(lang, 'Downloading', 'Đang tải')
                }</span>`
              : '';
            const tickHtml =
              r.s.status === 'failed'
                ? statusTick('failed', undefined, lang)
                : r.s.status === 'manual' || r.s.status === 'pending'
                  ? statusTick('missing', availabilityLabel(r.s.status, 'en'), lang, availabilityLabel(r.s.status, 'vi'))
                  : statusTick(r.reading, undefined, lang);
            const mobEn = `${r.s.format}${r.progressEn ? ` · ${r.progressEn}` : ''}`;
            const mobVi = `${r.s.format}${r.progressVi ? ` · ${r.progressVi}` : ''}`;
            return `<li class="lib-item" data-i="${r.i}" data-hub="${esc(hubId)}" data-title="${esc(`${r.s.title} ${r.s.id} ${r.s.domain} ${domainLabel(r.s.domain, 'vi')}`.toLowerCase())}" data-sort-title="${esc(r.title.toLowerCase())}" data-domain="${esc(r.s.domain)}" data-format="${esc(r.s.format)}" data-status="${r.unavailable ? 'unavailable' : r.reading}" data-last="${esc(r.last)}" data-progress="${r.pct}" data-unavail="${r.unavailable ? '1' : '0'}" data-size="${r.s.sizeBytes}">
              <a class="row lib-row" href="${esc(r.s.href)}">
                <span class="num">${String(r.i + 1).padStart(3, '0')}</span>
                <span class="lib-main">
                  <span class="row-title lib-title">${esc(r.title)}</span>
                  ${tx(lang, mobEn, mobVi, 'span', 'lib-mobile-meta count')}
                  ${unavailHtml}
                </span>
                <span class="lib-fmt"><span class="fmt">${esc(r.s.format)}</span></span>
                <span class="lib-domain">${tagHtml(r.s.domain, undefined, lang)}</span>
                <span class="lib-prog">
                  ${r.progressEn ? tx(lang, r.progressEn, r.progressVi, 'span', 'count') : '<span class="count"></span>'}
                  ${r.pct > 0 && !r.unavailable ? progressBar(r.pct, 100, `${r.title}: ${L(lang, 'progress', 'tiến độ')}`) : ''}
                </span>
                <span class="lib-tick">${tickHtml}</span>
              </a>
            </li>`;
          })
          .join('')}`,
    )
    .join('');

  const hubCardsHtml = TOPIC_HUBS.map((h) => {
    const hubRows = rows.filter((r) => hubForDomain(r.s.domain) === h.id);
    const hubDocs = hubRows.reduce((n, r) => n + r.t.total, 0);
    const hubDoneDocs = hubRows.reduce((n, r) => n + r.t.done, 0);
    const hubStarted = hubRows.filter((r) => r.reading !== 'none').length;
    const pct = hubDocs > 0 ? Math.round((hubDoneDocs / hubDocs) * 100) : 0;
    const presentDomains = [...new Set(hubRows.map((r) => r.s.domain))];
    const subTagsEn = presentDomains.slice(0, 5).map((d) => shortSubDomain(d, 'en')).join(' · ');
    const subTagsVi = presentDomains.slice(0, 5).map((d) => shortSubDomain(d, 'vi')).join(' · ');
    const subMetaJson = JSON.stringify(
      presentDomains.map((d) => ({
        domain: d,
        labelEn: shortSubDomain(d, 'en'),
        labelVi: shortSubDomain(d, 'vi'),
        count: hubRows.filter((r) => r.s.domain === d).length,
      })),
    );
    const docsTextEn =
      hubDoneDocs > 0
        ? `${hubDoneDocs.toLocaleString('en')}/${hubDocs.toLocaleString('en')} docs`
        : `${hubDocs.toLocaleString('en')} docs`;
    const docsTextVi =
      hubDoneDocs > 0
        ? `${hubDoneDocs.toLocaleString('en')}/${hubDocs.toLocaleString('en')} chương`
        : `${hubDocs.toLocaleString('en')} chương`;
    return `<button type="button" class="panel hub-card" aria-pressed="false" data-open-hub="${esc(h.id)}" data-hub-label="${esc(h.label)}" data-hub-i18n="${esc(h.i18nKey)}" data-hub-dot="${esc(h.dotVar)}" data-hub-count="${hubRows.length}" data-hub-subs="${esc(subMetaJson)}">
      <div class="hub-card-top">
        <span class="hub-card-name">
          <span class="hub-dot" style="background:${h.dotVar}"></span>
          <span class="hub-title" data-i18n="${esc(h.i18nKey)}">${esc(tr(lang, h.i18nKey, h.label))}</span>
        </span>
        <span class="hub-badge mono">${hubRows.length}</span>
      </div>
      ${tx(lang, subTagsEn, subTagsVi, 'p', 'hub-subs mono')}
      <div class="hub-card-foot">
        <div class="bar"><span style="width:${hubStarted > 0 && pct === 0 ? 4 : pct}%;background:${h.dotVar}"></span></div>
        <div class="hub-foot-meta mono">
          ${tx(lang, docsTextEn, docsTextVi)}
          <span class="hub-open" data-i18n="lib.enter">${esc(tr(lang, 'lib.enter', 'Open →'))}</span>
        </div>
      </div>
    </button>`;
  }).join('');

  const bodyHtml = `<main class="page">
    <h1 class="sr-only" data-i18n="nav.library">${esc(tr(lang, 'nav.library', 'Library'))}</h1>

    <form class="lib-tools" id="lib-tools" role="search">
      <div class="lib-search-row">
        <label class="lib-q">
          ${icon('search')}
          <span class="sr-only" ${i18nAttrs('Search library', 'Tìm trong thư viện')}>${esc(L(lang, 'Search library', 'Tìm trong thư viện'))}</span>
          <input class="field" type="search" name="q" data-i18n-placeholder="lib.searchAll" placeholder="${esc(tr(lang, 'lib.searchAll'))}" autocomplete="off" spellcheck="false" />
        </label>
        <div class="tabs lib-mode-tabs" role="group" ${i18nAria(lang, 'View', 'Chế độ xem', false)}>
          <button type="button" data-lib-mode="hubs" aria-pressed="true" data-i18n="lib.hubsView">${esc(tr(lang, 'lib.hubsView', 'Topic hubs'))}</button>
          <button type="button" data-lib-mode="list" aria-pressed="false" data-i18n="lib.browseAll">${esc(tr(lang, 'lib.browseAll', 'Browse all list'))}</button>
        </div>
      </div>
    </form>

    <div class="lib-stage" id="lib-stage">
      <section class="lib-hubs-grid" id="lib-hubs-grid" ${i18nAria(lang, 'Topic hubs', 'Khu vực chủ đề', false)}>
        ${hubCardsHtml}
      </section>

      <div class="lib-detail-pane" id="lib-detail-pane" hidden>
        <div class="lib-hub-bar" id="lib-hub-bar" hidden>
          <div class="lib-hub-crumb">
            <button type="button" class="btn btn-sm" id="lib-hub-back" data-i18n="lib.back">${esc(tr(lang, 'lib.back', '← All hubs'))}</button>
            <span class="faint" aria-hidden="true">/</span>
            <span class="lib-hub-active">
              <span class="hub-dot" id="lib-hub-dot"></span>
              <strong id="lib-hub-title"></strong>
            </span>
            <span class="count" id="lib-hub-total"></span>
            <a class="btn btn-ghost btn-sm" id="lib-papers-timeline" href="/papers" data-i18n="desk.timeline" hidden>${esc(tr(lang, 'desk.timeline', 'Timeline →'))}</a>
          </div>
          <div class="lib-sub-pills" id="lib-sub-pills" role="group" ${i18nAria(lang, 'Subtopics', 'Chủ đề con', false)}></div>
        </div>

        <div class="lib-filters" id="lib-filter-panel" hidden>
          <select class="select" name="domain" form="lib-tools" ${i18nAria(lang, 'Domain', 'Chủ đề', false)}>
            <option value="" ${i18nAttrs('All domains', 'Mọi chủ đề')}>${esc(L(lang, 'All domains', 'Mọi chủ đề'))}</option>
            ${domains
              .map(
                (d) =>
                  `<option value="${esc(d)}" ${i18nAttrs(domainLabel(d, 'en'), domainLabel(d, 'vi'))}>${esc(domainLabel(d, lang))}</option>`,
              )
              .join('')}
          </select>
          <select class="select" name="format" form="lib-tools" ${i18nAria(lang, 'Format', 'Định dạng', false)}>
            <option value="" ${i18nAttrs('All formats', 'Mọi định dạng')}>${esc(L(lang, 'All formats', 'Mọi định dạng'))}</option>
            ${FORMATS.map((f) => `<option value="${f}">${f}</option>`).join('')}
          </select>
          <select class="select" name="status" form="lib-tools" ${i18nAria(lang, 'Status', 'Trạng thái', false)}>
            <option value="" ${i18nAttrs('Any status', 'Mọi trạng thái')}>${esc(L(lang, 'Any status', 'Mọi trạng thái'))}</option>
            <option value="none" ${i18nAttrs('Not started', 'Chưa đọc')}>${esc(L(lang, 'Not started', 'Chưa đọc'))}</option>
            <option value="reading" ${i18nAttrs('In progress', 'Đang đọc')}>${esc(L(lang, 'In progress', 'Đang đọc'))}</option>
            <option value="done" ${i18nAttrs('Done', 'Đã xong')}>${esc(L(lang, 'Done', 'Đã xong'))}</option>
            <option value="unavailable" ${i18nAttrs('Unavailable', 'Chưa tải')}>${esc(L(lang, 'Unavailable', 'Chưa tải'))}</option>
          </select>
          <span class="lib-tools-gap"></span>
          <select class="select" name="sort" form="lib-tools" ${i18nAria(lang, 'Sort', 'Sắp xếp', false)}>
            <option value="" ${i18nAttrs('Default order', 'Mặc định')}>${esc(L(lang, 'Default order', 'Mặc định'))}</option>
            <option value="title" ${i18nAttrs('Title', 'Tên A–Z')}>${esc(L(lang, 'Title', 'Tên A–Z'))}</option>
            <option value="last" ${i18nAttrs('Last opened', 'Mở gần đây')}>${esc(L(lang, 'Last opened', 'Mở gần đây'))}</option>
            <option value="progress" ${i18nAttrs('Progress', 'Tiến độ')}>${esc(L(lang, 'Progress', 'Tiến độ'))}</option>
            <option value="size" ${i18nAttrs('Size', 'Dung lượng')}>${esc(L(lang, 'Size', 'Dung lượng'))}</option>
          </select>
          <div class="tabs" role="group" ${i18nAria(lang, 'Grouping', 'Nhóm hiển thị', false)}>
            <button type="button" data-group="domain" aria-pressed="true" ${i18nAttrs('By domain', 'Theo nhóm')}>${esc(L(lang, 'By domain', 'Theo nhóm'))}</button>
            <button type="button" data-group="flat" aria-pressed="false" ${i18nAttrs('Flat', 'Danh sách phẳng')}>${esc(L(lang, 'Flat', 'Danh sách phẳng'))}</button>
          </div>
          <span class="meta lib-count" id="lib-count" aria-live="polite">${esc(L(lang, `${sources.length} of ${sources.length}`, `${sources.length} / ${sources.length} nguồn`))}</span>
        </div>

        <ol class="rows lib-rows" id="lib-rows" role="list" hidden>${groupsHtml}</ol>
        <div id="lib-empty" hidden>
          <div class="empty">
            <p class="empty-title" ${i18nAttrs('No sources match these filters.', 'Không có nguồn nào khớp bộ lọc.')}>${esc(L(lang, 'No sources match these filters.', 'Không có nguồn nào khớp bộ lọc.'))}</p>
            <div class="empty-actions"><button type="button" class="btn" id="lib-clear" ${i18nAttrs('Reset view', 'Đặt lại bộ lọc')}>${esc(L(lang, 'Reset view', 'Đặt lại bộ lọc'))}</button></div>
          </div>
        </div>
      </div>
    </div>
  </main>`;

  return htmlResponse(renderAppShell({ isGuest: isGuestEnv(env), title: L(lang, 'Library', 'Thư viện'), nav: 'library', lang, ...due, bodyHtml }));
}

// ---------- Paths (/paths & /paths/:id) ----------

async function renderPathsIndexPage(env: Env, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [rawPaths, due] = await Promise.all([getPathsWithProgress(env, catalog, ctx), loadDueCounts(env, catalog)]);
  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));

  const paths = rawPaths.map((p) => {
    const next = p.steps.find((s) => s.status !== 'done' && srcMap.get(s.source)?.kind !== 'link') ?? p.steps.find((s) => s.status !== 'done');
    return { ...p, continueHref: next?.href ?? null, started: p.steps.some((s) => s.status !== 'none') };
  });

  const listHtml =
    paths.length === 0
      ? emptyState(
          'No paths yet.',
          `<p>${tx(lang, 'Add ordered steps to ', 'Thêm các bước học vào ')}<code>curation/paths.yaml</code>${tx(lang, ' and reload.', ' rồi tải lại trang.')}</p>`,
          '',
          lang,
          'Chưa có lộ trình nào.',
        )
      : `<ol class="rows" role="list">${paths
          .map(
            (p, i) => `<li>
              <div class="row path-row">
                <span class="num">${pad2(i + 1)}</span>
                <a class="path-title" href="/paths/${encodeURIComponent(p.id)}">
                  <span class="row-title">${esc(p.title)}</span>
                  ${tx(lang, `${p.total} sources`, `${p.total} học liệu`, 'span', 'kicker path-n')}
                </a>
                <span class="path-prog">
                  ${countHtml(p.done, p.total)}
                  ${progressBar(p.done, p.total, `${p.title}: ${L(lang, 'steps done', 'bước hoàn thành')}`)}
                </span>
                ${
                  p.continueHref
                    ? `<a class="btn btn-sm" href="${esc(p.continueHref)}">${p.started ? tx(lang, 'Continue', 'Học tiếp') : tx(lang, 'Start', 'Bắt đầu')} ${icon('arrow-right')}</a>`
                    : tx(lang, 'Done', 'Hoàn thành', 'span', 'count')
                }
              </div>
            </li>`,
          )
          .join('')}</ol>`;

  const bodyHtml = `<main class="page">
    <h1 class="sr-only" data-i18n="nav.paths">${esc(tr(lang, 'nav.paths', 'Paths'))}</h1>
    ${listHtml}
  </main>`;

  return htmlResponse(renderAppShell({ isGuest: isGuestEnv(env), title: L(lang, 'Paths', 'Lộ trình'), nav: 'paths', lang, ...due, bodyHtml }));
}

async function renderPathDetailPage(env: Env, id: string, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [found, due] = await Promise.all([getPathProgress(env, catalog, id, ctx), loadDueCounts(env, catalog)]);
  if (!found) return new Response('Not found', { status: 404 });

  const srcMap = new Map(catalog.sources.map((s) => [s.id, s]));
  const steps = found.steps.map((st) => ({ st, src: srcMap.get(st.source), t: { done: st.done, total: st.total } }));
  const next = steps.find((s) => s.st.status !== 'done');
  const continueHref = next?.st.href ?? null;
  const started = found.steps.some((s) => s.status !== 'none');

  const bodyHtml = `<main class="page">
    ${breadcrumbs([{ label: 'Paths', labelVi: 'Lộ trình', href: '/paths' }, { label: found.title }], lang)}
    <header class="page-head pd-head">
      ${tx(lang, `Path · ${found.total} sources`, `Lộ trình · ${found.total} học liệu`, 'p', 'kicker')}
      <h1 class="page-title">${esc(found.title)}</h1>
      <div class="pd-prog">
        ${countHtml(found.done, found.total)}
        ${progressBar(found.done, found.total, L(lang, 'Steps done', 'Bước đã hoàn thành'))}
      </div>
      ${
        continueHref
          ? `<div class="page-actions"><a class="btn btn-primary" href="${esc(continueHref)}">${started ? tx(lang, 'Continue', 'Học tiếp') : tx(lang, 'Start', 'Bắt đầu')} ${icon('arrow-right')}</a></div>`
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
                  ${s.src ? tagHtml(s.src.domain, undefined, lang) : tx(lang, `Unknown source: ${s.st.source}`, `Nguồn không xác định: ${s.st.source}`)}
                  ${s.src ? `<span class="mono faint">${esc(s.src.format)}</span>` : ''}
                  ${unavailable && s.src ? tx(lang, availabilityLabel(s.src.status, 'en'), availabilityLabel(s.src.status, 'vi'), 'span', 'warn') : ''}
                </span>
              </span>
              <span class="step-count">${s.t.total > 1 ? countHtml(s.t.done, s.t.total) : ''}</span>
              <span class="step-tick">${unavailable && s.src ? statusTick(s.src.status === 'failed' ? 'failed' : 'missing', undefined, lang) : statusTick(s.st.status, undefined, lang)}</span>
            </a>
          </li>`;
        })
        .join('')}
    </ol>
  </main>`;

  return htmlResponse(renderAppShell({ isGuest: isGuestEnv(env), title: found.title, nav: 'paths', lang, ...due, bodyHtml }));
}

// ---------- Problems (/problems & /problems/:id — Unified 2-Track Hub: 200 DSA + 52 Design) ----------

const DSA_DIFF_LABEL: Record<string, { en: string; vi: string }> = {
  easy: { en: 'Easy', vi: 'Dễ' },
  medium: { en: 'Medium', vi: 'Trung bình' },
  hard: { en: 'Hard', vi: 'Khó' },
};

async function renderProblemsPage(url: URL, env: Env, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [states, dsaIndex, dsaProgressMap] = await Promise.all([
    allPractice(env),
    getDsaIndex(env, ctx),
    listDsaProgress(env),
  ]);

  const dsaProblems = dsaIndex?.problems ?? [];
  const dsaTopics = dsaIndex?.topics ?? [];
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

  const trackParam = url.searchParams.get('track');
  const activeTrack: 'dsa' | 'design' =
    trackParam === 'design' ? 'design' : trackParam === 'dsa' ? 'dsa' : dsaProblems.length > 0 ? 'dsa' : 'design';

  let dsaSolvedCount = 0;
  for (const p of dsaProblems) {
    if (dsaProgressMap.get(p.id)?.status === 'solved') dsaSolvedCount++;
  }

  const dsaPanelHtml =
    dsaProblems.length === 0
      ? emptyState(
          'DSA problem pack is not uploaded yet.',
          `<p>${tx(lang, 'Upload ', 'Tải lên ')}<code>dsa/index.json</code>${tx(lang, ' to R2 and reload.', ' vào R2 rồi tải lại trang.')}</p>`,
          '',
          lang,
          'Chưa có bộ bài tập Thuật toán & CTDL.',
        )
      : `<div class="prob-dsa-filters" id="prob-dsa-tools">
          <label class="prob-q">
            ${icon('search')}
            <span class="sr-only" ${i18nAttrs('Filter DSA problems', 'Lọc bài thuật toán')}>${esc(L(lang, 'Filter DSA problems', 'Lọc bài thuật toán'))}</span>
            <input class="field" type="search" id="prob-dsa-filter" ${i18nPlaceholder(lang, 'Filter 200 DSA problems…', 'Lọc trong 200 bài thuật toán…')} autocomplete="off" spellcheck="false" />
          </label>
          <div class="tabs" role="group" ${i18nAria(lang, 'Difficulty', 'Độ khó', false)}>
            <button type="button" data-prob-diff="" aria-pressed="true" ${i18nAttrs('All', 'Tất cả')}>${esc(L(lang, 'All', 'Tất cả'))}</button>
            <button type="button" data-prob-diff="easy" aria-pressed="false" ${i18nAttrs('Easy', 'Dễ')}>${esc(L(lang, 'Easy', 'Dễ'))}</button>
            <button type="button" data-prob-diff="medium" aria-pressed="false" ${i18nAttrs('Medium', 'Trung bình')}>${esc(L(lang, 'Medium', 'Trung bình'))}</button>
            <button type="button" data-prob-diff="hard" aria-pressed="false" ${i18nAttrs('Hard', 'Khó')}>${esc(L(lang, 'Hard', 'Khó'))}</button>
          </div>
          <select class="select prob-topic-select" id="prob-topic" ${i18nAria(lang, 'Topic', 'Chủ đề', false)}>
            <option value="" ${i18nAttrs('All topics', 'Mọi chủ đề')}>${esc(L(lang, 'All topics', 'Mọi chủ đề'))}</option>
            ${dsaTopics
              .map(
                (tp) =>
                  `<option value="${esc(tp.id.toLowerCase())}" ${i18nAttrs(tp.name, tp.nameVi || tp.name)}>${esc(lang === 'vi' ? tp.nameVi || tp.name : tp.name)}</option>`,
              )
              .join('')}
          </select>
          <div class="tabs" role="group" ${i18nAria(lang, 'Status', 'Trạng thái', false)}>
            <button type="button" data-dsa-status="" aria-pressed="true" ${i18nAttrs('All', 'Tất cả')}>${esc(L(lang, 'All', 'Tất cả'))}</button>
            <button type="button" data-dsa-status="solved" aria-pressed="false" ${i18nAttrs('Solved', 'Đã giải')}>${esc(L(lang, 'Solved', 'Đã giải'))}</button>
            <button type="button" data-dsa-status="attempted" aria-pressed="false" ${i18nAttrs('Attempted', 'Đang làm')}>${esc(L(lang, 'Attempted', 'Đang làm'))}</button>
            <button type="button" data-dsa-status="todo" aria-pressed="false" ${i18nAttrs('New', 'Mới')}>${esc(L(lang, 'New', 'Mới'))}</button>
          </div>
          <span class="prob-gap"></span>
          <button type="button" class="btn btn-primary btn-sm" id="prob-dsa-random">${icon('shuffle')} ${tx(lang, 'Random unsolved', 'Chọn ngẫu nhiên')}</button>
        </div>
        <p class="meta prob-count" id="prob-dsa-count" aria-live="polite">${esc(
          L(lang, `${dsaProblems.length} of ${dsaProblems.length} · ${dsaSolvedCount} solved`, `${dsaProblems.length} / ${dsaProblems.length} bài · Đã giải ${dsaSolvedCount}`),
        )}</p>
        <ol class="rows" id="prob-dsa-list" role="list">
          ${dsaProblems
            .map((p) => {
              const prog = dsaProgressMap.get(p.id);
              const rowStatus = prog?.status === 'solved' ? 'solved' : prog?.status === 'attempted' ? 'attempted' : 'todo';
              const tickKind = rowStatus === 'solved' ? 'done' : rowStatus === 'attempted' ? 'reading' : 'none';
              const diffLow = p.difficulty.toLowerCase();
              const diffLbl = DSA_DIFF_LABEL[diffLow] ?? { en: p.difficulty, vi: p.difficulty };
              const perfText =
                prog?.status === 'solved'
                  ? [prog.bestLang?.toUpperCase(), prog.bestRuntimeMs != null ? `${Math.round(prog.bestRuntimeMs)}ms` : ''].filter(Boolean).join(' · ')
                  : prog?.status === 'attempted'
                    ? L(lang, 'Attempted', 'Đang làm')
                    : '—';
              const searchKey = `${p.number} ${p.id} ${p.title} ${p.titleVi} ${p.topic} ${p.topicVi} ${(p.tags ?? []).join(' ')}`.toLowerCase();
              return `<li class="dsa-item" data-dsa-id="${esc(p.id)}" data-title="${esc(p.title.toLowerCase())}" data-search="${esc(searchKey)}" data-diff="${esc(diffLow)}" data-topic="${esc(p.topicId.toLowerCase())}" data-status="${rowStatus}">
                <a class="row dsa-row" href="/problems/${encodeURIComponent(p.id)}">
                  <span class="num mono">#${String(p.number).padStart(3, '0')}</span>
                  <span class="dsa-row-main">
                    ${tx(lang, p.title, p.titleVi || p.title, 'span', 'row-title')}
                    ${tx(lang, p.topic, p.topicVi || p.topic, 'span', 'dsa-row-mob count')}
                  </span>
                  <span class="prob-diff-pill mono diff-${esc(diffLow)}" ${i18nAttrs(diffLbl.en, diffLbl.vi)}>${esc(L(lang, diffLbl.en, diffLbl.vi))}</span>
                  ${tx(lang, p.topic, p.topicVi || p.topic, 'span', 'dsa-row-topic')}
                  <span class="count mono dsa-row-perf${rowStatus === 'solved' ? ' s-solid' : rowStatus === 'attempted' ? ' s-attempted' : ''}">${esc(perfText)}</span>
                  ${statusTick(tickKind, rowStatus, lang)}
                </a>
              </li>`;
            })
            .join('')}
        </ol>
        <div id="prob-dsa-empty" hidden>
          <div class="empty">
            <p class="empty-title" ${i18nAttrs('No DSA problems match these filters.', 'Không có bài thuật toán nào khớp bộ lọc.')}>${esc(L(lang, 'No DSA problems match these filters.', 'Không có bài thuật toán nào khớp bộ lọc.'))}</p>
            <div class="empty-actions"><button type="button" class="btn" id="prob-dsa-clear" ${i18nAttrs('Clear filters', 'Xoá bộ lọc')}>${esc(L(lang, 'Clear filters', 'Xoá bộ lọc'))}</button></div>
          </div>
        </div>`;

  const designPanelHtml =
    problems.length === 0
      ? emptyState(
          'No problems listed.',
          `<p>${tx(lang, 'Generate ', 'Tạo tệp ')}<code>curation/problems.yaml</code>${tx(lang, ' with ', ' bằng lệnh ')}<code>npm run problems</code>${tx(lang, ', then reload.', ', sau đó tải lại.')}</p>`,
          '',
          lang,
          'Chưa có bài thiết kế nào.',
        )
      : `<div class="prob-tools" id="prob-tools">
          <label class="prob-q">
            ${icon('search')}
            <span class="sr-only" ${i18nAttrs('Filter design problems', 'Lọc bài thiết kế')}>${esc(L(lang, 'Filter design problems', 'Lọc bài thiết kế'))}</span>
            <input class="field" type="search" id="prob-filter" ${i18nPlaceholder(lang, 'Filter design problems…', 'Lọc bài thiết kế…')} autocomplete="off" spellcheck="false" />
          </label>
          <div class="tabs" role="group" ${i18nAria(lang, 'Status', 'Trạng thái', false)}>
            <button type="button" data-prob-status="" aria-pressed="true" ${i18nAttrs('All', 'Tất cả')}>${esc(L(lang, 'All', 'Tất cả'))}</button>
            <button type="button" data-prob-status="due" aria-pressed="false" ${i18nAttrs('Due', 'Cần ôn')}>${esc(L(lang, 'Due', 'Cần ôn'))}</button>
            <button type="button" data-prob-status="attempted" aria-pressed="false" ${i18nAttrs('In progress', 'Đang làm')}>${esc(L(lang, 'In progress', 'Đang làm'))}</button>
            <button type="button" data-prob-status="new" aria-pressed="false" ${i18nAttrs('New', 'Mới')}>${esc(L(lang, 'New', 'Mới'))}</button>
            <button type="button" data-prob-status="solid" aria-pressed="false" ${i18nAttrs('Solid', 'Vững')}>${esc(L(lang, 'Solid', 'Vững'))}</button>
          </div>
          <span class="prob-gap"></span>
          ${
            nextDue
              ? `<a class="btn btn-primary btn-sm" href="/problems/${encodeURIComponent(nextDue.id)}">${tx(lang, 'Practice next due', 'Ôn bài đến hạn')} ${icon('arrow-right')}</a>`
              : unstartedIds.length > 0
                ? `<button type="button" class="btn btn-sm" id="prob-random" data-ids="${esc(JSON.stringify(unstartedIds))}">${icon('shuffle')} ${tx(lang, 'Random unstarted', 'Chọn ngẫu nhiên')}</button>`
                : ''
          }
        </div>
        <p class="meta prob-count" id="prob-count" aria-live="polite">${esc(L(lang, `${problems.length} of ${problems.length}`, `${problems.length} / ${problems.length} bài`))}</p>

        <div id="prob-groups">
          ${groups
            .map(
              (g) => `<section class="section prob-group" aria-labelledby="cat-${esc(g.c)}">
                <h2 class="label" id="cat-${esc(g.c)}">
                  ${tx(lang, categoryLabel(g.c, 'en'), categoryLabel(g.c, 'vi'))}
                  <span class="count" data-cat-count>${g.rows.length}</span>
                </h2>
                <ol class="rows" role="list">
                  ${g.rows
                    .map((p, i) => {
                      const s = states.get(p.id);
                      const status = s?.status ?? 'new';
                      const stLbl = PRACTICE_STATUS_LABEL[status] ?? { en: status, vi: status };
                      const isDue = Boolean(s?.nextReviewAt && Date.parse(s.nextReviewAt) <= now);
                      return `<li class="prob-item" data-title="${esc(p.title.toLowerCase())}" data-status="${status}" data-due="${isDue ? '1' : '0'}">
                        <a class="row prob-row" href="/problems/${encodeURIComponent(p.id)}">
                          <span class="num">${pad2(i + 1)}</span>
                          <span class="prob-main">
                            <span class="row-title">${esc(p.title)}</span>
                            ${tx(lang, `${p.sections.length} steps`, `${p.sections.length} bước`, 'span', 'row-sub')}
                          </span>
                          ${tx(lang, stLbl.en, stLbl.vi, 'span', `count prob-status s-${status}`)}
                          ${
                            s?.nextReviewAt
                              ? tx(lang, dueLabel(s.nextReviewAt, now, 'en'), dueLabel(s.nextReviewAt, now, 'vi'), 'span', `count prob-next${isDue ? ' is-due' : ''}`)
                              : '<span class="count prob-next">—</span>'
                          }
                          ${statusTick(TICK[status], stLbl.en, lang, stLbl.vi)}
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
            <p class="empty-title" ${i18nAttrs('No problems match these filters.', 'Không có bài nào khớp bộ lọc.')}>${esc(L(lang, 'No problems match these filters.', 'Không có bài nào khớp bộ lọc.'))}</p>
            <div class="empty-actions"><button type="button" class="btn" id="prob-clear" ${i18nAttrs('Clear filters', 'Xoá bộ lọc')}>${esc(L(lang, 'Clear filters', 'Xoá bộ lọc'))}</button></div>
          </div>
        </div>`;

  const bodyHtml = `<main class="page">
    <h1 class="sr-only" data-i18n="nav.problems">${esc(tr(lang, 'nav.problems', 'Problems'))}</h1>
    <div class="prob-track-bar">
      <div class="tabs prob-track-tabs" role="tablist" ${i18nAria(lang, 'Problem track', 'Nhánh luyện bài', false)}>
        <button type="button" role="tab" data-prob-track="dsa" aria-selected="${activeTrack === 'dsa' ? 'true' : 'false'}" aria-pressed="${activeTrack === 'dsa' ? 'true' : 'false'}">
          ${tx(lang, 'Algorithms & DSA', 'Thuật toán & CTDL')}
          <span class="prob-track-cnt mono">${dsaProblems.length}</span>
        </button>
        <button type="button" role="tab" data-prob-track="design" aria-selected="${activeTrack === 'design' ? 'true' : 'false'}" aria-pressed="${activeTrack === 'design' ? 'true' : 'false'}">
          ${tx(lang, 'System & OOD Design', 'Thiết kế Hệ thống & OOD')}
          <span class="prob-track-cnt mono">${problems.length}</span>
        </button>
      </div>
      <span class="count mono">${tx(
        lang,
        `${dsaSolvedCount}/${dsaProblems.length} DSA solved · ${problems.length} Design`,
        `Đã giải ${dsaSolvedCount}/${dsaProblems.length} DSA · ${problems.length} Thiết kế`,
      )}</span>
    </div>

    <section id="prob-track-dsa" data-track-panel="dsa"${activeTrack !== 'dsa' ? ' hidden' : ''}>
      ${dsaPanelHtml}
    </section>

    <section id="prob-track-design" data-track-panel="design"${activeTrack !== 'design' ? ' hidden' : ''}>
      ${designPanelHtml}
    </section>
  </main>`;

  return htmlResponse(renderAppShell({ isGuest: isGuestEnv(env), title: L(lang, 'Problems', 'Bài tập'), nav: 'problems', lang, dueProblems: dueItems.length, bodyHtml }));
}

async function renderProblemDetailPage(env: Env, id: string, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const designProblem = id.startsWith('dsa-') ? undefined : catalog.problems.find((p) => p.id === id);

  if (!designProblem) {
    const dsaProb = await getDsaProblemById(env, ctx, id);
    if (!dsaProb) return new Response('Not found', { status: 404 });

    const [progressMap, initialCode, initialSubmissions, initialGrade, due] = await Promise.all([
      listDsaProgress(env),
      getLatestDsaCodeByLang(env, dsaProb.id),
      listDsaSubmissions(env, dsaProb.id, 15),
      getLatestProblemGrade(env, dsaProb.id, 'dsa'),
      loadDueCounts(env, catalog),
    ]);
    const initialProgress = progressMap.get(dsaProb.id) ?? null;
    const diffLow = dsaProb.difficulty.toLowerCase();
    const diffLbl = DSA_DIFF_LABEL[diffLow] ?? { en: dsaProb.difficulty, vi: dsaProb.difficulty };
    const refHref =
      dsaProb.sourceRef?.sourceId && dsaProb.sourceRef?.path
        ? docHref(dsaProb.sourceRef.sourceId, dsaProb.sourceRef.path)
        : dsaProb.sourceRef?.sourceId
          ? `/s/${encodeURIComponent(dsaProb.sourceRef.sourceId)}`
          : null;
    const numTitleEn = `#${String(dsaProb.number).padStart(3, '0')} · ${dsaProb.title}`;
    const numTitleVi = `#${String(dsaProb.number).padStart(3, '0')} · ${dsaProb.titleVi || dsaProb.title}`;

    const bodyHtml = `<main class="practice-shell dsa-shell">
      <header class="practice-topbar">
        <div class="practice-topbar-left">
          ${breadcrumbs([{ label: 'Problems', labelVi: 'Bài tập', href: '/problems?track=dsa' }, { label: numTitleEn, labelVi: numTitleVi }], lang)}
          <span class="prob-diff-pill mono diff-${esc(diffLow)}" ${i18nAttrs(diffLbl.en, diffLbl.vi)}>${esc(L(lang, diffLbl.en, diffLbl.vi))}</span>
          <span class="kicker hide-sm">· ${tx(lang, dsaProb.topic, dsaProb.topicVi || dsaProb.topic)}</span>
        </div>
        <div class="practice-topbar-right meta">
          ${refHref ? `<a href="${esc(refHref)}" ${i18nAttrs('Reference chapter →', 'Chương gốc →')}>${esc(L(lang, 'Reference chapter →', 'Chương gốc →'))}</a>` : ''}
          ${refHref ? '<span aria-hidden="true">·</span>' : ''}
          <span class="mono">${dsaProb.timeLimitMs}ms · ${dsaProb.memoryLimitMb}MB</span>
        </div>
      </header>
      ${island('DsaWorkspace', {
        id: dsaProb.id,
        problemId: dsaProb.id,
        problem: dsaProb,
        initialProgress,
        initialCode,
        initialSubmissions,
        initialGrade,
      })}
    </main>`;

    return htmlResponse(
      renderAppShell({ isGuest: isGuestEnv(env),
        title: `${L(lang, numTitleEn, numTitleVi)} · ${L(lang, 'Problems', 'Bài tập')}`,
        nav: 'problems',
        lang,
        ...due,
        bodyHtml,
      }),
    );
  }

  const [state, due] = await Promise.all([getPractice(env, designProblem.id), loadDueCounts(env, catalog)]);
  const sections = designProblem.sections.map((s) => ({ heading: s.heading, html: s.html }));
  const stLbl = PRACTICE_STATUS_LABEL[state.status] ?? { en: state.status, vi: state.status };

  const bodyHtml = `<main class="practice-shell">
    <header class="practice-topbar">
      <div class="practice-topbar-left">
        ${breadcrumbs([{ label: 'Problems', labelVi: 'Bài tập', href: '/problems?track=design' }, { label: designProblem.title }], lang)}
        <span class="kicker hide-sm">· ${tx(lang, categoryLabel(designProblem.category, 'en'), categoryLabel(designProblem.category, 'vi'))}</span>
      </div>
      <div class="practice-topbar-right meta">
        <a href="${esc(docHref(designProblem.sourceId, designProblem.docPath))}" ${i18nAttrs('Reference chapter →', 'Chương gốc →')}>${esc(L(lang, 'Reference chapter →', 'Chương gốc →'))}</a>
        <span aria-hidden="true">·</span>
        ${tx(lang, stLbl.en, stLbl.vi, 'span', 'mono')}
      </div>
    </header>
    ${island('Practice', { id: designProblem.id, title: designProblem.title, promptHtml: designProblem.promptHtml, sections, initial: state })}
  </main>`;

  return htmlResponse(renderAppShell({ isGuest: isGuestEnv(env), title: `${designProblem.title} · ${L(lang, 'Problems', 'Thiết kế')}`, nav: 'problems', lang, ...due, bodyHtml }));
}

// ---------- Papers (/papers) ----------

async function renderPapersPage(url: URL, env: Env, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [all, due] = await Promise.all([getPapers(env, catalog), loadDueCounts(env, catalog)]);

  const q = url.searchParams;
  const domain = q.get('domain') === 'systems' || q.get('domain') === 'ml' ? q.get('domain')! : '';
  const unread = q.get('unread') === '1';
  const order = q.get('order') === 'old' ? 'old' : 'new';

  const papers = all.filter((p) => (!domain || p.domain === `papers/${domain}`) && (!unread || p.status !== 'done'));
  const years = [...new Set(papers.map((p) => p.year))].sort((a, b) => (order === 'new' ? (b ?? 0) - (a ?? 0) : (a ?? 0) - (b ?? 0)));
  const pod = pickPaperOfDay(all);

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
        <p class="label" id="pod-h" data-i18n="desk.pod">${esc(tr(lang, 'desk.pod', 'Paper of the day'))}</p>
        <a class="pod-title serif" href="${esc(pod.href)}">${esc(pod.title)}</a>
        <p class="pod-meta">
          <span class="mono">${pod.year ?? 'n.d.'}</span>
          ${tagHtml(pod.domain, paperDomain(pod.domain, 'en'), lang, paperDomain(pod.domain, 'vi'))}
          ${pod.pages ? tx(lang, `${pod.pages} pp.`, `${pod.pages} trang`, 'span', 'count') : ''}
        </p>
        <a class="btn btn-primary btn-sm" href="${esc(pod.href)}">${
          pod.status === 'reading'
            ? tx(lang, `Continue${pod.page ? ` at p. ${pod.page}` : ''}`, `Đọc tiếp${pod.page ? ` tr. ${pod.page}` : ''}`)
            : tx(lang, 'Open PDF', 'Mở PDF')
        } ${icon('arrow-right')}</a>
      </section>`
    : '';

  const timelineHtml =
    papers.length === 0
      ? emptyState(
          'No papers match these filters.',
          '',
          `<a class="btn" href="/papers" ${i18nAttrs('Show all papers', 'Xem tất cả bài báo')}>${esc(L(lang, 'Show all papers', 'Xem tất cả bài báo'))}</a>`,
          lang,
          'Không có bài báo nào khớp bộ lọc.',
        )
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
                      const progEn = missing
                        ? availabilityLabel(p.sourceStatus, 'en')
                        : p.page
                          ? `p. ${p.page}${p.pages ? `/${p.pages}` : ''}`
                          : p.pages
                            ? `${p.pages} pp.`
                            : '';
                      const progVi = missing
                        ? availabilityLabel(p.sourceStatus, 'vi')
                        : p.page
                          ? `tr. ${p.page}${p.pages ? `/${p.pages}` : ''}`
                          : p.pages
                            ? `${p.pages} trang`
                            : '';
                      const mobEn = `${paperDomain(p.domain, 'en')}${progEn ? ` · ${progEn}` : ''}`;
                      const mobVi = `${paperDomain(p.domain, 'vi')}${progVi ? ` · ${progVi}` : ''}`;
                      const openEn = missing ? 'Details' : p.status === 'reading' ? 'Continue' : 'Open';
                      const openVi = missing ? 'Chi tiết' : p.status === 'reading' ? 'Đọc tiếp' : 'Mở';
                      return `<li class="paper-item" data-search="${esc(`${p.title} ${p.year ?? ''}`.toLowerCase())}">
                        <a class="row paper-row" href="${esc(missing ? `/s/${encodeURIComponent(p.id)}` : p.href)}">
                          <span class="paper-main">
                            <span class="paper-title serif">${esc(p.title)}</span>
                            ${tx(lang, mobEn, mobVi, 'span', 'paper-mobile-meta count')}
                          </span>
                          <span class="paper-domain">${tagHtml(p.domain, paperDomain(p.domain, 'en'), lang, paperDomain(p.domain, 'vi'))}</span>
                          ${progEn ? tx(lang, progEn, progVi, 'span', 'count paper-prog') : '<span class="count paper-prog"></span>'}
                          ${missing ? statusTick(p.sourceStatus === 'failed' ? 'failed' : 'missing', undefined, lang) : statusTick(p.status, undefined, lang)}
                          ${tx(lang, openEn, openVi, 'span', 'paper-open')}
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
            <p class="empty-title" ${i18nAttrs('No papers match this search.', 'Không tìm thấy bài báo nào.')}>${esc(L(lang, 'No papers match this search.', 'Không tìm thấy bài báo nào.'))}</p>
            <div class="empty-actions"><button type="button" class="btn" id="papers-clear" ${i18nAttrs('Clear search', 'Xoá từ khoá')}>${esc(L(lang, 'Clear search', 'Xoá từ khoá'))}</button></div>
          </div>
        </div>`;

  const bodyHtml = `<main class="page">
    <h1 class="sr-only" data-i18n="nav.papers">${esc(tr(lang, 'nav.papers', 'Papers'))}</h1>
    ${podHtml}
    <nav class="papers-tools" ${i18nAria(lang, 'Filters', 'Bộ lọc', false)}>
      <label class="papers-q">
        ${icon('search')}
        <span class="sr-only" ${i18nAttrs('Filter papers', 'Lọc bài báo')}>${esc(L(lang, 'Filter papers', 'Lọc bài báo'))}</span>
        <input class="field" type="search" id="papers-filter" ${i18nPlaceholder(lang, 'Filter by title or year…', 'Lọc theo tên hoặc năm…')} autocomplete="off" spellcheck="false" />
      </label>
      <div class="tabs" role="group" ${i18nAria(lang, 'Domain', 'Chủ đề', false)}>
        <a href="${esc(link({ domain: '' }))}"${domain === '' ? ' aria-current="true"' : ''} ${i18nAttrs('All', 'Tất cả')}>${esc(L(lang, 'All', 'Tất cả'))}</a>
        <a href="${esc(link({ domain: 'systems' }))}"${domain === 'systems' ? ' aria-current="true"' : ''} ${i18nAttrs('Systems', 'Hệ thống')}>${esc(L(lang, 'Systems', 'Hệ thống'))}</a>
        <a href="${esc(link({ domain: 'ml' }))}"${domain === 'ml' ? ' aria-current="true"' : ''}>ML</a>
      </div>
      <div class="tabs" role="group" ${i18nAria(lang, 'Status', 'Trạng thái', false)}>
        <a href="${esc(link({ unread: unread ? '' : '1' }))}"${unread ? ' aria-current="true"' : ''} ${i18nAttrs('Unread only', 'Chưa đọc')}>${esc(L(lang, 'Unread only', 'Chưa đọc'))}</a>
      </div>
      <span class="papers-gap"></span>
      <div class="tabs" role="group" ${i18nAria(lang, 'Order', 'Sắp xếp', false)}>
        <a href="${esc(link({ order: '' }))}"${order === 'new' ? ' aria-current="true"' : ''} ${i18nAttrs('Newest first', 'Mới nhất')}>${esc(L(lang, 'Newest first', 'Mới nhất'))}</a>
        <a href="${esc(link({ order: 'old' }))}"${order === 'old' ? ' aria-current="true"' : ''} ${i18nAttrs('Oldest first', 'Cũ nhất')}>${esc(L(lang, 'Oldest first', 'Cũ nhất'))}</a>
      </div>
    </nav>
    ${timelineHtml}
  </main>`;

  return htmlResponse(renderAppShell({ isGuest: isGuestEnv(env), title: L(lang, 'Papers', 'Bài báo'), nav: 'papers', lang, ...due, bodyHtml }));
}

// ---------- Notes (/notes — Pure Plain Text, zero Flashcards) ----------

async function renderNotesPage(url: URL, env: Env, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [rawNotes, highlights, bookmarks, due] = await Promise.all([
    getNotesRows(env, catalog, 500, ctx),
    getHighlightsRows(env, catalog, { limit: 500 }, ctx),
    getBookmarksRows(env, catalog, 500, ctx),
    loadDueCounts(env, catalog),
  ]);
  const notes = rawNotes.filter((n) => n.body.trim());
  const nowMs = Date.now();

  const tabParam = url.searchParams.get('tab');
  const initialTab = tabParam === 'highlights' || tabParam === 'bookmarks' ? tabParam : 'notes';

  const openLibraryBtn = `<a class="btn btn-sm" href="/library" ${i18nAttrs('Open the library', 'Mở thư viện')}>${esc(L(lang, 'Open the library', 'Mở thư viện'))}</a>`;

  const bodyHtml = `<main class="page">
    <h1 class="sr-only" data-i18n="nav.notes">${esc(tr(lang, 'nav.notes', 'Notes'))}</h1>

    <div class="nb-tools">
      <div class="tabs nb-tabs" role="tablist" ${i18nAria(lang, 'View', 'Danh mục', false)}>
        <button type="button" role="tab" data-nb-tab="notes" aria-selected="${initialTab === 'notes' ? 'true' : 'false'}">
          ${tx(lang, 'Notes', 'Ghi chú')}<span class="mono nb-tab-n" data-count="notes">${notes.length}</span>
        </button>
        <button type="button" role="tab" data-nb-tab="highlights" aria-selected="${initialTab === 'highlights' ? 'true' : 'false'}">
          ${tx(lang, 'Highlights', 'Tô sáng')}<span class="mono nb-tab-n" data-count="highlights">${highlights.length}</span>
        </button>
        <button type="button" role="tab" data-nb-tab="bookmarks" aria-selected="${initialTab === 'bookmarks' ? 'true' : 'false'}">
          ${tx(lang, 'Bookmarks', 'Đánh dấu')}<span class="mono nb-tab-n" data-count="bookmarks">${bookmarks.length}</span>
        </button>
      </div>
      <label class="nb-q">
        ${icon('search')}
        <span class="sr-only" ${i18nAttrs('Filter study items', 'Lọc ghi chú và đánh dấu')}>${esc(L(lang, 'Filter study items', 'Lọc ghi chú và đánh dấu'))}</span>
        <input class="field" type="search" id="nb-filter" ${i18nPlaceholder(lang, 'Filter notes, highlights, bookmarks…', 'Lọc ghi chú, đoạn tô sáng, đánh dấu…')} autocomplete="off" spellcheck="false" />
      </label>
    </div>

    <section id="nb-panel-notes" role="tabpanel"${initialTab !== 'notes' ? ' hidden' : ''}>
      <div data-empty="notes"${notes.length > 0 ? ' hidden' : ''}>
        ${emptyState(
          'No notes yet.',
          `<p>${tx(lang, 'Open any document and tap Notes (or press ', 'Mở bất kỳ tài liệu nào và nhấn Ghi chú (hoặc phím ')}${kbd('n')}${tx(lang, ' on desktop) to write plain text notes beside it. Saved automatically.', ' trên máy tính) để ghi chép văn bản thuần bên cạnh. Tự động lưu khi gõ.')}</p>`,
          openLibraryBtn,
          lang,
          'Chưa có ghi chú nào.',
        )}
      </div>
      ${
        notes.length > 0
          ? `<ol class="rows" id="nb-notes-list" role="list">${notes
              .map(
                (n) => `<li class="note-item" data-id="${n.id}" data-kind="note" data-search="${esc(`${n.sourceTitle} ${n.docTitle} ${n.body}`.toLowerCase())}">
                  <div class="note-row">
                    <a class="note-head" href="${esc(n.href)}">
                      ${tx(lang, `${n.sourceTitle}${n.page ? ` · p. ${n.page}` : ''}`, `${n.sourceTitle}${n.page ? ` · tr. ${n.page}` : ''}`, 'span', 'kicker')}
                      <span class="row-title">${esc(n.docTitle)}</span>
                      ${tx(lang, relTime(n.updatedAt, nowMs, 'en'), relTime(n.updatedAt, nowMs, 'vi'), 'span', 'count')}
                    </a>
                    <button type="button" class="icon-btn nb-del" data-del-kind="note" data-del-id="${n.id}" ${i18nAria(lang, 'Delete note', 'Xoá ghi chú')}>${icon('trash')}</button>
                  </div>
                  <div class="note-plain">${esc(n.body.length > 600 ? `${n.body.slice(0, 600)}…` : n.body)}</div>
                </li>`,
              )
              .join('')}</ol>`
          : ''
      }
    </section>

    <section id="nb-panel-highlights" role="tabpanel"${initialTab !== 'highlights' ? ' hidden' : ''}>
      <div data-empty="highlights"${highlights.length > 0 ? ' hidden' : ''}>
        ${emptyState(
          'No highlights yet.',
          `<p>${tx(lang, 'Select any passage while reading a chapter to highlight it, translate it, or save a note.', 'Bôi đen bất kỳ đoạn nào khi đọc để tô sáng, dịch nhanh hoặc thêm ghi chú.')}</p>`,
          openLibraryBtn,
          lang,
          'Chưa có đoạn tô sáng nào.',
        )}
      </div>
      ${
        highlights.length > 0
          ? `<ol class="rows" id="nb-hls-list" role="list">${highlights
              .map(
                (h) => `<li class="note-item" data-id="${esc(h.id)}" data-kind="highlight" data-search="${esc(`${h.sourceTitle} ${h.docTitle} ${h.quote} ${h.note}`.toLowerCase())}">
                  <div class="note-row">
                    <a class="note-head" href="${esc(h.href)}">
                      ${tx(lang, `${h.sourceTitle}${h.page ? ` · p. ${h.page}` : ''}`, `${h.sourceTitle}${h.page ? ` · tr. ${h.page}` : ''}`, 'span', 'kicker')}
                      <span class="row-title">${esc(h.docTitle)}</span>
                      ${tx(lang, relTime(h.updatedAt, nowMs, 'en'), relTime(h.updatedAt, nowMs, 'vi'), 'span', 'count')}
                    </a>
                    <button type="button" class="icon-btn nb-del" data-del-kind="highlight" data-del-id="${esc(h.id)}" ${i18nAria(lang, 'Delete highlight', 'Xoá tô sáng')}>${icon('trash')}</button>
                  </div>
                  <blockquote class="hl-quote hl-c-${esc(h.color)}">${esc(h.quote)}</blockquote>
                  ${h.note.trim() ? `<div class="note-plain" style="margin-top:8px">${esc(h.note)}</div>` : ''}
                </li>`,
              )
              .join('')}</ol>`
          : ''
      }
    </section>

    <section id="nb-panel-bookmarks" role="tabpanel"${initialTab !== 'bookmarks' ? ' hidden' : ''}>
      <div data-empty="bookmarks"${bookmarks.length > 0 ? ' hidden' : ''}>
        ${emptyState(
          'No bookmarks yet.',
          `<p>${tx(lang, 'Use the bookmark button in any document or PDF to save your place.', 'Nhấn biểu tượng đánh dấu trong tài liệu hoặc PDF để lưu nhanh vị trí đọc.')}</p>`,
          openLibraryBtn,
          lang,
          'Chưa có đánh dấu nào.',
        )}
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
                        ${tx(lang, `${b.sourceTitle}${b.page ? ` · p. ${b.page}` : ''}`, `${b.sourceTitle}${b.page ? ` · tr. ${b.page}` : ''}`, 'span', 'kicker')}
                        <span class="row-title">${esc(b.label || b.docTitle)}</span>
                        ${b.label && b.label !== b.docTitle ? `<span class="row-sub">${esc(b.docTitle)}</span>` : ''}
                      </span>
                      ${tx(lang, relTime(b.createdAt, nowMs, 'en'), relTime(b.createdAt, nowMs, 'vi'), 'span', 'count')}
                    </a>
                    <button type="button" class="icon-btn nb-del" data-del-kind="bookmark" data-del-id="${b.id}" ${i18nAria(lang, 'Remove bookmark', 'Bỏ đánh dấu')}>${icon('trash')}</button>
                  </div>
                </li>`,
              )
              .join('')}</ol>`
          : ''
      }
    </section>

    <div id="nb-filter-empty" hidden>
      <div class="empty"><p class="empty-title" ${i18nAttrs('No matches for this filter.', 'Không có mục nào khớp bộ lọc.')}>${esc(L(lang, 'No matches for this filter.', 'Không có mục nào khớp bộ lọc.'))}</p></div>
    </div>
  </main>`;

  return htmlResponse(renderAppShell({ isGuest: isGuestEnv(env), title: L(lang, 'Notes & highlights', 'Ghi chú & tô sáng'), nav: 'notes', lang, ...due, bodyHtml }));
}

// ---------- The Daily Bugle (/bugle — Broadsheet Newspaper & 10-Day Archive) ----------

async function renderBuglePage(
  url: URL,
  env: Env,
  lang: Lang,
  ctx?: ExecutionContext,
  bugleDbEnv: Env = env,
): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [bugleData, due] = await Promise.all([
    getBuglePageData(bugleDbEnv, url.searchParams.get('date')),
    loadDueCounts(env, catalog),
  ]);

  const bodyHtml = renderBugleBroadsheetHtml({
    edition: bugleData.edition,
    availableDates: bugleData.availableDates,
    activeDate: bugleData.activeDate,
    lang,
    isGuest: isGuestEnv(env),
  });

  return htmlResponse(renderAppShell({ isGuest: isGuestEnv(env), title: L(lang, 'The Daily Bugle', 'Nhật báo kỹ thuật'), nav: 'bugle', lang, ...due, bodyHtml }));
}

// ---------- Sync (/sync) ----------

async function renderSyncPage(url: URL, env: Env, auth: AuthContext, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const [initialStatus, due] = await Promise.all([getCloudSyncStatus(url, env, auth), loadDueCounts(env, catalog)]);

  const bodyHtml = `<main class="page sync-page">
    <h1 class="sr-only" data-i18n="nav.sync">${esc(tr(lang, 'nav.sync', 'Sync'))}</h1>
    ${island('SyncHub', { initialStatus })}
  </main>`;

  return htmlResponse(renderAppShell({ isGuest: isGuestEnv(env), title: L(lang, 'Sync', 'Đồng bộ'), nav: 'sync', lang, ...due, bodyHtml }));
}

// ---------- Search (/search) ----------

async function renderSearchPage(url: URL, env: Env, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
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
      `<p>${tx(lang, 'Words are matched together; use "quotes" for a phrase and a trailing * for a prefix. ', 'Tìm kết hợp các từ khoá; dùng "ngoặc kép" cho cụm chính xác và dấu * để tìm tiền tố. ')}${kbd('Ctrl K')}${tx(lang, ' opens the same search anywhere.', ' mở tìm kiếm nhanh ở mọi trang.')}</p>`,
      '',
      lang,
      'Nhập từ khoá cần tìm.',
    );
  } else if (res && res.hits.length === 0) {
    resultsHtml = emptyState(
      `No results for “${q}”.`,
      `<p>${
        kind !== 'all' || source
          ? tx(lang, 'Try All kinds or all sources.', 'Thử chọn Tất cả loại hoặc Mọi nguồn.')
          : tx(lang, 'Try fewer or different words.', 'Thử rút gọn hoặc đổi từ khoá khác.')
      }</p>`,
      kind !== 'all' || source
        ? `<a class="btn" href="/search?q=${encodeURIComponent(q)}" ${i18nAttrs('Search everything', 'Tìm trên tất cả')}>${esc(L(lang, 'Search everything', 'Tìm trên tất cả'))}</a>`
        : '',
      lang,
      `Không có kết quả cho “${q}”.`,
    );
  } else if (res) {
    const rowsHtml = groups
      .map(([h, ...rest]) => {
        if (!h) return '';
        const moreHtml =
          rest.length > 0
            ? `<details class="hit-more">
                <summary ${i18nAttrs(`+${rest.length} more in this doc`, `+${rest.length} đoạn nữa trong bài`)}>${esc(L(lang, `+${rest.length} more in this doc`, `+${rest.length} đoạn nữa trong bài`))}</summary>
                <ul role="list">
                  ${rest
                    .map(
                      (r) => `<li>
                        <a href="${esc(r.href)}">
                          ${
                            r.page
                              ? tx(lang, `p. ${r.page}`, `tr. ${r.page}`, 'span', 'hit-more-at mono')
                              : `<span class="hit-more-at mono">${esc(r.heading ?? r.title)}</span>`
                          }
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
              <span class="hit-path mono">${h.sourceTitle !== h.title ? `${esc(h.sourceTitle)} / ` : ''}${esc(h.path)}${h.page ? ` · ${tx(lang, `p. ${h.page}`, `tr. ${h.page}`)}` : ''}</span>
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
        ? `<nav class="pager-nav" ${i18nAria(lang, 'Pages', 'Phân trang', false)}>
            ${pageNo > 1 ? `<a class="btn" href="${esc(link({ page: pageNo - 1 }))}" rel="prev">${icon('arrow-left')} ${tx(lang, 'Previous', 'Trước')}</a>` : '<span></span>'}
            ${tx(lang, `page ${pageNo} / ${pages}`, `trang ${pageNo} / ${pages}`, 'span', 'count')}
            ${pageNo < pages ? `<a class="btn" href="${esc(link({ page: pageNo + 1 }))}" rel="next">${tx(lang, 'Next', 'Tiếp')} ${icon('arrow-right')}</a>` : '<span></span>'}
          </nav>`
        : '';

    const countEn = `${first}–${first + res.hits.length - 1} of ${res.total.toLocaleString('en')} results · ${plural(groups.length, 'doc', 'en')} on this page`;
    const countVi = `${first}–${first + res.hits.length - 1} trong ${res.total.toLocaleString('en')} kết quả · ${groups.length} tài liệu trang này`;
    resultsHtml = `<p class="meta search-count">${tx(lang, countEn, countVi)}</p>
      <ol class="rows" role="list">${rowsHtml}</ol>
      ${pagerHtml}`;
  }

  const bodyHtml = `<main class="page search-page">
    <header class="page-head">
      <form class="search-form" action="/search" method="get" role="search">
        <label class="search-q">
          ${icon('search', 18)}
          <span class="sr-only" data-i18n="nav.search">${esc(tr(lang, 'nav.search', 'Search'))}</span>
          <input class="field" type="search" name="q" value="${esc(q)}" ${i18nPlaceholder(lang, 'Search docs, PDFs, papers, problems, notes', 'Tìm trong tài liệu, PDF, bài báo, bài thiết kế, ghi chú…')} spellcheck="false"${!q ? ' autofocus' : ''} />
        </label>
        ${kind !== 'all' ? `<input type="hidden" name="kind" value="${esc(kind)}" />` : ''}
        <select class="select" name="source" ${i18nAria(lang, 'Source', 'Nguồn', false)}>
          <option value="" ${i18nAttrs('All sources', 'Mọi nguồn')}>${esc(L(lang, 'All sources', 'Mọi nguồn'))}</option>
          ${sources.map((s) => `<option value="${esc(s.id)}"${s.id === source ? ' selected' : ''}>${esc(s.title)}</option>`).join('')}
        </select>
        <button class="btn btn-primary" type="submit" ${i18nAttrs('Search', 'Tìm')}>${esc(L(lang, 'Search', 'Tìm'))}</button>
      </form>
      ${
        q
          ? `<nav class="tabs search-kinds" ${i18nAria(lang, 'Kind', 'Loại tài liệu', false)}>${CLOUD_SEARCH_KINDS.filter((k) => k !== 'cards')
              .map((k) => {
                const lbl = SEARCH_LABEL[k] ?? { en: k, vi: k };
                return `<a href="${esc(link({ kind: k, page: 1 }))}"${k === kind ? ' aria-current="true"' : ''} ${i18nAttrs(lbl.en, lbl.vi)}>${esc(L(lang, lbl.en, lbl.vi))}</a>`;
              })
              .join('')}</nav>`
          : ''
      }
    </header>
    ${resultsHtml}
  </main>`;

  return htmlResponse(renderAppShell({ isGuest: isGuestEnv(env), title: q ? `${q} · ${L(lang, 'Search', 'Tìm kiếm')}` : L(lang, 'Search', 'Tìm kiếm'), lang, ...due, bodyHtml }));
}

// ---------- Source Overview (/s/:source) ----------

async function renderSourcePage(env: Env, sourceId: string, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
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
  const estMin = Math.max(1, Math.round(totalWords / 230));
  const openAll = docs.length <= 24;
  const counts = tocCounts(fullToc, progress);
  const hasLazy = docs.length > TOC_FULL_LIMIT;

  let noticeHtml = '';
  if (src.status === 'manual') {
    noticeHtml = `<div class="notice notice-warn"><div>${tx(lang, 'Not downloaded.', 'Chưa tải về.', 'strong')} ${tx(lang, 'Place the file under ', 'Đặt tệp vào thư mục ')}<code>sources/${esc(src.target ?? `files/${src.id}/`)}</code>${tx(lang, ' and reload.', ' rồi tải lại.')}</div></div>`;
  } else if (src.status === 'pending') {
    noticeHtml = `<div class="notice"><div>${tx(lang, 'Downloading.', 'Đang tải về.', 'strong')} ${tx(lang, 'The fetch script has not finished this source yet.', 'Quá trình đồng bộ nguồn này chưa hoàn tất.')}</div></div>`;
  } else if (src.status === 'failed' || src.status === 'partial') {
    noticeHtml = `<div class="notice ${src.status === 'failed' ? 'notice-danger' : 'notice-warn'}"><div>${tx(lang, `${availabilityLabel(src.status, 'en')}.`, `${availabilityLabel(src.status, 'vi')}.`, 'strong')}${src.error ? `<pre>${esc(src.error)}</pre>` : ''}</div></div>`;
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
      lang,
      batchTranslate: !isGuestEnv(env),
    })}</div><ul class="tree tree-lg" id="src-search" role="list" hidden></ul>`;
  } else if (pdf) {
    const pdfCountEn = pdfPage ? `p. ${pdfPage}${pdf.pages ? `/${pdf.pages}` : ''}` : pdf.pages ? `${pdf.pages} pages` : 'PDF';
    const pdfCountVi = pdfPage ? `tr. ${pdfPage}${pdf.pages ? `/${pdf.pages}` : ''}` : pdf.pages ? `${pdf.pages} trang` : 'PDF';
    tocBodyHtml = `<ul class="rows" role="list">
      <li>
        <a class="row pdf-row" href="${esc(docHref(src.id, pdf.path))}">
          ${icon('file-pdf')}
          <span class="row-title">${esc(pdf.title)}</span>
          ${tx(lang, pdfCountEn, pdfCountVi, 'span', 'count')}
        </a>
      </li>
    </ul>`;
  } else {
    tocBodyHtml = emptyState(
      'No readable documents.',
      `<p>${
        src.status === 'ok' || src.status === 'partial'
          ? tx(lang, 'This source holds no files in a readable format.', 'Nguồn này không có tệp ở định dạng đọc trực tiếp.')
          : tx(lang, 'Documents appear here once the source is downloaded.', 'Tài liệu sẽ hiển thị sau khi tải nguồn hoàn tất.')
      }</p>`,
      '',
      lang,
      'Chưa có tài liệu đọc được.',
    );
  }

  const bodyHtml = `<main class="page src-page" data-source="${esc(src.id)}" data-status="${esc(src.status)}">
    ${breadcrumbs([{ label: 'Library', labelVi: 'Thư viện', href: '/library' }, { label: title }], lang)}

    <header class="src-head">
      <p class="kicker src-kicker">
        ${tagHtml(src.domain, undefined, lang)}
        <span aria-hidden="true">·</span>
        <span>${esc(src.format)}</span>
        ${
          pdf
            ? `<span aria-hidden="true">·</span>${pdf.pages ? tx(lang, `${pdf.pages} pages`, `${pdf.pages} trang`) : '<span>PDF</span>'}`
            : docs.length > 0
              ? `<span aria-hidden="true">·</span>${tx(lang, `${docs.length} ${docs.length === 1 ? 'doc' : 'chapters'}`, docs.length === 1 ? '1 tài liệu' : `${docs.length} chương`)}`
              : ''
        }
        ${totalWords > 0 ? `<span aria-hidden="true">·</span>${tx(lang, `~${fmtMinutes(estMin, 'en')} read`, `~${fmtMinutes(estMin, 'vi')} đọc`)}` : ''}
      </p>
      <h1 class="page-title">${esc(title)}</h1>

      ${
        docs.length > 0 && !pdf
          ? `<div class="src-prog">${countHtml(t.done, t.total, false)}${progressBar(t.done, t.total, L(lang, 'Docs done', 'Chương đã đọc'))}</div>`
          : ''
      }

      ${
        docs.length > 0
          ? `<div class="src-actions">
              ${
                last
                  ? `<a class="btn btn-primary" href="${esc(docHref(src.id, last.path))}">${
                      pdf
                        ? tx(lang, `Continue${pdfPage ? ` at p. ${pdfPage}` : ''}`, `Đọc tiếp${pdfPage ? ` tr. ${pdfPage}` : ''}`)
                        : tx(lang, 'Continue', 'Đọc tiếp')
                    }${!pdf ? `<span class="src-actions-doc">${esc(last.title)}</span>` : ''} ${icon('arrow-right')}</a>`
                  : ''
              }
              <a class="btn ${last ? '' : 'btn-primary'}" href="${esc(docHref(src.id, docs[0]!.path))}">${
                pdf ? tx(lang, 'Open PDF', 'Mở PDF') : tx(lang, 'Start', 'Bắt đầu đọc')
              }${!last ? ` ${icon('arrow-right')}` : ''}</a>
              ${pdf ? `<a class="btn btn-ghost" href="${esc(rawHref(src.id, pdf.path))}" ${i18nAttrs('Raw file', 'File gốc')}>${esc(L(lang, 'Raw file', 'File gốc'))}</a>` : ''}
              ${
                pdf || docs.length <= 120
                  ? `<button type="button" class="btn btn-ghost" id="src-offline-btn" data-source-id="${esc(src.id)}" data-source-title="${esc(title)}">${icon('cloud-down')} <span data-src-offline-label ${i18nAttrs('Save offline', 'Lưu offline')}>${esc(L(lang, 'Save offline', 'Lưu offline'))}</span></button>`
                  : ''
              }
              ${
                !pdf && docs.length > 0 && !isGuestEnv(env)
                  ? `<button type="button" class="btn btn-ghost" id="src-translate-all-btn" data-source-id="${esc(src.id)}">${icon('translate')} <span data-src-tr-label ${i18nAttrs('Translate all to VI', 'Dịch toàn bộ sang TV')}>${esc(L(lang, 'Translate all to VI', 'Dịch toàn bộ sang TV'))}</span></button>`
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
          ${tx(lang, 'Contents', 'Mục lục')}
          ${docs.length > 0 && !pdf ? countHtml(t.done, t.total) : ''}
        </h2>
        ${
          docs.length > 10 && !pdf
            ? `<div class="src-toc-tools">
                <label class="src-filter-box">
                  ${icon('search')}
                  <span class="sr-only" ${i18nAttrs('Filter chapters', 'Lọc chương')}>${esc(L(lang, 'Filter chapters', 'Lọc chương'))}</span>
                  <input class="field" type="search" id="src-filter" ${i18nPlaceholder(lang, 'Filter chapters…', 'Lọc chương…')} autocomplete="off" spellcheck="false" />
                </label>
                ${
                  !hasLazy
                    ? `<button type="button" class="btn btn-sm" id="src-expand" ${i18nAttrs(openAll ? 'Collapse all' : 'Expand all', openAll ? 'Thu gọn hết' : 'Mở rộng hết')}>${esc(openAll ? L(lang, 'Collapse all', 'Thu gọn hết') : L(lang, 'Expand all', 'Mở rộng hết'))}</button>`
                    : ''
                }
              </div>`
            : ''
        }
      </div>
      ${tocBodyHtml}
    </section>
  </main>`;

  return htmlResponse(renderAppShell({ isGuest: isGuestEnv(env), title: src.title, nav: 'library', lang, ...due, bodyHtml }));
}

// ---------- Reader (/read/:source/*) ----------

async function renderReaderPage(url: URL, env: Env, sourceId: string, rawSourceSeg: string, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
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
  const readMins = Math.max(1, Math.round(doc.words / 230));
  const metaHtml: string[] = [];
  if (doc.words > 0) {
    metaHtml.push(tx(lang, `~${readMins} min read`, `~${readMins} phút đọc`));
    metaHtml.push(tx(lang, `${doc.words.toLocaleString('en')} words`, `${doc.words.toLocaleString('en')} từ`));
  }
  if (docs.length > 1 && ref) {
    metaHtml.push(`<span>${ref.order + 1} / ${docs.length}</span>`);
  }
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

  const barStartHtml = `<button type="button" class="icon-btn nav-toggle" data-nav-toggle ${i18nAria(lang, 'Contents (t)', 'Mục lục (t)')}>${icon('sidebar', 18)}</button>`;

  const barHtml = `<div class="reader-bar">
    ${breadcrumbs(
      [
        { label: 'Library', labelVi: 'Thư viện', href: '/library' },
        ...(single ? [] : [{ label: srcTitle, href: `/s/${encodeURIComponent(src.id)}` }]),
        ...(section ? [{ label: section.title, href: docHref(src.id, section.path) }] : []),
        { label: doc.title },
      ],
      lang,
    )}
    <a class="icon-btn bar-back" href="/s/${encodeURIComponent(src.id)}" ${i18nAria(lang, `Back to ${srcTitle}`, `Quay lại ${srcTitle}`)}>${icon('caret-left', 18)}</a>
    <span class="bar-title" aria-hidden="true">${esc(doc.title)}</span>
  </div>`;

  const barBottomHtml = !isPdf ? '<div class="read-progress" id="appReadBar" aria-hidden="true"></div>' : '';

  const prefsHtml = !isPdf
    ? `<div class="prefs-wrap">
        <button type="button" class="icon-btn" data-prefs-toggle aria-expanded="false" aria-controls="appReaderPrefs" ${i18nAria(lang, 'Reading settings', 'Tuỳ chỉnh đọc')}>${icon('text-aa', 18)}</button>
        <div class="popover overlay prefs-pop" id="appReaderPrefs" role="group" ${i18nAria(lang, 'Reading settings', 'Tuỳ chỉnh đọc', false)} hidden>
          <div class="prefs-row">
            <span class="label" data-i18n="pref.font">${esc(tr(lang, 'pref.font', 'Font'))}</span>
            <div class="tabs">
              <button type="button" data-pref="readerFont" data-val="sans" aria-pressed="true">Sans</button>
              <button type="button" data-pref="readerFont" data-val="serif" aria-pressed="false">Serif</button>
            </div>
          </div>
          <div class="prefs-row">
            <span class="label" data-i18n="pref.size">${esc(tr(lang, 'pref.size', 'Size'))}</span>
            <div class="tabs">
              <button type="button" data-pref="readerSize" data-val="sm" aria-pressed="false" data-i18n="pref.compact">${esc(tr(lang, 'pref.compact', 'Compact'))}</button>
              <button type="button" data-pref="readerSize" data-val="md" aria-pressed="true" data-i18n="pref.default">${esc(tr(lang, 'pref.default', 'Default'))}</button>
              <button type="button" data-pref="readerSize" data-val="lg" aria-pressed="false" data-i18n="pref.relaxed">${esc(tr(lang, 'pref.relaxed', 'Relaxed'))}</button>
            </div>
          </div>
          <div class="prefs-row">
            <span class="label" data-i18n="pref.width">${esc(tr(lang, 'pref.width', 'Width'))}</span>
            <div class="tabs">
              <button type="button" data-pref="readerWidth" data-val="narrow" aria-pressed="false" data-i18n="pref.narrow">${esc(tr(lang, 'pref.narrow', 'Narrow'))}</button>
              <button type="button" data-pref="readerWidth" data-val="normal" aria-pressed="true" data-i18n="pref.normal">${esc(tr(lang, 'pref.normal', 'Normal'))}</button>
              <button type="button" data-pref="readerWidth" data-val="wide" aria-pressed="false" data-i18n="pref.wide">${esc(tr(lang, 'pref.wide', 'Wide'))}</button>
              <button type="button" data-pref="readerWidth" data-val="full" aria-pressed="false" data-i18n="pref.full">${esc(tr(lang, 'pref.full', 'Full'))}</button>
            </div>
          </div>
          <div class="prefs-row">
            <span class="label" data-i18n="pref.surface">${esc(tr(lang, 'pref.surface', 'Surface'))}</span>
            <div class="tabs">
              <button type="button" data-pref="readingTheme" data-val="match" aria-pressed="true" data-i18n="pref.match">${esc(tr(lang, 'pref.match', 'Match theme'))}</button>
              <button type="button" data-pref="readingTheme" data-val="sepia" aria-pressed="false" data-i18n="pref.sepia">${esc(tr(lang, 'pref.sepia', 'Warm paper'))}</button>
            </div>
          </div>
        </div>
      </div>`
    : '';

  const actionsHtml = `<div class="reader-actions">
    <button type="button" class="icon-btn hide-sm" data-act="done" data-state="${done ? 'done' : 'open'}" aria-pressed="${done ? 'true' : 'false'}" ${i18nAria(lang, done ? 'Done (m to undo)' : 'Mark done (m)', done ? 'Đã xong (m để hoàn tác)' : 'Đánh dấu xong (m)')}>${icon('check-circle', 18)}</button>
    <button type="button" class="icon-btn hide-sm" data-act="bookmark" data-bookmark-id="${esc(String(bookmarkId))}" aria-pressed="${bookmarked ? 'true' : 'false'}" ${i18nAria(lang, bookmarked ? 'Remove bookmark (b)' : 'Bookmark (b)', bookmarked ? 'Bỏ đánh dấu (b)' : 'Đánh dấu (b)')}>${icon('bookmark', 18)}</button>
    <button type="button" class="icon-btn hide-sm" data-act="queue" data-queued="${isQueued ? 'true' : 'false'}" aria-pressed="${isQueued ? 'true' : 'false'}" ${i18nAria(lang, isQueued ? 'Remove from Up Next queue (q)' : 'Pin to Up Next queue (q)', isQueued ? 'Gỡ khỏi hàng đợi (q)' : 'Ghim vào hàng đợi (q)')}>${icon('pin', 18)}</button>
    <button type="button" class="icon-btn hide-sm" data-act="offline" data-offline="none" aria-pressed="false" ${i18nAria(lang, 'Save chapter offline', 'Lưu đọc offline')}>${icon('cloud-down', 18)}</button>
    ${
      !isPdf && render === 'ok' && !isCode && !isGuestEnv(env)
        ? `<button type="button" class="icon-btn doc-tr-btn" data-act="translate-doc" aria-pressed="false" ${i18nAria(lang, 'Translate page to Vietnamese', 'Dịch trang sang tiếng Việt')}>${icon('translate', 18)}</button>`
        : ''
    }
    <button type="button" class="icon-btn" data-act="notes"${hasNote ? ' data-has-note="true"' : ''} ${i18nAria(lang, 'Notes (n)', 'Ghi chú (n)')}>${icon('note-pencil', 18)}</button>
    ${prefsHtml}
    <button type="button" class="icon-btn hide-sm" data-act="focus" aria-pressed="false" ${i18nAria(lang, 'Focus mode (f)', 'Tập trung (f)')}>${icon('corners-out', 18)}</button>
    <span class="vsep hide-sm" aria-hidden="true"></span>
    ${
      prevHref && prevDoc
        ? `<a class="icon-btn hide-sm" href="${esc(prevHref)}" rel="prev" ${i18nAria(lang, `Previous: ${prevDoc.title} ([)`, `Trước: ${prevDoc.title} ([)`)}>${icon('arrow-left', 18)}</a>`
        : `<span class="icon-btn hide-sm is-disabled" aria-hidden="true">${icon('arrow-left', 18)}</span>`
    }
    ${
      nextHref && nextDoc
        ? `<a class="icon-btn hide-sm" href="${esc(nextHref)}" rel="next" ${i18nAria(lang, `Next: ${nextDoc.title} (])`, `Tiếp: ${nextDoc.title} (])`)}>${icon('arrow-right', 18)}</a>`
        : `<span class="icon-btn hide-sm is-disabled" aria-hidden="true">${icon('arrow-right', 18)}</span>`
    }
    ${
      onPage.length > 0
        ? `<button type="button" class="icon-btn aside-toggle" data-aside-toggle ${i18nAria(lang, 'On this page', 'Trong trang này')}>${icon('list-bullets', 18)}</button>`
        : ''
    }
    <span class="vsep hide-sm" aria-hidden="true"></span>
  </div>`;

  let mainStageHtml = '';
  if (isPdf) {
    mainStageHtml = `<main class="pdf-stage">
      ${island('PdfViewer', { src: raw, docKey: key, title: doc.title, initialPage })}
      <div class="pdf-more">
        <button type="button" class="icon-btn pdf-more-btn" data-pdf-more aria-expanded="false" aria-controls="appPdfMorePop" ${i18nAria(lang, 'More PDF controls', 'Thêm tuỳ chọn PDF')}>${icon('dots-three', 18)}</button>
        <div class="pdf-more-pop overlay" id="appPdfMorePop" role="group" ${i18nAria(lang, 'PDF view', 'Chế độ xem PDF', false)} hidden>
          <div class="pdf-more-zoom">
            ${tx(lang, 'Zoom', 'Thu phóng', 'span', 'label')}
            <button type="button" class="icon-btn bordered" data-proxy=".pdfv-zoom-out" ${i18nAria(lang, 'Zoom out', 'Thu nhỏ', false)}>−</button>
            <span class="mono pdf-more-level" data-zoom-level>—</span>
            <button type="button" class="icon-btn bordered" data-proxy=".pdfv-zoom-in" ${i18nAria(lang, 'Zoom in', 'Phóng to', false)}>+</button>
          </div>
          <button type="button" class="btn btn-sm" data-proxy=".pdfv-fit" ${i18nAttrs('Fit width', 'Vừa khung')}>${esc(L(lang, 'Fit width', 'Vừa khung'))}</button>
          <button type="button" class="btn btn-sm" data-proxy=".pdfv-dark-toggle" data-mirror-pressed aria-pressed="false" ${i18nAttrs('Dark pages', 'Nền tối PDF')}>${esc(L(lang, 'Dark pages', 'Nền tối PDF'))}</button>
          <button type="button" class="btn btn-sm" data-act="done" ${i18nAttrs(done ? 'Marked done' : 'Mark done', done ? 'Đã xong' : 'Đánh dấu xong')}>${esc(done ? L(lang, 'Marked done', 'Đã xong') : L(lang, 'Mark done', 'Đánh dấu xong'))}</button>
          <button type="button" class="btn btn-sm" data-act="offline" ${i18nAttrs('Save PDF offline', 'Lưu PDF offline')}>${esc(L(lang, 'Save PDF offline', 'Lưu PDF offline'))}</button>
        </div>
      </div>
    </main>`;
  } else {
    let docContentHtml = '';
    const fmt = FORMAT_NAME[doc.meta.format] ?? { en: doc.meta.format, vi: doc.meta.format };
    if (render === 'ok' && !isCode) {
      docContentHtml = `<div class="prose" id="appDocBody">${html}</div>`;
    } else if (render === 'ok' && isCode) {
      docContentHtml = `<div class="doc-code" id="appDocBody">${html}</div>`;
    } else if (render === 'unsupported') {
      docContentHtml = `<div class="state">
        ${icon('file-text', 18)}
        <div>
          ${tx(lang, `This ${fmt.en} is not rendered in the reader yet.`, `Định dạng ${fmt.vi} chưa hỗ trợ hiển thị trực tiếp.`, 'p', 'state-title')}
          ${tx(lang, 'Open the stored file directly.', 'Mở tệp gốc trực tiếp.', 'p')}
          <div class="state-actions"><a class="btn" href="${esc(raw)}" ${i18nAttrs('Open stored file', 'Mở tệp gốc')}>${esc(L(lang, 'Open stored file', 'Mở tệp gốc'))}</a></div>
          <p class="meta state-path">sources/…/${esc(file)}</p>
        </div>
      </div>`;
    } else if (render === 'error') {
      docContentHtml = `<div class="notice notice-danger">
        <div>
          ${tx(lang, 'This document could not be rendered.', 'Không thể hiển thị tài liệu này.', 'strong')} ${tx(lang, 'The parser reported:', 'Chi tiết lỗi:')}
          ${doc.html}
          <p class="state-actions"><a class="btn btn-sm" href="${esc(raw)}" ${i18nAttrs('Open raw file', 'Mở tệp gốc')}>${esc(L(lang, 'Open raw file', 'Mở tệp gốc'))}</a></p>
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
                  ? `<a href="/s/${encodeURIComponent(src.id)}">${tx(lang, `${domainLabel(src.domain, 'en')} · ${src.format}`, `${domainLabel(src.domain, 'vi')} · ${src.format}`)}</a>`
                  : `<a href="/s/${encodeURIComponent(src.id)}">${esc(srcTitle)}</a>`
              }${section ? ` · ${esc(section.title)}` : ''}
            </p>
            <h1 class="doc-title">${esc(doc.title)}</h1>
            ${metaHtml.length > 0 ? `<p class="meta doc-meta">${metaHtml.join('')}</p>` : ''}
            ${
              practiceProblem
                ? `<div class="doc-practice"><a class="btn btn-sm" href="/problems/${encodeURIComponent(practiceProblem.id)}">${tx(lang, 'Practice problem', 'Làm bài thực hành')} ${icon('arrow-right')}</a></div>`
                : ''
            }
            ${
              onPage.length > 0
                ? `<details class="toc-dropdown">
                    <summary>${tx(lang, 'On this page', 'Trong trang này')} ${icon('caret-down')}</summary>
                    <nav class="onpage" ${i18nAria(lang, 'On this page', 'Trong trang này', false)}>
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
                  <span class="kicker">${icon('arrow-left')} ${tx(lang, 'Previous', 'Trước')} ${kbd('[')}</span>
                  <span class="pager-title">${esc(prevDoc.title)}</span>
                </a>`
              : ''
          }
          ${
            nextDoc && nextHref
              ? `<a class="pager pager-next" href="${esc(nextHref)}" rel="next">
                  <span class="kicker">${kbd(']')} ${tx(lang, 'Next', 'Tiếp')} ${icon('arrow-right')}</span>
                  <span class="pager-title">${esc(nextDoc.title)}</span>
                </a>`
              : ''
          }
          <div class="doc-foot-actions">
            <a class="btn" href="${esc(raw)}" ${i18nAttrs('Raw', 'Bản gốc')}>${esc(L(lang, 'Raw', 'Bản gốc'))}</a>
            ${
              nextDoc
                ? `<button type="button" class="btn btn-primary" data-act="done-next">${tx(lang, 'Mark done & next', 'Xong & qua bài tiếp')} ${icon('arrow-right')}</button>`
                : `<button type="button" class="btn btn-primary" data-act="done-only" ${i18nAttrs(done ? 'Done' : 'Mark done', done ? 'Đã xong' : 'Đánh dấu xong')}>${esc(done ? L(lang, 'Done', 'Đã xong') : L(lang, 'Mark done', 'Đánh dấu xong'))}</button>`
            }
          </div>
        </footer>
      </div>
    </main>`;
  }

  const asideHtml = !isPdf
    ? `<aside class="reader-aside" ${i18nAria(lang, 'On this page', 'Trong trang này', false)}>
        ${
          onPage.length > 0
            ? `${tx(lang, 'On this page', 'Trong trang này', 'p', 'label')}
               <nav class="onpage" id="appOnPage">
                 <ul>${onPage.map((h) => `<li class="d${h.depth}"><a href="#${esc(h.id)}" data-id="${esc(h.id)}">${esc(h.text)}</a></li>`).join('')}</ul>
               </nav>`
            : ''
        }
      </aside>`
    : '';

  const mobileBarHtml = !isPdf
    ? `<div class="mobile-reader-bar" role="toolbar" ${i18nAria(lang, 'Reader actions', 'Thao tác đọc', false)}>
        <div class="mrb-group">
          ${prevHref ? `<a class="icon-btn" href="${esc(prevHref)}" rel="prev" ${i18nAria(lang, 'Previous chapter', 'Chương trước', false)}>${icon('arrow-left', 18)}</a>` : `<span class="icon-btn is-disabled" aria-hidden="true">${icon('arrow-left', 18)}</span>`}
          ${nextHref ? `<a class="icon-btn" href="${esc(nextHref)}" rel="next" ${i18nAria(lang, 'Next chapter', 'Chương sau', false)}>${icon('arrow-right', 18)}</a>` : `<span class="icon-btn is-disabled" aria-hidden="true">${icon('arrow-right', 18)}</span>`}
          <span class="mrb-pct" id="appMobilePct">0%</span>
        </div>
        <div class="mrb-group">
          <button type="button" class="icon-btn" data-act="done" data-state="${done ? 'done' : 'open'}" aria-pressed="${done ? 'true' : 'false'}" ${i18nAria(lang, 'Mark done', 'Đánh dấu xong', false)}>${icon('check-circle', 18)}</button>
          <button type="button" class="icon-btn" data-act="bookmark" data-bookmark-id="${esc(String(bookmarkId))}" aria-pressed="${bookmarked ? 'true' : 'false'}" ${i18nAria(lang, 'Bookmark', 'Đánh dấu', false)}>${icon('bookmark', 18)}</button>
          <button type="button" class="icon-btn" data-act="queue" data-queued="${isQueued ? 'true' : 'false'}" aria-pressed="${isQueued ? 'true' : 'false'}" ${i18nAria(lang, 'Pin to queue', 'Ghim vào hàng đợi', false)}>${icon('pin', 18)}</button>
          <button type="button" class="icon-btn" data-act="offline" data-offline="none" aria-pressed="false" ${i18nAria(lang, 'Save offline', 'Lưu offline', false)}>${icon('cloud-down', 18)}</button>
        </div>
      </div>`
    : '';

  const bodyHtml = `<div class="reader${isPdf ? ' reader-pdf' : ''}${isPdf && docs.length <= 1 ? ' reader-solo' : ''}" id="appReader"${isPdf ? ' data-pdf=""' : ''} data-source-id="${esc(src.id)}" data-source-title="${esc(srcTitle)}" data-doc-key="${esc(key)}" data-status="${esc(mine?.status ?? 'none')}" data-queued="${isQueued ? '1' : '0'}" data-scroll="${mine?.position.scroll ?? 0}" data-heading="${esc(mine?.position.heading ?? '')}"${prevHref ? ` data-prev="${esc(prevHref)}"` : ''}${nextHref ? ` data-next="${esc(nextHref)}"` : ''} data-title="${esc(doc.title)}">
    <nav class="reader-nav" ${i18nAria(lang, 'Contents', 'Mục lục', false)}>
      <div class="reader-nav-head">
        <a class="src-title" href="/s/${encodeURIComponent(src.id)}">${esc(srcTitle)}</a>
        ${docs.length > 1 ? `<div class="nav-prog">${countHtml(t.done, t.total)}${progressBar(t.done, t.total, L(lang, 'Docs done in this source', 'Tiến độ đọc nguồn này'))}</div>` : ''}
      </div>
      ${
        docs.length > 10
          ? `<div class="nav-filter-wrap"><input class="field nav-filter" type="search" ${i18nPlaceholder(lang, 'Filter contents…', 'Lọc mục lục…')} ${i18nAria(lang, 'Filter contents', 'Lọc mục lục', false)} data-toc-filter autocomplete="off" spellcheck="false" /></div>`
          : ''
      }
      <div class="reader-toc-bar">
        ${tx(lang, 'Contents', 'Mục lục', 'p', 'label')}
        <div class="nav-mode-seg mono" role="group" ${i18nAria(lang, 'Sidebar width', 'Độ rộng mục lục', false)}>
          <button type="button" class="nav-mode-btn" data-nav-mode-btn="min" ${i18nAttrs('Min', 'Thu')} ${i18nAria(lang, 'Minimize sidebar (t)', 'Thu gọn mục lục (t)')}>${esc(L(lang, 'Min', 'Thu'))}</button>
          <button type="button" class="nav-mode-btn" data-nav-mode-btn="normal" ${i18nAttrs('Norm', 'Vừa')} ${i18nAria(lang, 'Normal sidebar width', 'Độ rộng mặc định')}>${esc(L(lang, 'Norm', 'Vừa'))}</button>
          <button type="button" class="nav-mode-btn" data-nav-mode-btn="max" ${i18nAttrs('Max', 'Rộng')} ${i18nAria(lang, 'Maximize sidebar & show full titles', 'Mở rộng & hiện trọn tiêu đề')}>${esc(L(lang, 'Max', 'Rộng'))}</button>
        </div>
      </div>
      <div id="appNavTree">${toc.length > 0 ? tocTree({ nodes: toc, sourceId: src.id, current: docPath, progress, counts, openAll: docs.length <= 24, lang }) : ''}</div>
      <ul class="tree" id="appNavSearch" role="list" hidden></ul>
    </nav>
    <div class="reader-nav-resizer" data-nav-resizer role="separator" aria-orientation="vertical" ${i18nAria(lang, 'Drag to resize sidebar · Double-click to toggle wide', 'Kéo để chỉnh độ rộng · Nhấp đúp để mở rộng')}></div>
    ${mainStageHtml}
    ${asideHtml}
  </div>
  ${mobileBarHtml}
  <div class="scrim" id="appReaderScrim"></div>
  ${island('NotesPanel', { docKey: key, docTitle: doc.title, sourceTitle: srcTitle, paged: isPdf, ...(isPdf ? { initialPage } : {}) })}
  ${!isPdf && render === 'ok' && !isCode ? island('HighlightsLayer', { docKey: key, docTitle: doc.title, sourceTitle: srcTitle }) : ''}`;

  return htmlResponse(
    renderAppShell({ isGuest: isGuestEnv(env),
      title: single ? doc.title : `${doc.title} · ${srcTitle}`,
      variant: 'reader',
      lang,
      barStartHtml,
      barHtml,
      actionsHtml,
      barBottomHtml,
      bodyHtml,
    }),
  );
}

// ---------- Ask Research Workspace (/ask) ----------

async function renderAskPage(url: URL, env: Env, lang: Lang, ctx?: ExecutionContext): Promise<Response> {
  const catalog = await getCatalog(env, ctx);
  const due = await loadDueCounts(env, catalog);
  const threadId = url.searchParams.get('thread')?.trim() || undefined;
  const bodyHtml = `<main class="ask-page">${island('AiBuddy', {
    variant: 'page',
    ...(threadId ? { initialThreadId: threadId } : {}),
  })}</main>`;
  return htmlResponse(renderAppShell({ isGuest: isGuestEnv(env), title: L(lang, 'Ask', 'Hỏi đáp'), nav: 'ask', lang, ...due, bodyHtml }));
}

// ---------- Main Page Router ----------

export async function handlePageRequest(
  request: Request,
  url: URL,
  env: Env,
  auth: AuthContext,
  ctx?: ExecutionContext,
  lang: Lang = resolveRequestLang(request, url).lang,
): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;

  const rawPath = url.pathname;
  const pathname = rawPath.length > 1 && rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath;

  if (pathname === '/pair') {
    const next = url.searchParams.get('next') ?? '/';
    const token = url.searchParams.get('token') ?? '';
    const defaultMode = url.searchParams.get('mode') === 'code' || url.searchParams.has('code') ? 'code' : 'passcode';
    return htmlResponse(renderPairPage({ next, token, defaultMode, lang }));
  }

  if (pathname.startsWith('/source/')) {
    return new Response(null, { status: 301, headers: { Location: `/s/${pathname.slice(8)}` } });
  }

  const realEnv = env;
  if (auth.isGuest) {
    if (pathname === '/ask') {
      return new Response(null, { status: 302, headers: { Location: '/', 'Cache-Control': 'no-store' } });
    }
    if (pathname === '/sync') {
      return new Response(null, { status: 302, headers: { Location: '/pair?signin=1', 'Cache-Control': 'no-store' } });
    }
    env = guestSafeEnv(env);
  }

  if (pathname === '/') return renderDeskPage(env, lang, ctx);
  if (pathname === '/library') return renderLibraryPage(env, lang, ctx);
  if (pathname === '/bugle') return renderBuglePage(url, env, lang, ctx, realEnv);
  if (pathname === '/ask') return renderAskPage(url, env, lang, ctx);
  if (pathname === '/paths') return renderPathsIndexPage(env, lang, ctx);
  if (pathname === '/problems') return renderProblemsPage(url, env, lang, ctx);
  if (pathname === '/papers') return renderPapersPage(url, env, lang, ctx);
  if (pathname === '/notes') return renderNotesPage(url, env, lang, ctx);
  if (pathname === '/sync') return renderSyncPage(url, env, auth, lang, ctx);
  if (pathname === '/search') return renderSearchPage(url, env, lang, ctx);

  const pathMatch = pathname.match(/^\/paths\/([^/]+)$/);
  if (pathMatch) {
    const id = safeDecode(pathMatch[1]!);
    return id ? renderPathDetailPage(env, id, lang, ctx) : new Response('Bad Request', { status: 400 });
  }

  const probMatch = pathname.match(/^\/problems\/([^/]+)$/);
  if (probMatch) {
    const id = safeDecode(probMatch[1]!);
    return id ? renderProblemDetailPage(env, id, lang, ctx) : new Response('Bad Request', { status: 400 });
  }

  const srcMatch = pathname.match(/^\/s\/([^/]+)$/);
  if (srcMatch) {
    const sourceId = safeDecode(srcMatch[1]!);
    return sourceId ? renderSourcePage(env, sourceId, lang, ctx) : new Response('Bad Request', { status: 400 });
  }

  const readMatch = rawPath.match(/^\/read\/([^/]+)(?:\/.*)?$/);
  if (readMatch) {
    const rawSeg = readMatch[1]!;
    const sourceId = safeDecode(rawSeg);
    return sourceId ? renderReaderPage(url, env, sourceId, rawSeg, lang, ctx) : new Response('Bad Request', { status: 400 });
  }

  return null;
}

export const renderPage = handlePageRequest;

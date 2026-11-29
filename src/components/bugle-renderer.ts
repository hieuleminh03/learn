// Authentic One Piece "World Economy News Paper" (News Coo / Morgans) broadsheet renderer for /bugle.
// Pure zero-dependency TypeScript shared across Cloudflare Worker SSR and Astro SSR.
// Strict user rules: ZERO "Why it matters" / "Why Engineers Care" boxes, ZERO archive/crawled stamps,
// ZERO category/topic pill tags, ZERO masthead/dateline overview blurbs, real photos everywhere
// (with manga woodcut fallback), split-pane preview on click, and discreet refresh button at bottom colophon.
import {
  bugleDividerSvg,
  bugleNewsCooSvg,
  bugleWoodcutFallbackSvg,
  bugleWorldBannerSvg,
  getBugleCategoryMeta,
  type BugleCategoryId,
} from './bugle-art';

// Minimal monochrome Phosphor refresh icon (zero Vite `?raw` dependency)
const ICON_REFRESH =
  '<svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" focusable="false"><path d="M224,48V96a8,8,0,0,1-8,8H168a8,8,0,0,1,0-16h28.69L182.06,73.37a79.56,79.56,0,0,0-56.13-23.43h-.45A79.52,79.52,0,0,0,69.59,72.71,8,8,0,0,1,58.41,61.27a96,96,0,0,1,135,.79L208,76.69V48a8,8,0,0,1,16,0ZM186.41,183.29a80,80,0,0,1-112.47-.66L59.31,168H88a8,8,0,0,0,0-16H40a8,8,0,0,0-8,8v48a8,8,0,0,0,16,0V179.31l14.63,14.63A95.43,95.43,0,0,0,130,222.06h.53a95.36,95.36,0,0,0,67.07-27.33,8,8,0,0,0-11.18-11.44Z"/></svg>';

export type BugleLang = 'en' | 'vi';

export interface BugleArticle {
  id: string;
  category: BugleCategoryId;
  headlineEn: string;
  headlineVi: string;
  summaryEn: string;
  summaryVi: string;
  whyItMattersEn?: string;
  whyItMattersVi?: string;
  imageUrl?: string;
  sourceName: string;
  sourceUrl: string;
  discussionUrl?: string;
  metricsLabel?: string;
  tags?: string[];
}

export interface BugleLeadStory extends BugleArticle {
  subheadEn: string;
  subheadVi: string;
  bodyEn: string[];
  bodyVi: string[];
  keyTakeawaysEn?: string[];
  keyTakeawaysVi?: string[];
}

export interface BugleEdition {
  editionDate: string; // YYYY-MM-DD (Asia/Ho_Chi_Minh UTC+7)
  volumeLabel: string; // e.g. "VOL. II · NO. 333"
  generatedAt: string;
  editorNoteEn?: string;
  editorNoteVi?: string;
  totalCrawled: number;
  sourceCounts: Record<string, number>;
  lead: BugleLeadStory;
  frontDispatches: BugleArticle[];
  sections: {
    id: 'systems' | 'ai' | 'languages' | 'opensource' | 'community';
    items: BugleArticle[];
  }[];
}

export interface BugleArchiveMeta {
  date: string;
  itemCount: number;
  leadHeadlineEn?: string;
  leadHeadlineVi?: string;
}

export interface BugleRenderOptions {
  edition: BugleEdition | null;
  availableDates: BugleArchiveMeta[];
  activeDate: string;
  lang: BugleLang;
  isGuest?: boolean;
}

const SECTION_ORDER: readonly ('systems' | 'ai' | 'languages' | 'opensource' | 'community')[] = [
  'systems',
  'ai',
  'languages',
  'opensource',
  'community',
];

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function safeExternalUrl(raw: string | undefined | null): string | null {
  const s = (raw ?? '').trim().replace(/[\u0000-\u001f\u007f]/g, '');
  if (!/^https?:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.href;
  } catch {}
  return null;
}

function tx(lang: BugleLang, en: string, vi: string, tag = 'span', cls = ''): string {
  const clsAttr = cls ? ` class="${esc(cls)}"` : '';
  return `<${tag}${clsAttr} data-en="${esc(en)}" data-vi="${esc(vi)}">${esc(lang === 'vi' ? vi : en)}</${tag}>`;
}

function i18nAttrs(en: string, vi: string): string {
  return `data-en="${esc(en)}" data-vi="${esc(vi)}"`;
}

function formatEditionDateEn(isoDate: string): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoDate;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatEditionDateVi(isoDate: string): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoDate;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return isoDate;
  const days = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
  return `${days[d.getUTCDay()]!}, ${m[3]}/${m[2]}/${m[1]}`;
}

function shortDateChip(isoDate: string): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[2]}-${m[3]}` : isoDate;
}

function hashSeed(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return h;
}

function previewLinkAttrs(article: BugleArticle, lang: BugleLang, href: string): string {
  const title = lang === 'vi' ? article.headlineVi || article.headlineEn : article.headlineEn || article.headlineVi;
  const img = safeExternalUrl(article.imageUrl);
  return `href="${esc(href)}" data-bugle-preview="1" data-preview-title="${esc(title)}" data-preview-source="${esc(article.sourceName || '')}"${
    img ? ` data-preview-image="${esc(img)}"` : ''
  }`;
}

function renderFramedPhoto(article: BugleArticle, lang: BugleLang, variant: 'lead' | 'dispatch' | 'card'): string {
  const imgUrl = safeExternalUrl(article.imageUrl);
  const srcHref = safeExternalUrl(article.sourceUrl);
  const alt = lang === 'vi' ? article.headlineVi || article.headlineEn : article.headlineEn || article.headlineVi;
  const fallbackSvg = bugleWoodcutFallbackSvg(article.category, hashSeed(article.id || article.headlineEn));

  const mediaHtml = imgUrl
    ? `<img src="${esc(imgUrl)}" alt="${esc(alt)}" loading="${variant === 'lead' ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer" /><div class="op-photo-fallback" hidden>${fallbackSvg}</div>`
    : `<div class="op-photo-fallback">${fallbackSvg}</div>`;

  const inner = srcHref
    ? `<a class="op-photo-link" ${previewLinkAttrs(article, lang, srcHref)} aria-label="${esc(alt)}">${mediaHtml}</a>`
    : mediaHtml;

  return `<figure class="op-photo op-photo-${variant}">${inner}</figure>`;
}

function renderHeadline(article: BugleArticle, lang: BugleLang, tag: 'h2' | 'h3', cls: string): string {
  const href = safeExternalUrl(article.sourceUrl);
  const en = article.headlineEn || article.headlineVi;
  const vi = article.headlineVi || article.headlineEn;
  const inner = `<span ${i18nAttrs(en, vi)}>${esc(lang === 'vi' ? vi : en)}</span>`;
  if (href) {
    return `<${tag} class="${cls}"><a ${previewLinkAttrs(article, lang, href)}>${inner}</a></${tag}>`;
  }
  return `<${tag} class="${cls}">${inner}</${tag}>`;
}

function renderCreditRow(article: BugleArticle, lang: BugleLang): string {
  const srcHref = safeExternalUrl(article.sourceUrl);
  const discHref = safeExternalUrl(article.discussionUrl);
  const bits: string[] = [];
  if (article.sourceName) bits.push(`<span class="op-credit-src">${esc(article.sourceName)}</span>`);
  if (article.metricsLabel && article.metricsLabel.trim().toLowerCase() !== (article.sourceName || '').trim().toLowerCase()) {
    bits.push(`<span class="op-credit-metric">${esc(article.metricsLabel)}</span>`);
  }
  const discLink =
    discHref && discHref !== srcHref
      ? `<a class="op-credit-disc" ${previewLinkAttrs(article, lang, discHref)}>${tx(lang, 'Discussion', 'Thảo luận')}</a>`
      : '';
  return `<div class="op-credit mono"><span>${bits.join(' · ')}</span>${discLink}</div>`;
}

function renderStoryBlock(article: BugleArticle, lang: BugleLang, variant: 'dispatch' | 'card'): string {
  const sumEn = article.summaryEn || article.summaryVi;
  const sumVi = article.summaryVi || article.summaryEn;
  return `<article class="op-${variant}">
    ${renderFramedPhoto(article, lang, variant)}
    ${renderHeadline(article, lang, 'h3', variant === 'dispatch' ? 'op-dispatch-h serif' : 'op-card-h serif')}
    ${sumEn || sumVi ? tx(lang, sumEn, sumVi, 'p', 'op-card-summary') : ''}
    ${renderCreditRow(article, lang)}
  </article>`;
}

/**
 * Renders the full One Piece World Economy News Paper broadsheet for `/bugle`.
 * Zero inline scripts; `#bugle-refresh-btn` and photo error fallback are hydrated by `pages-init.ts`.
 */
export function renderBugleBroadsheetHtml(opts: BugleRenderOptions): string {
  const { edition, availableDates, activeDate, lang, isGuest = false } = opts;
  const displayDate = edition?.editionDate || activeDate || new Date().toISOString().slice(0, 10);
  const dates = availableDates.slice(0, 10);

  const editionsNavHtml =
    dates.length > 0
      ? `<nav class="op-editions" aria-label="${esc(lang === 'vi' ? 'Các số báo gần đây' : 'Recent editions')}">
          ${dates
            .map((d) => {
              const isActive = d.date === displayDate;
              const titleTip = lang === 'vi' ? d.leadHeadlineVi || d.leadHeadlineEn || d.date : d.leadHeadlineEn || d.leadHeadlineVi || d.date;
              return `<a class="op-ed-link mono${isActive ? ' is-active' : ''}" href="/bugle?date=${encodeURIComponent(d.date)}"${
                isActive ? ' aria-current="page"' : ''
              } title="${esc(titleTip)}">${esc(shortDateChip(d.date))}</a>`;
            })
            .join('')}
        </nav>`
      : '';

  const mastheadHtml = `<header class="op-masthead">
    <div class="op-ribbon mono">
      <span aria-hidden="true">★</span>
      ${tx(lang, 'WORLD ECONOMY NEWS PAPER', 'NHẬT BÁO KINH TẾ & KỸ THUẬT THẾ GIỚI')}
      <span aria-hidden="true">★</span>
    </div>

    <div class="op-masthead-band">
      <div class="op-masthead-art op-masthead-art-left">${bugleNewsCooSvg({ uid: 'masthead' })}</div>
      <div class="op-masthead-title">
        <h1 class="op-nameplate serif">THE DAILY BUGLE</h1>
      </div>
      <div class="op-masthead-art op-masthead-art-right">${bugleWorldBannerSvg()}</div>
    </div>

    ${bugleDividerSvg('oxford')}

    <div class="op-dateline mono">
      <span class="op-dl-vol">${esc(edition?.volumeLabel || 'VOL. I · NO. 1')}</span>
      ${editionsNavHtml}
      ${tx(lang, formatEditionDateEn(displayDate), formatEditionDateVi(displayDate), 'time', 'op-dl-date')}
    </div>
  </header>`;

  if (!edition) {
    return `<main class="page bugle-page">
      <div class="bugle-sheet">
        ${mastheadHtml}
        <section class="op-empty">
          ${bugleDividerSvg('double-diamond')}
          <h2 class="serif" ${i18nAttrs('Extra! Presses Standing By.', 'Báo mới đang chờ lên khuôn.')}>${esc(
            lang === 'vi' ? 'Báo mới đang chờ lên khuôn.' : 'Extra! Presses Standing By.',
          )}</h2>
          ${
            isGuest
              ? ''
              : `<button type="button" class="btn btn-primary" id="bugle-refresh-btn" data-bugle-refresh>
            ${ICON_REFRESH}
            ${tx(lang, 'Print Today’s Edition', 'In ấn bản hôm nay')}
          </button>`
          }
        </section>
      </div>
    </main>`;
  }

  const lead = edition.lead;
  const maxParas = Math.max(lead.bodyEn?.length ?? 0, lead.bodyVi?.length ?? 0);
  const leadBodyHtml =
    maxParas > 0
      ? Array.from({ length: maxParas }, (_, idx) => {
          const enP = lead.bodyEn?.[idx] ?? lead.bodyVi?.[idx] ?? '';
          const viP = lead.bodyVi?.[idx] ?? lead.bodyEn?.[idx] ?? '';
          return tx(lang, enP, viP, 'p', idx === 0 ? 'op-dropcap' : '');
        }).join('')
      : tx(lang, lead.summaryEn || '', lead.summaryVi || '', 'p', 'op-dropcap');

  const dispatches = (edition.frontDispatches ?? []).slice(0, 2);

  const frontPageHtml = `<section class="op-front" id="bugle-lead" aria-label="${esc(lang === 'vi' ? 'Trang nhất' : 'Front page')}">
    <article class="op-lead">
      ${renderHeadline(lead, lang, 'h2', 'op-lead-h serif')}
      ${
        lead.subheadEn || lead.subheadVi
          ? tx(lang, lead.subheadEn || lead.subheadVi, lead.subheadVi || lead.subheadEn, 'p', 'op-lead-deck serif')
          : ''
      }
      ${renderFramedPhoto(lead, lang, 'lead')}
      <div class="op-lead-body serif">${leadBodyHtml}</div>
      <div class="op-lead-foot">${renderCreditRow(lead, lang)}</div>
    </article>

    <aside class="op-dispatches" aria-label="${esc(lang === 'vi' ? 'Tin trang nhất' : 'Front-page dispatches')}">
      ${dispatches
        .map((art, idx) => `${idx > 0 ? bugleDividerSvg('column-fleuron') : ''}${renderStoryBlock(art, lang, 'dispatch')}`)
        .join('')}
    </aside>
  </section>`;

  const secById = new Map(edition.sections.map((s) => [s.id, s.items]));
  const sectionsHtml = SECTION_ORDER.map((secId) => {
    const items = secById.get(secId) ?? [];
    if (items.length === 0) return '';
    const meta = getBugleCategoryMeta(secId);
    return `<section class="op-section" id="bugle-${esc(secId)}" aria-labelledby="bugle-h-${esc(secId)}">
      ${bugleDividerSvg('double-diamond')}
      <header class="op-sec-head">
        <h2 class="op-sec-h serif" id="bugle-h-${esc(secId)}">${tx(lang, meta.kickerEn, meta.kickerVi)}</h2>
      </header>
      <div class="op-grid">
        ${items.map((art) => renderStoryBlock(art, lang, 'card')).join('')}
      </div>
    </section>`;
  }).join('');

  const colophonHtml = `<footer class="op-colophon">
    ${bugleDividerSvg('end-mark')}
    <div class="op-colophon-row mono">
      <span>${tx(lang, `THE DAILY BUGLE · ${displayDate}`, `THE DAILY BUGLE · ${displayDate}`)}</span>
      ${
        isGuest
          ? ''
          : `<button type="button" class="op-refresh-link mono" id="bugle-refresh-btn" data-bugle-refresh>
        ${ICON_REFRESH}
        ${tx(lang, 'Refresh edition', 'Cập nhật số mới')}
      </button>`
      }
    </div>
  </footer>`;

  return `<main class="page bugle-page">
    <div class="bugle-sheet">
      ${mastheadHtml}
      ${frontPageHtml}
      ${sectionsHtml}
      ${colophonHtml}
    </div>
  </main>`;
}

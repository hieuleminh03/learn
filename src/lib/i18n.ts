// Pure bilingual (EN <-> VI) core shared across Cloudflare Worker SSR, Astro SSR, and Client/Islands.
// Zero DOM or Preact imports so server and edge runtimes import it directly.

export type Lang = 'en' | 'vi';

export const LANG_COOKIE = 'learn_lang';

export function normalizeLang(raw: string | null | undefined): Lang | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  return v === 'vi' || v === 'en' ? v : null;
}

export function parseLangCookie(cookieHeader: string | null | undefined): Lang | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === LANG_COOKIE) {
      return normalizeLang(part.slice(eq + 1));
    }
  }
  return null;
}

export function buildLangCookieHeader(lang: Lang, isHttps = true): string {
  const parts = [`${LANG_COOKIE}=${lang}`, 'Path=/', 'Max-Age=31536000', 'SameSite=Lax'];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

export function resolveRequestLang(request: Request, url: URL): { lang: Lang; setCookie?: string } {
  const fromQuery = normalizeLang(url.searchParams.get('lang'));
  if (fromQuery) {
    return {
      lang: fromQuery,
      setCookie: buildLangCookieHeader(fromQuery, url.protocol === 'https:'),
    };
  }
  const fromCookie = parseLangCookie(request.headers.get('cookie'));
  return { lang: fromCookie ?? 'en' };
}

export const L = (lang: Lang, en: string, vi: string): string => (lang === 'vi' ? vi : en);

export function escAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Inline data attributes so `applyDomI18n()` live-swaps SSR text on EN <-> VI toggle without reload. */
export function i18nAttrs(en: string, vi: string): string {
  return `data-en="${escAttr(en)}" data-vi="${escAttr(vi)}"`;
}

/** Renders `<tag data-en="..." data-vi="...">active text</tag>` for 0ms SSR + instant live toggle. */
export function tx(lang: Lang, en: string, vi: string, tag = 'span', cls = ''): string {
  const clsAttr = cls ? ` class="${escAttr(cls)}"` : '';
  return `<${tag}${clsAttr} ${i18nAttrs(en, vi)}>${escAttr(lang === 'vi' ? vi : en)}</${tag}>`;
}

export function i18nPlaceholder(lang: Lang, en: string, vi: string): string {
  return `placeholder="${escAttr(lang === 'vi' ? vi : en)}" data-placeholder-en="${escAttr(en)}" data-placeholder-vi="${escAttr(vi)}"`;
}

export function i18nAria(lang: Lang, en: string, vi: string, withTitle = true): string {
  const active = escAttr(lang === 'vi' ? vi : en);
  const titleAttr = withTitle ? ` title="${active}"` : '';
  return `aria-label="${active}"${titleAttr} data-aria-en="${escAttr(en)}" data-aria-vi="${escAttr(vi)}"`;
}

export const DICT: Record<string, { en: string; vi: string }> = {
  // Topbar & navigation
  'nav.desk': { en: 'Desk', vi: 'Bàn học' },
  'nav.library': { en: 'Library', vi: 'Thư viện' },
  'nav.bugle': { en: 'Bugle', vi: 'Nhật báo' },
  'nav.ask': { en: 'Ask', vi: 'Hỏi đáp' },
  'nav.review': { en: 'Review', vi: 'Ôn tập' },
  'nav.paths': { en: 'Paths', vi: 'Lộ trình' },
  'nav.problems': { en: 'Problems', vi: 'Thiết kế' },
  'nav.papers': { en: 'Papers', vi: 'Bài báo' },
  'nav.notes': { en: 'Notes', vi: 'Ghi chú' },
  'nav.sync': { en: 'Sync', vi: 'Đồng bộ' },
  'nav.search': { en: 'Search', vi: 'Tìm kiếm' },
  'nav.ai': { en: 'Ask AI', vi: 'Hỏi đáp AI' },

  // Desk
  'desk.heatmap': { en: 'Study activity', vi: 'Hoạt động học tập' },
  'desk.less': { en: 'Less', vi: 'Ít' },
  'desk.more': { en: 'More · 15 / 30 / 60m', vi: 'Nhiều · 15 / 30 / 60p' },
  'desk.goalTitle': { en: 'Daily reading goal', vi: 'Mục tiêu đọc mỗi ngày' },
  'desk.save': { en: 'Save', vi: 'Lưu' },
  'desk.queue': { en: 'Up next · today’s queue', vi: 'Tiếp theo · hàng đợi hôm nay' },
  'desk.cacheOffline': { en: 'Cache offline →', vi: 'Lưu offline →' },
  'desk.continue': { en: 'Continue reading', vi: 'Đọc tiếp' },
  'desk.allRecent': { en: 'All recent →', vi: 'Gần đây →' },
  'desk.pickPath': { en: 'Pick a path', vi: 'Chọn lộ trình' },
  'desk.dueToday': { en: 'Due today', vi: 'Đến hạn hôm nay' },
  'desk.paths': { en: 'Paths', vi: 'Lộ trình' },
  'desk.bookmarks': { en: 'Bookmarks', vi: 'Đánh dấu' },
  'desk.pod': { en: 'Paper of the day', vi: 'Bài báo hôm nay' },
  'desk.timeline': { en: 'Timeline →', vi: 'Dòng thời gian →' },
  'desk.startReview': { en: 'Start review', vi: 'Bắt đầu ôn tập' },

  // Library Hubs
  'lib.searchAll': {
    en: 'Search all 244 sources (or pick a topic hub below)…',
    vi: 'Tìm nhanh toàn bộ 244 nguồn (hoặc chọn khu vực chủ đề bên dưới)…',
  },
  'lib.searchHub': { en: 'Filter in this hub…', vi: 'Lọc trong khu vực này…' },
  'lib.back': { en: '← All hubs', vi: '← Tất cả khu vực' },
  'lib.browseAll': { en: 'Browse all list', vi: 'Xem dạng danh sách' },
  'lib.hubsView': { en: 'Topic hubs', vi: 'Khu vực chủ đề' },
  'lib.allSubs': { en: 'All', vi: 'Tất cả' },
  'lib.enter': { en: 'Open →', vi: 'Mở →' },
  'hub.ai': { en: 'AI & Machine Learning', vi: 'AI & Học máy' },
  'hub.sys': { en: 'Systems & Architecture', vi: 'Hệ thống & Kiến trúc' },
  'hub.math': { en: 'Math & Foundations', vi: 'Toán & Nền tảng' },
  'hub.algo': { en: 'Algorithms & Code', vi: 'Thuật toán & Lập trình' },
  'hub.papers': { en: 'Research Papers', vi: 'Bài báo khoa học' },
  'hub.catalog': { en: 'Curricula & Lists', vi: 'Giáo trình & Danh mục' },

  // Reader settings
  'pref.font': { en: 'Font', vi: 'Phông chữ' },
  'pref.size': { en: 'Size', vi: 'Cỡ chữ' },
  'pref.width': { en: 'Width', vi: 'Độ rộng' },
  'pref.surface': { en: 'Surface', vi: 'Nền đọc' },
  'pref.compact': { en: 'Compact', vi: 'Nhỏ' },
  'pref.default': { en: 'Default', vi: 'Vừa' },
  'pref.relaxed': { en: 'Relaxed', vi: 'Lớn' },
  'pref.narrow': { en: 'Narrow', vi: 'Hẹp' },
  'pref.normal': { en: 'Normal', vi: 'Chuẩn' },
  'pref.wide': { en: 'Wide', vi: 'Rộng' },
  'pref.full': { en: 'Full', vi: 'Toàn màn' },
  'pref.match': { en: 'Match theme', vi: 'Theo giao diện' },
  'pref.sepia': { en: 'Warm paper', vi: 'Giấy ấm' },

  // Practice / System Design
  'prac.problem': { en: 'Problem', vi: 'Đề bài' },
  'prac.workspace': { en: 'Workspace', vi: 'Không gian thiết kế' },
  'prac.canvas': { en: 'Canvas', vi: 'Bảng vẽ' },
  'prac.notes': { en: 'Notes & Math', vi: 'Ghi chú & Ước lượng' },
  'prac.preview': { en: 'Preview', vi: 'Xem trước' },
  'prac.aiReview': { en: 'AI Review', vi: 'AI Nhận xét' },
  'prac.fullCanvas': { en: 'Full canvas', vi: 'Mở rộng bảng vẽ' },
  'prac.showPrompt': { en: 'Show problem', vi: 'Hiện đề bài' },
  'prac.gradeTitle': { en: 'Self-grade', vi: 'Tự chấm mức nhớ' },

  // AI Buddy & /ask Research Workspace
  'ai.title': { en: 'Ask', vi: 'Hỏi đáp' },
  'ai.workspace': { en: 'Research & Q&A', vi: 'Tra cứu & Hỏi đáp' },
  'ai.placeholder': {
    en: 'Ask anything across your 244 sources, or type @ to pin a book…',
    vi: 'Hỏi bất kỳ kiến thức nào trong 244 nguồn, hoặc gõ @ để chọn sách…',
  },
  'ai.placeholderDoc': {
    en: 'Ask about this chapter/page, formula, code, or @book to compare…',
    vi: 'Hỏi về chương/trang này, công thức, code, hoặc gõ @sách để so sánh…',
  },
  'ai.explain': { en: 'Explain', vi: 'Giải thích' },
  'ai.compare': { en: 'Compare', vi: 'So sánh' },
  'ai.quiz': { en: 'Socratic quiz', vi: 'Đố Socratic' },
  'ai.summarize': { en: 'Key takeaways', vi: 'Tóm tắt ý chính' },
  'ai.cards': { en: 'Flashcards', vi: 'Tạo flashcard' },
  'ai.designReview': { en: 'Design review', vi: 'Nhận xét thiết kế' },
  'ai.modeChat': { en: 'Ask', vi: 'Hỏi đáp' },
  'ai.scopeAuto': { en: 'Auto', vi: 'Tự động' },
  'ai.scopeDoc': { en: 'This doc', vi: 'Tài liệu này' },
  'ai.scopeLibrary': { en: 'Library', vi: 'Thư viện' },
  'ai.scopePersonal': { en: 'My notes', vi: 'Ghi chú' },
  'ai.scopeWeb': { en: 'Web', vi: 'Web' },
  'ai.pinSource': { en: '@ Source', vi: '@ Chọn sách' },
  'ai.send': { en: 'Send', vi: 'Gửi' },
  'ai.stop': { en: 'Stop', vi: 'Dừng' },
  'ai.newThread': { en: 'New thread', vi: 'Hội thoại mới' },
  'ai.threads': { en: 'Threads', vi: 'Lịch sử' },
  'ai.searchThreads': { en: 'Filter threads…', vi: 'Lọc hội thoại…' },
  'ai.noThreads': { en: 'No saved threads yet.', vi: 'Chưa có hội thoại nào.' },
  'ai.today': { en: 'Today', vi: 'Hôm nay' },
  'ai.earlier': { en: 'Earlier', vi: 'Trước đó' },
  'ai.expand': { en: 'Open in /ask', vi: 'Mở toàn trang /ask' },
  'ai.clear': { en: 'New chat', vi: 'Cuộc trò chuyện mới' },
  'ai.copy': { en: 'Copy', vi: 'Sao chép' },
  'ai.copied': { en: 'Copied', vi: 'Đã chép' },
  'ai.addNote': { en: '+ Note', vi: '+ Ghi chú' },
  'ai.saveCard': { en: '+ Card', vi: '+ Thẻ ôn' },
  'ai.saveAllCards': { en: 'Save selected', vi: 'Lưu thẻ đã chọn' },
  'ai.regenerate': { en: 'Regenerate', vi: 'Tạo lại' },
  'ai.sources': { en: 'Sources', vi: 'Nguồn trích dẫn' },
  'ai.settings': { en: 'Model & Key', vi: 'Mô hình & Khóa' },
  'ai.jumpLatest': { en: 'Latest ↓', vi: 'Mới nhất ↓' },
  'ai.hintDesktop': { en: 'Enter to send · @ to pin book · a toggles', vi: 'Enter gửi · @ chọn sách · phím a ẩn/hiện' },
};

export function tr(lang: Lang, key: string, fallback?: string): string {
  const entry = DICT[key];
  if (!entry) return fallback ?? key;
  return entry[lang];
}

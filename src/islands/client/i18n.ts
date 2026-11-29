// Client & Preact bilingual layer wrapping pure `src/lib/i18n.ts`.
// Self-heals `dataset.lang`, `localStorage('lang')`, and `learn_lang` cookie across MPA navigations & BFCache.
import { useEffect, useState } from 'preact/hooks';
import {
  buildLangCookieHeader,
  DICT,
  i18nAria,
  i18nAttrs,
  i18nPlaceholder,
  L,
  LANG_COOKIE,
  normalizeLang,
  parseLangCookie,
  tr,
  tx,
  type Lang,
} from '../../lib/i18n';

export {
  buildLangCookieHeader,
  DICT,
  i18nAria,
  i18nAttrs,
  i18nPlaceholder,
  L,
  LANG_COOKIE,
  normalizeLang,
  parseLangCookie,
  tr,
  tx,
  type Lang,
};

export function getLang(): Lang {
  if (typeof document === 'undefined') return 'en';
  const root = document.documentElement;
  let stored: Lang | null = null;
  try {
    stored = normalizeLang(localStorage.getItem('lang'));
  } catch {}
  const cookieLang = parseLangCookie(document.cookie);
  const domLang = normalizeLang(root.dataset.lang);

  // Authoritative order on client: explicit user preference (localStorage -> cookie) -> SSR DOM attribute -> 'en'
  const resolved: Lang = stored ?? cookieLang ?? domLang ?? 'en';

  if (root.dataset.lang !== resolved) root.dataset.lang = resolved;
  if (root.lang !== resolved) root.lang = resolved;
  if (stored !== resolved) {
    try {
      localStorage.setItem('lang', resolved);
    } catch {}
  }
  if (cookieLang !== resolved) {
    try {
      document.cookie = buildLangCookieHeader(resolved, typeof location !== 'undefined' && location.protocol === 'https:');
    } catch {}
  }
  return resolved;
}

export function setLang(next: Lang): void {
  if (next !== 'en' && next !== 'vi') return;
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.lang = next;
    root.lang = next;
    try {
      localStorage.setItem('lang', next);
    } catch {}
    try {
      document.cookie = buildLangCookieHeader(next, typeof location !== 'undefined' && location.protocol === 'https:');
    } catch {}
    try {
      navigator.serviceWorker?.controller?.postMessage({ type: 'CLEAR_PAGE_CACHE', lang: next });
    } catch {}
  }
  if (typeof window !== 'undefined') {
    const w = window as unknown as { __setLang?: (l: Lang) => void; __settingLang?: boolean };
    if (w.__setLang && !w.__settingLang) {
      w.__settingLang = true;
      try {
        w.__setLang(next);
      } finally {
        w.__settingLang = false;
      }
      return;
    }
    window.dispatchEvent(new CustomEvent('learn:lang', { detail: { lang: next } }));
  }
}

export function t(key: string, fallback?: string): string {
  return tr(getLang(), key, fallback);
}

export function pick(en: string, vi: string): string {
  return getLang() === 'vi' ? vi : en;
}

export function applyDomI18n(root: { querySelectorAll: typeof document.querySelectorAll } = document): void {
  const lang = getLang();

  // 1. Dictionary-keyed elements
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const entry = DICT[el.dataset.i18n!];
    if (entry) el.textContent = entry[lang];
  });
  root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-i18n-placeholder]').forEach((el) => {
    const entry = DICT[el.dataset.i18nPlaceholder!];
    if (entry) el.placeholder = entry[lang];
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-aria]').forEach((el) => {
    const entry = DICT[el.dataset.i18nAria!];
    if (entry) {
      el.setAttribute('aria-label', entry[lang]);
      if (el.hasAttribute('title')) el.setAttribute('title', entry[lang]);
    }
  });

  // 2. Inline SSR `data-en` / `data-vi` elements (zero-dictionary-miss live toggling!)
  root.querySelectorAll<HTMLElement>('[data-en][data-vi]').forEach((el) => {
    const val = lang === 'vi' ? el.dataset.vi : el.dataset.en;
    if (val !== undefined) el.textContent = val;
  });
  root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-placeholder-en][data-placeholder-vi]').forEach((el) => {
    const val = lang === 'vi' ? el.dataset.placeholderVi : el.dataset.placeholderEn;
    if (val !== undefined) el.placeholder = val;
  });
  root.querySelectorAll<HTMLElement>('[data-aria-en][data-aria-vi]').forEach((el) => {
    const val = lang === 'vi' ? el.dataset.ariaVi : el.dataset.ariaEn;
    if (val !== undefined) {
      el.setAttribute('aria-label', val);
      if (el.hasAttribute('title')) el.setAttribute('title', val);
    }
  });
}

export function useLang(): Lang {
  const [lang, setLangState] = useState<Lang>(() => getLang());
  useEffect(() => {
    const sync = () => setLangState(getLang());
    window.addEventListener('learn:lang', sync);
    window.addEventListener('pageshow', sync);
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'lang') sync();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('learn:lang', sync);
      window.removeEventListener('pageshow', sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return lang;
}

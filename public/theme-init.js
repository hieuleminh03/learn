// Theme, reader, and language preferences before first paint.
// Loaded as a blocking classic script from <head>; external so CSP needs no inline script hashes.
(() => {
  const d = document.documentElement;
  const params = new URLSearchParams(location.search);
  const q = params.get('theme');
  let pref = 'system';
  try {
    pref = localStorage.getItem('theme') || 'system';
  } catch {}
  // ?theme= applies to this page load only (handy for screenshots).
  if (q === 'dark' || q === 'light' || q === 'system') pref = q;
  const mq = matchMedia('(prefers-color-scheme: dark)');

  const THEME_BG = {
    light: '#fbfbfc',
    dark: '#0d0e10',
    sepia: '#f6f1e7',
  };

  const syncMetaTheme = (resolved) => {
    const bg = THEME_BG[resolved] || THEME_BG.light;
    let m = document.querySelector('meta[name="theme-color"][data-dynamic]');
    if (!m) {
      m = document.createElement('meta');
      m.setAttribute('name', 'theme-color');
      m.setAttribute('data-dynamic', '1');
      document.head.appendChild(m);
    }
    m.setAttribute('content', bg);
  };

  const apply = () => {
    const resolved = pref === 'system' ? (mq.matches ? 'dark' : 'light') : pref;
    d.dataset.theme = resolved;
    d.dataset.themePref = pref;
    syncMetaTheme(resolved);
    window.dispatchEvent(new CustomEvent('learn:theme', { detail: { theme: resolved, pref } }));
  };

  const VALID = {
    readerFont: ['sans', 'serif'],
    readerSize: ['sm', 'md', 'lg'],
    readerWidth: ['narrow', 'normal', 'wide', 'full'],
    readingTheme: ['match', 'sepia'],
  };
  const DEF = {
    readerFont: 'sans',
    readerSize: 'md',
    readerWidth: 'normal',
    readingTheme: 'match',
  };
  const applyReader = (k, v) => {
    const val = VALID[k]?.includes(v) ? v : DEF[k];
    if (val) d.dataset[k] = val;
    if (k === 'readingTheme') syncMetaTheme(d.dataset.theme || 'light');
  };
  for (const k of Object.keys(DEF)) {
    let v = DEF[k];
    try {
      v = localStorage.getItem(k) || DEF[k];
    } catch {}
    applyReader(k, v);
  }

  apply();
  mq.addEventListener('change', () => pref === 'system' && apply());

  window.__setTheme = (p) => {
    pref = p;
    try {
      localStorage.setItem('theme', p);
    } catch {}
    apply();
  };

  window.__setReader = (k, v) => {
    if (!VALID[k]?.includes(v)) return;
    try {
      localStorage.setItem(k, v);
    } catch {}
    applyReader(k, v);
    window.dispatchEvent(new CustomEvent('learn:reader-pref', { detail: { key: k, value: v } }));
  };

  const NAV_NORMAL = 268;
  const NAV_MAX = 440;
  const NAV_MIN_PX = 180;
  const NAV_MAX_PX = 600;
  const NAV_WRAP_PX = 360;
  const clampNavPx = (n) => Math.max(NAV_MIN_PX, Math.min(NAV_MAX_PX, Math.round(Number(n) || NAV_NORMAL)));

  const applyNavSidebar = (mode, customPx) => {
    const validMode = mode === 'min' || mode === 'normal' || mode === 'max' || mode === 'custom' ? mode : 'normal';
    const px = validMode === 'max' ? NAV_MAX : validMode === 'custom' ? clampNavPx(customPx) : NAV_NORMAL;
    d.dataset.navMode = validMode;
    d.classList.toggle('nav-collapsed', validMode === 'min');
    if (validMode !== 'min') {
      d.style.setProperty('--nav-w', `${px}px`);
    }
    if (validMode === 'max' || (validMode === 'custom' && px >= NAV_WRAP_PX)) {
      d.dataset.navWrap = '1';
    } else {
      delete d.dataset.navWrap;
    }
    return { mode: validMode, width: px };
  };

  try {
    let savedMode = localStorage.getItem('navMode');
    const savedWidth = clampNavPx(localStorage.getItem('navWidth'));
    if (!savedMode) {
      savedMode = localStorage.getItem('navCollapsed') === '1' ? 'min' : 'normal';
    }
    if (savedMode === 'min') {
      const prevOpen = localStorage.getItem('navLastOpenMode') || 'normal';
      const restorePx = prevOpen === 'max' ? NAV_MAX : prevOpen === 'custom' ? savedWidth : NAV_NORMAL;
      d.style.setProperty('--nav-w', `${restorePx}px`);
    }
    applyNavSidebar(savedMode, savedWidth);
    if (sessionStorage.getItem('focusMode') === '1' && location.pathname.startsWith('/read/')) {
      d.classList.add('focus-mode');
    }
  } catch {}

  window.__setNavSidebar = (mode, customPx) => {
    let targetMode = mode;
    let widthPx = customPx;
    try {
      if (targetMode === 'toggle') {
        const cur = d.dataset.navMode || (d.classList.contains('nav-collapsed') ? 'min' : 'normal');
        if (cur === 'min') {
          targetMode = localStorage.getItem('navLastOpenMode') || 'normal';
          widthPx = clampNavPx(localStorage.getItem('navWidth'));
        } else {
          targetMode = 'min';
        }
      }
      if (widthPx === undefined) {
        widthPx = clampNavPx(localStorage.getItem('navWidth'));
      }
      const prevCur = d.dataset.navMode;
      if (targetMode === 'min' && prevCur && prevCur !== 'min') {
        localStorage.setItem('navLastOpenMode', prevCur);
      } else if (targetMode && targetMode !== 'min') {
        localStorage.setItem('navLastOpenMode', targetMode);
      }
      const applied = applyNavSidebar(targetMode, widthPx);
      localStorage.setItem('navMode', applied.mode);
      localStorage.setItem('navCollapsed', applied.mode === 'min' ? '1' : '0');
      if (applied.mode === 'custom') {
        localStorage.setItem('navWidth', String(applied.width));
      }
      window.dispatchEvent(new CustomEvent('learn:nav-sidebar', { detail: applied }));
      return applied;
    } catch {
      const applied = applyNavSidebar(targetMode, widthPx);
      window.dispatchEvent(new CustomEvent('learn:nav-sidebar', { detail: applied }));
      return applied;
    }
  };

  // Language preference (en | vi) before first paint — zero-reset lockstep across URL, localStorage, cookie & SSR DOM.
  const normLang = (raw) => {
    if (!raw) return null;
    const v = String(raw).trim().toLowerCase();
    return v === 'vi' || v === 'en' ? v : null;
  };
  const readLangCookie = () => {
    try {
      const parts = (document.cookie || '').split(';');
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const eq = part.indexOf('=');
        if (eq === -1) continue;
        if (part.slice(0, eq).trim() === 'learn_lang') {
          return normLang(part.slice(eq + 1));
        }
      }
    } catch {}
    return null;
  };
  const writeLangCookie = (l) => {
    try {
      const sec = location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = 'learn_lang=' + l + '; Path=/; Max-Age=31536000; SameSite=Lax' + sec;
    } catch {}
  };

  const qLang = normLang(params.get('lang'));
  let savedLang = null;
  try {
    savedLang = normLang(localStorage.getItem('lang'));
  } catch {}
  const cookieLang = readLangCookie();
  const ssrLang = normLang(d.dataset.lang || d.lang);

  // Precedence: ?lang=vi|en -> localStorage('lang') -> learn_lang cookie -> SSR DOM -> 'en'
  let lang = qLang || savedLang || cookieLang || ssrLang || 'en';
  d.dataset.lang = lang;
  d.lang = lang;

  // Self-heal storage & cookie on boot (and immediately persist ?lang=vi|en across subsequent clicks).
  if (qLang || savedLang !== lang) {
    try {
      localStorage.setItem('lang', lang);
    } catch {}
  }
  if (qLang || cookieLang !== lang) {
    writeLangCookie(lang);
  }

  window.__setLang = (l) => {
    const next = normLang(l);
    if (!next) return;
    lang = next;
    d.dataset.lang = next;
    d.lang = next;
    try {
      localStorage.setItem('lang', next);
    } catch {}
    writeLangCookie(next);
    try {
      navigator.serviceWorker?.controller?.postMessage({ type: 'CLEAR_PAGE_CACHE', lang: next });
    } catch {}
    window.dispatchEvent(new CustomEvent('learn:lang', { detail: { lang: next } }));
  };

  // Pre-paint native shell markers so Electron frameless padding / Android safe-area never jump.
  if (typeof window.learnDesktop === 'object' && window.learnDesktop) {
    d.dataset.desktopApp = '1';
  }
  if (typeof window.learnAndroid === 'object' && window.learnAndroid) {
    d.dataset.androidApp = '1';
  }
})();

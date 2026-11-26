// Theme & reader preferences before first paint. Loaded as a blocking classic script from <head>
// (AppShell.astro); external rather than inline so CSP needs no script hashes.
(() => {
  const d = document.documentElement;
  const q = new URLSearchParams(location.search).get('theme');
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
    readerWidth: ['narrow', 'normal', 'wide'],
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

  try {
    if (localStorage.getItem('navCollapsed') === '1') d.classList.add('nav-collapsed');
    if (sessionStorage.getItem('focusMode') === '1' && location.pathname.startsWith('/read/')) {
      d.classList.add('focus-mode');
    }
  } catch {}

  // Pre-paint native shell markers so Electron frameless padding / Android safe-area never jump.
  if (typeof window.learnDesktop === 'object' && window.learnDesktop) {
    d.dataset.desktopApp = '1';
  }
  if (typeof window.learnAndroid === 'object' && window.learnAndroid) {
    d.dataset.androidApp = '1';
  }
})();

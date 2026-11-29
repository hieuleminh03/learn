// Small screens: zoom, fit width and dark pages move into a "⋯" popover. The popover's buttons forward
// clicks to the viewer's own (hidden) controls and mirror their state, so the viewer stays the only owner.
import { getLang, L } from './i18n';

const btn = document.querySelector<HTMLButtonElement>('[data-pdf-more]');
const pop = document.getElementById('appPdfMorePop');
if (btn && pop) {
  const syncI18n = () => {
    const lang = getLang();
    const moreLbl = L(lang, 'PDF controls', 'Tùy chọn PDF');
    btn.setAttribute('aria-label', moreLbl);
    btn.title = moreLbl;
    btn.dataset.ariaEn = 'PDF controls';
    btn.dataset.ariaVi = 'Tùy chọn PDF';

    const zoomOut = pop.querySelector<HTMLElement>('[data-proxy=".pdfv-zoom-out"]');
    if (zoomOut) {
      const lbl = L(lang, 'Zoom out', 'Thu nhỏ');
      zoomOut.setAttribute('aria-label', lbl);
      zoomOut.title = lbl;
    }
    const zoomIn = pop.querySelector<HTMLElement>('[data-proxy=".pdfv-zoom-in"]');
    if (zoomIn) {
      const lbl = L(lang, 'Zoom in', 'Phóng to');
      zoomIn.setAttribute('aria-label', lbl);
      zoomIn.title = lbl;
    }
    const fitBtn = pop.querySelector<HTMLElement>('[data-proxy=".pdfv-fit"]');
    if (fitBtn && fitBtn.childElementCount === 0) {
      fitBtn.textContent = L(lang, 'Fit width', 'Vừa khung');
      fitBtn.dataset.en = 'Fit width';
      fitBtn.dataset.vi = 'Vừa khung';
    }
    const darkBtn = pop.querySelector<HTMLElement>('[data-proxy=".pdfv-dark-toggle"]');
    if (darkBtn && darkBtn.childElementCount === 0) {
      darkBtn.textContent = L(lang, 'Dark pages', 'Nền tối');
      darkBtn.dataset.en = 'Dark pages';
      darkBtn.dataset.vi = 'Nền tối';
    }
  };

  const sync = () => {
    const level = document.querySelector('.pdfv-zoom-level')?.textContent;
    const lvl = pop.querySelector('[data-zoom-level]');
    if (lvl && level) lvl.textContent = level;
    const dark = document.querySelector('.pdfv-dark-toggle')?.getAttribute('aria-pressed') ?? 'false';
    pop.querySelector('[data-mirror-pressed]')?.setAttribute('aria-pressed', dark);
    syncI18n();
  };

  const set = (open: boolean) => {
    pop.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) sync();
  };

  syncI18n();
  window.addEventListener('learn:lang', syncI18n);
  window.addEventListener('pageshow', syncI18n);

  btn.addEventListener('click', () => set(pop.hidden === true));
  pop.addEventListener('click', (e) => {
    const p = (e.target as HTMLElement).closest<HTMLElement>('[data-proxy]');
    if (!p) return;
    document.querySelector<HTMLButtonElement>(p.dataset.proxy!)?.click();
    requestAnimationFrame(() => requestAnimationFrame(sync));
  });
  document.addEventListener('click', (e) => {
    if (!pop.hidden && !(e.target as HTMLElement).closest('.pdf-more')) set(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) {
      set(false);
      btn.focus();
    }
  });
}

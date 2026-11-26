// Small screens: zoom, fit width and dark pages move into a "⋯" popover. The popover's buttons forward
// clicks to the viewer's own (hidden) controls and mirror their state, so the viewer stays the only owner.
const btn = document.querySelector<HTMLButtonElement>('[data-pdf-more]');
const pop = document.getElementById('appPdfMorePop');
if (btn && pop) {
  const set = (open: boolean) => {
    pop.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) sync();
  };
  const sync = () => {
    const level = document.querySelector('.pdfv-zoom-level')?.textContent;
    const lvl = pop.querySelector('[data-zoom-level]');
    if (lvl && level) lvl.textContent = level;
    const dark = document.querySelector('.pdfv-dark-toggle')?.getAttribute('aria-pressed') ?? 'false';
    pop.querySelector('[data-mirror-pressed]')?.setAttribute('aria-pressed', dark);
  };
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

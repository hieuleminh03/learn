/** Action feedback only ("Saved", "Marked done"). */
export function toast(message: string, kind: 'info' | 'error' = 'info'): void {
  const host = document.getElementById('appToasts');
  if (!host) return;
  const el = document.createElement('div');
  el.className = kind === 'error' ? 'toast toast-error' : 'toast';
  el.setAttribute('role', 'status');
  el.textContent = message;
  host.append(el);
  while (host.children.length > 3) host.firstElementChild?.remove();
  setTimeout(() => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 250);
  }, 1800);
}

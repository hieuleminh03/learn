// Collapsed TOC groups (`details[data-lazy]`) load their children from /api/toc when first opened.

interface Node {
  title: string;
  path?: string;
  key?: string;
  count?: number;
  children: Node[];
  collapsed?: boolean;
}

const statuses = new Map<string, Promise<Map<string, string>>>();
function statusMap(source: string) {
  let p = statuses.get(source);
  if (!p) {
    p = fetch(`/api/progress?source=${encodeURIComponent(source)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ docKey: string; status: string }[]>) : []))
      .then((rows) => new Map(rows.map((r) => [r.docKey.slice(source.length + 1), r.status])))
      .catch(() => new Map<string, string>());
    statuses.set(source, p);
  }
  return p;
}

const href = (source: string, path: string) => `/read/${encodeURIComponent(source)}/${path.split('/').map(encodeURIComponent).join('/')}`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const TICK: Record<string, string> = { done: 'Done', reading: 'In progress', none: 'Not started' };

function item(source: string, n: Node, status: Map<string, string>): string {
  const current = n.path && location.pathname === href(source, n.path) ? ' aria-current="page"' : '';
  if (n.children.length || n.collapsed) {
    const title = n.path
      ? `<a class="tree-title" href="${href(source, n.path)}" data-path="${esc(n.path)}"${current}>${esc(n.title)}</a>`
      : `<span class="tree-title">${esc(n.title)}</span>`;
    const lazy = n.collapsed && n.key ? ` data-lazy="${esc(n.key)}"` : '';
    const kids = n.collapsed ? '' : n.children.map((c) => item(source, c, status)).join('');
    return `<li><details${lazy}><summary class="tree-item"><span class="chev" aria-hidden="true"></span>${title}${n.count ? `<span class="count">${n.count}</span>` : ''}</summary><ul role="list">${kids}</ul></details></li>`;
  }
  if (!n.path) return `<li><span class="tree-item"><span class="tree-title">${esc(n.title)}</span></span></li>`;
  const s = status.get(n.path) ?? 'none';
  return `<li><a class="tree-item" href="${href(source, n.path)}" data-path="${esc(n.path)}"${current}><span class="tree-title">${esc(n.title)}</span><span class="tick tick-${s}" role="img" aria-label="${TICK[s]}" title="${TICK[s]}"></span></a></li>`;
}

document.addEventListener(
  'toggle',
  async (e) => {
    const d = e.target as HTMLDetailsElement;
    if (!(d instanceof HTMLDetailsElement) || !d.open || !d.dataset.lazy || d.dataset.loaded) return;
    const source = d.closest<HTMLElement>('ul[data-source]')?.dataset.source;
    const list = d.querySelector(':scope > ul');
    if (!source || !list) return;
    d.dataset.loaded = 'loading';
    list.innerHTML = '<li><span class="tree-item faint">Loading…</span></li>';
    try {
      const [r, status] = await Promise.all([fetch(`/api/toc?source=${encodeURIComponent(source)}&node=${encodeURIComponent(d.dataset.lazy)}`), statusMap(source)]);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const { children } = (await r.json()) as { children: Node[] };
      list.innerHTML = children.map((c) => item(source, c, status)).join('');
      d.dataset.loaded = '1';
    } catch (err) {
      list.innerHTML = `<li><span class="tree-item" style="color:var(--danger)">Could not load: ${esc((err as Error).message)}</span></li>`;
      delete d.dataset.loaded;
    }
  },
  true,
);

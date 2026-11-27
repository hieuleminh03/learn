// CSP-compliant Preact island hydrator for Cloudflare SSR pages (<div data-island="Name" data-props="...">).
import { h, render, type ComponentType } from 'preact';
import CommandPalette from '../../src/islands/CommandPalette';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyComp = ComponentType<any>;

const LOADERS: Record<string, () => Promise<{ default: AnyComp }>> = {
  CommandPalette: () => Promise.resolve({ default: CommandPalette }),
  NotesPanel: () => import('../../src/islands/NotesPanel'),
  Practice: () => import('../../src/islands/Practice'),
  ReviewDeck: () => import('../../src/islands/ReviewDeck'),
  SyncHub: () => import('./CloudSyncHub'),
  HighlightsLayer: () => import('../../src/islands/HighlightsLayer'),
  CardComposer: () => import('../../src/islands/CardComposer'),
  PdfViewer: () => import('../../src/islands/pdf/PdfViewer'),
};

export function hydrateIslands(): void {
  const hosts = document.querySelectorAll<HTMLElement>('[data-island]');
  hosts.forEach((host) => {
    const name = host.dataset.island;
    if (!name || !LOADERS[name]) return;
    let props: Record<string, unknown> = {};
    const raw = host.dataset.props;
    if (raw) {
      try {
        props = JSON.parse(raw) as Record<string, unknown>;
      } catch (err) {
        console.error('[hydrate] invalid props JSON', name, err);
      }
    }
    void LOADERS[name]!()
      .then((mod) => {
        try {
          render(h(mod.default, props), host);
        } catch (err) {
          console.error('[hydrate] render failed', name, err);
        }
      })
      .catch((err) => {
        console.error('[hydrate] load failed', name, err);
      });
  });
}

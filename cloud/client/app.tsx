// Main client entrypoint for Cloudflare deployment: exact styles, fonts, client scripts, and Preact islands.
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource-variable/source-serif-4/wght.css';
import '@fontsource-variable/geist/wght.css';
import 'katex/dist/katex.min.css';

import '../../src/styles/tokens.css';
import '../../src/styles/base.css';
import '../../src/styles/components.css';
import '../../src/styles/layout.css';
import '../../src/styles/prose.css';
import '../../src/styles/pdf.css';
import './pages.css';

import { hydrateGuestDom, installGuestFetchInterceptor } from '../../src/islands/client/guest-store';
installGuestFetchInterceptor();

import '../../src/islands/client/shell';
import '../../src/islands/client/reader';
import '../../src/islands/client/toc-lazy';
import '../../src/islands/client/pdf-more';

import { hydrateIslands } from './hydrate';
import { initPages } from './pages-init';

function boot() {
  hydrateGuestDom();
  hydrateIslands();
  initPages();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}

import { defineConfig } from 'astro/config';
import node from '@astrojs/node';
import preact from '@astrojs/preact';

export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  integrations: [preact()],
  server: { host: '127.0.0.1', port: 4321 },
  devToolbar: { enabled: false },
  // Content Security Policy for every page (a <meta> with hashes for the scripts Astro renders; build and
  // preview only, not `astro dev`). Rendered docs are third-party content on an origin with write APIs.
  security: {
    csp: {
      algorithm: 'SHA-256',
      directives: [
        "default-src 'self'",
        // Remote-only images in docs load from their original hosts (DESIGN.md); data: for notebook outputs.
        "img-src 'self' data: https: http:",
        "font-src 'self' data:",
        "connect-src 'self'",
        // pdf.js runs in a same-origin module worker; blob: covers its fallback worker.
        "worker-src 'self' blob:",
        "object-src 'none'",
        "frame-src 'self'",
        "base-uri 'none'",
        "form-action 'self'",
      ],
      // Shiki colours and component styles are inline style attributes, which hashes cannot cover.
      styleDirective: { resources: ["'self'", "'unsafe-inline'"] },
      // No inline event handlers anywhere: listeners live in bundled scripts; wasm-unsafe-eval allows pdf.js WASM decoders.
      scriptDirective: { resources: ["'self'", "'wasm-unsafe-eval'"] },
    },
  },
  vite: {
    // sources/ holds tens of thousands of third-party files; keep the dev server off them.
    server: { watch: { ignored: ['**/sources/**', '**/data/**'] } },
    optimizeDeps: { entries: ['src/**/*.{astro,ts,tsx}'] },
  },
});

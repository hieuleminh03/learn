// Loads the app's TypeScript modules (src/lib/**) for command-line scripts, through Vite's SSR loader,
// so scripts share the exact code the server runs.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** `load('/src/lib/x.ts')` returns the module; call `close()` when done. */
export async function libLoader() {
  process.chdir(ROOT);
  const server = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: 'error',
    appType: 'custom',
    server: { middlewareMode: true, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true, entries: [] },
  });
  return { load: (p) => server.ssrLoadModule(p), close: () => server.close() };
}

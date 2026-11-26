// PDF text per page with pdfjs-dist (legacy build, no browser worker). Runs as a worker thread for the
// indexer (`workerData` unset: message protocol) and is importable for one-off use (`pdfPages`).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { parentPort } from 'node:worker_threads';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const require = createRequire(import.meta.url);
const pkgDir = require.resolve('pdfjs-dist/package.json').replace(/package\.json$/, '');
pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs')).href;

/** Text of every page of a PDF file, in page order. */
export async function pdfPages(file) {
  const data = new Uint8Array(fs.readFileSync(file));
  const task = pdfjs.getDocument({
    data,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
    cMapUrl: pathToFileURL(`${pkgDir}cmaps/`).href,
    cMapPacked: true,
    standardFontDataUrl: pathToFileURL(`${pkgDir}standard_fonts/`).href,
  });
  const doc = await task.promise;
  const pages = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items) if ('str' in item) text += item.str + (item.hasEOL ? '\n' : ' ');
      pages.push(text.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim());
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return pages;
}

parentPort?.on('message', async ({ id, file }) => {
  try {
    parentPort.postMessage({ id, pages: await pdfPages(file) });
  } catch (e) {
    parentPort.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
});

import path from 'node:path';

/** Project root. The server is started from it (`npm run dev|start`); LEARN_ROOT overrides. */
export const ROOT = path.resolve(process.env.LEARN_ROOT ?? process.cwd());
export const SOURCES_DIR = path.join(ROOT, 'sources');
export const DATA_DIR = path.join(ROOT, 'data');
export const CURATION_DIR = path.join(ROOT, 'curation');

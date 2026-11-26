#!/usr/bin/env node
// npm run index: builds or updates the search index in data/index.db. Incremental (size + mtime) and
// resumable: re-running after an interruption continues; re-running with no changes is a fast no-op.
import { libLoader } from './lib/load.mjs';

const { load, close } = await libLoader();
try {
  const { runIndex, indexInfo } = await load('/src/lib/indexer.ts');
  const stats = await runIndex((m) => console.log(m));
  const info = indexInfo();
  console.log(
    `indexed ${stats.indexed} files, skipped ${stats.skipped}, removed ${stats.removed}, ${stats.failed.length} failed in ${(stats.ms / 1000).toFixed(1)}s`,
  );
  console.log(`index: ${info.files} files, ${info.chunks} chunks, ${(info.bytes / 1048576).toFixed(1)} MB`);
  for (const f of stats.failed) console.log(`  failed (retried next run): ${f.file}: ${f.error}`);
  for (const f of stats.poisoned) console.log(`  skipped: ${f.file}: ${f.error}`);
} finally {
  await close();
}

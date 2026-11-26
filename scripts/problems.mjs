#!/usr/bin/env node
// npm run problems: (re)generates curation/problems.yaml from the sources. Merges by id and never
// overwrites an entry marked `locked: true`.
import { libLoader } from './lib/load.mjs';

const { load, close } = await libLoader();
try {
  const { generateProblems, writeProblems, PROBLEM_CATEGORIES } = await load('/src/lib/problems.ts');
  const generated = generateProblems();
  const res = writeProblems(generated);
  console.log(`problems.yaml: ${res.total} problems (${res.added} added, ${res.updated} updated, ${res.kept} locked kept)`);
  for (const c of PROBLEM_CATEGORIES) console.log(`  ${c}: ${generated.filter((p) => p.category === c).length}`);
} finally {
  await close();
}

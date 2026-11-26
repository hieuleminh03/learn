import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { CURATION_DIR } from './paths';

export interface PathStep {
  source: string;
  doc?: string;
  prefix?: string;
  title?: string;
}

export interface LearningPath {
  id: string;
  title: string;
  steps: PathStep[];
}

const FILE = path.join(CURATION_DIR, 'paths.yaml');
let cache: { mtime: number; paths: LearningPath[] } | null = null;

/** `curation/paths.yaml`, re-read whenever the file changes. */
export function getPaths(): LearningPath[] {
  const mtime = fs.statSync(FILE).mtimeMs;
  if (cache?.mtime !== mtime) cache = { mtime, paths: (YAML.parse(fs.readFileSync(FILE, 'utf8')) as LearningPath[] | null) ?? [] };
  return cache.paths;
}

import fs from 'node:fs';
import path from 'node:path';

const realRoots = new Map<string, string>();

function realRoot(root: string): string | null {
  let r = realRoots.get(root);
  if (r === undefined) {
    try {
      r = fs.realpathSync.native(root);
    } catch {
      return null;
    }
    realRoots.set(root, r);
  }
  return r;
}

/**
 * The real path of an existing regular file at `abs` if it lies inside `root` once symlinks are resolved
 * (the same rule as /raw), else null. A symlink inside a source can never expose files outside it.
 */
export function realFileWithin(root: string, abs: string): string | null {
  return realWithin(root, abs, (s) => s.isFile());
}

/** The same rule for a directory below `root`. */
export function realDirWithin(root: string, abs: string): string | null {
  return realWithin(root, abs, (s) => s.isDirectory());
}

function realWithin(root: string, abs: string, kind: (s: fs.Stats) => boolean): string | null {
  const rr = realRoot(root);
  if (!rr) return null;
  try {
    const real = fs.realpathSync.native(abs);
    if (!real.startsWith(rr + path.sep) || !kind(fs.statSync(real))) return null;
    return real;
  } catch {
    return null;
  }
}

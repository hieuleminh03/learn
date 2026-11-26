// Where fetch-sources saves things. Every path is built from sanitized segments and checked to stay inside
// sources/ before anything is created or written (a crafted URL such as `..%2F..%2Fx` must not escape).
import fs from 'node:fs';
import path from 'node:path';

const arr = (v) => (Array.isArray(v) ? v : [v]);

/** A name Windows reserves for a device (`con`, `nul.txt`, `COM1`, `lpt²`, `conin$`…) gets a `_` prefix. */
export const notDevice = (s) => (/^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i.test(s) ? `_${s}` : s);

/**
 * One path segment from a URL: percent-decoded, then `/` and `\` (and characters Windows rejects) replaced,
 * trailing dots/spaces trimmed, `.`/`..`/empty refused, so a segment can never be a separator, and device
 * names made safe (notDevice).
 */
export function safeSeg(s) {
  try {
    s = decodeURIComponent(s);
  } catch {}
  s = s.replace(/[/\\<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  if (s === '' || s === '.' || s === '..') return '_';
  return notDevice(s);
}

/** sources/-relative target of a `file` source. */
export const fileTarget = (s) => path.join('files', s.id, s.name ? safeSeg(s.name) : safeSeg(path.posix.basename(new URL(arr(s.url)[0]).pathname)));

/** sources/-relative path of a saved web page. */
export function webPath(id, u) {
  const p = new URL(u).pathname;
  const needsIndex = p.endsWith('/') || !path.posix.extname(p);
  return path.join('web', id, ...p.split('/').filter(Boolean).map(safeSeg), ...(needsIndex ? ['index.html'] : []));
}

/** sources/-relative path of a PDF linked from an index page. */
export const indexFilePath = (id, u) => path.join('files', id, safeSeg(path.posix.basename(new URL(u).pathname)));

/**
 * Throws unless `dest` lies inside `root` (lexically, and after resolving symlinks of its existing parent
 * directory). Call before mkdir and before every write or rename.
 */
export function assertInside(root, dest) {
  const r = path.resolve(root);
  const d = path.resolve(dest);
  if (!d.startsWith(r + path.sep)) throw Object.assign(new Error(`refusing to write outside sources/: ${dest}`), { fatal: true });
  let dir = path.dirname(d);
  while (!fs.existsSync(dir) && dir.startsWith(r + path.sep)) dir = path.dirname(dir);
  const realRoot = fs.realpathSync.native(r);
  const realDir = fs.realpathSync.native(dir);
  if (realDir !== realRoot && !realDir.startsWith(realRoot + path.sep)) throw Object.assign(new Error(`refusing to write through a link outside sources/: ${dest}`), { fatal: true });
}

/** XML-escaped text from a sitemap: `&amp;` and friends, and numeric references. */
export const xmlUnescape = (s) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d{1,7});/g, (_, d) => (Number(d) > 0 && Number(d) <= 0x10ffff ? String.fromCodePoint(Number(d)) : ''))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => (parseInt(h, 16) > 0 && parseInt(h, 16) <= 0x10ffff ? String.fromCodePoint(parseInt(h, 16)) : ''))
    .replace(/&amp;/g, '&');

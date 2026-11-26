/**
 * Build standalone native Windows executable:
 *   desktop/dist/win-unpacked/Learn.exe
 *
 * Steps:
 *   1. Regenerate multi-size `.ico` and tray PNG icons
 *   2. Package with @electron/packager (with custom `.ico` + Windows PE metadata)
 *   3. Place unpacked standalone app at `desktop/dist/win-unpacked/Learn.exe`
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(DESKTOP_DIR, 'dist');
const TARGET_DIR = path.join(DIST_DIR, 'win-unpacked');
const ICON_PATH = path.join(DESKTOP_DIR, 'assets', 'learn.ico');

async function main() {
  console.log('[1/3] Generating custom geometric icons...');
  execFileSync(process.execPath, [path.join(__dirname, 'generate-icons.mjs')], {
    cwd: DESKTOP_DIR,
    stdio: 'inherit',
  });

  if (!fs.existsSync(ICON_PATH)) {
    throw new Error(`Icon missing at ${ICON_PATH}`);
  }

  console.log('[2/3] Packaging Learn.exe via @electron/packager...');
  fs.rmSync(TARGET_DIR, { recursive: true, force: true });

  const pkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_DIR, 'package.json'), 'utf8'));

  const appPaths = await packager({
    dir: DESKTOP_DIR,
    out: DIST_DIR,
    name: 'Learn',
    executableName: 'Learn',
    platform: 'win32',
    arch: 'x64',
    overwrite: true,
    asar: false,
    icon: ICON_PATH,
    appVersion: pkg.version,
    buildVersion: pkg.version,
    prune: true,
    ignore: [
      /^\/dist($|\/)/,
      /^\/scripts($|\/)/,
      /^\/Launch-Learn\.vbs$/,
      /^\/\.gitignore$/,
      /\.log$/,
    ],
    win32metadata: {
      CompanyName: 'Learn',
      FileDescription: 'Learn — Local-First Study Desktop',
      OriginalFilename: 'Learn.exe',
      ProductName: 'Learn',
      InternalName: 'Learn',
    },
  });

  if (!appPaths.length) {
    throw new Error('Packager did not produce an output directory');
  }

  const builtDir = appPaths[0];
  console.log(`[3/3] Moving ${builtDir} -> ${TARGET_DIR}...`);
  if (path.resolve(builtDir) !== path.resolve(TARGET_DIR)) {
    fs.rmSync(TARGET_DIR, { recursive: true, force: true });
    fs.renameSync(builtDir, TARGET_DIR);
  }

  const exePath = path.join(TARGET_DIR, 'Learn.exe');
  if (!fs.existsSync(exePath)) {
    throw new Error(`Expected executable not found at ${exePath}`);
  }

  const stat = fs.statSync(exePath);
  console.log(`Built ${exePath} (${(stat.size / (1024 * 1024)).toFixed(1)} MB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

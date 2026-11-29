#!/usr/bin/env node
/**
 * Build & publish versioned Desktop (Windows zip) and Android (signed APK) releases
 * directly to Cloudflare R2 (`learn-content/releases/*`) for zero-cost private auto-updates.
 *
 * Usage:
 *   node scripts/publish-release.mjs
 *   node scripts/publish-release.mjs --version 1.0.2 --notes "Bug fixes"
 *   node scripts/publish-release.mjs --skip-build
 *   node scripts/publish-release.mjs --dry-run
 */

import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DESKTOP_DIR = path.join(ROOT, 'desktop');
const DESKTOP_PKG_PATH = path.join(DESKTOP_DIR, 'package.json');
const DESKTOP_DIST_DIR = path.join(DESKTOP_DIR, 'dist', 'lib-win-x64');
const ANDROID_DIST_APK = path.join(ROOT, 'android', 'dist', 'Lib-A14.apk');
const CLOUD_DIR = path.join(ROOT, 'cloud');
const STAGE_DIR = path.join(CLOUD_DIR, 'out', 'releases');
const R2_BUCKET = process.env.R2_BUCKET || 'learn-content';

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
function readArg(f) {
  const i = args.indexOf(f);
  if (i !== -1 && i + 1 < args.length) return args[i + 1];
  const eq = args.find((a) => a.startsWith(`${f}=`));
  return eq ? eq.slice(f.length + 1) : null;
}

const SKIP_BUILD = hasFlag('--skip-build');
const SKIP_DESKTOP = hasFlag('--skip-desktop');
const SKIP_ANDROID = hasFlag('--skip-android');
const DRY_RUN = hasFlag('--dry-run');
const NOTES = (readArg('--notes') || '').trim();

function semverToVersionCode(ver) {
  const m = ver.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) throw new Error(`Invalid semver "${ver}" (expected MAJOR.MINOR.PATCH)`);
  return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(65536);
  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex').toLowerCase();
}

function run(cmd, cmdArgs, { cwd = ROOT, shell = false } = {}) {
  const res = spawnSync(cmd, cmdArgs, { cwd, stdio: 'inherit', shell });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${cmdArgs.join(' ')}`);
  }
}

function packCleanZip(sourceDir, outZipPath) {
  if (fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
  if (process.platform === 'win32') {
    const psScript = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -AssemblyName System.IO.Compression',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      '$src = [System.IO.Path]::GetFullPath($env:LIB_ZIP_SRC)',
      'if (-not $src.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $src += [System.IO.Path]::DirectorySeparatorChar }',
      '$out = [System.IO.Path]::GetFullPath($env:LIB_ZIP_OUT)',
      '$zip = [System.IO.Compression.ZipFile]::Open($out, [System.IO.Compression.ZipArchiveMode]::Create)',
      'try {',
      '  Get-ChildItem -LiteralPath $src -Recurse -File | Sort-Object FullName | ForEach-Object {',
      '    $rel = $_.FullName.Substring($src.Length).Replace("\\", "/")',
      '    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal)',
      '  }',
      '} finally {',
      '  $zip.Dispose()',
      '}',
    ].join('; ');
    const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, LIB_ZIP_SRC: sourceDir, LIB_ZIP_OUT: outZipPath },
    });
    if (res.error) throw res.error;
    if (res.status !== 0) throw new Error(`Zip packing failed (${res.status})`);
  } else {
    run('zip', ['-r', '-q', outZipPath, '.'], { cwd: sourceDir });
  }
}

function uploadR2Object(r2Key, localFile, contentType) {
  console.log(`Uploading ${path.basename(localFile)} -> r2://${R2_BUCKET}/${r2Key} ...`);
  const wranglerBin = process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler';
  run(
    wranglerBin,
    [
      'r2',
      'object',
      'put',
      `${R2_BUCKET}/${r2Key}`,
      '--file',
      localFile,
      '--content-type',
      contentType,
      '--remote',
    ],
    { cwd: CLOUD_DIR, shell: process.platform === 'win32' },
  );
}

function main() {
  const desktopPkg = JSON.parse(fs.readFileSync(DESKTOP_PKG_PATH, 'utf8'));
  const version = (readArg('--version') || desktopPkg.version || '1.0.1').trim().replace(/^v/i, '');
  const versionCode = semverToVersionCode(version);

  if (!SKIP_DESKTOP && desktopPkg.version !== version) {
    desktopPkg.version = version;
    fs.writeFileSync(DESKTOP_PKG_PATH, `${JSON.stringify(desktopPkg, null, 2)}\n`, 'utf8');
    console.log(`Updated desktop/package.json version -> ${version}`);
  }

  fs.mkdirSync(STAGE_DIR, { recursive: true });

  const desktopZipName = `Lib-win-x64-${version}.zip`;
  const desktopZipPath = path.join(STAGE_DIR, desktopZipName);
  const androidApkName = `Lib-A14-${version}.apk`;
  const androidApkPath = path.join(STAGE_DIR, androidApkName);

  // 1. Build Desktop & create clean flat zip
  let desktopArtifact = null;
  if (!SKIP_DESKTOP) {
    if (!SKIP_BUILD) {
      console.log(`\n[1/4] Building Windows Desktop v${version}...`);
      run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'desktop:build'], {
        cwd: ROOT,
        shell: process.platform === 'win32',
      });
    }
    if (!fs.existsSync(path.join(DESKTOP_DIST_DIR, 'Lib.exe'))) {
      throw new Error(`Lib.exe missing at ${DESKTOP_DIST_DIR}`);
    }
    console.log(`Packing ${desktopZipName}...`);
    packCleanZip(DESKTOP_DIST_DIR, desktopZipPath);
    const stat = fs.statSync(desktopZipPath);
    desktopArtifact = {
      version,
      asset: desktopZipName,
      size: stat.size,
      sha256: sha256File(desktopZipPath),
    };
    console.log(`Desktop zip ready: ${(stat.size / (1024 * 1024)).toFixed(1)} MB · sha256=${desktopArtifact.sha256.slice(0, 12)}…`);
  }

  // 2. Build Android APK
  let androidArtifact = null;
  if (!SKIP_ANDROID) {
    if (!SKIP_BUILD) {
      console.log(`\n[2/4] Building Android APK v${version} (code ${versionCode})...`);
      run(process.execPath, [
        path.join(ROOT, 'android', 'build-apk.mjs'),
        '--version',
        version,
        '--version-code',
        String(versionCode),
      ]);
    }
    if (!fs.existsSync(ANDROID_DIST_APK)) {
      throw new Error(`APK missing at ${ANDROID_DIST_APK}`);
    }
    fs.copyFileSync(ANDROID_DIST_APK, androidApkPath);
    const stat = fs.statSync(androidApkPath);
    androidArtifact = {
      version,
      versionCode,
      asset: androidApkName,
      size: stat.size,
      sha256: sha256File(androidApkPath),
    };
    console.log(`Android APK ready: ${(stat.size / 1024).toFixed(1)} KB · sha256=${androidArtifact.sha256.slice(0, 12)}…`);
  }

  // 3. Generate releases/latest.json (preserving existing platform artifact when --skip-desktop / --skip-android is set)
  const manifestPath = path.join(STAGE_DIR, 'latest.json');
  let prevManifest = null;
  if (fs.existsSync(manifestPath)) {
    try {
      prevManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {}
  }
  const manifest = {
    version,
    tag: `v${version}`,
    releasedAt: new Date().toISOString(),
    notes: NOTES,
    desktop: desktopArtifact || (SKIP_DESKTOP ? prevManifest?.desktop ?? null : null),
    android: androidArtifact || (SKIP_ANDROID ? prevManifest?.android ?? null : null),
  };
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`\n[3/4] Wrote ${manifestPath}`);

  if (DRY_RUN) {
    console.log('\n[4/4] --dry-run set; skipping R2 uploads.');
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }

  // 4. Atomic upload: binaries FIRST, latest.json LAST
  console.log('\n[4/4] Uploading release artifacts to Cloudflare R2...');
  if (androidArtifact) {
    uploadR2Object(`releases/${androidApkName}`, androidApkPath, 'application/vnd.android.package-archive');
  }
  if (desktopArtifact) {
    uploadR2Object(`releases/${desktopZipName}`, desktopZipPath, 'application/zip');
  }
  uploadR2Object('releases/latest.json', manifestPath, 'application/json');

  console.log(`\nPublished lib v${version} to https://lib.hieuleminh.com/api/releases/latest`);
}

main();

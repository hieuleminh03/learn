#!/usr/bin/env node
/**
 * Build & publish versioned Desktop (clean single-file `Lib Setup.exe` zip + ~35 KB `Lib-app` delta zip)
 * and Android (signed APK) releases directly to Cloudflare R2 (`learn-content/releases/*`).
 *
 * Usage:
 *   node scripts/publish-release.mjs
 *   node scripts/publish-release.mjs --version 1.0.6 --notes "Disable spellcheck & clean single-file auto-updating installer"
 *   node scripts/publish-release.mjs --skip-android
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
const DESKTOP_SETUP_EXE = path.join(DESKTOP_DIR, 'dist', 'Lib Setup.exe');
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

function packCleanZip(sourceDir, outZipPath, level = 'Optimal') {
  if (fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
  if (process.platform === 'win32') {
    const psScript = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -AssemblyName System.IO.Compression',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      '$src = [System.IO.Path]::GetFullPath($env:LIB_ZIP_SRC)',
      'if (-not $src.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $src += [System.IO.Path]::DirectorySeparatorChar }',
      '$out = [System.IO.Path]::GetFullPath($env:LIB_ZIP_OUT)',
      `$lvl = [System.IO.Compression.CompressionLevel]::${level}`,
      '$zip = [System.IO.Compression.ZipFile]::Open($out, [System.IO.Compression.ZipArchiveMode]::Create)',
      'try {',
      '  Get-ChildItem -LiteralPath $src -Recurse -File | Sort-Object FullName | ForEach-Object {',
      '    $rel = $_.FullName.Substring($src.Length).Replace("\\", "/")',
      '    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, $lvl)',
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

function packSingleFileZip(singleFilePath, entryName, outZipPath) {
  const stage = path.join(STAGE_DIR, `.single-zip-${Date.now()}`);
  fs.mkdirSync(stage, { recursive: true });
  try {
    fs.copyFileSync(singleFilePath, path.join(stage, entryName));
    packCleanZip(stage, outZipPath, 'Fastest');
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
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

function readPackagedElectronVersion() {
  try {
    const verFile = path.join(DESKTOP_DIST_DIR, 'version');
    if (fs.existsSync(verFile)) {
      return fs.readFileSync(verFile, 'utf8').trim().replace(/^v/i, '');
    }
  } catch {}
  return null;
}

function main() {
  const desktopPkg = JSON.parse(fs.readFileSync(DESKTOP_PKG_PATH, 'utf8'));
  const version = (readArg('--version') || desktopPkg.version || '1.0.6').trim().replace(/^v/i, '');
  const versionCode = semverToVersionCode(version);

  if (!SKIP_DESKTOP && desktopPkg.version !== version) {
    desktopPkg.version = version;
    fs.writeFileSync(DESKTOP_PKG_PATH, `${JSON.stringify(desktopPkg, null, 2)}\n`, 'utf8');
    console.log(`Updated desktop/package.json version -> ${version}`);
  }

  fs.mkdirSync(STAGE_DIR, { recursive: true });

  const desktopZipName = `Lib-win-x64-${version}.zip`;
  const desktopZipPath = path.join(STAGE_DIR, desktopZipName);
  const desktopAppZipName = `Lib-app-${version}.zip`;
  const desktopAppZipPath = path.join(STAGE_DIR, desktopAppZipName);
  const androidApkName = `Lib-A14-${version}.apk`;
  const androidApkPath = path.join(STAGE_DIR, androidApkName);

  // 1. Build Desktop: single-file `Lib Setup.exe` inside `Lib-win-x64-<ver>.zip` + ~35 KB `Lib-app-<ver>.zip` delta
  let desktopArtifact = null;
  if (!SKIP_DESKTOP) {
    if (!SKIP_BUILD) {
      console.log(`\n[1/4] Building Windows Desktop v${version}...`);
      run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'desktop:build'], {
        cwd: ROOT,
        shell: process.platform === 'win32',
      });
    }
    if (!fs.existsSync(DESKTOP_SETUP_EXE)) {
      throw new Error(`Lib Setup.exe missing at ${DESKTOP_SETUP_EXE}`);
    }
    const appBundleDir = path.join(DESKTOP_DIST_DIR, 'resources', 'app');
    if (!fs.existsSync(path.join(appBundleDir, 'main.mjs'))) {
      throw new Error(`resources/app/main.mjs missing at ${appBundleDir}`);
    }

    console.log(`Packing clean single-file installer zip ${desktopZipName} (contains only Lib Setup.exe)...`);
    packSingleFileZip(DESKTOP_SETUP_EXE, 'Lib Setup.exe', desktopZipPath);

    console.log(`Packing delta app bundle ${desktopAppZipName}...`);
    packCleanZip(appBundleDir, desktopAppZipPath, 'Optimal');

    const fullStat = fs.statSync(desktopZipPath);
    const appStat = fs.statSync(desktopAppZipPath);
    const electronVersion = readPackagedElectronVersion();

    desktopArtifact = {
      version,
      ...(electronVersion ? { electronVersion } : {}),
      asset: desktopZipName,
      size: fullStat.size,
      sha256: sha256File(desktopZipPath),
      appAsset: desktopAppZipName,
      appSize: appStat.size,
      appSha256: sha256File(desktopAppZipPath),
    };
    console.log(
      `Desktop installer zip ready: ${(fullStat.size / (1024 * 1024)).toFixed(1)} MB (1 file: Lib Setup.exe) · delta app bundle: ${(appStat.size / 1024).toFixed(1)} KB`,
    );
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
    notes: NOTES || prevManifest?.notes || '',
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
    uploadR2Object(`releases/${desktopAppZipName}`, desktopAppZipPath, 'application/zip');
    uploadR2Object(`releases/${desktopZipName}`, desktopZipPath, 'application/zip');
  }
  uploadR2Object('releases/latest.json', manifestPath, 'application/json');

  console.log(`\nPublished lib v${version} to https://lib.hieuleminh.com/api/releases/latest`);
}

main();

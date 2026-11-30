/**
 * Build standalone native Windows app + single-file GUI installer:
 *   - desktop/dist/lib-win-x64/Lib.exe   (unpacked runtime)
 *   - desktop/dist/Lib Setup.exe         (single-file native GUI installer -> %LOCALAPPDATA%\Programs\Lib)
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(DESKTOP_DIR, 'dist');
const TARGET_DIR = path.join(DIST_DIR, 'lib-win-x64');
const SETUP_EXE_PATH = path.join(DIST_DIR, 'Lib Setup.exe');
const ICON_PATH = path.join(DESKTOP_DIR, 'assets', 'learn.ico');
const SETUP_CS_PATH = path.join(__dirname, 'LibSetup.cs');

const KEPT_LOCALES = new Set(['en-US.pak', 'vi.pak']);

function pruneElectronBloat(targetDir) {
  const localesDir = path.join(targetDir, 'locales');
  if (fs.existsSync(localesDir)) {
    for (const f of fs.readdirSync(localesDir)) {
      if (!KEPT_LOCALES.has(f)) {
        fs.rmSync(path.join(localesDir, f), { force: true });
      }
    }
  }
  // Keep LICENSE; drop 12 MB Chromium HTML license dump
  fs.rmSync(path.join(targetDir, 'LICENSES.chromium.html'), { force: true });
}

function packZipSync(sourceDir, outZipPath) {
  fs.rmSync(outZipPath, { force: true });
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
    cwd: DESKTOP_DIR,
    stdio: 'inherit',
    env: { ...process.env, LIB_ZIP_SRC: sourceDir, LIB_ZIP_OUT: outZipPath },
  });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`Payload zip failed (${res.status})`);
}

function findCscExe() {
  const windir = process.env.WINDIR || 'C:\\Windows';
  const candidates = [
    path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function buildSingleFileInstaller(targetDir, version) {
  if (process.platform !== 'win32') return;
  const csc = findCscExe();
  if (!csc) throw new Error('.NET Framework csc.exe not found on Windows');

  const tmpDir = path.join(DIST_DIR, '.setup-build');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  const payloadZip = path.join(tmpDir, 'payload.zip');
  const versionTxt = path.join(tmpDir, 'version.txt');
  const patchedCs = path.join(tmpDir, 'LibSetup.cs');

  try {
    console.log('[3/4] Compressing runtime payload for Lib Setup.exe...');
    packZipSync(targetDir, payloadZip);
    fs.writeFileSync(versionTxt, `${version}\n`, 'utf8');

    const parts = version.split('.').map((n) => Number(n) || 0);
    const fourPart = `${parts[0] || 1}.${parts[1] || 0}.${parts[2] || 0}.0`;
    const csSource = fs
      .readFileSync(SETUP_CS_PATH, 'utf8')
      .replace(/AssemblyVersion\("[^"]+"\)/, `AssemblyVersion("${fourPart}")`)
      .replace(/AssemblyFileVersion\("[^"]+"\)/, `AssemblyFileVersion("${fourPart}")`);
    fs.writeFileSync(patchedCs, csSource, 'utf8');

    console.log('[4/4] Compiling native single-file GUI installer (Lib Setup.exe)...');
    fs.rmSync(SETUP_EXE_PATH, { force: true });
    execFileSync(
      csc,
      [
        '/nologo',
        '/optimize+',
        '/target:winexe',
        `/out:${SETUP_EXE_PATH}`,
        `/win32icon:${ICON_PATH}`,
        '/r:System.dll',
        '/r:System.Drawing.dll',
        '/r:System.Windows.Forms.dll',
        '/r:System.IO.Compression.dll',
        '/r:System.IO.Compression.FileSystem.dll',
        `/resource:${payloadZip},LibPayload.zip`,
        `/resource:${versionTxt},LibVersion.txt`,
        patchedCs,
      ],
      { cwd: DESKTOP_DIR, stdio: 'inherit' },
    );

    const setupStat = fs.statSync(SETUP_EXE_PATH);
    console.log(`Built single-file installer: ${SETUP_EXE_PATH} (${(setupStat.size / (1024 * 1024)).toFixed(1)} MB)`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  console.log('[1/4] Generating custom geometric icons...');
  execFileSync(process.execPath, [path.join(__dirname, 'generate-icons.mjs')], {
    cwd: DESKTOP_DIR,
    stdio: 'inherit',
  });

  if (!fs.existsSync(ICON_PATH)) {
    throw new Error(`Icon missing at ${ICON_PATH}`);
  }

  console.log('[2/4] Packaging Lib.exe via @electron/packager...');
  fs.rmSync(TARGET_DIR, { recursive: true, force: true });

  const pkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_DIR, 'package.json'), 'utf8'));

  const appPaths = await packager({
    dir: DESKTOP_DIR,
    out: DIST_DIR,
    name: 'Lib',
    executableName: 'Lib',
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
      /^\/node_modules($|\/)/,
      /^\/scripts($|\/)/,
      /^\/Launch-(?:Learn|Kern|Lib)\.vbs$/,
      /^\/\.gitignore$/,
      /\.log$/,
    ],
    win32metadata: {
      CompanyName: 'Lib',
      FileDescription: 'Lib — Personal Study Library',
      OriginalFilename: 'Lib.exe',
      ProductName: 'Lib',
      InternalName: 'Lib',
    },
  });

  if (!appPaths.length) {
    throw new Error('Packager did not produce an output directory');
  }

  const builtDir = appPaths[0];
  if (path.resolve(builtDir) !== path.resolve(TARGET_DIR)) {
    fs.rmSync(TARGET_DIR, { recursive: true, force: true });
    fs.renameSync(builtDir, TARGET_DIR);
  }

  pruneElectronBloat(TARGET_DIR);

  const exePath = path.join(TARGET_DIR, 'Lib.exe');
  if (!fs.existsSync(exePath)) {
    throw new Error(`Expected executable not found at ${exePath}`);
  }

  buildSingleFileInstaller(TARGET_DIR, pkg.version);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

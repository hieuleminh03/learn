#!/usr/bin/env node
/**
 * Deterministic, zero-Gradle Native Android APK Builder for `com.hieule.learn` (Samsung Galaxy A14 5G).
 *
 * Pipeline:
 *   1. Generate crisp legacy launcher PNGs (mdpi..xxxhdpi) matching the 4-square `learn` mark
 *   2. `aapt2 compile` + `aapt2 link` -> compiled resources + R.java
 *   3. `javac --system none -source 11 -target 11` against `android-36/android.jar`
 *   4. `d8 --release --min-api 26` -> `classes.dex`
 *   5. Merge `classes.dex` into APK preserving uncompressed (`STORED`) `resources.arsc`
 *   6. `zipalign -p -f 4` (aligns `resources.arsc` on 4-byte boundary for Android 11-16)
 *   7. Generate local `android/learn-release.jks` if absent + `apksigner sign` (v1+v2+v3)
 *   8. `apksigner verify` sanity check
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_DIR = __dirname;
const ROOT_DIR = path.resolve(ANDROID_DIR, '..');
const SRC_MAIN = path.join(ANDROID_DIR, 'src', 'main');
const BUILD_DIR = path.join(ANDROID_DIR, 'build');
const DIST_DIR = path.join(ANDROID_DIR, 'dist');

function readArg(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith(`${flag}=`));
  return eq ? eq.slice(flag.length + 1) : null;
}

function semverToVersionCode(version) {
  const m = String(version || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return 10001;
  return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
}

function resolveAppVersion() {
  const fromArg = readArg('--version') || process.env.LIB_APP_VERSION;
  if (fromArg) return fromArg.trim().replace(/^v/i, '');
  try {
    const desktopPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'package.json'), 'utf8'));
    if (desktopPkg?.version) return String(desktopPkg.version).trim();
  } catch {}
  return '1.0.1';
}

const APP_VERSION_NAME = resolveAppVersion();
const APP_VERSION_CODE = Number(readArg('--version-code') || process.env.LIB_VERSION_CODE) || semverToVersionCode(APP_VERSION_NAME);
const OUT_APK = path.resolve(readArg('--out') || path.join(DIST_DIR, 'Lib-A14.apk'));
const KEYSTORE_PATH = path.join(ANDROID_DIR, 'learn-release.jks');
const KEY_ALIAS = 'learn';
const KEY_PASS = process.env.LEARN_KEYSTORE_PASS || 'learn-local-key';

const SDK_ROOT =
  process.env.ANDROID_HOME ||
  process.env.ANDROID_SDK_ROOT ||
  path.join(process.env.LOCALAPPDATA || 'C:\\Users\\hieul\\AppData\\Local', 'Android', 'Sdk');

const JDK_HOME = process.env.JAVA_HOME || 'C:\\Users\\hieul\\.jdks\\ms-25.0.4.1';

function resolvePlatformJar() {
  const preferred = path.join(SDK_ROOT, 'platforms', 'android-36', 'android.jar');
  if (fs.existsSync(preferred)) return preferred;
  const platformsDir = path.join(SDK_ROOT, 'platforms');
  const candidates = fs
    .readdirSync(platformsDir)
    .filter((d) => d.startsWith('android-'))
    .sort((a, b) => Number(b.slice(8)) - Number(a.slice(8)));
  for (const dir of candidates) {
    const jar = path.join(platformsDir, dir, 'android.jar');
    if (fs.existsSync(jar)) return jar;
  }
  throw new Error(`No android.jar found under ${platformsDir}`);
}

function resolveBuildToolsDir() {
  const preferred = path.join(SDK_ROOT, 'build-tools', '36.0.0');
  if (fs.existsSync(preferred)) return preferred;
  const btRoot = path.join(SDK_ROOT, 'build-tools');
  const versions = fs.readdirSync(btRoot).sort().reverse();
  if (!versions.length) throw new Error(`No build-tools found under ${btRoot}`);
  return path.join(btRoot, versions[0]);
}

const PLATFORM_JAR = resolvePlatformJar();
const BUILD_TOOLS = resolveBuildToolsDir();
const isWin = process.platform === 'win32';

const TOOLS = {
  aapt2: path.join(BUILD_TOOLS, isWin ? 'aapt2.exe' : 'aapt2'),
  d8: path.join(BUILD_TOOLS, isWin ? 'd8.bat' : 'd8'),
  zipalign: path.join(BUILD_TOOLS, isWin ? 'zipalign.exe' : 'zipalign'),
  apksigner: path.join(BUILD_TOOLS, isWin ? 'apksigner.bat' : 'apksigner'),
  javac: path.join(JDK_HOME, 'bin', isWin ? 'javac.exe' : 'javac'),
  keytool: path.join(JDK_HOME, 'bin', isWin ? 'keytool.exe' : 'keytool'),
};

for (const [name, bin] of Object.entries(TOOLS)) {
  if (!fs.existsSync(bin)) {
    throw new Error(`Missing required tool [${name}]: ${bin}`);
  }
}

const TOOL_ENV = {
  ...process.env,
  JAVA_HOME: JDK_HOME,
  PATH: `${path.join(JDK_HOME, 'bin')}${path.delimiter}${process.env.PATH || ''}`,
};

function quoteWinArg(arg) {
  if (!/[ \t"&()<>^|]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

function runTool(bin, args, label) {
  let res;
  if (isWin && bin.toLowerCase().endsWith('.bat')) {
    const cmdLine = `"${quoteWinArg(bin)} ${args.map(quoteWinArg).join(' ')}"`;
    res = spawnSync('cmd.exe', ['/d', '/s', '/c', cmdLine], {
      env: TOOL_ENV,
      encoding: 'utf8',
      windowsVerbatimArguments: true,
    });
  } else {
    res = spawnSync(bin, args, { env: TOOL_ENV, encoding: 'utf8' });
  }
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(
      `[${label}] failed (exit ${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
    );
  }
  return res.stdout;
}

// ---------- CRC32 & Pure-Node PNG / ZIP Utilities ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function insideRoundedRect(x, y, x0, y0, w, h, r) {
  if (x < x0 || x > x0 + w || y < y0 || y > y0 + h) return false;
  const cx = Math.max(x0 + r, Math.min(x, x0 + w - r));
  const cy = Math.max(y0 + r, Math.min(y, y0 + h - r));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

/**
 * Renders crisp 4x-supersampled launcher PNG matching the `lib` Spines mark:
 * Background `#0d0e10`, two upright `#f2f4f7` spines + leaning `#6ea1ff` spine.
 */
function renderLauncherPng(size, roundShape) {
  const rgba = Buffer.alloc(size * size * 4);
  const bg = [0x0d, 0x0e, 0x10];
  const fg = [0xf2, 0xf4, 0xf7];
  const accent = [0x6e, 0xa1, 0xff];
  const cos12 = Math.cos((12 * Math.PI) / 180);
  const sin12 = Math.sin((12 * Math.PI) / 180);

  const outerRadius = roundShape ? size * 0.5 : size * 0.235;
  const pad = size * 0.04;

  const samples = [-0.375, -0.125, 0.125, 0.375];
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;

      for (const sy of samples) {
        for (const sx of samples) {
          const x = px + 0.5 + sx;
          const y = py + 0.5 + sy;
          const inOuter = roundShape
            ? (x - size / 2) ** 2 + (y - size / 2) ** 2 <= (size / 2 - pad * 0.5) ** 2
            : insideRoundedRect(x, y, pad, pad, size - pad * 2, size - pad * 2, outerRadius);
          if (!inOuter) continue;

          // Map to 32x32 Spines coordinate grid
          const u = (x / size) * 32;
          const v = (y / size) * 32;

          let col = bg;
          if (
            insideRoundedRect(u, v, 6.5, 7.0, 3.8, 18.0, 1.1) ||
            insideRoundedRect(u, v, 12.1, 8.5, 3.8, 16.5, 1.1)
          ) {
            col = fg;
          } else {
            const dx = u - 17.8;
            const dy = v - 25.0;
            const ru = dx * cos12 + dy * sin12 + 17.8;
            const rv = -dx * sin12 + dy * cos12 + 25.0;
            if (insideRoundedRect(ru, rv, 17.8, 8.5, 3.8, 16.5, 1.1)) {
              col = accent;
            }
          }
          rSum += col[0];
          gSum += col[1];
          bSum += col[2];
          aSum += 255;
        }
      }

      const idx = (py * size + px) * 4;
      if (aSum > 0) {
        const hits = aSum / 255;
        rgba[idx] = Math.round(rSum / hits);
        rgba[idx + 1] = Math.round(gSum / hits);
        rgba[idx + 2] = Math.round(bSum / hits);
        rgba[idx + 3] = Math.round(aSum / 16);
      }
    }
  }
  return encodeRgbaPng(size, size, rgba);
}

/**
 * Reads an existing ZIP/APK (`aapt2 link` output), preserves every entry's exact compression
 * (`STORED` for `resources.arsc` & PNGs, `DEFLATED` for XMLs), and appends additional entries
 * (such as `classes.dex`).
 */
function mergeEntriesIntoZip(baseZipBuf, extraEntries) {
  // Locate End of Central Directory (EOCD: 0x06054b50)
  let eocdOffset = -1;
  for (let i = baseZipBuf.length - 22; i >= Math.max(0, baseZipBuf.length - 65557); i--) {
    if (baseZipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid base APK ZIP (EOCD not found)');

  const entryCount = baseZipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = baseZipBuf.readUInt32LE(eocdOffset + 16);

  const items = [];
  let ptr = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (baseZipBuf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error(`Corrupt Central Directory entry at offset ${ptr}`);
    }
    const method = baseZipBuf.readUInt16LE(ptr + 10);
    const crc = baseZipBuf.readUInt32LE(ptr + 16);
    const compSize = baseZipBuf.readUInt32LE(ptr + 20);
    const uncompSize = baseZipBuf.readUInt32LE(ptr + 24);
    const nameLen = baseZipBuf.readUInt16LE(ptr + 28);
    const extraLen = baseZipBuf.readUInt16LE(ptr + 30);
    const commentLen = baseZipBuf.readUInt16LE(ptr + 32);
    const localHeaderOffset = baseZipBuf.readUInt32LE(ptr + 42);
    const name = baseZipBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');

    const lNameLen = baseZipBuf.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = baseZipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const rawCompressed = baseZipBuf.subarray(dataStart, dataStart + compSize);

    items.push({ name, method, crc, compSize, uncompSize, rawCompressed });
    ptr += 46 + nameLen + extraLen + commentLen;
  }

  for (const extra of extraEntries) {
    const uncompSize = extra.data.length;
    const crc = crc32(extra.data);
    const rawCompressed = extra.store ? extra.data : zlib.deflateRawSync(extra.data, { level: 9 });
    const method = extra.store ? 0 : 8;
    items.push({
      name: extra.name,
      method,
      crc,
      compSize: rawCompressed.length,
      uncompSize,
      rawCompressed,
    });
  }

  const localChunks = [];
  const cdChunks = [];
  let offset = 0;

  for (const item of items) {
    const nameBuf = Buffer.from(item.name, 'utf8');
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0, 6); // flags (no data descriptor)
    lfh.writeUInt16LE(item.method, 8);
    lfh.writeUInt16LE(0, 10); // mod time (deterministic 1980-01-01)
    lfh.writeUInt16LE(0x0021, 12); // mod date
    lfh.writeUInt32LE(item.crc, 14);
    lfh.writeUInt32LE(item.compSize, 18);
    lfh.writeUInt32LE(item.uncompSize, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    nameBuf.copy(lfh, 30);

    const cdfh = Buffer.alloc(46 + nameBuf.length);
    cdfh.writeUInt32LE(0x02014b50, 0);
    cdfh.writeUInt16LE(20, 4); // version made by
    cdfh.writeUInt16LE(20, 6); // version needed
    cdfh.writeUInt16LE(0, 8);
    cdfh.writeUInt16LE(item.method, 10);
    cdfh.writeUInt16LE(0, 12);
    cdfh.writeUInt16LE(0x0021, 14);
    cdfh.writeUInt32LE(item.crc, 16);
    cdfh.writeUInt32LE(item.compSize, 20);
    cdfh.writeUInt32LE(item.uncompSize, 24);
    cdfh.writeUInt16LE(nameBuf.length, 28);
    cdfh.writeUInt16LE(0, 30);
    cdfh.writeUInt16LE(0, 32);
    cdfh.writeUInt16LE(0, 34);
    cdfh.writeUInt16LE(0, 36);
    cdfh.writeUInt32LE(0, 38);
    cdfh.writeUInt32LE(offset, 42);
    nameBuf.copy(cdfh, 46);

    localChunks.push(lfh, item.rawCompressed);
    cdChunks.push(cdfh);
    offset += lfh.length + item.rawCompressed.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(items.length, 8);
  eocd.writeUInt16LE(items.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

function walkFiles(dir, ext) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, ext));
    else if (!ext || entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

// ---------- Main Build Flow ----------

const t0 = Date.now();
console.log('Building Learn Android Companion APK (Samsung Galaxy A14 5G)...');

fs.rmSync(BUILD_DIR, { recursive: true, force: true });
fs.mkdirSync(BUILD_DIR, { recursive: true });
fs.mkdirSync(DIST_DIR, { recursive: true });
fs.mkdirSync(path.dirname(OUT_APK), { recursive: true });

// 1. Generate legacy launcher PNGs (mdpi..xxxhdpi)
const genResDir = path.join(BUILD_DIR, 'generated-res');
const densities = [
  ['mipmap-mdpi', 48],
  ['mipmap-hdpi', 72],
  ['mipmap-xhdpi', 96],
  ['mipmap-xxhdpi', 144],
  ['mipmap-xxxhdpi', 192],
];
for (const [folder, px] of densities) {
  const dir = path.join(genResDir, folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ic_launcher.png'), renderLauncherPng(px, false));
  fs.writeFileSync(path.join(dir, 'ic_launcher_round.png'), renderLauncherPng(px, true));
}

// 2. aapt2 compile + link
const resZip = path.join(BUILD_DIR, 'res.zip');
const genResZip = path.join(BUILD_DIR, 'gen-res.zip');
const linkedResApk = path.join(BUILD_DIR, 'linked-res.apk');
const rJavaDir = path.join(BUILD_DIR, 'gen');
fs.mkdirSync(rJavaDir, { recursive: true });

runTool(TOOLS.aapt2, ['compile', '--dir', path.join(SRC_MAIN, 'res'), '-o', resZip], 'aapt2 compile res');
runTool(TOOLS.aapt2, ['compile', '--dir', genResDir, '-o', genResZip], 'aapt2 compile icons');
runTool(
  TOOLS.aapt2,
  [
    'link',
    '-o',
    linkedResApk,
    '-I',
    PLATFORM_JAR,
    '--manifest',
    path.join(SRC_MAIN, 'AndroidManifest.xml'),
    '--java',
    rJavaDir,
    '--min-sdk-version',
    '26',
    '--target-sdk-version',
    '36',
    '--version-code',
    String(APP_VERSION_CODE),
    '--version-name',
    APP_VERSION_NAME,
    '--auto-add-overlay',
    resZip,
    genResZip,
  ],
  'aapt2 link',
);

// 3. javac -> Java 11 bytecode against android.jar
const classesDir = path.join(BUILD_DIR, 'classes');
fs.mkdirSync(classesDir, { recursive: true });
const javaSources = [
  ...walkFiles(path.join(SRC_MAIN, 'java'), '.java'),
  ...walkFiles(rJavaDir, '.java'),
];
runTool(
  TOOLS.javac,
  [
    '--release',
    '11',
    '-encoding',
    'UTF-8',
    '-classpath',
    PLATFORM_JAR,
    '-d',
    classesDir,
    ...javaSources,
  ],
  'javac',
);

// 4. d8 -> classes.dex
const dexDir = path.join(BUILD_DIR, 'dex');
fs.mkdirSync(dexDir, { recursive: true });
const classFiles = walkFiles(classesDir, '.class');
runTool(
  TOOLS.d8,
  ['--release', '--min-api', '26', '--lib', PLATFORM_JAR, '--output', dexDir, ...classFiles],
  'd8',
);

const dexPath = path.join(dexDir, 'classes.dex');
if (!fs.existsSync(dexPath)) {
  throw new Error('d8 did not produce classes.dex');
}

// 5. Merge classes.dex (STORED for zero-copy ART mmap on Android 14-16) + STORED resources.arsc
const unsignedApk = path.join(BUILD_DIR, 'unsigned.apk');
const mergedZip = mergeEntriesIntoZip(fs.readFileSync(linkedResApk), [
  { name: 'classes.dex', data: fs.readFileSync(dexPath), store: true },
]);
fs.writeFileSync(unsignedApk, mergedZip);

// 6. zipalign -p -f 4
const alignedApk = path.join(BUILD_DIR, 'aligned.apk');
runTool(TOOLS.zipalign, ['-p', '-f', '4', unsignedApk, alignedApk], 'zipalign');
runTool(TOOLS.zipalign, ['-c', '4', alignedApk], 'zipalign check');

// 7. Ensure reusable local keystore exists & sign APK (v1 + v2 + v3)
if (!fs.existsSync(KEYSTORE_PATH)) {
  console.log('Generating reusable local keystore android/learn-release.jks...');
  runTool(
    TOOLS.keytool,
    [
      '-genkeypair',
      '-noprompt',
      '-keystore',
      KEYSTORE_PATH,
      '-storetype',
      'PKCS12',
      '-alias',
      KEY_ALIAS,
      '-keyalg',
      'RSA',
      '-keysize',
      '2048',
      '-validity',
      '10000',
      '-storepass',
      KEY_PASS,
      '-keypass',
      KEY_PASS,
      '-dname',
      'CN=Learn Companion, OU=Study, O=Hieu Le, L=Ho Chi Minh, C=VN',
    ],
    'keytool',
  );
}

runTool(
  TOOLS.apksigner,
  [
    'sign',
    '--ks',
    KEYSTORE_PATH,
    '--ks-key-alias',
    KEY_ALIAS,
    '--ks-pass',
    `pass:${KEY_PASS}`,
    '--key-pass',
    `pass:${KEY_PASS}`,
    '--v1-signing-enabled',
    'true',
    '--v2-signing-enabled',
    'true',
    '--v3-signing-enabled',
    'true',
    '--v4-signing-enabled',
    'false',
    '--out',
    OUT_APK,
    alignedApk,
  ],
  'apksigner sign',
);

// 8. Verify signature
runTool(TOOLS.apksigner, ['verify', '--verbose', OUT_APK], 'apksigner verify');

const stat = fs.statSync(OUT_APK);
const kb = (stat.size / 1024).toFixed(1);
console.log(`Built & verified ${OUT_APK} v${APP_VERSION_NAME} (code ${APP_VERSION_CODE}, ${kb} KB) in ${((Date.now() - t0) / 1000).toFixed(2)}s`);

/**
 * Programmatic icon generator for Lib Desktop & Web PWA (zero native dependencies).
 * Matches the `lib` Spines mark from `public/icons/icon.svg`:
 * dark graphite tile (#0d0e10), subtle hairline border (#262930),
 * two upright off-white book spines (#f2f4f7) + one leaning accent spine (#6ea1ff, +12deg).
 *
 * Outputs:
 *   - desktop/assets/learn.ico (multi-size: 16, 32, 48, 256 px PNG-in-ICO)
 *   - desktop/assets/icon-256.png
 *   - desktop/assets/tray-32.png
 *   - desktop/assets/tray-16.png
 *   - public/icons/{favicon.ico,icon-192.png,icon-512.png,icon-maskable-512.png}
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, '../assets');

const COLORS = {
  bg: [0x0d, 0x0e, 0x10, 0xff],        // #0d0e10 deep graphite
  border: [0x26, 0x29, 0x30, 0xff],    // #262930 crisp subtle hairline
  fg: [0xf2, 0xf4, 0xf7, 0xff],        // #f2f4f7 off-white upright spines
  accent: [0x6e, 0xa1, 0xff, 0xff],    // #6ea1ff disciplined accent (leaning spine)
  transparent: [0x00, 0x00, 0x00, 0x00],
};

// CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Signed distance to a rounded rectangle centered at (cx, cy) with half-extents (hx, hy) and corner radius r.
 */
function sdRoundedBox(px, py, cx, cy, hx, hy, r) {
  const dx = Math.abs(px - cx) - hx + r;
  const dy = Math.abs(py - cy) - hy + r;
  const out = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return out + inside - r;
}

function blendOver(dst, src, alphaScale = 1) {
  const sa = (src[3] / 255) * alphaScale;
  if (sa <= 0) return dst;
  const da = dst[3] / 255;
  const oa = sa + da * (1 - sa);
  if (oa <= 0) return [0, 0, 0, 0];
  return [
    Math.round((src[0] * sa + dst[0] * da * (1 - sa)) / oa),
    Math.round((src[1] * sa + dst[1] * da * (1 - sa)) / oa),
    Math.round((src[2] * sa + dst[2] * da * (1 - sa)) / oa),
    Math.round(oa * 255),
  ];
}

const COS12 = Math.cos((12 * Math.PI) / 180);
const SIN12 = Math.sin((12 * Math.PI) / 180);

/**
 * Render the `lib` Spines icon at `size x size` RGBA with 4x4 supersampling for crisp edges.
 * Matches `public/icons/icon.svg` on a 32x32 design grid.
 */
function renderIconRGBA(size, { trayMode = false, maskable = false } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = size <= 48 ? 4 : 2;
  const scale = maskable ? 0.78 : trayMode ? 1.04 : 1.0;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0;
      const samples = ss * ss;

      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = x + (sx + 0.5) / ss;
          const py = y + (sy + 0.5) / ss;

          // Map pixel to 32x32 design coordinates
          const uRaw = (px / size) * 32;
          const vRaw = (py / size) * 32;
          const u = 16 + (uRaw - 16) / scale;
          const v = 16 + (vRaw - 16) / scale;

          let col = [0, 0, 0, 0];

          if (maskable) {
            col = COLORS.bg.slice();
          } else {
            const dTile = sdRoundedBox(uRaw, vRaw, 16, 16, 15.5, 15.5, 7.5);
            if (dTile <= 0) {
              col = COLORS.bg.slice();
              if (dTile >= -1.0) {
                col = blendOver(col, COLORS.border, 0.92);
              }
            }
          }

          if (col[3] > 0) {
            // Spine 1: (6.5, 7, 3.8, 18, rx=1.1)
            const d1 = sdRoundedBox(u, v, 8.4, 16.0, 1.9, 9.0, 1.1);
            // Spine 2: (12.1, 8.5, 3.8, 16.5, rx=1.1)
            const d2 = sdRoundedBox(u, v, 14.0, 16.75, 1.9, 8.25, 1.1);
            // Spine 3: (17.8, 8.5, 3.8, 16.5, rx=1.1) rotated +12deg around (17.8, 25)
            const dx = u - 17.8;
            const dy = v - 25.0;
            const ru = dx * COS12 + dy * SIN12 + 17.8;
            const rv = -dx * SIN12 + dy * COS12 + 25.0;
            const d3 = sdRoundedBox(ru, rv, 19.7, 16.75, 1.9, 8.25, 1.1);

            if (d1 <= 0 || d2 <= 0) {
              col = blendOver(col, COLORS.fg, 1);
            } else if (d3 <= 0) {
              col = blendOver(col, COLORS.accent, 1);
            }
          }

          const a = col[3] / 255;
          rAcc += col[0] * a;
          gAcc += col[1] * a;
          bAcc += col[2] * a;
          aAcc += a;
        }
      }

      const idx = (y * size + x) * 4;
      const alpha = aAcc / samples;
      if (alpha > 0) {
        rgba[idx] = Math.min(255, Math.round(rAcc / aAcc));
        rgba[idx + 1] = Math.min(255, Math.round(gAcc / aAcc));
        rgba[idx + 2] = Math.min(255, Math.round(bAcc / aAcc));
        rgba[idx + 3] = Math.min(255, Math.round(alpha * 255));
      }
    }
  }

  return rgba;
}

/**
 * Pack an array of `{ size, png }` into a standard Windows `.ico` container.
 * Uses PNG-compressed ICO entries (natively supported on Windows Vista through Windows 11).
 */
function encodeICO(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);              // reserved
  header.writeUInt16LE(1, 2);              // type = 1 (ICO)
  header.writeUInt16LE(entries.length, 4); // count

  const dirSize = entries.length * 16;
  const dir = Buffer.alloc(dirSize);
  let offset = 6 + dirSize;

  entries.forEach((entry, i) => {
    const pos = i * 16;
    const dim = entry.size >= 256 ? 0 : entry.size;
    dir[pos] = dim;                        // width
    dir[pos + 1] = dim;                    // height
    dir[pos + 2] = 0;                      // color palette
    dir[pos + 3] = 0;                      // reserved
    dir.writeUInt16LE(1, pos + 4);         // color planes
    dir.writeUInt16LE(32, pos + 6);        // bits per pixel
    dir.writeUInt32LE(entry.png.length, pos + 8); // size
    dir.writeUInt32LE(offset, pos + 12);   // offset
    offset += entry.png.length;
  });

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

function main() {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  const sizes = [16, 32, 48, 256];
  const icoEntries = sizes.map((size) => {
    const rgba = renderIconRGBA(size);
    const png = encodePNG(size, size, rgba);
    return { size, png };
  });

  const icoBuf = encodeICO(icoEntries);
  const icoPath = path.join(ASSETS_DIR, 'learn.ico');
  fs.writeFileSync(icoPath, icoBuf);

  const icon256 = icoEntries.find((e) => e.size === 256).png;
  fs.writeFileSync(path.join(ASSETS_DIR, 'icon-256.png'), icon256);

  const tray32 = encodePNG(32, 32, renderIconRGBA(32, { trayMode: true }));
  fs.writeFileSync(path.join(ASSETS_DIR, 'tray-32.png'), tray32);

  const tray16 = encodePNG(16, 16, renderIconRGBA(16, { trayMode: true }));
  fs.writeFileSync(path.join(ASSETS_DIR, 'tray-16.png'), tray16);

  // Also sync public/icons/ PWA PNGs & favicon.ico from the exact same Spines geometry
  const publicIconsDir = path.resolve(__dirname, '..', '..', 'public', 'icons');
  if (fs.existsSync(publicIconsDir)) {
    fs.writeFileSync(path.join(publicIconsDir, 'favicon.ico'), icoBuf);
    fs.writeFileSync(path.join(publicIconsDir, 'icon-192.png'), encodePNG(192, 192, renderIconRGBA(192)));
    fs.writeFileSync(path.join(publicIconsDir, 'icon-512.png'), encodePNG(512, 512, renderIconRGBA(512)));
    fs.writeFileSync(path.join(publicIconsDir, 'icon-maskable-512.png'), encodePNG(512, 512, renderIconRGBA(512, { maskable: true })));
  }

  console.log(
    `Generated icons in ${ASSETS_DIR}: learn.ico (${icoBuf.length} B), icon-256.png (${icon256.length} B), tray-32.png (${tray32.length} B), tray-16.png (${tray16.length} B)`
  );
}

main();

/**
 * Programmatic icon generator for Learn Desktop (zero native dependencies).
 * Matches the 4-square `.wordmark-mark` from `src/layouts/AppShell.astro`:
 * dark graphite tile (#0d0e10), subtle hairline border (#23252a),
 * 3 off-white squares (#f2f4f7) + 1 accent bottom-right square (#6ea1ff).
 *
 * Outputs:
 *   - desktop/assets/learn.ico (multi-size: 16, 32, 48, 256 px PNG-in-ICO)
 *   - desktop/assets/icon-256.png
 *   - desktop/assets/tray-32.png
 *   - desktop/assets/tray-16.png
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, '../assets');

const COLORS = {
  bg: [0x0d, 0x0e, 0x10, 0xff],        // #0d0e10 deep graphite
  border: [0x2a, 0x2d, 0x34, 0xff],    // #2a2d34 crisp subtle hairline
  fg: [0xf2, 0xf4, 0xf7, 0xff],        // #f2f4f7 off-white square
  accent: [0x6e, 0xa1, 0xff, 0xff],    // #6ea1ff disciplined accent (bottom-right)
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

/**
 * Render the Learn app icon at `size x size` RGBA with 4x4 supersampling for crisp edges.
 * If `trayMode` is true, uses slightly larger squares so 16px/32px tray icons stay super legible.
 */
function renderIconRGBA(size, { trayMode = false } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = size <= 48 ? 4 : 2;

  // Pixel-aligned geometry for tiny 16px & 32px icons ensures razor-sharp non-blurry squares
  const isSmall = size <= 32;

  const pad = trayMode ? size * 0.04 : size * 0.06;
  const tileSize = size - pad * 2;
  const cx = size / 2;
  const cy = size / 2;
  const halfTile = tileSize / 2;
  const cornerR = Math.max(2, tileSize * 0.21);
  const borderW = Math.max(1, size * 0.024);

  // 2x2 mark geometry (matches AppShell `.wordmark-mark`: square : gap = 5 : 2)
  let sq, gap;
  if (size === 16) {
    sq = 4;
    gap = 2;
  } else if (size === 32) {
    sq = 8;
    gap = 3;
  } else if (size === 48) {
    sq = 12;
    gap = 5;
  } else {
    sq = Math.round(tileSize * (trayMode ? 0.27 : 0.255));
    gap = Math.round(sq * 0.36);
  }

  const totalMark = sq * 2 + gap;
  const startX = Math.round((size - totalMark) / 2);
  const startY = Math.round((size - totalMark) / 2);
  const sqRadius = isSmall ? 0.4 : Math.max(1.5, sq * 0.11);

  const squares = [
    { x: startX, y: startY, color: COLORS.fg },
    { x: startX + sq + gap, y: startY, color: COLORS.fg },
    { x: startX, y: startY + sq + gap, color: COLORS.fg },
    { x: startX + sq + gap, y: startY + sq + gap, color: COLORS.accent },
  ];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0;
      const samples = ss * ss;

      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = x + (sx + 0.5) / ss;
          const py = y + (sy + 0.5) / ss;

          let col = [0, 0, 0, 0];

          const dTile = sdRoundedBox(px, py, cx, cy, halfTile, halfTile, cornerR);
          if (dTile <= 0) {
            col = COLORS.bg.slice();
            if (dTile >= -borderW) {
              col = blendOver(col, COLORS.border, 0.9);
            }
          }

          for (const s of squares) {
            const scx = s.x + sq / 2;
            const scy = s.y + sq / 2;
            const dSq = sdRoundedBox(px, py, scx, scy, sq / 2, sq / 2, sqRadius);
            if (dSq <= 0) {
              col = blendOver(col, s.color, 1);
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

  console.log(
    `Generated icons in ${ASSETS_DIR}: learn.ico (${icoBuf.length} B), icon-256.png (${icon256.length} B), tray-32.png (${tray32.length} B), tray-16.png (${tray16.length} B)`
  );
}

main();

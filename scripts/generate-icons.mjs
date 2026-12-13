/**
 * Generates the app icon set from a single vector definition.
 *
 * Run: node scripts/generate-icons.mjs
 *
 * The icons are committed to the repo so that a plain `cargo build` works with
 * no Node tooling. Regenerate only when the mark itself changes.
 *
 * "Calm Paper" mark: a parchment page, a terracotta spine, and four rules of
 * text — recognisable down to 32x32 without relying on colour alone.
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'icons');

const PAPER = [250, 247, 240];
const SPINE = [194, 96, 31];
const RULE = [120, 110, 96];

const SIZES = [
  { px: 32, name: '32x32.png' },
  { px: 128, name: '128x128.png' },
  { px: 256, name: '128x128@2x.png' },
  { px: 256, name: 'icon.png' },
  { px: 512, name: 'icon-512.png' },
];

/** Returns an RGBA raster of the mark at `px` square. */
function rasterise(px) {
  // RGBA, 4 bytes per pixel.
  const buf = Buffer.alloc(px * px * 4);
  const pad = Math.round(px * 0.18);
  const spineW = Math.round(px * 0.09);
  const ruleH = Math.round(px * 0.045);
  const ruleX = pad + Math.round(px * 0.14);
  const ruleW = px - 2 * pad - Math.round(px * 0.14);
  const shortRuleW = Math.round(ruleW * 0.55);
  const ruleTop = pad + Math.round(px * 0.16);
  const ruleGap = Math.round(px * 0.16);

  const rects = [{ x: pad, y: pad, w: spineW, h: px - 2 * pad, colour: SPINE }];
  for (let i = 0; i < 4; i++) {
    rects.push({
      x: ruleX,
      y: ruleTop + i * ruleGap,
      w: i === 3 ? shortRuleW : ruleW,
      h: ruleH,
      colour: RULE,
    });
  }

  for (let y = 0; y < px; y++) {
    for (let x = 0; x < px; x++) {
      const i = (y * px + x) * 4;
      let colour = PAPER;
      for (const r of rects) {
        if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) {
          colour = r.colour;
          break;
        }
      }
      buf[i] = colour[0];
      buf[i + 1] = colour[1];
      buf[i + 2] = colour[2];
      buf[i + 3] = 255;
    }
  }
  return buf;
}

/** CRC-32, as required by the PNG chunk format. */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(px, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(px, 0);
  ihdr.writeUInt32BE(px, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  // Each scanline is prefixed with filter byte 0 (None).
  const raw = Buffer.alloc(px * (px * 4 + 1));
  for (let y = 0; y < px; y++) {
    const src = y * px * 4;
    const dst = y * (px * 4 + 1);
    raw[dst] = 0;
    rgba.copy(raw, dst + 1, src, src + px * 4);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Packs PNGs into a Windows .ico.
 *
 * Uses PNG-compressed entries, which the Windows resource loader has accepted
 * since Vista — sufficient for `tauri-build`'s winres step.
 */
function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);

  const dir = Buffer.alloc(16 * images.length);
  let offset = header.length + dir.length;

  images.forEach((img, i) => {
    const e = i * 16;
    // 256 is encoded as 0 in the ICO directory.
    dir[e] = img.px >= 256 ? 0 : img.px;
    dir[e + 1] = img.px >= 256 ? 0 : img.px;
    dir[e + 2] = 0; // palette size
    dir[e + 3] = 0; // reserved
    dir.writeUInt16LE(1, e + 4); // colour planes
    dir.writeUInt16LE(32, e + 6); // bits per pixel
    dir.writeUInt32LE(img.data.length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += img.data.length;
  });

  return Buffer.concat([header, dir, ...images.map((i) => i.data)]);
}

mkdirSync(OUT_DIR, { recursive: true });

const encoded = new Map();
for (const { px, name } of SIZES) {
  if (!encoded.has(px)) {
    encoded.set(px, encodePng(px, rasterise(px)));
  }
  writeFileSync(join(OUT_DIR, name), encoded.get(px));
}

const ico = encodeIco([
  { px: 32, data: encoded.get(32) },
  { px: 128, data: encoded.get(128) },
  { px: 256, data: encoded.get(256) },
]);
writeFileSync(join(OUT_DIR, 'icon.ico'), ico);

/**
 * Packs PNGs into a macOS .icns.
 *
 * Uses the modern PNG-backed OSType entries rather than legacy JPEG/ARGB ones,
 * which are what current tooling emits.
 */
function encodeIcns(entries) {
  const blocks = entries.map(({ type, data }) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length + 8);
    return Buffer.concat([Buffer.from(type, 'ascii'), len, data]);
  });
  const body = Buffer.concat(blocks);
  const header = Buffer.concat([Buffer.from('icns', 'ascii'), Buffer.alloc(4)]);
  header.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([header, body]);
}

writeFileSync(
  join(OUT_DIR, 'icon.icns'),
  encodeIcns([
    { type: 'ic07', data: encoded.get(128) }, // 128x128
    { type: 'ic08', data: encoded.get(256) }, // 256x256
    { type: 'ic09', data: encoded.get(512) }, // 512x512
  ]),
);

console.log(`Wrote ${SIZES.length} PNGs + icon.ico + icon.icns to ${OUT_DIR}`);

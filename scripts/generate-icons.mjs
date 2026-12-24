import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = join(__dirname, '..', 'icons');
const SIZES = [16, 32, 48, 128];

// CRC32 lookup table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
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

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  let t = lenSq > 0 ? (wx * vx + wy * vy) / lenSq : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * vx;
  const cy = ay + t * vy;
  return Math.hypot(px - cx, py - cy);
}

function insideRoundedRect(x, y, cx, cy, halfW, halfH, r) {
  const dx = Math.abs(x - cx) - (halfW - r);
  const dy = Math.abs(y - cy) - (halfH - r);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) <= r;
}

function insideBell(u, v) {
  // Normalized coordinates in [0, 1] x [0, 1]
  // Top knob
  if (Math.hypot(u - 0.5, v - 0.19) <= 0.055) return true;

  // Dome (semicircle from v=0.22 to v=0.41)
  if (v >= 0.22 && v <= 0.42 && Math.hypot(u - 0.5, v - 0.41) <= 0.19) return true;

  // Flaring bell body from v=0.41 down to v=0.66
  if (v >= 0.41 && v <= 0.66) {
    const t = (v - 0.41) / 0.25;
    const halfWidth = 0.19 + t * t * 0.10;
    if (Math.abs(u - 0.5) <= halfWidth) return true;
  }

  // Brim rounded bar around v=0.66..0.72
  if (insideRoundedRect(u, v, 0.5, 0.68, 0.32, 0.045, 0.042)) return true;

  // Clapper at bottom
  if (v >= 0.72 && Math.hypot(u - 0.5, v - 0.76) <= 0.085) return true;

  return false;
}

// Blend src onto dst using straight alpha
function blend(dst, r, g, b, a) {
  const inv = 1 - a;
  dst[0] = r * a + dst[0] * inv;
  dst[1] = g * a + dst[1] * inv;
  dst[2] = b * a + dst[2] * inv;
  dst[3] = a + dst[3] * inv;
}

function samplePixel(u, v) {
  const out = [0, 0, 0, 0];

  // Outer rounded-square badge
  const inBadge = insideRoundedRect(u, v, 0.5, 0.5, 0.48, 0.48, 0.22);
  if (!inBadge) return out;

  // Subtle vertical gradient from #FF5A1F to #E83C00
  const bgR = 255 - v * 20;
  const bgG = 86 - v * 28;
  const bgB = 18 - v * 18;
  blend(out, bgR, bgG, bgB, 1.0);

  // Subtle inner top highlight glow
  const glow = Math.max(0, 1 - Math.hypot(u - 0.5, v - 0.18) * 1.45) * 0.16;
  if (glow > 0) blend(out, 255, 255, 255, glow);

  // White bell shape
  if (insideBell(u, v)) {
    blend(out, 255, 255, 255, 1.0);
  }

  // Diagonal mute slash: cutout halo matching background, then crisp white stroke
  const slashDist = distToSegment(u, v, 0.20, 0.20, 0.80, 0.80);
  if (slashDist <= 0.088) {
    blend(out, bgR, bgG, bgB, 1.0);
  }
  if (slashDist <= 0.046) {
    blend(out, 255, 255, 255, 1.0);
  }

  return out;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const sub = size <= 32 ? 4 : 3;
  const invSubSq = 1 / (sub * sub);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;

      for (let sy = 0; sy < sub; sy++) {
        const v = (y + (sy + 0.5) / sub) / size;
        for (let sx = 0; sx < sub; sx++) {
          const u = (x + (sx + 0.5) / sub) / size;
          const [r, g, b, a] = samplePixel(u, v);
          // Premultiply for accurate alpha averaging
          rSum += r * a;
          gSum += g * a;
          bSum += b * a;
          aSum += a;
        }
      }

      const avgA = aSum * invSubSq;
      const idx = (y * size + x) * 4;
      if (avgA > 0) {
        rgba[idx] = Math.round(Math.min(255, Math.max(0, rSum / aSum)));
        rgba[idx + 1] = Math.round(Math.min(255, Math.max(0, gSum / aSum)));
        rgba[idx + 2] = Math.round(Math.min(255, Math.max(0, bSum / aSum)));
        rgba[idx + 3] = Math.round(Math.min(255, Math.max(0, avgA * 255)));
      }
    }
  }

  return encodePng(size, size, rgba);
}

mkdirSync(ICONS_DIR, { recursive: true });
for (const size of SIZES) {
  const png = renderIcon(size);
  const outPath = join(ICONS_DIR, `icon${size}.png`);
  writeFileSync(outPath, png);
  console.log(`Generated ${outPath} (${png.length} bytes)`);
}

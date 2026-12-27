import { writeFileSync, mkdirSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const assetsDir = resolve(__dirname, "../extension/assets");
mkdirSync(assetsDir, { recursive: true });

// CRC32 table for valid PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  const crcInput = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter: None
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }

  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function blendPixel(buf, idx, r, g, b, a) {
  if (a <= 0) return;
  const srcA = Math.min(1, Math.max(0, a));
  const dstA = buf[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * srcA + buf[idx] * dstA * (1 - srcA)) / outA);
  buf[idx + 1] = Math.round((g * srcA + buf[idx + 1] * dstA * (1 - srcA)) / outA);
  buf[idx + 2] = Math.round((b * srcA + buf[idx + 2] * dstA * (1 - srcA)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 1.25 / size;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      // Normalized [0, 1] space
      const x = (px + 0.5) / size;
      const y = (py + 0.5) / size;
      const idx = (py * size + px) * 4;

      // Rounded square SDF
      const pad = 0.06;
      const radius = 0.22;
      const cx = Math.abs(x - 0.5) - (0.5 - pad - radius);
      const cy = Math.abs(y - 0.5) - (0.5 - pad - radius);
      const outerDist =
        Math.hypot(Math.max(cx, 0), Math.max(cy, 0)) +
        Math.min(Math.max(cx, cy), 0) -
        radius;

      const bgAlpha = 1 - smoothstep(-aa, aa, outerDist);
      if (bgAlpha > 0) {
        // Rich dark slate background gradient
        const grad = (x * 0.4 + y * 0.6);
        const bgR = lerp(15, 24, grad);
        const bgG = lerp(23, 35, grad);
        const bgB = lerp(42, 62, grad);
        blendPixel(rgba, idx, bgR, bgG, bgB, bgAlpha);

        // Subtle top-inner rim highlight
        const borderAlpha =
          (1 - smoothstep(0, aa * 1.5, Math.abs(outerDist + 0.015))) * 0.28;
        blendPixel(rgba, idx, 148, 163, 184, borderAlpha);
      }

      // Git commit graph / LeetCode checkmark mark
      const strokeW = size <= 20 ? 0.075 : 0.055;

      // Vertical commit stem on left: (0.31, 0.25) -> (0.31, 0.75)
      const dStem = distToSegment(x, y, 0.31, 0.25, 0.31, 0.75);
      // Branch curve from (0.31, 0.52) -> (0.64, 0.34)
      const dBranch = distToSegment(x, y, 0.31, 0.53, 0.56, 0.36);

      // Emerald checkmark on bottom right
      const dCheck1 = distToSegment(x, y, 0.48, 0.61, 0.58, 0.72);
      const dCheck2 = distToSegment(x, y, 0.58, 0.72, 0.77, 0.49);

      const gitLineDist = Math.min(dStem, dBranch);
      const gitAlpha = 1 - smoothstep(strokeW - aa, strokeW + aa, gitLineDist);
      if (gitAlpha > 0) {
        blendPixel(rgba, idx, 248, 250, 252, gitAlpha);
      }

      // Commit nodes (circles)
      const nodeR = size <= 20 ? 0.095 : 0.078;
      const dNodeTop = Math.hypot(x - 0.31, y - 0.26) - nodeR;
      const dNodeBot = Math.hypot(x - 0.31, y - 0.74) - nodeR;
      const dNodeBranch = Math.hypot(x - 0.59, y - 0.34) - nodeR;

      for (const nd of [dNodeTop, dNodeBot]) {
        const na = 1 - smoothstep(-aa, aa, nd);
        blendPixel(rgba, idx, 56, 189, 248, na);
      }
      const nbAlpha = 1 - smoothstep(-aa, aa, dNodeBranch);
      blendPixel(rgba, idx, 251, 191, 36, nbAlpha); // LeetCode amber node

      // Emerald accepted checkmark
      const checkDist = Math.min(dCheck1, dCheck2);
      const checkAlpha =
        1 - smoothstep(strokeW * 1.15 - aa, strokeW * 1.15 + aa, checkDist);
      if (checkAlpha > 0) {
        blendPixel(rgba, idx, 16, 185, 129, checkAlpha);
      }
    }
  }

  return encodePng(size, size, rgba);
}

for (const size of [16, 32, 48, 128]) {
  const png = renderIcon(size);
  writeFileSync(resolve(assetsDir, `icon${size}.png`), png);
}
console.log("Generated extension icons in", assetsDir);

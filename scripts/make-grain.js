// Writes the two plaster-grain tiles in web/ (node scripts/make-grain.js). Seeded, so the same tiles come out each time.
// Two layers of value noise that wrap at the tile edges, so the tile repeats without a seam.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const S = 256;
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
let seed = 20241224;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

function tile(rgb, layers) {
  const a = new Float64Array(S * S);
  for (const [n, strength] of layers) {
    const g = Array.from({ length: n }, () => Array.from({ length: n }, () => rnd()));
    const cell = S / n;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const gx = x / cell, gy = y / cell, x0 = Math.floor(gx), y0 = Math.floor(gy), fx = gx - x0, fy = gy - y0;
      const v = (i, j) => g[(j + n) % n][(i + n) % n];
      const top = v(x0, y0) * (1 - fx) + v(x0 + 1, y0) * fx, bot = v(x0, y0 + 1) * (1 - fx) + v(x0 + 1, y0 + 1) * fx;
      a[y * S + x] += (top * (1 - fy) + bot * fy) * strength;
    }
  }
  const raw = Buffer.alloc((S * 4 + 1) * S);
  for (let y = 0; y < S; y++) {
    raw[y * (S * 4 + 1)] = 0;
    for (let x = 0; x < S; x++) { const o = y * (S * 4 + 1) + 1 + x * 4; raw[o] = rgb[0]; raw[o + 1] = rgb[1]; raw[o + 2] = rgb[2]; raw[o + 3] = Math.round(a[y * S + x]); }
  }
  return png(raw);
}

const crc = (b) => { let c, t = crc.t ??= Array.from({ length: 256 }, (_, n) => { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; }); c = 0xffffffff; for (const x of b) c = t[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); }
function png(raw) {
  const head = Buffer.alloc(13); head.writeUInt32BE(S, 0); head.writeUInt32BE(S, 4); head[8] = 8; head[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

fs.writeFileSync(path.join(OUT, 'grain-light.png'), tile([104, 92, 76], [[4, 8], [16, 10], [64, 12]]));
fs.writeFileSync(path.join(OUT, 'grain-dark.png'), tile([160, 136, 110], [[4, 5], [16, 6], [64, 8]]));

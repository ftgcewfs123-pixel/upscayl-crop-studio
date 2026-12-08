const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encode(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const w = 320;
const h = 200;
const rgba = Buffer.alloc(w * h * 4);
function set(x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  const i = (y * w + x) * 4;
  rgba[i] = r;
  rgba[i + 1] = g;
  rgba[i + 2] = b;
  rgba[i + 3] = a;
}
function disc(cx, cy, radius, r, g, b) {
  for (let y = Math.floor(cy - radius); y <= cy + radius; y++) {
    for (let x = Math.floor(cx - radius); x <= cx + radius; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d <= radius) {
        const edge = radius - d;
        const a = edge < 1.2 ? Math.round(255 * Math.max(0, edge / 1.2)) : 255;
        set(x, y, r, g, b, a);
      }
    }
  }
}
disc(70, 90, 42, 220, 64, 72);
disc(180, 70, 28, 64, 140, 230);
for (let y = 120; y < 175; y++) {
  for (let x = 200; x < 290; x++) {
    const edge = Math.min(x - 200, 289 - x, y - 120, 174 - y);
    const a = edge < 2 ? Math.round(255 * (edge / 2)) : 255;
    set(x, y, 240, 196, 72, a);
  }
}

const out = path.join(__dirname, "..", "renderer", "public", "demo-sprites.png");
fs.writeFileSync(out, encode(w, h, rgba));
console.log("wrote", out);

const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

const sizes = [16, 32, 48, 64, 128, 256];
const svg = fs.readFileSync(path.join(__dirname, "..", "build", "icon.svg"));

function icoFromPngs(pngs) {
  const count = pngs.length;
  const header = 6 + 16 * count;
  let offset = header;
  const entries = [];
  const blobs = [];
  for (const { size, png } of pngs) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size === 256 ? 0 : size, 0);
    entry.writeUInt8(size === 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    blobs.push(png);
    offset += png.length;
  }
  const dir = Buffer.alloc(6);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(count, 4);
  return Buffer.concat([dir, ...entries, ...blobs]);
}

async function main() {
  const pngs = [];
  for (const size of sizes) {
    const png = await sharp(svg).resize(size, size).png().toBuffer();
    pngs.push({ size, png });
    const dests = [];
    if (size === 256) {
      dests.push(
        path.join(__dirname, "..", "build", "icon.png"),
        path.join(__dirname, "..", "electron", "build", "icon.png"),
        path.join(__dirname, "..", "renderer", "public", "icon.png"),
      );
    }
    if (size === 128 || size === 512) {
      dests.push(path.join(__dirname, "..", "resources", "icons", `${size}x${size}.png`));
    }
    if (size === 256) {
      dests.push(path.join(__dirname, "..", "resources", "icons", "256x256.png"));
    }
    for (const dest of dests) fs.writeFileSync(dest, png);
  }
  const big = await sharp(svg).resize(512, 512).png().toBuffer();
  fs.writeFileSync(path.join(__dirname, "..", "resources", "icons", "512x512.png"), big);
  const ico = icoFromPngs(pngs);
  fs.writeFileSync(path.join(__dirname, "..", "build", "icon.ico"), ico);
  console.log("icon bytes", ico.length, "images", pngs.length);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

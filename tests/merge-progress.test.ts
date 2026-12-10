import assert from "node:assert/strict";
import { spawn } from "child_process";
import path from "path";
import { test } from "node:test";
import sharp from "sharp";
import fs from "fs";
import os from "os";
import {
  applySelectionOp,
  countComponents,
  cropRGBA,
  parseUpscaylChunk,
  rasterizeCoverage,
} from "../crop-core/index";
import { exportCroppedFile } from "../electron/utils/export-cropped";

test("overlapping rectangles merge into one filled region with no inner wall", () => {
  const selection = applySelectionOp(
    { type: "rect", x: 0, y: 0, w: 8, h: 6 },
    { type: "rect", x: 4, y: 0, w: 8, h: 6 },
    "add",
  );
  const grid = rasterizeCoverage(selection, 12, 6, 0, 0, 1, 1);
  assert.equal(countComponents(grid, 12, 6, (value) => value >= 128), 1);
  const wall = 4 + 2 * 12;
  assert.ok(grid[wall] >= 128);
  assert.ok(grid[wall - 1] >= 128 && grid[wall + 1] >= 128);
  const boundary = (x: number, y: number) => {
    const on = (xx: number, yy: number) =>
      xx >= 0 && yy >= 0 && xx < 12 && yy < 6 && grid[yy * 12 + xx] >= 128;
    if (!on(x, y)) return false;
    return !on(x - 1, y) || !on(x + 1, y) || !on(x, y - 1) || !on(x, y + 1);
  };
  assert.equal(boundary(4, 2), false);
});

test("subtract removes the overlap and mixed lasso keeps a hole", () => {
  const rect = applySelectionOp(null, { type: "rect", x: 1, y: 1, w: 10, h: 8 }, "new");
  const cut = applySelectionOp(
    rect,
    {
      type: "polygon",
      points: [
        { x: 4, y: 3 },
        { x: 8, y: 3 },
        { x: 6, y: 7 },
      ],
    },
    "subtract",
  );
  const grid = rasterizeCoverage(cut, 12, 10, 0, 0, 1, 1);
  assert.equal(countComponents(grid, 12, 10, (value) => value >= 128), 1);
  assert.ok(grid[6 + 4 * 12] < 40, "triangle interior is empty");
  const src = new Uint8Array(12 * 10 * 4);
  for (let i = 0; i < src.length; i += 4) {
    src[i] = 240;
    src[i + 1] = 30;
    src[i + 2] = 30;
    src[i + 3] = 180;
  }
  const cropped = cropRGBA(src, 12, 10, cut, { padding: 0 });
  assert.ok(cropped);
  let zeros = 0;
  for (let i = 3; i < cropped.data.length; i += 4) {
    if (cropped.data[i] === 0) zeros += 1;
    else assert.ok(cropped.data[i] <= 180);
  }
  assert.ok(zeros > 0);
});

test("merged selection exports one transparent PNG", async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "merge-png-"));
  const input = path.join(dir, "in.png");
  const width = 20;
  const height = 12;
  const raw = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    raw[i * 4] = 10;
    raw[i * 4 + 1] = 200;
    raw[i * 4 + 2] = 80;
    raw[i * 4 + 3] = i % width === 2 ? 100 : 255;
  }
  await sharp(raw, { raw: { width, height, channels: 4 } }).png().toFile(input);
  const selection = applySelectionOp(
    applySelectionOp(
      { type: "rect", x: 1, y: 1, w: 8, h: 8 },
      { type: "ellipse", cx: 12, cy: 5, rx: 4, ry: 3 },
      "add",
    ),
    { type: "rect", x: 3, y: 3, w: 2, h: 2 },
    "subtract",
  );
  const out = path.join(dir, "out.png");
  const before = await fs.promises.readFile(input);
  await exportCroppedFile({ imagePath: input, outFile: out, selection, format: "png" });
  assert.deepEqual(await fs.promises.readFile(input), before);
  const decoded = await sharp(out).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let transparent = 0;
  let soft = 0;
  for (let i = 3; i < decoded.data.length; i += 4) {
    if (decoded.data[i] === 0) transparent += 1;
    else if (decoded.data[i] < 255) soft += 1;
  }
  assert.ok(transparent > 0);
  assert.ok(soft > 0);
  await fs.promises.rm(dir, { recursive: true, force: true });
});

test("Windows-style CR progress is the latest percent, then save", async () => {
  assert.equal(parseUpscaylChunk("\r10.00%\r40.00%\r90.00%\n").passPercent, 90);
  assert.equal(parseUpscaylChunk("\r10.00%\r40.00%\r90.00%\n").stage, "upscale");
  assert.equal(parseUpscaylChunk("Resizing image according to output scale\n").stage, "save");
  const child = spawn(process.execPath, [
    path.join(__dirname, "fixtures", "fake-progress.js"),
  ]);
  const seen: number[] = [];
  let save = false;
  child.stderr.on("data", (buf: Buffer) => {
    const parsed = parseUpscaylChunk(buf.toString());
    if (parsed.passPercent != null) seen.push(parsed.passPercent);
    if (parsed.stage === "save") save = true;
  });
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  assert.equal(code, 0);
  assert.equal(seen[seen.length - 1], 90);
  assert.equal(save, true);
});

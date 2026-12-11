import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import sharp from "sharp";
import {
  applySelectionOp,
  cropRGBA,
  hdOutputName,
  incrementalCoverage,
  pickHdFilename,
  referenceCoverage,
  syncDisplayMask,
  type Selection,
  type ShapeSelection,
} from "../crop-core/index";
import { upscaleToExactScale } from "../electron/utils/alpha-pipeline";
import { exportCroppedFile } from "../electron/utils/export-cropped";
import { allocateHdPath, assertWritable } from "../electron/utils/output-path";

function shapeAt(i: number, w: number, h: number): ShapeSelection {
  const x = (i % 5) * (w / 7) + 1;
  const y = ((i * 2) % 4) * (h / 6) + 1;
  const rw = Math.max(4, w / 6);
  const rh = Math.max(4, h / 6);
  const kind = i % 3;
  if (kind === 0) return { type: "rect", x, y, w: rw, h: rh };
  if (kind === 1) {
    return { type: "ellipse", cx: x + rw / 2, cy: y + rh / 2, rx: rw / 2, ry: rh / 2 };
  }
  return {
    type: "polygon",
    points: [
      { x, y: y + rh },
      { x: x + rw / 2, y },
      { x: x + rw, y: y + rh },
    ],
  };
}

function mixed(count: number, w: number, h: number): Selection {
  let current: Selection | null = null;
  for (let i = 0; i < count; i++) {
    const mode = i === 0 ? "new" : i % 4 === 0 ? "subtract" : "add";
    current = applySelectionOp(current, shapeAt(i, w, h), mode);
  }
  if (!current) throw new Error("empty");
  return current;
}

test("24 mixed ops match a full-resolution recompute and the exported alpha", async () => {
  const width = 96;
  const height = 64;
  const selection = mixed(24, width, height);
  assert.equal(selection.type, "compound");
  if (selection.type !== "compound") return;
  assert.ok(selection.parts.length >= 20);
  const samples = 4;
  const incremental = incrementalCoverage(selection, width, height, samples);
  const reference = referenceCoverage(selection, width, height, samples);
  assert.equal(incremental.length, reference.length);
  for (let i = 0; i < incremental.length; i++) {
    assert.equal(incremental[i], reference[i], `pixel ${i}`);
  }

  const src = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    src[i * 4] = 20 + (i % 40);
    src[i * 4 + 1] = 80;
    src[i * 4 + 2] = 160;
    src[i * 4 + 3] = 255;
  }
  const cropped = cropRGBA(src, width, height, selection, { samples });
  assert.ok(cropped && cropped.width > 0);
  if (!cropped) return;
  let sawTransparent = false;
  let sawPartial = false;
  for (let i = 3; i < cropped.data.length; i += 4) {
    const alpha = cropped.data[i];
    if (alpha === 0) sawTransparent = true;
    if (alpha > 0 && alpha < 255) sawPartial = true;
  }
  assert.equal(sawTransparent, true);
  assert.equal(sawPartial, true);

  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mask-export-"));
  const input = path.join(dir, "src.png");
  const outFile = path.join(dir, "out.png");
  await sharp(Buffer.from(src), { raw: { width, height, channels: 4 } }).png().toFile(input);
  const before = await fs.promises.readFile(input);
  await exportCroppedFile({ imagePath: input, selection, padding: 0, format: "png", outFile });
  const after = await fs.promises.readFile(input);
  assert.ok(after.equals(before));
  const exported = await sharp(outFile).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(exported.info.width, cropped.width);
  assert.equal(exported.info.height, cropped.height);
  for (let i = 3; i < exported.data.length; i += 4) {
    assert.equal(exported.data[i], cropped.data[i]);
  }
  await fs.promises.rm(dir, { recursive: true, force: true });
});

test("incremental display stamps match a full rebuild and stay under 100ms on an 8K frame", () => {
  const width = 7680;
  const height = 4320;
  const cover: ShapeSelection = { type: "rect", x: 0, y: 0, w: width, h: height };
  let current = applySelectionOp(null, cover, "new");
  let cached = syncDisplayMask(null, current);
  const times: number[] = [];
  for (let i = 1; i <= 24; i++) {
    const mode = i % 4 === 0 ? "subtract" : "add";
    current = applySelectionOp(current, shapeAt(i, width, height), mode);
    const t0 = performance.now();
    cached = syncDisplayMask(cached, current);
    times.push(performance.now() - t0);
  }
  const full = syncDisplayMask(null, current);
  assert.ok(cached && full);
  if (!cached || !full) return;
  assert.equal(cached.cols, full.cols);
  assert.equal(cached.rows, full.rows);
  for (let i = 0; i < cached.data.length; i++) {
    assert.equal(cached.data[i], full.data[i]);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)];
  const p95 = times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)];
  assert.ok(median < 100, `median ${median}`);
  assert.ok(p95 < 100, `p95 ${p95}`);
  assert.ok(cached.data.some((value) => value < 128));
});

test("output names keep chinese characters and spaces, number collisions, and skip the source", async () => {
  assert.equal(hdOutputName("风景 原图.png", 4, "png"), "风景 原图_高清_4x.png");
  assert.equal(hdOutputName("风景 原图.png", 4, "png", 2), "风景 原图_高清_4x_2.png");
  const alreadyHd = pickHdFilename("风景 原图_高清_4x.png", 4, "png", () => false);
  assert.notEqual(alreadyHd, "风景 原图_高清_4x.png");
  assert.match(alreadyHd, /_高清_4x\.png$/);
  const parent = (filePath: string) => {
    const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
    return slash > 0 ? filePath.slice(0, slash) : filePath;
  };
  assert.equal(parent("D:\\图 片\\风景 原图.png"), "D:\\图 片");
  assert.equal(parent("/图 片/子 目录/a b.png"), "/图 片/子 目录");

  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "图 片 "));
  const source = path.join(dir, "风景 原图.png");
  await sharp({
    create: { width: 4, height: 3, channels: 4, background: { r: 8, g: 9, b: 10, alpha: 1 } },
  })
    .png()
    .toFile(source);
  const before = await fs.promises.readFile(source);
  const first = allocateHdPath(dir, source, 4, "png");
  assert.equal(path.basename(first), "风景 原图_高清_4x.png");
  await fs.promises.writeFile(first, before);
  const second = allocateHdPath(dir, source, 4, "png");
  assert.equal(path.basename(second), "风景 原图_高清_4x_1.png");
  const fromOccupied = allocateHdPath(dir, first, 4, "png");
  assert.notEqual(path.resolve(fromOccupied), path.resolve(first));
  assert.notEqual(path.resolve(fromOccupied), path.resolve(source));
  const after = await fs.promises.readFile(source);
  assert.ok(after.equals(before));
  await fs.promises.rm(dir, { recursive: true, force: true });
});

test("three studio themes default to black and persist the choice", () => {
  const css = fs.readFileSync(
    path.join(__dirname, "../renderer/components/crop-studio/crop-studio.css"),
    "utf8",
  );
  const studio = fs.readFileSync(
    path.join(__dirname, "../renderer/components/crop-studio/CropStudio.tsx"),
    "utf8",
  );
  assert.match(css, /\.crop-studio\[data-theme="white"\]/);
  assert.match(css, /\.crop-studio\[data-theme="gray"\]/);
  assert.match(css, /--cs-progress-fill: #4c8dff/);
  assert.match(css, /--cs-risk-icon: #dc2626/);
  assert.match(studio, /turui-studio-theme/);
  assert.match(studio, /useState<StudioTheme>\("black"\)/);
  assert.match(studio, /data-theme=\{theme\}/);
  assert.match(studio, /themeBlack/);
  const checker = css.slice(css.indexOf(".crop-checker {"), css.indexOf(".crop-scroll"));
  assert.match(checker, /#141418/);
  assert.match(checker, /#2c2c34/);
  assert.doesNotMatch(checker, /var\(--cs-/);
});

test("unwritable output folder asks for another directory", async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ro-"));
  const file = path.join(dir, "not-a-folder");
  await fs.promises.writeFile(file, "x");
  await assert.rejects(() => assertWritable(file), /OUTPUT_NOT_WRITABLE/);
  const locked = path.join(dir, "locked");
  await fs.promises.mkdir(locked);
  await fs.promises.chmod(locked, 0o555);
  try {
    await assertWritable(locked);
    if (typeof process.getuid === "function" && process.getuid() !== 0) {
      assert.fail("writable probe should fail");
    }
  } catch (error) {
    assert.match(String(error), /OUTPUT_NOT_WRITABLE/);
  }
  await fs.promises.chmod(locked, 0o755);
  await fs.promises.rm(dir, { recursive: true, force: true });
  const studio = fs.readFileSync(
    path.join(__dirname, "../renderer/components/crop-studio/CropStudio.tsx"),
    "utf8",
  );
  assert.match(studio, /OUTPUT_NOT_WRITABLE/);
  assert.match(studio, /SELECT_OUTPUT/);
  assert.match(studio, /if \(folder\) setOutputDir\(folder\)/);
});

test("fake upscayl-bin saves the HD file beside the source and leaves the source untouched", async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "图 片 输出 "));
  const input = path.join(dir, "风景 原图.png");
  await sharp({
    create: { width: 4, height: 3, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 200 } },
  })
    .png()
    .toFile(input);
  const before = await fs.promises.readFile(input);
  const outFile = allocateHdPath(dir, input, 4, "png");
  await upscaleToExactScale(
    {
      inputPath: input,
      outFile,
      modelsPath: "/m",
      model: "upscayl-standard-4x",
      scale: "4",
      targetScale: 4,
      sourceWidth: 4,
      sourceHeight: 3,
      gpuId: "",
      saveImageAs: "png",
      customWidth: "",
      tileSize: null,
      compression: "0",
      ttaMode: false,
    },
    async (args) => {
      const get = (flag: string) => {
        const index = args.indexOf(flag);
        return index >= 0 ? args[index + 1] : undefined;
      };
      const src = get("-i");
      const dest = get("-o");
      if (!src || !dest) throw new Error("missing io");
      const meta = await sharp(src).metadata();
      await sharp(src)
        .resize((meta.width || 1) * 4, (meta.height || 1) * 4, { kernel: "nearest" })
        .png()
        .toFile(dest);
    },
  );
  assert.equal(path.basename(outFile), "风景 原图_高清_4x.png");
  const meta = await sharp(outFile).metadata();
  assert.equal(meta.width, 16);
  assert.equal(meta.height, 12);
  const after = await fs.promises.readFile(input);
  assert.ok(after.equals(before));
  await fs.promises.rm(dir, { recursive: true, force: true });
});

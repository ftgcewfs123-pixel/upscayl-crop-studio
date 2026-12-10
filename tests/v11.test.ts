import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { test } from "node:test";
import sharp from "sharp";
import {
  applySelectionOp,
  assessScaleRisk,
  batchOverall,
  cropRGBA,
  effectiveScale,
  outputSize,
  overallPercent,
  parseUpscaylChunk,
  planScale,
} from "../crop-core/index";
import { upscaleToExactScale } from "../electron/utils/alpha-pipeline";
import { exportCroppedFile } from "../electron/utils/export-cropped";

const fake4x = async (args: string[]) => {
  const get = (flag: string) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const input = get("-i");
  const output = get("-o");
  if (!input || !output) throw new Error("missing io");
  const meta = await sharp(input).metadata();
  const scale = Number(get("-s") || "4");
  await sharp(input)
    .resize((meta.width || 1) * scale, (meta.height || 1) * scale, { kernel: "nearest" })
    .png()
    .toFile(output);
};

test("scale plan uses native passes and a remainder resize", () => {
  assert.deepEqual(planScale("upscayl-standard-4x", 1), [{ kind: "copy" }]);
  assert.deepEqual(planScale("upscayl-standard-4x", 4), [{ kind: "ai", modelScale: 4 }]);
  assert.deepEqual(planScale("upscayl-standard-4x", 16), [
    { kind: "ai", modelScale: 4 },
    { kind: "ai", modelScale: 4 },
  ]);
  const eight = planScale("upscayl-standard-4x", 8);
  assert.equal(eight[0].kind, "ai");
  assert.equal(eight[1].kind, "resize");
  assert.equal(effectiveScale(4, true), 16);
  assert.deepEqual(outputSize(10, 5, 16, false), { width: 160, height: 80, scale: 16 });
});

test("fake binary output size is source times 1, 8 and 16", async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "scale-"));
  const input = path.join(dir, "in.png");
  await sharp({
    create: { width: 4, height: 3, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } },
  })
    .png()
    .toFile(input);
  for (const scale of [1, 8, 16]) {
    const out = path.join(dir, `${scale}.png`);
    await upscaleToExactScale(
      {
        inputPath: input,
        outFile: out,
        modelsPath: "/m",
        model: "upscayl-standard-4x",
        scale: String(scale),
        targetScale: scale,
        sourceWidth: 4,
        sourceHeight: 3,
        gpuId: "",
        saveImageAs: "png",
        customWidth: "",
        tileSize: null,
        compression: "0",
        ttaMode: false,
      },
      fake4x,
    );
    const meta = await sharp(out).metadata();
    assert.equal(meta.width, 4 * scale);
    assert.equal(meta.height, 3 * scale);
  }
  await fs.promises.rm(dir, { recursive: true, force: true });
});

test("risk warning follows the original 6x mark and memory", () => {
  const calm = assessScaleRisk({
    slider: 4,
    doubleUpscayl: false,
    width: 800,
    height: 600,
    vramMB: 8000,
    ramMB: 16000,
  });
  assert.equal(calm.warn, false);
  const high = assessScaleRisk({
    slider: 6,
    doubleUpscayl: false,
    width: 800,
    height: 600,
    vramMB: 8000,
    ramMB: 16000,
  });
  assert.equal(high.warn, true);
  assert.match(high.reasons.join(" "), /卡顿|失败/);
  const tight = assessScaleRisk({
    slider: 4,
    doubleUpscayl: false,
    width: 4000,
    height: 4000,
    vramMB: 512,
    ramMB: 2048,
  });
  assert.equal(tight.warn, true);
  assert.ok(tight.reasons.some((reason) => reason.includes("显存")));
  assert.ok(tight.reasons.some((reason) => reason.includes("内存")));
});

test("progress parser reads engine percents and cancel stops the next pass", async () => {
  assert.equal(parseUpscaylChunk("41.5%\n").passPercent, 41.5);
  assert.equal(parseUpscaylChunk("41.5%\n").stage, "upscale");
  assert.equal(parseUpscaylChunk("Resizing image").stage, "save");
  assert.equal(parseUpscaylChunk("Error: out of memory").stage, "error");
  const mapped = overallPercent({
    passIndex: 1,
    passCount: 2,
    passPercent: 50,
    hasResize: false,
    resizing: false,
  });
  assert.ok(mapped != null && mapped > 70 && mapped < 80);
  assert.equal(batchOverall(1, 4, 50), 37.5);

  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cancel-"));
  const input = path.join(dir, "in.png");
  await sharp({
    create: { width: 2, height: 2, channels: 4, background: { r: 9, g: 0, b: 0, alpha: 1 } },
  })
    .png()
    .toFile(input);
  let calls = 0;
  let stop = false;
  await assert.rejects(
    () =>
      upscaleToExactScale(
        {
          inputPath: input,
          outFile: path.join(dir, "out.png"),
          modelsPath: "/m",
          model: "upscayl-standard-4x",
          scale: "16",
          targetScale: 16,
          sourceWidth: 2,
          sourceHeight: 2,
          gpuId: "",
          saveImageAs: "png",
          customWidth: "",
          tileSize: null,
          compression: "0",
          ttaMode: false,
        },
        async (args, onProgress) => {
          calls += 1;
          onProgress?.("10.00%\n");
          stop = true;
          await fake4x(args);
        },
        { shouldStop: () => stop },
      ),
    /取消/,
  );
  assert.equal(calls, 1);
  await fs.promises.rm(dir, { recursive: true, force: true });
});

test("add and subtract keep holes and semi-transparent edges", () => {
  const base = { type: "rect" as const, x: 1, y: 1, w: 8, h: 6 };
  const hole = { type: "rect" as const, x: 3, y: 2, w: 2, h: 2 };
  const compound = applySelectionOp(applySelectionOp(null, base, "new"), hole, "subtract");
  const src = new Uint8Array(12 * 10 * 4);
  for (let i = 0; i < src.length; i += 4) {
    src[i] = 20;
    src[i + 1] = 180;
    src[i + 2] = 40;
    src[i + 3] = 200;
  }
  const cropped = cropRGBA(src, 12, 10, compound, { padding: 0 });
  assert.ok(cropped);
  const at = (x: number, y: number) => cropped.data[((y * cropped.width + x) * 4) + 3];
  // Trimmed to the outer rect. Local (0,0) is source (1,1).
  assert.ok(at(0, 0) > 150);
  const holeAlpha = at(3 - 1, 2 - 1);
  assert.equal(holeAlpha, 0);
  assert.equal(cropped.data[(3 - 1 + (2 - 1) * cropped.width) * 4 + 1] === 180 && holeAlpha > 0, false);
});

test("subtracted irregular shape exports with a transparent hole", async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "bool-"));
  const input = path.join(dir, "in.png");
  const width = 16;
  const height = 16;
  const raw = Buffer.alloc(width * height * 4, 0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      raw[i] = 255;
      raw[i + 1] = 40;
      raw[i + 2] = 40;
      raw[i + 3] = x === 1 ? 120 : 255;
    }
  }
  await sharp(raw, { raw: { width, height, channels: 4 } }).png().toFile(input);
  const selection = applySelectionOp(
    { type: "rect", x: 1, y: 1, w: 12, h: 10 },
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
  const out = path.join(dir, "out.png");
  await exportCroppedFile({ imagePath: input, outFile: out, selection, format: "png", padding: 0 });
  const decoded = await sharp(out).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let hole = 0;
  let partial = 0;
  for (let i = 3; i < decoded.data.length; i += 4) {
    if (decoded.data[i] === 0) hole += 1;
    else if (decoded.data[i] < 255) partial += 1;
  }
  assert.ok(hole > 0);
  assert.ok(partial > 0);
  await fs.promises.rm(dir, { recursive: true, force: true });
});

test("build identity and icon sizes", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  assert.equal(pkg.productName, "TuRui Studio");
  assert.equal(pkg.build.appId, "org.turui.studio");
  assert.equal(pkg.build.win.executableName, "TuRuiStudio");
  assert.equal(pkg.version, "1.1.1");
  const ico = fs.readFileSync(path.join(__dirname, "..", "build", "icon.ico"));
  assert.equal(ico.readUInt16LE(2), 1);
  const count = ico.readUInt16LE(4);
  assert.equal(count, 6);
  const seen = new Set<number>();
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16;
    const width = ico.readUInt8(entry) || 256;
    const height = ico.readUInt8(entry + 1) || 256;
    seen.add(width);
    assert.equal(width, height);
    const bytes = ico.readUInt32LE(entry + 8);
    const offset = ico.readUInt32LE(entry + 12);
    assert.equal(ico.subarray(offset, offset + 8).toString("hex").startsWith("89504e47"), true);
    assert.ok(bytes > 8);
  }
  for (const size of [16, 32, 48, 64, 128, 256]) assert.ok(seen.has(size));
  assert.ok(fs.existsSync(path.join(__dirname, "..", "build", "icon.svg")));
  assert.match(fs.readFileSync(path.join(__dirname, "..", "NOTICE"), "utf8"), /Upscayl/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "NOTICE"), "utf8"), /AGPL/);
});

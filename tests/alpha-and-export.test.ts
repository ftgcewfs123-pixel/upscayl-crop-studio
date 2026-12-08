import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { test } from "node:test";
import sharp from "sharp";
import { buildExportName } from "../crop-core/index";
import {
  officialArguments,
  upscaleWithAlpha,
  type UpscaleParams,
  type UpscaleRunner,
} from "../electron/utils/alpha-pipeline";
import { exportCroppedFile } from "../electron/utils/export-cropped";

function arg(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index < 0) return undefined;
  const value = args[index + 1];
  return value ? value : undefined;
}

async function writeRgba(
  file: string,
  width: number,
  height: number,
  paint: (x: number, y: number) => [number, number, number, number],
) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = paint(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  await sharp(data, { raw: { width, height, channels: 4 } }).png().toFile(file);
}

/** Stand-in for upscayl-bin: nearest-neighbor scale, no GPU. */
const fakeBinary: UpscaleRunner = async (args) => {
  const input = arg(args, "-i");
  const output = arg(args, "-o");
  if (!input || !output) throw new Error("fake binary missing -i/-o");
  const meta = await sharp(input).metadata();
  const scale = Number(arg(args, "-s") || "4");
  const width = (meta.width || 1) * scale;
  const height = (meta.height || 1) * scale;
  await sharp(input)
    .resize(width, height, { kernel: "nearest" })
    .png()
    .toFile(output);
};

function baseParams(inputPath: string, outFile: string, format: UpscaleParams["saveImageAs"]): UpscaleParams {
  return {
    inputPath,
    outFile,
    modelsPath: "/models",
    model: "upscayl-standard-4x",
    scale: "4",
    gpuId: "",
    saveImageAs: format,
    customWidth: "",
    tileSize: null,
    compression: "0",
    ttaMode: false,
  };
}

test("official 4x arguments omit -s and TTA, matching Upscayl defaults", () => {
  const args = officialArguments(
    baseParams("/tmp/in.png", "/tmp/out.png", "png"),
    "/tmp/in.png",
    "/tmp/out.png",
  ).filter((item) => item !== "");
  assert.equal(args.includes("-s"), false);
  assert.equal(args.includes("-x"), false);
  assert.equal(arg(args, "-n"), "upscayl-standard-4x");
  assert.equal(arg(args, "-c"), "0");
  assert.equal(args.includes("-t"), false);
  assert.equal(args.includes("-g"), false);
  assert.equal(arg(args, "-f"), "png");
});

test("alpha-safe upscale keeps transparency and does not feed alpha to the model", async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "crop-alpha-"));
  const input = path.join(dir, "sprite.png");
  const output = path.join(dir, "sprite-up.png");
  const w = 32;
  const h = 32;
  await writeRgba(input, w, h, (x, y) => {
    const inside = x >= 8 && x < 24 && y >= 8 && y < 24;
    const soft = x >= 8 && x < 24 && y >= 24 && y < 28;
    if (inside) return [255, 0, 0, 255];
    if (soft) return [255, 0, 0, 128];
    return [0, 0, 0, 0];
  });
  const before = await fs.promises.readFile(input);
  const calls: string[][] = [];
  const run: UpscaleRunner = async (args, onProgress) => {
    calls.push(args.filter((item) => item !== ""));
    const rgbPath = arg(args, "-i")!;
    const raw = await sharp(rgbPath).ensureAlpha().raw().toBuffer();
    const meta = await sharp(rgbPath).metadata();
    const width = meta.width || 0;
    for (let p = 3; p < raw.length; p += 4) {
      assert.equal(raw[p], 255, "model input must be opaque");
    }
    const corner = 0;
    assert.ok(raw[corner] > 200, "bled RGB should be red, not black");
    onProgress?.("50.00%\n");
    await fakeBinary(args);
  };

  await upscaleWithAlpha(baseParams(input, output, "png"), run);
  assert.equal(calls.length, 1);
  assert.equal(arg(calls[0], "-n"), "upscayl-standard-4x");
  assert.equal(calls[0].includes("-s"), false);
  assert.ok(arg(calls[0], "-i")!.endsWith("rgb.png"));
  assert.notEqual(arg(calls[0], "-i"), input);

  const { data, info } = await sharp(output).ensureAlpha().raw().toBuffer({
    resolveWithObject: true,
  });
  assert.equal(info.width, w * 4);
  assert.equal(info.height, h * 4);
  const at = (x: number, y: number) => {
    const i = (y * info.width + x) * 4;
    return [data[i], data[i + 1], data[i + 2], data[i + 3]];
  };
  const corner = at(1, 1);
  assert.ok(corner[3] < 8, "far transparent pixel stayed transparent, alpha=" + corner[3]);
  const composite = corner[0] * (corner[3] / 255) + 255 * (1 - corner[3] / 255);
  assert.ok(composite > 240, "transparent pixel must not composite as black");
  const center = at(64, 64);
  assert.ok(center[3] > 240);
  assert.ok(center[0] > 240 && center[1] < 15 && center[2] < 15);
  const soft = at(64, 24 * 4 + 6);
  assert.ok(soft[3] > 40 && soft[3] < 220, "soft edge alpha=" + soft[3]);
  assert.ok(soft[0] > 200 && soft[1] < 40);
  assert.deepEqual(await fs.promises.readFile(input), before);
  await fs.promises.rm(dir, { recursive: true, force: true });
});

test("opaque images and jpg skip the alpha split and call the binary on the original", async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "crop-opaque-"));
  const input = path.join(dir, "photo.png");
  const output = path.join(dir, "photo-up.jpg");
  await sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 10, g: 20, b: 30 } },
  })
    .png()
    .toFile(input);
  const calls: string[][] = [];
  await upscaleWithAlpha(baseParams(input, output, "jpg"), async (args) => {
    calls.push(args.filter((item) => item !== ""));
    await fakeBinary(args);
  });
  assert.equal(calls.length, 1);
  assert.equal(arg(calls[0], "-i"), input);
  assert.equal(arg(calls[0], "-f"), "jpg");
  assert.equal(arg(calls[0], "-n"), "upscayl-standard-4x");
  await fs.promises.rm(dir, { recursive: true, force: true });
});

test("export crops by shape, trims, pads, numbers names, and leaves the source untouched", async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "crop-export-"));
  const input = path.join(dir, "sheet.png");
  await writeRgba(input, 20, 20, (x, y) => {
    if (x >= 2 && x < 10 && y >= 2 && y < 10) return [0, 200, 40, x === 2 ? 140 : 255];
    return [255, 255, 255, 0];
  });
  const before = await fs.promises.readFile(input);
  const name = buildExportName("sprite_", 2, "png");
  assert.equal(name, "sprite_002.png");
  const outFile = path.join(dir, name);
  await exportCroppedFile({
    imagePath: input,
    outFile,
    padding: 2,
    format: "png",
    selection: {
      type: "polygon",
      points: [
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        { x: 2, y: 10 },
      ],
    },
  });
  assert.deepEqual(await fs.promises.readFile(input), before);
  const { data, info } = await sharp(outFile).ensureAlpha().raw().toBuffer({
    resolveWithObject: true,
  });
  assert.ok(info.width > 4 && info.width < 20);
  let partial = false;
  let opaque = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 0) {
      assert.equal(data[i], 0);
      assert.equal(data[i + 1], 0);
      assert.equal(data[i + 2], 0);
    } else if (a < 255) {
      partial = true;
      assert.ok(data[i + 1] > 150, "edge stays green");
    } else {
      opaque++;
      assert.equal(data[i + 1] > 150, true);
    }
  }
  assert.equal(partial, true);
  assert.ok(opaque > 0);
  const pad = data[(0 * info.width + 0) * 4 + 3];
  assert.equal(pad, 0);

  const jpg = path.join(dir, "flat.jpg");
  await exportCroppedFile({
    imagePath: input,
    outFile: jpg,
    padding: 1,
    format: "jpg",
    selection: { type: "rect", x: 2, y: 2, w: 8, h: 8 },
  });
  const jpgMeta = await sharp(jpg).metadata();
  assert.equal(jpgMeta.hasAlpha, false);
  assert.deepEqual(await fs.promises.readFile(input), before);
  await fs.promises.rm(dir, { recursive: true, force: true });
});

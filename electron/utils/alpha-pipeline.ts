import fs from "fs";
import os from "os";
import path from "path";
import sharp from "sharp";
import { getSingleImageArguments } from "./get-arguments";
import {
  bleedRgb,
  explainEngineError,
  hasPartialAlpha,
  overallPercent,
  parseUpscaylChunk,
  planScale,
  recombineStraightAlpha,
  stageLabel,
  type ProgressStage,
} from "../../crop-core";
import type { ImageFormat } from "../types/types";

/**
 * upscayl-bin loads images as RGB and drops PNG alpha (there is no alpha flag).
 * Partial-alpha PNG/WebP inputs are split: RGB is bled then upscaled with the
 * official argument builder; alpha is resized with Mitchell and recombined.
 * `run` is the process launcher so tests can substitute a fake binary.
 */

export type UpscaleParams = {
  inputPath: string;
  outFile: string;
  modelsPath: string;
  model: string;
  scale: string;
  gpuId: string;
  saveImageAs: ImageFormat;
  customWidth: string;
  tileSize: number | null;
  compression: string;
  ttaMode: boolean;
  onProgress?: (text: string) => void;
};

export type UpscaleRunner = (
  args: string[],
  onProgress?: (text: string) => void,
) => Promise<void>;

export function officialArguments(
  params: UpscaleParams,
  inputPath: string,
  outFile: string,
) {
  const parsed = path.parse(inputPath);
  return getSingleImageArguments({
    inputDir: parsed.dir,
    fileNameWithExt: parsed.base,
    outFile,
    modelsPath: params.modelsPath,
    model: params.model,
    scale: params.scale,
    gpuId: params.gpuId || "",
    saveImageAs: params.saveImageAs,
    customWidth: params.customWidth || "",
    tileSize: params.tileSize ?? 0,
    compression: params.compression ?? "0",
    ttaMode: !!params.ttaMode,
  });
}

async function writeRgbAndAlpha(
  rgba: Uint8Array,
  width: number,
  height: number,
  dir: string,
): Promise<{ rgbPath: string; alphaPath: string }> {
  const rgb = Buffer.alloc(width * height * 3);
  const alpha = Buffer.alloc(width * height);
  for (let p = 0; p < width * height; p++) {
    rgb[p * 3] = rgba[p * 4];
    rgb[p * 3 + 1] = rgba[p * 4 + 1];
    rgb[p * 3 + 2] = rgba[p * 4 + 2];
    alpha[p] = rgba[p * 4 + 3];
  }
  const rgbPath = path.join(dir, "rgb.png");
  const alphaPath = path.join(dir, "alpha.png");
  await sharp(rgb, {
    raw: { width, height, channels: 3 },
    limitInputPixels: false,
  })
    .png({ compressionLevel: 1 })
    .toFile(rgbPath);
  await sharp(alpha, {
    raw: { width, height, channels: 1 },
    limitInputPixels: false,
  })
    .png({ compressionLevel: 1 })
    .toFile(alphaPath);
  return { rgbPath, alphaPath };
}

export async function upscaleWithAlpha(
  params: UpscaleParams,
  run: UpscaleRunner,
): Promise<void> {
  const keepAlpha =
    params.saveImageAs === "png" || params.saveImageAs === "webp";
  const meta = await sharp(params.inputPath, {
    limitInputPixels: false,
    sequentialRead: true,
  }).metadata();

  if (keepAlpha && meta.hasAlpha) {
    const { data, info } = await sharp(params.inputPath, {
      limitInputPixels: false,
      sequentialRead: true,
    })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (hasPartialAlpha(data, info.channels)) {
      const bled = bleedRgb(data, info.width, info.height, 16);
      const dir = await fs.promises.mkdtemp(
        path.join(os.tmpdir(), "upscayl-crop-"),
      );
      try {
        const { rgbPath, alphaPath } = await writeRgbAndAlpha(
          bled,
          info.width,
          info.height,
          dir,
        );
        const rgbOut = path.join(dir, "rgb-up.png");
        const args = officialArguments(
          { ...params, saveImageAs: "png" },
          rgbPath,
          rgbOut,
        );
        await run(args, params.onProgress);

        const upMeta = await sharp(rgbOut, { limitInputPixels: false }).metadata();
        const width = upMeta.width || 0;
        const height = upMeta.height || 0;
        if (!width || !height) throw new Error("upscayl-bin wrote an empty image");

        const rgbRaw = await sharp(rgbOut, { limitInputPixels: false })
          .removeAlpha()
          .raw()
          .toBuffer();
        const alphaRaw = await sharp(alphaPath, { limitInputPixels: false })
          .resize(width, height, {
            kernel: sharp.kernel.mitchell,
            fit: "fill",
          })
          .removeAlpha()
          .extractChannel(0)
          .raw()
          .toBuffer();
        if (alphaRaw.length !== width * height) {
          throw new Error(
            `alpha plane is ${alphaRaw.length} bytes, expected ${width * height}`,
          );
        }
        const combined = recombineStraightAlpha(
          rgbRaw,
          alphaRaw,
          width,
          height,
          3,
        );
        const pipeline = sharp(Buffer.from(combined), {
          raw: { width, height, channels: 4 },
          limitInputPixels: false,
        });
        await fs.promises.mkdir(path.dirname(params.outFile), {
          recursive: true,
        });
        if (params.saveImageAs === "webp") {
          await pipeline.webp({ lossless: true }).toFile(params.outFile);
        } else {
          await pipeline.png({ compressionLevel: 9 }).toFile(params.outFile);
        }
        return;
      } finally {
        await fs.promises.rm(dir, { recursive: true, force: true });
      }
    }
  }

  const args = officialArguments(params, params.inputPath, params.outFile);
  await fs.promises.mkdir(path.dirname(params.outFile), { recursive: true });
  await run(args, params.onProgress);
}

export type ScaleProgress = {
  stage: ProgressStage;
  label: string;
  /** Overall 0–100, or null for an indeterminate stage. */
  percent: number | null;
  passIndex: number;
  passCount: number;
  detail?: string;
};

async function resizeExact(
  input: string,
  outFile: string,
  width: number,
  height: number,
  format: UpscaleParams["saveImageAs"],
) {
  const { data, info } = await sharp(input, { limitInputPixels: false })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const rgb = Buffer.alloc(info.width * info.height * 3);
  const alpha = Buffer.alloc(info.width * info.height);
  for (let p = 0; p < info.width * info.height; p++) {
    rgb[p * 3] = data[p * 4];
    rgb[p * 3 + 1] = data[p * 4 + 1];
    rgb[p * 3 + 2] = data[p * 4 + 2];
    alpha[p] = data[p * 4 + 3];
  }
  const rgbOut = await sharp(rgb, {
    raw: { width: info.width, height: info.height, channels: 3 },
    limitInputPixels: false,
  })
    .resize(width, height, { kernel: "lanczos3", fit: "fill" })
    .raw()
    .toBuffer();
  const alphaOut = await sharp(alpha, {
    raw: { width: info.width, height: info.height, channels: 1 },
    limitInputPixels: false,
  })
    .resize(width, height, { kernel: "mitchell", fit: "fill" })
    .raw()
    .toBuffer();
  const combined = recombineStraightAlpha(rgbOut, alphaOut, width, height, 3);
  const pipeline = sharp(Buffer.from(combined), {
    raw: { width, height, channels: 4 },
    limitInputPixels: false,
  });
  await fs.promises.mkdir(path.dirname(outFile), { recursive: true });
  if (format === "jpg" || format === "jpeg") {
    await pipeline.flatten({ background: "#000000" }).jpeg({ quality: 95 }).toFile(outFile);
  } else if (format === "webp") {
    await pipeline.webp({ lossless: true }).toFile(outFile);
  } else {
    await pipeline.png({ compressionLevel: 9 }).toFile(outFile);
  }
}

/**
 * Scale the file to exactly source × targetScale.
 * AI passes use the model at its native scale. A leftover factor is a resize.
 */
export async function upscaleToExactScale(
  params: UpscaleParams & {
    targetScale: number;
    sourceWidth: number;
    sourceHeight: number;
  },
  run: UpscaleRunner,
  hooks?: {
    onProgress?: (event: ScaleProgress) => void;
    shouldStop?: () => boolean;
  },
): Promise<void> {
  const steps = planScale(params.model, params.targetScale);
  const aiCount = steps.filter((step) => step.kind === "ai").length;
  const hasResize = steps.some((step) => step.kind === "resize");
  const targetW = params.sourceWidth * Math.round(params.targetScale);
  const targetH = params.sourceHeight * Math.round(params.targetScale);
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "upscayl-scale-"));
  let current = params.inputPath;
  let aiSeen = 0;
  const emit = (event: ScaleProgress) => hooks?.onProgress?.(event);

  try {
    if (hooks?.shouldStop?.()) throw new Error("cancelled");
    for (let index = 0; index < steps.length; index++) {
      if (hooks?.shouldStop?.()) throw new Error("cancelled");
      const step = steps[index];
      if (step.kind === "copy") {
        emit({
          stage: "save",
          label: stageLabel("save"),
          percent: null,
          passIndex: 0,
          passCount: 0,
        });
        await resizeExact(current, params.outFile, params.sourceWidth, params.sourceHeight, params.saveImageAs);
        emit({
          stage: "done",
          label: stageLabel("done"),
          percent: 100,
          passIndex: 0,
          passCount: 0,
        });
        return;
      }
      if (step.kind === "ai") {
        const lastFile = index === steps.length - 1;
        const outFile = lastFile ? params.outFile : path.join(dir, `pass-${aiSeen}.png`);
        emit({
          stage: "load",
          label: stageLabel("load"),
          percent: overallPercent({
            passIndex: aiSeen,
            passCount: aiCount,
            passPercent: 0,
            hasResize,
            resizing: false,
          }),
          passIndex: aiSeen,
          passCount: aiCount,
        });
        await upscaleWithAlpha(
          {
            ...params,
            inputPath: current,
            outFile,
            scale: String(step.modelScale),
            saveImageAs: lastFile ? params.saveImageAs : "png",
          },
          (args, onProgress) =>
            run(args, (text) => {
              onProgress?.(text);
              const parsed = parseUpscaylChunk(text);
              if (parsed.stage === "error") return;
              const percent = overallPercent({
                passIndex: aiSeen,
                passCount: aiCount,
                passPercent: parsed.passPercent,
                hasResize,
                resizing: parsed.stage === "save",
              });
              emit({
                stage: parsed.stage === "save" ? "save" : parsed.passPercent == null ? "load" : "upscale",
                label: stageLabel(parsed.stage === "save" ? "save" : parsed.passPercent == null ? "load" : "upscale"),
                percent,
                passIndex: aiSeen,
                passCount: aiCount,
                detail: text.trim(),
              });
            }),
        );
        current = outFile;
        aiSeen += 1;
      } else {
        emit({
          stage: "save",
          label: stageLabel("save"),
          percent: 95,
          passIndex: aiCount,
          passCount: aiCount,
        });
        await resizeExact(current, params.outFile, targetW, targetH, params.saveImageAs);
      }
    }
    const meta = await sharp(params.outFile, { limitInputPixels: false }).metadata();
    if (meta.width !== targetW || meta.height !== targetH) {
      await resizeExact(params.outFile, params.outFile, targetW, targetH, params.saveImageAs);
    }
    emit({
      stage: "done",
      label: stageLabel("done"),
      percent: 100,
      passIndex: aiCount,
      passCount: aiCount,
    });
  } catch (error) {
    throw new Error(explainEngineError(error));
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

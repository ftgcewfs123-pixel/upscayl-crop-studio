import fs from "fs";
import os from "os";
import path from "path";
import sharp from "sharp";
import { getSingleImageArguments } from "./get-arguments";
import {
  bleedRgb,
  hasPartialAlpha,
  recombineStraightAlpha,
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

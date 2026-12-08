import fs from "fs";
import os from "os";
import path from "path";
import sharp from "sharp";
import { getSingleImageArguments } from "./get-arguments";
import { spawnUpscayl } from "./spawn-upscayl";
import logit from "./logit";
import {
  bleedRgb,
  hasPartialAlpha,
  recombineStraightAlpha,
} from "../../crop-core";
import type { ImageFormat } from "../types/types";

/**
 * upscayl-bin (Real-ESRGAN ncnn) loads images as 3-channel RGB. Transparent
 * pixels are composited away — typically onto black — and the alpha plane is
 * discarded. Verified from the binary's options (`-i/-o/-n/-s/-g/-t/-c/-x/-f`,
 * no alpha flag) and from the realesrgan-ncnn load path this build is based on.
 *
 * When the input has any alpha below 255 and the output can keep it (png/webp),
 * we:
 *   1. bleed RGB into transparent pixels (alpha unchanged),
 *   2. upscale that opaque RGB with the unchanged official argument builder,
 *   3. resize the alpha mask to the exact RGB output size with a Mitchell kernel
 *      (the photo model invents texture in a mask; Mitchell does not),
 *   4. recombine as straight alpha.
 * Opaque images, and JPG output, go through upscayl-bin exactly as the
 * original single-image command does.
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

function runBinary(
  args: string[],
  onProgress?: (text: string) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const upscayl = spawnUpscayl(args, logit);
    let failed = false;
    let errBuf = "";
    upscayl.process.stderr.on("data", (buf: Buffer) => {
      const text = buf.toString();
      onProgress?.(text);
      if (text.includes("Error") || text.includes("failed")) {
        failed = true;
        errBuf += text;
      }
    });
    upscayl.process.stdout.on("data", (buf: Buffer) => {
      onProgress?.(buf.toString());
    });
    upscayl.process.on("error", (error: Error) => {
      reject(error);
    });
    upscayl.process.on("close", (code: number | null) => {
      if (failed || (code !== 0 && code !== null)) {
        reject(
          new Error(
            errBuf.trim() || `upscayl-bin exited with code ${code ?? "unknown"}`,
          ),
        );
        return;
      }
      resolve();
    });
  });
}

export function officialArguments(params: UpscaleParams, inputPath: string, outFile: string) {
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

export async function upscaleWithAlpha(params: UpscaleParams): Promise<void> {
  const keepAlpha =
    params.saveImageAs === "png" || params.saveImageAs === "webp";
  const meta = await sharp(params.inputPath, {
    limitInputPixels: false,
    sequentialRead: true,
  }).metadata();

  let partial = false;
  if (keepAlpha && meta.hasAlpha) {
    const { data, info } = await sharp(params.inputPath, {
      limitInputPixels: false,
      sequentialRead: true,
    })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    partial = hasPartialAlpha(data, info.channels);
    if (partial) {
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
        logit("alpha-aware upscale argv", args.filter((a) => a !== "").join(" "));
        await runBinary(args, params.onProgress);

        const up = sharp(rgbOut, { limitInputPixels: false });
        const upMeta = await up.metadata();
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
          .raw()
          .toBuffer();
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
        await fs.promises.mkdir(path.dirname(params.outFile), { recursive: true });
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
  logit("direct upscale argv", args.filter((a) => a !== "").join(" "));
  await fs.promises.mkdir(path.dirname(params.outFile), { recursive: true });
  await runBinary(args, params.onProgress);
}

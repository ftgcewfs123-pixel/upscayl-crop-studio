import fs from "fs";
import path from "path";
import sharp from "sharp";
import { cropRGBA, type Selection } from "../../crop-core";
import type { ImageFormat } from "../types/types";

export async function exportCroppedFile(options: {
  imagePath: string;
  selection: Selection;
  padding?: number;
  format?: ImageFormat;
  outFile: string;
}): Promise<string> {
  const before = await fs.promises.readFile(options.imagePath);
  const { data, info } = await sharp(options.imagePath, {
    limitInputPixels: false,
    sequentialRead: true,
  })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const cropped = cropRGBA(data, info.width, info.height, options.selection, {
    padding: options.padding ?? 0,
  });
  if (!cropped || cropped.width === 0 || cropped.height === 0) {
    throw new Error("选区为空或完全在图像之外");
  }
  await fs.promises.mkdir(path.dirname(options.outFile), { recursive: true });
  const pipeline = sharp(Buffer.from(cropped.data), {
    raw: { width: cropped.width, height: cropped.height, channels: 4 },
    limitInputPixels: false,
  });
  const format = options.format || "png";
  if (format === "jpg" || format === "jpeg") {
    await pipeline.flatten({ background: "#000000" }).jpeg({ quality: 95 }).toFile(options.outFile);
  } else if (format === "webp") {
    await pipeline.webp({ lossless: true }).toFile(options.outFile);
  } else {
    await pipeline.png({ compressionLevel: 9 }).toFile(options.outFile);
  }
  const after = await fs.promises.readFile(options.imagePath);
  if (!after.equals(before)) {
    throw new Error("source image was modified during export");
  }
  return options.outFile;
}

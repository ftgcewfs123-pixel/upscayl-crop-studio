import fs from "fs";
import os from "os";
import path from "path";
import { pathToFileURL } from "url";
import { dialog, ipcMain } from "electron";
import sharp from "sharp";
import { CROP_COMMANDS } from "../../common/crop-commands";
import { MODELS } from "../../common/models-list";
import {
  buildExportName,
  cropRGBA,
  autoSplitAlpha,
  type Selection,
} from "../../crop-core";
import { getMainWindow } from "../main-window";
import { modelsPath } from "../utils/get-resource-paths";
import { savedCustomModelsPath, setStopped, stopped } from "../utils/config-variables";
import logit from "../utils/logit";
import { upscaleWithAlpha } from "../utils/alpha-upscale";
import type { ImageFormat } from "../types/types";

sharp.cache(false);

type ExportJob = {
  imagePath: string;
  selection: Selection;
  padding: number;
  format: ImageFormat;
  outputDir: string;
  prefix: string;
  index: number;
};

function sendProgress(message: string, ratio?: number) {
  const win = getMainWindow();
  win?.webContents.send(CROP_COMMANDS.PROGRESS, { message, ratio });
}

async function readRGBA(imagePath: string) {
  const { data, info } = await sharp(imagePath, {
    limitInputPixels: false,
    sequentialRead: true,
  })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function uniquePath(filePath: string): string {
  if (!fs.existsSync(filePath)) return filePath;
  const parsed = path.parse(filePath);
  for (let n = 2; n < 1000; n++) {
    const candidate = path.join(parsed.dir, `${parsed.name}-${n}${parsed.ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(
    parsed.dir,
    `${parsed.name}-${Date.now()}${parsed.ext}`,
  );
}

async function writeCropped(
  imagePath: string,
  selection: Selection,
  padding: number,
  format: ImageFormat,
  outFile: string,
): Promise<string> {
  const statBefore = await fs.promises.stat(imagePath);
  const { data, width, height } = await readRGBA(imagePath);
  const cropped = cropRGBA(data, width, height, selection, { padding });
  if (!cropped || cropped.width === 0 || cropped.height === 0) {
    throw new Error("选区为空或完全在图像之外");
  }
  await fs.promises.mkdir(path.dirname(outFile), { recursive: true });
  const pipeline = sharp(Buffer.from(cropped.data), {
    raw: { width: cropped.width, height: cropped.height, channels: 4 },
    limitInputPixels: false,
  });
  if (format === "jpg" || format === "jpeg") {
    await pipeline.flatten({ background: "#000000" }).jpeg({ quality: 95 }).toFile(outFile);
  } else if (format === "webp") {
    await pipeline.webp({ lossless: true }).toFile(outFile);
  } else {
    await pipeline.png({ compressionLevel: 9 }).toFile(outFile);
  }
  const statAfter = await fs.promises.stat(imagePath);
  if (statAfter.mtimeMs !== statBefore.mtimeMs || statAfter.size !== statBefore.size) {
    logit("source image changed during export — this should not happen", imagePath);
  }
  return outFile;
}

async function thumbDataUrl(
  imagePath: string,
  selection?: Selection,
  padding = 0,
): Promise<string> {
  let buffer: Buffer;
  if (!selection) {
    buffer = await sharp(imagePath, { limitInputPixels: false })
      .resize(160, 160, { fit: "inside" })
      .png()
      .toBuffer();
  } else {
    const { data, width, height } = await readRGBA(imagePath);
    const cropped = cropRGBA(data, width, height, selection, { padding });
    if (!cropped || !cropped.width) {
      buffer = Buffer.alloc(0);
    } else {
      buffer = await sharp(Buffer.from(cropped.data), {
        raw: { width: cropped.width, height: cropped.height, channels: 4 },
        limitInputPixels: false,
      })
        .resize(160, 160, { fit: "inside" })
        .png()
        .toBuffer();
    }
  }
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

function resolveModelsPath(model: string): string {
  const isDefault = model in MODELS;
  return isDefault ? modelsPath : savedCustomModelsPath ?? modelsPath;
}

async function upscaleOne(payload: {
  inputPath: string;
  outFile: string;
  model: string;
  scale: string;
  gpuId?: string;
  saveImageAs: ImageFormat;
  compression?: number | string;
  tileSize?: number | null;
  ttaMode?: boolean;
}) {
  await upscaleWithAlpha({
    inputPath: payload.inputPath,
    outFile: payload.outFile,
    modelsPath: resolveModelsPath(payload.model),
    model: payload.model,
    scale: String(payload.scale || "4"),
    gpuId: payload.gpuId || "",
    saveImageAs: payload.saveImageAs,
    customWidth: "",
    tileSize: payload.tileSize ?? null,
    compression: String(payload.compression ?? 0),
    ttaMode: !!payload.ttaMode,
    onProgress: (text) => sendProgress(text.trim()),
  });
}

const registerCropStudio = () => {
  ipcMain.handle(CROP_COMMANDS.OPEN_IMAGES, async () => {
    const win = getMainWindow();
    const result = await dialog.showOpenDialog(win!, {
      title: "导入图像",
      properties: ["openFile", "multiSelections"],
      filters: [
        {
          name: "Images",
          extensions: ["png", "jpg", "jpeg", "webp", "jfif"],
        },
      ],
    });
    if (result.canceled) return [];
    const images: {
      path: string;
      name: string;
      width: number;
      height: number;
      thumb: string;
      url: string;
    }[] = [];
    for (const filePath of result.filePaths) {
      const meta = await sharp(filePath, { limitInputPixels: false }).metadata();
      const thumb = await thumbDataUrl(filePath);
      images.push({
        path: filePath,
        name: path.basename(filePath),
        width: meta.width || 0,
        height: meta.height || 0,
        thumb,
        url: pathToFileURL(filePath).href,
      });
    }
    return images;
  });

  ipcMain.handle(CROP_COMMANDS.SELECT_OUTPUT, async () => {
    const win = getMainWindow();
    const result = await dialog.showOpenDialog(win!, {
      title: "选择输出目录",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  ipcMain.handle(CROP_COMMANDS.THUMB, async (_event, payload: ExportJob) => {
    return thumbDataUrl(payload.imagePath, payload.selection, payload.padding || 0);
  });

  ipcMain.handle(CROP_COMMANDS.EXPORT, async (_event, payload: ExportJob) => {
    const ext =
      payload.format === "jpg" || payload.format === "jpeg"
        ? "jpg"
        : payload.format === "webp"
          ? "webp"
          : "png";
    const name = buildExportName(payload.prefix || "asset_", payload.index || 1, ext);
    const outFile = uniquePath(path.join(payload.outputDir, name));
    sendProgress(`导出 ${name}`);
    const written = await writeCropped(
      payload.imagePath,
      payload.selection,
      payload.padding || 0,
      payload.format || "png",
      outFile,
    );
    return { path: written };
  });

  ipcMain.handle(
    CROP_COMMANDS.EXPORT_BATCH,
    async (
      _event,
      payload: { jobs: ExportJob[] },
    ) => {
      const written: string[] = [];
      const jobs = payload.jobs || [];
      for (let i = 0; i < jobs.length; i++) {
        if (stopped) break;
        const job = jobs[i];
        sendProgress(`导出 ${i + 1}/${jobs.length}`, (i + 1) / jobs.length);
        const ext =
          job.format === "jpg" || job.format === "jpeg"
            ? "jpg"
            : job.format === "webp"
              ? "webp"
              : "png";
        const name = buildExportName(job.prefix || "asset_", job.index || i + 1, ext);
        const outFile = uniquePath(path.join(job.outputDir, name));
        written.push(
          await writeCropped(
            job.imagePath,
            job.selection,
            job.padding || 0,
            job.format || "png",
            outFile,
          ),
        );
      }
      return { paths: written };
    },
  );

  ipcMain.handle(
    CROP_COMMANDS.AUTO_SPLIT,
    async (
      _event,
      payload: {
        imagePath: string;
        threshold: number;
        minArea: number;
        mergeDistance: number;
      },
    ) => {
      sendProgress("正在分析透明通道…");
      const { data, info } = await sharp(payload.imagePath, {
        limitInputPixels: false,
        sequentialRead: true,
      })
        .ensureAlpha()
        .extractChannel(3)
        .raw()
        .toBuffer({ resolveWithObject: true });
      const selections = autoSplitAlpha(
        data,
        info.width,
        info.height,
        {
          threshold: Number(payload.threshold ?? 1),
          minArea: Number(payload.minArea ?? 32),
          mergeDistance: Number(payload.mergeDistance ?? 0),
          connectivity: 8,
        },
        1,
      );
      sendProgress(`找到 ${selections.length} 个分离素材`);
      return selections;
    },
  );

  ipcMain.handle(CROP_COMMANDS.UPSCALE_IMAGE, async (_event, payload) => {
    const scale = String(payload.scale || "4");
    const model = String(payload.model || "upscayl-standard-4x");
    const ext = payload.saveImageAs || "png";
    const base = path.parse(payload.imagePath).name;
    const name = `${base}_upscayl_${scale}x_${model}.${ext === "jpeg" ? "jpg" : ext}`;
    const outFile = uniquePath(path.join(payload.outputDir, name));
    sendProgress("开始放大整图（参数与官方单图放大一致）");
    setStopped(false);
    await upscaleOne({ ...payload, inputPath: payload.imagePath, outFile });
    const meta = await sharp(outFile, { limitInputPixels: false }).metadata();
    const thumb = await thumbDataUrl(outFile);
    return {
      path: outFile,
      name: path.basename(outFile),
      width: meta.width || 0,
      height: meta.height || 0,
      thumb,
      url: pathToFileURL(outFile).href,
    };
  });

  ipcMain.handle(CROP_COMMANDS.UPSCALE_ASSETS, async (_event, payload) => {
    const jobs: ExportJob[] = payload.jobs || [];
    setStopped(false);
    const results: { path: string; name: string; width: number; height: number; thumb: string; url: string; sourceAssetId?: string }[] = [];
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "upscayl-crop-assets-"));
    try {
      for (let i = 0; i < jobs.length; i++) {
        if (stopped) break;
        const job = jobs[i];
        sendProgress(
          `放大素材 ${i + 1}/${jobs.length}`,
          i / Math.max(1, jobs.length),
        );
        const croppedPath = path.join(dir, `crop-${i}.png`);
        await writeCropped(job.imagePath, job.selection, job.padding || 0, "png", croppedPath);
        const scale = String(payload.scale || "4");
        const model = String(payload.model || "upscayl-standard-4x");
        const ext = payload.saveImageAs || "png";
        const name = buildExportName(
          payload.prefix || "asset_",
          job.index || i + 1,
          ext === "jpeg" ? "jpg" : ext,
        ).replace(/\.(\w+)$/, `_upscayl_${scale}x_${model}.$1`);
        const outFile = uniquePath(path.join(payload.outputDir, name));
        try {
          await upscaleOne({
            ...payload,
            inputPath: croppedPath,
            outFile,
            saveImageAs: ext,
          });
        } catch (error) {
          if (stopped) break;
          throw error;
        }
        const meta = await sharp(outFile, { limitInputPixels: false }).metadata();
        results.push({
          path: outFile,
          name: path.basename(outFile),
          width: meta.width || 0,
          height: meta.height || 0,
          thumb: await thumbDataUrl(outFile),
          url: pathToFileURL(outFile).href,
          sourceAssetId: (job as { assetId?: string }).assetId,
        });
      }
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
    return { images: results };
  });
};

export default registerCropStudio;

import fs from "fs";
import os from "os";
import path from "path";
import { pathToFileURL } from "url";
import { app, dialog, ipcMain } from "electron";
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
import { upscaleFileToScale } from "../utils/alpha-upscale";
import { exportCroppedFile } from "../utils/export-cropped";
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

function sendProgress(message: string, extra: Record<string, unknown> = {}) {
  const win = getMainWindow();
  win?.webContents.send(CROP_COMMANDS.PROGRESS, { message, ...extra });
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
  return exportCroppedFile({
    imagePath,
    selection,
    padding,
    format,
    outFile,
  });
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
  sourceWidth: number;
  sourceHeight: number;
  itemIndex?: number;
  itemCount?: number;
}) {
  const target = Math.max(1, Math.round(Number(payload.scale) || 4));
  await upscaleFileToScale(
    {
      inputPath: payload.inputPath,
      outFile: payload.outFile,
      modelsPath: resolveModelsPath(payload.model),
      model: payload.model,
      scale: String(target),
      targetScale: target,
      sourceWidth: payload.sourceWidth,
      sourceHeight: payload.sourceHeight,
      gpuId: payload.gpuId || "",
      saveImageAs: payload.saveImageAs,
      customWidth: "",
      tileSize: payload.tileSize ?? null,
      compression: String(payload.compression ?? 0),
      ttaMode: !!payload.ttaMode,
    },
    (event) => {
      const itemCount = payload.itemCount || 1;
      const itemIndex = payload.itemIndex || 0;
      const overall =
        event.percent == null
          ? null
          : ((itemIndex + event.percent / 100) / itemCount) * 100;
      sendProgress(event.label, {
        stage: event.stage,
        percent: event.percent,
        overall,
        item: itemIndex + 1,
        itemCount,
        indeterminate: event.percent == null,
      });
    },
  );
}

const registerCropStudio = () => {
  ipcMain.handle("crop:machine-caps", async () => {
    let vramMB: number | null = null;
    try {
      const info = await app.getGPUInfo("complete");
      const text = JSON.stringify(info);
      const match =
        text.match(/"memoryBytes"\s*:\s*(\d+)/) ||
        text.match(/"deviceMemorySize"\s*:\s*(\d+)/);
      if (match) {
        const bytes = Number(match[1]);
        if (bytes > 1024 * 1024) vramMB = Math.round(bytes / (1024 * 1024));
      }
    } catch {
      vramMB = null;
    }
    return { ramMB: Math.round(os.totalmem() / (1024 * 1024)), vramMB };
  });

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
        sendProgress(`导出 ${i + 1}/${jobs.length}`, {
          percent: ((i + 1) / jobs.length) * 100,
          item: i + 1,
          itemCount: jobs.length,
        });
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
    sendProgress("正在加载模型", { stage: "load", percent: null, indeterminate: true });
    setStopped(false);
    const metaIn = await sharp(payload.imagePath, { limitInputPixels: false }).metadata();
    await upscaleOne({
      ...payload,
      inputPath: payload.imagePath,
      outFile,
      sourceWidth: metaIn.width || 0,
      sourceHeight: metaIn.height || 0,
    });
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
        sendProgress(`放大素材 ${i + 1}/${jobs.length}`, {
          stage: "load",
          percent: null,
          item: i + 1,
          itemCount: jobs.length,
          indeterminate: true,
        });
        const croppedPath = path.join(dir, `crop-${i}.png`);
        await writeCropped(job.imagePath, job.selection, job.padding || 0, "png", croppedPath);
        const croppedMeta = await sharp(croppedPath, { limitInputPixels: false }).metadata();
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
            sourceWidth: croppedMeta.width || 0,
            sourceHeight: croppedMeta.height || 0,
            itemIndex: i,
            itemCount: jobs.length,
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

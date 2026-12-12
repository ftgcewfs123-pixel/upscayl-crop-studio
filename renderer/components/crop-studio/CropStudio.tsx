import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { ImperativePanelHandle } from "react-resizable-panels";
import { MODELS } from "../../../common/models-list";
import { CROP_COMMANDS } from "../../../common/crop-commands";
import { ELECTRON_COMMANDS } from "../../../common/electron-commands";
import {
  applySelectionOp,
  assessScaleRisk,
  autoSplitAlpha,
  boundsOf,
  canRedo,
  canUndo,
  cropRGBA,
  effectiveScale,
  hdOutputName,
  scaleSelection,
  translateSelection,
  historyInit,
  acceptThumbUpdate,
  historyPush,
  historyRedo,
  historyShortcut,
  historyUndo,
  type History,
  type Selection,
} from "../../../crop-core";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "../ui/resizable";
import { initCustomModels } from "../hooks/use-custom-models";
import { customModelIdsAtom } from "../../atoms/models-list-atom";
import { useAtomValue, useSetAtom } from "jotai";
import {
  EditorCanvas,
  type EditorHandle,
  type StudioAsset,
  type StudioImage,
  type Tool,
} from "./EditorCanvas";
import { t, type Lang } from "./strings";

type Snap = { assets: StudioAsset[]; activeAssetId: string | null };

type StudioTheme = "black" | "white" | "gray";

const THEME_KEY = "turui-studio-theme";

const MODEL_LABEL: Record<string, string> = {
  "upscayl-standard-4x": "标准 Standard",
  "upscayl-lite-4x": "轻量 Lite",
  "high-fidelity-4x": "高保真 High Fidelity",
  "remacri-4x": "Remacri",
  "ultramix-balanced-4x": "均衡 Ultramix",
  "ultrasharp-4x": "超锐利 UltraSharp",
  "digital-art-4x": "数字艺术 Digital Art",
};

function hasElectron() {
  return typeof window !== "undefined" && !!window.electron?.invoke;
}

function parentDir(filePath: string): string {
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return slash > 0 ? filePath.slice(0, slash) : filePath;
}

function selectionKey(selection: Selection): string {
  return JSON.stringify(selection);
}

function thumbStorageKey(id: string, selection: Selection): string {
  return id + "\n" + selectionKey(selection);
}

function stripSnap(snap: Snap): Snap {
  let changed = false;
  const assets = snap.assets.map((asset) => {
    if (!asset.thumb) return asset;
    changed = true;
    return {
      id: asset.id,
      sourceId: asset.sourceId,
      name: asset.name,
      selection: asset.selection,
    };
  });
  return changed ? { assets, activeAssetId: snap.activeAssetId } : snap;
}

async function sourceThumb(url: string, width: number, height: number) {
  const image = await loadImage(url);
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 96 / Math.max(1, width), 96 / Math.max(1, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

async function rasterize(url: string, width: number, height: number) {
  const image = await loadImage(url);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas");
  ctx.drawImage(image, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height).data;
}

function downloadPng(data: Uint8Array, width: number, height: number, filename: string) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const copy = new Uint8ClampedArray(data.length);
  copy.set(data);
  ctx.putImageData(new ImageData(copy, width, height), 0, 0);
  canvas.toBlob((blob) => {
    if (!blob) return;
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(href);
  }, "image/png");
}

async function thumbFromPixels(
  url: string,
  _width: number,
  _height: number,
  selection: Selection,
) {
  const box = boundsOf(selection);
  if (!box || box.w < 1 || box.h < 1) return "";
  const image = await loadImage(url);
  const left = Math.max(0, box.x);
  const top = Math.max(0, box.y);
  const bw = Math.max(1, box.w);
  const bh = Math.max(1, box.h);
  const fit = Math.min(1, 160 / bw, 160 / bh);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bw * fit));
  canvas.height = Math.max(1, Math.round(bh * fit));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return "";
  ctx.drawImage(image, left, top, bw, bh, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const local = scaleSelection(translateSelection(selection, -left, -top), fit);
  const cropped = cropRGBA(pixels, canvas.width, canvas.height, local, {
    samples: 2,
    padding: 0,
  });
  if (!cropped || !cropped.width) return "";
  const sheet = document.createElement("canvas");
  sheet.width = cropped.width;
  sheet.height = cropped.height;
  const sheetCtx = sheet.getContext("2d");
  if (!sheetCtx) return "";
  const copy = new Uint8ClampedArray(cropped.data.length);
  copy.set(cropped.data);
  sheetCtx.putImageData(new ImageData(copy, cropped.width, cropped.height), 0, 0);
  return sheet.toDataURL("image/png");
}

export default function CropStudio() {
  initCustomModels();
  const customModels = useAtomValue(customModelIdsAtom);
  const setModelIds = useSetAtom(customModelIdsAtom);
  const [lang, setLang] = useState<Lang>("zh");
  const [theme, setTheme] = useState<StudioTheme>("black");
  const s = t(lang);
  const [images, setImages] = useState<StudioImage[]>([]);
  const [activeImageId, setActiveImageId] = useState<string | null>(null);
  const [history, setHistory] = useState<History<Snap>>(
    historyInit({ assets: [], activeAssetId: null }),
  );
  const historyRef = useRef(history);
  historyRef.current = history;
  const historyStep = useRef<(kind: "undo" | "redo") => void>(() => undefined);
  const dragOrigin = useRef<Snap | null>(null);
  const [tool, setTool] = useState<Tool>("rect");
  const [spaceDown, setSpaceDown] = useState(false);
  const [model, setModel] = useState("upscayl-standard-4x");
  const [scale, setScale] = useState("4");
  const [doubleUp, setDoubleUp] = useState(false);
  const [selectMode, setSelectMode] = useState<"new" | "add" | "subtract">("new");
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [caps, setCaps] = useState<{ ramMB: number | null; vramMB: number | null }>({
    ramMB: null,
    vramMB: null,
  });
  const [prog, setProg] = useState<{
    label: string;
    percent: number | null;
    overall: number | null;
    item?: number;
    itemCount?: number;
    stage?: string;
    error?: string;
  } | null>(null);
  const [gpuId, setGpuId] = useState("");
  const [format, setFormat] = useState<"png" | "jpg" | "webp">("png");
  const [outputDir, setOutputDir] = useState("");
  const [prefix, setPrefix] = useState("asset_");
  const [padding, setPadding] = useState(0);
  const [threshold, setThreshold] = useState(1);
  const [minArea, setMinArea] = useState(32);
  const [mergeDistance, setMergeDistance] = useState(2);
  const [compare, setCompare] = useState(55);
  const [showCompare, setShowCompare] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState(100);
  const editorRef = useRef<EditorHandle>(null);
  const leftRef = useRef<ImperativePanelHandle>(null);
  const rightRef = useRef<ImperativePanelHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const assets = history.present.assets;
  const activeAssetId = history.present.activeAssetId;
  const image = images.find((item) => item.id === activeImageId) || null;
  const visible = assets.filter((asset) => asset.sourceId === activeImageId);
  const parent = image?.parentId
    ? images.find((item) => item.id === image.parentId) || null
    : null;

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.search.includes("demo=about")) setAboutOpen(true);
    const asked = new URLSearchParams(window.location.search).get("theme");
    if (asked === "black" || asked === "white" || asked === "gray") {
      setTheme(asked);
      return;
    }
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === "black" || saved === "white" || saved === "gray") setTheme(saved);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const demo =
      window.location.hash === "#demo-progress" ||
      window.location.search.includes("demo=progress");
    if (!demo) return;
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 400;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#2f6fad";
      ctx.fillRect(0, 0, 640, 400);
      ctx.fillStyle = "#f4d35e";
      ctx.beginPath();
      ctx.arc(220, 160, 70, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(360, 220, 160, 90);
    }
    const id = "demo-image";
    setImages([
      {
        id,
        name: "风景 原图.png",
        width: 640,
        height: 400,
        url: canvas.toDataURL("image/png"),
        dir: "D:\\图 片\\示例",
      },
    ]);
    setActiveImageId(id);
    setOutputDir("D:\\图 片\\示例");
    setHistory(
      historyInit({
        assets: [
          {
            id: "demo-asset",
            sourceId: id,
            name: "素材 1",
            selection: {
              type: "compound",
              parts: [
                { op: "add", shape: { type: "rect", x: 80, y: 60, w: 280, h: 180 } },
                { op: "add", shape: { type: "rect", x: 260, y: 150, w: 220, h: 150 } },
                {
                  op: "subtract",
                  shape: { type: "ellipse", cx: 300, cy: 190, rx: 46, ry: 34 },
                },
              ],
            },
          },
        ],
        activeAssetId: "demo-asset",
      }),
    );
    setScale("8");
    setBusy(true);
    setProg({
      label: "正在高清放大",
      percent: 42,
      overall: 42,
      stage: "upscale",
      item: 1,
      itemCount: 1,
    });
  }, []);

  useEffect(() => {
    if (!hasElectron()) return;
    const onModels = (_event: unknown, data: string[]) => setModelIds(data);
    window.electron.on(ELECTRON_COMMANDS.CUSTOM_MODEL_FILES_LIST, onModels);
    const onProgress = (
      _event: unknown,
      data: {
        message?: string;
        stage?: string;
        percent?: number | null;
        overall?: number | null;
        item?: number;
        itemCount?: number;
        indeterminate?: boolean;
      },
    ) => {
      if (data?.message) setStatus(data.message);
      setProg({
        label: data?.message || "",
        percent: data?.percent ?? null,
        overall: data?.overall ?? data?.percent ?? null,
        item: data?.item,
        itemCount: data?.itemCount,
        stage: data?.stage,
      });
    };
    window.electron.on(CROP_COMMANDS.PROGRESS, onProgress);
    window.electron.invoke("crop:machine-caps").then((info: { ramMB: number | null; vramMB: number | null }) => {
      if (info) setCaps(info);
    }).catch(() => undefined);
  }, [setModelIds]);

  useEffect(() => {
    if (hasElectron()) return;
    if (
      window.location.hash === "#demo-progress" ||
      window.location.search.includes("demo=progress")
    ) {
      return;
    }
    const url =
      window.location.protocol === "file:"
        ? "./demo-sprites.png"
        : "/demo-sprites.png";
    const probe = new Image();
    probe.onload = () => {
      const width = probe.naturalWidth;
      const height = probe.naturalHeight;
      setImages([
        {
          id: "demo",
          name: "demo-sprites.png",
          width,
          height,
          url,
        },
      ]);
      setActiveImageId("demo");
      sourceThumb(url, width, height).then((thumb) => {
        setImages((prev) =>
          prev.map((item) => (item.id === "demo" ? { ...item, thumb } : item)),
        );
      });
    };
    probe.src = url;
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT");
      if (event.code === "Space") {
        if (!typing) {
          event.preventDefault();
          setSpaceDown(event.type === "keydown");
        }
        return;
      }
      if (event.type !== "keydown" || typing) return;
      const command = historyShortcut(event);
      if (command) {
        event.preventDefault();
        historyStep.current(command);
        return;
      }
      if (tool === "polygon" && event.key === "Backspace") {
        event.preventDefault();
        editorRef.current?.popPolygonPoint();
        return;
      }
      if (tool === "polygon" && event.key === "Escape") {
        editorRef.current?.cancelPolygon();
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        removeActive();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
    };
  }, [tool]);

  const thumbTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const thumbPending = useRef<Map<string, StudioAsset>>(new Map());
  const thumbEpoch = useRef(0);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  historyStep.current = (kind) => {
    thumbEpoch.current += 1;
    if (thumbTimer.current) {
      clearTimeout(thumbTimer.current);
      thumbTimer.current = null;
    }
    thumbPending.current.clear();
    setHistory((h) => (kind === "undo" ? historyUndo(h) : historyRedo(h)));
  };
  function refreshThumb(asset: StudioAsset) {
    thumbPending.current.set(asset.id, asset);
    if (thumbTimer.current) clearTimeout(thumbTimer.current);
    thumbTimer.current = setTimeout(() => {
      const epoch = thumbEpoch.current;
      const batch = Array.from(thumbPending.current.values());
      thumbPending.current.clear();
      batch.forEach((item) => {
        void refreshThumbNow(item, epoch, selectionKey(item.selection));
      });
    }, 280);
  }
  async function refreshThumbNow(asset: StudioAsset, epoch: number, key: string) {
    const source = images.find((item) => item.id === asset.sourceId);
    if (!source) return;
    const run = async () => {
      try {
        const thumb =
          hasElectron() && source.path
            ? await window.electron.invoke(CROP_COMMANDS.THUMB, {
                imagePath: source.path,
                selection: asset.selection,
                padding: 0,
              })
            : await thumbFromPixels(
                source.url,
                source.width,
                source.height,
                asset.selection,
              );
        if (!thumb) return;
        const live = historyRef.current.present.assets.find((item) => item.id === asset.id);
        if (
          !live ||
          !acceptThumbUpdate(epoch, thumbEpoch.current, key, selectionKey(live.selection))
        ) {
          return;
        }
        const stored = thumbStorageKey(asset.id, live.selection);
        setThumbs((prev) => (prev[stored] === thumb ? prev : { ...prev, [stored]: thumb }));
      } catch {
        /* thumbnail is optional */
      }
    };
    void run();
  }

  function removeActive() {
    setHistory((h) => {
      if (!h.present.activeAssetId) return h;
      const assetsNext = h.present.assets.filter(
        (asset) => asset.id !== h.present.activeAssetId,
      );
      return historyPush(
        { ...h, present: stripSnap(h.present) },
        stripSnap({ assets: assetsNext, activeAssetId: null }),
      );
    });
  }

  async function importElectron() {
    const opened = await window.electron.invoke(CROP_COMMANDS.OPEN_IMAGES);
    if (!opened?.length) return;
    const mapped: StudioImage[] = opened.map(
      (item: {
        path: string;
        name: string;
        width: number;
        height: number;
        thumb: string;
        url: string;
        dir?: string;
      }) => ({
        id: crypto.randomUUID(),
        name: item.name,
        width: item.width,
        height: item.height,
        path: item.path,
        url: item.url,
        thumb: item.thumb,
        dir: item.dir || parentDir(item.path),
      }),
    );
    setImages((prev) => [...prev, ...mapped]);
    setActiveImageId(mapped[0].id);
    const folder = mapped[mapped.length - 1]?.dir;
    if (folder) setOutputDir(folder);
  }

  async function importFiles(list: FileList | null) {
    if (!list?.length) return;
    const mapped: StudioImage[] = [];
    for (const file of Array.from(list)) {
      const url = URL.createObjectURL(file);
      const decoded = await loadImage(url);
      const filePath = (file as File & { path?: string }).path;
      const dir = filePath ? parentDir(filePath) : undefined;
      mapped.push({
        id: crypto.randomUUID(),
        name: file.name,
        width: decoded.naturalWidth,
        height: decoded.naturalHeight,
        url,
        path: filePath,
        dir,
        thumb: await sourceThumb(url, decoded.naturalWidth, decoded.naturalHeight),
      });
    }
    setImages((prev) => [...prev, ...mapped]);
    setActiveImageId(mapped[0].id);
    const folder = mapped[mapped.length - 1]?.dir;
    if (folder) setOutputDir(folder);
  }

  async function chooseDir() {
    if (!hasElectron()) {
      setStatus(s.needDesktop);
      return;
    }
    const dir = await window.electron.invoke(CROP_COMMANDS.SELECT_OUTPUT);
    if (dir) setOutputDir(dir);
  }

  function enginePayload() {
    return {
      model,
      scale: String(effectiveScale(Number(scale), doubleUp)),
      gpuId,
      saveImageAs: format,
      compression: 0,
      tileSize: null,
      ttaMode: false,
      outputDir,
      prefix,
    };
  }

  async function recoverUnwritable(error: unknown): Promise<boolean> {
    if (!String(error).includes("OUTPUT_NOT_WRITABLE")) return false;
    setStatus(s.notWritable);
    const dir = await window.electron.invoke(CROP_COMMANDS.SELECT_OUTPUT);
    if (dir) {
      setOutputDir(dir);
      setStatus(s.notWritable);
    }
    return true;
  }

  async function upscaleWhole() {
    if (!image?.path || !hasElectron()) {
      setStatus(s.needDesktop);
      return;
    }
    if (!outputDir) {
      setStatus(s.needDir);
      return;
    }
    setBusy(true);
    setProg({ label: "正在加载模型", percent: null, overall: null, stage: "load" });
    try {
      const result = await window.electron.invoke(CROP_COMMANDS.UPSCALE_IMAGE, {
        ...enginePayload(),
        imagePath: image.path,
      });
      const id = crypto.randomUUID();
      setImages((prev) => [
        ...prev,
        {
          id,
          name: result.name,
          width: result.width,
          height: result.height,
          path: result.path,
          url: result.url,
          thumb: result.thumb,
          parentId: image.id,
        },
      ]);
      setActiveImageId(id);
      setShowCompare(true);
      setStatus(s.upscaled + " " + result.name);
      setProg({ label: s.done, percent: 100, overall: 100, stage: "done" });
    } catch (error) {
      if (await recoverUnwritable(error)) {
        setProg({ label: s.notWritable, percent: null, overall: null, stage: "error" });
      } else {
        const message = String(error);
        setStatus(message);
        setProg({ label: s.failed, percent: null, overall: null, stage: "error", error: message });
      }
    } finally {
      setBusy(false);
    }
  }

  async function upscaleAssets(which: StudioAsset[]) {
    if (!hasElectron()) {
      setStatus(s.needDesktop);
      return;
    }
    if (!outputDir) {
      setStatus(s.needDir);
      return;
    }
    const jobs = which
      .map((asset, index) => {
        const source = images.find((item) => item.id === asset.sourceId);
        if (!source?.path) return null;
        return {
          imagePath: source.path,
          selection: asset.selection,
          padding,
          format,
          outputDir,
          prefix,
          index: index + 1,
          assetId: asset.id,
          sourcePath: source.path,
          scale: effectiveScale(Number(scale), doubleUp),
        };
      })
      .filter(Boolean);
    if (!jobs.length) {
      setStatus(s.needDesktop);
      return;
    }
    setBusy(true);
    setProg({ label: "正在加载模型", percent: null, overall: 0, stage: "load", item: 1, itemCount: jobs.length });
    try {
      const result = await window.electron.invoke(CROP_COMMANDS.UPSCALE_ASSETS, {
        ...enginePayload(),
        jobs,
      });
      const added: StudioImage[] = (result.images || []).map(
        (item: StudioImage & { path: string }) => ({
          ...item,
          id: crypto.randomUUID(),
          parentId: image?.id,
        }),
      );
      setImages((prev) => [...prev, ...added]);
      if (added[0]) setActiveImageId(added[0].id);
      setStatus(`${s.upscaled} ${added.length}`);
      setProg({ label: s.done, percent: 100, overall: 100, stage: "done", item: added.length, itemCount: jobs.length });
    } catch (error) {
      if (await recoverUnwritable(error)) {
        setProg({ label: s.notWritable, percent: null, overall: null, stage: "error" });
      } else {
        const message = String(error);
        setStatus(message);
        setProg({ label: s.failed, percent: null, overall: null, stage: "error", error: message });
      }
    } finally {
      setBusy(false);
    }
  }

  async function exportAssets(which: StudioAsset[]) {
    if (!which.length) {
      setStatus(s.emptySel);
      return;
    }
    if (hasElectron()) {
      if (!outputDir) {
        setStatus(s.needDir);
        return;
      }
      const jobs = which
        .map((asset, index) => {
          const source = images.find((item) => item.id === asset.sourceId);
          if (!source?.path) return null;
          return {
            imagePath: source.path,
            selection: asset.selection,
            padding,
            format,
            outputDir,
            prefix,
            index: index + 1,
            sourcePath: source.path,
            scale: 1,
          };
        })
        .filter(Boolean);
      if (!jobs.length) {
        setStatus(s.needDesktop);
        return;
      }
      setBusy(true);
      try {
        const result =
          jobs.length === 1
            ? {
                paths: [
                  (
                    await window.electron.invoke(CROP_COMMANDS.EXPORT, jobs[0])
                  ).path,
                ],
              }
            : await window.electron.invoke(CROP_COMMANDS.EXPORT_BATCH, { jobs });
        setStatus(`${s.exported} ${result.paths.length}`);
      } catch (error) {
        if (!(await recoverUnwritable(error))) setStatus(String(error));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (format === "jpg") {
      setStatus(s.jpgWarn);
    }
    for (let index = 0; index < which.length; index++) {
      const asset = which[index];
      const source = images.find((item) => item.id === asset.sourceId);
      if (!source) continue;
      const pixels = await rasterize(source.url, source.width, source.height);
      const cropped = cropRGBA(pixels, source.width, source.height, asset.selection, {
        padding,
      });
      if (!cropped?.width) continue;
      const name = hdOutputName(source.name, 1, "png", index);
      downloadPng(cropped.data, cropped.width, cropped.height, name);
    }
    setStatus(s.exported);
  }

  async function runAutoSplit() {
    if (!image) return;
    setBusy(true);
    try {
      let selections: Selection[] = [];
      if (hasElectron() && image.path) {
        selections = await window.electron.invoke(CROP_COMMANDS.AUTO_SPLIT, {
          imagePath: image.path,
          threshold,
          minArea,
          mergeDistance,
        });
      } else {
        const pixels = await rasterize(image.url, image.width, image.height);
        selections = autoSplitAlpha(
          pixels,
          image.width,
          image.height,
          { threshold, minArea, mergeDistance },
          4,
        );
      }
      if (!selections.length) {
        setStatus(lang === "zh" ? "没有找到分离的透明素材" : "No separate sprites found");
        return;
      }
      const created: StudioAsset[] = selections.map((selection, index) => ({
        id: crypto.randomUUID(),
        sourceId: image.id,
        name: `${lang === "zh" ? "分离" : "part"} ${assets.length + index + 1}`,
        selection,
      }));
      setHistory((h) =>
        historyPush(
          { ...h, present: stripSnap(h.present) },
          stripSnap({
            assets: [...h.present.assets, ...created],
            activeAssetId: created[0].id,
          }),
        ),
      );
      created.forEach((asset) => refreshThumb(asset));
      setStatus(`${s.splitDone} ${created.length}`);
    } catch (error) {
      setStatus(String(error));
    } finally {
      setBusy(false);
    }
  }

  const modelIds = [...Object.keys(MODELS), ...customModels];
  const activeAsset = assets.find((asset) => asset.id === activeAssetId) || null;
  const risk = assessScaleRisk({
    slider: Number(scale) || 1,
    doubleUpscayl: doubleUp,
    width: image?.width || 0,
    height: image?.height || 0,
    ramMB: caps.ramMB,
    vramMB: caps.vramMB,
  });
  const sized = image
    ? {
        width: image.width * risk.effectiveScale,
        height: image.height * risk.effectiveScale,
      }
    : null;

  function openToolMenu(event: MouseEvent) {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY });
  }

  return (
    <div
      data-theme={theme}
      className="crop-studio flex h-screen w-screen flex-col overflow-hidden bg-[var(--cs-bg)] text-[var(--cs-text)]"
    >
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-[var(--cs-border)] bg-[var(--cs-header)] px-2">
        <img src="./icon.png" alt="" className="mr-2 h-7 w-7 rounded-md" />
        <div className="mr-2 flex flex-col leading-tight">
          <span className="text-[13px] font-semibold tracking-wide">{s.app}</span>
          <span className="text-[10px] text-[var(--cs-faint)]">{s.appEn}</span>
        </div>
        <ToolButton
          active={tool === "select"}
          title={s.select}
          onClick={() => setTool("select")}
        >
          <PointerIcon />
        </ToolButton>
        <ToolButton
          active={tool === "rect"}
          title={s.rect}
          onClick={() => setTool("rect")}
          onContextMenu={(event) => openToolMenu(event)}
        >
          <RectIcon />
        </ToolButton>
        <ToolButton
          active={tool === "square"}
          title={s.square}
          onClick={() => setTool("square")}
          onContextMenu={openToolMenu}
        >
          <SquareIcon />
        </ToolButton>
        <ToolButton
          active={tool === "ellipse"}
          title={s.ellipse}
          onClick={() => setTool("ellipse")}
          onContextMenu={openToolMenu}
        >
          <EllipseIcon />
        </ToolButton>
        <ToolButton
          active={tool === "circle"}
          title={s.circle}
          onClick={() => setTool("circle")}
          onContextMenu={openToolMenu}
        >
          <CircleIcon />
        </ToolButton>
        <ToolButton
          active={tool === "freehand"}
          title={s.freehand}
          onClick={() => setTool("freehand")}
          onContextMenu={openToolMenu}
        >
          <LassoIcon />
        </ToolButton>
        <ToolButton
          active={tool === "polygon"}
          title={s.polygon}
          onClick={() => setTool("polygon")}
          onContextMenu={openToolMenu}
        >
          <PolyIcon />
        </ToolButton>
        <span className="mx-1 h-5 w-px bg-[var(--cs-line)]" />
        <ToolButton
          active={false}
          title={s.undo}
          disabled={!canUndo(history)}
          onClick={() => historyStep.current("undo")}
        >
          <UndoIcon />
        </ToolButton>
        <ToolButton
          active={false}
          title={s.redo}
          disabled={!canRedo(history)}
          onClick={() => historyStep.current("redo")}
        >
          <RedoIcon />
        </ToolButton>
        <ToolButton active={false} title={s.deleteSel} onClick={removeActive}>
          <TrashIcon />
        </ToolButton>
        <ToolButton
          active={false}
          title={s.fit}
          onClick={() => editorRef.current?.fit()}
        >
          <FitIcon />
        </ToolButton>
        <span className="mx-1 h-5 w-px bg-[var(--cs-line)]" />
        <ToolButton
          active={false}
          title={s.panels}
          onClick={() => {
            const panel = leftRef.current;
            if (!panel) return;
            if (panel.isCollapsed()) panel.expand();
            else panel.collapse();
          }}
        >
          <PanelIcon />
        </ToolButton>
        <ToolButton
          active={false}
          title={s.panels}
          onClick={() => {
            const panel = rightRef.current;
            if (!panel) return;
            if (panel.isCollapsed()) panel.expand();
            else panel.collapse();
          }}
        >
          <PanelIcon flip />
        </ToolButton>
        <div className="ml-auto flex items-center gap-2 text-[11px] text-[var(--cs-subtle)]">
          <span>
            {s.zoom} {zoom}%
          </span>
          {image && (
            <span>
              {image.width}×{image.height}
            </span>
          )}
          <label className="flex items-center gap-1">
            <select
              data-theme-select="1"
              aria-label={s.theme}
              className="crop-field crop-field-inline"
              value={theme}
              onChange={(event) => {
                const next = event.target.value as StudioTheme;
                setTheme(next);
                window.localStorage.setItem(THEME_KEY, next);
              }}
            >
              <option value="black">{s.themeBlack}</option>
              <option value="white">{s.themeWhite}</option>
              <option value="gray">{s.themeGray}</option>
            </select>
          </label>
          <button
            className="rounded-md px-2 py-1 hover:bg-[var(--cs-hover)]"
            onClick={() => setAboutOpen(true)}
          >
            {s.about}
          </button>
          <button
            className="rounded-md px-2 py-1 hover:bg-[var(--cs-hover)]"
            onClick={() => setLang((value) => (value === "zh" ? "en" : "zh"))}
          >
            {s.lang}
          </button>
          <button
            className="rounded-md px-2 py-1 hover:bg-[var(--cs-hover)]"
            onClick={() => {
              if (window.location.protocol === "file:") {
                window.location.href = "./classic.html";
              } else {
                window.location.href = "/classic";
              }
            }}
          >
            {s.classic}
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1">
        <ResizablePanelGroup direction="horizontal">
          <ResizablePanel
            ref={leftRef}
            defaultSize={18}
            minSize={12}
            collapsible
            collapsedSize={0}
            className="bg-[var(--cs-panel)]"
          >
            <aside className="flex h-full flex-col">
              <div className="flex items-center justify-between border-b border-[var(--cs-border)] px-3 py-2">
                <span className="text-[11px] uppercase tracking-wider text-[var(--cs-label)]">
                  {s.sources}
                </span>
                <button
                  className="rounded-md bg-[var(--cs-accent)] px-2 py-1 text-[11px] font-medium text-white"
                  onClick={() =>
                    hasElectron() ? importElectron() : fileRef.current?.click()
                  }
                >
                  {s.import}
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  hidden
                  onChange={(event) => importFiles(event.target.files)}
                />
              </div>
              <div className="crop-scroll min-h-0 flex-1 overflow-auto p-2">
                {images.length === 0 && (
                  <p className="px-1 text-[12px] leading-relaxed text-[var(--cs-muted)]">
                    {s.noImage}
                  </p>
                )}
                {images.map((item) => (
                  <button
                    key={item.id}
                    className={`mb-1 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left ${
                      item.id === activeImageId
                        ? "bg-[var(--cs-selected)]"
                        : "hover:bg-[var(--cs-row)]"
                    }`}
                    onClick={() => setActiveImageId(item.id)}
                  >
                    {item.thumb ? (
                      <img alt="" src={item.thumb} className="h-10 w-10 rounded object-contain" />
                    ) : (
                      <span className="flex h-10 w-10 items-center justify-center rounded bg-[var(--cs-thumb)] text-[10px] text-[var(--cs-faint)]">
                        IMG
                      </span>
                    )}
                    <span className="min-w-0">
                      <span className="block truncate text-[12px]">{item.name}</span>
                      <span className="block text-[10px] text-[var(--cs-faint)]">
                        {item.parentId ? s.child : s.original} · {item.width}×{item.height}
                      </span>
                    </span>
                  </button>
                ))}
                <div className="mt-3 px-1 text-[11px] uppercase tracking-wider text-[var(--cs-label)]">
                  {s.assets}
                </div>
                {visible.length === 0 && (
                  <p className="px-1 pt-2 text-[12px] leading-relaxed text-[var(--cs-muted)]">
                    {s.noAssets}
                  </p>
                )}
                {visible.map((asset) => (
                  <div
                    key={asset.id}
                    className={`mt-1 flex items-center gap-2 rounded-md px-2 py-1 ${
                      asset.id === activeAssetId ? "bg-[var(--cs-selected)]" : "hover:bg-[var(--cs-row)]"
                    }`}
                  >
                    <button
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      onClick={() =>
                        setHistory((h) => ({
                          ...h,
                          present: { ...h.present, activeAssetId: asset.id },
                        }))
                      }
                    >
                      {thumbs[thumbStorageKey(asset.id, asset.selection)] ? (
                        <img
                          alt=""
                          src={thumbs[thumbStorageKey(asset.id, asset.selection)]}
                          className="h-10 w-10 rounded bg-[var(--cs-thumb)] object-contain"
                        />
                      ) : (
                        <span className="h-10 w-10 rounded bg-[var(--cs-thumb)]" />
                      )}
                      <span className="truncate text-[12px]">{asset.name}</span>
                    </button>
                    <button
                      className="text-[11px] text-[var(--cs-danger)]"
                      onClick={() =>
                        setHistory((h) =>
                          historyPush(
                            { ...h, present: stripSnap(h.present) },
                            stripSnap({
                              assets: h.present.assets.filter((item) => item.id !== asset.id),
                              activeAssetId:
                                h.present.activeAssetId === asset.id
                                  ? null
                                  : h.present.activeAssetId,
                            }),
                          ),
                        )
                      }
                    >
                      {s.delete}
                    </button>
                  </div>
                ))}
              </div>
            </aside>
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel defaultSize={58} minSize={30}>
            <div className="relative h-full">
              <EditorCanvas
                ref={editorRef}
                image={image}
                beforeUrl={parent?.url || null}
                showCompare={showCompare && !!parent}
                compare={compare}
                assets={visible}
                activeAssetId={activeAssetId}
                tool={tool}
                spaceDown={spaceDown}
                onZoom={setZoom}
                onActivate={(id) =>
                  setHistory((h) => ({
                    ...h,
                    present: { ...h.present, activeAssetId: id },
                  }))
                }
                onBeginEdit={() => {
                  dragOrigin.current = historyRef.current.present;
                }}
                onPreview={(id, selection) =>
                  setHistory((h) => ({
                    ...h,
                    present: {
                      ...h.present,
                      activeAssetId: id,
                      assets: h.present.assets.map((asset) =>
                        asset.id === id ? { ...asset, selection } : asset,
                      ),
                    },
                  }))
                }
                onCommitEdit={() => {
                  const start = dragOrigin.current;
                  dragOrigin.current = null;
                  if (!start) return;
                  const current = historyRef.current.present;
                  const changed = current.assets.find((asset, index) => {
                    return (
                      JSON.stringify(asset.selection) !==
                      JSON.stringify(start.assets[index]?.selection)
                    );
                  });
                  setHistory((h) => {
                    if (
                      JSON.stringify(start.assets.map((item) => item.selection)) ===
                      JSON.stringify(h.present.assets.map((item) => item.selection))
                    ) {
                      return h;
                    }
                    return historyPush(
                      { ...h, present: stripSnap(start) },
                      stripSnap(h.present),
                    );
                  });
                  if (changed) refreshThumb(changed);
                }}
                selectMode={selectMode}
                onCommitNew={(selection, mods) => {
                  if (!image) return;
                  const mode = mods?.alt ? "subtract" : mods?.shift ? "add" : selectMode;
                  const current = assets.find((asset) => asset.id === activeAssetId && asset.sourceId === image.id);
                  if (mode !== "new" && current && selection.type !== "compound") {
                    const next = applySelectionOp(current.selection, selection, mode);
                    const updated = { ...current, selection: next, thumb: undefined };
                    setHistory((h) =>
                      historyPush(
                        { ...h, present: stripSnap(h.present) },
                        stripSnap({
                          assets: h.present.assets.map((asset) =>
                            asset.id === current.id ? updated : asset,
                          ),
                          activeAssetId: current.id,
                        }),
                      ),
                    );
                    refreshThumb(updated);
                    return;
                  }
                  const id = crypto.randomUUID();
                  const asset: StudioAsset = {
                    id,
                    sourceId: image.id,
                    name: `${lang === "zh" ? "素材" : "asset"} ${assets.length + 1}`,
                    selection,
                  };
                  setHistory((h) =>
                    historyPush(
                      { ...h, present: stripSnap(h.present) },
                      stripSnap({
                        assets: [...h.present.assets, asset],
                        activeAssetId: id,
                      }),
                    ),
                  );
                  refreshThumb(asset);
                }}
              />
              {parent && (
                <label className="absolute bottom-3 left-1/2 flex w-[min(420px,80%)] -translate-x-1/2 items-center gap-2 rounded-full bg-[var(--cs-compare)] px-3 py-1.5 text-[11px] backdrop-blur">
                  <input
                    type="checkbox"
                    checked={showCompare}
                    onChange={(event) => setShowCompare(event.target.checked)}
                  />
                  {s.compare}
                  <input
                    className="flex-1"
                    type="range"
                    min={0}
                    max={100}
                    value={compare}
                    onChange={(event) => setCompare(Number(event.target.value))}
                  />
                </label>
              )}
            </div>
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel
            ref={rightRef}
            defaultSize={24}
            minSize={16}
            collapsible
            collapsedSize={0}
            className="bg-[var(--cs-panel)]"
          >
            <aside className="crop-scroll flex h-full flex-col gap-3 overflow-auto p-3 text-[12px]">
              <Field label={s.model}>
                <select
                  className="crop-field"
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                >
                  {modelIds.map((id) => (
                    <option key={id} value={id}>
                      {MODEL_LABEL[id] || id}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={`${s.scale} ${scale}×`}>
                <div className="flex items-center gap-2">
                  <input
                    className="min-w-0 flex-1"
                    type="range"
                    min={1}
                    max={16}
                    step={1}
                    value={scale}
                    aria-label={s.scale}
                    onChange={(event) => setScale(event.target.value)}
                  />
                  {risk.warn && (
                    <span className="risk-wrap relative" data-risk="1">
                      <svg className="risk-icon h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-label="scale-risk">
                        <path d="M9.836 3.244c.963-1.665 3.365-1.665 4.328 0l8.967 15.504c.963 1.667-.24 3.752-2.165 3.752H3.034c-1.926 0-3.128-2.085-2.165-3.752ZM12 8.5a.75.75 0 0 0-.75.75v4.5a.75.75 0 0 0 1.5 0v-4.5A.75.75 0 0 0 12 8.5Zm1 9a1 1 0 1 0-2 0 1 1 0 0 0 2 0Z" />
                      </svg>
                      <span className="risk-tip" role="tooltip">
                        {risk.reasons.join("；")}
                      </span>
                    </span>
                  )}
                </div>
                <label className="mt-1 flex items-center gap-2 text-[11px] text-[var(--cs-subtle)]">
                  <input type="checkbox" checked={doubleUp} onChange={(event) => setDoubleUp(event.target.checked)} />
                  {s.doubleUp}
                </label>
                {sized && (
                  <p className="mt-1 text-[11px] text-[var(--cs-muted)]">
                    {sized.width} × {sized.height}
                  </p>
                )}
              </Field>
              <p className="text-[11px] leading-relaxed text-[var(--cs-muted)]">{s.hintUpscale}</p>
              <button className="crop-action" disabled={busy} onClick={upscaleWhole}>
                {s.upscaleImage}
              </button>
              {(prog || busy) && (
                <div
                  className="rounded-md border border-[var(--cs-progress-border)] bg-[var(--cs-progress-bg)] p-2 text-[var(--cs-progress-text)]"
                  data-progress="1"
                >
                  <div className="flex items-center justify-between text-[13px] font-medium">
                    <span>{prog?.error ? s.failed : prog?.label || "正在加载模型"}</span>
                    <span>{prog?.percent == null ? "" : `${Math.round(prog.percent)}%`}</span>
                  </div>
                  {prog?.itemCount && prog.itemCount > 1 && (
                    <p className="text-[12px] text-[var(--cs-progress-sub)]">
                      {prog.item}/{prog.itemCount}
                      {prog.overall != null ? ` · 总体 ${Math.round(prog.overall)}%` : ""}
                    </p>
                  )}
                  <div
                    className={`relative mt-2 h-3 overflow-hidden rounded bg-[var(--cs-progress-track)] ${
                      prog?.percent == null && !prog?.error ? "progress-indeterminate" : ""
                    }`}
                  >
                    <div
                      className="h-full rounded bg-[var(--cs-accent)]"
                      style={{
                        width: `${prog?.error ? 100 : Math.max(0, Math.min(100, prog?.percent ?? 0))}%`,
                        background: prog?.error ? "var(--cs-progress-error)" : "var(--cs-progress-fill)",
                      }}
                    />
                  </div>
                  {prog?.error && (
                    <p className="mt-1 whitespace-pre-wrap text-[12px] text-[var(--cs-danger-text)]">{prog.error}</p>
                  )}
                  {busy && (
                    <button
                      className="mt-2 rounded-md border border-[var(--cs-danger)] px-2 py-1 text-[12px] text-[var(--cs-danger-text)]"
                      onClick={() => {
                        if (hasElectron()) window.electron.send(ELECTRON_COMMANDS.STOP);
                        setBusy(false);
                        setProg({ label: "已取消", percent: null, overall: null, stage: "cancel" });
                        setStatus("已取消");
                      }}
                    >
                      {s.cancel}
                    </button>
                  )}
                </div>
              )}
              <button
                className="crop-action"
                disabled={busy || !activeAsset}
                onClick={() => activeAsset && upscaleAssets([activeAsset])}
              >
                {s.upscaleOne}
              </button>
              <button
                className="crop-action"
                disabled={busy || visible.length === 0}
                onClick={() => upscaleAssets(assets)}
              >
                {s.upscaleAll}
              </button>

              <div className="mt-1 border-t border-[var(--cs-border)] pt-3">
                <div className="mb-2 text-[11px] uppercase tracking-wider text-[var(--cs-label)]">
                  {s.autosplit}
                </div>
                <Num label={s.threshold} value={threshold} min={0} max={255} onChange={setThreshold} />
                <Num label={s.minArea} value={minArea} min={1} max={1000000} onChange={setMinArea} />
                <Num
                  label={s.merge}
                  value={mergeDistance}
                  min={0}
                  max={512}
                  onChange={setMergeDistance}
                />
                <button className="crop-action mt-2" disabled={busy || !image} onClick={runAutoSplit}>
                  {s.autosplitRun}
                </button>
              </div>

              <div className="border-t border-[var(--cs-border)] pt-3">
                <Num label={s.padding} value={padding} min={0} max={256} onChange={setPadding} />
                <Field label={s.format}>
                  <select
                    className="crop-field"
                    value={format}
                    onChange={(event) =>
                      setFormat(event.target.value as "png" | "jpg" | "webp")
                    }
                  >
                    <option value="png">PNG</option>
                    <option value="webp">WebP</option>
                    <option value="jpg">JPG</option>
                  </select>
                </Field>
                {format === "jpg" && (
                  <p className="mt-1 text-[11px] text-[var(--cs-warn)]">{s.jpgWarn}</p>
                )}
                <Field label={s.outDir}>
                  <div className="flex gap-1">
                    <input className="crop-field" readOnly value={outputDir} placeholder="—" />
                    <button className="shrink-0 rounded-md bg-[var(--cs-hover)] px-2" onClick={chooseDir}>
                      {s.chooseDir}
                    </button>
                  </div>
                </Field>
                <Field label={s.prefix}>
                  <input
                    className="crop-field"
                    value={prefix}
                    onChange={(event) => setPrefix(event.target.value)}
                  />
                </Field>
                <button
                  className="crop-action mt-2"
                  disabled={busy || !activeAsset}
                  onClick={() => activeAsset && exportAssets([activeAsset])}
                >
                  {s.exportOne}
                </button>
                <button
                  className="crop-action"
                  disabled={busy || assets.length === 0}
                  onClick={() => exportAssets(assets)}
                >
                  {s.exportAll}
                </button>
              </div>

              <details className="border-t border-[var(--cs-border)] pt-2 text-[11px] text-[var(--cs-muted)]">
                <summary className="cursor-pointer">{s.advanced}</summary>
                <label className="mt-2 block">
                  {s.gpu}
                  <input
                    className="crop-field mt-1"
                    value={gpuId}
                    onChange={(event) => setGpuId(event.target.value)}
                    placeholder="auto"
                  />
                </label>
                <p className="mt-2">compression 0 · tile auto · TTA off</p>
              </details>
              {status && (
                <p className="whitespace-pre-wrap break-all text-[11px] leading-relaxed text-[var(--cs-body)]">
                  {status}
                </p>
              )}
            </aside>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
      {menu && (
        <div
          className="fixed z-50 min-w-[160px] rounded-md border border-[var(--cs-menu-border)] bg-[var(--cs-header)] p-1 text-[12px] shadow-lg"
          style={{ left: menu.x, top: menu.y }}
          data-selection-menu="1"
          onMouseLeave={() => setMenu(null)}
        >
          {(
            [
              ["new", s.newSel],
              ["add", s.addSel],
              ["subtract", s.subSel],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              className="block w-full rounded px-2 py-1 text-left hover:bg-[var(--cs-selected)]"
              onClick={() => {
                setSelectMode(mode);
                setMenu(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {aboutOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" data-about="1">
          <div className="max-w-md rounded-lg border border-[var(--cs-menu-border)] bg-[var(--cs-header)] p-5 text-[13px] leading-relaxed">
            <div className="mb-3 flex items-center gap-3">
              <img src="./icon.png" alt="" className="h-12 w-12 rounded-lg" />
              <div>
                <p className="text-base font-semibold">图锐高清工作台</p>
                <p className="text-[12px] text-[var(--cs-muted)]">TuRui Studio 1.1.3</p>
              </div>
            </div>
            <p>本程序基于 Upscayl v2.15.1 修改，遵循 AGPL-3.0。上游：https://github.com/upscayl/upscayl</p>
            <p className="mt-2">AI 模型与 upscayl-bin 仍使用 Upscayl 随附的文件，许可见 Real-ESRGAN_LICENSE.txt 与各模型作者声明。本程序不重新许可这些模型。</p>
            <button className="mt-4 rounded-md bg-[var(--cs-accent)] px-3 py-1 text-white" onClick={() => setAboutOpen(false)}>
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="mt-2 block text-[11px] text-[var(--cs-subtle)]">
      {label}
      <div className="mt-1">{children}</div>
    </label>
  );
}

function Num({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="mt-2 block text-[11px] text-[var(--cs-subtle)]">
      <span className="mb-1 block whitespace-nowrap">{label}</span>
      <input
        className="crop-field"
        type="number"
        min={min}
        max={max}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

function ToolButton({
  active,
  title,
  onClick,
  onContextMenu,
  children,
  disabled,
}: {
  active: boolean;
  title: string;
  onClick: () => void;
  onContextMenu?: (event: MouseEvent) => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      title={title}
      data-tip={title}
      disabled={disabled}
      onClick={onClick}
      onContextMenu={onContextMenu}
      className={`cs-has-tip flex h-8 w-8 items-center justify-center rounded-md ${
        active ? "bg-[var(--cs-accent)] text-white" : "text-[var(--cs-icon)] hover:bg-[var(--cs-hover)]"
      } disabled:opacity-30`}
    >
      {children}
    </button>
  );
}

function PointerIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <path d="M3 2.5 12.5 8 8 9.2 6.2 13.5Z" />
    </svg>
  );
}
function RectIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <rect x="2.5" y="4" width="11" height="8" />
    </svg>
  );
}
function SquareIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <rect x="3" y="3" width="10" height="10" />
    </svg>
  );
}
function EllipseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <ellipse cx="8" cy="8" rx="6" ry="4" />
    </svg>
  );
}
function CircleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <circle cx="8" cy="8" r="5" />
    </svg>
  );
}
function LassoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <path d="M3 10c1-4 3-7 6-6 3 1 4 5 2 7-2 2-6 1-8-1" />
    </svg>
  );
}
function PolyIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <path d="M3 12 8 3l5 4-2 6Z" />
      <circle cx="3" cy="12" r="1" fill="currentColor" />
      <circle cx="8" cy="3" r="1" fill="currentColor" />
      <circle cx="13" cy="7" r="1" fill="currentColor" />
    </svg>
  );
}
function UndoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <path d="M6 4 3 7l3 3" />
      <path d="M3 7h6.5a3.5 3.5 0 1 1 0 7H8" />
    </svg>
  );
}
function RedoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <path d="M10 4 13 7l-3 3" />
      <path d="M13 7H6.5a3.5 3.5 0 1 0 0 7H8" />
    </svg>
  );
}
function TrashIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <path d="M3 4.5h10M6 4.5V3h4v1.5M5 6.5l.5 6h5l.5-6" />
    </svg>
  );
}
function FitIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3" />
    </svg>
  );
}
function PanelIcon({ flip }: { flip?: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      style={flip ? { transform: "scaleX(-1)" } : undefined}
    >
      <rect x="2" y="3" width="12" height="10" />
      <path d="M6 3v10" />
    </svg>
  );
}

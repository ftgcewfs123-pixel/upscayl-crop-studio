import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ImperativePanelHandle } from "react-resizable-panels";
import { MODELS } from "../../../common/models-list";
import { CROP_COMMANDS } from "../../../common/crop-commands";
import { ELECTRON_COMMANDS } from "../../../common/electron-commands";
import {
  autoSplitAlpha,
  canRedo,
  canUndo,
  cropRGBA,
  historyInit,
  historyPush,
  historyRedo,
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
  width: number,
  height: number,
  selection: Selection,
) {
  if (width * height > 6_000_000) return "";
  const pixels = await rasterize(url, width, height);
  const cropped = cropRGBA(pixels, width, height, selection, { padding: 0 });
  if (!cropped || !cropped.width) return "";
  const canvas = document.createElement("canvas");
  canvas.width = cropped.width;
  canvas.height = cropped.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const copy = new Uint8ClampedArray(cropped.data.length);
  copy.set(cropped.data);
  ctx.putImageData(new ImageData(copy, cropped.width, cropped.height), 0, 0);
  const max = 144;
  const scale = Math.min(1, max / cropped.width, max / cropped.height);
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(cropped.width * scale));
  out.height = Math.max(1, Math.round(cropped.height * scale));
  out.getContext("2d")?.drawImage(canvas, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

export default function CropStudio() {
  initCustomModels();
  const customModels = useAtomValue(customModelIdsAtom);
  const setModelIds = useSetAtom(customModelIdsAtom);
  const [lang, setLang] = useState<Lang>("zh");
  const s = t(lang);
  const [images, setImages] = useState<StudioImage[]>([]);
  const [activeImageId, setActiveImageId] = useState<string | null>(null);
  const [history, setHistory] = useState<History<Snap>>(
    historyInit({ assets: [], activeAssetId: null }),
  );
  const historyRef = useRef(history);
  historyRef.current = history;
  const dragOrigin = useRef<Snap | null>(null);
  const [tool, setTool] = useState<Tool>("rect");
  const [spaceDown, setSpaceDown] = useState(false);
  const [model, setModel] = useState("upscayl-standard-4x");
  const [scale, setScale] = useState("4");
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
    if (!hasElectron()) return;
    const onModels = (_event: unknown, data: string[]) => setModelIds(data);
    window.electron.on(ELECTRON_COMMANDS.CUSTOM_MODEL_FILES_LIST, onModels);
    const onProgress = (
      _event: unknown,
      data: { message?: string },
    ) => {
      if (data?.message) setStatus(data.message);
    };
    window.electron.on(CROP_COMMANDS.PROGRESS, onProgress);
  }, [setModelIds]);

  useEffect(() => {
    if (hasElectron()) return;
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
      const meta = event.ctrlKey || event.metaKey;
      if (meta && event.key.toLowerCase() === "z") {
        event.preventDefault();
        setHistory((h) => (event.shiftKey ? historyRedo(h) : historyUndo(h)));
        return;
      }
      if (meta && event.key.toLowerCase() === "y") {
        event.preventDefault();
        setHistory((h) => historyRedo(h));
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

  function refreshThumb(asset: StudioAsset) {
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
        setHistory((h) => ({
          ...h,
          present: {
            ...h.present,
            assets: h.present.assets.map((item) =>
              item.id === asset.id ? { ...item, thumb } : item,
            ),
          },
        }));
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
      return historyPush(h, { assets: assetsNext, activeAssetId: null });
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
      }) => ({
        id: crypto.randomUUID(),
        name: item.name,
        width: item.width,
        height: item.height,
        path: item.path,
        url: item.url,
        thumb: item.thumb,
      }),
    );
    setImages((prev) => [...prev, ...mapped]);
    setActiveImageId(mapped[0].id);
  }

  async function importFiles(list: FileList | null) {
    if (!list?.length) return;
    const mapped: StudioImage[] = [];
    for (const file of Array.from(list)) {
      const url = URL.createObjectURL(file);
      const decoded = await loadImage(url);
      mapped.push({
        id: crypto.randomUUID(),
        name: file.name,
        width: decoded.naturalWidth,
        height: decoded.naturalHeight,
        url,
        thumb: await sourceThumb(url, decoded.naturalWidth, decoded.naturalHeight),
      });
    }
    setImages((prev) => [...prev, ...mapped]);
    setActiveImageId(mapped[0].id);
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
      scale,
      gpuId,
      saveImageAs: format,
      compression: 0,
      tileSize: null,
      ttaMode: false,
      outputDir,
      prefix,
    };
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
    } catch (error) {
      setStatus(String(error));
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
        };
      })
      .filter(Boolean);
    if (!jobs.length) {
      setStatus(s.needDesktop);
      return;
    }
    setBusy(true);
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
    } catch (error) {
      setStatus(String(error));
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
        setStatus(String(error));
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
      const name = `${prefix}${String(index + 1).padStart(3, "0")}.png`;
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
        historyPush(h, {
          assets: [...h.present.assets, ...created],
          activeAssetId: created[0].id,
        }),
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

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#141418] text-[#ececf1]">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-[#2c2c34] bg-[#1c1c22] px-2">
        <div className="mr-2 flex flex-col leading-tight">
          <span className="text-[13px] font-semibold tracking-wide">{s.app}</span>
          <span className="text-[10px] text-[#8d8d9a]">{s.appEn}</span>
        </div>
        <ToolButton
          active={tool === "select"}
          title={s.select}
          onClick={() => setTool("select")}
        >
          <PointerIcon />
        </ToolButton>
        <ToolButton active={tool === "rect"} title={s.rect} onClick={() => setTool("rect")}>
          <RectIcon />
        </ToolButton>
        <ToolButton
          active={tool === "square"}
          title={s.square}
          onClick={() => setTool("square")}
        >
          <SquareIcon />
        </ToolButton>
        <ToolButton
          active={tool === "ellipse"}
          title={s.ellipse}
          onClick={() => setTool("ellipse")}
        >
          <EllipseIcon />
        </ToolButton>
        <ToolButton
          active={tool === "circle"}
          title={s.circle}
          onClick={() => setTool("circle")}
        >
          <CircleIcon />
        </ToolButton>
        <ToolButton
          active={tool === "freehand"}
          title={s.freehand}
          onClick={() => setTool("freehand")}
        >
          <LassoIcon />
        </ToolButton>
        <ToolButton
          active={tool === "polygon"}
          title={s.polygon}
          onClick={() => setTool("polygon")}
        >
          <PolyIcon />
        </ToolButton>
        <span className="mx-1 h-5 w-px bg-[#34343e]" />
        <ToolButton
          active={false}
          title={s.undo}
          disabled={!canUndo(history)}
          onClick={() => setHistory((h) => historyUndo(h))}
        >
          <UndoIcon />
        </ToolButton>
        <ToolButton
          active={false}
          title={s.redo}
          disabled={!canRedo(history)}
          onClick={() => setHistory((h) => historyRedo(h))}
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
        <span className="mx-1 h-5 w-px bg-[#34343e]" />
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
        <div className="ml-auto flex items-center gap-2 text-[11px] text-[#b7b7c2]">
          <span>
            {s.zoom} {zoom}%
          </span>
          {image && (
            <span>
              {image.width}×{image.height}
            </span>
          )}
          <button
            className="rounded-md px-2 py-1 hover:bg-[#2a2a32]"
            onClick={() => setLang((value) => (value === "zh" ? "en" : "zh"))}
          >
            {s.lang}
          </button>
          <button
            className="rounded-md px-2 py-1 hover:bg-[#2a2a32]"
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
            className="bg-[#1a1a20]"
          >
            <aside className="flex h-full flex-col">
              <div className="flex items-center justify-between border-b border-[#2c2c34] px-3 py-2">
                <span className="text-[11px] uppercase tracking-wider text-[#9a9aa6]">
                  {s.sources}
                </span>
                <button
                  className="rounded-md bg-[#4c8dff] px-2 py-1 text-[11px] font-medium text-white"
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
                  <p className="px-1 text-[12px] leading-relaxed text-[#8e8e9a]">
                    {s.noImage}
                  </p>
                )}
                {images.map((item) => (
                  <button
                    key={item.id}
                    className={`mb-1 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left ${
                      item.id === activeImageId
                        ? "bg-[#2a3348]"
                        : "hover:bg-[#24242c]"
                    }`}
                    onClick={() => setActiveImageId(item.id)}
                  >
                    {item.thumb ? (
                      <img alt="" src={item.thumb} className="h-10 w-10 rounded object-contain" />
                    ) : (
                      <span className="flex h-10 w-10 items-center justify-center rounded bg-[#111] text-[10px] text-[#888]">
                        IMG
                      </span>
                    )}
                    <span className="min-w-0">
                      <span className="block truncate text-[12px]">{item.name}</span>
                      <span className="block text-[10px] text-[#8a8a96]">
                        {item.parentId ? s.child : s.original} · {item.width}×{item.height}
                      </span>
                    </span>
                  </button>
                ))}
                <div className="mt-3 px-1 text-[11px] uppercase tracking-wider text-[#9a9aa6]">
                  {s.assets}
                </div>
                {visible.length === 0 && (
                  <p className="px-1 pt-2 text-[12px] leading-relaxed text-[#8e8e9a]">
                    {s.noAssets}
                  </p>
                )}
                {visible.map((asset) => (
                  <div
                    key={asset.id}
                    className={`mt-1 flex items-center gap-2 rounded-md px-2 py-1 ${
                      asset.id === activeAssetId ? "bg-[#2a3348]" : "hover:bg-[#24242c]"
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
                      {asset.thumb ? (
                        <img
                          alt=""
                          src={asset.thumb}
                          className="h-10 w-10 rounded bg-[#111] object-contain"
                        />
                      ) : (
                        <span className="h-10 w-10 rounded bg-[#111]" />
                      )}
                      <span className="truncate text-[12px]">{asset.name}</span>
                    </button>
                    <button
                      className="text-[11px] text-[#f07178]"
                      onClick={() =>
                        setHistory((h) =>
                          historyPush(h, {
                            assets: h.present.assets.filter((item) => item.id !== asset.id),
                            activeAssetId:
                              h.present.activeAssetId === asset.id
                                ? null
                                : h.present.activeAssetId,
                          }),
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
                    return historyPush({ ...h, present: start }, h.present);
                  });
                  if (changed) refreshThumb(changed);
                }}
                onCommitNew={(selection) => {
                  if (!image) return;
                  const id = crypto.randomUUID();
                  const asset: StudioAsset = {
                    id,
                    sourceId: image.id,
                    name: `${lang === "zh" ? "素材" : "asset"} ${assets.length + 1}`,
                    selection,
                  };
                  setHistory((h) =>
                    historyPush(h, {
                      assets: [...h.present.assets, asset],
                      activeAssetId: id,
                    }),
                  );
                  refreshThumb(asset);
                }}
              />
              {parent && (
                <label className="absolute bottom-3 left-1/2 flex w-[min(420px,80%)] -translate-x-1/2 items-center gap-2 rounded-full bg-[#111118cc] px-3 py-1.5 text-[11px] backdrop-blur">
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
            className="bg-[#1a1a20]"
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
              <Field label={s.scale}>
                <select
                  className="crop-field"
                  value={scale}
                  onChange={(event) => setScale(event.target.value)}
                >
                  <option value="2">2×</option>
                  <option value="3">3×</option>
                  <option value="4">4×</option>
                </select>
              </Field>
              <p className="text-[11px] leading-relaxed text-[#9a9aa8]">{s.hintUpscale}</p>
              <button className="crop-action" disabled={busy} onClick={upscaleWhole}>
                {s.upscaleImage}
              </button>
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
                onClick={() => upscaleAssets(visible)}
              >
                {s.upscaleAll}
              </button>
              {busy && hasElectron() && (
                <button
                  className="rounded-md border border-[#f07178] px-2 py-1 text-[#f07178]"
                  onClick={() => window.electron.send(ELECTRON_COMMANDS.STOP)}
                >
                  {s.stop}
                </button>
              )}

              <div className="mt-1 border-t border-[#2c2c34] pt-3">
                <div className="mb-2 text-[11px] uppercase tracking-wider text-[#9a9aa6]">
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

              <div className="border-t border-[#2c2c34] pt-3">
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
                  <p className="mt-1 text-[11px] text-[#f0c674]">{s.jpgWarn}</p>
                )}
                <Field label={s.outDir}>
                  <div className="flex gap-1">
                    <input className="crop-field" readOnly value={outputDir} placeholder="—" />
                    <button className="shrink-0 rounded-md bg-[#2a2a32] px-2" onClick={chooseDir}>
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

              <details className="border-t border-[#2c2c34] pt-2 text-[11px] text-[#9a9aa8]">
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
                <p className="whitespace-pre-wrap break-all text-[11px] leading-relaxed text-[#c5c5d0]">
                  {status}
                </p>
              )}
            </aside>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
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
    <label className="mt-2 block text-[11px] text-[#b7b7c2]">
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
    <label className="mt-2 block text-[11px] text-[#b7b7c2]">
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
  children,
  disabled,
}: {
  active: boolean;
  title: string;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-8 w-8 items-center justify-center rounded-md ${
        active ? "bg-[#4c8dff] text-white" : "text-[#d5d5de] hover:bg-[#2a2a32]"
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

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  containsPoint,
  displayScale,
  ellipseFromDrag,
  cachedDisplayMask,
  ellipseHandlePoint,
  type DisplayMask,
  fitView,
  handlePoint,
  imageOrigin,
  imageToScreen,
  movePolygonNode,
  rectFromAnchor,
  resizeEllipseHandle,
  resizeRectHandle,
  screenToImage,
  simplifyPolygon,
  translateSelection,
  zoomAtPoint,
  type HandleId,
  type Point,
  type Selection,
  type ViewState,
} from "../../../crop-core";

export type StudioImage = {
  id: string;
  name: string;
  width: number;
  height: number;
  url: string;
  path?: string;
  /** Folder that contained the file. Set on import so the output directory can follow it. */
  dir?: string;
  thumb?: string;
  parentId?: string;
};

export type StudioAsset = {
  id: string;
  sourceId: string;
  name: string;
  selection: Selection;
  thumb?: string;
};

export type Tool =
  | "select"
  | "rect"
  | "square"
  | "ellipse"
  | "circle"
  | "freehand"
  | "polygon";

export type EditorHandle = {
  fit: () => void;
  cancelPolygon: () => void;
  popPolygonPoint: () => void;
};

type Drag =
  | { kind: "pan"; sx: number; sy: number; panX: number; panY: number }
  | { kind: "freehand"; points: Point[] }
  | { kind: "rect"; x0: number; y0: number; square: boolean }
  | { kind: "ellipse"; x0: number; y0: number; circle: boolean }
  | {
      kind: "move";
      id: string;
      origin: Point;
      start: Selection;
    }
  | {
      kind: "handle";
      id: string;
      handle: HandleId;
      start: Selection;
    }
  | { kind: "node"; id: string; index: number; start: Selection };

const HANDLES: HandleId[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export const EditorCanvas = forwardRef<
  EditorHandle,
  {
    image: StudioImage | null;
    beforeUrl: string | null;
    showCompare: boolean;
    compare: number;
    assets: StudioAsset[];
    activeAssetId: string | null;
    tool: Tool;
    selectMode: "new" | "add" | "subtract";
    spaceDown: boolean;
    onCommitNew: (
      selection: Selection,
      mods?: { shift?: boolean; alt?: boolean },
    ) => void;
    onBeginEdit: () => void;
    onPreview: (id: string, selection: Selection) => void;
    onCommitEdit: () => void;
    onActivate: (id: string) => void;
    onZoom: (percent: number) => void;
  }
>(function EditorCanvas(props, ref) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<ViewState>({
    zoom: 1,
    panX: 0,
    panY: 0,
    canvasWidth: 1,
    canvasHeight: 1,
    imageWidth: 1,
    imageHeight: 1,
  });
  const viewRef = useRef(view);
  viewRef.current = view;
  const dragRef = useRef<Drag | null>(null);
  const displayRef = useRef<Map<string, DisplayMask>>(new Map());
  const maskCacheRef = useRef<Map<string, DisplayMask>>(new Map());
  const [polygon, setPolygon] = useState<Point[]>([]);
  const [draft, setDraft] = useState<Selection | null>(null);
  const draftRef = useRef<Selection | null>(null);
  const setDraftSel = (selection: Selection | null) => {
    draftRef.current = selection;
    setDraft(selection);
  };
  const polygonRef = useRef(polygon);
  polygonRef.current = polygon;
  const propsRef = useRef(props);
  propsRef.current = props;

  useImperativeHandle(ref, () => ({
    fit: () => setView((v) => fitView(v)),
    cancelPolygon: () => {
      setPolygon([]);
      draftRef.current = null;
      setDraft(null);
    },
    popPolygonPoint: () => setPolygon((pts) => pts.slice(0, -1)),
  }));

  useEffect(() => {
    props.onZoom(Math.round(view.zoom * 100));
  }, [view.zoom]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const apply = () => {
      const rect = el.getBoundingClientRect();
      setView((v) => ({
        ...v,
        canvasWidth: Math.max(1, rect.width),
        canvasHeight: Math.max(1, rect.height),
      }));
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setView((v) => ({
      ...v,
      zoom: 1,
      panX: 0,
      panY: 0,
      imageWidth: props.image?.width || 1,
      imageHeight: props.image?.height || 1,
    }));
    setPolygon([]);
    setDraft(null);
    displayRef.current.clear();
    maskCacheRef.current.clear();
  }, [props.image?.id]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, view.canvasWidth);
    const height = Math.max(1, view.canvasHeight);
    const bitmapW = Math.round(width * dpr);
    const bitmapH = Math.round(height * dpr);
    if (canvas.width !== bitmapW || canvas.height !== bitmapH) {
      canvas.width = bitmapW;
      canvas.height = bitmapH;
    }
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const drawSel = (sel: Selection, active: boolean) => {
      ctx.beginPath();
      traceSelection(ctx, sel, view);
      ctx.fillStyle = active ? "rgba(76, 141, 255, 0.28)" : "rgba(76, 141, 255, 0.14)";
      ctx.strokeStyle = active ? "#8cbcff" : "#4c8dff";
      ctx.lineWidth = active ? 1.75 : 1;
      if (sel.type !== "mask") {
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fill();
      }
      if (!active || props.tool !== "select") return;
      const points = handlePoints(sel);
      for (const p of points) {
        const s = imageToScreen(p.x, p.y, view);
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#1d4ed8";
        ctx.lineWidth = 1;
        ctx.fillRect(s.x - 4, s.y - 4, 8, 8);
        ctx.strokeRect(s.x - 4, s.y - 4, 8, 8);
      }
    };
    const alive = new Set(props.assets.map((asset) => asset.id));
    displayRef.current.forEach((_mask, key) => {
      if (!alive.has(key)) displayRef.current.delete(key);
    });
    for (const asset of props.assets) {
      const active = asset.id === props.activeAssetId;
      if (asset.selection.type === "compound") {
        const next = cachedDisplayMask(
          maskCacheRef.current,
          asset.id,
          displayRef.current.get(asset.id) ?? null,
          asset.selection,
        );
        if (next) {
          displayRef.current.set(asset.id, next);
          drawDisplayMask(ctx, next, view, active);
        }
      } else {
        displayRef.current.delete(asset.id);
        drawSel(asset.selection, active);
      }
    }
    if (draft) drawSel(draft, true);
    if (polygon.length) {
      ctx.beginPath();
      polygon.forEach((p, i) => {
        const s = imageToScreen(p.x, p.y, view);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.strokeStyle = "#f5d76e";
      ctx.lineWidth = 1.4;
      ctx.stroke();
      polygon.forEach((p, i) => {
        const s = imageToScreen(p.x, p.y, view);
        ctx.beginPath();
        ctx.arc(s.x, s.y, i === 0 ? 5 : 3, 0, Math.PI * 2);
        ctx.fillStyle = i === 0 ? "#f5d76e" : "#ffffff";
        ctx.fill();
      });
    }
    if (props.showCompare) {
      const x = (props.compare / 100) * width;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }, [
    view,
    props.assets,
    props.activeAssetId,
    props.tool,
    draft,
    polygon,
    props.showCompare,
    props.compare,
  ]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const cursor = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      };
      const factor = event.deltaY > 0 ? 0.9 : 1.11;
      setView((v) => zoomAtPoint(v, cursor, v.zoom * factor));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const toImage = (event: React.PointerEvent) => {
    const rect = wrapRef.current!.getBoundingClientRect();
    const screen = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
    return {
      screen,
      image: screenToImage(screen.x, screen.y, viewRef.current),
    };
  };

  const hitTest = (imagePt: Point) => {
    const thresh = 8 / Math.max(0.0001, displayScale(viewRef.current));
    const active = propsRef.current.assets.find(
      (a) => a.id === propsRef.current.activeAssetId,
    );
    if (active && propsRef.current.tool === "select") {
      if (active.selection.type === "polygon") {
        for (let i = 0; i < active.selection.points.length; i++) {
          const p = active.selection.points[i];
          if (Math.hypot(p.x - imagePt.x, p.y - imagePt.y) <= thresh) {
            return { kind: "node" as const, id: active.id, index: i, sel: active.selection };
          }
        }
      }
      if (active.selection.type === "rect" || active.selection.type === "ellipse") {
        for (const handle of HANDLES) {
          const p =
            active.selection.type === "rect"
              ? handlePoint(active.selection, handle)
              : ellipseHandlePoint(active.selection, handle);
          if (Math.hypot(p.x - imagePt.x, p.y - imagePt.y) <= thresh) {
            return { kind: "handle" as const, id: active.id, handle, sel: active.selection };
          }
        }
      }
    }
    const assets = propsRef.current.assets;
    for (let i = assets.length - 1; i >= 0; i--) {
      if (containsPoint(assets[i].selection, imagePt.x, imagePt.y)) {
        return { kind: "body" as const, id: assets[i].id, sel: assets[i].selection };
      }
    }
    return null;
  };

  return (
    <div ref={wrapRef} className="crop-checker relative h-full w-full overflow-hidden">
      {props.image && (
        <>
          {props.showCompare && props.beforeUrl && (
            <img
              alt=""
              src={props.beforeUrl}
              draggable={false}
              style={imageStyle(props.image, view)}
            />
          )}
          <img
            alt=""
            src={props.image.url}
            draggable={false}
            style={{
              ...imageStyle(props.image, view),
              clipPath:
                props.showCompare && props.beforeUrl
                  ? `inset(0 ${100 - props.compare}% 0 0)`
                  : undefined,
            }}
          />
        </>
      )}
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full"
        style={{
          cursor: props.spaceDown
            ? "grab"
            : props.tool === "select"
              ? "default"
              : props.selectMode === "add"
                ? plusCursor
                : props.selectMode === "subtract"
                  ? minusCursor
                  : "crosshair",
          touchAction: "none",
        }}
        onMouseDown={(event) => {
          if (event.button === 1) event.preventDefault();
        }}
        onPointerDown={(event) => {
          if (!props.image) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const { image } = toImage(event);
          const viewNow = viewRef.current;
          if (event.button === 1 || props.spaceDown) {
            dragRef.current = {
              kind: "pan",
              sx: event.clientX,
              sy: event.clientY,
              panX: viewNow.panX,
              panY: viewNow.panY,
            };
            return;
          }
          if (event.button !== 0 || props.tool === "polygon") return;
          if (props.tool === "select") {
            const hit = hitTest(image);
            if (!hit) return;
            props.onActivate(hit.id);
            props.onBeginEdit();
            if (hit.kind === "node") {
              dragRef.current = { kind: "node", id: hit.id, index: hit.index, start: hit.sel };
            } else if (hit.kind === "handle") {
              dragRef.current = { kind: "handle", id: hit.id, handle: hit.handle, start: hit.sel };
            } else {
              dragRef.current = { kind: "move", id: hit.id, origin: image, start: hit.sel };
            }
            return;
          }
          if (props.tool === "freehand") {
            dragRef.current = { kind: "freehand", points: [image] };
            setDraftSel({ type: "polygon", points: [image] });
            return;
          }
          if (props.tool === "rect" || props.tool === "square") {
            dragRef.current = {
              kind: "rect",
              x0: image.x,
              y0: image.y,
              square: props.tool === "square" || event.shiftKey,
            };
            return;
          }
          dragRef.current = {
            kind: "ellipse",
            x0: image.x,
            y0: image.y,
            circle: props.tool === "circle" || event.shiftKey,
          };
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current;
          if (!drag) return;
          const { image } = toImage(event);
          if (drag.kind === "pan") {
            setView((v) => ({
              ...v,
              panX: drag.panX + (event.clientX - drag.sx),
              panY: drag.panY + (event.clientY - drag.sy),
            }));
            return;
          }
          if (drag.kind === "freehand") {
            const last = drag.points[drag.points.length - 1];
            if (Math.hypot(last.x - image.x, last.y - image.y) >= 0.75) {
              drag.points.push(image);
              setDraftSel({ type: "polygon", points: drag.points.slice() });
            }
            return;
          }
          if (drag.kind === "rect") {
            setDraftSel(
              rectFromAnchor(
                { x: drag.x0, y: drag.y0 },
                image,
                drag.square || event.shiftKey,
              ),
            );
            return;
          }
          if (drag.kind === "ellipse") {
            setDraftSel(
              ellipseFromDrag(
                drag.x0,
                drag.y0,
                image.x,
                image.y,
                drag.circle || event.shiftKey,
              ),
            );
            return;
          }
          if (drag.kind === "move") {
            props.onPreview(
              drag.id,
              translateSelection(
                drag.start,
                image.x - drag.origin.x,
                image.y - drag.origin.y,
              ),
            );
            return;
          }
          if (drag.kind === "handle") {
            if (drag.start.type === "rect") {
              props.onPreview(drag.id, resizeRectHandle(drag.start, drag.handle, image));
            } else if (drag.start.type === "ellipse") {
              props.onPreview(drag.id, resizeEllipseHandle(drag.start, drag.handle, image));
            }
            return;
          }
          if (drag.kind === "node" && drag.start.type === "polygon") {
            props.onPreview(drag.id, movePolygonNode(drag.start, drag.index, image));
          }
        }}
        onPointerUp={(event) => {
          const drag = dragRef.current;
          dragRef.current = null;
          if (props.tool === "polygon" && event.button === 0 && !props.spaceDown) {
            const { screen, image } = toImage(event);
            const pts = polygonRef.current;
            if (pts.length >= 3) {
              const start = imageToScreen(pts[0].x, pts[0].y, viewRef.current);
              if (Math.hypot(start.x - screen.x, start.y - screen.y) <= 8) {
                props.onCommitNew(
                  { type: "polygon", points: pts },
                  { shift: event.shiftKey, alt: event.altKey },
                );
                setPolygon([]);
                return;
              }
            }
            setPolygon(pts.concat([image]));
            return;
          }
          if (!drag) return;
          if (drag.kind === "pan") return;
          if (drag.kind === "freehand") {
            const points = simplifyPolygon(drag.points, 0.8);
            setDraftSel(null);
            if (points.length >= 3) {
              props.onCommitNew(
                { type: "polygon", points },
                { shift: event.shiftKey, alt: event.altKey },
              );
            }
            return;
          }
          if (drag.kind === "rect" || drag.kind === "ellipse") {
            const sel = draftRef.current;
            setDraftSel(null);
            if (!sel) return;
            if (sel.type === "rect" && (sel.w < 1 || sel.h < 1)) return;
            if (sel.type === "ellipse" && (sel.rx < 0.5 || sel.ry < 0.5)) return;
            props.onCommitNew(sel, { shift: event.shiftKey, alt: event.altKey });
            return;
          }
          props.onCommitEdit();
        }}
        onDoubleClick={() => {
          if (props.tool !== "polygon") return;
          setPolygon((pts) => {
            const next = pts.slice(0, -1);
            if (next.length >= 3) props.onCommitNew({ type: "polygon", points: next });
            return [];
          });
        }}
      />
    </div>
  );
});

const plusCursor =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'><path d='M10 2h4v8h8v4h-8v8h-4v-8H2v-4h8z' fill='%2322c55e'/></svg>\") 12 12, crosshair";
const minusCursor =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'><path d='M2 10h20v4H2z' fill='%23f07178'/></svg>\") 12 12, crosshair";

function drawDisplayMask(
  ctx: CanvasRenderingContext2D,
  grid: DisplayMask,
  view: ViewState,
  active: boolean,
) {
  const canvas = document.createElement("canvas");
  canvas.width = grid.cols;
  canvas.height = grid.rows;
  const gtx = canvas.getContext("2d");
  if (!gtx) return;
  const image = gtx.createImageData(grid.cols, grid.rows);
  const alpha = active ? 96 : 48;
  const filled = (x: number, y: number) =>
    x >= 0 &&
    y >= 0 &&
    x < grid.cols &&
    y < grid.rows &&
    grid.data[y * grid.cols + x] >= 128;
  for (let y = 0; y < grid.rows; y++) {
    for (let x = 0; x < grid.cols; x++) {
      const i = y * grid.cols + x;
      const cov = grid.data[i] / 255;
      const edge =
        grid.data[i] >= 128 &&
        !(filled(x - 1, y) && filled(x + 1, y) && filled(x, y - 1) && filled(x, y + 1));
      image.data[i * 4] = edge ? 214 : 76;
      image.data[i * 4 + 1] = edge ? 230 : 141;
      image.data[i * 4 + 2] = 255;
      image.data[i * 4 + 3] = edge ? 255 : Math.round(cov * alpha);
    }
  }
  gtx.putImageData(image, 0, 0);
  const topLeft = imageToScreen(grid.originX, grid.originY, view);
  const bottomRight = imageToScreen(
    grid.originX + grid.stepX * grid.cols,
    grid.originY + grid.stepY * grid.rows,
    view,
  );
  ctx.drawImage(
    canvas,
    topLeft.x,
    topLeft.y,
    bottomRight.x - topLeft.x,
    bottomRight.y - topLeft.y,
  );
}

function imageStyle(image: StudioImage, view: ViewState): CSSProperties {
  const scale = displayScale(view);
  const origin = imageOrigin(view);
  return {
    position: "absolute",
    left: origin.x,
    top: origin.y,
    width: image.width * scale,
    height: image.height * scale,
    maxWidth: "none",
    pointerEvents: "none",
    userSelect: "none",
    imageRendering: scale >= 3 ? "pixelated" : "auto",
  };
}

function traceSelection(
  ctx: CanvasRenderingContext2D,
  sel: Selection,
  view: ViewState,
) {
  if (sel.type === "rect") {
    const a = imageToScreen(sel.x, sel.y, view);
    const b = imageToScreen(sel.x + sel.w, sel.y + sel.h, view);
    ctx.rect(a.x, a.y, b.x - a.x, b.y - a.y);
    return;
  }
  if (sel.type === "ellipse") {
    const c = imageToScreen(sel.cx, sel.cy, view);
    const rx = Math.abs(imageToScreen(sel.cx + sel.rx, sel.cy, view).x - c.x);
    const ry = Math.abs(imageToScreen(sel.cx, sel.cy + sel.ry, view).y - c.y);
    ctx.ellipse(c.x, c.y, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2);
    return;
  }
  if (sel.type === "polygon" && sel.points.length) {
    sel.points.forEach((p, i) => {
      const s = imageToScreen(p.x, p.y, view);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    ctx.closePath();
    return;
  }
  if (sel.type === "compound") {
    for (const part of sel.parts) traceSelection(ctx, part.shape, view);
    return;
  }
  if (sel.type === "mask") {
    for (let row = 0; row < sel.rows.length; row++) {
      const runs = sel.rows[row];
      for (let i = 0; i < runs.length; i += 2) {
        const a = imageToScreen(sel.x + runs[i], sel.y + row, view);
        const b = imageToScreen(sel.x + runs[i + 1], sel.y + row + 1, view);
        ctx.rect(a.x, a.y, Math.max(1, b.x - a.x), Math.max(1, b.y - a.y));
      }
    }
  }
}

function handlePoints(sel: Selection): Point[] {
  if (sel.type === "rect") return HANDLES.map((h) => handlePoint(sel, h));
  if (sel.type === "ellipse") return HANDLES.map((h) => ellipseHandlePoint(sel, h));
  if (sel.type === "polygon") return sel.points;
  return [];
}

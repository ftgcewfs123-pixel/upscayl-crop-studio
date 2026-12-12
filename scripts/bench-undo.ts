/**
 * Undo/redo cost of the v1.1.2 path versus the current path.
 * Run: npx tsx scripts/bench-undo.ts
 *
 * v1.1.2 on each undo:
 *   - structuredClone of the whole present (geometry + any stored thumbs)
 *   - canvas calls syncDisplayMask, which restamps every shape because the
 *     selection got shorter
 */
import { performance } from "node:perf_hooks";
import {
  applySelectionOp,
  cachedDisplayMask,
  historyInit,
  historyPush,
  historyRedo,
  historyUndo,
  syncDisplayMask,
  type DisplayMask,
  type Selection,
  type ShapeSelection,
} from "../crop-core/index";

type Snap = {
  assets: { id: string; selection: Selection; thumb?: string }[];
  activeAssetId: string | null;
};

const OPS = 50;
const SIZES = [
  { name: "1080p", width: 1920, height: 1080 },
  { name: "4K", width: 3840, height: 2160 },
  { name: "8K", width: 7680, height: 4320 },
  { name: "16x of 1080p", width: 1920 * 16, height: 1080 * 16 },
];

function shapeAt(i: number, w: number, h: number): ShapeSelection {
  const x = ((i * 47) % 60) / 100 * w;
  const y = ((i * 29) % 55) / 100 * h;
  const rw = w * 0.18;
  const rh = h * 0.14;
  const kind = i % 6;
  if (kind === 0 || kind === 1) return { type: "rect", x, y, w: rw, h: rh };
  if (kind === 2) {
    return { type: "ellipse", cx: x + rw / 2, cy: y + rh / 2, rx: rw / 2, ry: rh / 2 };
  }
  if (kind === 3) {
    return { type: "ellipse", cx: x + rw / 2, cy: y + rh / 2, rx: rw / 2, ry: rw / 2 };
  }
  const points = [];
  const n = 80;
  for (let k = 0; k < n; k++) {
    const t = (k / n) * Math.PI * 2;
    points.push({
      x: x + rw * (0.5 + 0.5 * Math.cos(t)) + (k % 5),
      y: y + rh * (0.5 + 0.5 * Math.sin(t) * (k % 2 === 0 ? 1 : 0.8)),
    });
  }
  return { type: "polygon", points };
}

function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p: number) =>
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
  return {
    n: sorted.length,
    median: Math.round(at(0.5) * 100) / 100,
    p95: Math.round(at(0.95) * 100) / 100,
    max: Math.round(sorted[sorted.length - 1] * 100) / 100,
  };
}

function buildHistory(width: number, height: number) {
  let selection: Selection | null = null;
  let history = historyInit<Snap>({ assets: [], activeAssetId: null });
  const thumb = "data:image/png;base64," + "A".repeat(8000);
  for (let i = 0; i < OPS; i++) {
    const mode = i === 0 ? "new" : i % 5 === 0 ? "subtract" : "add";
    selection = applySelectionOp(selection, shapeAt(i, width, height), mode);
    const asset = { id: "a", selection, thumb };
    history = historyPush(history, { assets: [asset], activeAssetId: "a" });
  }
  return history;
}

function oldCanvasUndo(historyStart: ReturnType<typeof buildHistory>) {
  let history = historyStart;
  let mask: DisplayMask | null = null;
  const forward: Selection[] = [];
  for (let i = 0; i <= OPS; i++) {
    const sel = history.present.assets[0]?.selection;
    if (sel) forward.push(sel);
    if (i === OPS) break;
    history = historyUndo(history);
  }
  history = historyStart;
  const times: number[] = [];
  mask = syncDisplayMask(null, forward[forward.length - 1]);
  for (let i = 0; i < OPS; i++) {
    const t0 = performance.now();
    history = historyUndo(history);
    const sel = history.present.assets[0]?.selection;
    if (sel && sel.type === "compound") mask = syncDisplayMask(mask, sel);
    else mask = null;
    times.push(performance.now() - t0);
  }
  const redoTimes: number[] = [];
  for (let i = 0; i < OPS; i++) {
    const t0 = performance.now();
    history = historyRedo(history);
    const sel = history.present.assets[0]?.selection;
    if (sel && sel.type === "compound") mask = syncDisplayMask(mask, sel);
    else mask = null;
    redoTimes.push(performance.now() - t0);
  }
  return { undo: stats(times), redo: stats(redoTimes) };
}

function newCanvasUndo(historyStart: ReturnType<typeof buildHistory>) {
  const steps: Selection[] = [];
  let walker = historyStart;
  for (let i = 0; i <= OPS; i++) {
    const sel = walker.present.assets[0]?.selection;
    if (sel) steps.push(sel);
    if (i === OPS) break;
    walker = historyUndo(walker);
  }
  steps.reverse();
  const cache = new Map<string, DisplayMask>();
  let prev: DisplayMask | null = null;
  for (const selection of steps) {
    if (selection.type === "compound") prev = cachedDisplayMask(cache, "a", prev, selection);
  }
  let history = historyStart;
  const times: number[] = [];
  for (let i = steps.length - 2; i >= 0; i--) {
    const t0 = performance.now();
    history = historyUndo(history);
    const selection = steps[i];
    if (selection.type === "compound") {
      prev = cachedDisplayMask(cache, "a", prev, selection);
    }
    times.push(performance.now() - t0);
  }
  const redoTimes: number[] = [];
  for (let i = 1; i < steps.length; i++) {
    const t0 = performance.now();
    history = historyRedo(history);
    const selection = steps[i];
    if (selection.type === "compound") {
      prev = cachedDisplayMask(cache, "a", prev, selection);
    }
    redoTimes.push(performance.now() - t0);
  }
  return { undo: stats(times), redo: stats(redoTimes) };
}

function main() {
  const rows = [];
  for (const size of SIZES) {
    const history = buildHistory(size.width, size.height);
    const heapBefore = process.memoryUsage().heapUsed;
    const result = oldCanvasUndo(history);
    const after = newCanvasUndo(history);
    const heapAfter = process.memoryUsage().heapUsed;
    rows.push({
      size: size.name,
      width: size.width,
      height: size.height,
      ops: OPS,
      undoMs: result.undo,
      redoMs: result.redo,
      newUndoMs: after.undo,
      newRedoMs: after.redo,
      heapDeltaMB: Math.round((heapAfter - heapBefore) / (1024 * 1024) * 10) / 10,
    });
    console.error(JSON.stringify(rows[rows.length - 1]));
  }
  console.log(JSON.stringify(rows, null, 2));
}

main();

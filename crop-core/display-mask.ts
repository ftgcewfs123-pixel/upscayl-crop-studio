import { boundsOf, containsPoint, coverageAt, maskCoverage } from "./geometry";
import type { Bounds, Selection, ShapeSelection } from "./types";

export type DisplayMask = {
  data: Uint8Array;
  cols: number;
  rows: number;
  originX: number;
  originY: number;
  stepX: number;
  stepY: number;
  partCount: number;
  key: string;
};

function partsOf(selection: Selection): { op: "add" | "subtract"; shape: ShapeSelection }[] {
  if (selection.type === "compound") return selection.parts;
  return [{ op: "add", shape: selection }];
}

export function maskForBounds(
  bounds: Bounds,
  maxCells = 384,
  partCount = 0,
  key = "",
): DisplayMask {
  const cols = Math.max(2, Math.min(maxCells, Math.ceil(bounds.w)));
  const rows = Math.max(2, Math.min(maxCells, Math.ceil(bounds.h)));
  return {
    data: new Uint8Array(cols * rows),
    cols,
    rows,
    originX: bounds.x,
    originY: bounds.y,
    stepX: bounds.w / cols,
    stepY: bounds.h / rows,
    partCount,
    key,
  };
}

function cellCoverage(
  shape: ShapeSelection,
  x: number,
  y: number,
  stepX: number,
  stepY: number,
): number {
  let hits = 0;
  const n = 2;
  for (let j = 0; j < n; j++) {
    const py = y + ((j + 0.5) / n - 0.5) * stepY;
    for (let i = 0; i < n; i++) {
      const px = x + ((i + 0.5) / n - 0.5) * stepX;
      if (containsPoint(shape, px, py)) hits += 1;
    }
  }
  return hits / (n * n);
}

/** Blend one shape into the cells it touches. Earlier shapes stay as they are. */
export function stampShape(
  mask: DisplayMask,
  shape: ShapeSelection,
  op: "add" | "subtract",
): void {
  const bounds = boundsOf(shape);
  if (!bounds) return;
  let x0 = Math.floor((bounds.x - mask.originX) / mask.stepX) - 1;
  let y0 = Math.floor((bounds.y - mask.originY) / mask.stepY) - 1;
  let x1 = Math.ceil((bounds.x + bounds.w - mask.originX) / mask.stepX) + 1;
  let y1 = Math.ceil((bounds.y + bounds.h - mask.originY) / mask.stepY) + 1;
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x1 > mask.cols) x1 = mask.cols;
  if (y1 > mask.rows) y1 = mask.rows;
  for (let y = y0; y < y1; y++) {
    const iy = mask.originY + (y + 0.5) * mask.stepY;
    for (let x = x0; x < x1; x++) {
      const ix = mask.originX + (x + 0.5) * mask.stepX;
      const cov = cellCoverage(shape, ix, iy, mask.stepX, mask.stepY);
      if (cov === 0) continue;
      const i = y * mask.cols + x;
      const acc = mask.data[i] / 255;
      const next = op === "add" ? acc + cov - acc * cov : acc * (1 - cov);
      mask.data[i] = Math.round(Math.min(1, Math.max(0, next)) * 255);
    }
  }
}

function resample(prev: DisplayMask, next: DisplayMask): void {
  for (let y = 0; y < next.rows; y++) {
    const iy = next.originY + (y + 0.5) * next.stepY;
    const py = (iy - prev.originY) / prev.stepY - 0.5;
    for (let x = 0; x < next.cols; x++) {
      const ix = next.originX + (x + 0.5) * next.stepX;
      const px = (ix - prev.originX) / prev.stepX - 0.5;
      const sx = Math.max(0, Math.min(prev.cols - 1, Math.round(px)));
      const sy = Math.max(0, Math.min(prev.rows - 1, Math.round(py)));
      if (
        ix < prev.originX ||
        iy < prev.originY ||
        ix >= prev.originX + prev.stepX * prev.cols ||
        iy >= prev.originY + prev.stepY * prev.rows
      ) {
        continue;
      }
      next.data[y * next.cols + x] = prev.data[sy * prev.cols + sx];
    }
  }
}

/**
 * Keep the previous display mask and stamp only the newest shape.
 * Going backwards (undo) is not a stamp: callers should reuse a cached mask.
 */
export function syncDisplayMask(
  prev: DisplayMask | null,
  selection: Selection,
  maxCells = 384,
): DisplayMask | null {
  if (selection.type !== "compound") return null;
  const bounds = boundsOf(selection);
  if (!bounds) return null;
  const count = selection.parts.length;
  const key = JSON.stringify(selection);
  if (prev && prev.key === key) return prev;
  const prefix = JSON.stringify({
    type: "compound",
    parts: selection.parts.slice(0, -1),
  });
  if (prev && prev.key === prefix) {
    let mask = prev;
    const same =
      Math.abs(prev.originX - bounds.x) < 1e-6 &&
      Math.abs(prev.originY - bounds.y) < 1e-6 &&
      Math.abs(prev.stepX * prev.cols - bounds.w) < 1e-3 &&
      Math.abs(prev.stepY * prev.rows - bounds.h) < 1e-3;
    if (!same) {
      mask = maskForBounds(bounds, maxCells, prev.partCount, prefix);
      resample(prev, mask);
    }
    const last = selection.parts[count - 1];
    stampShape(mask, last.shape, last.op);
    mask.partCount = count;
    mask.key = key;
    return mask;
  }
  const mask = maskForBounds(bounds, maxCells, 0, key);
  for (const part of selection.parts) stampShape(mask, part.shape, part.op);
  mask.partCount = count;
  mask.key = key;
  return mask;
}

/**
 * Full-resolution coverage. Each op is written only inside its own bounds.
 * Accumulation stays in float and is rounded once, so the bytes match
 * `referenceCoverage` / `maskCoverage`.
 */
export function incrementalCoverage(
  selection: Selection,
  width: number,
  height: number,
  samples = 4,
): Uint8Array {
  const acc = new Float32Array(width * height);
  for (const part of partsOf(selection)) {
    const bounds = boundsOf(part.shape);
    if (!bounds) continue;
    const x0 = Math.max(0, Math.floor(bounds.x));
    const y0 = Math.max(0, Math.floor(bounds.y));
    const x1 = Math.min(width, Math.ceil(bounds.x + bounds.w));
    const y1 = Math.min(height, Math.ceil(bounds.y + bounds.h));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const cov = coverageAt(part.shape, x, y, samples);
        if (cov === 0) continue;
        const i = y * width + x;
        const prev = acc[i];
        acc[i] = part.op === "add" ? prev + cov - prev * cov : prev * (1 - cov);
      }
    }
  }
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < acc.length; i++) {
    const value = acc[i];
    if (value <= 0) mask[i] = 0;
    else if (value >= 1) mask[i] = 255;
    else mask[i] = Math.round(value * 255);
  }
  return mask;
}

const MASK_CACHE_LIMIT = 64;
const MASK_CACHE_BYTES = 32 * 1024 * 1024;

function cloneMask(mask: DisplayMask): DisplayMask {
  return {
    data: new Uint8Array(mask.data),
    cols: mask.cols,
    rows: mask.rows,
    originX: mask.originX,
    originY: mask.originY,
    stepX: mask.stepX,
    stepY: mask.stepY,
    partCount: mask.partCount,
    key: mask.key,
  };
}

/**
 * Display mask for this asset and selection.
 * A repeated selection, including undo and redo, returns the cached grid.
 * The previous grid is copied before a new stamp so the cached one stays intact.
 */
export function cachedDisplayMask(
  cache: Map<string, DisplayMask>,
  assetId: string,
  prev: DisplayMask | null,
  selection: Selection,
): DisplayMask | null {
  if (selection.type !== "compound") return null;
  const key = assetId + "\n" + JSON.stringify(selection);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const base = prev ? cloneMask(prev) : null;
  const mask = syncDisplayMask(base, selection);
  if (!mask) return null;
  cache.set(key, mask);
  let bytes = 0;
  cache.forEach((item) => {
    bytes += item.data.byteLength;
  });
  while (cache.size > MASK_CACHE_LIMIT || (cache.size > 1 && bytes > MASK_CACHE_BYTES)) {
    const oldest = cache.keys().next().value as string | undefined;
    if (!oldest || oldest === key) break;
    const dropped = cache.get(oldest);
    cache.delete(oldest);
    if (dropped) bytes -= dropped.data.byteLength;
  }
  return mask;
}

export function referenceCoverage(
  selection: Selection,
  width: number,
  height: number,
  samples = 4,
): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      mask[y * width + x] = Math.round(maskCoverage(selection, x, y, samples) * 255);
    }
  }
  return mask;
}

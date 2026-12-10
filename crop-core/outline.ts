import { boundsOf, maskCoverage } from "./geometry";
import type { Point, Selection } from "./types";

export type CoverageGrid = {
  data: Uint8Array;
  cols: number;
  rows: number;
  originX: number;
  originY: number;
  stepX: number;
  stepY: number;
};

/** Anti-aliased coverage of the whole selection, one value per cell. */
export function rasterizeCoverage(
  selection: Selection,
  cols: number,
  rows: number,
  originX = 0,
  originY = 0,
  stepX = 1,
  stepY = 1,
): Uint8Array {
  const data = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const cov = maskCoverage(selection, originX + x * stepX, originY + y * stepY, 2);
      data[y * cols + x] = Math.round(Math.min(1, Math.max(0, cov)) * 255);
    }
  }
  return data;
}

export function rasterizeSelection(selection: Selection, maxCells = 160): CoverageGrid | null {
  const bounds = boundsOf(selection);
  if (!bounds) return null;
  const cols = Math.max(2, Math.min(maxCells, Math.ceil(bounds.w)));
  const rows = Math.max(2, Math.min(maxCells, Math.ceil(bounds.h)));
  const stepX = bounds.w / cols;
  const stepY = bounds.h / rows;
  return {
    data: rasterizeCoverage(selection, cols, rows, bounds.x, bounds.y, stepX, stepY),
    cols,
    rows,
    originX: bounds.x,
    originY: bounds.y,
    stepX,
    stepY,
  };
}

export function countComponents(
  data: Uint8Array,
  cols: number,
  rows: number,
  filled: (value: number) => boolean,
): number {
  const seen = new Uint8Array(cols * rows);
  let count = 0;
  const stack: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (seen[i] || !filled(data[i])) continue;
    count += 1;
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const cur = stack.pop() as number;
      const x = cur % cols;
      const y = (cur - x) / cols;
      const tryAt = (nx: number, ny: number) => {
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) return;
        const ni = ny * cols + nx;
        if (seen[ni] || !filled(data[ni])) return;
        seen[ni] = 1;
        stack.push(ni);
      };
      tryAt(x + 1, y);
      tryAt(x - 1, y);
      tryAt(x, y + 1);
      tryAt(x, y - 1);
    }
  }
  return count;
}

/**
 * Moore-neighbor contours of the filled region. Overlapping adds become one
 * outer path; a subtracted hole becomes a second path.
 */
export function outlineContours(
  data: Uint8Array,
  cols: number,
  rows: number,
  threshold = 128,
): Point[][] {
  const on = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < cols && y < rows && data[y * cols + x] >= threshold;
  const neighbors = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
  ];
  const contours: Point[][] = [];
  const started = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (!on(x, y) || on(x - 1, y) || started[y * cols + x]) continue;
      const path: Point[] = [];
      let cx = x;
      let cy = y;
      let dir = 4;
      const sx = x;
      const sy = y;
      let guard = 0;
      const limit = cols * rows * 4;
      do {
        started[cy * cols + cx] = 1;
        path.push({ x: cx + 0.5, y: cy + 0.5 });
        let found = false;
        for (let turn = 0; turn < 8; turn++) {
          const nd = (dir + 5 + turn) % 8;
          const nx = cx + neighbors[nd][0];
          const ny = cy + neighbors[nd][1];
          if (!on(nx, ny)) continue;
          cx = nx;
          cy = ny;
          dir = nd;
          found = true;
          break;
        }
        if (!found) break;
        guard += 1;
      } while ((cx !== sx || cy !== sy) && guard < limit);
      if (path.length >= 4) contours.push(path);
    }
  }
  return contours;
}

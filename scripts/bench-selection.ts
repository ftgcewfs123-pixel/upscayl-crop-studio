/**
 * Before/after selection update cost.
 * Old path is what v1.1.1 did on each mouse-up: rasterize the whole compound
 * for the overlay, then cropRGBA the full-resolution bounding box (the thumbnail).
 * New path stamps only the newest shape into the cached display mask.
 *
 * Run: npx tsx scripts/bench-selection.ts
 */
import { performance } from "node:perf_hooks";
import {
  applySelectionOp,
  cropRGBA,
  rasterizeSelection,
  syncDisplayMask,
  type DisplayMask,
  type Selection,
  type ShapeSelection,
} from "../crop-core/index";

type Size = { name: string; width: number; height: number };

const SIZES: Size[] = [
  { name: "1080p", width: 1920, height: 1080 },
  { name: "4K", width: 3840, height: 2160 },
  { name: "8K", width: 7680, height: 4320 },
  { name: "16x of 640x360", width: 640 * 16, height: 360 * 16 },
  { name: "16x of 1080p", width: 1920 * 16, height: 1080 * 16 },
];

const OPS = 24;

function shapeAt(i: number, w: number, h: number): ShapeSelection {
  const x = ((i * 97) % 70) / 100 * w;
  const y = ((i * 53) % 60) / 100 * h;
  const rw = w * 0.22;
  const rh = h * 0.18;
  const kind = i % 6;
  if (kind === 0 || kind === 1) return { type: "rect", x, y, w: rw, h: rh };
  if (kind === 2 || kind === 3) {
    return { type: "ellipse", cx: x + rw / 2, cy: y + rh / 2, rx: rw / 2, ry: rh / 2 };
  }
  return {
    type: "polygon",
    points: [
      { x, y: y + rh },
      { x: x + rw * 0.5, y },
      { x: x + rw, y: y + rh * 0.7 },
      { x: x + rw * 0.2, y: y + rh * 0.85 },
    ],
  };
}

function stats(samples: number[]) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    n: sorted.length,
    median: at(0.5),
    p95: at(0.95),
    max: sorted[sorted.length - 1],
    mean: sum / sorted.length,
  };
}

function round(value: number | undefined) {
  if (value == null || Number.isNaN(value)) return null;
  return Math.round(value * 100) / 100;
}

async function benchSize(size: Size) {
  let current: Selection | null = null;
  const steps: Selection[] = [];
  for (let i = 0; i < OPS; i++) {
    const mode = i === 0 ? "new" : i % 3 === 0 ? "subtract" : "add";
    current = applySelectionOp(current, shapeAt(i, size.width, size.height), mode);
    steps.push(current);
  }

  const oldDisplay: number[] = [];
  const oldCommit: number[] = [];
  const fresh: number[] = [];
  let cache: DisplayMask | null = null;
  const bytes = size.width * size.height * 4;
  let allocNote = "";
  const canAlloc = bytes <= 260 * 1024 * 1024;

  for (const selection of steps) {
    const d0 = performance.now();
    rasterizeSelection(selection, 220);
    oldDisplay.push(performance.now() - d0);
    const n0 = performance.now();
    if (selection.type === "compound") cache = syncDisplayMask(cache, selection);
    fresh.push(performance.now() - n0);
  }

  if (!canAlloc) {
    allocNote = `skipped full-frame cropRGBA (${Math.round(bytes / (1024 * 1024))}MB buffer)`;
  } else {
    const pixels = new Uint8Array(bytes);
    pixels.fill(255);
    for (const selection of steps) {
      const c0 = performance.now();
      cropRGBA(pixels, size.width, size.height, selection, { samples: 4 });
      const elapsed = performance.now() - c0;
      oldCommit.push(elapsed);
      if (elapsed > 25000) {
        allocNote = `stopped old cropRGBA after ${oldCommit.length} ops because one op exceeded 25s`;
        break;
      }
    }
  }

  return {
    size: size.name,
    width: size.width,
    height: size.height,
    ops: OPS,
    note: allocNote,
    oldDisplayMs: stats(oldDisplay),
    oldCommitMs: stats(oldCommit),
    newUpdateMs: stats(fresh),
  };
}

async function main() {
  const rows = [];
  for (const size of SIZES) {
    const row = await benchSize(size);
    rows.push({
      ...row,
      oldDisplayMs: row.oldDisplayMs && {
        n: row.oldDisplayMs.n,
        median: round(row.oldDisplayMs.median),
        p95: round(row.oldDisplayMs.p95),
        max: round(row.oldDisplayMs.max),
      },
      oldCommitMs: row.oldCommitMs && {
        n: row.oldCommitMs.n,
        median: round(row.oldCommitMs.median),
        p95: round(row.oldCommitMs.p95),
        max: round(row.oldCommitMs.max),
      },
      newUpdateMs: row.newUpdateMs && {
        n: row.newUpdateMs.n,
        median: round(row.newUpdateMs.median),
        p95: round(row.newUpdateMs.p95),
        max: round(row.newUpdateMs.max),
      },
    });
    console.error(JSON.stringify(rows[rows.length - 1]));
  }
  console.log(JSON.stringify(rows, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

import type { MaskSelection } from "./types";

export type AutoSplitOptions = {
  /** Foreground when alpha >= threshold (0–255). */
  threshold: number;
  /** Drop components smaller than this, before merging. */
  minArea: number;
  /** Merge components whose bounding boxes are at most this many pixels apart. */
  mergeDistance: number;
  connectivity?: 4 | 8;
};

type Box = { x: number; y: number; x2: number; y2: number };

function bboxGap(a: Box, b: Box): number {
  const sepX = a.x2 <= b.x ? b.x - a.x2 : b.x2 <= a.x ? a.x - b.x2 : 0;
  const sepY = a.y2 <= b.y ? b.y - a.y2 : b.y2 <= a.y ? a.y - b.y2 : 0;
  return Math.hypot(sepX, sepY);
}

/**
 * Connected components on the alpha plane.
 * The returned mask contains only the component's own pixels (merge does not
 * fill the gap). Isolated from the manual lasso tools: it only produces selections.
 */
export function autoSplitAlpha(
  buffer: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  opts: AutoSplitOptions,
  channels = 1,
): MaskSelection[] {
  if (width <= 0 || height <= 0) return [];
  const n = width * height;
  const threshold = opts.threshold;
  const alphaAt = (i: number) =>
    channels === 1
      ? buffer[i]
      : buffer[i * channels + (channels - 1)];

  const labels = new Int32Array(n);
  const parent: number[] = [0];
  let nextLabel = 1;

  const find = (a: number): number => {
    let x = a;
    while (parent[x] !== x) x = parent[x];
    let y = a;
    while (parent[y] !== y) {
      const p = parent[y];
      parent[y] = x;
      y = p;
    }
    return x;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const eight = (opts.connectivity ?? 8) === 8;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (alphaAt(i) < threshold) continue;
      const ns: number[] = [];
      const consider = (nx: number, ny: number) => {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) return;
        const l = labels[ny * width + nx];
        if (l) ns.push(l);
      };
      consider(x - 1, y);
      consider(x, y - 1);
      if (eight) {
        consider(x - 1, y - 1);
        consider(x + 1, y - 1);
      }
      if (ns.length === 0) {
        parent[nextLabel] = nextLabel;
        labels[i] = nextLabel;
        nextLabel++;
      } else {
        let root = find(ns[0]);
        for (let k = 1; k < ns.length; k++) unite(root, ns[k]);
        labels[i] = find(ns[0]);
      }
    }
  }

  const area = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    if (!labels[i]) continue;
    const r = find(labels[i]);
    labels[i] = r;
    area.set(r, (area.get(r) || 0) + 1);
  }

  const minArea = Math.max(1, opts.minArea | 0);
  const alive = new Set<number>();
  area.forEach((a, id) => {
    if (a >= minArea) alive.add(id);
  });

  const boxes = new Map<number, Box>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const id = labels[y * width + x];
      if (!alive.has(id)) continue;
      const b = boxes.get(id);
      if (!b) boxes.set(id, { x, y, x2: x + 1, y2: y + 1 });
      else {
        if (x < b.x) b.x = x;
        if (y < b.y) b.y = y;
        if (x + 1 > b.x2) b.x2 = x + 1;
        if (y + 1 > b.y2) b.y2 = y + 1;
      }
    }
  }

  const ids: number[] = [];
  boxes.forEach((_box, id) => ids.push(id));
  const parent2 = new Map<number, number>();
  for (const id of ids) parent2.set(id, id);
  const find2 = (a: number): number => {
    let x = a;
    while (parent2.get(x) !== x) x = parent2.get(x)!;
    return x;
  };
  const unite2 = (a: number, b: number) => {
    const ra = find2(a);
    const rb = find2(b);
    if (ra !== rb) parent2.set(rb, ra);
  };

  const mergeDistance = Math.max(0, opts.mergeDistance || 0);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      if (bboxGap(boxes.get(ids[i])!, boxes.get(ids[j])!) <= mergeDistance) {
        unite2(ids[i], ids[j]);
      }
    }
  }

  const groups = new Map<number, Box>();
  for (const id of ids) {
    const root = find2(id);
    const b = boxes.get(id)!;
    const g = groups.get(root);
    if (!g) groups.set(root, { ...b });
    else {
      g.x = Math.min(g.x, b.x);
      g.y = Math.min(g.y, b.y);
      g.x2 = Math.max(g.x2, b.x2);
      g.y2 = Math.max(g.y2, b.y2);
    }
  }

  const selections: MaskSelection[] = [];
  const roots: number[] = [];
  groups.forEach((_box, id) => roots.push(id));
  roots.sort((a, b) => {
    const ga = groups.get(a)!;
    const gb = groups.get(b)!;
    return ga.y - gb.y || ga.x - gb.x;
  });

  for (const root of roots) {
    const g = groups.get(root)!;
    const w = g.x2 - g.x;
    const h = g.y2 - g.y;
    const rows: number[][] = [];
    for (let y = g.y; y < g.y2; y++) {
      const runs: number[] = [];
      let runStart = -1;
      for (let x = g.x; x < g.x2; x++) {
        const id = labels[y * width + x];
        const on = id !== 0 && parent2.has(id) && find2(id) === root;
        if (on && runStart < 0) runStart = x - g.x;
        if (!on && runStart >= 0) {
          runs.push(runStart, x - g.x);
          runStart = -1;
        }
      }
      if (runStart >= 0) runs.push(runStart, w);
      rows.push(runs);
    }
    selections.push({ type: "mask", x: g.x, y: g.y, w, h, rows });
  }

  return selections;
}

import type {
  Bounds,
  EllipseSelection,
  HandleId,
  MaskSelection,
  Point,
  PolygonSelection,
  RectSelection,
  Selection,
} from "./types";

export function normalizedRect(sel: RectSelection): RectSelection {
  let { x, y, w, h } = sel;
  if (w < 0) {
    x += w;
    w = -w;
  }
  if (h < 0) {
    y += h;
    h = -h;
  }
  return { ...sel, x, y, w, h };
}

/** Corner-to-corner rectangle. Square uses the longer axis and the drag direction. */
export function rectFromAnchor(
  anchor: Point,
  pointer: Point,
  square: boolean,
): RectSelection {
  let w = pointer.x - anchor.x;
  let h = pointer.y - anchor.y;
  if (square) {
    const size = Math.max(Math.abs(w), Math.abs(h));
    w = w < 0 ? -size : size;
    h = h < 0 ? -size : size;
  }
  return normalizedRect({
    type: "rect",
    x: anchor.x,
    y: anchor.y,
    w,
    h,
    square,
  });
}

export function ellipseFromDrag(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  circle: boolean,
): EllipseSelection {
  const rect = rectFromAnchor({ x: x0, y: y0 }, { x: x1, y: y1 }, circle);
  return {
    type: "ellipse",
    cx: rect.x + rect.w / 2,
    cy: rect.y + rect.h / 2,
    rx: rect.w / 2,
    ry: rect.h / 2,
    circle,
  };
}

export function scaleSelection(sel: Selection, factor: number): Selection {
  if (factor === 1) return sel;
  const s = (value: number) => value * factor;
  if (sel.type === "rect") {
    return { ...sel, x: s(sel.x), y: s(sel.y), w: s(sel.w), h: s(sel.h) };
  }
  if (sel.type === "ellipse") {
    return { ...sel, cx: s(sel.cx), cy: s(sel.cy), rx: s(sel.rx), ry: s(sel.ry) };
  }
  if (sel.type === "polygon") {
    return { ...sel, points: sel.points.map((p) => ({ x: s(p.x), y: s(p.y) })) };
  }
  if (sel.type === "compound") {
    return {
      ...sel,
      parts: sel.parts.map((part) => ({
        op: part.op,
        shape: scaleSelection(part.shape, factor) as Exclude<Selection, { type: "compound" }>,
      })),
    };
  }
  return { ...sel, x: s(sel.x), y: s(sel.y), w: s(sel.w), h: s(sel.h) };
}

export function translateSelection(
  sel: Selection,
  dx: number,
  dy: number,
): Selection {
  if (dx === 0 && dy === 0) return sel;
  if (sel.type === "rect") return { ...sel, x: sel.x + dx, y: sel.y + dy };
  if (sel.type === "ellipse") {
    return { ...sel, cx: sel.cx + dx, cy: sel.cy + dy };
  }
  if (sel.type === "polygon") {
    return {
      ...sel,
      points: sel.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
    };
  }
  if (sel.type === "compound") {
    return {
      ...sel,
      parts: sel.parts.map((part) => ({
        op: part.op,
        shape: translateSelection(part.shape, dx, dy) as Exclude<
          Selection,
          { type: "compound" }
        >,
      })),
    };
  }
  return { ...sel, x: sel.x + dx, y: sel.y + dy };
}

export function movePolygonNode(
  sel: PolygonSelection,
  index: number,
  point: Point,
): PolygonSelection {
  const points = sel.points.map((p, i) => (i === index ? { ...point } : p));
  return { ...sel, points };
}

export function boundsOf(sel: Selection): Bounds | null {
  if (sel.type === "rect") {
    const r = normalizedRect(sel);
    if (r.w <= 0 || r.h <= 0) return null;
    return { x: r.x, y: r.y, w: r.w, h: r.h };
  }
  if (sel.type === "ellipse") {
    if (sel.rx <= 0 || sel.ry <= 0) return null;
    return {
      x: sel.cx - sel.rx,
      y: sel.cy - sel.ry,
      w: sel.rx * 2,
      h: sel.ry * 2,
    };
  }
  if (sel.type === "polygon") {
    if (sel.points.length < 3) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of sel.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }
  if (sel.type === "compound") {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const part of sel.parts) {
      if (part.op !== "add") continue;
      const b = boundsOf(part.shape);
      if (!b) continue;
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
    if (maxX <= minX || maxY <= minY) return null;
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }
  if (sel.w <= 0 || sel.h <= 0) return null;
  return { x: sel.x, y: sel.y, w: sel.w, h: sel.h };
}

/**
 * Integer pixels whose squares can intersect the selection.
 * Does not allocate a mask. Intersected with the image.
 */
export function pixelBounds(
  sel: Selection,
  imgW: number,
  imgH: number,
): Bounds | null {
  const b = boundsOf(sel);
  if (!b) return null;
  let x0 = Math.floor(b.x);
  let y0 = Math.floor(b.y);
  let x1 = Math.ceil(b.x + b.w);
  let y1 = Math.ceil(b.y + b.h);
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x1 > imgW) x1 = imgW;
  if (y1 > imgH) y1 = imgH;
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function containsPoint(sel: Selection, px: number, py: number): boolean {
  if (sel.type === "rect") {
    const r = normalizedRect(sel);
    return px >= r.x && py >= r.y && px < r.x + r.w && py < r.y + r.h;
  }
  if (sel.type === "ellipse") {
    if (sel.rx <= 0 || sel.ry <= 0) return false;
    const dx = (px - sel.cx) / sel.rx;
    const dy = (py - sel.cy) / sel.ry;
    return dx * dx + dy * dy <= 1;
  }
  if (sel.type === "polygon") return pointInPolygon(sel.points, px, py);
  if (sel.type === "compound") return maskCoverage(sel, Math.floor(px), Math.floor(py), 1) > 0;
  return maskContains(sel, px, py);
}

function maskContains(sel: MaskSelection, px: number, py: number): boolean {
  const lx = Math.floor(px) - sel.x;
  const ly = Math.floor(py) - sel.y;
  if (lx < 0 || ly < 0 || lx >= sel.w || ly >= sel.h) return false;
  const runs = sel.rows[ly];
  if (!runs) return false;
  for (let i = 0; i < runs.length; i += 2) {
    if (lx >= runs[i] && lx < runs[i + 1]) return true;
  }
  return false;
}

/** Even-odd fill. The polygon is implicitly closed. */
export function pointInPolygon(
  points: Point[],
  px: number,
  py: number,
): boolean {
  if (points.length < 3) return false;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const xi = points[i].x;
    const yi = points[i].y;
    const xj = points[j].x;
    const yj = points[j].y;
    const intersect =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Fraction of pixel (x, y) — the square [x, x+1) × [y, y+1) — covered by the selection.
 * Supersampling gives anti-aliased edges without pulling in neighboring pixels' colors.
 */
export function coverageAt(
  sel: Selection,
  x: number,
  y: number,
  samples = 4,
): number {
  const n = samples < 1 ? 1 : samples;
  let hit = 0;
  const inv = 1 / n;
  for (let j = 0; j < n; j++) {
    const py = y + (j + 0.5) * inv;
    for (let i = 0; i < n; i++) {
      const px = x + (i + 0.5) * inv;
      if (containsPoint(sel, px, py)) hit++;
    }
  }
  return hit / (n * n);
}

/** Anti-aliased coverage. Compound selections union and subtract in image space. */
export function maskCoverage(
  sel: Selection,
  x: number,
  y: number,
  samples = 4,
): number {
  if (sel.type !== "compound") return coverageAt(sel, x, y, samples);
  let acc = 0;
  for (const part of sel.parts) {
    const cov = coverageAt(part.shape, x, y, samples);
    if (part.op === "add") acc = acc + cov - acc * cov;
    else acc = acc * (1 - cov);
  }
  if (acc < 0) return 0;
  if (acc > 1) return 1;
  return acc;
}

export function applySelectionOp(
  current: Selection | null,
  shape: Exclude<Selection, { type: "compound" }>,
  mode: "new" | "add" | "subtract",
): Selection {
  if (mode === "new" || !current) return shape;
  const parts =
    current.type === "compound"
      ? current.parts.map((part) => ({ op: part.op, shape: part.shape }))
      : [{ op: "add" as const, shape: current }];
  parts.push({ op: mode === "subtract" ? "subtract" : "add", shape });
  return { type: "compound", parts };
}

const OPPOSITE: Record<string, HandleId> = {
  nw: "se",
  se: "nw",
  ne: "sw",
  sw: "ne",
  n: "s",
  s: "n",
  e: "w",
  w: "e",
};

export function handlePoint(rect: RectSelection, handle: HandleId): Point {
  const r = normalizedRect(rect);
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const x2 = r.x + r.w;
  const y2 = r.y + r.h;
  switch (handle) {
    case "nw":
      return { x: r.x, y: r.y };
    case "n":
      return { x: cx, y: r.y };
    case "ne":
      return { x: x2, y: r.y };
    case "e":
      return { x: x2, y: cy };
    case "se":
      return { x: x2, y: y2 };
    case "s":
      return { x: cx, y: y2 };
    case "sw":
      return { x: r.x, y: y2 };
    case "w":
      return { x: r.x, y: cy };
    default:
      return { x: cx, y: cy };
  }
}

const CORNERS = new Set<HandleId>(["nw", "ne", "se", "sw"]);

export function resizeRectHandle(
  rect: RectSelection,
  handle: HandleId,
  pointer: Point,
): RectSelection {
  const r = normalizedRect(rect);
  if (rect.square && CORNERS.has(handle)) {
    const anchor = handlePoint(r, OPPOSITE[handle]);
    return { ...rectFromAnchor(anchor, pointer, true), square: true };
  }
  let x1 = r.x;
  let y1 = r.y;
  let x2 = r.x + r.w;
  let y2 = r.y + r.h;
  if (handle === "n" || handle === "nw" || handle === "ne") y1 = pointer.y;
  if (handle === "s" || handle === "sw" || handle === "se") y2 = pointer.y;
  if (handle === "w" || handle === "nw" || handle === "sw") x1 = pointer.x;
  if (handle === "e" || handle === "ne" || handle === "se") x2 = pointer.x;
  let x = Math.min(x1, x2);
  let y = Math.min(y1, y2);
  let w = Math.abs(x2 - x1);
  let h = Math.abs(y2 - y1);
  if (rect.square) {
    const size = Math.max(w, h);
    if (handle === "w") x = x2 - size;
    if (handle === "n") y = y2 - size;
    w = size;
    h = size;
  }
  return { type: "rect", x, y, w, h, square: rect.square };
}

export function ellipseHandlePoint(
  ell: EllipseSelection,
  handle: HandleId,
): Point {
  const { cx, cy, rx, ry } = ell;
  switch (handle) {
    case "n":
      return { x: cx, y: cy - ry };
    case "s":
      return { x: cx, y: cy + ry };
    case "e":
      return { x: cx + rx, y: cy };
    case "w":
      return { x: cx - rx, y: cy };
    case "ne":
      return { x: cx + rx, y: cy - ry };
    case "nw":
      return { x: cx - rx, y: cy - ry };
    case "se":
      return { x: cx + rx, y: cy + ry };
    case "sw":
      return { x: cx - rx, y: cy + ry };
    default:
      return { x: cx, y: cy };
  }
}

export function resizeEllipseHandle(
  ell: EllipseSelection,
  handle: HandleId,
  pointer: Point,
): EllipseSelection {
  let rx = ell.rx;
  let ry = ell.ry;
  const horizontal =
    handle === "e" ||
    handle === "w" ||
    handle === "ne" ||
    handle === "nw" ||
    handle === "se" ||
    handle === "sw";
  const vertical =
    handle === "n" ||
    handle === "s" ||
    handle === "ne" ||
    handle === "nw" ||
    handle === "se" ||
    handle === "sw";
  if (horizontal) rx = Math.abs(pointer.x - ell.cx);
  if (vertical) ry = Math.abs(pointer.y - ell.cy);
  if (ell.circle) {
    const r = Math.max(rx, ry);
    rx = r;
    ry = r;
  }
  return { ...ell, rx, ry };
}

function perpDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
}

function rdp(points: Point[], epsilon: number): Point[] {
  if (points.length < 3) return points.map((p) => ({ ...p }));
  let maxDist = 0;
  let index = 0;
  const first = points[0];
  const last = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > epsilon) {
    const left = rdp(points.slice(0, index + 1), epsilon);
    const right = rdp(points.slice(index), epsilon);
    return left.slice(0, -1).concat(right);
  }
  return [{ ...first }, { ...last }];
}

/** Ramer–Douglas–Peucker. Keeps the freehand shape, drops colinear samples. */
export function simplifyPolygon(points: Point[], epsilon: number): Point[] {
  if (points.length < 3 || epsilon <= 0) return points.map((p) => ({ ...p }));
  return rdp(points, epsilon);
}

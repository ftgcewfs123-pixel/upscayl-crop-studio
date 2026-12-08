import type { Point } from "./types";

export type ViewState = {
  zoom: number;
  panX: number;
  panY: number;
  canvasWidth: number;
  canvasHeight: number;
  imageWidth: number;
  imageHeight: number;
};

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 64;

export function fitScale(view: ViewState): number {
  if (
    view.canvasWidth <= 0 ||
    view.canvasHeight <= 0 ||
    view.imageWidth <= 0 ||
    view.imageHeight <= 0
  ) {
    return 1;
  }
  return Math.min(
    view.canvasWidth / view.imageWidth,
    view.canvasHeight / view.imageHeight,
  );
}

export function displayScale(view: ViewState): number {
  return fitScale(view) * (view.zoom || 1);
}

export function imageOrigin(view: ViewState): Point {
  const s = displayScale(view);
  const dispW = view.imageWidth * s;
  const dispH = view.imageHeight * s;
  return {
    x: (view.canvasWidth - dispW) / 2 + view.panX,
    y: (view.canvasHeight - dispH) / 2 + view.panY,
  };
}

export function screenToImage(sx: number, sy: number, view: ViewState): Point {
  const origin = imageOrigin(view);
  const s = displayScale(view);
  if (s === 0) return { x: 0, y: 0 };
  return { x: (sx - origin.x) / s, y: (sy - origin.y) / s };
}

export function imageToScreen(ix: number, iy: number, view: ViewState): Point {
  const origin = imageOrigin(view);
  const s = displayScale(view);
  return { x: origin.x + ix * s, y: origin.y + iy * s };
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * Change zoom while keeping the image point under `cursor` fixed on screen.
 * Cursor is in canvas CSS pixels.
 */
export function zoomAtPoint(
  view: ViewState,
  cursor: Point,
  nextZoom: number,
): ViewState {
  const before = screenToImage(cursor.x, cursor.y, view);
  const zoom = clampZoom(nextZoom);
  const next: ViewState = { ...view, zoom };
  const s = displayScale(next);
  const desiredOx = cursor.x - before.x * s;
  const desiredOy = cursor.y - before.y * s;
  const dispW = view.imageWidth * s;
  const dispH = view.imageHeight * s;
  const baseOx = (view.canvasWidth - dispW) / 2;
  const baseOy = (view.canvasHeight - dispH) / 2;
  next.panX = desiredOx - baseOx;
  next.panY = desiredOy - baseOy;
  return next;
}

export function fitView(view: ViewState): ViewState {
  return { ...view, zoom: 1, panX: 0, panY: 0 };
}

export function panBy(view: ViewState, dx: number, dy: number): ViewState {
  return { ...view, panX: view.panX + dx, panY: view.panY + dy };
}

/** Selection geometry stored in source-image pixel space (not screen space). */

export type Point = { x: number; y: number };

export type HandleId =
  | "nw"
  | "n"
  | "ne"
  | "e"
  | "se"
  | "s"
  | "sw"
  | "w"
  | "move";

export type RectSelection = {
  type: "rect";
  x: number;
  y: number;
  w: number;
  h: number;
  /** When true, w and h stay equal (square marquee). */
  square?: boolean;
};

export type EllipseSelection = {
  type: "ellipse";
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** When true, rx and ry stay equal (circle marquee). */
  circle?: boolean;
};

/** Freehand lasso and polygonal lasso. Implicitly closed. */
export type PolygonSelection = {
  type: "polygon";
  points: Point[];
};

/**
 * Binary mask in image space. Runs are inclusive-exclusive x offsets
 * within each row, relative to `x`. Used by auto-split so the crop
 * follows the component's pixels rather than its bounding box.
 */
export type MaskSelection = {
  type: "mask";
  x: number;
  y: number;
  w: number;
  h: number;
  rows: number[][];
};

export type ShapeSelection =
  | RectSelection
  | EllipseSelection
  | PolygonSelection
  | MaskSelection;

/** Photoshop-style union / subtract. Each part is a real shape, not a bbox. */
export type CompoundSelection = {
  type: "compound";
  parts: { op: "add" | "subtract"; shape: ShapeSelection }[];
};

export type Selection = ShapeSelection | CompoundSelection;

export type RGBAImage = {
  data: Uint8Array;
  width: number;
  height: number;
};

export type Bounds = { x: number; y: number; w: number; h: number };

/**
 * Upscayl Crop Studio — crop geometry and alpha helpers.
 * AGPL-3.0. Based on Upscayl (https://github.com/upscayl/upscayl).
 * These modules do not change Real-ESRGAN / upscayl-bin parameters.
 */

export type {
  Bounds,
  CompoundSelection,
  EllipseSelection,
  HandleId,
  MaskSelection,
  Point,
  PolygonSelection,
  RGBAImage,
  RectSelection,
  Selection,
  ShapeSelection,
} from "./types";

export {
  applySelectionOp,
  boundsOf,
  containsPoint,
  coverageAt,
  maskCoverage,
  ellipseFromDrag,
  ellipseHandlePoint,
  handlePoint,
  movePolygonNode,
  normalizedRect,
  pixelBounds,
  pointInPolygon,
  rectFromAnchor,
  resizeEllipseHandle,
  resizeRectHandle,
  scaleSelection,
  simplifyPolygon,
  translateSelection,
} from "./geometry";

export {
  clampZoom,
  displayScale,
  fitScale,
  fitView,
  imageOrigin,
  imageToScreen,
  panBy,
  screenToImage,
  zoomAtPoint,
  MAX_ZOOM,
  MIN_ZOOM,
} from "./coords";
export type { ViewState } from "./coords";

export { cropRGBA, trimTransparent } from "./mask";
export type { CropOptions } from "./mask";

export { autoSplitAlpha } from "./autosplit";
export type { AutoSplitOptions } from "./autosplit";

export { bleedRgb } from "./bleed";
export { hasPartialAlpha, recombineStraightAlpha } from "./alpha";

export {
  acceptThumbUpdate,
  canRedo,
  canUndo,
  historyInit,
  historyPush,
  historyRedo,
  historyShortcut,
  historyUndo,
} from "./history";
export type { History } from "./history";

export { buildExportName, hdOutputName, pickHdFilename, sanitizePrefix } from "./names";
export {
  cachedDisplayMask,
  incrementalCoverage,
  referenceCoverage,
  stampShape,
  syncDisplayMask,
} from "./display-mask";
export type { DisplayMask } from "./display-mask";
export { countComponents, outlineContours, rasterizeCoverage, rasterizeSelection } from "./outline";
export type { CoverageGrid } from "./outline";
export { effectiveScale, outputSize, planScale } from "./scale-plan";
export type { ScaleStep } from "./scale-plan";
export { assessScaleRisk } from "./risk";
export type { RiskInput, RiskReport } from "./risk";
export {
  batchOverall,
  explainEngineError,
  overallPercent,
  parseUpscaylChunk,
  stageLabel,
} from "./progress";
export type { ParsedProgress, ProgressStage } from "./progress";

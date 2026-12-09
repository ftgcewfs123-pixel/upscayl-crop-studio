import getModelScale from "../common/check-model-scale";

export type ScaleStep =
  | { kind: "copy" }
  | { kind: "ai"; modelScale: number }
  | { kind: "resize"; fromFactor: number; toFactor: number };

/**
 * Reach exactly `targetScale` × the source.
 * Full model-native passes come first (4× then 4× = 16×). Anything left is a
 * plain resize (6× = one 4× pass, then ×1.5). Scale 1 copies. A target below
 * the model scale is one native pass plus a downscale, same idea as upscayl-bin -s.
 */
export function planScale(modelName: string, targetScale: number): ScaleStep[] {
  const modelScale = Number(getModelScale(modelName)) || 4;
  const target = Math.max(1, Math.round(targetScale));
  if (target === 1) return [{ kind: "copy" }];

  const steps: ScaleStep[] = [];
  let produced = 1;
  while (produced * modelScale <= target) {
    steps.push({ kind: "ai", modelScale });
    produced *= modelScale;
  }
  if (produced === 1) {
    steps.push({ kind: "ai", modelScale });
    produced = modelScale;
  }
  if (produced !== target) {
    steps.push({ kind: "resize", fromFactor: produced, toFactor: target });
  }
  return steps;
}

/** Slider value, or slider² when double-upscayl is on (original Upscayl). */
export function effectiveScale(slider: number, doubleUpscayl: boolean): number {
  const value = Math.max(1, Math.round(slider));
  return doubleUpscayl ? value * value : value;
}

export function outputSize(
  width: number,
  height: number,
  slider: number,
  doubleUpscayl: boolean,
): { width: number; height: number; scale: number } {
  const scale = effectiveScale(slider, doubleUpscayl);
  return { width: width * scale, height: height * scale, scale };
}

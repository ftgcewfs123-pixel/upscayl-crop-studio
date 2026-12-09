export type RiskInput = {
  slider: number;
  doubleUpscayl: boolean;
  width: number;
  height: number;
  /** Megabytes. Null when the machine did not report a figure. */
  vramMB?: number | null;
  ramMB?: number | null;
};

export type RiskReport = {
  warn: boolean;
  reasons: string[];
  effectiveScale: number;
  outputPixels: number;
  estimateMB: number;
};

/**
 * Original Upscayl warns from 6× up. This adds a memory estimate and never blocks.
 * Peak guess: output RGBA as float32 workspace (×4) plus a small model reserve.
 */
export function assessScaleRisk(input: RiskInput): RiskReport {
  const slider = Math.max(1, Math.round(input.slider || 1));
  const effectiveScale = input.doubleUpscayl ? slider * slider : slider;
  const outputPixels = Math.max(0, input.width) * Math.max(0, input.height) * effectiveScale * effectiveScale;
  const estimateMB = (outputPixels * 4 * 4) / (1024 * 1024) + 64;
  const reasons: string[] = [];

  if (slider >= 6 || effectiveScale >= 6) {
    reasons.push("倍数较高，部分设备会运行卡顿或处理失败");
  }
  if (input.vramMB != null && input.vramMB > 0 && estimateMB > input.vramMB * 0.7) {
    reasons.push("显存可能不足");
  }
  if (input.ramMB != null && input.ramMB > 0 && estimateMB > input.ramMB * 0.6) {
    reasons.push("内存可能不足");
  }
  if (outputPixels > 80_000_000) {
    reasons.push("输出像素很多，可能运行卡顿或处理失败");
  }
  return {
    warn: reasons.length > 0,
    reasons,
    effectiveScale,
    outputPixels,
    estimateMB,
  };
}

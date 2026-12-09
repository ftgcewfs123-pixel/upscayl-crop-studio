export type ProgressStage = "load" | "upscale" | "save" | "done" | "error" | "cancel";

export type ParsedProgress = {
  stage: ProgressStage;
  /** 0–100 inside the current engine pass, or null when the line has no percent. */
  passPercent: number | null;
};

/** Parse one upscayl-bin stderr chunk. Percentages are the engine's, not a timer. */
export function parseUpscaylChunk(text: string): ParsedProgress {
  const line = text || "";
  if (/error|failed|out of memory|vkAllocate/i.test(line)) {
    return { stage: "error", passPercent: null };
  }
  if (/resiz|sav|writ/i.test(line)) {
    return { stage: "save", passPercent: null };
  }
  const match = line.match(/(\d+(?:\.\d+)?)\s*%/);
  if (match) {
    const value = Math.max(0, Math.min(100, Number(match[1])));
    return { stage: "upscale", passPercent: value };
  }
  if (/load|model/i.test(line)) return { stage: "load", passPercent: null };
  return { stage: "load", passPercent: null };
}

export function stageLabel(stage: ProgressStage, lang: "zh" | "en" = "zh"): string {
  const zh: Record<ProgressStage, string> = {
    load: "正在加载模型",
    upscale: "正在高清放大",
    save: "正在保存图片",
    done: "处理完成",
    error: "处理失败",
    cancel: "已取消",
  };
  const en: Record<ProgressStage, string> = {
    load: "Loading model",
    upscale: "Upscaling",
    save: "Saving",
    done: "Done",
    error: "Failed",
    cancel: "Cancelled",
  };
  return (lang === "en" ? en : zh)[stage];
}

/**
 * Map one engine pass into an overall percent.
 * AI passes share 0–90 when a plain resize follows, otherwise 0–100.
 */
export function overallPercent(options: {
  passIndex: number;
  passCount: number;
  passPercent: number | null;
  hasResize: boolean;
  resizing: boolean;
}): number | null {
  if (options.resizing) return options.hasResize ? 95 : null;
  if (options.passPercent == null) return null;
  const share = options.hasResize ? 90 : 100;
  const count = Math.max(1, options.passCount);
  const slice = share / count;
  return Math.max(0, Math.min(100, slice * options.passIndex + (slice * options.passPercent) / 100));
}

export function batchOverall(itemIndex: number, itemCount: number, itemPercent: number | null): number | null {
  if (itemPercent == null || itemCount <= 0) return null;
  return Math.max(0, Math.min(100, ((itemIndex + itemPercent / 100) / itemCount) * 100));
}

export function explainEngineError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/cancel/i.test(message)) return "已取消";
  if (/memory|alloc|vips|heap|enomem|out of memory|vkAllocate/i.test(message)) {
    return `内存或显存不足，处理失败。可以降低倍数或换一张较小的图。\n${message}`;
  }
  return message || "处理失败";
}

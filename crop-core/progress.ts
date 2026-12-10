export type ProgressStage = "load" | "upscale" | "save" | "done" | "error" | "cancel";

export type ParsedProgress = {
  stage: ProgressStage;
  /** 0–100 inside the current engine pass, or null when the line has no percent. */
  passPercent: number | null;
};

function parseOneLine(line: string): ParsedProgress {
  const text = line.replace(/^\uFEFF/, "").trim();
  if (!text) return { stage: "load", passPercent: null };
  if (/out of memory|vkAllocate|couldn't|could not|invalid/i.test(text) || /^error\b/i.test(text)) {
    return { stage: "error", passPercent: null };
  }
  const percents = text.match(/(\d+(?:\.\d+)?)\s*%/g);
  if (percents && percents.length) {
    const last = percents[percents.length - 1].replace("%", "").trim();
    const value = Math.max(0, Math.min(100, Number(last)));
    return { stage: "upscale", passPercent: value };
  }
  const bare = text.match(/^\d+(?:\.\d+)?$/);
  if (bare) {
    const value = Number(bare[0]);
    if (value >= 0 && value <= 100) return { stage: "upscale", passPercent: value };
  }
  if (/resiz|sav|writ/i.test(text)) return { stage: "save", passPercent: null };
  if (/load|model/i.test(text)) return { stage: "load", passPercent: null };
  return { stage: "load", passPercent: null };
}

/**
 * upscayl-bin reprints the percent on one line with CR, especially on Windows.
 * A single read can contain several updates; the last one is the current percent.
 */
export function parseUpscaylChunk(text: string): ParsedProgress {
  const parts = (text || "").split(/\r\n|\n|\r/);
  let latest: ParsedProgress = { stage: "load", passPercent: null };
  let saw = false;
  for (const part of parts) {
    if (!part.trim()) continue;
    const parsed = parseOneLine(part);
    saw = true;
    if (parsed.stage === "error") return parsed;
    if (parsed.passPercent != null || parsed.stage === "save" || !saw) latest = parsed;
    else if (latest.passPercent == null) latest = parsed;
  }
  if (!saw) return parseOneLine(text || "");
  return latest;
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

export function sanitizePrefix(prefix: string): string {
  const cleaned = (prefix || "asset_").replace(/[\\/:*?"<>|]/g, "_");
  return cleaned.length ? cleaned : "asset_";
}

export function buildExportName(
  prefix: string,
  index: number,
  ext: string,
): string {
  const n = String(Math.max(0, index)).padStart(3, "0");
  const safeExt = (ext || "png").replace(/^\./, "").toLowerCase();
  return `${sanitizePrefix(prefix)}${n}.${safeExt}`;
}

/** name_高清_4x.png, then name_高清_4x_1.png when the previous name is taken. */
export function hdOutputName(
  sourceBase: string,
  scale: number,
  ext: string,
  collision = 0,
): string {
  const stem = sourceBase.replace(/\.[^.\\/]+$/, "");
  const safe = stem.replace(/[\\/:*?"<>|]/g, "_") || "image";
  const safeExt = (ext || "png").replace(/^\./, "").toLowerCase();
  const extra = collision > 0 ? `_${collision}` : "";
  return `${safe}_高清_${Math.round(scale)}x${extra}.${safeExt}`;
}

/**
 * First free `name_高清_{scale}x.png`. Skips the source file name and any
 * name the caller reports as already taken (`_1`, `_2`, ...).
 */
export function pickHdFilename(
  sourceBase: string,
  scale: number,
  ext: string,
  taken: (name: string) => boolean,
): string {
  for (let n = 0; n < 1000; n++) {
    const name = hdOutputName(sourceBase, scale, ext, n);
    if (name === sourceBase) continue;
    if (!taken(name)) return name;
  }
  return hdOutputName(sourceBase, scale, ext, 1000);
}

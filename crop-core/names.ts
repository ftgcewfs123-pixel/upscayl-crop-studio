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

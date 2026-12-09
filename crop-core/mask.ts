import { maskCoverage, pixelBounds } from "./geometry";
import type { RGBAImage, Selection } from "./types";

export type CropOptions = {
  /** Transparent pixels added after the alpha trim. */
  padding?: number;
  /**
   * PNG stores straight alpha. Set this only when the buffer is premultiplied
   * (RGB already multiplied by alpha). We un-premultiply before masking so
   * partial edges are not darkened a second time.
   */
  inputPremultiplied?: boolean;
  /** Supersamples per pixel edge. 4 → 16 coverage samples. */
  samples?: number;
};

function unpremultiply(r: number, g: number, b: number, a: number) {
  if (a <= 0 || a >= 255) return { r, g, b };
  return {
    r: Math.min(255, Math.round((r * 255) / a)),
    g: Math.min(255, Math.round((g * 255) / a)),
    b: Math.min(255, Math.round((b * 255) / a)),
  };
}

/**
 * Crop `src` by the selection's real shape.
 * - Pixels with zero coverage are alpha 0 and RGB 0 (no fringe from outside).
 * - Partial coverage scales the existing alpha (anti-aliased edge, straight alpha).
 * - RGB is taken only from that same source pixel, never blended with neighbors.
 * - The source buffer is not written.
 * Only the selection's pixel bounds are allocated, not a full-frame mask.
 */
export function cropRGBA(
  src: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  selection: Selection,
  options: CropOptions = {},
): RGBAImage | null {
  const region = pixelBounds(selection, width, height);
  if (!region) return null;
  const samples = options.samples ?? 4;
  const pre = options.inputPremultiplied === true;
  const out = new Uint8Array(region.w * region.h * 4);

  for (let y = 0; y < region.h; y++) {
    const sy = region.y + y;
    for (let x = 0; x < region.w; x++) {
      const sx = region.x + x;
      const si = (sy * width + sx) * 4;
      let r = src[si];
      let g = src[si + 1];
      let b = src[si + 2];
      const a = src[si + 3];
      if (pre) {
        const u = unpremultiply(r, g, b, a);
        r = u.r;
        g = u.g;
        b = u.b;
      }
      const cov = maskCoverage(selection, sx, sy, samples);
      const outA = a === 0 || cov === 0 ? 0 : Math.round(a * cov);
      const di = (y * region.w + x) * 4;
      if (outA <= 0) {
        out[di] = 0;
        out[di + 1] = 0;
        out[di + 2] = 0;
        out[di + 3] = 0;
      } else {
        out[di] = r;
        out[di + 1] = g;
        out[di + 2] = b;
        out[di + 3] = outA > 255 ? 255 : outA;
      }
    }
  }

  return trimTransparent(
    { data: out, width: region.w, height: region.h },
    options.padding ?? 0,
  );
}

/** Drop fully transparent margins, then add a transparent padding border. */
export function trimTransparent(img: RGBAImage, padding = 0): RGBAImage {
  const { data, width, height } = img;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { data: new Uint8Array(0), width: 0, height: 0 };

  const pad = Math.max(0, padding | 0);
  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const ow = cw + pad * 2;
  const oh = ch + pad * 2;
  const out = new Uint8Array(ow * oh * 4);
  for (let y = 0; y < ch; y++) {
    const srcStart = ((y + minY) * width + minX) * 4;
    const dstStart = ((y + pad) * ow + pad) * 4;
    out.set(data.subarray(srcStart, srcStart + cw * 4), dstStart);
  }
  return { data: out, width: ow, height: oh };
}

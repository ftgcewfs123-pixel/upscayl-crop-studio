/** True when any alpha sample is not fully opaque. Channels 4 = RGBA. */
export function hasPartialAlpha(
  buffer: Uint8Array | Uint8ClampedArray,
  channels = 4,
): boolean {
  for (let i = channels - 1; i < buffer.length; i += channels) {
    if (buffer[i] !== 255) return true;
  }
  return false;
}

/**
 * Straight-alpha composite: RGB from the upscaled color image, alpha from the
 * separately resized mask. Lengths must match width*height.
 */
export function recombineStraightAlpha(
  rgb: Uint8Array | Uint8ClampedArray,
  alpha: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  rgbChannels: 3 | 4,
): Uint8Array {
  const pixels = width * height;
  if (alpha.length < pixels) {
    throw new Error("alpha buffer is shorter than the image");
  }
  if (rgb.length < pixels * rgbChannels) {
    throw new Error("rgb buffer is shorter than the image");
  }
  const out = new Uint8Array(pixels * 4);
  for (let p = 0; p < pixels; p++) {
    const s = p * rgbChannels;
    const d = p * 4;
    const a = alpha[p];
    out[d] = rgb[s];
    out[d + 1] = rgb[s + 1];
    out[d + 2] = rgb[s + 2];
    out[d + 3] = a;
  }
  return out;
}

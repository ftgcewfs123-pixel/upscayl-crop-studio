/**
 * Copy RGB from opaque edge pixels into nearby transparent pixels.
 * Alpha is unchanged. The AI model then sees color continuing past the
 * silhouette instead of black (or white) and does not paint a colored halo
 * when the original alpha is put back.
 *
 * Only the border of opaque regions is seeded, so a fully opaque image is a no-op.
 */
export function bleedRgb(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  radius = 16,
  alphaCutoff = 16,
): Uint8Array {
  const out = new Uint8Array(rgba.length);
  out.set(rgba);
  if (radius <= 0 || width <= 0 || height <= 0) return out;

  const n = width * height;
  const seen = new Uint8Array(n);
  const qx: number[] = [];
  const qy: number[] = [];
  const qd: number[] = [];
  const qr: number[] = [];
  const qg: number[] = [];
  const qb: number[] = [];

  const at = (x: number, y: number) => (y * width + x) * 4;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = at(x, y);
      if (out[i + 3] <= alphaCutoff) continue;
      let edge = false;
      for (let dy = -1; dy <= 1 && !edge; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          if (out[at(nx, ny) + 3] <= alphaCutoff) {
            edge = true;
            break;
          }
        }
      }
      if (!edge) continue;
      const p = y * width + x;
      seen[p] = 1;
      qx.push(x);
      qy.push(y);
      qd.push(0);
      qr.push(out[i]);
      qg.push(out[i + 1]);
      qb.push(out[i + 2]);
    }
  }

  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ];
  let head = 0;
  while (head < qx.length) {
    const x = qx[head];
    const y = qy[head];
    const d = qd[head];
    const r = qr[head];
    const g = qg[head];
    const b = qb[head];
    head++;
    if (d >= radius) continue;
    for (let k = 0; k < dirs.length; k++) {
      const nx = x + dirs[k][0];
      const ny = y + dirs[k][1];
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const p = ny * width + nx;
      if (seen[p]) continue;
      const i = p * 4;
      if (out[i + 3] > alphaCutoff) continue;
      seen[p] = 1;
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      qx.push(nx);
      qy.push(ny);
      qd.push(d + 1);
      qr.push(r);
      qg.push(g);
      qb.push(b);
    }
  }
  return out;
}

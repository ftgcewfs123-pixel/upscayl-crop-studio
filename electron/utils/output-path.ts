import fs from "fs";
import path from "path";
import { pickHdFilename } from "../../crop-core";

/** Probe the folder. Throws OUTPUT_NOT_WRITABLE when the user must pick another one. */
export async function assertWritable(dir: string): Promise<void> {
  const probe = path.join(dir, `.turui-write-${process.pid}`);
  try {
    await fs.promises.writeFile(probe, "");
    await fs.promises.unlink(probe);
  } catch {
    throw new Error("OUTPUT_NOT_WRITABLE");
  }
}

/**
 * `dir/name_高清_{scale}x.ext`, then `_1`, `_2` when that name exists.
 * Never returns the source file itself.
 */
export function allocateHdPath(
  dir: string,
  sourcePath: string,
  scale: number,
  ext: string,
): string {
  const base = path.basename(sourcePath);
  const sourceResolved = path.resolve(sourcePath);
  const name = pickHdFilename(base, scale, ext, (candidate) => {
    const full = path.resolve(dir, candidate);
    if (full === sourceResolved) return true;
    return fs.existsSync(full);
  });
  return path.join(dir, name);
}

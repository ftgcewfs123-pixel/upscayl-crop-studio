import logit from "./logit";
import { spawnUpscayl } from "./spawn-upscayl";
import {
  upscaleWithAlpha as runPipeline,
  type UpscaleParams,
  type UpscaleRunner,
} from "./alpha-pipeline";

export type { UpscaleParams, UpscaleRunner };
export { officialArguments } from "./alpha-pipeline";

const runBinary: UpscaleRunner = (args, onProgress) => {
  return new Promise((resolve, reject) => {
    const upscayl = spawnUpscayl(args, logit);
    let failed = false;
    let errBuf = "";
    upscayl.process.stderr.on("data", (buf: Buffer) => {
      const text = buf.toString();
      onProgress?.(text);
      if (text.includes("Error") || text.includes("failed")) {
        failed = true;
        errBuf += text;
      }
    });
    upscayl.process.stdout.on("data", (buf: Buffer) => {
      onProgress?.(buf.toString());
    });
    upscayl.process.on("error", (error: Error) => {
      reject(error);
    });
    upscayl.process.on("close", (code: number | null) => {
      if (failed || (code !== 0 && code !== null)) {
        reject(
          new Error(
            errBuf.trim() || `upscayl-bin exited with code ${code ?? "unknown"}`,
          ),
        );
        return;
      }
      resolve();
    });
  });
};

/** Desktop entry. Uses the real upscayl-bin. Tests call the pipeline with a fake runner. */
export function upscaleWithAlpha(params: UpscaleParams): Promise<void> {
  logit(
    "upscale",
    params.model,
    params.scale,
    params.saveImageAs,
    params.inputPath,
  );
  return runPipeline(params, runBinary);
}

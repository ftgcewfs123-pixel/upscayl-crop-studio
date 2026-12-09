import logit from "./logit";
import { spawnUpscayl } from "./spawn-upscayl";
import { setChildProcesses, stopped } from "./config-variables";
import {
  upscaleToExactScale,
  upscaleWithAlpha as runPipeline,
  type ScaleProgress,
  type UpscaleParams,
  type UpscaleRunner,
} from "./alpha-pipeline";

export type { UpscaleParams, UpscaleRunner };
export { officialArguments } from "./alpha-pipeline";

const runBinary: UpscaleRunner = (args, onProgress) => {
  return new Promise((resolve, reject) => {
    const upscayl = spawnUpscayl(args, logit);
    setChildProcesses(upscayl);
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
      if (stopped) {
        reject(new Error("cancelled"));
        return;
      }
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

export function upscaleFileToScale(
  params: UpscaleParams & {
    targetScale: number;
    sourceWidth: number;
    sourceHeight: number;
  },
  onProgress?: (event: ScaleProgress) => void,
): Promise<void> {
  return upscaleToExactScale(params, runBinary, {
    onProgress,
    shouldStop: () => stopped,
  });
}

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type ResolvedScene, TerraStudioError } from "@terrastudio/core";
import {
  type CaptureSessionOptions,
  createCaptureSession,
  preflightOutputDir,
  type RenderEnv,
} from "./capture.js";

export type RenderCodec = "h264" | "prores4444" | "png";

export interface RenderSummary {
  ok: true;
  id: string;
  out: string;
  codec: RenderCodec;
  frameCount: number;
  fps: number;
  width: number;
  height: number;
  durationSeconds: number;
  renderEnv: RenderEnv;
  ffmpeg?: {
    bin: string;
    args: string[];
  };
  framesDir?: string;
  settleMs: {
    p50: number;
    p95: number;
    max: number;
  };
}

export interface RunRenderOptions extends Omit<CaptureSessionOptions, "reuseStaticInstances"> {
  outPath: string;
  codec?: string;
  framesDir?: string;
  ffmpegBin?: string;
  quiet?: boolean;
  /** Optional stderr progress sink (defaults to process.stderr.write). */
  onProgress?: (event: { event: "frame"; i: number; t: number }) => void;
  /** Optional hook to cap/override rendered frame count in fast unit tests (undefined = all frames). */
  maxFramesForTest?: number;
}

const BT709_VF =
  "scale=out_color_matrix=bt709:out_range=tv,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv";
const BT709_TAGS = [
  "-colorspace",
  "bt709",
  "-color_primaries",
  "bt709",
  "-color_trc",
  "bt709",
];

const FRAME_PNG_RE = /^frame-(\d{5})\.png$/;

export function resolveRenderCodec(
  rawCodec: string | undefined,
  background: ResolvedScene["canvas"]["background"],
  outPath: string,
): RenderCodec {
  const codec = rawCodec ?? (background === "transparent" ? "prores4444" : "h264");
  if (codec !== "h264" && codec !== "prores4444" && codec !== "png") {
    throw new TerraStudioError(
      "USAGE_INVALID",
      `Invalid --codec value "${codec}"; expected "h264", "prores4444", or "png".`,
      { exitCode: 2 },
    );
  }

  if (codec === "h264" && background === "transparent") {
    throw new TerraStudioError(
      "USAGE_INVALID",
      'Codec "h264" does not support alpha transparency on a "transparent" canvas.',
      { exitCode: 2, hint: 'Use --codec prores4444 (.mov) or --codec png for transparent overlays.' },
    );
  }

  const ext = path.extname(outPath).toLowerCase();
  if (codec === "h264" && ext !== ".mp4") {
    throw new TerraStudioError(
      "USAGE_INVALID",
      `Codec "h264" requires an .mp4 output path (got "${outPath}").`,
      { exitCode: 2, hint: "Pass an .mp4 path to --out or select --codec prores4444 / png." },
    );
  }
  if (codec === "prores4444" && ext !== ".mov") {
    throw new TerraStudioError(
      "USAGE_INVALID",
      `Codec "prores4444" requires a .mov output path (got "${outPath}").`,
      { exitCode: 2, hint: "Pass a .mov path to --out or select --codec h264 / png." },
    );
  }

  return codec;
}

export function resolveFfmpegBin(cliFlag?: string, envVal = process.env.TERRASTUDIO_FFMPEG): string {
  return cliFlag ?? envVal ?? "ffmpeg";
}

export function verifyFfmpegAvailable(bin: string, codec: "h264" | "prores4444"): void {
  const requiredEncoder = codec === "h264" ? "libx264" : "prores_ks";
  const res = spawnSync(bin, ["-hide_banner", "-encoders"], {
    encoding: "utf8",
    timeout: 10_000,
  });

  if (res.error) {
    const err = res.error as NodeJS.ErrnoException;
    if (err.code === "ENOENT" || err.code === "EACCES") {
      throw new TerraStudioError(
        "FFMPEG_MISSING",
        `FFmpeg binary "${bin}" not found or not executable (${err.code}).`,
        { hint: "Install system ffmpeg or pass --ffmpeg <path> / TERRASTUDIO_FFMPEG." },
      );
    }
    throw new TerraStudioError(
      "FFMPEG_FAILED",
      `Failed running ffmpeg "${bin}": ${err.message}`,
    );
  }

  if (res.status !== 0) {
    throw new TerraStudioError(
      "FFMPEG_FAILED",
      `FFmpeg "${bin}" exited with code ${res.status} while querying encoders: ${(res.stderr ?? "").trim()}`,
    );
  }

  const stdout = res.stdout ?? "";
  const encoderRe = new RegExp(`\\b${requiredEncoder}\\b`);
  if (!encoderRe.test(stdout)) {
    throw new TerraStudioError(
      "FFMPEG_FAILED",
      `FFmpeg "${bin}" does not include required encoder "${requiredEncoder}" for codec "${codec}".`,
      { hint: `Install an ffmpeg build compiled with ${requiredEncoder}.` },
    );
  }
}

function preflightVideoOutputFile(absOutPath: string): void {
  try {
    if (fs.existsSync(absOutPath)) {
      const st = fs.statSync(absOutPath);
      if (st.isDirectory()) {
        throw new Error(`Output path "${absOutPath}" is a directory, expected a file path.`);
      }
      fs.accessSync(absOutPath, fs.constants.W_OK);
    }
    preflightOutputDir(path.dirname(absOutPath));
  } catch (err) {
    if (err instanceof TerraStudioError) throw err;
    throw new TerraStudioError(
      "OUTPUT_WRITE_FAILED",
      `Cannot write video output to "${absOutPath}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function buildFfmpegArgs(options: {
  codec: "h264" | "prores4444";
  fps: number;
  frameCount: number;
  inputMode: "pipe" | "framesDir";
  framesDir?: string;
  outPath: string;
}): string[] {
  const inputArgs =
    options.inputMode === "pipe"
      ? ["-y", "-f", "image2pipe", "-vcodec", "png", "-framerate", String(options.fps), "-i", "-"]
      : [
          "-y",
          "-framerate",
          String(options.fps),
          "-start_number",
          "0",
          "-i",
          path.join(options.framesDir!, "frame-%05d.png"),
        ];

  const codecArgs =
    options.codec === "h264"
      ? ["-vf", BT709_VF, "-c:v", "libx264", "-pix_fmt", "yuv420p", ...BT709_TAGS]
      : [
          "-vf",
          BT709_VF,
          "-c:v",
          "prores_ks",
          "-profile:v",
          "4",
          "-pix_fmt",
          "yuva444p10le",
          ...BT709_TAGS,
        ];

  // H3: Always bound encoded output strictly to frameCount
  return [...inputArgs, ...codecArgs, "-frames:v", String(options.frameCount), options.outPath];
}

/**
 * H3: Remove only stale `frame-NNNNN.png` files with index >= frameCount so reused
 * directories never leak leftover frames while preserving all unrelated files.
 */
function removeStaleFramePngs(dir: string, frameCount: number): void {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    const m = FRAME_PNG_RE.exec(name);
    if (!m) continue;
    const idx = Number.parseInt(m[1], 10);
    if (idx >= frameCount) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
  }
}

function computeSettleStats(values: number[]): { p50: number; p95: number; max: number } {
  if (values.length === 0) return { p50: 0, p95: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
  return {
    p50: Number(pick(0.5).toFixed(2)),
    p95: Number(pick(0.95).toFixed(2)),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

interface FfmpegExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  spawnError?: Error;
}

/**
 * H2: Race every stdin write/drain against ffmpeg exit/error so an early-exiting or mid-stream
 * dying ffmpeg process never hangs forever on "drain" and always reports FFMPEG_FAILED with stderr.
 */
async function writeFrameToFfmpeg(
  proc: ChildProcess,
  buf: Buffer,
  closePromise: Promise<FfmpegExitInfo>,
  getStderr: () => string,
  hasExited: () => boolean,
): Promise<void> {
  const failFromClose = async (fallbackErr?: Error): Promise<never> => {
    const info = await closePromise;
    const tail = getStderr().trim().slice(-500);
    const reason = info.spawnError
      ? info.spawnError.message
      : `status ${info.code ?? info.signal ?? "unknown"}`;
    const detail = tail || fallbackErr?.message || "no stderr output";
    throw new TerraStudioError("FFMPEG_FAILED", `FFmpeg exited prematurely (${reason}): ${detail}`);
  };

  const stdin = proc.stdin;
  if (
    hasExited() ||
    proc.exitCode !== null ||
    !stdin ||
    stdin.destroyed ||
    stdin.writableEnded
  ) {
    return failFromClose();
  }

  let writeOutcome: "ok" | "closed" | "error" = "ok";
  let streamErr: Error | undefined;

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (outcome: "ok" | "closed" | "error", err?: Error) => {
      if (settled) return;
      settled = true;
      writeOutcome = outcome;
      streamErr = err;
      stdin.off("drain", onDrain);
      stdin.off("error", onError);
      stdin.off("close", onStreamClose);
      resolve();
    };

    const onDrain = () => finish("ok");
    const onError = (err: Error) => finish("error", err);
    const onStreamClose = () => finish("closed");

    stdin.once("error", onError);
    stdin.once("close", onStreamClose);
    void closePromise.then(() => finish("closed"));

    try {
      const ok = stdin.write(buf);
      if (ok) {
        // Yield a microtask so any immediate close/EPIPE surfaces before continuing
        queueMicrotask(() => finish("ok"));
      } else {
        stdin.once("drain", onDrain);
      }
    } catch (err) {
      finish("error", err instanceof Error ? err : new Error(String(err)));
    }
  });

  if (writeOutcome !== "ok" || hasExited() || proc.exitCode !== null) {
    return failFromClose(streamErr);
  }
}

function padFrameIndex(i: number): string {
  return String(i).padStart(5, "0");
}

export async function runRender(options: RunRenderOptions): Promise<RenderSummary> {
  const { resolved } = options;
  const codec = resolveRenderCodec(options.codec, resolved.canvas.background, options.outPath);
  const absOutPath = path.resolve(options.outPath);
  const absFramesDir = options.framesDir ? path.resolve(options.framesDir) : undefined;
  const totalFrames = options.maxFramesForTest
    ? Math.min(resolved.canvas.frameCount, options.maxFramesForTest)
    : resolved.canvas.frameCount;

  // 1. Pre-flight output paths and ffmpeg BEFORE launching Chromium
  if (codec === "png") {
    preflightOutputDir(absOutPath);
  } else {
    preflightVideoOutputFile(absOutPath);
  }
  if (absFramesDir) {
    preflightOutputDir(absFramesDir);
  }

  const ffmpegBin = codec === "png" ? undefined : resolveFfmpegBin(options.ffmpegBin);
  if (codec !== "png" && ffmpegBin) {
    verifyFfmpegAvailable(ffmpegBin, codec);
  }

  // Prepare atomic temp paths so failures leave zero partial outputs and never clobber existing good files
  const tmpSuffix = `.terrastudio-tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const tmpVideoPath =
    codec === "png"
      ? undefined
      : path.join(path.dirname(absOutPath), `${tmpSuffix}${path.extname(absOutPath)}`);
  const tmpPngDir =
    codec === "png" ? path.join(path.dirname(absOutPath), `${tmpSuffix}-png`) : undefined;

  let ffmpegProc: ChildProcess | null = null;
  let ffmpegStderr = "";
  let ffmpegExited = false;
  let ffmpegClosePromise: Promise<FfmpegExitInfo> | null = null;

  const cleanupTemp = () => {
    if (ffmpegProc && !ffmpegExited && ffmpegProc.exitCode === null) {
      try {
        ffmpegProc.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
    if (tmpVideoPath && fs.existsSync(tmpVideoPath)) {
      try {
        fs.rmSync(tmpVideoPath, { force: true });
      } catch {
        // ignore
      }
    }
    if (tmpPngDir && fs.existsSync(tmpPngDir)) {
      try {
        fs.rmSync(tmpPngDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  };

  const session = await createCaptureSession({
    ...options,
    reuseStaticInstances: true,
  });

  const settleSamples: number[] = [];

  try {
    const usePipe = codec !== "png" && !absFramesDir;

    if (codec === "png") {
      fs.mkdirSync(tmpPngDir!, { recursive: true });
    } else if (absFramesDir) {
      fs.mkdirSync(absFramesDir, { recursive: true });
    }

    if (usePipe && ffmpegBin && tmpVideoPath && (codec === "h264" || codec === "prores4444")) {
      fs.mkdirSync(path.dirname(absOutPath), { recursive: true });
      const pipeArgs = buildFfmpegArgs({
        codec,
        fps: resolved.canvas.fps,
        frameCount: totalFrames,
        inputMode: "pipe",
        outPath: tmpVideoPath,
      });
      ffmpegProc = spawn(ffmpegBin, pipeArgs, { stdio: ["pipe", "ignore", "pipe"] });
      // Attach stdin error handler immediately so EPIPE never turns into an uncaught exception
      ffmpegProc.stdin?.on("error", () => {});
      ffmpegProc.stderr?.on("data", (chunk: Buffer) => {
        ffmpegStderr += chunk.toString("utf8");
      });
      ffmpegClosePromise = new Promise<FfmpegExitInfo>((resolve) => {
        let done = false;
        const finish = (info: FfmpegExitInfo) => {
          if (done) return;
          done = true;
          ffmpegExited = true;
          resolve(info);
        };
        ffmpegProc!.once("error", (err) => finish({ code: null, signal: null, spawnError: err }));
        ffmpegProc!.once("close", (code, signal) => finish({ code, signal }));
      });
    }

    // Seek, settle, verify, and emit every encoded frame i = 0 .. frameCount - 1
    for (let i = 0; i < totalFrames; i++) {
      const t = i / resolved.canvas.fps;
      const frame = await session.captureTime(t, i);
      settleSamples.push(frame.settleMs);

      if (codec === "png" && tmpPngDir) {
        fs.writeFileSync(path.join(tmpPngDir, `frame-${padFrameIndex(i)}.png`), frame.pngBuffer);
      } else if (absFramesDir) {
        fs.writeFileSync(path.join(absFramesDir, `frame-${padFrameIndex(i)}.png`), frame.pngBuffer);
      } else if (ffmpegProc && ffmpegClosePromise) {
        await writeFrameToFfmpeg(
          ffmpegProc,
          frame.pngBuffer,
          ffmpegClosePromise,
          () => ffmpegStderr,
          () => ffmpegExited,
        );
      }

      if (!options.quiet) {
        const evt = { event: "frame" as const, i, t };
        if (options.onProgress) {
          options.onProgress(evt);
        } else {
          process.stderr.write(JSON.stringify(evt) + "\n");
        }
      }
    }

    const renderEnv = session.renderEnv;

    if (codec === "png" && tmpPngDir) {
      try {
        fs.mkdirSync(absOutPath, { recursive: true });
        for (let i = 0; i < totalFrames; i++) {
          const name = `frame-${padFrameIndex(i)}.png`;
          fs.renameSync(path.join(tmpPngDir, name), path.join(absOutPath, name));
        }
        // H3: Clean up stale frame-NNNNN.png past totalFrames ONLY after new sequence succeeded
        removeStaleFramePngs(absOutPath, totalFrames);
        fs.rmSync(tmpPngDir, { recursive: true, force: true });
      } catch (err) {
        throw new TerraStudioError(
          "OUTPUT_WRITE_FAILED",
          `Failed moving rendered PNG sequence into "${absOutPath}": ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }

      return {
        ok: true,
        id: resolved.id,
        out: absOutPath,
        codec,
        frameCount: totalFrames,
        fps: resolved.canvas.fps,
        width: resolved.canvas.width,
        height: resolved.canvas.height,
        durationSeconds: resolved.canvas.durationSeconds,
        renderEnv,
        settleMs: computeSettleStats(settleSamples),
      };
    }

    // Finalize FFmpeg encode (pipe or --frames-dir)
    const reportedArgs = buildFfmpegArgs({
      codec: codec as "h264" | "prores4444",
      fps: resolved.canvas.fps,
      frameCount: totalFrames,
      inputMode: absFramesDir ? "framesDir" : "pipe",
      framesDir: absFramesDir,
      outPath: absOutPath,
    });

    if (usePipe && ffmpegProc && ffmpegClosePromise) {
      ffmpegProc.stdin?.end();
      const info = await ffmpegClosePromise;
      if (info.spawnError || info.code !== 0) {
        const reason = info.spawnError
          ? info.spawnError.message
          : `status ${info.code ?? info.signal}`;
        throw new TerraStudioError(
          "FFMPEG_FAILED",
          `FFmpeg exited with ${reason}: ${ffmpegStderr.trim().slice(-500)}`,
        );
      }
    } else if (absFramesDir && ffmpegBin && tmpVideoPath) {
      // H3: Clean up stale frame-NNNNN.png files past totalFrames in reused --frames-dir
      removeStaleFramePngs(absFramesDir, totalFrames);
      fs.mkdirSync(path.dirname(absOutPath), { recursive: true });
      const diskArgs = buildFfmpegArgs({
        codec: codec as "h264" | "prores4444",
        fps: resolved.canvas.fps,
        frameCount: totalFrames,
        inputMode: "framesDir",
        framesDir: absFramesDir,
        outPath: tmpVideoPath,
      });
      const encRes = spawnSync(ffmpegBin, diskArgs, { encoding: "utf8" });
      if (encRes.error) {
        throw new TerraStudioError(
          "FFMPEG_FAILED",
          `Failed executing ffmpeg "${ffmpegBin}": ${encRes.error.message}`,
        );
      }
      if (encRes.status !== 0) {
        throw new TerraStudioError(
          "FFMPEG_FAILED",
          `FFmpeg exited with code ${encRes.status}: ${(encRes.stderr ?? "").trim().slice(-500)}`,
        );
      }
    }

    // Atomically move finished video into --out
    try {
      fs.renameSync(tmpVideoPath!, absOutPath);
    } catch (err) {
      throw new TerraStudioError(
        "OUTPUT_WRITE_FAILED",
        `Failed renaming encoded video to "${absOutPath}": ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    return {
      ok: true,
      id: resolved.id,
      out: absOutPath,
      codec,
      frameCount: totalFrames,
      fps: resolved.canvas.fps,
      width: resolved.canvas.width,
      height: resolved.canvas.height,
      durationSeconds: resolved.canvas.durationSeconds,
      renderEnv,
      ffmpeg: {
        bin: ffmpegBin!,
        args: reportedArgs,
      },
      ...(absFramesDir ? { framesDir: absFramesDir } : {}),
      settleMs: computeSettleStats(settleSamples),
    };
  } catch (err) {
    cleanupTemp();
    throw err;
  } finally {
    await session.close();
  }
}

import fs from "node:fs";
import {
  computeKeyframes,
  TerraStudioError,
  validateScene,
  type ValidateSceneResult,
  type ValidationIssue,
} from "@terrastudio/core";
import { runCacheWarm } from "./cache.js";
import {
  parseAtTimestamps,
  parseSettleTimeoutMs,
  resolveGlPolicy,
  runSnapshot,
} from "./capture.js";
import { parsePreviewPort, startPreviewServer } from "./preview.js";
import { runRender } from "./render.js";

export interface CliIo {
  stdout(line: string): void;
  stderr(line: string): void;
}

const defaultIo: CliIo = {
  stdout: (line) => process.stdout.write(line + "\n"),
  stderr: (line) => process.stderr.write(line + "\n"),
};

interface ParsedArgs {
  command: string | null;
  positional: string[];
  json: boolean;
  quiet: boolean;
  keyframes: boolean;
  scene?: string;
  gl?: string;
  at?: string;
  out?: string;
  framesDir?: string;
  codec?: string;
  ffmpeg?: string;
  settleTimeout?: string;
  port?: string;
}

const VALUE_FLAGS = new Set([
  "--scene",
  "--gl",
  "--at",
  "--out",
  "--frames-dir",
  "--codec",
  "--ffmpeg",
  "--settle-timeout",
  "--port",
]);

function parseArgv(argv: string[]): ParsedArgs {
  const result: ParsedArgs = {
    command: null,
    positional: [],
    json: false,
    quiet: false,
    keyframes: false,
  };

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === "--json") {
      result.json = true;
      i++;
    } else if (arg === "--quiet") {
      result.quiet = true;
      i++;
    } else if (arg === "--keyframes") {
      result.keyframes = true;
      i++;
    } else if (VALUE_FLAGS.has(arg)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new TerraStudioError("USAGE_INVALID", `Missing value for flag ${arg}.`, {
          exitCode: 2,
        });
      }
      if (arg === "--scene") result.scene = next;
      else if (arg === "--gl") result.gl = next;
      else if (arg === "--at") result.at = next;
      else if (arg === "--out") result.out = next;
      else if (arg === "--frames-dir") result.framesDir = next;
      else if (arg === "--codec") result.codec = next;
      else if (arg === "--ffmpeg") result.ffmpeg = next;
      else if (arg === "--settle-timeout") result.settleTimeout = next;
      else if (arg === "--port") result.port = next;
      i += 2;
    } else if (arg.startsWith("-")) {
      throw new TerraStudioError("USAGE_INVALID", `Unknown flag "${arg}".`, { exitCode: 2 });
    } else {
      if (result.command === null) {
        result.command = arg;
      } else {
        result.positional.push(arg);
      }
      i++;
    }
  }

  return result;
}

export function loadAndValidateSceneFile(scenePath: string): ValidateSceneResult {
  let rawText: string;
  try {
    rawText = fs.readFileSync(scenePath, "utf8");
  } catch (err) {
    throw new TerraStudioError(
      "SCENE_READ_FAILED",
      `Failed to read scene file "${scenePath}": ${err instanceof Error ? err.message : String(err)}`,
      { hint: "Verify the file path exists and is readable." },
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (err) {
    throw new TerraStudioError(
      "SCENE_JSON_INVALID",
      `Invalid JSON in "${scenePath}": ${err instanceof Error ? err.message : String(err)}`,
      { hint: "Fix JSON syntax errors before running validate." },
    );
  }

  return validateScene(parsedJson, { scenePath });
}

function emitFailure(
  errors: ValidationIssue[],
  asJson: boolean,
  io: CliIo,
  exitCode: 1 | 2,
): number {
  if (asJson) {
    io.stdout(JSON.stringify({ ok: false, errors }));
  } else {
    for (const err of errors) {
      const loc = err.path ? ` (${err.path})` : "";
      io.stderr(`[${err.code}]${loc} ${err.message}`);
      if (err.hint) io.stderr(`  hint: ${err.hint}`);
    }
  }
  return exitCode;
}

export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  const wantsJson = argv.includes("--json");

  let parsed: ParsedArgs;
  try {
    parsed = parseArgv(argv);
  } catch (err) {
    if (err instanceof TerraStudioError) {
      return emitFailure([err.toIssue()], wantsJson, io, err.exitCode);
    }
    throw err;
  }

  const command = parsed.command;
  if (
    !command ||
    (command !== "validate" &&
      command !== "snapshot" &&
      command !== "render" &&
      command !== "cache" &&
      command !== "preview")
  ) {
    const err = new TerraStudioError(
      "USAGE_INVALID",
      command
        ? `Unknown command "${command}". Supported commands: validate, snapshot, render, cache warm, preview.`
        : "Missing command. Usage: terrastudio <validate|snapshot|render|cache warm|preview> <scene.scene.json> [flags]",
      { exitCode: 2 },
    );
    return emitFailure([err.toIssue()], parsed.json, io, 2);
  }

  try {
    const glPolicy = resolveGlPolicy(parsed.gl);
    const settleTimeoutMs = parseSettleTimeoutMs(parsed.settleTimeout);

    if (command !== "preview" && parsed.port !== undefined) {
      throw new TerraStudioError("USAGE_INVALID", "Flag --port is only valid with preview.", {
        exitCode: 2,
      });
    }

    // Handle `terrastudio cache warm`
    if (command === "cache") {
      const sub = parsed.positional[0];
      if (sub !== "warm") {
        throw new TerraStudioError(
          "USAGE_INVALID",
          sub
            ? `Unknown cache subcommand "${sub}". Supported: cache warm.`
            : "Missing cache subcommand. Usage: terrastudio cache warm --scene <file> [--out <path>] [--json]",
          { exitCode: 2 },
        );
      }
      const scenePath = parsed.scene ?? parsed.positional[1];
      if (!scenePath) {
        throw new TerraStudioError("USAGE_INVALID", 'Missing scene file path for "cache warm".', {
          exitCode: 2,
          hint: "Pass --scene <file> or positional <scene.scene.json>.",
        });
      }
      const validation = loadAndValidateSceneFile(scenePath);
      if (!validation.ok) {
        return emitFailure(validation.errors, parsed.json, io, 1);
      }

      const warmSummary = await runCacheWarm({
        resolved: validation.resolved,
        outPath: parsed.out,
      });

      if (parsed.json) {
        io.stdout(JSON.stringify(warmSummary));
      } else if (!parsed.quiet) {
        io.stderr(
          `Warmed ${warmSummary.extractedTileCount}/${warmSummary.tileCount} tile(s) (z${warmSummary.minZoom}-z${warmSummary.maxZoom}) into ${warmSummary.out} (${warmSummary.bytes} bytes)`,
        );
      }
      return 0;
    }

    const scenePath = parsed.scene ?? parsed.positional[0];
    if (!scenePath) {
      throw new TerraStudioError(
        "USAGE_INVALID",
        `Missing scene file path for "${command}".`,
        { exitCode: 2, hint: `Pass <scene.scene.json> or --scene <path>.` },
      );
    }

    if (command === "validate") {
      if (
        parsed.at !== undefined ||
        parsed.keyframes ||
        parsed.framesDir !== undefined ||
        parsed.codec !== undefined ||
        parsed.ffmpeg !== undefined
      ) {
        throw new TerraStudioError(
          "USAGE_INVALID",
          "Snapshot/render flags (--at, --keyframes, --frames-dir, --codec, --ffmpeg) are not valid with validate.",
          { exitCode: 2 },
        );
      }
    }

    if (command === "snapshot") {
      if (
        parsed.framesDir !== undefined ||
        parsed.codec !== undefined ||
        parsed.ffmpeg !== undefined
      ) {
        throw new TerraStudioError(
          "USAGE_INVALID",
          "Render flags (--codec, --frames-dir, --ffmpeg) are not valid with snapshot.",
          { exitCode: 2 },
        );
      }
      if (parsed.at !== undefined && parsed.keyframes) {
        throw new TerraStudioError(
          "USAGE_INVALID",
          "Cannot combine --at and --keyframes; pass exactly one.",
          { exitCode: 2, hint: "Use either --at <t1,t2,...> or --keyframes." },
        );
      }
      if (parsed.at === undefined && !parsed.keyframes) {
        throw new TerraStudioError(
          "USAGE_INVALID",
          "Missing required flag --at or --keyframes for snapshot.",
          { exitCode: 2, hint: "Pass --at <t1,t2,...> (e.g. --at 0,2.5,10) or --keyframes." },
        );
      }
    }

    if (command === "render") {
      if (parsed.at !== undefined || parsed.keyframes) {
        throw new TerraStudioError(
          "USAGE_INVALID",
          "Flags --at and --keyframes are only valid with snapshot, not render.",
          { exitCode: 2 },
        );
      }
      if (!parsed.out) {
        throw new TerraStudioError("USAGE_INVALID", "Missing required flag --out for render.", {
          exitCode: 2,
          hint: "Pass --out ./out/video.mp4 (or .mov / directory for --codec png).",
        });
      }
    }

    if (command === "preview") {
      if (
        parsed.gl !== undefined ||
        parsed.at !== undefined ||
        parsed.keyframes ||
        parsed.out !== undefined ||
        parsed.framesDir !== undefined ||
        parsed.codec !== undefined ||
        parsed.ffmpeg !== undefined
      ) {
        throw new TerraStudioError(
          "USAGE_INVALID",
          "Capture/render flags (--gl, --at, --keyframes, --out, --frames-dir, --codec, --ffmpeg) are not valid with preview.",
          { exitCode: 2 },
        );
      }
    }

    const previewPort = command === "preview" ? parsePreviewPort(parsed.port) : 0;

    const validation = loadAndValidateSceneFile(scenePath);
    if (!validation.ok) {
      return emitFailure(validation.errors, parsed.json, io, 1);
    }

    if (command === "preview") {
      const handle = await startPreviewServer({
        resolved: validation.resolved,
        port: previewPort,
        settleTimeoutMs,
      });

      if (parsed.json) {
        io.stdout(JSON.stringify(handle.info));
      } else if (!parsed.quiet) {
        io.stderr(
          `Previewing "${handle.info.id}" (${handle.info.preset}, ${handle.info.frameCount} frames @ ${handle.info.fps} fps) at ${handle.url} — press Ctrl+C to stop`,
        );
      }

      await new Promise<void>((resolve) => {
        const shutdown = () => {
          process.off("SIGINT", shutdown);
          process.off("SIGTERM", shutdown);
          void handle.close().finally(() => resolve());
        };
        process.on("SIGINT", shutdown);
        process.on("SIGTERM", shutdown);
      });
      return 0;
    }

    if (command === "validate") {
      if (parsed.json) {
        io.stdout(JSON.stringify(validation.summary));
      } else if (!parsed.quiet) {
        io.stderr(
          `OK ${validation.summary.id} (${validation.summary.canvas.preset}, ${validation.summary.frameCount} frames @ ${validation.summary.fps} fps, basemap=${validation.summary.basemap.kind})`,
        );
      }
      return 0;
    }

    if (command === "snapshot") {
      const outDir = parsed.out ?? "./qa";
      const timestamps = parsed.keyframes
        ? computeKeyframes(validation.resolved).map((k) => ({
            timeSeconds: k.timeSeconds,
            formattedSeconds: k.formattedSeconds,
            filename: k.filename,
          }))
        : parseAtTimestamps(
            parsed.at!,
            validation.resolved.canvas.durationSeconds,
            validation.resolved.id,
          );

      const manifest = await runSnapshot({
        resolved: validation.resolved,
        timestamps,
        outDir,
        glPolicy,
        settleTimeoutMs,
      });

      if (parsed.json) {
        io.stdout(JSON.stringify(manifest));
      } else if (!parsed.quiet) {
        io.stderr(
          `Captured ${manifest.snapshots.length} still(s) into ${manifest.out} (backend=${manifest.renderEnv.backend}, renderer=${manifest.renderEnv.renderer})`,
        );
      }
      return 0;
    }

    // render command
    const summary = await runRender({
      resolved: validation.resolved,
      outPath: parsed.out!,
      codec: parsed.codec,
      framesDir: parsed.framesDir,
      ffmpegBin: parsed.ffmpeg,
      glPolicy,
      settleTimeoutMs,
      quiet: parsed.quiet,
      onProgress: (evt) => io.stderr(JSON.stringify(evt)),
    });

    if (parsed.json) {
      io.stdout(JSON.stringify(summary));
    } else if (!parsed.quiet) {
      io.stderr(
        `Rendered ${summary.frameCount} frame(s) (${summary.codec}) to ${summary.out} (settle p50=${summary.settleMs.p50}ms, p95=${summary.settleMs.p95}ms, max=${summary.settleMs.max}ms)`,
      );
    }
    return 0;
  } catch (err) {
    if (err instanceof TerraStudioError) {
      return emitFailure([err.toIssue()], parsed.json, io, err.exitCode);
    }
    const fallback: ValidationIssue = {
      code: "RESOURCE_LOAD_FAILED",
      message: err instanceof Error ? err.message : String(err),
    };
    return emitFailure([fallback], parsed.json, io, 1);
  }
}

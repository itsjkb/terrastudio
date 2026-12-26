import fs from "node:fs";
import {
  computeKeyframes,
  TerraStudioError,
  validateScene,
  type ValidateSceneResult,
  type ValidationIssue,
} from "@terrastudio/core";
import { parseAtTimestamps, resolveGlPolicy, runSnapshot } from "./capture.js";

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
}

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
    } else if (arg === "--scene" || arg === "--gl" || arg === "--at" || arg === "--out") {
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
  if (!command || (command !== "validate" && command !== "snapshot")) {
    const err = new TerraStudioError(
      "USAGE_INVALID",
      command
        ? `Unknown command "${command}". Supported commands: validate, snapshot.`
        : "Missing command. Usage: terrastudio <validate|snapshot> <scene.scene.json> [flags]",
      { exitCode: 2 },
    );
    return emitFailure([err.toIssue()], parsed.json, io, 2);
  }

  const scenePath = parsed.scene ?? parsed.positional[0];
  if (!scenePath) {
    const err = new TerraStudioError(
      "USAGE_INVALID",
      `Missing scene file path for "${command}".`,
      { exitCode: 2, hint: `Pass <scene.scene.json> or --scene <path>.` },
    );
    return emitFailure([err.toIssue()], parsed.json, io, 2);
  }

  try {
    // Validate global --gl flag early for both commands
    const glPolicy = resolveGlPolicy(parsed.gl);

    if (command === "validate" && (parsed.at !== undefined || parsed.keyframes)) {
      throw new TerraStudioError(
        "USAGE_INVALID",
        "Flags --at and --keyframes are only valid with the snapshot command.",
        { exitCode: 2 },
      );
    }

    if (command === "snapshot") {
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

    const validation = loadAndValidateSceneFile(scenePath);
    if (!validation.ok) {
      return emitFailure(validation.errors, parsed.json, io, 1);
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

    // snapshot command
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
    });

    if (parsed.json) {
      io.stdout(JSON.stringify(manifest));
    } else if (!parsed.quiet) {
      io.stderr(
        `Captured ${manifest.snapshots.length} still(s) into ${manifest.out} (backend=${manifest.renderEnv.backend}, renderer=${manifest.renderEnv.renderer})`,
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

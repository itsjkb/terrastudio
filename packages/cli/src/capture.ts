import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type CameraState,
  createClock,
  type FrameState,
  type ResolvedScene,
  TerraStudioError,
} from "@terrastudio/core";
import { getRegionGeometry } from "@terrastudio/data";
import { buildStyle, type CapturePageBridge, type ResourceErrorRecord } from "@terrastudio/driver";
import type { MultiPolygon, Polygon } from "geojson";
import { chromium } from "playwright";
import { type FaultResponse, startLoopbackAssetServer } from "./server.js";

export type GlPolicy = "auto" | "gpu" | "swiftshader";

export interface RenderEnv {
  backend: "gpu" | "swiftshader";
  renderer: string;
  chromiumVersion: string;
  maplibreVersion: string;
}

export interface SnapshotEntry {
  timeSeconds: number;
  filename: string;
  path: string;
  sha256: string;
  settleMs: number;
  seekedCamera: CameraState;
  appliedCamera: CameraState;
}

export interface SnapshotManifest {
  ok: true;
  id: string;
  out: string;
  renderEnv: RenderEnv;
  snapshots: SnapshotEntry[];
}

export interface ParsedTimestampItem {
  timeSeconds: number;
  formattedSeconds: string;
  filename: string;
}

export function resolveGlPolicy(cliFlag?: string, envVal = process.env.TERRASTUDIO_GL): GlPolicy {
  const raw = cliFlag ?? envVal ?? "auto";
  if (raw === "auto" || raw === "gpu" || raw === "swiftshader") {
    return raw;
  }
  throw new TerraStudioError(
    "USAGE_INVALID",
    `Invalid --gl value "${raw}"; expected "auto", "gpu", or "swiftshader".`,
    { exitCode: 2, hint: "Pass --gl auto, --gl gpu, or --gl swiftshader." },
  );
}

export function formatSnapshotSeconds(t: number): string {
  const s = t.toFixed(3);
  return s === "-0.000" ? "0.000" : s;
}

export function parseAtTimestamps(
  rawAt: string,
  durationSeconds: number,
  sceneId: string,
): ParsedTimestampItem[] {
  const parts = rawAt
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (parts.length === 0) {
    throw new TerraStudioError("USAGE_INVALID", "Missing or empty --at timestamp list.", {
      exitCode: 2,
      hint: "Provide a comma-separated list of seconds, e.g. --at 0,2.5,10.",
    });
  }

  const DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
  const parsedNumbers: number[] = [];
  for (const part of parts) {
    if (!DECIMAL_RE.test(part)) {
      throw new TerraStudioError(
        "USAGE_INVALID",
        `Invalid non-decimal --at timestamp "${part}".`,
        { exitCode: 2, hint: "All --at values must be finite decimal numbers in seconds." },
      );
    }
    const num = Number(part);
    if (!Number.isFinite(num)) {
      throw new TerraStudioError(
        "USAGE_INVALID",
        `Invalid non-numeric --at timestamp "${part}".`,
        { exitCode: 2, hint: "All --at values must be finite numbers in seconds." },
      );
    }
    parsedNumbers.push(num);
  }

  for (const t of parsedNumbers) {
    if (t < 0 || t > durationSeconds) {
      throw new TerraStudioError(
        "TIME_OUT_OF_RANGE",
        `Snapshot timestamp ${t} s is outside [0, ${durationSeconds}].`,
        { hint: `Provide timestamps within [0, ${durationSeconds}].` },
      );
    }
  }

  // Deduplicate numerically identical timestamps while preserving caller order (for order-independence tests)
  const uniqueTimes: number[] = [];
  const seenExact = new Set<number>();
  for (const t of parsedNumbers) {
    const normT = Object.is(t, -0) ? 0 : t;
    if (!seenExact.has(normT)) {
      seenExact.add(normT);
      uniqueTimes.push(normT);
    }
  }

  // Check for colliding 3-decimal filenames across distinct timestamps
  const byFilename = new Map<string, number>();
  const items: ParsedTimestampItem[] = [];
  for (const t of uniqueTimes) {
    const formattedSeconds = formatSnapshotSeconds(t);
    const filename = `${sceneId}@t${formattedSeconds}.png`;
    const prev = byFilename.get(filename);
    if (prev !== undefined && prev !== t) {
      throw new TerraStudioError(
        "SNAPSHOT_FILENAME_COLLISION",
        `Distinct timestamps ${prev} s and ${t} s both format to filename "${filename}".`,
        { hint: "Separate --at timestamps by at least 0.001 s (1 ms)." },
      );
    }
    byFilename.set(filename, t);
    items.push({ timeSeconds: t, formattedSeconds, filename });
  }

  return items;
}

export interface SnapshotRunOptions {
  resolved: ResolvedScene;
  timestamps: ParsedTimestampItem[];
  outDir: string;
  glPolicy: GlPolicy;
  settleTimeoutMs?: number;
  /** Test hook: inject HTTP fault responses on loopback asset paths. */
  faultInjector?: (pathname: string) => FaultResponse | null;
  /** Test hook: override applied camera pose after jumpTo to verify CAMERA_POSE_MISMATCH. */
  overrideCameraAfterJump?: Partial<CameraState>;
  /** Test hook: trigger a benign AbortController fetch inside the page before capture. */
  simulateBenignAbort?: boolean;
  /** Test hook: trigger a disallowed external origin request inside the page. */
  simulateExternalOriginUrl?: string;
}

function getChromiumArgs(glPolicy: GlPolicy): string[] {
  if (glPolicy === "swiftshader") {
    return [
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist",
    ];
  }
  if (glPolicy === "gpu") {
    return ["--ignore-gpu-blocklist"];
  }
  // auto: allow native/ANGLE GPU when available; Chromium falls back to SwiftShader if absent
  return ["--ignore-gpu-blocklist"];
}

export async function runSnapshot(options: SnapshotRunOptions): Promise<SnapshotManifest> {
  const { resolved, timestamps, outDir, glPolicy } = options;

  // L8: Pre-check --out directory creation & writability before launching Chromium
  const absOutDir = path.resolve(outDir);
  try {
    if (fs.existsSync(absOutDir)) {
      if (!fs.statSync(absOutDir).isDirectory()) {
        throw new Error(`"${absOutDir}" exists and is not a directory`);
      }
    } else {
      fs.mkdirSync(absOutDir, { recursive: true });
    }
    fs.accessSync(absOutDir, fs.constants.W_OK);
  } catch (err) {
    throw new TerraStudioError(
      "OUTPUT_WRITE_FAILED",
      `Output directory "${absOutDir}" is not writable: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const clock = createClock(resolved);

  // Pre-collect geometries referenced by scene regionHighlight layers
  const geometryByCode: Record<string, Polygon | MultiPolygon> = {};
  for (const layer of resolved.layers) {
    for (const code of layer.regions) {
      if (!geometryByCode[code]) {
        const geom = getRegionGeometry(code);
        if (!geom) {
          throw new TerraStudioError(
            "RESOURCE_LOAD_FAILED",
            `Missing bundled Admin-0 geometry for "${code}".`,
          );
        }
        geometryByCode[code] = geom;
      }
    }
  }

  const server = await startLoopbackAssetServer({
    width: resolved.canvas.width,
    height: resolved.canvas.height,
    background: resolved.canvas.background,
    faultInjector: options.faultInjector,
  });

  // Build base style once from clock.seek(0) + whole-scene regionLayers for static outline clearance (T5 M4)
  const baseStyle = buildStyle({
    background: resolved.canvas.background,
    glyphs: `${server.origin}/assets/glyphs/{fontstack}/{range}.pbf`,
    land: `${server.origin}/assets/basemap/land.geojson`,
    boundaries: `${server.origin}/assets/basemap/boundaries.geojson`,
    labels: `${server.origin}/assets/basemap/labels.geojson`,
    regions: clock.seek(0).regions,
    regionLayers: resolved.layers,
    geometryByCode,
  });

  function styleForFrame(frame: FrameState) {
    const paintByLayerId = new Map<string, Record<string, unknown>>();
    for (const r of frame.regions) {
      const prefix = `region:${r.id}`;
      if (r.dim.enabled) {
        paintByLayerId.set(`${prefix}:dim`, { "fill-opacity": r.visible ? r.dim.opacity : 0 });
      }
      paintByLayerId.set(`${prefix}:fill`, { "fill-opacity": r.visible ? r.fill.opacity : 0 });
      paintByLayerId.set(`${prefix}:outline`, { "line-opacity": r.visible ? r.stroke.opacity : 0 });
    }
    return {
      ...baseStyle,
      layers: baseStyle.layers.map((layer) => {
        const patch = paintByLayerId.get(layer.id);
        if (!patch) return layer;
        return { ...layer, paint: { ...(layer.paint ?? {}), ...patch } };
      }),
    };
  }

  const browser = await chromium.launch({
    headless: true,
    args: getChromiumArgs(glPolicy),
  });

  const networkErrors: ResourceErrorRecord[] = [];
  const capturedBuffers: Array<{
    item: ParsedTimestampItem;
    buffer: Buffer;
    sha256: string;
    settleMs: number;
    seekedCamera: CameraState;
    appliedCamera: CameraState;
  }> = [];

  try {
    const context = await browser.newContext({
      viewport: { width: resolved.canvas.width, height: resolved.canvas.height },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    // Enforce invariant #5: block and fail ANY request to a non-local origin
    await page.route("**/*", async (route) => {
      const reqUrl = route.request().url();
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(reqUrl);
      } catch {
        await route.abort("blockedbyclient");
        networkErrors.push({
          mapId: "main",
          kind: "network",
          url: reqUrl,
          message: `Blocked malformed request URL: ${reqUrl}`,
        });
        return;
      }

      const isAllowed =
        parsedUrl.origin === server.origin ||
        parsedUrl.protocol === "blob:" ||
        parsedUrl.protocol === "data:";
      if (!isAllowed) {
        networkErrors.push({
          mapId: "main",
          kind: "network",
          url: reqUrl,
          message: `Disallowed external network request blocked: ${reqUrl}`,
        });
        await route.abort("blockedbyclient");
        return;
      }

      await route.continue();
    });

    page.on("response", (res) => {
      const status = res.status();
      if (status >= 400) {
        networkErrors.push({
          mapId: "main",
          kind: "network",
          url: res.url(),
          status,
          message: `HTTP ${status} loading required local asset ${res.url()}`,
        });
      }
    });

    page.on("requestfailed", (req) => {
      const url = req.url();
      const errorText = req.failure()?.errorText ?? "requestfailed";
      // §5.3 M7: page-initiated AbortController cancellations (ERR_ABORTED) on superseded tiles
      // are non-fatal unless MapLibre emits an error or it's an external origin block (already recorded above).
      if (errorText.includes("ERR_ABORTED")) {
        return;
      }
      networkErrors.push({
        mapId: "main",
        kind: "network",
        url,
        message: `Request failed (${errorText}) for ${url}`,
      });
    });

    page.on("pageerror", (err) => {
      networkErrors.push({
        mapId: "main",
        kind: "webgl",
        message: `Capture page runtime error: ${err.message}`,
      });
    });

    await page.goto(`${server.origin}/index.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean((window as unknown as { __TERRASTUDIO__?: unknown }).__TERRASTUDIO__));

    if (options.simulateBenignAbort) {
      await page.evaluate(async (assetUrl: string) => {
        const ac = new AbortController();
        const p = fetch(assetUrl, { signal: ac.signal }).catch(() => {});
        ac.abort();
        await p;
      }, `${server.origin}/assets/basemap/land.geojson`);
    }

    if (options.simulateExternalOriginUrl) {
      await page.evaluate(async (extUrl: string) => {
        await fetch(extUrl).catch(() => {});
      }, options.simulateExternalOriginUrl);
    }

    // Build base style once (polygon-clipping masks are identical across timestamps; applyRegionPaint updates opacities)
    let renderEnv: RenderEnv | null = null;

    // Seek, apply, settle, verify, and capture each requested timestamp independently (§8.2: order must not matter)
    for (const item of timestamps) {
      const state: FrameState = clock.seek(item.timeSeconds);

      const initPayload = {
        style: styleForFrame(state) as unknown,
        initialCamera: state.camera,
        width: resolved.canvas.width,
        height: resolved.canvas.height,
        settleTimeoutMs: options.settleTimeoutMs ?? 30_000,
      };

      const initRes = await page.evaluate(
        async (cfg: typeof initPayload) => {
          const bridge = (window as unknown as { __TERRASTUDIO__: CapturePageBridge })
            .__TERRASTUDIO__;
          return bridge.init(cfg as Parameters<CapturePageBridge["init"]>[0]);
        },
        initPayload,
      );

      if (!initRes.ok) {
        throw new TerraStudioError(initRes.code, initRes.message);
      }

      if (!renderEnv) {
        const isSwiftShader = /swiftshader|llvmpipe|software/i.test(initRes.renderer);
        renderEnv = {
          backend: isSwiftShader ? "swiftshader" : "gpu",
          renderer: initRes.renderer,
          chromiumVersion: browser.version(),
          maplibreVersion: initRes.maplibreVersion,
        };

        if (glPolicy === "gpu" && renderEnv.backend !== "gpu") {
          throw new TerraStudioError(
            "RESOURCE_LOAD_FAILED",
            `--gl gpu was requested, but Chromium initialized software WebGL renderer "${renderEnv.renderer}".`,
            { hint: "Use --gl auto or --gl swiftshader on hosts without GPU WebGL." },
          );
        }
      }

      const frameRes = await page.evaluate(
        async ({ frameState, overrideCam }) => {
          const bridge = (window as unknown as { __TERRASTUDIO__: CapturePageBridge })
            .__TERRASTUDIO__;
          return bridge.renderFrame(frameState, { overrideCameraAfterJump: overrideCam });
        },
        { frameState: state, overrideCam: options.overrideCameraAfterJump },
      );

      const driverErrors = await page.evaluate(() => {
        const bridge = (window as unknown as { __TERRASTUDIO__: CapturePageBridge }).__TERRASTUDIO__;
        return bridge.getResourceErrors();
      });

      const allErrors = [...networkErrors, ...driverErrors];
      if (allErrors.length > 0) {
        const first = allErrors[0];
        throw new TerraStudioError(
          "RESOURCE_LOAD_FAILED",
          `Required resource failed (${first.kind}): ${first.message}`,
        );
      }

      if (!frameRes.ok) {
        throw new TerraStudioError(frameRes.code, frameRes.message);
      }

      // Single capture path (§5.3 M9): straight-alpha PNG, zero extra unpremultiply
      const pngBuffer = await page.screenshot({
        type: "png",
        omitBackground: resolved.canvas.background === "transparent",
        scale: "css",
        animations: "disabled",
      });

      // Final post-screenshot resource error check
      if (networkErrors.length > 0) {
        const first = networkErrors[0];
        throw new TerraStudioError(
          "RESOURCE_LOAD_FAILED",
          `Required resource failed (${first.kind}): ${first.message}`,
        );
      }

      const sha256 = crypto.createHash("sha256").update(pngBuffer).digest("hex");
      capturedBuffers.push({
        item,
        buffer: pngBuffer,
        sha256,
        settleMs: frameRes.settleMs,
        seekedCamera: state.camera,
        appliedCamera: frameRes.appliedCamera,
      });
    }

    if (!renderEnv) {
      throw new TerraStudioError("RESOURCE_LOAD_FAILED", "No frames were captured.");
    }

    // Write PNGs and snapshot.json only after every timestamp succeeds (zero partial PNGs on error)
    const snapshotEntries: SnapshotEntry[] = [];
    try {
      fs.mkdirSync(absOutDir, { recursive: true });
      for (const cap of capturedBuffers) {
        const filePath = path.join(absOutDir, cap.item.filename);
        fs.writeFileSync(filePath, cap.buffer);
        snapshotEntries.push({
          timeSeconds: cap.item.timeSeconds,
          filename: cap.item.filename,
          path: filePath,
          sha256: cap.sha256,
          settleMs: cap.settleMs,
          seekedCamera: cap.seekedCamera,
          appliedCamera: cap.appliedCamera,
        });
      }

      const manifest: SnapshotManifest = {
        ok: true,
        id: resolved.id,
        out: absOutDir,
        renderEnv,
        snapshots: snapshotEntries,
      };
      fs.writeFileSync(
        path.join(absOutDir, "snapshot.json"),
        JSON.stringify(manifest, null, 2) + "\n",
      );
      return manifest;
    } catch (err) {
      throw new TerraStudioError(
        "OUTPUT_WRITE_FAILED",
        `Failed writing snapshot outputs to "${absOutDir}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

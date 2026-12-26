import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type CameraState,
  createClock,
  formatSnapshotSeconds,
  type FrameState,
  type ResolvedScene,
  TerraStudioError,
} from "@terrastudio/core";
import { getRegionGeometry } from "@terrastudio/data";
import {
  buildStyle,
  type CalloutDiagnostic,
  type CapturePageBridge,
  type ResourceErrorRecord,
} from "@terrastudio/driver";
import type { MultiPolygon, Polygon } from "geojson";
import { chromium } from "playwright";
import { type FaultResponse, startLoopbackAssetServer } from "./server.js";

export { formatSnapshotSeconds };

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
  callouts: CalloutDiagnostic[];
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

  // Detect colliding 3-decimal filenames among distinct timestamps (§8.2)
  const byFilename = new Map<string, number>();
  const items: ParsedTimestampItem[] = [];
  for (const t of uniqueTimes) {
    const formattedSeconds = formatSnapshotSeconds(t);
    const filename = `${sceneId}@t${formattedSeconds}.png`;
    const prev = byFilename.get(filename);
    if (prev !== undefined) {
      throw new TerraStudioError(
        "SNAPSHOT_FILENAME_COLLISION",
        `Distinct --at timestamps ${prev} and ${t} both format to filename "${filename}".`,
        { hint: "Separate --at timestamps by at least 0.001 s." },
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
  /** Test hooks for M1/M2 E2E fault & pose verification. */
  faultInjector?: (pathname: string) => FaultResponse | null;
  simulateBenignAbort?: boolean;
  simulateExternalOriginUrl?: string;
  overrideCameraAfterJump?: Partial<CameraState>;
}

function getChromiumArgs(glPolicy: GlPolicy): string[] {
  const common = [
    "--disable-gpu-vsync",
    "--hide-scrollbars",
    "--mute-audio",
    "--no-first-run",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
  ];
  if (glPolicy === "swiftshader") {
    return [
      ...common,
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist",
    ];
  }
  return [...common, "--enable-webgl", "--ignore-gpu-blocklist"];
}

function preflightOutputDir(absOutDir: string): void {
  try {
    if (fs.existsSync(absOutDir)) {
      const stat = fs.statSync(absOutDir);
      if (!stat.isDirectory()) {
        throw new Error(`Path "${absOutDir}" exists and is not a directory.`);
      }
      fs.accessSync(absOutDir, fs.constants.W_OK);
      return;
    }
    // Check nearest existing ancestor is a writable directory (without creating --out before capture succeeds)
    let cur = path.dirname(absOutDir);
    while (!fs.existsSync(cur)) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    const stat = fs.statSync(cur);
    if (!stat.isDirectory()) {
      throw new Error(`Parent path "${cur}" is not a directory.`);
    }
    fs.accessSync(cur, fs.constants.W_OK);
  } catch (err) {
    throw new TerraStudioError(
      "OUTPUT_WRITE_FAILED",
      `Output directory "${absOutDir}" is not writable: ${err instanceof Error ? err.message : String(err)}`,
      { hint: "Pass a writable directory path to --out." },
    );
  }
}

export async function runSnapshot(options: SnapshotRunOptions): Promise<SnapshotManifest> {
  const { resolved, timestamps, outDir, glPolicy } = options;
  const absOutDir = path.resolve(outDir);

  // L8: Fail fast with OUTPUT_WRITE_FAILED before launching Chromium if --out is unwritable/file
  preflightOutputDir(absOutDir);

  const clock = createClock(resolved);

  // Pre-collect geometries referenced by scene regionHighlight layers
  const geometryByCode: Record<string, Polygon | MultiPolygon> = {};
  for (const layer of resolved.regionLayers) {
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

  // Build base style once (polygon-clipping dim masks & static label clearances computed once per scene)
  const initialFrame = clock.seek(0);
  const baseStyle = buildStyle({
    theme: resolved.theme,
    background: resolved.canvas.background,
    glyphs: `${server.origin}/assets/glyphs/{fontstack}/{range}.pbf`,
    land: `${server.origin}/assets/basemap/land.geojson`,
    boundaries: `${server.origin}/assets/basemap/boundaries.geojson`,
    labels: `${server.origin}/assets/basemap/labels.geojson`,
    regionLayers: resolved.regionLayers,
    traceLayers: resolved.traceLayers,
    calloutRegionCodes: resolved.calloutRegionCodes,
    geographicLayerOrder: initialFrame.geographicLayerOrder,
    regions: initialFrame.regions,
    traces: initialFrame.traces,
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

    const sources = { ...baseStyle.sources };
    for (const tr of frame.traces) {
      const id = `trace:${tr.id}`;
      const existing = sources[id];
      if (existing && existing.type === "geojson") {
        sources[id] = { ...existing, data: tr.geometry };
      }
      paintByLayerId.set(id, { "line-opacity": tr.visible ? tr.stroke.opacity : 0 });
    }

    return {
      ...baseStyle,
      sources,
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
    callouts: CalloutDiagnostic[];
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

    let renderEnv: RenderEnv | null = null;

    // Seek, apply, settle, verify, and capture each requested timestamp independently (§8.2: order must not matter).
    // The single browser page reuses cached local basemap/font/glyph assets from Chromium's HTTP cache while
    // initializing a fresh MapLibre instance per timestamp to prevent CrossTileSymbolIndex order hysteresis.
    for (const item of timestamps) {
      const state: FrameState = clock.seek(item.timeSeconds);

      const initPayload = {
        theme: resolved.theme,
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
        callouts: frameRes.callouts,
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
          callouts: cap.callouts,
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

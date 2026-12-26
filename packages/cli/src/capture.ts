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
  type AttributionDiagnostic,
  buildInsetStyle,
  buildStyle,
  type CalloutDiagnostic,
  type CaptureInitConfig,
  type CapturePageBridge,
  type InsetDiagnostic,
  type PmtilesBasemapOptions,
  type ResourceErrorRecord,
} from "@terrastudio/driver";
import type { MultiPolygon, Polygon } from "geojson";
import type { StyleSpecification } from "maplibre-gl";
import { type Browser, chromium, type Page } from "playwright";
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
  insets: InsetDiagnostic[];
  attribution: AttributionDiagnostic | null;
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

export interface CapturedFrameResult {
  timeSeconds: number;
  frameIndex: number;
  pngBuffer: Buffer;
  sha256: string;
  settleMs: number;
  seekedCamera: CameraState;
  appliedCamera: CameraState;
  callouts: CalloutDiagnostic[];
  insets: InsetDiagnostic[];
  attribution: AttributionDiagnostic | null;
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

export const MAX_SETTLE_TIMEOUT_MS = 2_147_483_647;

export function parseSettleTimeoutMs(raw?: string): number {
  if (raw === undefined) return 30_000;
  if (!/^\d+$/.test(raw.trim())) {
    throw new TerraStudioError(
      "USAGE_INVALID",
      `Invalid --settle-timeout value "${raw}"; expected a positive integer in milliseconds.`,
      { exitCode: 2 },
    );
  }
  const ms = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(ms) || ms < 1 || ms > MAX_SETTLE_TIMEOUT_MS) {
    throw new TerraStudioError(
      "USAGE_INVALID",
      `Invalid --settle-timeout value "${raw}"; must be in [1, ${MAX_SETTLE_TIMEOUT_MS}] ms.`,
      { exitCode: 2 },
    );
  }
  return ms;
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

export interface CaptureSessionOptions {
  resolved: ResolvedScene;
  glPolicy: GlPolicy;
  settleTimeoutMs?: number;
  /**
   * When true (used by sequential `render`), reuses static inset MapLibre instances across frames
   * and reuses the main MapLibre instance when the camera pose is unchanged (or basemap is "none")
   * for zero-drift speedups while preserving bit-identical SHA-256 checksums.
   */
  reuseStaticInstances?: boolean;
  /** Test hooks for M1–M3 E2E fault, timeout & pose verification. */
  faultInjector?: (pathname: string) => FaultResponse | null;
  simulateBenignAbort?: boolean;
  simulateExternalOriginUrl?: string;
  overrideCameraAfterJump?: Partial<CameraState>;
  overrideInsetCameraAfterJump?: Record<string, Partial<CameraState>>;
  forceUnsettledMapId?: string;
}

export interface SnapshotRunOptions extends CaptureSessionOptions {
  timestamps: ParsedTimestampItem[];
  outDir: string;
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

function camerasEqual(a: CameraState | null, b: CameraState): boolean {
  if (!a) return false;
  return (
    a.center[0] === b.center[0] &&
    a.center[1] === b.center[1] &&
    a.zoom === b.zoom &&
    a.bearing === b.bearing &&
    a.pitch === b.pitch
  );
}

export function preflightOutputDir(absOutDir: string): void {
  try {
    if (fs.existsSync(absOutDir)) {
      const stat = fs.statSync(absOutDir);
      if (!stat.isDirectory()) {
        throw new Error(`Path "${absOutDir}" exists and is not a directory.`);
      }
      fs.accessSync(absOutDir, fs.constants.W_OK);
      return;
    }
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

export interface CaptureSession {
  readonly renderEnv: RenderEnv;
  captureTime(timeSeconds: number, frameIndex?: number): Promise<CapturedFrameResult>;
  close(): Promise<void>;
}

export interface SceneCaptureStyles {
  readonly baseStyle: StyleSpecification;
  readonly insetStyles: Record<string, StyleSpecification>;
  readonly initConfig: CaptureInitConfig;
  styleForFrame(frame: FrameState): StyleSpecification;
}

/**
 * Build the exact MapLibre main & inset styles shared identically by CLI capture
 * (`snapshot` / `render`) and local `terrastudio preview`.
 */
export function buildSceneCaptureStyles(
  resolved: ResolvedScene,
  origin: string,
  settleTimeoutMs = 30_000,
): SceneCaptureStyles {
  const clock = createClock(resolved);

  const geometryByCode: Record<string, Polygon | MultiPolygon> = {};
  const collectCode = (code: string) => {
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
  };
  for (const layer of resolved.regionLayers) {
    for (const code of layer.regions) collectCode(code);
  }
  for (const inset of resolved.insetLayers) {
    for (const code of inset.regions) collectCode(code);
  }

  const pmtilesBasemap: PmtilesBasemapOptions | undefined =
    resolved.basemap.kind === "pmtiles"
      ? {
          url: `pmtiles://${origin}/tiles/basemap.pmtiles`,
          minZoom: resolved.basemap.pmtilesHeader?.minZoom,
          maxZoom: resolved.basemap.pmtilesHeader?.maxZoom,
        }
      : undefined;

  const initialFrame = clock.seek(0);
  const baseStyle = buildStyle({
    theme: resolved.theme,
    background: resolved.canvas.background,
    glyphs: `${origin}/assets/glyphs/{fontstack}/{range}.pbf`,
    land: `${origin}/assets/basemap/land.geojson`,
    boundaries: `${origin}/assets/basemap/boundaries.geojson`,
    labels: `${origin}/assets/basemap/labels.geojson`,
    pmtilesBasemap,
    regionLayers: resolved.regionLayers,
    traceLayers: resolved.traceLayers,
    calloutRegionCodes: resolved.calloutRegionCodes,
    calloutRegionNames: resolved.calloutRegionNames,
    geographicLayerOrder: initialFrame.geographicLayerOrder,
    regions: initialFrame.regions,
    traces: initialFrame.traces,
    geometryByCode,
  });

  const insetStyles: Record<string, StyleSpecification> = {};
  for (const insetState of initialFrame.insets) {
    insetStyles[insetState.id] = buildInsetStyle({
      theme: resolved.theme,
      background: resolved.canvas.background,
      glyphs: `${origin}/assets/glyphs/{fontstack}/{range}.pbf`,
      land: `${origin}/assets/basemap/land.geojson`,
      boundaries: `${origin}/assets/basemap/boundaries.geojson`,
      pmtilesBasemap,
      inset: insetState,
      geometryByCode,
    });
  }

  function styleForFrame(frame: FrameState): StyleSpecification {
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
      }) as StyleSpecification["layers"],
    };
  }

  const initConfig: CaptureInitConfig = {
    theme: resolved.theme,
    preset: resolved.canvas.preset,
    attributionRequired: resolved.basemap.attributionRequired,
    style: styleForFrame(initialFrame),
    insetStyles,
    initialCamera: initialFrame.camera,
    width: resolved.canvas.width,
    height: resolved.canvas.height,
    settleTimeoutMs,
  };

  return { baseStyle, insetStyles, initConfig, styleForFrame };
}

/**
 * Shared headless Chromium + MapLibre 5.24.2 capture session used by both `snapshot` and `render`.
 */
export async function createCaptureSession(
  options: CaptureSessionOptions,
): Promise<CaptureSession> {
  const { resolved, glPolicy } = options;
  const clock = createClock(resolved);
  const settleTimeoutMs = options.settleTimeoutMs ?? 30_000;
  const reuseStaticInstances = Boolean(options.reuseStaticInstances);

  const server = await startLoopbackAssetServer({
    width: resolved.canvas.width,
    height: resolved.canvas.height,
    background: resolved.canvas.background,
    pmtilesPath: resolved.basemap.kind === "pmtiles" ? resolved.basemap.resolvedPath : undefined,
    faultInjector: options.faultInjector,
  });

  const initialFrame = clock.seek(0);
  const { insetStyles, styleForFrame } = buildSceneCaptureStyles(
    resolved,
    server.origin,
    settleTimeoutMs,
  );

  let browser: Browser | null = null;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    if (browser) {
      await browser.close().catch(() => {});
      browser = null;
    }
    await server.close().catch(() => {});
  };

  async function launchConfiguredPage(effectivePolicy: GlPolicy): Promise<{
    launchedBrowser: Browser;
    page: Page;
    networkErrors: ResourceErrorRecord[];
    initRes: Awaited<ReturnType<CapturePageBridge["init"]>>;
  }> {
    const launchedBrowser = await chromium.launch({
      headless: true,
      args: getChromiumArgs(effectivePolicy),
    });
    const networkErrors: ResourceErrorRecord[] = [];
    try {
      const context = await launchedBrowser.newContext({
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
        // are non-fatal unless MapLibre emits an error or it's an external origin block.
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
      await page.waitForFunction(() =>
        Boolean((window as unknown as { __TERRASTUDIO__?: unknown }).__TERRASTUDIO__),
      );

      const initPayload = {
        theme: resolved.theme,
        preset: resolved.canvas.preset,
        attributionRequired: resolved.basemap.attributionRequired,
        style: styleForFrame(initialFrame) as unknown,
        insetStyles: insetStyles as unknown,
        initialCamera: initialFrame.camera,
        width: resolved.canvas.width,
        height: resolved.canvas.height,
        settleTimeoutMs,
        preserveInsets: false,
      };

      const initRes = await page.evaluate(
        async (cfg: typeof initPayload) => {
          const bridge = (window as unknown as { __TERRASTUDIO__: CapturePageBridge })
            .__TERRASTUDIO__;
          return bridge.init(cfg as Parameters<CapturePageBridge["init"]>[0]);
        },
        initPayload,
      );

      return { launchedBrowser, page, networkErrors, initRes };
    } catch (err) {
      await launchedBrowser.close().catch(() => {});
      throw err;
    }
  }

  try {
    let active = await launchConfiguredPage(glPolicy);
    browser = active.launchedBrowser;

    if (!active.initRes.ok) {
      throw new TerraStudioError(active.initRes.code, active.initRes.message);
    }

    // N1: If --gl auto fell back to software SwiftShader WebGL, relaunch with the exact
    // --gl swiftshader Chromium compositing arguments so identical renderEnv guarantees
    // byte-identical PNG SHA-256 across --gl auto and --gl swiftshader (while keeping
    // real hardware GPU when available per §11.1).
    let isSwiftShader = /swiftshader|llvmpipe|software/i.test(active.initRes.renderer);
    if (glPolicy === "auto" && isSwiftShader) {
      await active.launchedBrowser.close().catch(() => {});
      browser = null;
      active = await launchConfiguredPage("swiftshader");
      browser = active.launchedBrowser;
      if (!active.initRes.ok) {
        throw new TerraStudioError(active.initRes.code, active.initRes.message);
      }
      isSwiftShader = /swiftshader|llvmpipe|software/i.test(active.initRes.renderer);
    }

    const page = active.page;
    const networkErrors = active.networkErrors;
    const renderEnv: RenderEnv = {
      backend: isSwiftShader ? "swiftshader" : "gpu",
      renderer: active.initRes.renderer,
      chromiumVersion: active.launchedBrowser.version(),
      maplibreVersion: active.initRes.maplibreVersion,
    };

    if (glPolicy === "gpu" && renderEnv.backend !== "gpu") {
      throw new TerraStudioError(
        "RESOURCE_LOAD_FAILED",
        `--gl gpu was requested, but Chromium initialized software WebGL renderer "${renderEnv.renderer}".`,
        { hint: "Use --gl auto or --gl swiftshader on hosts without GPU WebGL." },
      );
    }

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

    let mainInitialized = true;
    let lastMainCamera: CameraState | null = initialFrame.camera;

    async function ensureMainInitialized(state: FrameState): Promise<void> {
      const canReuseMain =
        reuseStaticInstances &&
        mainInitialized &&
        (resolved.basemap.kind === "none" || camerasEqual(lastMainCamera, state.camera));

      if (canReuseMain) return;

      const initPayload = {
        theme: resolved.theme,
        preset: resolved.canvas.preset,
        attributionRequired: resolved.basemap.attributionRequired,
        style: styleForFrame(state) as unknown,
        insetStyles: (mainInitialized ? undefined : insetStyles) as unknown,
        initialCamera: state.camera,
        width: resolved.canvas.width,
        height: resolved.canvas.height,
        settleTimeoutMs,
        preserveInsets: reuseStaticInstances && mainInitialized,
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

      mainInitialized = true;
      lastMainCamera = state.camera;
    }

    return {
      get renderEnv(): RenderEnv {
        return renderEnv;
      },
      async captureTime(timeSeconds: number, frameIndexOverride?: number): Promise<CapturedFrameResult> {
        const state: FrameState = clock.seek(timeSeconds);
        await ensureMainInitialized(state);

        const frameRes = await page.evaluate(
          async ({ frameState, overrideCam, overrideInsetCam, forceUnsettled }) => {
            const bridge = (window as unknown as { __TERRASTUDIO__: CapturePageBridge })
              .__TERRASTUDIO__;
            return bridge.renderFrame(frameState, {
              overrideCameraAfterJump: overrideCam,
              overrideInsetCameraAfterJump: overrideInsetCam,
              forceUnsettledMapId: forceUnsettled,
            });
          },
          {
            frameState: state,
            overrideCam: options.overrideCameraAfterJump,
            overrideInsetCam: options.overrideInsetCameraAfterJump,
            forceUnsettled: options.forceUnsettledMapId,
          },
        );

        const driverErrors = await page.evaluate(() => {
          const bridge = (window as unknown as { __TERRASTUDIO__: CapturePageBridge })
            .__TERRASTUDIO__;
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

        lastMainCamera = state.camera;

        // Single capture path (§5.3 M9): straight-alpha PNG, zero extra unpremultiply
        const pngBuffer = await page.screenshot({
          type: "png",
          omitBackground: resolved.canvas.background === "transparent",
          scale: "css",
          animations: "disabled",
        });

        if (networkErrors.length > 0) {
          const first = networkErrors[0];
          throw new TerraStudioError(
            "RESOURCE_LOAD_FAILED",
            `Required resource failed (${first.kind}): ${first.message}`,
          );
        }

        const sha256 = crypto.createHash("sha256").update(pngBuffer).digest("hex");
        return {
          timeSeconds,
          frameIndex: frameIndexOverride ?? state.frameIndex,
          pngBuffer,
          sha256,
          settleMs: frameRes.settleMs,
          seekedCamera: state.camera,
          appliedCamera: frameRes.appliedCamera,
          callouts: frameRes.callouts,
          insets: frameRes.insets,
          attribution: frameRes.attribution,
        };
      },
      close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}

export async function runSnapshot(options: SnapshotRunOptions): Promise<SnapshotManifest> {
  const { resolved, timestamps, outDir } = options;
  const absOutDir = path.resolve(outDir);

  // L8: Fail fast with OUTPUT_WRITE_FAILED before launching Chromium if --out is unwritable/file
  preflightOutputDir(absOutDir);

  const session = await createCaptureSession({
    ...options,
    // Independent snapshot timestamps always use fresh MapLibre instances for order-independence
    reuseStaticInstances: false,
  });

  const capturedBuffers: Array<{
    item: ParsedTimestampItem;
    frame: CapturedFrameResult;
  }> = [];

  try {
    for (const item of timestamps) {
      const frame = await session.captureTime(item.timeSeconds);
      capturedBuffers.push({ item, frame });
    }

    const renderEnv = session.renderEnv;

    // Write PNGs and snapshot.json only after every timestamp succeeds (zero partial PNGs on error)
    const snapshotEntries: SnapshotEntry[] = [];
    try {
      fs.mkdirSync(absOutDir, { recursive: true });
      for (const { item, frame } of capturedBuffers) {
        const filePath = path.join(absOutDir, item.filename);
        fs.writeFileSync(filePath, frame.pngBuffer);
        snapshotEntries.push({
          timeSeconds: item.timeSeconds,
          filename: item.filename,
          path: filePath,
          sha256: frame.sha256,
          settleMs: frame.settleMs,
          seekedCamera: frame.seekedCamera,
          appliedCamera: frame.appliedCamera,
          callouts: frame.callouts,
          insets: frame.insets,
          attribution: frame.attribution,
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
    await session.close();
  }
}

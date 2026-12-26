import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildPmtilesV3Buffer,
  CameraKeyframe,
  CliErrorEnvelopeSchema,
  createClock,
  LngLat,
  PreviewInfoSchema,
  RenderSuccessSchema,
  SnapshotSuccessSchema,
  validateScene,
  ValidateFailureSchema,
  ValidateSuccessSchema,
} from "@terrastudio/core";
import { getBundledAssetPaths, getRegionGeometry } from "@terrastudio/data";
import { build as esbuild } from "esbuild";
import type { MultiPolygon, Polygon } from "geojson";
import { chromium } from "playwright";
import { afterEach, describe, expect, it } from "vitest";
import { parseAtTimestamps, runSnapshot } from "../src/capture.js";
import { runCli } from "../src/commands.js";
import { startPreviewServer } from "../src/preview.js";
import { getMapLibreDistDir, MIME_TYPES } from "../src/server.js";
import { encodeMvtTile } from "./mvt-helper.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const CLI_BIN = path.join(REPO_ROOT, "packages", "cli", "dist", "bin.js");
const CYPRUS_FULL_PATH = path.join(REPO_ROOT, "fixtures", "cyprus-full.scene.json");

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function sha256(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function runCliChild(
  args: string[],
  timeoutMs = 120_000,
): { exitCode: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [CLI_BIN, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { exitCode: 0, stdout, stderr: "" };
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      exitCode: e.status ?? 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
}

function rawHttpRequest(
  port: number,
  reqPath: string,
  opts?: { hostHeader?: string; method?: string },
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: reqPath,
        method: opts?.method ?? "GET",
        headers: opts?.hostHeader !== undefined ? { Host: opts.hostHeader } : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("Milestone 4 — Agent loop, N1 GL parity, standalone stub adapter & minimal preview", () => {
  it(
    "executes the complete agent-only CLI loop (validate -> snapshot --keyframes -> render) using exclusively stdout --json envelopes",
    () => {
      const tmp = makeTempDir("ts-m4-agent-");
      const scenePath = path.join(tmp, "agent-mini.scene.json");
      const qaDir = path.join(tmp, "qa");
      const mp4Out = path.join(tmp, "out.mp4");

      // Fast 0.2 s (6 frames @ 30fps) Cyprus scene exercising highlight + trace + callout + inset
      const miniScene = {
        schemaVersion: "0.1",
        id: "agent-cyprus-mini",
        canvas: { preset: "9:16", fps: 30, durationSeconds: 0.2, background: "theme" },
        theme: "editorial-dark",
        camera: {
          keyframes: [
            { t: 0, look: { center: [33.0, 34.8], zoom: 5.4 } },
            { t: 0.2, look: { fit: { regions: ["CY"], maxZoom: 8.5 } } },
          ],
        },
        layers: [
          {
            type: "regionHighlight",
            id: "hl-cy",
            regions: ["CY"],
            window: { start: 0, end: 0.2 },
            dim: { opacity: 0.55 },
            fadeIn: 0,
            fadeOut: 0,
          },
          {
            type: "trace",
            id: "tr-cy",
            window: { start: 0, end: 0.2 },
            drawDuration: 0.2,
            source: { kind: "regionBorder", region: "CY" },
          },
          {
            type: "callout",
            id: "pin-cy",
            window: { start: 0, end: 0.2 },
            anchor: { region: "CY", at: "labelPoint" },
            title: "Cyprus",
            fadeIn: 0,
            fadeOut: 0,
          },
          {
            type: "inset",
            id: "inset-cy",
            window: { start: 0, end: 0.2 },
            frame: { x: 0.08, y: 0.62, width: 0.38, height: 0.22 },
            look: { fit: { regions: ["Cyprus"], maxZoom: 8.0 } },
            regions: ["Cyprus"],
            fadeIn: 0,
            fadeOut: 0,
          },
        ],
      };
      fs.writeFileSync(scenePath, JSON.stringify(miniScene, null, 2));

      // Step 1: validate --json
      const vRes = runCliChild(["validate", scenePath, "--json"]);
      expect(vRes.exitCode).toBe(0);
      const vLines = vRes.stdout.trim().split("\n");
      expect(vLines).toHaveLength(1);
      const vEnvelope = ValidateSuccessSchema.parse(JSON.parse(vLines[0]));
      expect(vEnvelope.frameCount).toBe(6);
      expect(vEnvelope.schemaVersion).toBe("0.1");

      // Step 2: snapshot --keyframes --json
      const sRes = runCliChild([
        "snapshot",
        scenePath,
        "--keyframes",
        "--out",
        qaDir,
        "--gl",
        "swiftshader",
        "--json",
      ]);
      expect(sRes.exitCode).toBe(0);
      const sLines = sRes.stdout.trim().split("\n");
      expect(sLines).toHaveLength(1);
      const sEnvelope = SnapshotSuccessSchema.parse(JSON.parse(sLines[0]));
      expect(sEnvelope.snapshots.length).toBeGreaterThanOrEqual(3);
      for (const snap of sEnvelope.snapshots) {
        expect(fs.existsSync(snap.path)).toBe(true);
      }

      // Step 3: render --json
      const rRes = runCliChild([
        "render",
        scenePath,
        "--out",
        mp4Out,
        "--gl",
        "swiftshader",
        "--json",
      ]);
      expect(rRes.exitCode).toBe(0);
      const rLines = rRes.stdout.trim().split("\n");
      expect(rLines).toHaveLength(1);
      const rEnvelope = RenderSuccessSchema.parse(JSON.parse(rLines[0]));
      expect(rEnvelope.frameCount).toBe(6);
      expect(rEnvelope.codec).toBe("h264");
      expect(fs.existsSync(mp4Out)).toBe(true);

      // Verify encoded MP4 via ffprobe
      const probeJson = execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-count_packets",
          "-show_entries",
          "stream=nb_read_packets,width,height,color_space,color_primaries,color_transfer,color_range",
          "-of",
          "json",
          mp4Out,
        ],
        { encoding: "utf8" },
      );
      const stream = JSON.parse(probeJson).streams[0];
      expect(Number(stream.nb_read_packets)).toBe(6);
      expect(stream.color_space).toBe("bt709");
      expect(stream.color_primaries).toBe("bt709");
      expect(stream.color_transfer).toBe("bt709");
      expect(stream.color_range).toBe("tv");

      // Step 4: verify failure envelopes match frozen schemas
      const badScenePath = path.join(tmp, "bad.scene.json");
      fs.writeFileSync(badScenePath, JSON.stringify({ schemaVersion: "9.9" }));
      const badVal = runCliChild(["validate", badScenePath, "--json"]);
      expect(badVal.exitCode).toBe(1);
      const failEnv = ValidateFailureSchema.parse(JSON.parse(badVal.stdout.trim()));
      expect(failEnv.errors[0].code).toBe("SCHEMA_VERSION_UNSUPPORTED");

      const badPort = runCliChild(["preview", scenePath, "--port", "99999", "--json"]);
      expect(badPort.exitCode).toBe(2);
      const usageEnv = CliErrorEnvelopeSchema.parse(JSON.parse(badPort.stdout.trim()));
      expect(usageEnv.errors[0].code).toBe("USAGE_INVALID");
    },
    120_000,
  );

  it(
    "N1: --gl auto and --gl swiftshader produce identical PNG SHA-256 on cyprus-full@7s, transparent overlay, and PMTiles when both use SwiftShader",
    async () => {
      const tmp = makeTempDir("ts-m4-n1-");

      // 1. cyprus-full @ t=7.0 s (callout + inset @ 2/3)
      const fullVal = validateScene(JSON.parse(fs.readFileSync(CYPRUS_FULL_PATH, "utf8")), {
        scenePath: CYPRUS_FULL_PATH,
      });
      expect(fullVal.ok).toBe(true);
      if (!fullVal.ok) return;

      const autoFull = await runSnapshot({
        resolved: fullVal.resolved,
        timestamps: parseAtTimestamps("7", fullVal.resolved.canvas.durationSeconds, fullVal.resolved.id),
        outDir: path.join(tmp, "auto-full"),
        glPolicy: "auto",
      });
      const swiftFull = await runSnapshot({
        resolved: fullVal.resolved,
        timestamps: parseAtTimestamps("7", fullVal.resolved.canvas.durationSeconds, fullVal.resolved.id),
        outDir: path.join(tmp, "swift-full"),
        glPolicy: "swiftshader",
      });

      if (autoFull.renderEnv.backend === "swiftshader") {
        expect(autoFull.renderEnv).toEqual(swiftFull.renderEnv);
        expect(autoFull.snapshots[0].sha256).toBe(swiftFull.snapshots[0].sha256);
      }

      // 2. Transparent overlay scene (with callout + highlight)
      const transScene = {
        schemaVersion: "0.1",
        id: "n1-transparent",
        canvas: { preset: "9:16", fps: 30, durationSeconds: 2, background: "transparent" },
        theme: "editorial-dark",
        camera: { keyframes: [{ t: 0, look: { fit: { regions: ["CY"], maxZoom: 8.5 } } }] },
        layers: [
          {
            type: "regionHighlight",
            id: "hl",
            regions: ["CY"],
            window: { start: 0, end: 2 },
            fadeIn: 0,
            fadeOut: 0,
          },
          {
            type: "callout",
            id: "pin",
            window: { start: 0, end: 2 },
            anchor: { region: "CY", at: "labelPoint" },
            title: "Cyprus",
            subtitle: "Overlay",
            fadeIn: 0,
            fadeOut: 0,
          },
        ],
      };
      const transVal = validateScene(transScene);
      expect(transVal.ok).toBe(true);
      if (!transVal.ok) return;

      const autoTrans = await runSnapshot({
        resolved: transVal.resolved,
        timestamps: parseAtTimestamps("1", 2, "n1-transparent"),
        outDir: path.join(tmp, "auto-trans"),
        glPolicy: "auto",
      });
      const swiftTrans = await runSnapshot({
        resolved: transVal.resolved,
        timestamps: parseAtTimestamps("1", 2, "n1-transparent"),
        outDir: path.join(tmp, "swift-trans"),
        glPolicy: "swiftshader",
      });

      if (autoTrans.renderEnv.backend === "swiftshader") {
        expect(autoTrans.snapshots[0].sha256).toBe(swiftTrans.snapshots[0].sha256);
      }

      // 3. PMTiles scene with © OpenStreetMap badge
      const tileData = encodeMvtTile([
        {
          name: "earth",
          features: [
            {
              type: "Polygon",
              properties: {},
              coords: [
                [0, 0],
                [4096, 0],
                [4096, 4096],
                [0, 4096],
              ],
            },
          ],
        },
      ]);
      const pmtilesPath = path.join(tmp, "n1-world.pmtiles");
      fs.writeFileSync(
        pmtilesPath,
        buildPmtilesV3Buffer({
          tiles: [{ z: 0, x: 0, y: 0, data: tileData }],
          minZoom: 0,
          maxZoom: 6,
          minLon: -180,
          minLat: -85,
          maxLon: 180,
          maxLat: 85,
        }),
      );
      const pmVal = validateScene(
        {
          schemaVersion: "0.1",
          id: "n1-pmtiles",
          canvas: { preset: "9:16", fps: 30, durationSeconds: 1, background: "theme" },
          theme: "editorial-dark",
          tiles: { basemap: pmtilesPath },
          camera: { keyframes: [{ t: 0, look: { center: [33.2, 35.0], zoom: 5.5 } }] },
          layers: [],
        },
        { scenePath: path.join(tmp, "scene.json") },
      );
      expect(pmVal.ok).toBe(true);
      if (!pmVal.ok) return;

      const autoPm = await runSnapshot({
        resolved: pmVal.resolved,
        timestamps: parseAtTimestamps("0", 1, "n1-pmtiles"),
        outDir: path.join(tmp, "auto-pm"),
        glPolicy: "auto",
      });
      const swiftPm = await runSnapshot({
        resolved: pmVal.resolved,
        timestamps: parseAtTimestamps("0", 1, "n1-pmtiles"),
        outDir: path.join(tmp, "swift-pm"),
        glPolicy: "swiftshader",
      });

      if (autoPm.renderEnv.backend === "swiftshader") {
        expect(autoPm.snapshots[0].sha256).toBe(swiftPm.snapshots[0].sha256);
      }
    },
    120_000,
  );

  it(
    "verified standalone Remotion/HyperFrames stub adapter matches CLI FrameState (deepStrictEqual) AND byte-identical PNG SHA-256 across out-of-order frames with callout and inset",
    async () => {
      const tmp = makeTempDir("ts-m4-adapter-");
      const validated = validateScene(JSON.parse(fs.readFileSync(CYPRUS_FULL_PATH, "utf8")), {
        scenePath: CYPRUS_FULL_PATH,
      });
      expect(validated.ok).toBe(true);
      if (!validated.ok) return;

      const resolved = validated.resolved;
      const cliClock = createClock(resolved);

      // 1. Collect CLI snapshot reference hashes on swiftshader at all 7 requested frames
      //    (0, 75, 165, 210, 285, 299, 300) plus 85 & 95 for C1 same-camera overlap parity
      const refFrames = [0, 75, 85, 95, 165, 210, 285, 299, 300];
      const refTimes = refFrames.map((f) => f / resolved.canvas.fps);
      const cliSnap = await runSnapshot({
        resolved,
        timestamps: parseAtTimestamps(
          refTimes.join(","),
          resolved.canvas.durationSeconds,
          resolved.id,
        ),
        outDir: path.join(tmp, "cli-ref"),
        glPolicy: "swiftshader",
      });
      const cliHashByFrame = new Map<number, string>();
      refFrames.forEach((f, idx) => cliHashByFrame.set(f, cliSnap.snapshots[idx].sha256));
      // C1: Confirm same-camera frames 85 and 95 are visibly distinct images (active highlight/trace motion)
      expect(cliHashByFrame.get(85)).not.toBe(cliHashByFrame.get(95));
      // 4b: Confirm last encoded frame 299 (299/30, inset @ 1/9) and end pose 300 (10 s, inset @ 0) differ visually
      expect(cliHashByFrame.get(299)).not.toBe(cliHashByFrame.get(300));

      // Also build a transparent scene with camera motion for A1 overlapping-seek verification (frames 6 then 25)
      const transSceneRaw = {
        schemaVersion: "0.1",
        id: "adapter-transparent-overlap",
        canvas: { preset: "9:16", fps: 30, durationSeconds: 2, background: "transparent" },
        theme: "editorial-dark",
        camera: {
          keyframes: [
            { t: 0, look: { center: [33.0, 34.8], zoom: 5.4 } },
            { t: 1.5, look: { fit: { regions: ["CY"], maxZoom: 8.5 } } },
          ],
        },
        layers: [
          {
            type: "regionHighlight",
            id: "hl",
            regions: ["CY"],
            window: { start: 0, end: 2 },
            fadeIn: 0,
            fadeOut: 0,
          },
          {
            type: "callout",
            id: "pin",
            window: { start: 0, end: 2 },
            anchor: { region: "CY", at: "labelPoint" },
            title: "Cyprus",
            subtitle: "Transparent",
            fadeIn: 0,
            fadeOut: 0,
          },
        ],
      };
      const transVal = validateScene(transSceneRaw);
      expect(transVal.ok).toBe(true);
      if (!transVal.ok) return;
      const cliTrans25 = await runSnapshot({
        resolved: transVal.resolved,
        timestamps: parseAtTimestamps(String(25 / 30), 2, "adapter-transparent-overlap"),
        outDir: path.join(tmp, "cli-trans-ref"),
        glPolicy: "swiftshader",
      });
      const cliTrans25Hash = cliTrans25.snapshots[0].sha256;

      // 2. Bundle ONLY the exported @terrastudio/driver adapter (NOT CLI capture-page.js or createCaptureSession!)
      const adapterEntry = path.join(REPO_ROOT, "packages", "driver", "dist", "adapter.js");
      const bundled = await esbuild({
        stdin: {
          contents: `
            import { createSeekableAdapter } from ${JSON.stringify(adapterEntry)};
            window.__STUB_MOUNT__ = (opts) => createSeekableAdapter(opts);
          `,
          resolveDir: REPO_ROOT,
          loader: "ts",
        },
        bundle: true,
        write: false,
        format: "iife",
        platform: "browser",
        target: "es2022",
        external: ["maplibre-gl"],
      });
      const stubBundleJs = bundled.outputFiles[0].text;

      // Collect region geometries exactly as an external adapter build step would from @terrastudio/data
      const regionGeometries: Record<string, Polygon | MultiPolygon> = {};
      for (const l of resolved.regionLayers) {
        for (const c of l.regions) {
          const g = getRegionGeometry(c);
          if (g) regionGeometries[c] = g;
        }
      }
      for (const ins of resolved.insetLayers) {
        for (const c of ins.regions) {
          const g = getRegionGeometry(c);
          if (g) regionGeometries[c] = g;
        }
      }

      // Minimal standalone static asset server (independent of CLI server.ts)
      const assetsDir = path.resolve(getBundledAssetPaths().assetsDir);
      const maplibreDir = getMapLibreDistDir();
      const stubHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <link rel="stylesheet" href="/assets/fonts/fonts.css" />
  <link rel="stylesheet" href="/vendor/maplibre-gl.css" />
  <style>
    html, body { margin: 0; padding: 0; width: ${resolved.canvas.width}px; height: ${resolved.canvas.height}px; overflow: hidden; background: #000; }
    #host { width: ${resolved.canvas.width}px; height: ${resolved.canvas.height}px; }
  </style>
</head>
<body>
  <div id="host"></div>
  <script src="/vendor/maplibre-gl.js"></script>
  <script src="/stub-adapter.js"></script>
</body>
</html>`;

      const stubServer = http.createServer((req, res) => {
        const pathname = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
        if (pathname === "/") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(stubHtml);
          return;
        }
        if (pathname === "/stub-adapter.js") {
          res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
          res.end(stubBundleJs);
          return;
        }
        if (pathname === "/vendor/maplibre-gl.js" || pathname === "/vendor/maplibre-gl.css") {
          const p = path.join(maplibreDir, path.basename(pathname));
          res.writeHead(200, { "Content-Type": MIME_TYPES[path.extname(p)] ?? "application/octet-stream" });
          res.end(fs.readFileSync(p));
          return;
        }
        if (pathname.startsWith("/assets/")) {
          const p = path.resolve(assetsDir, pathname.slice("/assets/".length));
          if (!p.startsWith(assetsDir + path.sep) || !fs.existsSync(p)) {
            res.writeHead(404);
            res.end("Not found");
            return;
          }
          res.writeHead(200, { "Content-Type": MIME_TYPES[path.extname(p)] ?? "application/octet-stream" });
          res.end(fs.readFileSync(p));
          return;
        }
        res.writeHead(404);
        res.end("Not found");
      });

      await new Promise<void>((r) => stubServer.listen(0, "127.0.0.1", r));
      const port = (stubServer.address() as net.AddressInfo).port;
      const origin = `http://127.0.0.1:${port}`;

      const browser = await chromium.launch({
        headless: true,
        args: [
          "--disable-gpu-vsync",
          "--hide-scrollbars",
          "--mute-audio",
          "--no-first-run",
          "--disable-background-timer-throttling",
          "--disable-renderer-backgrounding",
          "--use-gl=angle",
          "--use-angle=swiftshader",
          "--enable-unsafe-swiftshader",
          "--ignore-gpu-blocklist",
        ],
      });

      try {
        const context = await browser.newContext({
          viewport: { width: resolved.canvas.width, height: resolved.canvas.height },
          deviceScaleFactor: 1,
        });
        const page = await context.newPage();
        await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });

        // Mount exported createSeekableAdapter inside #host
        await page.evaluate(
          ({ scene, geoms, base }) => {
            const mount = (window as unknown as { __STUB_MOUNT__: (o: unknown) => unknown }).__STUB_MOUNT__;
            (window as unknown as { __HOST__: unknown }).__HOST__ = mount({
              container: document.getElementById("host")!,
              scene,
              regionGeometries: geoms,
              assetBaseUrl: base,
            });
          },
          { scene: resolved, geoms: regionGeometries, base: origin },
        );

        // Verify FrameState parity across all 7 requested out-of-order frames including 300 (end pose via seekFrame(300))
        const seekFrames = [210, 0, 285, 75, 165, 299, 300];
        for (const f of seekFrames) {
          const adapterState = await page.evaluate((idx: number) => {
            const h = (window as unknown as { __HOST__: { seekFrame: (i: number) => { state: unknown } } }).__HOST__;
            return h.seekFrame(idx).state;
          }, f);
          const expected = cliClock.seek(f / resolved.canvas.fps);
          // Compare everything except 1-ULP Math.sinh/atan cross-V8 rounding (<= 1e-12 deg),
          // and assert exact 0-ULP equality on all non-center fields
          const actual = adapterState as typeof expected;
          expect(actual.camera.center[0]).toBeCloseTo(expected.camera.center[0], 11);
          expect(actual.camera.center[1]).toBeCloseTo(expected.camera.center[1], 11);
          expect({ ...actual, camera: { ...actual.camera, center: expected.camera.center } }).toEqual(
            expected,
          );
        }
        const endState = await page.evaluate(() => {
          const h = (window as unknown as { __HOST__: { seek: (t: number) => { state: unknown } } }).__HOST__;
          return h.seek(10).state;
        });
        expect(endState).toEqual(cliClock.seek(10));

        // Verify byte-identical PNG SHA-256 across ALL 7 requested out-of-order frames (0, 75, 165, 210, 285, 299, 300)
        for (const f of [210, 0, 285, 75, 165, 299, 300]) {
          await page.evaluate(async (idx: number) => {
            const h = (
              window as unknown as {
                __HOST__: { applyFrameAndSettle: (i: number) => Promise<unknown> };
              }
            ).__HOST__;
            await h.applyFrameAndSettle(idx);
          }, f);
          const png = await page.screenshot({
            type: "png",
            omitBackground: false,
            scale: "css",
            animations: "disabled",
          });
          expect(sha256(png)).toBe(cliHashByFrame.get(f));
        }

        // A1.1 / C1: Overlapping same-camera seeks with visibly distinct frames (await 78, then fire 85 & 95 without awaiting)
        // Stage MUST deterministically display frame 95 (distinct hash from 85) once both resolve!
        await page.evaluate(async () => {
          const h = (
            window as unknown as {
              __HOST__: { applyFrameAndSettle: (i: number) => Promise<{ payload: { frameIndex: number } }> };
            }
          ).__HOST__;
          await h.applyFrameAndSettle(78);
          const p85 = h.applyFrameAndSettle(85);
          const p95 = h.applyFrameAndSettle(95);
          const [r85, r95] = await Promise.all([p85, p95]);
          if (r85.payload.frameIndex !== 85 || r95.payload.frameIndex !== 95) {
            throw new Error("Unexpected frameIndex resolution order");
          }
        });
        const pngOverlap95 = await page.screenshot({
          type: "png",
          omitBackground: false,
          scale: "css",
          animations: "disabled",
        });
        expect(sha256(pngOverlap95)).toBe(cliHashByFrame.get(95));
        expect(sha256(pngOverlap95)).not.toBe(cliHashByFrame.get(85));

        // C2: Invalid frame indices (-1, 1.5, 301, NaN) reject their Promise asynchronously (never throw synchronously)
        const invalidRejections = await page.evaluate(async () => {
          const h = (
            window as unknown as {
              __HOST__: { applyFrameAndSettle: (i: number) => Promise<unknown> };
            }
          ).__HOST__;
          const results: Array<{ input: string; threwSync: boolean; rejectedCode?: string }> = [];
          for (const bad of [-1, 1.5, 301, Number.NaN]) {
            let threwSync = false;
            let p: Promise<unknown> | null = null;
            try {
              p = h.applyFrameAndSettle(bad);
            } catch {
              threwSync = true;
            }
            if (p) {
              const code = await p.then(
                () => "RESOLVED_UNEXPECTEDLY",
                (err: { code?: string }) => err?.code ?? "NO_CODE",
              );
              results.push({ input: String(bad), threwSync, rejectedCode: code });
            } else {
              results.push({ input: String(bad), threwSync });
            }
          }
          return results;
        });
        for (const r of invalidRejections) {
          expect(r.threwSync).toBe(false);
          expect(r.rejectedCode).toBe("TIME_OUT_OF_RANGE");
        }

        // A1.2: Overlapping camera-changing seeks (0 then 285 without awaiting in between) -> stage equals frame 285
        await page.evaluate(async () => {
          const h = (
            window as unknown as {
              __HOST__: { applyFrameAndSettle: (i: number) => Promise<unknown> };
            }
          ).__HOST__;
          const p0 = h.applyFrameAndSettle(0);
          const p285 = h.applyFrameAndSettle(285);
          await Promise.all([p0, p285]);
        });
        const pngOverlap285 = await page.screenshot({
          type: "png",
          omitBackground: false,
          scale: "css",
          animations: "disabled",
        });
        expect(sha256(pngOverlap285)).toBe(cliHashByFrame.get(285));

        // A1.3: destroy() during pending seeks rejects deterministically with RESOURCE_LOAD_FAILED
        const destroyOutcome = await page.evaluate(async () => {
          const h = (
            window as unknown as {
              __HOST__: {
                applyFrameAndSettle: (i: number) => Promise<unknown>;
                destroy: () => void;
              };
            }
          ).__HOST__;
          const p1 = h.applyFrameAndSettle(0).then(
            () => ({ ok: true as const }),
            (err: { code?: string; message?: string }) => ({
              ok: false as const,
              code: err?.code,
              message: err?.message,
            }),
          );
          const p2 = h.applyFrameAndSettle(210).then(
            () => ({ ok: true as const }),
            (err: { code?: string; message?: string }) => ({
              ok: false as const,
              code: err?.code,
              message: err?.message,
            }),
          );
          h.destroy();
          return Promise.all([p1, p2]);
        });
        expect(destroyOutcome[0].ok).toBe(false);
        expect(destroyOutcome[1].ok).toBe(false);
        expect((destroyOutcome[0] as { code?: string }).code).toBe("RESOURCE_LOAD_FAILED");
        expect((destroyOutcome[1] as { code?: string }).code).toBe("RESOURCE_LOAD_FAILED");

        // A1.4: Overlapping seeks on a transparent scene (frames 6 then 25 without awaiting) -> stage equals CLI frame 25
        await page.evaluate(
          async ({ scene, geoms, base }) => {
            document.documentElement.style.background = "transparent";
            document.body.style.background = "transparent";
            const mount = (window as unknown as { __STUB_MOUNT__: (o: unknown) => unknown }).__STUB_MOUNT__;
            const host = mount({
              container: document.getElementById("host")!,
              scene,
              regionGeometries: geoms,
              assetBaseUrl: base,
            }) as {
              applyFrameAndSettle: (i: number) => Promise<unknown>;
              destroy: () => void;
            };
            (window as unknown as { __TRANS_HOST__: unknown }).__TRANS_HOST__ = host;
            const p6 = host.applyFrameAndSettle(6);
            const p25 = host.applyFrameAndSettle(25);
            await Promise.all([p6, p25]);
          },
          { scene: transVal.resolved, geoms: regionGeometries, base: origin },
        );
        const pngTrans25 = await page.screenshot({
          type: "png",
          omitBackground: true,
          scale: "css",
          animations: "disabled",
        });
        expect(sha256(pngTrans25)).toBe(cliTrans25Hash);
        await page.evaluate(() => {
          (window as unknown as { __TRANS_HOST__: { destroy: () => void } }).__TRANS_HOST__.destroy();
        });
      } finally {
        await browser.close().catch(() => {});
        await new Promise<void>((r) => stubServer.close(() => r()));
      }
    },
    120_000,
  );

  it(
    "terrastudio preview enforces CLI flags, loopback security (Host check, zero CORS, XSS safety, port-in-use), and clean SIGINT exit",
    async () => {
      const tmp = makeTempDir("ts-m4-prev-sec-");

      // 1. Disallowed flags on preview & --port on non-preview commands -> USAGE_INVALID exit 2
      const captureIo = () => {
        const stdout: string[] = [];
        const stderr: string[] = [];
        return { stdout, stderr, io: { stdout: (l: string) => stdout.push(l), stderr: (l: string) => stderr.push(l) } };
      };

      for (const badArgs of [
        ["preview", CYPRUS_FULL_PATH, "--port", "-1", "--json"],
        ["preview", CYPRUS_FULL_PATH, "--port", "70000", "--json"],
        ["preview", CYPRUS_FULL_PATH, "--port", "abc", "--json"],
        ["preview", CYPRUS_FULL_PATH, "--gl", "swiftshader", "--json"],
        ["preview", CYPRUS_FULL_PATH, "--at", "0", "--json"],
        ["preview", CYPRUS_FULL_PATH, "--out", "/tmp/x.mp4", "--json"],
        ["validate", CYPRUS_FULL_PATH, "--port", "4173", "--json"],
        ["snapshot", CYPRUS_FULL_PATH, "--at", "0", "--port", "4173", "--json"],
      ]) {
        const cap = captureIo();
        const code = await runCli(badArgs, cap.io);
        expect(code).toBe(2);
        const env = CliErrorEnvelopeSchema.parse(JSON.parse(cap.stdout.join("\n")));
        expect(env.errors[0].code).toBe("USAGE_INVALID");
      }

      // 2. Port-in-use -> OUTPUT_WRITE_FAILED exit 1
      const blocker = net.createServer();
      await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", r));
      const busyPort = (blocker.address() as net.AddressInfo).port;
      try {
        const cap = captureIo();
        const code = await runCli(["preview", CYPRUS_FULL_PATH, "--port", String(busyPort), "--json"], cap.io);
        expect(code).toBe(1);
        const env = CliErrorEnvelopeSchema.parse(JSON.parse(cap.stdout.join("\n")));
        expect(env.errors[0].code).toBe("OUTPUT_WRITE_FAILED");
      } finally {
        await new Promise<void>((r) => blocker.close(() => r()));
      }

      // 3. XSS scene + real child process `terrastudio preview --port 0 --json` + SIGINT clean exit
      const xssTitle = '</script><img src=x onerror="window.__XSS=1">';
      const xssScene = JSON.parse(fs.readFileSync(CYPRUS_FULL_PATH, "utf8"));
      xssScene.title = xssTitle;
      const xssScenePath = path.join(tmp, "xss.scene.json");
      fs.writeFileSync(xssScenePath, JSON.stringify(xssScene, null, 2));

      const child = spawn(process.execPath, [CLI_BIN, "preview", xssScenePath, "--port", "0", "--json"], {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const stdoutLines: string[] = [];
      const firstLinePromise = new Promise<string>((resolve, reject) => {
        let buf = "";
        child.stdout.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          const parts = buf.split("\n");
          buf = parts.pop() ?? "";
          for (const line of parts) {
            if (line.trim().length > 0) {
              stdoutLines.push(line);
              if (stdoutLines.length === 1) resolve(line);
            }
          }
        });
        child.once("error", reject);
        child.once("exit", (code) => {
          if (stdoutLines.length === 0) reject(new Error(`preview exited early with code ${code}`));
        });
      });

      try {
        const firstLine = await firstLinePromise;
        const info = PreviewInfoSchema.parse(JSON.parse(firstLine));
        expect(info.host).toBe("127.0.0.1");
        expect(info.port).toBeGreaterThan(0);
        expect(info.keyframes).toHaveLength(11);

        // Verify stdout PreviewInfo.keyframes equals GET /preview.json keyframes identically
        const previewJsonRes = await rawHttpRequest(info.port, "/preview.json");
        expect(previewJsonRes.status).toBe(200);
        const previewJsonBody = JSON.parse(previewJsonRes.body) as { keyframes: number[] };
        expect(info.keyframes).toEqual(previewJsonBody.keyframes);

        // DNS rebinding Host rejection -> 403
        const badHost = await rawHttpRequest(info.port, "/", { hostHeader: `evil.example:${info.port}` });
        expect(badHost.status).toBe(403);

        // Valid GET / -> 200, zero CORS headers, zero inline scene strings
        const okRoot = await rawHttpRequest(info.port, "/");
        expect(okRoot.status).toBe(200);
        expect(okRoot.headers["access-control-allow-origin"]).toBeUndefined();
        expect(okRoot.body).not.toContain("onerror=");
        expect(okRoot.body).not.toContain(xssTitle);

        // Unknown route -> 404; bad method -> 405; out-of-range /frame -> 400
        expect((await rawHttpRequest(info.port, "/secret-file")).status).toBe(404);
        expect((await rawHttpRequest(info.port, "/", { method: "POST" })).status).toBe(405);
        expect((await rawHttpRequest(info.port, "/frame?t=999")).status).toBe(400);
        expect((await rawHttpRequest(info.port, "/frame?t=notanumber")).status).toBe(400);

        // Verify in real Chromium that malicious title causes zero XSS execution
        const browser = await chromium.launch({
          headless: true,
          args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
        });
        try {
          const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
          await page.goto(info.url, { waitUntil: "domcontentloaded" });
          await page.waitForSelector('#preview-root[data-status="ready"][data-time="0"]', { timeout: 30_000 });
          const xssFlag = await page.evaluate(() => (window as unknown as { __XSS?: unknown }).__XSS);
          expect(xssFlag).toBeUndefined();
        } finally {
          await browser.close().catch(() => {});
        }

        // SIGINT -> clean exit 0 and ZERO additional stdout lines after PreviewInfo
        const exitPromise = new Promise<number | null>((resolve) => child.once("exit", resolve));
        child.kill("SIGINT");
        const exitCode = await exitPromise;
        expect(exitCode).toBe(0);
        expect(stdoutLines).toHaveLength(1);
      } finally {
        if (child.exitCode === null) child.kill("SIGKILL");
      }
    },
    60_000,
  );

  it(
    "terrastudio preview Playwright E2E: settles at t=0, scrubs to t=5.5 & t=9.5, steps ±1f, picks [lng, lat], copies valid JSON snippets with zero console/page/external errors",
    async () => {
      const validated = validateScene(JSON.parse(fs.readFileSync(CYPRUS_FULL_PATH, "utf8")), {
        scenePath: CYPRUS_FULL_PATH,
      });
      expect(validated.ok).toBe(true);
      if (!validated.ok) return;

      const handle = await startPreviewServer({ resolved: validated.resolved, port: 0 });
      const browser = await chromium.launch({
        headless: true,
        args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
      });

      try {
        const context = await browser.newContext({
          viewport: { width: 1440, height: 900 },
          permissions: ["clipboard-read", "clipboard-write"],
        });
        const page = await context.newPage();

        const consoleErrors: string[] = [];
        const pageErrors: string[] = [];
        const externalUrls: string[] = [];
        page.on("console", (msg) => {
          if (msg.type() === "error") consoleErrors.push(msg.text());
        });
        page.on("pageerror", (err) => pageErrors.push(err.message));

        await page.route("**/*", async (route) => {
          const url = route.request().url();
          const parsed = new URL(url);
          if (
            parsed.origin !== `http://127.0.0.1:${handle.port}` &&
            parsed.protocol !== "blob:" &&
            parsed.protocol !== "data:"
          ) {
            externalUrls.push(url);
            await route.abort("blockedbyclient");
            return;
          }
          await route.continue();
        });

        // Initial t=0 settle
        await page.goto(handle.url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector('#preview-root[data-status="ready"][data-time="0"]', { timeout: 30_000 });
        expect(await page.textContent("#time")).toBe("0.000");
        expect(await page.textContent("#frame-index")).toBe("0");

        // Jump via keyframe chip to t=5.5
        await page.click('[data-time-seconds="5.5"]');
        await page.waitForSelector('#preview-root[data-status="ready"][data-time="5.5"]', { timeout: 30_000 });
        expect(await page.textContent("#time")).toBe("5.500");
        expect(await page.textContent("#frame-index")).toBe("165");

        // Scrub via #scrubber to t=9.5
        await page.locator("#scrubber").evaluate((el: HTMLInputElement) => {
          el.value = "9.5";
          el.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await page.waitForSelector('#preview-root[data-status="ready"][data-time="9.5"]', { timeout: 30_000 });
        expect(await page.textContent("#time")).toBe("9.500");
        expect(await page.textContent("#frame-index")).toBe("285");

        // Step +1f (frame 286) and -1f (frame 285)
        await page.click("#step-forward");
        await page.waitForFunction(
          () =>
            document.getElementById("preview-root")?.dataset.status === "ready" &&
            document.getElementById("frame-index")?.textContent === "286",
          { timeout: 30_000 },
        );
        await page.click("#step-back");
        await page.waitForSelector('#preview-root[data-status="ready"][data-time="9.5"]', { timeout: 30_000 });
        expect(await page.textContent("#frame-index")).toBe("285");

        // Hover & click center of #stage to pick [lng, lat]
        const box = await page.locator("#stage").boundingBox();
        expect(box).not.toBeNull();
        const cx = box!.x + box!.width / 2;
        const cy = box!.y + box!.height / 2;
        await page.mouse.move(cx, cy);
        const hoveredText = (await page.textContent("#hovered"))?.trim() ?? "";
        expect(hoveredText).toMatch(/^\[-?\d+\.\d+, -?\d+\.\d+\]$/);

        await page.mouse.click(cx, cy);
        const pickedText = (await page.textContent("#picked"))?.trim() ?? "";
        expect(pickedText).toMatch(/^\[-?\d+\.\d+, -?\d+\.\d+\]$/);

        // Copy camera keyframe snippet and validate against CameraKeyframe Zod schema
        await page.click("#copy-camera");
        const camClip = await page.evaluate(() => navigator.clipboard.readText());
        const camParsed = CameraKeyframe.parse(JSON.parse(camClip));
        expect(camParsed.t).toBe(9.5);
        expect("center" in camParsed.look).toBe(true);

        // Copy callout anchor snippet and validate against LngLat Zod schema
        await page.click("#copy-anchor");
        const anchorClip = await page.evaluate(() => navigator.clipboard.readText());
        const anchorObj = JSON.parse(anchorClip) as { lngLat: unknown };
        const lngLat = LngLat.parse(anchorObj.lngLat);
        // Center of cyprus-full at t=9.5 is near Eastern Mediterranean (~[33.4, 34.9])
        expect(lngLat[0]).toBeGreaterThan(28);
        expect(lngLat[0]).toBeLessThan(39);
        expect(lngLat[1]).toBeGreaterThan(28);
        expect(lngLat[1]).toBeLessThan(41);

        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
        expect(externalUrls).toEqual([]);
      } finally {
        await browser.close().catch(() => {});
        await handle.close().catch(() => {});
      }
    },
    120_000,
  );
});

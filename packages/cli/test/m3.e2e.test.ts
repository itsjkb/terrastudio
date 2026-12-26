import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildPmtilesV3Buffer,
  openLocalPmtiles,
  TerraStudioError,
  validateScene,
} from "@terrastudio/core";
import { Compression, TileType } from "pmtiles";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseAtTimestamps,
  runCli,
  runRender,
  runSnapshot,
  startLoopbackAssetServer,
} from "../src/index.js";
import { countMatchingPixels, decodePngFile, getPixelRgba } from "./png-helper.js";
import { encodeMvtTile } from "./mvt-helper.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const CYPRUS_FULL_PATH = path.join(REPO_ROOT, "fixtures/cyprus-full.scene.json");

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

function captureIo() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (line: string) => out.push(line),
      stderr: (line: string) => err.push(line),
    },
    out,
    err,
  };
}

function ffprobeStream(mediaPath: string): Record<string, unknown> {
  const res = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-count_frames",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height,nb_read_frames,color_space,color_primaries,color_transfer,color_range,codec_name,pix_fmt",
      "-of",
      "json",
      mediaPath,
    ],
    { encoding: "utf8" },
  );
  if (res.status !== 0) {
    throw new Error(`ffprobe failed on ${mediaPath}: ${res.stderr}`);
  }
  const parsed = JSON.parse(res.stdout) as { streams: Record<string, unknown>[] };
  return parsed.streams[0];
}

/**
 * Create a tiny valid empty MVT protobuf payload (0 bytes is a valid empty Mapbox Vector Tile).
 */
function makeSyntheticWorldPmtiles(outPath: string, maxZoom = 15): void {
  const emptyMvt = new Uint8Array(0);
  const buf = buildPmtilesV3Buffer({
    minZoom: 0,
    maxZoom,
    minLon: -180,
    minLat: -85,
    maxLon: 180,
    maxLat: 85,
    tileType: TileType.Mvt,
    tileCompression: Compression.None,
    metadata: {
      name: "synthetic-osm-world",
      vector_layers: [
        { id: "earth", fields: {} },
        { id: "water", fields: {} },
        { id: "boundaries", fields: {} },
        { id: "places", fields: { kind: "String", name: "String" } },
      ],
    },
    tiles: [
      { z: 0, x: 0, y: 0, data: emptyMvt },
      { z: 5, x: 18, y: 12, data: emptyMvt },
      { z: 5, x: 19, y: 12, data: emptyMvt },
      { z: 6, x: 37, y: 25, data: emptyMvt },
      { z: 7, x: 75, y: 50, data: emptyMvt },
      { z: 8, x: 151, y: 101, data: emptyMvt },
      { z: 15, x: 19388, y: 12961, data: emptyMvt },
    ],
  });
  fs.writeFileSync(outPath, buf);
}

describe("@terrastudio/cli Milestone 3 — Render, Overlay, Insets, PMTiles & Cache", () => {
  it("enforces CLI usage & FFmpeg contracts (USAGE_INVALID, FFMPEG_MISSING, SETTLE_TIMEOUT atomic preservation)", async () => {
    const dir = makeTempDir("ts-m3-cli-");

    // 1. h264 on transparent canvas -> USAGE_INVALID exit 2
    const transScene = JSON.parse(fs.readFileSync(CYPRUS_FULL_PATH, "utf8"));
    transScene.canvas.background = "transparent";
    const transPath = path.join(dir, "trans.scene.json");
    fs.writeFileSync(transPath, JSON.stringify(transScene));

    {
      const { io, out } = captureIo();
      const code = await runCli(
        ["render", transPath, "--codec", "h264", "--out", path.join(dir, "bad.mp4"), "--json"],
        io,
      );
      expect(code).toBe(2);
      expect(JSON.parse(out[0]).errors[0].code).toBe("USAGE_INVALID");
    }

    // 2. Mismatched extension (.mov with h264, .mp4 with prores4444) -> USAGE_INVALID exit 2
    {
      const { io, out } = captureIo();
      const code = await runCli(
        ["render", CYPRUS_FULL_PATH, "--codec", "h264", "--out", path.join(dir, "bad.mov"), "--json"],
        io,
      );
      expect(code).toBe(2);
      expect(JSON.parse(out[0]).errors[0].code).toBe("USAGE_INVALID");
    }
    {
      const { io, out } = captureIo();
      const code = await runCli(
        ["render", transPath, "--codec", "prores4444", "--out", path.join(dir, "bad.mp4"), "--json"],
        io,
      );
      expect(code).toBe(2);
      expect(JSON.parse(out[0]).errors[0].code).toBe("USAGE_INVALID");
    }

    // 3. Invalid --settle-timeout (0 or > 2147483647 per L2) -> USAGE_INVALID exit 2
    for (const badTimeout of ["0", "3000000000"]) {
      const { io, out } = captureIo();
      const code = await runCli(
        ["snapshot", CYPRUS_FULL_PATH, "--at", "0", "--settle-timeout", badTimeout, "--json"],
        io,
      );
      expect(code).toBe(2);
      expect(JSON.parse(out[0]).errors[0].code).toBe("USAGE_INVALID");
    }

    // 3b. L3: Render-only flags rejected on snapshot with USAGE_INVALID exit 2
    for (const extra of [
      ["--codec", "h264"],
      ["--frames-dir", path.join(dir, "f")],
      ["--ffmpeg", "ffmpeg"],
    ]) {
      const { io, out } = captureIo();
      const code = await runCli(
        ["snapshot", CYPRUS_FULL_PATH, "--at", "0", ...extra, "--json"],
        io,
      );
      expect(code).toBe(2);
      expect(JSON.parse(out[0]).errors[0].code).toBe("USAGE_INVALID");
    }

    // 4. Missing ffmpeg -> FFMPEG_MISSING exit 1 (before launching Chromium)
    {
      const { io, out } = captureIo();
      const code = await runCli(
        [
          "render",
          CYPRUS_FULL_PATH,
          "--ffmpeg",
          "/nonexistent/terrastudio-ffmpeg-missing",
          "--out",
          path.join(dir, "out.mp4"),
          "--json",
        ],
        io,
      );
      expect(code).toBe(1);
      expect(JSON.parse(out[0]).errors[0].code).toBe("FFMPEG_MISSING");
    }
  });

  it("serves local PMTiles over loopback with RFC 7233 HTTP Range (206 Partial Content)", async () => {
    const dir = makeTempDir("ts-m3-range-");
    const pmPath = path.join(dir, "test.pmtiles");
    makeSyntheticWorldPmtiles(pmPath, 15);
    const fullBytes = fs.readFileSync(pmPath);

    const server = await startLoopbackAssetServer({
      width: 1080,
      height: 1920,
      background: "theme",
      pmtilesPath: pmPath,
    });
    try {
      const r206 = await fetch(`${server.origin}/tiles/basemap.pmtiles`, {
        headers: { Range: "bytes=0-126" },
      });
      expect(r206.status).toBe(206);
      expect(r206.headers.get("accept-ranges")).toBe("bytes");
      expect(r206.headers.get("content-range")).toBe(`bytes 0-126/${fullBytes.length}`);
      const slice = Buffer.from(await r206.arrayBuffer());
      expect(slice.length).toBe(127);
      expect(slice.equals(fullBytes.subarray(0, 127))).toBe(true);

      const r416 = await fetch(`${server.origin}/tiles/basemap.pmtiles`, {
        headers: { Range: `bytes=${fullBytes.length + 10}-${fullBytes.length + 20}` },
      });
      expect(r416.status).toBe(416);
    } finally {
      await server.close();
    }
  });

  it(
    "enforces SETTLE_TIMEOUT and CAMERA_POSE_MISMATCH on visible insets without clobbering existing --out",
    async () => {
      const dir = makeTempDir("ts-m3-inset-guards-");
      const raw = JSON.parse(fs.readFileSync(CYPRUS_FULL_PATH, "utf8"));
      const val = validateScene(raw);
      expect(val.ok).toBe(true);
      if (!val.ok) return;

      // 1. Inset SETTLE_TIMEOUT on snapshot writes zero PNGs
      const snapOut = path.join(dir, "snap");
      await expect(
        runSnapshot({
          resolved: val.resolved,
          timestamps: parseAtTimestamps("8.0", 10, val.resolved.id),
          outDir: snapOut,
          glPolicy: "swiftshader",
          settleTimeoutMs: 250,
          forceUnsettledMapId: "inset-cy",
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof TerraStudioError && err.code === "SETTLE_TIMEOUT",
      );
      expect(fs.existsSync(snapOut)).toBe(false);

      // 2. Main SETTLE_TIMEOUT on render preserves pre-existing good file at --out (atomic rename)
      const existingOut = path.join(dir, "existing.mp4");
      fs.writeFileSync(existingOut, "PRIOR_GOOD_VIDEO_SENTINEL");
      await expect(
        runRender({
          resolved: val.resolved,
          outPath: existingOut,
          glPolicy: "swiftshader",
          settleTimeoutMs: 250,
          forceUnsettledMapId: "main",
          quiet: true,
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof TerraStudioError && err.code === "SETTLE_TIMEOUT",
      );
      expect(fs.readFileSync(existingOut, "utf8")).toBe("PRIOR_GOOD_VIDEO_SENTINEL");

      // 3. Inset CAMERA_POSE_MISMATCH fails capture cleanly
      const poseOut = path.join(dir, "inset-pose");
      await expect(
        runSnapshot({
          resolved: val.resolved,
          timestamps: parseAtTimestamps("8.0", 10, val.resolved.id),
          outDir: poseOut,
          glPolicy: "swiftshader",
          overrideInsetCameraAfterJump: { "inset-cy": { zoom: 9.5 } },
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof TerraStudioError && err.code === "CAMERA_POSE_MISMATCH",
      );
      expect(fs.existsSync(poseOut)).toBe(false);
    },
    60_000,
  );

  it(
    "verifies PMTiles overzoom (maxZoom=15 @ zoom 16), cache warm extract + same-path refusal, and © OpenStreetMap badge presence/absence",
    async () => {
      const dir = makeTempDir("ts-m3-pmtiles-e2e-");
      const worldPath = path.join(dir, "world.pmtiles");
      makeSyntheticWorldPmtiles(worldPath, 15);

      // 1. Overzoom scene: camera zoom 16 against maxZoom=15 archive
      const overzoomScene = {
        schemaVersion: "0.1",
        id: "pmtiles-overzoom-z16",
        canvas: { preset: "9:16", fps: 30, durationSeconds: 2, background: "theme" },
        theme: "editorial-dark",
        tiles: { basemap: "./world.pmtiles" },
        camera: {
          keyframes: [{ t: 0, look: { center: [33.08, 34.91], zoom: 16, bearing: 0, pitch: 0 } }],
        },
        layers: [],
      };
      const overzoomScenePath = path.join(dir, "overzoom.scene.json");
      fs.writeFileSync(overzoomScenePath, JSON.stringify(overzoomScene));

      // Validate + snapshot first & last frames (t=0 and t=2)
      const ozOut = path.join(dir, "oz-qa");
      const ioOz = captureIo();
      const ozCode = await runCli(
        ["snapshot", overzoomScenePath, "--at", "0,2", "--out", ozOut, "--gl", "swiftshader", "--json"],
        ioOz.io,
      );
      expect(ozCode).toBe(0);
      const ozManifest = JSON.parse(ioOz.out.join("\n"));
      expect(ozManifest.snapshots).toHaveLength(2);

      // Verify © OpenStreetMap badge present on BOTH first and last frames (DOM + actual #102230 plate pixels)
      for (const snap of ozManifest.snapshots) {
        expect(snap.attribution).toEqual({
          text: "© OpenStreetMap",
          rect: { left: 768, top: 1596, right: 1000, bottom: 1640, width: 232, height: 44 },
        });
        const img = decodePngFile(snap.path);
        const platePixels = countMatchingPixels(img, [0x10, 0x22, 0x30], 2, {
          x0: 774,
          y0: 1602,
          x1: 994,
          y1: 1634,
        });
        expect(platePixels).toBeGreaterThan(4000);
        // Attribution text (#BED1DF) also rendered inside the badge box
        const textPixels = countMatchingPixels(img, [0xbe, 0xd1, 0xdf], 25, {
          x0: 774,
          y0: 1602,
          x1: 994,
          y1: 1634,
        });
        expect(textPixels).toBeGreaterThan(50);
      }

      // 2. Transparent canvas WITH tiles.basemap STILL burns in © OpenStreetMap badge
      const transPmScene = structuredClone(overzoomScene);
      transPmScene.id = "pmtiles-trans-badge";
      transPmScene.canvas.background = "transparent";
      const transPmPath = path.join(dir, "trans-pm.scene.json");
      fs.writeFileSync(transPmPath, JSON.stringify(transPmScene));

      const transPmOut = path.join(dir, "trans-pm-qa");
      const ioTransPm = captureIo();
      const transPmCode = await runCli(
        ["snapshot", transPmPath, "--at", "0", "--out", transPmOut, "--gl", "swiftshader", "--json"],
        ioTransPm.io,
      );
      expect(transPmCode).toBe(0);
      const transPmManifest = JSON.parse(ioTransPm.out.join("\n"));
      expect(transPmManifest.snapshots[0].attribution?.text).toBe("© OpenStreetMap");
      const transPmImg = decodePngFile(transPmManifest.snapshots[0].path);
      // Unpainted top-left corner is fully transparent (0,0,0,0) while badge plate is opaque #102230
      expect(getPixelRgba(transPmImg, 10, 10)).toEqual([0, 0, 0, 0]);
      expect(getPixelRgba(transPmImg, 780, 1618)).toEqual([0x10, 0x22, 0x30, 255]);

      // 3. cache warm extracts a valid regional PMTiles v3 archive that validates + snapshots cleanly
      const warmedPath = path.join(dir, "warmed-cyprus.pmtiles");
      const fullPmScene = JSON.parse(fs.readFileSync(CYPRUS_FULL_PATH, "utf8"));
      fullPmScene.tiles = { basemap: "./world.pmtiles" };
      const fullPmScenePath = path.join(dir, "full-pm.scene.json");
      fs.writeFileSync(fullPmScenePath, JSON.stringify(fullPmScene));

      const ioWarm = captureIo();
      const warmCode = await runCli(
        ["cache", "warm", "--scene", fullPmScenePath, "--out", warmedPath, "--json"],
        ioWarm.io,
      );
      expect(warmCode).toBe(0);
      const warmJson = JSON.parse(ioWarm.out.join("\n"));
      expect(warmJson.ok).toBe(true);
      expect(warmJson.sampleCount).toBe(302);
      expect(warmJson.tileCount).toBeGreaterThan(0);
      expect(warmJson.extractedTileCount).toBeGreaterThan(0);

      // Verify warmed archive passes PMTiles header read AND validateScene!
      const warmedArchive = openLocalPmtiles(warmedPath);
      const warmedHdr = await warmedArchive.getHeader();
      expect(warmedHdr.specVersion).toBe(3);
      expect(warmedHdr.maxLon - warmedHdr.minLon).toBeLessThan(180);

      const warmedScene = structuredClone(fullPmScene);
      warmedScene.tiles = { basemap: "./warmed-cyprus.pmtiles" };
      const valWarmed = validateScene(warmedScene, { scenePath: fullPmScenePath });
      expect(valWarmed.ok).toBe(true);

      // 4. cache warm refuses to overwrite its own source archive (OUTPUT_WRITE_FAILED)
      const ioOverwrite = captureIo();
      const overwriteCode = await runCli(
        ["cache", "warm", "--scene", fullPmScenePath, "--out", worldPath, "--json"],
        ioOverwrite.io,
      );
      expect(overwriteCode).toBe(1);
      expect(JSON.parse(ioOverwrite.out[0]).errors[0].code).toBe("OUTPUT_WRITE_FAILED");
    },
    90_000,
  );

  it(
    "renders transparent basemap-free overlay to ProRes 4444 .mov (BT.709) and straight-alpha PNG sequence, compositing cleanly over black, white & magenta beds with zero matte/fringes and no OSM badge",
    async () => {
      const dir = makeTempDir("ts-m3-overlay-");
      const overlayScene = {
        schemaVersion: "0.1",
        id: "cyprus-transparent-overlay",
        canvas: { preset: "9:16", fps: 30, durationSeconds: 0.2, background: "theme" as const },
        theme: "editorial-dark" as const,
        camera: {
          keyframes: [
            {
              t: 0,
              look: {
                fit: {
                  regions: ["CY"],
                  padding: { top: 220, right: 80, bottom: 280, left: 80 },
                  maxZoom: 8.5,
                },
              },
            },
          ],
        },
        layers: [
          {
            type: "regionHighlight",
            id: "highlight-cy",
            regions: ["CY"],
            window: { start: 0, end: 0.2 },
            fill: { opacity: 0.35 },
            stroke: { width: 2.5 },
            fadeIn: 0,
            fadeOut: 0,
          },
          {
            type: "trace",
            id: "trace-cy",
            window: { start: 0, end: 0.2 },
            drawDuration: 0,
            source: { kind: "regionBorder", region: "CY" },
            stroke: { width: 3.5 },
          },
        ],
      };
      (overlayScene.canvas as { background: string }).background = "transparent";

      const scenePath = path.join(dir, "overlay.scene.json");
      fs.writeFileSync(scenePath, JSON.stringify(overlayScene));

      // 1. Render to ProRes 4444 .mov (6 frames)
      const movPath = path.join(dir, "overlay.mov");
      const ioMov = captureIo();
      const movCode = await runCli(
        ["render", scenePath, "--out", movPath, "--gl", "swiftshader", "--json"],
        ioMov.io,
      );
      expect(movCode).toBe(0);
      const movSummary = JSON.parse(ioMov.out.join("\n"));
      expect(movSummary.ok).toBe(true);
      expect(movSummary.codec).toBe("prores4444");
      expect(movSummary.frameCount).toBe(6);
      expect(movSummary.ffmpeg.args).toContain("prores_ks");
      expect(movSummary.ffmpeg.args).toContain("bt709");

      // ffprobe confirms 6 frames & BT.709 color metadata
      const movProbe = ffprobeStream(movPath);
      expect(Number(movProbe.nb_read_frames)).toBe(6);
      expect(movProbe.color_space).toBe("bt709");
      expect(movProbe.color_primaries).toBe("bt709");
      expect(movProbe.color_transfer).toBe("bt709");

      // 2. Render to straight-alpha PNG sequence
      const pngDir = path.join(dir, "png-seq");
      const ioPng = captureIo();
      const pngCode = await runCli(
        ["render", scenePath, "--codec", "png", "--out", pngDir, "--gl", "swiftshader", "--json"],
        ioPng.io,
      );
      expect(pngCode).toBe(0);
      const pngSummary = JSON.parse(ioPng.out.join("\n"));
      expect(pngSummary.frameCount).toBe(6);

      // Verify raw PNG has exact transparent unpainted areas (0,0,0,0) and NO OSM badge at (780,1618)
      const frame0Png = decodePngFile(path.join(pngDir, "frame-00000.png"));
      expect(getPixelRgba(frame0Png, 10, 10)).toEqual([0, 0, 0, 0]);
      expect(getPixelRgba(frame0Png, 780, 1618)).toEqual([0, 0, 0, 0]); // no OSM badge!
      // Trace gold pixels (#FFE49C) painted solidly inside Cyprus fit box
      expect(countMatchingPixels(frame0Png, [0xff, 0xe4, 0x9c], 8)).toBeGreaterThan(2000);

      // 3. Composite ProRes 4444 .mov AND PNG sequence over exact RGB black (0,0,0), white (255,255,255),
      //    and saturated magenta (255,0,255) beds in ffmpeg (using 1x1 exact RGBA geq scaled to 1080x1920
      //    so lavfi YUV420P rounding never distorts the bed)
      const beds: Array<{ name: string; rgb: [number, number, number] }> = [
        { name: "black", rgb: [0, 0, 0] },
        { name: "white", rgb: [255, 255, 255] },
        { name: "magenta", rgb: [255, 0, 255] },
      ];
      const sources: Array<{ label: string; inputArgs: string[] }> = [
        { label: "prores4444", inputArgs: ["-i", movPath] },
        {
          label: "png-seq",
          inputArgs: ["-framerate", "30", "-start_number", "0", "-i", path.join(pngDir, "frame-%05d.png")],
        },
      ];
      for (const src of sources) {
        for (const bed of beds) {
          const [br, bg, bb] = bed.rgb;
          const compPng = path.join(dir, `comp-${src.label}-${bed.name}.png`);
          const comp = spawnSync(
            "ffmpeg",
            [
              "-y",
              "-f",
              "lavfi",
              "-i",
              `nullsrc=s=1x1:r=30:d=0.2,format=rgba,geq=r=${br}:g=${bg}:b=${bb}:a=255,scale=1080:1920:flags=neighbor`,
              ...src.inputArgs,
              "-filter_complex",
              "[0:v]format=rgba[bg];[1:v]format=rgba[fg];[bg][fg]overlay=format=rgb[out]",
              "-map",
              "[out]",
              "-frames:v",
              "1",
              compPng,
            ],
            { encoding: "utf8" },
          );
          expect(comp.status, `ffmpeg composite failed (${src.label}/${bed.name}): ${comp.stderr}`).toBe(0);
          const compImg = decodePngFile(compPng);

          // Fully unpainted corners & badge region must equal EXACT bed color (0 error — zero matte!)
          for (const [px, py] of [
            [10, 10],
            [1060, 10],
            [780, 1618],
            [540, 200],
          ] as const) {
            const [r, g, b, a] = getPixelRgba(compImg, px, py);
            expect([r, g, b, a], `${src.label}/${bed.name}@${px},${py}`).toEqual([br, bg, bb, 255]);
          }

          // Painted trace gold (#FFE49C) preserved cleanly over every bed
          expect(countMatchingPixels(compImg, [0xff, 0xe4, 0x9c], 12)).toBeGreaterThan(2000);
        }
      }
    },
    90_000,
  );

  it(
    "renders full 300-frame fixtures/cyprus-full.scene.json to BT.709 MP4, verifies ffprobe metadata, inset opacities (2/3, 1, 1/9, 0), and multi-frame vs fresh-browser SHA-256 identity",
    async () => {
      const dir = makeTempDir("ts-m3-full-300-");
      const mp4Path = path.join(dir, "cyprus-full.mp4");
      const framesDir = path.join(dir, "frames");

      // 1. Snapshot key inset times (7.0, 9.5, 299/30 via --keyframes, 10.0) in fresh browser
      const snapDir = path.join(dir, "snap");
      const ioSnap = captureIo();
      const snapCode = await runCli(
        ["snapshot", CYPRUS_FULL_PATH, "--keyframes", "--out", snapDir, "--gl", "swiftshader", "--json"],
        ioSnap.io,
      );
      expect(snapCode).toBe(0);
      const snapManifest = JSON.parse(ioSnap.out.join("\n"));

      // Verify NO OSM badge on bundled Natural Earth scene
      for (const s of snapManifest.snapshots) {
        expect(s.attribution).toBeNull();
      }

      // Verify inset opacities at 7.0 (2/3), 299/30 (1/9), and 10.0 (hidden/0) + exact 411x423 rect
      const s70 = snapManifest.snapshots.find((s: { filename: string }) => s.filename.includes("t7.000"));
      const s299 = snapManifest.snapshots.find((s: { filename: string }) => s.filename.includes("t9.967"));
      const s100 = snapManifest.snapshots.find((s: { filename: string }) => s.filename.includes("t10.000"));
      expect(s70.insets).toHaveLength(1);
      expect(s70.insets[0].opacity).toBeCloseTo(2 / 3, 6);
      expect(s70.insets[0].pixelRect).toEqual({
        left: 86,
        right: 497,
        top: 1190,
        bottom: 1613,
        widthPx: 411,
        heightPx: 423,
      });
      expect(s299.insets).toHaveLength(1);
      expect(s299.insets[0].opacity).toBeCloseTo(1 / 9, 6);
      expect(s100.insets).toHaveLength(0);

      // Also verify t=9.5 inset opacity === 1.0 in fresh browser
      const snap95Dir = path.join(dir, "snap-95");
      const ioSnap95 = captureIo();
      expect(
        await runCli(
          ["snapshot", CYPRUS_FULL_PATH, "--at", "9.5", "--out", snap95Dir, "--gl", "swiftshader", "--json"],
          ioSnap95.io,
        ),
      ).toBe(0);
      const m95 = JSON.parse(ioSnap95.out.join("\n"));
      expect(m95.snapshots[0].insets).toHaveLength(1);
      expect(m95.snapshots[0].insets[0].opacity).toBeCloseTo(1, 6);

      // 2. Render all 300 frames of fixtures/cyprus-full.scene.json (also saving --frames-dir so we can verify SHA-256 identity!)
      const ioRender = captureIo();
      const renderCode = await runCli(
        [
          "render",
          CYPRUS_FULL_PATH,
          "--out",
          mp4Path,
          "--frames-dir",
          framesDir,
          "--gl",
          "swiftshader",
          "--json",
        ],
        ioRender.io,
      );
      expect(renderCode).toBe(0);
      const renderSummary = JSON.parse(ioRender.out.join("\n"));
      expect(renderSummary.ok).toBe(true);
      expect(renderSummary.frameCount).toBe(300);
      expect(renderSummary.width).toBe(1080);
      expect(renderSummary.height).toBe(1920);
      expect(renderSummary.settleMs.p50).toBeGreaterThan(0);

      // Verify stderr NDJSON emitted 300 progress events
      expect(ioRender.err).toHaveLength(300);
      expect(JSON.parse(ioRender.err[0])).toEqual({ event: "frame", i: 0, t: 0 });
      expect(JSON.parse(ioRender.err[299]).i).toBe(299);

      // Verify ffprobe reports 300 frames and exact BT.709 TV-range tags
      const probe = ffprobeStream(mp4Path);
      expect(Number(probe.nb_read_frames)).toBe(300);
      expect(probe.width).toBe(1080);
      expect(probe.height).toBe(1920);
      expect(probe.color_space).toBe("bt709");
      expect(probe.color_primaries).toBe("bt709");
      expect(probe.color_transfer).toBe("bt709");
      expect(probe.color_range).toBe("tv");

      // 3. Multi-frame render PNG SHA-256 MUST equal independent fresh-browser snapshot PNG SHA-256!
      //    Check t=0 (frame 0), t=2.5 (frame 75), t=5.5 (frame 165, stationary reused), t=7.0 (frame 210, inset 2/3),
      //    t=9.5 (frame 285, pullback + inset 1.0), and frame 299 (299/30, inset 1/9)!
      const shaOf = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
      const snapHashByTime = new Map<number, string>([
        ...snapManifest.snapshots.map((s: { timeSeconds: number; sha256: string }) => [
          s.timeSeconds,
          s.sha256,
        ] as [number, string]),
        [9.5, m95.snapshots[0].sha256],
      ]);

      for (const [frameIdx, tSec] of [
        [0, 0],
        [75, 2.5],
        [165, 5.5],
        [210, 7.0],
        [285, 9.5],
        [299, 299 / 30],
      ] as const) {
        const renderedFramePath = path.join(
          framesDir,
          `frame-${String(frameIdx).padStart(5, "0")}.png`,
        );
        const expectedSha = snapHashByTime.get(tSec);
        expect(expectedSha, `Missing expected snapshot hash for t=${tSec}`).toBeDefined();
        expect(shaOf(renderedFramePath), `Render vs fresh-browser SHA mismatch at frame ${frameIdx} (t=${tSec})`).toBe(
          expectedSha,
        );
      }

      // 4. Also verify default stdin pipe mode on a short 3-frame scene
      const pipeScene = JSON.parse(fs.readFileSync(CYPRUS_FULL_PATH, "utf8"));
      pipeScene.canvas.durationSeconds = 0.1; // 3 frames
      pipeScene.camera.keyframes = [pipeScene.camera.keyframes[0]];
      pipeScene.layers = [];
      const pipeScenePath = path.join(dir, "pipe.scene.json");
      fs.writeFileSync(pipeScenePath, JSON.stringify(pipeScene));
      const pipeMp4 = path.join(dir, "pipe.mp4");
      const ioPipe = captureIo();
      expect(
        await runCli(
          ["render", pipeScenePath, "--out", pipeMp4, "--gl", "swiftshader", "--json"],
          ioPipe.io,
        ),
      ).toBe(0);
      const pipeProbe = ffprobeStream(pipeMp4);
      expect(Number(pipeProbe.nb_read_frames)).toBe(3);
      expect(pipeProbe.color_space).toBe("bt709");
      expect(pipeProbe.color_range).toBe("tv");
    },
    300_000,
  );

  it(
    "H1 & M1: renders real generated MVT geometry (water Polygon vs river LineString, Admin-0 vs region boundaries, and PMTiles callout label suppression)",
    async () => {
      const dir = makeTempDir("ts-m3-mvt-");
      // Tile 8/151/101 covers lng [32.34375, 33.75], lat [34.3071, 35.4607] (Cyprus!)
      // Center of tile 8/151/101 is approx [33.046875, 34.885]
      const tileMvt = encodeMvtTile([
        {
          name: "earth",
          features: [
            {
              id: 1,
              type: "Polygon",
              // Full-tile land polygon (clockwise in screen coords)
              coords: [
                [0, 0],
                [4096, 0],
                [4096, 4096],
                [0, 4096],
              ],
              properties: { kind: "earth" },
            },
          ],
        },
        {
          name: "water",
          features: [
            {
              id: 10,
              type: "Polygon",
              // Top-left water polygon (MUST fill with water color #132432)
              coords: [
                [200, 200],
                [1400, 200],
                [1400, 1000],
                [200, 1000],
              ],
              properties: { kind: "water" },
            },
            {
              id: 11,
              type: "LineString",
              // H1: Zigzag river LineString across center of land (MUST NOT render as filled dark shard!)
              coords: [
                [1600, 1600],
                [2600, 1600],
                [2600, 2600],
                [1600, 2600],
                [1800, 2000],
              ],
              properties: { kind: "river" },
            },
          ],
        },
        {
          name: "boundaries",
          features: [
            {
              id: 20,
              type: "LineString",
              // M1: Admin-0 country boundary (kind_detail=2) along y=3400 -> MUST render
              coords: [
                [400, 3400],
                [3600, 3400],
              ],
              properties: { kind: "unrecognized_country", kind_detail: 2 },
            },
            {
              id: 21,
              type: "LineString",
              // M1: Subnational region boundary (kind_detail=4) along y=1300 -> MUST be filtered out!
              coords: [
                [400, 1300],
                [3600, 1300],
              ],
              properties: { kind: "region", kind_detail: 4 },
            },
          ],
        },
        {
          name: "places",
          features: [
            {
              id: 30,
              type: "Point",
              // M1: Cyprus country label at tile center (local name + name:en) -> MUST be suppressed by callout!
              coords: [[2048, 2048]],
              properties: { kind: "country", name: "Κύπρος", "name:en": "Cyprus" },
            },
            {
              id: 31,
              type: "Point",
              // Neighbor country label near bottom -> MUST remain visible!
              coords: [[2048, 3000]],
              properties: { kind: "country", name: "Syria", "name:en": "Syria" },
            },
          ],
        },
      ]);

      const pmPath = path.join(dir, "mvt-cyprus.pmtiles");
      fs.writeFileSync(
        pmPath,
        buildPmtilesV3Buffer({
          minZoom: 8,
          maxZoom: 8,
          minLon: -180,
          minLat: -85,
          maxLon: 180,
          maxLat: 85,
          tileType: TileType.Mvt,
          tileCompression: Compression.None,
          metadata: {
            name: "mvt-h1-m1-test",
            vector_layers: [
              { id: "earth", fields: { kind: "String" } },
              { id: "water", fields: { kind: "String" } },
              { id: "boundaries", fields: { kind: "String", kind_detail: "Number" } },
              { id: "places", fields: { kind: "String", name: "String", "name:en": "String" } },
            ],
          },
          tiles: [{ z: 8, x: 151, y: 101, data: tileMvt }],
        }),
      );

      // Scene anchored at center of tile 8/151/101 at zoom 9 (overzoomed from z8 tile) with callout on CY
      // Callout window is [1, 2], so at t=0 callout card isn't visible yet, letting us verify
      // Cyprus basemap label is suppressed for the ENTIRE scene (including t=0!) while Syria renders!
      const sceneObj = {
        schemaVersion: "0.1",
        id: "mvt-h1-m1-verify",
        canvas: { preset: "9:16", fps: 30, durationSeconds: 2, background: "theme" },
        theme: "editorial-dark",
        tiles: { basemap: "./mvt-cyprus.pmtiles" },
        camera: {
          keyframes: [{ t: 0, look: { center: [33.046875, 34.885], zoom: 9, bearing: 0, pitch: 0 } }],
        },
        layers: [
          {
            type: "callout",
            id: "pin-cy",
            window: { start: 1, end: 2 },
            anchor: { region: "CY", at: "labelPoint" },
            title: "Cyprus",
          },
        ],
      };
      const scenePath = path.join(dir, "mvt.scene.json");
      fs.writeFileSync(scenePath, JSON.stringify(sceneObj));

      const outDir = path.join(dir, "qa");
      const io = captureIo();
      const code = await runCli(
        ["snapshot", scenePath, "--at", "0", "--out", outDir, "--gl", "swiftshader", "--json"],
        io.io,
      );
      expect(code).toBe(0);
      const manifest = JSON.parse(io.out.join("\n"));
      const img = decodePngFile(manifest.snapshots[0].path);

      // At z=9 (1024px per z8 tile), tile center (2048,2048) maps to canvas center (540,960):
      // 1. H1: Inside the river LineString loop (center 540,960) MUST be land #26394A, NOT water #132432!
      const centerLandPixels = countMatchingPixels(img, [0x26, 0x39, 0x4a], 3, {
        x0: 470,
        y0: 890,
        x1: 610,
        y1: 1030,
      });
      const centerWaterShards = countMatchingPixels(img, [0x13, 0x24, 0x32], 3, {
        x0: 470,
        y0: 890,
        x1: 610,
        y1: 1030,
      });
      expect(centerLandPixels).toBeGreaterThan(15_000);
      expect(centerWaterShards).toBe(0);

      // 2. H1: Water Polygon in top-left of tile (tile coords [200..1400, 200..1000] -> canvas ~[78..378, 498..698]) MUST fill #132432!
      const waterPolyPixels = countMatchingPixels(img, [0x13, 0x24, 0x32], 3, {
        x0: 120,
        y0: 540,
        x1: 320,
        y1: 660,
      });
      expect(waterPolyPixels).toBeGreaterThan(15_000);

      // 3. M1(b): Admin-0 country boundary (y=3400 -> canvas y ~1297) MUST render (antialiased 1 px #8298A8 @ 0.55 over #26394A -> ~[73,93,110]),
      //    while region boundary (y=1300 -> canvas y ~773) MUST be filtered out (pure land #26394A)!
      const admin0Pixels = countMatchingPixels(img, [73, 93, 110], 14, {
        x0: 300,
        y0: 1280,
        x1: 780,
        y1: 1320,
      });
      const regionBoundaryPixels = countMatchingPixels(img, [73, 93, 110], 14, {
        x0: 300,
        y0: 755,
        x1: 780,
        y1: 795,
      });
      expect(admin0Pixels).toBeGreaterThan(200);
      expect(regionBoundaryPixels).toBe(0);

      // 4. M1(a): Cyprus label at center (540,960) MUST be suppressed (0 quiet-label #B1C4D1 pixels),
      //    while Syria label at (540, 1198) MUST be rendered!
      const cyprusLabelPixels = countMatchingPixels(img, [0xb1, 0xc4, 0xd1], 25, {
        x0: 440,
        y0: 920,
        x1: 640,
        y1: 1000,
      });
      const syriaLabelPixels = countMatchingPixels(img, [0xb1, 0xc4, 0xd1], 25, {
        x0: 440,
        y0: 1150,
        x1: 640,
        y1: 1245,
      });
      expect(cyprusLabelPixels).toBe(0);
      expect(syriaLabelPixels).toBeGreaterThan(40);
    },
    60_000,
  );

  it(
    "H2 & H3: handles early-exit/mid-stream-exit ffmpeg with FFMPEG_FAILED (no hang, preserves --out) and prevents stale leftover frames in reused --frames-dir & --codec png dirs",
    async () => {
      const dir = makeTempDir("ts-m3-h2-h3-");
      const shortScene = {
        schemaVersion: "0.1",
        id: "short-5f",
        canvas: { preset: "9:16", fps: 30, durationSeconds: 5 / 30, background: "transparent" },
        theme: "editorial-dark",
        camera: { keyframes: [{ t: 0, look: { center: [33, 35], zoom: 6, bearing: 0, pitch: 0 } }] },
        layers: [],
      };
      const shortSceneTheme = {
        ...shortScene,
        canvas: { ...shortScene.canvas, background: "theme" },
      };
      const shortPath = path.join(dir, "short.scene.json");
      fs.writeFileSync(shortPath, JSON.stringify(shortSceneTheme));
      const shortTransPath = path.join(dir, "short-trans.scene.json");
      fs.writeFileSync(shortTransPath, JSON.stringify(shortScene));

      // H2(a): Mock ffmpeg that reports libx264 for -encoders, then exits 1 immediately on encode
      const dieStart = path.join(dir, "die-start.sh");
      fs.writeFileSync(
        dieStart,
        `#!/bin/sh
if [ "$2" = "-encoders" ]; then
  echo " V....D libx264"
  exit 0
fi
echo "MOCK_FFMPEG_EARLY_FAIL" >&2
exit 1
`,
        { mode: 0o755 },
      );

      const sentinelStart = path.join(dir, "sentinel-start.mp4");
      fs.writeFileSync(sentinelStart, "KEEP_ME_START");
      const t0 = Date.now();
      const ioEarly = captureIo();
      const codeEarly = await runCli(
        [
          "render",
          shortPath,
          "--ffmpeg",
          dieStart,
          "--out",
          sentinelStart,
          "--gl",
          "swiftshader",
          "--json",
          "--quiet",
        ],
        ioEarly.io,
      );
      expect(Date.now() - t0).toBeLessThan(30_000);
      expect(codeEarly).toBe(1);
      const errEarly = JSON.parse(ioEarly.out.join("\n")).errors[0];
      expect(errEarly.code).toBe("FFMPEG_FAILED");
      expect(errEarly.message).toContain("MOCK_FFMPEG_EARLY_FAIL");
      expect(fs.readFileSync(sentinelStart, "utf8")).toBe("KEEP_ME_START");

      // H2(b): Mock ffmpeg that reads 16 KB from stdin and then dies mid-stream
      const dieMid = path.join(dir, "die-mid.sh");
      fs.writeFileSync(
        dieMid,
        `#!/bin/sh
if [ "$2" = "-encoders" ]; then
  echo " V....D libx264"
  exit 0
fi
dd bs=1024 count=16 of=/dev/null 2>/dev/null
echo "MOCK_FFMPEG_MID_FAIL" >&2
exit 1
`,
        { mode: 0o755 },
      );

      const sentinelMid = path.join(dir, "sentinel-mid.mp4");
      fs.writeFileSync(sentinelMid, "KEEP_ME_MID");
      const ioMid = captureIo();
      const codeMid = await runCli(
        [
          "render",
          shortPath,
          "--ffmpeg",
          dieMid,
          "--out",
          sentinelMid,
          "--gl",
          "swiftshader",
          "--json",
          "--quiet",
        ],
        ioMid.io,
      );
      expect(codeMid).toBe(1);
      const errMid = JSON.parse(ioMid.out.join("\n")).errors[0];
      expect(errMid.code).toBe("FFMPEG_FAILED");
      expect(errMid.message).toContain("MOCK_FFMPEG_MID_FAIL");
      expect(fs.readFileSync(sentinelMid, "utf8")).toBe("KEEP_ME_MID");

      // H3(a): Reused --frames-dir containing 15 stale frames + unrelated notes.txt -> 5-frame render produces 5-frame MP4 & cleans only frames 5..14
      const reusedFramesDir = path.join(dir, "reused-frames");
      fs.mkdirSync(reusedFramesDir, { recursive: true });
      for (let i = 0; i < 15; i++) {
        fs.writeFileSync(path.join(reusedFramesDir, `frame-${String(i).padStart(5, "0")}.png`), "stale");
      }
      fs.writeFileSync(path.join(reusedFramesDir, "notes.txt"), "keep-unrelated");
      const out5Mp4 = path.join(dir, "reused-5.mp4");
      const io5 = captureIo();
      expect(
        await runCli(
          [
            "render",
            shortPath,
            "--frames-dir",
            reusedFramesDir,
            "--out",
            out5Mp4,
            "--gl",
            "swiftshader",
            "--json",
            "--quiet",
          ],
          io5.io,
        ),
      ).toBe(0);
      expect(Number(ffprobeStream(out5Mp4).nb_read_frames)).toBe(5);
      expect(fs.readdirSync(reusedFramesDir).sort()).toEqual([
        "frame-00000.png",
        "frame-00001.png",
        "frame-00002.png",
        "frame-00003.png",
        "frame-00004.png",
        "notes.txt",
      ]);

      // H3(b): Reused --codec png dir containing 15 stale frames + notes.txt -> leaves only 5 frames + notes.txt
      const reusedPngDir = path.join(dir, "reused-png");
      fs.mkdirSync(reusedPngDir, { recursive: true });
      for (let i = 0; i < 15; i++) {
        fs.writeFileSync(path.join(reusedPngDir, `frame-${String(i).padStart(5, "0")}.png`), "stale");
      }
      fs.writeFileSync(path.join(reusedPngDir, "notes.txt"), "keep-unrelated");
      const ioPng5 = captureIo();
      expect(
        await runCli(
          [
            "render",
            shortTransPath,
            "--codec",
            "png",
            "--out",
            reusedPngDir,
            "--gl",
            "swiftshader",
            "--json",
            "--quiet",
          ],
          ioPng5.io,
        ),
      ).toBe(0);
      expect(fs.readdirSync(reusedPngDir).sort()).toEqual([
        "frame-00000.png",
        "frame-00001.png",
        "frame-00002.png",
        "frame-00003.png",
        "frame-00004.png",
        "notes.txt",
      ]);
    },
    90_000,
  );

  it(
    "M2: fails deterministically with RESOURCE_LOAD_FAILED if many simultaneous insets exhaust Chromium WebGL contexts (never returning ok:true with a blank map)",
    async () => {
      const dir = makeTempDir("ts-m3-18insets-");
      const layers = [];
      for (let i = 0; i < 18; i++) {
        const col = i % 3;
        const row = Math.floor(i / 3);
        layers.push({
          type: "inset",
          id: `ins-${i}`,
          window: { start: 0, end: 2 },
          frame: { x: 0.05 + col * 0.3, y: 0.05 + row * 0.15, width: 0.25, height: 0.12 },
          look: { center: [33, 35], zoom: 6, bearing: 0, pitch: 0 },
          fadeIn: 0,
          fadeOut: 0,
        });
      }
      const scene18 = {
        schemaVersion: "0.1",
        id: "insets-18-webgl-stress",
        canvas: { preset: "9:16", fps: 30, durationSeconds: 2, background: "theme" },
        theme: "editorial-dark",
        camera: { keyframes: [{ t: 0, look: { center: [33, 35], zoom: 5.4, bearing: 0, pitch: 0 } }] },
        layers,
      };
      const scenePath = path.join(dir, "insets-18.scene.json");
      fs.writeFileSync(scenePath, JSON.stringify(scene18));
      const outDir = path.join(dir, "out");
      const io = captureIo();
      const code = await runCli(
        ["snapshot", scenePath, "--at", "1", "--out", outDir, "--gl", "swiftshader", "--json"],
        io.io,
      );
      // Chromium limits live WebGL contexts (~16); with 19 contexts (1 main + 18 insets),
      // webglcontextlost triggers RESOURCE_LOAD_FAILED and writes zero PNGs (never ok:true with a black map)
      expect(code).toBe(1);
      const parsed = JSON.parse(io.out.join("\n"));
      expect(parsed.ok).toBe(false);
      expect(parsed.errors[0].code).toBe("RESOURCE_LOAD_FAILED");
      expect(fs.existsSync(outDir)).toBe(false);
    },
    90_000,
  );
});

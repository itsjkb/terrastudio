import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateScene } from "@terrastudio/core";
import { afterEach, describe, expect, it } from "vitest";
import { parseAtTimestamps, runCli, runSnapshot } from "../src/index.js";
import { countMatchingPixels, decodePngFile } from "./png-helper.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const CYPRUS_M2_PATH = path.join(REPO_ROOT, "fixtures/cyprus-m2.scene.json");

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

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  // PNG IHDR starts at byte 16 (width uint32 BE, height uint32 BE)
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe("@terrastudio/cli Milestone 2 CLI flag contracts & E2E verification", () => {
  it("rejects conflicting (--at + --keyframes) or missing timestamp flags with USAGE_INVALID exit 2", async () => {
    {
      const { io, out } = captureIo();
      const code = await runCli(
        ["snapshot", CYPRUS_M2_PATH, "--at", "0", "--keyframes", "--json"],
        io,
      );
      expect(code).toBe(2);
      expect(JSON.parse(out[0]).errors[0].code).toBe("USAGE_INVALID");
    }
    {
      const { io, out } = captureIo();
      const code = await runCli(["snapshot", CYPRUS_M2_PATH, "--json"], io);
      expect(code).toBe(2);
      expect(JSON.parse(out[0]).errors[0].code).toBe("USAGE_INVALID");
    }
    {
      const { io, out } = captureIo();
      const code = await runCli(["validate", CYPRUS_M2_PATH, "--keyframes", "--json"], io);
      expect(code).toBe(2);
      expect(JSON.parse(out[0]).errors[0].code).toBe("USAGE_INVALID");
    }
  });

  it(
    "snapshots fixtures/cyprus-m2.scene.json with --keyframes, verifies exact float timeSeconds, callout pin accuracy <= 1 px across camera moves (t=5.5, 7.0, 8.5), and byte-identical determinism across reversed order & fresh browser",
    async () => {
      // 1. Validate cyprus-m2 cleanly
      {
        const { io, out } = captureIo();
        const code = await runCli(["validate", CYPRUS_M2_PATH, "--json"], io);
        expect(code).toBe(0);
        const summary = JSON.parse(out.join("\n"));
        expect(summary.ok).toBe(true);
        expect(summary.resolvedRegions).toEqual([{ ref: "CY", adm0A3: "CYP", name: "Cyprus" }]);
      }

      // 2. Run --keyframes snapshot (10 deterministic stills)
      const dirKf = makeTempDir("ts-m2-kf-");
      const ioKf = captureIo();
      const codeKf = await runCli(
        ["snapshot", CYPRUS_M2_PATH, "--keyframes", "--out", dirKf, "--gl", "swiftshader", "--json"],
        ioKf.io,
      );
      expect(codeKf).toBe(0);
      const manifestKf = JSON.parse(ioKf.out.join("\n"));
      expect(manifestKf.ok).toBe(true);
      expect(manifestKf.snapshots.map((s: { filename: string }) => s.filename)).toEqual([
        "cyprus-eastern-med-10s@t0.000.png",
        "cyprus-eastern-med-10s@t2.200.png",
        "cyprus-eastern-med-10s@t2.500.png",
        "cyprus-eastern-med-10s@t3.000.png",
        "cyprus-eastern-med-10s@t5.200.png",
        "cyprus-eastern-med-10s@t5.500.png",
        "cyprus-eastern-med-10s@t7.000.png",
        "cyprus-eastern-med-10s@t9.400.png",
        "cyprus-eastern-med-10s@t9.967.png",
        "cyprus-eastern-med-10s@t10.000.png",
      ]);

      // Exact float recorded for last encoded frame 299/30
      const lastEncoded = manifestKf.snapshots.find(
        (s: { filename: string }) => s.filename === "cyprus-eastern-med-10s@t9.967.png",
      );
      expect(lastEncoded.timeSeconds).toBeCloseTo(299 / 30, 12);

      // Verify PNG dimensions are 1080x1920
      expect(readPngDimensions(manifestKf.snapshots[0].path)).toEqual({ width: 1080, height: 1920 });

      // 3. Reversed order & fresh browser on callout/trace timestamps (8.5, 7.0, 5.5, 4.25, 0)
      const dirRev = makeTempDir("ts-m2-rev-");
      const ioRev = captureIo();
      const codeRev = await runCli(
        [
          "snapshot",
          CYPRUS_M2_PATH,
          "--at",
          "8.5,7.0,5.5,4.25,0",
          "--out",
          dirRev,
          "--gl",
          "swiftshader",
          "--json",
        ],
        ioRev.io,
      );
      expect(codeRev).toBe(0);
      const manifestRev = JSON.parse(ioRev.out.join("\n"));
      expect(manifestRev.renderEnv).toEqual(manifestKf.renderEnv);

      // Byte-identical SHA-256 checksums for every shared timestamp (0, 5.5, 7.0)
      const kfHash = new Map(
        manifestKf.snapshots.map((s: { filename: string; sha256: string }) => [s.filename, s.sha256]),
      );
      for (const snap of manifestRev.snapshots) {
        if (kfHash.has(snap.filename)) {
          expect(snap.sha256, `Determinism mismatch for ${snap.filename}`).toBe(
            kfHash.get(snap.filename),
          );
        }
      }

      // 4. Verify callout pin disc center stays within <= 1 px of projected CY labelPoint across camera moves (t=5.5, 7.0, 8.5)
      for (const tLabel of ["t5.500", "t7.000", "t8.500"]) {
        const snap = manifestRev.snapshots.find((s: { filename: string }) =>
          s.filename.includes(tLabel),
        );
        expect(snap, `Missing snapshot for ${tLabel}`).toBeDefined();
        expect(snap.callouts).toHaveLength(1);
        const c = snap.callouts[0];
        expect(c.id).toBe("pin-cyprus");
        const errPx = Math.hypot(c.center.x - c.projected.x, c.center.y - c.projected.y);
        expect(errPx, `Callout pin drift at ${tLabel}: ${errPx}px`).toBeLessThanOrEqual(1.0);
      }

      // Callout moves on screen between t=7.0 (fit zoom) and t=8.5 (pullback)
      const c7 = manifestRev.snapshots.find((s: { filename: string }) =>
        s.filename.includes("t7.000"),
      ).callouts[0];
      const c85 = manifestRev.snapshots.find((s: { filename: string }) =>
        s.filename.includes("t8.500"),
      ).callouts[0];
      expect(Math.hypot(c85.projected.x - c7.projected.x, c85.projected.y - c7.projected.y)).toBeGreaterThan(
        1,
      );
    },
    120_000,
  );

  it(
    "renders editorial-light, caspian-night, 16:9 (1920x1080), route & scene-relative geojson traces deterministically",
    async () => {
      const workDir = makeTempDir("ts-m2-variants-");
      const routeGeoJsonPath = path.join(workDir, "corridor.geojson");
      fs.writeFileSync(
        routeGeoJsonPath,
        JSON.stringify({
          type: "LineString",
          coordinates: [
            [32.4, 34.7],
            [33.1, 34.95],
            [33.9, 35.1],
          ],
        }),
      );

      const base = JSON.parse(fs.readFileSync(CYPRUS_M2_PATH, "utf8"));

      // 1. editorial-light + 16:9 landscape (omitting explicit padding to exercise 96/144/144/144 defaults)
      //    + alias "Cyprus" + route & geojson traces
      const light169 = structuredClone(base);
      light169.id = "cyprus-light-16x9";
      light169.theme = "editorial-light";
      light169.canvas.preset = "16:9";
      delete light169.camera.keyframes[1].look.fit.padding;
      delete light169.camera.keyframes[2].look.fit.padding;
      light169.layers[0].regions = ["Cyprus"];
      light169.layers[2].anchor.region = "Cyprus";
      // Use distinct high-contrast colors on route (#00E5FF) & geojson (#FF2E93) traces
      // so M2 follow-up #3 explicitly asserts their pixels are absent at t=3.0 and present at t=5.5
      light169.layers.push(
        {
          type: "trace",
          id: "tr-route",
          window: { start: 3.0, end: 10.0 },
          drawDuration: 2.0,
          stroke: { color: "#00E5FF", width: 4 },
          source: {
            kind: "route",
            coordinates: [
              [31.8, 34.4],
              [33.1, 34.9],
            ],
          },
        },
        {
          type: "trace",
          id: "tr-geojson",
          window: { start: 3.0, end: 10.0 },
          drawDuration: 2.0,
          stroke: { color: "#FF2E93", width: 4 },
          source: { kind: "geojson", path: "./corridor.geojson" },
        },
      );

      const lightScenePath = path.join(workDir, "light-16x9.scene.json");
      fs.writeFileSync(lightScenePath, JSON.stringify(light169, null, 2));

      const valLight = validateScene(light169, { scenePath: lightScenePath });
      expect(valLight.ok).toBe(true);
      if (!valLight.ok) return;

      const dirLightA = makeTempDir("ts-m2-light-a-");
      const dirLightB = makeTempDir("ts-m2-light-b-");
      const mLightA = await runSnapshot({
        resolved: valLight.resolved,
        timestamps: parseAtTimestamps("3.0,5.5", 10, valLight.resolved.id),
        outDir: dirLightA,
        glPolicy: "swiftshader",
      });
      const mLightB = await runSnapshot({
        resolved: valLight.resolved,
        timestamps: parseAtTimestamps("5.5", 10, valLight.resolved.id),
        outDir: dirLightB,
        glPolicy: "swiftshader",
      });
      const snap30 = mLightA.snapshots[0];
      const snap55 = mLightA.snapshots[1];
      expect(readPngDimensions(snap55.path)).toEqual({ width: 1920, height: 1080 });
      expect(snap55.sha256).toBe(mLightB.snapshots[0].sha256);
      expect(snap55.callouts).toHaveLength(1);
      const cLight = snap55.callouts[0];
      expect(Math.hypot(cLight.center.x - cLight.projected.x, cLight.center.y - cLight.projected.y)).toBeLessThanOrEqual(
        1.0,
      );

      // M2 follow-up #3: explicit trace-colored pixel paint assertions for route and GeoJSON traces
      const png30 = decodePngFile(snap30.path);
      const png55 = decodePngFile(snap55.path);
      expect(countMatchingPixels(png30, [0x00, 0xe5, 0xff], 8)).toBe(0);
      expect(countMatchingPixels(png30, [0xff, 0x2e, 0x93], 8)).toBe(0);
      expect(countMatchingPixels(png55, [0x00, 0xe5, 0xff], 8)).toBeGreaterThan(200);
      expect(countMatchingPixels(png55, [0xff, 0x2e, 0x93], 8)).toBeGreaterThan(200);

      // 2. caspian-night (9:16) deterministic capture
      const caspian = structuredClone(base);
      caspian.id = "cyprus-caspian-9x16";
      caspian.theme = "caspian-night";
      const valCaspian = validateScene(caspian);
      expect(valCaspian.ok).toBe(true);
      if (!valCaspian.ok) return;

      const dirCaspA = makeTempDir("ts-m2-casp-a-");
      const dirCaspB = makeTempDir("ts-m2-casp-b-");
      const mCaspA = await runSnapshot({
        resolved: valCaspian.resolved,
        timestamps: parseAtTimestamps("5.5", 10, valCaspian.resolved.id),
        outDir: dirCaspA,
        glPolicy: "swiftshader",
      });
      const mCaspB = await runSnapshot({
        resolved: valCaspian.resolved,
        timestamps: parseAtTimestamps("5.5", 10, valCaspian.resolved.id),
        outDir: dirCaspB,
        glPolicy: "swiftshader",
      });
      expect(readPngDimensions(mCaspA.snapshots[0].path)).toEqual({ width: 1080, height: 1920 });
      expect(mCaspA.snapshots[0].sha256).toBe(mCaspB.snapshots[0].sha256);
      expect(mCaspA.snapshots[0].sha256).not.toBe(mLightA.snapshots[0].sha256);
    },
    120_000,
  );
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TerraStudioError, validateScene } from "@terrastudio/core";
import { afterEach, describe, expect, it } from "vitest";
import { parseAtTimestamps, runCli, runSnapshot } from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const CYPRUS_M1_PATH = path.join(REPO_ROOT, "fixtures/cyprus-m1.scene.json");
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

describe("@terrastudio/cli validate & argument contracts", () => {
  it("validates fixtures/cyprus-m1.scene.json via CLI --json with exit 0", async () => {
    const { io, out } = captureIo();
    const code = await runCli(["validate", CYPRUS_M1_PATH, "--json"], io);
    expect(code).toBe(0);
    const json = JSON.parse(out.join("\n"));
    expect(json.ok).toBe(true);
    expect(json.id).toBe("cyprus-eastern-med-10s");
    expect(json.frameCount).toBe(300);
    expect(json.basemap).toEqual({ kind: "bundled-natural-earth", attributionRequired: false });
  });

  it("validates fixtures/cyprus-full.scene.json in M3 with exit 0 and resolves CY + Cyprus to CYP", async () => {
    const { io, out } = captureIo();
    const code = await runCli(["validate", CYPRUS_FULL_PATH, "--json"], io);
    expect(code).toBe(0);
    const json = JSON.parse(out.join("\n"));
    expect(json.ok).toBe(true);
    expect(json.id).toBe("cyprus-eastern-med-10s");
    expect(json.resolvedRegions).toEqual([
      { ref: "CY", adm0A3: "CYP", name: "Cyprus" },
      { ref: "Cyprus", adm0A3: "CYP", name: "Cyprus" },
    ]);
  });

  it("returns coded JSON envelopes for SCENE_READ_FAILED, SCENE_JSON_INVALID, USAGE_INVALID, and SNAPSHOT_FILENAME_COLLISION", async () => {
    // SCENE_READ_FAILED
    {
      const { io, out } = captureIo();
      const code = await runCli(["validate", "/nonexistent/does-not-exist.scene.json", "--json"], io);
      expect(code).toBe(1);
      expect(JSON.parse(out[0]).errors[0].code).toBe("SCENE_READ_FAILED");
    }

    // SCENE_JSON_INVALID
    {
      const dir = makeTempDir("ts-bad-json-");
      const badFile = path.join(dir, "bad.scene.json");
      fs.writeFileSync(badFile, "{ invalid json");
      const { io, out } = captureIo();
      const code = await runCli(["validate", badFile, "--json"], io);
      expect(code).toBe(1);
      expect(JSON.parse(out[0]).errors[0].code).toBe("SCENE_JSON_INVALID");
    }

    // USAGE_INVALID (exit 2) — bad --gl and non-decimal --at (L7)
    {
      const { io, out } = captureIo();
      const code = await runCli(["validate", CYPRUS_M1_PATH, "--gl", "invalid-backend", "--json"], io);
      expect(code).toBe(2);
      expect(JSON.parse(out[0]).errors[0].code).toBe("USAGE_INVALID");
    }
    {
      const { io, out } = captureIo();
      const code = await runCli(
        ["snapshot", CYPRUS_M1_PATH, "--at", "0x2", "--out", makeTempDir("ts-hex-"), "--json"],
        io,
      );
      expect(code).toBe(2);
      expect(JSON.parse(out[0]).errors[0].code).toBe("USAGE_INVALID");
    }

    // L8: OUTPUT_WRITE_FAILED fails fast before launching Chromium when --out is a file
    {
      const dir = makeTempDir("ts-out-file-");
      const fileAsOut = path.join(dir, "not-a-dir");
      fs.writeFileSync(fileAsOut, "busy");
      const t0 = Date.now();
      const { io, out } = captureIo();
      const code = await runCli(
        ["snapshot", CYPRUS_M1_PATH, "--at", "0", "--out", fileAsOut, "--json"],
        io,
      );
      expect(code).toBe(1);
      expect(JSON.parse(out[0]).errors[0].code).toBe("OUTPUT_WRITE_FAILED");
      expect(Date.now() - t0).toBeLessThan(2000);
    }

    // SNAPSHOT_FILENAME_COLLISION (--at 2.5001,2.5004)
    {
      const outDir = makeTempDir("ts-collision-");
      const { io, out } = captureIo();
      const code = await runCli(
        ["snapshot", CYPRUS_M1_PATH, "--at", "2.5001,2.5004", "--out", outDir, "--json"],
        io,
      );
      expect(code).toBe(1);
      expect(JSON.parse(out[0]).errors[0].code).toBe("SNAPSHOT_FILENAME_COLLISION");
      expect(fs.readdirSync(outDir)).toEqual([]);
    }
  });
});

describe("@terrastudio/cli Milestone 1 E2E capture verification", () => {
  it(
    "aborts with RESOURCE_LOAD_FAILED and writes zero PNGs on HTTP 404/500 or external origin, while tolerating benign AbortController cancellations",
    async () => {
      const raw = JSON.parse(fs.readFileSync(CYPRUS_M1_PATH, "utf8"));
      const val = validateScene(raw);
      expect(val.ok).toBe(true);
      if (!val.ok) return;
      const ts = parseAtTimestamps("2.5", 10, val.resolved.id);

      // 1. Injected HTTP 404 on required basemap labels GeoJSON (MapLibre still fires idle!)
      const dir404 = makeTempDir("ts-404-");
      await expect(
        runSnapshot({
          resolved: val.resolved,
          timestamps: ts,
          outDir: dir404,
          glPolicy: "swiftshader",
          faultInjector: (p) => (p.endsWith("/basemap/labels.geojson") ? { status: 404 } : null),
        }),
      ).rejects.toSatisfy((err: unknown) => err instanceof TerraStudioError && err.code === "RESOURCE_LOAD_FAILED");
      expect(fs.readdirSync(dir404)).toEqual([]);

      // 2. Injected HTTP 500 on required local Noto Sans font (including latin-ext L5)
      const dir500 = makeTempDir("ts-500-");
      await expect(
        runSnapshot({
          resolved: val.resolved,
          timestamps: ts,
          outDir: dir500,
          glPolicy: "swiftshader",
          faultInjector: (p) => (p.endsWith("noto-sans-latin-ext-700-normal.woff2") ? { status: 500 } : null),
        }),
      ).rejects.toSatisfy((err: unknown) => err instanceof TerraStudioError && err.code === "RESOURCE_LOAD_FAILED");
      expect(fs.readdirSync(dir500)).toEqual([]);

      // 3. Disallowed external network request blocked and fails with RESOURCE_LOAD_FAILED
      const dirExt = makeTempDir("ts-ext-");
      await expect(
        runSnapshot({
          resolved: val.resolved,
          timestamps: ts,
          outDir: dirExt,
          glPolicy: "swiftshader",
          simulateExternalOriginUrl: "https://example.invalid/tiles/0/0/0.pbf",
        }),
      ).rejects.toSatisfy((err: unknown) => err instanceof TerraStudioError && err.code === "RESOURCE_LOAD_FAILED");
      expect(fs.readdirSync(dirExt)).toEqual([]);

      // 4. Benign page-initiated AbortController (ERR_ABORTED) does NOT false-fail
      const dirAbort = makeTempDir("ts-abort-");
      const okManifest = await runSnapshot({
        resolved: val.resolved,
        timestamps: ts,
        outDir: dirAbort,
        glPolicy: "swiftshader",
        simulateBenignAbort: true,
      });
      expect(okManifest.ok).toBe(true);
      expect(okManifest.snapshots).toHaveLength(1);
      expect(fs.existsSync(okManifest.snapshots[0].path)).toBe(true);
    },
    60_000,
  );

  it(
    "verifies MapLibre 5.24.2 camera pose agreement at bearing 0, 45, 270, 170->-170 linear u=0.75 (-175), pitch 30, and triggers CAMERA_POSE_MISMATCH when diverged",
    async () => {
      const base = JSON.parse(fs.readFileSync(CYPRUS_M1_PATH, "utf8"));
      base.camera.keyframes = [
        { t: 0, look: { center: [33.0, 34.8], zoom: 5.4, bearing: 0, pitch: 0 } },
        { t: 2, easing: "linear", look: { center: [33.0, 34.8], zoom: 5.4, bearing: 45, pitch: 0 } },
        { t: 4, easing: "linear", look: { center: [33.0, 34.8], zoom: 5.4, bearing: 270, pitch: 0 } },
        { t: 6, easing: "linear", look: { center: [33.0, 34.8], zoom: 5.4, bearing: 170, pitch: 0 } },
        { t: 8, easing: "linear", look: { center: [33.0, 34.8], zoom: 5.4, bearing: -170, pitch: 0 } },
        { t: 9, easing: "linear", look: { center: [0, 80], zoom: 2, bearing: 0, pitch: 0 } },
        { t: 10, easing: "linear", look: { center: [33.0, 34.8], zoom: 5.4, bearing: 0, pitch: 30 } },
      ];
      const val = validateScene(base);
      expect(val.ok).toBe(true);
      if (!val.ok) return;
      expect(val.warnings.some((w) => w.code === "PITCH_EXPERIMENTAL")).toBe(true);

      // Sample bearing 0 (t=0), 45 (t=2), 270->-90 (t=4), 170->-170 linear u=0.75 -> -175 (t=7.5),
      // L9 clamped vertical Mercator pose [0,80] z2 -> lat ~11.178° (t=9), pitch 30 (t=10)
      const dirOk = makeTempDir("ts-pose-ok-");
      const ts = parseAtTimestamps("0,2,4,7.5,9,10", 10, val.resolved.id);
      const manifest = await runSnapshot({
        resolved: val.resolved,
        timestamps: ts,
        outDir: dirOk,
        glPolicy: "swiftshader",
      });

      expect(manifest.renderEnv.maplibreVersion).toBe("5.24.2");
      expect(manifest.snapshots).toHaveLength(6);
      expect(manifest.snapshots[0].appliedCamera.bearing).toBeCloseTo(0, 3);
      expect(manifest.snapshots[1].appliedCamera.bearing).toBeCloseTo(45, 3);
      expect(manifest.snapshots[2].appliedCamera.bearing).toBeCloseTo(-90, 3);
      expect(manifest.snapshots[3].seekedCamera.bearing).toBeCloseTo(-175, 3);
      expect(manifest.snapshots[3].appliedCamera.bearing).toBeCloseTo(-175, 3);
      expect(manifest.snapshots[4].seekedCamera.center[1]).toBeCloseTo(11.1784, 2);
      expect(manifest.snapshots[4].appliedCamera.center[1]).toBeCloseTo(11.1784, 2);
      expect(manifest.snapshots[5].appliedCamera.pitch).toBeCloseTo(30, 3);

      // Forced divergence triggers CAMERA_POSE_MISMATCH and writes zero PNGs
      const dirBad = makeTempDir("ts-pose-bad-");
      await expect(
        runSnapshot({
          resolved: val.resolved,
          timestamps: parseAtTimestamps("0", 10, val.resolved.id),
          outDir: dirBad,
          glPolicy: "swiftshader",
          overrideCameraAfterJump: { zoom: 7.0 },
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof TerraStudioError && err.code === "CAMERA_POSE_MISMATCH",
      );
      expect(fs.readdirSync(dirBad)).toEqual([]);
    },
    60_000,
  );

  it(
    "produces byte-identical PNG SHA-256 checksums for fixtures/cyprus-m1.scene.json across forward order, reversed order, and a fresh browser on the same renderEnv",
    async () => {
      const dirFwd = makeTempDir("ts-det-fwd-");
      const dirRev = makeTempDir("ts-det-rev-");

      const ioFwd = captureIo();
      const codeFwd = await runCli(
        [
          "snapshot",
          CYPRUS_M1_PATH,
          "--at",
          "0,2.5,2.65,10",
          "--out",
          dirFwd,
          "--gl",
          "swiftshader",
          "--json",
        ],
        ioFwd.io,
      );
      expect(codeFwd).toBe(0);
      const manifestFwd = JSON.parse(ioFwd.out.join("\n"));

      const ioRev = captureIo();
      const codeRev = await runCli(
        [
          "snapshot",
          CYPRUS_M1_PATH,
          "--at",
          "10,2.65,2.5,0",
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

      expect(manifestFwd.renderEnv).toEqual(manifestRev.renderEnv);

      const mapFwd = new Map(
        manifestFwd.snapshots.map((s: { filename: string; sha256: string }) => [s.filename, s.sha256]),
      );
      const mapRev = new Map(
        manifestRev.snapshots.map((s: { filename: string; sha256: string }) => [s.filename, s.sha256]),
      );
      expect(mapFwd.size).toBe(4);
      expect(mapRev.size).toBe(4);
      for (const [file, hash] of mapFwd.entries()) {
        expect(mapRev.get(file), `SHA-256 mismatch for ${file}`).toBe(hash);
      }
    },
    60_000,
  );
});

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv from "ajv";
import { describe, expect, it } from "vitest";
import {
  CacheWarmSuccessSchema,
  CliErrorEnvelopeSchema,
  createClock,
  createClockCore,
  createSeekableCoreHost,
  ERROR_CATALOG,
  ERROR_CODES,
  getSceneJsonSchema,
  PreviewInfoSchema,
  RenderSuccessSchema,
  SCENE_JSON_SCHEMA_ID,
  SnapshotSuccessSchema,
  TerraStudioError,
  ValidateFailureSchema,
  validateScene,
  ValidateSuccessSchema,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const SCHEMA_FILE = path.join(REPO_ROOT, "schemas", "scene-v0.1.schema.json");
const SPEC_FILE = path.join(REPO_ROOT, "docs", "v0-spec.md");

function loadJson(relPath: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8"));
}

describe("Milestone 4 — JSON Schema, §7.1 parity, frozen envelopes, N2 & adapter contract", () => {
  describe("Published JSON Schema (schemas/scene-v0.1.schema.json)", () => {
    it("is byte-identical to getSceneJsonSchema() (zero schema drift)", () => {
      expect(fs.existsSync(SCHEMA_FILE)).toBe(true);
      const onDisk = fs.readFileSync(SCHEMA_FILE, "utf8");
      const generated = JSON.stringify(getSceneJsonSchema(), null, 2) + "\n";
      expect(onDisk).toBe(generated);

      const parsed = JSON.parse(onDisk) as Record<string, unknown>;
      expect(parsed.$schema).toBe("http://json-schema.org/draft-07/schema#");
      expect(parsed.$id).toBe(SCENE_JSON_SCHEMA_ID);
      expect(parsed.title).toBe("TerraStudio Scene v0.1");
      expect(parsed.additionalProperties).toBe(false);
    });

    it("validates all 3 Cyprus fixtures and valid optional fields via AJV", () => {
      const ajv = new Ajv({ allErrors: true, strict: false });
      const validate = ajv.compile(JSON.parse(fs.readFileSync(SCHEMA_FILE, "utf8")));

      for (const fixture of [
        "fixtures/cyprus-m1.scene.json",
        "fixtures/cyprus-m2.scene.json",
        "fixtures/cyprus-full.scene.json",
      ]) {
        const scene = loadJson(fixture);
        const ok = validate(scene);
        expect(ok, `AJV failed on ${fixture}: ${JSON.stringify(validate.errors)}`).toBe(true);
      }

      // Valid optional fields: cache:<slug>, relative pmtiles, local geojson, RegionRef object
      const extraValid = {
        schemaVersion: "0.1",
        id: "valid-extras",
        canvas: { preset: "16:9", fps: 24, durationSeconds: 5, background: "transparent" },
        theme: "caspian-night",
        tiles: { basemap: "cache:med_v1" },
        camera: {
          keyframes: [{ t: 0, look: { center: [33.2, 35.0], zoom: 7 } }],
        },
        layers: [
          {
            type: "regionHighlight",
            id: "hl-1",
            regions: [{ iso: "CY" }, { alias: "Cyprus", adminLevel: 0 }],
            window: { start: 0, end: 5 },
          },
          {
            type: "trace",
            id: "tr-1",
            window: { start: 0, end: 5 },
            source: { kind: "geojson", path: "./routes/east-med.geojson" },
          },
        ],
      };
      expect(validate(extraValid), JSON.stringify(validate.errors)).toBe(true);
    });

    it("rejects unknown keys, bad colors, bad schemaVersion, URI schemes, and empty RegionRef via AJV", () => {
      const ajv = new Ajv({ allErrors: true, strict: false });
      const validate = ajv.compile(JSON.parse(fs.readFileSync(SCHEMA_FILE, "utf8")));
      const base = loadJson("fixtures/cyprus-full.scene.json") as Record<string, unknown>;
      const clone = () => structuredClone(base) as Record<string, any>;

      // 1. Unknown root key
      const extraRoot = clone();
      extraRoot.unexpectedRoot = true;
      expect(validate(extraRoot)).toBe(false);

      // 2. Unknown nested key in canvas & layer
      const extraCanvas = clone();
      extraCanvas.canvas.bitrate = "10M";
      expect(validate(extraCanvas)).toBe(false);

      const extraLayer = clone();
      extraLayer.layers[0].glow = true;
      expect(validate(extraLayer)).toBe(false);

      // 3. Invalid hex color
      const badColor = clone();
      badColor.layers[0].fill.color = "banana";
      expect(validate(badColor)).toBe(false);

      const shortHex = clone();
      shortHex.layers[0].fill.color = "#12345";
      expect(validate(shortHex)).toBe(false);

      // 4. Unsupported & missing schemaVersion
      const badVersion = clone();
      badVersion.schemaVersion = "0.2";
      expect(validate(badVersion)).toBe(false);

      const missingVersion = clone();
      delete missingVersion.schemaVersion;
      expect(validate(missingVersion)).toBe(false);

      // 5. Invalid SlugId
      const badId = clone();
      badId.id = "bad id with spaces";
      expect(validate(badId)).toBe(false);

      // 6. Disallowed URI schemes in tiles.basemap & trace geojson path
      const httpBasemap = clone();
      httpBasemap.tiles = { basemap: "https://example.com/world.pmtiles" };
      expect(validate(httpBasemap)).toBe(false);

      const badCacheSlug = clone();
      badCacheSlug.tiles = { basemap: "cache:bad slug!" };
      expect(validate(badCacheSlug)).toBe(false);

      const httpGeojson = clone();
      httpGeojson.layers.push({
        type: "trace",
        id: "tr-http",
        window: { start: 0, end: 5 },
        source: { kind: "geojson", path: "https://example.com/route.geojson" },
      });
      expect(validate(httpGeojson)).toBe(false);

      // 7. Empty RegionRef object (needs iso or alias)
      const emptyRegionRef = clone();
      emptyRegionRef.layers[0].regions = [{}];
      expect(validate(emptyRegionRef)).toBe(false);

      // 8. durationSeconds out of bounds
      const zeroDur = clone();
      zeroDur.canvas.durationSeconds = 0;
      expect(validate(zeroDur)).toBe(false);

      const overDur = clone();
      overDur.canvas.durationSeconds = 121;
      expect(validate(overDur)).toBe(false);
    });
  });

  describe("1:1 Error & warning catalog parity with docs/v0-spec.md §7.1", () => {
    it("matches every code in the §7.1 markdown table identically", () => {
      const specText = fs.readFileSync(SPEC_FILE, "utf8");
      const marker = "**Deterministic validation, CLI, and runtime errors**";
      const startIdx = specText.indexOf(marker);
      expect(startIdx).toBeGreaterThan(-1);

      const after = specText.slice(startIdx);
      const lines = after.split("\n");
      const specCodes: string[] = [];
      let inTable = false;
      for (const line of lines) {
        if (line.startsWith("| `")) {
          inTable = true;
          const m = line.match(/^\|\s*`([A-Z0-9_]+)`\s*\|/);
          if (m) specCodes.push(m[1]);
        } else if (inTable && !line.startsWith("|")) {
          break;
        }
      }

      expect(specCodes.length).toBeGreaterThanOrEqual(36);
      const specSet = new Set(specCodes);
      const codeSet = new Set<string>(ERROR_CODES);

      const missingInCode = [...specSet].filter((c) => !codeSet.has(c));
      const extraInCode = [...codeSet].filter((c) => !specSet.has(c));

      expect(missingInCode).toEqual([]);
      expect(extraInCode).toEqual([]);
      expect(ERROR_CODES.length).toBe(specCodes.length);

      // Check severity metadata
      expect(ERROR_CATALOG.PITCH_EXPERIMENTAL.severity).toBe("warning");
      expect(ERROR_CATALOG.CAMERA_HORIZON_EXCEEDS_WORLD.severity).toBe("warning");
      expect(ERROR_CATALOG.USAGE_INVALID.exitCode).toBe(2);
      expect(ERROR_CATALOG.RESOURCE_LOAD_FAILED.severity).toBe("error");
    });
  });

  describe("Frozen CLI --json envelope schemas", () => {
    it("validates real validateScene success & failure envelopes and all CLI command shapes", () => {
      const fullScene = loadJson("fixtures/cyprus-full.scene.json");
      const okRes = validateScene(fullScene);
      expect(okRes.ok).toBe(true);
      if (okRes.ok) {
        expect(() => ValidateSuccessSchema.parse(okRes.summary)).not.toThrow();
        expect(() =>
          ValidateSuccessSchema.parse({ ...okRes.summary, extraField: 123 }),
        ).toThrow();
      }

      const failRes = validateScene({ schemaVersion: "9.9" });
      expect(failRes.ok).toBe(false);
      if (!failRes.ok) {
        expect(() =>
          ValidateFailureSchema.parse({ ok: false, errors: failRes.errors }),
        ).not.toThrow();
        expect(() =>
          CliErrorEnvelopeSchema.parse({ ok: false, errors: failRes.errors }),
        ).not.toThrow();
      }

      const renderEnv = {
        backend: "swiftshader" as const,
        renderer: "SwiftShader",
        chromiumVersion: "161.0.8219.4",
        maplibreVersion: "5.24.2",
      };

      expect(() =>
        SnapshotSuccessSchema.parse({
          ok: true,
          id: "cyprus-eastern-med-10s",
          out: "/tmp/qa",
          renderEnv,
          snapshots: [
            {
              timeSeconds: 0,
              filename: "cyprus-eastern-med-10s@t0.000.png",
              path: "/tmp/qa/cyprus-eastern-med-10s@t0.000.png",
              sha256: "a".repeat(64),
              settleMs: 120.5,
              seekedCamera: { center: [33, 34.8], zoom: 5.4, bearing: 0, pitch: 0 },
              appliedCamera: { center: [33, 34.8], zoom: 5.4, bearing: 0, pitch: 0 },
              callouts: [],
              insets: [],
              attribution: null,
            },
          ],
        }),
      ).not.toThrow();

      expect(() =>
        RenderSuccessSchema.parse({
          ok: true,
          id: "cyprus-eastern-med-10s",
          out: "/tmp/out.mp4",
          codec: "h264",
          frameCount: 300,
          fps: 30,
          width: 1080,
          height: 1920,
          durationSeconds: 10,
          renderEnv,
          ffmpeg: { bin: "ffmpeg", args: ["-y", "/tmp/out.mp4"] },
          settleMs: { p50: 100, p95: 200, max: 300 },
        }),
      ).not.toThrow();

      expect(() =>
        CacheWarmSuccessSchema.parse({
          ok: true,
          id: "cyprus-pmtiles",
          source: "/tmp/src.pmtiles",
          out: "/tmp/warm.pmtiles",
          sampleCount: 31,
          tileCount: 80,
          extractedTileCount: 34,
          minZoom: 5,
          maxZoom: 7,
          bbox: [26.8, 28.2, 39.4, 46.8],
          bytes: 123456,
        }),
      ).not.toThrow();

      expect(() =>
        PreviewInfoSchema.parse({
          ok: true,
          id: "cyprus-eastern-med-10s",
          url: "http://127.0.0.1:4173/",
          host: "127.0.0.1",
          port: 4173,
          preset: "9:16",
          width: 1080,
          height: 1920,
          fps: 30,
          durationSeconds: 10,
          frameCount: 300,
          keyframes: [0, 2.2, 2.5, 3, 5.2, 5.5, 6.8, 7, 9.4, 299 / 30, 10],
        }),
      ).not.toThrow();
    });
  });

  describe("N2: CAMERA_HORIZON_EXCEEDS_WORLD warning on tilted cameras", () => {
    function makePitchScene(zoom: number, pitch: number) {
      return {
        schemaVersion: "0.1",
        id: "pitch-test",
        canvas: { preset: "9:16", fps: 30, durationSeconds: 2, background: "theme" },
        theme: "editorial-dark",
        camera: {
          keyframes: [{ t: 0, look: { center: [33.18, 34.95], zoom, bearing: 0, pitch } }],
        },
        layers: [],
      };
    }

    it("emits CAMERA_HORIZON_EXCEEDS_WORLD at pitch 60 z4.2 and pitch 45 z3.2, and omits it at pitch 60 z4.8 and pitch 0", () => {
      const r1 = validateScene(makePitchScene(4.2, 60));
      expect(r1.ok).toBe(true);
      if (r1.ok) {
        const codes = r1.warnings.map((w) => w.code);
        expect(codes).toContain("PITCH_EXPERIMENTAL");
        expect(codes).toContain("CAMERA_HORIZON_EXCEEDS_WORLD");
        const w = r1.warnings.find((x) => x.code === "CAMERA_HORIZON_EXCEEDS_WORLD");
        expect(w?.path).toBe("camera.keyframes[0].look");
      }

      const r2 = validateScene(makePitchScene(3.2, 45));
      expect(r2.ok).toBe(true);
      if (r2.ok) {
        expect(r2.warnings.map((w) => w.code)).toContain("CAMERA_HORIZON_EXCEEDS_WORLD");
      }

      const r3 = validateScene(makePitchScene(4.8, 60));
      expect(r3.ok).toBe(true);
      if (r3.ok) {
        expect(r3.warnings.map((w) => w.code)).toContain("PITCH_EXPERIMENTAL");
        expect(r3.warnings.map((w) => w.code)).not.toContain("CAMERA_HORIZON_EXCEEDS_WORLD");
      }

      const r4 = validateScene(makePitchScene(2.0, 0));
      expect(r4.ok).toBe(true);
      if (r4.ok) {
        expect(r4.warnings).toEqual([]);
      }
    });

    it("emits CAMERA_HORIZON_EXCEEDS_WORLD for a tilted inset exceeding world bounds", () => {
      const res = validateScene({
        schemaVersion: "0.1",
        id: "inset-horizon",
        canvas: { preset: "9:16", fps: 30, durationSeconds: 2, background: "theme" },
        theme: "editorial-dark",
        camera: {
          keyframes: [{ t: 0, look: { center: [33.18, 34.95], zoom: 6, bearing: 0, pitch: 0 } }],
        },
        layers: [
          {
            type: "inset",
            id: "inset-tilted",
            window: { start: 0, end: 2 },
            frame: { x: 0.08, y: 0.62, width: 0.38, height: 0.22 },
            look: { center: [33.18, 34.95], zoom: 1.5, bearing: 0, pitch: 60 },
          },
        ],
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        const w = res.warnings.find((x) => x.code === "CAMERA_HORIZON_EXCEEDS_WORLD");
        expect(w?.path).toBe("layers[0].look");
      }
    });
  });

  describe("Frozen adapter contract (createClockCore, createSeekableCoreHost) & browser-safe entrypoint", () => {
    it("matches createClock FrameState deepStrictEqual for every sampled frame of cyprus-full", () => {
      const fullScene = loadJson("fixtures/cyprus-full.scene.json");
      const validated = validateScene(fullScene);
      expect(validated.ok).toBe(true);
      if (!validated.ok) return;

      const cliClock = createClock(validated.resolved);
      const adapterClock = createClockCore(validated.resolved);
      const host = createSeekableCoreHost(validated.resolved);

      for (const frameIndex of [0, 75, 128, 165, 210, 285, 299]) {
        const t = frameIndex / validated.resolved.canvas.fps;
        const expected = cliClock.seek(t);
        expect(adapterClock.seek(t)).toEqual(expected);

        const payload = host.seekFrame(frameIndex);
        expect(payload.schemaVersion).toBe("0.1");
        expect(payload.sceneId).toBe("cyprus-eastern-med-10s");
        expect(payload.frameIndex).toBe(frameIndex);
        expect(payload.timeSeconds).toBe(t);
        expect(payload.state).toEqual(expected);
      }

      // End pose seek(durationSeconds)
      expect(host.seek(10).state).toEqual(cliClock.seek(10));

      // Out-of-range and non-integer frame indices throw TIME_OUT_OF_RANGE
      for (const bad of [-1, 1.5, 301, Number.NaN]) {
        expect(() => host.seekFrame(bad)).toThrowError(TerraStudioError);
        try {
          host.seekFrame(bad);
        } catch (err) {
          expect((err as TerraStudioError).code).toBe("TIME_OUT_OF_RANGE");
        }
      }
    });

    it("@terrastudio/core/browser has zero node:* or @terrastudio/data runtime imports", () => {
      const distDir = path.join(REPO_ROOT, "packages", "core", "dist");
      const queue = ["browser.js"];
      const visited = new Set<string>();

      while (queue.length > 0) {
        const rel = queue.pop()!;
        if (visited.has(rel)) continue;
        visited.add(rel);
        const content = fs.readFileSync(path.join(distDir, rel), "utf8");
        expect(content, `${rel} must not import node:*`).not.toMatch(/from\s+["']node:/);
        expect(content, `${rel} must not import @terrastudio/data`).not.toMatch(
          /from\s+["']@terrastudio\/data["']/,
        );
        for (const m of content.matchAll(/from\s+["'](\.[^"']+\.js)["']/g)) {
          const next = path.normalize(path.join(path.dirname(rel), m[1]));
          queue.push(next);
        }
      }
      expect(visited.has("clock-core.js")).toBe(true);
      expect(visited.has("adapter.js")).toBe(true);
      expect(visited.has("keyframes.js")).toBe(true);
    });
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_FIT_PADDING,
  M1_SUPPORTED_LAYER_TYPES,
  M1_SUPPORTED_THEMES,
  PRESET_DIMS,
  resolveFitCamera,
  validateScene,
  viewportMinZoom,
} from "../src/index.js";
import { getRegionMetadataByAdm0A3 } from "@terrastudio/data";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const loadFixture = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "fixtures", name), "utf8"));

const ALL_LAYERS = new Set(["regionHighlight", "trace", "callout", "inset"]);

describe("@terrastudio/core validateScene — Milestone 1 golden error lists", () => {
  it("validates fixtures/cyprus-m1.scene.json cleanly", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.summary.id).toBe("cyprus-eastern-med-10s");
    expect(res.summary.datasetVersion).toBe("natural-earth-10m-admin-0@5.1.1");
    expect(res.summary.frameCount).toBe(300);
    expect(res.summary.basemap).toEqual({
      kind: "bundled-natural-earth",
      attributionRequired: false,
    });
    expect(res.summary.resolvedRegions).toEqual([{ ref: "CY", adm0A3: "CYP", name: "Cyprus" }]);
    expect(res.warnings).toEqual([]);
    expect(res.resolved.camera.keyframes).toHaveLength(4);
    expect(res.resolved.layers).toHaveLength(1);
    expect(res.resolved.regionLayers).toHaveLength(1);
    expect(res.resolved.regionLayers[0].regions).toEqual(["CYP"]);
  });

  it("rejects full §6.9 scene through M1 validate with exactly 3 LAYER_TYPE_UNSUPPORTED at layers[1..3]", () => {
    const raw = loadFixture("cyprus-full.scene.json");
    const res = validateScene(raw, {
      supportedLayerTypes: M1_SUPPORTED_LAYER_TYPES,
      supportedThemes: M1_SUPPORTED_THEMES,
      allowAliases: false,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;

    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "LAYER_TYPE_UNSUPPORTED@layers[1]",
      "LAYER_TYPE_UNSUPPORTED@layers[2]",
      "LAYER_TYPE_UNSUPPORTED@layers[3]",
    ]);
  });

  it("checks schemaVersion before Zod and halts with SCHEMA_VERSION_UNSUPPORTED", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.schemaVersion = "9.9";
    raw.canvas.durationSeconds = 0; // should be suppressed by cascade rule 1
    const res = validateScene(raw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => e.code)).toEqual(["SCHEMA_VERSION_UNSUPPORTED"]);
  });

  it("handles empty keyframes without throwing and emits SCHEMA_INVALID only", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.camera.keyframes = [];
    const res = validateScene(raw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "SCHEMA_INVALID@camera.keyframes",
    ]);
  });

  it("suppresses CAMERA_MISSING_T0 when keyframes[0].t = -1 (TIME_OUT_OF_RANGE only)", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.camera.keyframes[0].t = -1;
    const res = validateScene(raw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "TIME_OUT_OF_RANGE@camera.keyframes[0].t",
    ]);
  });

  it("emits CAMERA_MISSING_T0 only when keyframes[0].t = 1", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.camera.keyframes[0].t = 1;
    const res = validateScene(raw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "CAMERA_MISSING_T0@camera.keyframes[0].t",
    ]);
  });

  it("emits SCHEMA_INVALID only for durationSeconds = 0 (no cascades)", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.canvas.durationSeconds = 0;
    const res = validateScene(raw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "SCHEMA_INVALID@canvas.durationSeconds",
    ]);
  });

  it("emits DURATION_TOO_SHORT only for durationSeconds = 0.01 @ 30fps (no cascades)", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.canvas.durationSeconds = 0.01;
    const res = validateScene(raw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "DURATION_TOO_SHORT@canvas.durationSeconds",
    ]);
  });

  it("emits CAMERA_ZOOM_OUT_OF_RANGE only for zoom = 23 and zoom = 0 on 9:16", () => {
    for (const badZoom of [23, 0, 1.9]) {
      const raw = loadFixture("cyprus-m1.scene.json");
      raw.camera.keyframes[0].look.zoom = badZoom;
      const res = validateScene(raw);
      expect(res.ok).toBe(false);
      if (res.ok) continue;
      expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
        "CAMERA_ZOOM_OUT_OF_RANGE@camera.keyframes[0].look.zoom",
      ]);
    }
  });

  it("emits TIME_OUT_OF_RANGE only for window.start = -1", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.layers[0].window.start = -1;
    const res = validateScene(raw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "TIME_OUT_OF_RANGE@layers[0].window",
    ]);
  });

  it("emits INSET_FRAME_OVERFLOW only for frame.x = 1.2 (full schema check)", () => {
    const raw = loadFixture("cyprus-full.scene.json");
    raw.layers[3].frame.x = 1.2;
    const res = validateScene(raw, { supportedLayerTypes: ALL_LAYERS, allowAliases: true });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "INSET_FRAME_OVERFLOW@layers[3].frame",
    ]);
  });

  it("emits TRACE_DRAW_DURATION_EXCEEDS_WINDOW only when drawDuration > window (full schema check)", () => {
    const raw = loadFixture("cyprus-full.scene.json");
    raw.layers[1].drawDuration = 8;
    const res = validateScene(raw, { supportedLayerTypes: ALL_LAYERS, allowAliases: true });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "TRACE_DRAW_DURATION_EXCEEDS_WINDOW@layers[1].drawDuration",
    ]);
  });

  it("rejects non-finite numbers (Infinity) and invalid hex colors with SCHEMA_INVALID", () => {
    const r1 = loadFixture("cyprus-m1.scene.json");
    r1.layers[0].fadeIn = Infinity;
    const res1 = validateScene(r1);
    expect(res1.ok).toBe(false);
    if (!res1.ok) {
      expect(res1.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
        "SCHEMA_INVALID@layers[0].fadeIn",
      ]);
    }

    const r2 = loadFixture("cyprus-m1.scene.json");
    r2.layers[0].fill.color = "banana";
    const res2 = validateScene(r2);
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
        "SCHEMA_INVALID@layers[0].fill.color",
      ]);
    }

    const r3 = loadFixture("cyprus-m1.scene.json");
    r3.tiles = { basemap: "https://example.com/map.pmtiles" };
    const res3 = validateScene(r3);
    expect(res3.ok).toBe(false);
    if (!res3.ok) {
      expect(res3.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
        "SCHEMA_INVALID@tiles.basemap",
      ]);
    }
  });

  it("rejects antimeridian regions (US) and wide >180° fits (BR+JP) with FIT_ANTIMERIDIAN", () => {
    for (const regions of [["US"], ["BR", "JP"]]) {
      const raw = loadFixture("cyprus-m1.scene.json");
      raw.camera.keyframes[1].look.fit.regions = regions;
      const res = validateScene(raw);
      expect(res.ok).toBe(false);
      if (res.ok) continue;
      expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
        "FIT_ANTIMERIDIAN@camera.keyframes[1].look.fit",
      ]);
    }
  });

  it("rejects fit padding >= viewport with FIT_PADDING_EXCEEDS_VIEWPORT", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.camera.keyframes[1].look.fit.padding = { top: 200, right: 540, bottom: 200, left: 540 };
    const res = validateScene(raw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "FIT_PADDING_EXCEEDS_VIEWPORT@camera.keyframes[1].look.fit",
    ]);
  });

  it("rejects unknown ISO with REGION_UNKNOWN and suppresses FIT_* cascades (rule 6)", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.camera.keyframes[1].look.fit.regions = ["ZZ"];
    raw.camera.keyframes[1].look.fit.padding = 9999; // suppressed by rule 6
    const res = validateScene(raw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "REGION_UNKNOWN@camera.keyframes[1].look.fit.regions[0]",
    ]);
  });

  it("rejects adminLevel: 1 with REGION_ADMIN_LEVEL_UNSUPPORTED", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.layers[0].regions = [{ iso: "CY", adminLevel: 1 }];
    const res = validateScene(raw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "REGION_ADMIN_LEVEL_UNSUPPORTED@layers[0].regions[0]",
    ]);
  });

  it("resolves FR and NO via _eh codes and deduplicates duplicate region refs in a highlight layer", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.layers[0].regions = ["FR", "fra", "NO", "nor", "CY", "CYP"];
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.resolved.regionLayers[0].regions).toEqual(["FRA", "NOR", "CYP"]);
  });

  it("emits PITCH_EXPERIMENTAL warning for non-zero pitch while still validating", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.camera.keyframes[0].look.pitch = 30;
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.warnings.map((w) => w.code)).toEqual(["PITCH_EXPERIMENTAL"]);
  });

  it("computes viewport-aware fit math with asymmetric padding offset and rotated 4-corner bbox", () => {
    const cyp = getRegionMetadataByAdm0A3("CYP")!;
    const mainFit = resolveFitCamera({
      regions: [cyp],
      defaultPadding: DEFAULT_FIT_PADDING["9:16"],
      maxZoom: 8.5,
      bearing: 0,
      pitch: 0,
      viewportWidth: PRESET_DIMS["9:16"].width,
      viewportHeight: PRESET_DIMS["9:16"].height,
    });
    expect(mainFit.ok).toBe(true);
    if (!mainFit.ok) return;
    expect(mainFit.pose.zoom).toBeGreaterThan(viewportMinZoom(1920));
    expect(mainFit.pose.zoom).toBeLessThanOrEqual(8.5);

    // Inset viewport (411x423, 24px padding) must produce a lower zoom than main 1080x1920
    const insetFit = resolveFitCamera({
      regions: [cyp],
      padding: 24,
      defaultPadding: { top: 24, right: 24, bottom: 24, left: 24 },
      maxZoom: 9,
      bearing: 0,
      pitch: 0,
      viewportWidth: 411,
      viewportHeight: 423,
    });
    expect(insetFit.ok).toBe(true);
    if (!insetFit.ok) return;
    expect(insetFit.pose.zoom).toBeLessThan(mainFit.pose.zoom);

    // Wide east-west CYP rotated 45° in tall portrait 9:16 fits narrower horizontally -> slightly higher zoom;
    // in wide landscape 16:9 (1632x840) it grows taller vertically -> lower zoom than north-up
    const rotPortrait = resolveFitCamera({
      regions: [cyp],
      defaultPadding: DEFAULT_FIT_PADDING["9:16"],
      maxZoom: 12,
      bearing: 45,
      pitch: 0,
      viewportWidth: 1080,
      viewportHeight: 1920,
    });
    const northPortrait = resolveFitCamera({
      regions: [cyp],
      defaultPadding: DEFAULT_FIT_PADDING["9:16"],
      maxZoom: 12,
      bearing: 0,
      pitch: 0,
      viewportWidth: 1080,
      viewportHeight: 1920,
    });
    expect(rotPortrait.ok && northPortrait.ok).toBe(true);
    if (rotPortrait.ok && northPortrait.ok) {
      expect(rotPortrait.pose.zoom).toBeGreaterThan(northPortrait.pose.zoom);
      expect(rotPortrait.pose.bearing).toBe(45);
    }

    const rotLandscape = resolveFitCamera({
      regions: [cyp],
      defaultPadding: DEFAULT_FIT_PADDING["16:9"],
      maxZoom: 12,
      bearing: 45,
      pitch: 0,
      viewportWidth: 1920,
      viewportHeight: 1080,
    });
    const northLandscape = resolveFitCamera({
      regions: [cyp],
      defaultPadding: DEFAULT_FIT_PADDING["16:9"],
      maxZoom: 12,
      bearing: 0,
      pitch: 0,
      viewportWidth: 1920,
      viewportHeight: 1080,
    });
    expect(rotLandscape.ok && northLandscape.ok).toBe(true);
    if (rotLandscape.ok && northLandscape.ok) {
      expect(rotLandscape.pose.zoom).toBeLessThan(northLandscape.pose.zoom);
    }
  });

  it("M1: rejects tiles.basemap under M1 options with BASEMAP_UNSUPPORTED", () => {
    const raw = loadFixture("cyprus-m1.scene.json");
    raw.tiles = { basemap: "./local-extract.pmtiles" };
    const res = validateScene(raw, { allowExternalBasemap: false });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "BASEMAP_UNSUPPORTED@tiles.basemap",
    ]);
  });

  it("M2: rejects non-editorial-dark themes under M1 options with THEME_UNSUPPORTED", () => {
    for (const theme of ["editorial-light", "caspian-night"]) {
      const raw = loadFixture("cyprus-m1.scene.json");
      raw.theme = theme;
      const res = validateScene(raw, {
        supportedLayerTypes: M1_SUPPORTED_LAYER_TYPES,
        supportedThemes: M1_SUPPORTED_THEMES,
      });
      expect(res.ok).toBe(false);
      if (res.ok) continue;
      expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
        "THEME_UNSUPPORTED@theme",
      ]);
    }
  });

  it("M3: preserves independent sibling errors across camera, layers, and unsupported layers (all 4 repros)", () => {
    // Repro 1: zoom=23 + regions=["XX"]
    {
      const raw = loadFixture("cyprus-m1.scene.json");
      raw.camera.keyframes[0].look.zoom = 23;
      raw.layers[0].regions = ["XX"];
      const res = validateScene(raw);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
          "CAMERA_ZOOM_OUT_OF_RANGE@camera.keyframes[0].look.zoom",
          "REGION_UNKNOWN@layers[0].regions[0]",
        ]);
      }
    }

    // Repro 2: keyframes[2].t=2.5 + regions=["XX"]
    {
      const raw = loadFixture("cyprus-m1.scene.json");
      raw.camera.keyframes[2].t = 2.5;
      raw.layers[0].regions = ["XX"];
      const res = validateScene(raw);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
          "CAMERA_TIME_ORDER@camera.keyframes[2].t",
          "REGION_UNKNOWN@layers[0].regions[0]",
        ]);
      }
    }

    // Repro 3: unsupported inset (or M1 trace) with unknown key + layers[0].regions=["XX"]
    {
      const raw = loadFixture("cyprus-m1.scene.json");
      raw.layers[0].regions = ["XX"];
      raw.layers.push({
        type: "trace",
        id: "bad-trace",
        unknownKey: true,
        window: { start: 3, end: 10 },
        source: { kind: "regionBorder", region: "CY" },
      });
      const res = validateScene(raw, {
        supportedLayerTypes: M1_SUPPORTED_LAYER_TYPES,
        supportedThemes: M1_SUPPORTED_THEMES,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
          "REGION_UNKNOWN@layers[0].regions[0]",
          "LAYER_TYPE_UNSUPPORTED@layers[1]",
        ]);
      }
    }

    // Repro 4: fill.color="#12" + layers[0].regions=["XX"]
    {
      const raw = loadFixture("cyprus-m1.scene.json");
      raw.layers[0].fill.color = "#12";
      raw.layers[0].regions = ["XX"];
      const res = validateScene(raw);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
          "SCHEMA_INVALID@layers[0].fill.color",
          "REGION_UNKNOWN@layers[0].regions[0]",
        ]);
      }
    }
  });

  it("L1 & L2: missing schemaVersion emits SCHEMA_INVALID; root-level errors omit path instead of empty string", () => {
    // Missing schemaVersion
    const missingVer = loadFixture("cyprus-m1.scene.json");
    delete missingVer.schemaVersion;
    const rMissing = validateScene(missingVer);
    expect(rMissing.ok).toBe(false);
    if (!rMissing.ok) {
      expect(rMissing.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
        "SCHEMA_INVALID@schemaVersion",
      ]);
    }

    // Non-object root omits path
    for (const rootVal of [null, []]) {
      const rRoot = validateScene(rootVal);
      expect(rRoot.ok).toBe(false);
      if (!rRoot.ok) {
        expect(rRoot.errors[0].code).toBe("SCHEMA_INVALID");
        expect(rRoot.errors[0].path).toBeUndefined();
      }
    }

    // Unknown root key omits path
    const unknownKey = loadFixture("cyprus-m1.scene.json");
    unknownKey.extraRootField = 123;
    const rExtra = validateScene(unknownKey);
    expect(rExtra.ok).toBe(false);
    if (!rExtra.ok) {
      expect(rExtra.errors).toHaveLength(1);
      expect(rExtra.errors[0].code).toBe("SCHEMA_INVALID");
      expect(rExtra.errors[0].path).toBeUndefined();
    }
  });

  it("L3: verifies bundled fonts/glyphs/basemap exist on disk during validate, emitting TILESET_MISSING when absent", () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-empty-assets-"));
    try {
      const raw = loadFixture("cyprus-m1.scene.json");
      const res = validateScene(raw, { bundledAssetsDir: emptyDir });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.map((e) => e.code)).toEqual(["TILESET_MISSING"]);
      }
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});

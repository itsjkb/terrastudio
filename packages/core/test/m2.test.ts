import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadRegionIndex } from "@terrastudio/data";
import { describe, expect, it } from "vitest";
import {
  computeKeyframes,
  createClock,
  lngLatToMercator,
  M2_SUPPORTED_LAYER_TYPES,
  precomputeTraceLines,
  resolveRegionRef,
  sliceTraceGeometry,
  THEME_TRACE_DEFAULTS,
  validateScene,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const loadFixture = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "fixtures", name), "utf8"));

function measureMercatorLength(coordsList: number[][][]): number {
  let total = 0;
  for (const part of coordsList) {
    for (let i = 1; i < part.length; i++) {
      const a = lngLatToMercator([part[i - 1][0], part[i - 1][1]]);
      const b = lngLatToMercator([part[i][0], part[i][1]]);
      total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
  }
  return total;
}

describe("@terrastudio/core — Milestone 2 aliases, traces, callouts, themes, 16:9 & keyframes", () => {
  it("validates fixtures/cyprus-m2.scene.json cleanly with highlight, trace, and callout", () => {
    const raw = loadFixture("cyprus-m2.scene.json");
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.resolved.layers.map((l) => `${l.type}:${l.id}`)).toEqual([
      "regionHighlight:highlight-cy",
      "trace:trace-cy-border",
      "callout:pin-cyprus",
    ]);
    expect(res.resolved.regionLayers).toHaveLength(1);
    expect(res.resolved.traceLayers).toHaveLength(1);
    expect(res.resolved.calloutLayers).toHaveLength(1);
    expect(res.resolved.calloutRegionCodes).toEqual(["CYP"]);

    // Verify indexed CY labelPoint
    const callout = res.resolved.calloutLayers[0];
    expect(callout.regionCode).toBe("CYP");
    expect(callout.anchor[0]).toBeCloseTo(33.084182, 5);
    expect(callout.anchor[1]).toBeCloseTo(34.913329, 5);
    expect(callout.fadeIn).toBe(0.2);
    expect(callout.fadeOut).toBe(0.2);

    // Verify trace theme defaults & multi-part CYP exterior rings
    const trace = res.resolved.traceLayers[0];
    expect(trace.stroke.color).toBe("#FFE49C");
    expect(trace.stroke.width).toBe(3.5);
    expect(trace.drawDuration).toBe(2.5);
    expect(trace.easing).toBe("easeInOut");
    expect(trace.geometry.parts.length).toBeGreaterThanOrEqual(1);
    expect(trace.geometry.totalLength).toBeGreaterThan(0);
  });

  it("running fixtures/cyprus-full.scene.json through M2 validate options emits ONLY LAYER_TYPE_UNSUPPORTED@layers[3]", () => {
    const raw = loadFixture("cyprus-full.scene.json");
    const res = validateScene(raw, { supportedLayerTypes: M2_SUPPORTED_LAYER_TYPES });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "LAYER_TYPE_UNSUPPORTED@layers[3]",
    ]);
  });

  it("N1: records unsupported layer id in seenIds so a later supported layer with the same id emits DUPLICATE_LAYER_ID", () => {
    const raw = loadFixture("cyprus-m2.scene.json");
    raw.layers = [
      {
        type: "inset",
        id: "dup-id",
        window: { start: 0, end: 5 },
        frame: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 },
        look: { center: [33, 35], zoom: 6 },
      },
      {
        ...raw.layers[0],
        id: "dup-id",
      },
    ];
    const res = validateScene(raw, { supportedLayerTypes: M2_SUPPORTED_LAYER_TYPES });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "LAYER_TYPE_UNSUPPORTED@layers[0]",
      "DUPLICATE_LAYER_ID@layers[1].id",
    ]);
  });

  it("resolves exact aliases case-insensitively ('Cyprus' === 'CY', USA, UK, FR, NO) with zero fuzzy match & REGION_AMBIGUOUS", () => {
    const index = loadRegionIndex();

    const rCy = resolveRegionRef("CY", index);
    const rCyprus = resolveRegionRef("Cyprus", index);
    const rCyprusLower = resolveRegionRef("cyprus", index);
    const rCyprusObj = resolveRegionRef({ alias: "Republic of Cyprus" }, index);
    expect(rCy.ok && rCyprus.ok && rCyprusLower.ok && rCyprusObj.ok).toBe(true);
    if (rCy.ok && rCyprus.ok && rCyprusLower.ok && rCyprusObj.ok) {
      expect(rCyprus.region.adm0A3).toBe("CYP");
      expect(rCyprus.region).toBe(rCy.region);
      expect(rCyprusLower.region).toBe(rCy.region);
      expect(rCyprusObj.region).toBe(rCy.region);
    }

    for (const [ref, expected] of [
      ["United States", "USA"],
      ["USA", "USA"],
      ["United Kingdom", "GBR"],
      ["UK", "GBR"],
      ["FR", "FRA"],
      ["France", "FRA"],
      ["NO", "NOR"],
      ["Norway", "NOR"],
    ] as const) {
      const r = resolveRegionRef(ref, index);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.region.adm0A3).toBe(expected);
    }

    // Ambiguous aliases -> REGION_AMBIGUOUS
    for (const ambig of ["Congo", "Korea", "Virgin Islands"]) {
      const r = resolveRegionRef(ambig, index);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("REGION_AMBIGUOUS");
    }

    // Zero fuzzy matching -> REGION_UNKNOWN
    for (const typo of ["Cyrpus", "Cypru", "Untied States"]) {
      const r = resolveRegionRef(typo, index);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("REGION_UNKNOWN");
    }

    // End-to-end alias resolution inside a validated scene
    const raw = loadFixture("cyprus-m2.scene.json");
    raw.layers[0].regions = ["Cyprus"];
    raw.layers[1].source.region = "Cyprus";
    raw.layers[2].anchor.region = "Cyprus";
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.resolved.regionLayers[0].regions).toEqual(["CYP"]);
    expect(res.resolved.traceLayers[0].regionCode).toBe("CYP");
    expect(res.resolved.calloutLayers[0].regionCode).toBe("CYP");
    expect(res.resolved.calloutRegionCodes).toEqual(["CYP"]);
  });

  it("rejects trace drawDuration > window length with TRACE_DRAW_DURATION_EXCEEDS_WINDOW", () => {
    const raw = loadFixture("cyprus-m2.scene.json");
    raw.layers[1].drawDuration = 7.1; // window is [3, 10] -> length 7.0
    const res = validateScene(raw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      "TRACE_DRAW_DURATION_EXCEEDS_WINDOW@layers[1].drawDuration",
    ]);
  });

  it("validates route & scene-relative geojson traces and rejects bad geojson with GEOJSON_INVALID", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-m2-geojson-"));
    try {
      const scenePath = path.join(tmpDir, "test.scene.json");

      // Valid LineString, MultiLineString, Feature, FeatureCollection
      fs.writeFileSync(
        path.join(tmpDir, "line.geojson"),
        JSON.stringify({
          type: "LineString",
          coordinates: [
            [32.5, 34.7],
            [33.5, 35.1],
          ],
        }),
      );
      fs.writeFileSync(
        path.join(tmpDir, "fc.geojson"),
        JSON.stringify({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              properties: {},
              geometry: {
                type: "MultiLineString",
                coordinates: [
                  [
                    [32.5, 34.7],
                    [33.0, 34.9],
                  ],
                  [
                    [33.2, 34.9],
                    [33.8, 35.1],
                  ],
                ],
              },
            },
          ],
        }),
      );
      fs.writeFileSync(
        path.join(tmpDir, "poly.geojson"),
        JSON.stringify({
          type: "Polygon",
          coordinates: [
            [
              [32, 34],
              [33, 34],
              [33, 35],
              [32, 34],
            ],
          ],
        }),
      );
      fs.writeFileSync(path.join(tmpDir, "bad.geojson"), "{not valid json");
      fs.writeFileSync(
        path.join(tmpDir, "empty-fc.geojson"),
        JSON.stringify({ type: "FeatureCollection", features: [] }),
      );

      // Valid route + LineString + FeatureCollection
      const okScene = loadFixture("cyprus-m2.scene.json");
      okScene.layers = [
        {
          type: "trace",
          id: "tr-route",
          window: { start: 1, end: 5 },
          source: {
            kind: "route",
            coordinates: [
              [32.4, 34.7],
              [33.1, 34.9],
              [33.9, 35.1],
            ],
          },
        },
        {
          type: "trace",
          id: "tr-line",
          window: { start: 2, end: 6 },
          source: { kind: "geojson", path: "./line.geojson" },
        },
        {
          type: "trace",
          id: "tr-fc",
          window: { start: 3, end: 7 },
          source: { kind: "geojson", path: "./fc.geojson" },
        },
      ];
      const okRes = validateScene(okScene, { scenePath });
      expect(okRes.ok).toBe(true);
      if (okRes.ok) {
        expect(okRes.resolved.traceLayers).toHaveLength(3);
        expect(okRes.resolved.traceLayers[0].easing).toBe("linear");
        expect(okRes.resolved.traceLayers[0].drawDuration).toBe(4);
        expect(okRes.resolved.traceLayers[2].geometry.parts).toHaveLength(2);
      }

      // Bad GeoJSON files -> GEOJSON_INVALID
      for (const badFile of ["./missing.geojson", "./poly.geojson", "./bad.geojson", "./empty-fc.geojson"]) {
        const s = loadFixture("cyprus-m2.scene.json");
        s.layers[1].source = { kind: "geojson", path: badFile };
        const r = validateScene(s, { scenePath });
        expect(r.ok).toBe(false);
        if (!r.ok) {
          expect(r.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
            "GEOJSON_INVALID@layers[1].source.path",
          ]);
        }
      }

      // URI scheme -> SCHEMA_INVALID (no GEOJSON_INVALID cascade)
      const uriScene = loadFixture("cyprus-m2.scene.json");
      uriScene.layers[1].source = { kind: "geojson", path: "https://example.com/line.geojson" };
      const uriRes = validateScene(uriScene, { scenePath });
      expect(uriRes.ok).toBe(false);
      if (!uriRes.ok) {
        expect(uriRes.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
          "SCHEMA_INVALID@layers[1].source.path",
        ]);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("validates all 3 editorial themes and 16:9 landscape preset with default 96/144/144/144 fit padding", () => {
    for (const theme of ["editorial-light", "editorial-dark", "caspian-night"] as const) {
      const raw = loadFixture("cyprus-m2.scene.json");
      raw.theme = theme;
      raw.canvas.preset = "16:9";
      delete raw.camera.keyframes[1].look.fit.padding;
      delete raw.camera.keyframes[2].look.fit.padding;

      const res = validateScene(raw);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;

      expect(res.resolved.canvas.width).toBe(1920);
      expect(res.resolved.canvas.height).toBe(1080);
      expect(res.resolved.traceLayers[0].stroke.color).toBe(THEME_TRACE_DEFAULTS[theme].color);
      expect(res.resolved.traceLayers[0].stroke.width).toBe(3.5);
    }

    // tiles.basemap rejected under M2 options (allowExternalBasemap: false) with BASEMAP_UNSUPPORTED
    const withPm = loadFixture("cyprus-m2.scene.json");
    withPm.tiles = { basemap: "./extract.pmtiles" };
    const rPm = validateScene(withPm, { allowExternalBasemap: false });
    expect(rPm.ok).toBe(false);
    if (!rPm.ok) {
      expect(rPm.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
        "BASEMAP_UNSUPPORTED@tiles.basemap",
      ]);
    }
  });

  it("evaluates ClockCore trace progress, cumulative-length slicing, hold, fadeOut without retraction, and half-open windows", () => {
    const raw = loadFixture("cyprus-m2.scene.json");
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const totalLen = res.resolved.traceLayers[0].geometry.totalLength;
    const clock = createClock(res.resolved);

    // Before window (t=2.5)
    const sBefore = clock.seek(2.5).traces[0];
    expect(sBefore.visible).toBe(false);
    expect(sBefore.progress).toBe(0);
    expect(sBefore.opacity).toBe(0);
    expect(sBefore.geometry.coordinates).toEqual([]);

    // Window start (t=3.0): progress=0, empty geometry (zero stray dot)
    const sStart = clock.seek(3.0).traces[0];
    expect(sStart.visible).toBe(false);
    expect(sStart.progress).toBe(0);
    expect(sStart.geometry.coordinates).toEqual([]);

    // Quarter draw (t=3.625, u=0.25, easeInOut -> 4*0.25^3 = 0.0625)
    const sQuarter = clock.seek(3.625).traces[0];
    expect(sQuarter.visible).toBe(true);
    expect(sQuarter.progress).toBeCloseTo(0.0625, 10);
    expect(measureMercatorLength(sQuarter.geometry.coordinates) / totalLen).toBeCloseTo(0.0625, 6);

    // Midpoint (t=4.25, u=0.5, easeInOut -> 0.5)
    const sMid = clock.seek(4.25).traces[0];
    expect(sMid.visible).toBe(true);
    expect(sMid.progress).toBeCloseTo(0.5, 10);
    expect(measureMercatorLength(sMid.geometry.coordinates) / totalLen).toBeCloseTo(0.5, 6);

    // Draw completion (t=5.5 -> 100%)
    const sDone = clock.seek(5.5).traces[0];
    expect(sDone.visible).toBe(true);
    expect(sDone.progress).toBe(1);
    expect(measureMercatorLength(sDone.geometry.coordinates) / totalLen).toBeCloseTo(1, 6);

    // Hold through t=10.0 (fadeOut=0, end === durationSeconds closed)
    const sEnd = clock.seek(10.0).traces[0];
    expect(sEnd.visible).toBe(true);
    expect(sEnd.progress).toBe(1);
    expect(sEnd.opacity).toBe(1);
    expect(sEnd.geometry.coordinates).toEqual(sDone.geometry.coordinates);

    // Half-open [3, 6) at t=6.0 -> hidden, progress=0, empty geometry
    const halfOpenScene = loadFixture("cyprus-m2.scene.json");
    halfOpenScene.layers = [
      {
        type: "trace",
        id: "tr-half",
        window: { start: 3, end: 6 },
        source: { kind: "regionBorder", region: "CY" },
      },
      {
        type: "trace",
        id: "tr-fade",
        window: { start: 1, end: 5 },
        drawDuration: 2,
        fadeOut: 1,
        stroke: { color: "#FFE49C80" }, // AA = 128/255
        source: {
          kind: "route",
          coordinates: [
            [32.0, 34.5],
            [34.0, 34.5],
          ],
        },
      },
      {
        type: "trace",
        id: "tr-instant",
        window: { start: 2, end: 4 },
        drawDuration: 0,
        source: {
          kind: "route",
          coordinates: [
            [32.0, 34.5],
            [34.0, 34.5],
          ],
        },
      },
    ];
    const r2 = validateScene(halfOpenScene);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    const c2 = createClock(r2.resolved);

    // Half-open end at t=6.0 -> hidden
    const t6 = c2.seek(6.0).traces[0];
    expect(t6.visible).toBe(false);
    expect(t6.progress).toBe(0);
    expect(t6.opacity).toBe(0);
    expect(t6.geometry.coordinates).toEqual([]);

    // fadeOut fades stroke opacity without retracting drawn path; #RRGGBBAA multiplies alpha
    const tFadeMid = c2.seek(4.5).traces[1];
    expect(tFadeMid.visible).toBe(true);
    expect(tFadeMid.progress).toBe(1);
    expect(tFadeMid.opacity).toBeCloseTo(0.5, 10);
    expect(tFadeMid.stroke.color).toBe("#FFE49C");
    expect(tFadeMid.stroke.opacity).toBeCloseTo((128 / 255) * 0.5, 10);
    expect(tFadeMid.geometry.coordinates[0]).toEqual([
      [32.0, 34.5],
      [34.0, 34.5],
    ]);

    // drawDuration = 0 -> instant 100% at window.start
    const tInst = c2.seek(2.0).traces[2];
    expect(tInst.visible).toBe(true);
    expect(tInst.progress).toBe(1);
    expect(tInst.geometry.coordinates).toHaveLength(1);
  });

  it("slices multi-part geometries sequentially without connecting disjoint rings", () => {
    const geom = precomputeTraceLines([
      [
        [0, 0],
        [10, 0],
      ],
      [
        [20, 0],
        [30, 0],
      ],
    ]);
    // At 25%: only part 1 halfway (no part 2, no jump between x=10 and x=20)
    const q = sliceTraceGeometry(geom, 0.25);
    expect(q.coordinates).toHaveLength(1);
    expect(q.coordinates[0][0][0]).toBeCloseTo(0, 6);
    expect(q.coordinates[0][1][0]).toBeCloseTo(5, 6);

    // At 75%: full part 1 + half of part 2 as 2 separate LineStrings
    const tq = sliceTraceGeometry(geom, 0.75);
    expect(tq.coordinates).toHaveLength(2);
    expect(tq.coordinates[0]).toEqual([
      [0, 0],
      [10, 0],
    ]);
    expect(tq.coordinates[1][0][0]).toBeCloseTo(20, 6);
    expect(tq.coordinates[1][1][0]).toBeCloseTo(25, 6);
  });

  it("evaluates ClockCore callout fades, half-open exit, and lngLat/centroid/labelPoint anchors", () => {
    const raw = loadFixture("cyprus-m2.scene.json");
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const clock = createClock(res.resolved);
    expect(clock.seek(5.19).callouts[0].visible).toBe(false);
    expect(clock.seek(5.2).callouts[0].opacity).toBe(0);
    expect(clock.seek(5.3).callouts[0].opacity).toBeCloseTo(0.5, 10);
    expect(clock.seek(5.4).callouts[0].opacity).toBeCloseTo(1, 10);
    expect(clock.seek(9.2).callouts[0].opacity).toBeCloseTo(1, 10);
    expect(clock.seek(9.3).callouts[0].opacity).toBeCloseTo(0.5, 10);
    expect(clock.seek(9.4).callouts[0].visible).toBe(false);
    expect(clock.seek(9.4).callouts[0].opacity).toBe(0);

    // Geographic layer order preserved in FrameState
    expect(clock.seek(5.5).geographicLayerOrder).toEqual([
      { type: "regionHighlight", id: "highlight-cy" },
      { type: "trace", id: "trace-cy-border" },
    ]);

    // Explicit lngLat and centroid callouts
    const custom = loadFixture("cyprus-m2.scene.json");
    custom.layers = [
      {
        type: "callout",
        id: "pin-ll",
        window: { start: 0, end: 5 },
        anchor: { lngLat: [33.5, 35.0] },
        title: "Point",
      },
      {
        type: "callout",
        id: "pin-centroid",
        window: { start: 0, end: 5 },
        anchor: { region: "CY", at: "centroid" },
        title: "Centroid",
        placement: "below",
      },
    ];
    const rCustom = validateScene(custom);
    expect(rCustom.ok).toBe(true);
    if (!rCustom.ok) return;
    expect(rCustom.resolved.calloutRegionCodes).toEqual(["CYP"]);
    const cCustom = createClock(rCustom.resolved);
    const f = cCustom.seek(2.5);
    expect(f.callouts[0].anchor).toEqual([33.5, 35.0]);
    expect(f.callouts[0].regionCode).toBeUndefined();
    expect(f.callouts[0].placement).toBe("above");
    expect(f.callouts[1].regionCode).toBe("CYP");
    expect(f.callouts[1].placement).toBe("below");
  });

  it("computes deterministic --keyframes set and deduplicates colliding filenames preferring frame-aligned times", () => {
    const raw = loadFixture("cyprus-m2.scene.json");
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const kfs = computeKeyframes(res.resolved);
    expect(kfs.map((k) => k.formattedSeconds)).toEqual([
      "0.000",
      "2.200",
      "2.500",
      "3.000",
      "5.200",
      "5.500",
      "7.000",
      "9.400",
      "9.967",
      "10.000",
    ]);
    // Exact float recorded for last encoded frame 299/30
    const lastEncoded = kfs.find((k) => k.formattedSeconds === "9.967")!;
    expect(lastEncoded.timeSeconds).toBeCloseTo(299 / 30, 12);
    expect(lastEncoded.frameAligned).toBe(true);

    // Collision test (M2 follow-up #1): authored layer edge at 9.9666 formats to 9.967 AND precedes 299/30
    // (9.966666...); computeKeyframes must collide on @t9.967 and prefer frame-aligned 299/30 over 9.9666
    expect((9.9666).toFixed(3)).toBe("9.967");
    expect(9.9666).toBeLessThan(299 / 30);
    const colliding = loadFixture("cyprus-m2.scene.json");
    colliding.layers[2].window.end = 9.9666;
    const rCol = validateScene(colliding);
    expect(rCol.ok).toBe(true);
    if (!rCol.ok) return;
    const kfsCol = computeKeyframes(rCol.resolved);
    const matches9967 = kfsCol.filter((k) => k.formattedSeconds === "9.967");
    expect(matches9967).toHaveLength(1);
    expect(matches9967[0].timeSeconds).toBeCloseTo(299 / 30, 12);
    expect(matches9967[0].frameAligned).toBe(true);
  });
});

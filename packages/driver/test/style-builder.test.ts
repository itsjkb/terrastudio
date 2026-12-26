import { readFileSync } from "node:fs";
import type { FeatureCollection, MultiPolygon, Polygon } from "geojson";
import { describe, expect, it, vi } from "vitest";
import { createClock, validateScene, type RegionLayerState } from "@terrastudio/core";
import { getRegionGeometry, pointInGeometry } from "@terrastudio/data";
import {
  applyRegionPaint,
  buildStyle,
  EDITORIAL_DARK_THEME,
  type StyleOptions,
} from "../src/style-builder.js";

const highlight = EDITORIAL_DARK_THEME.highlight;
const region: RegionLayerState = {
  id: "highlight-cy",
  regions: ["CYP"],
  visible: true,
  opacity: 1,
  dim: { ...highlight.dim, enabled: true },
  fill: highlight.fill,
  stroke: highlight.stroke,
};
const labels: FeatureCollection = { type: "FeatureCollection", features: [] };
const layer = {
  id: region.id,
  window: { start: 2.2, end: 10 },
  stroke: { color: highlight.stroke.color, baseOpacity: 1, width: highlight.stroke.width },
};
const options: StyleOptions = {
  theme: "editorial-dark",
  background: "theme",
  glyphs: "http://127.0.0.1:8000/glyphs/{fontstack}/{range}.pbf",
  land: "/land.geojson",
  boundaries: "/boundaries.geojson",
  labels,
  regionLayers: [layer],
  regions: [region],
  traceLayers: [],
  traces: [],
  calloutRegionCodes: [],
  geographicLayerOrder: [{ type: "regionHighlight", id: region.id }],
  geometryByCode: { CYP: getRegionGeometry("CYP")! },
};

const cyprus = JSON.parse(readFileSync(new URL("../../../fixtures/cyprus-m1.scene.json", import.meta.url), "utf8"));

function styleAtTime(scene: unknown) {
  const result = validateScene(scene);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  const clock = createClock(result.resolved);
  return (time: number) => {
    const { regions, geographicLayerOrder } = clock.seek(time);
    return buildStyle({ ...options, regionLayers: result.resolved.regionLayers, regions, geographicLayerOrder });
  };
}

describe("editorial-dark", () => {
  it("locks the complete dark palette and screen-space metrics", () => {
    expect(EDITORIAL_DARK_THEME).toEqual({
      id: "editorial-dark",
      water: "#132432",
      land: "#26394A",
      boundary: { color: "#8298A8", opacity: 0.55, width: 1 },
      label: {
        color: "#B1C4D1",
        fontStack: "Noto Sans Medium",
        weight: 500,
        size: 22,
        lineHeight: 28,
        halo: { color: "#132432", opacity: 0.85, width: 2 },
      },
      highlight: {
        dim: { color: "#050C15", opacity: 0.55 },
        fill: { color: "#297EC1", opacity: 0.35 },
        stroke: { color: "#89D5FF", opacity: 1, width: 2.5 },
      },
      trace: { color: "#FFE49C", opacity: 1, width: 3.5 },
      callout: { surface: "#102230", title: "#F7FAFD", subtitle: "#BED1DF", pin: "#FFCA63" },
      inset: { frame: "#97B8CD", shadow: { color: "#02070C", opacity: 0.38 } },
      attribution: { surface: "#102230", text: "#BED1DF" },
    });
  });

  it("places local basemap labels below highlights with collision checks and no transitions", () => {
    const style = buildStyle(options);
    expect(style.version).toBe(8);
    expect(style.transition).toEqual({ duration: 0, delay: 0 });
    expect(style.glyphs).toBe(options.glyphs);
    expect(style.sources).toMatchObject({
      land: { type: "geojson", data: options.land },
      boundaries: { type: "geojson", data: options.boundaries },
      labels: { type: "geojson", data: labels },
    });
    expect(style.layers.map((layer) => layer.id)).toEqual([
      "water", "land", "admin-0", "labels",
      "region:highlight-cy:dim", "region:highlight-cy:fill", "region:highlight-cy:outline",
    ]);
    expect(style.layers[0]).toMatchObject({ type: "background", paint: { "background-color": "#132432" } });
    expect(style.layers[1]).toMatchObject({ type: "fill", paint: { "fill-color": "#26394A" } });
    expect(style.layers[2]).toMatchObject({
      type: "line",
      paint: { "line-color": "#8298A8", "line-width": 1, "line-opacity": 0.55 },
    });
    expect(style.layers[3]).toMatchObject({
      type: "symbol",
      layout: {
        "text-field": ["get", "name"],
        "text-font": ["Noto Sans Medium"],
        "text-size": 22,
        "text-line-height": 28 / 22,
        "text-allow-overlap": false,
        "text-ignore-placement": false,
      },
      paint: {
        "text-color": "#B1C4D1",
        "text-halo-color": "rgba(19, 36, 50, 0.85)",
        "text-halo-width": 2,
      },
    });
    expect(style.layers[4].paint).toMatchObject({ "fill-color": "#050C15", "fill-opacity": 0.55 });
    expect(style.layers[5].paint).toMatchObject({ "fill-color": "#297EC1", "fill-opacity": 0.35 });
    expect(style.layers[6]).toMatchObject({
      layout: { "line-join": "round" },
      paint: { "line-color": "#89D5FF", "line-opacity": 1, "line-width": 2.5 },
    });
  });

  it("reserves the same outline clearance at frames 66 and 67, throughout the fade and on reverse seeks", () => {
    const at = styleAtTime(cyprus);
    const style = at(66 / 30);
    expect(style.state).toBeUndefined();
    const selected = style.sources["region:highlight-cy"];
    if (selected.type !== "geojson") throw new Error("expected selected geometry");
    expect(style.layers[3]).toMatchObject({
      filter: ["all", [
        "any",
        ["in", ["get", "adm0A3"], ["literal", ["CYP"]]],
        [">", ["distance", selected.data], ["/", 28 * (2 * Math.PI * 6378137 / 512), ["^", 2, ["zoom"]]]],
      ]],
    });
    expect(style.layers[6].paint).toMatchObject({ "line-opacity": 0 });
    expect(at(67 / 30).layers[6].paint).toMatchObject({ "line-opacity": expect.closeTo(2 / 27) });
    for (const t of [67 / 30, 2.2334, 2.5, 2.65, 10, 2.2, 0]) {
      expect(at(t).layers[3]).toEqual(style.layers[3]);
    }
  });

  it("leaves labels alone for zero-duration windows and transparent outlines", () => {
    const baseline = styleAtTime({ ...cyprus, layers: [] })(5);
    const empty = { ...cyprus.layers[0], window: { start: 5, end: 5 } };
    const transparent = { ...cyprus.layers[0], stroke: { color: "#89D5FF00" } };
    for (const inactive of [empty, transparent]) {
      const style = styleAtTime({ ...cyprus, layers: [inactive] })(5);
      expect(style.layers[6].paint).toMatchObject({ "line-opacity": 0 });
      expect(style.layers[3]).toEqual(baseline.layers[3]);
    }
  });

  it("keeps authored order without a basemap on transparent canvases and omits disabled dim", () => {
    const second = { ...region, id: "other", dim: { ...region.dim, enabled: false } };
    const style = buildStyle({
      ...options,
      background: "transparent",
      regions: [region, second],
      geographicLayerOrder: [region, second].map(({ id }) => ({ type: "regionHighlight", id })),
    });
    expect(style.glyphs).toBeUndefined();
    expect(style.layers.map((layer) => layer.id)).toEqual([
      "region:highlight-cy:dim", "region:highlight-cy:fill", "region:highlight-cy:outline",
      "region:other:fill", "region:other:outline",
    ]);
    expect(Object.keys(style.sources)).toHaveLength(3);
  });

  it("preserves overrides, explicit zero and the clock's already multiplied color alpha", () => {
    const result = validateScene({
      schemaVersion: "0.1",
      id: "alpha",
      theme: "editorial-dark",
      canvas: { preset: "9:16", durationSeconds: 2 },
      camera: { keyframes: [{ t: 0, look: { center: [33, 35], zoom: 6 } }] },
      layers: [{
        type: "regionHighlight",
        id: region.id,
        regions: ["CY", "CYP"],
        window: { start: 0, end: 2 },
        fadeIn: 1,
        dim: { color: "#10203080", opacity: 0.58 },
        fill: { color: "#112233", opacity: 0 },
        stroke: { color: "#AABBCC40", width: 6 },
      }],
    });
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    const [custom] = createClock(result.resolved).seek(0.5).regions;
    expect(custom.regions).toEqual(["CYP"]);
    expect(custom.dim.opacity).toBeCloseTo(0.58 * (128 / 255) * 0.5);
    expect(custom.stroke.opacity).toBeCloseTo((64 / 255) * 0.5);
    const style = buildStyle({ ...options, regionLayers: result.resolved.regionLayers, regions: [custom] });
    expect(style.layers[4].paint).toMatchObject({
      "fill-color": "#102030", "fill-opacity": custom.dim.opacity,
    });
    expect(style.layers[5].paint).toMatchObject({ "fill-color": "#112233", "fill-opacity": 0 });
    expect(style.layers[6].paint).toMatchObject({
      "line-color": "#AABBCC", "line-opacity": custom.stroke.opacity, "line-width": 6,
    });
    const setPaintProperty = vi.fn();
    applyRegionPaint({ setPaintProperty }, [custom]);
    expect(setPaintProperty.mock.calls).toEqual([
      ["region:highlight-cy:dim", "fill-opacity", custom.dim.opacity],
      ["region:highlight-cy:fill", "fill-opacity", 0],
      ["region:highlight-cy:outline", "line-opacity", custom.stroke.opacity],
    ]);
  });

  it("retains hidden layers for later seeks and resets opacity on reverse seeks", () => {
    const hidden = { ...region, visible: false, opacity: 0 };
    const style = buildStyle({ ...options, regions: [hidden] });
    expect(style.layers.slice(-3).map((layer) => layer.paint)).toMatchObject([
      { "fill-opacity": 0 }, { "fill-opacity": 0 }, { "line-opacity": 0 },
    ]);
    const setPaintProperty = vi.fn();
    for (const state of [region, hidden, region]) applyRegionPaint({ setPaintProperty }, [state]);
    expect(setPaintProperty.mock.calls.map(([, , value]) => value)).toEqual([
      0.55, 0.35, 1, 0, 0, 0, 0.55, 0.35, 1,
    ]);
  });
});

describe("world-complement dim veil", () => {
  function maskFor(codes: string[]) {
    const geometryByCode = new Map<string, Polygon | MultiPolygon>(
      codes.map((code) => [code, getRegionGeometry(code)!]),
    );
    const style = buildStyle({ ...options, regions: [{ ...region, regions: codes }], geometryByCode });
    const source = style.sources["region:highlight-cy:dim"];
    if (source.type !== "geojson") throw new Error("expected GeoJSON mask");
    return source.data as MultiPolygon;
  }

  it("cuts all four CYP parts out once and leaves surrounding land and sea dimmed", () => {
    const mask = maskFor(["CYP", "CYP"]);
    expect(mask).toEqual(maskFor(["CYP"]));
    expect(mask.coordinates[0]).toHaveLength(5); // world + four exterior rings
    expect(pointInGeometry([33.084182, 34.913329], mask)).toBe(false);
    expect(pointInGeometry([33.3823, 35.1856], mask)).toBe(true);
    expect(pointInGeometry([33, 34], mask)).toBe(true);
    expect(pointInGeometry([-179, 85], mask)).toBe(true);
    expect(pointInGeometry([179, -85], mask)).toBe(true);
  });

  it("dims the enclave inside South Africa unless Lesotho is selected too", () => {
    expect(pointInGeometry([28.3, -29.6], maskFor(["ZAF"]))).toBe(true);
    expect(pointInGeometry([28.3, -29.6], maskFor(["ZAF", "LSO"]))).toBe(false);
  });

  it("fails on missing feature geometry instead of silently darkening the whole map", () => {
    expect(() => buildStyle({ ...options, geometryByCode: {} })).toThrow(/CYP/);
  });
});

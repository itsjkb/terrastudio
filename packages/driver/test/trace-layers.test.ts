import { readFileSync } from "node:fs";
import { createClock, validateScene } from "@terrastudio/core";
import { getRegionGeometry } from "@terrastudio/data";
import { describe, expect, it, vi } from "vitest";
import { applyFrameLayers, buildStyle } from "../src/style-builder.js";
import { getTheme } from "../src/themes/index.js";

const scene = JSON.parse(readFileSync(new URL("../../../fixtures/cyprus-m2.scene.json", import.meta.url), "utf8"));
const [highlight, border, callout] = scene.layers;
const route = {
  ...border, id: "route", source: { kind: "route", coordinates: [[32, 34], [33, 35], [34, 34]] },
  stroke: { width: 6, color: "#12345680" }, fadeOut: 1,
};
const traceId = "trace:trace-cy-border";

function frameMap() {
  const setData = vi.fn();
  return {
    getSource: vi.fn().mockReturnValue({ setData }),
    setPaintProperty: vi.fn(),
    getLayer: vi.fn(),
    getContainer: vi.fn(),
    unproject: vi.fn(),
    setData,
  };
}

function setup(input: unknown = scene) {
  const result = validateScene(input);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  const { resolved } = result;
  const clock = createClock(resolved);
  const style = (time: number) => {
    const { regions, traces, geographicLayerOrder } = clock.seek(time);
    return buildStyle({
      background: resolved.canvas.background,
      theme: resolved.theme,
      glyphs: "http://127.0.0.1:8000/glyphs/{fontstack}/{range}.pbf",
      land: "/land.geojson",
      boundaries: "/boundaries.geojson",
      labels: "/labels.geojson",
      regionLayers: resolved.regionLayers,
      traceLayers: resolved.traceLayers,
      calloutRegionCodes: resolved.calloutRegionCodes,
      geographicLayerOrder, regions, traces,
      geometryByCode: { CYP: getRegionGeometry("CYP")! },
    });
  };
  return { clock, style };
}

describe("MapLibre trace layers", () => {
  it.each(["editorial-dark", "editorial-light", "caspian-night"] as const)(
    "interleaves traces with highlight groups in authored order on %s", (theme) => {
      const { style } = setup({ ...scene, theme, layers: [route, highlight, callout, border] });
      const { layers } = style(5.5);
      const palette = getTheme(theme);
      expect(layers.map(({ id }) => id)).toEqual([
        "water", "land", "admin-0", "labels", "trace:route", "region:highlight-cy:dim",
        "region:highlight-cy:fill", "region:highlight-cy:outline", traceId,
      ]);
      expect(layers[0].paint).toMatchObject({ "background-color": palette.water });
      expect(layers[1].paint).toMatchObject({ "fill-color": palette.land });
      expect(layers[2].paint).toMatchObject({ "line-color": palette.boundary.color });
      expect(layers[3].paint).toMatchObject({ "text-color": palette.label.color });
      expect(layers[4].paint).toMatchObject({
        "line-color": "#123456", "line-opacity": 128 / 255, "line-width": 6,
      });
      expect(layers[8]).toMatchObject({
        type: "line", source: traceId,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-width": 3.5, "line-color": palette.trace.color, "line-opacity": 1 },
      });
    },
  );

  it("suppresses the region label throughout the scene and keeps the same clearance during fades", () => {
    const { style } = setup();
    const labels = style(0).layers[3];
    expect(labels).toMatchObject({
      filter: [
        "all",
        ["!", ["in", ["get", "adm0A3"], ["literal", ["CYP"]]]],
        ["any", expect.any(Array), [
          ">", expect.any(Array), ["/", 74 * (2 * Math.PI * 6378137 / 512), ["^", 2, ["zoom"]]],
        ]],
      ],
    });
    for (const t of [3, 4.25, 5.2, 5.3, 5.5, 9.4, 10, 0]) expect(style(t).layers[3]).toEqual(labels);
    const point = { ...callout, anchor: { lngLat: [33, 35] } };
    expect(setup({ ...scene, layers: [point] }).style(6).layers[3]).toMatchObject({ filter: ["all"] });
  });

  it("uses the whole route for static label clearance even when its drawing is empty", () => {
    const { style } = setup({ ...scene, layers: [route] });
    const labels = style(0).layers[3];
    expect(labels).toEqual(style(4.25).layers[3]);
    expect(labels).toEqual(style(10).layers[3]);
    expect(labels).toMatchObject({
      filter: ["all", ["any", expect.any(Array), [">", [
        "distance", { type: "MultiLineString", coordinates: [route.source.coordinates] },
      ], expect.any(Array)]]],
    });
  });

  it("draws no cap at zero, keeps disjoint rings separate and removes all data on reverse seek", () => {
    const { clock, style } = setup();
    const start = style(3);
    const empty = { type: "MultiLineString", coordinates: [] };
    expect(start.sources[traceId]).toMatchObject({ type: "geojson", data: empty });
    expect(start.layers.at(-1)?.paint).toMatchObject({ "line-opacity": 0 });
    const map = frameMap();
    const frames = [3, 4.25, 5.5, 10, 3].map((t) => clock.seek(t));
    for (const frame of frames) applyFrameLayers(map, frame);
    expect(map.getSource).toHaveBeenCalledWith(traceId);
    const geometries = map.setData.mock.calls.map(([geometry]) => geometry);
    expect(geometries[0]).toEqual(empty);
    expect(geometries[1]).toEqual(frames[1].traces[0].geometry);
    expect(geometries[2].coordinates).toHaveLength(4);
    expect(geometries[3]).toEqual(geometries[2]);
    expect(geometries[4]).toEqual(empty);
    expect(map.setPaintProperty).toHaveBeenLastCalledWith(traceId, "line-opacity", 0);
  });

  it("applies the clock's trace alpha and fade once without retracting the path", () => {
    const { clock } = setup({ ...scene, layers: [route] });
    const map = frameMap();
    const frame = clock.seek(9.5);
    applyFrameLayers(map, frame);
    expect(map.setData).toHaveBeenCalledWith({ type: "MultiLineString", coordinates: [route.source.coordinates] });
    expect(map.setPaintProperty).toHaveBeenCalledWith("trace:route", "line-opacity", 64 / 255);
  });
});

describe("basemap label edges", () => {
  it.each([[1080, 1920], [1920, 1080]])("fades out before clipping on %i × %i", (width, height) => {
    const { clock } = setup();
    const map = frameMap();
    map.getLayer.mockReturnValue({ id: "labels" });
    map.getContainer.mockReturnValue({ clientWidth: width, clientHeight: height });
    map.unproject.mockImplementation(([x, y]) => ({ toArray: () => [x / 100, -y / 100] }));
    const frame = clock.seek(9.4);
    applyFrameLayers(map, frame);
    const corners = [[114, 46], [width - 114, 46], [width - 114, height - 46], [114, height - 46]];
    expect(map.unproject.mock.calls.map(([point]) => point)).toEqual(corners);
    const edge = [...corners, corners[0]].map(([x, y]) => [x / 100, -y / 100]);
    const [id, property, expression] = map.setPaintProperty.mock.calls[0];
    expect([id, property]).toEqual(["labels", "text-opacity"]);
    expect(expression).toEqual([
      "case", ["within", { type: "Polygon", coordinates: [edge] }],
      ["interpolate", ["linear"], ["distance", { type: "LineString", coordinates: edge }], 0, 0, expect.any(Number), 1],
      0,
    ]);
    map.setPaintProperty.mockClear();
    applyFrameLayers(map, clock.seek(0));
    expect(map.setPaintProperty.mock.calls[0][2][2][5]).toBeGreaterThan(expression[2][5]);
  });

  it("skips label paint completely on a basemap-free overlay", () => {
    const map = frameMap();
    applyFrameLayers(map, setup().clock.seek(0));
    expect(map.unproject).not.toHaveBeenCalled();
    expect(map.setPaintProperty.mock.calls.some(([id]) => id === "labels")).toBe(false);
  });
});

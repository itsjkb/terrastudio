import { readFileSync } from "node:fs";
import { createClock, validateScene } from "@terrastudio/core";
import { getRegionGeometry } from "@terrastudio/data";
import { describe, expect, it, vi } from "vitest";
import {
  ATTRIBUTION_HEIGHT,
  ATTRIBUTION_RADIUS,
  ATTRIBUTION_TEXT,
  ATTRIBUTION_WIDTH,
  attributionBadgeRect,
  buildInsetStyle,
  buildStyle,
  getTheme,
  INSET_CORNER_RADIUS,
  INSET_FRAME_WIDTH,
  INSET_SHADOW_BLUR,
  INSET_SHADOW_OFFSET_X,
  INSET_SHADOW_OFFSET_Y,
  TerraStudioMapDriver,
} from "../src/index.js";

const fullScene = JSON.parse(
  readFileSync(new URL("../../../fixtures/cyprus-full.scene.json", import.meta.url), "utf8"),
);

describe("@terrastudio/driver Milestone 3 — inset styles, PMTiles vector basemap & attribution specs", () => {
  it("builds static inset style with parent theme, no basemap labels, no dim veil, static fill+outline and 100% traces", () => {
    const withTrace = structuredClone(fullScene);
    withTrace.layers[3].traces = [
      {
        id: "inset-route",
        source: { kind: "route", coordinates: [[32.4, 34.7], [33.9, 35.1]] },
        stroke: { color: "#FFE49C80", width: 4 },
      },
    ];
    const res = validateScene(withTrace);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const frame = createClock(res.resolved).seek(8.0);
    const inset = frame.insets[0];
    const style = buildInsetStyle({
      theme: res.resolved.theme,
      background: res.resolved.canvas.background,
      land: "/assets/basemap/land.geojson",
      boundaries: "/assets/basemap/boundaries.geojson",
      inset,
      geometryByCode: { CYP: getRegionGeometry("CYP")! },
    });

    expect(style.transition).toEqual({ duration: 0, delay: 0 });
    expect(style.glyphs).toBeUndefined();
    expect(style.sources.labels).toBeUndefined();

    // No basemap labels and no dim mask inside insets
    const layerIds = style.layers.map((l) => l.id);
    expect(layerIds).toEqual([
      "water",
      "land",
      "admin-0",
      "inset:inset-cy:regions:fill",
      "inset:inset-cy:regions:outline",
      "inset:inset-cy:trace:inset-route",
    ]);
    expect(layerIds.some((id) => id.includes("label") || id.includes("dim"))).toBe(false);

    expect(style.layers[3].paint).toMatchObject({ "fill-color": "#297EC1", "fill-opacity": 0.35 });
    expect(style.layers[4].paint).toMatchObject({
      "line-color": "#89D5FF",
      "line-opacity": 1,
      "line-width": 2.5,
    });
    expect(style.layers[5].paint).toMatchObject({
      "line-color": "#FFE49C",
      "line-opacity": 128 / 255,
      "line-width": 4,
    });
  });

  it.each(["editorial-dark", "editorial-light", "caspian-night"] as const)(
    "builds PMTiles vector basemap style for %s with minzoom/maxzoom overzoom bounds and z>=9 settlements",
    (theme) => {
      const res = validateScene({ ...fullScene, theme });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const frame = createClock(res.resolved).seek(5.5);
      const palette = getTheme(theme);

      const style = buildStyle({
        theme,
        background: "theme",
        glyphs: "http://127.0.0.1:8000/assets/glyphs/{fontstack}/{range}.pbf",
        land: "/assets/basemap/land.geojson",
        boundaries: "/assets/basemap/boundaries.geojson",
        labels: "/assets/basemap/labels.geojson",
        pmtilesBasemap: {
          url: "pmtiles://http://127.0.0.1:8000/tiles/basemap.pmtiles",
          minZoom: 0,
          maxZoom: 15,
        },
        regionLayers: res.resolved.regionLayers,
        traceLayers: res.resolved.traceLayers,
        calloutRegionCodes: res.resolved.calloutRegionCodes,
        calloutRegionNames: res.resolved.calloutRegionNames,
        geographicLayerOrder: frame.geographicLayerOrder,
        regions: frame.regions,
        traces: frame.traces,
        geometryByCode: { CYP: getRegionGeometry("CYP")! },
      });

      expect(style.sources.basemap).toEqual({
        type: "vector",
        url: "pmtiles://http://127.0.0.1:8000/tiles/basemap.pmtiles",
        minzoom: 0,
        maxzoom: 15,
      });
      expect(style.sources.land).toBeUndefined();

      const ids = style.layers.map((l) => l.id);
      expect(ids.slice(0, 6)).toEqual([
        "water",
        "pmtiles-earth",
        "pmtiles-water",
        "pmtiles-boundaries",
        "places-country",
        "places-settlement",
      ]);
      // H1: Polygon-only filters on pmtiles-earth and pmtiles-water (so river LineStrings never fill)
      expect(style.layers[1]).toMatchObject({
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": palette.land },
      });
      expect(style.layers[2]).toMatchObject({
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": palette.water },
      });
      // M1(b): Admin-0 country boundaries only (kind_detail == 2)
      expect(style.layers[3]).toMatchObject({
        filter: [
          "any",
          ["==", ["get", "kind_detail"], 2],
          ["all", ["!", ["has", "kind_detail"]], ["==", ["get", "kind"], "country"]],
        ],
      });
      // M1(a): PMTiles country labels suppress calloutRegionNames case-insensitively
      expect(JSON.stringify(style.layers[4])).toContain("cyprus");
      expect(style.layers[5]).toMatchObject({ minzoom: 9 });

      // Transparent canvas + PMTiles omits opaque water background while keeping vector basemap
      const transStyle = buildStyle({
        theme,
        background: "transparent",
        glyphs: "http://127.0.0.1:8000/assets/glyphs/{fontstack}/{range}.pbf",
        land: "/assets/basemap/land.geojson",
        boundaries: "/assets/basemap/boundaries.geojson",
        labels: "/assets/basemap/labels.geojson",
        pmtilesBasemap: {
          url: "pmtiles://http://127.0.0.1:8000/tiles/basemap.pmtiles",
          minZoom: 0,
          maxZoom: 15,
        },
        regionLayers: res.resolved.regionLayers,
        traceLayers: res.resolved.traceLayers,
        calloutRegionCodes: res.resolved.calloutRegionCodes,
        geographicLayerOrder: frame.geographicLayerOrder,
        regions: frame.regions,
        traces: frame.traces,
        geometryByCode: { CYP: getRegionGeometry("CYP")! },
      });
      expect(transStyle.layers.some((l) => l.id === "water")).toBe(false);
      expect(transStyle.layers.some((l) => l.id === "pmtiles-earth")).toBe(true);
    },
  );

  it("matches docs/editorial-visual-spec.md exact pixel constants for inset chrome and © OpenStreetMap badge", () => {
    expect(INSET_CORNER_RADIUS).toBe(12);
    expect(INSET_FRAME_WIDTH).toBe(2);
    expect(INSET_SHADOW_OFFSET_X).toBe(0);
    expect(INSET_SHADOW_OFFSET_Y).toBe(6);
    expect(INSET_SHADOW_BLUR).toBe(16);

    expect(ATTRIBUTION_TEXT).toBe("© OpenStreetMap");
    expect(ATTRIBUTION_WIDTH).toBe(232);
    expect(ATTRIBUTION_HEIGHT).toBe(44);
    expect(ATTRIBUTION_RADIUS).toBe(6);

    expect(attributionBadgeRect("9:16")).toEqual({
      left: 768,
      top: 1596,
      right: 1000,
      bottom: 1640,
      width: 232,
      height: 44,
    });
    expect(attributionBadgeRect("16:9")).toEqual({
      left: 1544,
      top: 892,
      right: 1776,
      bottom: 936,
      width: 232,
      height: 44,
    });
  });

  it("M2: records unexpected webglcontextlost as fatal webgl resource error, while ignoring loseContext during destroy()", () => {
    const mapListeners = new Map<string, Set<() => void>>();
    const canvasListeners = new Map<string, Set<() => void>>();
    let removed = false;

    const fakeCanvas = {
      addEventListener: (ev: string, fn: () => void) => {
        const s = canvasListeners.get(ev) ?? new Set();
        s.add(fn);
        canvasListeners.set(ev, s);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        canvasListeners.get(ev)?.delete(fn);
      },
      getContext: () => ({ isContextLost: () => false }),
    };

    class FakeMap {
      on(ev: string, fn: () => void) {
        const s = mapListeners.get(ev) ?? new Set();
        s.add(fn);
        mapListeners.set(ev, s);
      }
      off(ev: string, fn: () => void) {
        mapListeners.get(ev)?.delete(fn);
      }
      getCanvas() {
        return fakeCanvas;
      }
      remove() {
        removed = true;
        // Simulate MapLibre calling loseContext() inside map.remove()
        for (const fn of mapListeners.get("webglcontextlost") ?? []) fn();
        for (const fn of canvasListeners.get("webglcontextlost") ?? []) fn();
      }
    }

    // 1. Unexpected webglcontextlost while live -> recorded as webgl resource error
    const d1 = new TerraStudioMapDriver({
      mapId: "inset-18",
      container: {} as HTMLElement,
      style: { version: 8, sources: {}, layers: [] },
      maplibregl: { Map: FakeMap as unknown as new (opts: Record<string, unknown>) => never },
      skipFontVerification: true,
    });
    expect(d1.getResourceErrors()).toEqual([]);
    for (const fn of mapListeners.get("webglcontextlost") ?? []) fn();
    expect(d1.getResourceErrors()).toHaveLength(1);
    expect(d1.getResourceErrors()[0]).toMatchObject({ mapId: "inset-18", kind: "webgl" });

    // 2. Intentional destroy() triggering loseContext inside map.remove() -> NOT recorded as error
    mapListeners.clear();
    canvasListeners.clear();
    const d2 = new TerraStudioMapDriver({
      mapId: "main",
      container: {} as HTMLElement,
      style: { version: 8, sources: {}, layers: [] },
      maplibregl: { Map: FakeMap as unknown as new (opts: Record<string, unknown>) => never },
      skipFontVerification: true,
    });
    d2.destroy();
    expect(removed).toBe(true);
    expect(d2.getResourceErrors()).toEqual([]);
    expect(vi.fn()).toBeDefined();
  });
});

import type { RegionLayerState, ResolvedRegionHighlightLayer } from "@terrastudio/core";
import type { FeatureCollection, MultiPolygon, Polygon } from "geojson";
import type { FilterSpecification, Map as MapLibreMap, StyleSpecification } from "maplibre-gl";
import clipping from "polygon-clipping";
import { EDITORIAL_DARK_THEME } from "./themes/editorial-dark.js";

export { EDITORIAL_DARK_THEME };

type RegionGeometry = Polygon | MultiPolygon;
type BasemapSource = string | FeatureCollection;

export interface StyleOptions {
  background: "theme" | "transparent";
  glyphs: string;
  land: BasemapSource;
  boundaries: BasemapSource;
  labels: BasemapSource;
  /** Scene-wide outline eligibility is independent of the initial seek. */
  regionLayers: readonly Pick<ResolvedRegionHighlightLayer, "id" | "window" | "stroke">[];
  regions: readonly RegionLayerState[];
  geometryByCode: Record<string, RegionGeometry> | Map<string, RegionGeometry>;
}

function selection(region: RegionLayerState, geometries: StyleOptions["geometryByCode"]) {
  const features = [...new Set(region.regions)].map((code) => {
    const geometry = geometries instanceof Map ? geometries.get(code) : geometries[code];
    if (!geometry) throw new Error(`Missing Admin-0 geometry for ${code}`);
    return { type: "Feature" as const, geometry, properties: { adm0A3: code } };
  });
  const data: FeatureCollection<RegionGeometry> = { type: "FeatureCollection", features };
  return { region, data };
}

type Selection = ReturnType<typeof selection>;

const outlineKey = (id: string) => `region:${id}:outline`;

function addBasemap(style: StyleSpecification, options: StyleOptions, selections: Selection[]): void {
  const { water, land, boundary, label } = EDITORIAL_DARK_THEME;
  const rgb = Number.parseInt(label.halo.color.slice(1), 16);
  const halo = `rgba(${rgb >> 16}, ${(rgb >> 8) & 255}, ${rgb & 255}, ${label.halo.opacity})`;

  style.glyphs = options.glyphs;
  style.sources.land = { type: "geojson", data: options.land, tolerance: 0.125 };
  style.sources.boundaries = { type: "geojson", data: options.boundaries, tolerance: 0.125 };
  style.sources.labels = { type: "geojson", data: options.labels };

  // Reserve space for each painted outline throughout the scene. Switching
  // label candidates on the first nonzero fade sample would cause a hard cut.
  const outlined = new Set(options.regionLayers
    .filter(({ window, stroke }) => window.end > window.start && stroke.baseOpacity > 0 && stroke.width > 0)
    .map(({ id }) => id));
  // MapLibre measures distance in meters. Allow one label line of clearance
  // at the tile zoom, using the conservative equatorial scale.
  const metersPerPixelAtZoomZero = 2 * Math.PI * 6378137 / 512;
  const clearances = selections
    .filter(({ region }) => outlined.has(region.id))
    .map(({ region, data }) => [
      "any",
      ["in", ["get", "adm0A3"], ["literal", region.regions]],
      [">", ["distance", data], ["/", label.lineHeight * metersPerPixelAtZoomZero, ["^", 2, ["zoom"]]]],
    ] satisfies FilterSpecification);
  style.layers.push(
    { id: "water", type: "background", paint: { "background-color": water } },
    {
      id: "land",
      type: "fill",
      source: "land",
      paint: { "fill-color": land, "fill-antialias": false },
    },
    {
      id: "admin-0",
      type: "line",
      source: "boundaries",
      layout: { "line-join": "round" },
      paint: {
        "line-color": boundary.color,
        "line-width": boundary.width,
        "line-opacity": boundary.opacity,
      },
    },
    {
      id: "labels",
      type: "symbol",
      source: "labels",
      filter: ["all", ...clearances],
      layout: {
        "text-field": ["get", "name"],
        "text-font": [label.fontStack],
        "text-size": label.size,
        "text-line-height": label.lineHeight / label.size,
        "text-anchor": "center",
        "text-letter-spacing": 0,
        "text-allow-overlap": false,
        "text-ignore-placement": false,
      },
      paint: {
        "text-color": label.color,
        "text-halo-width": label.halo.width,
        "text-halo-color": halo,
      },
    },
  );
}

const LIMIT = Math.atan(Math.sinh(Math.PI)) * 180 / Math.PI;
const WORLD: clipping.Polygon = [[
  [-180, -LIMIT], [180, -LIMIT], [180, LIMIT], [-180, LIMIT], [-180, -LIMIT],
]];

function addHighlight(style: StyleSpecification, { region, data }: Selection): void {
  const source = `region:${region.id}`;
  style.sources[source] = { type: "geojson", data, tolerance: 0.125 };

  // Subtract the complete selection once. Reversing each exterior independently
  // would incorrectly undim enclaves and create overlapping holes at shared borders.
  if (region.dim.enabled) {
    const mask = `${source}:dim`;
    const polygons = data.features.map(
      ({ geometry }) => geometry.coordinates as clipping.Polygon | clipping.MultiPolygon,
    );
    style.sources[mask] = {
      type: "geojson",
      data: { type: "MultiPolygon", coordinates: clipping.difference(WORLD, ...polygons) },
      tolerance: 0.125,
    };
    style.layers.push({
      id: mask,
      type: "fill",
      source: mask,
      paint: {
        "fill-color": region.dim.color,
        "fill-opacity": region.visible ? region.dim.opacity : 0,
        "fill-antialias": false,
      },
    });
  }

  // Draw only the explicit outline. MapLibre's implicit fill fringe would add
  // a second edge at the mask cutout and change opacity during fades.
  style.layers.push(
    {
      id: `${source}:fill`,
      type: "fill",
      source,
      paint: {
        "fill-color": region.fill.color,
        "fill-opacity": region.visible ? region.fill.opacity : 0,
        "fill-antialias": false,
      },
    },
    {
      id: outlineKey(region.id),
      type: "line",
      source,
      layout: { "line-join": "round" },
      paint: {
        "line-color": region.stroke.color,
        "line-opacity": region.visible ? region.stroke.opacity : 0,
        "line-width": region.stroke.width,
      },
    },
  );
}

/** Build once per scene. Even hidden regions need their source geometry for later seeks. */
export function buildStyle(options: StyleOptions): StyleSpecification {
  const style: StyleSpecification = {
    version: 8,
    transition: { duration: 0, delay: 0 },
    sources: {},
    layers: [],
  };
  const selections = options.regions.map((region) => selection(region, options.geometryByCode));
  if (options.background === "theme") addBasemap(style, options, selections);
  for (const item of selections) addHighlight(style, item);
  return style;
}

/** ClockCore includes the fade and color alpha in each channel. */
export function applyRegionPaint(
  map: Pick<MapLibreMap, "setPaintProperty">,
  regions: readonly RegionLayerState[],
): void {
  for (const region of regions) {
    const prefix = `region:${region.id}`;
    if (region.dim.enabled) {
      map.setPaintProperty(`${prefix}:dim`, "fill-opacity", region.visible ? region.dim.opacity : 0);
    }
    map.setPaintProperty(`${prefix}:fill`, "fill-opacity", region.visible ? region.fill.opacity : 0);
    map.setPaintProperty(outlineKey(region.id), "line-opacity", region.visible ? region.stroke.opacity : 0);
  }
}

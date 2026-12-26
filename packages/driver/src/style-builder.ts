import type {
  FrameState,
  GeographicLayerRef,
  InsetState,
  RegionLayerState,
  ResolvedRegionHighlightLayer,
  ResolvedTraceLayer,
  TraceLayerState,
} from "@terrastudio/core";
import type { FeatureCollection, MultiLineString, MultiPolygon, Polygon } from "geojson";
import type { FilterSpecification, GeoJSONSource, Map as MapLibreMap, StyleSpecification } from "maplibre-gl";
import clipping from "polygon-clipping";
import { MIN_CARD_HEIGHT } from "./callout-overlay.js";
import { LABEL_METRICS } from "./themes/create-theme.js";
import { getTheme, type ThemeId } from "./themes/index.js";

export { EDITORIAL_DARK_THEME } from "./themes/index.js";

type RegionGeometry = Polygon | MultiPolygon;
type BasemapSource = string | FeatureCollection;

export interface PmtilesBasemapOptions {
  /** pmtiles:// URL served via loopback, e.g. "pmtiles://http://127.0.0.1:PORT/tiles/basemap.pmtiles". */
  url: string;
  minZoom?: number;
  maxZoom?: number;
}

export interface StyleOptions {
  theme: ThemeId;
  background: "theme" | "transparent";
  glyphs: string;
  land: BasemapSource;
  boundaries: BasemapSource;
  labels: BasemapSource;
  /** Optional local Protomaps PMTiles basemap (replaces bundled Natural Earth basemap when supplied). */
  pmtilesBasemap?: PmtilesBasemapOptions;
  /** Omit all basemap label layers (used by insets per visual spec §2). */
  omitBasemapLabels?: boolean;
  /** Scene-wide outline eligibility is independent of the initial seek. */
  regionLayers: readonly Pick<ResolvedRegionHighlightLayer, "id" | "window" | "stroke">[];
  traceLayers: readonly ResolvedTraceLayer[];
  calloutRegionCodes: readonly string[];
  /** Case-insensitive canonical/alias country names for calloutRegionCodes (for PMTiles place suppression). */
  calloutRegionNames?: readonly string[];
  geographicLayerOrder: readonly GeographicLayerRef[];
  regions: readonly RegionLayerState[];
  traces: readonly TraceLayerState[];
  geometryByCode: Record<string, RegionGeometry> | Map<string, RegionGeometry>;
}

export interface InsetStyleOptions {
  theme: ThemeId;
  background: "theme" | "transparent";
  glyphs?: string;
  land?: BasemapSource;
  boundaries?: BasemapSource;
  pmtilesBasemap?: PmtilesBasemapOptions;
  inset: Pick<InsetState, "id" | "regions" | "regionStyle" | "traces">;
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
const METERS_PER_PIXEL_AT_ZOOM_ZERO = 2 * Math.PI * 6378137 / 512;

function hasStroke({ window, stroke }: StyleOptions["regionLayers"][number]): boolean {
  return window.end > window.start && stroke.baseOpacity > 0 && stroke.width > 0;
}

function labelFilter(options: StyleOptions, selections: Selection[], lineHeight: number): FilterSpecification {
  // Reserve the entire path for the scene. Recomputing this from a partial
  // trace or a fading outline would make neighboring labels pop in and out.
  const callouts = new Set(options.calloutRegionCodes);
  const clearance = (data: FeatureCollection | MultiLineString, subjects: string[]) => {
    // A card can extend beyond its subject during pullback. Reserve one
    // minimum card height there, and one label line around other strokes.
    const gap = subjects.some((code) => callouts.has(code)) ? MIN_CARD_HEIGHT : lineHeight;
    return [
      "any",
      ["in", ["get", "adm0A3"], ["literal", subjects]],
      [">", ["distance", data], ["/", gap * METERS_PER_PIXEL_AT_ZOOM_ZERO, ["^", 2, ["zoom"]]]],
    ] satisfies FilterSpecification;
  };

  const outlined = new Set(options.regionLayers.filter(hasStroke).map(({ id }) => id));
  const highlights = selections.filter(({ region }) => outlined.has(region.id));
  const reserved = new Set(highlights.flatMap(({ region }) => region.regions));
  const filters = highlights.map(({ region, data }) => clearance(data, region.regions));
  for (const trace of options.traceLayers) {
    if (!hasStroke(trace) || trace.geometry.totalLength === 0) continue;
    if (trace.regionCode && reserved.has(trace.regionCode)) continue;
    if (trace.regionCode) reserved.add(trace.regionCode);
    const path: MultiLineString = {
      type: "MultiLineString",
      coordinates: trace.geometry.parts.map((part) => part.coords),
    };
    filters.push(clearance(path, trace.regionCode ? [trace.regionCode] : []));
  }
  if (options.calloutRegionCodes.length === 0) return ["all", ...filters];
  return [
    "all",
    ["!", ["in", ["get", "adm0A3"], ["literal", [...options.calloutRegionCodes]]]],
    ...filters,
  ];
}

function makeHaloRgba(color: string, opacity: number): string {
  const rgb = Number.parseInt(color.slice(1), 16);
  return `rgba(${rgb >> 16}, ${(rgb >> 8) & 255}, ${rgb & 255}, ${opacity})`;
}

function addPmtilesBasemap(
  style: StyleSpecification,
  themeId: ThemeId,
  background: "theme" | "transparent",
  pmtiles: PmtilesBasemapOptions,
  glyphs: string | undefined,
  omitBasemapLabels: boolean,
  calloutRegionNames: readonly string[] = [],
): void {
  const { water, land, boundary, label } = getTheme(themeId);
  const halo = makeHaloRgba(label.halo.color, label.halo.opacity);

  if (glyphs) style.glyphs = glyphs;
  style.sources.basemap = {
    type: "vector",
    url: pmtiles.url,
    ...(pmtiles.minZoom !== undefined ? { minzoom: pmtiles.minZoom } : {}),
    ...(pmtiles.maxZoom !== undefined ? { maxzoom: pmtiles.maxZoom } : {}),
  };

  if (background === "theme") {
    style.layers.push({ id: "water", type: "background", paint: { "background-color": water } });
  }

  style.layers.push(
    {
      id: "pmtiles-earth",
      type: "fill",
      source: "basemap",
      "source-layer": "earth",
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": land, "fill-antialias": false },
    },
    {
      id: "pmtiles-water",
      type: "fill",
      source: "basemap",
      "source-layer": "water",
      // H1: Protomaps "water" mixes water polygons with river LineStrings; restrict fill strictly to Polygons
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": water, "fill-antialias": false },
    },
    {
      id: "pmtiles-boundaries",
      type: "line",
      source: "basemap",
      "source-layer": "boundaries",
      // M1: Admin-0 country boundaries only (kind_detail == 2 includes de facto unrecognized_country lines)
      filter: [
        "any",
        ["==", ["get", "kind_detail"], 2],
        ["all", ["!", ["has", "kind_detail"]], ["==", ["get", "kind"], "country"]],
      ],
      layout: { "line-join": "round" },
      paint: {
        "line-color": boundary.color,
        "line-width": boundary.width,
        "line-opacity": boundary.opacity,
      },
    },
  );

  if (!omitBasemapLabels) {
    const suppressedLower = [
      ...new Set(calloutRegionNames.map((n) => n.trim().toLowerCase()).filter((n) => n.length > 0)),
    ];
    const countryLabelFilter: FilterSpecification =
      suppressedLower.length > 0
        ? [
            "all",
            ["==", ["get", "kind"], "country"],
            [
              "!",
              [
                "in",
                ["downcase", ["coalesce", ["get", "name:en"], ["get", "name"], ""]],
                ["literal", suppressedLower],
              ],
            ],
            [
              "!",
              [
                "in",
                ["downcase", ["coalesce", ["get", "name"], ""]],
                ["literal", suppressedLower],
              ],
            ],
          ]
        : ["==", ["get", "kind"], "country"];

    style.layers.push(
      {
        id: "places-country",
        type: "symbol",
        source: "basemap",
        "source-layer": "places",
        filter: countryLabelFilter,
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
          "text-font": [label.fontStack],
          "text-size": label.size,
          "text-line-height": label.lineHeight / label.size,
          "text-max-width": LABEL_METRICS.maxWidthEm,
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
      {
        id: "places-settlement",
        type: "symbol",
        source: "basemap",
        "source-layer": "places",
        minzoom: 9,
        filter: ["in", ["get", "kind"], ["literal", ["locality", "city", "town"]]],
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
          "text-font": [label.fontStack],
          "text-size": label.size,
          "text-line-height": label.lineHeight / label.size,
          "text-max-width": LABEL_METRICS.maxWidthEm,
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
}

function addBasemap(style: StyleSpecification, options: StyleOptions, selections: Selection[]): void {
  const { water, land, boundary, label } = getTheme(options.theme);
  const halo = makeHaloRgba(label.halo.color, label.halo.opacity);

  if (!options.omitBasemapLabels) {
    style.glyphs = options.glyphs;
  }
  style.sources.land = { type: "geojson", data: options.land, tolerance: 0.125 };
  style.sources.boundaries = { type: "geojson", data: options.boundaries, tolerance: 0.125 };
  if (!options.omitBasemapLabels) {
    style.sources.labels = { type: "geojson", data: options.labels };
  }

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
  );

  if (!options.omitBasemapLabels) {
    style.layers.push({
      id: "labels",
      type: "symbol",
      source: "labels",
      filter: labelFilter(options, selections, label.lineHeight),
      layout: {
        "text-field": ["get", "name"],
        "text-font": [label.fontStack],
        "text-size": label.size,
        "text-line-height": label.lineHeight / label.size,
        "text-max-width": LABEL_METRICS.maxWidthEm,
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
    });
  }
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

function addTrace(style: StyleSpecification, trace: TraceLayerState): void {
  const id = `trace:${trace.id}`;
  // Retain separate parts. Joining the ends would draw artificial connectors
  // between islands. An empty MultiLineString has no cap at progress zero.
  style.sources[id] = { type: "geojson", data: trace.geometry, tolerance: 0.125 };
  style.layers.push({
    id,
    type: "line",
    source: id,
    layout: { "line-join": "round", "line-cap": "round" },
    paint: {
      "line-color": trace.stroke.color,
      "line-width": trace.stroke.width,
      "line-opacity": trace.visible ? trace.stroke.opacity : 0,
    },
  });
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
  if (options.pmtilesBasemap) {
    addPmtilesBasemap(
      style,
      options.theme,
      options.background,
      options.pmtilesBasemap,
      options.glyphs,
      Boolean(options.omitBasemapLabels),
      options.calloutRegionNames ?? [],
    );
  } else if (options.background === "theme") {
    addBasemap(style, options, selections);
  }
  const highlights = new Map(selections.map((item) => [item.region.id, item]));
  const traces = new Map(options.traces.map((trace) => [trace.id, trace]));
  for (const layer of options.geographicLayerOrder) {
    if (layer.type === "regionHighlight") {
      const highlight = highlights.get(layer.id);
      if (!highlight) throw new Error(`Missing highlight state for ${layer.id}`);
      addHighlight(style, highlight);
    } else {
      const trace = traces.get(layer.id);
      if (!trace) throw new Error(`Missing trace state for ${layer.id}`);
      addTrace(style, trace);
    }
  }
  return style;
}

/**
 * Build a static MapLibre style for an inset map per docs/editorial-visual-spec.md §2:
 * - Parent theme basemap (bundled NE or local PMTiles) with basemap labels omitted
 * - Static region fills and 2.5 px round-join outlines with NO dim veil
 * - Static 100% traces with round joins/caps
 */
export function buildInsetStyle(options: InsetStyleOptions): StyleSpecification {
  const style: StyleSpecification = {
    version: 8,
    transition: { duration: 0, delay: 0 },
    sources: {},
    layers: [],
  };

  if (options.pmtilesBasemap) {
    addPmtilesBasemap(
      style,
      options.theme,
      options.background,
      options.pmtilesBasemap,
      options.glyphs,
      true,
    );
  } else if (options.background === "theme" && options.land && options.boundaries) {
    const { water, land, boundary } = getTheme(options.theme);
    style.sources.land = { type: "geojson", data: options.land, tolerance: 0.125 };
    style.sources.boundaries = { type: "geojson", data: options.boundaries, tolerance: 0.125 };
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
    );
  }

  const { inset, geometryByCode } = options;
  if (inset.regions.length > 0) {
    const features = [...new Set(inset.regions)].map((code) => {
      const geometry = geometryByCode instanceof Map ? geometryByCode.get(code) : geometryByCode[code];
      if (!geometry) throw new Error(`Missing Admin-0 geometry for inset region ${code}`);
      return { type: "Feature" as const, geometry, properties: { adm0A3: code } };
    });
    const sourceId = `inset:${inset.id}:regions`;
    style.sources[sourceId] = {
      type: "geojson",
      data: { type: "FeatureCollection", features },
      tolerance: 0.125,
    };
    style.layers.push(
      {
        id: `${sourceId}:fill`,
        type: "fill",
        source: sourceId,
        paint: {
          "fill-color": inset.regionStyle.fill.color,
          "fill-opacity": inset.regionStyle.fill.opacity,
          "fill-antialias": false,
        },
      },
      {
        id: `${sourceId}:outline`,
        type: "line",
        source: sourceId,
        layout: { "line-join": "round" },
        paint: {
          "line-color": inset.regionStyle.stroke.color,
          "line-opacity": inset.regionStyle.stroke.opacity,
          "line-width": inset.regionStyle.stroke.width,
        },
      },
    );
  }

  for (const tr of inset.traces) {
    const traceId = `inset:${inset.id}:trace:${tr.id}`;
    style.sources[traceId] = { type: "geojson", data: tr.geometry, tolerance: 0.125 };
    style.layers.push({
      id: traceId,
      type: "line",
      source: traceId,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": tr.stroke.color,
        "line-width": tr.stroke.width,
        "line-opacity": tr.stroke.opacity,
      },
    });
  }

  return style;
}

type FrameMap = Pick<MapLibreMap, "setPaintProperty" | "getSource" | "getLayer" | "getContainer" | "unproject">;

/** Fade quiet labels before the viewport would cut through them. Keep
 * collision placement stable by changing only paint, never the label filter. */
function applyLabelEdgeFade(map: FrameMap, camera: FrameState["camera"]): void {
  const labelLayerIds = ["labels", "places-country", "places-settlement"].filter((id) =>
    Boolean(map.getLayer(id)),
  );
  if (labelLayerIds.length === 0) return;
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  const { size, maxWidthEm, lineHeight, haloWidth } = LABEL_METRICS;
  // Reserve half of a centered 10 em, three-line label plus halo clearance.
  const x = maxWidthEm * size / 2 + 2 * haloWidth;
  const y = 3 * lineHeight / 2 + 2 * haloWidth;
  const corners: [number, number][] = [
    [x, y], [width - x, y], [width - x, height - y], [x, height - y],
  ];
  const edge = corners.map((point) => map.unproject(point).toArray());
  edge.push(edge[0]);
  // The distance expression uses meters. Approximate one line of fade at
  // the camera latitude, recalculated from the current pose on every seek.
  const meters = lineHeight * METERS_PER_PIXEL_AT_ZOOM_ZERO * Math.cos(camera.center[1] * Math.PI / 180)
    / 2 ** camera.zoom;
  const opacityExpr = [
    "case", ["within", { type: "Polygon", coordinates: [edge] }],
    ["interpolate", ["linear"], ["distance", { type: "LineString", coordinates: edge }], 0, 0, meters, 1],
    0,
  ];
  for (const id of labelLayerIds) {
    map.setPaintProperty(id, "text-opacity", opacityExpr);
  }
}

/** After jumpTo, update geometry and paint before waiting for MapLibre idle. */
export function applyFrameLayers(
  map: FrameMap,
  frame: Pick<FrameState, "camera" | "regions" | "traces">,
): void {
  applyLabelEdgeFade(map, frame.camera);
  applyRegionPaint(map, frame.regions);
  for (const trace of frame.traces) {
    const id = `trace:${trace.id}`;
    const source = map.getSource<GeoJSONSource>(id);
    if (!source) throw new Error(`Missing trace source ${id}`);
    source.setData(trace.geometry);
    map.setPaintProperty(id, "line-opacity", trace.visible ? trace.stroke.opacity : 0);
  }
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

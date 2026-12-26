import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";
import { feature as topoFeature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import type { BundledAssetPaths, RegionIndexFile, RegionMetadata } from "./types.js";

export { DATASET_VERSION } from "./types.js";
export type { BundledAssetPaths, RegionIndexFile, RegionMetadata } from "./types.js";
export {
  largestPolygon,
  pointInGeometry,
  pointInPolygonRings,
  pointInRing,
  polygonArea,
  ringArea,
  ringCentroid,
} from "./geometry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, "../assets");

export function getBundledAssetPaths(): BundledAssetPaths {
  return {
    assetsDir: ASSETS_DIR,
    topoJsonPath: path.join(ASSETS_DIR, "ne-10m-admin-0.topo.json"),
    indexJsonPath: path.join(ASSETS_DIR, "ne-10m-admin-0-index.json"),
    basemapDir: path.join(ASSETS_DIR, "basemap"),
    basemapLandPath: path.join(ASSETS_DIR, "basemap", "land.geojson"),
    basemapBoundariesPath: path.join(ASSETS_DIR, "basemap", "boundaries.geojson"),
    basemapLabelsPath: path.join(ASSETS_DIR, "basemap", "labels.geojson"),
    fontsDir: path.join(ASSETS_DIR, "fonts"),
    glyphsDir: path.join(ASSETS_DIR, "glyphs"),
  };
}

let cachedIndex: RegionIndexFile | null = null;
let cachedGeometryMap: Map<string, Polygon | MultiPolygon> | null = null;

/**
 * Load the lightweight prebuilt metadata index (<100 KB, no TopoJSON decoding).
 */
export function loadRegionIndex(): RegionIndexFile {
  if (cachedIndex) return cachedIndex;
  const { indexJsonPath } = getBundledAssetPaths();
  cachedIndex = JSON.parse(fs.readFileSync(indexJsonPath, "utf8")) as RegionIndexFile;
  return cachedIndex;
}

export interface CountryTopoProperties {
  adm0A3: string;
  isoA2: string | null;
  isoA3: string | null;
  name: string;
}

/**
 * Decode all Admin-0 geometries from the compact TopoJSON and cache by ADM0_A3.
 */
export function loadRegionGeometries(): Map<string, Polygon | MultiPolygon> {
  if (cachedGeometryMap) return cachedGeometryMap;
  const { topoJsonPath } = getBundledAssetPaths();
  const topo = JSON.parse(fs.readFileSync(topoJsonPath, "utf8")) as Topology<{
    countries: GeometryCollection<CountryTopoProperties>;
  }>;
  const fc = topoFeature(topo, topo.objects.countries) as FeatureCollection<
    Polygon | MultiPolygon,
    CountryTopoProperties
  >;
  const map = new Map<string, Polygon | MultiPolygon>();
  for (const feat of fc.features) {
    if (feat.properties?.adm0A3 && feat.geometry) {
      map.set(feat.properties.adm0A3, feat.geometry);
    }
  }
  cachedGeometryMap = map;
  return map;
}

/**
 * Get the decoded Polygon/MultiPolygon geometry for a single ADM0_A3 code.
 */
export function getRegionGeometry(adm0A3: string): Polygon | MultiPolygon | undefined {
  return loadRegionGeometries().get(adm0A3.toUpperCase());
}

/**
 * Helper to look up metadata by ADM0_A3 from the lightweight index.
 */
export function getRegionMetadataByAdm0A3(adm0A3: string): RegionMetadata | undefined {
  const upper = adm0A3.toUpperCase();
  return loadRegionIndex().features.find((f) => f.adm0A3 === upper);
}

/**
 * Read a bundled GeoJSON basemap file (land, boundaries, or labels).
 */
export function loadBasemapGeoJson(kind: "land" | "boundaries" | "labels"): FeatureCollection {
  const paths = getBundledAssetPaths();
  const filePath =
    kind === "land"
      ? paths.basemapLandPath
      : kind === "boundaries"
        ? paths.basemapBoundariesPath
        : paths.basemapLabelsPath;
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as FeatureCollection;
}

export type Admin0Feature = Feature<Polygon | MultiPolygon, CountryTopoProperties>;

import fs from "node:fs";
import path from "node:path";

export {
  EMPTY_MULTI_LINESTRING,
  extractRegionExteriorRings,
  precomputeTraceLines,
  sliceTraceGeometry,
  THEME_TRACE_DEFAULTS,
} from "./trace-math.js";
export type {
  PrecomputedTraceGeometry,
  PrecomputedTracePart,
  ThemeTraceDefaults,
} from "./trace-math.js";

function validateCoord(pos: unknown): [number, number] | null {
  if (!Array.isArray(pos) || pos.length < 2) return null;
  const lng = pos[0];
  const lat = pos[1];
  if (
    typeof lng !== "number" ||
    typeof lat !== "number" ||
    !Number.isFinite(lng) ||
    !Number.isFinite(lat) ||
    lng < -180 ||
    lng > 180 ||
    lat < -90 ||
    lat > 90
  ) {
    return null;
  }
  return [lng, lat];
}

function validateLineCoords(raw: unknown): [number, number][] | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const coords: [number, number][] = [];
  for (const pos of raw) {
    const c = validateCoord(pos);
    if (!c) return null;
    coords.push(c);
  }
  return coords;
}

function extractLinesFromGeometry(geom: unknown): [number, number][][] | null {
  if (!geom || typeof geom !== "object" || Array.isArray(geom)) return null;
  const g = geom as Record<string, unknown>;
  if (g.type === "LineString") {
    const line = validateLineCoords(g.coordinates);
    return line ? [line] : null;
  }
  if (g.type === "MultiLineString") {
    if (!Array.isArray(g.coordinates) || g.coordinates.length === 0) return null;
    const lines: [number, number][][] = [];
    for (const part of g.coordinates) {
      const line = validateLineCoords(part);
      if (!line) return null;
      lines.push(line);
    }
    return lines;
  }
  return null;
}

export type LoadTraceGeoJsonResult =
  | { ok: true; resolvedPath: string; lines: [number, number][][] }
  | { ok: false; message: string; hint?: string };

/**
 * Load and validate a local scene-relative GeoJSON file containing LineString / MultiLineString
 * geometry (directly, inside a Feature, or inside a non-empty FeatureCollection).
 */
export function loadTraceGeoJson(filePath: string, scenePath?: string): LoadTraceGeoJsonResult {
  const baseDir = scenePath ? path.dirname(path.resolve(scenePath)) : process.cwd();
  const resolvedPath = path.isAbsolute(filePath) ? filePath : path.resolve(baseDir, filePath);

  if (!fs.existsSync(resolvedPath)) {
    return {
      ok: false,
      message: `GeoJSON trace file not found at "${resolvedPath}".`,
      hint: "Check the path relative to the scene file's directory.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(resolvedPath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      message: `Failed reading or parsing GeoJSON trace file "${resolvedPath}": ${
        err instanceof Error ? err.message : String(err)
      }`,
      hint: "Ensure the file exists, is readable, and contains valid GeoJSON.",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      message: `GeoJSON trace file "${resolvedPath}" root must be a JSON object.`,
      hint: "Provide a LineString, MultiLineString, Feature, or FeatureCollection of line geometries.",
    };
  }

  const obj = parsed as Record<string, unknown>;
  let lines: [number, number][][] | null = null;

  if (obj.type === "LineString" || obj.type === "MultiLineString") {
    lines = extractLinesFromGeometry(obj);
  } else if (obj.type === "Feature") {
    lines = extractLinesFromGeometry(obj.geometry);
  } else if (obj.type === "FeatureCollection") {
    if (Array.isArray(obj.features) && obj.features.length > 0) {
      const collected: [number, number][][] = [];
      let allValid = true;
      for (const feat of obj.features) {
        if (!feat || typeof feat !== "object" || Array.isArray(feat)) {
          allValid = false;
          break;
        }
        const fObj = feat as Record<string, unknown>;
        if (fObj.type !== "Feature") {
          allValid = false;
          break;
        }
        const partLines = extractLinesFromGeometry(fObj.geometry);
        if (!partLines) {
          allValid = false;
          break;
        }
        collected.push(...partLines);
      }
      if (allValid && collected.length > 0) {
        lines = collected;
      }
    }
  }

  if (!lines || lines.length === 0) {
    return {
      ok: false,
      message: `GeoJSON trace file "${resolvedPath}" does not contain valid LineString or MultiLineString geometry.`,
      hint: "Provide valid LineString/MultiLineString coordinates with >= 2 finite [lng, lat] positions per line.",
    };
  }

  return { ok: true, resolvedPath, lines };
}

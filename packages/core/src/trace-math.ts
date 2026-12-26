import type { MultiLineString, MultiPolygon, Polygon } from "geojson";
import { lngLatToMercator, mercatorToLngLat } from "./math.js";
import type { SceneV0Type } from "./schema.js";

export interface ThemeTraceDefaults {
  color: string;
  opacity: number;
  width: number;
}

export const THEME_TRACE_DEFAULTS: Record<SceneV0Type["theme"], ThemeTraceDefaults> = {
  "editorial-light": {
    color: "#580721",
    opacity: 1,
    width: 3.5,
  },
  "editorial-dark": {
    color: "#FFE49C",
    opacity: 1,
    width: 3.5,
  },
  "caspian-night": {
    color: "#FFF2BF",
    opacity: 1,
    width: 3.5,
  },
};

export interface PrecomputedTracePart {
  readonly coords: [number, number][];
  readonly mercator: [number, number][];
  readonly cumulative: number[];
  readonly startLength: number;
  readonly length: number;
}

export interface PrecomputedTraceGeometry {
  readonly parts: PrecomputedTracePart[];
  readonly totalLength: number;
}

export const EMPTY_MULTI_LINESTRING: MultiLineString = {
  type: "MultiLineString",
  coordinates: [],
};

/**
 * Extract exterior rings from a Polygon or MultiPolygon in deterministic dataset/polygon order.
 * Holes are omitted per §6.6 ("default exterior only"), and disjoint rings are never connected.
 */
export function extractRegionExteriorRings(
  geometry: Polygon | MultiPolygon,
): [number, number][][] {
  const rings: [number, number][][] = [];
  if (geometry.type === "Polygon") {
    const outer = geometry.coordinates[0];
    if (outer && outer.length >= 2) {
      rings.push(outer.map((c) => [c[0], c[1]]));
    }
  } else if (geometry.type === "MultiPolygon") {
    for (const poly of geometry.coordinates) {
      const outer = poly[0];
      if (outer && outer.length >= 2) {
        rings.push(outer.map((c) => [c[0], c[1]]));
      }
    }
  }
  return rings;
}

/**
 * Precompute planar Web Mercator cumulative lengths for each trace part in sequential order.
 */
export function precomputeTraceLines(lines: [number, number][][]): PrecomputedTraceGeometry {
  const parts: PrecomputedTracePart[] = [];
  let runningTotal = 0;

  for (const rawLine of lines) {
    if (rawLine.length < 2) continue;
    const coords: [number, number][] = rawLine.map((c) => [c[0], c[1]]);
    const mercator: [number, number][] = coords.map((c) => lngLatToMercator(c));
    const cumulative: number[] = [0];
    let partLen = 0;

    for (let i = 1; i < mercator.length; i++) {
      const dx = mercator[i][0] - mercator[i - 1][0];
      const dy = mercator[i][1] - mercator[i - 1][1];
      partLen += Math.hypot(dx, dy);
      cumulative.push(partLen);
    }

    parts.push({
      coords,
      mercator,
      cumulative,
      startLength: runningTotal,
      length: partLen,
    });
    runningTotal += partLen;
  }

  return {
    parts,
    totalLength: runningTotal,
  };
}

/**
 * Deterministically slice a precomputed trace at cumulative-length fraction `progress` in [0, 1].
 * - progress <= 0 or totalLength <= 0 -> empty MultiLineString (zero stray starting dots).
 * - progress >= 1 -> full parts in deterministic dataset/ring order (never joining disjoint rings).
 * - 0 < progress < 1 -> sequential slicing across parts in Web Mercator space.
 */
export function sliceTraceGeometry(
  precomputed: PrecomputedTraceGeometry,
  progress: number,
): MultiLineString {
  if (!Number.isFinite(progress) || progress <= 0 || precomputed.totalLength <= 0) {
    return { type: "MultiLineString", coordinates: [] };
  }

  if (progress >= 1) {
    return {
      type: "MultiLineString",
      coordinates: precomputed.parts
        .filter((p) => p.coords.length >= 2 && p.length > 0)
        .map((p) => p.coords.map((c) => [c[0], c[1]])),
    };
  }

  const target = progress * precomputed.totalLength;
  const outCoords: [number, number][][] = [];

  for (const part of precomputed.parts) {
    if (part.length <= 0 || part.coords.length < 2) continue;
    if (target <= part.startLength) break;

    const partEnd = part.startLength + part.length;
    if (target >= partEnd) {
      outCoords.push(part.coords.map((c) => [c[0], c[1]]));
      continue;
    }

    const localTarget = target - part.startLength;
    const sliced: [number, number][] = [[part.coords[0][0], part.coords[0][1]]];

    for (let i = 0; i < part.coords.length - 1; i++) {
      const segStart = part.cumulative[i];
      const segEnd = part.cumulative[i + 1];
      if (segEnd <= localTarget) {
        sliced.push([part.coords[i + 1][0], part.coords[i + 1][1]]);
        if (segEnd === localTarget) break;
      } else {
        const segLen = segEnd - segStart;
        if (segLen > 0) {
          const frac = (localTarget - segStart) / segLen;
          const mx = part.mercator[i][0] + (part.mercator[i + 1][0] - part.mercator[i][0]) * frac;
          const my = part.mercator[i][1] + (part.mercator[i + 1][1] - part.mercator[i][1]) * frac;
          sliced.push(mercatorToLngLat([mx, my]));
        }
        break;
      }
    }

    if (sliced.length >= 2) {
      outCoords.push(sliced);
    }
    break;
  }

  return {
    type: "MultiLineString",
    coordinates: outCoords,
  };
}

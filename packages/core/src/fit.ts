import type { RegionMetadata } from "@terrastudio/data";
import type { ErrorCode } from "./errors.js";
import {
  clampMercatorY,
  lngLatToMercator,
  mercatorToLngLat,
  normalizeBearing,
  normalizePadding,
  type PaddingTRBL,
  viewportMinZoom,
} from "./math.js";

export interface ResolvedCameraPose {
  center: [number, number]; // [lng, lat]
  zoom: number;
  bearing: number; // normalized (-180, 180]
  pitch: number;
}

export type FitResolutionResult =
  | { ok: true; pose: ResolvedCameraPose }
  | { ok: false; code: ErrorCode; message: string; hint?: string };

/**
 * Pure-Node viewport-aware look.fit math per docs/v0-spec.md §6.4:
 * - Reads precomputed [minLng, minLat, maxLng, maxLat] bboxes from metadata index
 * - Rejects crossesAntimeridian or >180° longitude span with FIT_ANTIMERIDIAN
 * - Rejects padding leaving <= 0 fit area with FIT_PADDING_EXCEEDS_VIEWPORT
 * - Rotates the 4 union Mercator bbox corners by -bearing when bearing !== 0
 * - Applies asymmetric padding center offset + vertical Mercator clamp + bearing normalization
 */
export function resolveFitCamera(params: {
  regions: RegionMetadata[];
  padding?: number | PaddingTRBL;
  defaultPadding: PaddingTRBL;
  maxZoom?: number;
  bearing: number;
  pitch: number;
  viewportWidth: number;
  viewportHeight: number;
}): FitResolutionResult {
  const {
    regions,
    padding,
    defaultPadding,
    maxZoom,
    bearing,
    pitch,
    viewportWidth,
    viewportHeight,
  } = params;

  if (regions.length === 0) {
    return {
      ok: false,
      code: "FIT_EMPTY",
      message: "Fit regions produced an empty bounding box.",
    };
  }

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  for (const r of regions) {
    if (r.crossesAntimeridian) {
      return {
        ok: false,
        code: "FIT_ANTIMERIDIAN",
        message: `Region "${r.adm0A3}" (${r.name}) crosses the antimeridian (±180°), which is rejected by look.fit in v0.`,
        hint: "Use an explicit { center, zoom } camera pose for antimeridian-crossing regions in v0.",
      };
    }
    const [rMinLng, rMinLat, rMaxLng, rMaxLat] = r.bbox;
    if (rMinLng < minLng) minLng = rMinLng;
    if (rMinLat < minLat) minLat = rMinLat;
    if (rMaxLng > maxLng) maxLng = rMaxLng;
    if (rMaxLat > maxLat) maxLat = rMaxLat;
  }

  if (!Number.isFinite(minLng) || !Number.isFinite(maxLng) || minLng > maxLng || minLat > maxLat) {
    return {
      ok: false,
      code: "FIT_EMPTY",
      message: "Fit regions produced an empty bounding box.",
    };
  }

  if (maxLng - minLng > 180) {
    return {
      ok: false,
      code: "FIT_ANTIMERIDIAN",
      message: `Union bounding box longitude span (${(maxLng - minLng).toFixed(2)}°) exceeds 180°, which is rejected by look.fit in v0.`,
      hint: "Use an explicit { center, zoom } camera pose for wide global spans in v0.",
    };
  }

  const pad = normalizePadding(padding, defaultPadding);
  const availW = viewportWidth - (pad.left + pad.right);
  const availH = viewportHeight - (pad.top + pad.bottom);
  if (availW <= 0 || availH <= 0) {
    return {
      ok: false,
      code: "FIT_PADDING_EXCEEDS_VIEWPORT",
      message: `Fit padding (T:${pad.top}, R:${pad.right}, B:${pad.bottom}, L:${pad.left}) leaves non-positive fit area (${availW}×${availH} px) in ${viewportWidth}×${viewportHeight} viewport.`,
      hint: "Reduce fit padding so left + right < viewportWidth and top + bottom < viewportHeight.",
    };
  }

  // Convert union bbox to normalized Web Mercator [0, 1]^2
  // Note: north (maxLat) has smaller Mercator y than south (minLat)
  const [minX, minY] = lngLatToMercator([minLng, maxLat]);
  const [maxX, maxY] = lngLatToMercator([maxLng, minLat]);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  const normBearing = normalizeBearing(bearing);
  let spanX = maxX - minX;
  let spanY = maxY - minY;

  if (normBearing !== 0) {
    // Rotate the 4 union Mercator bbox corners by -bearing around (cx, cy)
    const rad = (-normBearing * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const corners: [number, number][] = [
      [minX - cx, minY - cy],
      [maxX - cx, minY - cy],
      [maxX - cx, maxY - cy],
      [minX - cx, maxY - cy],
    ];
    let rMinX = Infinity;
    let rMaxX = -Infinity;
    let rMinY = Infinity;
    let rMaxY = -Infinity;
    for (const [dx, dy] of corners) {
      const rx = dx * cos - dy * sin;
      const ry = dx * sin + dy * cos;
      if (rx < rMinX) rMinX = rx;
      if (rx > rMaxX) rMaxX = rx;
      if (ry < rMinY) rMinY = ry;
      if (ry > rMaxY) rMaxY = ry;
    }
    spanX = rMaxX - rMinX;
    spanY = rMaxY - rMinY;
  }

  const zoomX = spanX > 0 ? Math.log2(availW / (512 * spanX)) : Infinity;
  const zoomY = spanY > 0 ? Math.log2(availH / (512 * spanY)) : Infinity;
  const minZ = viewportMinZoom(viewportHeight);
  const rawZoom = Math.min(zoomX, zoomY, maxZoom ?? 22, 22);
  const zoom = Math.max(minZ, rawZoom);

  // Asymmetric padding offset: fit center shifts from viewport center by (dxPx, dyPx)
  const dxPx = (pad.left - pad.right) / 2;
  const dyPx = (pad.top - pad.bottom) / 2;
  const worldSize = 512 * Math.pow(2, zoom);

  let offX = -dxPx;
  let offY = -dyPx;
  if (normBearing !== 0) {
    const rad = (normBearing * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rx = offX * cos - offY * sin;
    const ry = offX * sin + offY * cos;
    offX = rx;
    offY = ry;
  }

  const camX = cx + offX / worldSize;
  const camY = clampMercatorY(cy + offY / worldSize, zoom, viewportHeight);
  const center = mercatorToLngLat([camX, camY]);

  return {
    ok: true,
    pose: {
      center,
      zoom,
      bearing: normBearing,
      pitch,
    },
  };
}

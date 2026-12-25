export type CanvasPresetName = "9:16" | "16:9";
export type EasingName = "linear" | "easeIn" | "easeOut" | "easeInOut";

export interface PaddingTRBL {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const PRESET_DIMS: Record<CanvasPresetName, { width: number; height: number }> = {
  "9:16": { width: 1080, height: 1920 },
  "16:9": { width: 1920, height: 1080 },
};

export const DEFAULT_FIT_PADDING: Record<CanvasPresetName, PaddingTRBL> = {
  "9:16": { top: 220, right: 80, bottom: 280, left: 80 },
  "16:9": { top: 96, right: 144, bottom: 144, left: 144 },
};

export const INSET_DEFAULT_PADDING: PaddingTRBL = {
  top: 24,
  right: 24,
  bottom: 24,
  left: 24,
};

export const MAX_MERCATOR_LAT = 85.05112877980659;

export function viewportMinZoom(heightPx: number): number {
  return Math.max(0, Math.log2(heightPx / 512));
}

export function mod360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/**
 * Canonical bearing in (-180, 180], matching MapLibre GL JS bearing normalization.
 */
export function normalizeBearing(deg: number): number {
  const m = mod360(deg + 180) - 180;
  return m === -180 || Object.is(m, -0) ? (m === -180 ? 180 : 0) : m;
}

/**
 * Shortest-arc signed delta from b0 to b1 in [-180, 180).
 */
export function shortestArcDelta(b0: number, b1: number): number {
  const d = mod360(b1 - b0 + 180) - 180;
  return Object.is(d, -0) ? 0 : d;
}

/**
 * Shortest angular distance in [0, 180] between two bearings.
 */
export function angularDiff(a: number, b: number): number {
  const d = mod360(a - b + 180) - 180;
  return Math.abs(d === -180 ? 180 : d);
}

/**
 * Convert [lng, lat] to normalized Web Mercator [x, y] in [0, 1]^2.
 */
export function lngLatToMercator([lng, lat]: [number, number]): [number, number] {
  const x = (lng + 180) / 360;
  const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  const sinLat = Math.sin((clampedLat * Math.PI) / 180);
  const y = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  return [x, y];
}

/**
 * Convert normalized Web Mercator [x, y] back to [lng, lat].
 */
export function mercatorToLngLat([x, y]: [number, number]): [number, number] {
  const lng = x * 360 - 180;
  const clampedY = Math.max(0, Math.min(1, y));
  const y2 = 180 - clampedY * 360;
  const lat = (360 / Math.PI) * Math.atan(Math.exp((y2 * Math.PI) / 180)) - 90;
  return [lng, lat];
}

/**
 * Vertical Web Mercator center clamp matching MapLibre GL JS 5.24.2 viewport coverage constraint.
 */
export function clampMercatorY(y: number, zoom: number, viewportHeightPx: number): number {
  const worldSize = 512 * Math.pow(2, zoom);
  const halfViewportWorldY = viewportHeightPx / 2 / worldSize;
  if (halfViewportWorldY >= 0.5) return 0.5;
  return Math.max(halfViewportWorldY, Math.min(1 - halfViewportWorldY, y));
}

export function evaluateEasing(easing: EasingName, rawU: number): number {
  const u = Math.max(0, Math.min(1, rawU));
  switch (easing) {
    case "linear":
      return u;
    case "easeIn":
      return u * u * u;
    case "easeOut": {
      const k = 1 - u;
      return 1 - k * k * k;
    }
    case "easeInOut": {
      if (u < 0.5) return 4 * u * u * u;
      const k = 1 - u;
      return 1 - 4 * k * k * k;
    }
  }
}

export function parseHexColor(hex: string): { rgb: string; alpha: number } {
  const upper = hex.toUpperCase();
  if (upper.length === 7) {
    return { rgb: upper, alpha: 1 };
  }
  const rgb = upper.slice(0, 7);
  const aa = parseInt(upper.slice(7, 9), 16);
  return { rgb, alpha: aa / 255 };
}

export interface InsetPixelRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  widthPx: number;
  heightPx: number;
}

export function computeInsetRect(
  frame: { x: number; y: number; width: number; height: number },
  canvasW: number,
  canvasH: number,
): InsetPixelRect {
  const left = Math.round(frame.x * canvasW);
  const right = Math.round((frame.x + frame.width) * canvasW);
  const top = Math.round(frame.y * canvasH);
  const bottom = Math.round((frame.y + frame.height) * canvasH);
  return {
    left,
    right,
    top,
    bottom,
    widthPx: right - left,
    heightPx: bottom - top,
  };
}

/**
 * Shared layer visibility & linear opacity ramp per docs/v0-spec.md §5.2.
 * - Zero-width window (start === end): always 0 (silent no-op).
 * - end < durationSeconds: half-open [start, end).
 * - end === durationSeconds: closed [start, durationSeconds].
 * - Proportional fade scaling when fadeIn + fadeOut > end - start.
 */
export function computeWindowOpacity(
  t: number,
  window: { start: number; end: number },
  durationSeconds: number,
  fadeIn: number,
  fadeOut: number,
): number {
  const L = window.end - window.start;
  if (L <= 0) return 0;

  const isEndClosed = window.end === durationSeconds;
  const active = isEndClosed
    ? t >= window.start && t <= window.end
    : t >= window.start && t < window.end;
  if (!active) return 0;

  let effFadeIn = fadeIn;
  let effFadeOut = fadeOut;
  if (effFadeIn + effFadeOut > L) {
    const scale = L / (effFadeIn + effFadeOut);
    effFadeIn *= scale;
    effFadeOut *= scale;
  }

  const inRamp = effFadeIn > 0 ? Math.min(1, (t - window.start) / effFadeIn) : 1;
  const outRamp = effFadeOut > 0 ? Math.min(1, (window.end - t) / effFadeOut) : 1;
  return Math.max(0, Math.min(inRamp, outRamp));
}

export function normalizePadding(
  padding: number | PaddingTRBL | undefined,
  fallback: PaddingTRBL,
): PaddingTRBL {
  if (padding === undefined) return { ...fallback };
  if (typeof padding === "number") {
    return { top: padding, right: padding, bottom: padding, left: padding };
  }
  return { ...padding };
}

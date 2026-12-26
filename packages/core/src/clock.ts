import type { MultiLineString } from "geojson";
import { TerraStudioError } from "./errors.js";
import type { ResolvedCameraPose } from "./fit.js";
import {
  clampMercatorY,
  computeWindowOpacity,
  evaluateEasing,
  mercatorToLngLat,
  normalizeBearing,
  shortestArcDelta,
} from "./math.js";
import { sliceTraceGeometry } from "./trace.js";
import type {
  ResolvedCalloutLayer,
  ResolvedKeyframe,
  ResolvedRegionHighlightLayer,
  ResolvedScene,
  ResolvedTraceLayer,
} from "./validate.js";

export type Seconds = number;

export interface CameraState {
  center: [number, number]; // [lng, lat]
  zoom: number;
  bearing: number; // canonical (-180, 180]
  pitch: number;
}

export interface RegionLayerState {
  id: string;
  regions: string[]; // deduplicated ADM0_A3 codes
  visible: boolean;
  opacity: number; // window ramp opacity in [0, 1]
  dim: {
    enabled: boolean;
    color: string; // #RRGGBB
    opacity: number; // effective opacity (base * AA/255 * ramp; 0 when !enabled)
  };
  fill: {
    color: string; // #RRGGBB
    opacity: number; // effective opacity (base * AA/255 * ramp)
  };
  stroke: {
    color: string; // #RRGGBB
    opacity: number; // effective opacity (AA/255 * ramp)
    width: number;
  };
}

export interface TraceLayerState {
  id: string;
  visible: boolean;
  progress: number; // eased cumulative-length fraction in [0, 1]
  opacity: number; // window fadeOut ramp in [0, 1]
  stroke: {
    color: string; // #RRGGBB
    opacity: number; // effective opacity (AA/255 * opacity; 0 when !visible)
    width: number;
  };
  geometry: MultiLineString; // empty MultiLineString when !visible or progress === 0
}

export interface CalloutState {
  id: string;
  visible: boolean;
  opacity: number; // window fadeIn/fadeOut ramp in [0, 1]
  anchor: [number, number]; // [lng, lat]
  regionCode?: string; // ADM0_A3 when region-anchored
  title: string;
  subtitle?: string;
  placement: "above" | "below" | "left" | "right";
}

export interface InsetState {
  id: string;
}

export interface GeographicLayerRef {
  type: "regionHighlight" | "trace";
  id: string;
}

export interface FrameState {
  timeSeconds: Seconds;
  frameIndex: number;
  camera: CameraState;
  /** Authored scene z-order across regionHighlight and trace layers. */
  geographicLayerOrder: GeographicLayerRef[];
  regions: RegionLayerState[];
  traces: TraceLayerState[];
  callouts: CalloutState[];
  insets: InsetState[];
}

export interface ClockCore {
  seek(timeSeconds: Seconds): FrameState;
  readonly durationSeconds: Seconds;
  readonly fps: number;
  readonly frameCount: number;
}

function isWindowActive(
  t: number,
  window: { start: number; end: number },
  durationSeconds: number,
): boolean {
  if (window.end <= window.start) return false;
  return window.end === durationSeconds
    ? t >= window.start && t <= window.end
    : t >= window.start && t < window.end;
}

function evaluateCamera(
  keyframes: ResolvedKeyframe[],
  t: number,
  viewportHeightPx: number,
): CameraState {
  const first = keyframes[0];
  if (t <= first.t || keyframes.length === 1) {
    return cloneCamera(first.pose);
  }

  const last = keyframes[keyframes.length - 1];
  if (t >= last.t) {
    // Final-keyframe hold rule (§6.4): holds through durationSeconds
    return cloneCamera(last.pose);
  }

  // Find segment [kf0, kf1] containing t
  let idx = 0;
  for (let i = 0; i < keyframes.length - 1; i++) {
    if (t >= keyframes[i].t && t <= keyframes[i + 1].t) {
      idx = i;
      break;
    }
  }

  const kf0 = keyframes[idx];
  const kf1 = keyframes[idx + 1];
  const span = kf1.t - kf0.t;
  const u = span > 0 ? (t - kf0.t) / span : 1;
  const s = evaluateEasing(kf1.easing, u);

  const z0 = kf0.pose.zoom;
  const z1 = kf1.pose.zoom;
  const z = z0 + (z1 - z0) * s;

  const w =
    Math.abs(z1 - z0) < 1e-6
      ? s
      : (Math.pow(2, -z0) - Math.pow(2, -z)) / (Math.pow(2, -z0) - Math.pow(2, -z1));

  const x = kf0.mercator[0] + (kf1.mercator[0] - kf0.mercator[0]) * w;
  const y = clampMercatorY(
    kf0.mercator[1] + (kf1.mercator[1] - kf0.mercator[1]) * w,
    z,
    viewportHeightPx,
  );
  const center = mercatorToLngLat([x, y]);
  const bearing = normalizeBearing(
    kf0.pose.bearing + shortestArcDelta(kf0.pose.bearing, kf1.pose.bearing) * s,
  );
  const pitch = kf0.pose.pitch + (kf1.pose.pitch - kf0.pose.pitch) * s;

  return { center, zoom: z, bearing, pitch };
}

function cloneCamera(pose: ResolvedCameraPose): CameraState {
  return {
    center: [pose.center[0], pose.center[1]],
    zoom: pose.zoom,
    bearing: pose.bearing,
    pitch: pose.pitch,
  };
}

function evaluateRegionLayer(
  layer: ResolvedRegionHighlightLayer,
  timeSeconds: number,
  durationSeconds: number,
): RegionLayerState {
  const ramp = computeWindowOpacity(
    timeSeconds,
    layer.window,
    durationSeconds,
    layer.fadeIn,
    layer.fadeOut,
  );
  const visible = ramp > 0;
  return {
    id: layer.id,
    regions: [...layer.regions],
    visible,
    opacity: ramp,
    dim: {
      enabled: layer.dim.enabled,
      color: layer.dim.color,
      opacity: layer.dim.enabled ? layer.dim.baseOpacity * ramp : 0,
    },
    fill: {
      color: layer.fill.color,
      opacity: layer.fill.baseOpacity * ramp,
    },
    stroke: {
      color: layer.stroke.color,
      opacity: layer.stroke.baseOpacity * ramp,
      width: layer.stroke.width,
    },
  };
}

function evaluateTraceLayer(
  layer: ResolvedTraceLayer,
  timeSeconds: number,
  durationSeconds: number,
): TraceLayerState {
  if (!isWindowActive(timeSeconds, layer.window, durationSeconds)) {
    return {
      id: layer.id,
      visible: false,
      progress: 0,
      opacity: 0,
      stroke: {
        color: layer.stroke.color,
        opacity: 0,
        width: layer.stroke.width,
      },
      geometry: { type: "MultiLineString", coordinates: [] },
    };
  }

  const opacity = computeWindowOpacity(
    timeSeconds,
    layer.window,
    durationSeconds,
    0,
    layer.fadeOut,
  );
  const d = layer.drawDuration;
  const progress =
    d === 0
      ? 1
      : evaluateEasing(
          layer.easing,
          Math.max(0, Math.min(1, (timeSeconds - layer.window.start) / d)),
        );

  const geometry =
    opacity > 0 && progress > 0
      ? sliceTraceGeometry(layer.geometry, progress)
      : { type: "MultiLineString" as const, coordinates: [] };

  const visible = opacity > 0 && progress > 0 && geometry.coordinates.length > 0;

  return {
    id: layer.id,
    visible,
    progress,
    opacity,
    stroke: {
      color: layer.stroke.color,
      opacity: visible ? layer.stroke.baseOpacity * opacity : 0,
      width: layer.stroke.width,
    },
    geometry,
  };
}

function evaluateCalloutLayer(
  layer: ResolvedCalloutLayer,
  timeSeconds: number,
  durationSeconds: number,
): CalloutState {
  const opacity = computeWindowOpacity(
    timeSeconds,
    layer.window,
    durationSeconds,
    layer.fadeIn,
    layer.fadeOut,
  );
  return {
    id: layer.id,
    visible: opacity > 0,
    opacity,
    anchor: [layer.anchor[0], layer.anchor[1]],
    ...(layer.regionCode ? { regionCode: layer.regionCode } : {}),
    title: layer.title,
    ...(layer.subtitle !== undefined ? { subtitle: layer.subtitle } : {}),
    placement: layer.placement,
  };
}

export function createClock(scene: ResolvedScene): ClockCore {
  const { durationSeconds, fps, frameCount, height } = scene.canvas;
  const geographicLayerOrder: GeographicLayerRef[] = scene.layers
    .filter(
      (l): l is ResolvedRegionHighlightLayer | ResolvedTraceLayer =>
        l.type === "regionHighlight" || l.type === "trace",
    )
    .map((l) => ({ type: l.type, id: l.id }));

  return {
    durationSeconds,
    fps,
    frameCount,
    seek(timeSeconds: Seconds): FrameState {
      if (!Number.isFinite(timeSeconds) || timeSeconds < 0 || timeSeconds > durationSeconds) {
        throw new TerraStudioError(
          "TIME_OUT_OF_RANGE",
          `Seek time ${timeSeconds} s is outside [0, ${durationSeconds}].`,
          { hint: `Provide a timestamp in [0, ${durationSeconds}].` },
        );
      }

      const camera = evaluateCamera(scene.camera.keyframes, timeSeconds, height);
      const regions = scene.regionLayers.map((layer) =>
        evaluateRegionLayer(layer, timeSeconds, durationSeconds),
      );
      const traces = scene.traceLayers.map((layer) =>
        evaluateTraceLayer(layer, timeSeconds, durationSeconds),
      );
      const callouts = scene.calloutLayers.map((layer) =>
        evaluateCalloutLayer(layer, timeSeconds, durationSeconds),
      );

      return {
        timeSeconds,
        frameIndex: Math.round(timeSeconds * fps),
        camera,
        geographicLayerOrder: geographicLayerOrder.map((ref) => ({ ...ref })),
        regions,
        traces,
        callouts,
        insets: [],
      };
    },
  };
}

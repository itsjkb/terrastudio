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
import type { ResolvedKeyframe, ResolvedScene } from "./validate.js";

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
}

export interface CalloutState {
  id: string;
}

export interface InsetState {
  id: string;
}

export interface FrameState {
  timeSeconds: Seconds;
  frameIndex: number;
  camera: CameraState;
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

export function createClock(scene: ResolvedScene): ClockCore {
  const { durationSeconds, fps, frameCount, height } = scene.canvas;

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

      const regions: RegionLayerState[] = scene.layers.map((layer) => {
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
      });

      return {
        timeSeconds,
        frameIndex: Math.round(timeSeconds * fps),
        camera,
        regions,
        traces: [],
        callouts: [],
        insets: [],
      };
    },
  };
}

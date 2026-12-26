import { cloneCameraPose, evaluateCamera } from "./clock-core.js";
import {
  computeTileCoverFromSamples,
  computeViewportBbox,
  type SceneTileCover,
  type ViewportSample,
} from "./pmtiles.js";
import type { ResolvedScene } from "./validate.js";

export { createClock, createClockCore, evaluateCamera } from "./clock-core.js";
export type {
  CalloutState,
  CameraState,
  ClockCore,
  FrameState,
  GeographicLayerRef,
  InsetState,
  InsetTraceState,
  OverlayLayerRef,
  RegionLayerState,
  Seconds,
  TraceLayerState,
} from "./clock-core.js";

/**
 * Deterministic §7.2 sample set shared identically by `validate` and `cache warm`:
 * - Every encoded frame t = i / fps (i = 0 .. frameCount - 1) on the main canvas
 * - t = durationSeconds on the main canvas
 * - Each inset's static viewport
 */
export function computeSceneViewportSamples(scene: ResolvedScene): ViewportSample[] {
  const { width, height, fps, frameCount, durationSeconds } = scene.canvas;
  const samples: ViewportSample[] = [];

  for (let i = 0; i < frameCount; i++) {
    const t = i / fps;
    const camera = evaluateCamera(scene.camera.keyframes, t, height);
    samples.push({
      source: "main",
      timeSeconds: t,
      camera,
      widthPx: width,
      heightPx: height,
      bbox: computeViewportBbox(camera, width, height),
    });
  }

  const endCamera = evaluateCamera(scene.camera.keyframes, durationSeconds, height);
  samples.push({
    source: "main",
    timeSeconds: durationSeconds,
    camera: endCamera,
    widthPx: width,
    heightPx: height,
    bbox: computeViewportBbox(endCamera, width, height),
  });

  for (const inset of scene.insetLayers) {
    const cam = cloneCameraPose(inset.camera);
    samples.push({
      source: "inset",
      insetId: inset.id,
      camera: cam,
      widthPx: inset.pixelRect.widthPx,
      heightPx: inset.pixelRect.heightPx,
      bbox: computeViewportBbox(cam, inset.pixelRect.widthPx, inset.pixelRect.heightPx),
    });
  }

  return samples;
}

/**
 * Compute deterministic tile cover for a resolved scene using the §7.2 sample set
 * (shared identically between `validate` coverage analysis and `terrastudio cache warm`).
 */
export function computeTileCover(
  scene: ResolvedScene,
  options?: { minZoom?: number; maxZoom?: number },
): SceneTileCover {
  const samples = computeSceneViewportSamples(scene);
  return computeTileCoverFromSamples(samples, options);
}

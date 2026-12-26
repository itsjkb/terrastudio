import type { MultiPolygon, Polygon } from "geojson";
import {
  type CameraState,
  type ClockCore,
  createClockCore,
  type FrameState,
  type Seconds,
} from "./clock-core.js";
import type {
  SnapshotAttributionDiagnostic,
  SnapshotCalloutDiagnostic,
  SnapshotInsetDiagnostic,
} from "./envelopes.js";
import { TerraStudioError } from "./errors.js";
import type { KeyframeSample } from "./keyframes.js";
import type { ResolvedScene } from "./validate.js";

/**
 * Frozen v0 frame payload returned by `SeekableCoreHost` / `SeekableSceneHost`.
 * Adapters (Remotion, HyperFrames, preview) pass `state` straight to `@terrastudio/driver`
 * without reimplementing camera or layer interpolation.
 */
export interface AdapterFramePayload {
  readonly schemaVersion: "0.1";
  readonly sceneId: string;
  readonly timeSeconds: Seconds;
  readonly frameIndex: number;
  readonly fps: number;
  readonly frameCount: number;
  readonly durationSeconds: Seconds;
  readonly state: FrameState;
}

export interface AdapterSettleResult {
  readonly payload: AdapterFramePayload;
  readonly appliedCamera: CameraState;
  readonly settleMs: number;
  readonly callouts: SnapshotCalloutDiagnostic[];
  readonly insets: SnapshotInsetDiagnostic[];
  readonly attribution: SnapshotAttributionDiagnostic | null;
}

/**
 * Pure synchronous seek contract usable in Node or browser without MapLibre.
 */
export interface SeekableCoreHost {
  readonly scene: ResolvedScene;
  readonly clock: ClockCore;
  /** Pure deterministic seek to timestamp in [0, durationSeconds]. */
  seek(timeSeconds: Seconds): AdapterFramePayload;
  /** Pure deterministic seek to integer frame index in [0, frameCount - 1] (or frameCount for end pose). */
  seekFrame(frameIndex: number): AdapterFramePayload;
}

/**
 * Full browser/headless host contract wrapping `@terrastudio/core` + `@terrastudio/driver`
 * for Remotion, HyperFrames, and local preview.
 */
export interface SeekableSceneHost extends SeekableCoreHost {
  /** Seek, apply FrameState via jumpTo + layer/overlay updates, and wait for deterministic settle. */
  applyAndSettle(timeSeconds: Seconds, opts?: { timeoutMs?: number }): Promise<AdapterSettleResult>;
  /** Seek frameIndex (t = frameIndex / fps), apply FrameState, and wait for deterministic settle. */
  applyFrameAndSettle(
    frameIndex: number,
    opts?: { timeoutMs?: number },
  ): Promise<AdapterSettleResult>;
  /** Dispose underlying MapLibre instances and DOM overlays cleanly. */
  destroy(): void;
}

/**
 * Frozen browser bootstrap payload for external video-as-code adapters (Remotion, HyperFrames)
 * mounting `createSeekableAdapter` directly with a pre-resolved scene and region geometries.
 * (Note: `terrastudio preview` serves `PreviewSceneConfig` at `GET /preview.json` and raw
 * `FrameState` at `GET /frame?t=<seconds>`.)
 */
export interface AdapterBootstrapPayload {
  readonly schemaVersion: "0.1";
  readonly scene: ResolvedScene;
  readonly keyframes: KeyframeSample[];
  /** Base URL for local loopback assets ("" for same-origin `/assets/...`). */
  readonly assetBaseUrl: string;
  /** Local loopback URL for optional PMTiles basemap, or null when using bundled NE / none. */
  readonly pmtilesUrl: string | null;
  /** Resolved Admin-0 GeoJSON polygons keyed by ADM0_A3 code for highlights, dims, and insets. */
  readonly regionGeometries: Record<string, Polygon | MultiPolygon>;
}

/** @deprecated Alias for `AdapterBootstrapPayload`. */
export type PreviewBootstrapPayload = AdapterBootstrapPayload;

/**
 * Create a pure seekable core host for a resolved scene.
 * `seekFrame(frameIndex)` maps integer `frameIndex` to exact `timeSeconds = frameIndex / fps`
 * (matching CLI `render` frame timing identically; `frameIndex = frameCount` clamps to `durationSeconds`
 * only when `frameCount / fps === durationSeconds`, otherwise validates strictly against `[0, durationSeconds]`).
 */
export function createSeekableCoreHost(scene: ResolvedScene): SeekableCoreHost {
  const clock = createClockCore(scene);
  const { fps, frameCount, durationSeconds } = clock;

  const seek = (timeSeconds: Seconds): AdapterFramePayload => {
    const state = clock.seek(timeSeconds);
    return {
      schemaVersion: "0.1",
      sceneId: scene.id,
      timeSeconds: state.timeSeconds,
      frameIndex: state.frameIndex,
      fps,
      frameCount,
      durationSeconds,
      state,
    };
  };

  const seekFrame = (frameIndex: number): AdapterFramePayload => {
    if (!Number.isInteger(frameIndex) || frameIndex < 0) {
      throw new TerraStudioError(
        "TIME_OUT_OF_RANGE",
        `Frame index ${frameIndex} must be a non-negative integer.`,
        { hint: `Provide an integer frame index in [0, ${frameCount - 1}].` },
      );
    }
    const timeSeconds = frameIndex / fps;
    const state = clock.seek(timeSeconds);
    return {
      schemaVersion: "0.1",
      sceneId: scene.id,
      timeSeconds: state.timeSeconds,
      frameIndex,
      fps,
      frameCount,
      durationSeconds,
      state,
    };
  };

  return {
    scene,
    clock,
    seek,
    seekFrame,
  };
}

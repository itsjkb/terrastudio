import type { CameraState, FrameState } from "@terrastudio/core";
import type { Map as MapLibreMap, StyleSpecification } from "maplibre-gl";
import { Protocol as PmtilesProtocol } from "pmtiles";
import { type CalloutDiagnostic, renderCallouts } from "./callout-overlay.js";
import { applyFrameLayers } from "./style-builder.js";
import type { ThemeId } from "./themes/index.js";

function angularDiff(a: number, b: number): number {
  const d = ((((a - b + 180) % 360) + 360) % 360) - 180;
  return Math.abs(d === -180 ? 180 : d);
}

export const POSE_TOLERANCES = {
  zoom: 1e-4,
  bearingDeg: 1e-3,
  pitchDeg: 1e-3,
  centerPx: 0.5,
} as const;

export interface ResourceErrorRecord {
  mapId: string;
  kind: "maplibre" | "network" | "font" | "webgl";
  message: string;
  url?: string;
  status?: number;
}

export interface AppliedCameraPose {
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
}

export interface PoseCheckResult {
  ok: boolean;
  applied: AppliedCameraPose;
  diffs: {
    zoom: number;
    bearingDeg: number;
    pitchDeg: number;
    centerPx: number;
  };
  message?: string;
}

export class CaptureDriverError extends Error {
  readonly code: "RESOURCE_LOAD_FAILED" | "SETTLE_TIMEOUT" | "CAMERA_POSE_MISMATCH";
  readonly details?: unknown;

  constructor(
    code: "RESOURCE_LOAD_FAILED" | "SETTLE_TIMEOUT" | "CAMERA_POSE_MISMATCH",
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = "CaptureDriverError";
    this.code = code;
    this.details = details;
  }
}

type MapLibreModule = typeof import("maplibre-gl");
export interface MapLibreConstructorModule {
  Map: MapLibreModule["Map"];
  addProtocol?: MapLibreModule["addProtocol"];
  version?: string;
}

let pmtilesProtocolRegistered = false;

/**
 * Register the PMTiles protocol once globally on MapLibre GL JS (v4+ promise API).
 */
export function ensurePmtilesProtocol(maplibregl: MapLibreConstructorModule): void {
  if (pmtilesProtocolRegistered) return;
  if (typeof maplibregl.addProtocol === "function") {
    const protocol = new PmtilesProtocol();
    maplibregl.addProtocol("pmtiles", protocol.tile);
    pmtilesProtocolRegistered = true;
  }
}

export interface DriverInitOptions {
  mapId?: string;
  theme?: ThemeId;
  container: HTMLElement;
  /** Optional dedicated overlay root for callouts (defaults to container). */
  overlayContainer?: HTMLElement;
  style: StyleSpecification;
  initialCamera?: CameraState;
  maplibregl: MapLibreConstructorModule;
  settleTimeoutMs?: number;
  requiredFontWeights?: readonly number[];
  /** Skip font verification on secondary inset maps when already verified on main page. */
  skipFontVerification?: boolean;
}

export function verifyAppliedCameraPose(
  map: Pick<MapLibreMap, "getCenter" | "getZoom" | "getBearing" | "getPitch" | "project">,
  expected: CameraState,
): PoseCheckResult {
  const c = map.getCenter();
  const applied: AppliedCameraPose = {
    center: [c.lng, c.lat],
    zoom: map.getZoom(),
    bearing: map.getBearing(),
    pitch: map.getPitch(),
  };

  const zoomDiff = Math.abs(applied.zoom - expected.zoom);
  const bearingDiff = angularDiff(applied.bearing, expected.bearing);
  const pitchDiff = Math.abs(applied.pitch - expected.pitch);

  const pExpected = map.project([expected.center[0], expected.center[1]]);
  const pApplied = map.project([applied.center[0], applied.center[1]]);
  const centerPxDiff = Math.hypot(pExpected.x - pApplied.x, pExpected.y - pApplied.y);

  const diffs = {
    zoom: zoomDiff,
    bearingDeg: bearingDiff,
    pitchDeg: pitchDiff,
    centerPx: centerPxDiff,
  };

  const ok =
    zoomDiff <= POSE_TOLERANCES.zoom &&
    bearingDiff <= POSE_TOLERANCES.bearingDeg &&
    pitchDiff <= POSE_TOLERANCES.pitchDeg &&
    centerPxDiff <= POSE_TOLERANCES.centerPx;

  if (!ok) {
    return {
      ok: false,
      applied,
      diffs,
      message:
        `Applied MapLibre camera diverged from ClockCore pose: ` +
        `Δzoom=${zoomDiff.toExponential(2)} (max ${POSE_TOLERANCES.zoom}), ` +
        `Δbearing=${bearingDiff.toExponential(2)}° (max ${POSE_TOLERANCES.bearingDeg}°), ` +
        `Δpitch=${pitchDiff.toExponential(2)}° (max ${POSE_TOLERANCES.pitchDeg}°), ` +
        `Δcenter=${centerPxDiff.toFixed(3)}px (max ${POSE_TOLERANCES.centerPx}px). ` +
        `Expected=${JSON.stringify(expected)} Applied=${JSON.stringify(applied)}`,
    };
  }

  return { ok: true, applied, diffs };
}

export class TerraStudioMapDriver {
  readonly mapId: string;
  readonly theme: ThemeId;
  readonly map: MapLibreMap;
  private readonly overlayContainer: HTMLElement;
  private readonly maplibregl: MapLibreConstructorModule;
  private readonly settleTimeoutMs: number;
  private readonly requiredFontWeights: readonly number[];
  private readonly resourceErrors: ResourceErrorRecord[] = [];
  private readonly onContextLost: () => void;
  private fontsVerified: boolean;
  private styleLoaded = false;
  private destroying = false;
  private contextLostRecorded = false;
  private activeSettleAbort: (() => void) | null = null;

  constructor(options: DriverInitOptions) {
    this.mapId = options.mapId ?? "main";
    this.theme = options.theme ?? "editorial-dark";
    this.overlayContainer = options.overlayContainer ?? options.container;
    this.maplibregl = options.maplibregl;
    this.settleTimeoutMs = options.settleTimeoutMs ?? 30_000;
    this.requiredFontWeights = options.requiredFontWeights ?? [500, 600, 700];
    this.fontsVerified = Boolean(options.skipFontVerification);

    ensurePmtilesProtocol(options.maplibregl);

    // MapLibre initialization contract (§5.3): zero internal transitions, deterministic readback
    const map = new options.maplibregl.Map({
      container: options.container,
      style: options.style,
      ...(options.initialCamera
        ? {
            center: [options.initialCamera.center[0], options.initialCamera.center[1]],
            zoom: options.initialCamera.zoom,
            bearing: options.initialCamera.bearing,
            pitch: options.initialCamera.pitch,
          }
        : {}),
      fadeDuration: 0,
      interactive: false,
      trackResize: false,
      attributionControl: false,
      renderWorldCopies: true,
      pixelRatio: 1,
      canvasContextAttributes: {
        preserveDrawingBuffer: true,
        alpha: true,
      },
    });
    this.map = map;

    // Track style.load independently of isStyleLoaded() (which stays false while tiles decode)
    map.on("style.load", () => {
      this.styleLoaded = true;
    });

    // M2: Treat unexpected WebGL context loss (e.g. Chromium context limit with many insets)
    // as fatal RESOURCE_LOAD_FAILED, while ignoring intentional loseContext() during map.remove()
    this.onContextLost = () => {
      if (this.destroying || this.contextLostRecorded) return;
      this.contextLostRecorded = true;
      this.resourceErrors.push({
        mapId: this.mapId,
        kind: "webgl",
        message: `WebGL context lost on map "${this.mapId}" (possible WebGL context exhaustion).`,
      });
    };
    map.on("webglcontextlost", this.onContextLost);
    const canvas = typeof map.getCanvas === "function" ? map.getCanvas() : null;
    if (canvas && typeof canvas.addEventListener === "function") {
      canvas.addEventListener("webglcontextlost", this.onContextLost);
    }

    // Attach MapLibre error listener immediately before style/tiles finish loading (§5.3)
    map.on("error", (ev: { error?: Error & { status?: number; url?: string } }) => {
      const err = ev?.error;
      if (err && err.name === "AbortError") {
        return;
      }
      this.resourceErrors.push({
        mapId: this.mapId,
        kind: "maplibre",
        message: err?.message ?? String(ev),
        url: err?.url,
        status: err?.status,
      });
    });
  }

  private checkContextLost(): void {
    if (this.destroying || this.contextLostRecorded) return;
    const canvas = typeof this.map.getCanvas === "function" ? this.map.getCanvas() : null;
    if (!canvas || typeof canvas.getContext !== "function") return;
    const gl =
      (canvas.getContext("webgl2") as WebGLRenderingContext | null) ??
      (canvas.getContext("webgl") as WebGLRenderingContext | null);
    if (gl && typeof gl.isContextLost === "function" && gl.isContextLost()) {
      this.onContextLost();
    }
  }

  getResourceErrors(): ResourceErrorRecord[] {
    this.checkContextLost();
    return [...this.resourceErrors];
  }

  async ensureFontsLoaded(): Promise<void> {
    if (this.fontsVerified) return;
    if (typeof document === "undefined" || !document.fonts) {
      this.fontsVerified = true;
      return;
    }

    // Load both Latin ("Cyprus") and Latin-Ext ("\u0100\u015F" in U+0100-02BA) samples for every
    // required weight so all 6 unicode-range faces in fonts.css are fetched and verified (L5).
    try {
      await Promise.all(
        this.requiredFontWeights.flatMap((weight) => [
          document.fonts.load(`${weight} 24px "Noto Sans"`, "Cyprus"),
          document.fonts.load(`${weight} 24px "Noto Sans"`, "\u0100\u015F"),
        ]),
      );
      await document.fonts.ready;
    } catch (err) {
      const record: ResourceErrorRecord = {
        mapId: this.mapId,
        kind: "font",
        message: `Failed loading local Noto Sans fonts: ${err instanceof Error ? err.message : String(err)}`,
      };
      this.resourceErrors.push(record);
      throw new CaptureDriverError("RESOURCE_LOAD_FAILED", record.message, record);
    }

    const requiredSet = new Set(this.requiredFontWeights.map(String));
    const facesByWeight = new Map<string, FontFace[]>();

    document.fonts.forEach((face) => {
      const fam = face.family.replace(/^["']|["']$/g, "");
      const weight = String(face.weight);
      if (fam === "Noto Sans" && requiredSet.has(weight)) {
        const list = facesByWeight.get(weight) ?? [];
        list.push(face);
        facesByWeight.set(weight, list);
      }
    });

    for (const weight of this.requiredFontWeights) {
      const faces = facesByWeight.get(String(weight)) ?? [];
      if (faces.length === 0) {
        const record: ResourceErrorRecord = {
          mapId: this.mapId,
          kind: "font",
          message: `Required local font Noto Sans weight ${weight} is missing from document.fonts.`,
        };
        this.resourceErrors.push(record);
        throw new CaptureDriverError("RESOURCE_LOAD_FAILED", record.message, record);
      }
      for (const face of faces) {
        if (face.status !== "loaded") {
          const record: ResourceErrorRecord = {
            mapId: this.mapId,
            kind: "font",
            message: `Required local font Noto Sans weight ${weight} (${face.unicodeRange}) has status "${face.status}" (expected "loaded").`,
          };
          this.resourceErrors.push(record);
          throw new CaptureDriverError("RESOURCE_LOAD_FAILED", record.message, record);
        }
      }
    }

    this.fontsVerified = true;
  }

  getWebGLInfo(): { renderer: string; maplibreVersion: string } {
    const canvas = this.map.getCanvas();
    const gl =
      (canvas.getContext("webgl2") as WebGLRenderingContext | null) ??
      (canvas.getContext("webgl") as WebGLRenderingContext | null);
    let renderer = "unknown";
    if (gl) {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      if (dbg) {
        const val = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
        if (typeof val === "string" && val.length > 0) renderer = val;
      }
    }
    return {
      renderer,
      maplibreVersion: this.maplibregl.version ?? "5.24.2",
    };
  }

  private waitForSettle(
    beforeRepaint: () => void,
    options?: {
      timeoutMs?: number;
      externalErrors?: () => ResourceErrorRecord[];
      forceUnsettled?: boolean;
    },
  ): Promise<void> {
    const effectiveTimeoutMs = options?.timeoutMs ?? this.settleTimeoutMs;
    return new Promise<void>((resolve, reject) => {
      let finished = false;
      let idleObserved = false;

      const cleanup = () => {
        finished = true;
        clearTimeout(timer);
        clearInterval(poll);
        this.map.off("idle", onIdle);
        this.map.off("error", onError);
        if (this.activeSettleAbort === abortOnDestroy) {
          this.activeSettleAbort = null;
        }
      };

      const abortOnDestroy = () => {
        if (finished) return;
        cleanup();
        reject(
          new CaptureDriverError(
            "RESOURCE_LOAD_FAILED",
            `Map "${this.mapId}" was destroyed while settling.`,
          ),
        );
      };
      this.activeSettleAbort = abortOnDestroy;

      const failIfErrors = (): boolean => {
        this.checkContextLost();
        const ext = options?.externalErrors?.() ?? [];
        const all = [...this.resourceErrors, ...ext];
        if (all.length > 0) {
          cleanup();
          const first = all[0];
          reject(
            new CaptureDriverError(
              "RESOURCE_LOAD_FAILED",
              `Required resource failed on map "${first.mapId}" (${first.kind}): ${first.message}`,
              all,
            ),
          );
          return true;
        }
        return false;
      };

      const tryComplete = () => {
        if (finished || options?.forceUnsettled) return;
        if (failIfErrors()) return;
        const settled =
          idleObserved &&
          this.map.loaded() &&
          !this.map.isMoving() &&
          !this.map.isZooming() &&
          !this.map.isRotating() &&
          this.map.areTilesLoaded();
        if (settled) {
          cleanup();
          resolve();
        }
      };

      const onIdle = () => {
        idleObserved = true;
        tryComplete();
      };

      const onError = () => {
        failIfErrors();
      };

      const timer = setTimeout(() => {
        if (finished) return;
        if (failIfErrors()) return;
        cleanup();
        reject(
          new CaptureDriverError(
            "SETTLE_TIMEOUT",
            `Map "${this.mapId}" did not settle within ${effectiveTimeoutMs} ms.`,
          ),
        );
      }, effectiveTimeoutMs);

      const poll = setInterval(() => {
        if (finished) return;
        failIfErrors();
      }, 25);

      this.map.on("idle", onIdle);
      this.map.on("error", onError);

      beforeRepaint();
      this.map.triggerRepaint();
    });
  }

  /**
   * Apply a static camera pose (used by inset MapLibre instances) with full independent
   * settle, resource-error check, SETTLE_TIMEOUT enforcement, and pose verification.
   */
  async applyStaticPose(
    camera: CameraState,
    options?: {
      timeoutMs?: number;
      externalErrors?: () => ResourceErrorRecord[];
      overrideCameraAfterJump?: Partial<CameraState>;
      forceUnsettled?: boolean;
    },
  ): Promise<{ appliedCamera: AppliedCameraPose; settleMs: number }> {
    const startMs = performance.now();

    const checkErrors = () => {
      this.checkContextLost();
      const ext = options?.externalErrors?.() ?? [];
      const all = [...this.resourceErrors, ...ext];
      if (all.length > 0) {
        const first = all[0];
        throw new CaptureDriverError(
          "RESOURCE_LOAD_FAILED",
          `Required resource failed on map "${first.mapId}" (${first.kind}): ${first.message}`,
          all,
        );
      }
    };

    checkErrors();

    await this.waitForSettle(() => {
      this.map.jumpTo({
        center: [camera.center[0], camera.center[1]],
        zoom: camera.zoom,
        bearing: camera.bearing,
        pitch: camera.pitch,
      });
      if (options?.overrideCameraAfterJump) {
        const ov = options.overrideCameraAfterJump;
        this.map.jumpTo({
          center: ov.center ?? [camera.center[0], camera.center[1]],
          zoom: ov.zoom ?? camera.zoom,
          bearing: ov.bearing ?? camera.bearing,
          pitch: ov.pitch ?? camera.pitch,
        });
      }
    }, options);

    checkErrors();

    const poseCheck = verifyAppliedCameraPose(this.map, camera);
    if (!poseCheck.ok) {
      throw new CaptureDriverError(
        "CAMERA_POSE_MISMATCH",
        `[map="${this.mapId}"] ${poseCheck.message ?? "Applied camera pose diverged from ClockCore."}`,
        poseCheck,
      );
    }

    const settleMs = Number((performance.now() - startMs).toFixed(2));
    return { appliedCamera: poseCheck.applied, settleMs };
  }

  async applyFrame(
    state: FrameState,
    options?: {
      timeoutMs?: number;
      externalErrors?: () => ResourceErrorRecord[];
      overrideCameraAfterJump?: Partial<CameraState>;
      forceUnsettled?: boolean;
      zIndexByCalloutId?: Readonly<Record<string, number>>;
      /** Skip double-rAF when capture-page flushes once after settling insets & attribution. */
      skipRafFlush?: boolean;
    },
  ): Promise<{
    appliedCamera: AppliedCameraPose;
    settleMs: number;
    callouts: CalloutDiagnostic[];
  }> {
    const startMs = performance.now();

    const checkErrors = () => {
      this.checkContextLost();
      const ext = options?.externalErrors?.() ?? [];
      const all = [...this.resourceErrors, ...ext];
      if (all.length > 0) {
        const first = all[0];
        throw new CaptureDriverError(
          "RESOURCE_LOAD_FAILED",
          `Required resource failed on map "${first.mapId}" (${first.kind}): ${first.message}`,
          all,
        );
      }
    };

    await this.ensureFontsLoaded();
    checkErrors();

    await this.waitForSettle(() => {
      // Apply pose via jumpTo ONLY (zero wall-clock camera transitions)
      this.map.jumpTo({
        center: [state.camera.center[0], state.camera.center[1]],
        zoom: state.camera.zoom,
        bearing: state.camera.bearing,
        pitch: state.camera.pitch,
      });

      // Optional test hook for CAMERA_POSE_MISMATCH verification
      if (options?.overrideCameraAfterJump) {
        const ov = options.overrideCameraAfterJump;
        this.map.jumpTo({
          center: ov.center ?? [state.camera.center[0], state.camera.center[1]],
          zoom: ov.zoom ?? state.camera.zoom,
          bearing: ov.bearing ?? state.camera.bearing,
          pitch: ov.pitch ?? state.camera.pitch,
        });
      }

      if (this.styleLoaded || this.map.isStyleLoaded()) {
        applyFrameLayers(this.map, state);
      } else {
        this.map.once("style.load", () => {
          applyFrameLayers(this.map, state);
          this.map.triggerRepaint();
        });
      }
    }, options);

    // Project and synchronously render HTML/SVG callout overlays against the settled camera (§6.7)
    const callouts = renderCallouts(
      this.overlayContainer,
      this.map,
      state.callouts,
      this.theme,
      options?.zIndexByCalloutId,
    );

    if (!options?.skipRafFlush) {
      await new Promise<void>((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => r())),
      );
    }

    // Re-check resource errors even after idle fired (§5.3)
    checkErrors();

    // Verify applied camera pose matches ClockCore pose within §6.4 tolerances
    const poseCheck = verifyAppliedCameraPose(this.map, state.camera);
    if (!poseCheck.ok) {
      throw new CaptureDriverError(
        "CAMERA_POSE_MISMATCH",
        poseCheck.message ?? "Applied camera pose diverged from ClockCore.",
        poseCheck,
      );
    }

    const settleMs = Number((performance.now() - startMs).toFixed(2));
    return { appliedCamera: poseCheck.applied, settleMs, callouts };
  }

  destroy(): void {
    this.destroying = true;
    const abort = this.activeSettleAbort;
    this.activeSettleAbort = null;
    if (abort) abort();
    this.map.off("webglcontextlost", this.onContextLost);
    const canvas = typeof this.map.getCanvas === "function" ? this.map.getCanvas() : null;
    if (canvas && typeof canvas.removeEventListener === "function") {
      canvas.removeEventListener("webglcontextlost", this.onContextLost);
    }
    this.map.remove();
  }
}

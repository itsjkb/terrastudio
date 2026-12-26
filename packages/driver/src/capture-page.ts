import type { CameraState, FrameState } from "@terrastudio/core";
import type { StyleSpecification } from "maplibre-gl";
import {
  type AttributionDiagnostic,
  renderAttributionBadge,
} from "./attribution-overlay.js";
import type { CalloutDiagnostic } from "./callout-overlay.js";
import {
  CaptureDriverError,
  type MapLibreConstructorModule,
  type ResourceErrorRecord,
  TerraStudioMapDriver,
} from "./driver.js";
import {
  createInsetElements,
  type InsetDiagnostic,
  type InsetElements,
  updateInsetGroupStyle,
} from "./inset-overlay.js";
import type { ThemeId } from "./themes/index.js";

export interface CaptureInitConfig {
  theme: ThemeId;
  preset?: "9:16" | "16:9";
  attributionRequired?: boolean;
  style: StyleSpecification;
  /** Prebuilt static MapLibre styles keyed by inset layer id. */
  insetStyles?: Record<string, StyleSpecification>;
  initialCamera?: CameraState;
  width: number;
  height: number;
  settleTimeoutMs?: number;
  /** Keep existing static inset MapLibre instances alive when recreating main map. */
  preserveInsets?: boolean;
}

export interface RenderFrameOptions {
  overrideCameraAfterJump?: Partial<CameraState>;
  overrideInsetCameraAfterJump?: Record<string, Partial<CameraState>>;
  forceUnsettledMapId?: string;
}

export interface CapturePageBridge {
  init(config: CaptureInitConfig): Promise<
    | { ok: true; renderer: string; maplibreVersion: string }
    | {
        ok: false;
        code: "RESOURCE_LOAD_FAILED" | "SETTLE_TIMEOUT" | "CAMERA_POSE_MISMATCH";
        message: string;
        details?: unknown;
      }
  >;
  renderFrame(
    state: FrameState,
    opts?: RenderFrameOptions,
  ): Promise<
    | {
        ok: true;
        appliedCamera: {
          center: [number, number];
          zoom: number;
          bearing: number;
          pitch: number;
        };
        settleMs: number;
        callouts: CalloutDiagnostic[];
        insets: InsetDiagnostic[];
        attribution: AttributionDiagnostic | null;
      }
    | {
        ok: false;
        code: "RESOURCE_LOAD_FAILED" | "SETTLE_TIMEOUT" | "CAMERA_POSE_MISMATCH";
        message: string;
        details?: unknown;
      }
  >;
  getResourceErrors(): ResourceErrorRecord[];
  /** Native viewport pixels, relative to the main map or the named inset. */
  unproject(point: [number, number], insetId?: string): [number, number] | null;
  project(lngLat: [number, number], insetId?: string): [number, number] | null;
  destroy(): void;
}

declare global {
  interface Window {
    maplibregl: MapLibreConstructorModule;
    __TERRASTUDIO__: CapturePageBridge;
  }
}

interface ActiveInsetEntry {
  driver: TerraStudioMapDriver;
  elements: InsetElements;
  settledOnce: boolean;
}

let activeDriver: TerraStudioMapDriver | null = null;
let activeTheme: ThemeId = "editorial-dark";
let activePreset: "9:16" | "16:9" = "9:16";
let activeAttributionRequired = false;
let activeSettleTimeoutMs = 30_000;
let activeInsetStyles: Record<string, StyleSpecification> = {};
const activeInsets = new Map<string, ActiveInsetEntry>();

function getOverlayRoot(): HTMLElement {
  const dedicated = document.getElementById("overlays");
  if (dedicated) return dedicated;
  const mapEl = document.getElementById("map");
  if (!mapEl) throw new Error("Missing #map container element");
  return mapEl;
}

function destroyAllInsets(): void {
  for (const entry of activeInsets.values()) {
    entry.driver.destroy();
    entry.elements.wrapper.remove();
  }
  activeInsets.clear();
}

const bridge: CapturePageBridge = {
  async init(config) {
    if (activeDriver) {
      activeDriver.destroy();
      activeDriver = null;
    }
    if (!config.preserveInsets) {
      destroyAllInsets();
    }

    const container = document.getElementById("map");
    if (!container) {
      return {
        ok: false,
        code: "RESOURCE_LOAD_FAILED",
        message: "Missing #map container element",
      };
    }
    container.style.width = `${config.width}px`;
    container.style.height = `${config.height}px`;

    const overlayRoot = getOverlayRoot();
    if (overlayRoot !== container) {
      overlayRoot.style.width = `${config.width}px`;
      overlayRoot.style.height = `${config.height}px`;
    }

    activeTheme = config.theme;
    activePreset = config.preset ?? (config.width > config.height ? "16:9" : "9:16");
    activeAttributionRequired = Boolean(config.attributionRequired);
    activeSettleTimeoutMs = config.settleTimeoutMs ?? 30_000;
    if (config.insetStyles) {
      activeInsetStyles = config.insetStyles;
    }

    try {
      activeDriver = new TerraStudioMapDriver({
        mapId: "main",
        theme: config.theme,
        container,
        overlayContainer: overlayRoot,
        style: config.style,
        initialCamera: config.initialCamera,
        maplibregl: window.maplibregl,
        settleTimeoutMs: activeSettleTimeoutMs,
      });

      await activeDriver.ensureFontsLoaded();
      const info = activeDriver.getWebGLInfo();
      return { ok: true, ...info };
    } catch (err) {
      if (err instanceof CaptureDriverError) {
        return {
          ok: false,
          code: err.code,
          message: err.message,
          details: err.details,
        };
      }
      return {
        ok: false,
        code: "RESOURCE_LOAD_FAILED",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  },

  async renderFrame(state, opts) {
    if (!activeDriver) {
      return {
        ok: false,
        code: "RESOURCE_LOAD_FAILED",
        message: "Driver has not been initialized.",
      };
    }

    const startMs = performance.now();
    try {
      const overlayRoot = getOverlayRoot();

      // Compute relative authored z-index map for callouts & insets (§1 visual spec)
      const zIndexByCalloutId: Record<string, number> = {};
      const zIndexByInsetId: Record<string, number> = {};
      const order = state.overlayLayerOrder ?? [];
      order.forEach((ref, idx) => {
        const z = 10 + idx;
        if (ref.type === "callout") zIndexByCalloutId[ref.id] = z;
        else zIndexByInsetId[ref.id] = z;
      });

      // 1. Settle & verify main map + project callouts
      const mainRes = await activeDriver.applyFrame(state, {
        overrideCameraAfterJump: opts?.overrideCameraAfterJump,
        forceUnsettled: opts?.forceUnsettledMapId === "main",
        zIndexByCalloutId: order.length > 0 ? zIndexByCalloutId : undefined,
        skipRafFlush: true,
      });

      // 2. Manage, independently settle, resource-check, and pose-check every visible inset (§6.8)
      const insetDiagnostics: InsetDiagnostic[] = [];
      for (const inset of state.insets ?? []) {
        const zIndex = zIndexByInsetId[inset.id] ?? 20;
        let entry = activeInsets.get(inset.id);

        if (!inset.visible || inset.opacity <= 0) {
          if (entry) {
            updateInsetGroupStyle(entry.elements.wrapper, 0, zIndex, false);
          }
          continue;
        }

        if (!entry) {
          const insetStyle = activeInsetStyles[inset.id];
          if (!insetStyle) {
            throw new CaptureDriverError(
              "RESOURCE_LOAD_FAILED",
              `Missing prebuilt MapLibre style for inset "${inset.id}".`,
            );
          }
          const elements = createInsetElements(overlayRoot, inset, activeTheme, zIndex);
          const insetDriver = new TerraStudioMapDriver({
            mapId: inset.id,
            theme: activeTheme,
            container: elements.mapContainer,
            style: insetStyle,
            initialCamera: inset.camera,
            maplibregl: window.maplibregl,
            settleTimeoutMs: activeSettleTimeoutMs,
            skipFontVerification: true,
          });
          entry = { driver: insetDriver, elements, settledOnce: false };
          activeInsets.set(inset.id, entry);
        } else {
          updateInsetGroupStyle(entry.elements.wrapper, inset.opacity, zIndex, true);
        }

        // Every visible inset settles independently & passes resource + pose checks before capture
        const insetPoseRes = await entry.driver.applyStaticPose(inset.camera, {
          overrideCameraAfterJump: opts?.overrideInsetCameraAfterJump?.[inset.id],
          forceUnsettled: opts?.forceUnsettledMapId === inset.id,
        });
        entry.settledOnce = true;

        insetDiagnostics.push({
          id: inset.id,
          opacity: inset.opacity,
          pixelRect: inset.pixelRect,
          appliedCamera: insetPoseRes.appliedCamera,
          settleMs: insetPoseRes.settleMs,
        });
      }

      // 3. Render deterministic © OpenStreetMap attribution badge above every layer when required
      const attribution = renderAttributionBadge(overlayRoot, {
        required: activeAttributionRequired,
        preset: activePreset,
        themeId: activeTheme,
      });

      // 4. Flush two animation frames so main canvas + all inset canvases + overlays composite cleanly
      await new Promise<void>((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => r())),
      );

      // Final resource-error sweep across main + all active insets
      const allErrors = bridge.getResourceErrors();
      if (allErrors.length > 0) {
        const first = allErrors[0];
        throw new CaptureDriverError(
          "RESOURCE_LOAD_FAILED",
          `Required resource failed on map "${first.mapId}" (${first.kind}): ${first.message}`,
          allErrors,
        );
      }

      const totalSettleMs = Number((performance.now() - startMs).toFixed(2));
      return {
        ok: true,
        appliedCamera: mainRes.appliedCamera,
        settleMs: totalSettleMs,
        callouts: mainRes.callouts,
        insets: insetDiagnostics,
        attribution,
      };
    } catch (err) {
      if (err instanceof CaptureDriverError) {
        return {
          ok: false,
          code: err.code,
          message: err.message,
          details: err.details,
        };
      }
      return {
        ok: false,
        code: "RESOURCE_LOAD_FAILED",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  },

  getResourceErrors() {
    const out: ResourceErrorRecord[] = [...(activeDriver?.getResourceErrors() ?? [])];
    for (const entry of activeInsets.values()) {
      out.push(...entry.driver.getResourceErrors());
    }
    return out;
  },

  unproject(point, insetId) {
    const driver = insetId === undefined ? activeDriver : activeInsets.get(insetId)?.driver;
    const position = driver?.map.unproject(point);
    return position ? [position.lng, position.lat] : null;
  },

  project(lngLat, insetId) {
    const driver = insetId === undefined ? activeDriver : activeInsets.get(insetId)?.driver;
    const point = driver?.map.project(lngLat);
    return point ? [point.x, point.y] : null;
  },

  destroy() {
    destroyAllInsets();
    activeDriver?.destroy();
    activeDriver = null;
  },
};

if (typeof window !== "undefined") {
  window.__TERRASTUDIO__ = bridge;
}

export { bridge };

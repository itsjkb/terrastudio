import type { CameraState, FrameState } from "@terrastudio/core";
import type { StyleSpecification } from "maplibre-gl";
import type { CalloutDiagnostic } from "./callout-overlay.js";
import {
  CaptureDriverError,
  type MapLibreConstructorModule,
  type ResourceErrorRecord,
  TerraStudioMapDriver,
} from "./driver.js";
import type { ThemeId } from "./themes/index.js";

export interface CapturePageBridge {
  init(config: {
    theme: ThemeId;
    style: StyleSpecification;
    initialCamera?: CameraState;
    width: number;
    height: number;
    settleTimeoutMs?: number;
  }): Promise<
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
    opts?: { overrideCameraAfterJump?: Partial<CameraState> },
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
      }
    | {
        ok: false;
        code: "RESOURCE_LOAD_FAILED" | "SETTLE_TIMEOUT" | "CAMERA_POSE_MISMATCH";
        message: string;
        details?: unknown;
      }
  >;
  getResourceErrors(): ResourceErrorRecord[];
  destroy(): void;
}

declare global {
  interface Window {
    maplibregl: MapLibreConstructorModule;
    __TERRASTUDIO__: CapturePageBridge;
  }
}

let activeDriver: TerraStudioMapDriver | null = null;

const bridge: CapturePageBridge = {
  async init(config) {
    if (activeDriver) {
      activeDriver.destroy();
      activeDriver = null;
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

    try {
      activeDriver = new TerraStudioMapDriver({
        mapId: "main",
        theme: config.theme,
        container,
        style: config.style,
        initialCamera: config.initialCamera,
        maplibregl: window.maplibregl,
        settleTimeoutMs: config.settleTimeoutMs ?? 30_000,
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
    try {
      const res = await activeDriver.applyFrame(state, {
        overrideCameraAfterJump: opts?.overrideCameraAfterJump,
      });
      return { ok: true, ...res };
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
    return activeDriver?.getResourceErrors() ?? [];
  },

  destroy() {
    activeDriver?.destroy();
    activeDriver = null;
  },
};

if (typeof window !== "undefined") {
  window.__TERRASTUDIO__ = bridge;
}

export { bridge };

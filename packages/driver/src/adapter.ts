import {
  type AdapterFramePayload,
  type AdapterSettleResult,
  type CameraState,
  createSeekableCoreHost,
  type FrameState,
  type ResolvedScene,
  type Seconds,
  type SeekableSceneHost,
} from "@terrastudio/core/browser";
import type { MultiPolygon, Polygon } from "geojson";
import type { StyleSpecification } from "maplibre-gl";
import { renderAttributionBadge } from "./attribution-overlay.js";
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
import {
  buildInsetStyle,
  buildStyle,
  type PmtilesBasemapOptions,
} from "./style-builder.js";

export interface SeekableAdapterOptions {
  /** Host DOM element sized to scene.canvas.width x scene.canvas.height. */
  container: HTMLElement;
  /** Validated & resolved scene produced by `@terrastudio/core` `validateScene()`. */
  scene: ResolvedScene;
  /** Admin-0 region polygons keyed by ADM0_A3 code (for highlights, dims, and insets). */
  regionGeometries: Record<string, Polygon | MultiPolygon> | Map<string, Polygon | MultiPolygon>;
  /** Local asset base URL (e.g. `""` for same-origin loopback or `"http://127.0.0.1:<port>"`). */
  assetBaseUrl: string;
  /** Optional local PMTiles HTTP URL (e.g. `"/tiles/basemap.pmtiles"` or full loopback URL). */
  pmtilesUrl?: string | null;
  /** MapLibre GL JS 5.24.2 module (defaults to `window.maplibregl` in browser hosts). */
  maplibregl?: MapLibreConstructorModule;
  /** Default settle timeout in ms (default 30_000). */
  settleTimeoutMs?: number;
  /** Optional external network/page error collector checked before and after settle. */
  externalErrors?: () => ResourceErrorRecord[];
}

export type SeekableDriverHost = SeekableSceneHost;

interface ActiveInsetEntry {
  driver: TerraStudioMapDriver;
  elements: InsetElements;
}

function normalizeBaseUrl(base: string): string {
  if (!base) return "";
  return base.endsWith("/") ? base.slice(0, -1) : base;
}

function toAbsoluteUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (typeof window !== "undefined" && window.location?.origin) {
    const slash = url.startsWith("/") ? url : `/${url}`;
    return `${window.location.origin}${slash}`;
  }
  return url;
}

function camerasEqual(a: CameraState | null, b: CameraState): boolean {
  if (!a) return false;
  return (
    a.center[0] === b.center[0] &&
    a.center[1] === b.center[1] &&
    a.zoom === b.zoom &&
    a.bearing === b.bearing &&
    a.pitch === b.pitch
  );
}

function patchStyleForFrame(baseStyle: StyleSpecification, frame: FrameState): StyleSpecification {
  const paintByLayerId = new Map<string, Record<string, unknown>>();
  for (const r of frame.regions) {
    const prefix = `region:${r.id}`;
    if (r.dim.enabled) {
      paintByLayerId.set(`${prefix}:dim`, { "fill-opacity": r.visible ? r.dim.opacity : 0 });
    }
    paintByLayerId.set(`${prefix}:fill`, { "fill-opacity": r.visible ? r.fill.opacity : 0 });
    paintByLayerId.set(`${prefix}:outline`, { "line-opacity": r.visible ? r.stroke.opacity : 0 });
  }

  const sources = { ...baseStyle.sources };
  for (const tr of frame.traces) {
    const id = `trace:${tr.id}`;
    const existing = sources[id];
    if (existing && existing.type === "geojson") {
      sources[id] = { ...existing, data: tr.geometry };
    }
    paintByLayerId.set(id, { "line-opacity": tr.visible ? tr.stroke.opacity : 0 });
  }

  return {
    ...baseStyle,
    sources,
    layers: baseStyle.layers.map((layer) => {
      const patch = paintByLayerId.get(layer.id);
      if (!patch) return layer;
      return { ...layer, paint: { ...(layer.paint ?? {}), ...patch } };
    }) as StyleSpecification["layers"],
  };
}

/**
 * Frozen v0 browser adapter host wrapping `@terrastudio/core` + `@terrastudio/driver`
 * for Remotion, HyperFrames, and custom deterministic renderers (docs/adapter-contract.md).
 *
 * Guarantees exact `ClockCore.seek(t)` parity, `jumpTo`-only camera updates, independent inset
 * settle/resource/pose checks, and identical PNG output vs `terrastudio snapshot`.
 */
export function createSeekableAdapter(options: SeekableAdapterOptions): SeekableSceneHost {
  const { scene, regionGeometries, container } = options;
  const maplibregl =
    options.maplibregl ??
    (typeof window !== "undefined"
      ? (window as unknown as { maplibregl?: MapLibreConstructorModule }).maplibregl
      : undefined);

  if (!maplibregl) {
    throw new CaptureDriverError(
      "RESOURCE_LOAD_FAILED",
      "MapLibre GL JS module is required (pass options.maplibregl or load window.maplibregl).",
    );
  }

  const coreHost = createSeekableCoreHost(scene);
  const defaultTimeoutMs = options.settleTimeoutMs ?? 30_000;
  const baseUrl = normalizeBaseUrl(options.assetBaseUrl);
  const bgStyle = scene.canvas.background === "transparent" ? "transparent" : "#000000";

  // Build isolated map and overlay containers inside the host element
  container.style.position = container.style.position || "relative";
  container.style.width = `${scene.canvas.width}px`;
  container.style.height = `${scene.canvas.height}px`;
  container.style.overflow = "hidden";
  container.style.background = bgStyle;

  const mapEl = document.createElement("div");
  mapEl.className = "ts-adapter-map";
  mapEl.style.position = "absolute";
  mapEl.style.inset = "0";
  mapEl.style.width = `${scene.canvas.width}px`;
  mapEl.style.height = `${scene.canvas.height}px`;
  mapEl.style.background = bgStyle;

  const overlayEl = document.createElement("div");
  overlayEl.className = "ts-adapter-overlays";
  overlayEl.style.position = "absolute";
  overlayEl.style.inset = "0";
  overlayEl.style.width = `${scene.canvas.width}px`;
  overlayEl.style.height = `${scene.canvas.height}px`;
  overlayEl.style.overflow = "hidden";
  overlayEl.style.pointerEvents = "none";

  container.replaceChildren(mapEl, overlayEl);

  const pmtilesBasemap: PmtilesBasemapOptions | undefined =
    scene.basemap.kind === "pmtiles" && options.pmtilesUrl
      ? {
          url: options.pmtilesUrl.startsWith("pmtiles://")
            ? options.pmtilesUrl
            : `pmtiles://${toAbsoluteUrl(options.pmtilesUrl)}`,
          minZoom: scene.basemap.pmtilesHeader?.minZoom,
          maxZoom: scene.basemap.pmtilesHeader?.maxZoom,
        }
      : undefined;

  const initialFrame = coreHost.clock.seek(0);
  const glyphsUrl = toAbsoluteUrl(`${baseUrl}/assets/glyphs/{fontstack}/{range}.pbf`);
  const landUrl = toAbsoluteUrl(`${baseUrl}/assets/basemap/land.geojson`);
  const boundariesUrl = toAbsoluteUrl(`${baseUrl}/assets/basemap/boundaries.geojson`);
  const labelsUrl = toAbsoluteUrl(`${baseUrl}/assets/basemap/labels.geojson`);

  const baseStyle = buildStyle({
    theme: scene.theme,
    background: scene.canvas.background,
    glyphs: glyphsUrl,
    land: landUrl,
    boundaries: boundariesUrl,
    labels: labelsUrl,
    pmtilesBasemap,
    regionLayers: scene.regionLayers,
    traceLayers: scene.traceLayers,
    calloutRegionCodes: scene.calloutRegionCodes,
    calloutRegionNames: scene.calloutRegionNames,
    geographicLayerOrder: initialFrame.geographicLayerOrder,
    regions: initialFrame.regions,
    traces: initialFrame.traces,
    geometryByCode: regionGeometries,
  });

  const insetStyles: Record<string, StyleSpecification> = {};
  for (const insetState of initialFrame.insets) {
    insetStyles[insetState.id] = buildInsetStyle({
      theme: scene.theme,
      background: scene.canvas.background,
      glyphs: glyphsUrl,
      land: landUrl,
      boundaries: boundariesUrl,
      pmtilesBasemap,
      inset: insetState,
      geometryByCode: regionGeometries,
    });
  }

  let activeDriver: TerraStudioMapDriver | null = null;
  let lastCamera: CameraState | null = null;
  const activeInsets = new Map<string, ActiveInsetEntry>();
  let destroyed = false;
  let queueTail: Promise<void> = Promise.resolve();

  let rejectDestroyed!: (err: CaptureDriverError) => void;
  const destroyedPromise = new Promise<never>((_resolve, reject) => {
    rejectDestroyed = reject;
  });
  // Avoid unhandled rejection if destroy() is called while idle
  destroyedPromise.catch(() => {});

  function assertAlive(): void {
    if (destroyed) {
      throw new CaptureDriverError("RESOURCE_LOAD_FAILED", "SeekableSceneHost has been destroyed.");
    }
  }

  function destroyAllInsets(): void {
    for (const entry of activeInsets.values()) {
      entry.driver.destroy();
      entry.elements.wrapper.remove();
    }
    activeInsets.clear();
  }

  function collectResourceErrors(): ResourceErrorRecord[] {
    const out: ResourceErrorRecord[] = [
      ...(options.externalErrors?.() ?? []),
      ...(activeDriver?.getResourceErrors() ?? []),
    ];
    for (const entry of activeInsets.values()) {
      out.push(...entry.driver.getResourceErrors());
    }
    return out;
  }

  async function applyPayloadAndSettle(
    payload: AdapterFramePayload,
    opts?: { timeoutMs?: number },
  ): Promise<AdapterSettleResult> {
    assertAlive();

    const startMs = performance.now();
    const timeoutMs = opts?.timeoutMs ?? defaultTimeoutMs;
    const state = payload.state;

    // Recreate main map on camera change (or first frame) to prevent CrossTileSymbolIndex drift
    const canReuseMain =
      activeDriver !== null &&
      (scene.basemap.kind === "none" || camerasEqual(lastCamera, state.camera));

    if (!canReuseMain) {
      if (activeDriver) {
        activeDriver.destroy();
        activeDriver = null;
      }
      activeDriver = new TerraStudioMapDriver({
        mapId: "main",
        theme: scene.theme,
        container: mapEl,
        overlayContainer: overlayEl,
        style: patchStyleForFrame(baseStyle, state),
        initialCamera: state.camera,
        maplibregl: maplibregl!,
        settleTimeoutMs: timeoutMs,
      });
      await activeDriver.ensureFontsLoaded();
      assertAlive();
      lastCamera = state.camera;
    }

    const zIndexByCalloutId: Record<string, number> = {};
    const zIndexByInsetId: Record<string, number> = {};
    const order = state.overlayLayerOrder ?? [];
    order.forEach((ref, idx) => {
      const z = 10 + idx;
      if (ref.type === "callout") zIndexByCalloutId[ref.id] = z;
      else zIndexByInsetId[ref.id] = z;
    });

    const mainRes = await activeDriver!.applyFrame(state, {
      timeoutMs,
      externalErrors: options.externalErrors,
      zIndexByCalloutId: order.length > 0 ? zIndexByCalloutId : undefined,
      skipRafFlush: true,
    });
    assertAlive();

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
        const insetStyle = insetStyles[inset.id];
        if (!insetStyle) {
          throw new CaptureDriverError(
            "RESOURCE_LOAD_FAILED",
            `Missing prebuilt MapLibre style for inset "${inset.id}".`,
          );
        }
        const elements = createInsetElements(overlayEl, inset, scene.theme, zIndex);
        const insetDriver = new TerraStudioMapDriver({
          mapId: inset.id,
          theme: scene.theme,
          container: elements.mapContainer,
          style: insetStyle,
          initialCamera: inset.camera,
          maplibregl: maplibregl!,
          settleTimeoutMs: timeoutMs,
          skipFontVerification: true,
        });
        entry = { driver: insetDriver, elements };
        activeInsets.set(inset.id, entry);
      } else {
        updateInsetGroupStyle(entry.elements.wrapper, inset.opacity, zIndex, true);
      }

      const insetPoseRes = await entry.driver.applyStaticPose(inset.camera, {
        timeoutMs,
        externalErrors: options.externalErrors,
      });
      assertAlive();

      insetDiagnostics.push({
        id: inset.id,
        opacity: inset.opacity,
        pixelRect: inset.pixelRect,
        appliedCamera: insetPoseRes.appliedCamera,
        settleMs: insetPoseRes.settleMs,
      });
    }

    const attribution = renderAttributionBadge(overlayEl, {
      required: scene.basemap.attributionRequired,
      preset: scene.canvas.preset,
      themeId: scene.theme,
    });

    await new Promise<void>((r) =>
      requestAnimationFrame(() => requestAnimationFrame(() => r())),
    );
    assertAlive();

    const allErrors = collectResourceErrors();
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
      payload,
      appliedCamera: mainRes.appliedCamera,
      settleMs: totalSettleMs,
      callouts: mainRes.callouts,
      insets: insetDiagnostics,
      attribution,
    };
  }

  /**
   * Strict FIFO serialization: only one settle runs at a time, every promise resolves
   * if and only if its own exact FrameState is settled on stage, and destroy() immediately
   * rejects all in-flight and queued calls deterministically.
   */
  function enqueueApply(
    payload: AdapterFramePayload,
    opts?: { timeoutMs?: number },
  ): Promise<AdapterSettleResult> {
    if (destroyed) {
      return Promise.reject(
        new CaptureDriverError("RESOURCE_LOAD_FAILED", "SeekableSceneHost has been destroyed."),
      );
    }

    const task = queueTail.then(() => {
      assertAlive();
      const attempt = applyPayloadAndSettle(payload, opts);
      // Swallow post-destroy rejections from the losing branch of Promise.race
      attempt.catch(() => {});
      return Promise.race([attempt, destroyedPromise]);
    });

    queueTail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  return {
    scene: coreHost.scene,
    clock: coreHost.clock,
    seek(timeSeconds: Seconds): AdapterFramePayload {
      return coreHost.seek(timeSeconds);
    },
    seekFrame(frameIndex: number): AdapterFramePayload {
      return coreHost.seekFrame(frameIndex);
    },
    applyAndSettle(
      timeSeconds: Seconds,
      opts?: { timeoutMs?: number },
    ): Promise<AdapterSettleResult> {
      try {
        return enqueueApply(coreHost.seek(timeSeconds), opts);
      } catch (err) {
        return Promise.reject(err);
      }
    },
    applyFrameAndSettle(
      frameIndex: number,
      opts?: { timeoutMs?: number },
    ): Promise<AdapterSettleResult> {
      try {
        return enqueueApply(coreHost.seekFrame(frameIndex), opts);
      } catch (err) {
        return Promise.reject(err);
      }
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      destroyAllInsets();
      activeDriver?.destroy();
      activeDriver = null;
      lastCamera = null;
      container.replaceChildren();
      rejectDestroyed(
        new CaptureDriverError("RESOURCE_LOAD_FAILED", "SeekableSceneHost has been destroyed."),
      );
    },
  };
}

/** Alias matching T3 brief (`createSeekableDriver`). */
export const createSeekableDriver = createSeekableAdapter;

# TerraStudio Adapter Contract (v0 — Frozen `schemaVersion: "0.1"`)

This document defines the frozen v0 programming interface for embedding TerraStudio inside external video-as-code frameworks such as **Remotion** and **HyperFrames**, as well as the local `terrastudio preview` host.

All adapters wrap `@terrastudio/core` and `@terrastudio/driver`. Adapters **never** reimplement camera interpolation, easing, region resolution, or trace slicing, and **never** drive MapLibre via wall-clock playback (`play`, `flyTo`, `easeTo`, `panTo`).

---

## 1. Frozen package boundaries

| Package / Entrypoint | Environment | Responsibility |
| --- | --- | --- |
| `@terrastudio/core` | Node | Full `validateScene`, Zod `SceneV0`, `getSceneJsonSchema()`, `ERROR_CATALOG`, frozen CLI `--json` envelope types & schemas, `createClockCore`, `createSeekableCoreHost`, `computeKeyframes`, PMTiles coverage & tile-cover utilities |
| `@terrastudio/core/browser` | Browser & Node (zero `node:*` imports) | Browser-pure `createClockCore`, `createClock`, `evaluateCamera`, `createSeekableCoreHost`, `computeKeyframes`, `sliceTraceGeometry`, `ERROR_CATALOG`, math utilities, and all TypeScript contract types |
| `@terrastudio/driver` | Browser (MapLibre GL JS `5.24.2`) | `TerraStudioMapDriver`, `createSeekableAdapter`, `buildStyle`, `buildInsetStyle`, `renderCallouts`, `renderAttribution`, `InsetOverlayManager`, theme tokens |
| `@terrastudio/data` | Node / static assets | Natural Earth `5.1.1` Admin-0 TopoJSON, prebuilt metadata index, bundled editorial basemap GeoJSON, pinned local Noto Sans fonts (`500`/`600`/`700`), and MapLibre PBF glyphs |

JSON Schema artifact: [`schemas/scene-v0.1.schema.json`](../schemas/scene-v0.1.schema.json) (generated deterministically from Zod via `npm run schema:build` and exported at runtime by `getSceneJsonSchema()`).

---

## 2. Core seek interfaces (`@terrastudio/core` / `@terrastudio/core/browser`)

### 2.1 `createClockCore(scene)`

```ts
import { createClockCore, type ClockCore, type FrameState, type ResolvedScene } from "@terrastudio/core/browser";

const clock: ClockCore = createClockCore(resolvedScene);
const state: FrameState = clock.seek(timeSeconds);
```

- Pure and deterministic: identical `ResolvedScene` and `timeSeconds` always yield a `deepStrictEqual` `FrameState`, independent of call order or wall clock.
- Throws `TerraStudioError("TIME_OUT_OF_RANGE")` if `timeSeconds` is non-finite or outside `[0, durationSeconds]`.
- `frameIndex` is `Math.round(timeSeconds * fps)`.

### 2.2 `AdapterFramePayload`, `SeekableCoreHost`, and `SeekableSceneHost`

```ts
export interface AdapterFramePayload {
  readonly schemaVersion: "0.1";
  readonly sceneId: string;
  readonly timeSeconds: number;
  readonly frameIndex: number;
  readonly fps: number;
  readonly frameCount: number;
  readonly durationSeconds: number;
  readonly state: FrameState;
}

export interface AdapterSettleResult {
  readonly payload: AdapterFramePayload;
  readonly appliedCamera: CameraState;
  readonly settleMs: number;
  readonly callouts: Array<{ id: string; projected: { x: number; y: number }; center: { x: number; y: number } }>;
  readonly insets: Array<{
    id: string;
    opacity: number;
    pixelRect: InsetPixelRect;
    appliedCamera: CameraState;
    settleMs: number;
  }>;
  readonly attribution: {
    text: string;
    rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  } | null;
}

export interface SeekableCoreHost {
  readonly scene: ResolvedScene;
  readonly clock: ClockCore;
  seek(timeSeconds: number): AdapterFramePayload;
  seekFrame(frameIndex: number): AdapterFramePayload;
}

export interface SeekableSceneHost extends SeekableCoreHost {
  applyAndSettle(timeSeconds: number, opts?: { timeoutMs?: number }): Promise<AdapterSettleResult>;
  applyFrameAndSettle(frameIndex: number, opts?: { timeoutMs?: number }): Promise<AdapterSettleResult>;
  destroy(): void;
}
```

**Frame-to-time mapping rule (invariant):**

```ts
timeSeconds = frameIndex / scene.canvas.fps
```

- Encoded frames are `frameIndex = 0 .. frameCount - 1` (`t = frameIndex / fps`, strictly inside `[0, durationSeconds)`).
- `seek(durationSeconds)` inspects the final hold pose for QA.
- `seekFrame(frameIndex)` rejects non-integer or negative indices with `TerraStudioError("TIME_OUT_OF_RANGE")`.

---

## 3. Browser driver adapter (`@terrastudio/driver`)

`@terrastudio/driver` exports `createSeekableAdapter(options)` (aliased as `createSeekableDriver`) implementing `SeekableSceneHost`:

### 3.1 Required browser setup (MapLibre GL JS, local assets & `regionGeometries`)

Before calling `createSeekableAdapter(...)`, the host page MUST provide three prerequisites:

1. **MapLibre GL JS `5.24.2` + CSS:** Import `maplibre-gl` and `maplibre-gl/dist/maplibre-gl.css`, and pass `maplibregl` in `createSeekableAdapter({ maplibregl, ... })` (or expose `window.maplibregl` via a `<script>` tag).
2. **Local `@terrastudio/data` static assets + Noto Sans CSS:** Serve the `@terrastudio/data/assets` directory (path returned by `getBundledAssetPaths().assetsDir` in Node) at `${assetBaseUrl}/assets/` so the browser can load:
   - `${assetBaseUrl}/assets/fonts/fonts.css` (and its `.woff2` Noto Sans `500`/`600`/`700` faces via `<link rel="stylesheet" href="${assetBaseUrl}/assets/fonts/fonts.css" />` or CSS import — required before `document.fonts.ready` verification)
   - `${assetBaseUrl}/assets/glyphs/{fontstack}/{range}.pbf`
   - `${assetBaseUrl}/assets/basemap/{land,boundaries,labels}.geojson`
3. **Pre-resolved scene and `regionGeometries` (built in Node):** Validate the scene once in Node and extract only the Admin-0 polygons referenced by its highlights and insets:

```ts
// Node build/loader step (e.g. Remotion calculateMetadata, webpack/vite loader, or script)
import fs from "node:fs";
import { validateScene, type ResolvedScene } from "@terrastudio/core";
import { getBundledAssetPaths, getRegionGeometry } from "@terrastudio/data";
import type { MultiPolygon, Polygon } from "geojson";

export function loadSceneForAdapter(scenePath: string): {
  scene: ResolvedScene;
  regionGeometries: Record<string, Polygon | MultiPolygon>;
  assetsDir: string;
} {
  const raw = JSON.parse(fs.readFileSync(scenePath, "utf8"));
  const res = validateScene(raw, { scenePath });
  if (!res.ok) throw new Error(JSON.stringify(res.errors));

  const regionGeometries: Record<string, Polygon | MultiPolygon> = {};
  const collect = (code: string) => {
    if (!regionGeometries[code]) {
      const geom = getRegionGeometry(code);
      if (!geom) throw new Error(`Missing Admin-0 geometry for "${code}"`);
      regionGeometries[code] = geom;
    }
  };
  for (const layer of res.resolved.regionLayers) layer.regions.forEach(collect);
  for (const inset of res.resolved.insetLayers) inset.regions.forEach(collect);

  return {
    scene: res.resolved,
    regionGeometries,
    assetsDir: getBundledAssetPaths().assetsDir,
  };
}
```

### 3.2 Host invocation, serialization, and `destroy()` semantics

```ts
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { createSeekableAdapter } from "@terrastudio/driver";
import type { SeekableSceneHost } from "@terrastudio/core/browser";

// Ensure `${assetBaseUrl}/assets/fonts/fonts.css` is linked in the document <head>
const host: SeekableSceneHost = createSeekableAdapter({
  container: rootElement,          // sized to scene.canvas.width x scene.canvas.height (1080x1920 or 1920x1080)
  scene: resolvedScene,            // validated in Node via validateScene()
  regionGeometries,                // Record<ADM0_A3, Polygon | MultiPolygon> from @terrastudio/data
  assetBaseUrl: "",                // local loopback/static asset root (serving @terrastudio/data/assets at /assets)
  pmtilesUrl: null,                // local PMTiles URL when scene.basemap.kind === "pmtiles"
  maplibregl,                      // pinned maplibre-gl@5.24.2 module (or omit if window.maplibregl is loaded)
  settleTimeoutMs: 30_000,
});

const result = await host.applyFrameAndSettle(frame);
// Capture or continueRender ONLY after applyFrameAndSettle resolves.
host.destroy();
```

**Overlapping calls and `destroy()` contract:**

- **Strict FIFO serialization:** Overlapping `applyAndSettle` / `applyFrameAndSettle` calls on the same `SeekableSceneHost` are **strictly serialized in FIFO order** inside the host. Only one settle runs at a time; a promise **never** resolves unless its own exact `FrameState` is settled and displayed on the stage at resolution time. Therefore, firing `applyFrameAndSettle(165)` followed immediately by `applyFrameAndSettle(200)` without awaiting in between settles frame `165` first, then settles frame `200` second, leaving frame `200` on stage when the second promise resolves. A failure in one queued call does not poison subsequent queued calls.
- **`destroy()` during pending seeks:** Calling `host.destroy()` while one or more seeks are in flight or queued immediately tears down the underlying maps/DOM and causes every in-flight and queued `applyAndSettle` / `applyFrameAndSettle` promise (as well as any later call) to **reject deterministically** with `CaptureDriverError("RESOURCE_LOAD_FAILED", "SeekableSceneHost has been destroyed.")`.

**Driver guarantees enforced on every `applyAndSettle` / `applyFrameAndSettle` call:**

1. MapLibre GL JS `5.24.2` initialized with `fadeDuration: 0`, `style.transition = { duration: 0, delay: 0 }`, `interactive: false`, `trackResize: false`, `attributionControl: false`, `renderWorldCopies: true`, `pixelRatio: 1`, `canvasContextAttributes: { preserveDrawingBuffer: true, alpha: true }`.
2. Camera moves use `map.jumpTo` only (never `flyTo`, `easeTo`, or `panTo`).
3. Required local Noto Sans fonts (`500`/`600`/`700`), tiles, glyphs, sprites, and WebGL contexts (`webglcontextlost`) are monitored; any failure rejects with `RESOURCE_LOAD_FAILED`.
4. Main map and every visible inset independently pass the settle predicate (`loaded()`, `!isMoving/Zooming/Rotating`, `areTilesLoaded()`, pre-registered `idle` after `triggerRepaint()`) and applied camera pose verification (`CAMERA_POSE_MISMATCH`).
5. On `canvas.background === "transparent"`, the map canvas clears to transparent black `(0, 0, 0, 0)` with straight-alpha browser compositing (no second unpremultiply pass).

---

## 4. Remotion integration pattern

1. Copy (or symlink) `getBundledAssetPaths().assetsDir` from `@terrastudio/data` into Remotion’s `public/assets` directory so `staticFile("assets/...")` resolves locally with zero network dependency.
2. Pre-resolve `scene` and `regionGeometries` in Node using `loadSceneForAdapter()` (§3.1) and pass them as composition props (or `calculateMetadata`).
3. Load `maplibre-gl`, `maplibre-gl/dist/maplibre-gl.css`, and `${assetBaseUrl}/assets/fonts/fonts.css`, then drive `createSeekableAdapter` via `delayRender` / `continueRender` / `cancelRender`:

```tsx
import React, { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  cancelRender,
  continueRender,
  delayRender,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { createSeekableAdapter } from "@terrastudio/driver";
import type { ResolvedScene, SeekableSceneHost } from "@terrastudio/core/browser";
import type { MultiPolygon, Polygon } from "geojson";

export const TerraStudioRemotionLayer: React.FC<{
  scene: ResolvedScene;
  regionGeometries: Record<string, Polygon | MultiPolygon>;
  /** URL prefix serving @terrastudio/data/assets at `${assetBaseUrl}/assets/...` (defaults to Remotion's `public/` prefix via `staticFile("")`). */
  assetBaseUrl?: string;
  pmtilesUrl?: string | null;
}> = ({
  scene,
  regionGeometries,
  assetBaseUrl = staticFile("").replace(/\/$/, ""),
  pmtilesUrl = null,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [host, setHost] = useState<SeekableSceneHost | null>(null);
  const [fontsReady, setFontsReady] = useState(false);
  // Hold a delayRender handle from first render until fonts load and the first frame settles
  const [bootHandle] = useState(() => delayRender("TerraStudio boot"));
  const bootReleasedRef = useRef(false);

  if (fps !== scene.canvas.fps) {
    throw new Error(`Remotion fps (${fps}) must match scene.canvas.fps (${scene.canvas.fps}).`);
  }

  const normalizedBase = assetBaseUrl.replace(/\/$/, "");
  const fontsCssHref = `${normalizedBase}/assets/fonts/fonts.css`;

  useEffect(() => {
    setFontsReady(false);
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = fontsCssHref;
    link.onload = () => setFontsReady(true);
    link.onerror = () => cancelRender(new Error(`Failed to load ${fontsCssHref}`));
    document.head.appendChild(link);
    return () => {
      link.remove();
    };
  }, [fontsCssHref]);

  useEffect(() => {
    return () => {
      if (!bootReleasedRef.current) {
        bootReleasedRef.current = true;
        continueRender(bootHandle);
      }
    };
  }, [bootHandle]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !fontsReady) return;
    const nextHost = createSeekableAdapter({
      container: el,
      scene,
      regionGeometries,
      assetBaseUrl: normalizedBase,
      pmtilesUrl,
      maplibregl,
    });
    setHost(nextHost);
    return () => {
      setHost(null);
      nextHost.destroy();
    };
  }, [scene, regionGeometries, normalizedBase, pmtilesUrl, fontsReady]);

  useEffect(() => {
    if (!host) return;
    const handle = delayRender(`TerraStudio frame ${frame}`);
    let finished = false;
    const release = () => {
      if (!finished) {
        finished = true;
        continueRender(handle);
      }
    };

    host
      .applyFrameAndSettle(frame)
      .then(() => {
        release();
        if (!bootReleasedRef.current) {
          bootReleasedRef.current = true;
          continueRender(bootHandle);
        }
      })
      .catch((err) => {
        if (!finished) {
          finished = true;
          cancelRender(err);
        }
      });

    // Release delayRender handle if frame or host changes before completion
    return () => release();
  }, [host, frame, bootHandle]);

  return (
    <div
      ref={containerRef}
      style={{
        position: "relative",
        width: scene.canvas.width,
        height: scene.canvas.height,
        overflow: "hidden",
      }}
    />
  );
};
```

**Key Remotion rules:**
- Default `assetBaseUrl` to `staticFile("").replace(/\/$/, "")` because Remotion serves `public/` under a dynamic prefix (not `/`).
- Always wait for `<link rel="stylesheet" href=".../assets/fonts/fonts.css">` `onload` before calling `createSeekableAdapter`, and hold a `delayRender` boot handle from the initial render until the first frame settles (preventing font-loading races under multi-tab concurrency).
- Always load `maplibre-gl/dist/maplibre-gl.css` and pass `maplibregl` into `createSeekableAdapter`.
- Always call `delayRender()` **before** `applyFrameAndSettle(frame)`, call `continueRender(handle)` only after the promise resolves (or when superseded during cleanup so handles never leak), and call `cancelRender(err)` on settle/resource errors.
- Depend on `[host, frame]` so recreating the host on prop changes immediately renders the active frame.
- Ensure Remotion’s composition `width`, `height`, `fps`, and `durationInFrames` match `scene.canvas` (`width`, `height`, `fps`, `frameCount`).

---

## 5. HyperFrames integration pattern

HyperFrames renders deterministic HTML compositions frame-by-frame in headless Chromium. Serve `@terrastudio/data/assets` at `/assets/...` (plus optional local PMTiles with RFC 7233 HTTP Range `206` support) from the local composition server, load `assets/fonts/fonts.css` and `maplibre-gl/dist/maplibre-gl.css` in the HTML `<head>`, and expose a deterministic async seek hook invoked before each frame screenshot:

```html
<!-- Composition HTML shell -->
<link rel="stylesheet" href="/assets/fonts/fonts.css" />
<link rel="stylesheet" href="/vendor/maplibre-gl.css" />
<div id="stage"></div>
<script src="/vendor/maplibre-gl.js"></script>
<script type="module" src="/composition.js"></script>
```

```ts
import maplibregl from "maplibre-gl"; // or rely on window.maplibregl loaded above
import { createSeekableAdapter } from "@terrastudio/driver";
import type { AdapterBootstrapPayload, SeekableSceneHost } from "@terrastudio/core/browser";

declare global {
  interface Window {
    __terrastudioAdapter?: SeekableSceneHost;
  }
}

export async function mountHyperFramesScene(
  container: HTMLElement,
  bootstrap: AdapterBootstrapPayload,
): Promise<SeekableSceneHost> {
  const host = createSeekableAdapter({
    container,
    scene: bootstrap.scene,
    regionGeometries: bootstrap.regionGeometries,
    assetBaseUrl: bootstrap.assetBaseUrl,
    pmtilesUrl: bootstrap.pmtilesUrl,
    maplibregl,
  });
  window.__terrastudioAdapter = host;
  await host.applyFrameAndSettle(0);
  return host;
}

// Per-frame capture step in HyperFrames controller:
//   await page.evaluate((i) => window.__terrastudioAdapter!.applyFrameAndSettle(i), frameIndex);
//   const png = await page.screenshot({ type: "png", omitBackground: scene.canvas.background === "transparent", scale: "css", animations: "disabled" });
```

**Key HyperFrames rules:**
- Serve all `@terrastudio/data` assets (`assets/fonts/fonts.css`, `.woff2` faces, PBF glyphs, basemap GeoJSON) and optional local PMTiles (with HTTP Range `206` support) from the same local loopback server; block external origins.
- Load `assets/fonts/fonts.css` and `maplibre-gl.css` in `<head>` and pass `maplibregl` (or load `window.maplibregl`) before calling `createSeekableAdapter`.
- For transparent overlays (`canvas.background === "transparent"`), capture with Playwright `omitBackground: true` and composite straight-alpha PNGs directly without a second unpremultiply pass.

---

## 6. Local preview bootstrap contract (`terrastudio preview`)

`terrastudio preview <scene> [--port <n>] [--json] [--quiet]` reuses the exact same loopback asset server, `ClockCore.seek(t)`, and `TerraStudioMapDriver` stack:

- `GET /` serves bare static HTML (zero inline scene strings) loading `/assets/fonts/fonts.css`, `/vendor/maplibre-gl.css`, `/driver/preview-ui.css`, `/vendor/maplibre-gl.js`, and `/driver/preview-page.js` (IIFE bundle).
- `GET /preview.json` returns `PreviewSceneConfig` (`{ id, title?, fps, durationSeconds, frameCount, keyframes: number[], config: CaptureInitConfig }`, where `config` carries the native canvas dimensions and exact capture styles including `insetStyles`).
- `GET /frame?t=<seconds>` evaluates `clock.seek(t)` on the loopback server and returns the raw `FrameState` JSON (returning HTTP `400` if `t` is missing, non-finite, or outside `[0, durationSeconds]`).
- `GET /assets/...` serves bundled Noto Sans fonts, MapLibre PBF glyphs, and Natural Earth editorial basemap GeoJSON; `GET /tiles/basemap.pmtiles` serves optional local PMTiles with RFC 7233 HTTP Range `206` support.
- The server binds strictly to `127.0.0.1`, rejects non-loopback `Host` headers (HTTP `403`, preventing DNS rebinding), and sends zero CORS headers.
- The preview UI renders MapLibre at exact native `scene.canvas.width × scene.canvas.height` (`pixelRatio: 1`) scaled into the browser viewport via CSS transform, and provides only deterministic seek scrubbing, ±1 frame stepping, keyframe jumps, live hovered/clicked `[lng, lat]` coordinate unprojection (main + visible insets), and 1-click JSON snippet copy (never a timeline editor, never `play()`/`flyTo()`).

---

## 7. Determinism & parity verification contract

Any conformant adapter MUST satisfy two parity invariants against the TerraStudio CLI:

1. **Clock parity (`deepStrictEqual`):** For every integer `frame` in `[0, frameCount - 1]`, `host.seekFrame(frame).state` is `deepStrictEqual` to `createClock(resolved).seek(frame / fps)`.
2. **Pixel parity (SHA-256):** On the same machine and matching `renderEnv` (`backend`, `renderer`, `chromiumVersion`, `maplibreVersion`), rendering frame `i` through `host.applyFrameAndSettle(i)` and Playwright `page.screenshot` produces the exact same PNG SHA-256 as `terrastudio snapshot --at (i / fps)`.

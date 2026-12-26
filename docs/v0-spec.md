# TerraStudio v0 Specification

**Status:** Pre-release architecture spec. No implementation, npm package, or CLI binary exists yet.  
**License:** MIT  
**Audience:** Implementers, reviewers, and agents that will author scenes once Milestone 1 lands.

This document is the locked-in v0 contract. Code written against it should be able to treat the clock core, Scene DSL, CLI, and non-goals as stable enough to build Milestone 1 without reopening product scope.

---

## 1. Problem statement

Editorial map sequences — country highlights with dimmed surroundings, traced borders, callout pins, insets, and camera moves — are a staple of news and explainer video. The production path today is one of:

1. **GEOlayers 3** inside Adobe After Effects: capable, GUI-bound, paid, and hostile to agents, CI, and headless farms.
2. **Hand-built MapLibre pages** recorded in real time: wall-clock animation, live tile fetches, and frame drops make the output non-reproducible.
3. **Generic video-as-code tools** (Remotion, HyperFrames) that can composite a map if someone already solved camera, geometry, tiles, and settle — which they have not.

MapLibre GL JS already draws maps. What is missing is a **deterministic, code-first motion layer** on top of it: a Scene DSL, a clock that can be seeked to any time, geopolitical geometry resolution, offline tiles, and a CLI that agents and editors can drive.

TerraStudio is that layer.

---

## 2. Positioning

TerraStudio is an **open-source (MIT), code-first, agent-ready GEOlayers** built on top of **MapLibre GL JS**.

| Axis | v0 stance |
| --- | --- |
| Authoring | Declarative Scene DSL (JSON, TypeScript types, Zod-validatable) |
| Runtime | Deterministic `seek(timeSeconds)` clock; MapLibre is the renderer |
| Delivery | CLI-first: `validate`, `snapshot`, `render` |
| Look | Editorial 2D cartography (Vox / CaspianReport), crisp 9:16 first (see [`docs/editorial-visual-spec.md`](editorial-visual-spec.md)) |
| Geometry | Built-in ISO / alias resolution against Natural Earth 1:10m Admin-0 (`5.1.1`, public domain) |
| Tiles | Bundled Natural Earth 1:10m editorial basemap default; optional local Protomaps PMTiles with zero live CDN dependency |
| Hosts | Standalone video and transparent-overlay clips that drop into Remotion, HyperFrames, DaVinci Resolve, and agent pipelines immediately |

The core stays purely clock-driven so thin Remotion and HyperFrames adapters wrap the same frozen `seek` contract ([`docs/adapter-contract.md`](adapter-contract.md)). v0 ships the CLI renderer, minimal local preview, and frozen adapter contract; standalone framework packages are separate deliverables, not a rewrite.

---

## 3. What TerraStudio is

- A **declarative motion-graphics Scene DSL**: camera keyframes, country/region highlights with dimmed surroundings, traced borders and routes, callout pins, and insets.
- A **deterministic clock core**: every visual property is a pure function of `timeSeconds`.
- A **CLI-first renderer (Option A)**: standalone video and transparent-overlay clips, plus `validate` and `snapshot`.
- An **editorial 2D cartography** tool first. 2.5D / 3D tilted terrain is a later milestone.
- A system with **built-in geopolitical geometry resolution** and **offline / pre-warmed tile caching**.

---

## 4. What TerraStudio is not (non-goals)

These are out of scope for v0 and for the product identity:

| Non-goal | Why |
| --- | --- |
| **A custom map renderer** | MapLibre GL JS already rasterizes vector tiles, labels, and GeoJSON. TerraStudio drives MapLibre; it does not reinvent it. |
| **A browser timeline editor or full GUI** | Headless-first. `terrastudio preview` is strictly a minimal local seek preview and camera coordinate picker—never a canvas authoring app. Authoring is files. |
| **A generic multi-channel content workflow engine** | TerraStudio renders map scenes. It does not schedule posts, manage assets across channels, or orchestrate editorial calendars. |
| **A GIS analysis suite** | No spatial queries, projections toolkit, or data-join workbench beyond what a scene needs to resolve named regions and draw overlays. |
| **A live / interactive web map SDK** | Playback in a browser is a preview convenience. The contract is seek + capture. |
| **3D terrain, globe, or photoreal cities in v0** | Editorial 2D first. Pitch may exist as a camera field with a v0 default of `0`; terrain meshes wait. |

---

## 5. Architecture

### 5.1 Layers

```
Scene file (JSON / TS)
        │
        ▼
┌───────────────────┐
│  Validate (Zod)   │  schema, times, canvas, theme ids
└─────────┬─────────┘
          │
          ▼
┌───────────────────┐
│  Resolve          │  ISO / aliases → GeoJSON, viewport-aware fit → camera,
│                   │  theme → MapLibre style, bundled base / PMTiles manifest
└─────────┬─────────┘
          │
          ▼
┌───────────────────┐
│  Clock core       │  seek(timeSeconds) → FrameState
│  (pure, no DOM)   │  camera, opacities, trace progress, pins, insets
└─────────┬─────────┘
          │
          ▼
┌───────────────────┐
│  MapLibre driver  │  jumpTo, GeoJSON sources, paint/layout, overlay DOM
│                   │  wait for deterministic settle
└─────────┬─────────┘
          │
          ▼
   CLI capture  →  PNG / MP4 / alpha overlay
          │
          └── adapters: Remotion / HyperFrames / local preview (same seek; docs/adapter-contract.md)
```

The clock core has **no dependency on wall-clock time, `requestAnimationFrame`, or MapLibre**. It takes a resolved scene and a time and returns a `FrameState`. The MapLibre driver is the only piece that talks to WebGL.

### 5.2 Deterministic `seek(timeSeconds)` clock core

```ts
type Seconds = number;

interface ClockCore {
  /** Inclusive range is [0, durationSeconds]. Out-of-range times fail with TIME_OUT_OF_RANGE. */
  seek(timeSeconds: Seconds): FrameState;
  readonly durationSeconds: Seconds;
  readonly fps: number;
}

interface FrameState {
  timeSeconds: Seconds;
  frameIndex: number;          // round(timeSeconds * fps); capture uses i for frame i
  camera: CameraState;         // main view
  regions: RegionLayerState[];
  traces: TraceLayerState[];
  callouts: CalloutState[];
  insets: InsetState[];
}
```

**Rules:**

1. `seek(t)` is a **pure function** of the resolved scene and `t`. Same inputs, same `FrameState`. Out-of-range times (`t < 0` or `t > durationSeconds`) fail with `TIME_OUT_OF_RANGE`.
2. Interpolation uses the scene’s easing names (`linear`, `easeIn`, `easeOut`, `easeInOut`) evaluated directly in the clock over clamped elapsed fraction `u ∈ [0, 1]`:
   - `linear(u) = u`
   - `easeIn(u) = u³`
   - `easeOut(u) = 1 − (1 − u)³`
   - `easeInOut(u) = u < 0.5 ? 4u³ : 1 − 4(1 − u)³`
   No spring physics, no MapLibre camera animations (`flyTo`, `easeTo`, `panTo`).
3. Camera keyframes interpolate in **Web Mercator / scale-aware map space** rather than raw degrees (linear `(lng, lat)` alongside zoom changes causes visible drift). Given adjacent resolved keyframes `(x₀, y₀, z₀, b₀, p₀)` and `(x₁, y₁, z₁, b₁, p₁)` in normalized Web Mercator `(x, y) ∈ [0, 1]²` and eased progress `s = easingFn(u) ∈ [0, 1]`:
   ```ts
   const z = z0 + (z1 - z0) * s;
   const w = Math.abs(z1 - z0) < 1e-6
     ? s
     : (Math.pow(2, -z0) - Math.pow(2, -z)) / (Math.pow(2, -z0) - Math.pow(2, -z1));
   const x = x0 + (x1 - x0) * w;
   const y = clampMercatorY(y0 + (y1 - y0) * w, z, viewportHeightPx);
   const bearing = normalizeBearing(b0 + shortestArcDelta(b0, b1) * s); // canonical (-180, 180]
   const pitch = p0 + (p1 - p0) * s;
   ```
   where `mod360(d) = ((d % 360) + 360) % 360`, `normalizeBearing(d)` maps to `(-180, 180]` (`const m = mod360(d + 180) - 180; return m === -180 ? 180 : m;`), and `shortestArcDelta(b0, b1) = mod360(b1 - b0 + 180) - 180`. `ClockCore` converts `(x, y)` back to `[lng, lat]` for `map.jumpTo` and always emits normalized `bearing ∈ (-180, 180]` in `FrameState`.
4. Overlay progress (cumulative-length trimmed trace geometry, highlight/callout/inset opacity, pin projection inputs) is evaluated in the clock, then written onto MapLibre sources / paint properties / overlay elements.
   - **Shared visibility & opacity window rule:** For any layer with `window = [start, end]` (`L = end - start >= 0`) and linear fade spans `fadeIn >= 0`, `fadeOut >= 0` (`fadeIn = 0` for `trace`):
     - **Zero-width window (`L === 0`):** Valid silent no-op in v0—always invisible (`opacity = 0`) for all `t`, with no validation warning (no single-frame flash, no division by zero).
     - **Positive window (`L > 0`):**
       - When `end < durationSeconds`: **half-open `[start, end)`** — active iff `start <= t && t < end`. (Adjacent zero-fade layers `[0, 5]` and `[5, 10]` at `t = 5.0` evaluate to first off `0`, second on `1`, preventing a compounded-dim flash.)
       - When `end === durationSeconds`: **closed `[start, durationSeconds]`** — active iff `start <= t && t <= durationSeconds` (so end-running layers with `fadeOut = 0` hold at `1` during `seek(durationSeconds)` end-pose QA, while `fadeOut > 0` reaches `0` at `t === durationSeconds`).
     - Outside the active interval, `opacity = 0`.
     - Inside the active interval: if `fadeIn + fadeOut > L`, scale both proportionally by `L / (fadeIn + fadeOut)`; otherwise keep them as-is. Then:
       `inRamp = effFadeIn > 0 ? Math.min(1, (t - start) / effFadeIn) : 1`,
       `outRamp = effFadeOut > 0 ? Math.min(1, (end - t) / effFadeOut) : 1`,
       `opacity = Math.min(inRamp, outRamp)`.
5. **Locked capture convention and 0-frame guard:** `frameCount = Math.round(durationSeconds * fps)`. Validation requires `frameCount >= 1`; scenes that round to zero frames (e.g. `durationSeconds: 0.01` at `30` fps, where `round(0.3) = 0`) fail with `DURATION_TOO_SHORT`. Because `frameCount >= 1` and `frameCount <= durationSeconds * fps + 0.5`, every encoded frame `i` (`i = 0 .. frameCount - 1`) at `t = i / fps` is guaranteed to lie strictly in `[0, durationSeconds)`. A 10.0 s scene at 30 fps is 300 frames, `i = 0..299`, last encoded frame at `t = 299 / 30 = 9.9666…`. `seek(durationSeconds)` remains valid for snapshot QA and holds the end pose. Keyframes at `t = durationSeconds` define that end pose; the last encoded frame interpolates to just before it, which is the usual 300-frame / 10-second contract.

The clock must be unit-testable in Node with no browser: given a fixture scene and a list of times, snapshot `FrameState` JSON.

### 5.3 Headless frame capture: zero wall-clock drift

Real-time playback is forbidden during `snapshot` and `render`. MapLibre’s internal animation loop must not advance scene time.

For each frame `i`:

1. `t = i / fps`
2. `state = core.seek(t)`
3. Apply `state`:
   - `map.jumpTo({ center, zoom, bearing, pitch })` on the main map and each inset map
   - Update GeoJSON / paint / layout / overlay DOM to match `state`
4. **Settle** (see below)
5. Capture the canvas (and overlay) to a PNG

`jumpTo` is mandatory. Any MapLibre method that schedules a transition over wall-clock time is a spec violation.

#### MapLibre initialization contract (zero internal transitions)

`jumpTo` alone is not enough to eliminate wall-clock state in MapLibre GL JS: symbols cross-fade over `300` ms and style paint properties animate by default. v0 pins **MapLibre GL JS `5.24.2`** as the baseline renderer. Every capture map instance (main and insets) must be initialized with:

- `fadeDuration: 0` (disables wall-clock label/symbol cross-fade)
- `style.transition = { duration: 0, delay: 0 }` (disables default paint transitions on style updates)
- `interactive: false`, `trackResize: false`, `attributionControl: false` (TerraStudio renders the deterministic `© OpenStreetMap` badge when an OSM/Protomaps basemap is active; see [`docs/editorial-visual-spec.md`](editorial-visual-spec.md))
- `renderWorldCopies: true` (pinned so MapLibre constrains zoom solely by viewport height per §6.4; setting `false` adds a width-based clamp that would raise `16:9` `viewportMinZoom` from `1.077` to `1.907`)
- `canvasContextAttributes: { preserveDrawingBuffer: true, alpha: true }` so WebGL backing buffers remain intact for compositor readback and transparent canvas compositing during Playwright page screenshots
- Pinned local Noto Sans font faces (weights 500, 600, 700) awaited via `document.fonts.ready` with every required face verified `status === "loaded"` (no system font substitution)

#### Deterministic tile / style settle and required-resource failure guard

A frame is captured only when the map is **settled**, all **required resources succeeded**, and the **applied camera matches the seeked pose**—never when a timeout “usually works.”

Settle predicate (all must hold):

| Check | Purpose |
| --- | --- |
| Zero required-resource errors | No failed tile, glyph, sprite, font, style, or local GeoJSON load (see below) |
| `map.loaded()` | Style and sources initialized |
| `!map.isMoving() && !map.isZooming() && !map.isRotating()` | `jumpTo` has applied; no residual camera animation |
| `map.areTilesLoaded()` | Visible tiles for the current camera are in |
| Style / glyph / sprite / font idle | Labels, icons, and local Noto Sans faces for this camera are loaded and placed |
| Overlay layout flushed | Callout pins, inset chrome, and attribution badge match `state` |
| Applied camera pose verified | `getCenter()`, `getZoom()`, `getBearing()`, `getPitch()` match `state` within §6.4 tolerances |
| `idle` observed after a forced repaint | MapLibre emits `idle` only from the render loop; if the map is already idle, subscribe first, then `triggerRepaint()` |

**Required-resource failure contract (`RESOURCE_LOAD_FAILED`):**

MapLibre GL JS can emit `idle` and report `map.loaded() === true` and `map.areTilesLoaded() === true` even when one or more required tile, glyph, sprite, or GeoJSON requests failed (e.g. HTTP 404/500 on one of eight visible tiles). `idle` and load predicates alone **never** prove a complete frame.

Therefore, the driver MUST attach error monitors **before** constructing any MapLibre instance or loading styles/fonts:

1. **MapLibre `error` & WebGL context-loss listeners** on the main map and every inset (`map.on("error", ...)` and `webglcontextlost` on both the map and its WebGL canvas, plus `gl.isContextLost()`): authoritative for tile, source, style, glyph, sprite, and WebGL failures (MapLibre automatically ignores its own `AbortError` when cancelling superseded tile requests, and intentional `loseContext()` during teardown/`destroy()` is ignored). Any emitted `error` or unexpected `webglcontextlost` is fatal `RESOURCE_LOAD_FAILED`. Note: Chromium enforces a per-page limit on simultaneous live WebGL contexts (~16 total, so ~15 simultaneous visible insets is the practical limit before context loss triggers `RESOURCE_LOAD_FAILED`).
2. **Playwright request/response monitor** (`page.on("requestfailed", ...)` and `page.on("response", ...)`):
   - Any request to a **non-local origin** is aborted immediately and recorded as `RESOURCE_LOAD_FAILED` (enforcing invariant #5).
   - Any **HTTP `4xx`/`5xx`** response for any local asset (bundled Natural Earth data, PMTiles archive/ranges, glyph PBFs, sprites, styles, local fonts, trace GeoJSON) is fatal `RESOURCE_LOAD_FAILED`.
   - Page-initiated **`AbortController` cancellations** (`requestfailed` with `net::ERR_ABORTED` on superseded tile/range fetches during camera jumps) are **non-fatal** unless the resource is required by the settled frame or accompanied by a MapLibre `error` event. Non-aborted transport failures (e.g. `net::ERR_CONNECTION_REFUSED`, `net::ERR_FAILED`) and any failed required non-tile asset (style JSON, glyph PBF, sprite, local Noto Sans font, trace GeoJSON) are always fatal `RESOURCE_LOAD_FAILED`.
   - Note on PMTiles empty tiles: because PMTiles cannot distinguish an intentionally empty tile from an out-of-extract tile at fetch time, regional archive bounds and zoom coverage are validated upfront during `validate` (`TILESET_COVERAGE_INCOMPLETE`; §7.2).
3. **Font readiness check:** every required local Noto Sans weight (`500`, `600`, `700`) must reach `status === "loaded"` in `document.fonts`; missing or errored font faces fail with `RESOURCE_LOAD_FAILED`.

If any required resource fails before or during settle—even if MapLibre subsequently emits `idle`—capture MUST abort immediately without writing a PNG, exit `1`, and emit `RESOURCE_LOAD_FAILED` with the map id (`"main"` or inset `id`), resource kind, URL/path, and HTTP status or error detail.

#### Single frame-capture path and alpha handling

Every frame (still or video) uses one capture path: Playwright **`page.screenshot({ type: "png", omitBackground: canvas.background === "transparent", scale: "css", animations: "disabled" })`** on a `width × height` viewport at `deviceScaleFactor: 1`. Chromium composites the main MapLibre WebGL canvas, any visible inset canvases, and all HTML/SVG overlays (callouts, inset chrome, attribution badge) directly into a **straight-alpha PNG** (with transparent unpainted areas at RGBA `(0, 0, 0, 0)` when `background === "transparent"`). Do **not** apply a second unpremultiply pass to the captured PNG—Chromium already emits straight alpha, and unpremultiplying a second time creates visible edge fringes.

Implementation notes that Milestone 1 must honor:

- Register the `error` and `idle` listeners **before** `jumpTo` / `triggerRepaint`. A bare `once('idle')` after the map is already idle never fires.
- Do not treat network-idle as settle. Vector tiles still need worker decode, tessellation, and symbol placement after the bytes arrive.
- Local bundled assets and PMTiles make fetch fast; worker and placement time remain. The predicate still waits on tiles, resource-error check, pose check, and `idle`.
- A settle timeout (with zero resource errors) is a **hard error** (`SETTLE_TIMEOUT`), not a captured half-drawn frame.
- On `background: "transparent"`, clear unpainted CSS/page areas to transparent black and omit opaque style background layers so `omitBackground: true` preserves true transparency.

#### Capture-session map lifecycle and asset reuse

To guarantee timestamp-order independence across arbitrary `snapshot` requests without `CrossTileSymbolIndex` placement hysteresis, each `snapshot` timestamp initializes a fresh MapLibre instance inside a single headless Chromium page while reusing local bundled basemap, font, glyph, and PMTiles assets through loopback HTTP caching (`Cache-Control: public, max-age=3600`, bypassed under fault injection) and in-memory server buffering. For multi-frame sequential `render` sessions, reusing a live MapLibre instance across frames is permitted only when every frame still passes the full settle, resource-error, and applied-pose predicates and matches independent fresh-browser `snapshot` PNG SHA-256 checksums on the same `renderEnv`; otherwise each frame uses a fresh MapLibre instance with HTTP cache reuse.

Because time comes from the frame index, a slow GPU or a busy CI runner changes **how long** a render takes, never **what** a frame looks like.

### 5.4 Future Remotion and HyperFrames adapters

Adapters wrap the same core. They do not reimplement interpolation.

**Remotion (later):**

```tsx
// Illustrative — not a v0 deliverable
const frame = useCurrentFrame();
const { fps } = useVideoConfig();
const state = core.seek(frame / fps);
// apply state to a MapLibre instance owned by the composition;
// delayRender / continueRender around settle + paint
```

**HyperFrames (later):**

HyperFrames already seeks HTML compositions frame by frame in headless Chrome. A TerraStudio adapter exposes a seekable map element: HyperFrames (or its frame adapter) calls `seek(timeSeconds)`, waits for settle, then captures. TerraStudio still owns camera, geometry, and tiles.

**Why CLI first:** Remotion, HyperFrames, DaVinci Resolve, and agents can already consume an MP4 or a transparent overlay. Shipping adapters before the clock, settle, and tiles are solid would freeze the wrong API. The adapter contract is: **construct core from a resolved scene; call `seek`; apply; settle.** Anything that needs `play()` is out of contract.

### 5.5 Process model (v0)

- Node CLI process (`@terrastudio/cli`).
- **Playwright** headless Chromium (§11.5) hosts `@terrastudio/driver` and MapLibre GL JS, using native/ANGLE GPU when available with SwiftShader fallback (§11.1).
- A tiny local loopback static server serves the capture page, bundled Natural Earth editorial basemap assets from `@terrastudio/data`, optional local PMTiles, local Noto Sans fonts/glyphs, and sprites from disk.
- **System `ffmpeg`** (§11.5, configurable via `--ffmpeg` / `TERRASTUDIO_FFMPEG`) encodes PNG frames (piped via stdin by default, or from `--frames-dir`) to the requested container.

The capture page is an implementation detail, not a product UI.

---

## 6. Scene DSL (v0)

Scenes are JSON documents. TypeScript types and a Zod schema are the source of truth; JSON Schema may be generated from Zod for editors and agents.

- File extension: `.scene.json` (`.json` accepted).
- `schemaVersion`: `"0.1"` for this spec. Unknown versions fail validation.
- All times are **seconds** (floats). All coordinates are **`[longitude, latitude]`** (GeoJSON order).
- Unknown keys fail validation. Every object in the schema is strict. Agents get a path, not a silent drop.

### 6.1 Top-level shape

```ts
import { z } from "zod";

const FiniteNumber = z.number().finite();

const SlugId = z.string().regex(/^[a-zA-Z0-9_-]+$/, {
  message: "id must contain only ASCII letters, digits, hyphens, and underscores",
});

const HexColor = z.string().regex(/^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, {
  message: "color must be #RRGGBB or #RRGGBBAA hex",
});

const LocalAssetPath = z.string().min(1).refine((s) => !s.includes("://"), {
  message: "path must be a local filesystem path (no URI schemes)",
});

const BasemapRef = z.string().min(1).refine(
  (s) => !s.includes("://") && (!s.startsWith("cache:") || /^cache:[a-zA-Z0-9_-]+$/.test(s)),
  { message: "basemap must be a local path or cache:<slug> key (no URI schemes)" },
);

const LngLat = z.tuple([FiniteNumber.gte(-180).lte(180), FiniteNumber.gte(-90).lte(90)]);

const Easing = z.enum(["linear", "easeIn", "easeOut", "easeInOut"]);

const CanvasPreset = z.enum(["9:16", "16:9"]);

const PRESET_DIMS = {
  "9:16": { width: 1080, height: 1920 },
  "16:9": { width: 1920, height: 1080 },
} as const;

const viewportMinZoom = (heightPx: number) => Math.max(0, Math.log2(heightPx / 512));

const ThemeId = z.enum([
  "editorial-light",
  "editorial-dark",
  "caspian-night",
]);

const RegionRef = z.union([
  z.string().min(1), // v0: ISO 3166-1 alpha-2/alpha-3, ADM0_A3, or alias
  z.object({
    iso: z.string().min(1).optional(),
    alias: z.string().min(1).optional(),
    adminLevel: z.union([z.literal(0), z.literal(1)]).optional(),
  }).refine((v) => v.iso || v.alias, { message: "region ref needs iso or alias" }),
]);

const CameraLook = z.union([
  z.object({
    center: LngLat,
    zoom: FiniteNumber, // range [viewportMinZoom(heightPx), 22] checked in superRefine → CAMERA_ZOOM_OUT_OF_RANGE
    bearing: FiniteNumber.default(0),
    pitch: FiniteNumber.gte(0).lte(60).default(0), // v0 default 0; non-zero pitch warns PITCH_EXPERIMENTAL
  }),
  z.object({
    fit: z.object({
      regions: z.array(RegionRef).min(1),
      padding: z.union([
        FiniteNumber.gte(0),
        z.object({
          top: FiniteNumber.gte(0),
          right: FiniteNumber.gte(0),
          bottom: FiniteNumber.gte(0),
          left: FiniteNumber.gte(0),
        }),
      ]).optional(),
      maxZoom: FiniteNumber.optional(), // range [viewportMinZoom(heightPx), 22] checked in superRefine → CAMERA_ZOOM_OUT_OF_RANGE
    }),
    bearing: FiniteNumber.default(0),
    pitch: FiniteNumber.gte(0).lte(60).default(0),
  }),
]);

const CameraKeyframe = z.object({
  t: FiniteNumber, // range [0, durationSeconds] checked in superRefine → TIME_OUT_OF_RANGE
  look: CameraLook,
  easing: Easing.default("easeInOut"), // easing into this keyframe
});

const TimeWindow = z.object({
  start: FiniteNumber, // range [0, durationSeconds] checked in superRefine → TIME_OUT_OF_RANGE
  end: FiniteNumber,
}).refine((w) => w.end >= w.start, { message: "end must be >= start" });

const RegionHighlightLayer = z.object({
  type: z.literal("regionHighlight"),
  id: SlugId,
  regions: z.array(RegionRef).min(1),
  window: TimeWindow,
  dim: z.object({
    opacity: FiniteNumber.gte(0).lte(1).default(0.55),
    color: HexColor.optional(), // theme default if omitted
  }).optional(),
  fill: z.object({
    color: HexColor.optional(),
    opacity: FiniteNumber.gte(0).lte(1).optional(),
  }).optional(),
  stroke: z.object({
    color: HexColor.optional(),
    width: FiniteNumber.positive().optional(),
  }).optional(),
  fadeIn: FiniteNumber.gte(0).default(0.4),
  fadeOut: FiniteNumber.gte(0).default(0.3),
});

const TraceSource = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("regionBorder"),
    region: RegionRef,
  }),
  z.object({
    kind: z.literal("route"),
    coordinates: z.array(LngLat).min(2),
  }),
  z.object({
    kind: z.literal("geojson"),
    path: LocalAssetPath, // local LineString / MultiLineString resolved relative to scene file
  }),
]);

const TraceStroke = z.object({
  color: HexColor.optional(),
  width: FiniteNumber.positive().optional(),
});

const TraceLayer = z.object({
  type: z.literal("trace"),
  id: SlugId,
  window: TimeWindow, // visibility window [start, end) or [start, durationSeconds]
  drawDuration: FiniteNumber.gte(0).optional(), // defaults to window.end - window.start; must be <= window.end - window.start
  easing: Easing.default("linear"),
  source: TraceSource,
  stroke: TraceStroke.optional(),
  fadeOut: FiniteNumber.gte(0).default(0),
});

const InsetTrace = z.object({
  id: SlugId, // scoped per inset; unique within inset.traces
  source: TraceSource,
  stroke: TraceStroke.optional(),
});

const CalloutLayer = z.object({
  type: z.literal("callout"),
  id: SlugId,
  window: TimeWindow,
  anchor: z.union([
    z.object({ lngLat: LngLat }),
    z.object({ region: RegionRef, at: z.enum(["centroid", "labelPoint"]).default("labelPoint") }),
  ]),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  placement: z.enum(["above", "below", "left", "right"]).default("above"),
  fadeIn: FiniteNumber.gte(0).default(0.2),
  fadeOut: FiniteNumber.gte(0).default(0.2),
});

const InsetLayer = z.object({
  type: z.literal("inset"),
  id: SlugId,
  window: TimeWindow,
  frame: z.object({
    // Normalized canvas coordinates, origin top-left; [0, 1] bounds checked in superRefine → INSET_FRAME_OVERFLOW
    x: FiniteNumber,
    y: FiniteNumber,
    width: FiniteNumber.gt(0),
    height: FiniteNumber.gt(0),
  }),
  look: CameraLook, // static in v0; inset camera keyframes are post-v0
  regions: z.array(RegionRef).optional(),
  traces: z.array(InsetTrace).optional(), // static 100% traces in v0
  fadeIn: FiniteNumber.gte(0).default(0.3),
  fadeOut: FiniteNumber.gte(0).default(0.3),
});

const SceneV0 = z.object({
  schemaVersion: z.literal("0.1"),
  id: SlugId,
  title: z.string().optional(),
  canvas: z.object({
    preset: CanvasPreset,
    fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]).default(30),
    durationSeconds: FiniteNumber.positive().lte(120), // v0 cap; longer pieces stitch clips
    background: z.enum(["theme", "transparent"]).default("theme"),
  }),
  theme: ThemeId,
  tiles: z.object({
    basemap: BasemapRef.optional(), // local PMTiles path (relative to scene file) or cache:<slug>; omit for bundled NE base (theme) or basemap-free overlay (transparent)
  }).optional(),
  camera: z.object({
    keyframes: z.array(CameraKeyframe).min(1),
  }),
  layers: z.array(z.discriminatedUnion("type", [
    RegionHighlightLayer,
    TraceLayer,
    CalloutLayer,
    InsetLayer,
  ])),
}).strict().superRefine((scene, ctx) => {
  const dims = PRESET_DIMS[scene.canvas.preset as keyof typeof PRESET_DIMS];
  const dur = scene.canvas.durationSeconds;
  const durValid = Number.isFinite(dur) && dur > 0 && dur <= 120;
  const fpsValid = [24, 25, 30, 60].includes(scene.canvas.fps);

  let frameCountValid = false;
  if (durValid && fpsValid) {
    if (Math.round(dur * scene.canvas.fps) < 1) {
      ctx.addIssue({ code: "custom", path: ["canvas", "durationSeconds"], message: "DURATION_TOO_SHORT" });
    } else {
      frameCountValid = true;
    }
  }

  const checkZoom = (look: z.infer<typeof CameraLook>, heightPx: number, basePath: (string | number)[]) => {
    if (!look || typeof look !== "object") return;
    const minZ = viewportMinZoom(heightPx);
    if ("center" in look) {
      if (Number.isFinite(look.zoom) && (look.zoom < minZ || look.zoom > 22)) {
        ctx.addIssue({ code: "custom", path: [...basePath, "zoom"], message: "CAMERA_ZOOM_OUT_OF_RANGE" });
      }
    } else if (
      "fit" in look &&
      look.fit &&
      look.fit.maxZoom !== undefined &&
      Number.isFinite(look.fit.maxZoom) &&
      (look.fit.maxZoom < minZ || look.fit.maxZoom > 22)
    ) {
      ctx.addIssue({ code: "custom", path: [...basePath, "fit", "maxZoom"], message: "CAMERA_ZOOM_OUT_OF_RANGE" });
    }
  };

  const kfs = scene.camera.keyframes;
  if (kfs.length > 0) {
    const firstT = kfs[0].t;
    const firstOutOfRange = frameCountValid && Number.isFinite(firstT) && (firstT < 0 || firstT > dur);
    if (Number.isFinite(firstT) && !firstOutOfRange && firstT !== 0) {
      ctx.addIssue({ code: "custom", path: ["camera", "keyframes", 0, "t"], message: "CAMERA_MISSING_T0" });
    }
    for (let i = 0; i < kfs.length; i++) {
      if (i > 0 && Number.isFinite(kfs[i].t) && Number.isFinite(kfs[i - 1].t) && kfs[i].t <= kfs[i - 1].t) {
        ctx.addIssue({ code: "custom", path: ["camera", "keyframes", i, "t"], message: "CAMERA_TIME_ORDER" });
      }
      if (frameCountValid && Number.isFinite(kfs[i].t) && (kfs[i].t < 0 || kfs[i].t > dur)) {
        ctx.addIssue({ code: "custom", path: ["camera", "keyframes", i, "t"], message: "TIME_OUT_OF_RANGE" });
      }
      if (dims) checkZoom(kfs[i].look, dims.height, ["camera", "keyframes", i, "look"]);
    }
  }

  const seenIds = new Set<string>();
  scene.layers.forEach((layer, idx) => {
    if (seenIds.has(layer.id)) {
      ctx.addIssue({ code: "custom", path: ["layers", idx, "id"], message: "DUPLICATE_LAYER_ID" });
    }
    seenIds.add(layer.id);
    const wFinite = Number.isFinite(layer.window.start) && Number.isFinite(layer.window.end);
    if (frameCountValid && wFinite && (layer.window.start < 0 || layer.window.end > dur)) {
      ctx.addIssue({ code: "custom", path: ["layers", idx, "window"], message: "TIME_OUT_OF_RANGE" });
    }
    if (
      frameCountValid &&
      wFinite &&
      layer.type === "trace" &&
      layer.drawDuration !== undefined &&
      Number.isFinite(layer.drawDuration) &&
      layer.window.end >= layer.window.start &&
      layer.drawDuration > layer.window.end - layer.window.start
    ) {
      ctx.addIssue({ code: "custom", path: ["layers", idx, "drawDuration"], message: "TRACE_DRAW_DURATION_EXCEEDS_WINDOW" });
    }
    if (layer.type === "inset") {
      const f = layer.frame;
      const fValid =
        Number.isFinite(f.x) && Number.isFinite(f.y) &&
        Number.isFinite(f.width) && Number.isFinite(f.height) &&
        f.width > 0 && f.height > 0;
      if (fValid) {
        if (f.x < 0 || f.y < 0 || f.x + f.width > 1 || f.y + f.height > 1) {
          ctx.addIssue({ code: "custom", path: ["layers", idx, "frame"], message: "INSET_FRAME_OVERFLOW" });
        } else if (dims) {
          const widthPx = Math.round((f.x + f.width) * dims.width) - Math.round(f.x * dims.width);
          const heightPx = Math.round((f.y + f.height) * dims.height) - Math.round(f.y * dims.height);
          if (widthPx < 1 || heightPx < 1) {
            ctx.addIssue({ code: "custom", path: ["layers", idx, "frame"], message: "INSET_FRAME_TOO_SMALL" });
          } else {
            checkZoom(layer.look, heightPx, ["layers", idx, "look"]);
          }
        }
      }
      if (layer.traces) {
        const seenTraceIds = new Set<string>();
        layer.traces.forEach((tr, tIdx) => {
          if (seenTraceIds.has(tr.id)) {
            ctx.addIssue({ code: "custom", path: ["layers", idx, "traces", tIdx, "id"], message: "DUPLICATE_LAYER_ID" });
          }
          seenTraceIds.add(tr.id);
        });
      }
    }
  });
});
```

The Zod above is the intended contract. Nested objects in the snippet omit `.strict()` for readability; the implementation applies strict parsing to every object (including rejecting unknown root keys such as `$schema`—attach [`schemas/scene-v0.1.schema.json`](../schemas/scene-v0.1.schema.json) via editor/workspace settings rather than adding `$schema` inside scene JSON). Every numeric field uses `FiniteNumber = z.number().finite()`, so non-finite JSON numbers (e.g. `1e400`, which `JSON.parse` decodes as `Infinity`) or `NaN` from TypeScript callers fail deterministically with `SCHEMA_INVALID`. Every color override uses `HexColor` (`#RRGGBB` or `#RRGGBBAA`); an 8-digit `#RRGGBBAA` color multiplies its decoded alpha (`AA / 255`) by the layer’s opacity and fade ramp. Top-level `layers[*].id` values must be globally unique across `layers`; `inset.traces[*].id` values are scoped per inset (unique within that inset’s `traces` array; reusing a top-level layer ID inside an inset is valid, while duplicate trace IDs within the same inset fail with `DUPLICATE_LAYER_ID`). Passing the published JSON Schema checks structural/type/pattern constraints only; cross-field temporal (`end >= start`, keyframe ordering, window bounds), zoom (`viewportMinZoom`), region resolution, antimeridian/fit padding, and local asset existence rules are enforced by `terrastudio validate`.

**Validation stage order, constraint-to-code mapping, and cascade suppression:**

Validation executes in strict document walk order (`schemaVersion` → schema structure → canvas → camera → layers in array order → region/fit resolution → tiles) with exact single-code mapping:

| Failing constraint | Emitted code (never also `SCHEMA_INVALID`) |
| --- | --- |
| Unreadable scene file / invalid JSON syntax | `SCENE_READ_FAILED` / `SCENE_JSON_INVALID` |
| `schemaVersion` present and `!== "0.1"` | `SCHEMA_VERSION_UNSUPPORTED` |
| Missing `schemaVersion` | `SCHEMA_INVALID` |
| `Math.round(durationSeconds * fps) < 1` | `DURATION_TOO_SHORT` |
| `camera.keyframes[0].t !== 0` | `CAMERA_MISSING_T0` |
| `camera.keyframes[i].t <= camera.keyframes[i - 1].t` | `CAMERA_TIME_ORDER` |
| Keyframe `t` or layer `window.start` / `window.end` outside `[0, durationSeconds]` | `TIME_OUT_OF_RANGE` |
| Explicit `zoom` or `fit.maxZoom` outside `[viewportMinZoom(heightPx), 22]` | `CAMERA_ZOOM_OUT_OF_RANGE` |
| `trace.drawDuration > window.end - window.start` | `TRACE_DRAW_DURATION_EXCEEDS_WINDOW` |
| Duplicate top-level layer `id` or duplicate trace `id` within one inset | `DUPLICATE_LAYER_ID` |
| Inset `x < 0`, `y < 0`, `x + width > 1`, or `y + height > 1` | `INSET_FRAME_OVERFLOW` |
| Inset edge-rounded `widthPx < 1` or `heightPx < 1` | `INSET_FRAME_TOO_SMALL` |
| Layer `type` not yet implemented in current milestone build | `LAYER_TYPE_UNSUPPORTED` |
| `theme` not yet implemented in current milestone build (M1 rejects non-`editorial-dark`) | `THEME_UNSUPPORTED` |
| `tiles.basemap` PMTiles not yet implemented in current milestone build (M1 rejects `tiles.basemap`) | `BASEMAP_UNSUPPORTED` |
| All other structural, type, unknown-key, `FiniteNumber`, `HexColor`, `SlugId`, `URI scheme`, `min(1)`, `width <= 0`, `end < start`, `durationSeconds <= 0` or `> 120` failures | `SCHEMA_INVALID` |

**Exact cascade-suppression rules (exhaustive):**

1. `SCHEMA_VERSION_UNSUPPORTED` halts all further validation immediately.
2. Invalid `canvas.durationSeconds` (`<= 0`, `> 120`, non-finite) or invalid `canvas.fps` (`SCHEMA_INVALID`) suppresses `DURATION_TOO_SHORT`, `TIME_OUT_OF_RANGE`, and `TRACE_DRAW_DURATION_EXCEEDS_WINDOW`; `DURATION_TOO_SHORT` suppresses `TIME_OUT_OF_RANGE` and `TRACE_DRAW_DURATION_EXCEEDS_WINDOW`.
3. Empty `camera.keyframes` (`SCHEMA_INVALID`) suppresses `CAMERA_MISSING_T0` and `CAMERA_TIME_ORDER` (and skips keyframe checks without throwing); `TIME_OUT_OF_RANGE` on `camera.keyframes[0].t` suppresses `CAMERA_MISSING_T0`.
4. `INSET_FRAME_OVERFLOW` suppresses `INSET_FRAME_TOO_SMALL`, `CAMERA_ZOOM_OUT_OF_RANGE`, and `FIT_PADDING_EXCEEDS_VIEWPORT` on that inset.
5. `INSET_FRAME_TOO_SMALL` suppresses `CAMERA_ZOOM_OUT_OF_RANGE` and `FIT_PADDING_EXCEEDS_VIEWPORT` on that inset.
6. `REGION_UNKNOWN`, `REGION_AMBIGUOUS`, or `REGION_ADMIN_LEVEL_UNSUPPORTED` on any region in a `look.fit` suppresses `FIT_EMPTY`, `FIT_ANTIMERIDIAN`, and `FIT_PADDING_EXCEEDS_VIEWPORT` for that `fit`.
7. `LAYER_TYPE_UNSUPPORTED` on `layers[i]` suppresses all other validation codes under `layers[i]` (time window, `drawDuration`, frame, zoom, region resolution, fit, and `GEOJSON_INVALID`).

On any fading layer (`regionHighlight`, `trace`, `callout`, `inset`), visibility and fade ramps follow §5.2 (half-open `[start, end)` when `end < durationSeconds`, closed `[start, durationSeconds]` when `end === durationSeconds`, zero-width windows always `opacity = 0`, proportional fade scaling when `fadeIn + fadeOut > end - start`). Milestone 1–2 builds validate against this full schema and reject unimplemented layer types with `LAYER_TYPE_UNSUPPORTED` (see §10).

### 6.2 Canvas presets

| Preset | Pixels | Default `look.fit.padding` (T / R / B / L) | Fit area | Fit center | Use |
| --- | --- | --- | --- | --- | --- |
| `9:16` | 1080 × 1920 | 220 / 80 / 280 / 80 | 920 × 1420 | (540, 930) | Vertical short-form (default editorial target) |
| `16:9` | 1920 × 1080 | 96 / 144 / 144 / 144 | 1632 × 840 | (960, 516) | Landscape / YouTube / timeline inserts |

v0 does not support arbitrary pixel sizes. Device pixel ratio for capture is `1` at the preset size (one CSS pixel = one output pixel). Default fit padding leaves safe-area room for titles at the top and captions at the bottom (see [`docs/editorial-visual-spec.md`](editorial-visual-spec.md#3-safe-areas-and-attribution)).

`background: "transparent"` is for overlay clips. When `tiles` / `tiles.basemap` is omitted on a transparent canvas, no basemap is drawn—only the authored layers (highlights, optional dim mask, traces, callouts, insets) composite onto transparent black, with no OSM attribution badge (§11.3). If `tiles.basemap` is supplied on a transparent canvas, that local PMTiles basemap renders with transparent canvas background and automatic `© OpenStreetMap` attribution. Overlay output uses a codec with alpha (see §8).

### 6.3 Editorial themes

Themes are named MapLibre styles plus overlay tokens (highlight fill, dim color, trace stroke, callout typography, inset chrome, attribution plate). Concrete sRGB palettes, local Noto Sans typography (`500`/`600`/`700`), screen-space widths, stacking order, safe areas, attribution badge placement, and visual QA criteria are locked in [`docs/editorial-visual-spec.md`](editorial-visual-spec.md).

| Theme id | Intent | Milestone |
| --- | --- | --- |
| `editorial-dark` | Dark land, restrained water, gold trace, light labels. Night / news desk. | Milestone 1 |
| `editorial-light` | Warm paper land, muted water, plum trace, dark labels. Default Vox-like explainer. | Milestone 2 |
| `caspian-night` | Deep teal dark editorial, stronger copper region fills (`0.54` opacity), CaspianReport-like. | Milestone 2 |

v0 ships these three and requires `theme` on every scene (including transparent overlays so overlay defaults remain deterministic). Custom MapLibre style JSON is a post-v0 escape hatch.

Basemap styling follows the locked two-tier model (§11.2): a quiet bundled Natural Earth 1:10m editorial basemap by default (public domain, zero downloads, no OSM badge) or an optional local Protomaps PMTiles archive (`tiles.basemap`, automatically burning in the `© OpenStreetMap` badge per §7.2 and [`docs/editorial-visual-spec.md`](editorial-visual-spec.md#3-safe-areas-and-attribution)). Highlight, dim, trace, callout, and inset layers sit **above** the basemap and carry the editorial story.

### 6.4 Camera keyframes

- At least one keyframe. Times must be strictly increasing (`CAMERA_TIME_ORDER`) and lie in `[0, durationSeconds]` (`TIME_OUT_OF_RANGE`).
- The first keyframe must be at `t = 0`. If it is not, validation fails (`CAMERA_MISSING_T0`) so the opening frame is defined.
- Between keyframes, the clock interpolates using the §5.2 scale-weighted Web Mercator `(x, y)` equation, `zoom`, shortest-arc `bearing` normalized to `(-180, 180]`, and `pitch` with the destination keyframe’s easing (default `easeInOut`, using the §5.2 cubic formulas), then projects back to `[lng, lat]`. After the last keyframe (including single-keyframe scenes with only `t = 0`), the final resolved camera pose holds constant through `durationSeconds`.

#### Viewport minimum zoom and constrained camera poses

With `renderWorldCopies: true` pinned (§5.3), MapLibre GL JS `5.24.2` uses a `512 px` base Web Mercator world at `zoom = 0` and clamps zoom upward solely by viewport height so the world height (`512 * 2^zoom`) never shrinks below `heightPx`:

```ts
viewportMinZoom(heightPx) = Math.max(0, Math.log2(heightPx / 512))
```

- On `9:16` (`1080 × 1920`), `viewportMinZoom(1920) = log2(1920 / 512) ≈ 1.90689` (`~1.907`).
- On `16:9` (`1920 × 1080`), `viewportMinZoom(1080) = log2(1080 / 512) ≈ 1.07682` (`~1.077`).
- On any inset with `heightPx <= 512` (such as the §6.9 `411 × 423` inset), `viewportMinZoom(heightPx) = 0`.

To guarantee `ClockCore` and the MapLibre driver always agree on constrained camera poses across all bearings and pitches:

1. **Validation (`CAMERA_ZOOM_OUT_OF_RANGE`):** Any explicit camera `zoom` (on a main keyframe or inset `look`) or `look.fit.maxZoom` outside `[viewportMinZoom(targetHeightPx), 22]` fails validation deterministically with `CAMERA_ZOOM_OUT_OF_RANGE` (enforced for all poses regardless of `bearing` or `pitch`).
2. **Fit clamping in `core`:** When resolving `look.fit`, `core` clamps the computed zoom to `[viewportMinZoom(targetHeightPx), Math.min(maxZoom ?? 22, 22)]`.
3. **Vertical Mercator center clamping & bearing normalization in `core`:** Across **all** poses (including non-zero `bearing` and `pitch`), `core` clamps the camera center’s normalized Mercator `y` coordinate to `[halfViewportWorldY, 1 - halfViewportWorldY]` where `halfViewportWorldY = (targetHeightPx / 2) / (512 * 2^zoom)` (corresponding to MapLibre’s ±85.05112878° viewport edge clamp), and normalizes `bearing` to `(-180, 180]` via `normalizeBearing` (§5.2). Both static poses (e.g. `bearing: 270` → `-90`) and cross-`±180°` interpolations (e.g. `170 → -170` with `easing: "linear"` at `u = 0.75` gives `s = 0.75` → `-175`; default `easing: "easeInOut"` gives `s = 0.9375` → `-171.25`) therefore match MapLibre’s wrapped bearing representation.
4. **Driver pose verification (`CAMERA_POSE_MISMATCH`):** After `map.jumpTo(pose)` and before PNG capture, the driver reads back `map.getCenter()`, `map.getZoom()`, `map.getBearing()`, and `map.getPitch()` and verifies agreement with `state` within tight tolerances:
   - `|appliedZoom - expectedZoom| <= 1e-4`
   - Shortest angular bearing difference: `angularDiff(appliedBearing, expectedBearing) <= 1e-3°`, where `angularDiff(a, b) = Math.abs((((a - b + 180) % 360) + 360) % 360 - 180)`
   - `|appliedPitch - expectedPitch| <= 1e-3°`
   - Projected screen-space center error `<= 0.5 px`
   Any divergence beyond tolerance aborts capture with `CAMERA_POSE_MISMATCH` (reporting requested vs applied pose) rather than capturing a silently shifted frame.

#### Viewport-aware `look.fit` math and padding validation

`look.fit` is resolved **once** at validate/resolve time in **pure Node/TS** (`@terrastudio/core`, never launching Chromium and never deserializing full TopoJSON polygon arcs). Every `look.fit` is resolved against its **owning map instance’s integer pixel viewport (`widthPx × heightPx`)**:

- Main camera keyframes fit against the scene’s canvas preset (`1080 × 1920` for `9:16`, `1920 × 1080` for `16:9`).
- Each inset’s `look.fit` fits against that inset’s integer pixel viewport `(right - left) × (bottom - top)` (§6.8)—never against the full main canvas.

Resolution, antimeridian rejection, and padding validation:

- **Antimeridian rejection (`FIT_ANTIMERIDIAN`):** v0 explicitly **rejects** antimeridian crossings and wide global spans in `look.fit`. If any resolved region has `crossesAntimeridian: true` in `@terrastudio/data`’s metadata index (e.g. `US`, `RU`, `FJ`, `NZ`, `KI` in NE 1:10m Admin-0 `5.1.1`) or if the union of resolved region bounding boxes spans `> 180°` of longitude—including non-crossing wide region pairs such as `["BR", "JP"]` (~228°)—`validate` fails deterministically with **`FIT_ANTIMERIDIAN`** (hint: author an explicit `{ center, zoom }` camera pose in v0). Explicit camera centers (e.g. `179 → -179`) interpolate linearly in planar normalized Web Mercator `[0, 1]` without wrapping across `±180°`.
- If `padding` is omitted, apply the viewport default: `220/80/280/80` (TRBL) for main `9:16`, `96/144/144/144` for main `16:9`, or `24/24/24/24` for insets. A scalar `padding` sets all four edges equally.
- Compute available fit dimensions:
  - `availW = widthPx - (padding.left + padding.right)`
  - `availH = heightPx - (padding.top + padding.bottom)`
- If `availW <= 0` or `availH <= 0` (`padding.left + padding.right >= widthPx` or `padding.top + padding.bottom >= heightPx`), validation fails with **`FIT_PADDING_EXCEEDS_VIEWPORT`**.
- **Union bbox & rotation (single method):** Read each resolved region’s precomputed `[minLng, minLat, maxLng, maxLat]` bounding box from `@terrastudio/data`’s metadata index, union them into a Web Mercator bounding box `[minX, maxX] × [minY, maxY]` with center `(cx, cy)`, and—when `bearing !== 0`—rotate those **4 union bbox corners** by `-bearing` around `(cx, cy)` to obtain the rotated extent `(spanX, spanY)`.
  - Zoom: `zoomX = spanX > 0 ? Math.log2(availW / (512 * spanX)) : Infinity`, `zoomY = spanY > 0 ? Math.log2(availH / (512 * spanY)) : Infinity`, `zoom = Math.max(viewportMinZoom(heightPx), Math.min(zoomX, zoomY, maxZoom ?? 22, 22))`.
  - Asymmetric padding center offset: shift the camera center from `(cx, cy)` by `(-dxPx, -dyPx) / (512 * 2^zoom)` (rotated by `bearing` when non-zero), where `dxPx = (padding.left - padding.right) / 2` and `dyPx = (padding.top - padding.bottom) / 2`, so the fitted subject centers inside the padded fit rectangle (e.g. `(540, 930)` on `9:16`). Apply vertical Mercator center clamping and bearing normalization, then store the resolved `{ center, zoom, bearing, pitch }` so `seek` never re-queries geometry.

v0 camera motion is 2D editorial: `pitch` defaults to `0`. Non-zero pitch is accepted by the schema so scenes do not need a version bump later, but emits warning `PITCH_EXPERIMENTAL`. In addition, if a tilted pose (`pitch > 0`) projects its frustum beyond Web Mercator world bounds (`|lat| > 85.051129°`, which can expose a blank top strip), `validate` emits deterministic warning `CAMERA_HORIZON_EXCEEDS_WORLD`.

### 6.5 Region highlights with dimmed surroundings

A `regionHighlight` layer:

1. Resolves each region ref to a polygon / multipolygon and **deduplicates** resolved features within the layer so duplicate refs (e.g. an ISO code and its alias) never double-paint fill opacity.
2. Draws fill + `2.5 px` outline (round joins) on the named regions using theme defaults from [`docs/editorial-visual-spec.md`](editorial-visual-spec.md) unless overridden (including an explicit opacity of `0`).
3. When the optional `dim` object is supplied, dims everything outside the selected regions with a world-covering mask (world polygon with region holes, default opacity `0.55`). When `dim` is omitted, no dim veil is drawn. Dim, fill, and stroke opacity multiply by the shared §5.2 `fadeIn` / `fadeOut` ramp inside `window`.

Multiple highlight layers may overlap in time; later layers in `layers` paint above earlier ones. Note that two overlapping `regionHighlight` layers with `dim` enabled will compound their dim masks in painter’s order; authors wanting multiple simultaneous highlighted regions under one dim mask should list them in a single `regionHighlight.regions` array. Duplicate layer `id`s fail validation (`DUPLICATE_LAYER_ID`).

### 6.6 Animated route and border traces

A `trace` layer is active across its §5.2 visibility window (`[start, end)` when `end < durationSeconds`, `[start, durationSeconds]` when `end === durationSeconds`, never active when `start === end`) and grows from 0% to 100% of total line length over `drawDuration` seconds starting at `window.start` (defaulting to `window.end - window.start`, default easing `"linear"`).

**Validation and edge-case contract:**

- **Bounded `drawDuration`:** If `drawDuration` is specified, validation requires `drawDuration <= window.end - window.start`. Exceeding the window (e.g. `drawDuration: 8` in a `3–10 s` window) fails validation with **`TRACE_DRAW_DURATION_EXCEEDS_WINDOW`**. Because `window.end <= durationSeconds`, this guarantees `window.start + drawDuration <= window.end <= durationSeconds` so `--keyframes` never requests an out-of-range snapshot timestamp.
- **Outside active window (or zero-width window `start === end`):** The trace is hidden (`visible: false`, `progress: 0`, `opacity: 0`, empty geometry). In particular, when `end < durationSeconds` (half-open `[start, end)`), a trace whose `drawDuration` equals `end - start` (e.g. `window: [3, 6)` with default `drawDuration: 3` in a 10 s scene) is hidden (`visible: false`, `progress: 0`, `opacity: 0`) at `t = 6.0`, even when `--keyframes` samples `window.end`; authors wanting a visible hold at 100% set `drawDuration < end - start` (or run `end` to `durationSeconds`). Seeking outside `[0, durationSeconds]` fails with `TIME_OUT_OF_RANGE`.
- **Inside active window:**
  - Let `d = drawDuration ?? (window.end - window.start)`.
  - If `d === 0`: `progress = 1` across the active window (instant full reveal, no division by zero).
  - If `d > 0`: `u = clamp((t - window.start) / d, 0, 1)` and `progress = easingFn(u)`. At `progress === 0` (e.g. `t === window.start`), emit empty geometry so no stray starting dot appears.
  - For `t >= window.start + d` inside the active window, the completed trace holds at `progress = 1`.
  - Opacity follows the shared §5.2 window rule with `fadeIn = 0` and `fadeOut = layer.fadeOut` (default `0`). `fadeOut` fades stroke opacity without retracting the drawn path.

Progress is evaluated in `ClockCore` by slicing the resolved `LineString` / `MultiLineString` geometry at cumulative length—rather than relying on MapLibre’s `line-progress` / `line-gradient`—so sequential multi-ring tracing works deterministically, composes with dashed strokes, and stays unit-testable without WebGL.

| `source.kind` | Geometry |
| --- | --- |
| `regionBorder` | Exterior rings of the resolved region (holes optional; default exterior only) |
| `route` | Author-supplied `[lng, lat][]` polyline |
| `geojson` | Local file resolved relative to the scene file’s directory (`LineString` or `MultiLineString`; URI schemes rejected; missing/invalid file or geometry fails with `GEOJSON_INVALID`) |

Multi-part borders trace in a deterministic ring order (dataset order, then ring order), with no connecting stroke across disjoint rings. Each ring traces in sequence, with timing split proportional to length.

### 6.7 Callout pins

A `callout` is a pin at a lng/lat or at a region’s precomputed interior `labelPoint` or `centroid`, plus a title and optional subtitle. Both `labelPoint` (Natural Earth `LABEL_X`/`LABEL_Y` verified point-in-polygon at `@terrastudio/data` build time, falling back to the largest polygon’s pole of inaccessibility) and `centroid` (area centroid of the largest polygon, falling back to pole of inaccessibility if outside) are guaranteed to lie inside the resolved feature polygon (§7.1, §11.6). Placement is screen-relative to the pin, and visibility animates with the shared §5.2 `fadeIn` / `fadeOut` ramp inside `window`. v0 callouts are HTML/SVG overlays positioned by projecting lng/lat through the current camera **after** `jumpTo`, so they stay locked to the map without MapLibre marker animation. Pin/card dimensions, local Noto Sans typography, and basemap label suppression for region-anchored callouts are specified in [`docs/editorial-visual-spec.md`](editorial-visual-spec.md#2-typography-and-overlays).

Collision avoidance and leader-line routing are post-v0. Authors pick `placement` explicitly.

### 6.8 Insets (v0 scope)

v0 insets are intentionally narrow:

**In scope**

- One or more inset maps, each a second MapLibre instance in a framed rectangle.
- `frame` in normalized canvas coordinates (`0 <= x`, `0 <= y`, `x + width <= 1`, `y + height <= 1`; violation fails with `INSET_FRAME_OVERFLOW`).
- **Integer pixel viewport (edge-rounding contract):** For canvas `W × H` (`1080 × 1920` or `1920 × 1080`), convert `frame` to exact integer pixel bounds by rounding each edge separately:

  ```text
  left   = Math.round(frame.x * W)
  right  = Math.round((frame.x + frame.width) * W)
  top    = Math.round(frame.y * H)
  bottom = Math.round((frame.y + frame.height) * H)
  widthPx  = right - left
  heightPx = bottom - top
  ```

  This guarantees `0 <= left <= right <= W`, `0 <= top <= bottom <= H` (zero 1 px overflow when `x + width === 1`, and shared seams for adjacent insets). Validation requires `widthPx >= 1` and `heightPx >= 1`; otherwise validation fails with **`INSET_FRAME_TOO_SMALL`**. These exact integer bounds drive `look.fit` resolution (§6.4, default `24 px` padding each side, validated by `FIT_PADDING_EXCEEDS_VIEWPORT`), `viewportMinZoom(heightPx)` checks (`CAMERA_ZOOM_OUT_OF_RANGE`), MapLibre container sizing, and compositing.
- Static `look` (explicit camera or viewport-aware `fit`).
- Optional region highlights (parent theme fill + outline, no dim veil) and static (100% drawn) traces inside the inset, using the same resolvers. Inset trace `id`s are scoped per inset (unique within that inset’s `traces` array; duplicates fail `DUPLICATE_LAYER_ID`).
- Visibility window with `fadeIn` / `fadeOut` (default `0.3` / `0.3` s), fading map, chrome, and shadow together.

**Out of scope for v0**

- Animated inset cameras.
- Insets of insets.
- Inset-specific themes.
- Picture-in-picture of live video.

Each inset settles independently (including required-resource failure and applied-pose checks). The main frame is captured only when the main map **and** every visible inset have settled.

### 6.9 Worked example: 10-second 9:16 scene

A vertical short using the zero-config bundled Natural Earth 1:10m editorial basemap (`editorial-dark`, `9:16`): establish the eastern Mediterranean, fit to the **Cyprus** Admin-0 feature (`CY` / `CYP`), dim the surroundings, trace its Admin-0 exterior border, pin its interior label point, then hold a lower-left inset while the main camera eases out.

> **Natural Earth 1:10m Admin-0 `5.1.1` geography note:** Natural Earth Admin-0 is de facto and splits the island of Cyprus into five separate Admin-0 features: `CYP` (Republic of Cyprus, `ISO_A2: "CY"`), `CYN` (N. Cyprus), `CNM` (Cyprus U.N. Buffer Zone), `WSB` (Akrotiri), and `ESB` (Dhekelia). Consequently, `CY` (`CYP`) resolves to the Republic of Cyprus feature whose exterior rings include inland boundaries (not solely the island’s outer coastline), and a Nicosia coordinate such as `[33.3823, 35.1856]` falls outside the `CYP` polygon. This example therefore traces `trace-cy-border` (the `CY` Admin-0 exterior) and anchors `pin-cyprus` at `{ "region": "CY", "at": "labelPoint" }` (verified inside `CYP`). Authors targeting the entire geographic island across all five de facto features can pass `["CYP", "CYN", "CNM", "WSB", "ESB"]`.

```json
{
  "schemaVersion": "0.1",
  "id": "cyprus-eastern-med-10s",
  "title": "Cyprus in the eastern Mediterranean",
  "canvas": {
    "preset": "9:16",
    "fps": 30,
    "durationSeconds": 10,
    "background": "theme"
  },
  "theme": "editorial-dark",
  "camera": {
    "keyframes": [
      {
        "t": 0,
        "look": {
          "center": [33.0, 34.8],
          "zoom": 5.4,
          "bearing": 0,
          "pitch": 0
        }
      },
      {
        "t": 2.5,
        "easing": "easeInOut",
        "look": {
          "fit": {
            "regions": ["CY"],
            "padding": { "top": 220, "right": 80, "bottom": 280, "left": 80 },
            "maxZoom": 8.5
          }
        }
      },
      {
        "t": 7.0,
        "easing": "easeInOut",
        "look": {
          "fit": {
            "regions": ["CY"],
            "padding": { "top": 220, "right": 80, "bottom": 280, "left": 80 },
            "maxZoom": 8.5
          }
        }
      },
      {
        "t": 10.0,
        "easing": "easeInOut",
        "look": {
          "center": [33.4, 34.9],
          "zoom": 6.2,
          "bearing": 0,
          "pitch": 0
        }
      }
    ]
  },
  "layers": [
    {
      "type": "regionHighlight",
      "id": "highlight-cy",
      "regions": ["CY"],
      "window": { "start": 2.2, "end": 10.0 },
      "dim": { "opacity": 0.58 },
      "fill": { "opacity": 0.35 },
      "stroke": { "width": 2.5 },
      "fadeIn": 0.45,
      "fadeOut": 0.0
    },
    {
      "type": "trace",
      "id": "trace-cy-border",
      "window": { "start": 3.0, "end": 10.0 },
      "drawDuration": 2.5,
      "easing": "easeInOut",
      "source": { "kind": "regionBorder", "region": "CY" },
      "stroke": { "width": 3.5 }
    },
    {
      "type": "callout",
      "id": "pin-cyprus",
      "window": { "start": 5.2, "end": 9.4 },
      "anchor": { "region": "CY", "at": "labelPoint" },
      "title": "Cyprus",
      "subtitle": "Eastern Mediterranean",
      "placement": "above"
    },
    {
      "type": "inset",
      "id": "inset-cy",
      "window": { "start": 6.8, "end": 10.0 },
      "frame": { "x": 0.08, "y": 0.62, "width": 0.38, "height": 0.22 },
      "look": {
        "fit": {
          "regions": ["Cyprus"],
          "padding": 24,
          "maxZoom": 9
        }
      },
      "regions": ["Cyprus"]
    }
  ]
}
```

Because `tiles` is omitted on a `"theme"` canvas, this scene renders on the bundled Natural Earth 1:10m editorial basemap with zero downloads and no OSM attribution badge. To add city-scale detail from a local Protomaps archive, include `"tiles": { "basemap": "cache:eastern-med" }` (resolved under `TERRASTUDIO_CACHE_DIR`) or a relative path such as `"tiles": { "basemap": "./basemap.pmtiles" }` (resolved relative to the scene file); TerraStudio then automatically burns in the `© OpenStreetMap` badge (§7.2).

The lower-left inset `(0.08, 0.62, 0.38, 0.22)` on `1080 × 1920` resolves via §6.8 edge rounding to `[86, 497) × [1190, 1613)` (**411 × 423 px**), fitting `"Cyprus"` into its **363 × 375 px** inner area after `24 px` padding per side.

Beat sheet the clock must realize (matching [`docs/editorial-visual-spec.md`](editorial-visual-spec.md#5-reference-sequence)):

| Time | Picture (at 30 fps) |
| --- | --- |
| 0.0 s | Eastern Mediterranean at zoom `5.4`, clean base (no highlight) |
| 2.2–2.65 s | `highlight-cy` fades in over `0.45 s` (ramp is `2/3` at `2.5 s`); at full strength `dim` is `0.58` and `fill` is `0.35` |
| 2.5 s | Camera arrives on the `CY` fit (portrait safe area `220/80/280/80`, `maxZoom: 8.5`) |
| 3.0–5.5 s | `trace-cy-border` draws `0% → 100%` with `easeInOut` (`50%` cumulative length at `4.25 s`), then holds through `10.0 s` (`fadeOut: 0`) |
| 5.2–5.4 s | `pin-cyprus` fades in above the verified interior `CY` label point (**Cyprus** / **Eastern Mediterranean**); fades out `9.2–9.4 s` |
| 6.8–7.1 s | `inset-cy` fades in over default `fadeIn: 0.3 s` in `[86, 497) × [1190, 1613)`; at `7.0 s` inset opacity is `2/3` and main camera begins its 3 s pullback |
| 9.5 s | Callout is gone (`0`); highlight, trace, and inset hold at full strength |
| 9.7–10.0 s | `inset-cy` fades out over default `fadeOut: 0.3 s` |
| 9.966… s | Last encoded frame (`i = 299`, `t = 299/30`): `inset-cy` is at `1/9` opacity; highlight and trace hold at `1` |
| 10.0 s | End pose (`seek(10)` for snapshot QA, not an encoded frame): `inset-cy` has faded to `0`; highlight and trace hold at `1` (`fadeOut: 0`) |

`validate` must resolve `"CY"` (highlight/trace/callout) and `"Cyprus"` (inset) to the same Natural Earth feature (`CYP`). `snapshot --at 0,2.5,5.5,7,9.5,10` is a quick QA set for this scene (`t = 10` inspects the end pose; it is not an encoded frame), while `--keyframes` captures all camera keys, layer edges, trace completion, the last encoded frame (`9.967`), and `10.000`.

---

## 7. Geometry resolution and tiles

### 7.1 Geopolitical geometry resolution

**Dataset (v0):** Natural Earth 1:10m Admin-0 Countries (`natural-earth-10m-admin-0@5.1.1`), public domain, stored in `@terrastudio/data` as compact **TopoJSON** paired with a prebuilt lightweight metadata index (`ISO_A2`, `ISO_A3`, `_eh` filled codes, `ADM0_A3`, canonical names, aliases, precomputed `[minLng, minLat, maxLng, maxLat]` bounding boxes, `crossesAntimeridian` boolean flags, and precomputed interior `labelPoint` / `centroid` coordinates; see §11.6). `validate` records the dataset version in its `--json` output.

**Interior anchor contract (`labelPoint` and `centroid`):**

- **`labelPoint`:** Sourced from Natural Earth `5.1.1` `LABEL_X` / `LABEL_Y`, verified by a **point-in-polygon assertion** for every feature during the `@terrastudio/data` build step. If `LABEL_X`/`LABEL_Y` is missing or falls outside the feature’s polygons, the build step substitutes the **pole of inaccessibility** (`polylabel`) of the feature’s largest polygon (by planar Mercator area) and asserts it lies strictly inside the polygon (failing the data build otherwise).
- **`centroid`:** Planar area centroid of the feature’s largest polygon, verified point-in-polygon during the `@terrastudio/data` build step; if a concave polygon’s area centroid falls outside the polygon, the build replaces it with that polygon’s pole of inaccessibility.

Admin-1 (states, provinces) is **Milestone 2+**. v0 region refs that need admin-1 fail with `REGION_ADMIN_LEVEL_UNSUPPORTED` rather than guessing.

**Resolution order** for a region ref:

1. ISO 3166-1 alpha-2 (`CY`, `US`)
2. ISO 3166-1 alpha-3 (`CYP`, `USA`)
3. Natural Earth `ADM0_A3` (covers features ISO leaves blank, e.g. some disputed areas — expose these only through explicit codes, never through fuzzy match)
4. Exact alias table: English short name, official name, and a maintained alias list (`USA`, `United States`, `United States of America`)
5. Fail

**Known Natural Earth traps the resolver must handle explicitly:**

- `iso_a2` / `iso_a3` are `-99` for some features, including France and Norway in the stock Admin-0 file. Use the `_eh` / filled code fields (or an equivalent patched table) so `FR` and `NO` resolve.
- Disputed territories and de facto boundaries: Natural Earth Admin-0 is **de facto**. Document this in user-facing output. Do not silently substitute a point-of-view file. A later `worldview` scene field may select a POV variant; v0 uses the default Admin-0 file only.
- Multi-feature islands and non-ISO territories: Cyprus is split across five Admin-0 features (`CYP`, `CYN`, `CNM`, `WSB`, `ESB`; see §6.9), and features such as Kosovo, Northern Cyprus, and Somaliland are resolvable by Natural Earth `ADM0_A3` or alias, not by a guessed ISO code.

**Matching rules:**

- Case-insensitive for ISO codes and aliases.
- No fuzzy / edit-distance matching. `"Cyrpus"` fails.
- Ambiguous alias → `REGION_AMBIGUOUS` with the candidate codes.
- Unknown → `REGION_UNKNOWN` with the path in the scene.

**Deterministic validation, CLI, and runtime errors** (stable `code` strings):

| Code | When |
| --- | --- |
| `USAGE_INVALID` | Invalid CLI flags, missing required arguments, invalid `--gl` / `--codec` / `--port` / `--settle-timeout` (`< 1` or `> 2147483647`) value, disallowed flags on a command (e.g. render-only `--codec`, `--frames-dir`, `--ffmpeg` on `snapshot`), or non-numeric `--at` timestamp (exit `2`) |
| `SCENE_READ_FAILED` | Scene file cannot be opened or read from disk |
| `SCENE_JSON_INVALID` | Scene file is not valid JSON |
| `SCHEMA_VERSION_UNSUPPORTED` | `schemaVersion` present and not `"0.1"` (halts all further validation; missing `schemaVersion` emits `SCHEMA_INVALID`) |
| `SCHEMA_INVALID` | Zod structural, type, unknown-key, `FiniteNumber`, `HexColor`, `SlugId`, URI-scheme, `min(1)`, `width <= 0`, `end < start`, or `durationSeconds <= 0` / `> 120` failure; includes `path` |
| `DURATION_TOO_SHORT` | `Math.round(canvas.durationSeconds * canvas.fps) < 1` (0-frame scene) |
| `CAMERA_MISSING_T0` | No keyframe at `t = 0` |
| `CAMERA_TIME_ORDER` | Keyframe times not strictly increasing |
| `CAMERA_ZOOM_OUT_OF_RANGE` | Explicit `zoom` or `fit.maxZoom` outside `[viewportMinZoom(heightPx), 22]` |
| `CAMERA_POSE_MISMATCH` | Applied MapLibre camera after `jumpTo` diverges from `ClockCore` pose beyond §6.4 tolerance |
| `TIME_OUT_OF_RANGE` | Keyframe, layer window, `seek(t)`, or CLI `--at` timestamp outside `[0, durationSeconds]` |
| `TRACE_DRAW_DURATION_EXCEEDS_WINDOW` | `trace.drawDuration > window.end - window.start` |
| `LAYER_TYPE_UNSUPPORTED` | Valid v0 layer type not enabled in the active milestone build (reachable via `validateScene` `supportedLayerTypes` option; all v0 types enabled in M3/M4) |
| `THEME_UNSUPPORTED` | Valid v0 theme not enabled in the active milestone build (reachable via `validateScene` `supportedThemes` option; all 3 themes enabled in M2–M4) |
| `BASEMAP_UNSUPPORTED` | Valid v0 `tiles.basemap` PMTiles not enabled in the active milestone build (reachable via `validateScene` `allowExternalBasemap: false`; enabled in M3/M4) |
| `REGION_UNKNOWN` | No feature for the ref |
| `REGION_AMBIGUOUS` | Alias maps to more than one feature |
| `REGION_ADMIN_LEVEL_UNSUPPORTED` | Admin-1 requested in v0 |
| `FIT_EMPTY` | Fit regions produced an empty bounds |
| `FIT_ANTIMERIDIAN` | Fit region crosses ±180° (`crossesAntimeridian: true`) or union bbox spans `> 180°` longitude |
| `FIT_PADDING_EXCEEDS_VIEWPORT` | Opposing fit padding sum leaves zero or negative fit area in target viewport (main canvas or inset) |
| `TILESET_MISSING` | Referenced `tiles.basemap` archive or required local glyphs/sprites/fonts not found on disk |
| `TILESET_UNREADABLE` | Local PMTiles header / magic invalid, unreadable, or archive truncated (directory, metadata, or tile-data offset + length exceeds file size) |
| `TILESET_COVERAGE_INCOMPLETE` | Local PMTiles archive header bounds do not cover a sampled viewport bbox, or `header.minZoom > sampleZoom` (overzoom above `header.maxZoom` is allowed) |
| `DUPLICATE_LAYER_ID` | Two top-level layers share an `id`, or two traces inside the same inset share an `id` |
| `INSET_FRAME_OVERFLOW` | Normalized inset rectangle leaves `[0, 1]` canvas bounds (`x < 0`, `y < 0`, `x + width > 1`, or `y + height > 1`) |
| `INSET_FRAME_TOO_SMALL` | Edge-rounded inset pixel viewport has `widthPx < 1` or `heightPx < 1` |
| `GEOJSON_INVALID` | Trace geojson missing, unreadable, or wrong geometry type |
| `SNAPSHOT_FILENAME_COLLISION` | Two distinct explicit `--at` timestamps format to the same 3-decimal filename (`<id>@t<seconds>.png`) |
| `RESOURCE_LOAD_FAILED` | Required tile, glyph, sprite, local font, GeoJSON asset, WebGL init (`--gl gpu`) or unexpected `webglcontextlost` (e.g. exceeding Chromium’s ~15 simultaneous visible inset context limit), or disallowed external request failed before or during settle |
| `SETTLE_TIMEOUT` | Map or visible inset did not settle before capture (with zero resource errors) |
| `FFMPEG_MISSING` | Configured or system `ffmpeg` binary not found when running `render` |
| `FFMPEG_FAILED` | `ffmpeg` exited non-zero or lacks a required encoder (`libx264` / `prores_ks`) |
| `OUTPUT_WRITE_FAILED` | Failed to create output directory, bind the requested `preview` port (`EADDRINUSE`/`EACCES`), or write PNG, `snapshot.json`, extract, or video output |
| `PITCH_EXPERIMENTAL` | Warning: non-zero pitch in v0 |
| `CAMERA_HORIZON_EXCEEDS_WORLD` | Warning: tilted camera (`pitch > 0`) projects top frustum edge beyond Web Mercator world bounds (`\|lat\| > 85.051129°`) |

Every error object:

```json
{
  "code": "REGION_UNKNOWN",
  "path": "layers[0].regions[1]",
  "message": "No Admin-0 feature matches \"Cyrpus\".",
  "hint": "Use an ISO 3166-1 code (CY, CYP) or a known alias (Cyprus)."
}
```

Same scene, same errors, same order (document walk order: `schemaVersion`, schema structure, canvas, camera, layers in array order, region/fit resolution, then tiles), obeying the §6.1 cascade-suppression rules.

### 7.2 Offline basemaps, path resolution, local assets, and licensing

Headless frame-by-frame capture **must not** depend on live public tile CDNs. Flaky networks, rate limits, and style drift produce missing tiles and non-reproducible frames.

**Path and cache-key resolution contract:**

- **Relative filesystem paths** (`tiles.basemap` and `trace.source.path` when `kind: "geojson"`): always resolved **relative to the directory containing the scene file** (never `process.cwd()`), so the same scene validates and renders identically from any working directory. Absolute local paths are also accepted.
- **Cache keys (`tiles.basemap` only):** must use the explicit prefix **`cache:<slug>`** matching `/^cache:[a-zA-Z0-9_-]+$/`, resolved to `${TERRASTUDIO_CACHE_DIR}/<slug>.pmtiles`, where `TERRASTUDIO_CACHE_DIR` defaults to `$XDG_CACHE_HOME/terrastudio` if set or `~/.cache/terrastudio` otherwise.
- **URI schemes disallowed:** any `tiles.basemap` or `geojson.path` containing `://` (e.g. `http://`, `https://`, `pmtiles://`, `file://`) fails `validate` with `SCHEMA_INVALID` (enforcing invariant #5).

**v0 two-tier basemap contract (§11.2, §11.3):**

- **Default (bundled Natural Earth 1:10m editorial basemap):** When `canvas.background === "theme"` and `tiles.basemap` is omitted, TerraStudio renders the bundled Natural Earth 1:10m editorial basemap from `@terrastudio/data` (public domain, zero downloads, no ODbL attribution badge).
- **Optional city-scale upgrade (local Protomaps PMTiles):** When `tiles.basemap` is supplied, it points to a local PMTiles archive served from disk via the loopback capture server (`pmtiles://` protocol inside the capture page). TerraStudio automatically renders the deterministic **`© OpenStreetMap`** badge on every frame (including snapshots, insets, and transparent exports using that source; see [`docs/editorial-visual-spec.md`](editorial-visual-spec.md#3-safe-areas-and-attribution)).
- **PMTiles header integrity and coverage check (`TILESET_UNREADABLE`, `TILESET_COVERAGE_INCOMPLETE`):** `validate` verifies the PMTiles v3 magic/header and checks that `rootDirectory`, `jsonMetadata`, `leafDirectory`, and `tileData` `offset + length` all fit within the file size (rejecting truncated archives upfront with `TILESET_UNREADABLE`). Because PMTiles cannot distinguish an intentionally empty tile from an out-of-extract tile at fetch time, `validate` also evaluates the PMTiles v3 header (`minLon`, `minLat`, `maxLon`, `maxLat`, `minZoom`, `maxZoom`) against a deterministic sample set: **every encoded frame `t = i / fps` (`i = 0 .. frameCount - 1`), plus `t = durationSeconds`, plus each inset’s static viewport**. For every sample, `validate` requires `header.minZoom <= sampleZoom` and `headerBounds ⊇ sampleViewportBbox`. Vector-tile **overzoom** (`sampleZoom > header.maxZoom`, e.g. a Protomaps planet archive with `maxZoom: 15` rendered at camera zoom `16`) is explicitly **allowed**. If any sample falls outside `headerBounds` or below `header.minZoom`, `validate` fails deterministically with **`TILESET_COVERAGE_INCOMPLETE`**.
- **Basemap-free transparent overlay:** When `canvas.background === "transparent"` and `tiles.basemap` is omitted, no basemap is drawn and no OSM attribution badge appears.
- **Local fonts, glyphs, sprites, and overlays:** Pinned local Noto Sans font faces (`500`/`600`/`700`), local MapLibre glyphs, sprites, and Natural Earth Admin-0 TopoJSON live on disk inside `@terrastudio/data`.
- `validate`, `snapshot`, and `render` refuse to proceed if a supplied `tiles.basemap` archive or required local font/glyph/sprite asset is missing (`TILESET_MISSING`), corrupt (`TILESET_UNREADABLE`), or lacks required geographic/minZoom coverage (`TILESET_COVERAGE_INCOMPLETE`).
- Optional `terrastudio cache warm --scene <file>` (Milestone 3) walks the **exact same deterministic sample set** (`t = i / fps` for `i = 0 .. frameCount - 1`, `t = durationSeconds`, and every inset’s static viewport), computes the tile cover for main + insets (clamping requested tile zoom to `header.maxZoom`), and writes a smaller regional extract into `TERRASTUDIO_CACHE_DIR` or a target path. Warm is an optimization; a complete local regional or planet PMTiles archive is sufficient.

**Licensing (must stay visible in docs and in the rendered frame when required):**

- Natural Earth geometry and bundled Natural Earth editorial basemap: public domain.
- OSM-derived vector basemaps (e.g. Protomaps builds): ODbL Produced Work; **© OpenStreetMap** attribution burned onto the map automatically by TerraStudio.
- PMTiles as a format is an open specification; the **bytes inside** carry their own license.

TerraStudio does not scrape tile servers. It reads archives the user (or a documented fetch script) placed on disk.

---

## 8. CLI contract

Binary name (when it exists): `terrastudio`. Until then, this section is the intended interface.

Global flags:

| Flag | Meaning |
| --- | --- |
| `--json` | Structured stdout; human logs on stderr |
| `--quiet` | Errors only |
| `--scene <path>` | Scene file (or positional) |
| `--gl <auto\|gpu\|swiftshader>` | WebGL backend policy (default `auto`; overrides `TERRASTUDIO_GL`; invalid value fails with `USAGE_INVALID`, exit `2`) |

Exit codes: `0` success, `1` validation / settle / encode / I/O failure (`SCENE_READ_FAILED`, `SCENE_JSON_INVALID`, `OUTPUT_WRITE_FAILED`, `FFMPEG_FAILED`, etc.), `2` usage error (`USAGE_INVALID`). When `--json` is passed, **every** failure (including exit `2` `USAGE_INVALID`) writes `{ "ok": false, "errors": [ ... ] }` to stdout so agents always parse one envelope shape.

### 8.1 `validate`

```text
terrastudio validate scene.scene.json --json
```

Loads the scene (`SCENE_READ_FAILED` / `SCENE_JSON_INVALID` on file or JSON parse errors), runs Zod and domain checks, resolves geometry and viewport-aware fit cameras (main + insets), and checks bundled assets plus optional `tiles.basemap` presence, header validity, and coverage on disk. Does **not** launch Chromium.

`basemap.kind` is one of `"bundled-natural-earth" | "pmtiles" | "none"` (`"bundled-natural-earth"` for themed canvases without `tiles.basemap`, `"pmtiles"` when `tiles.basemap` is set, and `"none"` for transparent canvases without `tiles.basemap`).

Success (`--json`):

```json
{
  "ok": true,
  "schemaVersion": "0.1",
  "id": "cyprus-eastern-med-10s",
  "datasetVersion": "natural-earth-10m-admin-0@5.1.1",
  "durationSeconds": 10,
  "fps": 30,
  "frameCount": 300,
  "canvas": { "preset": "9:16", "width": 1080, "height": 1920 },
  "basemap": { "kind": "bundled-natural-earth", "attributionRequired": false },
  "resolvedRegions": [
    { "ref": "CY", "adm0A3": "CYP", "name": "Cyprus" },
    { "ref": "Cyprus", "adm0A3": "CYP", "name": "Cyprus" }
  ],
  "warnings": []
}
```

Failure: `{ "ok": false, "errors": [ ... ] }` and exit `1`.

### 8.2 `snapshot`

```text
terrastudio snapshot scene.scene.json --at 0,2.5,5.5,7,9.5,10 --out ./qa --json
```

Renders still PNGs at the given times (seconds) via Playwright `page.screenshot` (§5.3). Each time is seeked independently (order must not matter). Output files: `qa/<id>@t<seconds>.png`—where `<id>` is slug-validated and `<seconds>` is formatted to fixed 3 decimal places (`t.toFixed(3)`, normalizing `-0.000` to `0.000`, e.g. `cyprus-eastern-med-10s@t2.500.png`, `cyprus-eastern-med-10s@t9.967.png`)—plus `qa/snapshot.json` recording:

- `renderEnv`: `{ "backend": "gpu" | "swiftshader", "renderer": "<UNMASKED_RENDERER_WEBGL>", "chromiumVersion": "<semver>", "maplibreVersion": "5.24.2" }`
- Per-still entries: exact floating-point `timeSeconds`, filename, seeked and applied camera poses, settle duration (ms), and `sha256` of the exact PNG file bytes.

Filesystem write errors creating `--out` or writing PNGs / `snapshot.json` fail with `OUTPUT_WRITE_FAILED` (exit `1`).

**Timestamp validation, flag strictness, and filename collision rules:**

- Render-only flags (`--codec`, `--frames-dir`, `--ffmpeg`) are rejected on `snapshot` with `USAGE_INVALID` (exit `2`).
- Non-numeric or non-finite `--at` values fail with `USAGE_INVALID` (exit `2`).
- Any timestamp outside `[0, durationSeconds]` fails with `TIME_OUT_OF_RANGE` (exit `1`) before launching Chromium.
- Numerically identical `--at` timestamps (e.g. `--at 2.5,2.500`) are deduplicated so each distinct timestamp is captured once.
- If two **distinct** explicit `--at` timestamps format to the **same** 3-decimal filename (e.g. `--at 2.5001,2.5004` both formatting to `cyprus-eastern-med-10s@t2.500.png`), `snapshot` fails before rendering with **`SNAPSHOT_FILENAME_COLLISION`** (exit `1`, reporting the colliding timestamps and formatted filename, with a hint to separate timestamps by at least `0.001 s`).
- **`--keyframes` self-deduplication:** When `--keyframes` expands a scene’s QA set, if two generated timestamps share a 3-decimal filename (e.g. an authored layer edge at `9.9666` and the last encoded frame `299/30 = 9.9666…`, both formatting to `@t9.967.png`), `--keyframes` deduplicates by formatted filename—**preferring the frame-aligned timestamp** (`i / fps`) over non-frame-aligned edges—and records the exact floating-point `timeSeconds` in `qa/snapshot.json`, so a valid scene’s `--keyframes` never fails with `SNAPSHOT_FILENAME_COLLISION`.

**Keyframe snapshot QA workflow** (agents and humans):

1. `validate` the scene.
2. `snapshot` at `t = 0`, every camera keyframe time, every layer window start/end (plus `window.start + drawDuration` for traces—guaranteed `<= window.end <= durationSeconds` by `TRACE_DRAW_DURATION_EXCEEDS_WINDOW`), the last encoded frame `(frameCount - 1) / fps`, and `durationSeconds`.
3. Inspect stills for: correct region, dim mask, trace progress, callout placement, inset frame, attribution, 9:16 crop (see [`docs/editorial-visual-spec.md`](editorial-visual-spec.md#6-visual-qa)).
4. Only then `render`.

`--at` accepts a comma-separated list. `--keyframes` (Milestone 2) expands to the filename-deduplicated QA set above.

### 8.3 `render`

```text
terrastudio render scene.scene.json --out ./out/cyprus.mp4 --json
terrastudio render scene.scene.json --out ./out/cyprus-overlay.mov --json
```

Seeks every frame, settles, and encodes via **system `ffmpeg`** (configurable via `--ffmpeg <path>` or `TERRASTUDIO_FFMPEG`; fails with `FFMPEG_MISSING` if unavailable, `FFMPEG_FAILED` if `ffmpeg` exits non-zero or lacks a required encoder such as `libx264` or `prores_ks`, and `OUTPUT_WRITE_FAILED` if the output path cannot be written). By default, captured PNG frames stream to `ffmpeg` over stdin (`-f image2pipe -vcodec png -i -`) to avoid temporary disk churn; pass `--frames-dir <dir>` to persist `frame-%05d.png` on disk and encode from that directory. Both H.264 MP4 (`libx264`, `-pix_fmt yuv420p`) and ProRes 4444 `.mov` (`prores_ks -profile:v 4 -pix_fmt yuva444p10le`) explicitly convert RGB to limited-range BT.709 and tag matrix, primaries, transfer, and range (`-vf scale=out_color_matrix=bt709:out_range=tv,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv -colorspace bt709 -color_primaries bt709 -color_trc bt709`) so `ffprobe` reports `bt709` for `color_space`, `color_primaries`, and `color_transfer` with `color_range=tv`, preventing BT.601 palette shifts in NLEs. Encoded video writes to a sibling temporary file and atomically renames to `--out` only on success so failures (`SETTLE_TIMEOUT`, `RESOURCE_LOAD_FAILED`, `FFMPEG_FAILED`) never leave partial output or clobber a prior good file.

| Canvas background | Default `--codec` | Container / output | Notes |
| --- | --- | --- | --- |
| `theme` | `h264` | `.mp4` (`yuv420p`, BT.709 / TV range) | Drop into any NLE or compositor |
| `transparent` | `prores4444` | `.mov` (ProRes 4444 alpha, BT.709 / TV range) or `png` sequence directory | Straight-alpha PNGs encoded with alpha for Resolve / Remotion / HyperFrames |

Flags: `--codec <h264|prores4444|png>` overrides the default (`h264` on a `transparent` canvas, or an `--out` extension mismatching `.mp4` for `h264` / `.mov` for `prores4444`, fails with `USAGE_INVALID` exit `2`; for `--codec png`, `--out` is an output directory receiving `frame-%05d.png`). `--settle-timeout <ms>` (positive integer in `[1, 2147483647]`—bounded by Node’s 32-bit signed `setTimeout` maximum—default `30000`, invalid value → `USAGE_INVALID` exit `2`) configures the per-frame settle timeout for `snapshot` and `render`. `cache warm` refuses to overwrite its own source archive (comparing resolved real paths) with `OUTPUT_WRITE_FAILED`. v0 records the exact FFmpeg invocation (when applicable) and `renderEnv` in `--json` output for reproducibility.

Success (`--json`, default stdin pipe):

```json
{
  "ok": true,
  "id": "cyprus-eastern-med-10s",
  "out": "./out/cyprus.mp4",
  "frameCount": 300,
  "fps": 30,
  "width": 1080,
  "height": 1920,
  "durationSeconds": 10,
  "renderEnv": {
    "backend": "gpu",
    "renderer": "ANGLE (Apple, Apple M2 Pro, OpenGL 4.1)",
    "chromiumVersion": "159.0.8154.113",
    "maplibreVersion": "5.24.2"
  },
  "ffmpeg": {
    "bin": "ffmpeg",
    "args": [
      "-y",
      "-f", "image2pipe",
      "-vcodec", "png",
      "-framerate", "30",
      "-i", "-",
      "-vf", "scale=out_color_matrix=bt709:out_range=tv,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      "-colorspace", "bt709",
      "-color_primaries", "bt709",
      "-color_trc", "bt709",
      "./out/cyprus.mp4"
    ]
  },
  "settleMs": { "p50": 0, "p95": 0, "max": 0 }
}
```

Settle numbers are measured, not promised, until Milestone 1 has real hardware data.

### 8.4 Agent-friendly structured output

- `--json` is the agent interface. Stdout is a single JSON object. No progress bars on stdout.
- Progress, if any, goes to stderr as JSON lines: `{ "event": "frame", "i": 12, "t": 0.4 }`.
- Errors always include `code`, `path` when applicable, `message`, and `hint` when a fix is obvious.
- Commands are non-interactive. No prompts. Missing or invalid flags exit `2` with `USAGE_INVALID` (human usage on stderr by default, or `{ "ok": false, "errors": [{ "code": "USAGE_INVALID", ... }] }` on stdout when `--json` is passed).

---

## 9. Minimal local preview (`terrastudio preview`)

```text
terrastudio preview scene.scene.json [--port <n>] [--json] [--quiet]
```

`terrastudio preview` serves a minimal local loopback preview UI and camera coordinate picker (strictly honoring §4 non-goals: it is **not** a timeline editor, and never calls `play`, `flyTo`, or `easeTo`).

- Validates the scene first (failing with the standard `validate` errors and exit `1` if invalid; invalid `--port` outside `0..65535` or disallowed capture flags `--gl`, `--at`, `--keyframes`, `--out`, `--codec`, `--frames-dir`, `--ffmpeg` fail with `USAGE_INVALID` exit `2`; an already-in-use port fails with `OUTPUT_WRITE_FAILED` exit `1`).
- Binds strictly to loopback (`127.0.0.1`, ephemeral port by default or `--port <n>`), enforces a strict `Host` header allowlist (blocking DNS rebinding with HTTP `403`), emits zero CORS headers, and serves only allowlisted static/JSON routes: `GET /` (bare static HTML with zero inline scene strings), `GET /preview.json` (`PreviewSceneConfig`), `GET /frame?t=<seconds>` (`ClockCore.seek(t)` raw `FrameState`), `/driver/preview-page.js`, `/driver/preview-ui.css`, `/vendor/maplibre-gl.{js,css}`, `/assets/...`, and optional `/tiles/basemap.pmtiles`.
- Renders the MapLibre viewport at exact native `width × height` (`1080×1920` or `1920×1080`, `pixelRatio: 1`) scaled to fit via CSS transform, driven strictly through `ClockCore.seek(t)` and `TerraStudioMapDriver`.
- Provides deterministic time scrubbing with keyframe markers, `±1` frame stepping, live hovered / click-picked `[lng, lat]` unprojection (including visible insets), and 1-click copyable JSON keyframe/callout snippets (XSS-safe DOM rendering). Shuts down cleanly on `SIGINT`/`SIGTERM`.
- With `--json`, emits a single frozen `PreviewInfo` JSON object to stdout once listening (and nothing else to stdout afterwards):

```json
{
  "ok": true,
  "id": "cyprus-eastern-med-10s",
  "url": "http://127.0.0.1:4173/",
  "host": "127.0.0.1",
  "port": 4173,
  "preset": "9:16",
  "width": 1080,
  "height": 1920,
  "fps": 30,
  "durationSeconds": 10,
  "frameCount": 300,
  "keyframes": [0, 2.2, 2.5, 3, 5.2, 5.5, 6.8, 7, 9.4, 9.966666666666667, 10]
}
```

---

## 10. Phased milestones

Each milestone is **verifiable**. “Done” means the checks pass, not that the UI looks finished.

### Milestone 1 — Vertical slice

**Goal:** One scene, one theme (`editorial-dark`), camera + highlight, deterministic stills.

**Fixture (`cyprus-m1.scene.json`):** The §6.9 worked example with `camera` and `layers: [highlight-cy]` only (ISO `"CY"`, no `trace`, `callout`, or `inset`).

In:

- npm workspaces monorepo (`@terrastudio/core`, `@terrastudio/driver`, `@terrastudio/cli`, `@terrastudio/data`)
- Full §6.1 Zod schema with `FiniteNumber`, `HexColor`, cascade-suppression rules, `LAYER_TYPE_UNSUPPORTED` for unimplemented layer types (`trace`, `callout`, `inset`), `THEME_UNSUPPORTED` for non-`editorial-dark` themes, and `BASEMAP_UNSUPPORTED` for `tiles.basemap` until M3 adds PMTiles rendering + auto OSM attribution
- Natural Earth 1:10m Admin-0 (`5.1.1`) TopoJSON + lightweight metadata index (ISO alpha-2 / alpha-3, precomputed bboxes, `crossesAntimeridian`, point-in-polygon verified `labelPoint` / `centroid`)
- Bundled Natural Earth 1:10m editorial basemap + pinned local Noto Sans fonts (`500`/`600`/`700`) and local MapLibre glyphs
- Clock `seek` for camera (scale-weighted Mercator interpolation, bearing normalization to `(-180, 180]`, vertical Mercator clamp) + highlight opacity / dim (half-open/closed window and zero-width rules)
- Playwright headless Chromium (`--gl auto|gpu|swiftshader`, `TERRASTUDIO_GL`) + MapLibre GL JS `5.24.2` (`renderWorldCopies: true`): `jumpTo`, settle, required-resource failure guard (`RESOURCE_LOAD_FAILED`, ignoring benign page-initiated `AbortController` cancellations), applied pose check (`CAMERA_POSE_MISMATCH` with angular bearing diff), single `page.screenshot` PNG `snapshot`
- `validate` + `snapshot` with `--json` (including `SCENE_READ_FAILED`, `SCENE_JSON_INVALID`, `USAGE_INVALID`, `OUTPUT_WRITE_FAILED`, and `renderEnv`)

Out of this milestone: traces, callouts, insets, alias table, local Protomaps PMTiles rendering + OSM attribution badge, MP4 encode, admin-1, adapters.

**Verify:**

- Unit tests (`ClockCore`): `seek` fixtures at `t = 0`, mid, last encoded frame (`299/30`), end (`durationSeconds`); adjacent zero-fade windows `[0, 5]` + `[5, 10]` at `t = 5.0` (first off `0`, second on `1`); zero-width window `[5, 5]` at `t = 5.0` (`opacity = 0`, no warning); static `bearing: 270` (`-90`); cross-`±180°` interpolation `170 → -170` with `easing: "linear"` at `u = 0.75` (`s = 0.75` → `-175`) and default `easing: "easeInOut"` (`s = 0.9375` → `-171.25`)
- Golden error-list validation tests: verify single exact codes with zero unintended cascades for `camera.keyframes: []` (`SCHEMA_INVALID`, no TypeError), `camera.keyframes[0].t: -1` (`TIME_OUT_OF_RANGE` only, suppressing `CAMERA_MISSING_T0`), `durationSeconds: 0` (`SCHEMA_INVALID` only), `durationSeconds: 0.01` at `30 fps` (`DURATION_TOO_SHORT` only), `zoom: 23` and `zoom: 0` on `9:16` (`CAMERA_ZOOM_OUT_OF_RANGE` only), `window.start: -1` (`TIME_OUT_OF_RANGE` only), `frame.x: 1.2` (`INSET_FRAME_OVERFLOW` only), `fadeIn: Infinity` and `color: "banana"` (`SCHEMA_INVALID`), `fit: { regions: ["US"] }` (`FIT_ANTIMERIDIAN`), `fit` padding `>= viewport` (`FIT_PADDING_EXCEEDS_VIEWPORT`), unknown ISO (`REGION_UNKNOWN`), full §6.9 scene through M1 `validate` (emits exactly `[LAYER_TYPE_UNSUPPORTED@layers[1], LAYER_TYPE_UNSUPPORTED@layers[2], LAYER_TYPE_UNSUPPORTED@layers[3]]`), and `snapshot --at 2.5001,2.5004` (`SNAPSHOT_FILENAME_COLLISION`)
- **Required-resource failure test:** inject a failing required tile, glyph, font, or local asset request (e.g. 1 of N requests returning HTTP 404/500) and verify `snapshot` aborts with `RESOURCE_LOAD_FAILED` and writes no PNG, even if MapLibre fires `idle`; verify benign `AbortController` cancellations on superseded tiles do not false-fail
- **Camera pose agreement test (MapLibre `5.24.2`):** verify applied MapLibre camera matches `ClockCore.seek(t)` within §6.4 tolerances at `bearing: 0`, `bearing: 45`, `bearing: 270`, `170 → -170` (`easing: "linear"` at `u = 0.75` → `-175`), and `pitch: 30` (and fails with `CAMERA_POSE_MISMATCH` if diverged)
- Determinism test: two `snapshot` runs of `cyprus-m1.scene.json` at the same `--at` (including reverse timestamp order and a fresh browser) produce identical PNG-file SHA-256 checksums on the same machine and `renderEnv` (`backend`, `renderer`)
- `cyprus-m1.scene.json` highlight + dim visible at the fit keyframe (`2.5 s` at `2/3` ramp and `2.65 s` at full strength)

### Milestone 2 — Editorial motion vocabulary

**Goal:** The worked example’s layer types, minus inset and production encode polish.

**Fixture (`cyprus-m2.scene.json`):** The §6.9 worked example minus `inset-cy` (`camera`, `highlight-cy`, `trace-cy-border`, `pin-cyprus`, plus an alias fixture resolving `"Cyprus"` → `CYP`).

In:

- Border / route / GeoJSON traces (`TRACE_DRAW_DURATION_EXCEEDS_WINDOW` enforcement, `progress === 0` empty geometry, scene-relative GeoJSON paths)
- Callout pins (`lngLat` and precomputed interior region `labelPoint` / `centroid`, local Noto Sans typography, basemap label suppression)
- Alias table + Natural Earth ISO `_eh` fixes (`FR`, `NO`, `"Cyprus"` → `CYP`)
- Snapshot `--keyframes` QA set (filename-deduplicated preferring frame-aligned timestamps)
- Second and third themes (`editorial-light`, `caspian-night`)
- `16:9` preset and safe-area fit defaults

**Verify:**

- `cyprus-m2.scene.json` validates and snapshots cleanly; running the full §6.9 scene through M2 `validate` rejects `inset-cy` with `LAYER_TYPE_UNSUPPORTED`
- `validate` rejects a trace with `drawDuration > window.end - window.start` (`TRACE_DRAW_DURATION_EXCEEDS_WINDOW`)
- Trace progress at window start (empty geometry), midpoint (`50%` at `4.25 s`), draw completion (`5.5 s`), and outside window matches clock fixtures
- Callout pin disc center stays within `1 px` of the projected indexed `CY` `labelPoint` (recorded from `@terrastudio/data` once built) across camera moves
- Alias `"Cyprus"` resolves to the same feature (`CYP`) as `"CY"`

### Milestone 3 — Render, overlay, cache

**Goal:** Clips that drop into Resolve, Remotion, and HyperFrames.

**Fixture:** Full §6.9 worked example (`cyprus-eastern-med-10s`, including `inset-cy`).

In:

- `render` to MP4 (BT.709 color tags) via system `ffmpeg` (stdin pipe default + `--frames-dir` option, `FFMPEG_MISSING` / `FFMPEG_FAILED` / `OUTPUT_WRITE_FAILED` checks)
- Transparent overlay (ProRes 4444 `.mov` or straight-alpha PNG sequence) with basemap-free default when `tiles.basemap` is omitted
- Insets (v0 scope, edge-rounded pixel viewports, per-inset `look.fit` and `FIT_PADDING_EXCEEDS_VIEWPORT` / `INSET_FRAME_TOO_SMALL`)
- Local Protomaps PMTiles basemap rendering + `cache:<slug>` resolution (`TERRASTUDIO_CACHE_DIR`) + header coverage validation (`TILESET_COVERAGE_INCOMPLETE`) + `cache warm` extract workflow + automatic deterministic `© OpenStreetMap` attribution badge
- Settle timeout errors (`SETTLE_TIMEOUT`)

**Verify:**

- 10 s 9:16 worked example validates in full (including `411 × 423` inset with `363 × 375` inner fit box) and renders 300 frames, with inset opacity `2/3` at `7.0 s`, `1/9` at frame 299 (`299/30`), and `0` at `seek(10)`; `ffprobe` confirms `color_space`, `color_primaries`, and `color_transfer` are `bt709` with `color_range=tv`
- Inset fit test: inset `look.fit` resolves against the inset’s integer viewport (`411 × 423`), not the main canvas (`1080 × 1920`), and rejects overflowing inset padding with `FIT_PADDING_EXCEEDS_VIEWPORT`
- PMTiles coverage & overzoom tests: validating against a regional PMTiles archive whose header bounds or `minZoom` exclude part of the scene’s deterministic sample set (`t = i / fps`, `durationSeconds`, and inset viewports) fails with `TILESET_COVERAGE_INCOMPLETE`; validating and rendering a scene at camera zoom `16` against a PMTiles archive with `header.maxZoom = 15` passes (vector-tile overzoom allowed)
- Overlay clip composites over black, white, and saturated magenta beds in FFmpeg with no black matte or edge fringes (straight-alpha Playwright `page.screenshot`, no second unpremultiply)
- Attribution test: local Protomaps/OSM fixture burns in the `© OpenStreetMap` badge on first and last frames (including transparent exports); bundled Natural Earth and basemap-free transparent fixtures omit it
- Unplug-the-network render still succeeds with local assets; any external request fails with `RESOURCE_LOAD_FAILED`
- Inset settle, resource-error check, and pose check are required before capture

### Milestone 4 — Agent path and adapter contract

**Goal:** Agents can author and QA scenes; adapters have a frozen core API.

In:

- Published JSON Schema generated from Zod
- Stable `--json` envelopes
- Documented `@terrastudio/core` + `@terrastudio/driver` interface for Remotion / HyperFrames
- Optional minimal preview (same seek path)
- Error catalog complete vs §7.1

**Verify:**

- An agent can `validate` → `snapshot --keyframes` → `render` using only `--json`
- A stub adapter seeks the Cyprus scene at `frame / fps` and matches CLI `FrameState`
- Schema version `"0.1"` is frozen or bumped with a migration note

Adapters themselves may ship in Milestone 4 or immediately after; the **contract** is the Milestone 4 deliverable.

---

## 11. Engineering decisions (locked)

All six v0 engineering decisions below are locked for Milestone 1–4 execution. Reopening any of them requires an explicit spec amendment.

### 11.1 Headless WebGL and checksum policy

**Decision:** Default to **native / ANGLE GPU capture** in Playwright Chromium when a GPU is available on the host, with automatic **SwiftShader** software WebGL fallback (`--gl auto`, default). CI and reproducible test runs select the backend explicitly via **`--gl <auto|gpu|swiftshader>`** or **`TERRASTUDIO_GL`** (`--gl` takes precedence). Pin **MapLibre GL JS `5.24.2`** as the v0 renderer baseline.

**Checksum policy:** SHA-256 checksums hash the **exact PNG file bytes** returned by Playwright `page.screenshot`. Byte-identical checksums are guaranteed and tested **per machine and matching `renderEnv`** (`backend`, `UNMASKED_RENDERER_WEBGL`, `chromiumVersion`, `maplibreVersion`), recorded in `qa/snapshot.json` and `render --json`, independent of timestamp order or browser restart. Cross-GPU / cross-platform byte identity is not a v0 promise. GPU-less CI runs compact `snapshot` suites with `--gl swiftshader` rather than full 300-frame renders.

### 11.2 Two-tier basemap and licensing

**Decision:** Support a **two-tier offline basemap model**:

1. **Zero-config default (Tier 1):** A compact bundled **Natural Earth 1:10m editorial basemap** shipped in `@terrastudio/data` (public domain, zero downloads, zero ODbL attribution burden, tuned for country- and region-scale editorial zooms). Active whenever `canvas.background === "theme"` and `tiles.basemap` is omitted.
2. **Optional city-scale upgrade (Tier 2):** Optional local **Protomaps PMTiles** archive supplied via `tiles.basemap` (relative to the scene file, absolute local path, or `cache:<slug>` under `TERRASTUDIO_CACHE_DIR`). Never vendored in git; validated for header bounds/zoom coverage (`TILESET_COVERAGE_INCOMPLETE`); automatically enables TerraStudio’s deterministic **`© OpenStreetMap`** attribution badge on every frame (snapshots, insets, and transparent exports with that source).

### 11.3 Transparent overlays without a basemap

**Decision:** `tiles` and `tiles.basemap` are **optional** in `SceneV0` (§6.1). When `canvas.background === "transparent"` and `tiles.basemap` is omitted, TerraStudio renders a basemap-free transparent overlay containing only the authored editorial layers (highlights, optional dim mask, traces, callouts, insets) via Playwright straight-alpha `page.screenshot({ omitBackground: true, scale: "css", animations: "disabled" })` with no second unpremultiply pass and no OSM attribution badge. Supplying `tiles.basemap` on a transparent canvas renders that local PMTiles basemap over transparent alpha and enables the `© OpenStreetMap` badge.

### 11.4 Monorepo package layout

**Decision:** Structure the repository as a **monorepo with npm workspaces** containing four packages from Milestone 1 onward:

| Package | Responsibility |
| --- | --- |
| `@terrastudio/core` | Pure Node/browser TypeScript: Zod schema, validation, region resolution, viewport-aware fit math, `ClockCore.seek(timeSeconds)` |
| `@terrastudio/driver` | Browser-side MapLibre GL JS `5.24.2` applicator: `jumpTo`, sources/layers, callout/inset DOM, attribution badge, deterministic settle, resource-error guard, applied pose check |
| `@terrastudio/cli` | Node CLI (`validate`, `snapshot`, `render`, `cache warm`), Playwright Chromium host, loopback asset server, system `ffmpeg` invocation |
| `@terrastudio/data` | Versioned public-domain cartographic assets: Natural Earth 1:10m Admin-0 (`5.1.1`) TopoJSON, prebuilt metadata index, bundled editorial basemap assets, pinned local Noto Sans fonts and MapLibre glyphs |

Keeping `@terrastudio/core` and `@terrastudio/driver` separate from `@terrastudio/cli` ensures future Remotion and HyperFrames adapters are thin wrappers rather than a refactor, and keeps large cartographic data out of the JS core bundle.

### 11.5 Capture host and encoding

**Decision:**

- **Capture host:** **Playwright** headless Chromium (`page.screenshot({ type: "png", omitBackground, scale: "css", animations: "disabled" })` — single straight-alpha capture path, reliable request/response interception for `RESOURCE_LOAD_FAILED`).
- **Video encoder:** **System `ffmpeg`** binary (configurable via `--ffmpeg <path>` or `TERRASTUDIO_FFMPEG`, failing with `FFMPEG_MISSING` if absent or `FFMPEG_FAILED` on encode/encoder failure), avoiding npm install bloat and missing ProRes 4444 encoders. H.264 MP4 outputs explicitly tag BT.709 colorimetry.
- **Frame piping:** Default stdin pipe (`-f image2pipe -vcodec png -i -`) to avoid writing hundreds of temp PNGs unless `--frames-dir <dir>` is passed. Milestone 1 writes PNG stills only; Milestone 3 owns video encoding.

### 11.6 Geometry storage and metadata index

**Decision:** Ship **Natural Earth 1:10m Admin-0 Countries (`5.1.1`)** in `@terrastudio/data` as:

1. **Compact TopoJSON** (preserving shared arcs/borders cleanly without slivers and keeping crisp coastlines at 1080×1920 vertical framing for small countries like Cyprus, Singapore, or Israel).
2. **Prebuilt lightweight JSON metadata index** storing `ISO_A2`, `ISO_A3`, `_eh` filled codes, `ADM0_A3`, canonical names, aliases, precomputed `[minLng, minLat, maxLng, maxLat]` bounding boxes, `crossesAntimeridian` flags, and build-time point-in-polygon verified interior `labelPoint` (NE `LABEL_X`/`LABEL_Y` with `polylabel` fallback) and `centroid` (largest-polygon centroid with `polylabel` fallback) coordinates so `validate` and `look.fit` run in milliseconds without deserializing full TopoJSON polygon arcs.

---

## 12. Implementation invariants

1. MapLibre draws the map. TerraStudio never forks a renderer.
2. Scene time advances only through `seek`. Capture never calls `play`.
3. Camera changes during capture use `jumpTo` only.
4. A frame is captured only after settle, or the command fails.
5. Tiles, glyphs, sprites, and geometry used at capture time are local.
6. Validation errors are deterministic and coded.
7. CLI `--json` is stable enough for agents.
8. Remotion and HyperFrames adapters, when they exist, wrap this core.

---

## 13. References

- [Editorial 2D visual specification](editorial-visual-spec.md) — themes, Noto Sans typography, safe areas, attribution badge, motion grammar, and visual QA criteria
- [Adapter contract](adapter-contract.md) — frozen v0 `@terrastudio/core` / `@terrastudio/driver` host contract for Remotion, HyperFrames, and local preview
- [Frozen v0.1 JSON Schema](../schemas/scene-v0.1.schema.json) — generated from `@terrastudio/core` Zod schema (`npm run schema:build`)
- [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/) — renderer; `jumpTo`, `areTilesLoaded`, `idle`
- [Natural Earth](https://www.naturalearthdata.com/) — public-domain Admin-0 geometry
- [PMTiles](https://docs.protomaps.com/pmtiles/) — single-file tile archives
- [Protomaps basemaps](https://docs.protomaps.com/basemaps/downloads) — OSM-derived PMTiles; ODbL attribution
- [Remotion](https://www.remotion.dev/) — React video-as-code; future adapter host
- [HyperFrames](https://hyperframes.heygen.com/) — HTML video-as-code; future adapter host
- GEOlayers 3 — After Effects incumbent this project is the open, code-first counterpart to

---

*TerraStudio v0 spec — `schemaVersion: "0.1"` frozen for v0.*

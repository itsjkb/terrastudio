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
| Look | Editorial 2D cartography (Vox / CaspianReport), crisp 9:16 first |
| Geometry | Built-in ISO / alias resolution against a public-domain dataset |
| Tiles | Offline / pre-warmed cache so headless capture does not depend on live networks |
| Hosts | Standalone video and transparent-overlay clips that drop into Remotion, HyperFrames, DaVinci Resolve, and agent pipelines immediately |

The core stays purely clock-driven so thin Remotion and HyperFrames adapters can wrap the same `seek` later. v0 ships the CLI renderer; adapters are a later milestone, not a rewrite.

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
| **A browser timeline editor or full GUI** | Headless-first. At most a minimal local preview and a camera coordinate picker later. Authoring is files, not a canvas app. |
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
│  Resolve          │  ISO / aliases → GeoJSON, fit-to-region → camera,
│                   │  theme → MapLibre style, tile manifest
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
          └── later: Remotion adapter, HyperFrames adapter (same seek)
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

1. `seek(t)` is a **pure function** of the resolved scene and `t`. Same inputs, same `FrameState`.
2. Interpolation uses the scene’s easing names (`linear`, `easeIn`, `easeOut`, `easeInOut`). No spring physics, no MapLibre camera animations (`flyTo`, `easeTo`, `panTo`).
3. Camera keyframes interpolate in **Web Mercator / scale-aware map space** (normalized Mercator `(x, y)` weighted by zoom scale, `zoom`, shortest-arc `bearing`, and `pitch`), then convert back to `[lng, lat]` for `map.jumpTo`. Linear raw-degree `(lng, lat)` interpolation alongside zoom changes causes visible drift and is not used.
4. Overlay progress (cumulative-length trimmed trace geometry, highlight/callout/inset opacity, pin projection inputs) is evaluated in the clock, then written onto MapLibre sources / paint properties / overlay elements.
5. **Locked capture convention:** `frameCount = round(durationSeconds * fps)`. Frame `i` (`i = 0 .. frameCount - 1`) is at `t = i / fps`. A 10.0 s scene at 30 fps is 300 frames, `i = 0..299`, last encoded frame at `t = 9.9666…`. `seek(durationSeconds)` remains valid for snapshot QA and holds the end pose. Keyframes at `t = durationSeconds` define that end pose; the last encoded frame interpolates to just before it, which is the usual 300-frame / 10-second contract.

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

`jumpTo` alone is not enough to eliminate wall-clock state in MapLibre GL JS: symbols cross-fade over `300` ms and style paint properties animate by default. Every capture map instance (main and insets) must be initialized with:

- `fadeDuration: 0` (disables wall-clock label/symbol cross-fade)
- `style.transition = { duration: 0, delay: 0 }` (disables default paint transitions on style updates)
- `interactive: false`, `trackResize: false`, `attributionControl: false` (attribution is rendered deterministically by TerraStudio when required)
- `canvasContextAttributes: { preserveDrawingBuffer: true, alpha: true }` (MapLibre GL JS v5+; top-level `preserveDrawingBuffer: true` on v4) so readback matches the settled frame and transparent overlays preserve alpha

#### Deterministic tile / style settle

A frame is captured only when the map is **settled**, not when a timeout “usually works.”

Settle predicate (all must hold):

| Check | Purpose |
| --- | --- |
| `map.loaded()` | Style and sources initialized |
| `!map.isMoving() && !map.isZooming() && !map.isRotating()` | `jumpTo` has applied; no residual camera animation |
| `map.areTilesLoaded()` | Visible tiles for the current camera are in |
| Style / glyph / sprite idle | Labels and icons for this camera have been placed |
| Overlay layout flushed | Callout pins and inset chrome match `state` |
| `idle` observed after a forced repaint | MapLibre emits `idle` only from the render loop; if the map is already idle, subscribe first, then `triggerRepaint()` |

Implementation notes that Milestone 1 must honor:

- Register the `idle` listener **before** `jumpTo` / `triggerRepaint`. A bare `once('idle')` after the map is already idle never fires.
- Do not treat network-idle as settle. Vector tiles still need worker decode, tessellation, and symbol placement after the bytes arrive.
- Local PMTiles / file tiles make fetch fast; worker and placement time remain. The predicate still waits on tiles and idle.
- A settle timeout is a **hard error** (`SETTLE_TIMEOUT`), not a captured half-drawn frame.
- Transparent overlay capture (`background: "transparent"`) uses transparent page CSS, omits opaque background layers in the style, captures with `omitBackground: true` in headless Chromium, and accounts for premultiplied WebGL alpha so semi-transparent strokes and dim masks do not composite with dark fringes.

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

- Node CLI process.
- Headless Chromium (Playwright or Puppeteer — see Open Engineering Decisions) hosts MapLibre.
- A tiny local static server serves the capture page, PMTiles, glyphs, and sprites from disk.
- FFmpeg (system or bundled — open decision) encodes PNG sequences to the requested container.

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

const SlugId = z.string().regex(/^[a-zA-Z0-9_-]+$/, {
  message: "id must contain only ASCII letters, digits, hyphens, and underscores",
});

const LngLat = z.tuple([z.number().gte(-180).lte(180), z.number().gte(-90).lte(90)]);

const Easing = z.enum(["linear", "easeIn", "easeOut", "easeInOut"]);

const CanvasPreset = z.enum(["9:16", "16:9"]);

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
    zoom: z.number().gte(0).lte(22),
    bearing: z.number().optional(), // default 0
    pitch: z.number().gte(0).lte(60).optional(), // v0 default 0; pitch reserved
  }),
  z.object({
    fit: z.object({
      regions: z.array(RegionRef).min(1),
      padding: z.union([
        z.number().gte(0),
        z.object({
          top: z.number().gte(0),
          right: z.number().gte(0),
          bottom: z.number().gte(0),
          left: z.number().gte(0),
        }),
      ]).optional(),
      maxZoom: z.number().gte(0).lte(22).optional(),
    }),
    bearing: z.number().optional(),
    pitch: z.number().gte(0).lte(60).optional(),
  }),
]);

const CameraKeyframe = z.object({
  t: z.number().gte(0),
  look: CameraLook,
  easing: Easing.optional(), // easing into this keyframe; default easeInOut
});

const TimeWindow = z.object({
  start: z.number().gte(0),
  end: z.number().gte(0),
}).refine((w) => w.end >= w.start, { message: "end must be >= start" });

const RegionHighlightLayer = z.object({
  type: z.literal("regionHighlight"),
  id: SlugId,
  regions: z.array(RegionRef).min(1),
  window: TimeWindow,
  dim: z.object({
    opacity: z.number().gte(0).lte(1).default(0.55),
    color: z.string().optional(), // theme default if omitted
  }).optional(),
  fill: z.object({
    color: z.string().optional(),
    opacity: z.number().gte(0).lte(1).optional(),
  }).optional(),
  stroke: z.object({
    color: z.string().optional(),
    width: z.number().positive().optional(),
  }).optional(),
  fadeIn: z.number().gte(0).default(0.4),
  fadeOut: z.number().gte(0).default(0.3),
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
    path: z.string().min(1), // local LineString / MultiLineString
  }),
]);

const TraceStroke = z.object({
  color: z.string().optional(),
  width: z.number().positive().optional(),
});

const TraceLayer = z.object({
  type: z.literal("trace"),
  id: SlugId,
  window: TimeWindow, // visibility window [start, end]
  drawDuration: z.number().gte(0).optional(), // seconds to draw 0→100%; defaults to window.end - window.start
  easing: Easing.optional(),
  source: TraceSource,
  stroke: TraceStroke.optional(),
  fadeOut: z.number().gte(0).default(0),
});

const InsetTrace = z.object({
  id: SlugId,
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
  fadeIn: z.number().gte(0).default(0.2),
  fadeOut: z.number().gte(0).default(0.2),
});

const InsetLayer = z.object({
  type: z.literal("inset"),
  id: SlugId,
  window: TimeWindow,
  frame: z.object({
    // Normalized canvas coordinates, origin top-left, units 0–1
    x: z.number().gte(0).lte(1),
    y: z.number().gte(0).lte(1),
    width: z.number().gt(0).lte(1),
    height: z.number().gt(0).lte(1),
  }).refine((f) => f.x + f.width <= 1 && f.y + f.height <= 1, {
    message: "inset frame must stay within [0, 1] canvas bounds",
  }),
  look: CameraLook, // static in v0; inset camera keyframes are post-v0
  regions: z.array(RegionRef).optional(),
  traces: z.array(InsetTrace).optional(), // static 100% traces in v0
  fadeIn: z.number().gte(0).default(0.3),
  fadeOut: z.number().gte(0).default(0.3),
});

const SceneV0 = z.object({
  schemaVersion: z.literal("0.1"),
  id: SlugId,
  title: z.string().optional(),
  canvas: z.object({
    preset: CanvasPreset,
    fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]).default(30),
    durationSeconds: z.number().positive().lte(120), // v0 cap; longer pieces stitch clips
    background: z.enum(["theme", "transparent"]).default("theme"),
  }),
  theme: ThemeId,
  tiles: z.object({
    basemap: z.string().min(1), // path or cache key to a local PMTiles archive
  }),
  camera: z.object({
    keyframes: z.array(CameraKeyframe).min(1),
  }),
  layers: z.array(z.discriminatedUnion("type", [
    RegionHighlightLayer,
    TraceLayer,
    CalloutLayer,
    InsetLayer,
  ])),
}).strict();
```

The Zod above is the intended contract. Nested objects in the snippet omit `.strict()` for readability; the implementation applies strict parsing to every object. Validation inspects `schemaVersion` **before** running `SceneV0.parse` so unknown versions always report `SCHEMA_VERSION_UNSUPPORTED` instead of generic `SCHEMA_INVALID`. On any fading layer (`regionHighlight`, `trace`, `callout`, `inset`), if `fadeIn + fadeOut` exceeds `window.end - window.start`, both fade spans are scaled down proportionally to fit the window cleanly rather than clamping to negative durations. Milestone 1 may land a subset of layer types (see §10) and must keep this schema.

### 6.2 Canvas presets

| Preset | Pixels | Use |
| --- | --- | --- |
| `9:16` | 1080 × 1920 | Vertical short-form (default editorial target) |
| `16:9` | 1920 × 1080 | Landscape / YouTube / timeline inserts |

v0 does not support arbitrary pixel sizes. Device pixel ratio for capture is `1` at the preset size (one CSS pixel = one output pixel). Safe-area padding for 9:16 is a theme concern: default fit padding leaves room for titles at the top and captions at the bottom.

`background: "transparent"` is for overlay clips. The basemap may be omitted from the composite (`tiles` still required if any MapLibre layer needs a style source — open decision: allow a geometry-only overlay style with no basemap fills). Overlay output uses a codec with alpha (see §8).

### 6.3 Editorial themes

Themes are named MapLibre styles plus overlay tokens (highlight fill, dim color, trace stroke, callout typography, inset chrome).

| Theme id | Intent |
| --- | --- |
| `editorial-light` | Light land, muted water, dark labels. Default Vox-like explainer. |
| `editorial-dark` | Dark land, restrained water, light labels. Night / news desk. |
| `caspian-night` | Higher-contrast dark editorial, stronger region fills, CaspianReport-like. |

v0 ships these three. Custom MapLibre style JSON is a post-v0 escape hatch. Themes must keep attribution visible when the basemap license requires it (see §7.2).

Basemap styling is cartographic and quiet: land, water, admin boundaries at low contrast, limited labels. Highlight, dim, trace, and callout layers sit **above** the basemap and carry the editorial story.

### 6.4 Camera keyframes

- At least one keyframe. Times must be strictly increasing and lie in `[0, durationSeconds]`.
- The first keyframe should be at `t = 0`. If it is not, validation fails (`CAMERA_MISSING_T0`) so the opening frame is defined.
- Between keyframes, the clock interpolates normalized Web Mercator `(x, y)` weighted by zoom scale, `zoom`, shortest-arc `bearing` (modulo 360°), and `pitch` with the destination keyframe’s easing, then projects back to `[lng, lat]`.
- `look.fit` is resolved **once** at validate/resolve time in **pure Node/TS** (implementing Web Mercator bounds-to-camera math directly in `core` rather than calling a browser MapLibre `map.cameraForBounds()` instance, so `validate` never launches Chromium). It unions the region bounding boxes (rotating corners when `bearing !== 0`), applies padding in output pixels at the scene’s canvas preset size, respects `maxZoom`, and stores the resolved `center` + `zoom` so `seek` never re-queries geometry.
- Antimeridian: bounding boxes or camera spans that cross ±180° must be handled explicitly or rejected with `FIT_ANTIMERIDIAN` until a correct fitter lands. Silent wrong zooms or wraparound spins are unacceptable.

v0 camera motion is 2D editorial: `pitch` defaults to `0`. Non-zero pitch is accepted by the schema so scenes do not need a version bump later, but Milestone 1–3 treat pitch as optional and may warn `PITCH_EXPERIMENTAL`.

### 6.5 Region highlights with dimmed surroundings

A `regionHighlight` layer:

1. Resolves each region ref to a polygon / multipolygon and **deduplicates** resolved features within the layer so duplicate refs (e.g. an ISO code and its alias) never double-paint fill opacity.
2. Draws fill + stroke on the named regions.
3. Dims everything else with a world-covering mask (world polygon with region holes, or an equivalent MapLibre fill). Dim, fill, and stroke opacity animate with `fadeIn` / `fadeOut` inside `window`.

Multiple highlight layers may overlap in time; later layers in `layers` paint above earlier ones. Note that two overlapping `regionHighlight` layers with `dim` enabled will compound their dim masks in painter’s order; authors wanting multiple simultaneous highlighted regions under one dim mask should list them in a single `regionHighlight.regions` array. Duplicate layer `id`s fail validation (`DUPLICATE_LAYER_ID`).

### 6.6 Animated route and border traces

A `trace` layer is visible across `window` (`[start, end]`) and grows from 0% to 100% of total line length over `drawDuration` seconds starting at `window.start` (defaulting to `window.end - window.start`). If `drawDuration` is shorter than `window.end - window.start`, the completed trace holds at 100% until `window.end` (fading out over `fadeOut` if non-zero).

Progress is evaluated in `ClockCore` by slicing the resolved `LineString` / `MultiLineString` geometry at cumulative length—rather than relying on MapLibre’s `line-progress` / `line-gradient`—so sequential multi-ring tracing works deterministically, composes with dashed strokes, and stays unit-testable without WebGL.

| `source.kind` | Geometry |
| --- | --- |
| `regionBorder` | Exterior rings of the resolved region (holes optional; default exterior only) |
| `route` | Author-supplied `[lng, lat][]` polyline |
| `geojson` | Local file, LineString or MultiLineString |

Multi-part borders trace in a deterministic ring order (dataset order, then ring order). The spec does not require a single continuous stroke around exclaves in v0; each ring traces in sequence, with timing split proportional to length.

### 6.7 Callout pins

A `callout` is a pin at a lng/lat or at a region’s label point / centroid, plus a title and optional subtitle. Placement is screen-relative to the pin, and visibility animates with `fadeIn` / `fadeOut` inside `window`. v0 callouts are HTML/SVG overlays positioned by projecting lng/lat through the current camera **after** `jumpTo`, so they stay locked to the map without MapLibre marker animation.

Collision avoidance and leader-line routing are post-v0. Authors pick `placement` explicitly.

### 6.8 Insets (v0 scope)

v0 insets are intentionally narrow:

**In scope**

- One or more inset maps, each a second MapLibre instance in a framed rectangle.
- `frame` in normalized canvas coordinates (`x + width <= 1`, `y + height <= 1`).
- Static `look` (explicit camera or `fit`).
- Optional region highlights and static (100% drawn) traces inside the inset, using the same resolvers.
- Visibility window with `fadeIn` / `fadeOut`.

**Out of scope for v0**

- Animated inset cameras.
- Insets of insets.
- Inset-specific themes.
- Picture-in-picture of live video.

Each inset settles independently. The main frame is captured only when the main map **and** every visible inset have settled.

### 6.9 Worked example: 10-second 9:16 scene

A vertical short: establish the eastern Mediterranean, fit to Cyprus, dim the surroundings, trace the island’s coastline, pin Nicosia, then hold an inset of the island while the main camera eases out.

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
  "tiles": {
    "basemap": "cache/basemap.pmtiles"
  },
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
      "id": "trace-cy-coast",
      "window": { "start": 3.0, "end": 10.0 },
      "drawDuration": 2.5,
      "easing": "easeInOut",
      "source": { "kind": "regionBorder", "region": "CY" },
      "stroke": { "width": 3.5 }
    },
    {
      "type": "callout",
      "id": "pin-nicosia",
      "window": { "start": 5.2, "end": 9.4 },
      "anchor": { "lngLat": [33.3823, 35.1856] },
      "title": "Nicosia",
      "subtitle": "Cyprus",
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

Beat sheet the clock must realize:

| Time | Picture |
| --- | --- |
| 0.0 s | Eastern Med at zoom 5.4, no highlight |
| 2.2–2.65 s | Highlight and dim fade in while the camera is still fitting |
| 2.5 s | Camera arrives on the Cyprus fit |
| 3.0–5.5 s | Coastline traces from 0% to 100% around Cyprus, then holds through 10.0 s |
| 5.2 s | Nicosia callout fades in |
| 6.8 s | Inset fades in, lower left |
| 7.0–10.0 s | Main camera eases out toward the end pose; highlight, trace, pin, and inset hold until their windows end |
| 9.966… s | Last encoded frame (`i = 299` at 30 fps) |

`validate` must resolve `"CY"` (highlight/trace) and `"Cyprus"` (inset) to the same Natural Earth feature. `snapshot --at 0,2.5,5.5,7,9.5,10` is the QA set for this scene (`t = 10` inspects the end pose; it is not an encoded frame).

---

## 7. Geometry resolution and tiles

### 7.1 Geopolitical geometry resolution

**Dataset (v0):** Natural Earth Admin-0 countries, public domain. Pin a version (proposed: 1:10m cultural vectors, Admin 0 – Countries) and vendor a processed GeoJSON or FlatGeobuf in the repo or in a versioned data package. Record the dataset version in `validate` output.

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
- Kosovo, Northern Cyprus, Somaliland, and similar features: resolvable by Natural Earth `ADM0_A3` or alias, not by a guessed ISO code.

**Matching rules:**

- Case-insensitive for ISO codes and aliases.
- No fuzzy / edit-distance matching. `"Cyrpus"` fails.
- Ambiguous alias → `REGION_AMBIGUOUS` with the candidate codes.
- Unknown → `REGION_UNKNOWN` with the path in the scene.

**Deterministic validation errors** (stable `code` strings):

| Code | When |
| --- | --- |
| `SCHEMA_INVALID` | Zod failure; include `path` |
| `SCHEMA_VERSION_UNSUPPORTED` | `schemaVersion` not `"0.1"` |
| `CAMERA_MISSING_T0` | No keyframe at `t = 0` |
| `CAMERA_TIME_ORDER` | Keyframe times not strictly increasing |
| `TIME_OUT_OF_RANGE` | Keyframe or window outside `[0, durationSeconds]` |
| `REGION_UNKNOWN` | No feature for the ref |
| `REGION_AMBIGUOUS` | Alias maps to more than one feature |
| `REGION_ADMIN_LEVEL_UNSUPPORTED` | Admin-1 requested in v0 |
| `FIT_EMPTY` | Fit regions produced an empty bounds |
| `FIT_ANTIMERIDIAN` | Bounds cross the antimeridian and the fitter cannot handle it |
| `TILESET_MISSING` | Basemap path not found |
| `TILESET_UNREADABLE` | PMTiles header / magic invalid |
| `DUPLICATE_LAYER_ID` | Two layers share an `id` |
| `INSET_FRAME_OVERFLOW` | Inset rectangle leaves the canvas |
| `GEOJSON_INVALID` | Trace geojson missing or wrong geometry type |
| `SETTLE_TIMEOUT` | Map or inset did not settle before capture |
| `PITCH_EXPERIMENTAL` | Warning: non-zero pitch in v0 |

Every error object:

```json
{
  "code": "REGION_UNKNOWN",
  "path": "layers[0].regions[1]",
  "message": "No Admin-0 feature matches \"Cyrpus\".",
  "hint": "Use an ISO 3166-1 code (CY, CYP) or a known alias (Cyprus)."
}
```

Same scene, same errors, same order (document walk order: schema, canvas, camera, layers in array order, then tiles).

### 7.2 Offline / pre-warmed tile caching

Headless frame-by-frame capture **must not** depend on live public tile CDNs. Flaky networks, rate limits, and style drift produce missing tiles and non-reproducible frames.

**v0 tile contract:**

- Basemap is a **local PMTiles** archive (`pmtiles://` via the MapLibre protocol).
- Glyphs and sprites are **local files** referenced by the theme style.
- Natural Earth overlays used for highlights are local GeoJSON, independent of the basemap tiles.
- `render` and `snapshot` refuse to start if the archive or glyphs are missing (`TILESET_MISSING`).
- Optional `terrastudio cache warm --scene <file>` (Milestone 3) walks the camera path, computes the tile cover for main + insets at scene zoom, and writes a smaller regional extract or a warmed filesystem cache. Warm is an optimization; a complete local planet or regional PMTiles is sufficient.

**Licensing (must stay visible in docs and in the rendered frame when required):**

- Natural Earth geometry: public domain.
- OSM-derived vector basemaps (e.g. Protomaps builds): ODbL Produced Work; **© OpenStreetMap** attribution on the map.
- PMTiles as a format is an open specification; the **bytes inside** carry their own license.

TerraStudio does not scrape tile servers. It reads archives the user (or a documented fetch script) placed on disk. Which archive is the default editorial basemap is an open decision (§11).

---

## 8. CLI contract

Binary name (when it exists): `terrastudio`. Until then, this section is the intended interface.

Global flags:

| Flag | Meaning |
| --- | --- |
| `--json` | Structured stdout; human logs on stderr |
| `--quiet` | Errors only |
| `--scene <path>` | Scene file (or positional) |

Exit codes: `0` success, `1` validation / settle / I/O failure, `2` usage error.

### 8.1 `validate`

```text
terrastudio validate scene.scene.json --json
```

Loads the scene, runs Zod, resolves geometry and fit cameras, checks tiles exist. Does **not** launch Chromium.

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

Renders still PNGs at the given times (seconds). Each time is seeked independently (order must not matter). Output files: `qa/<id>@t<seconds>.png`—where `<id>` is slug-validated and `<seconds>` is formatted to fixed 3 decimal places (e.g. `cyprus-eastern-med-10s@t2.500.png`, `cyprus-eastern-med-10s@t9.967.png`)—plus `qa/snapshot.json` with camera, settle timings, and checksums.

**Keyframe snapshot QA workflow** (agents and humans):

1. `validate` the scene.
2. `snapshot` at `t = 0`, every camera keyframe time, every layer window start/end (plus `window.start + drawDuration` for traces), and the last frame.
3. Inspect stills for: correct region, dim mask, trace progress, callout placement, inset frame, attribution, 9:16 crop.
4. Only then `render`.

`--at` accepts a comma-separated list. `--keyframes` (Milestone 2) expands to the QA set above.

### 8.3 `render`

```text
terrastudio render scene.scene.json --out ./out/cyprus.mp4 --json
terrastudio render scene.scene.json --out ./out/cyprus-overlay.mov --json
```

Seeks every frame, settles, writes a PNG sequence (temp or `--frames-dir`), then encodes.

| Canvas background | Default container | Notes |
| --- | --- | --- |
| `theme` | H.264 MP4 (`yuv420p`) | Drop into any NLE or compositor |
| `transparent` | ProRes 4444 `.mov` or PNG sequence | Alpha for Resolve / Remotion / HyperFrames |

`--codec` may override once Milestone 3 lands. v0 must document the exact FFmpeg invocation in `--json` output for reproducibility.

Success (`--json`):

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
  "ffmpeg": {
    "bin": "ffmpeg",
    "args": ["-y", "-framerate", "30", "-i", "frame-%05d.png", "-c:v", "libx264", "-pix_fmt", "yuv420p", "./out/cyprus.mp4"]
  },
  "settleMs": { "p50": 0, "p95": 0, "max": 0 }
}
```

Settle numbers are measured, not promised, until Milestone 1 has real hardware data.

### 8.4 Agent-friendly structured output

- `--json` is the agent interface. Stdout is a single JSON object. No progress bars on stdout.
- Progress, if any, goes to stderr as JSON lines: `{ "event": "frame", "i": 12, "t": 0.4 }`.
- Errors always include `code`, `path` when applicable, `message`, and `hint` when a fix is obvious.
- Commands are non-interactive. No prompts. Missing flags fail with usage on stderr and exit `2`.

---

## 9. Preview (explicitly later)

A minimal local preview (`terrastudio preview`) and a camera coordinate picker may land after the CLI renderer is trustworthy. They must call the same `seek` + apply path. They are not a timeline editor.

---

## 10. Phased milestones

Each milestone is **verifiable**. “Done” means the checks pass, not that the UI looks finished.

### Milestone 1 — Vertical slice

**Goal:** One scene, one theme, camera + highlight, deterministic stills.

In:

- Zod schema for canvas, theme, camera keyframes (including fit-to-region), `regionHighlight`
- Natural Earth Admin-0 resolve for ISO alpha-2 / alpha-3
- Clock `seek` for camera + highlight opacity / dim
- Headless MapLibre, `jumpTo`, settle, PNG `snapshot`
- Local PMTiles + local glyphs
- `validate` + `snapshot` with `--json`

Out of this milestone: traces, callouts, insets, MP4 encode, admin-1, adapters.

**Verify:**

- Unit tests: `seek` fixtures at t = 0, mid, end
- `validate` rejects unknown ISO with `REGION_UNKNOWN`
- Two `snapshot` runs at the same `--at` produce identical PNG checksums on the same machine
- Cyprus (or equivalent) highlight + dim visible at the fit keyframe

### Milestone 2 — Editorial motion vocabulary

**Goal:** The worked example’s layer types, minus production encode polish.

In:

- Border / route traces
- Callout pins
- Alias table + Natural Earth ISO `_eh` fixes
- Snapshot `--keyframes` QA set
- Second and third themes
- 16:9 preset

**Verify:**

- Worked example `validate` succeeds for camera, highlight, trace, and callout (inset may still be unimplemented)
- Trace progress at window start / mid / end matches clock fixtures
- Callout stays pinned to the projected lng/lat across camera moves
- Alias `"Cyprus"` resolves to the same feature as `"CY"`

### Milestone 3 — Render, overlay, cache

**Goal:** Clips that drop into Resolve, Remotion, and HyperFrames.

In:

- `render` to MP4
- Transparent overlay (ProRes 4444 or PNG sequence)
- Insets (v0 scope)
- `cache warm` or documented extract workflow
- Settle timeout errors
- Attribution burned in when the basemap license requires it

**Verify:**

- 10 s 9:16 worked example validates in full (including inset) and renders 300 frames
- Overlay clip composites over a color bed in FFmpeg with no black matte
- Unplug-the-network render still succeeds with local tiles
- Inset settle is required before capture

### Milestone 4 — Agent path and adapter contract

**Goal:** Agents can author and QA scenes; adapters have a frozen core API.

In:

- Published JSON Schema generated from Zod
- Stable `--json` envelopes
- Documented `ClockCore` + driver interface for Remotion / HyperFrames
- Optional minimal preview (same seek path)
- Error catalog complete vs §7.1

**Verify:**

- An agent can `validate` → `snapshot --keyframes` → `render` using only `--json`
- A stub adapter seeks the Cyprus scene at `frame / fps` and matches CLI `FrameState`
- Schema version `"0.1"` is frozen or bumped with a migration note

Adapters themselves may ship in Milestone 4 or immediately after; the **contract** is the Milestone 4 deliverable.

---

## 11. Open engineering decisions

Settle these before writing Milestone 1 code. Each is a real trade-off, not a naming bikeshed.

### 11.1 Headless WebGL: SwiftShader vs GPU capture

| Option | Pros | Cons |
| --- | --- | --- |
| **Chromium + SwiftShader** (software GL) | Works on GPU-less CI; more reproducible across machines | Slow; some MapLibre features differ from real GPUs |
| **Chromium + GPU** (ANGLE / native) | Fast enough for 300-frame 1080×1920 jobs | CI needs a GPU or a virtual GPU; checksums may differ by driver |
| **Hybrid** | GPU locally, SwiftShader in CI | Two settle/perf profiles to maintain |

**Recommendation to debate:** default GPU when present, SwiftShader fallback, and **checksum tests pinned to one backend**. Keep GPU-less CI on small `snapshot` sets rather than full 300-frame SwiftShader renders, and do not claim cross-GPU byte identity until measured.

### 11.2 Basemap PMTiles sourcing and licensing

| Option | Pros | Cons |
| --- | --- | --- |
| **Protomaps daily / regional extract** | Good OSM cartography, single file, MapLibre styles exist | ODbL attribution; planet is ~100+ GB; URLs should not be hotlinked |
| **Self-built Planetiler extract** | Control over zoom and bounds | Build infra and update cadence |
| **Natural Earth raster / vector only** | Public domain, tiny, very editorial | Weak at city scale; less “map” under the highlight |
| **User-supplied archive only** | No license TerraStudio redistributes | Worse first-run experience |

**Recommendation to debate:** support two tiers—a tiny bundled **Natural Earth editorial basemap** (public domain, zero downloads, zero ODbL burden, ideal for country-scale Vox/CaspianReport zooms) as the zero-config default, plus optional **local Protomaps PMTiles** for city-scale zooms (automatically enabling © OpenStreetMap attribution). Do not vendor a planet file in git.

### 11.3 Package layout

| Option | Pros | Cons |
| --- | --- | --- |
| **Single package** `terrastudio` | Simple first release | Clock, CLI, and data versions couple |
| **Monorepo:** `@terrastudio/core`, `@terrastudio/driver`, `@terrastudio/cli`, `@terrastudio/data` | Adapters depend on `core` + `driver` only; data versioned separately | More release machinery |
| **CLI repo + core library later** | Fastest Milestone 1 | Adapter extraction becomes a refactor |

**Recommendation to debate:** start as a monorepo splitting `core` (pure Node/browser clock + schema + resolve), `driver` (browser-side MapLibre applicator + settle), `cli` (Playwright + local server + FFmpeg), and `data` (Natural Earth artifacts out of the JS bundle), even if only one package is published initially. Keeping `driver` separate from `cli` makes future Remotion/HyperFrames adapters thin wrappers.

### 11.4 Capture host and encode

- **Playwright** vs Puppeteer vs custom Chromium launcher (leaning Playwright for TypeScript ergonomics and `omitBackground: true` alpha screenshots).
- **System `ffmpeg`** (configurable via `--ffmpeg` / `TERRASTUDIO_FFMPEG`) vs `ffmpeg-static` (system binary avoids install bloat and missing ProRes encoders).
- Optional stdin pipe (`-f image2pipe -vcodec png -i -`) to avoid writing hundreds of temp PNGs to disk unless `--frames-dir` is passed.
- Milestone 1 writes PNG only (per §10) and Milestone 3 owns encode.

### 11.5 Geometry storage

- **1:10m** vs 1:50m (leaning 1:10m: 1:50m looks coarse on 9:16 1080×1920 for small countries like Cyprus, Singapore, or Israel).
- **TopoJSON** (compact, preserves shared borders cleanly without slivers) vs FlatGeobuf vs simplified GeoJSON, paired with a tiny prebuilt metadata index (ISO, `ADM0_A3`, aliases, bboxes, label points) so `validate` runs in milliseconds without parsing full polygons.

### 11.6 Overlay style without a basemap

Transparent clips (`background: "transparent"`) may want highlights, traces, and callouts only. Make `tiles.basemap` optional when `background` is `transparent` (or whenever a bundled Natural Earth editorial base is selected per §11.2).

### 11.7 Checksum policy

Identical PNG checksums are the Milestone 1 bar **on one machine and one GL backend**. Cross-platform identity is a measured goal, not a v0 promise.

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

- [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/) — renderer; `jumpTo`, `areTilesLoaded`, `idle`
- [Natural Earth](https://www.naturalearthdata.com/) — public-domain Admin-0 geometry
- [PMTiles](https://docs.protomaps.com/pmtiles/) — single-file tile archives
- [Protomaps basemaps](https://docs.protomaps.com/basemaps/downloads) — OSM-derived PMTiles; ODbL attribution
- [Remotion](https://www.remotion.dev/) — React video-as-code; future adapter host
- [HyperFrames](https://hyperframes.heygen.com/) — HTML video-as-code; future adapter host
- GEOlayers 3 — After Effects incumbent this project is the open, code-first counterpart to

---

*TerraStudio v0 spec — pre-release. Implementation has not started.*

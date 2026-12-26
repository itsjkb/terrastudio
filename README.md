# TerraStudio

**Open-source, code-first, agent-ready GEOlayers on top of MapLibre GL JS.**

TerraStudio is a declarative motion-graphics layer for editorial maps: camera keyframes, country and region highlights with dimmed surroundings, traced borders and routes, callout pins, and insets. Scenes are files. Time is a clock you can seek. Output is a video or a transparent overlay you can drop into Remotion, HyperFrames, DaVinci Resolve, or an agent pipeline.

**Status: v0 complete (Milestones 1–4 shipped, `schemaVersion: "0.1"` frozen).** The npm workspaces monorepo (`@terrastudio/core`, `@terrastudio/driver`, `@terrastudio/cli`, `@terrastudio/data`) implements all four v0 milestones: `validate`, `snapshot --at/--keyframes`, `render` (BT.709 H.264 MP4, ProRes 4444 `.mov`, or straight-alpha PNG sequence via system `ffmpeg`), `cache warm`, minimal local `preview` (seek scrubber & camera coordinate picker), published JSON Schema (`schemas/scene-v0.1.schema.json`), frozen `--json` CLI envelopes, complete §7.1 error-catalog parity, and the frozen Remotion / HyperFrames seek adapter contract (`docs/adapter-contract.md`).

The full architecture contract lives in [`docs/v0-spec.md`](docs/v0-spec.md), editorial visual tokens live in [`docs/editorial-visual-spec.md`](docs/editorial-visual-spec.md), and the frozen adapter interface lives in [`docs/adapter-contract.md`](docs/adapter-contract.md).

---

## Why TerraStudio

MapLibre GL JS already draws maps. Editorial map video still has four gaps on top of it:

1. **No motion-graphics scene model.** MapLibre is a map SDK. It does not know about highlight windows, dimmed surroundings, border traces, callouts, or insets as a timed scene.
2. **No deterministic clock.** Interactive maps animate on the wall clock. Frame-by-frame capture needs `seek(timeSeconds)` so a slow machine changes render duration, never the picture.
3. **No geopolitical resolve.** Authors and agents say `"CY"` or `"Cyprus"`. Something has to turn that into stable geometry, with errors that fail the same way every time.
4. **No offline capture path.** Live tile CDNs flake under headless, frame-by-frame loads. Renders use a bundled Natural Earth 1:10m editorial basemap by default (or optional local Protomaps PMTiles), local Noto Sans fonts and glyphs, and a strict settle + resource-error check before each frame is saved.

GEOlayers 3 covers much of this inside After Effects. TerraStudio is the open, file-based counterpart: MIT-licensed, CLI-first, and writable by humans and agents.

---

## What TerraStudio is not

- **Not a custom map renderer.** MapLibre GL JS stays the renderer. TerraStudio drives it.
- **Not a browser timeline editor or full GUI.** Headless-first. `terrastudio preview` is strictly a minimal local seek preview and coordinate picker—never a timeline editor.
- **Not a generic multi-channel content workflow engine.** It renders map scenes. It does not run publishing calendars or asset pipelines.

---

## Scene DSL

Scenes are JSON (`schemaVersion: "0.1"`, frozen), typed in TypeScript, validated with Zod, and described by the generated JSON Schema [`schemas/scene-v0.1.schema.json`](schemas/scene-v0.1.schema.json) (`npm run schema:build`). Attach the schema via editor settings rather than adding a `$schema` key inside scene files (strict parsing rejects unknown keys). Canvas presets are `9:16` (1080×1920) and `16:9` (1920×1080). Themes are editorial 2D: `editorial-dark`, `editorial-light`, `caspian-night`. `tiles.basemap` is optional—omit it for the zero-config bundled Natural Earth editorial basemap (or basemap-free transparent overlays), or point it at a local Protomaps PMTiles archive for city-scale detail.

```json
{
  "schemaVersion": "0.1",
  "id": "cyprus-eastern-med-10s",
  "canvas": { "preset": "9:16", "fps": 30, "durationSeconds": 10, "background": "theme" },
  "theme": "editorial-dark",
  "camera": {
    "keyframes": [
      { "t": 0, "look": { "center": [33.0, 34.8], "zoom": 5.4 } },
      {
        "t": 2.5,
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
        "look": {
          "fit": {
            "regions": ["CY"],
            "padding": { "top": 220, "right": 80, "bottom": 280, "left": 80 },
            "maxZoom": 8.5
          }
        }
      },
      { "t": 10.0, "look": { "center": [33.4, 34.9], "zoom": 6.2 } }
    ]
  },
  "layers": [
    {
      "type": "regionHighlight",
      "id": "highlight-cy",
      "regions": ["CY"],
      "window": { "start": 2.2, "end": 10.0 },
      "dim": { "opacity": 0.58 },
      "fadeIn": 0.45,
      "fadeOut": 0.0
    },
    {
      "type": "trace",
      "id": "trace-cy-border",
      "window": { "start": 3.0, "end": 10.0 },
      "drawDuration": 2.5,
      "easing": "easeInOut",
      "source": { "kind": "regionBorder", "region": "CY" }
    },
    {
      "type": "callout",
      "id": "pin-cyprus",
      "window": { "start": 5.2, "end": 9.4 },
      "anchor": { "region": "CY", "at": "labelPoint" },
      "title": "Cyprus",
      "subtitle": "Eastern Mediterranean"
    }
  ]
}
```

The complete 10-second 9:16 worked example, including the inset, is in the [v0 spec](docs/v0-spec.md#69-worked-example-10-second-916-scene).

---

## CLI workflow

All v0 commands (`validate`, `snapshot`, `render`, `cache warm`, `preview`):

```text
npm install
npx playwright install chromium
npm run build

node packages/cli/dist/bin.js validate fixtures/cyprus-full.scene.json --json
node packages/cli/dist/bin.js snapshot fixtures/cyprus-full.scene.json --keyframes --out ./qa --json
node packages/cli/dist/bin.js render   fixtures/cyprus-full.scene.json --out ./out/cyprus.mp4 --json
node packages/cli/dist/bin.js render   overlay.scene.json --codec prores4444 --out ./out/overlay.mov --json
node packages/cli/dist/bin.js cache warm --scene pmtiles.scene.json --out ./cache/extract.pmtiles --json
node packages/cli/dist/bin.js preview  fixtures/cyprus-full.scene.json --port 4173 --json
```

| Command | Status | Role |
| --- | --- | --- |
| `validate` | **v0 (shipped)** | Schema, times, ISO/ADM0_A3/alias resolve, highlights/traces/callouts/insets, bundled Natural Earth / basemap-free transparent / local Protomaps PMTiles header & coverage check (`TILESET_COVERAGE_INCOMPLETE`, overzoom allowed), and local fonts/glyphs on disk. No browser. |
| `snapshot` | **v0 (shipped)** | Seek to `--at` times or `--keyframes` QA set (with frame-aligned filename dedup), settle main + visible insets, verify camera pose & resources, write PNG stills + `snapshot.json`. |
| `render` | **v0 (shipped)** | Seek every frame, settle main + visible insets, encode BT.709 H.264 MP4, ProRes 4444 `.mov`, or straight-alpha PNG sequence via system `ffmpeg` (stdin pipe default or `--frames-dir`). |
| `cache warm` | **v0 (shipped)** | Extract a regional PMTiles v3 archive covering the scene's exact deterministic sample set (`t = i/fps`, `durationSeconds`, and inset viewports) with readback verification. |
| `preview` | **v0 (shipped)** | Minimal loopback (`127.0.0.1`) seek scrubber & camera coordinate picker using the exact same `ClockCore.seek` + `TerraStudioMapDriver` path (not a timeline editor). |

`--json` writes a single structured object to stdout so agents can drive the loop: validate, snapshot keyframes, inspect, then render.

Keyframe QA: stills at `t = 0`, every camera keyframe, every layer window edge (plus trace completion), the last encoded frame, and the end pose. Only then encode.

---

## Architecture

```
Scene DSL  →  validate / resolve  →  seek(timeSeconds)  →  MapLibre jumpTo + settle  →  CLI capture
                                              │
                                              └── adapters: Remotion / HyperFrames / preview (same seek; docs/adapter-contract.md)
```

The **clock core** is a pure function of the resolved scene and `timeSeconds`. It returns camera, highlight opacity, trace progress, callouts, and insets. It does not use `requestAnimationFrame` or wall-clock playback.

Headless capture, for each frame:

1. `seek(i / fps)`
2. `map.jumpTo(...)` so the camera lands on the seeked pose in one step
3. Wait until tiles, style, local fonts/glyphs, overlays, camera pose, and zero resource errors are verified
4. Write the PNG

v0 is **CLI-first** (standalone video and transparent-overlay clips) with a frozen adapter contract ([`docs/adapter-contract.md`](docs/adapter-contract.md)) so thin Remotion and HyperFrames integrations wrap the exact same `seek` without a second animation system.

- **Geometry:** Natural Earth 1:10m Admin-0 (`5.1.1`, public domain), stored as compact TopoJSON + a prebuilt lightweight metadata index in `@terrastudio/data`, ISO 3166-1 plus an alias table, deterministic error codes.
- **Basemap & tiles:** Zero-config bundled Natural Earth 1:10m editorial basemap by default (public domain, no ODbL badge); optional local Protomaps PMTiles (`tiles.basemap`) for city-scale zooms with automatic `© OpenStreetMap` attribution; basemap omitted automatically on transparent overlays when `tiles.basemap` is not set. Local Noto Sans fonts and glyphs.
- **Stack:** npm workspaces monorepo (`@terrastudio/core`, `@terrastudio/driver`, `@terrastudio/cli`, `@terrastudio/data`), Playwright headless Chromium (`--gl auto|gpu|swiftshader`, MapLibre GL JS `5.24.2`), system `ffmpeg`.

---

## Roadmap

| Milestone | Status | Outcome |
| --- | --- | --- |
| **1 — Vertical slice** | **Shipped** | Monorepo, schema, clock, bundled NE 1:10m base, `editorial-dark`, Admin-0 highlight, `validate` + `snapshot`, resource-error & pose guards, identical still checksums per machine/GL backend |
| **2 — Editorial motion** | **Shipped** | Traces, callouts, aliases, `editorial-light` + `caspian-night`, 16:9, `--keyframes` QA set |
| **3 — Render** | **Shipped** | MP4 & transparent overlay via system `ffmpeg`, insets, local Protomaps PMTiles + auto OSM attribution, `cache warm` |
| **4 — Agent path** | **Shipped** | Published JSON Schema (`schemas/scene-v0.1.schema.json`), frozen `--json` envelopes, §7.1 error-catalog parity, `@terrastudio/core` + `@terrastudio/driver` Remotion/HyperFrames adapter contract (`docs/adapter-contract.md`), minimal local `terrastudio preview` |

2.5D / 3D tilted terrain is a later milestone, after editorial 2D is solid.

Locked engineering decisions (WebGL/checksums, two-tier basemap + transparent overlays, npm workspaces monorepo, Playwright + system `ffmpeg`, 1:10m TopoJSON + metadata index) are recorded in the [v0 spec](docs/v0-spec.md#11-engineering-decisions-locked).

---

## Repository

| Path | Contents |
| --- | --- |
| [`packages/data`](packages/data) | `@terrastudio/data`: Natural Earth 1:10m Admin-0 `5.1.1` TopoJSON, metadata index, bundled basemap, local Noto Sans fonts & glyphs |
| [`packages/core`](packages/core) | `@terrastudio/core` (+ `@terrastudio/core/browser`): strict `§6.1` Zod schema, JSON Schema generator, frozen `--json` envelopes & `§7.1` error catalog, region resolver, viewport-aware `look.fit` math, pure `ClockCore`, adapter host interfaces |
| [`packages/driver`](packages/driver) | `@terrastudio/driver`: 3 editorial themes (`editorial-dark`, `editorial-light`, `caspian-night`), MapLibre `5.24.2` style builder (bundled NE + local PMTiles), trace/callout/inset/attribution overlays, headless capture driver, `createSeekableAdapter`, minimal local preview UI |
| [`packages/cli`](packages/cli) | `@terrastudio/cli`: `terrastudio` CLI (`validate`, `snapshot`, `render`, `cache warm`, `preview`), loopback HTTP Range server, Playwright capture & system `ffmpeg` encoder |
| [`schemas`](schemas) | Published frozen JSON Schema [`schemas/scene-v0.1.schema.json`](schemas/scene-v0.1.schema.json) (`npm run schema:build`) |
| [`fixtures`](fixtures) | Milestone 1 (`cyprus-m1.scene.json`), Milestone 2 (`cyprus-m2.scene.json`), and full `§6.9` (`cyprus-full.scene.json`) scene fixtures |
| [`docs/v0-spec.md`](docs/v0-spec.md) | v0 architecture specification and locked engineering decisions |
| [`docs/editorial-visual-spec.md`](docs/editorial-visual-spec.md) | Editorial 2D palettes, typography, safe areas, motion grammar, and visual QA |
| [`docs/adapter-contract.md`](docs/adapter-contract.md) | Frozen v0 adapter contract for Remotion, HyperFrames, and local preview |
| [`LICENSE`](LICENSE) | MIT |

Run the full test suite (unit + headless MapLibre E2E) with `npm test`.

---

## License

[MIT](LICENSE) © 2026 itsjkb

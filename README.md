# TerraStudio

**Open-source, code-first, agent-ready GEOlayers on top of MapLibre GL JS.**

TerraStudio is a declarative motion-graphics layer for editorial maps: camera keyframes, country and region highlights with dimmed surroundings, traced borders and routes, callout pins, and insets. Scenes are files. Time is a clock you can seek. Output is a video or a transparent overlay you can drop into Remotion, HyperFrames, DaVinci Resolve, or an agent pipeline.

**Status: pre-release.** This repository currently holds the locked v0 architecture and visual specifications. There is no published npm package, CLI binary, or installable release yet.

The full architecture contract lives in [`docs/v0-spec.md`](docs/v0-spec.md), and concrete editorial palettes, typography, safe areas, and motion tokens live in [`docs/editorial-visual-spec.md`](docs/editorial-visual-spec.md).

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
- **Not a browser timeline editor or full GUI.** Headless-first. A minimal local preview and a camera coordinate picker may come later.
- **Not a generic multi-channel content workflow engine.** It renders map scenes. It does not run publishing calendars or asset pipelines.

---

## Scene DSL

Scenes are JSON (`schemaVersion: "0.1"`), typed in TypeScript and validatable with Zod. Canvas presets are `9:16` (1080×1920) and `16:9` (1920×1080). Themes are editorial 2D: `editorial-dark`, `editorial-light`, `caspian-night`. `tiles.basemap` is optional—omit it for the zero-config bundled Natural Earth editorial basemap (or basemap-free transparent overlays), or point it at a local Protomaps PMTiles archive for city-scale detail.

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

The intended commands, still unimplemented:

```text
terrastudio validate scene.scene.json --json
terrastudio snapshot scene.scene.json --at 0,2.5,5.5,7,9.5,10 --out ./qa --json
terrastudio render   scene.scene.json --out ./out/cyprus.mp4 --json
```

| Command | Role |
| --- | --- |
| `validate` | Schema, times, ISO/alias resolve, optional local tiles and coverage on disk. No browser. |
| `snapshot` | Seek to given times, settle, write PNG stills for QA. |
| `render` | Seek every frame, settle, encode MP4 or a transparent overlay via system `ffmpeg`. |

`--json` writes a single structured object to stdout so agents can drive the loop: validate, snapshot keyframes, inspect, then render.

Keyframe QA: stills at `t = 0`, every camera keyframe, every layer window edge (plus trace completion), the last encoded frame, and the end pose. Only then encode.

---

## Architecture

```
Scene DSL  →  validate / resolve  →  seek(timeSeconds)  →  MapLibre jumpTo + settle  →  CLI capture
                                              │
                                              └── later: Remotion / HyperFrames adapters (same seek)
```

The **clock core** is a pure function of the resolved scene and `timeSeconds`. It returns camera, highlight opacity, trace progress, callouts, and insets. It does not use `requestAnimationFrame` or wall-clock playback.

Headless capture, for each frame:

1. `seek(i / fps)`
2. `map.jumpTo(...)` so the camera lands on the seeked pose in one step
3. Wait until tiles, style, local fonts/glyphs, overlays, camera pose, and zero resource errors are verified
4. Write the PNG

v0 is **CLI-first** (standalone video and transparent-overlay clips). Thin Remotion and HyperFrames adapters wrap the same `seek` later; they do not get a second animation system.

- **Geometry:** Natural Earth 1:10m Admin-0 (`5.1.1`, public domain), stored as compact TopoJSON + a prebuilt lightweight metadata index in `@terrastudio/data`, ISO 3166-1 plus an alias table, deterministic error codes.
- **Basemap & tiles:** Zero-config bundled Natural Earth 1:10m editorial basemap by default (public domain, no ODbL badge); optional local Protomaps PMTiles (`tiles.basemap`) for city-scale zooms with automatic `© OpenStreetMap` attribution; basemap omitted automatically on transparent overlays when `tiles.basemap` is not set. Local Noto Sans fonts and glyphs.
- **Stack:** npm workspaces monorepo (`@terrastudio/core`, `@terrastudio/driver`, `@terrastudio/cli`, `@terrastudio/data`), Playwright headless Chromium (`--gl auto|gpu|swiftshader`, MapLibre GL JS `5.24.2`), system `ffmpeg`.

---

## Roadmap

| Milestone | Outcome |
| --- | --- |
| **1 — Vertical slice** | Monorepo, schema, clock, bundled NE 1:10m base, `editorial-dark`, Admin-0 highlight, `validate` + `snapshot`, resource-error & pose guards, identical still checksums per machine/GL backend |
| **2 — Editorial motion** | Traces, callouts, aliases, `editorial-light` + `caspian-night`, 16:9, `--keyframes` QA set |
| **3 — Render** | MP4 & transparent overlay via system `ffmpeg`, insets, local Protomaps PMTiles + auto OSM attribution, `cache warm` |
| **4 — Agent path** | Frozen `--json` envelopes, JSON Schema, `@terrastudio/core` + `@terrastudio/driver` adapter contract for Remotion / HyperFrames |

2.5D / 3D tilted terrain is a later milestone, after editorial 2D is solid.

Locked engineering decisions (WebGL/checksums, two-tier basemap + transparent overlays, npm workspaces monorepo, Playwright + system `ffmpeg`, 1:10m TopoJSON + metadata index) are recorded in the [v0 spec](docs/v0-spec.md#11-engineering-decisions-locked).

---

## Repository

| Path | Contents |
| --- | --- |
| [`docs/v0-spec.md`](docs/v0-spec.md) | v0 architecture specification and locked engineering decisions |
| [`docs/editorial-visual-spec.md`](docs/editorial-visual-spec.md) | Editorial 2D palettes, typography, safe areas, motion grammar, and visual QA |
| [`LICENSE`](LICENSE) | MIT |

There is nothing to install yet. When Milestone 1 lands, this README will gain real setup steps.

---

## License

[MIT](LICENSE) © 2026 itsjkb

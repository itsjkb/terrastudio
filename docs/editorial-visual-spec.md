# TerraStudio v0 editorial 2D visual specification

The opening map establishes place. A dim veil isolates the subject, a line draws its boundary or route, and a pin names it. An inset keeps the detail in view as the main camera pulls back.

This document defines the three built-in themes and their visual acceptance checks. The [v0 specification](v0-spec.md) governs scene fields, geometry, clock behavior, capture and milestone scope. Token names below describe renderer defaults. Authors can override only the fields in v0 spec §6.1. All measurements are output pixels at device pixel ratio 1, all times are seconds, and all colors are sRGB.

## 1. Palette and hierarchy

Every scene names its theme. Milestone 1 uses cool slate and a gold trace (`editorial-dark`). Milestone 2 adds warm paper with a plum trace (`editorial-light`) and deep teal with a stronger copper fill (`caspian-night`).

| Paint | `editorial-light` | `editorial-dark` | `caspian-night` |
| --- | --- | --- | --- |
| Land | `#F5F1E7` | `#26394A` | `#1B3033` |
| Water | `#CFE2E6` | `#132432` | `#07171F` |
| Admin-0 boundary | `#6A7C7D` | `#8298A8` | `#839998` |
| Quiet label | `#394E55` | `#B1C4D1` | `#B7CCC5` |
| Label halo | `#F5F1E7` | `#132432` | `#07171F` |
| Dim veil | `#5C6E78` | `#050C15` | `#02090F` |
| Highlight fill / opacity | `#F4A13B` / 0.35 | `#297EC1` / 0.35 | `#AF4129` / 0.54 |
| Highlight outline | `#803512` | `#89D5FF` | `#FF9860` |
| Trace | `#580721` | `#FFE49C` | `#FFF2BF` |
| Card surface and pin ring | `#FFFDF7` | `#102230` | `#0D1F23` |
| Card title | `#192D35` | `#F7FAFD` | `#FFF1D9` |
| Card subtitle | `#42595F` | `#BED1DF` | `#D9C2A6` |
| Pin center | `#BD431B` | `#FFCA63` | `#FF954D` |
| Inset frame | `#52686D` | `#97B8CD` | `#D89F6E` |
| Inset shadow / opacity | `#12232E` / 0.22 | `#02070C` / 0.38 | `#02090F` / 0.44 |
| Attribution surface | `#FFFDF7` | `#102230` | `#0D1F23` |
| Attribution text | `#273F47` | `#BED1DF` | `#D9C2A6` |

Use `#RRGGBB` for the palette. Scene color overrides accept exactly `#RRGGBB` or `#RRGGBBAA` with case-insensitive hex digits (v0 spec §6.1). The final byte, when present, multiplies opacity by `AA / 255` after hex decoding. Paint back to front. Use opacity 1 unless specified. A supplied scene value replaces its individual default, including an explicit opacity of zero.

| Pass | Treatment shared by all themes |
| --- | --- |
| Basemap | Flat water, land, then 1 px Admin-0 boundaries at 0.55 opacity. Keep labels below editorial layers. Omit terrain, textures, road shields and POI icons. |
| Geographic layers | Preserve scene order across highlights and traces. Within one highlight, dim the complement of the selected features, then paint fill and a 2.5 px outline. Deduplicate resolved regions before painting. |
| Dim | Only a supplied `dim` object enables the mask. Its opacity defaults to 0.55. Apply one mask per layer. Multiple layers compound in order. |
| Trace | Solid 3.5 px line with round joins and caps. Use round joins on outlines too. Widths stay constant in screen space through zooms. |
| Screen overlays | Draw callouts and insets in their relative scene order, then the attribution badge above every layer. |

## 2. Typography and overlays

Use pinned local Noto Sans faces and matching local MapLibre glyphs. Package the used weights, wait for required faces and glyphs before capture, and exclude system font substitution. Preserve the supplied casing. Use zero tracking and upright text throughout.

| Role | Size / line height | Weight | Treatment |
| --- | --- | --- | --- |
| Basemap label | 22 / 28 | 500 | 2 px halo at 0.85 opacity, centered |
| Callout title | 34 / 42 | 700 | Left aligned |
| Callout subtitle | 24 / 32 | 500 | Left aligned, 4 px below title |
| Attribution | 20 / 28 | 600 | Centered on one line |

**Basemap.** Use the bundled Natural Earth editorial base for a themed canvas with no `tiles.basemap` specified. Use one label candidate per Admin-0 feature at its label point, suppress collisions and omit labels inside insets. Omit the base label for any feature with a region-anchored callout for the whole scene so text never sits under its pin or pops in during fades. For local Protomaps, keep the same hierarchy and allow settlement names at zoom 9 and above. A transparent scene with no basemap draws only its authored overlays.

**Callout.** Project the anchor after each `jumpTo`. Center a 14 px disc with a 3 px outside ring on that exact point. Give the opaque card a 10 px radius and 20 px horizontal and 16 px vertical padding. Size to the widest line with a maximum outer width of 420 px. Keep each text field on one line, ellipsize overflow and omit the gap for an absent subtitle. Aim for unabbreviated copy in the QA stills.

Center the nearest card edge on the requested side, 30 px from the pin center. For `above` (default) the bottom midpoint is at `(pinX, pinY − 30)`. Mirror for `below` or use the right or left midpoint for `left` or `right` respectively. Never move the pin to fit the card. Authors adjust placement or framing for collisions.

**Inset.** Clip the map to a rectangle with a 12 px corner radius. Overlay a 2 px inside frame and cast a shadow with offset (0, 6), blur 16 and spread 0. Chrome consumes no viewport pixels. Use the parent theme, static region fills and outlines with no dim, and static traces at 100% progress. Fade the entire framed map and shadow as one group.

## 3. Safe areas and attribution

Default `look.fit.padding` reserves space for titles above and captions below. The origin is top left. Pairs in the last column are the bottom-right outer corner of the attribution badge.

| Preset | Viewport | Top / right / bottom / left | Fit area | Fit center | Badge anchor |
| --- | --- | --- | --- | --- | --- |
| `9:16` | 1080 × 1920 | 220 / 80 / 280 / 80 | 920 × 1420 | (540, 930) | (1000, 1640) |
| `16:9` | 1920 × 1080 | 96 / 144 / 144 / 144 | 1632 × 840 | (960, 516) | (1776, 936) |

Explicit padding replaces the defaults. A scalar sets all four edges. Keep both opposing sums strictly smaller than the corresponding viewport dimension. Padding affects fit only. It never crops the map, moves an explicit camera or shifts attribution. Keep important text and pins inside the safe area. Leave the badge rectangle plus 12 px clearance free of other annotations when credit is active.

Insets default to 24 px on each side of their own viewport. For normalized frame `(x, y, width, height)` on canvas `W × H`, use `Math.round` on each edge separately.

~~~text
L = round(x * W)     R = round((x + width) * W)
T = round(y * H)     B = round((y + height) * H)
viewport = (R − L) × (B − T)
~~~

Both dimensions must be at least 1 before checking padding. Use these same integer bounds for fit, map creation and compositing. A small inset can use explicit smaller padding.

**Attribution.** When a local Protomaps / OSM basemap is active, burn in one **© OpenStreetMap** badge on the composite, including snapshots, inset scenes and transparent exports with that source. Draw a 232 × 44 px opaque plate with 6 px radius at the fixed anchor above. Keep it undimmed at full opacity for every frame. TerraStudio draws it with MapLibre's interactive attribution control disabled. No OSM badge appears for a bundled Natural Earth map alone or a basemap-free overlay.

## 4. Motion grammar

Drive every change from `seek(t)`. For a positive span, clamp the elapsed fraction `u` to [0, 1] before easing. Evaluate these functions directly in the clock. Disable browser transitions and MapLibre fades.

| Easing | Value | Editorial use |
| --- | --- | --- |
| `linear` | `u` | Default trace, all opacity ramps |
| `easeIn` | `u³` | Accelerate into a cut |
| `easeOut` | `1 − (1 − u)³` | Settle on a destination |
| `easeInOut` | `4u³` below 0.5, otherwise `1 − 4(1 − u)³` | Default camera, deliberate border reveal |

**Camera.** Ease into the destination keyframe using the map-space interpolation in v0 spec §6.4. Favor north-up, pitch 0, a 2–3 s approach and a stationary hold during the draw. Repeat the same resolved pose to hold. Begin the pullback after viewers have read the label.

**Layer windows.** Follow the visibility rules in v0 spec §5.2. A zero-width window always has opacity 0, including at scene end. For a positive window use `[start, end)` when `end < durationSeconds` and `[start, end]` when `end === durationSeconds`. Outside that interval the layer is invisible. In a 10 s scene, two zero-fade highlights on `[0, 5)` and `[5, 10]` switch cleanly at 5 s. Only the second dim mask paints at frame 150 at 30 fps.

Inside the window, ramp from zero to full over the entrance and from full to zero over the final exit span. A zero fade skips that ramp. For a positive window shorter than the sum of fades, scale both spans proportionally to fit. See v0 spec §6.1 for layer defaults and v0 spec §6.6 for trace draw bounds.

| Layer | Default entrance / exit | Treatment |
| --- | --- | --- |
| Highlight | 0.40 / 0.30 | Multiply dim, fill and outline opacity by the same ramp. Begin just before the camera settles. |
| Trace | No entrance fade / 0 | Draw over `drawDuration`, by default the whole window. Ease the cumulative length fraction once across all parts. Draw nothing at zero progress. Hold the completed path for the remaining time. Exit fades opacity without retracting the line. |
| Callout | 0.20 / 0.20 | Fade the entire pin and card together. Keep placement fixed relative to the projected anchor. |
| Inset | 0.30 / 0.30 | Fade in ahead of the pullback. Keep the rectangle and its own camera fixed. |

For a visible hold, finish drawing before the exit fade and allow at least one complete frame at full strength. A trace using its entire `[3, 6)` window to draw disappears at 6 s. Setting `drawDuration` to 2 s with zero exit fade shows the complete line from 5 s up to the cut.

**Alpha.** Clear unpainted areas to transparent black for overlay output. Capture the settled page, including map canvases and HTML overlays, with Playwright `page.screenshot({ omitBackground: true, scale: "css", animations: "disabled" })` as specified in v0 spec §5.3. Chromium delivers straight-alpha PNG pixels. Preserve them without a second unpremultiply step. Keep partial coverage at strokes, rounded corners, masks and shadow edges. A requested dim still paints the region's surroundings on a transparent canvas.

**Video color.** For H.264 MP4, convert RGB to Y′CbCr with the BT.709 matrix and tag the matrix, primaries and transfer characteristics as BT.709 (v0 spec §8.3). Check palette values in the source PNG. Chroma subsampling and lossy encoding can change individual video pixels.

## 5. Reference sequence

The [worked scene in v0 spec §6.9](v0-spec.md#69-worked-example-10-second-916-scene) follows Natural Earth 1:10m Admin-0 5.1.1. Frame the **Cyprus feature** (`CY`, `CYP`, alias `Cyprus`). The dataset splits the island into multiple features. `trace-cy-border` follows the selected feature's exterior rings, including inland boundaries. Calling this a coastline would misrepresent the trace. Place `pin-cyprus` on the verified interior `CY` label point in the metadata index (v0 spec §11.6). The card above it reads **Cyprus** and **Eastern Mediterranean**. The former Nicosia point `[33.3823, 35.1856]` falls outside that feature.

Use `editorial-dark` and the portrait safe area. The lower-left inset at `(0.08, 0.62, 0.38, 0.22)` occupies `[86, 497) × [1190, 1613)`. Its **411 × 423** viewport fits the same feature in **363 × 375** after 24 px padding per side. The main subject and inset should both remain legible during the pullback.

| Time | Expected picture at 30 fps |
| --- | --- |
| 0 | Eastern Mediterranean, zoom 5.4, clean base |
| 2.2 → 2.65 | Fade the highlight in over 0.45 s. At the 2.5 s fit the ramp is 2/3. At full strength dim is 0.58 and fill is 0.35. |
| 3 → 5.5 | Draw with `easeInOut` over 2.5 s. At 4.25 s half the combined perimeter is drawn. The complete border and highlight hold through 10 s with zero exit fades. |
| 5.2 → 5.4 | Fade in the pin and card above the anchor. |
| 6.8 → 7.1 | Fade in the inset. At 7 s it is at 2/3 opacity and the main camera begins its 3 s pullback. |
| 9.2 → 9.4 | Fade out the callout. At 9.5 s the inset is still fully visible. |
| 9.7 → 10 | Fade out the inset. Encoded frame 299 at `299/30` has 1/9 inset opacity. A separate `seek(10)` shows the end pose with the inset gone. |

## 6. Visual QA

These are acceptance checks for the planned renderer. Derive fixtures from the full v0 spec §6.9 scene. Keep only `highlight-cy` for Milestone 1, omit only `inset-cy` for Milestone 2 and use the full scene for Milestone 3. For landscape variants, change the preset and omit explicit main camera fit padding to exercise the landscape defaults.

Inspect native-size PNGs at camera keys, layer edges, fade midpoints and draw completion. Include the last encoded sample and the scene end separately. Review the composition at half size too.

- **Milestone 1 · Camera and highlight.** Use the portrait base, camera and highlight only. Check the applied camera and required assets before comparing pixels. Inspect the fit, clean boundary, region holes and undoubled dim at 2.5 and 2.65 s. Repeat the same timestamps in reverse order and a fresh browser. Require identical checksums of the PNG file bytes on the same machine and GL backend. A missing required resource must prevent capture.
- **Milestone 2 · Stroke and pin.** Add the trace and callout. Test both presets and all three themes. Check for stray starting dots, joins across disjoint rings, clipped text and pin drift. At full strength require the disc center within 1 px of the projected anchor. Check title and subtitle against the card at a minimum 4.5:1 relative luminance contrast. Check the trace against the filled subject at 3:1 or higher using the default palette.
- **Milestone 3 · Composite.** Check the inset viewport, edge clearance, static contents and fade samples above. Inspect the credit on a separate local OSM run, including its first and last frames. Require at least 4.5:1 text contrast on the badge. Check its absence on the Natural Earth and basemap-free fixtures. Composite the alpha sequence over black, white and saturated magenta. Reject matte rectangles, dark or pale fringes, disappearing thin lines and opaque gaps outside painted areas.
- **Milestone 3 · H.264 color.** Verify the 300-frame MP4. Inspect the stream with `ffprobe` and require `color_space`, `color_primaries` and `color_transfer` to read `bt709` and `color_range` to read `tv`. Check that the recorded FFmpeg arguments include the limited-range conversion and output tags from v0 spec §8.3.

~~~text
-vf scale=out_color_matrix=bt709:out_range=tv,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv -colorspace bt709 -color_primaries bt709 -color_trc bt709
~~~

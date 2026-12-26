import { z } from "zod";
import { PRESET_DIMS, viewportMinZoom } from "./math.js";

export const FiniteNumber = z.number().finite();

export const SlugId = z.string().regex(/^[a-zA-Z0-9_-]+$/, {
  message: "id must contain only ASCII letters, digits, hyphens, and underscores",
});

export const HexColor = z.string().regex(/^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, {
  message: "color must be #RRGGBB or #RRGGBBAA hex",
});

export const LocalAssetPath = z.string().min(1).refine((s) => !s.includes("://"), {
  message: "path must be a local filesystem path (no URI schemes)",
});

export const BasemapRef = z.string().min(1).refine(
  (s) => !s.includes("://") && (!s.startsWith("cache:") || /^cache:[a-zA-Z0-9_-]+$/.test(s)),
  { message: "basemap must be a local path or cache:<slug> key (no URI schemes)" },
);

export const LngLat = z.tuple([FiniteNumber.gte(-180).lte(180), FiniteNumber.gte(-90).lte(90)]);

export const Easing = z.enum(["linear", "easeIn", "easeOut", "easeInOut"]);

export const CanvasPreset = z.enum(["9:16", "16:9"]);

export const ThemeId = z.enum(["editorial-light", "editorial-dark", "caspian-night"]);

export const RegionRef = z.union([
  z.string().min(1),
  z
    .object({
      iso: z.string().min(1).optional(),
      alias: z.string().min(1).optional(),
      adminLevel: z.union([z.literal(0), z.literal(1)]).optional(),
    })
    .strict()
    .refine((v) => Boolean(v.iso || v.alias), { message: "region ref needs iso or alias" }),
]);

export const CameraLookExplicit = z
  .object({
    center: LngLat,
    zoom: FiniteNumber,
    bearing: FiniteNumber.default(0),
    pitch: FiniteNumber.gte(0).lte(60).default(0),
  })
  .strict();

export const CameraLookFit = z
  .object({
    fit: z
      .object({
        regions: z.array(RegionRef).min(1),
        padding: z
          .union([
            FiniteNumber.gte(0),
            z
              .object({
                top: FiniteNumber.gte(0),
                right: FiniteNumber.gte(0),
                bottom: FiniteNumber.gte(0),
                left: FiniteNumber.gte(0),
              })
              .strict(),
          ])
          .optional(),
        maxZoom: FiniteNumber.optional(),
      })
      .strict(),
    bearing: FiniteNumber.default(0),
    pitch: FiniteNumber.gte(0).lte(60).default(0),
  })
  .strict();

export const CameraLook = z.union([CameraLookExplicit, CameraLookFit]);

export const CameraKeyframe = z
  .object({
    t: FiniteNumber,
    look: CameraLook,
    easing: Easing.default("easeInOut"),
  })
  .strict();

export const TimeWindow = z
  .object({
    start: FiniteNumber,
    end: FiniteNumber,
  })
  .strict()
  .refine((w) => w.end >= w.start, { message: "end must be >= start" });

export const RegionHighlightLayer = z
  .object({
    type: z.literal("regionHighlight"),
    id: SlugId,
    regions: z.array(RegionRef).min(1),
    window: TimeWindow,
    dim: z
      .object({
        opacity: FiniteNumber.gte(0).lte(1).default(0.55),
        color: HexColor.optional(),
      })
      .strict()
      .optional(),
    fill: z
      .object({
        color: HexColor.optional(),
        opacity: FiniteNumber.gte(0).lte(1).optional(),
      })
      .strict()
      .optional(),
    stroke: z
      .object({
        color: HexColor.optional(),
        width: FiniteNumber.positive().optional(),
      })
      .strict()
      .optional(),
    fadeIn: FiniteNumber.gte(0).default(0.4),
    fadeOut: FiniteNumber.gte(0).default(0.3),
  })
  .strict();

export const TraceSource = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("regionBorder"),
      region: RegionRef,
    })
    .strict(),
  z
    .object({
      kind: z.literal("route"),
      coordinates: z.array(LngLat).min(2),
    })
    .strict(),
  z
    .object({
      kind: z.literal("geojson"),
      path: LocalAssetPath,
    })
    .strict(),
]);

export const TraceStroke = z
  .object({
    color: HexColor.optional(),
    width: FiniteNumber.positive().optional(),
  })
  .strict();

export const TraceLayer = z
  .object({
    type: z.literal("trace"),
    id: SlugId,
    window: TimeWindow,
    drawDuration: FiniteNumber.gte(0).optional(),
    easing: Easing.default("linear"),
    source: TraceSource,
    stroke: TraceStroke.optional(),
    fadeOut: FiniteNumber.gte(0).default(0),
  })
  .strict();

export const InsetTrace = z
  .object({
    id: SlugId,
    source: TraceSource,
    stroke: TraceStroke.optional(),
  })
  .strict();

export const CalloutLayer = z
  .object({
    type: z.literal("callout"),
    id: SlugId,
    window: TimeWindow,
    anchor: z.union([
      z.object({ lngLat: LngLat }).strict(),
      z
        .object({
          region: RegionRef,
          at: z.enum(["centroid", "labelPoint"]).default("labelPoint"),
        })
        .strict(),
    ]),
    title: z.string().min(1),
    subtitle: z.string().optional(),
    placement: z.enum(["above", "below", "left", "right"]).default("above"),
    fadeIn: FiniteNumber.gte(0).default(0.2),
    fadeOut: FiniteNumber.gte(0).default(0.2),
  })
  .strict();

export const InsetLayer = z
  .object({
    type: z.literal("inset"),
    id: SlugId,
    window: TimeWindow,
    frame: z
      .object({
        x: FiniteNumber,
        y: FiniteNumber,
        width: FiniteNumber.gt(0),
        height: FiniteNumber.gt(0),
      })
      .strict(),
    look: CameraLook,
    regions: z.array(RegionRef).optional(),
    traces: z.array(InsetTrace).optional(),
    fadeIn: FiniteNumber.gte(0).default(0.3),
    fadeOut: FiniteNumber.gte(0).default(0.3),
  })
  .strict();

export const SceneV0Base = z
  .object({
    schemaVersion: z.literal("0.1"),
    id: SlugId,
    title: z.string().optional(),
    canvas: z
      .object({
        preset: CanvasPreset,
        fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]).default(30),
        durationSeconds: FiniteNumber.positive().lte(120),
        background: z.enum(["theme", "transparent"]).default("theme"),
      })
      .strict(),
    theme: ThemeId,
    tiles: z
      .object({
        basemap: BasemapRef.optional(),
      })
      .strict()
      .optional(),
    camera: z
      .object({
        keyframes: z.array(CameraKeyframe).min(1),
      })
      .strict(),
    layers: z.array(
      z.discriminatedUnion("type", [
        RegionHighlightLayer,
        TraceLayer,
        CalloutLayer,
        InsetLayer,
      ]),
    ),
  })
  .strict();

export type SceneV0Type = z.infer<typeof SceneV0Base>;
export type CameraLookType = z.infer<typeof CameraLook>;
export type RegionRefType = z.infer<typeof RegionRef>;
export type RegionHighlightLayerType = z.infer<typeof RegionHighlightLayer>;
export type SceneLayerType = SceneV0Type["layers"][number];

/**
 * Full §6.1 SceneV0 schema including domain superRefine checks (using all cascade rules).
 * Note: Milestone layer-type filtering (LAYER_TYPE_UNSUPPORTED, cascade rule 7) is applied in validateScene.
 */
export const SceneV0 = SceneV0Base.superRefine((scene, ctx) => {
  const dims = PRESET_DIMS[scene.canvas.preset as keyof typeof PRESET_DIMS];
  const dur = scene.canvas.durationSeconds;
  const durValid = Number.isFinite(dur) && dur > 0 && dur <= 120;
  const fpsValid = [24, 25, 30, 60].includes(scene.canvas.fps);

  let frameCountValid = false;
  if (durValid && fpsValid) {
    if (Math.round(dur * scene.canvas.fps) < 1) {
      ctx.addIssue({
        code: "custom",
        path: ["canvas", "durationSeconds"],
        message: "DURATION_TOO_SHORT",
      });
    } else {
      frameCountValid = true;
    }
  }

  const checkZoom = (
    look: z.infer<typeof CameraLook>,
    heightPx: number,
    basePath: (string | number)[],
  ) => {
    if (!look || typeof look !== "object") return;
    const minZ = viewportMinZoom(heightPx);
    if ("center" in look) {
      if (Number.isFinite(look.zoom) && (look.zoom < minZ || look.zoom > 22)) {
        ctx.addIssue({
          code: "custom",
          path: [...basePath, "zoom"],
          message: "CAMERA_ZOOM_OUT_OF_RANGE",
        });
      }
    } else if (
      "fit" in look &&
      look.fit &&
      look.fit.maxZoom !== undefined &&
      Number.isFinite(look.fit.maxZoom) &&
      (look.fit.maxZoom < minZ || look.fit.maxZoom > 22)
    ) {
      ctx.addIssue({
        code: "custom",
        path: [...basePath, "fit", "maxZoom"],
        message: "CAMERA_ZOOM_OUT_OF_RANGE",
      });
    }
  };

  const kfs = scene.camera.keyframes;
  if (kfs.length > 0) {
    const firstT = kfs[0].t;
    const firstOutOfRange = frameCountValid && Number.isFinite(firstT) && (firstT < 0 || firstT > dur);
    if (Number.isFinite(firstT) && !firstOutOfRange && firstT !== 0) {
      ctx.addIssue({
        code: "custom",
        path: ["camera", "keyframes", 0, "t"],
        message: "CAMERA_MISSING_T0",
      });
    }
    for (let i = 0; i < kfs.length; i++) {
      if (
        i > 0 &&
        Number.isFinite(kfs[i].t) &&
        Number.isFinite(kfs[i - 1].t) &&
        kfs[i].t <= kfs[i - 1].t
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["camera", "keyframes", i, "t"],
          message: "CAMERA_TIME_ORDER",
        });
      }
      if (frameCountValid && Number.isFinite(kfs[i].t) && (kfs[i].t < 0 || kfs[i].t > dur)) {
        ctx.addIssue({
          code: "custom",
          path: ["camera", "keyframes", i, "t"],
          message: "TIME_OUT_OF_RANGE",
        });
      }
      if (dims) checkZoom(kfs[i].look, dims.height, ["camera", "keyframes", i, "look"]);
    }
  }

  const seenIds = new Set<string>();
  scene.layers.forEach((layer, idx) => {
    if (seenIds.has(layer.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["layers", idx, "id"],
        message: "DUPLICATE_LAYER_ID",
      });
    }
    seenIds.add(layer.id);
    const wFinite = Number.isFinite(layer.window.start) && Number.isFinite(layer.window.end);
    if (frameCountValid && wFinite && (layer.window.start < 0 || layer.window.end > dur)) {
      ctx.addIssue({
        code: "custom",
        path: ["layers", idx, "window"],
        message: "TIME_OUT_OF_RANGE",
      });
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
      ctx.addIssue({
        code: "custom",
        path: ["layers", idx, "drawDuration"],
        message: "TRACE_DRAW_DURATION_EXCEEDS_WINDOW",
      });
    }
    if (layer.type === "inset") {
      const f = layer.frame;
      const fValid =
        Number.isFinite(f.x) &&
        Number.isFinite(f.y) &&
        Number.isFinite(f.width) &&
        Number.isFinite(f.height) &&
        f.width > 0 &&
        f.height > 0;
      if (fValid) {
        if (f.x < 0 || f.y < 0 || f.x + f.width > 1 || f.y + f.height > 1) {
          ctx.addIssue({
            code: "custom",
            path: ["layers", idx, "frame"],
            message: "INSET_FRAME_OVERFLOW",
          });
        } else if (dims) {
          const widthPx = Math.round((f.x + f.width) * dims.width) - Math.round(f.x * dims.width);
          const heightPx =
            Math.round((f.y + f.height) * dims.height) - Math.round(f.y * dims.height);
          if (widthPx < 1 || heightPx < 1) {
            ctx.addIssue({
              code: "custom",
              path: ["layers", idx, "frame"],
              message: "INSET_FRAME_TOO_SMALL",
            });
          } else {
            checkZoom(layer.look, heightPx, ["layers", idx, "look"]);
          }
        }
      }
      if (layer.traces) {
        const seenTraceIds = new Set<string>();
        layer.traces.forEach((tr, tIdx) => {
          if (seenTraceIds.has(tr.id)) {
            ctx.addIssue({
              code: "custom",
              path: ["layers", idx, "traces", tIdx, "id"],
              message: "DUPLICATE_LAYER_ID",
            });
          }
          seenTraceIds.add(tr.id);
        });
      }
    }
  });
});

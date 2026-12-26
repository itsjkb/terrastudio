import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DATASET_VERSION,
  getBundledAssetPaths,
  getRegionGeometry,
  loadRegionIndex,
  type RegionIndexFile,
  type RegionMetadata,
} from "@terrastudio/data";
import type { MultiLineString } from "geojson";
import { z } from "zod";
import { evaluateCamera } from "./clock.js";
import { type ErrorCode, formatPath, type ValidationIssue } from "./errors.js";
import { type ResolvedCameraPose, resolveFitCamera } from "./fit.js";
import {
  clampMercatorY,
  computeInsetRect,
  DEFAULT_FIT_PADDING,
  type EasingName,
  INSET_DEFAULT_PADDING,
  type InsetPixelRect,
  lngLatToMercator,
  mercatorToLngLat,
  normalizeBearing,
  parseHexColor,
  PRESET_DIMS,
  viewportMinZoom,
} from "./math.js";
import {
  computeViewportBbox,
  readPmtilesHeaderFromFile,
  validatePmtilesCoverage,
  type ViewportSample,
} from "./pmtiles.js";
import { resolveRegionRef } from "./resolver.js";
import {
  BasemapRef,
  CalloutLayer,
  CameraKeyframe,
  type CameraLookType,
  CanvasPreset,
  FiniteNumber,
  InsetLayer,
  RegionHighlightLayer,
  RegionRef,
  type RegionRefType,
  type SceneV0Type,
  SlugId,
  ThemeId,
  TraceLayer,
} from "./schema.js";
import {
  extractRegionExteriorRings,
  loadTraceGeoJson,
  type PrecomputedTraceGeometry,
  precomputeTraceLines,
  THEME_TRACE_DEFAULTS,
} from "./trace.js";

export type BasemapKind = "bundled-natural-earth" | "pmtiles" | "none";

export interface PmtilesHeaderSummary {
  minZoom: number;
  maxZoom: number;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

export interface ResolvedKeyframe {
  t: number;
  easing: EasingName;
  pose: ResolvedCameraPose;
  mercator: [number, number];
}

export interface ThemeRegionDefaults {
  dimColor: string;
  dimOpacity: number;
  fillColor: string;
  fillOpacity: number;
  strokeColor: string;
  strokeOpacity: number;
  strokeWidth: number;
}

export const THEME_REGION_DEFAULTS: Record<SceneV0Type["theme"], ThemeRegionDefaults> = {
  "editorial-light": {
    dimColor: "#5C6E78",
    dimOpacity: 0.55,
    fillColor: "#F4A13B",
    fillOpacity: 0.35,
    strokeColor: "#803512",
    strokeOpacity: 1,
    strokeWidth: 2.5,
  },
  "editorial-dark": {
    dimColor: "#050C15",
    dimOpacity: 0.55,
    fillColor: "#297EC1",
    fillOpacity: 0.35,
    strokeColor: "#89D5FF",
    strokeOpacity: 1,
    strokeWidth: 2.5,
  },
  "caspian-night": {
    dimColor: "#02090F",
    dimOpacity: 0.55,
    fillColor: "#AF4129",
    fillOpacity: 0.54,
    strokeColor: "#FF9860",
    strokeOpacity: 1,
    strokeWidth: 2.5,
  },
};

export interface ResolvedRegionHighlightLayer {
  type: "regionHighlight";
  id: string;
  regions: string[]; // deduplicated ADM0_A3 codes in scene order
  window: { start: number; end: number };
  fadeIn: number;
  fadeOut: number;
  dim: {
    enabled: boolean;
    color: string; // #RRGGBB
    baseOpacity: number; // opacity * AA/255
  };
  fill: {
    color: string; // #RRGGBB
    baseOpacity: number; // opacity * AA/255
  };
  stroke: {
    color: string; // #RRGGBB
    baseOpacity: number; // AA/255
    width: number;
  };
}

export interface ResolvedTraceLayer {
  type: "trace";
  id: string;
  window: { start: number; end: number };
  drawDuration: number;
  easing: EasingName;
  fadeOut: number;
  sourceKind: "regionBorder" | "route" | "geojson";
  regionCode?: string; // ADM0_A3 when sourceKind === "regionBorder"
  stroke: {
    color: string; // #RRGGBB
    baseOpacity: number; // AA/255
    width: number;
  };
  geometry: PrecomputedTraceGeometry;
}

export interface ResolvedCalloutLayer {
  type: "callout";
  id: string;
  window: { start: number; end: number };
  anchor: [number, number]; // [lng, lat]
  regionCode?: string; // ADM0_A3 when anchored to a region
  anchorMode?: "centroid" | "labelPoint";
  title: string;
  subtitle?: string;
  placement: "above" | "below" | "left" | "right";
  fadeIn: number;
  fadeOut: number;
}

export interface ResolvedInsetTrace {
  id: string;
  sourceKind: "regionBorder" | "route" | "geojson";
  regionCode?: string;
  stroke: {
    color: string; // #RRGGBB
    baseOpacity: number; // AA/255
    width: number;
  };
  geometry: MultiLineString; // static 100% drawn geometry
}

export interface ResolvedInsetLayer {
  type: "inset";
  id: string;
  window: { start: number; end: number };
  frame: { x: number; y: number; width: number; height: number };
  pixelRect: InsetPixelRect;
  camera: ResolvedCameraPose;
  regions: string[]; // deduplicated ADM0_A3 codes
  regionStyle: {
    fill: { color: string; opacity: number };
    stroke: { color: string; opacity: number; width: number };
  };
  traces: ResolvedInsetTrace[];
  fadeIn: number;
  fadeOut: number;
}

export type ResolvedLayer =
  | ResolvedRegionHighlightLayer
  | ResolvedTraceLayer
  | ResolvedCalloutLayer
  | ResolvedInsetLayer;

export interface ResolvedRegionEntry {
  ref: string;
  adm0A3: string;
  name: string;
}

export interface ResolvedScene {
  schemaVersion: "0.1";
  id: string;
  title?: string;
  datasetVersion: typeof DATASET_VERSION;
  canvas: {
    preset: "9:16" | "16:9";
    width: number;
    height: number;
    fps: 24 | 25 | 30 | 60;
    durationSeconds: number;
    frameCount: number;
    background: "theme" | "transparent";
  };
  theme: SceneV0Type["theme"];
  basemap: {
    kind: BasemapKind;
    attributionRequired: boolean;
    resolvedPath?: string;
    pmtilesHeader?: PmtilesHeaderSummary;
  };
  camera: {
    keyframes: ResolvedKeyframe[];
  };
  /** All resolved scene layers in authored painter's z-order. */
  layers: ResolvedLayer[];
  /** Typed subsets preserving authored order. */
  regionLayers: ResolvedRegionHighlightLayer[];
  traceLayers: ResolvedTraceLayer[];
  calloutLayers: ResolvedCalloutLayer[];
  insetLayers: ResolvedInsetLayer[];
  /** Deduplicated ADM0_A3 codes anchored by positive-window region callouts (suppress basemap labels for whole scene). */
  calloutRegionCodes: string[];
  /** Deduplicated country names/aliases for calloutRegionCodes (used to suppress PMTiles country place labels). */
  calloutRegionNames: string[];
  resolvedRegions: ResolvedRegionEntry[];
}

export interface ValidateSummary {
  ok: true;
  schemaVersion: "0.1";
  id: string;
  datasetVersion: typeof DATASET_VERSION;
  durationSeconds: number;
  fps: 24 | 25 | 30 | 60;
  frameCount: number;
  canvas: { preset: "9:16" | "16:9"; width: number; height: number };
  basemap: { kind: BasemapKind; attributionRequired: boolean };
  resolvedRegions: ResolvedRegionEntry[];
  warnings: ValidationIssue[];
}

export type ValidateSceneResult =
  | {
      ok: true;
      scene: SceneV0Type;
      resolved: ResolvedScene;
      summary: ValidateSummary;
      warnings: ValidationIssue[];
    }
  | {
      ok: false;
      errors: ValidationIssue[];
      warnings: ValidationIssue[];
    };

export interface ValidateSceneOptions {
  scenePath?: string;
  /** Default Milestone 3: all v0 layer types (regionHighlight, trace, callout, inset). */
  supportedLayerTypes?: ReadonlySet<string>;
  /** Default Milestone 3: all 3 editorial themes (editorial-light, editorial-dark, caspian-night). */
  supportedThemes?: ReadonlySet<string>;
  /** Default Milestone 3: true (local Protomaps PMTiles + cache:<slug> + auto OSM attribution enabled). */
  allowExternalBasemap?: boolean;
  /** Default Milestone 3: true (full alias table + _eh resolution). */
  allowAliases?: boolean;
  /** Default true: verify bundled fonts/glyphs/basemap assets and optional PMTiles exist/validate on disk. */
  checkAssetsOnDisk?: boolean;
  /** Optional override for bundled assets directory (used by unit tests for L3 missing-asset checks). */
  bundledAssetsDir?: string;
  regionIndex?: RegionIndexFile;
  cacheDir?: string;
}

export const M1_SUPPORTED_LAYER_TYPES: ReadonlySet<string> = new Set(["regionHighlight"]);
export const M1_SUPPORTED_THEMES: ReadonlySet<string> = new Set(["editorial-dark"]);

export const M2_SUPPORTED_LAYER_TYPES: ReadonlySet<string> = new Set([
  "regionHighlight",
  "trace",
  "callout",
]);
export const M2_SUPPORTED_THEMES: ReadonlySet<string> = new Set([
  "editorial-light",
  "editorial-dark",
  "caspian-night",
]);

export const M3_SUPPORTED_LAYER_TYPES: ReadonlySet<string> = new Set([
  "regionHighlight",
  "trace",
  "callout",
  "inset",
]);
export const M3_SUPPORTED_THEMES: ReadonlySet<string> = M2_SUPPORTED_THEMES;

const VALID_V0_LAYER_TYPES = new Set(["regionHighlight", "trace", "callout", "inset"]);
const ALLOWED_ROOT_KEYS = new Set([
  "schemaVersion",
  "id",
  "title",
  "canvas",
  "theme",
  "tiles",
  "camera",
  "layers",
]);

const CanvasSchema = z
  .object({
    preset: CanvasPreset,
    fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]).default(30),
    durationSeconds: FiniteNumber.positive().lte(120),
    background: z.enum(["theme", "transparent"]).default("theme"),
  })
  .strict();

const TilesSchema = z
  .object({
    basemap: BasemapRef.optional(),
  })
  .strict()
  .optional();

export function getDefaultCacheDir(): string {
  if (process.env.TERRASTUDIO_CACHE_DIR) {
    return process.env.TERRASTUDIO_CACHE_DIR;
  }
  if (process.env.XDG_CACHE_HOME) {
    return path.join(process.env.XDG_CACHE_HOME, "terrastudio");
  }
  return path.join(os.homedir(), ".cache", "terrastudio");
}

export function resolveBasemapPath(
  basemapRef: string,
  scenePath?: string,
  cacheDir?: string,
): string {
  if (basemapRef.startsWith("cache:")) {
    const slug = basemapRef.slice("cache:".length);
    return path.join(cacheDir ?? getDefaultCacheDir(), `${slug}.pmtiles`);
  }
  if (path.isAbsolute(basemapRef)) return basemapRef;
  const baseDir = scenePath ? path.dirname(path.resolve(scenePath)) : process.cwd();
  return path.resolve(baseDir, basemapRef);
}

function getValueAtPath(root: unknown, segments: readonly (string | number)[]): unknown {
  let cur: unknown = root;
  for (const s of segments) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string | number, unknown>)[s];
  }
  return cur;
}

function makeIssue(
  code: ErrorCode,
  message: string,
  pathSegments?: readonly (string | number)[],
  hint?: string,
): ValidationIssue {
  const out: ValidationIssue = { code, message };
  const p = pathSegments && pathSegments.length > 0 ? formatPath(pathSegments) : undefined;
  if (p !== undefined) out.path = p;
  if (hint !== undefined) out.hint = hint;
  return out;
}

function pushZodIssues(
  target: ValidationIssue[],
  issues: z.ZodIssue[],
  rawSubtree: unknown,
  prefix: readonly (string | number)[],
): void {
  const seen = new Set<string>(target.map((i) => `${i.code}|${i.path ?? ""}|${i.message}`));

  const add = (issue: ValidationIssue) => {
    const key = `${issue.code}|${issue.path ?? ""}|${issue.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      target.push(issue);
    }
  };

  for (const issue of issues) {
    if (issue.code === "invalid_union") {
      const val = getValueAtPath(rawSubtree, issue.path);
      let picked: z.ZodError | undefined;
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const obj = val as Record<string, unknown>;
        if ("center" in obj || "zoom" in obj) picked = issue.unionErrors[0];
        else if ("fit" in obj) picked = issue.unionErrors[1];
        else if ("lngLat" in obj) picked = issue.unionErrors[0];
        else if ("region" in obj) picked = issue.unionErrors[1];
      }
      if (picked && picked.issues.length > 0) {
        pushZodIssues(target, picked.issues, rawSubtree, prefix);
        continue;
      }
    }
    const fullPath = [...prefix, ...issue.path];
    add(makeIssue("SCHEMA_INVALID", issue.message, fullPath));
  }
}

function resolveExplicitCameraPose(
  look: Extract<CameraLookType, { center: unknown }>,
  viewportHeight: number,
): ResolvedCameraPose {
  const [mx, my] = lngLatToMercator(look.center);
  const clampedY = clampMercatorY(my, look.zoom, viewportHeight);
  const center = mercatorToLngLat([mx, clampedY]);
  return {
    center,
    zoom: look.zoom,
    bearing: normalizeBearing(look.bearing),
    pitch: look.pitch,
  };
}

function checkBundledAssetsExist(assetsDir: string, requireBasemapFiles: boolean): string[] {
  const required = [
    path.join(assetsDir, "fonts", "fonts.css"),
    path.join(assetsDir, "fonts", "noto-sans-latin-500-normal.woff2"),
    path.join(assetsDir, "fonts", "noto-sans-latin-600-normal.woff2"),
    path.join(assetsDir, "fonts", "noto-sans-latin-700-normal.woff2"),
    path.join(assetsDir, "fonts", "noto-sans-latin-ext-500-normal.woff2"),
    path.join(assetsDir, "fonts", "noto-sans-latin-ext-600-normal.woff2"),
    path.join(assetsDir, "fonts", "noto-sans-latin-ext-700-normal.woff2"),
    path.join(assetsDir, "glyphs", "Noto Sans Medium", "0-255.pbf"),
  ];
  if (requireBasemapFiles) {
    required.push(
      path.join(assetsDir, "basemap", "land.geojson"),
      path.join(assetsDir, "basemap", "boundaries.geojson"),
      path.join(assetsDir, "basemap", "labels.geojson"),
    );
  }
  return required.filter((p) => !fs.existsSync(p));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Multi-pass validator strictly following §6.1 walk order and all 7 cascade-suppression rules:
 * schemaVersion -> root/id/title/theme/canvas -> camera -> layers (in array order) -> tiles.
 * Structural issues in one section or field never suppress domain/region/fit/tile checks in sibling sections.
 */
export function validateScene(
  rawInput: unknown,
  options?: ValidateSceneOptions,
): ValidateSceneResult {
  const supportedLayerTypes = options?.supportedLayerTypes ?? M3_SUPPORTED_LAYER_TYPES;
  const supportedThemes = options?.supportedThemes ?? M3_SUPPORTED_THEMES;
  const allowExternalBasemap = options?.allowExternalBasemap ?? true;
  const allowAliases = options?.allowAliases ?? true;
  const checkAssetsOnDisk = options?.checkAssetsOnDisk ?? true;
  const warnings: ValidationIssue[] = [];
  const errors: ValidationIssue[] = [];

  // 0. Root object check (L2: omit path for root-level issues)
  if (!isPlainObject(rawInput)) {
    return {
      ok: false,
      errors: [makeIssue("SCHEMA_INVALID", "Scene root must be a JSON object.")],
      warnings,
    };
  }

  // 1. Pre-Zod schemaVersion check (Rule 1: present !== "0.1" halts; missing -> SCHEMA_INVALID per L1)
  if ("schemaVersion" in rawInput) {
    if (rawInput.schemaVersion !== "0.1") {
      return {
        ok: false,
        errors: [
          makeIssue(
            "SCHEMA_VERSION_UNSUPPORTED",
            `Unsupported schemaVersion ${JSON.stringify(rawInput.schemaVersion)}; expected "0.1".`,
            ["schemaVersion"],
            'Set "schemaVersion": "0.1".',
          ),
        ],
        warnings,
      };
    }
  } else {
    errors.push(
      makeIssue("SCHEMA_INVALID", 'Required field "schemaVersion" is missing.', ["schemaVersion"]),
    );
  }

  // Root unknown keys (L2: omit path for root-level unknown keys)
  const unknownRootKeys = Object.keys(rawInput).filter((k) => !ALLOWED_ROOT_KEYS.has(k));
  if (unknownRootKeys.length > 0) {
    errors.push(
      makeIssue(
        "SCHEMA_INVALID",
        `Unrecognized key(s) in root object: ${unknownRootKeys.map((k) => `'${k}'`).join(", ")}`,
      ),
    );
  }

  // Top-level id, title
  const idRes = SlugId.safeParse(rawInput.id);
  if (!idRes.success) pushZodIssues(errors, idRes.error.issues, rawInput.id, ["id"]);

  const titleRes = z.string().optional().safeParse(rawInput.title);
  if (!titleRes.success) pushZodIssues(errors, titleRes.error.issues, rawInput.title, ["title"]);

  // 2. Canvas validation (Rule 2: invalid durationSeconds/fps or DURATION_TOO_SHORT suppresses TIME_OUT_OF_RANGE & TRACE_DRAW_DURATION_EXCEEDS_WINDOW)
  const canvasRes = CanvasSchema.safeParse(rawInput.canvas);
  let canvasValid: z.infer<typeof CanvasSchema> | null = null;
  let dims: { width: number; height: number } | null = null;
  let defaultPad = DEFAULT_FIT_PADDING["9:16"];
  let frameCountValid = false;
  let durationSeconds = 0;
  let frameCount = 0;

  if (canvasRes.success) {
    canvasValid = canvasRes.data;
    dims = PRESET_DIMS[canvasValid.preset];
    defaultPad = DEFAULT_FIT_PADDING[canvasValid.preset];
    durationSeconds = canvasValid.durationSeconds;
    frameCount = Math.round(durationSeconds * canvasValid.fps);
    if (frameCount < 1) {
      errors.push(
        makeIssue(
          "DURATION_TOO_SHORT",
          `Scene duration ${durationSeconds} s at ${canvasValid.fps} fps rounds to 0 frames; minimum is 1 frame.`,
          ["canvas", "durationSeconds"],
          `Increase durationSeconds to at least ${(1 / canvasValid.fps).toFixed(4)} s.`,
        ),
      );
    } else {
      frameCountValid = true;
    }
  } else {
    pushZodIssues(errors, canvasRes.error.issues, rawInput.canvas, ["canvas"]);
    // Even if durationSeconds/fps failed, preserve valid preset dimensions so zoom/inset checks still run
    if (isPlainObject(rawInput.canvas)) {
      const presetCheck = CanvasPreset.safeParse(rawInput.canvas.preset);
      if (presetCheck.success) {
        dims = PRESET_DIMS[presetCheck.data];
        defaultPad = DEFAULT_FIT_PADDING[presetCheck.data];
      }
    }
  }

  // Top-level theme
  const themeRes = ThemeId.safeParse(rawInput.theme);
  let parsedTheme: SceneV0Type["theme"] = "editorial-dark";
  if (!themeRes.success) {
    pushZodIssues(errors, themeRes.error.issues, rawInput.theme, ["theme"]);
  } else {
    parsedTheme = themeRes.data;
    if (!supportedThemes.has(parsedTheme)) {
      errors.push(
        makeIssue(
          "THEME_UNSUPPORTED",
          `Theme "${parsedTheme}" is not implemented in this milestone build.`,
          ["theme"],
          `Supported themes in this build: ${[...supportedThemes].join(", ")}.`,
        ),
      );
    }
  }

  const index = options?.regionIndex ?? loadRegionIndex();
  const resolvedRegions: ResolvedRegionEntry[] = [];
  const seenResolvedRefKey = new Set<string>();
  const recordResolved = (refLabel: string, region: RegionMetadata) => {
    const key = `${refLabel}|${region.adm0A3}`;
    if (!seenResolvedRefKey.has(key)) {
      seenResolvedRefKey.add(key);
      resolvedRegions.push({ ref: refLabel, adm0A3: region.adm0A3, name: region.name });
    }
  };

  // Helper to resolve a trace source (shared between top-level trace and inset static trace)
  const resolveTraceSource = (
    rawSource: unknown,
    parsedSource: z.infer<typeof TraceLayer>["source"] | null,
    sourcePathPrefix: (string | number)[],
  ): { lines: [number, number][][] | null; regionCode?: string } => {
    if (!isPlainObject(rawSource)) return { lines: null };

    if (rawSource.kind === "regionBorder") {
      const refCheck = RegionRef.safeParse(rawSource.region);
      if (refCheck.success) {
        const r = resolveRegionRef(refCheck.data as RegionRefType, index, { allowAliases });
        if (!r.ok) {
          errors.push(
            makeIssue(r.code, r.message, [...sourcePathPrefix, "region"], r.hint),
          );
          return { lines: null };
        }
        recordResolved(r.refLabel, r.region);
        const geom = getRegionGeometry(r.region.adm0A3);
        if (!geom) {
          errors.push(
            makeIssue(
              "GEOJSON_INVALID",
              `Bundled Admin-0 geometry missing for "${r.region.adm0A3}".`,
              [...sourcePathPrefix, "region"],
            ),
          );
          return { lines: null };
        }
        const rings = extractRegionExteriorRings(geom);
        if (rings.length === 0) {
          errors.push(
            makeIssue(
              "GEOJSON_INVALID",
              `Admin-0 geometry for "${r.region.adm0A3}" has no valid exterior rings.`,
              [...sourcePathPrefix, "region"],
            ),
          );
          return { lines: null };
        }
        return { lines: rings, regionCode: r.region.adm0A3 };
      }
      return { lines: null };
    }

    if (rawSource.kind === "route") {
      if (parsedSource && parsedSource.kind === "route") {
        return { lines: [parsedSource.coordinates.map((c) => [c[0], c[1]])] };
      }
      return { lines: null };
    }

    if (rawSource.kind === "geojson") {
      const rawPath = rawSource.path;
      if (typeof rawPath === "string" && rawPath.length > 0 && !rawPath.includes("://")) {
        const geoRes = loadTraceGeoJson(rawPath, options?.scenePath);
        if (!geoRes.ok) {
          errors.push(
            makeIssue(
              "GEOJSON_INVALID",
              geoRes.message,
              [...sourcePathPrefix, "path"],
              geoRes.hint,
            ),
          );
          return { lines: null };
        }
        return { lines: geoRes.lines };
      }
    }

    return { lines: null };
  };

  // Helper to check zoom bounds on a look object
  const checkZoomBounds = (
    rawLook: unknown,
    heightPx: number,
    basePath: (string | number)[],
  ): boolean => {
    if (!isPlainObject(rawLook)) return true;
    const minZ = viewportMinZoom(heightPx);
    if ("center" in rawLook && typeof rawLook.zoom === "number" && Number.isFinite(rawLook.zoom)) {
      if (rawLook.zoom < minZ || rawLook.zoom > 22) {
        errors.push(
          makeIssue(
            "CAMERA_ZOOM_OUT_OF_RANGE",
            `Camera zoom ${rawLook.zoom} is outside [${minZ.toFixed(4)}, 22] for viewport height ${heightPx} px.`,
            [...basePath, "zoom"],
          ),
        );
        return false;
      }
    } else if (
      "fit" in rawLook &&
      isPlainObject(rawLook.fit) &&
      typeof rawLook.fit.maxZoom === "number" &&
      Number.isFinite(rawLook.fit.maxZoom)
    ) {
      if (rawLook.fit.maxZoom < minZ || rawLook.fit.maxZoom > 22) {
        errors.push(
          makeIssue(
            "CAMERA_ZOOM_OUT_OF_RANGE",
            `fit.maxZoom ${rawLook.fit.maxZoom} is outside [${minZ.toFixed(4)}, 22] for viewport height ${heightPx} px.`,
            [...basePath, "fit", "maxZoom"],
          ),
        );
        return false;
      }
    }
    return true;
  };

  // 3. Camera validation & resolution (Rules 3 & 6)
  const resolvedKeyframes: ResolvedKeyframe[] = [];
  const parsedKeyframes: z.infer<typeof CameraKeyframe>[] = [];
  let cameraHasError = false;
  const errCountBeforeCamera = errors.length;

  if (!isPlainObject(rawInput.camera)) {
    errors.push(makeIssue("SCHEMA_INVALID", 'Required field "camera" must be an object.', ["camera"]));
  } else {
    const camObj = rawInput.camera;
    const extraCamKeys = Object.keys(camObj).filter((k) => k !== "keyframes");
    if (extraCamKeys.length > 0) {
      errors.push(
        makeIssue(
          "SCHEMA_INVALID",
          `Unrecognized key(s) in camera: ${extraCamKeys.join(", ")}`,
          ["camera"],
        ),
      );
    }

    if (!Array.isArray(camObj.keyframes)) {
      errors.push(
        makeIssue("SCHEMA_INVALID", '"camera.keyframes" must be an array.', ["camera", "keyframes"]),
      );
    } else if (camObj.keyframes.length === 0) {
      // Rule 3: empty keyframes suppresses CAMERA_MISSING_T0 and CAMERA_TIME_ORDER
      errors.push(
        makeIssue("SCHEMA_INVALID", "Array must contain at least 1 element(s)", [
          "camera",
          "keyframes",
        ]),
      );
    } else {
      let prevFiniteT: number | null = null;
      for (let i = 0; i < camObj.keyframes.length; i++) {
        const rawKf = camObj.keyframes[i];
        const kfPath: (string | number)[] = ["camera", "keyframes", i];
        const kfRes = CameraKeyframe.safeParse(rawKf);
        if (!kfRes.success) {
          pushZodIssues(errors, kfRes.error.issues, rawKf, kfPath);
        }

        // Temporal checks run whenever t is a finite number (even if another field on kf failed)
        const rawT = isPlainObject(rawKf) ? rawKf.t : undefined;
        if (typeof rawT === "number" && Number.isFinite(rawT)) {
          const outOfRange = frameCountValid && (rawT < 0 || rawT > durationSeconds);
          if (i === 0 && !outOfRange && rawT !== 0) {
            errors.push(
              makeIssue("CAMERA_MISSING_T0", "First camera keyframe must be at t = 0.", [
                ...kfPath,
                "t",
              ]),
            );
          }
          if (i > 0 && prevFiniteT !== null && rawT <= prevFiniteT) {
            errors.push(
              makeIssue(
                "CAMERA_TIME_ORDER",
                `Camera keyframe time ${rawT} must be strictly greater than previous keyframe time ${prevFiniteT}.`,
                [...kfPath, "t"],
              ),
            );
          }
          if (outOfRange) {
            errors.push(
              makeIssue(
                "TIME_OUT_OF_RANGE",
                `Keyframe time ${rawT} lies outside [0, ${durationSeconds}].`,
                [...kfPath, "t"],
              ),
            );
          }
          prevFiniteT = rawT;
        } else {
          prevFiniteT = null;
        }

        const rawLook = isPlainObject(rawKf) ? rawKf.look : undefined;
        const zoomOk = dims ? checkZoomBounds(rawLook, dims.height, [...kfPath, "look"]) : false;

        if (kfRes.success) {
          const kf = kfRes.data;
          parsedKeyframes.push(kf);
          if (kf.look.pitch !== 0) {
            warnings.push(
              makeIssue(
                "PITCH_EXPERIMENTAL",
                `Non-zero pitch (${kf.look.pitch}°) is experimental in v0.`,
                [...kfPath, "look", "pitch"],
              ),
            );
          }
          if ("center" in kf.look) {
            if (dims && zoomOk) {
              const pose = resolveExplicitCameraPose(kf.look, dims.height);
              resolvedKeyframes.push({
                t: kf.t,
                easing: kf.easing,
                pose,
                mercator: lngLatToMercator(pose.center),
              });
              if (pose.pitch > 0 && computeViewportBbox(pose, dims.width, dims.height).exceedsWorldBounds) {
                warnings.push(
                  makeIssue(
                    "CAMERA_HORIZON_EXCEEDS_WORLD",
                    `Tilted camera (pitch ${pose.pitch}°, zoom ${pose.zoom.toFixed(2)}) projects beyond Web Mercator world bounds (|lat| > 85.051129°), which may expose a blank strip at the top edge.`,
                    [...kfPath, "look"],
                    "Increase zoom or reduce pitch so the projected frustum stays within Web Mercator bounds.",
                  ),
                );
              }
            }
          } else {
            // Resolve fit regions (Rule 6: region failure suppresses FIT_* on this fit)
            const fitMetas: RegionMetadata[] = [];
            let fitRegionFailed = false;
            for (let rIdx = 0; rIdx < kf.look.fit.regions.length; rIdx++) {
              const r = resolveRegionRef(kf.look.fit.regions[rIdx], index, { allowAliases });
              if (!r.ok) {
                fitRegionFailed = true;
                errors.push(
                  makeIssue(r.code, r.message, [...kfPath, "look", "fit", "regions", rIdx], r.hint),
                );
              } else {
                fitMetas.push(r.region);
                recordResolved(r.refLabel, r.region);
              }
            }
            if (!fitRegionFailed && dims) {
              const fitRes = resolveFitCamera({
                regions: fitMetas,
                padding: kf.look.fit.padding,
                defaultPadding: defaultPad,
                maxZoom: kf.look.fit.maxZoom,
                bearing: kf.look.bearing,
                pitch: kf.look.pitch,
                viewportWidth: dims.width,
                viewportHeight: dims.height,
              });
              if (!fitRes.ok) {
                errors.push(
                  makeIssue(fitRes.code, fitRes.message, [...kfPath, "look", "fit"], fitRes.hint),
                );
              } else if (zoomOk) {
                resolvedKeyframes.push({
                  t: kf.t,
                  easing: kf.easing,
                  pose: fitRes.pose,
                  mercator: lngLatToMercator(fitRes.pose.center),
                });
                if (
                  fitRes.pose.pitch > 0 &&
                  computeViewportBbox(fitRes.pose, dims.width, dims.height).exceedsWorldBounds
                ) {
                  warnings.push(
                    makeIssue(
                      "CAMERA_HORIZON_EXCEEDS_WORLD",
                      `Tilted camera (pitch ${fitRes.pose.pitch}°, zoom ${fitRes.pose.zoom.toFixed(2)}) projects beyond Web Mercator world bounds (|lat| > 85.051129°), which may expose a blank strip at the top edge.`,
                      [...kfPath, "look"],
                      "Increase zoom or reduce pitch so the projected frustum stays within Web Mercator bounds.",
                    ),
                  );
                }
              }
            }
          }
        } else if (isPlainObject(rawLook) && "fit" in rawLook && isPlainObject(rawLook.fit)) {
          // Even when another field on look failed (e.g. bearing=Infinity), still resolve valid fit.regions
          const rawRegions = rawLook.fit.regions;
          if (Array.isArray(rawRegions)) {
            for (let rIdx = 0; rIdx < rawRegions.length; rIdx++) {
              const refCheck = RegionRef.safeParse(rawRegions[rIdx]);
              if (refCheck.success) {
                const r = resolveRegionRef(refCheck.data, index, { allowAliases });
                if (!r.ok) {
                  errors.push(
                    makeIssue(
                      r.code,
                      r.message,
                      [...kfPath, "look", "fit", "regions", rIdx],
                      r.hint,
                    ),
                  );
                }
              }
            }
          }
        }
      }
    }
  }
  cameraHasError = errors.length > errCountBeforeCamera;

  // N2: Also check intermediate frames when any camera keyframe has pitch > 0 and no keyframe already warned
  if (
    !cameraHasError &&
    frameCountValid &&
    dims &&
    resolvedKeyframes.length > 1 &&
    resolvedKeyframes.some((k) => k.pose.pitch > 0) &&
    !warnings.some((w) => w.code === "CAMERA_HORIZON_EXCEEDS_WORLD")
  ) {
    for (let i = 0; i < frameCount; i++) {
      const t = i / canvasValid!.fps;
      const cam = evaluateCamera(resolvedKeyframes, t, dims.height);
      if (cam.pitch > 0 && computeViewportBbox(cam, dims.width, dims.height).exceedsWorldBounds) {
        warnings.push(
          makeIssue(
            "CAMERA_HORIZON_EXCEEDS_WORLD",
            `Interpolated tilted camera at t=${t.toFixed(3)}s (pitch ${cam.pitch.toFixed(1)}°, zoom ${cam.zoom.toFixed(2)}) projects beyond Web Mercator world bounds (|lat| > 85.051129°).`,
            ["camera"],
            "Increase zoom or reduce pitch so the projected frustum stays within Web Mercator bounds.",
          ),
        );
        break;
      }
    }
  }

  // 4. Layers validation & resolution in array order (Rules 4, 5, 6, 7)
  const themeRegionDefaults = THEME_REGION_DEFAULTS[parsedTheme];
  const themeTraceDefaults = THEME_TRACE_DEFAULTS[parsedTheme];
  const resolvedLayers: ResolvedLayer[] = [];
  const resolvedRegionLayers: ResolvedRegionHighlightLayer[] = [];
  const resolvedTraceLayers: ResolvedTraceLayer[] = [];
  const resolvedCalloutLayers: ResolvedCalloutLayer[] = [];
  const resolvedInsetLayers: ResolvedInsetLayer[] = [];
  const calloutRegionCodes: string[] = [];
  const seenCalloutRegionCodes = new Set<string>();
  const calloutRegionNames: string[] = [];
  const seenCalloutRegionNames = new Set<string>();
  const recordCalloutRegionNames = (region: RegionMetadata) => {
    const candidates = [region.name, ...(region.formalName ? [region.formalName] : []), ...(region.aliases ?? [])];
    for (const raw of candidates) {
      const trimmed = raw.trim();
      if (trimmed.length > 0 && !seenCalloutRegionNames.has(trimmed)) {
        seenCalloutRegionNames.add(trimmed);
        calloutRegionNames.push(trimmed);
      }
    }
  };
  const parsedLayers: SceneV0Type["layers"] = [];

  if (!Array.isArray(rawInput.layers)) {
    errors.push(makeIssue("SCHEMA_INVALID", '"layers" must be an array.', ["layers"]));
  } else {
    const seenIds = new Set<string>();
    for (let i = 0; i < rawInput.layers.length; i++) {
      const rawLayer = rawInput.layers[i];
      const layerPath: (string | number)[] = ["layers", i];

      if (!isPlainObject(rawLayer)) {
        errors.push(makeIssue("SCHEMA_INVALID", "Layer entry must be an object.", layerPath));
        continue;
      }

      const rawType = rawLayer.type;
      if (typeof rawType !== "string" || !VALID_V0_LAYER_TYPES.has(rawType)) {
        errors.push(
          makeIssue(
            "SCHEMA_INVALID",
            `Invalid layer type ${JSON.stringify(rawType)}; expected "regionHighlight", "trace", "callout", or "inset".`,
            [...layerPath, "type"],
          ),
        );
        continue;
      }

      // Rule 7: LAYER_TYPE_UNSUPPORTED on layers[i] suppresses ALL other codes under layers[i]
      // (without blocking sibling layers). Record id in seenIds before skipping (N1) so a later
      // supported layer with the same id still emits DUPLICATE_LAYER_ID.
      if (!supportedLayerTypes.has(rawType)) {
        if (typeof rawLayer.id === "string" && rawLayer.id.length > 0) {
          seenIds.add(rawLayer.id);
        }
        errors.push(
          makeIssue(
            "LAYER_TYPE_UNSUPPORTED",
            `Layer type "${rawType}" is not implemented in this milestone build.`,
            layerPath,
            `Supported layer types in this build: ${[...supportedLayerTypes].join(", ")}.`,
          ),
        );
        continue;
      }

      // Duplicate top-level layer id check
      if (typeof rawLayer.id === "string" && rawLayer.id.length > 0) {
        if (seenIds.has(rawLayer.id)) {
          errors.push(
            makeIssue("DUPLICATE_LAYER_ID", `Duplicate layer id "${rawLayer.id}".`, [
              ...layerPath,
              "id",
            ]),
          );
        }
        seenIds.add(rawLayer.id);
      }

      // Validate layer schema structurally (do NOT return early so sibling/region checks still run!)
      let layerParsed: SceneV0Type["layers"][number] | null = null;
      if (rawType === "regionHighlight") {
        const res = RegionHighlightLayer.safeParse(rawLayer);
        if (res.success) layerParsed = res.data;
        else pushZodIssues(errors, res.error.issues, rawLayer, layerPath);
      } else if (rawType === "trace") {
        const res = TraceLayer.safeParse(rawLayer);
        if (res.success) layerParsed = res.data;
        else pushZodIssues(errors, res.error.issues, rawLayer, layerPath);
      } else if (rawType === "callout") {
        const res = CalloutLayer.safeParse(rawLayer);
        if (res.success) layerParsed = res.data;
        else pushZodIssues(errors, res.error.issues, rawLayer, layerPath);
      } else if (rawType === "inset") {
        const res = InsetLayer.safeParse(rawLayer);
        if (res.success) layerParsed = res.data;
        else pushZodIssues(errors, res.error.issues, rawLayer, layerPath);
      }

      if (layerParsed) parsedLayers.push(layerParsed);

      // Shared window time-range check (when frameCountValid & finite window)
      const rawWin = isPlainObject(rawLayer.window) ? rawLayer.window : null;
      const winStart = rawWin && typeof rawWin.start === "number" ? rawWin.start : NaN;
      const winEnd = rawWin && typeof rawWin.end === "number" ? rawWin.end : NaN;
      const winFinite = Number.isFinite(winStart) && Number.isFinite(winEnd);
      if (frameCountValid && winFinite && (winStart < 0 || winEnd > durationSeconds)) {
        errors.push(
          makeIssue(
            "TIME_OUT_OF_RANGE",
            `Layer window [${winStart}, ${winEnd}] lies outside [0, ${durationSeconds}].`,
            [...layerPath, "window"],
          ),
        );
      }

      if (rawType === "regionHighlight") {
        // Resolve every valid RegionRef in layers[i].regions EVEN IF a paint field like fill.color failed!
        const dedupCodes: string[] = [];
        const seenCodes = new Set<string>();
        const regionsArr = Array.isArray(rawLayer.regions) ? rawLayer.regions : [];
        for (let rIdx = 0; rIdx < regionsArr.length; rIdx++) {
          const refCheck = RegionRef.safeParse(regionsArr[rIdx]);
          if (!refCheck.success) continue;
          const r = resolveRegionRef(refCheck.data as RegionRefType, index, { allowAliases });
          if (!r.ok) {
            errors.push(makeIssue(r.code, r.message, [...layerPath, "regions", rIdx], r.hint));
          } else {
            recordResolved(r.refLabel, r.region);
            if (!seenCodes.has(r.region.adm0A3)) {
              seenCodes.add(r.region.adm0A3);
              dedupCodes.push(r.region.adm0A3);
            }
          }
        }

        if (layerParsed && layerParsed.type === "regionHighlight") {
          const dimEnabled = layerParsed.dim !== undefined;
          const dimParsed = parseHexColor(layerParsed.dim?.color ?? themeRegionDefaults.dimColor);
          const dimOpacity = dimEnabled
            ? (layerParsed.dim?.opacity ?? themeRegionDefaults.dimOpacity)
            : 0;
          const fillParsed = parseHexColor(
            layerParsed.fill?.color ?? themeRegionDefaults.fillColor,
          );
          const fillOpacity = layerParsed.fill?.opacity ?? themeRegionDefaults.fillOpacity;
          const strokeParsed = parseHexColor(
            layerParsed.stroke?.color ?? themeRegionDefaults.strokeColor,
          );
          const strokeWidth = layerParsed.stroke?.width ?? themeRegionDefaults.strokeWidth;

          const resolvedLayer: ResolvedRegionHighlightLayer = {
            type: "regionHighlight",
            id: layerParsed.id,
            regions: dedupCodes,
            window: { ...layerParsed.window },
            fadeIn: layerParsed.fadeIn,
            fadeOut: layerParsed.fadeOut,
            dim: {
              enabled: dimEnabled,
              color: dimParsed.rgb,
              baseOpacity: dimEnabled ? dimOpacity * dimParsed.alpha : 0,
            },
            fill: {
              color: fillParsed.rgb,
              baseOpacity: fillOpacity * fillParsed.alpha,
            },
            stroke: {
              color: strokeParsed.rgb,
              baseOpacity: themeRegionDefaults.strokeOpacity * strokeParsed.alpha,
              width: strokeWidth,
            },
          };
          resolvedLayers.push(resolvedLayer);
          resolvedRegionLayers.push(resolvedLayer);
        }
      } else if (rawType === "trace") {
        const dd = rawLayer.drawDuration;
        if (
          frameCountValid &&
          winFinite &&
          typeof dd === "number" &&
          Number.isFinite(dd) &&
          winEnd >= winStart &&
          dd > winEnd - winStart
        ) {
          errors.push(
            makeIssue(
              "TRACE_DRAW_DURATION_EXCEEDS_WINDOW",
              `Trace drawDuration ${dd} s exceeds window length ${(winEnd - winStart).toFixed(4)} s.`,
              [...layerPath, "drawDuration"],
            ),
          );
        }

        const { lines: resolvedTraceLines, regionCode: traceRegionCode } = resolveTraceSource(
          rawLayer.source,
          layerParsed && layerParsed.type === "trace" ? layerParsed.source : null,
          [...layerPath, "source"],
        );

        if (layerParsed && layerParsed.type === "trace" && resolvedTraceLines !== null) {
          const strokeParsed = parseHexColor(
            layerParsed.stroke?.color ?? themeTraceDefaults.color,
          );
          const strokeWidth = layerParsed.stroke?.width ?? themeTraceDefaults.width;
          const drawDuration =
            layerParsed.drawDuration ?? layerParsed.window.end - layerParsed.window.start;

          const resolvedLayer: ResolvedTraceLayer = {
            type: "trace",
            id: layerParsed.id,
            window: { ...layerParsed.window },
            drawDuration,
            easing: layerParsed.easing,
            fadeOut: layerParsed.fadeOut,
            sourceKind: layerParsed.source.kind,
            ...(traceRegionCode ? { regionCode: traceRegionCode } : {}),
            stroke: {
              color: strokeParsed.rgb,
              baseOpacity: themeTraceDefaults.opacity * strokeParsed.alpha,
              width: strokeWidth,
            },
            geometry: precomputeTraceLines(resolvedTraceLines),
          };
          resolvedLayers.push(resolvedLayer);
          resolvedTraceLayers.push(resolvedLayer);
        }
      } else if (rawType === "callout") {
        const rawAnchor = isPlainObject(rawLayer.anchor) ? rawLayer.anchor : null;
        let resolvedAnchorRegion: RegionMetadata | null = null;

        if (rawAnchor && "region" in rawAnchor) {
          const refCheck = RegionRef.safeParse(rawAnchor.region);
          if (refCheck.success) {
            const r = resolveRegionRef(refCheck.data as RegionRefType, index, { allowAliases });
            if (!r.ok) {
              errors.push(
                makeIssue(r.code, r.message, [...layerPath, "anchor", "region"], r.hint),
              );
            } else {
              recordResolved(r.refLabel, r.region);
              resolvedAnchorRegion = r.region;
            }
          }
        }

        if (layerParsed && layerParsed.type === "callout") {
          let anchorCoords: [number, number] | null = null;
          let regionCode: string | undefined;
          let anchorMode: "centroid" | "labelPoint" | undefined;

          if ("lngLat" in layerParsed.anchor) {
            anchorCoords = [layerParsed.anchor.lngLat[0], layerParsed.anchor.lngLat[1]];
          } else if (resolvedAnchorRegion) {
            anchorMode = layerParsed.anchor.at;
            const pt =
              anchorMode === "centroid"
                ? resolvedAnchorRegion.centroid
                : resolvedAnchorRegion.labelPoint;
            anchorCoords = [pt[0], pt[1]];
            regionCode = resolvedAnchorRegion.adm0A3;

            if (
              layerParsed.window.end > layerParsed.window.start &&
              !seenCalloutRegionCodes.has(regionCode)
            ) {
              seenCalloutRegionCodes.add(regionCode);
              calloutRegionCodes.push(regionCode);
              recordCalloutRegionNames(resolvedAnchorRegion);
            }
          }

          if (anchorCoords) {
            const resolvedLayer: ResolvedCalloutLayer = {
              type: "callout",
              id: layerParsed.id,
              window: { ...layerParsed.window },
              anchor: anchorCoords,
              ...(regionCode ? { regionCode } : {}),
              ...(anchorMode ? { anchorMode } : {}),
              title: layerParsed.title,
              ...(layerParsed.subtitle !== undefined ? { subtitle: layerParsed.subtitle } : {}),
              placement: layerParsed.placement,
              fadeIn: layerParsed.fadeIn,
              fadeOut: layerParsed.fadeOut,
            };
            resolvedLayers.push(resolvedLayer);
            resolvedCalloutLayers.push(resolvedLayer);
          }
        }
      } else if (rawType === "inset") {
        let insetRect: InsetPixelRect | null = null;
        let insetPose: ResolvedCameraPose | null = null;

        const rawFrame = isPlainObject(rawLayer.frame) ? rawLayer.frame : null;
        if (rawFrame) {
          const fx = rawFrame.x;
          const fy = rawFrame.y;
          const fw = rawFrame.width;
          const fh = rawFrame.height;
          const fValid =
            typeof fx === "number" &&
            typeof fy === "number" &&
            typeof fw === "number" &&
            typeof fh === "number" &&
            Number.isFinite(fx) &&
            Number.isFinite(fy) &&
            Number.isFinite(fw) &&
            Number.isFinite(fh) &&
            fw > 0 &&
            fh > 0;
          if (fValid) {
            if (fx < 0 || fy < 0 || fx + fw > 1 || fy + fh > 1) {
              // Rule 4: INSET_FRAME_OVERFLOW suppresses INSET_FRAME_TOO_SMALL, zoom, fit on this inset
              errors.push(
                makeIssue(
                  "INSET_FRAME_OVERFLOW",
                  `Inset frame extends outside [0, 1] canvas bounds.`,
                  [...layerPath, "frame"],
                ),
              );
            } else if (dims) {
              const rect = computeInsetRect(
                { x: fx, y: fy, width: fw, height: fh },
                dims.width,
                dims.height,
              );
              if (rect.widthPx < 1 || rect.heightPx < 1) {
                // Rule 5: INSET_FRAME_TOO_SMALL suppresses zoom and FIT_PADDING_EXCEEDS_VIEWPORT
                errors.push(
                  makeIssue(
                    "INSET_FRAME_TOO_SMALL",
                    `Inset frame rounds to ${rect.widthPx}×${rect.heightPx} px; both dimensions must be >= 1.`,
                    [...layerPath, "frame"],
                  ),
                );
              } else {
                insetRect = rect;
                const zoomOk = checkZoomBounds(rawLayer.look, rect.heightPx, [
                  ...layerPath,
                  "look",
                ]);
                if (layerParsed && layerParsed.type === "inset") {
                  if (layerParsed.look.pitch !== 0) {
                    warnings.push(
                      makeIssue(
                        "PITCH_EXPERIMENTAL",
                        `Non-zero pitch (${layerParsed.look.pitch}°) is experimental in v0.`,
                        [...layerPath, "look", "pitch"],
                      ),
                    );
                  }
                  if ("center" in layerParsed.look) {
                    if (zoomOk) {
                      insetPose = resolveExplicitCameraPose(layerParsed.look, rect.heightPx);
                    }
                  } else {
                    const fitMetas: RegionMetadata[] = [];
                    let fitRegionFailed = false;
                    for (let rIdx = 0; rIdx < layerParsed.look.fit.regions.length; rIdx++) {
                      const r = resolveRegionRef(layerParsed.look.fit.regions[rIdx], index, {
                        allowAliases,
                      });
                      if (!r.ok) {
                        fitRegionFailed = true;
                        errors.push(
                          makeIssue(
                            r.code,
                            r.message,
                            [...layerPath, "look", "fit", "regions", rIdx],
                            r.hint,
                          ),
                        );
                      } else {
                        fitMetas.push(r.region);
                        recordResolved(r.refLabel, r.region);
                      }
                    }
                    if (!fitRegionFailed) {
                      const fitRes = resolveFitCamera({
                        regions: fitMetas,
                        padding: layerParsed.look.fit.padding,
                        defaultPadding: INSET_DEFAULT_PADDING,
                        maxZoom: layerParsed.look.fit.maxZoom,
                        bearing: layerParsed.look.bearing,
                        pitch: layerParsed.look.pitch,
                        viewportWidth: rect.widthPx,
                        viewportHeight: rect.heightPx,
                      });
                      if (!fitRes.ok) {
                        errors.push(
                          makeIssue(
                            fitRes.code,
                            fitRes.message,
                            [...layerPath, "look", "fit"],
                            fitRes.hint,
                          ),
                        );
                      } else if (zoomOk) {
                        insetPose = fitRes.pose;
                      }
                    }
                  }
                }
              }
            }
          }
        }

        // Resolve optional inset regions (deduplicated, static fill + outline, no dim veil)
        const insetRegionCodes: string[] = [];
        const seenInsetRegionCodes = new Set<string>();
        if (Array.isArray(rawLayer.regions)) {
          for (let rIdx = 0; rIdx < rawLayer.regions.length; rIdx++) {
            const refCheck = RegionRef.safeParse(rawLayer.regions[rIdx]);
            if (!refCheck.success) continue;
            const r = resolveRegionRef(refCheck.data as RegionRefType, index, { allowAliases });
            if (!r.ok) {
              errors.push(makeIssue(r.code, r.message, [...layerPath, "regions", rIdx], r.hint));
            } else {
              recordResolved(r.refLabel, r.region);
              if (!seenInsetRegionCodes.has(r.region.adm0A3)) {
                seenInsetRegionCodes.add(r.region.adm0A3);
                insetRegionCodes.push(r.region.adm0A3);
              }
            }
          }
        }

        // Resolve optional static 100% inset traces (scoped trace ids)
        const resolvedInsetTraces: ResolvedInsetTrace[] = [];
        if (Array.isArray(rawLayer.traces)) {
          const seenTraceIds = new Set<string>();
          const parsedTraces =
            layerParsed && layerParsed.type === "inset" ? (layerParsed.traces ?? []) : [];

          rawLayer.traces.forEach((tr, tIdx) => {
            if (isPlainObject(tr) && typeof tr.id === "string" && tr.id.length > 0) {
              if (seenTraceIds.has(tr.id)) {
                errors.push(
                  makeIssue("DUPLICATE_LAYER_ID", `Duplicate inset trace id "${tr.id}".`, [
                    ...layerPath,
                    "traces",
                    tIdx,
                    "id",
                  ]),
                );
              }
              seenTraceIds.add(tr.id);
            }
            const parsedTr = parsedTraces[tIdx] ?? null;
            const rawSource = isPlainObject(tr) ? tr.source : null;
            const { lines, regionCode } = resolveTraceSource(
              rawSource,
              parsedTr ? parsedTr.source : null,
              [...layerPath, "traces", tIdx, "source"],
            );

            if (parsedTr && lines !== null) {
              const strokeParsed = parseHexColor(
                parsedTr.stroke?.color ?? themeTraceDefaults.color,
              );
              const strokeWidth = parsedTr.stroke?.width ?? themeTraceDefaults.width;
              resolvedInsetTraces.push({
                id: parsedTr.id,
                sourceKind: parsedTr.source.kind,
                ...(regionCode ? { regionCode } : {}),
                stroke: {
                  color: strokeParsed.rgb,
                  baseOpacity: themeTraceDefaults.opacity * strokeParsed.alpha,
                  width: strokeWidth,
                },
                geometry: {
                  type: "MultiLineString",
                  coordinates: lines.map((part) => part.map((pt) => [pt[0], pt[1]])),
                },
              });
            }
          });
        }

        if (layerParsed && layerParsed.type === "inset" && insetRect && insetPose) {
          if (
            insetPose.pitch > 0 &&
            computeViewportBbox(insetPose, insetRect.widthPx, insetRect.heightPx).exceedsWorldBounds
          ) {
            warnings.push(
              makeIssue(
                "CAMERA_HORIZON_EXCEEDS_WORLD",
                `Tilted inset camera (pitch ${insetPose.pitch}°, zoom ${insetPose.zoom.toFixed(2)}) projects beyond Web Mercator world bounds (|lat| > 85.051129°).`,
                [...layerPath, "look"],
                "Increase inset zoom or reduce pitch so the projected frustum stays within Web Mercator bounds.",
              ),
            );
          }
          const resolvedLayer: ResolvedInsetLayer = {
            type: "inset",
            id: layerParsed.id,
            window: { ...layerParsed.window },
            frame: { ...layerParsed.frame },
            pixelRect: insetRect,
            camera: insetPose,
            regions: insetRegionCodes,
            regionStyle: {
              fill: {
                color: themeRegionDefaults.fillColor,
                opacity: themeRegionDefaults.fillOpacity,
              },
              stroke: {
                color: themeRegionDefaults.strokeColor,
                opacity: themeRegionDefaults.strokeOpacity,
                width: themeRegionDefaults.strokeWidth,
              },
            },
            traces: resolvedInsetTraces,
            fadeIn: layerParsed.fadeIn,
            fadeOut: layerParsed.fadeOut,
          };
          resolvedLayers.push(resolvedLayer);
          resolvedInsetLayers.push(resolvedLayer);
        }
      }
    }
  }

  // 5. Tiles & bundled assets validation (M3: local Protomaps PMTiles + coverage/overzoom check)
  const tilesRes = TilesSchema.safeParse(rawInput.tiles);
  let basemapKind: BasemapKind =
    canvasValid?.background === "transparent" ? "none" : "bundled-natural-earth";
  let resolvedBasemapPath: string | undefined;
  let pmtilesHeader: PmtilesHeaderSummary | undefined;

  if (!tilesRes.success) {
    pushZodIssues(errors, tilesRes.error.issues, rawInput.tiles, ["tiles"]);
  } else if (tilesRes.data?.basemap) {
    basemapKind = "pmtiles";
    if (!allowExternalBasemap) {
      errors.push(
        makeIssue(
          "BASEMAP_UNSUPPORTED",
          `Local PMTiles basemap ("tiles.basemap") is not implemented in this milestone build (lands in Milestone 3 with automatic © OpenStreetMap attribution).`,
          ["tiles", "basemap"],
          'Omit "tiles" to use the bundled Natural Earth editorial basemap (or basemap-free transparent overlay).',
        ),
      );
    } else {
      resolvedBasemapPath = resolveBasemapPath(
        tilesRes.data.basemap,
        options?.scenePath,
        options?.cacheDir,
      );
      if (checkAssetsOnDisk) {
        const hdrRes = readPmtilesHeaderFromFile(resolvedBasemapPath);
        if (!hdrRes.ok) {
          errors.push(
            makeIssue(hdrRes.code, hdrRes.message, ["tiles", "basemap"], hdrRes.hint),
          );
        } else {
          const hdr = hdrRes.header;
          pmtilesHeader = {
            minZoom: hdr.minZoom,
            maxZoom: hdr.maxZoom,
            minLon: hdr.minLon,
            minLat: hdr.minLat,
            maxLon: hdr.maxLon,
            maxLat: hdr.maxLat,
          };

          // Deterministic §7.2 coverage & overzoom check across encoded frames + durationSeconds + insets
          if (frameCountValid && dims && !cameraHasError && resolvedKeyframes.length > 0) {
            const samples: ViewportSample[] = [];
            for (let i = 0; i < frameCount; i++) {
              const t = i / canvasValid!.fps;
              const cam = evaluateCamera(resolvedKeyframes, t, dims.height);
              samples.push({
                source: "main",
                timeSeconds: t,
                camera: cam,
                widthPx: dims.width,
                heightPx: dims.height,
                bbox: computeViewportBbox(cam, dims.width, dims.height),
              });
            }
            const endCam = evaluateCamera(resolvedKeyframes, durationSeconds, dims.height);
            samples.push({
              source: "main",
              timeSeconds: durationSeconds,
              camera: endCam,
              widthPx: dims.width,
              heightPx: dims.height,
              bbox: computeViewportBbox(endCam, dims.width, dims.height),
            });
            for (const inset of resolvedInsetLayers) {
              const cam = {
                center: [inset.camera.center[0], inset.camera.center[1]] as [number, number],
                zoom: inset.camera.zoom,
                bearing: inset.camera.bearing,
                pitch: inset.camera.pitch,
              };
              samples.push({
                source: "inset",
                insetId: inset.id,
                camera: cam,
                widthPx: inset.pixelRect.widthPx,
                heightPx: inset.pixelRect.heightPx,
                bbox: computeViewportBbox(cam, inset.pixelRect.widthPx, inset.pixelRect.heightPx),
              });
            }

            const covRes = validatePmtilesCoverage(hdr, samples);
            if (!covRes.ok) {
              errors.push(
                makeIssue(
                  "TILESET_COVERAGE_INCOMPLETE",
                  covRes.message,
                  ["tiles", "basemap"],
                  covRes.hint,
                ),
              );
            }
          }
        }
      }
    }
  }

  // L3: Verify required local bundled fonts, glyphs (and NE basemap files when bundled-natural-earth) exist on disk
  if (checkAssetsOnDisk) {
    const assetsDir = options?.bundledAssetsDir ?? getBundledAssetPaths().assetsDir;
    const missingBundled = checkBundledAssetsExist(
      assetsDir,
      basemapKind === "bundled-natural-earth",
    );
    if (missingBundled.length > 0) {
      errors.push(
        makeIssue(
          "TILESET_MISSING",
          `Missing required local bundled asset(s): ${missingBundled.map((p) => path.relative(assetsDir, p)).join(", ")}.`,
          undefined,
          "Rebuild @terrastudio/data assets with `npm run data:build`.",
        ),
      );
    }
  }

  if (errors.length > 0 || !canvasValid || !idRes.success || !dims) {
    return { ok: false, errors, warnings };
  }

  const scene: SceneV0Type = {
    schemaVersion: "0.1",
    id: idRes.data,
    ...(titleRes.success && titleRes.data !== undefined ? { title: titleRes.data } : {}),
    canvas: canvasValid,
    theme: parsedTheme,
    ...(tilesRes.success && tilesRes.data !== undefined ? { tiles: tilesRes.data } : {}),
    camera: { keyframes: parsedKeyframes },
    layers: parsedLayers,
  };

  const attributionRequired = basemapKind === "pmtiles";
  const resolved: ResolvedScene = {
    schemaVersion: "0.1",
    id: scene.id,
    title: scene.title,
    datasetVersion: DATASET_VERSION,
    canvas: {
      preset: scene.canvas.preset,
      width: dims.width,
      height: dims.height,
      fps: scene.canvas.fps,
      durationSeconds: scene.canvas.durationSeconds,
      frameCount,
      background: scene.canvas.background,
    },
    theme: scene.theme,
    basemap: {
      kind: basemapKind,
      attributionRequired,
      ...(resolvedBasemapPath ? { resolvedPath: resolvedBasemapPath } : {}),
      ...(pmtilesHeader ? { pmtilesHeader } : {}),
    },
    camera: {
      keyframes: resolvedKeyframes,
    },
    layers: resolvedLayers,
    regionLayers: resolvedRegionLayers,
    traceLayers: resolvedTraceLayers,
    calloutLayers: resolvedCalloutLayers,
    insetLayers: resolvedInsetLayers,
    calloutRegionCodes,
    calloutRegionNames,
    resolvedRegions,
  };

  const summary: ValidateSummary = {
    ok: true,
    schemaVersion: "0.1",
    id: scene.id,
    datasetVersion: DATASET_VERSION,
    durationSeconds: scene.canvas.durationSeconds,
    fps: scene.canvas.fps,
    frameCount,
    canvas: { preset: scene.canvas.preset, width: dims.width, height: dims.height },
    basemap: { kind: basemapKind, attributionRequired },
    resolvedRegions,
    warnings,
  };

  return { ok: true, scene, resolved, summary, warnings };
}

export { viewportMinZoom };

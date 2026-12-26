export type ErrorCode =
  | "USAGE_INVALID"
  | "SCENE_READ_FAILED"
  | "SCENE_JSON_INVALID"
  | "SCHEMA_VERSION_UNSUPPORTED"
  | "SCHEMA_INVALID"
  | "DURATION_TOO_SHORT"
  | "CAMERA_MISSING_T0"
  | "CAMERA_TIME_ORDER"
  | "CAMERA_ZOOM_OUT_OF_RANGE"
  | "CAMERA_POSE_MISMATCH"
  | "TIME_OUT_OF_RANGE"
  | "TRACE_DRAW_DURATION_EXCEEDS_WINDOW"
  | "LAYER_TYPE_UNSUPPORTED"
  | "THEME_UNSUPPORTED"
  | "BASEMAP_UNSUPPORTED"
  | "REGION_UNKNOWN"
  | "REGION_AMBIGUOUS"
  | "REGION_ADMIN_LEVEL_UNSUPPORTED"
  | "FIT_EMPTY"
  | "FIT_ANTIMERIDIAN"
  | "FIT_PADDING_EXCEEDS_VIEWPORT"
  | "TILESET_MISSING"
  | "TILESET_UNREADABLE"
  | "TILESET_COVERAGE_INCOMPLETE"
  | "DUPLICATE_LAYER_ID"
  | "INSET_FRAME_OVERFLOW"
  | "INSET_FRAME_TOO_SMALL"
  | "GEOJSON_INVALID"
  | "SNAPSHOT_FILENAME_COLLISION"
  | "RESOURCE_LOAD_FAILED"
  | "SETTLE_TIMEOUT"
  | "FFMPEG_MISSING"
  | "FFMPEG_FAILED"
  | "OUTPUT_WRITE_FAILED"
  | "PITCH_EXPERIMENTAL"
  | "CAMERA_HORIZON_EXCEEDS_WORLD";

export interface ErrorCatalogEntry {
  readonly code: ErrorCode;
  readonly severity: "error" | "warning";
  readonly exitCode?: 1 | 2;
  readonly summary: string;
}

/**
 * Frozen v0 error and warning catalog in 1:1 parity with docs/v0-spec.md §7.1.
 */
export const ERROR_CATALOG: Readonly<Record<ErrorCode, ErrorCatalogEntry>> = Object.freeze({
  USAGE_INVALID: {
    code: "USAGE_INVALID",
    severity: "error",
    exitCode: 2,
    summary:
      "Invalid CLI flags, missing required arguments, invalid --gl/--codec/--settle-timeout (> 2147483647 or < 1)/--port value, disallowed command flags (e.g. render flags on snapshot), or non-numeric --at timestamp",
  },
  SCENE_READ_FAILED: {
    code: "SCENE_READ_FAILED",
    severity: "error",
    exitCode: 1,
    summary: "Scene file cannot be opened or read from disk",
  },
  SCENE_JSON_INVALID: {
    code: "SCENE_JSON_INVALID",
    severity: "error",
    exitCode: 1,
    summary: "Scene file is not valid JSON",
  },
  SCHEMA_VERSION_UNSUPPORTED: {
    code: "SCHEMA_VERSION_UNSUPPORTED",
    severity: "error",
    exitCode: 1,
    summary: 'schemaVersion present and not "0.1" (halts all further validation)',
  },
  SCHEMA_INVALID: {
    code: "SCHEMA_INVALID",
    severity: "error",
    exitCode: 1,
    summary: "Zod structural, type, unknown-key, FiniteNumber, HexColor, SlugId, or range failure",
  },
  DURATION_TOO_SHORT: {
    code: "DURATION_TOO_SHORT",
    severity: "error",
    exitCode: 1,
    summary: "Math.round(canvas.durationSeconds * canvas.fps) < 1 (0-frame scene)",
  },
  CAMERA_MISSING_T0: {
    code: "CAMERA_MISSING_T0",
    severity: "error",
    exitCode: 1,
    summary: "No camera keyframe at t = 0",
  },
  CAMERA_TIME_ORDER: {
    code: "CAMERA_TIME_ORDER",
    severity: "error",
    exitCode: 1,
    summary: "Camera keyframe times are not strictly increasing",
  },
  CAMERA_ZOOM_OUT_OF_RANGE: {
    code: "CAMERA_ZOOM_OUT_OF_RANGE",
    severity: "error",
    exitCode: 1,
    summary: "Explicit zoom or fit.maxZoom outside [viewportMinZoom(heightPx), 22]",
  },
  CAMERA_POSE_MISMATCH: {
    code: "CAMERA_POSE_MISMATCH",
    severity: "error",
    exitCode: 1,
    summary: "Applied MapLibre camera after jumpTo diverges from ClockCore pose beyond tolerance",
  },
  TIME_OUT_OF_RANGE: {
    code: "TIME_OUT_OF_RANGE",
    severity: "error",
    exitCode: 1,
    summary: "Keyframe, layer window, seek(t), or CLI --at timestamp outside [0, durationSeconds]",
  },
  TRACE_DRAW_DURATION_EXCEEDS_WINDOW: {
    code: "TRACE_DRAW_DURATION_EXCEEDS_WINDOW",
    severity: "error",
    exitCode: 1,
    summary: "trace.drawDuration > window.end - window.start",
  },
  LAYER_TYPE_UNSUPPORTED: {
    code: "LAYER_TYPE_UNSUPPORTED",
    severity: "error",
    exitCode: 1,
    summary: "Valid v0 layer type not enabled in the active milestone build",
  },
  THEME_UNSUPPORTED: {
    code: "THEME_UNSUPPORTED",
    severity: "error",
    exitCode: 1,
    summary: "Valid v0 theme not enabled in the active milestone build",
  },
  BASEMAP_UNSUPPORTED: {
    code: "BASEMAP_UNSUPPORTED",
    severity: "error",
    exitCode: 1,
    summary: "Valid v0 tiles.basemap PMTiles not enabled in the active milestone build",
  },
  REGION_UNKNOWN: {
    code: "REGION_UNKNOWN",
    severity: "error",
    exitCode: 1,
    summary: "No Admin-0 feature matches the region reference",
  },
  REGION_AMBIGUOUS: {
    code: "REGION_AMBIGUOUS",
    severity: "error",
    exitCode: 1,
    summary: "Alias maps to more than one Admin-0 feature",
  },
  REGION_ADMIN_LEVEL_UNSUPPORTED: {
    code: "REGION_ADMIN_LEVEL_UNSUPPORTED",
    severity: "error",
    exitCode: 1,
    summary: "Admin-1 requested in v0",
  },
  FIT_EMPTY: {
    code: "FIT_EMPTY",
    severity: "error",
    exitCode: 1,
    summary: "Fit regions produced an empty bounding box",
  },
  FIT_ANTIMERIDIAN: {
    code: "FIT_ANTIMERIDIAN",
    severity: "error",
    exitCode: 1,
    summary: "Fit region crosses ±180° or union bbox spans > 180° longitude",
  },
  FIT_PADDING_EXCEEDS_VIEWPORT: {
    code: "FIT_PADDING_EXCEEDS_VIEWPORT",
    severity: "error",
    exitCode: 1,
    summary: "Opposing fit padding leaves zero or negative fit area in target viewport",
  },
  TILESET_MISSING: {
    code: "TILESET_MISSING",
    severity: "error",
    exitCode: 1,
    summary: "Referenced tiles.basemap archive or required bundled local assets not found on disk",
  },
  TILESET_UNREADABLE: {
    code: "TILESET_UNREADABLE",
    severity: "error",
    exitCode: 1,
    summary:
      "Local PMTiles header/magic invalid, unreadable, or archive truncated past file size",
  },
  TILESET_COVERAGE_INCOMPLETE: {
    code: "TILESET_COVERAGE_INCOMPLETE",
    severity: "error",
    exitCode: 1,
    summary:
      "Local PMTiles header bounds or minZoom do not cover the scene's deterministic sample set",
  },
  DUPLICATE_LAYER_ID: {
    code: "DUPLICATE_LAYER_ID",
    severity: "error",
    exitCode: 1,
    summary: "Duplicate top-level layer id or duplicate trace id within the same inset",
  },
  INSET_FRAME_OVERFLOW: {
    code: "INSET_FRAME_OVERFLOW",
    severity: "error",
    exitCode: 1,
    summary: "Normalized inset rectangle leaves [0, 1] canvas bounds",
  },
  INSET_FRAME_TOO_SMALL: {
    code: "INSET_FRAME_TOO_SMALL",
    severity: "error",
    exitCode: 1,
    summary: "Edge-rounded inset pixel viewport has widthPx < 1 or heightPx < 1",
  },
  GEOJSON_INVALID: {
    code: "GEOJSON_INVALID",
    severity: "error",
    exitCode: 1,
    summary: "Trace GeoJSON file missing, unreadable, or wrong geometry type",
  },
  SNAPSHOT_FILENAME_COLLISION: {
    code: "SNAPSHOT_FILENAME_COLLISION",
    severity: "error",
    exitCode: 1,
    summary: "Two distinct explicit --at timestamps format to the same 3-decimal filename",
  },
  RESOURCE_LOAD_FAILED: {
    code: "RESOURCE_LOAD_FAILED",
    severity: "error",
    exitCode: 1,
    summary:
      "Required tile, glyph, sprite, font, GeoJSON asset, WebGL init/context loss (webglcontextlost), or disallowed external request failed",
  },
  SETTLE_TIMEOUT: {
    code: "SETTLE_TIMEOUT",
    severity: "error",
    exitCode: 1,
    summary: "Map or visible inset did not settle before capture (with zero resource errors)",
  },
  FFMPEG_MISSING: {
    code: "FFMPEG_MISSING",
    severity: "error",
    exitCode: 1,
    summary: "Configured or system ffmpeg binary not found when running render",
  },
  FFMPEG_FAILED: {
    code: "FFMPEG_FAILED",
    severity: "error",
    exitCode: 1,
    summary: "ffmpeg exited non-zero, exited early, or lacks a required encoder",
  },
  OUTPUT_WRITE_FAILED: {
    code: "OUTPUT_WRITE_FAILED",
    severity: "error",
    exitCode: 1,
    summary: "Failed to create output directory or write PNG, snapshot.json, extract, or video",
  },
  PITCH_EXPERIMENTAL: {
    code: "PITCH_EXPERIMENTAL",
    severity: "warning",
    summary: "Warning: non-zero pitch in v0",
  },
  CAMERA_HORIZON_EXCEEDS_WORLD: {
    code: "CAMERA_HORIZON_EXCEEDS_WORLD",
    severity: "warning",
    summary:
      "Warning: tilted camera (pitch > 0) projects top frustum edge beyond Web Mercator world bounds (|lat| > 85.051129°)",
  },
});

export const ERROR_CODES: readonly ErrorCode[] = Object.freeze(
  Object.keys(ERROR_CATALOG) as ErrorCode[],
);

export interface ValidationIssue {
  code: ErrorCode;
  path?: string;
  message: string;
  hint?: string;
}

export class TerraStudioError extends Error {
  readonly code: ErrorCode;
  readonly path?: string;
  readonly hint?: string;
  readonly exitCode: 1 | 2;

  constructor(
    code: ErrorCode,
    message: string,
    opts?: { path?: string; hint?: string; exitCode?: 1 | 2 },
  ) {
    super(message);
    this.name = "TerraStudioError";
    this.code = code;
    this.path = opts?.path;
    this.hint = opts?.hint;
    this.exitCode = opts?.exitCode ?? (code === "USAGE_INVALID" ? 2 : 1);
  }

  toIssue(): ValidationIssue {
    const out: ValidationIssue = { code: this.code, message: this.message };
    if (this.path !== undefined) out.path = this.path;
    if (this.hint !== undefined) out.hint = this.hint;
    return out;
  }
}

export function formatPath(segments: readonly (string | number)[]): string | undefined {
  if (segments.length === 0) return undefined;
  let out = "";
  for (const seg of segments) {
    if (typeof seg === "number") {
      out += `[${seg}]`;
    } else if (out.length === 0) {
      out = seg;
    } else {
      out += `.${seg}`;
    }
  }
  return out;
}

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
  | "PITCH_EXPERIMENTAL";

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

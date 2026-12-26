/**
 * Browser-safe entrypoint for `@terrastudio/core/browser`.
 * Contains ZERO Node built-in (`node:fs`, `node:path`, `node:os`, `node:zlib`) or
 * `@terrastudio/data` runtime imports so browser bundles (preview UI, Remotion, HyperFrames)
 * can run `ClockCore.seek(t)` and adapter helpers natively without polyfills.
 */

export { ERROR_CATALOG, ERROR_CODES, formatPath, TerraStudioError } from "./errors.js";
export type { ErrorCatalogEntry, ErrorCode, ValidationIssue } from "./errors.js";

export {
  angularDiff,
  clampMercatorY,
  computeInsetRect,
  computeWindowOpacity,
  DEFAULT_FIT_PADDING,
  evaluateEasing,
  INSET_DEFAULT_PADDING,
  lngLatToMercator,
  MAX_MERCATOR_LAT,
  mercatorToLngLat,
  mod360,
  normalizeBearing,
  normalizePadding,
  parseHexColor,
  PRESET_DIMS,
  shortestArcDelta,
  viewportMinZoom,
} from "./math.js";
export type { CanvasPresetName, EasingName, InsetPixelRect, PaddingTRBL } from "./math.js";

export {
  EMPTY_MULTI_LINESTRING,
  extractRegionExteriorRings,
  precomputeTraceLines,
  sliceTraceGeometry,
  THEME_TRACE_DEFAULTS,
} from "./trace-math.js";
export type {
  PrecomputedTraceGeometry,
  PrecomputedTracePart,
  ThemeTraceDefaults,
} from "./trace-math.js";

export { createClock, createClockCore, evaluateCamera } from "./clock-core.js";
export type {
  CalloutState,
  CameraState,
  ClockCore,
  FrameState,
  GeographicLayerRef,
  InsetState,
  InsetTraceState,
  OverlayLayerRef,
  RegionLayerState,
  Seconds,
  TraceLayerState,
} from "./clock-core.js";

export { createSeekableCoreHost } from "./adapter.js";
export type {
  AdapterBootstrapPayload,
  AdapterFramePayload,
  AdapterSettleResult,
  PreviewBootstrapPayload,
  SeekableCoreHost,
  SeekableSceneHost,
} from "./adapter.js";

export { computeKeyframes, formatSnapshotSeconds, isFrameAligned } from "./keyframes.js";
export type { KeyframeSample } from "./keyframes.js";

export type {
  BasemapKind,
  PmtilesHeaderSummary,
  ResolvedCalloutLayer,
  ResolvedInsetLayer,
  ResolvedInsetTrace,
  ResolvedKeyframe,
  ResolvedLayer,
  ResolvedRegionEntry,
  ResolvedRegionHighlightLayer,
  ResolvedScene,
  ResolvedTraceLayer,
  ThemeRegionDefaults,
  ValidateSummary,
} from "./validate.js";

export type {
  CacheWarmSuccess,
  CliErrorEnvelope,
  PreviewInfo,
  RenderCodecName,
  RenderEnv,
  RenderSuccess,
  SnapshotAttributionDiagnostic,
  SnapshotCalloutDiagnostic,
  SnapshotEntryEnvelope,
  SnapshotInsetDiagnostic,
  SnapshotSuccess,
  ValidateFailure,
  ValidateSuccess,
} from "./envelopes.js";

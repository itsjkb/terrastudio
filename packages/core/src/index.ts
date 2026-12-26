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
  BasemapRef,
  CalloutLayer,
  CameraKeyframe,
  CameraLook,
  CameraLookExplicit,
  CameraLookFit,
  CanvasPreset,
  Easing,
  FiniteNumber,
  HexColor,
  InsetLayer,
  InsetTrace,
  LngLat,
  LocalAssetPath,
  RegionHighlightLayer,
  RegionRef,
  SceneV0,
  SceneV0Base,
  SlugId,
  ThemeId,
  TimeWindow,
  TraceLayer,
  TraceSource,
  TraceStroke,
} from "./schema.js";
export type {
  CameraLookType,
  RegionHighlightLayerType,
  RegionRefType,
  SceneLayerType,
  SceneV0Type,
} from "./schema.js";

export { getSceneJsonSchema, SCENE_JSON_SCHEMA_ID } from "./json-schema.js";

export {
  CacheWarmSuccessSchema,
  CliErrorEnvelopeSchema,
  PreviewInfoSchema,
  RenderEnvSchema,
  RenderSuccessSchema,
  SnapshotSuccessSchema,
  ValidateFailureSchema,
  ValidateSuccessSchema,
  ValidationIssueSchema,
} from "./envelopes.js";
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

export { createSeekableCoreHost } from "./adapter.js";
export type {
  AdapterBootstrapPayload,
  AdapterFramePayload,
  AdapterSettleResult,
  PreviewBootstrapPayload,
  SeekableCoreHost,
  SeekableSceneHost,
} from "./adapter.js";

export { buildRegionLookup, resolveRegionRef } from "./resolver.js";
export type { RegionLookup, ResolveRegionResult } from "./resolver.js";

export { resolveFitCamera } from "./fit.js";
export type { FitResolutionResult, ResolvedCameraPose } from "./fit.js";

export {
  EMPTY_MULTI_LINESTRING,
  extractRegionExteriorRings,
  loadTraceGeoJson,
  precomputeTraceLines,
  sliceTraceGeometry,
  THEME_TRACE_DEFAULTS,
} from "./trace.js";
export type {
  LoadTraceGeoJsonResult,
  PrecomputedTraceGeometry,
  PrecomputedTracePart,
  ThemeTraceDefaults,
} from "./trace.js";

export {
  buildPmtilesV3Buffer,
  computeTileCoverFromSamples,
  computeViewportBbox,
  NodeFilePmtilesSource,
  nodePmtilesDecompress,
  openLocalPmtiles,
  readPmtilesHeaderFromFile,
  validatePmtilesCoverage,
} from "./pmtiles.js";
export type {
  BuildPmtilesOptions,
  CoverageCheckResult,
  LonLatInterval,
  PmtilesTileInput,
  ReadPmtilesHeaderResult,
  SceneTileCover,
  TileCoord,
  ViewportBbox,
  ViewportSample,
} from "./pmtiles.js";

export {
  getDefaultCacheDir,
  M1_SUPPORTED_LAYER_TYPES,
  M1_SUPPORTED_THEMES,
  M2_SUPPORTED_LAYER_TYPES,
  M2_SUPPORTED_THEMES,
  M3_SUPPORTED_LAYER_TYPES,
  M3_SUPPORTED_THEMES,
  resolveBasemapPath,
  THEME_REGION_DEFAULTS,
  validateScene,
} from "./validate.js";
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
  ValidateSceneOptions,
  ValidateSceneResult,
  ValidateSummary,
} from "./validate.js";

export {
  computeSceneViewportSamples,
  computeTileCover,
  createClock,
  createClockCore,
  evaluateCamera,
} from "./clock.js";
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
} from "./clock.js";

export { computeKeyframes, formatSnapshotSeconds, isFrameAligned } from "./keyframes.js";
export type { KeyframeSample } from "./keyframes.js";

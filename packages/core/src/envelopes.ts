import { z } from "zod";
import { ERROR_CODES, type ErrorCode, type ValidationIssue } from "./errors.js";
import type { CameraState } from "./clock-core.js";
import type { InsetPixelRect } from "./math.js";
import type { BasemapKind, ResolvedRegionEntry } from "./validate.js";

/**
 * Frozen v0 CLI `--json` envelope contracts (docs/v0-spec.md §8).
 * Agents consume these exact stdout JSON shapes for validate, snapshot, render,
 * cache warm, preview, and errors.
 */

export interface RenderEnv {
  backend: "gpu" | "swiftshader";
  renderer: string;
  chromiumVersion: string;
  maplibreVersion: string;
}

export interface CliErrorEnvelope {
  ok: false;
  errors: ValidationIssue[];
}

export type ValidateFailure = CliErrorEnvelope;

export interface ValidateSuccess {
  ok: true;
  schemaVersion: "0.1";
  id: string;
  datasetVersion: string;
  durationSeconds: number;
  fps: 24 | 25 | 30 | 60;
  frameCount: number;
  canvas: { preset: "9:16" | "16:9"; width: number; height: number };
  basemap: { kind: BasemapKind; attributionRequired: boolean };
  resolvedRegions: ResolvedRegionEntry[];
  warnings: ValidationIssue[];
}

export interface SnapshotCalloutDiagnostic {
  id: string;
  projected: { x: number; y: number };
  center: { x: number; y: number };
}

export interface SnapshotInsetDiagnostic {
  id: string;
  opacity: number;
  pixelRect: InsetPixelRect;
  appliedCamera: CameraState;
  settleMs: number;
}

export interface SnapshotAttributionDiagnostic {
  text: string;
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

export interface SnapshotEntryEnvelope {
  timeSeconds: number;
  filename: string;
  path: string;
  sha256: string;
  settleMs: number;
  seekedCamera: CameraState;
  appliedCamera: CameraState;
  callouts: SnapshotCalloutDiagnostic[];
  insets: SnapshotInsetDiagnostic[];
  attribution: SnapshotAttributionDiagnostic | null;
}

export interface SnapshotSuccess {
  ok: true;
  id: string;
  out: string;
  renderEnv: RenderEnv;
  snapshots: SnapshotEntryEnvelope[];
}

export type RenderCodecName = "h264" | "prores4444" | "png";

export interface RenderSuccess {
  ok: true;
  id: string;
  out: string;
  codec: RenderCodecName;
  frameCount: number;
  fps: number;
  width: number;
  height: number;
  durationSeconds: number;
  renderEnv: RenderEnv;
  ffmpeg?: {
    bin: string;
    args: string[];
  };
  framesDir?: string;
  settleMs: {
    p50: number;
    p95: number;
    max: number;
  };
}

export interface CacheWarmSuccess {
  ok: true;
  id: string;
  source: string;
  out: string;
  sampleCount: number;
  tileCount: number;
  extractedTileCount: number;
  minZoom: number;
  maxZoom: number;
  bbox: [number, number, number, number];
  bytes: number;
}

export interface PreviewInfo {
  ok: true;
  id: string;
  url: string;
  host: string;
  port: number;
  preset: "9:16" | "16:9";
  width: number;
  height: number;
  fps: 24 | 25 | 30 | 60;
  durationSeconds: number;
  frameCount: number;
  keyframes: number[];
}

// Runtime Zod schemas for frozen CLI `--json` envelope verification

const ErrorCodeSchema = z.enum(ERROR_CODES as [ErrorCode, ...ErrorCode[]]);

export const ValidationIssueSchema = z
  .object({
    code: ErrorCodeSchema,
    path: z.string().optional(),
    message: z.string(),
    hint: z.string().optional(),
  })
  .strict();

export const CliErrorEnvelopeSchema = z
  .object({
    ok: z.literal(false),
    errors: z.array(ValidationIssueSchema).min(1),
  })
  .strict();

export const RenderEnvSchema = z
  .object({
    backend: z.enum(["gpu", "swiftshader"]),
    renderer: z.string(),
    chromiumVersion: z.string(),
    maplibreVersion: z.string(),
  })
  .strict();

const CameraStateSchema = z
  .object({
    center: z.tuple([z.number().finite(), z.number().finite()]),
    zoom: z.number().finite(),
    bearing: z.number().finite(),
    pitch: z.number().finite(),
  })
  .strict();

const InsetPixelRectSchema = z
  .object({
    left: z.number().int(),
    right: z.number().int(),
    top: z.number().int(),
    bottom: z.number().int(),
    widthPx: z.number().int().positive(),
    heightPx: z.number().int().positive(),
  })
  .strict();

export const ValidateSuccessSchema = z
  .object({
    ok: z.literal(true),
    schemaVersion: z.literal("0.1"),
    id: z.string(),
    datasetVersion: z.string(),
    durationSeconds: z.number().finite().positive(),
    fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]),
    frameCount: z.number().int().positive(),
    canvas: z
      .object({
        preset: z.enum(["9:16", "16:9"]),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
      })
      .strict(),
    basemap: z
      .object({
        kind: z.enum(["bundled-natural-earth", "pmtiles", "none"]),
        attributionRequired: z.boolean(),
      })
      .strict(),
    resolvedRegions: z.array(
      z
        .object({
          ref: z.string(),
          adm0A3: z.string(),
          name: z.string(),
        })
        .strict(),
    ),
    warnings: z.array(ValidationIssueSchema),
  })
  .strict();

export const ValidateFailureSchema = CliErrorEnvelopeSchema;

export const SnapshotSuccessSchema = z
  .object({
    ok: z.literal(true),
    id: z.string(),
    out: z.string(),
    renderEnv: RenderEnvSchema,
    snapshots: z.array(
      z
        .object({
          timeSeconds: z.number().finite(),
          filename: z.string(),
          path: z.string(),
          sha256: z.string().regex(/^[0-9a-f]{64}$/),
          settleMs: z.number().finite().nonnegative(),
          seekedCamera: CameraStateSchema,
          appliedCamera: CameraStateSchema,
          callouts: z.array(
            z
              .object({
                id: z.string(),
                projected: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
                center: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
              })
              .strict(),
          ),
          insets: z.array(
            z
              .object({
                id: z.string(),
                opacity: z.number().finite(),
                pixelRect: InsetPixelRectSchema,
                appliedCamera: CameraStateSchema,
                settleMs: z.number().finite().nonnegative(),
              })
              .strict(),
          ),
          attribution: z
            .object({
              text: z.string(),
              rect: z
                .object({
                  left: z.number().finite(),
                  top: z.number().finite(),
                  right: z.number().finite(),
                  bottom: z.number().finite(),
                  width: z.number().finite(),
                  height: z.number().finite(),
                })
                .strict(),
            })
            .strict()
            .nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export const RenderSuccessSchema = z
  .object({
    ok: z.literal(true),
    id: z.string(),
    out: z.string(),
    codec: z.enum(["h264", "prores4444", "png"]),
    frameCount: z.number().int().positive(),
    fps: z.number().int().positive(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    durationSeconds: z.number().finite().positive(),
    renderEnv: RenderEnvSchema,
    ffmpeg: z
      .object({
        bin: z.string(),
        args: z.array(z.string()),
      })
      .strict()
      .optional(),
    framesDir: z.string().optional(),
    settleMs: z
      .object({
        p50: z.number().finite().nonnegative(),
        p95: z.number().finite().nonnegative(),
        max: z.number().finite().nonnegative(),
      })
      .strict(),
  })
  .strict();

export const CacheWarmSuccessSchema = z
  .object({
    ok: z.literal(true),
    id: z.string(),
    source: z.string(),
    out: z.string(),
    sampleCount: z.number().int().nonnegative(),
    tileCount: z.number().int().nonnegative(),
    extractedTileCount: z.number().int().nonnegative(),
    minZoom: z.number().int().nonnegative(),
    maxZoom: z.number().int().nonnegative(),
    bbox: z.tuple([
      z.number().finite(),
      z.number().finite(),
      z.number().finite(),
      z.number().finite(),
    ]),
    bytes: z.number().int().positive(),
  })
  .strict();

export const PreviewInfoSchema = z
  .object({
    ok: z.literal(true),
    id: z.string(),
    url: z.string().url(),
    host: z.string(),
    port: z.number().int().positive(),
    preset: z.enum(["9:16", "16:9"]),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]),
    durationSeconds: z.number().finite().positive(),
    frameCount: z.number().int().positive(),
    keyframes: z.array(z.number().finite()).min(1),
  })
  .strict();

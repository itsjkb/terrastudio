import type { ResolvedScene } from "./validate.js";

export interface KeyframeSample {
  timeSeconds: number;
  formattedSeconds: string;
  filename: string;
  frameAligned: boolean;
}

export function formatSnapshotSeconds(t: number): string {
  const s = t.toFixed(3);
  return s === "-0.000" ? "0.000" : s;
}

export function isFrameAligned(t: number, fps: number): boolean {
  const scaled = t * fps;
  return Math.abs(scaled - Math.round(scaled)) < 1e-9;
}

/**
 * Expand a scene's Milestone 2 `--keyframes` QA set per docs/v0-spec.md §8.2:
 * - t = 0
 * - every camera keyframe time
 * - every layer window start and end
 * - every trace's window.start + drawDuration
 * - last encoded frame (frameCount - 1) / fps
 * - durationSeconds
 *
 * Self-deduplicates colliding 3-decimal filenames, preferring frame-aligned timestamps
 * (`i / fps`) over non-frame-aligned edges, so a valid scene's `--keyframes` never fails
 * with SNAPSHOT_FILENAME_COLLISION.
 */
export function computeKeyframes(resolved: ResolvedScene): KeyframeSample[] {
  const { durationSeconds, fps, frameCount } = resolved.canvas;
  const rawTimes: number[] = [0, (frameCount - 1) / fps, durationSeconds];

  for (const kf of resolved.camera.keyframes) {
    rawTimes.push(kf.t);
  }
  for (const layer of resolved.layers) {
    rawTimes.push(layer.window.start, layer.window.end);
    if (layer.type === "trace") {
      rawTimes.push(layer.window.start + layer.drawDuration);
    }
  }

  // Normalize -0 -> 0, clamp numeric noise strictly into [0, durationSeconds], sort ascending
  const normalized = rawTimes
    .map((t) => (Object.is(t, -0) ? 0 : Math.max(0, Math.min(durationSeconds, t))))
    .sort((a, b) => a - b);

  // Deduplicate exact numerical duplicates first
  const distinctTimes: number[] = [];
  for (const t of normalized) {
    if (distinctTimes.length === 0 || Math.abs(t - distinctTimes[distinctTimes.length - 1]) > 1e-12) {
      distinctTimes.push(t);
    }
  }

  // Deduplicate colliding 3-decimal filenames, preferring frame-aligned timestamps
  const byFormatted = new Map<string, KeyframeSample>();
  for (const t of distinctTimes) {
    const formattedSeconds = formatSnapshotSeconds(t);
    const filename = `${resolved.id}@t${formattedSeconds}.png`;
    const aligned = isFrameAligned(t, fps);
    const existing = byFormatted.get(formattedSeconds);

    if (!existing) {
      byFormatted.set(formattedSeconds, {
        timeSeconds: t,
        formattedSeconds,
        filename,
        frameAligned: aligned,
      });
    } else if (!existing.frameAligned && aligned) {
      byFormatted.set(formattedSeconds, {
        timeSeconds: t,
        formattedSeconds,
        filename,
        frameAligned: true,
      });
    }
  }

  return [...byFormatted.values()].sort((a, b) => a.timeSeconds - b.timeSeconds);
}

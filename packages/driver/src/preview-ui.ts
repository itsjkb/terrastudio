import { MAX_MERCATOR_LAT, type CameraState, type FrameState, type InsetState } from "@terrastudio/core/browser";
import type { CaptureInitConfig } from "./capture-page.js";

/** GET /preview.json. The loopback server resolves all assets and computes exact QA times. */
export interface PreviewSceneConfig {
  id: string;
  title?: string;
  fps: number;
  durationSeconds: number;
  frameCount: number;
  keyframes: number[];
  config: CaptureInitConfig;
}

export type Pair = [number, number];
type Bounds = Pick<DOMRect, "left" | "top" | "width" | "height">;

export function nativePoint(rect: Bounds, width: number, height: number, x: number, y: number): Pair | null {
  const px = (x - rect.left) * width / rect.width;
  const py = (y - rect.top) * height / rect.height;
  return px >= 0 && py >= 0 && px < width && py < height ? [px, py] : null;
}

/** Keep a pick on its original world copy for projection, canonicalize for the scene DSL. */
export function canonicalPosition(point: Pair | null): Pair | null {
  if (!point || !point.every(Number.isFinite) || Math.abs(point[1]) > MAX_MERCATOR_LAT + 1e-10) return null;
  const [lng, lat] = point;
  return [Math.abs(lng) <= 180 ? lng : ((lng % 360 + 540) % 360) - 180, lat];
}

export interface PickedPosition {
  raw: Pair;
  lngLat: Pair;
  insetId?: string;
}

export function visible(inset: InsetState) {
  return inset.visible && inset.opacity > 0;
}

export function mapPick(
  native: Pair,
  insets: readonly InsetState[],
  unproject: (point: Pair, insetId?: string) => Pair | null,
): PickedPosition | undefined {
  const point: Pair = [...native];
  // Later visible insets cover earlier ones. Their cameras are independent.
  let insetId: string | undefined;
  for (let i = insets.length - 1; i >= 0; --i) {
    const inset = insets[i];
    const { left, right, top, bottom } = inset.pixelRect;
    if (visible(inset) && point[0] >= left && point[0] < right && point[1] >= top && point[1] < bottom) {
      insetId = inset.id;
      point[0] -= left;
      point[1] -= top;
      break;
    }
  }
  const raw = unproject(point, insetId);
  const lngLat = canonicalPosition(raw);
  return raw && lngLat ? { raw, lngLat, insetId } : undefined;
}

export function coordinates([lng, lat]: Pair): string {
  return `[${lng.toFixed(6)}, ${lat.toFixed(6)}]`;
}

export function cameraSnippet(t: number, { center, zoom, bearing, pitch }: CameraState): string {
  // Keep exact clock values. Rounding zoom can push a valid pose below viewportMinZoom.
  return JSON.stringify({ t, look: { center, zoom, bearing, pitch } }, null, 2);
}

export function anchorSnippet(lngLat: Pair): string {
  return JSON.stringify({ lngLat }, null, 2);
}

/** Step to the adjacent sample, including from off-grid keyframes and a partial end frame. */
export function stepTime(t: number, direction: -1 | 1, scene: Pick<PreviewSceneConfig, "fps" | "frameCount" | "durationSeconds">): number {
  const { fps, frameCount, durationSeconds } = scene;
  const frame = t * fps;
  const index = direction > 0 ? Math.floor(frame + 1e-9) + 1 : Math.ceil(frame - 1e-9) - 1;
  if (direction > 0 && index >= frameCount) return durationSeconds;
  return Math.max(0, Math.min(frameCount - 1, index)) / fps;
}

/**
 * MapLibre settle work cannot overlap. Drop intermediate drag samples and only
 * publish a settled pose if it is still the most recent request.
 */
export function createSeekQueue(
  apply: (time: number) => Promise<FrameState>,
  commit: (frame: FrameState) => void,
  fail: (error: unknown) => void,
) {
  let pending: number | undefined;
  let busy = false;
  return async (t: number) => {
    pending = t;
    if (busy) return;
    busy = true;
    try {
      while (pending !== undefined) {
        const requested = pending;
        pending = undefined;
        try {
          const frame = await apply(requested);
          if (pending === undefined) commit(frame);
        } catch (error) {
          if (pending === undefined) fail(error);
        }
      }
    } finally {
      busy = false;
    }
  };
}

const paths = {
  terrain: "M2 8 11 3Q12 2.5 13 3L22 8 12 13Z M2 12 12 17 22 12 M2 16 12 21 22 16",
  camera: "M4 6h3l2-3h6l2 3h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z",
  crosshair: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0Z M12 1v6m0 10v6M1 12h6m10 0h6 M12 12h.01",
  copy: "M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2Z M4 15q-1 0-1-2V5q0-2 2-2h8q2 0 2 1",
  back: "M5 5v14 M18 5 8 12l10 7Z",
  forward: "M19 5v14 M6 5l10 7-10 7Z",
  diamond: "M12 3l9 9-9 9-9-9Z",
  close: "m6 6 12 12M6 18 18 6",
};

function icon(name: keyof typeof paths) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function control(id: string, glyph: keyof typeof paths, label: string, compact = false) {
  const button = el("button", compact ? "icon-button" : "copy-button");
  button.id = id;
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(icon(glyph));
  if (!compact) button.append(el("span", "", label));
  return button;
}

function section(name: string, glyph: keyof typeof paths) {
  const panel = el("section", "inspector-section");
  const heading = el("h2", "section-heading");
  heading.append(icon(glyph), name);
  panel.append(heading);
  return panel;
}

function reading(parent: HTMLElement, id: string, name: string) {
  const row = el("div", "reading");
  const value = el("span", "value", "—");
  value.id = id;
  row.append(el("span", "label", name), value);
  parent.append(row);
  return value;
}

export function createPreviewUI(root: HTMLElement, info: PreviewSceneConfig) {
  const { width, height } = info.config;
  const ratio = width > height ? "16:9" : "9:16";
  const header = el("header", "studio-header");
  const brand = el("div", "brand");
  brand.append(icon("terrain"), "TerraStudio");
  const title = el("h1", "scene-title", info.title?.trim() || info.id);
  title.title = info.id;
  const meta = el("div", "scene-meta");
  meta.append(el("span", "", ratio), el("span", "", `${width} × ${height}`), el("span", "", `${info.fps} fps`));
  const status = el("span", "status", "Loading");
  status.setAttribute("role", "status");
  header.append(brand, title, meta, status);

  const workbench = el("main", "workbench");
  const viewer = el("div", "viewer");
  const viewport = el("div", "viewport");
  const stage = el("div", "stage");
  stage.id = "stage";
  stage.tabIndex = 0;
  stage.setAttribute("role", "button");
  stage.setAttribute("aria-label", "Pick a point on the map. Press Enter to pick the center.");
  stage.style.width = `${width}px`;
  stage.style.height = `${height}px`;
  for (const id of ["map", "overlays"]) {
    const layer = el("div", "");
    layer.id = id;
    stage.append(layer);
  }
  const marker = el("span", "pick-marker");
  marker.hidden = true;
  const alert = el("div", "preview-error");
  alert.setAttribute("role", "alert");
  alert.hidden = true;
  viewport.append(stage, marker);
  viewer.append(viewport, alert);

  const inspector = el("aside", "inspector");
  const camera = section("Camera", "camera");
  const center = reading(camera, "center", "Center");
  const zoom = reading(camera, "zoom", "Zoom");
  const bearing = reading(camera, "bearing", "Bearing");
  const pitch = reading(camera, "pitch", "Pitch");
  const copyCamera = control("copy-camera", "copy", "Copy keyframe");
  copyCamera.disabled = true;
  camera.append(copyCamera);

  const picker = section("Coordinates", "crosshair");
  const hovered = reading(picker, "hovered", "Cursor");
  const picked = reading(picker, "picked", "Picked");
  const clear = control("clear-pick", "close", "Clear picked point", true);
  clear.hidden = true;
  picker.querySelector("h2")!.append(clear);
  const hint = el("p", "pick-hint", "Click the map to pick a point.");
  const copyAnchor = control("copy-anchor", "copy", "Copy anchor");
  copyAnchor.disabled = true;
  picker.append(hint, copyAnchor);
  const fallback = el("textarea", "clipboard-fallback");
  fallback.hidden = fallback.readOnly = true;
  fallback.setAttribute("aria-label", "Select and copy JSON");
  inspector.append(camera, picker, fallback);
  workbench.append(viewer, inspector);

  const footer = el("footer", "transport");
  const controls = el("div", "transport-row");
  const back = control("step-back", "back", "Previous frame", true);
  const forward = control("step-forward", "forward", "Next frame", true);
  const clock = el("div", "time-display");
  const time = el("span", "current-time", "—");
  time.id = "time";
  clock.append(time, ` / ${info.durationSeconds.toFixed(3)} s`);
  const track = el("div", "track");
  const scrubber = el("input", "scrubber");
  scrubber.id = "scrubber";
  scrubber.type = "range";
  scrubber.min = "0";
  scrubber.max = String(info.durationSeconds);
  scrubber.step = "any";
  scrubber.value = "0";
  scrubber.setAttribute("aria-label", "Seek time in seconds");
  const ticks = el("div", "ticks");
  ticks.setAttribute("aria-hidden", "true");
  track.append(ticks, scrubber);
  const frameCounter = el("div", "frame-counter");
  const frameIndex = el("span", "", "—");
  frameIndex.id = "frame-index";
  frameCounter.append("Frame ", frameIndex);
  controls.append(back, forward, clock, track, frameCounter);
  const jumps = el("nav", "jumps");
  jumps.setAttribute("aria-label", "Keyframes");
  const legend = el("span", "jump-label");
  legend.append(icon("diamond"), "Keyframes");
  const list = el("div", "jump-list");
  const chips = info.keyframes.map((seconds) => {
    const tick = el("span", "tick");
    tick.style.left = `${seconds / info.durationSeconds * 100}%`;
    ticks.append(tick);
    const chip = el("button", "jump", seconds.toFixed(3));
    chip.type = "button";
    chip.dataset.timeSeconds = String(seconds);
    chip.setAttribute("aria-label", `Seek to ${seconds.toFixed(3)} seconds`);
    list.append(chip);
    return chip;
  });
  jumps.append(legend, list);
  footer.append(controls, jumps);
  root.replaceChildren(header, workbench, footer);
  return {
    status, viewer, viewport, stage, marker, alert, center, zoom, bearing, pitch,
    copyCamera, hovered, picked, clear, hint, copyAnchor, fallback, back, forward,
    time, frameIndex, scrubber, chips,
  };
}

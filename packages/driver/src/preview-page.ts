import type { FrameState } from "@terrastudio/core";
import { bridge } from "./capture-page.js";
import {
  anchorSnippet, cameraSnippet, coordinates, createPreviewUI,
  createSeekQueue, mapPick, nativePoint, stepTime, visible, type Pair, type PickedPosition, type PreviewSceneConfig,
} from "./preview-ui.js";

async function getJSON<T>(path: string): Promise<T> {
  const response = await fetch(path, { mode: "same-origin", redirect: "error", cache: "no-store" });
  if (!response.ok) throw new Error(`Preview request failed (HTTP ${response.status})`);
  return response.json() as Promise<T>;
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export async function mountPreviewPage(root: HTMLElement, info: PreviewSceneConfig) {
  const { config, durationSeconds } = info;
  const { width, height } = config;
  const ui = createPreviewUI(root, info);
  let current: FrameState | undefined;
  let target = 0;
  let picked: PickedPosition | undefined;
  let pointer: Pair | undefined;

  function showMarker() {
    ui.marker.hidden = true;
    if (!current || !picked || root.dataset.status !== "ready") return;
    const rect = picked.insetId === undefined
      ? { left: 0, top: 0, widthPx: width, heightPx: height }
      : current.insets.find((s) => s.id === picked?.insetId && visible(s))?.pixelRect;
    if (!rect) return;
    const point = bridge.project(picked.raw, picked.insetId);
    if (!point || !point.every(Number.isFinite)) return;
    const [x, y] = point;
    if (x < 0 || y < 0 || x >= rect.widthPx || y >= rect.heightPx) return;
    ui.marker.style.left = `${(rect.left + x) / width * 100}%`;
    ui.marker.style.top = `${(rect.top + y) / height * 100}%`;
    ui.marker.hidden = false;
  }

  function atPointer([x, y]: Pair): PickedPosition | undefined {
    if (root.dataset.status !== "ready" || !current) return;
    const point = nativePoint(ui.stage.getBoundingClientRect(), width, height, x, y);
    return point ? mapPick(point, current.insets, bridge.unproject) : undefined;
  }

  function hover() {
    const hit = pointer && atPointer(pointer);
    ui.hovered.textContent = hit ? coordinates(hit.lngLat) : "—";
  }

  function sizeStage() {
    const scale = Math.min(ui.viewer.clientWidth / width, ui.viewer.clientHeight / height, 1);
    ui.viewport.style.width = `${width * scale}px`;
    ui.viewport.style.height = `${height * scale}px`;
    ui.stage.style.transform = `scale(${scale})`;
    hover();
  }

  sizeStage();
  const resize = new ResizeObserver(sizeStage);
  resize.observe(ui.viewer);

  // Only one snippet can own the clipboard. An earlier write may finish
  // after a second click, a new pick, or a camera change.
  let copyRequest = 0;
  function resetCopy() {
    copyRequest++;
    ui.copyCamera.querySelector("span")!.textContent = "Copy keyframe";
    ui.copyAnchor.querySelector("span")!.textContent = "Copy anchor";
    ui.fallback.hidden = true;
  }

  function setPick(point?: PickedPosition) {
    picked = point;
    ui.picked.textContent = point ? coordinates(point.lngLat) : "—";
    ui.clear.hidden = !point;
    ui.copyAnchor.disabled = !point;
    ui.hint.textContent = point ? "Longitude, latitude" : "Click the map to pick a point.";
    resetCopy();
    showMarker();
  }

  function pickAt(position: Pair) {
    const hit = atPointer(position);
    if (hit) setPick(hit);
  }

  ui.stage.addEventListener("pointermove", (event) => {
    pointer = [event.clientX, event.clientY];
    hover();
  });
  ui.stage.addEventListener("pointerleave", () => {
    pointer = undefined;
    hover();
  });
  // Chromium rounds click coordinates down to integer CSS pixels. At a
  // portrait preview scale this can move a pick several native pixels.
  let released: Pair | undefined;
  ui.stage.addEventListener("pointerup", (event) => {
    if (event.isPrimary && event.button === 0) released = [event.clientX, event.clientY];
  });
  ui.stage.addEventListener("click", (event) => {
    pickAt(released ?? [event.clientX, event.clientY]);
    released = undefined;
  });
  ui.stage.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setPick();
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    const rect = ui.stage.getBoundingClientRect();
    pickAt([rect.left + rect.width / 2, rect.top + rect.height / 2]);
  });
  ui.clear.onclick = () => setPick();

  async function copy(button: HTMLButtonElement, snippet: string) {
    resetCopy();
    const request = copyRequest;
    try {
      await navigator.clipboard.writeText(snippet);
      if (request !== copyRequest) return;
      button.querySelector("span")!.textContent = button === ui.copyCamera ? "Keyframe copied" : "Anchor copied";
    } catch {
      // Clipboard access may be disabled even on loopback.
      if (request !== copyRequest) return;
      ui.fallback.value = snippet;
      ui.fallback.hidden = false;
      ui.fallback.focus();
      ui.fallback.select();
    }
  }

  ui.copyCamera.onclick = () => {
    if (current) void copy(ui.copyCamera, cameraSnippet(current.timeSeconds, current.camera));
  };
  ui.copyAnchor.onclick = () => {
    if (picked) void copy(ui.copyAnchor, anchorSnippet(picked.lngLat));
  };

  function failed(error: unknown) {
    root.dataset.status = "error";
    ui.status.textContent = "Error";
    ui.alert.textContent = errorText(error);
    ui.alert.hidden = false;
  }

  function commit(state: FrameState) {
    current = state;
    const { camera, timeSeconds } = state;
    ui.time.textContent = timeSeconds.toFixed(3);
    ui.frameIndex.textContent = String(state.frameIndex);
    ui.center.textContent = coordinates(camera.center);
    ui.zoom.textContent = camera.zoom.toFixed(3);
    ui.bearing.textContent = `${camera.bearing.toFixed(2)}°`;
    ui.pitch.textContent = `${camera.pitch.toFixed(2)}°`;
    ui.copyCamera.disabled = false;
    for (const chip of ui.chips) {
      chip.setAttribute("aria-current", String(Number(chip.dataset.timeSeconds) === timeSeconds));
    }
    ui.status.textContent = "Ready";
    root.dataset.time = String(timeSeconds);
    root.dataset.status = "ready";
    showMarker();
    hover();
  }

  // Keep the last settled map visible while MapLibre loads the next pose.
  // This is a copy of the driver's preserved frame, never a rendering input.
  const still = document.createElement("canvas");
  ui.stage.querySelector("#map")!.after(still);
  still.hidden = true;
  function holdMap() {
    const canvas = ui.stage.querySelector<HTMLCanvasElement>("#map canvas");
    if (!canvas || !still.hidden) return;
    still.width = width;
    still.height = height;
    still.getContext("2d")?.drawImage(canvas, 0, 0, width, height);
    still.hidden = false;
  }

  // /frame uses ClockCore.seek. Like CLI capture, reset placement history
  // on camera changes so revisiting a time cannot inherit different labels.
  let previous: FrameState["camera"] | undefined;
  const enqueue = createSeekQueue(async (t) => {
    const frame = await getJSON<FrameState>(`/frame?t=${encodeURIComponent(t)}`);
    if (frame.timeSeconds !== t) throw new Error("Unexpected preview timestamp");
    const camera = frame.camera;
    if (!previous || previous.zoom !== camera.zoom || previous.pitch !== camera.pitch ||
        previous.bearing !== camera.bearing || previous.center[0] !== camera.center[0] ||
        previous.center[1] !== camera.center[1]) {
      holdMap();
      previous = undefined;
      const init = await bridge.init({ ...config, initialCamera: camera, preserveInsets: true });
      if (!init.ok) throw new Error(`${init.code} · ${init.message}`);
    }
    const result = await bridge.renderFrame(frame);
    if (!result.ok) {
      previous = undefined;
      throw new Error(`${result.code} · ${result.message}`);
    }
    previous = camera;
    return frame;
  }, (state) => {
    still.hidden = true;
    commit(state);
  }, failed);

  function seek(time: number) {
    target = Math.max(0, Math.min(durationSeconds, time));
    root.dataset.status = "seeking";
    ui.status.textContent = current ? "Seeking" : "Loading";
    ui.marker.hidden = ui.alert.hidden = true;
    ui.copyCamera.disabled = true;
    resetCopy();
    ui.hovered.textContent = "—";
    ui.back.disabled = target === 0;
    ui.forward.disabled = target === durationSeconds;
    ui.scrubber.value = String(target);
    ui.scrubber.setAttribute("aria-valuetext", `${target.toFixed(3)} seconds`);
    ui.scrubber.style.setProperty("--progress", `${target / durationSeconds * 100}%`);
    return enqueue(target);
  }

  function step(direction: -1 | 1) {
    void seek(stepTime(target, direction, info));
  }
  ui.back.onclick = () => step(-1);
  ui.forward.onclick = () => step(1);
  ui.scrubber.oninput = () => void seek(ui.scrubber.valueAsNumber);
  ui.scrubber.onkeydown = (event) => {
    if (!["ArrowLeft", "ArrowDown", "ArrowRight", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    step(event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1 : 1);
  };
  ui.chips.forEach((chip, i) => {
    chip.onclick = () => void seek(info.keyframes[i]);
  });

  await seek(0);
  return () => {
    resize.disconnect();
    bridge.destroy();
    root.replaceChildren();
  };
}

async function start() {
  const root = document.getElementById("preview-root") ?? document.body.appendChild(document.createElement("div"));
  root.id = "preview-root";
  root.dataset.status = "loading";
  root.textContent = "Loading preview…";
  try {
    const info = await getJSON<PreviewSceneConfig>("/preview.json");
    await mountPreviewPage(root, info);
  } catch (error) {
    root.dataset.status = "error";
    root.textContent = errorText(error);
    root.setAttribute("role", "alert");
  }
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else void start();
}

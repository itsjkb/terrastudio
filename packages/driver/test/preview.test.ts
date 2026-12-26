import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { CalloutLayer, CameraKeyframe, computeKeyframes, createClock, validateScene } from "@terrastudio/core";
import {
  anchorSnippet, cameraSnippet, canonicalPosition, createPreviewUI, createSeekQueue,
  mapPick, nativePoint, stepTime, type Pair, type PreviewSceneConfig,
} from "../src/preview-ui.js";

const fixture = JSON.parse(readFileSync(new URL("../../../fixtures/cyprus-full.scene.json", import.meta.url), "utf8"));
const result = validateScene(fixture);
if (!result.ok) throw new Error(JSON.stringify(result.errors));
const scene = result.resolved;
const clock = createClock(scene);
const keyframes = computeKeyframes(scene).map((k) => k.timeSeconds);

describe("preview coordinates and clipboard", () => {
  it.each([[1080, 1920, 0.3125], [1920, 1080, 0.625]])(
    "converts pointer offsets on a scaled %ix%i stage to native MapLibre pixels",
    (w, h, scale) => {
      const rect = { left: 63.25, top: 51.75, width: w * scale, height: h * scale };
      const point = nativePoint(rect, w, h, rect.left + rect.width / 2, rect.top + rect.height / 4);
      const unproject = vi.fn((): Pair => [33, 35]);
      expect(mapPick(point!, [], unproject)?.lngLat).toEqual([33, 35]);
      expect(unproject).toHaveBeenCalledWith([w / 2, h / 4], undefined);
      expect(nativePoint(rect, w, h, rect.left - 1, rect.top)).toBeNull();
      expect(nativePoint(rect, w, h, rect.left, rect.top + rect.height)).toBeNull();
      expect(nativePoint({ ...rect, width: 0 }, w, h, rect.left, rect.top)).toBeNull();
    },
  );

  it("uses inset-local pixels only when the topmost inset paints", () => {
    const insets = clock.seek(7).insets;
    const unproject = vi.fn((): Pair => [200, 20]);
    const point: Pair = [86 + 205.5, 1190 + 211.5];
    const pick = mapPick(point, [...insets, { ...insets[0], id: "top" }], unproject);
    expect(pick).toEqual({ insetId: "top", raw: [200, 20], lngLat: [-160, 20] });
    expect(unproject).toHaveBeenLastCalledWith([205.5, 211.5], "top");
    mapPick(point, clock.seek(10).insets, unproject);
    expect(unproject).toHaveBeenLastCalledWith(point, undefined);
    mapPick([497, 1300], insets, unproject);
    expect(unproject).toHaveBeenLastCalledWith([497, 1300], undefined);
  });

  it("wraps world copies and discards off-map or invalid positions", () => {
    expect(canonicalPosition([-561, 35])).toEqual([159, 35]);
    expect(canonicalPosition([180, 0])).toEqual([180, 0]);
    expect(canonicalPosition([Infinity, 0])).toBeNull();
    expect(canonicalPosition([0, 86])).toBeNull();
    expect(mapPick([0, 0], [], () => null)).toBeUndefined();
  });

  it("copies exact seek times, validated camera keyframes and the anchor field", () => {
    const t = 299 / 30;
    const camera = clock.seek(t).camera;
    const key = JSON.parse(cameraSnippet(t, camera));
    expect(key).toEqual({ t, look: camera });
    expect(CameraKeyframe.parse(key).look).toEqual(camera);
    const anchor = JSON.parse(anchorSnippet([33.084182, 34.913329]));
    expect(anchor).toEqual({ lngLat: [33.084182, 34.913329] });
    const callout = { ...fixture.layers[2], anchor };
    expect(CalloutLayer.parse(callout).anchor).toEqual(anchor);
    expect(validateScene({
      ...fixture,
      camera: { keyframes: [fixture.camera.keyframes[0], key] },
      layers: [callout],
    }).ok).toBe(true);
  });
});

describe("deterministic preview seeks", () => {
  it("steps across the complete sequence with a separate end pose, without drift", () => {
    let t = 0;
    expect(stepTime(t, -1, clock)).toBe(0);
    for (let i = 1; i <= 300; i++) {
      t = stepTime(t, 1, clock);
      expect(t).toBe(i / 30);
    }
    expect(stepTime(10, 1, clock)).toBe(10);
    for (let i = 299; i >= 0; i--) {
      t = stepTime(t, -1, clock);
      expect(t).toBe(i / 30);
    }
    const partial = { ...clock, durationSeconds: 10.01 };
    expect(stepTime(299 / 30, 1, partial)).toBe(10.01);
    expect(stepTime(10.01, -1, partial)).toBe(299 / 30);
    expect(stepTime(4.25, -1, clock)).toBe(127 / 30);
    expect(stepTime(4.25, 1, clock)).toBe(128 / 30);
  });

  it("serializes rapid changes and publishes only the latest settled frame", async () => {
    const apply = vi.fn(async (t: number) => clock.seek(t));
    const commit = vi.fn();
    const fail = vi.fn();
    const seek = createSeekQueue(apply, commit, fail);
    await Promise.all([seek(7), seek(10), seek(0), seek(9.5)]);
    expect(apply.mock.calls).toEqual([[7], [9.5]]);
    expect(commit).toHaveBeenCalledExactlyOnceWith(clock.seek(9.5));
    expect(fail).not.toHaveBeenCalled();
  });

  it("shows a settle error without committing the failed time and can recover", async () => {
    const commit = vi.fn();
    const fail = vi.fn();
    const seek = createSeekQueue(async (t) => clock.seek(t), commit, fail);
    await seek(-1);
    expect(commit).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledOnce();
    await seek(5.5);
    expect(commit).toHaveBeenCalledExactlyOnceWith(clock.seek(5.5));
  });
});

it("renders an untrusted title as literal text and preserves exact QA chip times", () => {
  // A minimal DOM double keeps this a Node unit test. Markup insertion is prohibited.
  const elements = new Map<string, ElementStub[]>();
  class ElementStub {
    style = {};
    dataset: Record<string, string> = {};
    textContent = "";
    set innerHTML(_html: string) { throw new Error("Markup insertion"); }
    append() {}
    replaceChildren() {}
    setAttribute() {}
    querySelector() { return this; }
  }
  const make = (tag: string) => {
    const node = new ElementStub();
    elements.set(tag, [...(elements.get(tag) ?? []), node]);
    return node;
  };
  vi.stubGlobal("document", { createElement: make, createElementNS: (_ns: string, tag: string) => make(tag) });
  try {
    const title = '</script><img src=x onerror="throw 1">';
    const info: PreviewSceneConfig = {
      id: scene.id, title, keyframes, ...scene.canvas,
      config: { ...scene.canvas, theme: scene.theme, style: { version: 8, layers: [], sources: {} } },
    };
    const ui = createPreviewUI(make("root") as unknown as HTMLElement, info);
    expect(elements.get("h1")?.[0].textContent).toBe(title);
    expect(elements.has("img")).toBe(false);
    expect(ui.chips.map((chip) => Number(chip.dataset.timeSeconds))).toEqual(keyframes);
    expect(ui.chips.at(-2)?.textContent).toBe("9.967");
    expect(Number(ui.chips.at(-2)?.dataset.timeSeconds)).toBe(299 / 30);
  } finally {
    vi.unstubAllGlobals();
  }
});

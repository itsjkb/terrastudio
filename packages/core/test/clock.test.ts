import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  angularDiff,
  createClock,
  normalizeBearing,
  TerraStudioError,
  validateScene,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const loadCyprusM1 = () =>
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "fixtures/cyprus-m1.scene.json"), "utf8"));

describe("@terrastudio/core ClockCore — Milestone 1 deterministic fixtures", () => {
  it("evaluates fixtures/cyprus-m1.scene.json at t=0, 2.5, 2.65, 299/30, and 10", () => {
    const res = validateScene(loadCyprusM1());
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const clock = createClock(res.resolved);
    expect(clock.durationSeconds).toBe(10);
    expect(clock.fps).toBe(30);
    expect(clock.frameCount).toBe(300);

    // t = 0: initial camera, highlight invisible
    const s0 = clock.seek(0);
    expect(s0.frameIndex).toBe(0);
    expect(s0.camera.center[0]).toBeCloseTo(33.0, 5);
    expect(s0.camera.center[1]).toBeCloseTo(34.8, 5);
    expect(s0.camera.zoom).toBeCloseTo(5.4, 6);
    expect(s0.regions[0].visible).toBe(false);
    expect(s0.regions[0].opacity).toBe(0);
    expect(s0.regions[0].dim.opacity).toBe(0);

    // t = 2.5: fit arrival, highlight ramp = (2.5 - 2.2) / 0.45 = 2/3
    const s25 = clock.seek(2.5);
    expect(s25.regions[0].visible).toBe(true);
    expect(s25.regions[0].opacity).toBeCloseTo(2 / 3, 10);
    expect(s25.regions[0].dim.opacity).toBeCloseTo(0.58 * (2 / 3), 10);
    expect(s25.regions[0].fill.opacity).toBeCloseTo(0.35 * (2 / 3), 10);
    expect(s25.regions[0].stroke.opacity).toBeCloseTo(2 / 3, 10);
    expect(s25.regions[0].stroke.width).toBe(2.5);

    // t = 2.65: full strength
    const s265 = clock.seek(2.65);
    expect(s265.regions[0].opacity).toBeCloseTo(1, 10);
    expect(s265.regions[0].dim.opacity).toBeCloseTo(0.58, 10);
    expect(s265.regions[0].fill.opacity).toBeCloseTo(0.35, 10);

    // t = 299/30 (last encoded frame): highlight holds at 1, camera close to end pose
    const sLast = clock.seek(299 / 30);
    expect(sLast.frameIndex).toBe(299);
    expect(sLast.regions[0].opacity).toBe(1);
    expect(sLast.camera.zoom).toBeCloseTo(6.2, 2);

    // t = 10 (end pose): closed window at durationSeconds holds fadeOut=0 highlight at 1
    const sEnd = clock.seek(10);
    expect(sEnd.frameIndex).toBe(300);
    expect(sEnd.camera.center[0]).toBeCloseTo(33.4, 5);
    expect(sEnd.camera.center[1]).toBeCloseTo(34.9, 5);
    expect(sEnd.camera.zoom).toBeCloseTo(6.2, 6);
    expect(sEnd.regions[0].visible).toBe(true);
    expect(sEnd.regions[0].opacity).toBe(1);
  });

  it("throws TIME_OUT_OF_RANGE outside [0, durationSeconds]", () => {
    const res = validateScene(loadCyprusM1());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const clock = createClock(res.resolved);

    for (const badT of [-0.001, 10.001, NaN, Infinity]) {
      expect(() => clock.seek(badT)).toThrowError(TerraStudioError);
      try {
        clock.seek(badT);
      } catch (e) {
        expect((e as TerraStudioError).code).toBe("TIME_OUT_OF_RANGE");
      }
    }
  });

  it("handles adjacent zero-fade windows [0,5] and [5,10] at t=5.0 without double-dim flash", () => {
    const raw = loadCyprusM1();
    raw.layers = [
      {
        type: "regionHighlight",
        id: "hl-a",
        regions: ["CY"],
        window: { start: 0, end: 5 },
        dim: { opacity: 0.55 },
        fadeIn: 0,
        fadeOut: 0,
      },
      {
        type: "regionHighlight",
        id: "hl-b",
        regions: ["FR"],
        window: { start: 5, end: 10 },
        dim: { opacity: 0.55 },
        fadeIn: 0,
        fadeOut: 0,
      },
    ];
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const clock = createClock(res.resolved);

    const s5 = clock.seek(5.0);
    expect(s5.regions[0].visible).toBe(false);
    expect(s5.regions[0].opacity).toBe(0);
    expect(s5.regions[1].visible).toBe(true);
    expect(s5.regions[1].opacity).toBe(1);
  });

  it("evaluates zero-width window [5,5] as silent no-op (opacity 0, no warning)", () => {
    const raw = loadCyprusM1();
    raw.layers = [
      {
        type: "regionHighlight",
        id: "hl-empty",
        regions: ["CY"],
        window: { start: 5, end: 5 },
        fadeIn: 0.4,
        fadeOut: 0.3,
      },
    ];
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.warnings).toEqual([]);
    const clock = createClock(res.resolved);
    expect(clock.seek(5.0).regions[0].opacity).toBe(0);
    expect(clock.seek(5.0).regions[0].visible).toBe(false);
  });

  it("normalizes static bearing 270 -> -90 and interpolates 170 -> -170 with linear (-175) and easeInOut (-171.25)", () => {
    expect(normalizeBearing(270)).toBe(-90);
    expect(normalizeBearing(-180)).toBe(180);
    expect(angularDiff(185, -175)).toBe(0);

    // Static bearing 270 (single keyframe holds through durationSeconds)
    const staticScene = loadCyprusM1();
    staticScene.camera.keyframes = [
      { t: 0, look: { center: [33.0, 34.8], zoom: 5.4, bearing: 270, pitch: 0 } },
    ];
    const rStatic = validateScene(staticScene);
    expect(rStatic.ok).toBe(true);
    if (rStatic.ok) {
      const c = createClock(rStatic.resolved);
      expect(c.seek(0).camera.bearing).toBe(-90);
      expect(c.seek(5).camera.bearing).toBe(-90);
      expect(c.seek(10).camera.bearing).toBe(-90);
    }

    // Cross-±180° linear easing at u = 0.75 -> -175
    const linScene = loadCyprusM1();
    linScene.camera.keyframes = [
      { t: 0, look: { center: [33.0, 34.8], zoom: 5.4, bearing: 170, pitch: 0 } },
      { t: 4, easing: "linear", look: { center: [33.0, 34.8], zoom: 5.4, bearing: -170, pitch: 0 } },
    ];
    const rLin = validateScene(linScene);
    expect(rLin.ok).toBe(true);
    if (rLin.ok) {
      const c = createClock(rLin.resolved);
      expect(c.seek(3.0).camera.bearing).toBeCloseTo(-175, 10);
      // Final-keyframe hold rule past t=4 through t=10
      expect(c.seek(8.0).camera.bearing).toBeCloseTo(-170, 10);
    }

    // Cross-±180° default easeInOut at u = 0.75 -> s = 0.9375 -> -171.25
    const easeScene = loadCyprusM1();
    easeScene.camera.keyframes = [
      { t: 0, look: { center: [33.0, 34.8], zoom: 5.4, bearing: 170, pitch: 0 } },
      { t: 4, look: { center: [33.0, 34.8], zoom: 5.4, bearing: -170, pitch: 0 } },
    ];
    const rEase = validateScene(easeScene);
    expect(rEase.ok).toBe(true);
    if (rEase.ok) {
      const c = createClock(rEase.resolved);
      expect(c.seek(3.0).camera.bearing).toBeCloseTo(-171.25, 10);
    }
  });

  it("scales overlapping fadeIn + fadeOut proportionally and multiplies #RRGGBBAA alpha once", () => {
    const raw = loadCyprusM1();
    raw.layers = [
      {
        type: "regionHighlight",
        id: "hl-alpha",
        regions: ["CY"],
        window: { start: 1.0, end: 1.5 }, // L = 0.5
        dim: { opacity: 0.5, color: "#050C1580" }, // AA = 128/255
        fill: { opacity: 0.4, color: "#297EC180" },
        stroke: { color: "#89D5FF80", width: 3 },
        fadeIn: 0.4, // 0.4 + 0.6 = 1.0 > 0.5 -> scaled to 0.2 and 0.3
        fadeOut: 0.6,
      },
    ];
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const clock = createClock(res.resolved);

    // Peak at t = 1.2 (inRamp = 0.2/0.2 = 1, outRamp = 0.3/0.3 = 1)
    const peak = clock.seek(1.2).regions[0];
    expect(peak.opacity).toBeCloseTo(1, 10);
    expect(peak.dim.color).toBe("#050C15");
    expect(peak.dim.opacity).toBeCloseTo(0.5 * (128 / 255), 10);
    expect(peak.fill.color).toBe("#297EC1");
    expect(peak.fill.opacity).toBeCloseTo(0.4 * (128 / 255), 10);
    expect(peak.stroke.color).toBe("#89D5FF");
    expect(peak.stroke.opacity).toBeCloseTo(128 / 255, 10);

    // Mid fadeIn at t = 1.1 -> ramp = 0.5
    const midIn = clock.seek(1.1).regions[0];
    expect(midIn.opacity).toBeCloseTo(0.5, 10);
    expect(midIn.fill.opacity).toBeCloseTo(0.4 * (128 / 255) * 0.5, 10);
  });

  it("omits dim mask when dim object is omitted in regionHighlight", () => {
    const raw = loadCyprusM1();
    delete raw.layers[0].dim;
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const clock = createClock(res.resolved);
    const s = clock.seek(3.0).regions[0];
    expect(s.dim.enabled).toBe(false);
    expect(s.dim.opacity).toBe(0);
    expect(s.fill.opacity).toBeCloseTo(0.35, 10);
  });
});

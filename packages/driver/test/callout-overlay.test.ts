import { describe, expect, it } from "vitest";
import { cardPlacement } from "../src/callout-overlay.js";

describe("callout card placement relative to the projected pin center", () => {
  it.each([
    ["above", 0, -30, -50, -100],
    ["below", 0, 30, -50, 0],
    ["left", -30, 0, -100, -50],
    ["right", 30, 0, 0, -50],
  ] as const)("centers the nearest edge 30 px %s for any card size", (side, x, y, tx, ty) => {
    expect(cardPlacement(side)).toEqual({
      left: `${x}px`, top: `${y}px`, transform: `translate(${tx}%, ${ty}%)`,
    });
  });
});

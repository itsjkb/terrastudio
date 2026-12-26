import { THEME_REGION_DEFAULTS, THEME_TRACE_DEFAULTS } from "@terrastudio/core";
import { describe, expect, it } from "vitest";
import { getTheme, type ThemeId } from "../src/themes/index.js";

// Column order follows the paint rows in editorial-visual-spec §1.
const palettes: Record<ThemeId, string[]> = {
  "editorial-light": [
    "#F5F1E7", "#CFE2E6", "#6A7C7D", "#394E55", "#F5F1E7", "#5C6E78",
    "#F4A13B", "#803512", "#580721", "#FFFDF7", "#192D35", "#42595F",
    "#BD431B", "#52686D", "#12232E", "#FFFDF7", "#273F47",
  ],
  "editorial-dark": [
    "#26394A", "#132432", "#8298A8", "#B1C4D1", "#132432", "#050C15",
    "#297EC1", "#89D5FF", "#FFE49C", "#102230", "#F7FAFD", "#BED1DF",
    "#FFCA63", "#97B8CD", "#02070C", "#102230", "#BED1DF",
  ],
  "caspian-night": [
    "#1B3033", "#07171F", "#839998", "#B7CCC5", "#07171F", "#02090F",
    "#AF4129", "#FF9860", "#FFF2BF", "#0D1F23", "#FFF1D9", "#D9C2A6",
    "#FF954D", "#D89F6E", "#02090F", "#0D1F23", "#D9C2A6",
  ],
};

function rgb(hex: string) {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
}

function luminance(color: number[]) {
  const [r, g, b] = color.map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(ink: string, background: number[]) {
  const a = luminance(rgb(ink));
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe.each(Object.keys(palettes) as ThemeId[])("%s", (id) => {
  const theme = getTheme(id);
  const { boundary, label, highlight, trace, callout, inset, attribution } = theme;

  it("matches all 17 palette entries, shared geometry and resolved clock defaults", () => {
    expect(theme.id).toBe(id);
    expect([
      theme.land, theme.water, boundary.color, label.color, label.halo.color, highlight.dim.color,
      highlight.fill.color, highlight.stroke.color, trace.color, callout.surface, callout.title,
      callout.subtitle, callout.pin, inset.frame, inset.shadow.color, attribution.surface, attribution.text,
    ]).toEqual(palettes[id]);
    expect(boundary).toMatchObject({ width: 1, opacity: 0.55 });
    expect(label).toMatchObject({
      fontStack: "Noto Sans Medium", weight: 500, size: 22, lineHeight: 28, halo: { width: 2, opacity: 0.85 },
    });
    expect(inset.shadow.opacity).toBe({ "editorial-light": 0.22, "editorial-dark": 0.38, "caspian-night": 0.44 }[id]);
    expect(highlight.fill.opacity).toBe(id === "caspian-night" ? 0.54 : 0.35);
    expect(THEME_REGION_DEFAULTS[id]).toEqual({
      dimColor: highlight.dim.color, dimOpacity: 0.55,
      fillColor: highlight.fill.color, fillOpacity: highlight.fill.opacity,
      strokeColor: highlight.stroke.color, strokeOpacity: 1, strokeWidth: 2.5,
    });
    expect(trace).toEqual(THEME_TRACE_DEFAULTS[id]);
    expect(trace).toMatchObject({ width: 3.5, opacity: 1 });
  });

  it("meets text contrast on the card and line contrast on composited land", () => {
    const card = rgb(callout.surface);
    expect(contrast(callout.title, card)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(callout.subtitle, card)).toBeGreaterThanOrEqual(4.5);
    const fill = rgb(highlight.fill.color);
    const paintedLand = rgb(theme.land).map((value, i) =>
      Math.round(value + (fill[i] - value) * highlight.fill.opacity),
    );
    expect(contrast(trace.color, paintedLand)).toBeGreaterThanOrEqual(3);
  });
});

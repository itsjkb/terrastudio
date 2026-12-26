import { getTheme, type ThemeId } from "./themes/index.js";

export const ATTRIBUTION_TEXT = "© OpenStreetMap";
export const ATTRIBUTION_WIDTH = 232;
export const ATTRIBUTION_HEIGHT = 44;
export const ATTRIBUTION_RADIUS = 6;

export interface AttributionRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface AttributionDiagnostic {
  text: string;
  rect: AttributionRect;
}

/**
 * Fixed bottom-right outer corner anchors per docs/editorial-visual-spec.md §3:
 * - 9:16 (1080 x 1920): bottom-right (1000, 1640) -> [768, 1000) x [1596, 1640)
 * - 16:9 (1920 x 1080): bottom-right (1776, 936)  -> [1544, 1776) x [892, 936)
 */
export function attributionBadgeRect(preset: "9:16" | "16:9"): AttributionRect {
  const right = preset === "9:16" ? 1000 : 1776;
  const bottom = preset === "9:16" ? 1640 : 936;
  const left = right - ATTRIBUTION_WIDTH;
  const top = bottom - ATTRIBUTION_HEIGHT;
  return {
    left,
    top,
    right,
    bottom,
    width: ATTRIBUTION_WIDTH,
    height: ATTRIBUTION_HEIGHT,
  };
}

/**
 * Render TerraStudio's deterministic © OpenStreetMap attribution plate above every layer
 * (undimmed, full opacity 1) when an OSM/PMTiles basemap is active. Removes it otherwise.
 */
export function renderAttributionBadge(
  root: HTMLElement,
  options: {
    required: boolean;
    preset: "9:16" | "16:9";
    themeId: ThemeId;
  },
): AttributionDiagnostic | null {
  root.querySelector(":scope > [data-terrastudio-attribution]")?.remove();
  if (!options.required) return null;

  const { attribution } = getTheme(options.themeId);
  const rect = attributionBadgeRect(options.preset);
  const doc = root.ownerDocument;
  const plate = doc.createElement("div");
  plate.dataset.terrastudioAttribution = "";
  plate.style.cssText = [
    "position:absolute",
    `left:${rect.left}px`,
    `top:${rect.top}px`,
    `width:${rect.width}px`,
    `height:${rect.height}px`,
    "box-sizing:border-box",
    `border-radius:${ATTRIBUTION_RADIUS}px`,
    `background:${attribution.surface}`,
    `color:${attribution.text}`,
    'font:600 20px/28px "Noto Sans"',
    "letter-spacing:0",
    "font-synthesis:none",
    "display:flex",
    "align-items:center",
    "justify-content:center",
    "white-space:nowrap",
    "opacity:1",
    "z-index:1000",
    "pointer-events:none",
  ].join("; ");
  plate.textContent = ATTRIBUTION_TEXT;
  root.append(plate);

  return {
    text: ATTRIBUTION_TEXT,
    rect,
  };
}

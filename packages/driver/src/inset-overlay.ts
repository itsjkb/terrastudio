import type { InsetState } from "@terrastudio/core";
import { getTheme, type ThemeId } from "./themes/index.js";

export const INSET_CORNER_RADIUS = 12;
export const INSET_FRAME_WIDTH = 2;
export const INSET_SHADOW_OFFSET_X = 0;
export const INSET_SHADOW_OFFSET_Y = 6;
export const INSET_SHADOW_BLUR = 16;

export interface InsetElements {
  wrapper: HTMLDivElement;
  mapContainer: HTMLDivElement;
  frameOverlay: HTMLDivElement;
}

export interface InsetDiagnostic {
  id: string;
  opacity: number;
  pixelRect: {
    left: number;
    right: number;
    top: number;
    bottom: number;
    widthPx: number;
    heightPx: number;
  };
  appliedCamera: {
    center: [number, number];
    zoom: number;
    bearing: number;
    pitch: number;
  };
  settleMs: number;
}

function hexToRgba(hex: string, alpha: number): string {
  const rgb = Number.parseInt(hex.slice(1, 7), 16);
  const r = (rgb >> 16) & 255;
  const g = (rgb >> 8) & 255;
  const b = rgb & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Create the 3-element inset chrome DOM per docs/editorial-visual-spec.md §2:
 * 1. Outer wrapper: integer [L, R) x [T, B), group opacity, drop shadow (0, 6) blur 16, relative z-index.
 * 2. Clipped map container: full widthPx x heightPx (chrome consumes zero viewport pixels), 12 px radius.
 * 3. Inside frame overlay: 2 px inside border in theme.inset.frame above the map canvas.
 */
export function createInsetElements(
  root: HTMLElement,
  inset: Pick<InsetState, "id" | "pixelRect" | "opacity">,
  themeId: ThemeId,
  zIndex: number,
): InsetElements {
  const theme = getTheme(themeId);
  const shadowColor = hexToRgba(theme.inset.shadow.color, theme.inset.shadow.opacity);
  const doc = root.ownerDocument;
  const { left, top, widthPx, heightPx } = inset.pixelRect;

  const wrapper = doc.createElement("div");
  wrapper.dataset.terrastudioInset = inset.id;
  wrapper.style.cssText = [
    "position:absolute",
    `left:${left}px`,
    `top:${top}px`,
    `width:${widthPx}px`,
    `height:${heightPx}px`,
    `border-radius:${INSET_CORNER_RADIUS}px`,
    `box-shadow:${INSET_SHADOW_OFFSET_X}px ${INSET_SHADOW_OFFSET_Y}px ${INSET_SHADOW_BLUR}px 0px ${shadowColor}`,
    `opacity:${inset.opacity}`,
    `z-index:${zIndex}`,
    "pointer-events:none",
  ].join("; ");

  const mapContainer = doc.createElement("div");
  mapContainer.dataset.insetMap = inset.id;
  mapContainer.style.cssText = [
    "position:absolute",
    "inset:0",
    `width:${widthPx}px`,
    `height:${heightPx}px`,
    `border-radius:${INSET_CORNER_RADIUS}px`,
    "overflow:hidden",
  ].join("; ");

  const frameOverlay = doc.createElement("div");
  frameOverlay.dataset.insetFrame = inset.id;
  frameOverlay.style.cssText = [
    "position:absolute",
    "inset:0",
    "box-sizing:border-box",
    `border:${INSET_FRAME_WIDTH}px solid ${theme.inset.frame}`,
    `border-radius:${INSET_CORNER_RADIUS}px`,
    "z-index:2",
    "pointer-events:none",
  ].join("; ");

  wrapper.append(mapContainer, frameOverlay);
  root.append(wrapper);

  return { wrapper, mapContainer, frameOverlay };
}

export function updateInsetGroupStyle(
  wrapper: HTMLDivElement,
  opacity: number,
  zIndex: number,
  visible: boolean,
): void {
  wrapper.style.display = visible && opacity > 0 ? "block" : "none";
  wrapper.style.opacity = String(visible ? opacity : 0);
  wrapper.style.zIndex = String(zIndex);
}

import type { CalloutState } from "@terrastudio/core";
import type { Map as MapLibreMap } from "maplibre-gl";
import { getTheme, type ThemeId, type ThemeTokens } from "./themes/index.js";

type Point = { x: number; y: number };
type CalloutColors = ThemeTokens["callout"];

const TITLE_LINE_HEIGHT = 42;
const CARD_PADDING_Y = 16;
export const MIN_CARD_HEIGHT = TITLE_LINE_HEIGHT + 2 * CARD_PADDING_Y;

export interface CalloutDiagnostic {
  id: string;
  /** Projected anchor and measured SVG center, both in map-local CSS pixels. */
  projected: Point;
  center: Point;
}

/** The group origin is the projected anchor. Percentages refer to the card's own border box. */
export function cardPlacement(side: CalloutState["placement"]) {
  switch (side) {
    case "above": return { left: "0px", top: "-30px", transform: "translate(-50%, -100%)" };
    case "below": return { left: "0px", top: "30px", transform: "translate(-50%, 0%)" };
    case "left": return { left: "-30px", top: "0px", transform: "translate(-100%, -50%)" };
    case "right": return { left: "30px", top: "0px", transform: "translate(0%, -50%)" };
  }
}

function createPin(doc: Document, colors: CalloutColors): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(ns, "svg");
  svg.dataset.calloutPin = "";
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.style.cssText = "position:absolute; left:-10px; top:-10px; width:20px; height:20px";
  // A 14 px disc on a 20 px backing leaves a 3 px ring entirely outside the disc.
  for (const [radius, fill] of [["10", colors.surface], ["7", colors.pin]]) {
    const circle = doc.createElementNS(ns, "circle");
    circle.setAttribute("cx", "10");
    circle.setAttribute("cy", "10");
    circle.setAttribute("r", radius);
    circle.setAttribute("fill", fill);
    svg.append(circle);
  }
  return svg;
}

function createCard(doc: Document, callout: CalloutState, colors: CalloutColors): HTMLDivElement {
  const card = doc.createElement("div");
  card.dataset.calloutCard = "";
  card.style.cssText = `
    position:absolute; box-sizing:border-box; width:max-content; max-width:420px;
    padding:${CARD_PADDING_Y}px 20px; border-radius:10px; background:${colors.surface};
    text-align:left; letter-spacing:0; font-synthesis:none;
  `;
  Object.assign(card.style, cardPlacement(callout.placement));

  const lineStyle = "white-space:nowrap; overflow:hidden; text-overflow:ellipsis;";
  const title = doc.createElement("div");
  title.dataset.calloutTitle = "";
  title.style.cssText = `${lineStyle} font:700 34px/${TITLE_LINE_HEIGHT}px "Noto Sans"; color:${colors.title}`;
  title.textContent = callout.title;
  card.append(title);
  if (callout.subtitle) {
    const subtitle = doc.createElement("div");
    subtitle.dataset.calloutSubtitle = "";
    subtitle.style.cssText = `${lineStyle} margin-top:4px; font:500 24px/32px "Noto Sans"; color:${colors.subtitle}`;
    subtitle.textContent = callout.subtitle;
    card.append(subtitle);
  }
  return card;
}

/**
 * Render synchronously after jumpTo. No marker animation, prior-frame offsets or automatic re-placement.
 * When `zIndexById` is provided, each callout group gets its authored relative z-index (without creating
 * an isolated stacking context on the wrapper) so callouts and insets interleave in exact scene order.
 */
export function renderCallouts(
  container: HTMLElement,
  map: Pick<MapLibreMap, "project">,
  callouts: readonly CalloutState[],
  themeId: ThemeId,
  zIndexById?: Readonly<Record<string, number>>,
): CalloutDiagnostic[] {
  container.querySelector(":scope > [data-terrastudio-callouts]")?.remove();
  const visible = callouts.filter(({ visible, opacity }) => visible && opacity > 0);
  if (!visible.length) return [];

  const colors = getTheme(themeId).callout;
  const doc = container.ownerDocument;
  const overlay = doc.createElement("div");
  overlay.dataset.terrastudioCallouts = "";
  overlay.style.cssText = zIndexById
    ? "position:absolute; inset:0; overflow:hidden; pointer-events:none"
    : "position:absolute; inset:0; z-index:1; overflow:hidden; pointer-events:none";
  const pins = visible.map((callout) => {
    const { x, y } = map.project(callout.anchor);
    const group = doc.createElement("div");
    group.dataset.calloutId = callout.id;
    const zCss = zIndexById ? ` z-index:${zIndexById[callout.id] ?? 10};` : "";
    group.style.cssText = `
      position:absolute; left:${x}px; top:${y}px; width:0; height:0;
      opacity:${callout.opacity};${zCss}
    `;
    const pin = createPin(doc, colors);
    group.append(pin, createCard(doc, callout, colors));
    overlay.append(group);
    return { id: callout.id, projected: { x, y }, pin };
  });
  container.append(overlay);

  // Flush layout once, after all writes. Report the actual disc bounds to
  // capture diagnostics so centering errors cannot be hidden by rounding.
  const origin = overlay.getBoundingClientRect();
  return pins.map(({ id, projected, pin }) => {
    const box = pin.getBoundingClientRect();
    return {
      id,
      projected,
      center: {
        x: box.left + box.width / 2 - origin.left,
        y: box.top + box.height / 2 - origin.top,
      },
    };
  });
}

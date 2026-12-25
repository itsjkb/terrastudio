import type { ThemeTokens } from "./types.js";

export const EDITORIAL_DARK_THEME = {
  id: "editorial-dark",
  water: "#132432",
  land: "#26394A",
  boundary: { color: "#8298A8", opacity: 0.55, width: 1 },
  label: {
    color: "#B1C4D1",
    fontStack: "Noto Sans Medium",
    weight: 500,
    size: 22,
    lineHeight: 28,
    halo: { color: "#132432", opacity: 0.85, width: 2 },
  },
  highlight: {
    dim: { color: "#050C15", opacity: 0.55 },
    fill: { color: "#297EC1", opacity: 0.35 },
    stroke: { color: "#89D5FF", opacity: 1, width: 2.5 },
  },
  trace: { color: "#FFE49C", opacity: 1, width: 3.5 },
  callout: {
    surface: "#102230",
    title: "#F7FAFD",
    subtitle: "#BED1DF",
    pin: "#FFCA63",
  },
  inset: {
    frame: "#97B8CD",
    shadow: { color: "#02070C", opacity: 0.38 },
  },
  attribution: { surface: "#102230", text: "#BED1DF" },
} as const satisfies ThemeTokens;

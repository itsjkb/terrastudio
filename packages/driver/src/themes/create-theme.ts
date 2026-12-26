import type { ThemeTokens } from "./types.js";

export const LABEL_METRICS = { size: 22, lineHeight: 28, haloWidth: 2, maxWidthEm: 10 } as const;

/** Palette varies by theme. Screen-space sizes and shared opacities do not. */
type Palette = Pick<ThemeTokens, "id" | "land" | "water" | "callout" | "inset" | "attribution"> & {
  boundary: string;
  label: string;
  halo: string;
  dim: string;
  fill: ThemeTokens["highlight"]["fill"];
  outline: string;
  trace: string;
};

export function createTheme(palette: Palette): ThemeTokens {
  return {
    id: palette.id,
    land: palette.land,
    water: palette.water,
    boundary: { color: palette.boundary, opacity: 0.55, width: 1 },
    label: {
      color: palette.label,
      fontStack: "Noto Sans Medium",
      weight: 500,
      size: LABEL_METRICS.size,
      lineHeight: LABEL_METRICS.lineHeight,
      halo: { color: palette.halo, opacity: 0.85, width: LABEL_METRICS.haloWidth },
    },
    highlight: {
      dim: { color: palette.dim, opacity: 0.55 },
      fill: palette.fill,
      stroke: { color: palette.outline, opacity: 1, width: 2.5 },
    },
    trace: { color: palette.trace, opacity: 1, width: 3.5 },
    callout: palette.callout,
    inset: palette.inset,
    attribution: palette.attribution,
  };
}

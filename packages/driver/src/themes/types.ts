import type { SceneV0Type } from "@terrastudio/core";

export type ThemeId = SceneV0Type["theme"];

interface Paint {
  color: string;
  opacity: number;
}

interface Stroke extends Paint {
  width: number;
}

/** Screen-space tokens from docs/editorial-visual-spec.md, in output pixels. */
export interface ThemeTokens {
  id: ThemeId;
  water: string;
  land: string;
  boundary: Stroke;
  label: {
    color: string;
    fontStack: string;
    weight: number;
    size: number;
    lineHeight: number;
    halo: Stroke;
  };
  highlight: {
    dim: Paint;
    fill: Paint;
    stroke: Stroke;
  };
  trace: Stroke;
  callout: {
    surface: string;
    title: string;
    subtitle: string;
    pin: string;
  };
  inset: {
    frame: string;
    shadow: Paint;
  };
  attribution: {
    surface: string;
    text: string;
  };
}

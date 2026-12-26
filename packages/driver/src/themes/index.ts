import { CASPIAN_NIGHT_THEME } from "./caspian-night.js";
import { EDITORIAL_DARK_THEME } from "./editorial-dark.js";
import { EDITORIAL_LIGHT_THEME } from "./editorial-light.js";
import type { ThemeId, ThemeTokens } from "./types.js";

export { CASPIAN_NIGHT_THEME, EDITORIAL_DARK_THEME, EDITORIAL_LIGHT_THEME };
export type { ThemeId, ThemeTokens };

const themes: Record<ThemeId, ThemeTokens> = {
  "editorial-light": EDITORIAL_LIGHT_THEME,
  "editorial-dark": EDITORIAL_DARK_THEME,
  "caspian-night": CASPIAN_NIGHT_THEME,
};

export function getTheme(id: ThemeId): ThemeTokens {
  return themes[id];
}

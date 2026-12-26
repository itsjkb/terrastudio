import { createTheme } from "./create-theme.js";

export const CASPIAN_NIGHT_THEME = createTheme({
  id: "caspian-night",
  water: "#07171F",
  land: "#1B3033",
  boundary: "#839998",
  label: "#B7CCC5",
  halo: "#07171F",
  dim: "#02090F",
  fill: { color: "#AF4129", opacity: 0.54 },
  outline: "#FF9860",
  trace: "#FFF2BF",
  callout: { surface: "#0D1F23", title: "#FFF1D9", subtitle: "#D9C2A6", pin: "#FF954D" },
  inset: { frame: "#D89F6E", shadow: { color: "#02090F", opacity: 0.44 } },
  attribution: { surface: "#0D1F23", text: "#D9C2A6" },
});

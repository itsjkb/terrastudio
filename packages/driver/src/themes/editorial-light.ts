import { createTheme } from "./create-theme.js";

export const EDITORIAL_LIGHT_THEME = createTheme({
  id: "editorial-light",
  water: "#CFE2E6",
  land: "#F5F1E7",
  boundary: "#6A7C7D",
  label: "#394E55",
  halo: "#F5F1E7",
  dim: "#5C6E78",
  fill: { color: "#F4A13B", opacity: 0.35 },
  outline: "#803512",
  trace: "#580721",
  callout: { surface: "#FFFDF7", title: "#192D35", subtitle: "#42595F", pin: "#BD431B" },
  inset: { frame: "#52686D", shadow: { color: "#12232E", opacity: 0.22 } },
  attribution: { surface: "#FFFDF7", text: "#273F47" },
});

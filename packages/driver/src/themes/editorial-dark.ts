import { createTheme } from "./create-theme.js";

export const EDITORIAL_DARK_THEME = createTheme({
  id: "editorial-dark",
  water: "#132432",
  land: "#26394A",
  boundary: "#8298A8",
  label: "#B1C4D1",
  halo: "#132432",
  dim: "#050C15",
  fill: { color: "#297EC1", opacity: 0.35 },
  outline: "#89D5FF",
  trace: "#FFE49C",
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
});

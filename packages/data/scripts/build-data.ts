import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decode as decodeGlyphPbf, encode as encodeGlyphPbf, fontToGlyphs, readFont } from "@mapka/font-sdf";
import type { Feature, FeatureCollection, MultiPolygon, Point, Polygon, Position } from "geojson";
import polylabel from "polylabel";
import { feature as topoFeature, mesh as topoMesh } from "topojson-client";
import { topology } from "topojson-server";
import type { GeometryCollection, Topology } from "topojson-specification";
import {
  largestPolygon,
  pointInGeometry,
  pointInPolygonRings,
  ringCentroid,
} from "../src/geometry.js";
import { DATASET_VERSION, type RegionIndexFile, type RegionMetadata } from "../src/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_DIR = path.resolve(__dirname, "..");
const RAW_DIR = path.join(PKG_DIR, ".raw");
const ASSETS_DIR = path.join(PKG_DIR, "assets");
const BASEMAP_DIR = path.join(ASSETS_DIR, "basemap");
const FONTS_DIR = path.join(ASSETS_DIR, "fonts");
const GLYPHS_DIR = path.join(ASSETS_DIR, "glyphs");

const NE_SOURCE_URL =
  "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.1/geojson/ne_10m_admin_0_countries.geojson";

const PROTOMAPS_FONTS_BASE =
  "https://raw.githubusercontent.com/protomaps/basemaps-assets/main/fonts";
const VERSATILES_NOTO_URL =
  "https://github.com/versatiles-org/versatiles-fonts/releases/download/v3.2.0/noto_sans.tar.gz";
const NOTO_SEMIBOLD_TTF_URL =
  "https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/NotoSans/hinted/ttf/NotoSans-SemiBold.ttf";

const NOTO_UNICODE_RANGES: Record<"latin" | "latin-ext", string> = {
  latin:
    "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
  "latin-ext":
    "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
};

/**
 * Curated exact English aliases keyed by Natural Earth ADM0_A3.
 * Shared aliases (e.g. "Congo" on COD & COG, "Korea" on KOR & PRK, "Virgin Islands" on VGB & VIR)
 * intentionally produce deterministic REGION_AMBIGUOUS errors with candidate codes.
 */
const MAINTAINED_ALIASES: Record<string, readonly string[]> = {
  ARE: ["UAE", "U.A.E.", "United Arab Emirates"],
  CHN: ["China", "PRC", "People's Republic of China"],
  CIV: ["Ivory Coast", "Côte d'Ivoire", "Cote d'Ivoire"],
  COD: ["DRC", "DR Congo", "Democratic Republic of the Congo", "Congo-Kinshasa", "Congo"],
  COG: ["Republic of the Congo", "Congo-Brazzaville", "Congo"],
  CPV: ["Cape Verde", "Cabo Verde"],
  CYN: ["Northern Cyprus", "N. Cyprus", "Turkish Republic of Northern Cyprus", "TRNC"],
  CYP: ["Cyprus", "Republic of Cyprus"],
  CZE: ["Czech Republic", "Czechia"],
  DEU: ["Germany", "Federal Republic of Germany"],
  EGY: ["Egypt", "Arab Republic of Egypt"],
  FRA: ["France", "French Republic"],
  GBR: ["UK", "U.K.", "United Kingdom", "Great Britain", "Britain"],
  IRN: ["Iran", "Islamic Republic of Iran"],
  KOR: ["South Korea", "Republic of Korea", "Korea"],
  KOS: ["Kosovo", "Republic of Kosovo"],
  LAO: ["Laos", "Lao PDR"],
  MKD: ["North Macedonia", "Macedonia"],
  MMR: ["Myanmar", "Burma"],
  NLD: ["Netherlands", "Holland", "The Netherlands"],
  NOR: ["Norway", "Kingdom of Norway"],
  PRK: ["North Korea", "Democratic People's Republic of Korea", "Korea"],
  PSE: ["Palestine", "State of Palestine"],
  RUS: ["Russia", "Russian Federation"],
  SAU: ["Saudi Arabia", "KSA"],
  SOL: ["Somaliland", "Republic of Somaliland"],
  SWZ: ["Eswatini", "Swaziland"],
  SYR: ["Syria", "Syrian Arab Republic"],
  TLS: ["East Timor", "Timor-Leste"],
  TUR: ["Turkey", "Türkiye", "Turkiye", "Republic of Türkiye", "Republic of Turkey"],
  TWN: ["Taiwan", "Republic of China"],
  USA: ["United States", "United States of America", "U.S.", "U.S.A."],
  VAT: ["Vatican", "Vatican City", "Holy See"],
  VGB: ["British Virgin Islands", "Virgin Islands"],
  VIR: ["US Virgin Islands", "U.S. Virgin Islands", "Virgin Islands"],
  VNM: ["Vietnam", "Viet Nam"],
  ZAF: ["South Africa", "Republic of South Africa"],
};

function isValidIso(val: unknown, len: 2 | 3): val is string {
  if (typeof val !== "string") return false;
  const trimmed = val.trim().toUpperCase();
  if (trimmed === "-99" || trimmed.length !== len) return false;
  return /^[A-Z]+$/.test(trimmed);
}

function computeBboxAndAntimeridian(geometry: Polygon | MultiPolygon): {
  bbox: [number, number, number, number];
  crossesAntimeridian: boolean;
} {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  let crossesAntimeridian = false;

  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  for (const poly of polygons) {
    for (const ring of poly) {
      for (let i = 0; i < ring.length; i++) {
        const [lng, lat] = ring[i];
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (i > 0 && Math.abs(lng - ring[i - 1][0]) > 180) {
          crossesAntimeridian = true;
        }
      }
    }
  }

  // Split MultiPolygons straddling ±180° (e.g. US Aleutians, RU Chukotka, FJ, NZ, KI, AQ)
  if (minLng < -170 && maxLng > 170) {
    crossesAntimeridian = true;
  }

  return {
    bbox: [
      Number(minLng.toFixed(6)),
      Number(minLat.toFixed(6)),
      Number(maxLng.toFixed(6)),
      Number(maxLat.toFixed(6)),
    ],
    crossesAntimeridian,
  };
}

function computeInteriorPolylabel(rings: Position[][]): [number, number] {
  const pt = polylabel(rings as number[][][], 1e-4);
  const candidate: [number, number] = [Number(pt[0].toFixed(6)), Number(pt[1].toFixed(6))];
  if (pointInPolygonRings(candidate, rings)) return candidate;
  // Retry with tighter precision if rounding touched an edge on a tiny sliver
  const ptFine = polylabel(rings as number[][][], 1e-6);
  return [ptFine[0], ptFine[1]];
}

function verifyAndFixInteriorPoints(
  geometry: Polygon | MultiPolygon,
  rawLabelX: unknown,
  rawLabelY: unknown,
  adm0A3: string,
): { labelPoint: [number, number]; centroid: [number, number] } {
  const mainPoly = largestPolygon(geometry);

  // 1. labelPoint: NE LABEL_X / LABEL_Y verified PIP, fallback to largest polygon polylabel
  let labelPoint: [number, number];
  const lx = typeof rawLabelX === "number" ? rawLabelX : Number(rawLabelX);
  const ly = typeof rawLabelY === "number" ? rawLabelY : Number(rawLabelY);
  if (Number.isFinite(lx) && Number.isFinite(ly) && pointInGeometry([lx, ly], geometry)) {
    labelPoint = [Number(lx.toFixed(6)), Number(ly.toFixed(6))];
    if (!pointInGeometry(labelPoint, geometry)) {
      labelPoint = [lx, ly];
    }
  } else {
    labelPoint = computeInteriorPolylabel(mainPoly);
  }
  if (!pointInGeometry(labelPoint, geometry)) {
    throw new Error(`Build assertion failed: labelPoint for ${adm0A3} is outside polygon`);
  }

  // 2. centroid: planar area centroid of largest polygon verified PIP, fallback to polylabel
  let centroid = ringCentroid(mainPoly[0]);
  const roundedCentroid: [number, number] = [
    Number(centroid[0].toFixed(6)),
    Number(centroid[1].toFixed(6)),
  ];
  if (pointInPolygonRings(roundedCentroid, mainPoly)) {
    centroid = roundedCentroid;
  } else if (!pointInPolygonRings(centroid, mainPoly)) {
    centroid = computeInteriorPolylabel(mainPoly);
  }
  if (!pointInGeometry(centroid, geometry)) {
    throw new Error(`Build assertion failed: centroid for ${adm0A3} is outside polygon`);
  }

  return { labelPoint, centroid };
}

async function fetchToFile(url: string, dest: string): Promise<void> {
  if (fs.existsSync(dest)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
}

async function copyNotoSansFonts(): Promise<void> {
  fs.mkdirSync(FONTS_DIR, { recursive: true });
  // Locate @fontsource/noto-sans files directory
  const candidates = [
    path.resolve(PKG_DIR, "node_modules/@fontsource/noto-sans/files"),
    path.resolve(PKG_DIR, "../../node_modules/@fontsource/noto-sans/files"),
  ];
  const filesDir = candidates.find((p) => fs.existsSync(p));
  if (!filesDir) {
    throw new Error("Could not locate @fontsource/noto-sans/files directory");
  }

  const weights = [500, 600, 700] as const;
  const subsets = ["latin-ext", "latin"] as const;
  const cssBlocks: string[] = [];

  for (const weight of weights) {
    for (const subset of subsets) {
      const srcName = `noto-sans-${subset}-${weight}-normal.woff2`;
      const srcPath = path.join(filesDir, srcName);
      if (!fs.existsSync(srcPath)) {
        throw new Error(`Missing expected Noto Sans font file: ${srcPath}`);
      }
      const destPath = path.join(FONTS_DIR, srcName);
      fs.copyFileSync(srcPath, destPath);
      cssBlocks.push(
        `/* noto-sans-${subset}-${weight}-normal */\n@font-face {\n  font-family: "Noto Sans";\n  font-style: normal;\n  font-weight: ${weight};\n  font-display: block;\n  src: url("./${srcName}") format("woff2");\n  unicode-range: ${NOTO_UNICODE_RANGES[subset]};\n}`,
      );
    }
  }

  fs.writeFileSync(path.join(FONTS_DIR, "fonts.css"), cssBlocks.join("\n\n") + "\n");
  console.log(`Packaged Noto Sans WOFF2 fonts (500/600/700, latin + latin-ext) in ${FONTS_DIR}`);
}

async function downloadGlyphs(neededRanges: Set<string>): Promise<void> {
  const stacks = ["Noto Sans Medium", "Noto Sans Regular"] as const;
  // Always include core Latin + punctuation ranges plus every range referenced by NE names
  const coreRanges = ["0-255", "256-511", "512-767", "768-1023", "7680-7935", "8192-8447"];
  for (const r of coreRanges) neededRanges.add(r);

  const sortedRanges = [...neededRanges].sort(
    (a, b) => Number(a.split("-")[0]) - Number(b.split("-")[0]),
  );

  for (const stack of stacks) {
    const stackDir = path.join(GLYPHS_DIR, stack);
    fs.mkdirSync(stackDir, { recursive: true });
    for (const range of sortedRanges) {
      const url = `${PROTOMAPS_FONTS_BASE}/${encodeURIComponent(stack)}/${range}.pbf`;
      const dest = path.join(stackDir, `${range}.pbf`);
      await fetchToFile(url, dest);
    }
  }
  await fetchToFile(`${PROTOMAPS_FONTS_BASE}/OFL.txt`, path.join(GLYPHS_DIR, "OFL.txt"));

  // Also package Noto Sans Bold PBF glyphs from versatiles-fonts v3.2.0
  const versatilesArchive = path.join(RAW_DIR, "noto_sans.tar.gz");
  await fetchToFile(VERSATILES_NOTO_URL, versatilesArchive);
  const boldDir = path.join(GLYPHS_DIR, "Noto Sans Bold");
  fs.mkdirSync(boldDir, { recursive: true });
  const extractArgs = [
    "-xzf",
    versatilesArchive,
    "-C",
    boldDir,
    "--strip-components=1",
    ...sortedRanges.map((r) => `noto_sans_bold/${r}.pbf`),
  ];
  execFileSync("tar", extractArgs);

  // Generate authentic Noto Sans SemiBold (600) MapLibre SDF PBF glyphs from official NotoSans-SemiBold.ttf
  const semiBoldTtf = path.join(RAW_DIR, "NotoSans-SemiBold.ttf");
  await fetchToFile(NOTO_SEMIBOLD_TTF_URL, semiBoldTtf);
  const semiBoldFont = await readFont(semiBoldTtf);
  const semiBoldDir = path.join(GLYPHS_DIR, "Noto Sans SemiBold");
  fs.mkdirSync(semiBoldDir, { recursive: true });
  for (const range of sortedRanges) {
    const [startStr, endStr] = range.split("-");
    const start = Number(startStr);
    const end = Number(endStr);
    const rawPbf = fontToGlyphs(semiBoldFont, start, end);
    const decoded = decodeGlyphPbf(rawPbf);
    if (decoded.stacks.length > 0) {
      decoded.stacks[0].name = "Noto Sans SemiBold";
      decoded.stacks[0].range = range;
    }
    fs.writeFileSync(path.join(semiBoldDir, `${range}.pbf`), encodeGlyphPbf(decoded));
  }

  console.log(
    `Packaged MapLibre PBF glyphs for ${[...stacks, "Noto Sans SemiBold", "Noto Sans Bold"].join(", ")} (${sortedRanges.length} ranges: ${sortedRanges.join(", ")})`,
  );
}

async function main(): Promise<void> {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  fs.mkdirSync(BASEMAP_DIR, { recursive: true });

  const rawNePath = path.join(RAW_DIR, "ne_10m_admin_0_countries.geojson");
  console.log(`Fetching Natural Earth 1:10m Admin-0 v5.1.1 -> ${rawNePath}`);
  await fetchToFile(NE_SOURCE_URL, rawNePath);

  const rawFc = JSON.parse(fs.readFileSync(rawNePath, "utf8")) as FeatureCollection<
    Polygon | MultiPolygon,
    Record<string, unknown>
  >;
  console.log(`Loaded ${rawFc.features.length} raw Natural Earth features`);

  // First pass: inspect ISO_A2 / ISO_A3 uniqueness when using _eh fallbacks
  const isoA2Counts = new Map<string, string[]>();
  const isoA3Counts = new Map<string, string[]>();
  const prelim = rawFc.features.map((feat, idx) => {
    const p = feat.properties ?? {};
    const adm0A3 = String(p.ADM0_A3 ?? "").trim().toUpperCase();
    if (!adm0A3) throw new Error(`Feature #${idx} missing ADM0_A3`);
    const isoA2 = isValidIso(p.ISO_A2, 2)
      ? p.ISO_A2.trim().toUpperCase()
      : isValidIso(p.ISO_A2_EH, 2)
        ? p.ISO_A2_EH.trim().toUpperCase()
        : null;
    const isoA3 = isValidIso(p.ISO_A3, 3)
      ? p.ISO_A3.trim().toUpperCase()
      : isValidIso(p.ISO_A3_EH, 3)
        ? p.ISO_A3_EH.trim().toUpperCase()
        : null;
    if (isoA2) {
      const list = isoA2Counts.get(isoA2) ?? [];
      list.push(adm0A3);
      isoA2Counts.set(isoA2, list);
    }
    if (isoA3) {
      const list = isoA3Counts.get(isoA3) ?? [];
      list.push(adm0A3);
      isoA3Counts.set(isoA3, list);
    }
    return { feat, p, adm0A3, isoA2, isoA3 };
  });

  // Resolve any duplicate ISO codes caused by non-sovereign territories sharing ISO_A2_EH/ISO_A3_EH
  // Only the feature whose ADM0_A3 matches ISO_A3_EH (or has valid stock ISO_A2/ISO_A3) keeps the ISO code.
  for (const [code, list] of isoA2Counts.entries()) {
    if (list.length > 1) {
      console.log(`Resolving duplicate isoA2 ${code} across: ${list.join(", ")}`);
      for (const item of prelim) {
        if (item.isoA2 !== code) continue;
        const hasStock = isValidIso(item.p.ISO_A2, 2);
        const matchesEh =
          isValidIso(item.p.ISO_A3_EH, 3) && item.adm0A3 === item.p.ISO_A3_EH.trim().toUpperCase();
        if (!hasStock && !matchesEh) {
          item.isoA2 = null;
        }
      }
    }
  }
  for (const [code, list] of isoA3Counts.entries()) {
    if (list.length > 1) {
      console.log(`Resolving duplicate isoA3 ${code} across: ${list.join(", ")}`);
      for (const item of prelim) {
        if (item.isoA3 !== code) continue;
        const hasStock = isValidIso(item.p.ISO_A3, 3);
        const matchesEh =
          isValidIso(item.p.ISO_A3_EH, 3) && item.adm0A3 === item.p.ISO_A3_EH.trim().toUpperCase();
        if (!hasStock && !matchesEh) {
          item.isoA3 = null;
        }
      }
    }
  }

  // Build clean FeatureCollection for TopoJSON quantization
  const cleanFeatures: Feature<
    Polygon | MultiPolygon,
    { adm0A3: string; isoA2: string | null; isoA3: string | null; name: string }
  >[] = prelim.map(({ feat, p, adm0A3, isoA2, isoA3 }) => ({
    type: "Feature",
    properties: {
      adm0A3,
      isoA2,
      isoA3,
      name: String(p.NAME ?? p.ADMIN ?? adm0A3).trim(),
    },
    geometry: feat.geometry,
  }));

  const cleanFc: FeatureCollection<
    Polygon | MultiPolygon,
    { adm0A3: string; isoA2: string | null; isoA3: string | null; name: string }
  > = {
    type: "FeatureCollection",
    features: cleanFeatures,
  };

  // Quantize to compact TopoJSON (1e6 quantization => ~0.00036° ≈ 40 m precision)
  const topo = topology({ countries: cleanFc }, 1e6) as Topology<{
    countries: GeometryCollection<{
      adm0A3: string;
      isoA2: string | null;
      isoA3: string | null;
      name: string;
    }>;
  }>;

  const topoPath = path.join(ASSETS_DIR, "ne-10m-admin-0.topo.json");
  fs.writeFileSync(topoPath, JSON.stringify(topo));
  console.log(
    `Wrote compact TopoJSON (${(fs.statSync(topoPath).size / 1024 / 1024).toFixed(2)} MB)`,
  );

  // Decode quantized geometries so metadata index PIP checks hold against the EXACT shipped TopoJSON polygons
  const quantizedFc = topoFeature(topo, topo.objects.countries) as FeatureCollection<
    Polygon | MultiPolygon,
    { adm0A3: string; isoA2: string | null; isoA3: string | null; name: string }
  >;

  const metadataFeatures: RegionMetadata[] = [];
  const labelFeatures: Feature<Point, { adm0A3: string; isoA2: string | null; name: string }>[] =
    [];
  const neededGlyphRanges = new Set<string>();

  for (let i = 0; i < quantizedFc.features.length; i++) {
    const qFeat = quantizedFc.features[i];
    const { p, adm0A3, isoA2, isoA3 } = prelim[i];
    const name = qFeat.properties.name;
    const formalName =
      typeof p.FORMAL_EN === "string" && p.FORMAL_EN.trim().length > 0
        ? p.FORMAL_EN.trim()
        : null;

    // Collect exact English aliases (NAME, NAME_LONG, FORMAL_EN, ADMIN + curated maintained aliases)
    const aliasSet = new Map<string, string>();
    const addAlias = (val: unknown) => {
      if (typeof val !== "string") return;
      const trimmed = val.trim();
      if (trimmed.length === 0) return;
      const key = trimmed.toUpperCase();
      if (!aliasSet.has(key)) aliasSet.set(key, trimmed);
    };
    addAlias(name);
    addAlias(p.NAME_LONG);
    addAlias(formalName);
    addAlias(p.ADMIN);
    for (const extra of MAINTAINED_ALIASES[adm0A3] ?? []) {
      addAlias(extra);
    }
    const aliases = [...aliasSet.values()];

    const { bbox, crossesAntimeridian } = computeBboxAndAntimeridian(qFeat.geometry);
    const { labelPoint, centroid } = verifyAndFixInteriorPoints(
      qFeat.geometry,
      p.LABEL_X,
      p.LABEL_Y,
      adm0A3,
    );

    // Record Unicode 256-codepoint glyph blocks needed for this label
    for (const ch of name) {
      const cp = ch.codePointAt(0)!;
      const start = Math.floor(cp / 256) * 256;
      neededGlyphRanges.add(`${start}-${start + 255}`);
    }

    metadataFeatures.push({
      adm0A3,
      isoA2,
      isoA3,
      name,
      formalName,
      aliases,
      bbox,
      crossesAntimeridian,
      labelPoint,
      centroid,
    });

    labelFeatures.push({
      type: "Feature",
      properties: { adm0A3, isoA2, name },
      geometry: { type: "Point", coordinates: labelPoint },
    });
  }

  // Write lightweight metadata index
  const indexFile: RegionIndexFile = {
    datasetVersion: DATASET_VERSION,
    sourceUrl: NE_SOURCE_URL,
    featureCount: metadataFeatures.length,
    features: metadataFeatures,
  };
  const indexPath = path.join(ASSETS_DIR, "ne-10m-admin-0-index.json");
  fs.writeFileSync(indexPath, JSON.stringify(indexFile));
  console.log(
    `Wrote metadata index (${metadataFeatures.length} features, ${(fs.statSync(indexPath).size / 1024).toFixed(1)} KB)`,
  );

  // Write bundled Natural Earth editorial basemap GeoJSONs:
  // 1. land.geojson: minimal properties for flat land fill
  const landFc: FeatureCollection<Polygon | MultiPolygon, { adm0A3: string }> = {
    type: "FeatureCollection",
    features: quantizedFc.features.map((f) => ({
      type: "Feature",
      properties: { adm0A3: f.properties.adm0A3 },
      geometry: f.geometry,
    })),
  };
  fs.writeFileSync(path.join(BASEMAP_DIR, "land.geojson"), JSON.stringify(landFc));

  // 2. boundaries.geojson: topojson.mesh draws every shared Admin-0 boundary ONCE (no double-drawn 0.55 strokes)
  const boundaryMesh = topoMesh(topo, topo.objects.countries);
  const boundariesFc: FeatureCollection = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { kind: "admin-0" },
        geometry: boundaryMesh,
      },
    ],
  };
  fs.writeFileSync(path.join(BASEMAP_DIR, "boundaries.geojson"), JSON.stringify(boundariesFc));

  // 3. labels.geojson: one verified interior label point per Admin-0 feature
  const labelsFc: FeatureCollection<Point, { adm0A3: string; isoA2: string | null; name: string }> =
    {
      type: "FeatureCollection",
      features: labelFeatures,
    };
  fs.writeFileSync(path.join(BASEMAP_DIR, "labels.geojson"), JSON.stringify(labelsFc));
  console.log(`Wrote bundled editorial basemap GeoJSONs in ${BASEMAP_DIR}`);

  // Package local Noto Sans fonts (500/600/700) + matching MapLibre PBF glyphs
  await copyNotoSansFonts();
  await downloadGlyphs(neededGlyphRanges);
  console.log("Done building @terrastudio/data!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

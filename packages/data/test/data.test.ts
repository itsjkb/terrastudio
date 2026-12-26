import fs from "node:fs";
import path from "node:path";
import { decode as decodeGlyphPbf } from "@mapka/font-sdf";
import { describe, expect, it } from "vitest";
import {
  DATASET_VERSION,
  getBundledAssetPaths,
  getRegionGeometry,
  getRegionMetadataByAdm0A3,
  loadBasemapGeoJson,
  loadRegionGeometries,
  loadRegionIndex,
  pointInGeometry,
} from "../src/index.js";

describe("@terrastudio/data", () => {
  it("loads Natural Earth 1:10m Admin-0 5.1.1 metadata index with unique codes", () => {
    const index = loadRegionIndex();
    expect(index.datasetVersion).toBe(DATASET_VERSION);
    expect(index.features.length).toBeGreaterThan(200);
    expect(index.featureCount).toBe(index.features.length);

    const adm0Set = new Set<string>();
    const isoA2Set = new Set<string>();
    const isoA3Set = new Set<string>();
    for (const f of index.features) {
      expect(adm0Set.has(f.adm0A3)).toBe(false);
      adm0Set.add(f.adm0A3);
      if (f.isoA2) {
        expect(isoA2Set.has(f.isoA2)).toBe(false);
        isoA2Set.add(f.isoA2);
      }
      if (f.isoA3) {
        expect(isoA3Set.has(f.isoA3)).toBe(false);
        isoA3Set.add(f.isoA3);
      }
    }
  });

  it("resolves CY/CYP with verified interior labelPoint inside CYP polygon and splits island features", () => {
    const cyp = getRegionMetadataByAdm0A3("CYP");
    expect(cyp).toBeDefined();
    expect(cyp?.isoA2).toBe("CY");
    expect(cyp?.isoA3).toBe("CYP");
    expect(cyp?.name).toBe("Cyprus");
    expect(cyp?.crossesAntimeridian).toBe(false);

    const geom = getRegionGeometry("CYP");
    expect(geom).toBeDefined();
    expect(pointInGeometry(cyp!.labelPoint, geom!)).toBe(true);
    expect(pointInGeometry(cyp!.centroid, geom!)).toBe(true);

    // Former Nicosia coordinate falls outside CYP in NE 5.1.1
    expect(pointInGeometry([33.3823, 35.1856], geom!)).toBe(false);

    // Remaining four Cyprus island Admin-0 features exist in NE 5.1.1
    for (const code of ["CYN", "CNM", "WSB", "ESB"]) {
      expect(getRegionMetadataByAdm0A3(code)).toBeDefined();
    }
  });

  it("resolves FR and NO via _eh fallback codes", () => {
    const index = loadRegionIndex();
    const fr = index.features.find((f) => f.isoA2 === "FR");
    const no = index.features.find((f) => f.isoA2 === "NO");
    expect(fr?.adm0A3).toBe("FRA");
    expect(fr?.isoA3).toBe("FRA");
    expect(no?.adm0A3).toBe("NOR");
    expect(no?.isoA3).toBe("NOR");
  });

  it("flags US, RU, FJ, NZ, and KI as crossesAntimeridian: true", () => {
    const index = loadRegionIndex();
    for (const iso2 of ["US", "RU", "FJ", "NZ", "KI"]) {
      const feat = index.features.find((f) => f.isoA2 === iso2);
      expect(feat, `missing ${iso2}`).toBeDefined();
      expect(feat?.crossesAntimeridian, `${iso2} should cross antimeridian`).toBe(true);
    }
  });

  it("guarantees every feature's labelPoint and centroid lie strictly inside its TopoJSON polygon", () => {
    const index = loadRegionIndex();
    const geoms = loadRegionGeometries();
    expect(geoms.size).toBe(index.features.length);
    for (const f of index.features) {
      const g = geoms.get(f.adm0A3);
      expect(g, `missing geometry for ${f.adm0A3}`).toBeDefined();
      expect(pointInGeometry(f.labelPoint, g!), `labelPoint outside ${f.adm0A3}`).toBe(true);
      expect(pointInGeometry(f.centroid, g!), `centroid outside ${f.adm0A3}`).toBe(true);
    }
  });

  it("packages bundled Natural Earth editorial basemap GeoJSONs, Noto Sans fonts, and MapLibre PBF glyphs", () => {
    const paths = getBundledAssetPaths();
    expect(fs.existsSync(paths.topoJsonPath)).toBe(true);
    expect(fs.existsSync(paths.indexJsonPath)).toBe(true);

    const land = loadBasemapGeoJson("land");
    const boundaries = loadBasemapGeoJson("boundaries");
    const labels = loadBasemapGeoJson("labels");
    expect(land.features.length).toBeGreaterThan(200);
    expect(boundaries.features.length).toBe(1);
    expect(labels.features.length).toBe(land.features.length);

    // Pinned local Noto Sans WOFF2 weights 500, 600, 700 + fonts.css with explicit unicode-range blocks (L5)
    const fontsCssPath = path.join(paths.fontsDir, "fonts.css");
    expect(fs.existsSync(fontsCssPath)).toBe(true);
    const fontsCss = fs.readFileSync(fontsCssPath, "utf8");
    const faceBlocks = fontsCss.match(/@font-face\s*\{[^}]+\}/g) ?? [];
    expect(faceBlocks).toHaveLength(6);
    for (const block of faceBlocks) {
      expect(block).toContain("unicode-range:");
    }
    for (const weight of [500, 600, 700]) {
      for (const subset of ["latin", "latin-ext"]) {
        const fontFile = path.join(paths.fontsDir, `noto-sans-${subset}-${weight}-normal.woff2`);
        expect(fs.existsSync(fontFile), `missing ${fontFile}`).toBe(true);
        expect(fs.statSync(fontFile).size).toBeGreaterThan(1000);
      }
    }

    // Matching local MapLibre PBF glyphs (Regular, Medium 500, SemiBold 600, Bold 700)
    for (const stack of [
      "Noto Sans Medium",
      "Noto Sans Regular",
      "Noto Sans SemiBold",
      "Noto Sans Bold",
    ]) {
      for (const range of ["0-255", "256-511", "512-767", "768-1023", "7680-7935", "8192-8447"]) {
        const pbf = path.join(paths.glyphsDir, stack, `${range}.pbf`);
        expect(fs.existsSync(pbf), `missing ${pbf}`).toBe(true);
        expect(fs.statSync(pbf).size).toBeGreaterThan(0);
      }
    }

    // Verify authentic decoded Noto Sans SemiBold (600) PBF glyphs
    const sb0 = decodeGlyphPbf(
      fs.readFileSync(path.join(paths.glyphsDir, "Noto Sans SemiBold", "0-255.pbf")),
    );
    expect(sb0.stacks).toHaveLength(1);
    expect(sb0.stacks[0].name).toBe("Noto Sans SemiBold");
    expect(sb0.stacks[0].range).toBe("0-255");
    expect(sb0.stacks[0].glyphs.length).toBeGreaterThan(90);
    // Confirm ASCII 'A' (65) has real SDF bitmap bytes
    const glyphA = sb0.stacks[0].glyphs.find((g) => g.id === 65);
    expect(glyphA).toBeDefined();
    expect(glyphA!.bitmap && glyphA!.bitmap.length).toBeGreaterThan(0);
  });

  it("populates exact alias tables including Cyprus, USA, UK, and ambiguous multi-matches", () => {
    const cyp = getRegionMetadataByAdm0A3("CYP")!;
    expect(cyp.aliases).toContain("Cyprus");
    expect(cyp.aliases).toContain("Republic of Cyprus");

    const usa = getRegionMetadataByAdm0A3("USA")!;
    expect(usa.aliases).toContain("United States");
    expect(usa.aliases).toContain("United States of America");

    const gbr = getRegionMetadataByAdm0A3("GBR")!;
    expect(gbr.aliases).toContain("UK");
    expect(gbr.aliases).toContain("United Kingdom");

    // Congo is intentionally shared across COD & COG for deterministic REGION_AMBIGUOUS
    const cod = getRegionMetadataByAdm0A3("COD")!;
    const cog = getRegionMetadataByAdm0A3("COG")!;
    expect(cod.aliases).toContain("Congo");
    expect(cog.aliases).toContain("Congo");
  });
});

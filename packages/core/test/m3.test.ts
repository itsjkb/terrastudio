import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Compression, TileType } from "pmtiles";
import { describe, expect, it } from "vitest";
import {
  buildPmtilesV3Buffer,
  computeSceneViewportSamples,
  computeTileCover,
  computeViewportBbox,
  createClock,
  openLocalPmtiles,
  readPmtilesHeaderFromFile,
  validateScene,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const loadFixture = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "fixtures", name), "utf8"));

describe("@terrastudio/core — Milestone 3 insets, PMTiles coverage/overzoom & tile cover", () => {
  it("validates fixtures/cyprus-full.scene.json in full with exact 411x423 inset viewport and ClockCore opacity schedule", () => {
    const raw = loadFixture("cyprus-full.scene.json");
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.summary.resolvedRegions).toEqual([
      { ref: "CY", adm0A3: "CYP", name: "Cyprus" },
      { ref: "Cyprus", adm0A3: "CYP", name: "Cyprus" },
    ]);
    expect(res.resolved.insetLayers).toHaveLength(1);

    const inset = res.resolved.insetLayers[0];
    expect(inset.id).toBe("inset-cy");
    expect(inset.pixelRect).toEqual({
      left: 86,
      right: 497,
      top: 1190,
      bottom: 1613,
      widthPx: 411,
      heightPx: 423,
    });
    expect(inset.regions).toEqual(["CYP"]);
    expect(inset.regionStyle.fill).toEqual({ color: "#297EC1", opacity: 0.35 });
    expect(inset.regionStyle.stroke).toEqual({ color: "#89D5FF", opacity: 1, width: 2.5 });

    // Inset look.fit resolves against 411x423 (inner 363x375), yielding a lower zoom than main 1080x1920 fit
    const mainFitZoom = res.resolved.camera.keyframes[1].pose.zoom;
    expect(inset.camera.zoom).toBeLessThan(mainFitZoom);
    expect(inset.camera.zoom).toBeGreaterThan(5);
    expect(inset.camera.zoom).toBeLessThan(8);

    const clock = createClock(res.resolved);

    // Relative scene stacking order between callout and inset preserved
    expect(clock.seek(7.0).overlayLayerOrder).toEqual([
      { type: "callout", id: "pin-cyprus" },
      { type: "inset", id: "inset-cy" },
    ]);

    // §6.9 beat sheet inset opacities: 0 @ 6.8, 2/3 @ 7.0, 1 @ 9.5, 1/9 @ 299/30, 0 @ 10
    expect(clock.seek(6.8).insets[0].visible).toBe(false);
    expect(clock.seek(6.8).insets[0].opacity).toBe(0);

    const s7 = clock.seek(7.0).insets[0];
    expect(s7.visible).toBe(true);
    expect(s7.opacity).toBeCloseTo(2 / 3, 10);

    const s95 = clock.seek(9.5).insets[0];
    expect(s95.visible).toBe(true);
    expect(s95.opacity).toBeCloseTo(1, 10);

    const sLast = clock.seek(299 / 30).insets[0];
    expect(sLast.visible).toBe(true);
    expect(sLast.opacity).toBeCloseTo(1 / 9, 10);

    const sEnd = clock.seek(10.0).insets[0];
    expect(sEnd.visible).toBe(false);
    expect(sEnd.opacity).toBe(0);
  });

  it("enforces inset viewport padding overflow, INSET_FRAME_TOO_SMALL, scoped trace ids, and static 100% inset traces", () => {
    // 1. Overflowing inset padding (206 * 2 = 412 >= 411 px inset width) -> FIT_PADDING_EXCEEDS_VIEWPORT
    {
      const raw = loadFixture("cyprus-full.scene.json");
      raw.layers[3].look.fit.padding = 206;
      const res = validateScene(raw);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
          "FIT_PADDING_EXCEEDS_VIEWPORT@layers[3].look.fit",
        ]);
      }
    }

    // 2. Tiny inset frame rounding to 0 px -> INSET_FRAME_TOO_SMALL (suppresses fit/zoom cascades)
    {
      const raw = loadFixture("cyprus-full.scene.json");
      raw.layers[3].frame = { x: 0.1, y: 0.1, width: 0.0001, height: 0.2 };
      const res = validateScene(raw);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
          "INSET_FRAME_TOO_SMALL@layers[3].frame",
        ]);
      }
    }

    // 3. Inset trace id may match a top-level layer id (scoped per inset), and resolves static 100% geometry
    {
      const raw = loadFixture("cyprus-full.scene.json");
      raw.layers[3].traces = [
        {
          id: "trace-cy-border", // same id as top-level layer[1] -> valid (scoped!)
          source: { kind: "regionBorder", region: "CY" },
          stroke: { color: "#FFE49C80", width: 3 },
        },
      ];
      const res = validateScene(raw);
      expect(res.ok).toBe(true);
      if (res.ok) {
        const inset = res.resolved.insetLayers[0];
        expect(inset.traces).toHaveLength(1);
        expect(inset.traces[0].id).toBe("trace-cy-border");
        expect(inset.traces[0].stroke.color).toBe("#FFE49C");
        expect(inset.traces[0].stroke.baseOpacity).toBeCloseTo(128 / 255, 10);
        expect(inset.traces[0].geometry.coordinates.length).toBeGreaterThanOrEqual(1);

        const st = createClock(res.resolved).seek(8.0).insets[0];
        expect(st.traces).toHaveLength(1);
        expect(st.traces[0].geometry.coordinates.length).toBeGreaterThanOrEqual(1);
      }
    }

    // 4. Duplicate trace ids within the SAME inset -> DUPLICATE_LAYER_ID
    {
      const raw = loadFixture("cyprus-full.scene.json");
      raw.layers[3].traces = [
        { id: "dup", source: { kind: "route", coordinates: [[32.5, 34.8], [33.5, 35.0]] } },
        { id: "dup", source: { kind: "route", coordinates: [[32.6, 34.8], [33.6, 35.0]] } },
      ];
      const res = validateScene(raw);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
          "DUPLICATE_LAYER_ID@layers[3].traces[1].id",
        ]);
      }
    }
  });

  it("validates local PMTiles v3 archives: TILESET_MISSING, TILESET_UNREADABLE, TILESET_COVERAGE_INCOMPLETE, overzoom allowed, and cache:<slug>", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-m3-pmtiles-"));
    try {
      const scenePath = path.join(tmpDir, "scene.scene.json");
      const cacheDir = path.join(tmpDir, "cache");
      fs.mkdirSync(cacheDir, { recursive: true });

      // Write synthetic valid world PMTiles v3 archive (minZoom=0, maxZoom=15)
      const tileBytes = new Uint8Array([0x1a, 0x03, 0x0a, 0x01, 0x61]); // minimal bytes
      const worldBuf = buildPmtilesV3Buffer({
        minZoom: 0,
        maxZoom: 15,
        minLon: -180,
        minLat: -85,
        maxLon: 180,
        maxLat: 85,
        tileType: TileType.Mvt,
        tileCompression: Compression.Gzip,
        metadata: { name: "synthetic-world" },
        tiles: [{ z: 0, x: 0, y: 0, data: tileBytes }],
      });
      const worldPath = path.join(tmpDir, "world.pmtiles");
      fs.writeFileSync(worldPath, worldBuf);

      // Verify round-trip via official `pmtiles` PMTiles decoder
      const archive = openLocalPmtiles(worldPath);
      const hdr = await archive.getHeader();
      expect(hdr.specVersion).toBe(3);
      expect(hdr.minZoom).toBe(0);
      expect(hdr.maxZoom).toBe(15);
      const tile0 = await archive.getZxy(0, 0, 0);
      expect(tile0).toBeDefined();
      expect(new Uint8Array(tile0!.data)).toEqual(tileBytes);

      // 1. Valid local relative PMTiles path -> basemap.kind = "pmtiles", attributionRequired = true
      {
        const raw = loadFixture("cyprus-full.scene.json");
        raw.tiles = { basemap: "./world.pmtiles" };
        const res = validateScene(raw, { scenePath });
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.summary.basemap).toEqual({ kind: "pmtiles", attributionRequired: true });
          expect(res.resolved.basemap.resolvedPath).toBe(worldPath);
          expect(res.resolved.basemap.pmtilesHeader?.maxZoom).toBe(15);
        }
      }

      // 2. cache:<slug> resolves under cacheDir / TERRASTUDIO_CACHE_DIR
      fs.writeFileSync(path.join(cacheDir, "eastern-med.pmtiles"), worldBuf);
      {
        const raw = loadFixture("cyprus-full.scene.json");
        raw.tiles = { basemap: "cache:eastern-med" };
        const res = validateScene(raw, { scenePath, cacheDir });
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.resolved.basemap.resolvedPath).toBe(
            path.join(cacheDir, "eastern-med.pmtiles"),
          );
        }
      }

      // 3. Transparent canvas WITH tiles.basemap -> basemap.kind = "pmtiles", attributionRequired = true
      //    Transparent canvas WITHOUT tiles.basemap -> basemap.kind = "none", attributionRequired = false
      {
        const rawWithPm = loadFixture("cyprus-m1.scene.json");
        rawWithPm.canvas.background = "transparent";
        rawWithPm.tiles = { basemap: "./world.pmtiles" };
        const r1 = validateScene(rawWithPm, { scenePath });
        expect(r1.ok).toBe(true);
        if (r1.ok) {
          expect(r1.summary.basemap).toEqual({ kind: "pmtiles", attributionRequired: true });
        }

        const rawNoPm = loadFixture("cyprus-m1.scene.json");
        rawNoPm.canvas.background = "transparent";
        const r2 = validateScene(rawNoPm, { scenePath });
        expect(r2.ok).toBe(true);
        if (r2.ok) {
          expect(r2.summary.basemap).toEqual({ kind: "none", attributionRequired: false });
        }
      }

      // 4. Overzoom ALLOWED: archive maxZoom=15 validates cleanly at camera zoom 16!
      {
        const raw = loadFixture("cyprus-m1.scene.json");
        raw.camera.keyframes = [
          { t: 0, look: { center: [33.0, 34.8], zoom: 16, bearing: 0, pitch: 0 } },
        ];
        raw.tiles = { basemap: "./world.pmtiles" };
        const res = validateScene(raw, { scenePath });
        expect(res.ok).toBe(true);
      }

      // 5. TILESET_MISSING when file does not exist
      {
        const raw = loadFixture("cyprus-m1.scene.json");
        raw.tiles = { basemap: "./does-not-exist.pmtiles" };
        const res = validateScene(raw, { scenePath });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
            "TILESET_MISSING@tiles.basemap",
          ]);
        }
      }

      // 6. TILESET_UNREADABLE on corrupt file
      const corruptPath = path.join(tmpDir, "corrupt.pmtiles");
      fs.writeFileSync(corruptPath, "not a pmtiles archive at all".repeat(10));
      {
        const raw = loadFixture("cyprus-m1.scene.json");
        raw.tiles = { basemap: "./corrupt.pmtiles" };
        const res = validateScene(raw, { scenePath });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
            "TILESET_UNREADABLE@tiles.basemap",
          ]);
        }
      }

      // 7. TILESET_COVERAGE_INCOMPLETE when archive bounds clip main viewport
      const clippedBuf = buildPmtilesV3Buffer({
        minZoom: 0,
        maxZoom: 15,
        minLon: 32.5,
        minLat: 34.6,
        maxLon: 33.5,
        maxLat: 35.1,
        tiles: [{ z: 0, x: 0, y: 0, data: tileBytes }],
      });
      fs.writeFileSync(path.join(tmpDir, "clipped.pmtiles"), clippedBuf);
      {
        const raw = loadFixture("cyprus-full.scene.json");
        raw.tiles = { basemap: "./clipped.pmtiles" };
        const res = validateScene(raw, { scenePath });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
            "TILESET_COVERAGE_INCOMPLETE@tiles.basemap",
          ]);
        }
      }

      // 8. TILESET_COVERAGE_INCOMPLETE when archive header.minZoom > sample zoom
      const highMinZoomBuf = buildPmtilesV3Buffer({
        minZoom: 7,
        maxZoom: 15,
        minLon: -180,
        minLat: -85,
        maxLon: 180,
        maxLat: 85,
        tiles: [{ z: 7, x: 75, y: 50, data: tileBytes }],
      });
      fs.writeFileSync(path.join(tmpDir, "high-minzoom.pmtiles"), highMinZoomBuf);
      {
        const raw = loadFixture("cyprus-full.scene.json"); // opens at zoom 5.4 < 7
        raw.tiles = { basemap: "./high-minzoom.pmtiles" };
        const res = validateScene(raw, { scenePath });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
            "TILESET_COVERAGE_INCOMPLETE@tiles.basemap",
          ]);
        }
      }

      // 9. TILESET_COVERAGE_INCOMPLETE when main camera is covered but inset viewport is outside bounds
      const mainOnlyBuf = buildPmtilesV3Buffer({
        minZoom: 0,
        maxZoom: 15,
        minLon: 20,
        minLat: 20,
        maxLon: 45,
        maxLat: 45,
        tiles: [{ z: 0, x: 0, y: 0, data: tileBytes }],
      });
      fs.writeFileSync(path.join(tmpDir, "main-only.pmtiles"), mainOnlyBuf);
      {
        const raw = loadFixture("cyprus-full.scene.json");
        // Move inset to France (outside [20..45] longitude!) while main stays on Cyprus
        raw.layers[3].look = { center: [2.2, 48.8], zoom: 8, bearing: 0, pitch: 0 };
        raw.tiles = { basemap: "./main-only.pmtiles" };
        const res = validateScene(raw, { scenePath });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
            "TILESET_COVERAGE_INCOMPLETE@tiles.basemap",
          ]);
        }
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("computes deterministic §7.2 sample set & tile cover clamping zoom to archive maxZoom", () => {
    const raw = loadFixture("cyprus-full.scene.json");
    const res = validateScene(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const samples = computeSceneViewportSamples(res.resolved);
    // 300 encoded frames (0..299/30) + 1 end pose (10) + 1 inset viewport = 302
    expect(samples).toHaveLength(302);
    expect(samples[0].source).toBe("main");
    expect(samples[0].timeSeconds).toBe(0);
    expect(samples[300].source).toBe("main");
    expect(samples[300].timeSeconds).toBe(10);
    expect(samples[301].source).toBe("inset");
    expect(samples[301].insetId).toBe("inset-cy");

    const cover = computeTileCover(res.resolved, { minZoom: 0, maxZoom: 8 });
    expect(cover.sampleCount).toBe(302);
    expect(cover.maxZoom).toBeLessThanOrEqual(8);
    expect(cover.minZoom).toBeGreaterThanOrEqual(5);
    expect(cover.tiles.length).toBeGreaterThan(0);
    // Verify strictly sorted and deduplicated
    for (let i = 1; i < cover.tiles.length; i++) {
      const prev = cover.tiles[i - 1];
      const cur = cover.tiles[i];
      const ord = cur.z - prev.z || cur.x - prev.x || cur.y - prev.y;
      expect(ord).toBeGreaterThan(0);
    }
  });

  it("M3: computes exact MapLibre perspective frustum ground footprint at pitch 30 & 60 (and rejects underestimated PMTiles)", () => {
    // Verified against MapLibre GL JS 5.24.2 map.unproject at 1080x1920, center [33,35], z=6
    const p30 = computeViewportBbox(
      { center: [33, 35], zoom: 6, bearing: 0, pitch: 30 },
      1080,
      1920,
    );
    expect(p30.minLon).toBeCloseTo(25.65356, 4);
    expect(p30.maxLon).toBeCloseTo(40.34644, 4);
    expect(p30.minLat).toBeCloseTo(26.22501, 4);
    expect(p30.maxLat).toBeCloseTo(46.387503, 4);

    const p60 = computeViewportBbox(
      { center: [33, 35], zoom: 6, bearing: 0, pitch: 60 },
      1080,
      1920,
    );
    expect(p60.minLon).toBeCloseTo(18.963277, 4);
    expect(p60.maxLon).toBeCloseTo(47.036723, 4);
    expect(p60.minLat).toBeCloseTo(23.35673, 4);
    expect(p60.maxLat).toBeCloseTo(65.419148, 4);

    const rot60 = computeViewportBbox(
      { center: [33, 35], zoom: 6, bearing: 45, pitch: 60 },
      1080,
      1920,
    );
    expect(rot60.minLon).toBeCloseTo(20.884411, 4);
    expect(rot60.maxLon).toBeCloseTo(78.215994, 4);
    expect(rot60.minLat).toBeCloseTo(24.505928, 4);
    expect(rot60.maxLat).toBeCloseTo(63.393128, 4);

    // An archive covering only the old 1/cos(60) box (maxLat=51) MUST fail TILESET_COVERAGE_INCOMPLETE
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-m3-pitch-"));
    try {
      const scenePath = path.join(tmpDir, "pitch.scene.json");
      fs.writeFileSync(
        path.join(tmpDir, "narrow.pmtiles"),
        buildPmtilesV3Buffer({
          minZoom: 0,
          maxZoom: 10,
          minLon: 18,
          minLat: 20,
          maxLon: 48,
          maxLat: 51, // misses top horizon lat 65.42!
          tiles: [{ z: 0, x: 0, y: 0, data: new Uint8Array(0) }],
        }),
      );
      const raw = loadFixture("cyprus-m1.scene.json");
      raw.camera.keyframes = [{ t: 0, look: { center: [33, 35], zoom: 6, bearing: 0, pitch: 60 } }];
      raw.tiles = { basemap: "./narrow.pmtiles" };
      const res = validateScene(raw, { scenePath });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
          "TILESET_COVERAGE_INCOMPLETE@tiles.basemap",
        ]);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M4 & L1: writes PMTiles v3 leaf directories for 6,000+ tiles (root <= 16 KB) and rejects truncated archives with TILESET_UNREADABLE", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-m3-leaf-"));
    try {
      // Generate 6,000 distinct tiles at zoom 10 (exceeds 16 KB uncompressed root dir)
      const tiles = [];
      for (let i = 0; i < 6000; i++) {
        const x = 500 + (i % 100);
        const y = 300 + Math.floor(i / 100);
        tiles.push({ z: 10, x, y, data: new Uint8Array([i & 0xff, (i >> 8) & 0xff, 0x42]) });
      }
      const bigBuf = buildPmtilesV3Buffer({
        minZoom: 10,
        maxZoom: 10,
        minLon: -180,
        minLat: -85,
        maxLon: 180,
        maxLat: 85,
        tileType: TileType.Mvt,
        tileCompression: Compression.None,
        metadata: { name: "large-6000-tiles" },
        tiles,
      });

      const bigPath = path.join(tmpDir, "big.pmtiles");
      fs.writeFileSync(bigPath, bigBuf);

      const hdrCheck = readPmtilesHeaderFromFile(bigPath);
      expect(hdrCheck.ok).toBe(true);
      if (!hdrCheck.ok) return;
      expect(hdrCheck.header.rootDirectoryOffset + hdrCheck.header.rootDirectoryLength).toBeLessThanOrEqual(
        16_384,
      );
      expect(hdrCheck.header.numTileEntries).toBe(6000);

      // Read back first, middle, and last tiles via official pmtiles reader
      const archive = openLocalPmtiles(bigPath);
      for (const idx of [0, 2999, 5999]) {
        const t = tiles[idx];
        const got = await archive.getZxy(t.z, t.x, t.y);
        expect(got, `Missing tile idx=${idx} (${t.z}/${t.x}/${t.y})`).toBeDefined();
        expect(new Uint8Array(got!.data)).toEqual(t.data);
      }

      // Explicitly exercise multi-leaf directory path (leafDirectoryLength > 0) with varied tile lengths
      const variedTiles = tiles.slice(0, 1500).map((t, i) => {
        const len = 8 + ((i * 7919) % 193);
        const data = new Uint8Array(len);
        data[0] = i & 0xff;
        data[1] = (i >> 8) & 0xff;
        data[len - 1] = 0x99;
        return { ...t, data };
      });
      const leafBuf = buildPmtilesV3Buffer({
        minZoom: 10,
        maxZoom: 10,
        minLon: -180,
        minLat: -85,
        maxLon: 180,
        maxLat: 85,
        tileType: TileType.Mvt,
        tileCompression: Compression.None,
        metadata: { name: "multi-leaf-test" },
        tiles: variedTiles,
        maxRootDirectoryBytes: 256,
      });
      const leafPath = path.join(tmpDir, "multi-leaf.pmtiles");
      fs.writeFileSync(leafPath, leafBuf);
      const leafHdr = readPmtilesHeaderFromFile(leafPath);
      expect(leafHdr.ok).toBe(true);
      if (leafHdr.ok) {
        expect(leafHdr.header.leafDirectoryLength).toBeGreaterThan(0);
        expect(leafHdr.header.rootDirectoryOffset + leafHdr.header.rootDirectoryLength).toBeLessThanOrEqual(
          16_384,
        );
      }
      const leafArchive = openLocalPmtiles(leafPath);
      for (const idx of [0, 333, 999, 1499]) {
        const t = variedTiles[idx];
        const got = await leafArchive.getZxy(t.z, t.x, t.y);
        expect(got, `Missing leaf tile idx=${idx}`).toBeDefined();
        expect(new Uint8Array(got!.data)).toEqual(t.data);
      }

      // L1: Truncate the last 10 bytes -> must fail validate with TILESET_UNREADABLE
      const truncPath = path.join(tmpDir, "truncated.pmtiles");
      fs.writeFileSync(truncPath, bigBuf.subarray(0, bigBuf.length - 10));
      const truncHdr = readPmtilesHeaderFromFile(truncPath);
      expect(truncHdr.ok).toBe(false);
      if (!truncHdr.ok) {
        expect(truncHdr.code).toBe("TILESET_UNREADABLE");
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

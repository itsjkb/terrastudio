import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildPmtilesV3Buffer,
  computeTileCover,
  getDefaultCacheDir,
  openLocalPmtiles,
  type PmtilesTileInput,
  type ResolvedScene,
  TerraStudioError,
} from "@terrastudio/core";
import { Compression, TileType } from "pmtiles";
import { preflightOutputDir } from "./capture.js";

export interface CacheWarmSummary {
  ok: true;
  id: string;
  source: string;
  out: string;
  sampleCount: number;
  tileCount: number;
  extractedTileCount: number;
  minZoom: number;
  maxZoom: number;
  bbox: [number, number, number, number];
  bytes: number;
}

function resolveComparableRealPath(targetPath: string): string {
  const abs = path.resolve(targetPath);
  if (fs.existsSync(abs)) {
    return fs.realpathSync(abs);
  }
  const parts: string[] = [];
  let cur = abs;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return abs;
    parts.unshift(path.basename(cur));
    cur = parent;
  }
  return path.join(fs.realpathSync(cur), ...parts);
}

/**
 * Implement `terrastudio cache warm --scene <file> [--out <path>] [--json]` per §7.2:
 * walks the exact same deterministic sample set as `validate`, extracts all covering tiles
 * from the scene's local PMTiles source archive, and atomically writes a regional PMTiles v3 extract.
 */
export async function runCacheWarm(options: {
  resolved: ResolvedScene;
  outPath?: string;
}): Promise<CacheWarmSummary> {
  const { resolved } = options;
  if (resolved.basemap.kind !== "pmtiles" || !resolved.basemap.resolvedPath) {
    throw new TerraStudioError(
      "USAGE_INVALID",
      'Scene does not specify a local PMTiles "tiles.basemap"; nothing to warm.',
      {
        exitCode: 2,
        hint: 'Add "tiles": { "basemap": "<local-path-or-cache:slug>" } to the scene first.',
      },
    );
  }

  const sourcePath = resolved.basemap.resolvedPath;
  const targetOutPath = options.outPath
    ? path.resolve(options.outPath)
    : path.join(getDefaultCacheDir(), `${resolved.id}.pmtiles`);

  // Guard against overwriting source archive in place (reviewer #2 finding #3)
  const sourceReal = resolveComparableRealPath(sourcePath);
  const outReal = resolveComparableRealPath(targetOutPath);
  if (sourceReal === outReal) {
    throw new TerraStudioError(
      "OUTPUT_WRITE_FAILED",
      `Refusing to overwrite source PMTiles archive "${sourcePath}" in place.`,
      { hint: "Pass a distinct --out <path> different from the scene's tiles.basemap source." },
    );
  }

  preflightOutputDir(path.dirname(targetOutPath));
  if (fs.existsSync(targetOutPath) && fs.statSync(targetOutPath).isDirectory()) {
    throw new TerraStudioError(
      "OUTPUT_WRITE_FAILED",
      `Output path "${targetOutPath}" is a directory, expected a .pmtiles file path.`,
    );
  }

  const archive = openLocalPmtiles(sourcePath);
  let srcHeader;
  let srcMeta: Record<string, unknown> = {};
  try {
    srcHeader = await archive.getHeader();
    const m = await archive.getMetadata();
    if (m && typeof m === "object" && !Array.isArray(m)) {
      srcMeta = m as Record<string, unknown>;
    }
  } catch (err) {
    throw new TerraStudioError(
      "TILESET_UNREADABLE",
      `Failed reading source PMTiles archive "${sourcePath}": ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  const cover = computeTileCover(resolved, {
    minZoom: srcHeader.minZoom,
    maxZoom: srcHeader.maxZoom,
  });

  const extractedTiles: PmtilesTileInput[] = [];
  for (const coord of cover.tiles) {
    const res = await archive.getZxy(coord.z, coord.x, coord.y);
    if (res && res.data) {
      extractedTiles.push({
        z: coord.z,
        x: coord.x,
        y: coord.y,
        data: new Uint8Array(res.data),
      });
    }
  }

  // Round output header bounds slightly outward (1e-6 deg) clamped to source bounds
  // so `validatePmtilesCoverage` passes cleanly on the warmed extract.
  const minLon = Math.max(srcHeader.minLon, Math.floor(cover.bbox[0] * 1e6) / 1e6);
  const minLat = Math.max(srcHeader.minLat, Math.floor(cover.bbox[1] * 1e6) / 1e6);
  const maxLon = Math.min(srcHeader.maxLon, Math.ceil(cover.bbox[2] * 1e6) / 1e6);
  const maxLat = Math.min(srcHeader.maxLat, Math.ceil(cover.bbox[3] * 1e6) / 1e6);

  const outBuf = buildPmtilesV3Buffer({
    minZoom: cover.minZoom,
    maxZoom: cover.maxZoom,
    minLon,
    minLat,
    maxLon,
    maxLat,
    centerZoom: cover.minZoom,
    centerLon: (minLon + maxLon) / 2,
    centerLat: (minLat + maxLat) / 2,
    tileType: srcHeader.tileType === TileType.Unknown ? TileType.Mvt : srcHeader.tileType,
    tileCompression:
      srcHeader.tileCompression === Compression.None ? Compression.None : Compression.Gzip,
    metadata: {
      ...srcMeta,
      terrastudioWarmedFrom: path.basename(sourcePath),
      terrastudioSceneId: resolved.id,
    },
    tiles: extractedTiles,
  });

  const tmpPath = path.join(
    path.dirname(targetOutPath),
    `.terrastudio-warm-${process.pid}-${crypto.randomBytes(4).toString("hex")}.pmtiles`,
  );
  try {
    fs.mkdirSync(path.dirname(targetOutPath), { recursive: true });
    fs.writeFileSync(tmpPath, outBuf);

    // M4: Reopen the temp extract via official pmtiles reader and verify header + tile readback
    // before atomically renaming into place
    const verifyArchive = openLocalPmtiles(tmpPath);
    const verifyHdr = await verifyArchive.getHeader();
    if (verifyHdr.rootDirectoryOffset + verifyHdr.rootDirectoryLength > 16_384) {
      throw new TerraStudioError(
        "TILESET_UNREADABLE",
        `Warmed PMTiles root directory exceeds 16,384-byte header window.`,
      );
    }
    if (extractedTiles.length > 0) {
      const checkIndices =
        extractedTiles.length === 1 ? [0] : [0, extractedTiles.length - 1];
      for (const idx of checkIndices) {
        const sampleTile = extractedTiles[idx];
        const readBack = await verifyArchive.getZxy(sampleTile.z, sampleTile.x, sampleTile.y);
        if (!readBack || readBack.data.byteLength !== sampleTile.data.byteLength) {
          throw new TerraStudioError(
            "TILESET_UNREADABLE",
            `Warmed PMTiles verification failed reading back tile ${sampleTile.z}/${sampleTile.x}/${sampleTile.y}.`,
          );
        }
      }
    }

    fs.renameSync(tmpPath, targetOutPath);
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
    }
    if (err instanceof TerraStudioError) throw err;
    throw new TerraStudioError(
      "OUTPUT_WRITE_FAILED",
      `Failed writing warmed PMTiles archive to "${targetOutPath}": ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  return {
    ok: true,
    id: resolved.id,
    source: sourcePath,
    out: targetOutPath,
    sampleCount: cover.sampleCount,
    tileCount: cover.tiles.length,
    extractedTileCount: extractedTiles.length,
    minZoom: cover.minZoom,
    maxZoom: cover.maxZoom,
    bbox: [minLon, minLat, maxLon, maxLat],
    bytes: outBuf.length,
  };
}

import fs from "node:fs";
import zlib from "node:zlib";
import {
  bytesToHeader,
  Compression,
  type Header,
  PMTiles,
  type RangeResponse,
  type Source,
  TileType,
  zxyToTileId,
} from "pmtiles";
import type { CameraState } from "./clock.js";
import { lngLatToMercator, mercatorToLngLat } from "./math.js";

export interface LonLatInterval {
  minLon: number;
  maxLon: number;
}

export interface ViewportBbox {
  lonIntervals: LonLatInterval[];
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  spansWorld: boolean;
  /** True when the projected frustum crosses above the horizon or beyond Web Mercator |lat| > 85.051129° (wy < 0 or wy > 1). */
  exceedsWorldBounds: boolean;
}

export interface ViewportSample {
  source: "main" | "inset";
  timeSeconds?: number;
  insetId?: string;
  camera: CameraState;
  widthPx: number;
  heightPx: number;
  bbox: ViewportBbox;
}

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

export interface SceneTileCover {
  sampleCount: number;
  bbox: [number, number, number, number]; // [minLon, minLat, maxLon, maxLat]
  minZoom: number;
  maxZoom: number;
  tiles: TileCoord[];
}

export type ReadPmtilesHeaderResult =
  | { ok: true; header: Header }
  | { ok: false; code: "TILESET_MISSING" | "TILESET_UNREADABLE"; message: string; hint?: string };

export type CoverageCheckResult =
  | { ok: true; sampleCount: number }
  | { ok: false; message: string; hint?: string };

/**
 * Synchronously read and validate a PMTiles v3 archive header from disk.
 */
export function readPmtilesHeaderFromFile(filePath: string): ReadPmtilesHeaderResult {
  if (!fs.existsSync(filePath)) {
    return {
      ok: false,
      code: "TILESET_MISSING",
      message: `Basemap PMTiles archive not found at "${filePath}".`,
      hint: "Check the path relative to the scene file or TERRASTUDIO_CACHE_DIR.",
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return {
      ok: false,
      code: "TILESET_UNREADABLE",
      message: `Unable to stat PMTiles archive "${filePath}".`,
    };
  }
  if (!stat.isFile()) {
    return {
      ok: false,
      code: "TILESET_UNREADABLE",
      message: `Path "${filePath}" is not a regular PMTiles file.`,
    };
  }
  if (stat.size < 127) {
    return {
      ok: false,
      code: "TILESET_UNREADABLE",
      message: `File "${filePath}" is too small (${stat.size} bytes) to be a valid PMTiles v3 archive.`,
    };
  }

  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(127);
    const bytesRead = fs.readSync(fd, buf, 0, 127, 0);
    if (bytesRead < 127) {
      return {
        ok: false,
        code: "TILESET_UNREADABLE",
        message: `Failed reading 127-byte PMTiles header from "${filePath}".`,
      };
    }

    const magic = buf.subarray(0, 7).toString("ascii");
    if (magic !== "PMTiles") {
      return {
        ok: false,
        code: "TILESET_UNREADABLE",
        message: `File "${filePath}" is not a valid PMTiles archive (invalid magic header).`,
      };
    }

    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const header = bytesToHeader(ab);

    if (header.specVersion !== 3) {
      return {
        ok: false,
        code: "TILESET_UNREADABLE",
        message: `Unsupported PMTiles spec version ${header.specVersion} in "${filePath}"; expected v3.`,
      };
    }

    const boundsValid =
      Number.isFinite(header.minLon) &&
      Number.isFinite(header.maxLon) &&
      Number.isFinite(header.minLat) &&
      Number.isFinite(header.maxLat) &&
      header.minLon >= -180.0001 &&
      header.maxLon <= 180.0001 &&
      header.minLat >= -90.0001 &&
      header.maxLat <= 90.0001 &&
      header.minLon <= header.maxLon &&
      header.minLat <= header.maxLat;

    const zoomValid =
      Number.isInteger(header.minZoom) &&
      Number.isInteger(header.maxZoom) &&
      header.minZoom >= 0 &&
      header.maxZoom <= 24 &&
      header.minZoom <= header.maxZoom;

    const leafLen = header.leafDirectoryLength ?? 0;
    const tileLen = header.tileDataLength ?? 0;
    const offsetsValid =
      header.rootDirectoryOffset >= 127 &&
      header.rootDirectoryLength >= 0 &&
      header.rootDirectoryOffset + header.rootDirectoryLength <= stat.size &&
      header.jsonMetadataOffset >= 127 &&
      header.jsonMetadataLength >= 0 &&
      header.jsonMetadataOffset + header.jsonMetadataLength <= stat.size &&
      (leafLen === 0 ||
        (header.leafDirectoryOffset >= 127 &&
          leafLen >= 0 &&
          header.leafDirectoryOffset + leafLen <= stat.size)) &&
      header.tileDataOffset >= 127 &&
      tileLen >= 0 &&
      header.tileDataOffset + tileLen <= stat.size;

    if (!boundsValid || !zoomValid || !offsetsValid) {
      return {
        ok: false,
        code: "TILESET_UNREADABLE",
        message: `Corrupt PMTiles v3 header fields in "${filePath}".`,
      };
    }

    return { ok: true, header };
  } catch (err) {
    return {
      ok: false,
      code: "TILESET_UNREADABLE",
      message: `Failed to parse PMTiles header in "${filePath}": ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/**
 * Compute the geographic bounding box visible in a MapLibre Web Mercator viewport
 * (`512 px` base world at zoom 0, vertical FOV `2 * atan(1/3) ≈ 36.87°` -> `D = 1.5 * heightPx`)
 * using exact pinhole ground-plane frustum intersection for any bearing and pitch in [0, 60°].
 */
export function computeViewportBbox(
  camera: CameraState,
  widthPx: number,
  heightPx: number,
): ViewportBbox {
  const worldSize = 512 * Math.pow(2, camera.zoom);
  const [cx, cy] = lngLatToMercator(camera.center);

  const pitchRad = (Math.max(0, Math.min(60, camera.pitch)) * Math.PI) / 180;
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);
  // MapLibre GL JS default cameraToCenterDistance = 0.5 * heightPx / tan(fov/2) = 1.5 * heightPx
  const cameraDist = 1.5 * heightPx;

  const halfW = widthPx / 2;
  const halfH = heightPx / 2;
  const rad = (camera.bearing * Math.PI) / 180;
  const cosB = Math.cos(rad);
  const sinB = Math.sin(rad);

  const screenCorners: [number, number][] = [
    [-halfW, -halfH],
    [halfW, -halfH],
    [halfW, halfH],
    [-halfW, halfH],
  ];

  let minWx = Infinity;
  let maxWx = -Infinity;
  let minWy = Infinity;
  let maxWy = -Infinity;
  let crossesHorizon = false;

  for (const [sx, sy] of screenCorners) {
    // Intersect camera ray through screen offset (sx, sy) with ground plane z = 0
    const rawDenom = cameraDist * cosP + sy * sinP;
    if (rawDenom <= 1e-6) {
      crossesHorizon = true;
    }
    const denom = Math.max(1e-6, rawDenom);
    const gx = (cameraDist * cosP * sx) / denom;
    const gy = (cameraDist * sy) / denom;

    const wx = cx + (gx * cosB - gy * sinB) / worldSize;
    const wy = cy + (gx * sinB + gy * cosB) / worldSize;
    if (wx < minWx) minWx = wx;
    if (wx > maxWx) maxWx = wx;
    if (wy < minWy) minWy = wy;
    if (wy > maxWy) maxWy = wy;
  }

  const exceedsWorldBounds = crossesHorizon || minWy < -1e-9 || maxWy > 1 + 1e-9;
  const clampedMinWy = Math.max(0, Math.min(1, minWy));
  const clampedMaxWy = Math.max(0, Math.min(1, maxWy));
  // Mercator y grows southward, so minWy -> maxLat and maxWy -> minLat
  const maxLat = mercatorToLngLat([0.5, clampedMinWy])[1];
  const minLat = mercatorToLngLat([0.5, clampedMaxWy])[1];

  if (maxWx - minWx >= 1) {
    return {
      lonIntervals: [{ minLon: -180, maxLon: 180 }],
      minLon: -180,
      maxLon: 180,
      minLat,
      maxLat,
      spansWorld: true,
      exceedsWorldBounds,
    };
  }

  const rawMinLon = minWx * 360 - 180;
  const rawMaxLon = maxWx * 360 - 180;

  if (rawMinLon < -180) {
    return {
      lonIntervals: [
        { minLon: rawMinLon + 360, maxLon: 180 },
        { minLon: -180, maxLon: rawMaxLon },
      ],
      minLon: -180,
      maxLon: 180,
      minLat,
      maxLat,
      spansWorld: false,
      exceedsWorldBounds,
    };
  }
  if (rawMaxLon > 180) {
    return {
      lonIntervals: [
        { minLon: rawMinLon, maxLon: 180 },
        { minLon: -180, maxLon: rawMaxLon - 360 },
      ],
      minLon: -180,
      maxLon: 180,
      minLat,
      maxLat,
      spansWorld: false,
      exceedsWorldBounds,
    };
  }

  return {
    lonIntervals: [{ minLon: rawMinLon, maxLon: rawMaxLon }],
    minLon: rawMinLon,
    maxLon: rawMaxLon,
    minLat,
    maxLat,
    spansWorld: false,
    exceedsWorldBounds,
  };
}

/**
 * Validate PMTiles archive header bounds & minZoom against a deterministic list of viewport samples.
 * Vector-tile overzoom (`sampleZoom > header.maxZoom`) is explicitly ALLOWED per §7.2.
 */
export function validatePmtilesCoverage(
  header: Header,
  samples: readonly ViewportSample[],
): CoverageCheckResult {
  const EPS = 1e-6;

  for (const sample of samples) {
    const label =
      sample.source === "main"
        ? `main camera at t=${sample.timeSeconds?.toFixed(3)}s`
        : `inset "${sample.insetId}"`;

    // minZoom check: sampleZoom must be >= header.minZoom (overzoom > header.maxZoom is allowed!)
    if (sample.camera.zoom < header.minZoom - EPS) {
      return {
        ok: false,
        message: `PMTiles archive minZoom (${header.minZoom}) is higher than ${label} zoom (${sample.camera.zoom.toFixed(3)}).`,
        hint: "Use a PMTiles archive whose minZoom covers the lowest zoom level in the scene.",
      };
    }

    const { bbox } = sample;
    if (bbox.minLat < header.minLat - EPS || bbox.maxLat > header.maxLat + EPS) {
      return {
        ok: false,
        message: `PMTiles archive latitude bounds [${header.minLat.toFixed(4)}, ${header.maxLat.toFixed(4)}] do not cover ${label} viewport [${bbox.minLat.toFixed(4)}, ${bbox.maxLat.toFixed(4)}].`,
        hint: "Use a wider PMTiles archive or run `terrastudio cache warm` from a covering source archive.",
      };
    }

    for (const seg of bbox.lonIntervals) {
      if (seg.minLon < header.minLon - EPS || seg.maxLon > header.maxLon + EPS) {
        return {
          ok: false,
          message: `PMTiles archive longitude bounds [${header.minLon.toFixed(4)}, ${header.maxLon.toFixed(4)}] do not cover ${label} viewport [${seg.minLon.toFixed(4)}, ${seg.maxLon.toFixed(4)}].`,
          hint: "Use a wider PMTiles archive or run `terrastudio cache warm` from a covering source archive.",
        };
      }
    }
  }

  return { ok: true, sampleCount: samples.length };
}

/**
 * Compute deduplicated slippy tile coordinates covering a set of viewport samples,
 * clamping tile zoom into [minZoom, maxZoom] (supporting vector-tile overzoom above maxZoom).
 */
export function computeTileCoverFromSamples(
  samples: readonly ViewportSample[],
  options?: { minZoom?: number; maxZoom?: number },
): SceneTileCover {
  const minZClamp = options?.minZoom ?? 0;
  const maxZClamp = options?.maxZoom ?? 22;

  let unionMinLon = Infinity;
  let unionMaxLon = -Infinity;
  let unionMinLat = Infinity;
  let unionMaxLat = -Infinity;
  let minTileZ = Infinity;
  let maxTileZ = -Infinity;

  const tileSet = new Map<string, TileCoord>();

  const addTile = (z: number, x: number, y: number) => {
    const key = `${z}/${x}/${y}`;
    if (!tileSet.has(key)) tileSet.set(key, { z, x, y });
  };

  for (const sample of samples) {
    const { bbox } = sample;
    if (bbox.minLon < unionMinLon) unionMinLon = bbox.minLon;
    if (bbox.maxLon > unionMaxLon) unionMaxLon = bbox.maxLon;
    if (bbox.minLat < unionMinLat) unionMinLat = bbox.minLat;
    if (bbox.maxLat > unionMaxLat) unionMaxLat = bbox.maxLat;

    const pitchRad = (Math.max(0, Math.min(60, sample.camera.pitch)) * Math.PI) / 180;
    const topHorizonRatio =
      pitchRad > 0
        ? (1.5 * Math.cos(pitchRad)) /
          Math.max(1e-6, 1.5 * Math.cos(pitchRad) - 0.5 * Math.sin(pitchRad))
        : 1;
    const pitchZoomDrop = topHorizonRatio > 1 ? Math.ceil(Math.log2(topHorizonRatio)) : 0;

    const zLow = Math.max(
      minZClamp,
      Math.min(maxZClamp, Math.floor(sample.camera.zoom) - pitchZoomDrop),
    );
    const zHigh = Math.max(minZClamp, Math.min(maxZClamp, Math.ceil(sample.camera.zoom)));
    const zooms: number[] = [];
    for (let z = zLow; z <= zHigh; z++) zooms.push(z);

    for (const z of zooms) {
      if (z < minTileZ) minTileZ = z;
      if (z > maxTileZ) maxTileZ = z;
      const n = Math.pow(2, z);
      const yMin = Math.max(
        0,
        Math.min(n - 1, Math.floor(lngLatToMercator([0, bbox.maxLat])[1] * n)),
      );
      const yMax = Math.max(
        0,
        Math.min(n - 1, Math.floor(lngLatToMercator([0, bbox.minLat])[1] * n)),
      );
      for (const seg of bbox.lonIntervals) {
        const xMin = Math.max(0, Math.min(n - 1, Math.floor(((seg.minLon + 180) / 360) * n)));
        const xMax = Math.max(0, Math.min(n - 1, Math.floor(((seg.maxLon + 180) / 360) * n)));
        for (let x = xMin; x <= xMax; x++) {
          for (let y = yMin; y <= yMax; y++) {
            addTile(z, x, y);
          }
        }
      }
    }
  }

  const tiles = [...tileSet.values()].sort((a, b) => a.z - b.z || a.x - b.x || a.y - b.y);
  return {
    sampleCount: samples.length,
    bbox:
      samples.length > 0
        ? [
            Math.max(-180, unionMinLon),
            Math.max(-85.05112877980659, unionMinLat),
            Math.min(180, unionMaxLon),
            Math.min(85.05112877980659, unionMaxLat),
          ]
        : [-180, -85.05112877980659, 180, 85.05112877980659],
    minZoom: samples.length > 0 ? minTileZ : 0,
    maxZoom: samples.length > 0 ? maxTileZ : 0,
    tiles,
  };
}

// ---------------------------------------------------------------------------
// Pure-TypeScript PMTiles v3 reader/writer (used by `cache warm` and synthetic M3 tests)
// ---------------------------------------------------------------------------

/**
 * Node filesystem Source implementation for `pmtiles` PMTiles class.
 */
export class NodeFilePmtilesSource implements Source {
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  getKey(): string {
    return this.filePath;
  }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const fd = fs.openSync(this.filePath, "r");
    try {
      const stat = fs.fstatSync(fd);
      const clampedLen = Math.max(0, Math.min(length, stat.size - offset));
      const buf = Buffer.alloc(clampedLen);
      fs.readSync(fd, buf, 0, clampedLen, offset);
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      return { data: ab };
    } finally {
      fs.closeSync(fd);
    }
  }
}

export async function nodePmtilesDecompress(
  buf: ArrayBuffer,
  compression: Compression,
): Promise<ArrayBuffer> {
  if (compression === Compression.None || compression === Compression.Unknown) {
    return buf;
  }
  if (compression === Compression.Gzip) {
    const out = zlib.gunzipSync(Buffer.from(buf));
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
  }
  if (compression === Compression.Brotli) {
    const out = zlib.brotliDecompressSync(Buffer.from(buf));
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
  }
  throw new Error(`Unsupported PMTiles compression: ${compression}`);
}

export function openLocalPmtiles(filePath: string): PMTiles {
  const source = new NodeFilePmtilesSource(filePath);
  return new PMTiles(source, undefined, nodePmtilesDecompress);
}

function writeVarint(out: number[], value: number): void {
  let v = Math.floor(value);
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v & 0x7f);
}

export interface PmtilesTileInput {
  z: number;
  x: number;
  y: number;
  data: Uint8Array;
}

export interface BuildPmtilesOptions {
  minZoom: number;
  maxZoom: number;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  centerZoom?: number;
  centerLon?: number;
  centerLat?: number;
  tileType?: TileType;
  tileCompression?: Compression;
  metadata?: Record<string, unknown>;
  tiles: readonly PmtilesTileInput[];
  /** Override max root directory size in bytes (defaults to 16,384 - 127 = 16,257 per PMTiles v3 spec). */
  maxRootDirectoryBytes?: number;
}

interface DirEntry {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

function encodeDirectory(entries: readonly DirEntry[]): Buffer {
  const dirBytes: number[] = [];
  writeVarint(dirBytes, entries.length);

  let lastId = 0;
  for (const e of entries) {
    writeVarint(dirBytes, e.tileId - lastId);
    lastId = e.tileId;
  }
  for (const e of entries) {
    writeVarint(dirBytes, e.runLength);
  }
  for (const e of entries) {
    writeVarint(dirBytes, e.length);
  }
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (i > 0 && e.offset === entries[i - 1].offset + entries[i - 1].length) {
      writeVarint(dirBytes, 0);
    } else {
      writeVarint(dirBytes, e.offset + 1);
    }
  }

  return zlib.gzipSync(Buffer.from(dirBytes));
}

/**
 * Serialize a spec-compliant PMTiles v3 archive buffer in pure TypeScript,
 * automatically splitting large tile sets into gzipped leaf directories so the
 * header + root directory always fits within the 16,384-byte initial fetch window.
 */
export function buildPmtilesV3Buffer(options: BuildPmtilesOptions): Buffer {
  const HEADER_SIZE = 127;
  const MAX_INITIAL_BYTES = 16_384;
  const MAX_ROOT_BYTES = options.maxRootDirectoryBytes ?? MAX_INITIAL_BYTES - HEADER_SIZE;

  const tileType = options.tileType ?? TileType.Mvt;
  const tileCompression = options.tileCompression ?? Compression.None;
  const internalCompression = Compression.Gzip;

  // Sort tiles strictly by Hilbert TileID and deduplicate identical TileIDs
  const sorted = [...options.tiles]
    .map((t) => ({ tileId: zxyToTileId(t.z, t.x, t.y), data: Buffer.from(t.data) }))
    .sort((a, b) => a.tileId - b.tileId);

  const uniqueTiles: Array<{ tileId: number; data: Buffer }> = [];
  for (const t of sorted) {
    if (uniqueTiles.length === 0 || uniqueTiles[uniqueTiles.length - 1].tileId !== t.tileId) {
      uniqueTiles.push(t);
    }
  }

  const dataChunks: Buffer[] = [];
  const entries: DirEntry[] = [];
  let runningOffset = 0;

  for (const t of uniqueTiles) {
    const payload =
      tileCompression === Compression.Gzip ? zlib.gzipSync(t.data) : t.data;
    entries.push({
      tileId: t.tileId,
      offset: runningOffset,
      length: payload.length,
      runLength: 1,
    });
    dataChunks.push(payload);
    runningOffset += payload.length;
  }

  // Try single root directory first; if > MAX_ROOT_BYTES (16,257 B), build leaf directories
  let rootDirBuf = encodeDirectory(entries);
  let leafDirBuf: Buffer = Buffer.alloc(0);

  if (rootDirBuf.length > MAX_ROOT_BYTES) {
    let leafSize = Math.max(64, Math.ceil(entries.length / 256));
    for (;;) {
      const leafChunks: Buffer[] = [];
      const rootEntries: DirEntry[] = [];
      let leafOffset = 0;

      for (let i = 0; i < entries.length; i += leafSize) {
        const slice = entries.slice(i, i + leafSize);
        const encodedLeaf = encodeDirectory(slice);
        rootEntries.push({
          tileId: slice[0].tileId,
          offset: leafOffset,
          length: encodedLeaf.length,
          runLength: 0, // runLength 0 => leaf directory pointer
        });
        leafChunks.push(encodedLeaf);
        leafOffset += encodedLeaf.length;
      }

      const candidateRoot = encodeDirectory(rootEntries);
      if (candidateRoot.length <= MAX_ROOT_BYTES || leafSize >= entries.length) {
        rootDirBuf = candidateRoot;
        leafDirBuf = Buffer.concat(leafChunks);
        break;
      }
      leafSize *= 2;
    }
  }

  const metadataBuf = zlib.gzipSync(Buffer.from(JSON.stringify(options.metadata ?? {}), "utf8"));
  const tileDataBuf = Buffer.concat(dataChunks);

  const rootDirOffset = HEADER_SIZE;
  const metadataOffset = rootDirOffset + rootDirBuf.length;
  const leafDirOffset = metadataOffset + metadataBuf.length;
  const leafDirLength = leafDirBuf.length;
  const tileDataOffset = leafDirOffset + leafDirLength;

  const headerBuf = Buffer.alloc(HEADER_SIZE);
  headerBuf.write("PMTiles", 0, "ascii");
  headerBuf.writeUInt8(3, 7); // specVersion = 3

  const view = new DataView(headerBuf.buffer, headerBuf.byteOffset, headerBuf.byteLength);
  const setU64 = (off: number, val: number) => view.setBigUint64(off, BigInt(val), true);

  setU64(8, rootDirOffset);
  setU64(16, rootDirBuf.length);
  setU64(24, metadataOffset);
  setU64(32, metadataBuf.length);
  setU64(40, leafDirOffset);
  setU64(48, leafDirLength);
  setU64(56, tileDataOffset);
  setU64(64, tileDataBuf.length);
  setU64(72, entries.length); // numAddressedTiles
  setU64(80, entries.length); // numTileEntries
  setU64(88, entries.length); // numTileContents

  headerBuf.writeUInt8(1, 96); // clustered = true
  headerBuf.writeUInt8(internalCompression, 97);
  headerBuf.writeUInt8(tileCompression, 98);
  headerBuf.writeUInt8(tileType, 99);
  headerBuf.writeUInt8(options.minZoom, 100);
  headerBuf.writeUInt8(options.maxZoom, 101);

  const centerLon = options.centerLon ?? (options.minLon + options.maxLon) / 2;
  const centerLat = options.centerLat ?? (options.minLat + options.maxLat) / 2;
  const centerZoom = options.centerZoom ?? options.minZoom;

  view.setInt32(102, Math.round(options.minLon * 1e7), true);
  view.setInt32(106, Math.round(options.minLat * 1e7), true);
  view.setInt32(110, Math.round(options.maxLon * 1e7), true);
  view.setInt32(114, Math.round(options.maxLat * 1e7), true);
  headerBuf.writeUInt8(centerZoom, 118);
  view.setInt32(119, Math.round(centerLon * 1e7), true);
  view.setInt32(123, Math.round(centerLat * 1e7), true);

  return Buffer.concat([headerBuf, rootDirBuf, metadataBuf, leafDirBuf, tileDataBuf]);
}

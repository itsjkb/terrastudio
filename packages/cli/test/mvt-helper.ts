/**
 * Minimal spec-compliant Mapbox Vector Tile v2 protobuf encoder for M3 E2E tests
 * (zero binary tile fixtures committed to git).
 */

export type MvtGeomType = "Point" | "LineString" | "Polygon";

export interface MvtFeatureSpec {
  id: number;
  type: MvtGeomType;
  /** Coordinates in tile-local [0..4096] integer space (y grows downward). */
  coords: Array<[number, number]>;
  properties: Record<string, string | number>;
}

export interface MvtLayerSpec {
  name: string;
  extent?: number;
  features: MvtFeatureSpec[];
}

function writeVarint(out: number[], v: number): void {
  let n = v >>> 0;
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  out.push(n & 0x7f);
}

function writeSignedVarint(out: number[], v: number): void {
  // Protocol Buffers zigzag encoding for sint32
  const zz = ((v << 1) ^ (v >> 31)) >>> 0;
  writeVarint(out, zz);
}

function writeTag(out: number[], field: number, wireType: number): void {
  writeVarint(out, (field << 3) | wireType);
}

function writeBytesField(out: number[], field: number, bytes: Uint8Array | number[]): void {
  writeTag(out, field, 2);
  writeVarint(out, bytes.length);
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i]);
}

function writeStringField(out: number[], field: number, str: string): void {
  writeBytesField(out, field, Buffer.from(str, "utf8"));
}

function encodeGeometry(type: MvtGeomType, coords: Array<[number, number]>): number[] {
  const g: number[] = [];
  let cx = 0;
  let cy = 0;

  const move = (x: number, y: number) => {
    writeVarint(g, (1 & 0x7) | (1 << 3)); // MoveTo(1)
    writeSignedVarint(g, x - cx);
    writeSignedVarint(g, y - cy);
    cx = x;
    cy = y;
  };

  if (type === "Point") {
    for (const [x, y] of coords) move(x, y);
  } else if (type === "LineString") {
    move(coords[0][0], coords[0][1]);
    writeVarint(g, (2 & 0x7) | ((coords.length - 1) << 3)); // LineTo(count)
    for (let i = 1; i < coords.length; i++) {
      writeSignedVarint(g, coords[i][0] - cx);
      writeSignedVarint(g, coords[i][1] - cy);
      cx = coords[i][0];
      cy = coords[i][1];
    }
  } else if (type === "Polygon") {
    // Exterior ring: MoveTo first point, LineTo remaining distinct vertices, ClosePath
    move(coords[0][0], coords[0][1]);
    writeVarint(g, (2 & 0x7) | ((coords.length - 1) << 3));
    for (let i = 1; i < coords.length; i++) {
      writeSignedVarint(g, coords[i][0] - cx);
      writeSignedVarint(g, coords[i][1] - cy);
      cx = coords[i][0];
      cy = coords[i][1];
    }
    writeVarint(g, (7 & 0x7) | (1 << 3)); // ClosePath(1)
  }

  return g;
}

function encodeValue(val: string | number): number[] {
  const out: number[] = [];
  if (typeof val === "string") {
    writeStringField(out, 1, val);
  } else {
    writeTag(out, 4, 0); // int64
    writeVarint(out, val);
  }
  return out;
}

function encodeLayer(spec: MvtLayerSpec): number[] {
  const keys: string[] = [];
  const keyIndex = new Map<string, number>();
  const values: Array<string | number> = [];
  const valIndex = new Map<string, number>();

  const getKeyIdx = (k: string) => {
    let idx = keyIndex.get(k);
    if (idx === undefined) {
      idx = keys.length;
      keys.push(k);
      keyIndex.set(k, idx);
    }
    return idx;
  };

  const getValIdx = (v: string | number) => {
    const tag = `${typeof v}:${v}`;
    let idx = valIndex.get(tag);
    if (idx === undefined) {
      idx = values.length;
      values.push(v);
      valIndex.set(tag, idx);
    }
    return idx;
  };

  const encodedFeatures: number[][] = [];
  for (const feat of spec.features) {
    const fBytes: number[] = [];
    writeTag(fBytes, 1, 0); // id
    writeVarint(fBytes, feat.id);

    const tagsPacked: number[] = [];
    for (const [k, v] of Object.entries(feat.properties)) {
      writeVarint(tagsPacked, getKeyIdx(k));
      writeVarint(tagsPacked, getValIdx(v));
    }
    if (tagsPacked.length > 0) {
      writeBytesField(fBytes, 2, tagsPacked);
    }

    const geomTypeNum = feat.type === "Point" ? 1 : feat.type === "LineString" ? 2 : 3;
    writeTag(fBytes, 3, 0);
    writeVarint(fBytes, geomTypeNum);

    const geomPacked = encodeGeometry(feat.type, feat.coords);
    writeBytesField(fBytes, 4, geomPacked);

    encodedFeatures.push(fBytes);
  }

  const out: number[] = [];
  writeTag(out, 15, 0); // version = 2
  writeVarint(out, 2);
  writeStringField(out, 1, spec.name);
  for (const fb of encodedFeatures) writeBytesField(out, 2, fb);
  for (const k of keys) writeStringField(out, 3, k);
  for (const v of values) writeBytesField(out, 4, encodeValue(v));
  writeTag(out, 5, 0); // extent
  writeVarint(out, spec.extent ?? 4096);
  return out;
}

export function encodeMvtTile(layers: MvtLayerSpec[]): Uint8Array {
  const out: number[] = [];
  for (const layer of layers) {
    writeBytesField(out, 3, encodeLayer(layer));
  }
  return new Uint8Array(out);
}

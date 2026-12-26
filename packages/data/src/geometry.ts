import type { MultiPolygon, Polygon, Position } from "geojson";

/**
 * Ray-casting point-in-ring test. Returns true if point is strictly inside the ring.
 */
export function pointInRing(point: [number, number], ring: Position[]): boolean {
  const [px, py] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Point-in-polygon test accounting for interior holes.
 */
export function pointInPolygonRings(point: [number, number], rings: Position[][]): boolean {
  if (rings.length === 0) return false;
  if (!pointInRing(point, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(point, rings[i])) return false;
  }
  return true;
}

/**
 * Point-in-geometry test for Polygon or MultiPolygon.
 */
export function pointInGeometry(
  point: [number, number],
  geometry: Polygon | MultiPolygon,
): boolean {
  if (geometry.type === "Polygon") {
    return pointInPolygonRings(point, geometry.coordinates);
  }
  for (const poly of geometry.coordinates) {
    if (pointInPolygonRings(point, poly)) return true;
  }
  return false;
}

/**
 * Unsigned planar shoelace area of a linear ring.
 */
export function ringArea(ring: Position[]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(sum) / 2;
}

/**
 * Net planar area of a polygon (outer ring minus holes).
 */
export function polygonArea(rings: Position[][]): number {
  if (rings.length === 0) return 0;
  let area = ringArea(rings[0]);
  for (let i = 1; i < rings.length; i++) {
    area -= ringArea(rings[i]);
  }
  return Math.max(0, area);
}

/**
 * Planar area centroid of a linear ring. Falls back to vertex average if degenerate.
 */
export function ringCentroid(ring: Position[]): [number, number] {
  let signedArea2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const x0 = ring[j][0];
    const y0 = ring[j][1];
    const x1 = ring[i][0];
    const y1 = ring[i][1];
    const cross = x0 * y1 - x1 * y0;
    signedArea2 += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(signedArea2) < 1e-12) {
    let sx = 0;
    let sy = 0;
    for (const p of ring) {
      sx += p[0];
      sy += p[1];
    }
    return [sx / ring.length, sy / ring.length];
  }
  const factor = 1 / (3 * signedArea2);
  return [cx * factor, cy * factor];
}

/**
 * Return the largest polygon (by net planar area) of a Polygon or MultiPolygon.
 */
export function largestPolygon(geometry: Polygon | MultiPolygon): Position[][] {
  if (geometry.type === "Polygon") return geometry.coordinates;
  let best = geometry.coordinates[0];
  let bestArea = -1;
  for (const poly of geometry.coordinates) {
    const a = polygonArea(poly);
    if (a > bestArea) {
      bestArea = a;
      best = poly;
    }
  }
  return best;
}

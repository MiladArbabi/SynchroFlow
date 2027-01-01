// modules/shared/src/contracts/floor-space.ts
//
// Where locations fit on the floor: the one calculation for the editor and the server.
//
// - Two locations overlap when they share more than 0.05 m in BOTH directions.
// - Only bins take up space. Aisles and shelf areas may hold or cross them.
// - Inactive locations take no space (CA-12). They are checked again when they return.
// - Width and depth are the footprint as drawn; a turned location is stored with them turned.

import { DEFAULT_COMPONENT_FOOTPRINT } from '../ui/warehouseGeometry.js';

export type Floor = { x: number; y: number; width: number; depth: number };
export type FloorRect = { x: number; y: number; w: number; d: number };
export type FloorLocation = {
  location_code: string;
  type: string;
  position_x: number | string | null;
  position_y: number | string | null;
  width: number | string | null;
  depth: number | string | null;
};

const OVERLAP_TOLERANCE_MM = 50;
const EDGE_EPSILON = 1e-6;
/** Positions are saved with at most three decimals. */
export const toMillimetre = (metres: number) => Number(metres.toFixed(3));

/** Null without a position; a location without a saved size counts as drawn (1 x 0.8 m). */
export function zoneRect(zone: FloorLocation): FloorRect | null {
  if (zone.position_x == null || zone.position_y == null) return null;
  return { x: Number(zone.position_x), y: Number(zone.position_y),
    w: Number(zone.width ?? DEFAULT_COMPONENT_FOOTPRINT.width), d: Number(zone.depth ?? DEFAULT_COMPONENT_FOOTPRINT.depth) };
}

/** Shared floor area in mm², or 0 when the two do not overlap. Whole millimetres keep the limit exact. */
export function floorOverlap(a: FloorRect | null, b: FloorRect | null): number {
  if (!a || !b) return 0;
  const across = Math.round((Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * 1000);
  const down = Math.round((Math.min(a.y + a.d, b.y + b.d) - Math.max(a.y, b.y)) * 1000);
  return across > OVERLAP_TOLERANCE_MM && down > OVERLAP_TOLERANCE_MM ? across * down : 0;
}

/** Locations of the same kind share the floor: bins with bins, aisles with aisles. */
export function sameFloorSpace(a: string, b: string): boolean {
  return a === b && (a === 'bin' || a === 'lane');
}

const closestTo = (wanted: number) => (a: number, b: number) => Math.abs(a - wanted) - Math.abs(b - wanted) || b - a;

/**
 * The two positions (whole mm) nearest to a location along one axis that floorOverlap still
 * accepts. It decides itself: a location may stand between two millimetres.
 */
function besideMm(from: number, size: number, length: number): number[] {
  const accepted = (at: number) => floorOverlap({ x: at / 1000, y: 0, w: length, d: 1 }, { x: from, y: 0, w: size, d: 1 }) === 0;
  const after = Math.round((from + size) * 1000) - OVERLAP_TOLERANCE_MM;
  const before = Math.round((from - length) * 1000) + OVERLAP_TOLERANCE_MM;
  return [[after - 1, after, after + 1], [before + 1, before, before - 1]].flatMap(side => side.find(accepted) ?? []);
}

/**
 * The free position closest to `wanted`, or null when nothing fits. The closest
 * free spot always stands as near to a location as floorOverlap accepts, or keeps
 * a wanted coordinate, so only those need checking. Without a floor size there is
 * no outer limit. The same locations in any order give the same answer: of two
 * equally close places, the one with the larger coordinate is used. Positions and
 * distances are whole millimetres, so equally close is exact.
 */
export function nearestFreePosition(
  item: { type: string; w: number; d: number },
  wanted: { x: number; y: number },
  zones: readonly FloorLocation[],
  floor: Floor | null,
): { x: number; y: number } | null {
  const { w, d } = item;
  const first = (metres: number) => Math.ceil((metres - EDGE_EPSILON) * 1000), last = (metres: number) => Math.floor((metres + EDGE_EPSILON) * 1000);
  const min = { x: first(floor?.x ?? 0), y: first(floor?.y ?? 0) };
  const max = { x: floor ? last(floor.x + floor.width - w) : Infinity, y: floor ? last(floor.y + floor.depth - d) : Infinity };
  if (max.x < min.x || max.y < min.y) return null;
  const clamp = (metres: number, axis: 'x' | 'y') => Math.min(Math.max(Math.round(metres * 1000), min[axis]), max[axis]);
  const start = { x: clamp(wanted.x, 'x'), y: clamp(wanted.y, 'y') };
  const fits = (value: number, axis: 'x' | 'y') => value >= min[axis] && value <= max[axis];
  const taken = zones.flatMap(zone => {
    const rect = sameFloorSpace(item.type, zone.type) ? zoneRect(zone) : null;
    return rect ? [{ rect, rows: besideMm(rect.y, rect.d, d) }] : [];
  });

  const columns = [...new Set([start.x, ...taken.flatMap(({ rect }) => besideMm(rect.x, rect.w, w))])]
    .filter(x => fits(x, 'x'))
    .sort(closestTo(start.x));
  let best: { x: number; y: number } | null = null;
  let bestDistance = Infinity;
  for (const x of columns) {
    if ((x - start.x) ** 2 >= bestDistance) break;
    const inTheWay = taken.filter(({ rect }) => floorOverlap({ x: x / 1000, y: rect.y, w, d: rect.d }, rect) > 0);
    for (const y of [start.y, ...inTheWay.flatMap(({ rows }) => rows)].sort(closestTo(start.y))) {
      const distance = (x - start.x) ** 2 + (y - start.y) ** 2;
      if (distance >= bestDistance) break;
      if (!fits(y, 'y') || inTheWay.some(({ rect }) => floorOverlap({ x: x / 1000, y: y / 1000, w, d }, rect) > 0)) continue;
      best = { x: x / 1000, y: y / 1000 };
      bestDistance = distance;
    }
  }
  return best;
}

export type ReturningLocation = FloorLocation & {
  active?: boolean;
  /** Type of the location it is inside. */
  parent_type?: string | null;
};
export type ReturnPlacement = {
  location_code: string;
  /** with_parent: a position inside a rack or shelf, which never has a floor place of its own. */
  result: 'restored' | 'relocated' | 'unplaced' | 'with_parent';
  position_x?: number;
  position_y?: number;
};

/** A position inside a bin or shelf is part of it, not a separate object on the floor. */
export const isInsideStorage = (location: { type: string; parent_type?: string | null }) =>
  location.type === 'bin' && (location.parent_type === 'bin' || location.parent_type === 'shelf');

/**
 * CA-12: where locations go when they become active again. Each gets its saved
 * place if that is on the floor and free, else the closest free place, else
 * none. Saved places are given back first, so that one location that has to
 * move never takes the place of another that does not. In code order.
 */
export function returnPlacements(returning: readonly ReturningLocation[], others: readonly ReturningLocation[], floor: Floor | null): ReturnPlacement[] {
  const standing: FloorLocation[] = others.filter(other => other.active !== false && !isInsideStorage(other));
  const placements = new Map<string, ReturnPlacement>();
  const displaced: Array<{ location: ReturningLocation; rect: FloorRect }> = [];
  const inOrder = [...returning].sort((a, b) => (a.location_code < b.location_code ? -1 : 1));
  for (const location of inOrder) {
    const code = location.location_code, rect = zoneRect(location);
    if (isInsideStorage(location)) { placements.set(code, { location_code: code, result: 'with_parent' }); continue; }
    if (!rect) { placements.set(code, { location_code: code, result: 'unplaced' }); continue; }
    const onFloor = !floor || (rect.x >= floor.x - EDGE_EPSILON && rect.y >= floor.y - EDGE_EPSILON
      && rect.x + rect.w <= floor.x + floor.width + EDGE_EPSILON && rect.y + rect.d <= floor.y + floor.depth + EDGE_EPSILON);
    // Aisles may cross each other; only bins need free floor.
    const free = location.type !== 'bin' || !standing.some(other => other.type === 'bin' && floorOverlap(rect, zoneRect(other)) > 0);
    if (onFloor && free) { placements.set(code, { location_code: code, result: 'restored' }); standing.push(location); }
    else displaced.push({ location, rect });
  }
  for (const { location, rect } of displaced) {
    const code = location.location_code;
    const place = nearestFreePosition({ type: location.type, w: rect.w, d: rect.d }, rect, standing, floor);
    if (!place) { placements.set(code, { location_code: code, result: 'unplaced' }); continue; }
    placements.set(code, { location_code: code, result: 'relocated', position_x: place.x, position_y: place.y });
    standing.push({ ...location, position_x: place.x, position_y: place.y });
  }
  return inOrder.map(location => placements.get(location.location_code)!);
}

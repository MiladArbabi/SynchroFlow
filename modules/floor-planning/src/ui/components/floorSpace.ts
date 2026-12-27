// modules/floor-planning/src/ui/components/floorSpace.ts
//
// MAP-02 05 — where locations fit on the floor. The server decides
// (geometry.validation.ts); this mirrors its overlap rule so that the editor
// never offers a place the server would refuse. A parity test keeps them equal.
//
// - Two locations overlap when they share more than 0.05 m in BOTH directions.
// - Only bins take up space. Aisles and shelf areas may hold or cross them.
// - Inactive locations still stand on the floor and count.
// - A change may not create an overlap or enlarge one (shared floor area).

import { DEFAULT_COMPONENT_FOOTPRINT } from '@lasyncro/shared/ui';
import type { WarehouseZone } from '../pages/FloorPlanningModuleFT2.js';

export type Floor = { x: number; y: number; width: number; depth: number };
export type PlacedZone = Pick<WarehouseZone, 'location_code' | 'type' | 'position_x' | 'position_y' | 'width' | 'depth'>;
export type FloorRect = { x: number; y: number; w: number; d: number };

const OVERLAP_TOLERANCE_MM = 50;

const EDGE_EPSILON = 1e-6;
/** Positions are saved with at most three decimals. */
export const toMillimetre = (metres: number) => Number(metres.toFixed(3));

export const noRoomMessage = (name: string) => `No free space for ${name} on this floor. Move a location or make the floor larger.`;

/** Null without a position; a location without a saved size counts as drawn (1 x 0.8 m). */
export function zoneRect(zone: PlacedZone): FloorRect | null {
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
export function sameFloorSpace(a: PlacedZone['type'], b: PlacedZone['type']): boolean {
  return a === b && (a === 'bin' || a === 'lane');
}

/** Every overlapping pair once. Overlapping aisles are reported here but never refused. */
export function overlappingPairs(zones: readonly PlacedZone[]): Array<[string, string]> {
  const placed = zones
    .flatMap(zone => { const rect = zoneRect(zone); return rect && zone.type !== 'warehouse' ? [{ zone, rect }] : []; })
    .sort((a, b) => a.rect.x - b.rect.x);
  const pairs: Array<[string, string]> = [];
  placed.forEach((a, index) => {
    for (let next = index + 1; next < placed.length && placed[next].rect.x < a.rect.x + a.rect.w; next += 1) {
      const b = placed[next];
      if (sameFloorSpace(a.zone.type, b.zone.type) && floorOverlap(a.rect, b.rect) > 0) {
        pairs.push([a.zone.location_code, b.zone.location_code]);
      }
    }
  });
  return pairs;
}

export function zonesOutsideFloor(zones: readonly PlacedZone[], floor: Floor): string[] {
  return zones.filter(zone => {
    const rect = zone.type === 'warehouse' ? null : zoneRect(zone);
    return rect != null && (rect.x < floor.x - EDGE_EPSILON || rect.y < floor.y - EDGE_EPSILON
      || rect.x + rect.w > floor.x + floor.width + EDGE_EPSILON || rect.y + rect.d > floor.y + floor.depth + EDGE_EPSILON);
  }).map(zone => zone.location_code);
}

/** Bins that a changed bin would newly overlap, or overlap more than before. */
export function worsenedOverlapCodes(before: PlacedZone, after: PlacedZone, zones: readonly PlacedZone[]): string[] {
  if (after.type !== 'bin') return [];
  const from = zoneRect(before);
  const to = zoneRect(after);
  return zones.filter(zone => zone.type === 'bin' && zone.location_code !== after.location_code
    && floorOverlap(to, zoneRect(zone)) > floorOverlap(from, zoneRect(zone))).map(zone => zone.location_code);
}

/**
 * The free position closest to `wanted`, or null when nothing fits. The closest
 * free spot always touches an edge (of a location or the floor) or keeps a
 * wanted coordinate, so only those need checking. Without a floor size there is
 * no outer limit.
 */
export function nearestFreePosition(
  item: { type: PlacedZone['type']; w: number; d: number },
  wanted: { x: number; y: number },
  zones: readonly PlacedZone[],
  floor: Floor | null,
): { x: number; y: number } | null {
  const { w, d } = item;
  const min = { x: floor?.x ?? 0, y: floor?.y ?? 0 };
  const max = { x: floor ? floor.x + floor.width - w : Infinity, y: floor ? floor.y + floor.depth - d : Infinity };
  if (max.x < min.x - EDGE_EPSILON || max.y < min.y - EDGE_EPSILON) return null;
  const clamp = (value: number, axis: 'x' | 'y') => toMillimetre(Math.min(Math.max(value, min[axis]), Math.max(min[axis], max[axis])));
  const start = { x: clamp(wanted.x, 'x'), y: clamp(wanted.y, 'y') };
  const taken = zones.flatMap(zone => { const rect = sameFloorSpace(item.type, zone.type) ? zoneRect(zone) : null; return rect ? [rect] : []; });
  const fits = (value: number, axis: 'x' | 'y') => value >= min[axis] - EDGE_EPSILON && value <= max[axis] + EDGE_EPSILON;

  const columns = [...new Set([start.x, ...taken.flatMap(rect => [toMillimetre(rect.x + rect.w), toMillimetre(rect.x - w)])])]
    .filter(x => fits(x, 'x'))
    .sort((a, b) => Math.abs(a - start.x) - Math.abs(b - start.x));
  let best: { x: number; y: number } | null = null;
  let bestDistance = Infinity;
  for (const x of columns) {
    if (Math.abs(x - start.x) >= bestDistance) break;
    const inTheWay = taken.filter(rect => floorOverlap({ x, y: rect.y, w, d: rect.d }, rect) > 0);
    for (const y of [start.y, ...inTheWay.flatMap(rect => [toMillimetre(rect.y + rect.d), toMillimetre(rect.y - d)])]) {
      const distance = Math.hypot(x - start.x, y - start.y);
      if (distance >= bestDistance || !fits(y, 'y')) continue;
      if (inTheWay.some(rect => floorOverlap({ x, y, w, d }, rect) > 0)) continue;
      best = { x, y };
      bestDistance = distance;
    }
  }
  return best;
}

/** Counts how many ranges cover each index; answers which uncovered index is closest to another. */
class CoverageTree {
  private readonly length: number;
  private readonly size: number;
  private readonly least: Int32Array;
  private readonly added: Int32Array;

  constructor(length: number) {
    this.length = length;
    this.size = 2 ** Math.ceil(Math.log2(Math.max(1, length)));
    this.least = new Int32Array(this.size * 2);
    this.added = new Int32Array(this.size * 2);
    // Padding is never free.
    for (let index = length; index < this.size; index += 1) this.add(index, index, 1);
  }

  add(from: number, to: number, amount: number, node = 1, low = 0, high = this.size - 1): void {
    if (from > high || to < low) return;
    if (from <= low && high <= to) { this.added[node] += amount; this.least[node] += amount; return; }
    const middle = (low + high) >> 1;
    this.add(from, to, amount, node * 2, low, middle);
    this.add(from, to, amount, node * 2 + 1, middle + 1, high);
    this.least[node] = Math.min(this.least[node * 2], this.least[node * 2 + 1]) + this.added[node];
  }

  /** The first free index at or after `start` (step 1), or at or before it (step -1); -1 when there is none. */
  free(start: number, step: 1 | -1, node = 1, low = 0, high = this.size - 1): number {
    if (this.least[node] > 0 || (step === 1 ? high < start : low > start)) return -1;
    if (low === high) return low < this.length ? low : -1;
    const middle = (low + high) >> 1;
    const left = () => this.free(start, step, node * 2, low, middle);
    const right = () => this.free(start, step, node * 2 + 1, middle + 1, high);
    const first = step === 1 ? left() : right();
    return first !== -1 ? first : step === 1 ? right() : left();
  }
}

/** Index of the first value that is not below `limit` (or, with `after`, the first one above it). */
function firstIndex(sorted: readonly number[], limit: number, after = false): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (after ? sorted[middle] <= limit : sorted[middle] < limit) low = middle + 1; else high = middle;
  }
  return low;
}

/**
 * MAP-02 D1 — how far to move several locations together so that all of them
 * stand free, as close to `wanted` as possible, or null when there is no such
 * place. Like nearestFreePosition it checks exact edges only, in whole
 * millimetres: the closest free place always lets one location touch an edge,
 * or keeps a wanted coordinate, in each direction. So no gap is too narrow to find.
 */
export function nearestFreeOffset(
  items: ReadonlyArray<{ type: PlacedZone['type']; rect: FloorRect }>,
  wanted: { x: number; y: number },
  zones: readonly PlacedZone[],
  floor: Floor | null,
): { x: number; y: number } | null {
  const mm = (metres: number) => Math.round(metres * 1000);
  const inMm = (rect: FloorRect): FloorRect => ({ x: mm(rect.x), y: mm(rect.y), w: mm(rect.w), d: mm(rect.d) });
  const moving = items.map(item => ({ type: item.type, rect: inMm(item.rect) }));
  if (moving.length === 0) return null;

  const limits = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
  for (const { rect } of moving) {
    limits.left = Math.max(limits.left, mm(floor?.x ?? 0) - rect.x);
    limits.top = Math.max(limits.top, mm(floor?.y ?? 0) - rect.y);
    if (!floor) continue;
    limits.right = Math.min(limits.right, mm(floor.x + floor.width) - rect.x - rect.w);
    limits.bottom = Math.min(limits.bottom, mm(floor.y + floor.depth) - rect.y - rect.d);
  }
  if (limits.right < limits.left || limits.bottom < limits.top) return null;
  const start = { x: Math.min(Math.max(mm(wanted.x), limits.left), limits.right), y: Math.min(Math.max(mm(wanted.y), limits.top), limits.bottom) };

  // Per moving and standing location: the moves (exclusive) that would make them touch or overlap.
  const blocked: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
  for (const zone of zones) {
    const placed = zoneRect(zone);
    if (!placed) continue;
    const standing = inMm(placed);
    for (const { type, rect } of moving) {
      if (!sameFloorSpace(type, zone.type)) continue;
      // Sharing at most the tolerance is allowed, so something that thin never blocks.
      if (Math.min(rect.w, standing.w, rect.d, standing.d) <= OVERLAP_TOLERANCE_MM) continue;
      const box = { x0: standing.x - rect.x - rect.w, x1: standing.x + standing.w - rect.x,
        y0: standing.y - rect.y - rect.d, y1: standing.y + standing.d - rect.y };
      if (box.x1 >= limits.left && box.x0 <= limits.right && box.y1 >= limits.top && box.y0 <= limits.bottom) blocked.push(box);
    }
  }

  const candidates = (values: number[], min: number, max: number) =>
    [...new Set([...values, min, max])].filter(value => Number.isFinite(value) && value >= min && value <= max).sort((a, b) => a - b);
  const columns = candidates([start.x, ...blocked.flatMap(box => [box.x0, box.x1])], limits.left, limits.right);
  const rows = candidates([start.y, ...blocked.flatMap(box => [box.y0, box.y1])], limits.top, limits.bottom);

  // Walk the columns left to right and keep track of which rows are blocked in each.
  const covering = new CoverageTree(rows.length);
  const changes: Array<Array<{ from: number; to: number; amount: number }>> = columns.map(() => []);
  for (const box of blocked) {
    const firstColumn = firstIndex(columns, box.x0 + OVERLAP_TOLERANCE_MM, true);
    const endColumn = firstIndex(columns, box.x1 - OVERLAP_TOLERANCE_MM);
    const from = firstIndex(rows, box.y0 + OVERLAP_TOLERANCE_MM, true);
    const to = firstIndex(rows, box.y1 - OVERLAP_TOLERANCE_MM) - 1;
    if (firstColumn >= endColumn || from > to) continue;
    changes[firstColumn].push({ from, to, amount: 1 });
    if (endColumn < columns.length) changes[endColumn].push({ from, to, amount: -1 });
  }
  const startRow = firstIndex(rows, start.y);
  let best: { x: number; y: number } | null = null;
  let bestDistance = Infinity;
  columns.forEach((x, index) => {
    for (const { from, to, amount } of changes[index]) covering.add(from, to, amount);
    if (Math.abs(x - start.x) >= bestDistance) return;
    for (const row of [covering.free(startRow, 1), covering.free(startRow, -1)]) {
      if (row === -1) continue;
      const distance = Math.hypot(x - start.x, rows[row] - start.y);
      if (distance < bestDistance) { best = { x: x / 1000, y: rows[row] / 1000 }; bestDistance = distance; }
    }
  });
  return best;
}

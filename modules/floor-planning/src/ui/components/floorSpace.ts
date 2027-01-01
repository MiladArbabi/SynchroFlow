// modules/floor-planning/src/ui/components/floorSpace.ts
//
// MAP-02 05 — where locations fit on the floor. The calculation itself is shared
// with the server (@lasyncro/shared, floor-space.ts); this adds what only the
// editor needs: health of the whole plan, and moving several locations together.

import {
  floorOverlap, sameFloorSpace, zoneRect, type Floor, type FloorRect,
} from '@lasyncro/shared';
import type { WarehouseZone } from '../pages/FloorPlanningModuleFT2.js';

export { floorOverlap, nearestFreePosition, sameFloorSpace, toMillimetre, zoneRect, type Floor, type FloorRect } from '@lasyncro/shared';
export type PlacedZone = Pick<WarehouseZone, 'location_code' | 'type' | 'position_x' | 'position_y' | 'width' | 'depth'>;

const OVERLAP_TOLERANCE_MM = 50;
const EDGE_EPSILON = 1e-6;

export const noRoomMessage = (name: string) => `No free space for ${name} on this floor. Move a location or make the floor larger.`;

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

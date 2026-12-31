// modules/floor-planning/src/ui/components/precision.ts
//
// MAP-02 M03 — snapping, nudging, alignment, distribution and rotation in the
// 2D plan. Calculations only, in metres; the editor draws and saves. Whole
// millimetres keep repeated steps exact. The server has the last word on overlaps.

import { hasAccessSpace } from '@lasyncro/shared';
import type { WarehouseZone } from '../pages/FloorPlanningModuleFT2.js';
import { floorOverlap, sameFloorSpace, toMillimetre, zoneRect, zonesOutsideFloor, type Floor, type FloorRect, type PlacedZone } from './floorSpace.js';

export const GRID_SPACINGS = [0.1, 0.25, 0.5, 1] as const;
export type PrecisionSettings = { showGrid: boolean; gridSpacing: number; snapToGrid: boolean; snapToObjects: boolean };
export const DEFAULT_PRECISION: PrecisionSettings = { showGrid: true, gridSpacing: 0.1, snapToGrid: true, snapToObjects: true };

/** Closer lines would read as a grey area. */
const MIN_LINE_GAP_PX = 8;
const FREE_STEP = 0.01;
const TOLERANCE_MM = 50;
const mm = (metres: number) => Math.round(metres * 1000);

export type Position = { x: number; y: number };
export type Moves = Map<string, Position>;
export type ArrangeAction = 'left' | 'right' | 'top' | 'bottom' | 'horizontal' | 'vertical';

/** 03.2b, 03.2d: onto the grid, or free to a centimetre. */
export function snapToStep(value: number, settings: PrecisionSettings): number {
  const step = settings.snapToGrid ? settings.gridSpacing : FREE_STEP;
  return toMillimetre(Math.round(value / step) * step);
}

/** 03.3: which lines are drawn at this scale. The chosen spacing itself never changes. */
export function gridLineSteps(settings: PrecisionSettings, pixelsPerMetre: number): { fine: number | null; strong: number } | null {
  if (!settings.showGrid || !(pixelsPerMetre > 0)) return null;
  const strong = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(step => step * pixelsPerMetre >= MIN_LINE_GAP_PX) ?? 1000;
  return { strong, fine: settings.gridSpacing < 1 && settings.gridSpacing * pixelsPerMetre >= MIN_LINE_GAP_PX ? settings.gridSpacing : null };
}

/** 03.2c: per axis, the closest edge or centre of another location within `tolerance`; null where nothing is close. */
export function snapToObjects(rect: FloorRect, others: readonly FloorRect[], tolerance: number): Record<'x' | 'y', { at: number; guide: number } | null> {
  const axis = (start: number, size: number, targets: Array<[number, number]>) => {
    let best: { at: number; guide: number } | null = null, distance = tolerance;
    for (const [from, length] of targets) {
      for (const [edge, target] of [[start, from], [start, from + length], [start + size, from], [start + size, from + length], [start + size / 2, from + length / 2]]) {
        const gap = Math.abs(edge - target);
        if (gap < distance) { distance = gap; best = { at: toMillimetre(start + target - edge), guide: target }; }
      }
    }
    return best;
  };
  return { x: axis(rect.x, rect.w, others.map(o => [o.x, o.w])), y: axis(rect.y, rect.d, others.map(o => [o.y, o.d])) };
}

/** The smallest rectangle around all of them. */
export function boundsOf(rects: readonly FloorRect[]): FloorRect {
  const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y));
  return { x, y, w: toMillimetre(Math.max(...rects.map(r => r.x + r.w)) - x), d: toMillimetre(Math.max(...rects.map(r => r.y + r.d)) - y) };
}

/**
 * 01.2: how far a selection can move along one axis, up to `distance`: to the
 * first bin in its way or to the edge of the floor. A step never jumps over a bin.
 */
export function limitStep(selected: readonly PlacedZone[], zones: readonly PlacedZone[], axis: 'x' | 'y', distance: number, floor: Floor | null): number {
  const direction = Math.sign(distance), codes = new Set(selected.map(zone => zone.location_code));
  let room = Math.abs(mm(distance));
  const [size, cross, crossSize] = axis === 'x' ? ['w', 'y', 'd'] as const : ['d', 'x', 'w'] as const;
  const from = axis === 'x' ? floor?.x ?? 0 : floor?.y ?? 0;
  const to = floor ? from + (axis === 'x' ? floor.width : floor.depth) : Infinity;
  for (const zone of selected) {
    const rect = zoneRect(zone);
    if (!rect) return 0;
    const low = mm(rect[axis]), high = low + mm(rect[size]);
    room = Math.min(room, Math.max(0, direction > 0 ? (floor ? mm(to) - high : Infinity) : low - mm(from)));
    if (zone.type !== 'bin') continue;
    for (const other of zones) {
      const blocker = other.type === 'bin' && !codes.has(other.location_code) ? zoneRect(other) : null;
      if (!blocker) continue;
      const beside = Math.min(mm(rect[cross]) + mm(rect[crossSize]), mm(blocker[cross]) + mm(blocker[crossSize])) - Math.max(mm(rect[cross]), mm(blocker[cross]));
      if (beside <= TOLERANCE_MM) continue;
      const gap = direction > 0 ? mm(blocker[axis]) - high : low - mm(blocker[axis]) - mm(blocker[size]);
      // An existing overlap may be left, never enlarged.
      const ahead = direction > 0 ? mm(blocker[axis]) + mm(blocker[size]) / 2 > (low + high) / 2 : mm(blocker[axis]) + mm(blocker[size]) / 2 < (low + high) / 2;
      if (ahead) room = Math.min(room, Math.max(0, gap));
    }
  }
  return room === 0 ? 0 : direction * room / 1000;
}

type LinkedZone = PlacedZone & Pick<WarehouseZone, 'parent_location_code' | 'layout_group_code'>;
type Unit = { members: LinkedZone[]; rect: FloorRect };
export type ArrangePlan = { moves: Moves } | { reason: string };

/** S3-1: what a location moves with on the plan. Its own group decides; without one, its operational parent does. */
const movesWith = (zone: LinkedZone) => zone.layout_group_code == null ? zone.parent_location_code
  : zone.layout_group_code === zone.location_code ? null : zone.layout_group_code;
/** The aisle a location moves with, or null. `inherited` leaves its own group out. */
export function aisleOf(zone: LinkedZone, byCode: ReadonlyMap<string, LinkedZone>, inherited = false): string | null {
  const seen = new Set<string>();
  for (let at: LinkedZone | undefined = zone, next: string | null; at && !seen.has(at.location_code); at = byCode.get(next ?? '')) {
    if (at.type === 'lane') return at.location_code;
    seen.add(at.location_code);
    next = inherited && at === zone ? at.parent_location_code : movesWith(at);
  }
  return null;
}

/**
 * 03.4c: what moves as one piece. A selected aisle or rack takes every location with it that is
 * saved as part of it or grouped with it, selected or not, and each only once. A location that only stands inside it is not part of it.
 */
function unitsOf(selected: readonly LinkedZone[], zones: readonly LinkedZone[]): Unit[] {
  const byCode = new Map(zones.map(zone => [zone.location_code, zone])), chosen = new Set(selected.map(zone => zone.location_code));
  const members = new Map<string, LinkedZone[]>();
  for (const zone of zones) {
    if (zone.type === 'warehouse' || !zoneRect(zone)) continue;
    let owner: string | null = null;
    const seen = new Set<string>();
    for (let at: LinkedZone | undefined = zone; at && at.type !== 'warehouse' && !seen.has(at.location_code); at = byCode.get(movesWith(at) ?? '')) {
      seen.add(at.location_code);
      if (chosen.has(at.location_code)) owner = at.location_code;
    }
    if (owner) members.set(owner, [...(members.get(owner) ?? []), zone]);
  }
  return [...members.values()].map(list => ({ members: list, rect: boundsOf(list.map(zone => zoneRect(zone)!)) }));
}

const SIZE = { x: 'w', y: 'd' } as const;
const shared = (a: FloorRect, b: FloorRect, axis: 'x' | 'y') =>
  Math.min(mm(a[axis]) + mm(a[SIZE[axis]]), mm(b[axis]) + mm(b[SIZE[axis]])) - Math.max(mm(a[axis]), mm(b[axis]));
/** Two pieces that cannot get the same position on the other axis: they would stand on each other. */
const collide = (a: Unit, b: Unit, axis: 'x' | 'y') => a.members.some(one => b.members.some(two =>
  sameFloorSpace(one.type, two.type) && shared(zoneRect(one)!, zoneRect(two)!, axis) > TOLERANCE_MM));
const anyPair = (units: readonly Unit[], test: (a: Unit, b: Unit) => boolean) => units.some((a, index) => units.slice(index + 1).some(b => test(a, b)));

/**
 * 03.4b: columns (`x`) or rows (`y`), in order. Two pieces are in the same one when they share more than
 * half of the narrower one. Null when a piece would fit in two of them: then there is no single answer.
 */
function linesOf(units: readonly Unit[], axis: 'x' | 'y'): Unit[][] | null {
  const from = units.map(unit => mm(unit.rect[axis])), size = units.map(unit => mm(unit.rect[SIZE[axis]]));
  const both = (a: number, b: number) => Math.min(from[a] + size[a], from[b] + size[b]) - Math.max(from[a], from[b]);
  const half = groupedBy(units, (a, b) => both(a, b) * 2 > Math.min(size[a], size[b]));
  // P2-3: a staggered row shares less than half. It is still one row when its pieces share nothing with any other row.
  const loose = groupedBy(units, (a, b) => both(a, b) > TOLERANCE_MM);
  return loose && loose.length > 1 && loose.length < (half?.length ?? Infinity) ? loose : half;
}
/** Groups in which every two are alike and that are like nothing outside them; null when there are none. */
function groupedBy(units: readonly Unit[], alike: (a: number, b: number) => boolean): Unit[][] | null {
  const all = units.map((_, index) => index), near = all.map(a => all.filter(b => a === b || alike(a, b)));
  // One group when everyone in it has the same neighbours as its first.
  if (near.some(list => { const first = near[list[0]]; return first.length !== list.length || list.some((at, index) => at !== first[index]); })) return null;
  return near.filter((list, index) => list[0] === index).map(list => list.map(index => units[index]));
}

/**
 * 03.4: the new positions, or why there is no safe or single answer. Conventional where every piece can
 * reach the same edge; otherwise each column or row gets its own edge and the arrangement stays. All
 * pieces stay within the outer edges of the selection, so none can leave the floor.
 */
export function planArrange(selected: readonly LinkedZone[], zones: readonly LinkedZone[], action: ArrangeAction): ArrangePlan {
  const units = unitsOf(selected, zones), distribute = action === 'horizontal' || action === 'vertical';
  const axis = action === 'left' || action === 'right' || action === 'horizontal' ? 'x' as const : 'y' as const;
  const cross = axis === 'x' ? 'y' as const : 'x' as const, size = SIZE[axis];
  if (units.length < 2) return { reason: 'This is one group. Select another group to line it up with.' };
  const unlinked = units.some(unit => unit.members.some(zone => zone.type === 'lane')) && units.some(unit => unit.members.every(zone => zone.type === 'bin'));
  const unclear = { reason: unlinked ? 'Some of these locations are not linked to an aisle. Select only aisles or only stock locations.'
    : `${distribute ? '' : 'Some would overlap. '}The rows and columns are not clear. Select one row or one column.` };
  const goal = new Map<Unit, number>();

  if (!distribute) {
    let groups: Unit[][] | null = [units];
    if (anyPair(units, (a, b) => collide(a, b, cross))) {
      const rows = linesOf(units, cross);
      groups = linesOf(units, axis);
      if (!groups || !rows) return unclear;
      if (rows.length === 1) {
        return { reason: axis === 'x' ? 'These stand side by side and would overlap. Use Align top or Align bottom.'
          : 'These stand one above the other and would overlap. Use Align left or Align right.' };
      }
      if (groups.every(group => group.length === 1) || groups.some(group => anyPair(group, (a, b) => collide(a, b, cross)))) return unclear;
    }
    for (const group of groups) {
      const all = boundsOf(group.map(unit => unit.rect));
      for (const unit of group) goal.set(unit, action === 'left' || action === 'top' ? mm(all[axis]) : mm(all[axis]) + mm(all[size]) - mm(unit.rect[size]));
    }
  } else {
    if (units.length < 3) return { reason: 'Select three or more to make the space between them equal.' };
    let rows: Unit[][] | null = [units];
    const columns = linesOf(units, axis);
    if (!columns) return unclear;
    if (columns.length === 1) return { reason: axis === 'x' ? 'These stand one above the other. Use Distribute vertically.' : 'These stand side by side. Use Distribute horizontally.' };
    if (columns.length < units.length) {
      rows = linesOf(units, cross);
      if (!rows) return unclear;
      if (columns.length < 3) return { reason: `Select three or more ${axis === 'x' ? 'columns' : 'rows'} to make the space between them equal.` };
      // Every row needs a piece in every column, otherwise spacing one row would break the columns.
      if (rows.some(row => row.length !== columns.length)) return unclear;
    }
    for (const row of rows) {
      const line = [...row].sort((a, b) => (a.rect[axis] + a.rect[size] / 2) - (b.rect[axis] + b.rect[size] / 2));
      const first = line[0].rect, last = line[line.length - 1].rect, between = line.slice(1, -1);
      const free = mm(last[axis]) - mm(first[axis]) - mm(first[size]) - between.reduce((sum, unit) => sum + mm(unit.rect[size]), 0);
      if (free < 0) return { reason: 'There is not enough room between the outer two.' };
      let taken = mm(first[axis]) + mm(first[size]);
      between.forEach((unit, index) => {
        goal.set(unit, taken + Math.round(free * (index + 1) / (line.length - 1)));
        taken += mm(unit.rect[size]);
      });
    }
  }

  const moves: Moves = new Map();
  for (const unit of units) {
    const by = (goal.get(unit) ?? mm(unit.rect[axis])) - mm(unit.rect[axis]);
    for (const zone of unit.members) {
      const rect = zoneRect(zone)!;
      moves.set(zone.location_code, { x: rect.x, y: rect.y, ...(by ? { [axis]: (mm(rect[axis]) + by) / 1000 } : {}) });
    }
  }
  const codes = overlapsAfter(moves, zones);
  if (codes.length) return { reason: `${codes.slice(0, 3).join(', ')}${codes.length > 3 ? ` and ${codes.length - 3} more` : ''} would overlap.` };
  return { moves };
}

/** P2-2b: these codes and every placed location that is saved as part of one of them. Standing inside an aisle is not a link. */
export function withLinked(codes: Iterable<string>, zones: readonly LinkedZone[]): string[] {
  const chosen = new Set(codes);
  return [...new Set([...chosen, ...unitsOf(zones.filter(zone => chosen.has(zone.location_code)), zones).flatMap(unit => unit.members.map(zone => zone.location_code))])];
}

/** P2-4: the lines along which pieces follow each other in one direction, or why there is no single answer. */
function spacingLines(units: readonly Unit[], axis: 'x' | 'y'): Unit[][] | { reason: string } {
  if (units.length < 2) return { reason: 'Select two or more groups.' };
  const columns = linesOf(units, axis), unclear = { reason: 'The rows and columns are not clear. Select one row or one column.' };
  if (!columns) return unclear;
  if (columns.length === 1) return { reason: axis === 'x' ? 'These stand one above the other.' : 'These stand side by side.' };
  const lines = columns.length === units.length ? [[...units]] : linesOf(units, axis === 'x' ? 'y' : 'x');
  if (!lines || lines.every(line => line.length < 2)) return unclear;
  return lines.map(line => line.sort((a, b) => mm(a.rect[axis]) - mm(b.rect[axis])));
}

/** The space between the edges of neighbours, in metres: one number, 'mixed', or why it cannot be given. */
export function measureGap(selected: readonly LinkedZone[], zones: readonly LinkedZone[], axis: 'x' | 'y'): { gap: number | 'mixed' } | { reason: string } {
  const lines = spacingLines(unitsOf(selected, zones), axis);
  if ('reason' in lines) return lines;
  const gaps = new Set(lines.flatMap(line => line.slice(1).map((unit, index) => mm(unit.rect[axis]) - mm(line[index].rect[axis]) - mm(line[index].rect[SIZE[axis]]))));
  return { gap: gaps.size === 1 ? [...gaps][0] / 1000 : 'mixed' };
}

/** The same space between all neighbours. The first of every line stays; linked locations move along. */
export function planGap(selected: readonly LinkedZone[], zones: readonly LinkedZone[], axis: 'x' | 'y', gap: number, floor: Floor | null): ArrangePlan {
  const units = unitsOf(selected, zones), lines = spacingLines(units, axis);
  if ('reason' in lines) return lines;
  const moves: Moves = new Map(), after: Unit[] = [], before = linesOf(units, axis);
  for (const line of lines) {
    let next = mm(line[0].rect[axis]);
    for (const unit of line) {
      const by = next - mm(unit.rect[axis]);
      for (const zone of unit.members) {
        const rect = zoneRect(zone)!;
        moves.set(zone.location_code, { x: rect.x, y: rect.y, ...(by ? { [axis]: (mm(rect[axis]) + by) / 1000 } : {}) });
      }
      after.push({ members: unit.members, rect: { ...unit.rect, [axis]: next / 1000 } });
      next += mm(unit.rect[SIZE[axis]]) + mm(gap);
    }
  }
  const names = (lists: Unit[][] | null) => JSON.stringify(lists?.map(list => list.map(unit => unit.members[0].location_code).sort()).sort());
  if (lines.length > 1 && names(linesOf(after, axis)) !== names(before)) return { reason: `This would break the ${axis === 'x' ? 'columns' : 'rows'}. Select one ${axis === 'x' ? 'row' : 'column'}.` };
  const moved = zones.filter(zone => moves.has(zone.location_code)).map(zone => { const at = moves.get(zone.location_code)!; return { ...zone, position_x: at.x, position_y: at.y }; });
  if (floor) {
    const already = new Set(zonesOutsideFloor(zones, floor));
    if (zonesOutsideFloor(moved, floor).some(code => !already.has(code))) return { reason: 'There is not enough floor for this gap.' };
  }
  const codes = overlapsAfter(moves, zones);
  if (codes.length) return { reason: `${codes.slice(0, 3).join(', ')}${codes.length > 3 ? ` and ${codes.length - 3} more` : ''} would overlap.` };
  return { moves };
}

/** Locations that would overlap, or overlap more than before, after these moves. */
export function overlapsAfter(moves: Moves, zones: readonly PlacedZone[]): string[] {
  const placed = zones.flatMap(zone => {
    const before = zoneRect(zone), move = moves.get(zone.location_code);
    return before ? [{ zone, before, after: move ? { ...before, ...move } : before, moved: !!move }] : [];
  });
  const codes = new Set<string>();
  placed.forEach((a, index) => {
    for (let next = index + 1; next < placed.length; next += 1) {
      const b = placed[next];
      if ((!a.moved && !b.moved) || !sameFloorSpace(a.zone.type, b.zone.type)) continue;
      const now = floorOverlap(a.after, b.after);
      if (now > 0 && now > floorOverlap(a.before, b.before)) codes.add(a.zone.location_code).add(b.zone.location_code);
    }
  });
  return [...codes];
}

export type Delta = { dx: number; dy: number };
/**
 * S2-3: where held locations can stand. `raw` is exactly under the pointer, `target` is after snapping. When the target
 * overlaps something, the nearest free place against it counts, but only within `limit` metres of the pointer or as far
 * as snapping itself had moved it. Null when there is none: then the drop has no room. What lies between the start and
 * the pointer does not matter, and an overlap that was there before may stay or shrink.
 */
export function freeDelta(moving: ReadonlyArray<{ type: PlacedZone['type']; rect: FloorRect }>, others: ReadonlyArray<{ type: PlacedZone['type']; rect: FloorRect }>,
  raw: Delta, target: Delta, limit: number, onFloor: (delta: Delta) => boolean): Delta | null {
  const reach = { x: Math.max(limit, Math.abs(target.dx - raw.dx)), y: Math.max(limit, Math.abs(target.dy - raw.dy)) };
  const at = (rect: FloorRect, delta: Delta) => ({ ...rect, x: rect.x + delta.dx, y: rect.y + delta.dy });
  const pairs = moving.filter(item => item.type === 'bin').flatMap(({ rect }) => {
    const near = at(rect, raw), wide = { x: near.x - reach.x, y: near.y - reach.y, w: near.w + reach.x * 2, d: near.d + reach.y * 2 };
    return others.filter(other => other.type === 'bin' && floorOverlap(wide, other.rect) > 0).map(other => ({ rect, other: other.rect, before: floorOverlap(rect, other.rect) }));
  });
  const free = (delta: Delta) => onFloor(delta) && pairs.every(({ rect, other, before }) => floorOverlap(at(rect, delta), other) <= before);
  if (free(target)) return target;
  const within = (values: number[], from: number, most: number) => [...new Set(values.map(toMillimetre))].filter(value => Math.abs(value - from) <= most + 1e-9);
  const across = within([target.dx, ...pairs.flatMap(({ rect, other }) => [other.x - rect.w - rect.x, other.x + other.w - rect.x])], raw.dx, reach.x);
  const down = within([target.dy, ...pairs.flatMap(({ rect, other }) => [other.y - rect.d - rect.y, other.y + other.d - rect.y])], raw.dy, reach.y);
  const far = (delta: Delta) => Math.hypot(delta.dx - target.dx, delta.dy - target.dy);
  return across.flatMap(dx => down.map(dy => ({ dx, dy }))).sort((a, b) => far(a) - far(b)).find(free) ?? null;
}

const NEXT_SIDE = { north: 'east', east: 'south', south: 'west', west: 'north' } as const;

/**
 * 03.5, 03.6: a quarter turn clockwise around the centre. A half millimetre is
 * always cut off towards zero, so turning back lands on the same position.
 * P5-2: the front turns with a rack that has access space.
 */
export function rotateQuarter(zone: PlacedZone & Pick<WarehouseZone, 'dock_face' | 'orientation' | 'access_front_m' | 'access_rear_m'>) {
  const rect = zoneRect(zone);
  if (!rect) return null;
  const shift = Math.trunc((mm(rect.w) - mm(rect.d)) / 2);
  const face = zone.dock_face;
  return {
    position_x: (mm(rect.x) + shift) / 1000, position_y: (mm(rect.y) - shift) / 1000, width: rect.d, depth: rect.w,
    ...(face && face !== 'none' ? { dock_face: NEXT_SIDE[face] } : {}),
    ...(hasAccessSpace(zone) ? { orientation: (Number(zone.orientation ?? 0) + 90) % 360 } : {}),
  };
}

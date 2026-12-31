// modules/shared/src/contracts/access-space.ts
//
// MAP-05 Package 5: space a merchant wants free in front of and behind a rack.
//
// - Only what the merchant entered counts. There is no assumed size.
// - It is drawn and it can warn. Overlap, placement, snapping and stock never read it.
// - The front is the side `orientation` names: 0 north, 90 east, 180 south, 270 west. North is up on the plan.

import { toMillimetre, zoneRect, type Floor, type FloorLocation, type FloorRect } from './floor-space.js';
import { RACK_LEVEL_EXCLUDED_ZONE_TYPES } from './rack-levels.js';

export type AccessLocation = FloorLocation & {
  zone_type?: string | null;
  active?: boolean;
  rack_level?: number | null;
  parent_location_code?: string | null;
  orientation?: number | string | null;
  access_front_m?: number | string | null;
  access_rear_m?: number | string | null;
};
export type AccessSide = 'front' | 'rear';
export type AccessArea = { code: string; side: AccessSide; rect: FloorRect };
/** Closed outlines in metres; a hole runs the other way round. */
export type AccessLoop = Array<[number, number]>;
export type AccessState = 'attention' | 'action' | 'progress';
export type AccessRegion = { codes: string[]; state: AccessState | undefined; loops: AccessLoop[] };
export type AccessWarning = { side: AccessSide; wanted: number; free: number; blockedBy: string[]; edge: boolean };

type Compass = 'north' | 'east' | 'south' | 'west';
const COMPASS: readonly Compass[] = ['north', 'east', 'south', 'west'];
const OPPOSITE: Record<Compass, Compass> = { north: 'south', south: 'north', east: 'west', west: 'east' };
const size = (value: number | string | null | undefined) => { const n = value == null ? 0 : Number(value); return Number.isFinite(n) && n > 0 ? n : 0; };

/** Storage racks only: not stations, aisles or shelf positions. `parentType` is the type of the location it is inside of. */
export function accessSpaceOffered(zone: { type: string; zone_type?: string | null; rack_level?: number | null }, parentType?: string | null): boolean {
  return zone.type === 'bin' && zone.rack_level == null && !RACK_LEVEL_EXCLUDED_ZONE_TYPES.has(zone.zone_type ?? '')
    && parentType !== 'bin' && parentType !== 'shelf';
}
export const hasAccessSpace = (zone: Pick<AccessLocation, 'access_front_m' | 'access_rear_m'>) => size(zone.access_front_m) > 0 || size(zone.access_rear_m) > 0;
export const frontSide = (zone: Pick<AccessLocation, 'orientation'>): Compass => COMPASS[((Math.round(Number(zone.orientation ?? 0) / 90) % 4) + 4) % 4];

function wantedOf(zone: AccessLocation): Array<{ side: AccessSide; to: Compass; wanted: number }> {
  const front = frontSide(zone);
  return ([['front', front, zone.access_front_m], ['rear', OPPOSITE[front], zone.access_rear_m]] as const)
    .flatMap(([side, to, value]) => size(value) > 0 ? [{ side, to, wanted: size(value) }] : []);
}
function beside(r: FloorRect, to: Compass, depth: number): FloorRect {
  if (to === 'north') return { x: r.x, y: r.y - depth, w: r.w, d: depth };
  if (to === 'south') return { x: r.x, y: r.y + r.d, w: r.w, d: depth };
  return { x: to === 'east' ? r.x + r.w : r.x - depth, y: r.y, w: depth, d: r.d };
}

/** Access space as it lies on the floor, cut off where the floor ends. */
export function accessAreas(zones: readonly AccessLocation[], floor: Floor | null): AccessArea[] {
  return zones.flatMap(zone => {
    if (zone.active === false || !hasAccessSpace(zone) || !accessSpaceOffered(zone)) return [];
    const own = zoneRect(zone);
    if (!own) return [];
    return wantedOf(zone).flatMap(({ side, to, wanted }) => {
      const r = beside(own, to, wanted);
      const x = Math.max(r.x, floor?.x ?? -Infinity), y = Math.max(r.y, floor?.y ?? -Infinity);
      const w = toMillimetre(Math.min(r.x + r.w, floor ? floor.x + floor.width : Infinity) - x);
      const d = toMillimetre(Math.min(r.y + r.d, floor ? floor.y + floor.depth : Infinity) - y);
      return w > 0 && d > 0 ? [{ code: zone.location_code, side, rect: { x: toMillimetre(x), y: toMillimetre(y), w, d } }] : [];
    });
  });
}

const RANK: readonly (AccessState | undefined)[] = ['attention', 'action', 'progress', undefined];

/**
 * Areas that overlap or touch, and both areas of one rack, belong together. Of each such group one region per state: no part of the
 * floor is in two regions, and where areas share it the most urgent state has it.
 */
export function accessRegions(areas: readonly AccessArea[], stateOf: (code: string) => AccessState | undefined = () => undefined): AccessRegion[] {
  const boxes = areas.map(({ code, rect }) => ({
    code, x0: Math.round(rect.x * 1000), x1: Math.round((rect.x + rect.w) * 1000), y0: Math.round(rect.y * 1000), y1: Math.round((rect.y + rect.d) * 1000),
  })).sort((a, b) => a.x0 - b.x0);
  const leader = boxes.map((_, i) => i);
  const find = (i: number): number => { while (leader[i] !== i) { leader[i] = leader[leader[i]]; i = leader[i]; } return i; };
  const firstOf = new Map<string, number>();
  boxes.forEach((a, i) => {
    if (firstOf.has(a.code)) leader[find(i)] = find(firstOf.get(a.code)!); else firstOf.set(a.code, i);
    for (let j = i + 1; j < boxes.length && boxes[j].x0 <= a.x1; j += 1) {
      const b = boxes[j], across = Math.min(a.x1, b.x1) - b.x0, down = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (across >= 0 && down >= 0 && across + down > 0) leader[find(j)] = find(i);
    }
  });
  const groups = new Map<number, typeof boxes>();
  boxes.forEach((box, i) => { const at = find(i), group = groups.get(at); if (group) group.push(box); else groups.set(at, [box]); });
  return [...groups.values()].flatMap(group => {
    const rankOf = (code: string) => RANK.indexOf(stateOf(code));
    return [...new Set(group.map(box => rankOf(box.code)))].sort((a, b) => a - b).flatMap(rank => {
      const loops = outline(group.map(box => ({ ...box, rank: rankOf(box.code) })), rank);
      return loops.length ? [{ codes: [...new Set(group.filter(box => rankOf(box.code) === rank).map(box => box.code))].sort(), state: RANK[rank], loops }] : [];
    });
  });
}

/** Outline of the floor whose most urgent box has this rank. */
function outline(boxes: Array<{ x0: number; x1: number; y0: number; y1: number; rank: number }>, rank: number): AccessLoop[] {
  const cuts = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
  const xs = cuts(boxes.flatMap(b => [b.x0, b.x1])), ys = cuts(boxes.flatMap(b => [b.y0, b.y1]));
  const atX = new Map(xs.map((v, i) => [v, i])), atY = new Map(ys.map((v, i) => [v, i])), cols = xs.length - 1;
  const best = new Uint8Array(cols * (ys.length - 1)).fill(255);
  for (const b of boxes) {
    for (let j = atY.get(b.y0)!; j < atY.get(b.y1)!; j += 1) for (let i = atX.get(b.x0)!; i < atX.get(b.x1)!; i += 1) best[j * cols + i] = Math.min(best[j * cols + i], b.rank);
  }
  const inside = (i: number, j: number) => i >= 0 && j >= 0 && i < cols && j < ys.length - 1 && best[j * cols + i] === rank;
  // Every border once, with the region on its right hand.
  const next = new Map<string, Array<[number, number]>>();
  const border = (i: number, j: number, k: number, l: number) => { const key = `${i},${j}`, out = next.get(key); if (out) out.push([k, l]); else next.set(key, [[k, l]]); };
  for (let j = 0; j < ys.length - 1; j += 1) for (let i = 0; i < cols; i += 1) {
    if (!inside(i, j)) continue;
    if (!inside(i, j - 1)) border(i, j, i + 1, j);
    if (!inside(i + 1, j)) border(i + 1, j, i + 1, j + 1);
    if (!inside(i, j + 1)) border(i + 1, j + 1, i, j + 1);
    if (!inside(i - 1, j)) border(i, j + 1, i, j);
  }
  const loops: AccessLoop[] = [];
  for (const [key, out] of next) {
    while (out.length) {
      const [i0, j0] = key.split(',').map(Number), path: Array<[number, number]> = [[i0, j0]];
      let [i, j] = out.pop()!, from: [number, number] = [i0, j0];
      while (i !== i0 || j !== j0) {
        path.push([i, j]);
        const choices = next.get(`${i},${j}`)!, dx = i - from[0], dy = j - from[1];
        // Where two corners meet, turn right: that keeps each outline simple.
        const turn = choices.length > 1 ? Math.max(0, choices.findIndex(([k, l]) => dx * (l - j) - dy * (k - i) > 0)) : 0;
        from = [i, j];
        [[i, j]] = choices.splice(turn, 1);
      }
      const corners = path.filter(([x, y], n) => {
        const [px, py] = path[(n + path.length - 1) % path.length], [qx, qy] = path[(n + 1) % path.length];
        return !((px === x && qx === x) || (py === y && qy === y));
      });
      loops.push(corners.map(([x, y]) => [xs[x] / 1000, ys[y] / 1000]));
    }
  }
  return loops;
}

/** The parts of these outlines that do not already run along the border of one of `rects`: a rack or an aisle has its own line there. */
export function openBorders(loops: readonly AccessLoop[], rects: readonly FloorRect[]): AccessLoop {
  const near = (a: number, b: number) => Math.abs(a - b) < 0.02;
  return loops.flatMap(loop => loop.flatMap(([x, y], i) => {
    const [p, q] = loop[(i + 1) % loop.length], level = near(y, q);
    const from = level ? Math.min(x, p) : Math.min(y, q), to = level ? Math.max(x, p) : Math.max(y, q);
    const taken = rects.flatMap((r): Array<[number, number]> => level
      ? near(r.y, y) || near(r.y + r.d, y) ? [[r.x, r.x + r.w]] : []
      : near(r.x, x) || near(r.x + r.w, x) ? [[r.y, r.y + r.d]] : []).sort((a, b) => a[0] - b[0]);
    const open: AccessLoop = [];
    let at = from;
    for (const [start, end] of [...taken, [to, to]]) {
      const until = Math.min(start, to);
      if (until - at > 0.02) open.push(...(level ? [[at, y], [until, y]] : [[x, at], [x, until]]) as AccessLoop);
      at = Math.max(at, end);
    }
    return open;
  }));
}

/** More than touching: half a millimetre, so that sizes which do not add up exactly in the computer still only touch. */
const meet = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0) > 0.0005;

/**
 * Racks whose work may not be visible in their access space (P5-14): something may be drawn over a part of it, or more urgent work has a
 * part of the same floor. There is no limit to reach: in doubt it counts. Something at height h is drawn over the floor `lean` x h nearer
 * to the far corner, along x and y alike; mirroring the map swaps left and right only, and changes nothing here.
 */
export function uncertainAccess(areas: readonly AccessArea[], standing: ReadonlyArray<{ rect: FloorRect; height: number }>, lean: number, stateOf: (code: string) => AccessState | undefined): Set<string> {
  const uncertain = new Set<string>();
  const working = areas.map(area => ({ ...area, rank: RANK.indexOf(stateOf(area.code)) })).filter(area => RANK[area.rank]);
  for (const { code, rect: a, rank } of working) {
    if (uncertain.has(code)) continue;
    const covered = standing.some(({ rect: s, height }) => {
      const reach = lean * height;
      return meet(s.x - reach, s.x + s.w, a.x, a.x + a.w) && meet(s.y - reach, s.y + s.d, a.y, a.y + a.d) && meet(s.x - s.y - s.d, s.x + s.w - s.y, a.x - a.y - a.d, a.x + a.w - a.y);
    });
    if (covered || working.some(({ rect: b, rank: other }) => other < rank && meet(a.x, a.x + a.w, b.x, b.x + b.w) && meet(a.y, a.y + a.d, b.y, b.y + b.d))) uncertain.add(code);
  }
  return uncertain;
}

/** What stands in the access space a merchant set, and how much is free. Never a reason to refuse anything. */
export function accessWarnings(rack: AccessLocation, zones: readonly AccessLocation[], floor: Floor | null): AccessWarning[] {
  const own = rack.active === false || !accessSpaceOffered(rack) ? null : zoneRect(rack);
  if (!own) return [];
  const insideStorage = (zone: AccessLocation) => {
    const parent = zone.parent_location_code == null ? undefined : zones.find(other => other.location_code === zone.parent_location_code)?.type;
    return parent === 'bin' || parent === 'shelf';
  };
  return wantedOf(rack).flatMap(({ side, to, wanted }) => {
    const across = to === 'north' || to === 'south';
    const room = (r: FloorRect) => toMillimetre(to === 'north' ? own.y - r.y - r.d : to === 'south' ? r.y - own.y - own.d : to === 'east' ? r.x - own.x - own.w : own.x - r.x - r.w);
    const inWay = zones.flatMap(zone => {
      if (zone.location_code === rack.location_code || zone.type !== 'bin' || zone.active === false || zone.rack_level != null) return [];
      const r = zoneRect(zone);
      if (!r) return [];
      const shared = across ? Math.min(own.x + own.w, r.x + r.w) - Math.max(own.x, r.x) : Math.min(own.y + own.d, r.y + r.d) - Math.max(own.y, r.y);
      // Every whole millimetre in the way counts. The 50 mm that placement tolerates (P5-7) says what may stand there, not that the space is free.
      if (Math.round(shared * 1000) < 1) return [];
      const free = room(r);
      // Something that reaches beyond the far side of the rack is behind it, not in front.
      return free < wanted && toMillimetre(free + (across ? r.d : r.w)) > 0 && !insideStorage(zone) ? [{ code: zone.location_code, free: Math.max(0, free) }] : [];
    }).sort((a, b) => a.free - b.free || a.code.localeCompare(b.code));
    const toEdge = !floor ? Infinity : Math.max(0, toMillimetre(to === 'north' ? own.y - floor.y : to === 'south' ? floor.y + floor.depth - own.y - own.d : to === 'east' ? floor.x + floor.width - own.x - own.w : own.x - floor.x));
    const free = Math.min(inWay[0]?.free ?? Infinity, toEdge);
    return free < wanted ? [{ side, wanted, free, blockedBy: inWay.map(item => item.code), edge: toEdge < wanted && toEdge <= (inWay[0]?.free ?? Infinity) }] : [];
  });
}

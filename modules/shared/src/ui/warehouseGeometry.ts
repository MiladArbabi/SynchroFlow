/** Display geometry only. World coordinates and dimensions are metres.
 * These helpers never fill or rewrite persisted location records.
 */
export const DEFAULT_COMPONENT_FOOTPRINT = { width: 1, depth: 0.8 } as const;

type RootGeometry = {
  type: string;
  position_x: number | null;
  position_y: number | null;
  width: number | null;
  depth: number | null;
};
type LocationIdentity = {
  location_code: string;
  type: string;
  parent_location_code: string | null;
};

/** Explicit parent links alone determine nested address positions. Keep
 * orphaned locations visible rather than guessing their missing ancestry.
 */
export function floorObjects<T extends LocationIdentity>(locations: readonly T[]): T[] {
  const byCode = new Map(locations.map(location => [location.location_code, location]));
  return locations.filter(location => {
    const parent = location.parent_location_code ? byCode.get(location.parent_location_code) : undefined;
    return !(location.type === 'bin' && parent && (parent.type === 'bin' || parent.type === 'shelf'));
  });
}

/** What stands on a map: every floor object that is active. An inactive location is on no map (CA-12). */
export function mapObjects<T extends LocationIdentity & { active?: boolean }>(locations: readonly T[]): T[] {
  return floorObjects(locations).filter(location => location.type === 'warehouse' || location.active !== false);
}

export function isImplicitWarehouseRoot(location: RootGeometry): boolean {
  return location.type === 'warehouse'
    && location.position_x == null && location.position_y == null
    && location.width != null && Number.isFinite(Number(location.width)) && Number(location.width) > 0
    && location.depth != null && Number.isFinite(Number(location.depth)) && Number(location.depth) > 0;
}

/** A dimensioned root may use an implicit origin. Ordinary unpositioned
 * locations and explicitly positioned roots retain their original geometry.
 */
export function projectWarehouseRoot<T extends RootGeometry>(location: T): T {
  return isImplicitWarehouseRoot(location) ? { ...location, position_x: 0, position_y: 0 } : location;
}

// ── Isometric projection (MAP-01) ────────────────────────────────────────────
/** Screen pixels per metre along the floor, down the floor, and up, at zoom 1. */
export const ISO_TILE_WIDTH = 60;
export const ISO_TILE_DEPTH = 30;
export const ISO_METRE_HEIGHT = 36;
/** Metres per rack level. */
export const RACK_LEVEL_HEIGHT = 0.5;

export type ScreenPoint = { sx: number; sy: number };

/** World metres → screen pixels. Mirroring swaps left and right only: what is nearer the viewer stays nearer. */
export function isoProject(x: number, y: number, z: number, zoom: number, flipped = false): ScreenPoint {
  return {
    sx: ((flipped ? y - x : x - y) * ISO_TILE_WIDTH * zoom) / 2,
    sy: ((x + y) * ISO_TILE_DEPTH * zoom) / 2 - z * ISO_METRE_HEIGHT * zoom,
  };
}

/** Screen pixels → the point of the floor (height 0) that is drawn there: isoProject backwards. */
export function isoUnprojectFloor(point: ScreenPoint, zoom: number, flipped = false): { x: number; y: number } {
  const across = (point.sx * 2) / (ISO_TILE_WIDTH * zoom) * (flipped ? -1 : 1), down = (point.sy * 2) / (ISO_TILE_DEPTH * zoom);
  return { x: (down + across) / 2, y: (down - across) / 2 };
}

export type Footprint = { x: number; y: number; w: number; d: number };
export type Solid = Footprint & { z0?: number; z1: number };

const TOUCH = 1e-6;
/** `a` lies wholly behind `b` along one floor axis. */
const isBehind = (a: Footprint, b: Footprint) => a.x + a.w <= b.x + TOUCH || a.y + a.d <= b.y + TOUCH;

/**
 * Back-to-front order for objects standing on one floor, the same in both views. Comparing corners alone fails for long
 * objects, so each object waits for everything that must be behind it. Overlapping footprints keep corner order.
 */
export function paintOrder<T>(items: readonly T[], footprint: (item: T) => Footprint): T[] {
  const nodes = items.map(item => ({ item, at: footprint(item), done: false }))
    .sort((a, b) => a.at.x + a.at.y - b.at.x - b.at.y);
  const ordered: T[] = [];
  const visit = (node: (typeof nodes)[number]) => {
    if (node.done) return;
    node.done = true;
    for (const other of nodes) if (!other.done && isBehind(other.at, node.at) && !isBehind(node.at, other.at)) visit(other);
    ordered.push(node.item);
  };
  nodes.forEach(visit);
  return ordered;
}

/** Does `front`, as drawn, hide any part of `target` (a whole object, or one level through z0/z1)? */
export function obstructs(front: Solid, target: Solid): boolean {
  if (!isBehind(target, front) || isBehind(front, target)) return false;
  // Three axes decide whether two upright boxes share screen space in this projection.
  const rise = ISO_METRE_HEIGHT / ISO_TILE_DEPTH;
  const spans = (s: Solid) => [
    [s.x - rise * s.z1, s.x + s.w - rise * (s.z0 ?? 0)],
    [s.y - rise * s.z1, s.y + s.d - rise * (s.z0 ?? 0)],
    [s.x - s.y - s.d, s.x + s.w - s.y],
  ];
  const a = spans(front), b = spans(target);
  return a.every(([low, high], i) => low < b[i][1] - 0.02 && b[i][0] < high - 0.02);
}

/** True when `front` hides a substantial part of `target`, not only an edge of it: a row of racks always overlaps a little. */
export function hidesMostOf(front: Solid, target: Solid, share = 0.4): boolean {
  if (!obstructs(front, target)) return false;
  const box = (s: Solid) => ({ l: (s.x - s.y - s.d) * ISO_TILE_WIDTH / 2, r: (s.x + s.w - s.y) * ISO_TILE_WIDTH / 2,
    t: (s.x + s.y) * ISO_TILE_DEPTH / 2 - s.z1 * ISO_METRE_HEIGHT, b: (s.x + s.w + s.y + s.d) * ISO_TILE_DEPTH / 2 - (s.z0 ?? 0) * ISO_METRE_HEIGHT });
  const f = box(front), t = box(target);
  return (Math.min(f.r, t.r) - Math.max(f.l, t.l)) * (Math.min(f.b, t.b) - Math.max(f.t, t.t)) >= share * (t.r - t.l) * (t.b - t.t);
}

// ── Label placement ──────────────────────────────────────────────────────────
type LabelSize = { w: number; h: number };
export type MapLabel = LabelSize & {
  id: string;
  x: number;
  y: number;
  /** Smaller form, used when the full one does not fit. */
  compact?: LabelSize;
  /** Free space this label keeps to others that also ask for it: secondary names, where locations are small on the screen. */
  clearance?: { x: number; y: number };
  /** Kept on its own location or not drawn at all: moved further, it would seem to name a neighbour. */
  anchored?: boolean;
  /** May move a little to make room, but never as far as a neighbour's name. */
  near?: boolean;
  /** Not placed for now, for example a name that says nothing about the current search. */
  omitted?: boolean;
  /** Always drawn, in its smallest form if need be. Everything that reports work or a problem is required. */
  required?: boolean;
  /** The name of a location. */
  isName?: boolean;
  /** Looks first for a place that leaves the names readable: in full close by, then in its short form, then further away. */
  clearOfNames?: boolean;
  /** Other places on the same location, tried in this order after its own. */
  spots?: ReadonlyArray<{ x: number; y: number }>;
  /** Asked for by the reader: drawn over other objects rather than left out, but still not over another label. */
  sought?: boolean;
  /** Whether something else on the map is under this place. Such a place is not used, except for a sought or required label without another. */
  blocked?: (x: number, y: number, size: LabelSize) => boolean;
};
/** An object, or a mark on the ground, as it appears on the screen. `order` is its place in the paint order: higher is nearer the viewer. */
export type MapObstacle = { owner: string; order: number; corners: ReadonlyArray<readonly [number, number]>; cover?: ReadonlyArray<readonly [number, number]> };

/**
 * Tells whether a label of `owner` would lie on something else. What stands behind its own object does not count where the
 * top of that object covers it: racks and tables are open below. Only obstacles within reach of the label are looked at.
 */
export function labelBlocker(owner: string, obstacles: readonly MapObstacle[], reach: number) {
  const inside = (x: number, y: number, c: MapObstacle['corners']) => {
    let hit = false;
    for (let i = 0, j = c.length - 1; i < c.length; j = i++) if ((c[i][1] > y) !== (c[j][1] > y) && x < ((c[j][0] - c[i][0]) * (y - c[i][1])) / (c[j][1] - c[i][1]) + c[i][0]) hit = !hit;
    return hit;
  };
  let near: BoxedObstacle[] | undefined, cover: MapObstacle['cover'], coverOrder = -Infinity;
  return (x: number, y: number, { w, h }: LabelSize): boolean => {
    if (!near) {
      near = [];
      for (const o of boxed(obstacles)) {
        if (o.owner === owner) { cover = o.cover; coverOrder = o.order; }
        else if (o.left < x + reach && o.right > x - reach && o.top < y + reach && o.bottom > y - reach) near.push(o);
      }
    }
    const l = x - w / 2, r = x + w / 2, t = y - h / 2, b = y + h / 2;
    const under = near.filter(o => o.left < r && o.right > l && o.top < b && o.bottom > t);
    if (under.length === 0) return false;
    for (const v of [-0.5, 0, 0.5]) for (let u = -6; u <= 6; u++) {
      const px = x + (u / 12) * w, py = y + v * h;
      let front: number | undefined;
      for (const o of under) {
        if (px < o.left || px > o.right || py < o.top || py > o.bottom || !inside(px, py, o.corners)) continue;
        front ??= cover && inside(px, py, cover) ? coverOrder : -Infinity;
        if (o.order > front) return true;
      }
    }
    return false;
  };
}
export type BoxedObstacle = MapObstacle & ScreenBox;
const BOXED = new WeakMap<readonly MapObstacle[], BoxedObstacle[]>();
/** The obstacles of one drawing with the box around each, worked out once for all its labels. */
function boxed(obstacles: readonly MapObstacle[]): BoxedObstacle[] {
  let known = BOXED.get(obstacles);
  if (known?.length !== obstacles.length) {
    known = obstacles.map(boxObstacle);
    BOXED.set(obstacles, known);
  }
  return known!;
}
/** An obstacle with the box around it. One that has it already, from an earlier drawing of the same floor, stays as it is. */
export function boxObstacle(obstacle: MapObstacle | BoxedObstacle): BoxedObstacle {
  if ('left' in obstacle) return obstacle;
  const { owner, order, corners, cover } = obstacle, box = { owner, order, corners, cover, left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const [x, y] of corners) { box.left = Math.min(box.left, x); box.right = Math.max(box.right, x); box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y); }
  return box;
}
/** Where a name may go, in name heights up or down and name widths sideways: closest first, and always still on its own location. */
const LABEL_STEPS = {
  anchored: [0, -0.7, 0.7].map(up => [up, 0] as const),
  near: [0, -0.25, 0.25].flatMap(side => [0, -0.25, 0.25, -0.5, 0.5, -0.75, 0.75, -1, 1, -1.3, 1.3].map(up => [up, side] as const))
    .sort((a, b) => Math.abs(a[0]) + 3 * Math.abs(a[1]) - Math.abs(b[0]) - 3 * Math.abs(b[1])),
  free: [0, -1, 1, -2].map(up => [up, 0] as const),
};
export type PlacedLabel = { x: number; y: number; compact: boolean };

/** Places labels in the order given (most important first). Only labels that are not required may be left out. `allOrNothing` places every label or none. */
export function placeMapLabels(labels: readonly MapLabel[], allOrNothing = false): Map<string, PlacedLabel> {
  const taken: Array<[number, number, number, number, boolean]> = [];
  const placed = new Map<string, PlacedLabel>();
  const put = (label: MapLabel, size: LabelSize, x: number, y: number, compact: boolean) => {
    taken.push([x - size.w / 2, y - size.h / 2, x + size.w / 2, y + size.h / 2, label.clearance != null]);
    placed.set(label.id, { x, y, compact });
  };
  const free = (x: number, y: number, { w, h }: LabelSize, gap?: { x: number; y: number }) => !taken.some(([l, t, r, b, spaced]) => {
    const gx = gap && spaced ? gap.x : 0, gy = gap && spaced ? gap.y : 0;
    return x + w / 2 + gx > l && x - w / 2 - gx < r && y + h / 2 + gy > t && y - h / 2 - gy < b;
  });
  // Where the names want to be. A notice first looks for a place, or its short form, that leaves every one of them readable.
  const names = labels.filter(l => l.isName && !l.omitted).map(l => ({ x: l.x, y: l.y, w: (l.compact ?? l).w, h: (l.compact ?? l).h }));
  const overlaps = (n: LabelSize & { x: number; y: number }, x: number, y: number, { w, h }: LabelSize) =>
    Math.abs(n.x - x) < (n.w + w) / 2 && Math.abs(n.y - y) < (n.h + h) / 2;
  for (const label of labels) {
    if (label.omitted) continue;
    const forms: Array<[LabelSize, boolean]> = label.compact ? [[label, false], [label.compact, true]] : [[label, false]];
    const steps = LABEL_STEPS[label.anchored ? 'anchored' : label.near ? 'near' : 'free'], places = [label, ...(label.spots ?? [])];
    const tryIn = (within: typeof forms, clear: boolean, reach = steps.length, anywhere = false) => within.some(([size, compact]) => places.some(place => steps.slice(0, reach).some(([up, side]) => {
      const x = place.x + side * size.w, y = place.y + up * (size.h + 1);
      // What lies nearby is asked first: it is far less than all labels placed so far.
      if ((!anywhere && label.blocked?.(x, y, size)) || !free(x, y, size, label.clearance) || (clear && names.some(n => overlaps(n, x, y, size)))) return false;
      put(label, size, x, y, compact);
      return true;
    })));
    const fits = (label.clearOfNames && names.length > 0 && (tryIn(forms.slice(0, 1), true, 2) || tryIn(forms.slice(1), true) || tryIn(forms, true))) || tryIn(forms, false)
      || ((label.required || label.sought) && label.blocked != null && tryIn(forms, false, steps.length, true));
    if (!fits && allOrNothing) return new Map();
    if (!fits && label.required) put(label, label.compact ?? label, label.x, label.y, label.compact != null);
  }
  return placed;
}

/** Scale for text drawn `base` units tall: follows the zoom, but stays between 10 and 14 px on the screen. */
export function readableScale(zoom: number, base: number): number {
  return Math.min(14 / base, Math.max(10 / base, zoom));
}

// ── Inspection card placement ────────────────────────────────────────────────
export type ScreenBox = { left: number; top: number; right: number; bottom: number };

/**
 * Where an inspection card goes: the first position that covers nothing that matters, else the one that covers least.
 * Candidates are given in order of preference, and an earlier one is kept unless a later one is clearly better.
 */
export function placeCard(candidates: ReadonlyArray<{ left: number; top: number }>, size: LabelSize, avoid: ReadonlyArray<ScreenBox & { weight: number }>) {
  let best = candidates[0], least = Infinity;
  for (const at of candidates) {
    let cost = 0;
    for (const box of avoid) {
      const w = Math.min(at.left + size.w, box.right) - Math.max(at.left, box.left), h = Math.min(at.top + size.h, box.bottom) - Math.max(at.top, box.top);
      if (w > 0 && h > 0) cost += box.weight * (w * h) / Math.max(1, Math.min(size.w * size.h, (box.right - box.left) * (box.bottom - box.top)));
    }
    if (cost < least - 0.25) { best = at; least = cost; }
  }
  return best;
}

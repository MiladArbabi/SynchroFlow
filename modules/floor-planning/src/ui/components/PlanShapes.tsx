// modules/floor-planning/src/ui/components/PlanShapes.tsx
// MAP-02 10.4: every 2D component is the isometric object seen from above, inside its exact saved footprint.
import type { WarehouseZone } from '../pages/FloorPlanningModuleFT2.js';
import { structureKind } from '@lasyncro/shared/ui';
import { FLOOR_PLANNING_COMPONENTS } from './floorPlanningComponents.js';

export const PLAN_NAME_SIZE = 11;
/** Width of a monospace name as drawn. */
export const planNameWidth = (code: string, size = PLAN_NAME_SIZE) => code.length * size * 0.61;
/** 13.6: the sizes a name may have in the 2D plan, the preferred one first. */
export function planNameSizes(zone: Pick<WarehouseZone, 'type' | 'zone_type'>): readonly number[] {
  if (zone.type === 'lane') return [13, 12];
  return zone.type === 'bin' && ['pick', 'storage', 'problem'].includes(zone.zone_type ?? 'storage') ? [12, 11, 10] : [14, 13, 12];
}

type PlanZone = Pick<WarehouseZone, 'type' | 'zone_type' | 'rack_levels' | 'dock_face'>;
type Side = 'north' | 'south' | 'east' | 'west';

/** The word the palette uses. Older types without a palette entry keep a plain word of their own. */
export function componentLabel(zone: Pick<WarehouseZone, 'type' | 'zone_type'>): string {
  const match = FLOOR_PLANNING_COMPONENTS.find(item => item.type === zone.type && (item.type === 'lane' || item.zone_type === zone.zone_type));
  return match?.label ?? (zone.type === 'warehouse' ? 'Warehouse' : zone.type === 'shelf' ? 'Shelf area' : zone.zone_type === 'storage' || !zone.zone_type ? 'Storage' : zone.zone_type);
}
export const zoneChannel = (zone: Pick<WarehouseZone, 'type' | 'zone_type'>) => zone.type === 'bin' ? zone.zone_type ?? 'storage' : zone.type;
/** A type's own colour, dark or light enough for an icon on either theme. */
export const componentInk = (channel: string) => `color-mix(in srgb, rgb(var(--zone-${channel}, 100,116,139)) 55%, var(--ink))`;

/** Across which wall goods move while the opening is on Auto. A direction only, never a door. */
export function nearestSide(rect: { x: number; y: number; w: number; d: number }, floor: { x: number; y: number; width: number; depth: number }): Side {
  const cx = (rect.x + rect.w / 2 - floor.x) / floor.width, cy = (rect.y + rect.d / 2 - floor.y) / floor.depth;
  const sides: Array<[Side, number]> = [['north', cy], ['south', 1 - cy], ['west', cx], ['east', 1 - cx]];
  return sides.sort((a, b) => a[1] - b[1])[0][0];
}

const EDGE = 'var(--plan-line)', MARK = 'var(--plan-mark)', AREA = 'var(--plan-area)';

export function PlanShape({ zone, w, h, flow = 'south', nameWidth = 0 }: {
  zone: PlanZone; w: number; h: number;
  /** Direction of goods where no opening is set. */
  flow?: Side;
  /** Room an aisle keeps free for its name. */
  nameWidth?: number;
}) {
  const role = zone.zone_type, kind = structureKind(zone.type, role, Number(zone.rack_levels ?? 0));
  const tint = `color-mix(in srgb, rgb(var(--zone-${zoneChannel(zone)}, 100,116,139)) var(--plan-tint), var(--plan-top))`;
  const m = Math.min(w, h), dash = (zone as { active?: boolean }).active === false ? '4 3' : undefined;
  const body = (rx = 0) => <rect x={0} y={0} width={w} height={h} rx={rx} fill={tint} stroke={EDGE} strokeWidth={1.1} strokeDasharray={dash} />;
  const line = (d: string, width = 1, stroke = EDGE, opacity = 1, dashes?: string) => (
    <path d={d} fill="none" stroke={stroke} strokeWidth={width} opacity={opacity} strokeDasharray={dashes} strokeLinecap="round" strokeLinejoin="round" />
  );

  if (kind === 'floor') return null;
  if (kind === 'area') {
    const from = nameWidth + m * 0.3, across = w >= h;
    return (
      <>
        <rect x={0} y={0} width={w} height={h} fill="var(--map-line)" opacity={0.38} />
        {line(across ? `M0 0H${w}M0 ${h}H${w}` : `M0 0V${h}M${w} 0V${h}`, 1, AREA, 1, dash)}
        {across ? w - m * 0.3 > from && line(`M${from} ${h / 2}H${w - m * 0.3}`, 1, AREA, 0.7, '6 6')
          : h > m * 0.6 && line(`M${w / 2} ${m * 0.3 + (nameWidth ? 16 : 0)}V${h - m * 0.3}`, 1, AREA, 0.7, '6 6')}
      </>
    );
  }
  if (kind === 'rack') {
    const beam = m * 0.11, post = m * 0.12;
    return (
      <>
        {body()}
        {(w >= h ? [[0, 0, w, beam], [0, h - beam, w, beam]] : [[0, 0, beam, h], [w - beam, 0, beam, h]]).map(([x, y, bw, bh], i) => (
          <rect key={i} x={x} y={y} width={bw} height={bh} fill={EDGE} opacity={0.32} />
        ))}
        {[[0, 0], [w - post, 0], [0, h - post], [w - post, h - post]].map(([x, y], i) => <rect key={i} x={x} y={y} width={post} height={post} fill={MARK} />)}
      </>
    );
  }
  if (kind === 'bin') return (
    <>
      {body(m * 0.1)}
      <rect x={m * 0.14} y={m * 0.14} width={w - m * 0.28} height={h - m * 0.28} rx={m * 0.06} fill="none" stroke={EDGE} strokeWidth={0.8} opacity={0.7} />
      {line(`M${w * 0.36} ${h - m * 0.14}H${w * 0.64}`, Math.min(2, m * 0.1), MARK)}
    </>
  );
  if (kind === 'container') {
    const rim = m * 0.14, wheel = m * 0.09;
    return (
      <>
        {body(m * 0.1)}
        <rect x={rim} y={rim} width={w - 2 * rim} height={h - 2 * rim} rx={m * 0.05} fill="var(--map-recess-2)" stroke={EDGE} strokeWidth={0.9} />
        {[[wheel, wheel], [w - wheel, wheel], [wheel, h - wheel], [w - wheel, h - wheel]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r={wheel * 0.62} fill={MARK} />)}
      </>
    );
  }
  if (kind === 'cage') {
    const across = Math.min(24, Math.max(3, Math.round((w / m) * 4))), down = Math.min(24, Math.max(3, Math.round((h / m) * 4))), wall = Math.min(2.2, m * 0.1);
    return (
      <>
        {body()}
        {line(Array.from({ length: across - 1 }, (_, i) => `M${(w * (i + 1)) / across} 0V${h}`).join('')
          + Array.from({ length: down - 1 }, (_, i) => `M0 ${(h * (i + 1)) / down}H${w}`).join(''), 0.8, EDGE, 0.6)}
        <rect x={wall / 2} y={wall / 2} width={w - wall} height={h - wall} fill="none" stroke={MARK} strokeWidth={wall} />
      </>
    );
  }
  if (kind === 'bench') {
    const g = m * 0.08, screen = w >= h ? [w * 0.76, h * 0.3] : [w * 0.3, h * 0.76], half = Math.max(w, h) * 0.13, x = w - m * 0.22;
    return (
      <>
        {body(m * 0.06)}
        <rect x={g} y={g} width={w - 2 * g} height={h - 2 * g} rx={m * 0.03} fill="none" stroke={EDGE} strokeWidth={0.7} opacity={0.55} />
        {role === 'pack' && (
          <g fill={MARK}>
            <rect x={screen[0] - half} y={screen[1] - m * 0.1} width={half * 2} height={m * 0.1} rx={1} />
            <rect x={screen[0] - half * 0.45} y={screen[1] + m * 0.02} width={half * 0.9} height={m * 0.06} />
          </g>
        )}
        {role === 'returns' && line(`M${x} ${h * 0.5}Q${x} ${h * 0.28} ${x - m * 0.2} ${h * 0.28}H${x - m * 0.5}m${m * 0.12} ${-m * 0.11}l${-m * 0.12} ${m * 0.11}l${m * 0.12} ${m * 0.11}`, 1.8, MARK)}
      </>
    );
  }
  if (kind === 'supplies') {
    // Four uprights like any shelving, and on it what a packer reaches for: two rolls and a stack of flat cartons.
    const post = m * 0.1, r = m * 0.13, y = m * 0.27;
    return (
      <>
        {body()}
        {[[0, 0], [w - post, 0], [0, h - post], [w - post, h - post]].map(([px, py], i) => <rect key={i} x={px} y={py} width={post} height={post} fill={MARK} />)}
        <g data-part="supplies">
          {[0.36, 0.7].map(at => <circle key={at} cx={m * at} cy={y} r={r} fill="var(--plan-top)" stroke={MARK} strokeWidth={1} />)}
          {[0.36, 0.7].map(at => <circle key={at} cx={m * at} cy={y} r={r * 0.36} fill={MARK} />)}
          {w >= m * 1.4 && line([0, 1, 2, 3, 4].map(i => `M${w - m * (0.22 + i * 0.09)} ${y - r}V${y + r}`).join(''), 1.1, MARK)}
        </g>
      </>
    );
  }
  // A dock: 40% of the edge and 35% of the depth are open, as on the isometric map.
  const bay = zone.dock_face && zone.dock_face !== 'none' ? zone.dock_face : null, side = bay ?? flow;
  const alongX = side === 'north' || side === 'south', length = alongX ? w : h, depth = alongX ? h : w;
  const from = length * 0.3, to = length * 0.7, deep = depth * 0.35, mid = length / 2, inbound = role === 'receive';
  const at = (u: number, inward: number) => (side === 'south' ? [u, h - inward] : side === 'north' ? [u, inward] : side === 'east' ? [w - inward, u] : [inward, u]).join(' ');
  const far = deep * (bay ? 0.92 : 1.25), near = deep * (bay ? 0.1 : 0.2), tip = inbound ? far : near, tail = inbound ? near : far;
  const head = Math.min((to - from) * 0.26, depth * 0.13), neck = tip + (inbound ? -1 : 1) * head * 1.1;
  return (
    <>
      {bay ? (
        <>
          <path d={`M${at(0, 0)}L${at(from, 0)}L${at(from, deep)}L${at(to, deep)}L${at(to, 0)}L${at(length, 0)}L${at(length, depth)}L${at(0, depth)}Z`} fill={tint} stroke={EDGE} strokeWidth={1.1} strokeDasharray={dash} />
          <path d={`M${at(from, 0)}L${at(to, 0)}L${at(to, deep)}L${at(from, deep)}Z`} fill="var(--map-recess-2)" />
          <path data-dock-side={bay} d={`M${at(from, 1.5)}L${at(to, 1.5)}`} stroke={MARK} strokeWidth={2} />
        </>
      ) : body()}
      <path fill={MARK} d={`M${at(mid, tip)}L${at(mid + head, neck)}L${at(mid + head * 0.36, neck)}L${at(mid + head * 0.36, tail)}L${at(mid - head * 0.36, tail)}L${at(mid - head * 0.36, neck)}L${at(mid - head, neck)}Z`} />
    </>
  );
}

/** Where a name has a clear place inside the shape, or null where it does not fit. */
export function planNamePlace(zone: PlanZone & { location_code: string }, w: number, h: number, flow: Side = 'south', size = PLAN_NAME_SIZE): { x: number; y: number; anchor: 'start' | 'middle' } | null {
  const need = planNameWidth(zone.location_code, size) + 6, kind = structureKind(zone.type, zone.zone_type, Number(zone.rack_levels ?? 0));
  if (h < size + 8 || kind === 'floor') return null;
  if (kind === 'area') return w >= h ? need + 8 <= w ? { x: 8, y: h / 2, anchor: 'start' } : null : need <= w ? { x: w / 2, y: 10, anchor: 'middle' } : null;
  if (kind === 'container') return need <= w * 0.7 ? { x: w / 2, y: h / 2, anchor: 'middle' } : null;
  if (need > w) return null;
  const beside = zone.zone_type === 'pack' && w >= h;
  if (beside && need > w * 0.56) return h >= 44 ? { x: w / 2, y: h * 0.68, anchor: 'middle' } : null;
  if (kind === 'dock') {
    const side = zone.dock_face && zone.dock_face !== 'none' ? zone.dock_face : flow;
    if (h < 40) return null;
    return { x: w / 2, y: side === 'south' ? h * 0.3 : side === 'north' ? h * 0.7 : Math.max(10, h * 0.16), anchor: 'middle' };
  }
  const y = beside ? h * 0.62 : zone.zone_type === 'returns' && kind === 'bench' ? h * 0.73 : kind === 'supplies' ? h * 0.7 : h / 2;
  if ((kind === 'bench' || kind === 'supplies') && h < 40) return null;
  return { x: beside ? w * 0.3 : w / 2, y, anchor: 'middle' };
}

/** Shelves as drawn, like the isometric map: a station is one object, unless its shelves have codes of their own. */
export const drawnZone = <T extends PlanZone>(zone: T, coded: boolean): T => coded || structureKind(zone.type, zone.zone_type, 1) === structureKind(zone.type, null, 1) ? zone : { ...zone, rack_levels: 1 };

export type PlanBox = { x: number; y: number; w: number; h: number };
/** A name next to or in its location, relative to the location's corner. `turned` reads upwards along a narrow rack. */
export type PlanName = { x: number; y: number; anchor: 'start' | 'middle'; inside: boolean; turned?: boolean; size: number };
/** `off`: how far a place is from the usual one, so that names of one row stay together. */
type Candidate = Omit<PlanName, 'x' | 'y'> & { x: number; y: number; box: PlanBox; off?: number };

const meets = (a: PlanBox, b: PlanBox) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const within = (a: PlanBox, b: PlanBox) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

/** MAP-PERF-03: boxes by the squares they touch, so that a place is compared only with what stands near it. */
function boxIndex<T>(cell = 64) {
  const cells = new Map<number, T[]>();
  const visit = (box: PlanBox, found: (key: number) => boolean): boolean => {
    const right = Math.floor((box.x + box.w) / cell), bottom = Math.floor((box.y + box.h) / cell);
    for (let column = Math.floor(box.x / cell); column <= right; column += 1) {
      for (let row = Math.floor(box.y / cell); row <= bottom; row += 1) if (found(column * 1000003 + row)) return true;
    }
    return false;
  };
  return {
    add: (box: PlanBox, value: T) => { visit(box, key => { const held = cells.get(key); if (held) held.push(value); else cells.set(key, [value]); return false; }); },
    /** Whether `test` holds for something in the squares `box` touches; the test itself still decides exactly, also if two squares share a key. */
    some: (box: PlanBox, test: (value: T) => boolean) => visit(box, key => cells.get(key)?.some(test) ?? false),
  };
}

/**
 * C1, 13.6 to 13.11: the names that have room, by location. The selection chooses first, then aisles, then stations,
 * then racks and Problem Bins in saved order. A name never covers another name or location, the edge of an aisle or
 * the edge of the floor. Names beside racks and Problem Bins share one size: the one that names the most of them, then the
 * one that keeps rows together, then the largest. Everything is in pixels of the plan.
 */
export function planNames({ items, floor, metre, selected, blocked = [], tagAbove }: {
  items: ReadonlyArray<{ zone: PlanZone & { location_code: string; parent_location_code: string | null }; rect: PlanBox; flow: Side }>;
  floor: PlanBox;
  /** Pixels per metre. */
  metre: number;
  selected: ReadonlySet<string>;
  /** Further places to keep free, such as the preview of new locations. */
  blocked?: readonly PlanBox[];
  /** Whether the tag of a selected location without room stands above it. */
  tagAbove: (rect: PlanBox) => boolean;
}): Map<string, PlanName> {
  const bins = items.filter(item => item.zone.type === 'bin'), areas = items.filter(item => item.zone.type !== 'bin');
  const binsNear = boxIndex<typeof items[number]>();
  let widest = 0;
  for (const bin of bins) { binsNear.add(bin.rect, bin); widest = Math.max(widest, planNameWidth(bin.zone.location_code, 12)); }
  const small = (zone: PlanZone) => planNameSizes(zone)[0] === 12;
  const rank = ({ zone }: typeof items[number]) => selected.has(zone.location_code) ? 0 : zone.type !== 'bin' ? 1 : small(zone) ? 3 : 2;
  const ordered = [...items].sort((a, b) => rank(a) - rank(b));
  const flat = (x: number, y: number, width: number, size: number, anchor: 'start' | 'middle' = 'middle', inside = false): Candidate =>
    ({ x, y, anchor, inside, size, box: { x: anchor === 'start' ? x : x - width / 2, y: y - (size + 1) / 2, w: width, h: size + 1 } });
  const upright = (x: number, y: number, width: number, size: number, inside = false): Candidate =>
    ({ x, y, anchor: 'middle', inside, turned: true, size, box: { x: x - (size + 1) / 2, y: y - width / 2, w: size + 1, h: width } });

  /** Where a name may stand, the best place first. */
  function candidatesFor({ zone, rect, flow }: typeof items[number], beside: readonly number[]): Candidate[] {
    const code = zone.location_code, sizes = planNameSizes(zone), cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
    const inner = sizes.flatMap(size => {
      const place = planNamePlace(zone, rect.w, rect.h, flow, size);
      return place ? [flat(rect.x + place.x, rect.y + place.y, planNameWidth(code, size), size, place.anchor, true)] : [];
    });
    if (zone.type !== 'bin') {
      // The group is the aisle and what stands at it; a location saved elsewhere does not move the name.
      const near = { x: rect.x - metre, y: rect.y - metre, w: rect.w + 2 * metre, h: rect.h + 2 * metre };
      const group = [rect, ...bins.filter(bin => bin.zone.parent_location_code === code && meets(bin.rect, near)).map(bin => bin.rect)];
      const left = Math.min(...group.map(g => g.x)), right = Math.max(...group.map(g => g.x + g.w));
      const top = Math.min(...group.map(g => g.y)), bottom = Math.max(...group.map(g => g.y + g.h));
      const around = sizes.flatMap(size => {
        const width = planNameWidth(code, size), above = top - size / 2 - 5, below = bottom + size / 2 + 6;
        return [flat(left, above, width, size, 'start'), flat(right - width, above, width, size, 'start'), flat(cx, above, width, size), flat(left, below, width, size, 'start'),
          flat(cx, below, width, size), flat(right + 8, cy, width, size, 'start'), flat(left - width - 8, cy, width, size, 'start')];
      });
      return zone.type === 'lane' ? around : [...around, ...inner];
    }
    const kind = structureKind(zone.type, zone.zone_type, Number(zone.rack_levels ?? 0));
    const along = kind === 'rack' || kind === 'bin' ? sizes.filter(size => rect.w >= size + 7 && rect.h >= planNameWidth(code, size) + 6).map(size => upright(cx, cy, planNameWidth(code, size), size, true)) : [];
    // Names of racks in an aisle stand outside the aisle, so that they form one line and leave its edge free.
    const host = areas.find(area => within(rect, area.rect))?.rect;
    const edges = host ? [host, rect] : [rect];
    const next = beside.flatMap(size => {
      const width = planNameWidth(code, size), gap = size / 2 + 5;
      return edges.flatMap(edge => {
        const level = [flat(cx, edge.y - gap, width, size), flat(cx, edge.y + edge.h + gap + 1, width, size)];
        const sides = [flat(edge.x + edge.w + 8, cy, width, size, 'start'), flat(edge.x - width - 6, cy, width, size, 'start')];
        // Beside a long aisle only the end racks could use its short sides.
        const places = !host || edge === rect ? [...level, ...sides] : host.w >= host.h ? [level[1], level[0]] : sides;
        return places.map((place, index) => ({ ...place, off: edge === rect && host ? 2 : index && host ? 1 : 0 }));
      });
    });
    const standing = small(zone) ? beside.flatMap(size => {
      const width = planNameWidth(code, size), gap = width / 2 + 5;
      return edges.flatMap(edge => [upright(cx, edge.y + edge.h + gap, width, size), upright(cx, edge.y - gap, width, size)].map((place, index) => ({ ...place, off: index })));
    }) : [];
    // Vertical names only where the racks of a row stand too close for the smallest horizontal ones (13.9).
    const least = Math.min(...sizes);
    const crowded = standing.length > 0 && !(host && host.h > host.w) && binsNear.some({ x: cx - widest, y: rect.y, w: 2 * widest, h: rect.h }, ({ zone: other, rect: beside }) => other.location_code !== code && small(other)
      && beside.y < rect.y + rect.h && rect.y < beside.y + beside.h
      && Math.abs(beside.x + beside.w / 2 - cx) < (planNameWidth(code, least) + planNameWidth(other.location_code, least)) / 2);
    const later = (places: readonly Candidate[]) => places.map(place => ({ ...place, off: 3 }));
    return crowded ? [...inner, ...along, ...standing, ...later(next)] : [...inner, ...along, ...next, ...later(standing)];
  }

  const free = (item: typeof items[number], { box, inside }: Candidate, taken: ReturnType<typeof boxIndex<PlanBox>>) => (inside || within(box, floor)) && !taken.some(box, other => meets(box, other))
    && !binsNear.some(box, bin => bin !== item && meets(box, bin.rect))
    && (inside || !areas.some(area => meets(box, area.rect) && (area === item || item.zone.type !== 'bin' || !within(box, area.rect))));
  function name(list: readonly (typeof items[number])[], before: readonly PlanBox[], sizeBeside?: number) {
    const names = new Map<string, PlanName>(), taken: PlanBox[] = [], takenNear = boxIndex<PlanBox>();
    const take = (box: PlanBox) => { taken.push(box); takenNear.add(box, box); };
    before.forEach(take);
    let astray = 0;
    for (const item of list) {
      const { zone, rect } = item;
      const chosen = candidatesFor(item, sizeBeside ? [sizeBeside] : planNameSizes(zone)).find(candidate => free(item, candidate, takenNear));
      if (chosen) {
        const { box, off = 0, ...place } = chosen;
        take(box);
        astray += off;
        names.set(zone.location_code, { ...place, x: place.x - rect.x, y: place.y - rect.y });
      } else if (selected.has(zone.location_code)) {
        const tag = planNameWidth(zone.location_code, planNameSizes(zone)[0]) + 12, y = tagAbove(rect) ? rect.y - 16 : rect.y + rect.h + 18;
        take({ x: rect.x + rect.w / 2 - tag / 2, y: y - 10, w: tag, h: 20 });
      }
    }
    return { names, taken, astray };
  }

  const large = name(ordered.filter(item => !small(item.zone)), blocked), rest = ordered.filter(item => small(item.zone));
  let best = name(rest, large.taken, 12);
  for (const size of [11, 10]) {
    if (best.names.size === rest.length && best.astray === 0) break;
    const next = name(rest, large.taken, size);
    if (next.names.size > best.names.size || (next.names.size === best.names.size && next.astray < best.astray)) best = next;
  }
  return new Map([...large.names, ...best.names]);
}

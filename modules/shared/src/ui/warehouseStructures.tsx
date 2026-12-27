/**
 * MAP-01 — how each warehouse object is drawn: open shelving, storage bins, benches, docks, problem bins and cages.
 * Without a stock state it is shape only: an open shelf says nothing about what is on it. With one (VISUAL-SEMANTICS-01), each
 * address is a bay: a picking bin for recorded stock, an open bay for a confirmed zero, a closed one for anything not confirmed.
 */
import { memo, type ReactNode } from 'react';
import type { MapStockState, MapWorkState } from './IsometricCanvas.types.js';
import { RACK_LEVEL_HEIGHT, isoProject, type ScreenPoint, type Solid } from './warehouseGeometry.js';

export type StructureKind = 'floor' | 'area' | 'rack' | 'bin' | 'bench' | 'supplies' | 'dock' | 'cage' | 'container';
/** Places drawn by what is done there. Levels configured on them are shelves only when they have location codes of their own. */
export const STATION_ZONES: ReadonlySet<string> = new Set(['receive', 'ship', 'pack', 'returns', 'kitting', 'problem', 'quarantine']);
/** Building edge a dock opens to. */
export type DockBay = 'north' | 'south' | 'east' | 'west';

export function structureKind(type: string, zoneType: string | null | undefined, levels: number): StructureKind {
  if (type === 'warehouse') return 'floor';
  if (type === 'lane' || type === 'shelf') return 'area';
  if (levels > 1) return 'rack';
  if (zoneType === 'receive' || zoneType === 'ship') return 'dock';
  if (zoneType === 'pack' || zoneType === 'returns') return 'bench';
  if (zoneType === 'kitting') return 'supplies';
  // The type is the only record there is: warehouse services accept a 'problem' location as the Problem Bin, so it holds things.
  if (zoneType === 'problem') return 'container';
  if (zoneType === 'quarantine') return 'cage';
  return 'bin';
}

const SHELF = 0.1, DOCK = 0.14, CAGE_FLOOR = 0.05, BENCH_TOP = 0.4, SUPPLIES = 0.86, SKIRT = 0.14;
const TUB = 0.34, TUB_FLOOR = 0.1, WHEEL = 0.06, PORT = 0.62;
const BAY_ALONG = 0.4, BAY_DEEP = 0.35;

/** Height of the object as drawn, for anchors and for deciding what it hides. */
export function structureHeight(kind: StructureKind, levels: number): number {
  return kind === 'floor' || kind === 'area' ? 0 : kind === 'dock' ? DOCK : kind === 'container' ? TUB : kind === 'supplies' ? SUPPLIES : Math.max(1, levels) * RACK_LEVEL_HEIGHT;
}
/** Height of the surface that carries the object's name and status. */
export function surfaceHeight(kind: StructureKind, levels: number): number {
  return kind === 'rack' ? (levels - 1) * RACK_LEVEL_HEIGHT + SHELF : kind === 'cage' ? CAGE_FLOOR : kind === 'container' ? TUB_FLOOR : structureHeight(kind, levels);
}

export function polygonPoints(...points: ScreenPoint[]): string {
  return points.map(p => `${p.sx.toFixed(1)},${p.sy.toFixed(1)}`).join(' ');
}

type World = [number, number, number];
export interface StructureView { x: number; y: number; w: number; d: number; zoom: number; flipped: boolean }

const at = (v: StructureView, [x, y, z]: World) => isoProject(x, y, z, v.zoom, v.flipped);
const poly = (v: StructureView, points: World[]) => polygonPoints(...points.map(p => at(v, p)));
/** A shape painted on the floor. Walls and surfaces are polygons; paint is a path. */
const paint = (v: StructureView, points: World[]) => `M${poly(v, points).replace(/ /g, 'L')}Z`;
const lineWidth = (v: StructureView, w: number) => Number((w * Math.max(0.7, Math.min(1.7, v.zoom))).toFixed(2));
/** Many straight strokes as one element. */
const strokes = (v: StructureView, lines: Array<[World, World]>) => lines.map(([a, b]) => {
  const p = at(v, a), q = at(v, b);
  return `M${p.sx.toFixed(1)} ${p.sy.toFixed(1)}L${q.sx.toFixed(1)} ${q.sy.toFixed(1)}`;
}).join('');

const flat = ({ x, y, w, d }: StructureView, z: number): World[] => [[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]];
const frontLeft = ({ x, y, w, d }: StructureView, a: number, b: number): World[] => [[x, y + d, a], [x + w, y + d, a], [x + w, y + d, b], [x, y + d, b]];
const frontRight = ({ x, y, w, d }: StructureView, a: number, b: number): World[] => [[x + w, y, a], [x + w, y + d, a], [x + w, y + d, b], [x + w, y, b]];
const backLeft = ({ x, y, d }: StructureView, a: number, b: number): World[] => [[x, y, a], [x, y + d, a], [x, y + d, b], [x, y, b]];
const backRight = ({ x, y, w }: StructureView, a: number, b: number): World[] => [[x, y, a], [x + w, y, a], [x + w, y, b], [x, y, b]];

/** The two faces towards the viewer between two heights. */
export function frontFaces(v: StructureView, z0: number, z1: number): string[] {
  return [poly(v, frontLeft(v, z0, z1)), poly(v, frontRight(v, z0, z1))];
}
/** Outline of the object between two heights. */
export function silhouette(v: StructureView, z0: number, z1: number): string {
  const { x, y, w, d } = v;
  return poly(v, [[x, y, z1], [x + w, y, z1], [x + w, y, z0], [x + w, y + d, z0], [x, y + d, z0], [x, y + d, z1]]);
}

/**
 * The corners of an object, or of one level of it, marked like a viewfinder. This is how a search result is shown:
 * solid outlines belong to status, dashed ones to selection, and full colour to a work target.
 */
export function FocusCorners({ view: v, z0, z1 }: { view: StructureView; z0: number; z1: number }) {
  const { x, y, w, d } = v;
  const ring = ([[x, y, z1], [x + w, y, z1], [x + w, y, z0], [x + w, y + d, z0], [x, y + d, z0], [x, y + d, z1]] as World[]).map(p => at(v, p));
  const path = ring.map((p, i) => {
    const arm = (q: ScreenPoint) => {
      const length = Math.hypot(q.sx - p.sx, q.sy - p.sy) || 1, share = Math.min(0.3, 12 / length);
      return `${(p.sx + (q.sx - p.sx) * share).toFixed(1)} ${(p.sy + (q.sy - p.sy) * share).toFixed(1)}`;
    };
    return `M${arm(ring[(i + 5) % 6])}L${p.sx.toFixed(1)} ${p.sy.toFixed(1)}L${arm(ring[(i + 1) % 6])}`;
  }).join('');
  return (
    <>
      <path d={path} fill="none" stroke="var(--bg)" strokeWidth={4.5} strokeLinecap="round" strokeLinejoin="round" opacity={0.85} />
      <path d={path} fill="none" stroke="var(--ink)" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    </>
  );
}

/** The closed outline of one exact level, so it never reads as the rack around it. */
export function LevelRing({ code, view: v, z0, z1 }: { code: string; view: StructureView; z0: number; z1: number }) {
  const points = silhouette(v, z0, z1);
  return (
    <g data-level-ring={code} strokeLinejoin="round" fill="none">
      <polygon points={points} stroke="var(--bg)" strokeWidth={4.5} opacity={0.85} />
      <polygon points={points} stroke="var(--ink)" strokeWidth={2.2} />
    </g>
  );
}

/** Dock coordinates: along the open edge, then inwards from it. */
function dockAxes({ x, y, w, d }: StructureView, bay: DockBay) {
  const alongX = bay === 'north' || bay === 'south';
  const start = alongX ? x : y, length = alongX ? w : d, depth = alongX ? d : w;
  const from = start + (length * (1 - BAY_ALONG)) / 2;
  const point = (u: number, v: number, z: number): World => bay === 'south' ? [u, y + d - v, z] : bay === 'north' ? [u, y + v, z]
    : bay === 'east' ? [x + w - v, u, z] : [x + v, u, z];
  return { alongX, start, end: start + length, depth, from, to: from + length * BAY_ALONG, deep: depth * BAY_DEEP, point };
}

/** The surface that carries status, selection and stock colour. */
export function surfacePoints(v: StructureView, kind: StructureKind, levels: number, bay: DockBay | null | undefined, z = surfaceHeight(kind, levels)): string {
  if (kind !== 'dock' || !bay) return poly(v, flat(v, z));
  const b = dockAxes(v, bay);
  return poly(v, [b.point(b.start, 0, z), b.point(b.from, 0, z), b.point(b.from, b.deep, z), b.point(b.to, b.deep, z),
    b.point(b.to, 0, z), b.point(b.end, 0, z), b.point(b.end, b.depth, z), b.point(b.start, b.depth, z)]);
}

/** `tint` mixes an active colour (stock, destination, selection) into a structural shade; neutral returns it unchanged. */
type Tint = (shade: string, share: number) => string;

/** Thickness of a shelf as drawn. */
const LIP = 0.045;

/** One rack level: a thin shelf and nothing else, so that what stands behind the rack stays visible. */
interface RackLevelProps { view: StructureView; index: number; top: boolean; tint: Tint; tagged: boolean }
const sameView = (a: StructureView, b: StructureView) => a.x === b.x && a.y === b.y && a.w === b.w && a.d === b.d && a.zoom === b.zoom && a.flipped === b.flipped;
export const RackLevel = memo(function RackLevel({ view: v, index, top, tint, tagged }: RackLevelProps) {
  // Below this zoom the lit strip and the plate would be thinner than a pixel or two.
  const fine = v.zoom >= 0.45;
  const a = index * RACK_LEVEL_HEIGHT, shelf = a + SHELF;
  const [left, right] = frontFaces(v, shelf - LIP, shelf);
  const { x, y, w, d } = v;
  return (
    <>
      {/* The open space of the level still answers the pointer. */}
      <polygon points={silhouette(v, a, a + RACK_LEVEL_HEIGHT)} fill="transparent" />
      <polygon points={left} fill={tint('var(--map-edge)', 85)} />
      <polygon points={right} fill={tint('var(--map-edge-2)', 85)} />
      {!top && <polygon points={poly(v, flat(v, shelf))} fill={tint('var(--map-deck)', 50)} />}
      {/* The front of the shelf catches the light, which separates it from the one above. */}
      {!top && fine && <polygon points={poly(v, flat({ ...v, y: y + d * 0.62, d: d * 0.38 }, shelf))} fill={tint('var(--map-top)', 35)} />}
      {tagged && fine && <polygon fill="var(--map-tag)" points={poly(v, [[x + w * 0.1, y + d, shelf - LIP], [x + w * 0.42, y + d, shelf - LIP],
        [x + w * 0.42, y + d, shelf], [x + w * 0.1, y + d, shelf]])} />}
    </>
  );
}, (a, b) => a.index === b.index && a.top === b.top && a.tint === b.tint && a.tagged === b.tagged && sameView(a.view, b.view));

/** One address of a storage structure and what is recorded there. */
export interface StockBay { state: MapStockState | 'unknown' }
/** Height of the shelf of a level. The structure is open in every state, so this never depends on the stock. */
export const shelfHeight = (index: number) => index * RACK_LEVEL_HEIGHT + SHELF;

/** Nothing on this shelf is confirmed: a few thin upright lines on the shelf itself, so that nothing in or behind the rack is covered. */
export function UnconfirmedShelf({ view: v, z }: { view: StructureView; z: number }) {
  const { x, y, w, d } = v, count = Math.max(4, Math.min(7, Math.round((w + d) * 2)));
  // Lines of equal x - y are upright on the screen, unlike every edge of a rack.
  const lines = Array.from({ length: count - 1 }, (_, i) => ((i + 1) / count) * (w + d) - d).map((t): [World, World] => [[x + Math.max(t, 0), y + Math.max(-t, 0), z], [x + Math.min(w, d + t), y + Math.min(d, w - t), z]]);
  return <path data-unconfirmed="" d={strokes(v, lines)} fill="none" stroke="var(--map-edge)" strokeWidth={lineWidth(v, 0.9)} opacity={0.8} style={{ pointerEvents: 'none' }} />;
}

/**
 * Stock is recorded at this address. One open-front picking bin whatever the number of units or products: it never shows
 * how much, how full, or which container is really there. `x` and `y` are its rear corner, `z` the surface it rests on.
 */
export function StockBin({ code, view, x, y, z, w, d, height }: { code: string; view: StructureView; x: number; y: number; z: number; w: number; d: number; height: number }) {
  const v = { ...view, x, y, w, d }, back = z + height, lip = z + height * 0.38, bend = y + d * 0.45;
  // A side wall is full height at the back and slopes down to the lip at the front.
  const wall = (at: number): World[] => [[at, y, z], [at, y + d, z], [at, y + d, lip], [at, bend, back], [at, y, back]];
  return (
    <g data-stock-bin={code} style={{ pointerEvents: 'none' }}>
      <polygon data-bin-side="back" points={poly(v, backRight(v, z, back))} fill="var(--map-parcel-top)" />
      <polygon points={poly(v, wall(x))} fill="var(--map-parcel)" />
      <polygon points={poly(v, flat(v, z))} fill="var(--map-recess-2)" />
      <polygon points={poly(v, wall(x + w))} fill="var(--map-parcel-2)" />
      <polygon data-bin-side="front" points={poly(v, frontLeft(v, z, lip))} fill="var(--map-parcel)" />
      {/* The rim separates the open inside from the walls. */}
      <path d={strokes(v, [[[x, y + d, lip], [x + w, y + d, lip]], [[x + w, y + d, lip], [x + w, bend, back]], [[x + w, bend, back], [x + w, y, back]]])} fill="none" stroke="var(--map-parcel-tape)" strokeWidth={lineWidth(v, 0.7)} strokeLinejoin="round" />
    </g>
  );
}

/** The bin of one address, resting on a shelf: in proportion to the footprint, so that neighbouring bins stay apart. */
export function ShelfBin({ code, view: v, index }: { code: string; view: StructureView; index: number }) {
  const w = v.w * 0.6, d = v.d * 0.62, room = RACK_LEVEL_HEIGHT - LIP;
  return <StockBin code={code} view={v} x={v.x + (v.w - w) / 2} y={v.y + (v.d - d) * 0.6} z={shelfHeight(index)} w={w} d={d} height={room * 0.6} />;
}

/**
 * Stock is recorded on the rack itself while its levels are addresses of their own. A small sign with a bin hangs from the
 * front of the frame: it belongs to the rack, and stands on none of its shelves.
 */
export function RackStockSign({ code, view: v, height }: { code: string; view: StructureView; height: number }) {
  const w = Math.min(0.42, v.w * 0.4), top = height - 0.02, low = top - 0.22, y = v.y + v.d;
  const on = (u: number, h: number): World => [v.x + 0.04 + w * u, y, low + (top - low) * h];
  return (
    <g data-rack-stock={code} style={{ pointerEvents: 'none' }}>
      <polygon points={poly(v, [on(0, 0), on(1, 0), on(1, 1), on(0, 1)])} fill="var(--map-tag)" stroke="var(--map-post)" strokeWidth={lineWidth(v, 0.8)} strokeLinejoin="round" />
      <polygon points={poly(v, [on(0.2, 0.2), on(0.8, 0.2), on(0.8, 0.45), on(0.5, 0.8), on(0.2, 0.8)])} fill="var(--map-parcel-2)" />
    </g>
  );
}

/** How work is drawn on a shelf: every state differs in strength and edge as well as colour. The legend uses the same values. */
export const WORK_HIGHLIGHT: Record<MapWorkState, { name: string; color: string; fill: number; edge: number }> = {
  action: { name: 'Action required', color: 'var(--warning-ink)', fill: 0.5, edge: 1.4 },
  progress: { name: 'In progress', color: 'var(--space-azure)', fill: 0.25, edge: 1 },
  attention: { name: 'Needs attention', color: 'var(--critical-ink)', fill: 0.75, edge: 2.2 },
};
/** New work pulses twice, calmly, and then stays as it is. Without the keyframes (reduced motion) nothing moves. */
export const NewWorkMotion = () => <style>{'@media (prefers-reduced-motion: no-preference){@keyframes map-new-work{50%{opacity:.35}}}'}</style>;
/** Work at one address: on its own shelf or surface, or, for a whole rack, on the ground around it. */
export function WorkSurface({ code, state, points, place, isNew }: { code: string; state: MapWorkState; points: string; place?: 'ground'; isNew?: boolean }) {
  const { color, fill, edge } = WORK_HIGHLIGHT[state];
  return <polygon data-work={code} data-work-state={state} data-work-place={place} data-work-new={isNew ? '' : undefined} points={points} fill={color} fillOpacity={fill}
    stroke={color} strokeWidth={edge} strokeLinejoin="round" style={{ pointerEvents: 'none', animation: isNew ? 'map-new-work 1.4s ease-in-out 2' : undefined }} />;
}
/** The ground around a rack: a narrow border that never reaches the ground of a neighbour. `others` may include the rack itself. */
export function groundAround(s: Solid, others: readonly Solid[]) {
  const reach = (across: (o: Solid) => boolean, gap: (o: Solid) => number) => others.reduce((most, o) => {
    const free = o !== s && across(o) ? gap(o) : -1;
    return free < 0 ? most : Math.min(most, Math.max(0.02, free / 2 - 0.01));
  }, 0.24);
  const inRow = (o: Solid) => o.y < s.y + s.d && o.y + o.d > s.y, inColumn = (o: Solid) => o.x < s.x + s.w && o.x + o.w > s.x;
  const left = reach(inRow, o => s.x - o.x - o.w), right = reach(inRow, o => o.x - s.x - s.w), back = reach(inColumn, o => s.y - o.y - o.d), front = reach(inColumn, o => o.y - s.y - s.d);
  return { x: s.x - left, y: s.y - back, w: s.w + left + right, d: s.d + back + front };
}
export const STOCK_NAME: Record<StockBay['state'], string> = { stocked: 'Stock recorded', empty: 'Confirmed empty', below: 'Stock discrepancy, recorded below zero', unknown: 'Stock unknown' };

const Strokes = ({ view, lines, width, color = 'var(--map-post)' }: { view: StructureView; lines: Array<[World, World]>; width: number; color?: string }) => (
  <path d={strokes(view, lines)} fill="none" stroke={color} strokeWidth={lineWidth(view, width)} strokeLinecap="round" style={{ pointerEvents: 'none' }} />
);

/** The uprights one can see: two at the front and one at the open end. The one behind the shelves is left out. */
export function RackPosts({ view, levels, color }: { view: StructureView; levels: number; color?: string }) {
  const { x, y, w, d } = view, h = levels * RACK_LEVEL_HEIGHT;
  const feet: Array<[number, number]> = [[x, y + d], [x + w, y + d], [x + w, y]];
  return <path data-uprights="" d={strokes(view, feet.map(([px, py]) => [[px, py, 0], [px, py, h]]))} fill="none" stroke={color ?? 'var(--map-post)'} strokeWidth={lineWidth(view, 1.5)} strokeLinecap="round" style={{ pointerEvents: 'none' }} />;
}

/** Everything of a single-level object except the surface that carries its status. */
export function StationBody({ view: v, kind, zoneType, bay, tint }: { view: StructureView; kind: StructureKind; zoneType: string; bay?: DockBay | null; tint: Tint }): ReactNode {
  const { x, y, w, d } = v;
  const side = tint('var(--map-side)', 60), side2 = tint('var(--map-side-2)', 60);
  if (kind === 'bench') {
    const g = 0.06, inner = { ...v, x: x + g, y: y + g, w: w - 2 * g, d: d - 2 * g };
    const [left, right] = frontFaces(v, BENCH_TOP, RACK_LEVEL_HEIGHT);
    const feet: Array<[number, number]> = [[x + g, y + g], [x + g, y + d - g], [x + w - g, y + d - g], [x + w - g, y + g]];
    return (
      <>
        {/* A packing table is open underneath. Other benches keep a panel and a shelf. */}
        {zoneType !== 'pack' && (
          <>
            <polygon points={poly(v, backRight(inner, 0, BENCH_TOP))} fill={tint('var(--map-recess)', 40)} />
            <polygon points={poly(v, backLeft(inner, 0, BENCH_TOP))} fill={tint('var(--map-recess-2)', 40)} />
            <polygon data-part="lower-shelf" points={poly(v, flat(inner, 0.1))} fill={tint('var(--map-deck)', 40)} />
          </>
        )}
        <Strokes view={v} width={2} lines={feet.map(([px, py]) => [[px, py, 0], [px, py, BENCH_TOP]])} />
        <polygon points={left} fill={tint('var(--map-edge)', 70)} />
        <polygon points={right} fill={tint('var(--map-edge-2)', 70)} />
      </>
    );
  }
  if (kind === 'supplies') {
    // A shelving unit for packing supplies. Flat cartons and rolls are part of the drawing, in the colours of the structure: never a sign of stock.
    const alongX = w >= d, long = alongX ? w : d, start = alongX ? x : y, front = alongX ? y + d * 0.84 : x + w * 0.84, back = alongX ? y + d * 0.4 : x + w * 0.4;
    const on = (along: number, deep: number, z: number): World => alongX ? [along, deep, z] : [deep, along, z];
    const middle = 0.44, r = Math.min(0.15, long * 0.12, (SUPPLIES - middle) * 0.4);
    const disc = (along: number, deep: number, size: number) => poly(v, Array.from({ length: 14 }, (_, i) => on(along + size * Math.cos((i * Math.PI) / 7), deep, middle + r + size * Math.sin((i * Math.PI) / 7))));
    const rolls = [0.24, 0.5, 0.76].map(u => start + long * u), sheet = long * 0.075;
    const cartons = [0.29, 0.25, 0.29, 0.21, 0.27, 0.23, 0.29].map((top, i) => ({ from: start + long * 0.14 + i * sheet * 1.42, top: 0.12 + top }));
    const [left, right] = frontFaces(v, SUPPLIES - 0.06, SUPPLIES), edge = tint('var(--map-edge-2)', 60);
    const board = (z: number) => <polygon points={poly(v, flat(v, z))} fill={tint('var(--map-deck)', 40)} stroke={tint('var(--map-edge)', 60)} strokeWidth={0.8} />;
    return (
      <>
        <polygon points={poly(v, backRight(v, 0, SUPPLIES))} fill={tint('var(--map-recess)', 40)} />
        <polygon points={poly(v, backLeft(v, 0, SUPPLIES))} fill={tint('var(--map-recess-2)', 40)} />
        <Strokes view={v} width={2} lines={[[[x, y, 0], [x, y, SUPPLIES]]]} />
        {board(0.1)}
        <g data-part="supplies" style={{ pointerEvents: 'none' }} stroke={edge} strokeWidth={0.7} strokeLinejoin="round">
          {cartons.map(({ from, top }) => <polygon key={from} points={poly(v, [on(from, front, 0.12), on(from + sheet, front, 0.12), on(from + sheet, front, top), on(from, front, top)])} fill="var(--map-side)" />)}
        </g>
        {board(middle)}
        <g data-part="supplies" style={{ pointerEvents: 'none' }} stroke={edge} strokeWidth={0.7} strokeLinejoin="round">
          {rolls.map(along => (
            <g key={along}>
              <polygon points={disc(along, back, r)} fill="var(--map-side-2)" />
              <polygon points={disc(along, front, r)} fill="var(--map-top)" />
              <polygon points={disc(along, front, r * 0.4)} fill="var(--map-edge)" />
            </g>
          ))}
        </g>
        <Strokes view={v} width={2} lines={[[x, y + d], [x + w, y + d], [x + w, y]].map(([px, py]) => [[px, py, 0], [px, py, SUPPLIES]])} />
        <polygon points={left} fill={tint('var(--map-edge)', 70)} />
        <polygon points={right} fill={tint('var(--map-edge-2)', 70)} />
      </>
    );
  }
  if (kind === 'dock' && bay) {
    const b = dockAxes(v, bay), main = b.alongX ? side : side2, cross = b.alongX ? side2 : side;
    const wall = (u0: number, u1: number, inward: number) => poly(v, [b.point(u0, inward, 0), b.point(u1, inward, 0), b.point(u1, inward, DOCK), b.point(u0, inward, DOCK)]);
    const [left, right] = frontFaces(v, 0, DOCK);
    if (bay === 'north' || bay === 'west') return <><polygon points={left} fill={side} /><polygon points={right} fill={side2} /></>;
    return (
      <>
        <polygon points={wall(b.from, b.to, b.deep)} fill={main} />
        <polygon points={poly(v, [b.point(b.from, 0, 0), b.point(b.from, b.deep, 0), b.point(b.from, b.deep, DOCK), b.point(b.from, 0, DOCK)])} fill={cross} />
        <polygon points={wall(b.start, b.from, 0)} fill={main} />
        <polygon points={wall(b.to, b.end, 0)} fill={main} />
        <polygon points={b.alongX ? right : left} fill={cross} />
      </>
    );
  }
  if (kind === 'container') {
    // An open tub on wheels: the back walls from inside, then the front walls from outside.
    const [left, right] = frontFaces(v, WHEEL, TUB), t = Math.min(w, d) * 0.12;
    const wheels: Array<[number, number]> = [[x + t, y + d], [x + w - t, y + d], [x + w, y + d - t], [x + w, y + t]];
    return (
      <>
        <polygon points={poly(v, backRight(v, TUB_FLOOR, TUB))} fill={tint('var(--map-recess)', 45)} />
        <polygon points={poly(v, backLeft(v, TUB_FLOOR, TUB))} fill={tint('var(--map-recess-2)', 45)} />
        <Strokes view={v} width={3.4} lines={wheels.map(([px, py]) => [[px, py, 0.02], [px, py, WHEEL]])} />
        <polygon points={left} fill={side} />
        <polygon points={right} fill={side2} />
        <Strokes view={v} width={2} color={tint('var(--map-edge-2)', 70)} lines={[[[x, y, TUB], [x + w, y, TUB]], [[x + w, y, TUB], [x + w, y + d, TUB]],
          [[x + w, y + d, TUB], [x, y + d, TUB]], [[x, y + d, TUB], [x, y, TUB]]]} />
      </>
    );
  }
  const height = kind === 'dock' ? DOCK : kind === 'cage' ? CAGE_FLOOR : RACK_LEVEL_HEIGHT;
  const [left, right] = frontFaces(v, 0, height);
  if (kind === 'cage') {
    const bars = Array.from({ length: 7 }, (_, i) => i / 6).flatMap((u): Array<[World, World]> => [
      [[x + w * u, y, CAGE_FLOOR], [x + w * u, y, RACK_LEVEL_HEIGHT]], [[x, y + d * u, CAGE_FLOOR], [x, y + d * u, RACK_LEVEL_HEIGHT]]]);
    const h = RACK_LEVEL_HEIGHT;
    return (
      <>
        <polygon points={left} fill={side} />
        <polygon points={right} fill={side2} />
        <polygon points={poly(v, backRight(v, CAGE_FLOOR, h))} fill={tint('var(--map-deck)', 40)} />
        <polygon points={poly(v, backLeft(v, CAGE_FLOOR, h))} fill={tint('var(--map-side)', 40)} />
        <Strokes view={v} width={0.8} color="var(--map-edge)" lines={bars} />
        <Strokes view={v} width={1.6} lines={[[[x, y, 0], [x, y, h]], [[x + w, y, 0], [x + w, y, h]], [[x, y + d, 0], [x, y + d, h]],
          [[x, y, h], [x + w, y, h]], [[x, y, h], [x, y + d, h]]]} />
      </>
    );
  }
  return (
    <>
      <polygon points={left} fill={side} />
      <polygon points={right} fill={side2} />
      {kind === 'bin' && <polygon fill={tint('var(--map-edge)', 50)} style={{ pointerEvents: 'none' }}
        points={poly(v, [[x + w * 0.3, y + d, 0.3], [x + w * 0.7, y + d, 0.3], [x + w * 0.7, y + d, 0.4], [x + w * 0.3, y + d, 0.4]])} />}
    </>
  );
}

/** What tells a station apart: the screen on a packing table, and the port and direction of a dock. */
export function StationMarks({ view: v, kind, zoneType, bay, flow }: { view: StructureView; kind: StructureKind; zoneType: string; bay?: DockBay | null; flow?: DockBay | null }): ReactNode {
  const { x, y, w, d } = v;
  if (kind === 'bench') {
    if (zoneType !== 'pack') return null;
    // Stands along the back of the longer side, so it faces the viewer in both views.
    const alongX = w >= d, half = Math.min(0.32, Math.max(w, d) * 0.17), top = RACK_LEVEL_HEIGHT;
    const u = (alongX ? x + w * 0.76 : y + d * 0.76), back = alongX ? y + d * 0.3 : x + w * 0.3;
    const point = (along: number, z: number): World => alongX ? [along, back, z] : [back, along, z];
    const panel = (inset: number) => poly(v, [point(u - half + inset, top + 0.12 + inset), point(u + half - inset, top + 0.12 + inset),
      point(u + half - inset, top + 0.5 - inset), point(u - half + inset, top + 0.5 - inset)]);
    return (
      <g data-part="screen" style={{ pointerEvents: 'none' }}>
        <Strokes view={v} width={2} lines={[[point(u, top), point(u, top + 0.14)], [point(u - half * 0.45, top), point(u + half * 0.45, top)]]} />
        <polygon points={panel(0)} fill="var(--map-post)" />
        <polygon points={panel(0.045)} fill="var(--map-screen)" />
      </g>
    );
  }
  if (kind !== 'dock' || !(bay ?? flow)) return null;
  const inbound = zoneType === 'receive';
  if (!bay) {
    // No opening is known: the direction of goods is painted on the platform, and nothing claims where the door is.
    const b = dockAxes(v, flow!), mid = (b.start + b.end) / 2, near = b.depth * 0.08, far = b.depth * 0.5;
    const tip = inbound ? far : near, tail = inbound ? near : far, half = Math.min((b.end - b.start) * 0.17, (far - near) * 0.5);
    const neck = tip + (inbound ? -1 : 1) * Math.min((far - near) * 0.5, half * 1.15), on = (u: number, inward: number) => b.point(u, inward, DOCK);
    return (
      <path data-dock-arrow={inbound ? 'in' : 'out'} fill="var(--map-post)" style={{ pointerEvents: 'none' }}
        d={paint(v, [on(mid, tip), on(mid + half, neck), on(mid + half * 0.36, neck), on(mid + half * 0.36, tail),
          on(mid - half * 0.36, tail), on(mid - half * 0.36, neck), on(mid - half, neck)])} />
    );
  }
  const b = dockAxes(v, bay), mid = (b.from + b.to) / 2;
  // The arrow crosses the threshold, so its direction reads against the opening rather than inside it.
  const length = Math.max(b.deep, Math.min(1, b.depth * 0.6)), far = b.deep * 0.9, near = far - length;
  const tip = inbound ? far : near, tail = inbound ? near : far;
  const half = Math.min((b.to - b.from) * 0.26, length * 0.34), neck = tip + (inbound ? -1 : 1) * Math.min(length * 0.5, half * 1.25);
  const ground = (u: number, inward: number) => b.point(u, inward, 0);
  return (
    <>
      <path d={paint(v, [ground(b.from, 0), ground(b.to, 0), ground(b.to, b.deep), ground(b.from, b.deep)])} fill="var(--map-recess-2)" style={{ pointerEvents: 'none' }} />
      <path data-dock-arrow={inbound ? 'in' : 'out'} fill="var(--map-post)" style={{ pointerEvents: 'none' }}
        d={paint(v, [ground(mid, tip), ground(mid + half, neck), ground(mid + half * 0.36, neck), ground(mid + half * 0.36, tail),
          ground(mid - half * 0.36, tail), ground(mid - half * 0.36, neck), ground(mid - half, neck)])} />
      {/* The opening in the building: two posts and a beam, on the edge the merchant chose. */}
      <g data-dock-port={bay}>
        <Strokes view={v} width={2.6} lines={[[b.point(b.from, 0, 0), b.point(b.from, 0, PORT)], [b.point(b.to, 0, 0), b.point(b.to, 0, PORT)], [b.point(b.from, 0, PORT), b.point(b.to, 0, PORT)]]} />
      </g>
    </>
  );
}

/** Floor slab edge and a two-metre grid for scale. */
export function FloorSlab({ view: v }: { view: StructureView }) {
  const [left, right] = frontFaces(v, -SKIRT, 0);
  const lines: Array<[World, World]> = [];
  for (let i = 2; i < v.w; i += 2) lines.push([[v.x + i, v.y, 0], [v.x + i, v.y + v.d, 0]]);
  for (let i = 2; i < v.d; i += 2) lines.push([[v.x, v.y + i, 0], [v.x + v.w, v.y + i, 0]]);
  return (
    <>
      <polygon points={left} fill="var(--map-floor-edge)" />
      <polygon points={right} fill="var(--map-line)" />
      <path d={strokes(v, lines)} fill="none" stroke="var(--map-line)" strokeWidth={0.5} opacity={0.55} style={{ pointerEvents: 'none' }} />
    </>
  );
}

/** Soft contact shadows of every standing object, as two shapes under all of them. An open object casts only the lighter one. */
export function ContactShadows({ solids, zoom, flipped }: { solids: ReadonlyArray<Solid & { open?: boolean }>; zoom: number; flipped: boolean }) {
  return (
    <g fill="var(--map-shadow)" style={{ pointerEvents: 'none' }}>
      {[[0.04, 0.1], [0.08, 0.22]].map(([shift, grow], i) => (
        <path key={shift} d={solids.filter(s => i > 0 || !s.open).map(s => `M${polygonPoints(...flat({ x: s.x + shift, y: s.y + shift, w: s.w + grow - shift, d: s.d + grow - shift, zoom, flipped }, 0)
          .map(([x, y, z]) => isoProject(x, y, z, zoom, flipped))).replace(/ /g, 'L')}Z`).join('')} />
      ))}
    </g>
  );
}

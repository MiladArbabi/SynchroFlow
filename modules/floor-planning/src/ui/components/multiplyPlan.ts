// modules/floor-planning/src/ui/components/multiplyPlan.ts
//
// MAP-02 M02 — what Multiply would create, worked out before anything is saved.
// Pure: the plan drives the preview, the messages and the request alike, so the
// saved locations are the previewed ones.

import type { WarehouseZone } from '../pages/FloorPlanningModuleFT2.js';
import { FLOOR_PLANNING_COMPONENTS, sequentialLocationCodes } from './floorPlanningComponents.js';
import { floorOverlap, nearestFreeOffset, noRoomMessage, toMillimetre, zoneRect, zonesOutsideFloor, type Floor, type FloorRect } from './floorSpace.js';
import { parseGeometryInput } from './warehouseBoundary.js';

export const MAX_NEW_LOCATIONS = 100;
/** Below this, people and carts may not pass. A gap of 0 is a deliberate back-to-back row. */
const PASSABLE_GAP = 1;

export type MultiplyForm = { name: string; rows: string; columns: string; rowGap: string; columnGap: string };

/** One copy beside the original: no gap between columns, a passable gap between rows. */
export const initialMultiplyForm = (sources: readonly WarehouseZone[]): MultiplyForm =>
  ({ name: `${sources[0]?.location_code ?? ''}-COPY`, rows: '1', columns: '1', rowGap: '1', columnGap: '0' });

export type PlannedCopy = { code: string; source: WarehouseZone; rect: FloorRect; conflict: boolean };

export type MultiplyPlan = {
  /** The only copy of one location keeps a name the merchant chooses. */
  named: boolean;
  errors: Partial<Record<keyof MultiplyForm, string>>;
  /** Number of new locations; null while rows or columns are invalid. */
  total: number | null;
  /** In the order the server creates them: copy by copy, left to right and then down. */
  copies: PlannedCopy[];
  offsets: Array<{ x: number; y: number }>;
  problem: string | null;
  guidance: string | null;
  ready: boolean;
};

function parseCount(raw: string): { value?: number; error?: string } {
  const value = Number(raw.trim());
  return /^\d+$/.test(raw.trim()) && value >= 1 ? { value } : { error: 'Enter a whole number, 1 or more.' };
}

function parseGap(raw: string): { value?: number; error?: string } {
  const parsed = parseGeometryInput(raw, 'position_x');
  return parsed.value === undefined ? { error: parsed.error ?? 'Enter a gap in metres, 0 or more.' } : parsed;
}

const codePrefix = (zone: WarehouseZone) =>
  FLOOR_PLANNING_COMPONENTS.find(item => item.type === zone.type && item.zone_type === zone.zone_type)?.codePrefix ?? null;

function outline(rects: readonly FloorRect[]): FloorRect {
  const x = Math.min(...rects.map(rect => rect.x));
  const y = Math.min(...rects.map(rect => rect.y));
  return { x, y, w: toMillimetre(Math.max(...rects.map(rect => rect.x + rect.w)) - x), d: toMillimetre(Math.max(...rects.map(rect => rect.y + rect.d)) - y) };
}

type Item = { type: WarehouseZone['type']; rect: FloorRect };

/** Where the whole grid goes: open floor first, then any place where every copy fits. */
function placeGrid(items: Item[], wanted: { x: number; y: number }, floorZones: readonly WarehouseZone[], floor: Floor | null) {
  const whole = outline(items.map(item => item.rect));
  const solid = [...new Set(items.map(item => item.type))].map(type => ({ type, rect: whole }));
  return nearestFreeOffset(solid, wanted, floorZones, floor)
    ?? nearestFreeOffset(items, wanted, floorZones, floor)
    // Aisles may cross, although nobody wants that while there is room.
    ?? nearestFreeOffset(items, wanted, floorZones.filter(zone => zone.type !== 'lane'), floor);
}

/** The nearest inactive location that holds this one. The server accepts no new location below it, not even an inactive copy. */
function inactiveAncestor(source: WarehouseZone, locations: readonly WarehouseZone[]): string | null {
  const byCode = new Map(locations.map(zone => [zone.location_code, zone]));
  const seen = new Set<string>();
  let code = source.parent_location_code;
  while (code && !seen.has(code)) {
    seen.add(code);
    const parent = byCode.get(code);
    if (!parent) return null;
    if (parent.active === false) return code;
    code = parent.parent_location_code;
  }
  return null;
}

export function planMultiply({ form, sources, floorZones, locations = floorZones, existingCodes, floor }: {
  form: MultiplyForm;
  sources: readonly WarehouseZone[];
  /** Everything on the floor as drawn, the sources included. */
  floorZones: readonly WarehouseZone[];
  /** Every known location, also the ones that are not on the floor: a parent may be one of them. */
  locations?: readonly WarehouseZone[];
  existingCodes: readonly string[];
  floor: Floor | null;
}): MultiplyPlan {
  const rows = parseCount(form.rows);
  const columns = parseCount(form.columns);
  const rowGap = parseGap(form.rowGap);
  const columnGap = parseGap(form.columnGap);
  const total = rows.value && columns.value ? rows.value * columns.value * sources.length : null;
  const named = total === 1;
  const name = form.name.trim().toUpperCase();
  const plan: MultiplyPlan = {
    named, total, copies: [], offsets: [], problem: null, guidance: null, ready: false,
    errors: { rows: rows.error, columns: columns.error, rowGap: rowGap.error, columnGap: columnGap.error,
      name: !named ? undefined : !name ? 'Enter a name.'
        : existingCodes.some(code => code.toUpperCase() === name) ? 'This name already exists.' : undefined },
  };
  if (total !== null && total > MAX_NEW_LOCATIONS) {
    return { ...plan, problem: `This would create ${total} new locations. Create at most ${MAX_NEW_LOCATIONS} at a time.` };
  }
  if (!rows.value || !columns.value || rowGap.value === undefined || columnGap.value === undefined || sources.length === 0) return plan;

  const narrow = (count: number, gap: number) => count > 1 && gap > 0 && gap < PASSABLE_GAP;
  if (narrow(rows.value, rowGap.value) || narrow(columns.value, columnGap.value)) {
    plan.guidance = 'A gap below 1 m is narrow. Check that people and carts can get through, or use 0 to place them back to back.';
  }

  const rects = sources.map(source => zoneRect(source)!);
  const whole = outline(rects);
  const step = { x: whole.w + columnGap.value, y: whole.d + rowGap.value };
  const grid = Array.from({ length: rows.value * columns.value }, (_, index) => ({
    x: toMillimetre((index % columns.value!) * step.x), y: toMillimetre(Math.floor(index / columns.value!) * step.y) }));
  const moved = (rect: FloorRect, by: { x: number; y: number }): FloorRect => ({ ...rect, x: toMillimetre(rect.x + by.x), y: toMillimetre(rect.y + by.y) });

  const items = grid.flatMap(by => sources.map((source, index) => ({ type: source.type, rect: moved(rects[index], by) })));
  const wanted = { x: step.x, y: 0 };
  const free = placeGrid(items, wanted, floorZones, floor);
  let start = free ?? wanted;
  if (!free && floor) {
    // Nothing fits: show it as far on the floor as possible, so the merchant sees what is in the way.
    const all = outline(items.map(item => item.rect));
    start = { x: Math.max(floor.x - all.x, Math.min(wanted.x, floor.x + floor.width - all.x - all.w)),
      y: Math.max(floor.y - all.y, Math.min(wanted.y, floor.y + floor.depth - all.y - all.d)) };
  }
  plan.offsets = grid.map(by => ({ x: toMillimetre(start.x + by.x), y: toMillimetre(start.y + by.y) }));

  const nextCode = sequentialLocationCodes(existingCodes);
  const unnumbered = named ? undefined : sources.find(source => !codePrefix(source));
  const bins = floorZones.flatMap(zone => zone.type === 'bin' ? [zoneRect(zone)] : []);
  const placed = plan.offsets.flatMap(by => sources.map((source, index) => ({ source, rect: moved(rects[index], by) })));
  plan.copies = placed.map(({ source, rect }, index) => {
    const prefix = codePrefix(source);
    const outside = floor !== null && zonesOutsideFloor([{ location_code: '', type: source.type, position_x: rect.x, position_y: rect.y, width: rect.w, depth: rect.d }], floor).length > 0;
    return {
      code: named ? name : prefix ? nextCode(prefix) : source.location_code,
      source, rect,
      conflict: outside || source.type === 'bin' && (bins.some(bin => floorOverlap(rect, bin) > 0)
        || placed.some((other, position) => position !== index && other.source.type === 'bin' && floorOverlap(rect, other.rect) > 0)),
    };
  });

  const conflicts = plan.copies.filter(copy => copy.conflict).length;
  const blocked = sources.map(source => ({ source, parent: inactiveAncestor(source, locations) })).find(({ parent }) => parent);
  if (blocked) {
    plan.problem = `${blocked.source.location_code} belongs to ${blocked.parent}, which is inactive. New locations cannot be added there. Activate ${blocked.parent} first, then multiply.`;
  } else if (unnumbered) {
    plan.problem = `${unnumbered.location_code} (${unnumbered.zone_type ?? unnumbered.type}) has no number series, so its copies cannot be named automatically. Multiply it on its own, one copy at a time.`;
  } else if (conflicts > 0) {
    plan.problem = grid.length === 1
      ? noRoomMessage(sources.length === 1 ? `a copy of ${sources[0].location_code}` : 'a copy of this selection')
      : `${conflicts} of ${plan.copies.length} new locations do not fit: they are crossed out on the plan. Use fewer rows or columns, or smaller gaps.`;
  }
  plan.ready = plan.problem === null && Object.values(plan.errors).every(error => !error);
  return plan;
}

/** "PICK-08 to PICK-13, PACK-04" — the new codes, one range per number series. */
export function describeCodes(copies: readonly PlannedCopy[]): string {
  const ranges = new Map<string, string[]>();
  for (const { code } of copies) {
    const prefix = code.replace(/-\d+$/, '');
    ranges.set(prefix, [...(ranges.get(prefix) ?? []), code]);
  }
  return [...ranges.values()].map(codes => codes.length === 1 ? codes[0] : `${codes[0]} to ${codes[codes.length - 1]}`).join(', ');
}

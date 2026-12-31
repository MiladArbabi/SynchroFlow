// The rows of the Locations & labels window: hierarchy, addresses and the three states, which never depend on each other.
import { formatLocationAddress, isInsideStorage, locationLabelState } from '@lasyncro/shared';
import type { LocationLabelState } from '@lasyncro/shared';
import type { WarehouseZone } from '@lasyncro/shared/ui';

export type LocationRow = {
  code: string;
  zone: WarehouseZone;
  address: string;
  /** 0 for a location directly on the warehouse floor. */
  depth: number;
  /** The location it is inside, never the warehouse itself. */
  parent: string | null;
  /** Everything inside it, at any depth. */
  inside: string[];
  active: boolean;
  placed: boolean;
  /** Its place comes from the rack or shelf it is part of. */
  inherited: boolean;
  label: LocationLabelState;
};

export type LocationFilters = { query: string; status: 'all' | 'active' | 'inactive'; map: 'all' | 'placed' | 'unplaced'; label: 'all' | LocationLabelState | 'outstanding'; zone: string };
export const NO_FILTERS: LocationFilters = { query: '', status: 'all', map: 'all', label: 'all', zone: 'all' };

const byName = (a: WarehouseZone, b: WarehouseZone) => a.location_code.localeCompare(b.location_code, undefined, { numeric: true });

/** Every location except the warehouse itself, each one directly after the location it is inside. */
export function locationRows(zones: readonly WarehouseZone[]): LocationRow[] {
  const byCode = new Map(zones.map((zone) => [zone.location_code, zone]));
  const listed = zones.filter((zone) => zone.type !== 'warehouse').slice().sort(byName);
  const parentOf = (zone: WarehouseZone) => {
    const parent = zone.parent_location_code ? byCode.get(zone.parent_location_code) : undefined;
    return parent && parent.type !== 'warehouse' ? parent : undefined;
  };
  const children = new Map<string, WarehouseZone[]>();
  for (const zone of listed) {
    const parent = parentOf(zone);
    if (parent) children.set(parent.location_code, [...(children.get(parent.location_code) ?? []), zone]);
  }
  const placeOf = (zone: WarehouseZone, seen = new Set<string>()): { placed: boolean; inherited: boolean } => {
    const parent = parentOf(zone);
    if (parent && !seen.has(zone.location_code) && isInsideStorage({ type: zone.type, parent_type: parent.type })) {
      return { placed: placeOf(parent, seen.add(zone.location_code)).placed, inherited: true };
    }
    return { placed: zone.position_x != null && zone.position_y != null, inherited: false };
  };
  const rows: LocationRow[] = [], seen = new Set<string>();
  const visit = (zone: WarehouseZone, depth: number): string[] => {
    if (seen.has(zone.location_code)) return [];
    seen.add(zone.location_code);
    const address = formatLocationAddress(zone.location_code, byCode);
    const row: LocationRow = { code: zone.location_code, zone, address, depth, parent: parentOf(zone)?.location_code ?? null, inside: [],
      active: zone.active !== false, ...placeOf(zone), label: locationLabelState(zone, address) };
    rows.push(row);
    for (const child of children.get(zone.location_code) ?? []) row.inside.push(child.location_code, ...visit(child, depth + 1));
    return row.inside;
  };
  for (const zone of listed) if (!parentOf(zone)) visit(zone, 0);
  // A damaged hierarchy never hides a location.
  for (const zone of listed) visit(zone, 0);
  return rows;
}

/** An active location whose label is missing or names an old address. */
export const isOutstanding = (row: LocationRow) => row.active && row.label !== 'current';

/** The matching rows, and the parents that stay visible around them. */
export function filterRows(rows: readonly LocationRow[], filters: LocationFilters): { matches: Set<string>; context: Set<string> } {
  const wanted = filters.query.trim().toLowerCase();
  const matches = new Set(rows.filter((row) => (!wanted || row.address.toLowerCase().includes(wanted) || row.code.toLowerCase().includes(wanted))
    && (filters.status === 'all' || row.active === (filters.status === 'active'))
    && (filters.map === 'all' || row.placed === (filters.map === 'placed'))
    && (filters.label === 'all' || (filters.label === 'outstanding' ? isOutstanding(row) : row.label === filters.label))
    && (filters.zone === 'all' || row.zone.zone_type === filters.zone)).map((row) => row.code));
  const context = new Set(rows.filter((row) => !matches.has(row.code) && row.inside.some((code) => matches.has(code))).map((row) => row.code));
  return { matches, context };
}

export type AddressChange = { code: string; from: string; to: string; label: LocationLabelState; next: LocationLabelState; active: boolean };

/** Every address that another parent, or removing locations, would change. Nothing is saved. */
export function addressChanges(zones: readonly WarehouseZone[], moves: ReadonlyMap<string, string | null>): AddressChange[] {
  const before = new Map(zones.map((zone) => [zone.location_code, zone]));
  const after = new Map(zones.map((zone) => [zone.location_code, moves.has(zone.location_code) ? { ...zone, parent_location_code: moves.get(zone.location_code) ?? null } : zone]));
  return zones.filter((zone) => zone.type !== 'warehouse').slice().sort(byName).flatMap((zone) => {
    const from = formatLocationAddress(zone.location_code, before), to = formatLocationAddress(zone.location_code, after);
    return from === to ? [] : [{ code: zone.location_code, from, to, label: locationLabelState(zone, from), next: locationLabelState(zone, to), active: zone.active !== false }];
  });
}

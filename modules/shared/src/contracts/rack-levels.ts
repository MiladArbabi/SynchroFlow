// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 4 — addressable rack levels.
//
// rack_levels on a rack is decorative geometry. A level becomes an
// addressable storage position only when an ordinary child bin location
// claims it through rack_level (migration 0268). These helpers read that
// persisted hierarchy; they never invent a location from geometry.

export interface RackLevelLocation {
  location_code: string;
  type: string;
  parent_location_code: string | null;
  rack_levels?: number | null;
  rack_level?: number | null;
  position_x?: number | string | null;
  position_y?: number | string | null;
}

export interface AddressableLevel {
  code: string;
  level: number;
  hostCode: string;
}

const RACK_TYPES = new Set(['bin', 'shelf']);

/** Host rack code → its valid addressable levels, ordered by level. */
export function rackLevelIndex(locations: Iterable<RackLevelLocation>): Map<string, AddressableLevel[]> {
  const list = [...locations];
  const byCode = new Map(list.map((l) => [l.location_code, l]));
  const index = new Map<string, AddressableLevel[]>();
  for (const location of list) {
    const level = location.rack_level == null ? null : Number(location.rack_level);
    if (level == null || location.type !== 'bin' || !location.parent_location_code) continue;
    const host = byCode.get(location.parent_location_code);
    const capacity = host?.rack_levels == null ? null : Number(host.rack_levels);
    // Stale or invalid rows are never positioned by guesswork.
    if (!host || !RACK_TYPES.has(host.type) || capacity == null || !Number.isInteger(level) || level < 1 || level > capacity) continue;
    const levels = index.get(host.location_code) ?? [];
    if (levels.some((l) => l.level === level)) continue;
    levels.push({ code: location.location_code, level, hostCode: host.location_code });
    index.set(host.location_code, levels);
  }
  for (const levels of index.values()) levels.sort((a, b) => a.level - b.level);
  return index;
}

function asIndex(source: Iterable<RackLevelLocation> | Map<string, AddressableLevel[]>): Map<string, AddressableLevel[]> {
  return source instanceof Map ? source : rackLevelIndex(source);
}

/** The addressable level record for a code, or null when it is not a level. */
export function rackLevelOf(
  code: string,
  source: Iterable<RackLevelLocation> | Map<string, AddressableLevel[]>,
): AddressableLevel | null {
  for (const levels of asIndex(source).values()) {
    const found = levels.find((l) => l.code === code);
    if (found) return found;
  }
  return null;
}

/** Host rack of an addressable level, or null. */
export function rackLevelHostOf(
  code: string,
  source: Iterable<RackLevelLocation> | Map<string, AddressableLevel[]>,
): string | null {
  return rackLevelOf(code, source)?.hostCode ?? null;
}

const placed = (l: RackLevelLocation) => l.type === 'bin' && l.position_x != null && l.position_y != null;

/** Map search scope: placed bins plus the addressable levels of placed racks. */
export function mapSearchLocationCodes(locations: Iterable<RackLevelLocation>): string[] {
  const list = [...locations];
  const index = rackLevelIndex(list);
  const codes: string[] = [];
  for (const location of list) {
    if (!placed(location)) continue;
    codes.push(location.location_code);
    for (const level of index.get(location.location_code) ?? []) codes.push(level.code);
  }
  return codes;
}

interface QuantityRecord {
  on_hand_quantity: number;
  available_quantity: number;
  reserved_quantity: number;
}

export interface RackStockAggregate {
  /** null when no constituent has a record: unknown, never zero. */
  on_hand_quantity: number | null;
  available_quantity: number | null;
  reserved_quantity: number | null;
  recordedCodes: string[];
  unknownCodes: string[];
  negativeCodes: string[];
  /** true only when every constituent location has a record. */
  complete: boolean;
}

/**
 * Parent total = its own exact record + every descendant location's exact
 * record (addressable levels included), each code counted once — the same
 * semantics as the Overview parent inspection. Never re-feeds an aggregate.
 */
export function aggregateRackStock(
  hostCode: string,
  locations: Iterable<RackLevelLocation>,
  inspection: Readonly<Record<string, QuantityRecord>> | undefined,
): RackStockAggregate {
  const children = new Map<string, string[]>();
  for (const l of locations) {
    if (l.parent_location_code == null) continue;
    children.set(l.parent_location_code, [...(children.get(l.parent_location_code) ?? []), l.location_code]);
  }
  const visited = new Set<string>();
  const pending = [hostCode];
  const totals = { on_hand_quantity: 0, available_quantity: 0, reserved_quantity: 0 };
  const recordedCodes: string[] = [];
  const unknownCodes: string[] = [];
  const negativeCodes: string[] = [];
  while (pending.length) {
    const code = pending.shift()!;
    if (visited.has(code)) continue;
    visited.add(code);
    pending.push(...(children.get(code) ?? []));
    const record = inspection?.[code];
    if (!record) { unknownCodes.push(code); continue; }
    recordedCodes.push(code);
    totals.on_hand_quantity += record.on_hand_quantity;
    totals.available_quantity += record.available_quantity;
    totals.reserved_quantity += record.reserved_quantity;
    if (record.on_hand_quantity < 0 || record.available_quantity < 0) negativeCodes.push(code);
  }
  const known = recordedCodes.length > 0;
  return {
    on_hand_quantity: known ? totals.on_hand_quantity : null,
    available_quantity: known ? totals.available_quantity : null,
    reserved_quantity: known ? totals.reserved_quantity : null,
    recordedCodes, unknownCodes, negativeCodes,
    complete: unknownCodes.length === 0,
  };
}

/** Merchant wording for the rack-level authority's refusals (0268 / API). */
export function rackLevelErrorMessage(failure: unknown): string | null {
  const data = (failure as { response?: { data?: { error?: unknown } } })?.response?.data;
  switch (typeof data?.error === 'string' ? data.error : null) {
    case 'LOCATION_RACK_LEVEL_CONFLICT': return 'This level already has a location. Refresh the layout and choose another level.';
    case 'LOCATION_RACK_LEVEL_INVALID': return 'This level is not available on this rack. Check the rack’s Levels and try again.';
    case 'LOCATION_RACK_LEVEL_IN_USE': return 'Addressable levels use these rack levels. Remove or move their stock and locations first.';
    case 'LOCATION_RACK_LEVEL_STOCKED': return 'This level holds stock or open work, so it cannot move. Nothing was changed.';
    default: return null;
  }
}

/**
 * Phase A — inherited spatial context. A location is on the map when it is a
 * placed floor object, or an addressable level of a placed rack (drawn as a
 * slice of that rack). Never inferred from codes or proximity.
 */
export function isLocationOnMap(code: string | null | undefined, locations: Iterable<RackLevelLocation>): boolean {
  if (!code) return false;
  const list = [...locations];
  const own = list.find((l) => l.location_code === code);
  if (own && own.position_x != null && own.position_y != null) return true;
  const host = rackLevelHostOf(code, list);
  const rack = host ? list.find((l) => l.location_code === host) : undefined;
  return Boolean(rack && rack.position_x != null && rack.position_y != null);
}

// ── Final acceptance B — level assignment is offered for storage only ────────
// Work stations hold stock transiently and are not shelved by level. Existing
// valid levels on such locations are preserved (the DB guarantees are
// unchanged); the editor simply does not offer new assignments there.
export const RACK_LEVEL_EXCLUDED_ZONE_TYPES: ReadonlySet<string> = new Set(['pack', 'receive', 'ship', 'returns', 'problem']);

export function rackLevelAssignmentOffered(zone: { type: string; zone_type?: string | null; rack_levels?: number | null }): boolean {
  return (zone.type === 'bin' || zone.type === 'shelf')
    && zone.rack_levels != null
    && !RACK_LEVEL_EXCLUDED_ZONE_TYPES.has(zone.zone_type ?? '');
}

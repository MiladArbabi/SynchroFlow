// Activating and deactivating locations, one or several, all or nothing (M1 to M6; CA-12).
import type { Knex } from 'knex';
import { returnPlacements, type Floor, type ReturningLocation, type ReturnPlacement } from '@lasyncro/shared';
import { lockLocationHierarchy } from './locationHierarchy.service.js';
import { assertLocationLifecycleEligible } from './locationLifecycleEligibility.service.js';

/** A refusal that names the locations in the way. Nothing was changed. */
export class LocationFamilyError extends Error {
  readonly statusCode = 409;
  constructor(readonly code: 'LOCATION_PARENT_IN_USE' | 'LOCATION_PARENT_INVALID' | 'LOCATION_HAS_CHILDREN', readonly locationCodes: string[]) {
    super(code);
  }
  body() { return { error: this.code, location_codes: this.locationCodes }; }
}

type Member = { location_code: string; parent_location_code: string | null; active: boolean };
export type LocationFamily = Map<string, Member>;

export async function loadLocationFamily(trx: Knex.Transaction, shopId: number): Promise<LocationFamily> {
  const rows: Member[] = await trx('warehouse_locations').where({ shop_id: shopId }).select('location_code', 'parent_location_code', 'active');
  return new Map(rows.map((row) => [row.location_code, row]));
}

function ancestors(family: LocationFamily, code: string): string[] {
  const found: string[] = [];
  for (let parent = family.get(code)?.parent_location_code; parent && !found.includes(parent); parent = family.get(parent)?.parent_location_code) found.push(parent);
  return found;
}

/** Everything inside these locations, at any depth, that is not one of them. In code order. */
export function locationsInside(family: LocationFamily, codes: readonly string[]): string[] {
  const chosen = new Set(codes);
  return [...family.keys()].filter((code) => !chosen.has(code) && ancestors(family, code).some((parent) => chosen.has(parent))).sort();
}

/**
 * The caller owns the tenant transaction. Locations already in the wanted state
 * are left alone. The parents of what changes, and what is inside it, must be
 * part of the same request: nothing else is ever changed along.
 */
export async function setLocationsActive(
  trx: Knex.Transaction,
  shopId: number,
  codes: readonly string[],
  active: boolean,
  floorOf: (warehouseId: string) => Promise<Floor | null>,
): Promise<{ updated: number; placements: ReturnPlacement[] }> {
  await lockLocationHierarchy(trx, shopId);
  const family = await loadLocationFamily(trx, shopId);
  const changing = codes.filter((code) => family.get(code)?.active === !active);
  if (changing.length === 0) return { updated: 0, placements: [] };
  await assertLocationLifecycleEligible(trx, shopId, changing);

  const chosen = new Set(changing);
  if (active) {
    const waiting = new Set(changing.flatMap((code) => ancestors(family, code)).filter((code) => !chosen.has(code) && !family.get(code)?.active));
    if (waiting.size > 0) throw new LocationFamilyError('LOCATION_PARENT_INVALID', [...waiting].sort());
  } else {
    const inside = locationsInside(family, changing).filter((code) => family.get(code)!.active);
    if (inside.length > 0) throw new LocationFamilyError('LOCATION_PARENT_IN_USE', inside);
  }

  const placements = active ? await placeReturning(trx, shopId, changing, floorOf) : [];
  const placementOf = new Map(placements.map((placement) => [placement.location_code, placement]));
  // The database accepts an active location only inside active ones: parents return first and leave last.
  const depth = new Map(changing.map((code) => [code, ancestors(family, code).length]));
  const inOrder = [...changing].sort((a, b) => (active ? 1 : -1) * (depth.get(a)! - depth.get(b)!) || (a < b ? -1 : 1));
  const now = new Date();
  for (const code of inOrder) {
    const placement = placementOf.get(code);
    await trx('warehouse_locations').where({ shop_id: shopId, location_code: code }).update({
      active, updated_at: now,
      ...(placement?.result === 'relocated' ? { position_x: placement.position_x, position_y: placement.position_y } : {}),
      ...(placement?.result === 'unplaced' ? { position_x: null, position_y: null } : {}),
    });
  }
  return { updated: changing.length, placements };
}

/** Placement on the floor as it is now, each warehouse on its own. */
async function placeReturning(trx: Knex.Transaction, shopId: number, codes: readonly string[], floorOf: (warehouseId: string) => Promise<Floor | null>): Promise<ReturnPlacement[]> {
  const returning = new Set(codes);
  const rows: Array<ReturningLocation & { warehouse_id: string }> = await trx('warehouse_locations as l')
    .leftJoin('warehouse_locations as p', function joinParent() {
      this.on('p.shop_id', '=', 'l.shop_id').andOn('p.location_code', '=', 'l.parent_location_code');
    })
    .where('l.shop_id', shopId).whereNot('l.type', 'warehouse')
    .select('l.location_code', 'l.type', 'l.warehouse_id', 'l.active', 'l.position_x', 'l.position_y', 'l.width', 'l.depth', 'p.type as parent_type');
  const placements: ReturnPlacement[] = [];
  for (const warehouseId of new Set(rows.filter((row) => returning.has(row.location_code)).map((row) => row.warehouse_id))) {
    const here = rows.filter((row) => row.warehouse_id === warehouseId);
    placements.push(...returnPlacements(here.filter((row) => returning.has(row.location_code)), here.filter((row) => !returning.has(row.location_code)), await floorOf(warehouseId)));
  }
  return placements.sort((a, b) => (a.location_code < b.location_code ? -1 : 1));
}

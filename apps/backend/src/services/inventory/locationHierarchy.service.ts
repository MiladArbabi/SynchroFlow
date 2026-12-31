import type { Knex } from 'knex';

/** Acquire before location row locks. Shared with the database write guard. */
export async function lockLocationHierarchy(trx: Knex.Transaction, shopId: number): Promise<void> {
  const context = await trx.raw(`SELECT current_setting('app.current_tenant', true) AS tenant,
    current_setting('transaction_isolation') AS isolation`);
  if (context.rows[0].tenant !== String(shopId)) throw new Error('LOCATION_TENANT_CONTEXT_INVALID');
  if (context.rows[0].isolation !== 'read committed') throw new Error('LOCATION_ISOLATION_UNSUPPORTED');
  await trx.raw('SELECT pg_advisory_xact_lock(1305, ?)', [shopId]);
}

/** Database-owned validation also protects writers outside Floor Planning. */
export async function validateLocationHierarchy(
  trx: Knex.Transaction,
  location: { shopId: number; warehouseId: string; locationCode: string; parentCode: string | null; barcode: string | null }
): Promise<void> {
  await trx.raw('SELECT public.assert_location_integrity_1305(?, ?::uuid, ?, ?, ?)', [
    location.shopId, location.warehouseId, location.locationCode, location.parentCode, location.barcode,
  ]);
}

export function locationIntegrityError(error: unknown): string | null {
  if ((error as { constraint?: string } | null)?.constraint === 'warehouse_locations_rack_level_unique_0268') return 'LOCATION_RACK_LEVEL_CONFLICT';
  const message = error instanceof Error ? error.message : '';
  return message.match(/LOCATION_(?:HIERARCHY_CYCLE|PARENT_INVALID|WAREHOUSE_INVALID|IDENTITY_COLLISION|ADDRESS_COLLISION|ISOLATION_UNSUPPORTED|IDENTITY_IMMUTABLE|ROOT_INVALID|ROOT_REQUIRED|ROOT_IMMUTABLE|PARENT_IN_USE|TENANT_CONTEXT_INVALID|RACK_LEVEL_INVALID|RACK_LEVEL_IN_USE|RACK_LEVEL_STOCKED|LAYOUT_GROUP_INVALID|LAYOUT_GROUP_IN_USE)/)?.[0] ?? null;
}

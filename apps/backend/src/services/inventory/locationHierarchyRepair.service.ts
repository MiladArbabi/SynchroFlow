import type { Knex } from 'knex';
import { createHash } from 'node:crypto';
import { assertCanonicalAddressesAvailable } from './locationAddress.service.js';
import { lockLocationHierarchy } from './locationHierarchy.service.js';

interface RepairInput {
  shopId: number;
  warehouseId: string;
  locationCodes: string[];
  actorId: number;
  operationId: string;
  reason: string;
}

/** Internal, explicitly authorized repair, not a merchant reparenting endpoint.
 * Only NULL -> this warehouse's configured root is admitted. No general edit
 * guard is disabled and no stock/custody/reference table is written.
 * Caller owns the transaction and may add conservation assertions before commit.
 */
export async function repairOrphanedLocationParents(trx: Knex.Transaction, input: RepairInput) {
  if (!trx.isTransaction) throw new Error('LOCATION_REPAIR_TRANSACTION_REQUIRED');
  const { shopId, warehouseId, actorId, operationId } = input;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const codes = [...new Set(input.locationCodes)].sort();
  if (!Number.isInteger(shopId) || shopId <= 0 || !Number.isInteger(actorId) ||
      !uuid.test(warehouseId) || !uuid.test(operationId) || codes.length === 0 || codes.length > 100 ||
      codes.length !== input.locationCodes.length || codes.some(c => !c || c !== c.trim() || c.length > 255) ||
      !input.reason?.trim() || input.reason.length > 500) throw new Error('LOCATION_REPAIR_SCOPE_INVALID');
  await lockLocationHierarchy(trx, shopId);
  const member = await trx('shop_memberships').where({ shop_id: shopId, user_id: actorId })
    .whereNull('revoked_at').whereIn('role', ['owner', 'admin']).forShare().first('user_id');
  if (!member) throw new Error('LOCATION_REPAIR_FORBIDDEN');
  const warehouse = await trx('warehouses').where({ shop_id: shopId, warehouse_id: warehouseId, active: true })
    .forShare().first('root_location_code');
  if (!warehouse?.root_location_code) throw new Error('LOCATION_REPAIR_WAREHOUSE_INVALID');
  const root = await trx('warehouse_locations').where({ shop_id: shopId, warehouse_id: warehouseId,
    location_code: warehouse.root_location_code, active: true, type: 'warehouse' }).forShare().first();
  if (!root || root.parent_location_code !== null || codes.includes(root.location_code)) {
    throw new Error('LOCATION_REPAIR_ROOT_INVALID');
  }
  const fingerprint = createHash('sha256').update(JSON.stringify({ shopId, warehouseId, actorId, codes, reason: input.reason.trim() })).digest('hex');
  const prior = await trx('operator_audit_log').where({ shop_id: shopId, action_type: 'location_hierarchy_orphan_repair' })
    .whereRaw("metadata->>'operation_id' = ?", [operationId]).first('metadata');
  if (prior) {
    const metadata = typeof prior.metadata === 'string' ? JSON.parse(prior.metadata) : prior.metadata;
    if (metadata.fingerprint !== fingerprint) throw new Error('LOCATION_REPAIR_REPLAY_CONFLICT');
    const current = await trx('warehouse_locations').where({ shop_id: shopId, warehouse_id: warehouseId })
      .whereIn('location_code', codes).select('parent_location_code');
    if (current.length !== codes.length || current.some(l => l.parent_location_code !== root.location_code)) {
      throw new Error('LOCATION_REPAIR_REPLAY_STATE_CHANGED');
    }
    return { ...metadata.result, replayed: true };
  }
  const locations = await trx('warehouse_locations').where({ shop_id: shopId, warehouse_id: warehouseId })
    .whereIn('location_code', codes).orderBy('location_code').forUpdate().select('*');
  if (locations.length !== codes.length || locations.some(l => l.parent_location_code !== null || !l.active || l.type === 'warehouse')) {
    throw new Error('LOCATION_REPAIR_AMBIGUOUS');
  }
  // All targets are proven top-level orphans with the same explicit owner.
  // The database guard revalidates the configured root under the shared lock.
  const updated = await trx('warehouse_locations').where({ shop_id: shopId, warehouse_id: warehouseId })
    .whereIn('location_code', codes).whereNull('parent_location_code')
    .update({ parent_location_code: root.location_code }).returning('*');
  if (updated.length !== codes.length) throw new Error('LOCATION_REPAIR_CONCURRENT_CHANGE');
  for (const before of locations) {
    const after = updated.find(l => l.location_code === before.location_code);
    if (JSON.stringify({ ...after, parent_location_code: before.parent_location_code }) !== JSON.stringify(before)) {
      throw new Error('LOCATION_REPAIR_CONSERVATION_FAILED');
    }
  }
  const descendants = await trx.raw(`WITH RECURSIVE tree AS (
    SELECT location_code,warehouse_id,type,parent_location_code FROM warehouse_locations
      WHERE shop_id=? AND location_code=ANY(?::text[])
    UNION
    SELECT c.location_code,c.warehouse_id,c.type,c.parent_location_code FROM warehouse_locations c
      JOIN tree p ON c.parent_location_code=p.location_code WHERE c.shop_id=?
  ) SELECT * FROM tree ORDER BY location_code`, [shopId,codes,shopId]);
  for (const location of descendants.rows) {
    if (location.warehouse_id !== warehouseId) throw new Error('LOCATION_REPAIR_AMBIGUOUS');
    await trx.raw('SELECT public.resolve_location_parent_0251(?,?::uuid,?,?,?,false)',
      [shopId,warehouseId,location.location_code,location.type,location.parent_location_code]);
  }
  await assertCanonicalAddressesAvailable(trx, shopId, codes);
  const result = { operation_id: operationId, warehouse_id: warehouseId,
    root_location_code: root.location_code, repaired_codes: codes, validated_locations: descendants.rows.length };
  // Audit failure rolls back the repair. No helper that swallows errors.
  await trx('operator_audit_log').insert({ shop_id: shopId, operator_id: actorId,
    action_type: 'location_hierarchy_orphan_repair', entity_type: 'warehouse', entity_id: warehouseId,
    occurred_at: trx.fn.now(), metadata: JSON.stringify({ operation_id: operationId, fingerprint,
      reason: input.reason.trim(), before: codes.map(location_code => ({ location_code, parent_location_code: null })), result }) });
  return { ...result, replayed: false };
}

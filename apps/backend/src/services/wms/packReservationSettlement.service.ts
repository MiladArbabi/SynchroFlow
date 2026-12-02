import type { Knex } from 'knex';
import { assertPackOrdersAnchored } from './packOrderAnchor.service.js';
import { packExceptionError } from './packExceptionEvidence.service.js';
import { lockForUpdate } from './packResolutionReadMode.service.js';

export interface PackResidualScope {
  shopId: number; batchId: string; orderId: string; lineId: string; sourceExceptionId: string;
}
/** Read-only #1240 boundary, after caller's order/batch/session prefix.
 * A zero residual proves only reservation balance, never usable stock or authority.
 * Missing allocations/unknown release provenance refuse; absence is not settlement.
 */
export async function inspectPackResidualReservation(trx: Knex.Transaction, scope: PackResidualScope) {
  const { shopId, batchId, orderId, lineId, sourceExceptionId } = scope;
  assertPackOrdersAnchored(trx, shopId, [orderId]);
  const line = await lockForUpdate(trx, trx('order_line_item_warehouse_status').where({ shop_id: shopId,
    lasyncro_order_id: orderId, lasyncro_line_item_id: lineId })).first('status');
  if (!line || ['shipped','cancelled'].includes(line.status)) throw packExceptionError('reservation_settlement_required');
  const source = await trx('pick_exceptions').where({ shop_id: shopId, pick_batch_id: batchId,
    lasyncro_line_item_id: lineId, pick_exception_id: sourceExceptionId }).first('reservation_allocation_id', 'lasyncro_variant_id');
  if (!source?.reservation_allocation_id) throw packExceptionError('reservation_settlement_required');
  const allocation = await lockForUpdate(trx, trx('pick_reservation_allocations').where({ shop_id: shopId, pick_batch_id: batchId,
    lasyncro_order_id: orderId, lasyncro_line_item_id: lineId, allocation_id: source.reservation_allocation_id }))
    .first('allocation_id','quantity','location_code','lasyncro_variant_id');
  if (!allocation || allocation.lasyncro_variant_id !== source.lasyncro_variant_id || !Number.isSafeInteger(Number(allocation.quantity)) || Number(allocation.quantity) <= 0) {
    throw packExceptionError('reservation_settlement_required');
  }
  const exceptions = await trx('pick_exceptions').where({ shop_id: shopId, pick_batch_id: batchId,
    reservation_allocation_id: allocation.allocation_id, lasyncro_line_item_id: lineId }).pluck('pick_exception_id');
  const releases = await trx('inventory_movements').where({ shop_id: shopId, movement_type: 'reservation_release',
    lasyncro_variant_id: allocation.lasyncro_variant_id, location_code: allocation.location_code })
    .where((q: Knex.QueryBuilder) => q.where({ reference_type: 'pick_reservation_allocation', reference_id: allocation.allocation_id })
      .orWhere((e: Knex.QueryBuilder) => e.where({ reference_type: 'pick_exception' }).whereIn('reference_id', exceptions)))
    .select('lasyncro_inventory_movement_id','quantity_delta');
  let released = 0;
  for (const movement of releases) {
    const quantity = -Number(movement.quantity_delta);
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw packExceptionError('reservation_settlement_required');
    released += quantity;
    if (!Number.isSafeInteger(released)) throw packExceptionError('reservation_settlement_required');
  }
  if (released > Number(allocation.quantity)) throw packExceptionError('reservation_settlement_required');
  const residual = Number(allocation.quantity) - released;
  return { allocation_id: allocation.allocation_id, allocation_quantity: Number(allocation.quantity),
    released_quantity: released, residual_quantity: residual,
    settlement_required: residual > 0, settlement_refs: releases.map(m => m.lasyncro_inventory_movement_id) };
}
export async function requirePackResidualSettled(trx: Knex.Transaction, scope: PackResidualScope) {
  const evidence = await inspectPackResidualReservation(trx, scope);
  if (evidence.settlement_required) throw packExceptionError('reservation_settlement_required');
  return evidence;
}

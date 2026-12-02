import type { Knex } from 'knex';

import { requireProblemCenterAccess } from
  '../permissions/problemCenterAccess.service.js';

import { lockStowDestinationHierarchy } from
  './stowDestinationEligibility.service.js';

import { anchorPackOrders, enterPackBatchPhase } from
  './packOrderAnchor.service.js';

import {
  assertPackEventId,
  packExceptionError,
  packSourceSet
} from './packExceptionEvidence.service.js';

import {
  isPackReadOnlyValidation,
  lockForUpdate
} from './packResolutionReadMode.service.js';

export interface PackOrderResolutionScope {
  shopId: number;
  actorId: number;
  batchId: string;
  orderId: string;
  cycleId: string;
  operationId: string;
  outcome: 'full' | 'partial' | 'hold';
}

/**
 * Staged atomic resolver boundary.
 * No route invokes this until physical settlement and
 * terminal decision guards are integrated.
 */
export async function lockPackOrderResolutionScope(
  trx: Knex.Transaction,
  input: PackOrderResolutionScope
) {
  if (!trx.isTransaction) {
    throw packExceptionError('PACK_RESOLUTION_TRANSACTION_REQUIRED');
  }

  if (process.env.PACK_EXCEPTION_CYCLES_ENABLED !== 'true') {
    throw packExceptionError('PACK_EXCEPTION_DEPENDENCIES_REQUIRED');
  }

  const {
    shopId, actorId, batchId, orderId,
    cycleId, operationId, outcome
  } = input;

  [batchId, orderId, cycleId, operationId]
    .forEach(assertPackEventId);

  if (
    !Number.isSafeInteger(shopId) || shopId <= 0 ||
    !Number.isSafeInteger(actorId) || actorId <= 0 ||
    !['full', 'partial', 'hold'].includes(outcome)
  ) {
    throw packExceptionError('PACK_RESOLUTION_SCOPE_INVALID');
  }

  const preview = isPackReadOnlyValidation(trx);

  if (!preview) {
    await lockStowDestinationHierarchy(trx, shopId);
  }

  // Commercial reductions and holds require management.
  // Full restoration may use granted Problem Center authority,
  // but any accounting settlement retains its own management gate.
  const authority = await requireProblemCenterAccess(
    trx, shopId, actorId, outcome !== 'full', !preview
  );

  if (!await anchorPackOrders(trx, shopId, [orderId])) {
    throw packExceptionError('PACK_EXCEPTION_ORDER_NOT_FOUND');
  }

  enterPackBatchPhase(trx);

  const batch = await lockForUpdate(trx, trx('pick_batches')
    .where({ shop_id: shopId, pick_batch_id: batchId }))
    .first('status');

  if (!batch ||
      !['pick_complete', 'packing'].includes(batch.status)) {
    throw packExceptionError('PACK_EXCEPTION_BATCH_NOT_ACTIVE');
  }

  const membership = await trx('pick_batch_orders')
    .where({
      shop_id: shopId,
      pick_batch_id: batchId,
      lasyncro_order_id: orderId
    }).first();

  if (!membership) {
    throw packExceptionError('PACK_RESOLUTION_SCOPE_INVALID');
  }

  await lockForUpdate(trx, trx('pack_order_sessions')
    .where({
      shop_id: shopId,
      lasyncro_order_id: orderId,
      status: 'active'
    })).select('id');

  const state = await lockForUpdate(trx, trx('order_warehouse_status')
    .where({ lasyncro_order_id: orderId }))
    .first();

  if (!state ||
      !['picked', 'packing'].includes(state.status) ||
      state.pack_verification_epoch !== cycleId) {
    throw packExceptionError('PACK_RESOLUTION_STALE_CYCLE');
  }

  // Preserve the established Pack cancellation lock contract.
  const fulfillment = await trx('order_fulfillment_status')
    .where({ lasyncro_order_id: orderId })
    .first('status');

  if (!fulfillment || [
    'cancelled', 'fulfilled', 'partially_fulfilled',
    'shipped', 'partially_shipped'
  ].includes(fulfillment.status)) {
    throw packExceptionError('PACK_RESOLUTION_ORDER_NOT_ACTIVE');
  }

  const requests = await lockForUpdate(trx, trx('pack_decision_requests')
    .where({
      shop_id: shopId,
      pick_batch_id: batchId,
      lasyncro_order_id: orderId,
      exception_cycle_id: cycleId
    }).orderBy('id')).select('*');

  if (!requests.length ||
      requests.some(r => r.status !== 'pending')) {
    throw packExceptionError('PACK_RESOLUTION_CYCLE_NOT_PENDING');
  }

  const lines = await trx('order_line_items')
    .where({ lasyncro_order_id: orderId })
    .orderBy('lasyncro_line_item_id')
    .select(
      'lasyncro_line_item_id',
      'lasyncro_variant_id',
      'quantity'
    );

  const sourceIds: string[] = [];
  const requestLines = new Set<string>();

  for (const request of requests) {
    // Ratified: a Problem Center operator may resolve an exception they
    // reported. Loss and commercial reductions keep their own authority.
    if (
      requestLines.has(request.lasyncro_line_item_id) ||
      !Array.isArray(request.source_exception_ids) ||
      !lines.some(l =>
        l.lasyncro_line_item_id === request.lasyncro_line_item_id
      )
    ) {
      throw packExceptionError('PACK_RESOLUTION_REQUEST_INVALID');
    }

    requestLines.add(request.lasyncro_line_item_id);

    const ids = packSourceSet(request.source_exception_ids);

    if (ids.length !== request.source_exception_ids.length ||
        !ids.includes(request.source_exception_id)) {
      throw packExceptionError('PACK_EXCEPTION_SOURCE_SCOPE_INVALID');
    }

    sourceIds.push(...ids);
  }

  if (new Set(sourceIds).size !== sourceIds.length) {
    throw packExceptionError('PACK_EXCEPTION_SOURCE_SCOPE_INVALID');
  }

  const sources = await lockForUpdate(trx, trx('pick_exceptions')
    .where({ shop_id: shopId, pick_batch_id: batchId })
    .whereIn('pick_exception_id', sourceIds)
    .orderBy('pick_exception_id'))
    .select('*');

  if (sources.length !== sourceIds.length) {
    throw packExceptionError('PACK_EXCEPTION_SOURCE_SCOPE_INVALID');
  }

  for (const source of sources) {
    const request = requests.find(r =>
      r.source_exception_ids.includes(source.pick_exception_id)
    );

    const line = lines.find(l =>
      l.lasyncro_line_item_id === source.lasyncro_line_item_id
    );

    if (
      !request || !line ||
      request.lasyncro_line_item_id !== source.lasyncro_line_item_id ||
      line.lasyncro_variant_id !== source.lasyncro_variant_id ||
      source.resolved !== false ||
      ![
        'item_missing', 'short_pick',
        'product_defect', 'packaging_defect'
      ].includes(source.exception_type)
    ) {
      throw packExceptionError('PACK_EXCEPTION_SOURCE_SCOPE_INVALID');
    }
  }

  return { authority, state, requests, lines, sources };
}

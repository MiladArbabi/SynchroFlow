import type { Knex } from 'knex';
import { randomUUID } from 'crypto';
import { anchorPackOrders, enterPackBatchPhase } from './packOrderAnchor.service.js';
import { assertPackSessionWrite } from './packOrderSession.service.js';
import { requireProblemCenterAccess } from '../permissions/problemCenterAccess.service.js';
import { assertPackEventId, packEvidenceFingerprint, packExceptionError, packSourceSet } from './packExceptionEvidence.service.js';

export interface PackExceptionCreationInput {
  shopId: number;
  actorId: number;
  batchId: string;
  orderId: string;
  lineId: string;
  sourceExceptionId: string;
  deviceEventId: string;
  packSessionId: unknown;
  defectLsu?: string;
}
/** Foundation only. No route invokes this until custody integration is accepted. */
export async function appendPackExceptionSource(trx: Knex.Transaction, input: PackExceptionCreationInput) {
  return appendPackExceptionSourceInternal(trx, input);
}

export async function startPackShortageRecovery(trx: Knex.Transaction, input: {
  shopId: number;
  actorId: number;
  taskId: string;
  deviceEventId: string;
}) {
  const { shopId, actorId, taskId, deviceEventId } = input;

  if (!trx.isTransaction ||
      !Number.isSafeInteger(shopId) || shopId <= 0 ||
      !Number.isSafeInteger(actorId) || actorId <= 0) {
    throw packExceptionError('PACK_SHORTAGE_SCOPE_INVALID');
  }

  if (process.env.PACK_EXCEPTION_CYCLES_ENABLED !== 'true') {
    throw packExceptionError('PACK_EXCEPTION_DEPENDENCIES_REQUIRED');
  }

  [taskId, deviceEventId].forEach(assertPackEventId);
  await requireProblemCenterAccess(trx, shopId, actorId, false);

  const scope = await trx('problem_center_tasks as t')
    .join('pick_exceptions as pe', function () {
      this.on('pe.shop_id', '=', 't.shop_id')
        .andOn('pe.pick_exception_id', '=', 't.source_pick_exception_id');
    })
    .join('order_line_items as oli',
      'oli.lasyncro_line_item_id', 'pe.lasyncro_line_item_id')
    .join('orders as o',
      'o.lasyncro_order_id', 'oli.lasyncro_order_id')
    .where({
      't.shop_id': shopId,
      't.problem_task_id': taskId,
      't.source': 'pick',
      'o.shop_id': shopId,
      'pe.stage': 'pick'
    })
    .whereIn('t.exception_type', ['item_missing', 'short_pick'])
    .whereRaw('t.source_exception_id = pe.pick_exception_id')
    .whereRaw('t.exception_type = pe.exception_type::text')
    .whereRaw('t.lasyncro_variant_id = pe.lasyncro_variant_id AND pe.lasyncro_variant_id = oli.lasyncro_variant_id')
    .first(
      'oli.lasyncro_order_id as orderId',
      'pe.pick_batch_id as batchId',
      'pe.lasyncro_line_item_id as lineId',
      'pe.pick_exception_id as sourceExceptionId'
    );

  if (!scope) throw packExceptionError('PACK_SHORTAGE_SCOPE_INVALID');

  const result = await appendPackExceptionSourceInternal(trx, {
    shopId,
    actorId,
    batchId: scope.batchId,
    orderId: scope.orderId,
    lineId: scope.lineId,
    sourceExceptionId: scope.sourceExceptionId,
    deviceEventId,
    packSessionId: undefined
  }, taskId);

  return {
    ...result,
    order_id: scope.orderId,
    batch_id: scope.batchId,
    line_id: scope.lineId
  };
}

async function appendPackExceptionSourceInternal(
  trx: Knex.Transaction,
  input: PackExceptionCreationInput,
  problemTaskId?: string
) {
  if (process.env.PACK_EXCEPTION_CYCLES_ENABLED !== 'true') throw packExceptionError('PACK_EXCEPTION_DEPENDENCIES_REQUIRED');
  const { shopId, actorId, batchId, orderId, lineId, sourceExceptionId, deviceEventId } = input;
  [batchId, orderId, lineId, sourceExceptionId, deviceEventId].forEach(assertPackEventId);
  const defectLsu = input.defectLsu;

  if (defectLsu !== undefined &&
      (typeof defectLsu !== 'string' ||
       !defectLsu.length ||
       defectLsu.length > 255 ||
       defectLsu !== defectLsu.trim())) {
    throw packExceptionError('PACK_DEFECT_IDENTITY_INVALID');
  }

  const eventRequest = {
    shopId, actorId, batchId, orderId, lineId,
    sourceExceptionId, deviceEventId,
    ...(defectLsu === undefined ? {} : { defectLsu }),
    ...(problemTaskId === undefined ? {} : { problemTaskId })
  };

  const fingerprint = packEvidenceFingerprint(eventRequest);
  if (!await anchorPackOrders(trx, shopId, [orderId])) throw packExceptionError('PACK_EXCEPTION_ORDER_NOT_FOUND');
  enterPackBatchPhase(trx);
  const batch = await trx('pick_batches').where({ shop_id: shopId, pick_batch_id: batchId }).forUpdate().first('status');
  if (!batch || !['pick_complete', 'packing'].includes(batch.status)) throw packExceptionError('PACK_EXCEPTION_BATCH_NOT_ACTIVE');
  // Existing Pack reports retain session ownership enforcement.
  let task: any = null;

  if (problemTaskId === undefined) {
    await assertPackSessionWrite(trx, {
      shopId, batchId, orderId, userId: actorId,
      sessionId: input.packSessionId
    });
  } else {
    const member = await trx('pick_batch_orders')
      .where({
        shop_id: shopId,
        pick_batch_id: batchId,
        lasyncro_order_id: orderId
      }).first('lasyncro_order_id');

    if (!member || defectLsu !== undefined) {
      throw packExceptionError('PACK_SHORTAGE_SCOPE_INVALID');
    }

    await trx('pack_order_sessions')
      .where({
        shop_id: shopId,
        lasyncro_order_id: orderId,
        status: 'active'
      }).forUpdate().select('id');

    task = await trx('problem_center_tasks')
      .where({
        shop_id: shopId,
        problem_task_id: problemTaskId,
        source: 'pick',
        source_exception_id: sourceExceptionId,
        source_pick_exception_id: sourceExceptionId
      }).forUpdate().noWait().first();

    if (!task ||
        !['open', 'investigating'].includes(task.status) ||
        task.lasyncro_unit_id != null) {
      throw packExceptionError('PACK_SHORTAGE_SCOPE_INVALID');
    }
  }
  const prior = await trx('operator_audit_log').where({ shop_id: shopId, action_type: 'pack_exception_creation' })
    .whereRaw("metadata->>'device_event_id' = ?", [deviceEventId]).first('metadata');
  if (prior) {
    const event = typeof prior.metadata === 'string' ? JSON.parse(prior.metadata) : prior.metadata;
    if (event.payload_fingerprint !== fingerprint) throw packExceptionError('PACK_EXCEPTION_REPLAY_CONFLICT');
    return { ...event.result, replayed: true };
  }
  const state = await trx('order_warehouse_status').where({ lasyncro_order_id: orderId }).forUpdate().first('status', 'pack_verification_epoch');
  if (!state || !['picked', 'packing'].includes(state.status)) throw packExceptionError('PACK_EXCEPTION_ORDER_NOT_ACTIVE');
  const source = await trx('pick_exceptions as pe').join('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pe.lasyncro_line_item_id')
    .where({ 'pe.shop_id': shopId, 'pe.pick_exception_id': sourceExceptionId, 'pe.pick_batch_id': batchId,
      'pe.lasyncro_line_item_id': lineId, 'oli.lasyncro_order_id': orderId, 'pe.resolved': false })
    .whereRaw('pe.lasyncro_variant_id = oli.lasyncro_variant_id').first(
      'pe.exception_type',
      'pe.stage',
      'pe.quantity_required',
      'pe.quantity_found',
      'pe.reservation_allocation_id',
      'pe.lasyncro_variant_id',
      'pe.raised_by'
    );
  if (!source || !['item_missing', 'short_pick', 'product_defect', 'packaging_defect'].includes(source.exception_type)) throw packExceptionError('PACK_EXCEPTION_SOURCE_SCOPE_INVALID');
  const isDefect = ['product_defect', 'packaging_defect']
    .includes(source.exception_type);

  if (problemTaskId !== undefined) {
    const required = Number(source.quantity_required);
    const found = Number(source.quantity_found);

    if (source.stage !== 'pick' || isDefect ||
        !source.reservation_allocation_id ||
        !Number.isSafeInteger(required) ||
        !Number.isSafeInteger(found) ||
        found < 0 || required <= found ||
        task.exception_type !== source.exception_type ||
        task.lasyncro_variant_id !== source.lasyncro_variant_id ||
        Number(task.quantity) !== required - found) {
      throw packExceptionError('PACK_SHORTAGE_SCOPE_INVALID');
    }

    const fulfillment = await trx('order_fulfillment_status')
      .where({ lasyncro_order_id: orderId }).first('status');

    if (!fulfillment || [
      'cancelled', 'fulfilled', 'partially_fulfilled',
      'shipped', 'partially_shipped'
    ].includes(fulfillment.status)) {
      throw packExceptionError('PACK_EXCEPTION_ORDER_NOT_ACTIVE');
    }

    const legacy = await trx('pack_decision_requests')
      .where({
        shop_id: shopId,
        pick_batch_id: batchId,
        lasyncro_order_id: orderId
      }).whereNull('exception_cycle_id').first('id');

    if (legacy) {
      throw packExceptionError('PACK_SHORTAGE_LEGACY_DECISION_EXISTS');
    }
  }

  if (isDefect) {
    if (!defectLsu ||
        source.stage !== 'pack' ||
        Number(source.quantity_required) !== 1 ||
        source.raised_by !== actorId) {
      throw packExceptionError('PACK_DEFECT_IDENTITY_REQUIRED');
    }
  } else if (defectLsu !== undefined) {
    throw packExceptionError('PACK_DEFECT_SOURCE_SCOPE_INVALID');
  }

  const epoch: string = state.pack_verification_epoch ?? randomUUID();
  const existing = await trx('pack_decision_requests').where({ shop_id: shopId, pick_batch_id: batchId,
    lasyncro_order_id: orderId, lasyncro_line_item_id: lineId, exception_cycle_id: epoch }).forUpdate().first();
  // Terminal/new-cycle rotation is deliberately unavailable until atomic order resolution lands.
  if (existing && existing.status !== 'pending') throw packExceptionError('PACK_EXCEPTION_RESOLUTION_DEPENDENCIES_REQUIRED');
  if (problemTaskId !== undefined &&
      existing?.source_exception_ids?.includes(sourceExceptionId)) {
    return {
      request_id: existing.id,
      exception_cycle_id: epoch,
      source_exception_ids: existing.source_exception_ids,
      diversion_required: false,
      replayed: true
    };
  }

  let request;
  const sources = packSourceSet([...(existing?.source_exception_ids ?? []), sourceExceptionId]);
  if (existing) {
    [request] = await trx('pack_decision_requests').where({ shop_id: shopId, id: existing.id, status: 'pending' })
      .update({ source_exception_ids: sources, updated_at: trx.fn.now() }).returning('*');
  } else {
    [request] = await trx('pack_decision_requests').insert({ shop_id: shopId, pick_batch_id: batchId,
      lasyncro_order_id: orderId, lasyncro_line_item_id: lineId, exception_type: source.exception_type,
      question: 'ship_partial', status: 'pending', raised_by: actorId, exception_cycle_id: epoch,
      request_event_id: deviceEventId, request_fingerprint: fingerprint, source_exception_id: sourceExceptionId,
      source_exception_ids: sources }).returning('*');
  }
  if (!request) throw packExceptionError('PACK_EXCEPTION_CONCURRENT_CHANGE');
  if (!state.pack_verification_epoch) await trx('order_warehouse_status').where({ lasyncro_order_id: orderId })
    .update({ pack_verification_epoch: epoch });
  if (isDefect) {
    await trx('pack_defect_unit_evidence').insert({
      shop_id: shopId,
      source_exception_id: sourceExceptionId,
      request_id: request.id,
      cycle_id: epoch,
      lasyncro_unit_id: defectLsu,
      recorded_by: actorId
    });
  }

  // Every accepted creation/extension stores its OWN frozen response and fingerprint.
  // Direct insert is intentional: the generic audit helper swallows failures.
  const result = { request_id: request.id, exception_cycle_id: epoch, source_exception_ids: sources, diversion_required: problemTaskId === undefined };
  await trx('operator_audit_log').insert({ shop_id: shopId, operator_id: actorId, action_type: 'pack_exception_creation',
    entity_type: 'order', entity_id: orderId, occurred_at: trx.fn.now(),
    metadata: JSON.stringify({ version: 1, device_event_id: deviceEventId, payload_fingerprint: fingerprint,
      request: eventRequest, result }) });
  return { ...result, replayed: false };
}

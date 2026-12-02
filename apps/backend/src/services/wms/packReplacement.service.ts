import type { Knex } from 'knex';
import { v5 as uuidv5 } from 'uuid';

import { requireProblemCenterAccess } from '../permissions/problemCenterAccess.service.js';
import { lockStowDestinationHierarchy } from './stowDestinationEligibility.service.js';
import { anchorPackOrders, enterPackBatchPhase } from './packOrderAnchor.service.js';
import { inspectPackResidualReservation } from './packReservationSettlement.service.js';
import { resolveBarcode } from './barcodeResolution.service.js';
import { isRootLocation, PICK_DESTINATION_SQL, pickDestinationProblem } from './pickLocationTruth.service.js';
import { assertPackEventId, packEvidenceFingerprint, packExceptionError } from './packExceptionEvidence.service.js';
import { isPackReadOnlyValidation, lockForUpdate } from './packResolutionReadMode.service.js';

/**
 * SF-PACK-REPLACEMENT-RECOVERY-001 — Replacement Finder engine.
 *
 * Scope (owner scope freeze): only what Pack exception recovery needs.
 *   - discoverPackReplacementCandidates  (read-only)
 *   - acquirePackReplacement              (locked, exactly-once writer;
 *                                          read-only when the transaction is a
 *                                          registered preview)
 * Same-variant only. Never substitutes products.
 *
 * Accounting (one physical event, one movement set):
 *   located_original     — the originally reserved unit was found at its
 *                          allocation location: pick_removal + the allocation's
 *                          single reservation_release (shared identity with the
 *                          loss-settlement writer, so located XOR loss).
 *   replacement_missing  — free stock from another pickable bin: pick_removal
 *                          only. The original residual is NOT declared lost
 *                          here; it still needs located or loss evidence.
 *   replacement_damaged  — free stock for a defect-reported outbound unit:
 *                          pick_removal only; the damaged unit's write-off is
 *                          the separate outbound disposition at resolution.
 */

export type PackReplacementKind = 'located_original' | 'replacement_missing' | 'replacement_damaged';

const NS = '5f3d0e8a-7c1b-4f62-9d7e-2a9c4b1e6f03';
const MISSING_TYPES = ['item_missing', 'short_pick'];
const DEFECT_TYPES = ['product_defect', 'packaging_defect'];

export interface PackReplacementScope {
  shopId: number;
  batchId: string;
  orderId: string;
  lineId: string;
}

function sourceDeficit(source: { exception_type: string; quantity_required: number | string; quantity_found: number | string }) {
  return DEFECT_TYPES.includes(source.exception_type)
    ? 1
    : Number(source.quantity_required) - Number(source.quantity_found);
}

/** Line-level outstanding quantity from committed evidence. Pure. */
export function planReplacementOutstanding(input: {
  ordered: number;
  picked: number;
  acquired: number;
  writtenOffCommitted: number;
  pendingDefects: number;
}) {
  const { ordered, picked, acquired, writtenOffCommitted, pendingDefects } = input;
  if ([ordered, picked, acquired, writtenOffCommitted, pendingDefects].some(n => !Number.isSafeInteger(n) || n < 0)) {
    throw packExceptionError('PACK_REPLACEMENT_EVIDENCE_INVALID');
  }
  const usable = picked + acquired - writtenOffCommitted - pendingDefects;
  if (usable < 0) throw packExceptionError('PACK_REPLACEMENT_EVIDENCE_INVALID');
  return Math.max(0, ordered - usable);
}

async function loadLineEvidence(trx: Knex.Transaction, scope: PackReplacementScope) {
  const { shopId, batchId, orderId, lineId } = scope;
  const line = await trx('order_line_items as oli')
    .join('pick_batch_orders as pbo', 'pbo.lasyncro_order_id', 'oli.lasyncro_order_id')
    .join('orders as o', 'o.lasyncro_order_id', 'oli.lasyncro_order_id')
    .where({
      'oli.lasyncro_line_item_id': lineId, 'oli.lasyncro_order_id': orderId,
      'pbo.pick_batch_id': batchId, 'pbo.shop_id': shopId, 'o.shop_id': shopId,
    })
    .first('oli.lasyncro_variant_id', 'oli.quantity');
  if (!line) throw packExceptionError('PACK_REPLACEMENT_SCOPE_INVALID');

  const picked = await trx('pick_scan_log')
    .where({ shop_id: shopId, pick_batch_id: batchId, lasyncro_line_item_id: lineId, status: 'confirmed' })
    .sum({ qty: 'quantity_confirmed' }).first();

  const acquired = await trx('pack_replacement_acquisitions')
    .where({ shop_id: shopId, pick_batch_id: batchId, lasyncro_order_id: orderId, lasyncro_line_item_id: lineId })
    .select('operation_id', 'kind', 'quantity', 'source_exception_id', 'cycle_id');

  const history = await trx('pack_order_resolution_events')
    .where({ shop_id: shopId, pick_batch_id: batchId, lasyncro_order_id: orderId })
    .select('result');
  let writtenOff = 0;
  for (const h of history) {
    for (const d of h.result?.outboundDispositions ?? []) {
      if (d.line_item_id === lineId && d.disposition === 'damaged') writtenOff += 1;
    }
  }

  const state = await trx('order_warehouse_status').where({ lasyncro_order_id: orderId })
    .first('status', 'pack_verification_epoch');
  const cycleId: string | null = state?.pack_verification_epoch ?? null;

  const request = cycleId
    ? await trx('pack_decision_requests').where({
        shop_id: shopId, pick_batch_id: batchId, lasyncro_order_id: orderId,
        lasyncro_line_item_id: lineId, exception_cycle_id: cycleId, status: 'pending',
      }).first('id', 'source_exception_ids')
    : null;

  const sources = request
    ? await trx('pick_exceptions').where({ shop_id: shopId, pick_batch_id: batchId, lasyncro_line_item_id: lineId, resolved: false })
        .whereIn('pick_exception_id', request.source_exception_ids)
        .orderBy('pick_exception_id')
        .select('pick_exception_id', 'exception_type', 'quantity_required', 'quantity_found', 'reservation_allocation_id')
    : [];

  const pendingDefects = sources.filter(s => DEFECT_TYPES.includes(s.exception_type)).length;
  const acquiredQty = acquired.reduce((n, a) => n + Number(a.quantity), 0);

  const outstanding = planReplacementOutstanding({
    ordered: Number(line.quantity),
    picked: Number(picked?.qty ?? 0),
    acquired: acquiredQty,
    writtenOffCommitted: writtenOff,
    pendingDefects,
  });

  return { line, state, cycleId, request, sources, acquired, outstanding };
}

/**
 * Read-only discovery for one order line. Writes nothing and takes no row
 * locks; every figure is re-validated under lock by the acquisition writer.
 */
export async function discoverPackReplacementCandidates(trx: Knex.Transaction, scope: PackReplacementScope) {
  const { shopId, lineId } = scope;
  [scope.batchId, scope.orderId, lineId].forEach(assertPackEventId);
  const ev = await loadLineEvidence(trx, scope);
  const variantId: string = ev.line.lasyncro_variant_id;

  const variant = await trx('variants').where({ lasyncro_variant_id: variantId })
    .first('title', 'sku', trx.raw("to_jsonb(variants)->>'barcode' AS barcode"));

  // Free, pickable, same-variant stock. inventory_truth.available already
  // excludes committed reservations; problem/quarantine/staging zones fail
  // the canonical pick-bin predicate. Root bulk stock is listed but not
  // acquirable until stowed (its Stow obligation is Pick-owned).
  const rows = await trx('inventory_truth as it')
    .join('warehouse_locations as wl', function () {
      this.on('wl.location_code', '=', 'it.location_code').andOn('wl.shop_id', '=', 'it.shop_id');
    })
    .where({ 'it.shop_id': shopId, 'it.lasyncro_variant_id': variantId })
    .where('it.available_quantity', '>', 0)
    .where(function () {
      this.whereRaw(PICK_DESTINATION_SQL).orWhere('wl.type', 'warehouse');
    })
    .orderBy([{ column: 'it.available_quantity', order: 'desc' }, { column: 'it.location_code' }])
    .select(
      'it.location_code', 'it.available_quantity', 'it.on_hand_quantity', 'it.reserved_quantity',
      'wl.type', 'wl.zone_type', 'wl.active', 'wl.warehouse_id', 'wl.parent_location_code', 'wl.barcode'
    );

  const allocationLocations = ev.sources
    .filter(s => MISSING_TYPES.includes(s.exception_type) && s.reservation_allocation_id)
    .map(s => s.reservation_allocation_id as string);
  const allocations = allocationLocations.length
    ? await trx('pick_reservation_allocations').where({ shop_id: shopId })
        .whereIn('allocation_id', allocationLocations).select('allocation_id', 'location_code', 'quantity')
    : [];

  const codes = [...new Set([...rows.map(r => r.location_code), ...allocations.map(a => a.location_code)])];
  const labelled = codes.length ? await trx('inventory_units')
    .where({ shop_id: shopId, lasyncro_variant_id: variantId, status: 'stowed' })
    .whereIn('current_location_code', codes)
    .whereNull('held_placed_at')
    .groupBy('current_location_code')
    .select('current_location_code',
      trx.raw('COUNT(*) FILTER (WHERE label_printed_at IS NOT NULL)::int AS labelled'),
      trx.raw('COUNT(*)::int AS units')) : [];

  const identityAt = (code: string) => {
    const u = labelled.find(l => l.current_location_code === code);
    const exact = Number(u?.labelled ?? 0) > 0;
    return { exact_lsu_required: exact, labelled_units: Number(u?.labelled ?? 0), unit_records: Number(u?.units ?? 0),
      verification: exact ? 'scan_each_lsu' : 'scan_product_barcode' };
  };


  const candidates = rows.map(r => {
    const root = isRootLocation(shopId, r.location_code);
    const problem = root ? null : pickDestinationProblem(r);
    return {
      kind: 'replacement' as const,
      location_code: r.location_code,
      warehouse_id: r.warehouse_id,
      zone_type: r.zone_type,
      location_type: r.type,
      location_barcode: r.barcode,
      available_quantity: Number(r.available_quantity),
      on_hand_quantity: Number(r.on_hand_quantity),
      reserved_quantity: Number(r.reserved_quantity),
      acquirable: !root && !problem,
      ineligible_reason: root ? 'unstowed_root_stock_requires_stow' : problem,
      parent_location_code: r.parent_location_code,
      identity: identityAt(r.location_code),
    };
  });

  const located = await Promise.all(ev.sources.filter(s => MISSING_TYPES.includes(s.exception_type)).map(async s => {
    const a = allocations.find(x => x.allocation_id === s.reservation_allocation_id);
    const already = ev.acquired.filter(x => x.source_exception_id === s.pick_exception_id)
      .reduce((n, x) => n + Number(x.quantity), 0);
    return {
      kind: 'located_original' as const,
      source_exception_id: s.pick_exception_id,
      location_code: a?.location_code ?? null,
      reserved_for_this_order: Math.max(0, sourceDeficit(s) - already),
      acquirable: !!a && already === 0,
      identity: a ? identityAt(a.location_code) : null,
    };
  }));

  return {
    shop_id: shopId,
    pick_batch_id: scope.batchId,
    order_id: scope.orderId,
    line_item_id: lineId,
    exception_cycle_id: ev.cycleId,
    product: { variant_id: variantId, title: variant?.title ?? null, sku: variant?.sku ?? null, barcode: variant?.barcode ?? null },
    substitution_allowed: false,
    outstanding_quantity: ev.outstanding,
    open_sources: ev.sources.map(s => ({
      source_exception_id: s.pick_exception_id,
      exception_type: s.exception_type,
      deficit: sourceDeficit(s),
      acquired: ev.acquired.filter(a => a.source_exception_id === s.pick_exception_id)
        .reduce((n, a) => n + Number(a.quantity), 0),
      allowed_kinds: DEFECT_TYPES.includes(s.exception_type)
        ? ['replacement_damaged'] : ['located_original', 'replacement_missing'],
    })),
    located_original: located,
    candidates,
  };
}

export interface PackReplacementAcquisitionInput extends PackReplacementScope {
  actorId: number;
  cycleId: string;
  sourceExceptionId: string;
  operationId: string;
  kind: PackReplacementKind;
  locationCode: string;
  quantity: number;
  lsus?: string[];
  productBarcode?: string;
}

/**
 * Exactly-once replacement acquisition. Caller owns the transaction. When the
 * transaction is a registered read-only preview, every check runs unlocked and
 * nothing is written; the result then carries `preview: true`.
 */
export async function acquirePackReplacement(trx: Knex.Transaction, input: PackReplacementAcquisitionInput) {
  if (!trx.isTransaction) throw packExceptionError('PACK_REPLACEMENT_TRANSACTION_REQUIRED');
  if (process.env.PACK_EXCEPTION_CYCLES_ENABLED !== 'true') throw packExceptionError('PACK_EXCEPTION_DEPENDENCIES_REQUIRED');
  const preview = isPackReadOnlyValidation(trx);
  const { shopId, actorId, batchId, orderId, lineId, cycleId, sourceExceptionId, operationId, kind, locationCode, quantity } = input;

  [batchId, orderId, lineId, cycleId, sourceExceptionId, operationId].forEach(assertPackEventId);
  if (!Number.isSafeInteger(shopId) || shopId <= 0 || !Number.isSafeInteger(actorId) || actorId <= 0 ||
      !['located_original', 'replacement_missing', 'replacement_damaged'].includes(kind) ||
      typeof locationCode !== 'string' || !locationCode.trim() || locationCode !== locationCode.trim() ||
      !Number.isSafeInteger(quantity) || quantity <= 0) {
    throw packExceptionError('PACK_REPLACEMENT_SCOPE_INVALID');
  }
  const lsus = [...(input.lsus ?? [])];
  if (lsus.some(l => typeof l !== 'string' || !l.trim() || l !== l.trim()) || new Set(lsus).size !== lsus.length) {
    throw packExceptionError('PACK_REPLACEMENT_IDENTITY_INVALID');
  }
  const request = { ...input, lsus: [...lsus].sort(), productBarcode: input.productBarcode ?? null };
  const fingerprint = packEvidenceFingerprint(request);

  const isolation = await trx.raw('SHOW transaction_isolation');
  if (isolation.rows[0].transaction_isolation !== 'read committed') {
    throw packExceptionError('PACK_REPLACEMENT_ISOLATION_UNSUPPORTED');
  }
  if (!preview) await lockStowDestinationHierarchy(trx, shopId);

  // Current authority precedes replay: an old receipt is not authorization.
  await requireProblemCenterAccess(trx, shopId, actorId, false, !preview);

  if (!await anchorPackOrders(trx, shopId, [orderId])) throw packExceptionError('PACK_EXCEPTION_ORDER_NOT_FOUND');
  enterPackBatchPhase(trx);
  const batch = await lockForUpdate(trx, trx('pick_batches').where({ shop_id: shopId, pick_batch_id: batchId })).first('status');
  if (!batch || !['pick_complete', 'packing'].includes(batch.status)) throw packExceptionError('PACK_EXCEPTION_BATCH_NOT_ACTIVE');

  const prior = await trx('pack_replacement_acquisitions').where({ shop_id: shopId, operation_id: operationId }).first();
  if (prior) {
    if (prior.payload_fingerprint !== fingerprint || prior.actor_id !== actorId) {
      throw packExceptionError('PACK_REPLACEMENT_REPLAY_CONFLICT');
    }
    return { ...prior.result, replayed: true, preview: false };
  }

  await lockForUpdate(trx, trx('pack_order_sessions').where({ shop_id: shopId, lasyncro_order_id: orderId, status: 'active' })).select('id');
  const state = await lockForUpdate(trx, trx('order_warehouse_status').where({ lasyncro_order_id: orderId })).first('status', 'pack_verification_epoch');
  if (!state || !['picked', 'packing'].includes(state.status) || state.pack_verification_epoch !== cycleId) {
    throw packExceptionError('PACK_REPLACEMENT_STALE_CYCLE');
  }
  // Cancellation safeguard: the established Pack cancellation contract.
  const fulfillment = await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId }).first('status');
  if (!fulfillment || ['cancelled', 'fulfilled', 'partially_fulfilled', 'shipped', 'partially_shipped'].includes(fulfillment.status)) {
    throw packExceptionError('PACK_REPLACEMENT_ORDER_NOT_ACTIVE');
  }

  const decision = await lockForUpdate(trx, trx('pack_decision_requests').where({
    shop_id: shopId, pick_batch_id: batchId, lasyncro_order_id: orderId,
    lasyncro_line_item_id: lineId, exception_cycle_id: cycleId, status: 'pending',
  })).first('id', 'source_exception_ids');
  if (!decision || !decision.source_exception_ids.includes(sourceExceptionId)) {
    throw packExceptionError('PACK_REPLACEMENT_SOURCE_SCOPE_INVALID');
  }
  const source = await lockForUpdate(trx, trx('pick_exceptions').where({
    shop_id: shopId, pick_batch_id: batchId, lasyncro_line_item_id: lineId, pick_exception_id: sourceExceptionId, resolved: false,
  })).first('exception_type', 'quantity_required', 'quantity_found', 'reservation_allocation_id', 'lasyncro_variant_id');
  if (!source ||
      (kind === 'replacement_damaged') !== DEFECT_TYPES.includes(source.exception_type) ||
      (kind !== 'replacement_damaged' && !MISSING_TYPES.includes(source.exception_type))) {
    throw packExceptionError('PACK_REPLACEMENT_SOURCE_SCOPE_INVALID');
  }

  const ev = await loadLineEvidence(trx, { shopId, batchId, orderId, lineId });
  const variantId: string = ev.line.lasyncro_variant_id;
  if (source.lasyncro_variant_id !== variantId) throw packExceptionError('PACK_REPLACEMENT_SOURCE_SCOPE_INVALID');

  const alreadyForSource = ev.acquired.filter(a => a.source_exception_id === sourceExceptionId)
    .reduce((n, a) => n + Number(a.quantity), 0);
  if (alreadyForSource + quantity > sourceDeficit(source) || quantity > ev.outstanding) {
    throw packExceptionError('PACK_REPLACEMENT_QUANTITY_EXCEEDS_DEFICIT');
  }

  let allocationId: string | null = null;
  if (kind === 'located_original') {
    if (alreadyForSource !== 0) throw packExceptionError('PACK_REPLACEMENT_LOCATED_ALREADY_RECORDED');
    const residual = await inspectPackResidualReservation(trx, { shopId, batchId, orderId, lineId, sourceExceptionId });
    const allocation = await trx('pick_reservation_allocations')
      .where({ shop_id: shopId, allocation_id: residual.allocation_id }).first('location_code');
    // Full residual only: the allocation-scoped release identity is written once.
    if (!residual.settlement_required || residual.residual_quantity !== quantity || allocation?.location_code !== locationCode) {
      throw packExceptionError('PACK_REPLACEMENT_LOCATED_SCOPE_INVALID');
    }
    allocationId = residual.allocation_id;
  }

  if (isRootLocation(shopId, locationCode)) throw packExceptionError('PACK_REPLACEMENT_ROOT_STOCK_UNSUPPORTED');
  const location = await trx('warehouse_locations').where({ shop_id: shopId, location_code: locationCode })
    .first('type', 'zone_type', 'active');
  if (pickDestinationProblem(location)) throw packExceptionError('PACK_REPLACEMENT_LOCATION_NOT_PICKABLE');

  const truth = await lockForUpdate(trx, trx('inventory_truth')
    .where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: locationCode }))
    .first('on_hand_quantity', 'reserved_quantity', 'available_quantity');
  const onHand = Number(truth?.on_hand_quantity ?? 0);
  const reserved = Number(truth?.reserved_quantity ?? 0);
  const available = Number(truth?.available_quantity ?? 0);
  if (!truth || (kind === 'located_original'
    ? reserved < quantity || onHand < quantity
    : available < quantity || onHand - reserved < quantity)) {
    throw packExceptionError('PACK_REPLACEMENT_STOCK_UNAVAILABLE');
  }

  // Identity: labelled stock is verified unit by unit; unlabelled stock by
  // product barcode, settling unit records by count.
  const eligible = await lockForUpdate(trx, trx('inventory_units')
    .where({ shop_id: shopId, lasyncro_variant_id: variantId, status: 'stowed', current_location_code: locationCode })
    .whereNull('held_placed_at')
    .orderBy('lasyncro_unit_id'))
    .select('lasyncro_unit_id', 'label_printed_at');
  const labelled = eligible.filter(u => u.label_printed_at != null).map(u => u.lasyncro_unit_id as string);
  let unitIds: string[];
  let exact: boolean;
  if (labelled.length > 0) {
    if (lsus.length !== quantity || lsus.some(l => !labelled.includes(l))) {
      throw packExceptionError('PACK_REPLACEMENT_LSU_VERIFICATION_REQUIRED');
    }
    unitIds = lsus;
    exact = true;
  } else {
    if (lsus.length) throw packExceptionError('PACK_REPLACEMENT_IDENTITY_INVALID');
    const barcode = input.productBarcode?.trim();
    const resolved = barcode ? await resolveBarcode(trx, shopId, barcode) : null;
    if (!resolved || resolved.resolution_method === 'unit_barcode' || resolved.lasyncro_variant_id !== variantId) {
      throw packExceptionError('PACK_REPLACEMENT_PRODUCT_VERIFICATION_REQUIRED');
    }
    unitIds = eligible.slice(0, quantity).map(u => u.lasyncro_unit_id as string);
    exact = false;
  }

  const at = new Date();
  const movementId = uuidv5(`${shopId}:${operationId}:replacement:pick_removal`, NS);
  const releaseId = allocationId ? uuidv5(`${shopId}:${allocationId}:located-release`, NS) : null;
  const result = {
    context: 'pack_replacement_acquisition',
    operation_id: operationId, shop_id: shopId, actor_id: actorId,
    pick_batch_id: batchId, order_id: orderId, line_item_id: lineId, variant_id: variantId,
    cycle_id: cycleId, source_exception_id: sourceExceptionId, kind,
    source_location: locationCode, quantity,
    allocation_id: allocationId, movement_id: movementId, reservation_release_movement_id: releaseId,
    unit_ids: unitIds, exact_identity: exact,
    acquired_at: at.toISOString(),
  };
  if (preview) return { ...result, replayed: false, preview: true };

  const common = {
    shop_id: shopId, lasyncro_variant_id: variantId, location_code: locationCode,
    occurred_at: at, operator_id: actorId, triggered_by: 'pack_replacement_acquisition',
  };
  await trx('inventory_movements').insert({
    ...common, lasyncro_inventory_movement_id: movementId, device_event_id: movementId,
    movement_type: 'pick_removal', quantity_delta: -quantity, platform: null,
    reference_type: 'pack_replacement_acquisition', reference_id: operationId,
  });
  if (allocationId && releaseId) {
    // Same allocation-scoped key as Pick and loss settlement: a second
    // release of this allocation by any path is a unique violation.
    await trx('inventory_movements').insert({
      ...common, lasyncro_inventory_movement_id: releaseId, device_event_id: releaseId,
      movement_type: 'reservation_release', quantity_delta: -quantity, platform: 'wms',
      reference_type: 'pick_reservation_allocation', reference_id: allocationId,
    });
  }
  const changed = await trx('inventory_truth')
    .where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: locationCode,
      on_hand_quantity: onHand, reserved_quantity: reserved, available_quantity: available })
    .update(kind === 'located_original'
      ? { on_hand_quantity: onHand - quantity, reserved_quantity: reserved - quantity, updated_at: at, last_evaluated_at: at }
      : { on_hand_quantity: onHand - quantity, available_quantity: available - quantity, updated_at: at, last_evaluated_at: at });
  if (changed !== 1) throw packExceptionError('PACK_REPLACEMENT_CONCURRENT_CHANGE');

  if (unitIds.length) {
    const moved = await trx('inventory_units')
      .where({ shop_id: shopId, lasyncro_variant_id: variantId, status: 'stowed', current_location_code: locationCode })
      .whereNull('held_placed_at')
      .whereIn('lasyncro_unit_id', unitIds)
      .update({ status: 'picked', current_location_code: null, identity_unverified: false, updated_at: at });
    if (moved !== unitIds.length) throw packExceptionError('PACK_REPLACEMENT_CONCURRENT_CHANGE');
  }

  await trx('pack_replacement_acquisitions').insert({
    shop_id: shopId, operation_id: operationId, pick_batch_id: batchId, lasyncro_order_id: orderId,
    lasyncro_line_item_id: lineId, lasyncro_variant_id: variantId, cycle_id: cycleId, kind,
    source_exception_id: sourceExceptionId, allocation_id: allocationId, source_location: locationCode,
    quantity, movement_id: movementId, reservation_release_movement_id: releaseId, actor_id: actorId,
    payload_fingerprint: fingerprint, request: JSON.stringify(request), result: JSON.stringify(result),
  });
  if (unitIds.length) {
    await trx('pack_replacement_acquisition_units').insert(unitIds.map(id => ({
      shop_id: shopId, operation_id: operationId, lasyncro_unit_id: id, exact_scanned: exact,
    })));
  }
  return { ...result, replayed: false, preview: false };
}

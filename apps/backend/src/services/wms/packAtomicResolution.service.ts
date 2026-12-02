import type { Knex } from 'knex';

import { requireProblemCenterAccess } from
  '../permissions/problemCenterAccess.service.js';

import { lockStowDestinationHierarchy } from
  './stowDestinationEligibility.service.js';

import { anchorPackOrders } from
  './packOrderAnchor.service.js';

import { assertPackEventId } from
  './packExceptionEvidence.service.js';
import { v5 as uuidv5 } from 'uuid';

import {
  collectPackResolutionFacts,
  settlePackResolutionMissingStock,
  type PackResolutionSettlementInput
} from './packOrderResolutionFacts.service.js';

import {
  settlePackOutboundDispositions
} from './packOutboundDisposition.service.js';

import {
  packExceptionError,
  packEvidenceFingerprint,
  packSourceSet,
  validatePackOrderResolutionEvidence,
  type PackLineResolutionEvidence
} from './packExceptionEvidence.service.js';

const NS = '821cd813-9f20-44ad-9964-f9f230db3ec6';

/**
 * Caller-owned atomic transaction component.
 * Performs settlement and constructs resolution evidence.
 * No public route may invoke this component independently.
 */
export async function preparePackAtomicResolution(
  trx: Knex.Transaction,
  input: PackResolutionSettlementInput
) {
  if (!trx.isTransaction) {
    throw packExceptionError('PACK_RESOLUTION_TRANSACTION_REQUIRED');
  }

  const {
    shopId, actorId, batchId, orderId,
    cycleId, operationId, outcome
  } = input;

  if (outcome !== 'full' && outcome !== 'partial') {
    throw packExceptionError('PACK_RESOLUTION_OUTCOME_UNSUPPORTED');
  }

  const fingerprint = packEvidenceFingerprint(input);

  // Acquire and validate the complete order evidence
  // before performing either settlement.
  const context = await collectPackResolutionFacts(trx, input);

  // Located originals are recovered stock, not loss: no settlement,
  // no management, no recount.
  const requiresMissingSettlement =
    input.missingEvidence.length > 0 ||
    context.uncoveredMissingSources.length > 0;

  const requiresOutboundSettlement =
    input.dispositions.length > 0 ||
    context.receipts.length > 0;

  if (!requiresMissingSettlement && !requiresOutboundSettlement &&
      context.cycleAcquisitions.length === 0) {
    throw packExceptionError('PACK_RESOLUTION_EVIDENCE_REQUIRED');
  }

  // Missing residual accounting always requires management.
  if (requiresMissingSettlement &&
      context.scope.authority !== 'management') {
    throw packExceptionError('PICK_RESIDUAL_MANAGEMENT_REQUIRED');
  }

  // Both writers retain their existing settlement validation.
  // Any failure must roll back the caller-owned transaction.
  const missing = requiresMissingSettlement
    ? await settlePackResolutionMissingStock(trx, input, context)
    : null;

  const outbound = requiresOutboundSettlement
    ? await settlePackOutboundDispositions(trx, input, context)
    : null;

  // Inventory loss = a damaged write-off or a missing-stock loss.
  // Only loss keeps requester/resolver separation.
  const inventoryLoss =
    (missing?.settlements.length ?? 0) > 0 ||
    (outbound?.dispositions ?? []).some(
      (d: any) => d.disposition === 'damaged');

  const resolvedAt = new Date().toISOString();

  const evidence: PackLineResolutionEvidence[] =
    context.scope.requests.map(request => {
      const lineId = request.lasyncro_line_item_id;

      const line = context.plan.find(p => p.lineId === lineId);
      const facts = context.facts.find(f => f.lineId === lineId);

      if (!line || !facts) {
        throw packExceptionError('PACK_RESOLUTION_LINE_REQUIRED');
      }

      const sources = context.scope.sources.filter(
        s => request.source_exception_ids.includes(
          s.pick_exception_id
        )
      );

      const defects = sources.filter(
        s => ['product_defect', 'packaging_defect']
          .includes(s.exception_type)
      );

      const dispositionRefs = (outbound?.dispositions ?? [])
        .filter(d => d.line_item_id === lineId)
        .map(d => String(d.operation_id));

      const reservationRefs = (missing?.settlements ?? [])
        .filter(s => s.lineId === lineId)
        .flatMap(s => s.balance.settlement_refs.map(String));

      return {
        version: 1,
        outcome,
        device_event_id: uuidv5([
          'pack-line-resolution',
          shopId, operationId, request.id
        ].join(':'), NS),

        payload_fingerprint: fingerprint,
        operation_id: operationId,
        cycle_id: cycleId,

        source_exception_ids: packSourceSet(
          request.source_exception_ids
        ),

        ordered_quantity: line.orderedQuantity,

        original_pick_refs: context.scans
          .filter(s => s.lasyncro_line_item_id === lineId)
          .map(s => String(s.scan_id)),

        affected_quantity: line.missingQuantity + defects.length,

        present_unit_refs: facts.outboundUnits.map(u => u.lsu),

        damaged_unit_refs: facts.outboundUnits
          .filter(u => u.disposition === 'damaged')
          .map(u => u.lsu),

        missing_quantity: line.missingQuantity,

        usable_refs: facts.outboundUnits
          .filter(u => u.disposition === 'usable')
          .map(u => u.lsu),

        acquisition_refs: context.cycleAcquisitions
          .filter(a => a.lasyncro_line_item_id === lineId)
          .map(a => String(a.operation_id)),
        disposition_refs: dispositionRefs,

        reservation_settlement_refs: [
          ...new Set([
            ...reservationRefs,
            ...context.cycleAcquisitions
              .filter(a => a.lasyncro_line_item_id === lineId &&
                a.reservation_release_movement_id)
              .map(a => String(a.reservation_release_movement_id))
          ])
        ],

        approved_target: line.approvedTarget,
        remaining_deficit: line.remainingDeficit,

        requester_id: request.raised_by,
        resolver_id: actorId,
        resolved_at: resolvedAt
      };
    });

  validatePackOrderResolutionEvidence(evidence);

  const sourceIds = context.scope.sources.map(
    source => source.pick_exception_id
  );

  const tasks = await trx('problem_center_tasks')
    .where({ shop_id: shopId })
    .whereIn('source', ['pick', 'pack'])
    .andWhere(function () {
      this.whereIn('source_pick_exception_id', sourceIds)
        .orWhereIn('source_exception_id', sourceIds);
    })
    .orderBy('problem_task_id')
    .forUpdate()
    .noWait()
    .select('*');

  if (tasks.length !== sourceIds.length) {
    throw packExceptionError('PACK_PROBLEM_TASK_SCOPE_INVALID');
  }

  const taskClearances = context.scope.sources.map(source => {
    const matches = tasks.filter(task =>
      task.source_pick_exception_id === source.pick_exception_id &&
      task.source_exception_id === source.pick_exception_id
    );

    if (matches.length !== 1) {
      throw packExceptionError('PACK_PROBLEM_TASK_SCOPE_INVALID');
    }

    const task = matches[0];

    const expectedQuantity =
      ['product_defect', 'packaging_defect']
        .includes(source.exception_type)
        ? 1
        : Number(source.quantity_required) -
          Number(source.quantity_found);

    if (
      !['open', 'investigating'].includes(task.status) ||
      task.lasyncro_variant_id !== source.lasyncro_variant_id ||
      task.exception_type !== source.exception_type ||
      task.lasyncro_unit_id != null ||
      !Number.isSafeInteger(expectedQuantity) ||
      expectedQuantity <= 0 ||
      Number(task.quantity) !== expectedQuantity
    ) {
      throw packExceptionError('PACK_PROBLEM_TASK_EVIDENCE_INVALID');
    }

    return {
      taskId: task.problem_task_id,
      sourceExceptionId: source.pick_exception_id,
      previousStatus: task.status,
      quantity: expectedQuantity
    };
  });

  return {
    shopId,
    actorId,
    batchId,
    orderId,
    cycleId,
    operationId,
    outcome,
    fingerprint,
    authority: context.scope.authority,
    resolvedAt,
    inventoryLoss,
    acquisitions: context.cycleAcquisitions.map(a => ({
      operationId: a.operation_id,
      lineId: a.lasyncro_line_item_id,
      sourceExceptionId: a.source_exception_id,
      kind: a.kind,
      quantity: Number(a.quantity),
      cycleId
    })),
    // Fresh Pack verification epoch. Deterministic per operation so a
    // replay reproduces it; never equal to the resolved cycle.
    resumptionEpoch: uuidv5(
      ['pack-resumption-epoch', shopId, operationId].join(':'), NS
    ),
    evidence,
    taskClearances,
    outboundDispositions: outbound?.dispositions ?? [],
    decisions: context.scope.requests.map((request, index) => ({
      requestId: request.id,
      lineId: request.lasyncro_line_item_id,
      evidence: evidence[index]
    })),
    targets: context.plan.map(line => ({
      lineId: line.lineId,
      approvedTarget: line.approvedTarget,
      remainingDeficit: line.remainingDeficit,
      acquiredQuantity: context.acquiredByLine.get(line.lineId) ?? 0
    }))
  };
}


/**
 * Staged durable resolution boundary.
 * Current authority precedes every replay lookup.
 * The deferred SQL guard prevents standalone settlement commits.
 * No route may invoke this until terminal integration is complete.
 */
export async function stagePackAtomicResolutionReceipt(
  trx: Knex.Transaction,
  input: PackResolutionSettlementInput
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
    !['full', 'partial'].includes(outcome)
  ) {
    throw packExceptionError('PACK_RESOLUTION_SCOPE_INVALID');
  }

  await lockStowDestinationHierarchy(trx, shopId);

  await requireProblemCenterAccess(
    trx, shopId, actorId, outcome !== 'full'
  );

  if (!await anchorPackOrders(trx, shopId, [orderId])) {
    throw packExceptionError('PACK_EXCEPTION_ORDER_NOT_FOUND');
  }

  const fingerprint = packEvidenceFingerprint(input);

  const prior = await trx('pack_order_resolution_events')
    .where({
      shop_id: shopId,
      operation_id: operationId
    }).first();

  if (prior) {
    if (
      prior.actor_id !== actorId ||
      prior.lasyncro_order_id !== orderId ||
      prior.pick_batch_id !== batchId ||
      prior.cycle_id !== cycleId ||
      prior.payload_fingerprint !== fingerprint
    ) {
      throw packExceptionError('PACK_RESOLUTION_REPLAY_CONFLICT');
    }

    return { ...prior.result, replayed: true };
  }

  const existing = await trx('pack_order_resolution_events')
    .where({
      shop_id: shopId,
      lasyncro_order_id: orderId,
      cycle_id: cycleId
    }).first();

  if (existing) {
    throw packExceptionError('PACK_RESOLUTION_ALREADY_RECORDED');
  }

  const result = await preparePackAtomicResolution(
    trx, input
  );

  await trx('pack_order_resolution_events').insert({
    shop_id: shopId,
    operation_id: operationId,
    lasyncro_order_id: orderId,
    pick_batch_id: batchId,
    cycle_id: cycleId,
    actor_id: actorId,
    outcome,
    payload_fingerprint: fingerprint,
    request: JSON.stringify(input),
    result: JSON.stringify(result)
  });

  for (const decision of result.decisions) {
    const changed = await trx('pack_decision_requests')
      .where({
        shop_id: shopId,
        id: decision.requestId,
        lasyncro_order_id: orderId,
        pick_batch_id: batchId,
        lasyncro_line_item_id: decision.lineId,
        exception_cycle_id: cycleId,
        status: 'pending'
      })
      .update({
        status: 'approved',
        partial_shipment: outcome === 'partial',
        resolved_by: actorId,
        resolved_at: new Date(result.resolvedAt),
        resolution_evidence: JSON.stringify(decision.evidence),
        updated_at: new Date()
      });

    if (changed !== 1) {
      throw packExceptionError('PACK_RESOLUTION_DECISION_CHANGED');
    }
  }

  // Close only the original sources covered by the
  // authoritative order resolution.
  for (const decision of result.decisions) {
    const sourceIds = decision.evidence.source_exception_ids;

    const changed = await trx('pick_exceptions')
      .where({
        shop_id: shopId,
        pick_batch_id: batchId,
        lasyncro_line_item_id: decision.lineId,
        resolved: false
      })
      .whereIn('pick_exception_id', sourceIds)
      .modify(q => {
        if (result.inventoryLoss) q.whereNot('raised_by', actorId);
      })
      .update({
        resolved: true,
        resolved_by: actorId,
        resolved_at: new Date(result.resolvedAt),
        resolution_note: `Pack resolution ${operationId}`,
        updated_at: new Date()
      });

    if (changed !== sourceIds.length) {
      throw packExceptionError(
        'PACK_RESOLUTION_SOURCE_CLEARANCE_CHANGED'
      );
    }
  }

  for (const task of result.taskClearances) {
    const changed = await trx('problem_center_tasks')
      .where({
        shop_id: shopId,
        problem_task_id: task.taskId,
        source_exception_id: task.sourceExceptionId,
        source_pick_exception_id: task.sourceExceptionId,
        status: task.previousStatus
      })
      .whereIn('source', ['pick', 'pack'])
      .update({
        status: 'resolved',
        resolved_by: actorId,
        resolved_at: new Date(result.resolvedAt),
        resolution_action: 'pack_atomic_resolution',
        resolution_notes: `Pack resolution ${operationId}`,
        updated_at: new Date()
      });

    if (changed !== 1) {
      throw packExceptionError(
        'PACK_PROBLEM_TASK_CLEARANCE_CHANGED'
      );
    }
  }

  // Resume Pack under a fresh verification epoch. Earlier scans stay as
  // history; only current-epoch scans satisfy the resumed requirement.
  // Resolution never completes Pack or Ship.
  const rotated = await trx('order_warehouse_status')
    .where({
      lasyncro_order_id: orderId,
      pack_verification_epoch: cycleId
    })
    .whereIn('status', ['picked', 'packing'])
    .update({ pack_verification_epoch: result.resumptionEpoch });

  if (rotated !== 1) {
    throw packExceptionError('PACK_RESOLUTION_STALE_CYCLE');
  }

  return { ...result, replayed: false };
}

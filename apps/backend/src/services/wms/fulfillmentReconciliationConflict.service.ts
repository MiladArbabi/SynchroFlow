import { lockLocationHierarchy } from '../inventory/locationHierarchy.service.js';
import type { Knex } from 'knex';

import { createRecountTask, findProtectedRecountLocations }
  from './inventoryRecount.service.js';
import {
  releaseReviewedStock, reviewCandidates, STOCK_REVIEW_TYPES, UNDEDUCTED_REVIEW_TYPES, withholdReviewedStock,
} from './fulfillmentStockEvidence.service.js';

import { createProblemCenterTask }
  from './problemCenterTask.service.js';
import { ownReviewEscalations } from './reviewedCountSettlement.service.js';
import { raiseShopifyStockCheck } from './shopifyStockCheck.service.js';
import type { FulfillmentPhysicalLocationConflict }
  from './fulfillmentPhysicalRemoval.service.js';

export interface CreateFulfillmentReconciliationConflictInput {
  shopId: number;
  sourceDomainEventId: number;
  lasyncroOrderId: string;
  occurredAt: Date;
  conflict: FulfillmentPhysicalLocationConflict;
}

function conflictType(
  conflict: FulfillmentPhysicalLocationConflict
): string {
  if (conflict.code === 'PARTIAL_ALLOCATION') {
    return 'fulfillment_partial_allocation';
  }

  if (conflict.code === 'STOCK_COUNTED_SINCE') {
    return 'fulfillment_after_stock_count';
  }

  return conflict.code === 'LOCATION_AMBIGUOUS'
    ? 'fulfillment_location_ambiguous'
    : 'fulfillment_location_not_found';
}

/**
 * Persists the operator-facing reconciliation artifacts for a Shopify
 * fulfillment whose commerce truth is valid but whose physical stock movement
 * cannot be applied safely.
 *
 * All writes use the caller's projection transaction so commerce truth and the
 * unresolved physical exception commit atomically.
 */
export async function createFulfillmentReconciliationConflict(
  trx: Knex.Transaction,
  input: CreateFulfillmentReconciliationConflictInput
): Promise<{ conflictId: string }> {
  const {
    shopId,
    sourceDomainEventId,
    lasyncroOrderId,
    occurredAt,
    conflict,
  } = input;

  const type = conflictType(conflict);

  const candidateLocations =
    conflict.candidateLocations.map((candidate) => ({
      location_code: candidate.location_code,
      on_hand_quantity: Number(candidate.on_hand_quantity),
      ...(candidate.unexplained_loss ? { unexplained_loss: candidate.unexplained_loss } : {}),
    }));

  const inserted =
    await trx('inventory_reconciliation_conflicts')
      .insert({
        shop_id: shopId,
        conflict_type: type,
        source_platform: 'shopify',
        source_domain_event_id: sourceDomainEventId,
        lasyncro_order_id: lasyncroOrderId,
        lasyncro_line_item_id:
          conflict.lasyncroLineItemId,
        lasyncro_variant_id:
          conflict.lasyncroVariantId,
        external_location_id: null,
        warehouse_id: null,
        quantity: conflict.quantity,
        occurred_at: occurredAt,
        candidate_locations: JSON.stringify(candidateLocations),
        status: 'open',
        created_at: occurredAt,
        updated_at: occurredAt,
      })
      .onConflict()
      .ignore()
      .returning(['conflict_id']);

  let conflictId: string | null =
    inserted[0]?.conflict_id ?? null;

  if (!conflictId) {
    const existing =
      await trx('inventory_reconciliation_conflicts')
        .where({
          shop_id: shopId,
          source_domain_event_id: sourceDomainEventId,
          lasyncro_line_item_id:
            conflict.lasyncroLineItemId,
          conflict_type: type,
        })
        .first('conflict_id');

    conflictId = existing?.conflict_id ?? null;
  }

  if (!conflictId) {
    throw new Error(
      'FULFILLMENT_RECONCILIATION_CONFLICT_CREATE_FAILED'
    );
  }

  await createProblemCenterTask(
    trx,
    {
      shopId,
      source: 'reconciliation',
      sourceExceptionId: conflictId,
      lasyncroVariantId:
        conflict.lasyncroVariantId,
      quantity: conflict.quantity,
      exceptionType: type,
      notes:
        `Shopify fulfillment event ${sourceDomainEventId} requires physical inventory reconciliation.`,
    }
  );

  const alertKey =
    `reconciliation:${conflictId}:inventory_reconciliation_conflict`;

  await trx('alerts')
    .insert({
      shop_id: shopId,
      alert_key: alertKey,
      source: 'reconciliation',
      alert_type:
        'inventory_reconciliation_conflict',
      severity: 'warning',
      title: 'Inventory conflict needs review',
      message: conflict.code === 'STOCK_COUNTED_SINCE'
        ? 'Shopify fulfilled this order, but its stock was counted or corrected since. LaSyncro did not deduct the units again. Count the bins to settle it.'
        : 'Shopify fulfilled this order, but LaSyncro cannot determine one safe warehouse location for the physical stock movement.',
      entity_id: conflictId,
      entity_type:
        'inventory_reconciliation_conflict',
      revenue_impact: null,
      is_active: true,
      category: 'data_trust',
      audience: 'operator',
      created_at: occurredAt,
      updated_at: occurredAt,
    })
    .onConflict(['shop_id', 'alert_key'])
    .ignore();

  // The units may be gone although the ledger still has them: not available to others until the review is settled.
  // A partial fulfillment keeps its own reservation. A replay of a review already raised withholds nothing more.
  if (inserted.length === 1 && (UNDEDUCTED_REVIEW_TYPES as readonly string[]).includes(type)) {
    await withholdReviewedStock(trx, {
      shopId, conflictId, variantId: conflict.lasyncroVariantId, quantity: conflict.quantity,
      locationCodes: candidateLocations.map((candidate) => candidate.location_code),
    });
  }

  return { conflictId };
}

export interface RequestFulfillmentReconciliationRecountInput {
  shopId: number;
  conflictId: string;
  requestedBy: number;
}

export interface RequestFulfillmentReconciliationRecountResult {
  recountTaskId: string;
}

/**
 * Converts one unresolved reconciliation incident into targeted physical
 * verification work.
 *
 * The reconciliation conflict remains the parent incident. Creating the
 * recount gathers evidence only; it does not resolve the conflict, Problem
 * Center task, or alert.
 */
export async function requestFulfillmentReconciliationRecount(
  trx: Knex.Transaction,
  input: RequestFulfillmentReconciliationRecountInput
): Promise<RequestFulfillmentReconciliationRecountResult> {
  const {
    shopId,
    conflictId,
    requestedBy,
  } = input;

  /**
   * Serialize competing/retried requests against this conflict.
   *
   * Once recount_task_id exists, every later request returns that same task
   * instead of dispatching duplicate warehouse work.
   */
  await lockLocationHierarchy(trx, shopId);
  const conflict = await trx('inventory_reconciliation_conflicts')
    .where({
      shop_id: shopId,
      conflict_id: conflictId,
    })
    .forUpdate()
    .first(
      'conflict_id',
      'status',
      'candidate_locations',
      'recount_task_id'
    );

  if (!conflict) {
    throw new Error(
      `[FULFILLMENT_RECONCILIATION_RECOUNT] Conflict not found: ${conflictId}`
    );
  }

  const notes = `Physical verification for reconciliation conflict ${conflictId}`;
  if (conflict.recount_task_id) {
    // A finished count that left the review open cannot be counted again: a new one is needed, once. The review keeps
    // its own count, whose investigations a later count may close.
    const requested = [...(await trx('inventory_recount_tasks').where({ shop_id: shopId })
      .where((q) => q.where('recount_task_id', conflict.recount_task_id).orWhere('notes', notes))
      .orderBy('created_at', 'desc').select('recount_task_id', 'status'))];
    const current = requested.find((task) => !['committed', 'cancelled'].includes(task.status));
    if (current || conflict.status !== 'open') {
      return { recountTaskId: String(current?.recount_task_id ?? conflict.recount_task_id) };
    }
  }

  if (conflict.status !== 'open') {
    throw new Error(
      `[FULFILLMENT_RECONCILIATION_RECOUNT] Conflict is not open: ${conflict.status}`
    );
  }

  const rawCandidates =
    typeof conflict.candidate_locations === 'string'
      ? JSON.parse(conflict.candidate_locations)
      : conflict.candidate_locations;

  if (!Array.isArray(rawCandidates) || rawCandidates.length === 0) {
    throw new Error(
      '[FULFILLMENT_RECONCILIATION_RECOUNT] Conflict has no candidate locations'
    );
  }

  const locationCodes = Array.from(
    new Set(
      rawCandidates
        .map((candidate: any) =>
          String(candidate?.location_code ?? '').trim()
        )
        .filter(Boolean)
    )
  );

  if (locationCodes.length === 0) {
    throw new Error(
      '[FULFILLMENT_RECONCILIATION_RECOUNT] Conflict has no valid candidate location codes'
    );
  }

  /**
   * Physical reconciliation may only dispatch operators to real, active,
   * countable bins. Warehouse roots/unlocated stock are evidence states, not
   * shelves an operator can verify.
   */
  const candidateBins = await trx('warehouse_locations')
    .where({
      shop_id: shopId,
      active: true,
      type: 'bin',
    })
    .whereIn('location_code', locationCodes)
    .select(
      'warehouse_id',
      'location_code'
    );

  const resolvedCodes = new Set(
    candidateBins.map((row: any) =>
      String(row.location_code)
    )
  );

  const unresolvedLocation = locationCodes.find(
    (locationCode) => !resolvedCodes.has(locationCode)
  );

  if (unresolvedLocation) {
    throw new Error(
      `[FULFILLMENT_RECONCILIATION_RECOUNT] Candidate is not an active countable bin: ${unresolvedLocation}`
    );
  }

  const warehouseIds = Array.from(
    new Set(
      candidateBins.map((row: any) =>
        String(row.warehouse_id)
      )
    )
  );

  if (warehouseIds.length !== 1) {
    throw new Error(
      '[FULFILLMENT_RECONCILIATION_RECOUNT] Candidate bins must belong to exactly one warehouse'
    );
  }

  const warehouseId = warehouseIds[0];

  const recount = await createRecountTask(
    trx,
    {
      shopId,
      warehouseId,
      scope: 'locations',
      createdBy: requestedBy,
      locationCodes,
      notes,
    }
  );

  if (conflict.recount_task_id) return { recountTaskId: recount.recount_task_id };
  const requestedAt = trx.fn.now();

  await trx('inventory_reconciliation_conflicts')
    .where({
      shop_id: shopId,
      conflict_id: conflictId,
    })
    .update({
      recount_task_id: recount.recount_task_id,
      recount_requested_at: requestedAt,
      recount_requested_by: requestedBy,
      updated_at: requestedAt,
    });

  return {
    recountTaskId: recount.recount_task_id,
  };
}

export interface FinalizeFulfillmentReconciliationRecountInput {
  shopId: number;
  recountTaskId: string;
  resolvedBy: number;
}

export type FulfillmentReconciliationResolutionAction =
  | 'physical_recount_verified'
  | 'physical_recount_corrected';

export interface FinalizeFulfillmentReconciliationRecountResult {
  finalized: boolean;
  conflictId: string | null;
  resolutionAction:
    | FulfillmentReconciliationResolutionAction
    | null;
  reason?: string;
  /** Other reviews of the counted products this count settled. */
  settledConflictIds?: string[];
}

/**
 * Settles every fulfillment review the count answers: the one it was requested for, and any other of the same
 * products whose bins have now all been counted. For the terminal paths of a recount.
 */
export async function finalizeFulfillmentReconciliationRecount(
  trx: Knex.Transaction,
  input: FinalizeFulfillmentReconciliationRecountInput
): Promise<FinalizeFulfillmentReconciliationRecountResult> {
  const linked = await finalizeLinkedReview(trx, input);
  const settled = await settleCountedReviews(trx, input);
  if (settled.length === 0) return linked;
  const settledConflictIds = settled.map((review) => review.conflictId);
  return linked.conflictId ? { ...linked, settledConflictIds } : { finalized: true, ...settled[0], settledConflictIds };
}

/**
 * Finalizes a fulfillment reconciliation incident only when its linked
 * physical recount contains complete terminal evidence.
 *
 * This function deliberately does NOT write inventory. Inventory correction
 * belongs exclusively to the existing recount commit path.
 *
 * It is safe to call for ordinary recount tasks: an unlinked recount is a
 * no-op rather than an error.
 */
async function finalizeLinkedReview(
  trx: Knex.Transaction,
  input: FinalizeFulfillmentReconciliationRecountInput
): Promise<FinalizeFulfillmentReconciliationRecountResult> {
  const {
    shopId,
    recountTaskId,
    resolvedBy,
  } = input;

  const conflict =
    await trx('inventory_reconciliation_conflicts')
      .where({
        shop_id: shopId,
        recount_task_id: recountTaskId,
      })
      .forUpdate()
      .first(
        'conflict_id',
        'status',
        'resolution_action'
      );

  /**
   * Ordinary inventory recounts are unrelated to Shopify fulfillment
   * reconciliation. This must remain a safe no-op so the finalizer can later
   * be wired into the canonical recount terminal paths.
   */
  if (!conflict) {
    return {
      finalized: false,
      conflictId: null,
      resolutionAction: null,
      reason: 'not_reconciliation_recount',
    };
  }

  const conflictId = String(conflict.conflict_id);

  /**
   * Retry/idempotency contract.
   */
  if (conflict.status === 'resolved') {
    return {
      finalized: true,
      conflictId,
      resolutionAction:
        conflict.resolution_action ??
        'physical_recount_verified',
    };
  }

  if (conflict.status !== 'open') {
    return {
      finalized: false,
      conflictId,
      resolutionAction: null,
      reason: 'conflict_not_open',
    };
  }

  const task = await trx('inventory_recount_tasks')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
    })
    .first(
      'status',
      'committed_at'
    );

  if (
    !task ||
    task.status !== 'committed' ||
    !task.committed_at
  ) {
    return {
      finalized: false,
      conflictId,
      resolutionAction: null,
      reason: 'recount_not_committed',
    };
  }

  const lines = await trx('inventory_recount_lines')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
    })
    .select(
      'recount_line_id',
      'recount_of_line_id',
      'counted_quantity',
      'variance',
      'variance_reason',
      'skip_reason',
      'inventory_movement_id'
    );

  if (lines.length === 0) {
    return {
      finalized: false,
      conflictId,
      resolutionAction: null,
      reason: 'no_recount_evidence',
    };
  }

  /**
   * A recount may preserve an original line and create a replacement line.
   * Only the latest unsuperseded evidence participates in finalization.
   */
  const supersededIds = new Set(
    lines
      .map((line: any) => line.recount_of_line_id)
      .filter(Boolean)
      .map(String)
  );

  const activeLines = lines.filter(
    (line: any) =>
      !supersededIds.has(String(line.recount_line_id))
  );

  if (
    activeLines.length === 0 ||
    activeLines.some(
      (line: any) =>
        line.counted_quantity === null ||
        line.skip_reason !== null
    )
  ) {
    return {
      finalized: false,
      conflictId,
      resolutionAction: null,
      reason: 'incomplete_physical_evidence',
    };
  }

  const activeLineIds = activeLines.map(
    (line: any) => String(line.recount_line_id)
  );

  /**
   * Escalation transfers ownership to a separate Problem Center incident.
   * Do not silently close the parent reconciliation while that alternate
   * resolution path exists.
   */
  const escalation = await trx('problem_center_tasks')
    .where({
      shop_id: shopId,
      source: 'count',
    })
    .whereIn(
      'source_exception_id',
      activeLineIds
    )
    .first('problem_task_id');

  if (escalation) {
    return {
      finalized: false,
      conflictId,
      resolutionAction: null,
      reason: 'recount_evidence_escalated',
    };
  }

  const varianceLines = activeLines.filter(
    (line: any) => Number(line.variance) !== 0
  );

  /**
   * Every accepted non-zero variance must already own the canonical
   * reconciliation_correction written by commitRecount().
   *
   * The fulfillment reconciliation layer never writes a second
   * fulfillment_removal or stock correction.
   */
  if (
    varianceLines.some(
      (line: any) =>
        !line.variance_reason ||
        !line.inventory_movement_id
    )
  ) {
    return {
      finalized: false,
      conflictId,
      resolutionAction: null,
      reason: 'variance_not_fully_resolved',
    };
  }

  if (varianceLines.length > 0) {
    const movementIds = varianceLines.map(
      (line: any) => String(line.inventory_movement_id)
    );

    const correctionMovements =
      await trx('inventory_movements')
        .where({
          shop_id: shopId,
          movement_type: 'reconciliation_correction',
          reference_type: 'recount_line',
        })
        .whereIn(
          'lasyncro_inventory_movement_id',
          movementIds
        )
        .select(
          'lasyncro_inventory_movement_id',
          'reference_id'
        );

    const validCorrectionByLine = new Map(
      correctionMovements.map((movement: any) => [
        String(movement.reference_id),
        String(
          movement.lasyncro_inventory_movement_id
        ),
      ])
    );

    const correctionMismatch =
      varianceLines.some(
        (line: any) =>
          validCorrectionByLine.get(
            String(line.recount_line_id)
          ) !== String(line.inventory_movement_id)
      );

    if (correctionMismatch) {
      return {
        finalized: false,
        conflictId,
        resolutionAction: null,
        reason: 'correction_evidence_invalid',
      };
    }
  }

  const resolutionAction:
    FulfillmentReconciliationResolutionAction =
      varianceLines.length > 0
        ? 'physical_recount_corrected'
        : 'physical_recount_verified';

  await resolveReview(trx, { shopId, conflictId, resolvedBy, resolutionAction });

  return {
    finalized: true,
    conflictId,
    resolutionAction,
  };
}

/**
 * D6: a review can be settled by an ordinary count, without having been requested from the review.
 *
 * Every bin the review names must have a complete, committed count taken after the review was raised. When it names
 * none, or its stock has moved since, every bin LaSyncro records the product in must have one. A bin recording nothing
 * has nothing left to overstate. An escalated or uncorrected line is no evidence: its own investigation is still open.
 */
async function settleCountedReviews(
  trx: Knex.Transaction,
  { shopId, recountTaskId, resolvedBy }: FinalizeFulfillmentReconciliationRecountInput
): Promise<Array<{ conflictId: string; resolutionAction: FulfillmentReconciliationResolutionAction }>> {
  const settled: Array<{ conflictId: string; resolutionAction: FulfillmentReconciliationResolutionAction }> = [];
  const task = await trx('inventory_recount_tasks').where({ shop_id: shopId, recount_task_id: recountTaskId })
    .first('status', 'committed_at');
  if (task?.status !== 'committed' || !task.committed_at) return settled;

  const reviews = await trx('inventory_reconciliation_conflicts as c')
    .join('problem_center_tasks as p', function reviewTask() {
      this.on('p.shop_id', 'c.shop_id').andOn('p.source_exception_id', 'c.conflict_id').andOnVal('p.source', '=', 'reconciliation');
    })
    .where({ 'c.shop_id': shopId, 'c.status': 'open' })
    .whereIn('c.conflict_type', [...STOCK_REVIEW_TYPES])
    .whereIn('c.lasyncro_variant_id', trx('inventory_recount_lines')
      .where({ shop_id: shopId, recount_task_id: recountTaskId }).select('lasyncro_variant_id'))
    // A count requested for a review settles that review itself, or is still on its way.
    .whereNotExists(function requestedCount() {
      this.select(trx.raw('1')).from('inventory_recount_tasks as t')
        .whereRaw('t.shop_id = c.shop_id AND t.recount_task_id = c.recount_task_id')
        .where((q) => q.where('t.recount_task_id', recountTaskId).orWhereNotIn('t.status', ['committed', 'cancelled']));
    })
    .orderBy('c.conflict_id')
    .forUpdate('c')
    .select('c.conflict_id', 'c.lasyncro_variant_id', 'c.candidate_locations', 'c.recount_task_id', 'p.created_at as raised_at');

  for (const review of reviews) {
    const counts = await countsSince(trx, shopId, review.lasyncro_variant_id, review.raised_at);
    if (counts.size === 0) continue;
    const named = reviewCandidates(review.candidate_locations).map((candidate) => candidate.location_code);
    let bins = named;
    if (named.length === 0 || named.some((code) => !counts.has(code))) {
      const recorded: string[] = await trx('inventory_truth')
        .where({ shop_id: shopId, lasyncro_variant_id: review.lasyncro_variant_id })
        .whereNot('on_hand_quantity', 0).pluck('location_code');
      // Problem Bins cannot be counted; their units belong to their own incidents.
      const heldElsewhere = new Set(await findProtectedRecountLocations(trx, shopId, recorded));
      bins = recorded.filter((code) => !heldElsewhere.has(code));
    }
    if (bins.some((code) => !counts.has(code))) continue;
    const corrected = (bins.length > 0 ? bins : [...counts.keys()]).some((code) => counts.get(code) !== 0);
    const resolutionAction = corrected ? 'physical_recount_corrected' : 'physical_recount_verified';
    const conflictId = String(review.conflict_id);
    await closeOwnEscalations(trx, shopId, conflictId, review.lasyncro_variant_id, [...counts.keys()], resolvedBy);
    await resolveReview(trx, {
      shopId, conflictId, resolvedBy, resolutionAction, countedBy: review.recount_task_id ? undefined : recountTaskId,
    });
    settled.push({ conflictId, resolutionAction });
  }
  return settled;
}

/**
 * R17: the investigations the review's own count raised about these bins. A later complete count of the same bin has
 * now settled that review, so it answers them too. Any other investigation is left alone.
 */
async function closeOwnEscalations(
  trx: Knex.Transaction, shopId: number, conflictId: string, variantId: string, countedBins: string[], resolvedBy: number
): Promise<void> {
  for (const code of countedBins) {
    const lineIds: string[] = [];
    for (const lineId of await ownReviewEscalations(trx, shopId, variantId, code, conflictId)) {
      const line = await trx('inventory_recount_lines').where({ shop_id: shopId, recount_line_id: lineId }).first('counted_at');
      if ((await countsSince(trx, shopId, variantId, line.counted_at)).has(code)) lineIds.push(lineId);
    }
    if (lineIds.length === 0) continue;
    const at = trx.fn.now();
    await trx('problem_center_tasks').where({ shop_id: shopId, source: 'count' }).whereIn('source_exception_id', lineIds)
      .whereIn('status', ['open', 'investigating'])
      .update({
        status: 'resolved', resolution_action: 'settled_by_later_count', resolved_by: resolvedBy, resolved_at: at, updated_at: at,
        resolution_notes: 'A later complete count of this bin settled the review this count was requested for.',
      });
  }
}

/** The latest complete count of each bin since `since`, with what it corrected. */
async function countsSince(
  trx: Knex.Transaction, shopId: number, variantId: string, since: Date
): Promise<Map<string, number>> {
  const lines = await trx('inventory_recount_lines as l')
    .join('inventory_recount_tasks as t', function sameTask() {
      this.on('t.recount_task_id', 'l.recount_task_id').andOn('t.shop_id', 'l.shop_id');
    })
    .where({ 'l.shop_id': shopId, 'l.lasyncro_variant_id': variantId, 't.status': 'committed' })
    .where('l.counted_at', '>', since)
    .whereNotNull('l.counted_quantity').whereNull('l.skip_reason')
    .where((q) => q.where('l.variance', 0).orWhereNotNull('l.inventory_movement_id'))
    .whereNotExists(function countedAgain() {
      this.select(trx.raw('1')).from('inventory_recount_lines as n')
        .whereRaw('n.shop_id = l.shop_id AND n.recount_of_line_id = l.recount_line_id');
    })
    .whereNotExists(function escalated() {
      this.select(trx.raw('1')).from('problem_center_tasks as p')
        .whereRaw('p.shop_id = l.shop_id AND p.source_exception_id = l.recount_line_id').where('p.source', 'count');
    })
    .orderBy('l.counted_at')
    .select('l.location_code', 'l.variance');
  return new Map(lines.map((line: any) => [String(line.location_code), Number(line.variance)]));
}

/** Close the review, its Problem Center task and its alert, and return its withheld units to ordinary stock. */
async function resolveReview(
  trx: Knex.Transaction,
  { shopId, conflictId, resolvedBy, resolutionAction, countedBy }: {
    shopId: number; conflictId: string; resolvedBy: number;
    resolutionAction: FulfillmentReconciliationResolutionAction;
    /** The count that settled a review none was requested for. */
    countedBy?: string;
  }
): Promise<void> {
  const resolutionNotes =
    resolutionAction === 'physical_recount_corrected'
      ? (
          'Resolved through complete physical reconciliation. ' +
          'Current inventory truth was corrected through the canonical ' +
          'recount ledger path; the original Shopify source location ' +
          'remains historically indeterminate.'
        )
      : (
          'Resolved through complete physical reconciliation. ' +
          'Current inventory truth was physically verified; the original ' +
          'Shopify source location remains historically indeterminate.'
        );

  const resolvedAt = trx.fn.now();

  await trx('inventory_reconciliation_conflicts')
    .where({
      shop_id: shopId,
      conflict_id: conflictId,
    })
    .update({
      status: 'resolved',
      resolution_action: resolutionAction,
      resolution_location_code: null,
      resolution_notes: resolutionNotes,
      resolved_by: resolvedBy,
      resolved_at: resolvedAt,
      updated_at: resolvedAt,
      ...(countedBy
        ? { recount_task_id: countedBy, recount_requested_at: resolvedAt, recount_requested_by: resolvedBy }
        : {}),
    });

  await releaseReviewedStock(trx, shopId, conflictId);

  await trx('problem_center_tasks')
    .where({
      shop_id: shopId,
      source: 'reconciliation',
      source_exception_id: conflictId,
    })
    .update({
      status: 'resolved',
      resolution_action: resolutionAction,
      resolution_notes: resolutionNotes,
      resolved_by: resolvedBy,
      resolved_at: resolvedAt,
      updated_at: resolvedAt,
    });

  await trx('alerts')
    .where({
      shop_id: shopId,
      source: 'reconciliation',
      alert_type:
        'inventory_reconciliation_conflict',
      entity_id: conflictId,
      is_active: true,
    })
    .update({
      is_active: false,
      updated_at: resolvedAt,
    });

  const review = await trx('inventory_reconciliation_conflicts').where({ shop_id: shopId, conflict_id: conflictId }).first('lasyncro_variant_id');
  await raiseShopifyStockCheck(trx, shopId, String(review.lasyncro_variant_id));
}

import type { Knex } from 'knex';

import { v5 as uuidv5 } from 'uuid';

import { settleConfirmedMissingResidual } from
  './pickResidualSettlement.service.js';

import { requirePackResidualSettled } from
  './packReservationSettlement.service.js';


import {
  lockPackOrderResolutionScope,
  type PackOrderResolutionScope
} from './packOrderResolution.service.js';

import {
  planPackOrderResolution
} from './packOrderResolutionPlan.service.js';

import {
  assertPackEventId,
  packExceptionError
} from './packExceptionEvidence.service.js';

import { lockForUpdate } from './packResolutionReadMode.service.js';

export interface PackResolutionFactsInput
  extends PackOrderResolutionScope {
  targets: {
    lineId: string;
    approvedTarget: number;
  }[];
  dispositions: {
    registrationId: string;
    disposition: 'usable' | 'damaged';
  }[];
}

/**
 * Collects locked facts for the staged atomic resolver.
 * Does not settle stock or authorize shipment.
 */
export async function collectPackResolutionFacts(
  trx: Knex.Transaction,
  input: PackResolutionFactsInput
) {
  const { shopId, batchId, orderId, cycleId, outcome } = input;

  const refuse = () => {
    throw packExceptionError('PACK_RESOLUTION_FACTS_INVALID');
  };

  if (outcome !== 'full' && outcome !== 'partial') {
    throw packExceptionError('PACK_RESOLUTION_OUTCOME_UNSUPPORTED');
  }

  const scope = await lockPackOrderResolutionScope(trx, input);

  const targets = new Map(
    input.targets.map(t => [t.lineId, t.approvedTarget])
  );

  const dispositions = new Map(
    input.dispositions.map(d => [
      d.registrationId, d.disposition
    ])
  );

  if (
    targets.size !== input.targets.length ||
    targets.size !== scope.lines.length ||
    dispositions.size !== input.dispositions.length
  ) refuse();

  for (const id of dispositions.keys()) {
    assertPackEventId(id);
  }

  const scans = await trx('pick_scan_log')
    .where({
      shop_id: shopId,
      pick_batch_id: batchId,
      status: 'confirmed'
    })
    .whereIn(
      'lasyncro_line_item_id',
      scope.lines.map(l => l.lasyncro_line_item_id)
    )
    .orderBy('scan_id')
    .select('*');

  const receipts = await trx('problem_bin_registration_operations')
    .where({ shop_id: shopId })
    .whereRaw("result->>'custody_basis' = 'outbound'")
    .whereRaw("result->>'order_id' = ?", [orderId])
    .whereNotExists(
      trx('problem_bin_registration_resolutions as z')
        .select(trx.raw('1'))
        .whereRaw(
          'z.shop_id = problem_bin_registration_operations.shop_id'
        )
        .whereRaw(
          'z.registration_id = problem_bin_registration_operations.operation_id'
        )
    )
    .orderBy('operation_id')
    .select('*');

  if (
    receipts.length !== dispositions.size ||
    receipts.some(r =>
      !dispositions.has(r.operation_id) ||
      r.result.exception_cycle_id !== cycleId ||
      r.result.pick_batch_id !== batchId
    )
  ) refuse();

  const units = receipts.length
    ? await lockForUpdate(trx, trx('inventory_units')
        .where({ shop_id: shopId })
        .whereIn(
          'lasyncro_unit_id',
          receipts.map(r => r.lasyncro_unit_id)
        )
        .orderBy('lasyncro_unit_id'))
        .select('*')
    : [];

  const defectSources = scope.sources.filter(source =>
    ['product_defect', 'packaging_defect']
      .includes(source.exception_type)
  );

  const defectEvidence = await trx('pack_defect_unit_evidence')
    .where({ shop_id: shopId, cycle_id: cycleId })
    .whereIn('request_id', scope.requests.map(r => r.id))
    .select('*');

  if (defectEvidence.length !== defectSources.length) {
    throw packExceptionError('PACK_RESOLUTION_DEFECT_EVIDENCE_REQUIRED');
  }

  const defectLsus = new Set<string>();

  for (const source of defectSources) {
    const binding = defectEvidence.find(e =>
      e.source_exception_id === source.pick_exception_id
    );

    const request = scope.requests.find(r =>
      r.source_exception_ids.includes(source.pick_exception_id)
    );

    if (!binding || !request ||
        binding.request_id !== request.id ||
        binding.recorded_by !== source.raised_by ||
        source.stage !== 'pack' ||
        Number(source.quantity_required) !== 1 ||
        defectLsus.has(binding.lasyncro_unit_id)) {
      throw packExceptionError('PACK_DEFECT_SOURCE_SCOPE_INVALID');
    }

    const matching = receipts.filter(r =>
      r.lasyncro_unit_id === binding.lasyncro_unit_id &&
      r.result.line_item_id === source.lasyncro_line_item_id &&
      r.result.variant_id === source.lasyncro_variant_id
    );

    if (matching.length !== 1) {
      throw packExceptionError('PACK_DEFECT_CUSTODY_REQUIRED');
    }

    defectLsus.add(binding.lasyncro_unit_id);
  }

  // Earlier committed cycles of this order: their settled missing stock and
  // written-off units are final and must not be counted as available again.
  const priorCycles = await trx('pack_order_resolution_events')
    .where({ shop_id: shopId, lasyncro_order_id: orderId, pick_batch_id: batchId })
    .whereNot('cycle_id', cycleId)
    .orderBy('recorded_at')
    .select('cycle_id', 'result');

  const priorMissing = new Map<string, number>();
  const priorWrittenOff = new Map<string, number>();

  for (const prior of priorCycles) {
    const result = prior.result;
    if (!result || !Array.isArray(result.decisions) ||
        !Array.isArray(result.outboundDispositions)) refuse();
    for (const decision of result.decisions) {
      const q = Number(decision?.evidence?.missing_quantity ?? 0);
      if (!Number.isSafeInteger(q) || q < 0) refuse();
      priorMissing.set(decision.lineId,
        (priorMissing.get(decision.lineId) ?? 0) + q);
    }
    for (const d of result.outboundDispositions) {
      if (d?.cycle_id !== prior.cycle_id) refuse();
      if (d.disposition === 'damaged') {
        priorWrittenOff.set(d.line_item_id,
          (priorWrittenOff.get(d.line_item_id) ?? 0) + 1);
      }
    }
  }

  // Replacement acquisitions are committed physical custody for the order.
  // Immutable (no UPDATE grant, so never row-locked); acquisition writers
  // serialize on the same orders anchor this resolver already holds.
  const acquisitions = await trx('pack_replacement_acquisitions')
      .where({ shop_id: shopId, lasyncro_order_id: orderId, pick_batch_id: batchId })
      .orderBy('operation_id')
    .select('operation_id', 'cycle_id', 'kind', 'quantity',
      'lasyncro_line_item_id', 'source_exception_id',
      'reservation_release_movement_id');

  const cycleAcquisitions = acquisitions.filter(a => a.cycle_id === cycleId);

  const priorCycleIds = new Set(priorCycles.map(p => p.cycle_id));
  if (acquisitions.some(a =>
    a.cycle_id !== cycleId && !priorCycleIds.has(a.cycle_id))) refuse();

  const acquiredByLine = new Map<string, number>();
  for (const a of acquisitions) {
    acquiredByLine.set(a.lasyncro_line_item_id,
      (acquiredByLine.get(a.lasyncro_line_item_id) ?? 0) + Number(a.quantity));
  }

  // A missing source is covered when its full residual was located.
  // Partial location plus a loss settlement is not supported.
  const coveredSourceIds = new Set<string>();
  for (const source of scope.sources) {
    if (!['item_missing', 'short_pick'].includes(source.exception_type)) continue;
    const located = cycleAcquisitions
      .filter(a => a.kind === 'located_original' &&
        a.source_exception_id === source.pick_exception_id)
      .reduce((n, a) => n + Number(a.quantity), 0);
    const deficit = Number(source.quantity_required) - Number(source.quantity_found);
    if (located === 0) continue;
    if (located !== deficit) {
      throw packExceptionError('PACK_RESOLUTION_PARTIAL_LOCATION_UNSUPPORTED');
    }
    coveredSourceIds.add(source.pick_exception_id);
  }

  const receiptCounts = new Map<string, number>();
  const allocationIds = new Set<string>();

  const facts = scope.lines.map(line => {
    const lineId = line.lasyncro_line_item_id;

    if (!targets.has(lineId)) refuse();

    const lineScans = scans.filter(s =>
      s.lasyncro_line_item_id === lineId
    );

    let picked = 0;

    for (const scan of lineScans) {
      const q = Number(scan.quantity_confirmed);

      if (
        !Number.isSafeInteger(q) || q <= 0 ||
        scan.lasyncro_variant_id !== line.lasyncro_variant_id
      ) refuse();

      picked += q;
    }

    const sources = scope.sources.filter(s =>
      s.lasyncro_line_item_id === lineId
    );

    let missing = 0;

    for (const source of sources) {
      // Defects are represented by exact outbound custody,
      // not by an additional missing-stock quantity.
      if (['product_defect', 'packaging_defect']
          .includes(source.exception_type)) continue;

      if (!['item_missing', 'short_pick'].includes(
        source.exception_type
      )) {
        throw packExceptionError(
          'PACK_RESOLUTION_DEFECT_EVIDENCE_REQUIRED'
        );
      }

      const required = Number(source.quantity_required);
      const found = Number(source.quantity_found);

      if (
        !Number.isSafeInteger(required) ||
        !Number.isSafeInteger(found) ||
        found < 0 || required <= found ||
        !source.reservation_allocation_id ||
        allocationIds.has(source.reservation_allocation_id)
      ) refuse();

      allocationIds.add(source.reservation_allocation_id);
      missing += required - found;
    }

    const outboundUnits = receipts
      .filter(r => r.result.line_item_id === lineId)
      .map(r => {
        const proof = r.result;

        if (dispositions.get(r.operation_id) === 'damaged' &&
            !defectLsus.has(r.lasyncro_unit_id)) {
          throw packExceptionError('PACK_DEFECT_EVIDENCE_REQUIRED');
        }

        const unit = units.find(u =>
          u.lasyncro_unit_id === r.lasyncro_unit_id
        );

        const scan = lineScans.find(s =>
          s.scan_id === proof.pick_scan_id
        );

        if (
          !unit || !scan ||
          unit.status !== 'quarantined' ||
          unit.identity_unverified !== false ||
          !unit.label_printed_at ||
          unit.held_placed_at != null ||
          unit.lasyncro_variant_id !== line.lasyncro_variant_id ||
          proof.variant_id !== line.lasyncro_variant_id ||
          proof.allocation_id !== scan.reservation_allocation_id ||
          proof.movement_id !== scan.inventory_movement_id ||
          unit.current_location_code !== proof.problem_bin_location ||
          unit.quarantined_from_location !== proof.source_location ||
          unit.quarantined_from_status !== proof.source_status ||
          !Array.isArray(proof.movement_ids) ||
          proof.movement_ids.length !== 0
        ) refuse();

        const count =
          (receiptCounts.get(proof.pick_scan_id) ?? 0) + 1;

        if (count > Number(scan!.quantity_confirmed)) refuse();

        receiptCounts.set(proof.pick_scan_id, count);

        return {
          lsu: r.lasyncro_unit_id as string,
          registrationId: r.operation_id as string,
          disposition: dispositions.get(r.operation_id)!
        };
      });

    return {
      lineId,
      orderedQuantity: Number(line.quantity),
      originalPickedQuantity: picked,
      confirmedMissingQuantity: missing,
      approvedTarget: targets.get(lineId)!,
      priorSettledMissingQuantity: priorMissing.get(lineId) ?? 0,
      priorWrittenOffQuantity: priorWrittenOff.get(lineId) ?? 0,
      acquiredQuantity: acquiredByLine.get(lineId) ?? 0,
      outboundUnits
    };
  });

  if (
    facts.reduce((n, l) => n + l.outboundUnits.length, 0)
      !== receipts.length
  ) refuse();

  const plan = planPackOrderResolution(outcome, facts);

  const uncoveredMissingSources = scope.sources.filter(source =>
    ['item_missing', 'short_pick'].includes(source.exception_type) &&
    !coveredSourceIds.has(source.pick_exception_id));

  return {
    scope, scans, receipts, units, facts, plan,
    acquisitions, cycleAcquisitions, acquiredByLine,
    coveredSourceIds, uncoveredMissingSources
  };
}


const RESIDUAL_EVENT_NS =
  '821cd813-9f20-44ad-9964-f9f230db3ec6';

export interface PackResolutionSettlementInput
  extends PackResolutionFactsInput {
  missingEvidence: {
    sourceExceptionId: string;
    recountLineId: string;
  }[];
}

/**
 * Staged transaction component.
 * The eventual atomic resolver must roll back this entire
 * transaction if any subsequent resolution operation fails.
 * No standalone route may invoke this component.
 */
export async function settlePackResolutionMissingStock(
  trx: Knex.Transaction,
  input: PackResolutionSettlementInput,
  lockedContext?: Awaited<ReturnType<typeof collectPackResolutionFacts>>
) {
  const {
    shopId, actorId, batchId, orderId,
    cycleId, operationId
  } = input;

  const evidence = new Map<string, string>();
  const recountIds = new Set<string>();

  for (const entry of input.missingEvidence) {
    assertPackEventId(entry.sourceExceptionId);
    assertPackEventId(entry.recountLineId);

    if (
      evidence.has(entry.sourceExceptionId) ||
      recountIds.has(entry.recountLineId)
    ) {
      throw packExceptionError(
        'PACK_RESOLUTION_DUPLICATE_MISSING_EVIDENCE'
      );
    }

    evidence.set(
      entry.sourceExceptionId, entry.recountLineId
    );

    recountIds.add(entry.recountLineId);
  }

  const context = lockedContext ?? await collectPackResolutionFacts(trx, input);

  // Located sources were recovered physically; only genuinely lost
  // residuals need loss evidence and settlement.
  const missingSources = context.uncoveredMissingSources;

  if (
    evidence.size !== missingSources.length ||
    missingSources.some(source =>
      !evidence.has(source.pick_exception_id)
    )
  ) {
    throw packExceptionError(
      'PACK_RESOLUTION_MISSING_EVIDENCE_REQUIRED'
    );
  }

  // Mixed custody settlement remains closed until the
  // combined unit/allocation lock ordering is integrated.
  // Mixed custody is coordinated by the atomic resolver.

  const settlements: {
    lineId: string;
    sourceExceptionId: string;
    deviceEventId: string;
    result: Awaited<ReturnType<typeof settleConfirmedMissingResidual>>;
    balance: Awaited<ReturnType<typeof requirePackResidualSettled>>;
  }[] = [];

  for (const source of missingSources) {
    const sourceExceptionId = source.pick_exception_id;
    const lineId = source.lasyncro_line_item_id;

    const deviceEventId = uuidv5(
      [
        'pack-missing-residual',
        shopId,
        operationId,
        sourceExceptionId
      ].join(':'),
      RESIDUAL_EVENT_NS
    );

    const result = await settleConfirmedMissingResidual(
      trx,
      {
        shopId,
        actorId,
        batchId,
        orderId,
        lineId,
        sourceExceptionId,
        deviceEventId,
        recountLineId: evidence.get(sourceExceptionId)!,
        cycleId,
        operationId
      }
    );

    const balance = await requirePackResidualSettled(
      trx,
      {
        shopId,
        batchId,
        orderId,
        lineId,
        sourceExceptionId
      }
    );

    if (
      balance.residual_quantity !== 0 ||
      result.residual_after !== 0 ||
      result.allocation_id !== balance.allocation_id ||
      !balance.settlement_refs.includes(
        result.reservation_release_movement_id
      )
    ) {
      throw packExceptionError(
        'PACK_RESOLUTION_SETTLEMENT_UNPROVEN'
      );
    }

    settlements.push({
      lineId,
      sourceExceptionId,
      deviceEventId,
      result,
      balance
    });
  }

  return { ...context, settlements };
}

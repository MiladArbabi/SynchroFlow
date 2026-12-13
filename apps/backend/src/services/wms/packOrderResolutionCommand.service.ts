import type { Knex } from 'knex';

import { stagePackAtomicResolutionReceipt } from './packAtomicResolution.service.js';
import {
  collectPackResolutionFacts,
  type PackResolutionSettlementInput
} from './packOrderResolutionFacts.service.js';
import { beginPackReadOnlyValidation } from './packResolutionReadMode.service.js';
import { requireProblemCenterAccess } from '../permissions/problemCenterAccess.service.js';
import { discoverReplacementContexts, eligibleHighlight, readTaskFloor } from './packReplacementFinder.service.js';
import {
  acquirePackReplacement,
  discoverPackReplacementCandidates,
  type PackReplacementAcquisitionInput,
  type PackReplacementScope
} from './packReplacement.service.js';
import { assertPackEventId, packExceptionError } from './packExceptionEvidence.service.js';

/**
 * Problem Center "Resolve → Confirm" command for one Pack exception cycle.
 *
 * The operator states only what the physical investigation established:
 * optional per-unit overrides (a reported unit turned out usable) and, for
 * missing stock, the existing residual evidence. Targets, outcome and default
 * dispositions are derived server-side from locked custody evidence, so no
 * evidence is entered twice. Authority, tenant scope, idempotency and the
 * transaction remain server-owned; the atomic resolver re-validates everything.
 */
export interface PackResolveCommand {
  shopId: number;
  actorId: number;
  batchId: string;
  orderId: string;
  cycleId: string;
  operationId: string;
  dispositionOverrides?: { registrationId: string; disposition: 'usable' | 'damaged' }[];
  missingEvidence?: { sourceExceptionId: string; recountLineId: string }[];
}

/** Derive the authoritative atomic-resolution input. Read-only. */
export async function derivePackResolutionInput(
  trx: Knex.Transaction,
  cmd: PackResolveCommand
): Promise<PackResolutionSettlementInput> {
  const { shopId, batchId, orderId, cycleId } = cmd;
  [batchId, orderId, cycleId, cmd.operationId].forEach(assertPackEventId);

  const receipts = await trx('problem_bin_registration_operations')
    .where({ shop_id: shopId })
    .whereRaw("result->>'custody_basis' = 'outbound'")
    .whereRaw("result->>'order_id' = ?", [orderId])
    .whereRaw("result->>'exception_cycle_id' = ?", [cycleId])
    .whereNotExists(
      trx('problem_bin_registration_resolutions as z')
        .select(trx.raw('1'))
        .whereRaw('z.shop_id = problem_bin_registration_operations.shop_id')
        .whereRaw('z.registration_id = problem_bin_registration_operations.operation_id')
    )
    .orderBy('operation_id')
    .select('operation_id', 'lasyncro_unit_id', 'result');

  const defects = new Set<string>(
    await trx('pack_defect_unit_evidence')
      .where({ shop_id: shopId, cycle_id: cycleId })
      .pluck('lasyncro_unit_id')
  );

  const overrides = new Map<string, 'usable' | 'damaged'>();
  for (const o of cmd.dispositionOverrides ?? []) {
    assertPackEventId(o.registrationId);
    if (!['usable', 'damaged'].includes(o.disposition) || overrides.has(o.registrationId) ||
        !receipts.some(r => r.operation_id === o.registrationId)) {
      throw packExceptionError('PACK_RESOLUTION_DISPOSITION_INVALID');
    }
    overrides.set(o.registrationId, o.disposition);
  }

  // Default: a unit with exact defect evidence is written off; any other
  // unit diverted to the Problem Bin returns to Pack as usable.
  const dispositions = receipts.map(r => ({
    registrationId: r.operation_id as string,
    disposition: overrides.get(r.operation_id) ??
      (defects.has(r.lasyncro_unit_id) ? 'damaged' as const : 'usable' as const),
  }));

  const lines = await trx('order_line_items')
    .where({ lasyncro_order_id: orderId })
    .orderBy('lasyncro_line_item_id')
    .select('lasyncro_line_item_id', 'quantity');

  const picked = await trx('pick_scan_log')
    .where({ shop_id: shopId, pick_batch_id: batchId, status: 'confirmed' })
    .whereIn('lasyncro_line_item_id', lines.map(l => l.lasyncro_line_item_id))
    .groupBy('lasyncro_line_item_id')
    .select('lasyncro_line_item_id', trx.raw('SUM(quantity_confirmed)::int AS qty'));

  const priorCycles = await trx('pack_order_resolution_events')
    .where({ shop_id: shopId, lasyncro_order_id: orderId, pick_batch_id: batchId })
    .whereNot('cycle_id', cycleId)
    .select('result');

  const writtenOff = new Map<string, number>();
  const bump = (lineId: string) => writtenOff.set(lineId, (writtenOff.get(lineId) ?? 0) + 1);
  for (const prior of priorCycles) {
    for (const d of prior.result?.outboundDispositions ?? []) {
      if (d.disposition === 'damaged') bump(d.line_item_id);
    }
  }
  dispositions.forEach((d, i) => {
    if (d.disposition === 'damaged') bump(receipts[i].result.line_item_id);
  });

  // Verified acquisitions (any cycle) are custody the operator already proved;
  // they are never re-entered at Resolve.
  const acquired = await trx('pack_replacement_acquisitions')
    .where({ shop_id: shopId, lasyncro_order_id: orderId, pick_batch_id: batchId })
    .groupBy('lasyncro_line_item_id')
    .select('lasyncro_line_item_id', trx.raw('SUM(quantity)::int AS qty'));

  const targets = lines.map(l => {
    const id = l.lasyncro_line_item_id as string;
    const qty = Number(picked.find(p => p.lasyncro_line_item_id === id)?.qty ?? 0);
    const gained = Number(acquired.find(a => a.lasyncro_line_item_id === id)?.qty ?? 0);
    return {
      lineId: id,
      approvedTarget: Math.max(0, qty + gained - (writtenOff.get(id) ?? 0)),
    };
  });

  // A reduced shipment is a commercial decision; the resolver requires
  // management authority for it. Full restoration needs Problem Center access.
  const outcome = targets.every((t, i) => t.approvedTarget === Number(lines[i].quantity))
    ? 'full' as const
    : 'partial' as const;

  return {
    shopId, actorId: cmd.actorId, batchId, orderId, cycleId,
    operationId: cmd.operationId, outcome, targets, dispositions,
    missingEvidence: cmd.missingEvidence ?? [],
  };
}

/**
 * Resolve (confirm=false): read-only validation in a PostgreSQL READ ONLY
 * transaction. It derives the input, checks current authority and the full
 * locked-evidence plan without locks or writes, and reports what Confirm needs.
 * Confirm (confirm=true): one authoritative atomic resolution transaction.
 * Replays of a committed operation return the frozen receipt.
 * Resolution never completes Pack or Ship.
 */
export async function executePackResolveCommand(
  db: Knex,
  cmd: PackResolveCommand,
  confirm: boolean
) {
  if (!Number.isSafeInteger(cmd.shopId) || cmd.shopId <= 0) {
    throw packExceptionError('PACK_RESOLUTION_SCOPE_INVALID');
  }
  if (!confirm) {
    return db.transaction(async trx => {
      await beginPackReadOnlyValidation(trx);
      await trx.raw('SELECT set_config(?, ?, true)', ['app.current_tenant', String(cmd.shopId)]);
      const prior = await trx('pack_order_resolution_events')
        .where({ shop_id: cmd.shopId, operation_id: cmd.operationId }).first('result');
      if (prior) return { ...prior.result, replayed: true, preview: true };
      const input = await derivePackResolutionInput(trx, cmd);
      const context = await collectPackResolutionFacts(trx, input);
      const damaged = input.dispositions.filter(d => d.disposition === 'damaged').length;
      const uncovered = context.uncoveredMissingSources.map(s => s.pick_exception_id as string);
      const provided = new Set((cmd.missingEvidence ?? []).map(m => m.sourceExceptionId));
      return {
        preview: true,
        replayed: false,
        outcome: input.outcome,
        targets: context.plan.map(l => ({
          lineId: l.lineId, approvedTarget: l.approvedTarget, remainingDeficit: l.remainingDeficit,
        })),
        dispositions: input.dispositions,
        acquisitions: context.cycleAcquisitions.map(a => ({
          operationId: a.operation_id, lineId: a.lasyncro_line_item_id, kind: a.kind, quantity: Number(a.quantity),
        })),
        inventoryLoss: damaged > 0 || uncovered.length > 0,
        managementRequired: input.outcome === 'partial' || damaged > 0 || uncovered.length > 0,
        missingLossEvidenceRequired: uncovered.filter(id => !provided.has(id)),
        authority: context.scope.authority,
      };
    });
  }
  return db.transaction(async trx => {
    await trx.raw('SELECT set_config(?, ?, true)', ['app.current_tenant', String(cmd.shopId)]);
    // Idempotent replay uses the frozen request, never a re-derivation.
    const prior = await trx('pack_order_resolution_events')
      .where({ shop_id: cmd.shopId, operation_id: cmd.operationId })
      .first('request');
    const input: PackResolutionSettlementInput = prior
      ? (typeof prior.request === 'string' ? JSON.parse(prior.request) : prior.request)
      : await derivePackResolutionInput(trx, cmd);
    if (prior && input.actorId !== cmd.actorId) {
      throw packExceptionError('PACK_RESOLUTION_REPLAY_CONFLICT');
    }
    const result = await stagePackAtomicResolutionReceipt(trx, input);
    return { ...result, preview: false };
  });
}

/** Replacement Finder discovery for one order line. Read-only. */
export async function executePackReplacementDiscovery(
  db: Knex, scope: PackReplacementScope & { actorId: number }
) {
  return db.transaction(async trx => {
    await beginPackReadOnlyValidation(trx);
    await trx.raw('SELECT set_config(?, ?, true)', ['app.current_tenant', String(scope.shopId)]);
    await requireProblemCenterAccess(trx, scope.shopId, scope.actorId, false, false);
    const discovery = await discoverPackReplacementCandidates(trx, scope);
    // SF-S8-FIND-REPLACEMENT-001 — additive, read-only Finder presentation.
    // `floor` is TASK-SCOPED geometry (B3): no stock, no occupancy, so it does
    // not stand in for the Growth+ Inventory Live Map. `eligible` is the one
    // set the map highlight and the availability list both render (RC03).
    const floor = await readTaskFloor(trx, scope.shopId);
    const eligible = eligibleHighlight(discovery.candidates, discovery.located_original);
    return { ...discovery, floor, eligible };
  });
}

/**
 * SF-S8-FIND-REPLACEMENT-001 — global Free Scan entry. Read-only: resolves a
 * scan to the operator's open Pick/Pack exception contexts for that exact
 * variant, so the canonical Finder is always entered WITH a valid context
 * (B2). Authorizes nothing; acquisition remains acquirePackReplacement's.
 */
export async function executeReplacementContextDiscovery(
  db: Knex, input: { shopId: number; actorId: number; scan: string }
) {
  return db.transaction(async trx => {
    await beginPackReadOnlyValidation(trx);
    await trx.raw('SELECT set_config(?, ?, true)', ['app.current_tenant', String(input.shopId)]);
    await requireProblemCenterAccess(trx, input.shopId, input.actorId, false, false);
    return discoverReplacementContexts(trx, input.shopId, input.scan);
  });
}

/**
 * Replacement acquisition. confirm=false validates read-only; confirm=true
 * commits one exactly-once acquisition (replay returns the frozen receipt).
 */
export async function executePackReplacementAcquisition(
  db: Knex, input: PackReplacementAcquisitionInput, confirm: boolean
) {
  if (!Number.isSafeInteger(input.shopId) || input.shopId <= 0) {
    throw packExceptionError('PACK_REPLACEMENT_SCOPE_INVALID');
  }
  return db.transaction(async trx => {
    if (!confirm) await beginPackReadOnlyValidation(trx);
    await trx.raw('SELECT set_config(?, ?, true)', ['app.current_tenant', String(input.shopId)]);
    return acquirePackReplacement(trx, input);
  });
}

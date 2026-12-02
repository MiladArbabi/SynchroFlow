import type { Knex } from 'knex';
import { v5 as uuidv5 } from 'uuid';

import {
  collectPackResolutionFacts,
  type PackResolutionFactsInput
} from './packOrderResolutionFacts.service.js';

import {
  registrationEnabled,
  assertRegistrationHierarchy
} from '../inventory/problemBinRegistration.service.js';

import {
  assertStowDestinationEligible
} from './stowDestinationEligibility.service.js';

import { resolveLocationIdentity } from
  './locationIdentity.service.js';

import {
  assertPackEventId,
  packEvidenceFingerprint,
  packExceptionError
} from './packExceptionEvidence.service.js';

import { lockStowDestinationHierarchy } from './stowDestinationEligibility.service.js';
import { requireProblemCenterAccess } from '../permissions/problemCenterAccess.service.js';
import { anchorPackOrders } from './packOrderAnchor.service.js';
import { raiseProblemTask } from './cancellationUnwind.service.js';

const NS = 'b1d6c0de-5e2a-4b8f-8c3a-0f4e7d9a2c61';

/**
 * Staged outbound disposition component.
 * Requires the final atomic order resolver and migration 0246.
 * No standalone endpoint may invoke this component.
 */
export async function settlePackOutboundDispositions(
  trx: Knex.Transaction,
  input: PackResolutionFactsInput,
  lockedContext?: Awaited<ReturnType<typeof collectPackResolutionFacts>>
) {
  if (!registrationEnabled()) {
    throw packExceptionError('PROBLEM_BIN_REGISTRATION_DISABLED');
  }

  const context = lockedContext ?? await collectPackResolutionFacts(trx, input);

  const {
    shopId, actorId, batchId, orderId,
    cycleId, operationId
  } = input;

  const refuse = () => {
    throw packExceptionError('PACK_OUTBOUND_DISPOSITION_INVALID');
  };

  if (!context.receipts.length) refuse();

  // Mixed accounting/custody settlement remains gated.
  // Mixed custody is coordinated by the atomic resolver.

  const dispositions = new Map(
    input.dispositions.map(d => [
      d.registrationId, d.disposition
    ])
  );

  const prepared: {
    request: Record<string, any>;
    result: Record<string, any>;
    nextStatus: 'picked' | 'written_off';
  }[] = [];

  for (const receipt of context.receipts) {
    const proof = receipt.result;
    const disposition = dispositions.get(receipt.operation_id);

    if (disposition !== 'usable' && disposition !== 'damaged') {
      throw packExceptionError('PACK_OUTBOUND_DISPOSITION_INVALID');
    }

    if (
      disposition === 'damaged' &&
      context.scope.authority !== 'management'
    ) {
      throw packExceptionError('PACK_OUTBOUND_MANAGEMENT_REQUIRED');
    }

    if (await trx('problem_bin_registration_resolutions')
      .where({
        shop_id: shopId,
        registration_id: receipt.operation_id
      }).first()) {
      throw packExceptionError('PROBLEM_BIN_ALREADY_SETTLED');
    }

    const bin = proof.problem_bin_location as string;

    const location = await resolveLocationIdentity(
      trx, shopId, bin
    );

    if (
      !location?.active ||
      location.type !== 'bin' ||
      location.zone_type !== 'problem' ||
      location.location_code !== bin
    ) refuse();

    await assertStowDestinationEligible(trx, shopId, bin);
    await assertRegistrationHierarchy(trx, shopId, bin);

    const recount = await trx('inventory_recount_lines as l')
      .join('inventory_recount_tasks as t',
        't.recount_task_id', 'l.recount_task_id')
      .where({
        't.shop_id': shopId,
        'l.lasyncro_variant_id': proof.variant_id,
        'l.location_code': bin
      })
      .whereIn('t.status', [
        'dispatched', 'claimed', 'counting', 'manual_review'
      ]).first();

    if (recount) {
      throw packExceptionError('PROBLEM_BIN_UNDER_RECOUNT');
    }

    const eventId = uuidv5([
      'pack-outbound-disposition',
      shopId, operationId, receipt.operation_id
    ].join(':'), NS);

    const request = {
      operation_id: eventId,
      order_operation_id: operationId,
      registration_id: receipt.operation_id,
      mode: 'pack_outbound',
      action: disposition === 'usable' ? 'release' : 'write_off',
      lasyncro_unit_id: receipt.lasyncro_unit_id,
      disposition,
      order_id: orderId,
      pick_batch_id: batchId,
      cycle_id: cycleId
    };

    const result = {
      ...request,
      context: 'problem_bin_registration_resolution',
      custody_basis: 'outbound',
      line_item_id: proof.line_item_id,
      variant_id: proof.variant_id,
      problem_bin_location: bin,
      pick_scan_id: proof.pick_scan_id,
      allocation_id: proof.allocation_id,
      original_movement_id: proof.movement_id,
      outcome: disposition === 'usable'
        ? 'returned_to_pack'
        : 'written_off',
      authority: context.scope.authority,
      quantity: 1,
      remaining_quantity: 0,
      destination_location: null,
      movement_ids: []
    };

    prepared.push({
      request,
      result,
      nextStatus: disposition === 'usable'
        ? 'picked'
        : 'written_off'
    });
  }

  // Every disposition is validated before custody writes begin.
  for (const entry of prepared) {
    const { request, result, nextStatus } = entry;

    await trx('problem_bin_registration_resolutions').insert({
      shop_id: shopId,
      operation_id: request.operation_id,
      registration_id: request.registration_id,
      operator_id: actorId,
      request,
      result
    });

    const changed = await trx('inventory_units')
      .where({
        shop_id: shopId,
        lasyncro_unit_id: request.lasyncro_unit_id,
        lasyncro_variant_id: result.variant_id,
        current_location_code: result.problem_bin_location,
        status: 'quarantined'
      })
      .update({
        status: nextStatus,
        current_location_code: null,
        quarantined_from_location: null,
        quarantined_from_status: null,
        updated_at: new Date()
      });

    if (changed !== 1) {
      throw packExceptionError('PACK_OUTBOUND_CUSTODY_CHANGED');
    }
  }

  return {
    ...context,
    dispositions: prepared.map(entry => entry.result)
  };
}

export interface CancelledPackOutboundRecoveryInput {
  shopId: number;
  actorId: number;
  registrationId: string;
  operationId: string;
  disposition: 'usable' | 'damaged';
}

/**
 * SF-PACK-CANCELLATION-CLOSURE-001 — diverted unit of a cancelled order.
 *
 * Caller owns the tenant transaction. Validated in SQL by
 * validate_pack_outbound_cancelled_recovery (authoritative cancellation,
 * exact LSU custody, authority, defect evidence for damage) and by a deferred
 * commit guard (custody transition + exactly one canonical credit task).
 *   usable  → unit returns to order-retained custody (status picked) and one
 *             order_cancelled task (quantity 1) is raised; supervisor re_stow
 *             is the single stock credit, exactly as for Pick-retained units.
 *   damaged → written_off; stock already left inventory at Pick, so no
 *             movement and no Problem Bin debit.
 * Pack resolution requires an active (picked/packing) order, this path a
 * cancelled one: under the shared order anchor they are mutually exclusive.
 */
export async function recoverCancelledPackOutbound(
  trx: Knex.Transaction,
  input: CancelledPackOutboundRecoveryInput
) {
  const { shopId, actorId, registrationId, operationId, disposition } = input;
  if (!trx.isTransaction) throw packExceptionError('PACK_RESOLUTION_TRANSACTION_REQUIRED');
  if (!registrationEnabled()) throw packExceptionError('PROBLEM_BIN_REGISTRATION_DISABLED');
  [registrationId, operationId].forEach(assertPackEventId);
  if (!Number.isSafeInteger(shopId) || shopId <= 0 || !Number.isSafeInteger(actorId) || actorId <= 0 ||
      (disposition !== 'usable' && disposition !== 'damaged')) {
    throw packExceptionError('PACK_OUTBOUND_CANCELLED_RECOVERY_INVALID');
  }

  await lockStowDestinationHierarchy(trx, shopId);
  const authority = await requireProblemCenterAccess(trx, shopId, actorId, disposition === 'damaged');

  const receipt = await trx('problem_bin_registration_operations')
    .where({ shop_id: shopId, operation_id: registrationId })
    .whereRaw("result->>'custody_basis' = 'outbound'")
    .first('operation_id', 'lasyncro_unit_id', 'result');
  if (!receipt) throw packExceptionError('PACK_OUTBOUND_CANCELLED_RECOVERY_INVALID');
  const proof = receipt.result;
  const orderId = String(proof.order_id);
  assertPackEventId(orderId);

  // Same order anchor as Pack resolution, acquisition and cancellation unwind.
  if (!await anchorPackOrders(trx, shopId, [orderId])) throw packExceptionError('PACK_EXCEPTION_ORDER_NOT_FOUND');

  const fingerprintFields = { registration_id: registrationId, disposition, actor_id: actorId };
  const prior = await trx('problem_bin_registration_resolutions')
    .where({ shop_id: shopId, registration_id: registrationId }).first('operation_id', 'operator_id', 'request', 'result');
  if (prior) {
    if (prior.operation_id !== operationId || prior.operator_id !== actorId || prior.request?.disposition !== disposition) {
      throw packExceptionError('PROBLEM_BIN_ALREADY_SETTLED');
    }
    return { ...prior.result, replayed: true };
  }

  const state = await trx('order_warehouse_status').where({ lasyncro_order_id: orderId }).forUpdate().first('status');
  const fulfillment = await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId }).first('status');
  if (state?.status !== 'cancelled' || fulfillment?.status !== 'cancelled') {
    throw packExceptionError('PACK_OUTBOUND_ORDER_NOT_CANCELLED');
  }

  const unit = await trx('inventory_units')
    .where({ shop_id: shopId, lasyncro_unit_id: receipt.lasyncro_unit_id, status: 'quarantined',
      current_location_code: proof.problem_bin_location })
    .forUpdate().first('lasyncro_variant_id');
  if (!unit || unit.lasyncro_variant_id !== proof.variant_id) throw packExceptionError('PACK_OUTBOUND_CUSTODY_CHANGED');

  const recoveryTaskId = disposition === 'usable'
    ? await raiseProblemTask(trx, { shopId, lasyncroOrderId: orderId, lasyncroVariantId: proof.variant_id, quantity: 1 })
    : null;

  const request = {
    operation_id: operationId,
    registration_id: registrationId,
    mode: 'pack_outbound_cancelled',
    action: disposition === 'usable' ? 'release' : 'write_off',
    lasyncro_unit_id: receipt.lasyncro_unit_id,
    disposition,
    order_id: orderId,
  };
  const result = {
    ...request,
    context: 'problem_bin_registration_resolution',
    custody_basis: 'outbound',
    line_item_id: proof.line_item_id,
    variant_id: proof.variant_id,
    problem_bin_location: proof.problem_bin_location,
    pick_scan_id: proof.pick_scan_id,
    original_movement_id: proof.movement_id,
    outcome: disposition === 'usable' ? 'returned_to_order_custody' : 'written_off',
    authority,
    recovery_task_id: recoveryTaskId,
    evidence_fingerprint: packEvidenceFingerprint(fingerprintFields),
    quantity: 1,
    remaining_quantity: 0,
    destination_location: null,
    movement_ids: [],
  };

  await trx('problem_bin_registration_resolutions').insert({
    shop_id: shopId, operation_id: operationId, registration_id: registrationId,
    operator_id: actorId, request, result,
  });

  const changed = await trx('inventory_units')
    .where({ shop_id: shopId, lasyncro_unit_id: receipt.lasyncro_unit_id, lasyncro_variant_id: proof.variant_id,
      current_location_code: proof.problem_bin_location, status: 'quarantined' })
    .update({
      status: disposition === 'usable' ? 'picked' : 'written_off',
      current_location_code: null, quarantined_from_location: null, quarantined_from_status: null,
      updated_at: new Date(),
    });
  if (changed !== 1) throw packExceptionError('PACK_OUTBOUND_CUSTODY_CHANGED');

  return { ...result, replayed: false };
}

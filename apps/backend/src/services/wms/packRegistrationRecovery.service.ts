import type { Knex } from 'knex';
import { getOrderPackEligibility } from './packEligibility.service.js';
import { PackSessionError } from './packOrderSession.service.js';

type Scope = { shopId: number; userId: number; batchId: string; orderId: string; sessionId: string; eventId?: string };

// Caller supplies a repeatable-read tenant transaction. This function never locks or writes.
export async function readPackRegistrationRecovery(trx: Knex.Transaction, scope: Scope) {
  const { shopId, userId, batchId, orderId, sessionId, eventId } = scope;
  const orderScope = { shop_id: shopId, pick_batch_id: batchId, lasyncro_order_id: orderId };
  const session = await trx('pack_order_sessions').where({ ...orderScope, id: sessionId,
    operator_id: userId, status: 'active' }).first('generation', 'custody_ack_required');
  if (!session) throw new PackSessionError('PACK_SESSION_REQUIRED');
  const eligibility = await getOrderPackEligibility(trx, { shopId, pickBatchId: batchId, lasyncroOrderId: orderId });
  const state = await trx('order_warehouse_status').where({ lasyncro_order_id: orderId }).first('pack_verification_epoch', 'status');
  const epoch = state?.pack_verification_epoch ?? null;
  const pending = epoch && await trx('pack_decision_requests').where({ ...orderScope,
    status: 'pending', exception_cycle_id: epoch }).first('id');
  const resolved = epoch && !pending && await trx('pack_order_resolution_events').where(orderScope)
    .whereRaw("result->>'resumptionEpoch' = ?", [epoch]).first('cycle_id');
  const cycle = pending ? epoch : resolved?.cycle_id ?? null;
  const reports = cycle ? (await trx.raw(`
    SELECT source.id AS source_exception_id, p.lasyncro_line_item_id, e.exception_type,
           d.lasyncro_unit_id, receipt.operation_id, receipt.bin, receipt.disposed,
           CASE WHEN e.pick_exception_id IS NULL OR source.id IS NULL THEN 'evidence_conflict'
                WHEN e.exception_type IN ('item_missing','short_pick') AND d.lasyncro_unit_id IS NULL THEN 'not_applicable'
                WHEN e.exception_type NOT IN ('product_defect','packaging_defect') OR d.lasyncro_unit_id IS NULL THEN 'evidence_conflict'
                WHEN receipt.n > 1 OR receipt.matches IS FALSE THEN 'evidence_conflict'
                WHEN receipt.disposed THEN 'registration_resolved'
                WHEN receipt.operation_id IS NOT NULL THEN 'registered'
                ELSE 'not_registered' END AS registration_state
    FROM pack_decision_requests p
    LEFT JOIN LATERAL unnest(p.source_exception_ids) source(id) ON true
    LEFT JOIN pick_exceptions e ON e.shop_id=p.shop_id AND e.pick_batch_id=p.pick_batch_id
      AND e.lasyncro_line_item_id=p.lasyncro_line_item_id AND e.pick_exception_id=source.id
    LEFT JOIN pack_defect_unit_evidence d ON d.shop_id=p.shop_id AND d.cycle_id=p.exception_cycle_id
      AND d.request_id=p.id AND d.source_exception_id=source.id
    LEFT JOIN LATERAL (
      SELECT count(*) AS n, min(r.operation_id::text) AS operation_id,
        min(r.result->>'problem_bin_location') AS bin,
        bool_and(coalesce(r.result->>'order_id'=p.lasyncro_order_id::text
          AND r.result->>'pick_batch_id'=p.pick_batch_id::text AND r.result->>'line_item_id'=p.lasyncro_line_item_id::text
          AND r.result->>'lasyncro_unit_id'=d.lasyncro_unit_id AND length(r.result->>'problem_bin_location')>0,false)) AS matches,
        bool_or(EXISTS (SELECT 1 FROM problem_bin_registration_resolutions z
          WHERE z.shop_id=r.shop_id AND z.registration_id=r.operation_id)) AS disposed
      FROM problem_bin_registration_operations r WHERE r.shop_id=p.shop_id AND r.lasyncro_unit_id=d.lasyncro_unit_id
        AND r.result->>'custody_basis'='outbound' AND r.result->>'exception_cycle_id'=p.exception_cycle_id::text
    ) receipt ON true
    WHERE p.shop_id=? AND p.pick_batch_id=? AND p.lasyncro_order_id=? AND p.exception_cycle_id=?
      AND (? = false OR p.status='pending')
    ORDER BY p.lasyncro_line_item_id, source.id, d.lasyncro_unit_id
  `, [shopId,batchId,orderId,cycle,!!pending])).rows.map((r: any) => ({
    source_exception_id: r.source_exception_id, lasyncro_line_item_id: r.lasyncro_line_item_id,
    exception_type: r.exception_type, lasyncro_unit_id: r.lasyncro_unit_id,
    registration_state: r.registration_state, receipt: ['registered','registration_resolved'].includes(r.registration_state)
      ? { operation_id: r.operation_id, problem_bin_location: r.bin } : null,
  })) : [];
  const event = eventId && await trx('operator_audit_log').where({ shop_id: shopId, operator_id: userId,
    action_type: 'pack_exception_creation', entity_type: 'order', entity_id: orderId })
    .whereRaw("metadata->>'device_event_id' = ? AND metadata->'request'->>'batchId' = ?", [eventId,batchId]).first('metadata');
  const active = ['picked','packing'].includes(state?.status);
  return { ...orderScope, operator_id: userId, pack_session_id: sessionId, session_generation: Number(session.generation),
    pack_verification_epoch: epoch, exception_cycle_id: cycle, cycle_state: pending ? 'open' : resolved ? 'resolved' : 'none',
    pack_gate: !active || !eligibility ? 'unavailable' : pending || session.custody_ack_required || !eligibility.packable
      || reports.some((r: {registration_state: string}) => r.registration_state === 'evidence_conflict') ? 'blocked' : 'fresh_verification_allowed',
    reports, ...(eventId && { report_event: { device_event_id: eventId, state: event ? 'committed' : 'not_observed' } }) };
}

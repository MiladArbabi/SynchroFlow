// apps/backend/src/services/audit/operatorAudit.service.ts
import { Knex } from 'knex';

/**
 * OPERATOR AUDIT SERVICE (AUD-01)
 * --------------------------------
 * Append-only audit trail for all operator actions.
 * Called from every state transition in the WMS pipeline.
 *
 * Never throws — audit failures must not block operational flow.
 * Errors are logged but swallowed.
 *
 * Usage:
 *   await writeAuditLog(trx, {
 *     shopId, operatorId,
 *     actionType: 'stow_confirm',
 *     entityType: 'stow_task',
 *     entityId: stowTaskId,
 *     metadata: { location_code, quantity },
 *   });
 */

export type AuditActionType =
  | 'receive_inspect'
  | 'receive_reconcile_finalize'
  | 'receive_close'
  | 'barcode_print'
  | 'stow_claim'
  | 'stow_assign'
  | 'stow_exception'
  | 'stow_confirm'
  | 'stow_reconcile'
  | 'pick_unit_reverified'
  | 'problem_bin_quarantine'
  | 'problem_bin_release'
  | 'problem_bin_write_off'
  | 'problem_solver_grant'
  | 'problem_solver_revoke'
  | 'pick_claim'
  | 'pick_scan'
  | 'pick_complete'
  // SF-PICK-ASSIGN-01: Pick ownership transitions.
  | 'pick_assign'
  | 'pick_reassign'
  | 'pick_takeover'
  | 'pick_assignment_expired'
  | 'pick_custody_ack'
  // SF-PICK-ASSIGN-01 C010: operator reviewed a historical, generation-less
  // device scan that could not be confirmed (no Pick effect).
  | 'pick_unconfirmed_scan_review'
  | 'pack_scan'
  | 'pack_complete'
  | 'ship_confirm'
  | 'exception_report'
  // ── Returns ──────────────────────────────────────────────
  | 'return_job_create'
  | 'return_job_claim'
  | 'return_line_process'
  | 'return_job_complete'
  | 'return_decision_set'
  | 'return_line_decision_set'
  // ── Inventory recount (INV-PHYSICAL-COUNT-13) ────────────
  | 'recount_create'
  | 'recount_claim'
  | 'recount_close'
  | 'recount_line_review'
  | 'recount_commit'
  | 'recount_shopify_check'
  // RECOUNT-CLAIM-ABANDONED-131: owner/admin explicit ownership recovery.
  | 'recount_reassign'
  // GH-1372: owner/admin opening-count correction or scope extension.
  | 'opening_inventory_supplement'
  // GH-1392: which device works on a Pick or Count.
  | 'phone_task_activated'
  | 'phone_task_taken_back';
export type AuditEntityType =
  | 'receive_job'
  | 'stow_task'
  | 'pick_batch'
  | 'order'
  | 'variant'
  | 'return_job'
  | 'refund_execution_line_item'
  // ── Inventory recount (INV-PHYSICAL-COUNT-13) ────────────
  // Two grains, deliberately distinct: task-level actions
  // (create/claim/close/commit) audit the task; reviewLine
  // audits the individual line so a variance decision is
  // attributable to the specific SKU/bin it corrected, not
  // just the session. `operator_audit_log.entity_type` is
  // varchar with no enum/check, so no migration is required.
  | 'recount_task'
  // SF-PROBLEM-BIN Phase A: one exact LSU quarantined into a Problem Bin.
  | 'inventory_unit'
  // SF-PROBLEM-BIN Phase B S2: per-member problem-solver designation.
  | 'problem_solver_designation'
  | 'recount_line';

export interface WriteAuditLogInput {
  shopId: number;
  /**
   * DECISION RECORD (2026-07-04, RET-AUD service-layer task):
   * Widened to `number | null`. NULL means "no human operator" —
   * a system/webhook-triggered action (see
   * createReturnJobFromCarrierEvent in returnJobs.service.ts).
   * This mirrors the operator_audit_log.operator_id column being
   * relaxed to nullable in migration 0010 — see that migration's
   * inline comment for the full rationale and the deliberately
   * narrow scope (existing operator-facing call sites, e.g.
   * CreateUndeliveredReturnJobInput.operatorId, remain `number`,
   * required — this widening is for genuinely system-only actions,
   * not a general relaxation of operator attribution).
   */
  operatorId: number | null;
  actionType: AuditActionType;
  entityType: AuditEntityType;
  entityId: string;
  metadata?: Record<string, unknown>;
}

export async function writeAuditLog(
  trx: Knex.Transaction,
  input: WriteAuditLogInput
): Promise<void> {
  try {
    await trx('operator_audit_log').insert({
      shop_id: input.shopId,
      operator_id: input.operatorId,
      action_type: input.actionType,
      entity_type: input.entityType,
      entity_id: input.entityId,
      metadata: JSON.stringify(input.metadata ?? {}),
      occurred_at: new Date(),
    });
  } catch (err) {
    // Audit failure must never block operational flow
    console.error('[AUDIT_LOG_FAILED]', {
      actionType: input.actionType,
      entityId: input.entityId,
      error: (err as Error).message,
    });
  }
}
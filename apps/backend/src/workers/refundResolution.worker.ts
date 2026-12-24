// apps/backend/src/workers/refundResolution.worker.ts

/**
 * Refund Resolution Worker (Sovereign UUID)
 * ------------------------------------------
 * DERIVED STATE ONLY.
 *
 * Financial truth:
 *   refund_executions
 *
 * Revenue units are immutable.
 * Refund quantities are derived at read-time
 * from refund_execution_line_items.
 *
 * This worker maintains:
 *   - refund_executions.total_refund_amount
 *
 * Idempotent.
 * Replay-safe.
 */

import { Knex } from 'knex';
import { updateRefundTotal } from '../services/shopify/refundLineRecord.js';

export async function resolveRefundExecution(
  lasyncroRefundExecutionId: string,
  trx: Knex.Transaction
): Promise<void> {

  /**
   * TRANSACTION CONTRACT
   * --------------------
   * Refund resolution MUST participate in reconciliation transaction.
   * It MUST NOT open its own transaction.
   */

  const execution = await trx('refund_executions')
    .where({
      lasyncro_refund_execution_id: lasyncroRefundExecutionId,
    })
    .first();

  if (!execution) return;

  /**
   * REFUND DERIVATION MODEL
   * -----------------------
   * Revenue units are immutable.
   * Refund quantities are derived at read-time
   * from refund_execution_line_items.
   *
   * No per-line mutation or aggregation occurs here.
   * This worker only maintains refund_executions.total_refund_amount.
   */

  await updateRefundTotal(trx, lasyncroRefundExecutionId);

  /**
   * DETERMINISTIC TIMESTAMP RULE
   * ----------------------------
   * Reconciliation projections must never use wall-clock time.
   *
   * We reuse the execution row timestamp instead of trx.fn.now()
   * to guarantee deterministic rebuild behavior.
   *
   * Source of truth:
   * refund_executions.created_at
   */
  await trx('refund_executions')
    .where({
      lasyncro_refund_execution_id: lasyncroRefundExecutionId,
    })
    .update({
      updated_at: execution.created_at,
    });
}
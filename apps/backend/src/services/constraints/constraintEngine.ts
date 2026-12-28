/**
 * CONSTRAINT EVALUATION ENGINE
 * ----------------------------
 * Central deterministic evaluator for operational constraints.
 *
 * Responsibilities:
 * - evaluate system facts
 * - produce constraint evaluation results
 * - NEVER write to database
 *
 * DB writes are handled by projections only.
 */

import { Knex } from 'knex';
import { ConstraintEvaluationResult, ConstraintType } from './constraint.types.js';
import { missingStockForEntry } from '../wms/blockedOrderRecovery.service.js';
import { ordersForPool } from '../orders/orderPoolEligibility.js';
import { evaluateInventoryConstraint, readInventoryDemand } from './evaluators/inventoryConstraintEvaluator.js';
import { evaluateCustomerConstraint } from './evaluators/customerConstraintEvaluator.js';
import { evaluateOperationalConstraint } from './evaluators/operationalConstraintEvaluator.js';

/**
 * PLAN-ACCESS-01: one order alone cannot tell whether returned stock is already
 * needed by orders ahead of it. A waiting order therefore keeps its stock block
 * until recoverBlockedOrders lifts it, unless it no longer needs the variant.
 */
async function keepWaitingForStock(
  trx: Knex.Transaction,
  orderId: string,
  shopId: number,
  evaluated: ConstraintEvaluationResult[]
): Promise<ConstraintEvaluationResult[]> {
  if (evaluated.every((result) => result.isActive)) return evaluated;
  const blocked = new Set<string>(await trx('order_constraints')
    .where({ lasyncro_order_id: orderId, constraint_type: 'inventory', is_active: true }).pluck('target_id'));
  if (blocked.size === 0) return evaluated;
  if (!await ordersForPool(trx, shopId).where('o.lasyncro_order_id', orderId).first('o.lasyncro_order_id')) return evaluated;
  const needed = new Set((await readInventoryDemand(trx, [orderId]))
    .filter((row) => Number(row.remaining_quantity) > 0).map((row) => row.lasyncro_variant_id));
  return evaluated.map((result) => !result.isActive && result.targetId && blocked.has(result.targetId) && needed.has(result.targetId)
    ? { ...result, isActive: true, meta: { ...result.meta, blockType: 'oversell' } }
    : result);
}

/**
 * An order that enters the pool, or needs more units than it had a place for,
 * competes with every other order. Not when something else already blocks it.
 */
async function competeForStock(
  trx: Knex.Transaction, orderId: string, shopId: number, place: ReadonlyMap<string, number>, results: ConstraintEvaluationResult[]
): Promise<ConstraintEvaluationResult[]> {
  if (results.some((result) => result.isActive)) return results;
  if (await trx('order_constraints').where({ lasyncro_order_id: orderId, constraint_type: 'operational', is_active: true })
    .first('constraint_id')) return results;
  const missing = await missingStockForEntry(trx, shopId, orderId, place);
  return results.map((result) => result.type === 'inventory' && result.targetId && missing.has(result.targetId)
    ? { ...result, isActive: true, meta: { ...result.meta, blockType: 'oversell' } }
    : result);
}

/** Pass `place` (readPoolPlace, read before the change) when the result decides whether the order is in the pool. */
export async function evaluateOrderConstraints(
  trx: Knex.Transaction,
  orderId: string,
  shopId: number,
  place?: ReadonlyMap<string, number>
): Promise<ConstraintEvaluationResult[]> {

  /**
   * Constraint evaluator execution
   * --------------------------------
   * Evaluators must never crash the reconciliation pipeline.
   *
   * Failures are logged and treated as inactive constraints
   * to preserve deterministic reconciliation.
   */

  const results: ConstraintEvaluationResult[] = [];

  /**
   * INDEPENDENT EVALUATOR EXECUTION
   * --------------------------------
   * Each constraint must be isolated.
   * Failure in one MUST NOT affect others.
   */

  /**
   * DESIGN INVARIANT:
   * -----------------
   * Constraint evaluators must be:
   * - independent
   * - failure-isolated
   *
   * Never nest evaluators.
   * Never allow one constraint to suppress another.
   */

  //
  // INVENTORY
  //
  try {
    const inventoryResults = await evaluateInventoryConstraint(
      trx,
      orderId,
      shopId
    );

    /**
     * SUPPORT MULTI-RESULT EVALUATORS
     * -------------------------------
     * Inventory constraints are variant-scoped.
     */
    results.push(...await keepWaitingForStock(trx, orderId, shopId, inventoryResults));
  } catch (error) {
    console.error('[CONSTRAINT_ENGINE_EVALUATOR_FAILURE]', {
      orderId,
      shopId,
      evaluator: 'inventory',
      error
    });
    /**
     * Fallback must still emit a single inactive placeholder
     * to preserve deterministic coverage.
     */
    results.push({ type: 'inventory', isActive: false });
  }

  //
  // CUSTOMER
  //
  try {
    const customer = await evaluateCustomerConstraint(
      trx,
      orderId,
      shopId
    );
    results.push(customer);
  } catch (error) {
    console.error('[CONSTRAINT_ENGINE_EVALUATOR_FAILURE]', {
      orderId,
      shopId,
      evaluator: 'customer',
      error
    });
    results.push({ type: 'customer', isActive: false });
  }

  //
  // OPERATIONAL
  //
  try {
    const operational = await evaluateOperationalConstraint(
      trx,
      orderId,
      shopId
    );
    results.push(operational);
  } catch (error) {
    console.error('[CONSTRAINT_ENGINE_EVALUATOR_FAILURE]', {
      orderId,
      shopId,
      evaluator: 'operational',
      error
    });
    results.push({ type: 'operational', isActive: false });
  }

  /**
   * Ensure deterministic coverage of all constraint types.
   *
   * Without this guard, projections cannot resolve
   * previously active constraints for missing evaluators.
   */

  const requiredTypes: ConstraintType[] = [
    'inventory',
    'customer',
    'operational'
  ];

  for (const type of requiredTypes) {

    if (type === 'inventory') {
      /* console.error('[CONSTRAINT_ENGINE_SCOPE_VIOLATION]', {
        orderId,
        type,
        reason: 'attempted to synthesize inventory constraint without targetId'
      }); */
      
      continue;
    }

    if (!results.find(r => r.type === type)) {

      results.push({
        type,
        isActive: false
      });
    }
  }

  /**
   * CRITICAL OBSERVABILITY (DO NOT REMOVE)
   * --------------------------------------
   * Without this, system can silently degrade into:
   * - zero constraints
   * - no risk signals
   * - fake decisions
   *
   * This log is REQUIRED until:
   * - constraint persistence is verified
   * - risk snapshot is non-empty
   */
  /* console.warn('[CONSTRAINT_ENGINE_RESULT]', {
    orderId,
    shopId,
    total: results.length,
    active: results.filter(r => r.isActive).length,
    results
  }); */

  return place ? competeForStock(trx, orderId, shopId, place, results) : results;
}
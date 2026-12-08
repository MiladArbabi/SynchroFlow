/**
 * CANONICAL DOMAIN EVENT PROCESSOR
 * =================================
 *
 * PURPOSE
 * -------
 * Single deterministic execution pipeline for domain events.
 *
 * Architectural invariant:
 *
 *   runtime_state === rebuild_state
 *
 * Therefore BOTH runtime consumers and rebuild replay
 * MUST execute events exclusively through this processor.
 *
 * Execution stages:
 *
 * 1. Project domain event
 * 2. Deterministic reconciliation pipeline
 *
 * Queue transport, scheduling, and rebuild orchestration
 * MUST NOT embed business logic.
 */

import db from '@lasyncro/backend-core/db.js';
import { projectDomainEvent } from '../projection/projection.engine.js';
import { projectOrderInventoryConstraints } from '../projections/orderInventoryConstraintProjection.js';

import { ConflictTypes, ResolutionStrategies } from '../conflict-resolution/conflict.types.js';
import { logConflictResolved } from '../conflict-resolution/conflict.logger.js';

/**
 * RECONCILIATION PIPELINE OWNERSHIP
 * ---------------------------------
 * Obligation flag computation is executed inside
 * reconciliation.handlers.ts as part of the deterministic
 * reconciliation pipeline.
 *
 * The canonical event processor must NOT invoke
 * obligation evaluation directly.
 *
 * Reason:
 * Reconciliation is the single owner of operational
 * state transitions after projection.
 *
 * This prevents pipeline divergence between:
 * - runtime queue reconciliation
 * - deterministic rebuild execution
 */
import { reconcileOrderFulfillment } from '../workers/reconciliation/reconciliation.handlers.js';
import { computeShopOperationalSnapshot } from '../workers/projections/shopOperationalSnapshot.worker.js';

/**
 * RECONCILIATION BACKLOG DIAGNOSTICS (SF-CI-RECONCILIATION-BACKLOG-001 C1)
 * -------------------------------------------------------------------------
 * Identifies the intents behind a RECONCILIATION_BACKLOG_VIOLATION without
 * changing when it is raised. Every query runs through the tenant-guarded `db`
 * under the caller's tenant context (never systemQuery), so only the current
 * tenant's rows are visible, exactly as for the backlog count itself.
 * Identifiers, versions and timestamps only: no observed payload or merchant data.
 */
const BACKLOG_BASELINE_CAPTURE_LIMIT = 1000;
const BACKLOG_DIAGNOSTIC_LIMIT = 5;

type BacklogTracking = {
  baselineIds: Set<string> | null; // null: baseline unknown (capture failed or truncated)
  selectedIds: Set<string>;
  mismatchIds: Set<string>;
};

async function captureBaselineIntentIds(): Promise<Set<string> | null> {
  try {
    const rows = await db('order_reconciliation_intents')
      .select('reconciliation_intent_id')
      .limit(BACKLOG_BASELINE_CAPTURE_LIMIT + 1);
    if (rows.length > BACKLOG_BASELINE_CAPTURE_LIMIT) return null;
    return new Set(rows.map((r: { reconciliation_intent_id: unknown }) => String(r.reconciliation_intent_id)));
  } catch {
    return null; // diagnostics only: never alters processing
  }
}

async function describeBacklog(tracking: BacklogTracking): Promise<string> {
  try {
    const intents = await db('order_reconciliation_intents')
      .select(
        'reconciliation_intent_id',
        'lasyncro_order_id',
        'aggregate_version',
        db.raw('created_at::text AS created_at_text')
      )
      .orderBy('created_at', 'asc')
      .orderBy('reconciliation_intent_id', 'asc')
      .limit(BACKLOG_DIAGNOSTIC_LIMIT);

    const orderIds = [...new Set(intents.map((i: any) => i.lasyncro_order_id))];
    const orders = orderIds.length
      ? await db('orders')
          .whereIn('lasyncro_order_id', orderIds)
          .select('lasyncro_order_id', 'aggregate_version')
      : [];
    const orderVersion = new Map(
      orders.map((o: any) => [String(o.lasyncro_order_id), Number(o.aggregate_version)])
    );

    const detail = intents.map((i: any) => {
      const id = String(i.reconciliation_intent_id);
      const order = String(i.lasyncro_order_id);
      return {
        reconciliation_intent_id: id,
        order_id: order,
        intent_version: Number(i.aggregate_version),
        order_version: orderVersion.has(order) ? orderVersion.get(order) : null,
        created_at: i.created_at_text ?? null,
        existed_at_baseline: tracking.baselineIds ? tracking.baselineIds.has(id) : 'unknown',
        selected: tracking.selectedIds.has(id),
        version_mismatch: tracking.mismatchIds.has(id),
      };
    });
    return `[RECONCILIATION_BACKLOG_DIAGNOSTICS] ${JSON.stringify({ shown: detail.length, intents: detail })}`;
  } catch (err) {
    const code = (err as { code?: string; name?: string })?.code ?? (err as Error)?.name ?? 'unknown';
    return `[RECONCILIATION_BACKLOG_DIAGNOSTICS] unavailable code=${code}`;
  }
}

/**
 * PROCESS DOMAIN EVENT
 * --------------------
 * Deterministic event execution entrypoint.
 *
 * Guarantees:
 * - identical execution path for runtime + rebuild
 * - single source of truth for event processing
 */
export async function processDomainEvent(
  domainEventId: number
) {

  /**
     * DOMAIN EVENT ID NORMALIZATION
     * -----------------------------
     * PostgreSQL drivers may return numeric columns as strings.
     * We therefore normalize before validation.
     */
    const normalizedId = Number(domainEventId);

    if (!Number.isInteger(normalizedId) || normalizedId < 1) {
    throw new Error(
        `[PROCESS_DOMAIN_EVENT_INVALID_ID] ${domainEventId}`
    );
    }

    domainEventId = normalizedId;

    /**
     * INTENT BASELINE (DETERMINISTIC CURSOR)
     * --------------------------------------
     * Use max(reconciliation_intent_id) instead of count
     * to avoid offset-based drift under concurrent inserts.
     */
    const intentBaselineRow = await db('order_reconciliation_intents')
      /**
       * INTENT BASELINE (COMPOSITE CURSOR)
       * ----------------------------------
       * Use (created_at, reconciliation_intent_id) to guarantee strict ordering.
       */
      .select('created_at', 'reconciliation_intent_id')
      .orderBy('created_at', 'desc')
      .orderBy('reconciliation_intent_id', 'desc')
      .first()

    const intentBaselineTime = intentBaselineRow?.created_at ?? null;
    const intentBaselineId = intentBaselineRow?.reconciliation_intent_id ?? null;

    // C1 diagnostics: which intents already existed before this event's projection.
    const backlogTracking: BacklogTracking = {
      baselineIds: await captureBaselineIntentIds(),
      selectedIds: new Set(),
      mismatchIds: new Set(),
    };

    /**
     * STAGE 1
     * --------
     * Materialize domain projections.
     *
     * This step converts domain events into
     * deterministic projection state.
     */
    await projectDomainEvent(domainEventId);

   /**
     * ATOMIC INTENT ACQUISITION
     * --------------------------
     * Lock intents to guarantee:
     * - no concurrent processing
     * - deterministic execution
     */
    const intents = await db.transaction(async (trx) => {
      return trx('order_reconciliation_intents')
        .orderBy('created_at', 'asc')
        /**
         * INTENT SELECTION (NULL-SAFE CURSOR)
         * -----------------------------------
         * If no baseline exists → process ALL intents.
         */
        .where(function () {

          if (!intentBaselineTime) {
            // first run → no baseline → select all
            this.whereRaw('1=1');
            return;
          }

          this.where('created_at', '>', intentBaselineTime)
            .orWhere(function () {
              this.where('created_at', '=', intentBaselineTime)
                  .andWhere('reconciliation_intent_id', '>', intentBaselineId);
            });
        })
        .forUpdate()
        .skipLocked();
    });

  for (const intent of intents) {
    backlogTracking.selectedIds.add(String(intent.reconciliation_intent_id));
  /* console.info('[PROCESS_DOMAIN_EVENT_RECONCILE]', {
    order: intent.lasyncro_order_id,
    version: intent.aggregate_version
  }); */

  /**
   * OBSERVED PAYLOAD NORMALIZATION
   * -------------------------------
   * Must match runtime reconciliation consumer logic.
   *
   * Guarantees deterministic parity between:
   * - queue-driven runtime reconciliation
   * - deterministic rebuild reconciliation
   */

  let observed:
  | {
      status: 'fulfilled';
      observedAt: Date;
      source: 'shopify_sync';
    }
  | undefined;

  /**
   * OBSERVED PAYLOAD NORMALIZATION
   * -------------------------------
   * Must exactly match runtime reconciliation consumer contract.
   */

  if (intent.observed) {
    const parsed =
      typeof intent.observed === 'string'
        ? JSON.parse(intent.observed)
        : intent.observed;

    if (parsed?.status === 'fulfilled') {
      observed = {
        status: 'fulfilled',
        source: 'shopify_sync',
        observedAt: new Date(parsed.observedAt),
      };
    }
  }

  /**
   * STRICT VERSION GATE
   * -------------------
   * Must mirror the reconciliation consumer runtime guard.
   *
   * Guarantees deterministic parity between:
   * - runtime queue consumer
   * - deterministic rebuild processor
   */

  const orderRow = await db('orders')
    .where({ lasyncro_order_id: intent.lasyncro_order_id })
    .select('aggregate_version', 'last_projected_version')
    .first();

  /**
   * STRICT VERSION VALIDATION
   * -------------------------
   * Intent must match the current order aggregate version.
   *
   * We intentionally DO NOT gate on last_projected_version
   * because projection may update it before reconciliation
   * during deterministic rebuild execution.
   *
   * Blocking reconciliation on <= last_projected_version
   * can permanently prevent reconciliation and snapshot
   * generation (observed production incident).
   */
  if (
    !orderRow ||
    intent.aggregate_version !== orderRow.aggregate_version
  ) {
    backlogTracking.mismatchIds.add(String(intent.reconciliation_intent_id));
    console.warn('[PROCESS_DOMAIN_EVENT_VERSION_MISMATCH]', {
      order: intent.lasyncro_order_id,
      intent_version: intent.aggregate_version,
      order_version: orderRow?.aggregate_version
    });
    continue;
  }

  /**
   * REBUILD-02 (2026-08-06): shop_id added for the reconcileOrderFulfillment
   * call below. Without it that function falls into its bootstrap lookup,
   * which uses systemQuery() — and systemQuery does NOT bypass real RLS
   * (RLS_blueprint.md §7), so it threw RECONCILIATION_ORDER_NOT_FOUND on an
   * order that exists. Masked until now because rebuild ran the whole replay
   * under systemDb (BYPASSRLS); SEED-RLS-01b moved it to the guarded db.
   */
  const domainEventRow = await db('domain_events')
    .where({ id: domainEventId })
    .select('event_time', 'shop_id')
    .first();

  if (!domainEventRow?.event_time) {
    throw new Error('[EVENT_TIME_INVARIANT] Missing domain event time');
  }

  /**
   * RECONCILIATION EXECUTION (ALREADY LOCKED)
   * ------------------------------------------
   * Intent row is locked, safe to execute without nested transaction.
   */
  // REBUILD-02: fifth arg is knownShopId — same pattern as
  // projection.db.worker.ts:453, which has always passed it.
  await reconcileOrderFulfillment(
    intent.lasyncro_order_id,
    intent.aggregate_version,
    observed,
    new Date(domainEventRow.event_time),
    domainEventRow.shop_id
  );

  /**
   * INTENT FINALIZATION
   * -------------------
   * Runtime dispatcher deletes intents after
   * publishing them to the queue.
   *
   * Deterministic processor must mirror this
   * behavior to prevent repeated reconciliation
   * during rebuild replay.
   */
  await db('order_reconciliation_intents')
    .where({
      reconciliation_intent_id: intent.reconciliation_intent_id,
    })
    .delete();

  const shopRow = await db('orders')
    .where({ lasyncro_order_id: intent.lasyncro_order_id })
    .select('shop_id')
    .first();

  if (shopRow?.shop_id) {
    /**
     * SNAPSHOT SCHEDULING
     * -------------------
     * Snapshot computation must run in the worker layer,
     * not inside the event processor.
     *
     * This schedules a snapshot recompute instead of
     * executing it inline, preventing reconciliation
     * latency amplification.
     *
     * Worker entrypoint will pick up pending jobs.
     */

    // CONFLICT CLASSIFICATION SIGNAL (PHASE 1 - NON-BREAKING)
    // Type: UPSERT (idempotent by shop_id)
    // Expected conflict: duplicate scheduling → safe merge
    const conflictType = ConflictTypes.DUPLICATE_EVENT;
    const resolutionStrategy = ResolutionStrategies.MERGE;

    /**
     * UNIFIED SNAPSHOT EXECUTION MODEL
     * --------------------------------
     * ALL snapshot computation (runtime + rebuild)
     * MUST go through job queue.
     *
     * No inline execution allowed.
     * Guarantees:
     * - deterministic behavior
     * - identical runtime/rebuild semantics
     * - no transaction leakage or deadlocks
     */
    await db('shop_snapshot_jobs')
      .insert({
        shop_id: shopRow.shop_id,
        scheduled_at: new Date()
      })
      // EXPLICIT MERGE POLICY
      // Type: DUPLICATE_EVENT → latest schedule overwrites previous
      .onConflict(['shop_id'])
        .merge({
          shop_id: shopRow.shop_id,
          scheduled_at: new Date()
        })
        .then(() => {
          logConflictResolved({
            entity: 'shop_snapshot_jobs',
            conflictKey: ['shop_id'],
            conflictType,
            resolutionStrategy,
            note: 'Duplicate snapshot scheduling merged'
          });
        })
        .catch((err) => {
          console.error('[SNAPSHOT_JOB_ENQUEUE_FAILED]', {
            shopId: shopRow.shop_id,
            error: err.message
          });
          throw err;
        });
  }
}

/**
 * INTENT BACKLOG WATCHDOG
 * -----------------------
 * Detect reconciliation pipeline stalls.
 *
 * If intents remain in the table after the processor
 * finishes handling the current event, the runtime
 * reconciliation dispatcher may be stalled.
 *
 * Signal:
 * ORDER_RECONCILIATION_INTENT_BACKLOG
 */
const remainingIntentsRow = await db('order_reconciliation_intents')
  .count<{ count: string }>('reconciliation_intent_id as count')
  .first();

const remainingIntents = Number(remainingIntentsRow?.count ?? 0);

/**
 * BACKLOG VIOLATION GUARD (REBUILD-SAFE)
 * --------------------------------------
 * During full rebuild:
 * - dispatcher is NOT running
 * - intents accumulate temporarily
 *
 * Therefore:
 * - enforce strictly in runtime
 * - log only during rebuild
 */
const isRebuild = process.env.REBUILD_MODE === 'true';

if (remainingIntents > 0) {
  if (isRebuild) {
    console.warn('[REBUILD][INTENT_BACKLOG_DETECTED]', {
      remaining_intents: remainingIntents
    });
  } else {
    // Identifier and condition unchanged; the diagnostics line is appended and
    // describeBacklog() never throws, so it cannot mask this violation.
    throw new Error(
      `[RECONCILIATION_BACKLOG_VIOLATION] remaining_intents=${remainingIntents}\n` +
        (await describeBacklog(backlogTracking))
    );
  }
}
  /**
   * FUTURE STAGES
   * -------------
   * Reconciliation pipeline will be migrated here
   * once rebuild/runtime divergence is removed.
   *
   * Current step introduces canonical processor
   * without changing runtime behavior.
   */
}
/**
 * EXECUTION WORKER (PHASE 1 — INLINE / DIRECT INVOCATION)
 *
 * WHY:
 * - Provides first concrete execution layer
 * - Consumes ExecutionJob and invokes handler
 *
 * GUARANTEES:
 * - Idempotency delegated to handler (via decision_id)
 * - Hard failure if handler missing
 *
 * NOTE:
 * - Queue integration will replace direct invocation
 */

import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { ExecutionJob } from '../domain/decision/Decision.js';
import { getExecutionHandler } from '../execution/execution.registry.js';
import { DecisionRepository } from '../domain/decision/decision.repository.js';
import { getQueueChannel } from '../queue.js';
import { EXECUTION_QUEUE } from '../queues/execution.queue.js';
import { validateExecution } from '../execution/execution.guard.js';

export async function executeJob(
  job: ExecutionJob,
  trx?: any
): Promise<void> {

  console.info('[EXECUTION_WORKER_START]', {
    decision_id: job.decision_id,
    action_type: job.action_type
  });

  const handler = getExecutionHandler(job.action_type);

  /**
   * TRANSACTION HANDLING (CRITICAL)
   * -------------------------------
   * - If trx provided → reuse it (manual execution path)
   * - Else → create new transaction (worker path)
   */
  if (trx) {
    await DecisionRepository.markStarted(trx, job.decision_id);

    try {
      await validateExecution(job, trx);
      await handler(job, trx);

      /**
       * NOTE:
       * - Pass trx to handler for atomic execution
       * - Ensures handler DB writes are part of same transaction
       */
      await DecisionRepository.markSuccess(trx, job.decision_id);

      /**
       * EXECUTION COMPLETION TIMESTAMP (CRITICAL)
       * -----------------------------------------
       * executed_at must reflect actual execution completion.
       */
      await trx('decision_execution_queue')
        .where({ decision_id: job.decision_id })
        .update({
          status: 'success',
          executed_at: trx.fn.now(),
        });

      console.info('[EXECUTION_WORKER_SUCCESS]', {
        decision_id: job.decision_id
      });
    } catch (error) {
      await DecisionRepository.markFailure(
        trx,
        job.decision_id,
        (error as Error).message
      );

      /**
       * FAILURE TIMESTAMP (CRITICAL)
       * ----------------------------
       * Ensures lifecycle closes even on failure.
       */
      await trx('decision_execution_queue')
        .where({ decision_id: job.decision_id })
        .update({
          status: 'failure',
          executed_at: trx.fn.now(),
          error: (error as Error).message,
        });

      console.error('[EXECUTION_WORKER_FAILURE]', {
        decision_id: job.decision_id,
        error: (error as Error).message
      });

      throw error;
    }
  } else {
    /**
     * withTenant: sets app.current_tenant for RLS on decisions
     * and decision_execution_queue tables within this transaction.
     */
    await withTenant(job.shop_id, async (trx) => {
      await DecisionRepository.markStarted(trx, job.decision_id);

      try {
        await validateExecution(job, trx);
        await handler(job, trx);

        /**
         * NOTE:
         * - Same guarantee for worker-managed transactions
         * - Prevents partial commits across boundaries
         */
        await DecisionRepository.markSuccess(trx, job.decision_id);

        /**
         * EXECUTION COMPLETION TIMESTAMP (CRITICAL)
         * -----------------------------------------
         * executed_at must reflect actual execution completion.
         */
        await trx('decision_execution_queue')
          .where({ decision_id: job.decision_id })
          .update({
            status: 'success',
            executed_at: trx.fn.now(),
          });

        console.info('[EXECUTION_WORKER_SUCCESS]', {
          decision_id: job.decision_id
        });
      } catch (error) {

        await DecisionRepository.markFailure(
          trx,
          job.decision_id,
          (error as Error).message
        );

        /**
         * FAILURE TIMESTAMP (CRITICAL)
         * ----------------------------
         * Ensures lifecycle closes even on failure.
         */
        await trx('decision_execution_queue')
          .where({ decision_id: job.decision_id })
          .update({
            status: 'failure',
            executed_at: trx.fn.now(),
            error: (error as Error).message,
          });

        console.error('[EXECUTION_WORKER_FAILURE]', {
          decision_id: job.decision_id,
          error: (error as Error).message
        });

        throw error;
      }
    });
  }
}

/**
 * QUEUE MESSAGE HANDLER
 * ---------------------
 * Parses job and executes it.
 *
 * FAIL POLICY:
 * - Log error
 * - ACK to prevent poison loops (phase 1)
 * - Retry strategy will be added later (DLQ)
 */
async function processExecutionMessage(
  msg: { content: Buffer; properties?: any } | null
) {
  if (!msg) return;

  try {
    const job = JSON.parse(
      msg.content.toString()
    ) as ExecutionJob;

    /**
     * EXECUTION IDEMPOTENCY GUARD (CRITICAL)
     * -------------------------------------
     * Prevents duplicate execution across retries / race conditions.
     *
     * Policy:
     * - If already executed → skip
     * - If already started → skip (in-flight protection)
     */
    // The queue message already carries its tenant identity, so the
    // idempotency read must use that tenant instead of a cross-tenant policy.
    const existing = await withTenant(job.shop_id, (trx) =>
      trx('decision_execution_queue')
        .where({ decision_id: job.decision_id })
        .first()
    );

    if (existing) {
      /**
       * EXECUTION IDEMPOTENCY GUARD (CORRECTED)
       * ---------------------------------------
       * - success → already executed → skip
       * - in_progress → already being executed → skip
       *
       * IMPORTANT:
       * - pending MUST be executed (it is the entry state)
       */
      if (existing.status === 'success' || existing.status === 'in_progress') {
        console.warn('[EXECUTION_SKIPPED_ALREADY_PROCESSED]', {
          decision_id: job.decision_id,
          status: existing.status
        });

        getQueueChannel(EXECUTION_QUEUE).ack(msg as any);
        return;
      }
    }

    /**
     * RETRY METADATA EXTRACTION (CRITICAL)
     * -----------------------------------
     * Extract retry count from RabbitMQ headers.
     *
     * Guarantees:
     * - visibility into retry attempts
     * - enables future retry cap + poison handling
     */
    const retryCount = Number(
        msg.properties?.headers?.['x-retry-count'] || 0
    );

    /* console.info('[EXECUTION_RETRY_METADATA]', {
        decision_id: job.decision_id,
        retry_count: retryCount
    }); */

    /**
     * RETRY CAP ENFORCEMENT (CRITICAL)
     * --------------------------------
     * Prevents infinite retry loops.
     *
     * Policy:
     * - Max attempts = 3
     * - Beyond this → terminal failure (poison)
     */
    const MAX_RETRY_ATTEMPTS = 3;

    if (retryCount >= MAX_RETRY_ATTEMPTS) {
        console.error('[EXECUTION_POISON_MESSAGE]', {
            decision_id: job.decision_id,
            retry_count: retryCount
        });

        /**
         * withTenant: sets app.current_tenant for RLS on decisions
         * and decision_execution_queue tables.
         */
        await withTenant(job.shop_id, async (trx) => {
          await DecisionRepository.markFailure(
            trx,
            job.decision_id,
            'Max retry attempts exceeded'
          );
          await trx('decision_execution_queue')
            .where({ decision_id: job.decision_id })
            .update({
              status: 'failure',
              executed_at: trx.fn.now(),
              error: 'Max retry attempts exceeded',
            });
        });

        /**
         * ACK to REMOVE from queue permanently.
         * Prevents infinite DLQ cycling.
         */
        getQueueChannel(EXECUTION_QUEUE).ack(msg as any);
        return;
    }

    /**
     * EXECUTION MODE GATE (CRITICAL)
     * ------------------------------
     * Prevents automatic execution of manual decisions.
     *
     * Manual mode:
     * - job stays in system
     * - requires explicit trigger (API/UI)
     */
    if (job.execution_mode === 'manual') {
      console.info('[EXECUTION_SKIPPED_MANUAL_MODE]', {
        decision_id: job.decision_id
      });

      /**
       * IDEMPOTENT INSERT (SAFE + OBSERVABLE)
       * -------------------------------------
       * - Uses UNIQUE(decision_id)
       * - Detects duplicates via error handling (no schema change required)
       */
      try {
        // THREAD A-2 cont'd (2026-06-30): was systemQuery() — only skips
        // the app-level guard, not real RLS. This table's write policy
        // is strict (split policy, see 0075 migration) — this insert
        // was failing live, confirmed via [EXECUTION_WORKER_JOB_FAILED]
        // "new row violates row-level security policy", looping through
        // all 3 retries to poison-message failure. job.shop_id already
        // known — use withTenant (already imported in this file) for
        // real tenant context.
        await withTenant(job.shop_id, async (trx) => {
          await trx('decision_execution_queue').insert({
            decision_id: job.decision_id,
            shop_id: job.shop_id,
            status: 'pending',
            created_at: trx.fn.now()
          });
        });
      } catch (err: any) {
        /**
         * DUPLICATE DETECTION (CRITICAL)
         * ------------------------------
         * Postgres unique violation = 23505
         */
        if (err.code === '23505') {
          console.warn('[EXECUTION_DUPLICATE_DETECTED]', {
            decision_id: job.decision_id
          });
        } else {
          throw err;
        }
      }

      getQueueChannel(EXECUTION_QUEUE).ack(msg as any);

      return;
    }

    /**
     * AUTOMATED EXECUTION PATH
     * ------------------------
     * Reached only when execution_mode !== 'manual'.
     * Delegates to executeJob which owns the full transaction,
     * lifecycle tracking, and handler dispatch.
     *
     * ACK only after successful execution to preserve at-least-once guarantee.
     */
    console.info('[EXECUTION_WORKER_AUTOMATED]', {
      decision_id: job.decision_id,
      action_type: job.action_type
    });

    await executeJob(job);

    getQueueChannel(EXECUTION_QUEUE).ack(msg as any);

  } catch (err) {
    console.error('[EXECUTION_WORKER_JOB_FAILED]', {
      decision_id: (() => {
        try {
          return JSON.parse(msg.content.toString())?.decision_id;
        } catch {
          return 'UNKNOWN_DECISION_ID';
        }
      })(),
      error_message: (err as Error).message,
      /**
       * NOTE:
       * - Fixes duplicate key bug (previously overwrote error)
       * - Adds decision_id for observability + traceability
       * - Safe parsing prevents secondary failure during logging
       */
    });

    /**
     * RETRY + POISON ROUTING (CRITICAL)
     * ---------------------------------
     * - Increment retry count via headers
     * - Requeue manually with updated metadata
     * - Preserve DLQ fallback for safety
     */
    const retryCount = Number(
     msg.properties?.headers?.['x-retry-count'] || 0
    );

    const nextRetryCount = retryCount + 1;
    const channel = getQueueChannel(EXECUTION_QUEUE);

    /**
     * SOFT BLOCK ERRORS — no retry
     * -----------------------------
     * These are operator-resolvable conditions, not system failures.
     * Retrying would be wasteful and misleading.
     * The decision stays in 'failure' state until the operator resolves
     * the underlying issue and re-triggers execution.
     */
    const SOFT_BLOCK_ERRORS = new Set([
      'INCOMPLETE_SHIPPING_ADDRESS',
      'SHOPIFY_ALREADY_FULFILLED',
      'EXTERNAL_ORDER_ID_NOT_FOUND',
      'PROCEED_FULFILLMENT_RETIRED',
      'PRIVACY_SHOP_ERASED',
    ]);

    if (SOFT_BLOCK_ERRORS.has((err as Error).message)) {
      if ((err as Error).message === 'PROCEED_FULFILLMENT_RETIRED') {
        const job = JSON.parse(msg.content.toString()) as ExecutionJob;

        // executeJob's failure writes rolled back; persist terminal failure before ACK.
        await withTenant(job.shop_id, async (trx) => {
          await DecisionRepository.markFailure(
            trx,
            job.decision_id,
            'PROCEED_FULFILLMENT_RETIRED'
          );
          await trx('decision_execution_queue')
            .where({ decision_id: job.decision_id })
            .update({
              status: 'failure',
              executed_at: trx.fn.now(),
              error: 'PROCEED_FULFILLMENT_RETIRED',
            });
        });
      }

      console.warn('[EXECUTION_SOFT_BLOCK]', {
        decision_id: (() => {
          try { return JSON.parse(msg.content.toString())?.decision_id; }
          catch { return 'UNKNOWN_DECISION_ID'; }
        })(),
        reason: (err as Error).message,
      });
      channel.ack(msg as any);
      return;
    }

    /**
     * RETRY BACKOFF STRATEGY (ALIGNED WITH RECONCILIATION)
     * ---------------------------------------------------
     * - Exponential backoff
     * - Cap at 30s
     * - Matches reconciliation retry behavior for consistency
     */
    const retryDelayMs = Math.min(
        1000 * Math.pow(2, retryCount),
        30000
    );

  /**
   * SAFE RETRY ENQUEUE (CRITICAL)
   * -----------------------------
   * - Must confirm enqueue BEFORE ack
   * - Prevents message loss on failure
   */
  await channel.sendToQueue(
    EXECUTION_QUEUE,
    msg.content,
    {
      persistent: true,
      headers: {
        ...msg.properties?.headers,
        'x-retry-count': nextRetryCount
      },
      expiration: String(retryDelayMs)
    }
  );

  console.warn('[EXECUTION_RETRY_SCHEDULED]', {
    retry_count: nextRetryCount,
    delay_ms: retryDelayMs
  });

  /**
   * ACK ONLY AFTER SUCCESSFUL ENQUEUE
   */
  channel.ack(msg as any);

    console.warn('[EXECUTION_RETRY_REQUEUED]', {
        retry_count: nextRetryCount
    });
  }
}

let executionChannel: ReturnType<typeof getQueueChannel> | null = null;
let executionConsumerTag: string | null = null;
let executionAttachmentPromise: Promise<void> | null = null;
let executionStopPromise: Promise<void> | null = null;
let acceptingExecutionDeliveries = false;
const activeExecutionDeliveries = new Set<Promise<void>>();
let executionDeliveryFailures: unknown[] = [];

function ownExecutionDelivery(
  msg: { content: Buffer; properties?: any } | null
): Promise<void> {
  if (!acceptingExecutionDeliveries) return Promise.resolve();

  let owned!: Promise<void>;
  owned = processExecutionMessage(msg)
    .catch((error) => {
      executionDeliveryFailures.push(error);
      throw error;
    })
    .finally(() => {
      activeExecutionDeliveries.delete(owned);
    });
  activeExecutionDeliveries.add(owned);
  return owned;
}

function handleExecutionDelivery(
  msg: { content: Buffer; properties?: any } | null
): void {
  void ownExecutionDelivery(msg).catch(() => undefined);
}

export function startExecutionWorker(): Promise<void> {
  if (executionStopPromise) {
    return executionStopPromise.then(() => startExecutionWorker());
  }
  if (executionAttachmentPromise) return executionAttachmentPromise;
  if (acceptingExecutionDeliveries && executionConsumerTag) {
    return Promise.resolve();
  }

  const channel = getQueueChannel(EXECUTION_QUEUE);
  executionChannel = channel;
  acceptingExecutionDeliveries = true;
  executionDeliveryFailures = [];

  channel.addSetup(async (ch: any) => {
    const { assertExecutionQueue } = await import('../queues/execution.queue.js');

    await assertExecutionQueue(ch);

    /**
     * CRITICAL:
     * Ensures queue exists BEFORE consume.
     * Prevents:
     * - missing queue crashes
     * - undefined retry behavior
     */
  });

  const attachment = Promise.resolve(channel.consume(
      EXECUTION_QUEUE,
      handleExecutionDelivery,
      { noAck: false }
    ))
    .then(async (reply) => {
      const consumerTag = reply?.consumerTag;
      if (!consumerTag) {
        throw new Error('[execution-worker] consume() returned no consumerTag');
      }
      if (!acceptingExecutionDeliveries) {
        await channel.cancel(consumerTag);
        return;
      }
      executionConsumerTag = consumerTag;
    });

  let ownedAttachment!: Promise<void>;
  ownedAttachment = attachment.finally(() => {
    if (executionAttachmentPromise === ownedAttachment) {
      executionAttachmentPromise = null;
    }
  });
  executionAttachmentPromise = ownedAttachment;

  console.log('[execution-worker] listening on', EXECUTION_QUEUE);
  return ownedAttachment;
}

export function stopExecutionWorker(): Promise<void> {
  if (executionStopPromise) return executionStopPromise;

  acceptingExecutionDeliveries = false;
  const operation = (async () => {
    const failures: unknown[] = [];
    const attachment = executionAttachmentPromise;
    if (attachment) {
      try { await attachment; } catch (error) { failures.push(error); }
    }

    const channel = executionChannel;
    const consumerTag = executionConsumerTag;
    executionConsumerTag = null;
    if (channel && consumerTag) {
      try { await channel.cancel(consumerTag); } catch (error) { failures.push(error); }
    }

    const deliveryResults = await Promise.allSettled(Array.from(activeExecutionDeliveries));
    for (const result of deliveryResults) {
      if (result.status === 'rejected') failures.push(result.reason);
    }
    failures.push(...executionDeliveryFailures);
    executionDeliveryFailures = [];
    executionChannel = null;
    if (failures.length > 0) throw failures[0];
  })();

  let ownedStop!: Promise<void>;
  ownedStop = operation.finally(() => {
    if (executionStopPromise === ownedStop) executionStopPromise = null;
  });
  executionStopPromise = ownedStop;
  return ownedStop;
}

import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { computeShopOperationalSnapshot } from './shopOperationalSnapshot.worker.js';
import { aggregateAlertsForShop } from '../../services/alerts/alerts.aggregator.js';

const POLL_INTERVAL_MS = 2000;

let intervalHandle: ReturnType<typeof setInterval> | null = null;
let pollRunning = false;
let inFlightPoll: Promise<void> | null = null;

/**
 * LOGGING: structured + centralized-ready
 * Replaceable with real logger without changing call sites
 */
const log = (message: string, meta?: Record<string, unknown>) => {
  process.stdout.write(
    JSON.stringify({
      level: 'info',
      context: 'snapshot-dispatcher',
      message,
      ...(meta ?? {}),
      timestamp: new Date().toISOString(),
    }) + '\n'
  );
};

async function pollShopSnapshotJobs(): Promise<void> {
  if (pollRunning) return;
  pollRunning = true;

  try {
    /**
     * PROJECTION CATCHUP DELAY (CRITICAL)
     * -------------------------------------
     * Snapshot jobs are scheduled during projection processing.
     * If consumed immediately, the snapshot captures partial state
     * (e.g. orders not yet paid/fulfilled) producing inflated
     * constrained_orders and incorrect revenue figures.
     *
     * Wait 10 seconds after scheduling before processing,
     * giving the projection worker time to catch up.
     */
    const dueTenants = await systemQuery(
      db.raw('SELECT shop_id FROM public.list_due_shop_snapshot_tenants(?)', [20])
    );
    const jobs: Array<{ shop_id: number }> = dueTenants.rows;

    for (const job of jobs) {
      try {
        await computeShopOperationalSnapshot(String(job.shop_id));
        /**
         * ALERTS AGGREGATION
         * --------------------------
         * Runs after every snapshot recomputation.
         * Upserts ranked operator alerts from constraint,
         * SLA, and revenue signals.
         */
        await aggregateAlertsForShop(job.shop_id);
        /**
         * DAILY OPERATIONAL BRIEF (DEV-08 FIX)
         * --------------------------------------
         * projectDailyOperationalBrief was fully declared in
         * projectionContracts/projectionDependencies/projectionExecutionOrder
         * but never dispatched anywhere — daily_operational_brief_snapshot
         * stayed empty regardless of seed/rebuild order. This is the one
         * canonical per-shop snapshot pipeline (reconciliation -> here),
         * so it belongs alongside its two siblings above, not in rebuild
         * (rebuild is intentionally pure / no bulk recompute, see its
         * own header comment) and not as a separate cron job.
         *
         * aggregateVersion is accepted by the function signature but
         * unused in its body — passing 0 is safe, not a placeholder hack.
         */
        await withTenant(job.shop_id, async (trx) => {
          const { projectDailyOperationalBrief } = await import('../../projections/dailyOperationalBriefProjection.js');
          await projectDailyOperationalBrief(trx, String(job.shop_id), 0, new Date());
          // AMD-2: a payment, refund or edit can change paid revenue without a new order event.
          const { projectRevenueDaily } = await import('../../projections/orderRevenueDailyProjection.js');
          await projectRevenueDaily(trx, String(job.shop_id), 0, new Date());
        });

        await withTenant(job.shop_id, (trx) =>
          trx('shop_snapshot_jobs')
            .where({ shop_id: job.shop_id })
            .delete()
        );

        console.info('[snapshot-dispatcher] snapshot completed', {
          shopId: job.shop_id
        });

      } catch (err) {

        console.error('[snapshot-dispatcher] snapshot failed', {
          shopId: job.shop_id,
          error: err instanceof Error ? err.message : err
        });
      }
    }
  } finally {
    pollRunning = false;
  }
}

/**
 * SHOP SNAPSHOT JOB DISPATCHER
 * -----------------------------
 * Consumes scheduled snapshot jobs and executes
 * Control Tower snapshot recomputation.
 *
 * Guarantees:
 * - one snapshot job per shop
 * - deterministic recomputation
 * - worker isolation from reconciliation pipeline
 */
export async function startShopSnapshotJobDispatcher() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
  log('started');

  intervalHandle = setInterval(() => {
    if (inFlightPoll) return;

    inFlightPoll = pollShopSnapshotJobs()
      .catch((err) => {
        console.error('[snapshot-dispatcher] poll failed', {
          error: err instanceof Error ? err.message : err,
        });
      })
      .finally(() => {
        inFlightPoll = null;
      });
  }, POLL_INTERVAL_MS);
}

export async function stopShopSnapshotJobDispatcher() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }

  const activePoll = inFlightPoll;
  if (activePoll) {
    await activePoll;
  }

  pollRunning = false;
  log('stopped');
}

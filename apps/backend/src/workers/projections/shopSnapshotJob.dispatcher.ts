import { randomUUID } from 'crypto';
import type { Knex } from 'knex';
import db, { setTenantContext, systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { computeShopOperationalSnapshot } from './shopOperationalSnapshot.worker.js';
import { recoverBlockedOrders } from '../../services/wms/blockedOrderRecovery.service.js';
import { aggregateAlertsForShop } from '../../services/alerts/alerts.aggregator.js';

const POLL_INTERVAL_MS = 2000;
/** One shop may work this long; then its statements are cancelled and rolled back. */
const SHOP_TIME_LIMIT_MS = 60_000;
/** Cancelled work ends at once. Only a dead connection does not: then the others stop waiting for it. */
const STOP_GRACE_MS = 5_000;
/** A started job is due again after this, unless it finishes: longer than a run may take. */
const LEASE_SECONDS = 90;
/** A failed shop retries after this, behind the others. */
const RETRY_AFTER_SECONDS = 30;
const LOCK_TIMEOUT = '5s';
const STATEMENT_TIMEOUT = '15s';
/** Ends the open transaction of a worker that froze, so that another one can take the shop. */
const IDLE_TIMEOUT = '30s';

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

/** Shops whose run could not be ended. */
const stillRunning = new Set<number>();
let shopTimeLimitMs = SHOP_TIME_LIMIT_MS;

const boundWaits = (trx: Knex.Transaction) =>
  trx.raw(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'; SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}';
    SET LOCAL idle_in_transaction_session_timeout = '${IDLE_TIMEOUT}'`);

/**
 * WHO HAS THE JOB
 * ---------------
 * `lease` is the due time that the claim wrote. Requests keep it and every claim
 * writes a later one, so a worker has the job only while the row still carries it.
 * `version` is the row version, which every request changes.
 *
 * A lease can run out while its work is still ending. So every transaction of a
 * run also holds a shared lock (1307), and a claim needs that lock for itself:
 * it cannot succeed before the last one ended, and a later one finds the lease gone.
 */
interface Claim { lease: string; version: string }
const CLAIM_COLUMNS = `extract(epoch FROM scheduled_at)::text AS lease, xmin::text AS version`;
const ownedJob = (trx: Knex.Transaction, shopId: number, lease: string) =>
  trx('shop_snapshot_jobs').where({ shop_id: shopId }).whereRaw('extract(epoch FROM scheduled_at)::text = ?', [lease]);

/** One run of a shop's job. Every transaction of it calls `begin` first. */
class ShopRun {
  private readonly name: string;
  private readonly deadline = Date.now() + shopTimeLimitMs;
  /** Leaves most of the run for the steps after recovery. */
  readonly recoveryMs = shopTimeLimitMs / 3;
  constructor(readonly shopId: number, readonly claim: Claim) {
    this.name = `shop-job-${shopId}-${randomUUID().slice(0, 8)}`;
  }

  /** Sets the limits, proves the job is still ours, and names the transaction so that `cancel` finds it and nothing else. */
  readonly begin = async (trx: Knex.Transaction): Promise<void> => {
    if (Date.now() >= this.deadline) throw new Error('SHOP_JOB_TIME_LIMIT');
    await setTenantContext(trx, this.shopId);
    await boundWaits(trx);
    await trx.raw(`SET LOCAL application_name = '${this.name}'`);
    await trx.raw('SELECT pg_advisory_xact_lock_shared(1307, ?)', [this.shopId]);
    if (!await ownedJob(trx, this.shopId, this.claim.lease).first('shop_id')) throw new Error('SHOP_JOB_TAKEN_OVER');
  };

  readonly inShop = <T>(work: (trx: Knex.Transaction) => Promise<T>): Promise<T> => withTenant(this.shopId, async (trx) => {
    await this.begin(trx);
    return work(trx);
  });

  private readonly cancel = async () => systemQuery(db.raw(
    'SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE application_name = ? AND usename = current_user', [this.name]));

  /** Waits for `work` to end, and ends it when its time is up. */
  async finish(work: Promise<void>): Promise<void> {
    let ended = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outOfTime = new Promise<never>((_, reject) => {
      let cancelling = false;
      const stop = () => {
        if (ended) return;
        if (Date.now() >= this.deadline + STOP_GRACE_MS) return reject(new Error('SHOP_JOB_NOT_ENDED'));
        timer = setTimeout(stop, 250);
        // Repeated: a cancel between two statements has no effect. Never waited for: it may hang as well.
        if (cancelling) return;
        cancelling = true;
        this.cancel()
          .catch((err: Error) => console.error('[snapshot-dispatcher] cancel failed', { shopId: this.shopId, error: err.message }))
          .finally(() => { cancelling = false; });
      };
      timer = setTimeout(stop, Math.max(0, this.deadline - Date.now()));
    });
    try {
      await Promise.race([work, outOfTime]);
    } finally {
      ended = true;
      clearTimeout(timer);
    }
  }
}

/** Takes a due job by moving its due time. Whoever does not get it changes nothing. */
const claimJob = (shopId: number): Promise<Claim | undefined> => withTenant(shopId, async (trx) => {
  await boundWaits(trx);
  const due = await trx('shop_snapshot_jobs').where({ shop_id: shopId })
    .whereRaw(`scheduled_at <= now() - interval '2 seconds'`).forUpdate().first('shop_id');
  if (!due) return undefined;
  const { rows: [work] } = await trx.raw('SELECT pg_try_advisory_xact_lock(1307, ?) AS ended', [shopId]);
  const seconds = work.ended ? LEASE_SECONDS : RETRY_AFTER_SECONDS; // else ask again later, behind the others
  const [claim] = await trx('shop_snapshot_jobs').where({ shop_id: shopId })
    .update({ scheduled_at: trx.raw(`clock_timestamp() + interval '${seconds} seconds'`) }).returning(trx.raw(CLAIM_COLUMNS));
  return work.ended ? claim : undefined;
});

/** Done, unless something changed meanwhile or work remains: then it is due again, behind the shops already waiting. */
const finishJob = ({ shopId, claim, inShop }: ShopRun, complete: boolean) => inShop(async (trx) => {
  const current = await ownedJob(trx, shopId, claim.lease).forUpdate().first(trx.raw(CLAIM_COLUMNS));
  if (!current) return;
  const job = ownedJob(trx, shopId, claim.lease);
  if (complete && current.version === claim.version) await job.delete();
  else await job.update({ scheduled_at: trx.fn.now() });
});

/** Without this the lease is the retry. */
const retryLater = (shopId: number, { lease }: Claim) => withTenant(shopId, async (trx) => {
  await boundWaits(trx);
  await ownedJob(trx, shopId, lease).update({ scheduled_at: trx.raw(`now() + interval '${RETRY_AFTER_SECONDS} seconds'`) });
});

async function runShopJob(run: ShopRun): Promise<void> {
  const { shopId } = run;
  // PLAN-ACCESS-01: first, so the snapshot below already shows returned orders.
  // A failure keeps the job for a retry but does not stop the snapshot.
  let recovery: 'complete' | 'more' | 'failed';
  try {
    recovery = await run.inShop((trx) => recoverBlockedOrders(trx, shopId, { turnMs: run.recoveryMs })) ? 'complete' : 'more';
  } catch (err) {
    recovery = 'failed';
    console.error('[BLOCKED_ORDER_RECOVERY_FAILED]', { shopId, error: err instanceof Error ? err.message : err });
  }

  await computeShopOperationalSnapshot(String(shopId), undefined, { onTransaction: run.begin });
  /**
   * ALERTS AGGREGATION
   * --------------------------
   * Runs after every snapshot recomputation.
   * Upserts ranked operator alerts from constraint,
   * SLA, and revenue signals.
   */
  await aggregateAlertsForShop(shopId, run.begin);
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
  await run.inShop(async (trx) => {
    const { projectDailyOperationalBrief } = await import('../../projections/dailyOperationalBriefProjection.js');
    await projectDailyOperationalBrief(trx, String(shopId), 0, new Date());
    // AMD-2: a payment, refund or edit can change paid revenue without a new order event.
    const { projectRevenueDaily } = await import('../../projections/orderRevenueDailyProjection.js');
    await projectRevenueDaily(trx, String(shopId), 0, new Date());
  });

  if (recovery === 'failed') throw new Error('BLOCKED_ORDER_RECOVERY_FAILED');
  await finishJob(run, recovery === 'complete');
  console.info('[snapshot-dispatcher] snapshot completed', { shopId });
}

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
      const shopId = Number(job.shop_id);
      let claim: Claim | undefined;
      try {
        claim = await claimJob(shopId);
        if (!claim) continue;
        if (stillRunning.has(shopId)) throw new Error('SHOP_JOB_STILL_RUNNING');
        const run = new ShopRun(shopId, claim);
        stillRunning.add(shopId);
        await run.finish(runShopJob(run).finally(() => stillRunning.delete(shopId)));
      } catch (err) {
        console.error('[snapshot-dispatcher] snapshot failed', { shopId, error: err instanceof Error ? err.message : err });
        if (claim) await retryLater(shopId, claim).catch(() => undefined);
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
export async function startShopSnapshotJobDispatcher(options: { shopTimeLimitMs?: number } = {}) {
  shopTimeLimitMs = options.shopTimeLimitMs ?? SHOP_TIME_LIMIT_MS;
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

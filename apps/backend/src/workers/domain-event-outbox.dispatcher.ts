import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import type { deliverStripeOverageEvent } from '../api/billing/stripe.meter.service.js';
import { deliverShopifyOverageEvent } from '../api/billing/shopify.events.service.js';
import { activeOverageCutoff, BILLING_OVERAGE_REFUSALS } from '../services/billing/overageChargeWindow.js';
import { getQueueChannel } from '../queue.js';
import {
  fetchShopifyBillingState,
  type ShopifyBillingState,
} from '../services/shopify/shopifyBillingReconciliation.service.js';
import { dispatchShopifyWebhookRegistrationRecoveryOnce } from '../services/shopify/shopifyWebhookRegistrationRecovery.service.js';

const POLL_INTERVAL_MS = 500;
const BATCH_SIZE = 20;
const SYNC_QUEUE_NAME = 'sync_jobs';
// Bounded wait for the broker confirm; an unconfirmed publish is a retryable failure.
const SYNC_PUBLISH_CONFIRM_TIMEOUT_MS = 5_000;

let running = false;

interface BillingOverageOutboxRow {
  outbox_id: number | string;
  domain_event_id: number | string;
  shop_id: number;
  event_payload: unknown;
  event_time: Date | string;
  retry_count: number;
  first_attempt_at: Date | string;
}

interface BillingOveragePayload {
  billing_provider: 'stripe' | 'shopify';
  overage_units: number;
  idempotency_key: string;
  stripe_customer_id?: string;
  shop_gid?: string;
}

export interface BillingOverageDeliveryDependencies {
  deliverStripe: typeof deliverStripeOverageEvent;
  deliverShopify: typeof deliverShopifyOverageEvent;
}

class BillingOverageRefusedError extends Error {
  constructor(reason: (typeof BILLING_OVERAGE_REFUSALS)[number]) {
    super(reason);
    this.name = 'BillingOverageRefusedError';
  }
}

const isRefusal = (reason: unknown): boolean =>
  (BILLING_OVERAGE_REFUSALS as readonly unknown[]).includes(reason);

// D4: only Shopify is charged. Stripe has no plan-change check, so its events are refused.
const defaultBillingOverageDeliveryDependencies: BillingOverageDeliveryDependencies =
  {
    deliverStripe: async () => {
      throw new BillingOverageRefusedError('BILLING_OVERAGE_STRIPE_DELIVERY_DISABLED');
    },
    deliverShopify: deliverShopifyOverageEvent,
  };

interface ShopifyPlanObservation {
  observedAt: number;
  state: Promise<ShopifyBillingState>;
}

/** Shopify's answers during one pass, by shop. */
type ShopifyPlanObservations = Map<number, ShopifyPlanObservation>;

async function observeShopifyPlan(shopId: number): Promise<ShopifyBillingState> {
  const state = await fetchShopifyBillingState(shopId);
  const cycleStart = state.currentPeriodStart?.toISOString();
  if (state.meteredUnits == null || !cycleStart) return state;

  // Every attempted unit counts: Shopify may hold one whose answer was lost.
  const attempted = await withTenant(shopId, (trx) => trx.raw(
    `SELECT COALESCE(SUM((event.event_payload->>'overage_units')::integer), 0) AS attempted_units
       FROM domain_events AS event
       JOIN domain_event_outbox AS outbox ON outbox.domain_event_id = event.id
      WHERE event.shop_id = ? AND event.event_type = 'billing/overage'
        AND event.event_payload->>'cycle_starts_at' = ?
        AND outbox.first_attempt_at IS NOT NULL
        AND NOT (COALESCE(outbox.last_error, '') = ANY(?))`,
    [shopId, cycleStart, [...BILLING_OVERAGE_REFUSALS]]
  ));
  const attemptedUnits = Number(attempted.rows[0].attempted_units);
  if (state.meteredUnits > attemptedUnits) {
    console.error('[BILLING_OVERAGE_PROVIDER_USAGE_MISMATCH]', {
      shopId, providerUnits: state.meteredUnits, attemptedUnits,
    });
    throw new Error('BILLING_OVERAGE_PROVIDER_USAGE_MISMATCH');
  }
  return state;
}

/**
 * Shopify starts a new cycle at once when a merchant buys a higher plan, and the shop may not be
 * reconciled yet. The charge is valid only if Shopify, asked after the order was packed, still
 * reports the plan and cycle recorded at packing. A later upgrade is safe: Shopify does not bill a
 * timestamp from before its open cycle. One answer covers all earlier orders of the shop.
 */
async function assertShopifyPlanUnchanged(
  row: BillingOverageOutboxRow,
  observations: ShopifyPlanObservations,
): Promise<void> {
  const recorded = row.event_payload as { tier?: string; cycle_starts_at?: string };
  if (!recorded.tier || !recorded.cycle_starts_at) {
    throw new BillingOverageRefusedError('BILLING_OVERAGE_PLAN_OR_CYCLE_CHANGED');
  }

  let observation = observations.get(row.shop_id);
  if (!observation || observation.observedAt < new Date(row.event_time).getTime()) {
    observation = { observedAt: Date.now(), state: observeShopifyPlan(row.shop_id) };
    observations.set(row.shop_id, observation);
  }

  const state = await observation.state;
  if (
    !state.planHandle || state.tier !== recorded.tier || state.trialEndsAt ||
    state.currentPeriodStart?.getTime() !== new Date(recorded.cycle_starts_at).getTime()
  ) {
    throw new BillingOverageRefusedError('BILLING_OVERAGE_PLAN_OR_CYCLE_CHANGED');
  }
}

async function readRecordedRefusal(row: BillingOverageOutboxRow): Promise<string | null> {
  if (Number(row.retry_count) === 0) return null;
  const result = await withTenant(row.shop_id, (trx) => trx.raw(
    'SELECT last_error FROM domain_event_outbox WHERE id = ?', [row.outbox_id]
  ));
  const reason = result.rows[0]?.last_error ?? null;
  return isRefusal(reason) ? reason : null;
}

function parseBillingPayload(raw: unknown): BillingOveragePayload {
  if (!raw || typeof raw !== 'object') {
    throw new Error('BILLING_OVERAGE_PAYLOAD_INVALID');
  }

  const payload = raw as Record<string, unknown>;

  if (
    payload.billing_provider !== 'stripe' &&
    payload.billing_provider !== 'shopify'
  ) {
    throw new Error('BILLING_OVERAGE_PROVIDER_INVALID');
  }

  const overageUnits = Number(payload.overage_units);

  if (!Number.isSafeInteger(overageUnits) || overageUnits <= 0) {
    throw new Error('BILLING_OVERAGE_UNITS_INVALID');
  }

  if (
    typeof payload.idempotency_key !== 'string' ||
    payload.idempotency_key.length === 0
  ) {
    throw new Error('BILLING_OVERAGE_IDEMPOTENCY_KEY_INVALID');
  }

  return {
    billing_provider: payload.billing_provider,
    overage_units: overageUnits,
    idempotency_key: payload.idempotency_key,
    stripe_customer_id:
      typeof payload.stripe_customer_id === 'string'
        ? payload.stripe_customer_id
        : undefined,
    shop_gid:
      typeof payload.shop_gid === 'string'
        ? payload.shop_gid
        : undefined,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown billing delivery error';
}

async function deliverBillingOverage(
  row: BillingOverageOutboxRow,
  delivery: BillingOverageDeliveryDependencies,
  observations: ShopifyPlanObservations,
): Promise<void> {
  const payload = parseBillingPayload(row.event_payload);

  if (payload.billing_provider === 'stripe') {
    await delivery.deliverStripe({
      shopId: row.shop_id,
      stripeCustomerId: payload.stripe_customer_id ?? '',
      overageUnits: payload.overage_units,
      idempotencyKey: payload.idempotency_key,
      occurredAt: row.event_time,
    });
    return;
  }

  await assertShopifyPlanUnchanged(row, observations);
  await delivery.deliverShopify({
    shopId: row.shop_id,
    shopGid: payload.shop_gid ?? '',
    overageUnits: payload.overage_units,
    idempotencyKey: payload.idempotency_key,
    occurredAt: row.event_time,
  });
}

/** Handles one event. Returns the outbox id, or null when nothing is due. */
export async function dispatchBillingOverageOnce(
  delivery: BillingOverageDeliveryDependencies =
    defaultBillingOverageDeliveryDependencies,
  observations: ShopifyPlanObservations = new Map(),
): Promise<string | null> {
  // D4 is opt-in. A missing, ambiguous or future date leaves the queue
  // untouched. The cutoff applies to the original event, never retry time.
  const cutoff = activeOverageCutoff(new Date());
  if (!cutoff) return null;
  const chargeStart = new Date(cutoff);

  const claimed = await systemQuery(
    db.raw('SELECT * FROM public.claim_billing_overage_outbox()')
  );

  const row = claimed.rows?.[0] as BillingOverageOutboxRow | undefined;

  if (!row) return null;

  let recordedRefusal: string | null = null;
  let accepted = false;
  try {
    recordedRefusal = await readRecordedRefusal(row);
    if (recordedRefusal) throw new Error(recordedRefusal);

    const occurred = new Date(row.event_time);
    const window = row.event_payload as { charge_starts_at?: string; cycle_ends_at?: string };
    const cycleEnd = new Date(window?.cycle_ends_at ?? '');
    if (window?.charge_starts_at !== cutoff || !Number.isFinite(occurred.getTime()) || occurred < chargeStart ||
        !Number.isFinite(cycleEnd.getTime()) || occurred >= cycleEnd || new Date() >= cycleEnd) {
      // Preserve the immutable event for audit. Never mark it published or
      // submit it in a later cycle, even if a retry becomes eligible.
      throw new BillingOverageRefusedError('BILLING_OVERAGE_OUTSIDE_CHARGE_WINDOW');
    }
    await deliverBillingOverage(row, delivery, observations);
    accepted = true;

    await systemQuery(
      db.raw(
        'SELECT public.mark_billing_overage_outbox_published(?)',
        [row.outbox_id]
      )
    );

    console.info('[domain-event-outbox] billing overage published', {
      outboxId: row.outbox_id,
      domainEventId: row.domain_event_id,
      shopId: row.shop_id,
    });
  } catch (error) {
    const message = errorMessage(error);

    // Report before writing, so the operator sees it even if the database is unavailable.
    // A refusal is reported once, when it is first decided.
    if (!recordedRefusal) {
      const label = accepted
        // The provider has the unit. The retry repeats the same key, which Shopify never bills twice.
        ? '[BILLING_OVERAGE_ACCEPTED_NOT_RECORDED]'
        : error instanceof BillingOverageRefusedError
          ? '[BILLING_OVERAGE_REFUSED]'
          : '[BILLING_OVERAGE_DELIVERY_FAILED]';
      console.error(label, {
        outboxId: row.outbox_id,
        domainEventId: row.domain_event_id,
        shopId: row.shop_id,
        retryCount: row.retry_count,
        reason: message,
      });
    }

    await systemQuery(
      db.raw(
        'SELECT public.record_billing_overage_outbox_failure(?, ?)',
        [row.outbox_id, message]
      )
    );
  }
  return String(row.outbox_id);
}

/**
 * Handles every due event once, so refused events never delay a valid one, and asks Shopify at most
 * once per shop unless an order was packed after its answer.
 */
export async function dispatchBillingOveragePass(
  delivery?: BillingOverageDeliveryDependencies,
  shouldStop: () => boolean = () => false,
): Promise<void> {
  const observations: ShopifyPlanObservations = new Map();
  const handled = new Set<string>();
  while (!shouldStop()) {
    const outboxId = await dispatchBillingOverageOnce(delivery, observations);
    // A long pass can meet its first failures again after their backoff.
    if (outboxId === null || handled.has(outboxId)) return;
    handled.add(outboxId);
  }
}

export interface ShopifySyncJobMessage {
  integrationId: number;
  intentDomainEventId: number;
}

export type ShopifySyncJobPublisher = (message: ShopifySyncJobMessage) => Promise<void>;

export type ShopifySyncDispatchResult =
  | { kind: 'IDLE' }
  | {
      kind: 'PUBLISHED' | 'PUBLISH_REJECTED';
      outboxId: number;
      intentDomainEventId: number;
      integrationId: number;
      shopId: number;
      recovery: boolean;
    };

/**
 * Persistent sync_jobs message on the confirm channel: resolves only after the
 * broker confirms it; rejects on nack, channel loss or the bounded timeout.
 */
export async function publishShopifySyncJob(message: ShopifySyncJobMessage): Promise<void> {
  await getQueueChannel(SYNC_QUEUE_NAME).sendToQueue(
    SYNC_QUEUE_NAME,
    Buffer.from(JSON.stringify(message)),
    { persistent: true, timeout: SYNC_PUBLISH_CONFIRM_TIMEOUT_MS },
  );
}

/**
 * GH-1068 T3-B durable sync dispatch: claim one eligible intent, publish it
 * with broker confirmation, then mark it published. A failed or unconfirmed
 * publish is recorded for backoff retry; a crash leaves the claim lease to
 * expire. Never launches Shopify sync itself.
 */
export async function dispatchShopifySyncIntentOnce(
  publish: ShopifySyncJobPublisher = publishShopifySyncJob,
): Promise<ShopifySyncDispatchResult> {
  const claimed = await systemQuery(
    db.raw('SELECT * FROM public.claim_shopify_sync_dispatch_outbox()')
  );
  const row = claimed.rows?.[0];
  if (!row) return { kind: 'IDLE' };

  const claim = {
    outboxId: Number(row.outbox_id),
    intentDomainEventId: Number(row.domain_event_id),
    integrationId: Number(row.integration_id),
    shopId: Number(row.shop_id),
    recovery: row.recovery === true,
  };

  try {
    await publish({
      integrationId: claim.integrationId,
      intentDomainEventId: claim.intentDomainEventId,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown sync dispatch error';
    await systemQuery(
      db.raw(
        'SELECT public.record_shopify_sync_dispatch_outbox_failure(?, ?) AS ok',
        [claim.outboxId, message]
      )
    );
    console.error('[domain-event-outbox] sync dispatch publish rejected', {
      ...claim, retryCount: row.retry_count, error: message,
    });
    return { kind: 'PUBLISH_REJECTED', ...claim };
  }

  const marked = await systemQuery(
    db.raw(
      'SELECT public.mark_shopify_sync_dispatch_outbox_published(?) AS ok',
      [claim.outboxId]
    )
  );
  if (marked.rows?.[0]?.ok !== true) {
    // Lease expired and was reclaimed; the duplicate delivery is single-flight safe.
    console.warn('[domain-event-outbox] sync dispatch confirmation not recorded', claim);
  }
  console.info('[domain-event-outbox] sync dispatch published', claim);
  return { kind: 'PUBLISHED', ...claim };
}

// The HTTP runtime owns only Shopify intent delivery, webhook-registration
// recovery and billing overage delivery. The standalone worker owns the combined dispatcher below; bootstrap
// never starts it beside these loops.
let shopifySyncStopped = true;
let shopifySyncTimer: ReturnType<typeof setTimeout> | null = null;
let shopifySyncCycle: Promise<void> | null = null;
let shopifySyncStop: Promise<void> | null = null;

function scheduleShopifySyncDispatch(delay: number): void {
  if (shopifySyncStopped) return;
  shopifySyncTimer = setTimeout(() => {
    shopifySyncTimer = null;
    if (shopifySyncStopped) return;

    // Schedule the next iteration only after claim/publish/mark has settled.
    shopifySyncCycle = dispatchShopifySyncIntentOnce()
      .then(() => undefined)
      .catch((error) => {
        console.error('[shopify-sync-dispatch] iteration failed:', error);
      })
      .finally(() => {
        shopifySyncCycle = null;
        scheduleShopifySyncDispatch(POLL_INTERVAL_MS);
      });
  }, delay);
}

export function startShopifySyncIntentDispatcher(): void {
  if (!shopifySyncStopped || shopifySyncStop) return;
  shopifySyncStopped = false;
  scheduleShopifySyncDispatch(0);
  console.info('[shopify-sync-dispatch] Dispatcher started');
}

export function stopShopifySyncIntentDispatcher(): Promise<void> {
  shopifySyncStopped = true;
  if (shopifySyncTimer) clearTimeout(shopifySyncTimer);
  shopifySyncTimer = null;
  if (shopifySyncStop) return shopifySyncStop;

  // Queue infrastructure remains available until the owned operation drains.
  const activeCycle = shopifySyncCycle;
  shopifySyncStop = Promise.resolve(activeCycle).then(() => undefined).finally(() => {
    shopifySyncStop = null;
  });
  return shopifySyncStop;
}

// Recovery has its own loop so a slow Shopify call cannot stall sync delivery.
// The first run waits one interval; due rows back off by minutes.
const WEBHOOK_RECOVERY_INTERVAL_MS = 30_000;
let webhookRecoveryStopped = true;
let webhookRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
let webhookRecoveryCycle: Promise<void> | null = null;
let webhookRecoveryStop: Promise<void> | null = null;

function scheduleShopifyWebhookRecovery(): void {
  if (webhookRecoveryStopped) return;
  webhookRecoveryTimer = setTimeout(() => {
    webhookRecoveryTimer = null;
    if (webhookRecoveryStopped) return;

    webhookRecoveryCycle = dispatchShopifyWebhookRegistrationRecoveryOnce()
      .then(() => undefined)
      .catch((error) => {
        console.error('[shopify-webhook-recovery] iteration failed:', error);
      })
      .finally(() => {
        webhookRecoveryCycle = null;
        scheduleShopifyWebhookRecovery();
      });
  }, WEBHOOK_RECOVERY_INTERVAL_MS);
}

export function startShopifyWebhookRecoveryDispatcher(): void {
  if (!webhookRecoveryStopped || webhookRecoveryStop) return;
  webhookRecoveryStopped = false;
  scheduleShopifyWebhookRecovery();
  console.info('[shopify-webhook-recovery] Dispatcher started');
}

export function stopShopifyWebhookRecoveryDispatcher(): Promise<void> {
  webhookRecoveryStopped = true;
  if (webhookRecoveryTimer) clearTimeout(webhookRecoveryTimer);
  webhookRecoveryTimer = null;
  if (webhookRecoveryStop) return webhookRecoveryStop;

  const activeCycle = webhookRecoveryCycle;
  webhookRecoveryStop = Promise.resolve(activeCycle).then(() => undefined).finally(() => {
    webhookRecoveryStop = null;
  });
  return webhookRecoveryStop;
}

// Charges are not urgent within a cycle. The interval collects a shop's orders, so
// one Shopify answer covers them.
const BILLING_OVERAGE_INTERVAL_MS = 30_000;
let billingOverageStopped = true;
let billingOverageTimer: ReturnType<typeof setTimeout> | null = null;
let billingOverageCycle: Promise<void> | null = null;
let billingOverageStop: Promise<void> | null = null;

function scheduleBillingOverageDispatch(delay: number): void {
  if (billingOverageStopped) return;
  billingOverageTimer = setTimeout(() => {
    billingOverageTimer = null;
    if (billingOverageStopped) return;

    billingOverageCycle = dispatchBillingOveragePass(undefined, () => billingOverageStopped)
      .catch((error) => {
        console.error('[billing-overage-dispatch] iteration failed:', error);
      })
      .finally(() => {
        billingOverageCycle = null;
        scheduleBillingOverageDispatch(BILLING_OVERAGE_INTERVAL_MS);
      });
  }, delay);
}

export function startBillingOverageDispatcher(): void {
  if (!billingOverageStopped || billingOverageStop) return;
  billingOverageStopped = false;
  scheduleBillingOverageDispatch(0);
  console.info('[billing-overage-dispatch] Dispatcher started');
}

export function stopBillingOverageDispatcher(): Promise<void> {
  billingOverageStopped = true;
  if (billingOverageTimer) clearTimeout(billingOverageTimer);
  billingOverageTimer = null;
  if (billingOverageStop) return billingOverageStop;

  const activeCycle = billingOverageCycle;
  billingOverageStop = Promise.resolve(activeCycle).then(() => undefined).finally(() => {
    billingOverageStop = null;
  });
  return billingOverageStop;
}

export async function startDomainEventOutboxDispatcher() {
  if (running) return;
  running = true;

  console.log('[domain-event-outbox] Dispatcher started');

  while (running) {
    try {
      // Existing non-billing events retain their current publish-marker path.
      await systemQuery(
        db.raw(
          'SELECT * FROM public.dispatch_domain_event_outbox_batch(?)',
          [BATCH_SIZE]
        )
      );

      // billing/overage is durable: claim → provider → success/failure state.
      await dispatchBillingOveragePass();
    } catch (error) {
      console.error('[domain-event-outbox] error:', error);
    }

    try {
      // Shopify sync intents are durable: claim → confirmed publish → marked.
      await dispatchShopifySyncIntentOnce();
    } catch (error) {
      console.error('[domain-event-outbox] sync dispatch error:', error);
    }

    try {
      // SF-L2-SHOPIFY-WEBHOOK-RELIABILITY-001: bounded webhook-registration recovery.
      await dispatchShopifyWebhookRegistrationRecoveryOnce();
    } catch (error) {
      console.error('[domain-event-outbox] webhook registration recovery error:', error);
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

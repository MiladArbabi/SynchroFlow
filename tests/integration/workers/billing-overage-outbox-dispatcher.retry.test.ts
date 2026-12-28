import crypto from 'crypto';

import db, {
  systemQuery,
  withTenant,
  systemTransaction,
  setTenantContext,
} from '@lasyncro/backend-core/db.js';

import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';

import * as dispatcherModule from 'api-src/workers/domain-event-outbox.dispatcher';
import {
  dispatchBillingOverageOnce,
  type BillingOverageDeliveryDependencies,
} from 'api-src/workers/domain-event-outbox.dispatcher';

import * as shopifyBilling from 'api-src/services/shopify/shopifyBillingReconciliation.service';

type Provider = 'stripe' | 'shopify';
const CYCLE_START = new Date(Date.now() - 86400000).toISOString();

async function createBillingOverageEvent(provider: Provider) {
  const unique = crypto.randomBytes(6).toString('hex');

  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(
      trx,
      `billing-outbox-${provider}-${unique}`
    );
    await setTenantContext(trx, id);
    return id;
  });

  const idempotencyKey = `retry_${provider}_${unique}`;

  const eventId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('domain_events')
      .insert({
        shop_id: shopId,
        event_type: 'billing/overage',
        event_payload: {
          billing_provider: provider,
          overage_units: 1,
          charge_starts_at: process.env.BILLING_OVERAGE_CHARGE_START_AT,
          cycle_ends_at: new Date(Date.now() + 86400000).toISOString(),
          tier: 'core',
          cycle_starts_at: CYCLE_START,
          idempotency_key: idempotencyKey,
          // Deliberately omit stripe_customer_id / shop_gid.
        },
        event_time: new Date(),
        event_version: 1,
      })
      .returning('id');

    return Number(row.id);
  });

  return { shopId, eventId, idempotencyKey };
}

async function readOutbox(shopId: number, eventId: number) {
  return withTenant(shopId, (trx) =>
    trx('domain_event_outbox as o')
      .join('domain_events as e', 'e.id', 'o.domain_event_id')
      .where({
        'e.shop_id': shopId,
        'e.id': eventId,
      })
      .first(
        'o.id',
        'o.domain_event_id',
        'o.published_at',
        'o.retry_count',
        'o.last_error',
        'o.processing_at',
        'o.first_attempt_at',
        'o.last_attempt_at'
      )
  );
}

async function countEvent(shopId: number, eventId: number) {
  const [{ count }] = await withTenant(shopId, (trx) =>
    trx('domain_events')
      .where({
        shop_id: shopId,
        id: eventId,
        event_type: 'billing/overage',
      })
      .count<{ count: string }[]>('* as count')
  );

  return Number(count);
}

async function publishPreexistingEligibleBillingEvents() {
  for (;;) {
    const claimed = await systemQuery(
      db.raw('SELECT * FROM public.claim_billing_overage_outbox()')
    );

    const row = claimed.rows?.[0] as
      | { outbox_id: number | string }
      | undefined;

    if (!row) return;

    await systemQuery(
      db.raw(
        'SELECT public.mark_billing_overage_outbox_published(?)',
        [row.outbox_id]
      )
    );
  }
}

describe('billing/overage durable dispatcher retry', () => {
  const previousStart = process.env.BILLING_OVERAGE_CHARGE_START_AT;
  afterAll(() => {
    if (previousStart === undefined) delete process.env.BILLING_OVERAGE_CHARGE_START_AT;
    else process.env.BILLING_OVERAGE_CHARGE_START_AT = previousStart;
  });
  beforeEach(async () => {
    process.env.BILLING_OVERAGE_CHARGE_START_AT = new Date(Date.now() - 60000).toISOString();
    // Integration suites share one disposable DB. Other commercial tests may
    // leave legitimate billing/overage rows pending. Neutralize only events
    // already eligible before this test creates its own fixture.
    await publishPreexistingEligibleBillingEvents();
  });
  it('B5: an event before the charging start never reaches either provider', async () => {
    const fixture = await createBillingOverageEvent('stripe');
    const delivery = { deliverStripe: jest.fn(), deliverShopify: jest.fn() };
    const previous = process.env.BILLING_OVERAGE_CHARGE_START_AT;
    process.env.BILLING_OVERAGE_CHARGE_START_AT = new Date(Date.now() + 60000).toISOString();
    try {
      await dispatchBillingOverageOnce(delivery);
      expect(delivery.deliverStripe).not.toHaveBeenCalled();
      expect(delivery.deliverShopify).not.toHaveBeenCalled();
      expect((await readOutbox(fixture.shopId, fixture.eventId)).published_at).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.BILLING_OVERAGE_CHARGE_START_AT;
      else process.env.BILLING_OVERAGE_CHARGE_START_AT = previous;
    }
  });

  it('B5: enabling delivery later cannot charge an event recorded while deferred', async () => {
    const start = process.env.BILLING_OVERAGE_CHARGE_START_AT;
    delete process.env.BILLING_OVERAGE_CHARGE_START_AT;
    const fixture = await createBillingOverageEvent('stripe');
    process.env.BILLING_OVERAGE_CHARGE_START_AT = start;
    const delivery = { deliverStripe: jest.fn(), deliverShopify: jest.fn() };
    await dispatchBillingOverageOnce(delivery);
    expect(delivery.deliverStripe).not.toHaveBeenCalled();
    expect(delivery.deliverShopify).not.toHaveBeenCalled();
    expect(await readOutbox(fixture.shopId, fixture.eventId)).toMatchObject({
      published_at: null, last_error: 'BILLING_OVERAGE_OUTSIDE_CHARGE_WINDOW',
    });
  });

  it('records missing Stripe customer as retryable failure without publishing or deleting the event', async () => {
    const fixture = await createBillingOverageEvent('stripe');

    const before = await readOutbox(fixture.shopId, fixture.eventId);

    expect(before).toBeDefined();
    expect(Number(before.retry_count)).toBe(0);
    expect(before.published_at).toBeNull();
    expect(before.processing_at).toBeNull();
    expect(before.first_attempt_at).toBeNull();
    expect(before.last_attempt_at).toBeNull();
    expect(before.last_error).toBeNull();

    const deliverStripe = jest.fn(async (input) => {
      expect(input.shopId).toBe(fixture.shopId);
      expect(input.stripeCustomerId).toBe('');
      expect(input.overageUnits).toBe(1);
      expect(input.idempotencyKey).toBe(fixture.idempotencyKey);

      throw new Error('STRIPE_OVERAGE_CUSTOMER_MISSING');
    });

    const deliverShopify = jest.fn(async () => undefined);

    const delivery: BillingOverageDeliveryDependencies = {
      deliverStripe,
      deliverShopify,
    };

    await dispatchBillingOverageOnce(delivery);

    expect(deliverStripe).toHaveBeenCalledTimes(1);
    expect(deliverShopify).not.toHaveBeenCalled();

    const after = await readOutbox(fixture.shopId, fixture.eventId);

    expect(Number(after.retry_count)).toBe(1);
    expect(after.published_at).toBeNull();
    expect(after.processing_at).toBeNull();
    expect(after.first_attempt_at).not.toBeNull();
    expect(after.last_attempt_at).not.toBeNull();
    expect(after.last_error).toBe('STRIPE_OVERAGE_CUSTOMER_MISSING');

    expect(await countEvent(fixture.shopId, fixture.eventId)).toBe(1);
  });

  it('records missing Shopify GID as retryable failure without publishing or deleting the event', async () => {
    const fixture = await createBillingOverageEvent('shopify');
    // Setup only: delivery first confirms the plan and cycle with Shopify (D4 R7).
    const observed = jest.spyOn(shopifyBilling, 'fetchShopifyBillingState').mockResolvedValue({
      tier: 'core', status: 'active', isEntitled: true, planHandle: 'core', price: null, interval: 'MONTHLY',
      currentPeriodStart: new Date(CYCLE_START), currentPeriodEnd: new Date(Date.now() + 86400000),
      shopifySubscriptionId: null, shopifySubscriptionName: null,
    });

    const deliverStripe = jest.fn(async () => undefined);

    const deliverShopify = jest.fn(async (input) => {
      expect(input.shopId).toBe(fixture.shopId);
      expect(input.shopGid).toBe('');
      expect(input.overageUnits).toBe(1);
      expect(input.idempotencyKey).toBe(fixture.idempotencyKey);

      throw new Error('SHOPIFY_OVERAGE_SHOP_GID_MISSING');
    });

    const delivery: BillingOverageDeliveryDependencies = {
      deliverStripe,
      deliverShopify,
    };

    await dispatchBillingOverageOnce(delivery);

    observed.mockRestore();
    expect(deliverStripe).not.toHaveBeenCalled();
    expect(deliverShopify).toHaveBeenCalledTimes(1);

    const after = await readOutbox(fixture.shopId, fixture.eventId);

    expect(Number(after.retry_count)).toBe(1);
    expect(after.published_at).toBeNull();
    expect(after.processing_at).toBeNull();
    expect(after.first_attempt_at).not.toBeNull();
    expect(after.last_attempt_at).not.toBeNull();
    expect(after.last_error).toBe('SHOPIFY_OVERAGE_SHOP_GID_MISSING');

    expect(await countEvent(fixture.shopId, fixture.eventId)).toBe(1);
  });
});

/**
 * D4. Shopify starts a new cycle at once when a merchant buys a higher plan. Until the shop is
 * reconciled (sweep: 6 hours) packing still records against the old allowance, and Shopify would bill
 * that unit in the new cycle. Delivery must therefore match the provider's plan and cycle.
 * The Partner answer is given at `fetch`, so these tests do not fix how it is read.
 */
describe('D4 — a charge must match the plan and cycle Shopify reports', () => {
  const ENV = ['BILLING_OVERAGE_CHARGE_START_AT', 'SHOPIFY_PARTNER_ORG_ID', 'SHOPIFY_PARTNER_API_ACCESS_TOKEN', 'SHOPIFY_APP_GID'];
  const saved = ENV.map((name) => [name, process.env[name]] as const);
  const realFetch = global.fetch;
  const DAY = 86_400_000;
  const cycle = { start: new Date(Date.now() - 10 * DAY), end: new Date(Date.now() + 20 * DAY) };

  beforeEach(async () => {
    process.env.BILLING_OVERAGE_CHARGE_START_AT = new Date(Date.now() - 60_000).toISOString();
    process.env.SHOPIFY_PARTNER_ORG_ID = '1';
    process.env.SHOPIFY_PARTNER_API_ACCESS_TOKEN = 'test-partner-token';
    process.env.SHOPIFY_APP_GID = 'gid://shopify/App/1';
    await publishPreexistingEligibleBillingEvents();
  });
  afterEach(() => { global.fetch = realFetch; jest.restoreAllMocks(); });
  afterAll(async () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await db.destroy();
  });

  type Plan = { handle: string; start: Date; end: Date; usage?: number };
  const partner = (shopGid: string, plan: Plan | null) => {
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ data: { activeSubscription: plan && {
      shop: { id: shopGid }, billingPeriod: 'MONTHLY', cancelAtEndOfCycle: false, trialEndsAt: null,
      currentBillingCycle: { startTime: plan.start.toISOString(), endTime: plan.end.toISOString() },
      items: [
        { handle: plan.handle, description: plan.handle, price: null, usage: null },
        { handle: 'shipped-order', description: 'Extra orders', price: null, usage: { quantity: plan.usage ?? 0, cost: null } },
      ],
      legacySubscriptionId: null,
    } } }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  };

  /** One overage unit recorded on Core, exactly as Pack closure records it. */
  async function coreOverage(payload: Record<string, unknown> = {}, occurredAt = new Date()) {
    const unique = crypto.randomBytes(6).toString('hex');
    const shopGid = `gid://shopify/Shop/${crypto.randomInt(1e9, 1e12)}`;
    const shopId = await systemTransaction(async (trx) => {
      const id = await createTenantShop(trx, `d4-plan-${unique}`);
      await setTenantContext(trx, id);
      return id;
    });
    const idempotencyKey = `d4_${unique}`;
    const eventId = await withTenant(shopId, async (trx) => {
      await trx('shop_subscriptions').where({ shop_id: shopId }).del();
      await trx('shop_subscriptions').insert({
        shop_id: shopId, tier: 'core', status: 'active', billing_provider: 'shopify', billing_interval: 'monthly',
        billing_currency: 'USD', allow_overage: true, extra_seats: 0,
        current_period_start: cycle.start, current_period_end: cycle.end,
      });
      await trx('shopify_app_installations').insert({
        shop_id: shopId, shop_domain: `d4-${unique}.myshopify.com`, shop_gid: shopGid,
        scopes: 'read_products', installed_at: new Date(), uninstalled_at: null,
      });
      const [event] = await trx('domain_events').insert({
        shop_id: shopId, event_type: 'billing/overage', event_version: 1, event_time: occurredAt,
        event_payload: {
          billing_provider: 'shopify', overage_units: 1, idempotency_key: idempotencyKey, shop_gid: shopGid,
          tier: 'core', included_allowance: 2000,
          charge_starts_at: process.env.BILLING_OVERAGE_CHARGE_START_AT,
          cycle_starts_at: cycle.start.toISOString(), cycle_ends_at: cycle.end.toISOString(),
          ...payload,
        },
      }).returning('id');
      return Number(event.id);
    });
    return { shopId, shopGid, eventId, idempotencyKey };
  }
  const providers = () => ({ deliverStripe: jest.fn(async () => undefined), deliverShopify: jest.fn(async () => undefined) });
  const upgraded = { handle: 'growth', start: new Date(Date.now() - 5_000), end: new Date(Date.now() + 30 * DAY) };

  it('R7 control: the same plan and cycle is delivered once', async () => {
    const f = await coreOverage();
    partner(f.shopGid, { handle: 'core', ...cycle });
    const delivery = providers();
    await dispatchBillingOverageOnce(delivery);
    expect(delivery.deliverShopify).toHaveBeenCalledTimes(1);
    expect(delivery.deliverShopify).toHaveBeenCalledWith(expect.objectContaining({
      shopId: f.shopId, shopGid: f.shopGid, overageUnits: 1, idempotencyKey: f.idempotencyKey }));
    expect((await readOutbox(f.shopId, f.eventId)).published_at).not.toBeNull();
  });

  it('R7: an upgrade Shopify applied before the shop was reconciled is never charged at the old allowance', async () => {
    const f = await coreOverage();
    partner(f.shopGid, upgraded);
    const delivery = providers();
    await dispatchBillingOverageOnce(delivery);
    expect(delivery.deliverShopify).not.toHaveBeenCalled();
    expect((await readOutbox(f.shopId, f.eventId)).published_at).toBeNull();
  });

  it('R7: an upgrade reconciled between packing and delivery is never charged at the old allowance', async () => {
    const f = await coreOverage();
    await withTenant(f.shopId, (trx) => trx('shop_subscriptions').where({ shop_id: f.shopId }).update({
      tier: 'growth', current_period_start: upgraded.start, current_period_end: upgraded.end }));
    partner(f.shopGid, upgraded);
    const delivery = providers();
    await dispatchBillingOverageOnce(delivery);
    expect(delivery.deliverShopify).not.toHaveBeenCalled();
  });

  it('R7: the same plan in a new Shopify cycle is not charged for the old one', async () => {
    const f = await coreOverage();
    partner(f.shopGid, { ...upgraded, handle: 'core' });
    const delivery = providers();
    await dispatchBillingOverageOnce(delivery);
    expect(delivery.deliverShopify).not.toHaveBeenCalled();
  });

  it('R8: without a provider answer nothing is sent and the event stays retryable', async () => {
    const f = await coreOverage();
    global.fetch = jest.fn(async () => { throw new Error('partner unavailable'); }) as unknown as typeof fetch;
    const delivery = providers();
    await dispatchBillingOverageOnce(delivery);
    expect(delivery.deliverShopify).not.toHaveBeenCalled();
    expect(await readOutbox(f.shopId, f.eventId)).toMatchObject({ published_at: null, processing_at: null, retry_count: 1 });
  });

  it('R8: Shopify holding more units than LaSyncro sent stops delivery and tells the operator', async () => {
    const f = await coreOverage();
    partner(f.shopGid, { handle: 'core', ...cycle, usage: 5 });
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const delivery = providers();
    await dispatchBillingOverageOnce(delivery);
    expect(delivery.deliverShopify).not.toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).toContain('BILLING_OVERAGE_PROVIDER_USAGE_MISMATCH');
  });

  it('R10: a plan that ended at Shopify before delivery is not charged', async () => {
    const f = await coreOverage();
    partner(f.shopGid, null);
    const delivery = providers();
    await dispatchBillingOverageOnce(delivery);
    expect(delivery.deliverShopify).not.toHaveBeenCalled();
    expect((await readOutbox(f.shopId, f.eventId)).published_at).toBeNull();
  });

  it('R5 control: an event recorded under another charging start is never sent', async () => {
    const f = await coreOverage();
    partner(f.shopGid, { handle: 'core', ...cycle });
    const delivery = providers();
    process.env.BILLING_OVERAGE_CHARGE_START_AT = new Date(Date.now() - 30_000).toISOString();
    await dispatchBillingOverageOnce(delivery);
    expect(delivery.deliverShopify).not.toHaveBeenCalled();
    expect((await readOutbox(f.shopId, f.eventId)).last_error).toBe('BILLING_OVERAGE_OUTSIDE_CHARGE_WINDOW');
  });

  /** Another over-allowance order of the same shop in the same cycle. */
  const another = (f: Awaited<ReturnType<typeof coreOverage>>, key: string) => withTenant(f.shopId, async (trx) => {
    const { event_payload } = await trx('domain_events').where({ id: f.eventId }).first('event_payload');
    const [event] = await trx('domain_events').insert({ shop_id: f.shopId, event_type: 'billing/overage', event_version: 1,
      event_time: new Date(), event_payload: { ...event_payload, idempotency_key: key } }).returning('id');
    return Number(event.id);
  });
  const partnerCalls = () => (global.fetch as unknown as jest.Mock).mock.calls.length;

  it('R5: an order packed in a cycle that has closed is never sent, and Shopify is not asked', async () => {
    const f = await coreOverage({
      charge_starts_at: process.env.BILLING_OVERAGE_CHARGE_START_AT, cycle_ends_at: new Date(Date.now() - 1_000).toISOString(),
    }, new Date(Date.now() - 5_000));
    partner(f.shopGid, { handle: 'core', ...cycle });
    const delivery = providers();
    await dispatchBillingOverageOnce(delivery);
    expect(delivery.deliverShopify).not.toHaveBeenCalled();
    expect(partnerCalls()).toBe(0);
    expect(await readOutbox(f.shopId, f.eventId)).toMatchObject({
      published_at: null, last_error: 'BILLING_OVERAGE_OUTSIDE_CHARGE_WINDOW' });
  });

  it('R7/R9: a refusal is permanent and reported once, even if Shopify later reports the old plan again', async () => {
    const f = await coreOverage();
    partner(f.shopGid, upgraded);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const delivery = providers();
    await dispatchBillingOverageOnce(delivery);
    const reported = () => error.mock.calls.filter(([label]) => label === '[BILLING_OVERAGE_REFUSED]');
    expect(reported()).toEqual([[expect.any(String), expect.objectContaining({
      shopId: f.shopId, domainEventId: expect.anything(), reason: 'BILLING_OVERAGE_PLAN_OR_CYCLE_CHANGED' })]]);

    partner(f.shopGid, { handle: 'core', ...cycle });
    await new Promise((resolve) => setTimeout(resolve, 10_500)); // The real backoff after one failure is 10 s.
    // Rows of earlier tests are due again as well, so handle everything that is due.
    await dispatcherModule.dispatchBillingOveragePass(delivery);
    expect(await readOutbox(f.shopId, f.eventId)).toMatchObject({
      published_at: null, retry_count: 2, last_error: 'BILLING_OVERAGE_PLAN_OR_CYCLE_CHANGED' });
    expect(delivery.deliverShopify).not.toHaveBeenCalled();
    const asked = (global.fetch as unknown as jest.Mock).mock.calls.map(([, init]) => JSON.parse(init.body).variables.shopId);
    expect(asked).not.toContain(f.shopGid);
    expect(reported().filter(([, detail]) => detail.shopId === f.shopId)).toHaveLength(1);
  }, 30_000);

  it('R8: one pass asks Shopify once per shop, and a refused shop does not hold back another', async () => {
    const refused = await coreOverage({ tier: 'growth' });
    const f = await coreOverage();
    await another(f, `${f.idempotencyKey}_b`);
    await another(f, `${f.idempotencyKey}_c`);
    const answers = new Map([[refused.shopGid, 1], [f.shopGid, 1]]);
    global.fetch = jest.fn(async (_url: unknown, init: RequestInit) => {
      const shopGid = JSON.parse(String(init.body)).variables.shopId as string;
      expect(answers.has(shopGid)).toBe(true);
      return new Response(JSON.stringify({ data: { activeSubscription: {
        shop: { id: shopGid }, billingPeriod: 'MONTHLY', cancelAtEndOfCycle: false, trialEndsAt: null,
        currentBillingCycle: { startTime: cycle.start.toISOString(), endTime: cycle.end.toISOString() },
        items: [{ handle: 'core', description: 'Core', price: null, usage: null }], legacySubscriptionId: null,
      } } }), { status: 200 });
    }) as unknown as typeof fetch;
    const delivery = providers();
    const pass = (dispatcherModule as Record<string, any>).dispatchBillingOveragePass;
    expect(typeof pass).toBe('function');
    await pass(delivery);
    expect((delivery.deliverShopify.mock.calls as unknown as [{ idempotencyKey: string }][]).map(([input]) => input.idempotencyKey))
      .toEqual([f.idempotencyKey, `${f.idempotencyKey}_b`, `${f.idempotencyKey}_c`]);
    expect(partnerCalls()).toBe(2);
    expect((await readOutbox(refused.shopId, refused.eventId)).published_at).toBeNull();
  });

  it('R8: a unit Shopify accepted without LaSyncro recording it is not a mismatch', async () => {
    const f = await coreOverage();
    partner(f.shopGid, { handle: 'core', ...cycle });
    const lost = { ...providers(), deliverShopify: jest.fn(async () => { throw new Error('timeout after acceptance'); }) };
    await dispatchBillingOverageOnce(lost);
    expect(lost.deliverShopify).toHaveBeenCalledTimes(1);
    const next = await another(f, `${f.idempotencyKey}_next`);
    partner(f.shopGid, { handle: 'core', ...cycle, usage: 1 });
    const delivery = providers();
    await dispatchBillingOverageOnce(delivery);
    expect(delivery.deliverShopify).toHaveBeenCalledTimes(1);
    expect((await readOutbox(f.shopId, next)).published_at).not.toBeNull();
  });

  it('R3 control: two overlapping dispatchers make one provider call', async () => {
    const f = await coreOverage();
    partner(f.shopGid, { handle: 'core', ...cycle });
    let entered!: () => void; let release!: () => void;
    const inside = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const first = { ...providers(), deliverShopify: jest.fn(async () => { entered(); await gate; }) };
    const second = providers();
    const running = dispatchBillingOverageOnce(first);
    await inside;
    try {
      await dispatchBillingOverageOnce(second);
      expect(second.deliverShopify).not.toHaveBeenCalled();
    } finally { release(); await running; }
    expect(first.deliverShopify).toHaveBeenCalledTimes(1);
    expect((await readOutbox(f.shopId, f.eventId)).published_at).not.toBeNull();
  });
});

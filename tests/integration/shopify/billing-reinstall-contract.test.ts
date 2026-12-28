/** F4 A2: provider-mocked, disposable DB; real install, uninstall, OAuth and access policy. */
jest.mock('axios', () => {
  const post = jest.fn(); const get = jest.fn();
  const inst: Record<string, unknown> = { post, get, request: jest.fn(),
    interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } },
    defaults: { headers: { common: {} } } };
  const callable = jest.fn();
  Object.assign(callable, inst, { create: jest.fn(() => inst),
    isAxiosError: (p: unknown) => !!(p && typeof p === 'object' && (p as { isAxiosError?: unknown }).isAxiosError === true) });
  return { __esModule: true, default: callable };
});
jest.mock('@lasyncro/backend-core/services/redis.client.js', () => ({
  getRedisClient: () => ({ get: async () => null, set: async () => 'OK', del: async () => 1 }),
}));
jest.mock('api-src/services/email/email.service', () => ({
  ...jest.requireActual('api-src/services/email/email.service'),
  sendTrialExpiryEmail: jest.fn(async () => undefined), sendTrialReminderEmail: jest.fn(async () => undefined),
}));
jest.mock('api-src/utils/analytics', () => ({ ...jest.requireActual('api-src/utils/analytics'), captureEvent: jest.fn() }));

import crypto from 'crypto';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { EntitlementsService } from '@lasyncro/backend-core/services/entitlements.service.js';
import { evaluateAccess, resolveAccountStanding } from '@lasyncro/commercial-policy';
import { isActionAllowed } from 'api-src/services/permissions/permissionCache.service';
import { runTrialExpiryCycle } from 'api-src/services/trial-expiry.service';
import { lockShopSubscriptionTransition, transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { handleAppUninstalled } from 'api-src/api/shopify/handlers/handleAppUninstalled';
import { runShopifyUninstallGraceCycle } from 'api-src/services/shopify/shopifyUninstallGrace.service';
import { applyShopifyBillingState } from 'api-src/services/shopify/applyShopifyBillingState.service';
import { admin, count, erase, fencedUninstall, installedWorkspace, journey, redactReceipts, shopGid, shopRedactBody, subscription, useShopifyHarness, webhook } from './reinstall-harness';

jest.setTimeout(120_000);
useShopifyHarness();

async function members(shopId: number, ownerId: number) {
  const result = [{ userId: ownerId, role: 'owner' }];
  await withTenant(shopId, async trx => {
    for (const role of ['admin', 'operator']) {
      const [user] = await trx('users').insert({ shop_id: shopId, role,
        email: `${role}-${crypto.randomUUID()}@red.example`, password_hash: 'synthetic' }).returning('id');
      await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role });
      result.push({ userId: Number(user.id), role });
    }
  });
  return result;
}

async function decision(userId: number, role: string, action: string, moduleId: 'wms' | 'overview') {
  const access = await EntitlementsService.getForUser(userId);
  expect(access).not.toBeNull();
  const row = await subscription(access!.shopId);
  // The permission map is a tenant-scoped read (RLS); it must run inside the tenant context.
  const allowed = await withTenant(access!.shopId, () => isActionAllowed(access!.shopId, action, role));
  return evaluateAccess({ moduleId, action }, { tier: row!.tier, modules: new Set(access!.modules),
    flags: new Set(access!.flags), allowedActions: new Set(allowed ? [action] : []) });
}

describe('F4 A2 — interrupted trial commercial authority', () => {
  it('A2 binding RED: uninstall records the exact installation epoch and trial deadline atomically', async () => {
    const w = await installedWorkspace();
    const original = await subscription(w.shopId);
    const installation = await admin('shopify_app_installations').where({ shop_id: w.shopId, shop_domain: w.domain }).first('id');
    const epoch = await withTenant(w.shopId, trx => trx.raw('SELECT public.privacy_installation_epoch(?, ?) AS epoch', [w.shopId, installation.id]));
    const ledgerBefore = await admin('shop_subscription_transitions').where({ shop_id: w.shopId }).count('* as n').first();
    await expect(withTenant(w.shopId, async trx => {
      await handleAppUninstalled(w.shopId, trx);
      throw new Error('test rollback after uninstall');
    })).rejects.toThrow('test rollback after uninstall');
    expect(await subscription(w.shopId)).toEqual(original);
    expect(await admin('shop_subscription_transitions').where({ shop_id: w.shopId }).count('* as n').first()).toEqual(ledgerBefore);
    expect(await admin('shopify_app_installations').where({ id: installation.id }).first('uninstalled_at')).toEqual({ uninstalled_at: null });
    await fencedUninstall(w);
    const row = await admin('shop_subscription_transitions').where({ shop_id: w.shopId }).orderBy('id', 'desc').first();
    expect(row).toMatchObject({ source: 'shopify_force_downgrade', reason: 'app_uninstalled_no_grace_remaining',
      from_tier: 'growth', from_status: 'trialing', from_billing_provider: 'shopify',
      to_tier: 'starter', to_status: 'canceled', to_billing_provider: 'shopify' });
    expect(row.metadata).toMatchObject({ trial_interruption: {
      version: 1, installation_id: Number(installation.id), installation_epoch: Number(epoch.rows[0].epoch),
      trial_ends_at: new Date(original!.trial_ends_at).toISOString(),
    } });
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled', trial_ends_at: original!.trial_ends_at });
  });

  it.each(['missing', 'malformed', 'wrong-epoch', 'wrong-installation', 'wrong-deadline'] as const)(
    'A2 binding guard: %s binding cannot restore Growth', async kind => {
      const w = await installedWorkspace();
      const original = await subscription(w.shopId);
      await fencedUninstall(w);
      const installation = await admin('shopify_app_installations').where({ shop_id: w.shopId }).first('id');
      const epoch = await withTenant(w.shopId, trx => trx.raw('SELECT public.privacy_installation_epoch(?, ?) AS epoch', [w.shopId, installation.id]));
      const binding: Record<string, unknown> = { version: 1, installation_id: Number(installation.id),
        installation_epoch: Number(epoch.rows[0].epoch), trial_ends_at: new Date(original!.trial_ends_at).toISOString() };
      if (kind === 'malformed') binding.version = 'invalid';
      if (kind === 'wrong-epoch') binding.installation_epoch = Number(epoch.rows[0].epoch) + 1;
      if (kind === 'wrong-installation') binding.installation_id = Number(installation.id) + 100000;
      if (kind === 'wrong-deadline') binding.trial_ends_at = new Date(new Date(original!.trial_ends_at).getTime() + 1000).toISOString();
      await withTenant(w.shopId, async trx => {
        await transitionShopSubscription({ shopId: w.shopId, to: { tier: 'growth', status: 'trialing' },
          source: 'test_fixture', reason: 'setup', actorType: 'system' }, trx);
        await transitionShopSubscription({ shopId: w.shopId, to: { tier: 'starter', status: 'canceled' },
          source: 'shopify_force_downgrade', reason: 'app_uninstalled_no_grace_remaining', actorType: 'system',
          metadata: kind === 'missing' ? {} : { trial_interruption: binding } }, trx);
      });
      expect(await subscription(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled', trial_ends_at: original!.trial_ends_at });
      expect((await journey(w.domain, w.who)).session).not.toBeNull();
      expect(await subscription(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled' });
      const access = await EntitlementsService.getForUser(w.ownerId);
      expect(access!.modules).not.toContain('demand'); // Growth only; Basic has 'wms' since PLAN-ACCESS-01
      expect(access!.modules).toContain('overview');
    });

  it('A2 privacy RED: erasure deletes the interruption binding and does not restore a trial', async () => {
    const w = await installedWorkspace();
    await fencedUninstall(w);
    const interruption = await admin('shop_subscription_transitions').where({ shop_id: w.shopId }).orderBy('id', 'desc').first('metadata');
    expect(interruption.metadata?.trial_interruption).toBeDefined();
    await erase(w);
    expect(await admin('shop_subscription_transitions').where({ shop_id: w.shopId })).toHaveLength(0);
    expect(await admin('shop_subscriptions').where({ shop_id: w.shopId })).toHaveLength(0);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    expect((await subscription(w.shopId))?.status).not.toBe('trialing');
  });

  it('A2 recovery RED: reconciliation recovers after finalization committed and provider observation failed', async () => {
    const w = await installedWorkspace();
    const original = await subscription(w.shopId);
    await fencedUninstall(w);
    const harnessFetch = global.fetch;
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) === 'https://partners.shopify.com/123/api/2026-07/graphql.json') throw new Error('synthetic partner outage');
      return harnessFetch(url as string, init);
    });
    try { expect((await journey(w.domain, w.who)).session).toBeNull(); }
    finally { (global as unknown as { fetch: unknown }).fetch = harnessFetch; }
    expect(await admin('shopify_app_installations').where({ shop_id: w.shopId }).first('uninstalled_at')).toEqual({ uninstalled_at: null });
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled', trial_ends_at: original!.trial_ends_at });
    await withTenant(w.shopId, trx => applyShopifyBillingState(w.shopId, trx));
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'growth', status: 'trialing', trial_ends_at: original!.trial_ends_at });
    const access = await EntitlementsService.getForUser(w.ownerId);
    expect(access!.modules).toContain('wms');
    await withTenant(w.shopId, trx => applyShopifyBillingState(w.shopId, trx));
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'growth', status: 'trialing', trial_ends_at: original!.trial_ends_at });
    const rows = await admin('shop_subscription_transitions').where({ shop_id: w.shopId, from_tier: 'starter', to_tier: 'growth', to_status: 'trialing' });
    expect(rows).toHaveLength(1);
  });

  it('A2.4: paid Shopify Core supersedes an interrupted trial after uninstall', async () => {
    const w = await installedWorkspace();
    const before = await subscription(w.shopId);
    expect(before).toMatchObject({ tier: 'growth', status: 'trialing' });
    await fencedUninstall(w);
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled', trial_ends_at: before!.trial_ends_at });
    const harnessFetch = global.fetch;
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) !== 'https://partners.shopify.com/123/api/2026-07/graphql.json') return harnessFetch(url as string, init);
      return { ok: true, status: 200, json: async () => ({ data: { activeSubscription: {
        shop: { id: shopGid(w.domain) }, billingPeriod: 'EVERY_30_DAYS', cancelAtEndOfCycle: false,
        trialEndsAt: null, currentBillingCycle: { startTime: '2026-10-01T00:00:00Z', endTime: '2026-11-01T00:00:00Z' },
        items: [{ handle: 'core', description: 'Core', price: { __typename: 'FlatRatePrice', active: true, currency: 'USD', amount: '99.00' }, usage: null }],
        pendingUpdate: null, legacySubscriptionId: 'gid://shopify/AppSubscription/test-core',
      } } }) };
    });
    try { expect((await journey(w.domain, w.who)).session).not.toBeNull(); }
    finally { (global as unknown as { fetch: unknown }).fetch = harnessFetch; }
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'core', status: 'active', trial_ends_at: null });
    const access = await EntitlementsService.getForUser(w.ownerId);
    expect(access!.modules).toContain('wms');
    expect(access!.modules).not.toContain('demand');
  });

  it('A2.6 RED: restored trial and expiry preserve roles while granting and revoking effective access', async () => {
    const w = await installedWorkspace();
    const roles = await members(w.shopId, w.ownerId);
    const before = await subscription(w.shopId);
    await fencedUninstall(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'growth', status: 'trialing', trial_ends_at: before!.trial_ends_at });
    for (const { userId, role } of roles) {
      expect((await decision(userId, role, 'wms:read', 'wms')).allowed).toBe(true);
      expect((await decision(userId, role, 'wms:pick:assign', 'wms')).allowed).toBe(role !== 'operator');
    }
    expect(await admin('shop_memberships').where({ shop_id: w.shopId }).whereIn('user_id', roles.map(x => x.userId)).orderBy('user_id').select('user_id', 'role'))
      .toEqual(roles.map(x => ({ user_id: x.userId, role: x.role })));
    await admin('shop_subscriptions').where({ shop_id: w.shopId }).update({ trial_ends_at: new Date(Date.now() - 60_000) });
    await runTrialExpiryCycle();
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'starter', status: 'active', trial_ends_at: null });
    for (const { userId, role } of roles) {
      // PLAN-ACCESS-01: warehouse work stays on Basic for every role; Growth modules end.
      expect((await decision(userId, role, 'wms:read', 'wms')).allowed).toBe(true);
      expect((await EntitlementsService.getForUser(userId))!.modules).not.toContain('demand');
      expect((await decision(userId, role, 'alerts:read', 'overview')).allowed).toBe(true);
    }
  });

  it('A2.7 paid-first: a paid transition committed after the reinstall observation is never overwritten', async () => {
    const w = await installedWorkspace();
    await fencedUninstall(w);
    const harnessFetch = global.fetch;
    let release!: () => void;
    let observed!: () => void;
    const arrived = new Promise<void>(resolve => { observed = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    let billingCalls = 0;
    const paidPlan = { data: { activeSubscription: {
      shop: { id: shopGid(w.domain) }, billingPeriod: 'EVERY_30_DAYS', cancelAtEndOfCycle: false,
      trialEndsAt: null, currentBillingCycle: { startTime: '2026-10-01T00:00:00Z', endTime: '2026-11-01T00:00:00Z' },
      items: [{ handle: 'core', description: 'Core', price: { __typename: 'FlatRatePrice', active: true, currency: 'USD', amount: '99.00' }, usage: null }],
      pendingUpdate: null, legacySubscriptionId: 'gid://shopify/AppSubscription/test-overlap',
    } } };
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) !== 'https://partners.shopify.com/123/api/2026-07/graphql.json') return harnessFetch(url as string, init);
      // The reinstall's observation (the first) is a stale no-plan answer held open; later ones are paid.
      if (++billingCalls === 1) {
        observed(); await gate;
        return { ok: true, status: 200, json: async () => ({ data: { activeSubscription: null } }) };
      }
      return { ok: true, status: 200, json: async () => paidPlan };
    });
    let reinstall: ReturnType<typeof journey> | undefined;
    try {
      reinstall = journey(w.domain, w.who);
      await arrived;
      // Lock order contract: the pending observation holds NO lifecycle or commercial lock, so the
      // paid reconciliation commits first, immediately.
      await withTenant(w.shopId, trx => applyShopifyBillingState(w.shopId, trx));
      expect(await subscription(w.shopId)).toMatchObject({ tier: 'core', status: 'active', trial_ends_at: null });
      release();
      expect((await reinstall).session).not.toBeNull();
    } finally {
      release();
      if (reinstall) await Promise.allSettled([reinstall]);
      (global as unknown as { fetch: unknown }).fetch = harnessFetch;
    }
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'core', status: 'active', trial_ends_at: null });
    expect(await admin('shop_subscription_transitions').where({ shop_id: w.shopId, to_tier: 'growth', to_status: 'trialing' })
      .where('source', 'shopify_billing_reconciliation')).toHaveLength(0);
    const access = await EntitlementsService.getForUser(w.ownerId);
    expect(access!.modules).toContain('wms');
    expect(access!.modules).not.toContain('demand');
  });

  it('A2.7 erasure/activation: a shop/redact arriving after activation erases nothing and cannot defeat restoration', async () => {
    const w = await installedWorkspace();
    const before = await subscription(w.shopId);
    await fencedUninstall(w);
    const harnessFetch = global.fetch;
    let release!: () => void;
    let observed!: () => void;
    const arrived = new Promise<void>(resolve => { observed = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) !== 'https://partners.shopify.com/123/api/2026-07/graphql.json') return harnessFetch(url as string, init);
      observed(); await gate;
      return { ok: true, status: 200, json: async () => ({ data: { activeSubscription: null } }) };
    });
    let reinstall: ReturnType<typeof journey> | undefined;
    try {
      reinstall = journey(w.domain, w.who);
      await arrived; // activation is committed; the commercial observation is still pending
      expect((await webhook(w, 'shop/redact', shopRedactBody(w))).status).toBe(200);
      expect((await redactReceipts(w))[0]).toMatchObject({ status: 'ESCALATED', db_redacted_at: null });
      release();
      expect((await reinstall).session).not.toBeNull();
    } finally {
      release();
      if (reinstall) await Promise.allSettled([reinstall]);
      (global as unknown as { fetch: unknown }).fetch = harnessFetch;
    }
    expect(await count('customers', { shop_id: w.shopId, email: w.customerEmail })).toBe(1);
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'growth', status: 'trialing', trial_ends_at: before!.trial_ends_at });
    const access = await EntitlementsService.getForUser(w.ownerId);
    expect(access!.modules).toContain('wms');
  });

  it('A2.7: reinstall cannot restore a trial whose original deadline passes while reconciliation waits', async () => {
    const w = await installedWorkspace();
    const deadline = new Date(Date.now() + 2500);
    await admin('shop_subscriptions').where({ shop_id: w.shopId }).update({ trial_ends_at: deadline });
    await fencedUninstall(w);
    const harnessFetch = global.fetch;
    let release!: () => void;
    let observed!: () => void;
    const arrived = new Promise<void>(resolve => { observed = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) !== 'https://partners.shopify.com/123/api/2026-07/graphql.json') return harnessFetch(url as string, init);
      observed(); await gate;
      return { ok: true, status: 200, json: async () => ({ data: { activeSubscription: null } }) };
    });
    let reinstall: ReturnType<typeof journey> | undefined;
    try {
      reinstall = journey(w.domain, w.who);
      await arrived;
      expect(Date.now()).toBeLessThan(deadline.getTime());
      while (Date.now() <= deadline.getTime()) await new Promise(resolve => setTimeout(resolve, 25));
      await runTrialExpiryCycle();
      release();
      expect((await reinstall).session).not.toBeNull();
    } finally {
      release();
      if (reinstall) await Promise.allSettled([reinstall]);
      (global as unknown as { fetch: unknown }).fetch = harnessFetch;
    }
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled', trial_ends_at: null });
    const access = await EntitlementsService.getForUser(w.ownerId);
    expect(access!.modules).not.toContain('demand'); // Growth only; Basic has 'wms' since PLAN-ACCESS-01
    expect(access!.modules).toContain('overview');
  });

  it('F4-D01: reconciliation cannot restore a trial whose deadline passes while waiting for the commercial lock', async () => {
    const w = await installedWorkspace();

    // Establish legitimate successor periods through real OAuth journeys.
    await fencedUninstall(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();

    await fencedUninstall(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();

    const deadline = new Date(Date.now() + 2500);
    await admin('shop_subscriptions')
      .where({ shop_id: w.shopId })
      .update({ trial_ends_at: deadline });

    // Capture the exact final deadline and successor epoch in the
    // authoritative uninstall transition.
    await fencedUninstall(w);
    const interruption = await admin('shop_subscription_transitions')
      .where({ shop_id: w.shopId })
      .orderBy('id', 'desc')
      .first('metadata');
    expect(interruption?.metadata?.trial_interruption).toMatchObject({
      version: 1,
      trial_ends_at: deadline.toISOString(),
    });

    const installation = await admin('shopify_app_installations')
      .where({ shop_id: w.shopId, shop_domain: w.domain })
      .first('id');
    const boundEpoch = Number(interruption.metadata.trial_interruption.installation_epoch);
    const epochBeforeReinstall = await withTenant(w.shopId, trx =>
      trx.raw(
        'SELECT public.privacy_installation_epoch(?, ?) AS epoch',
        [w.shopId, installation.id],
      ),
    );
    expect(boundEpoch + 1).toBeGreaterThan(Number(epochBeforeReinstall.rows[0].epoch));

    // Reactivate the installation for a successor period. This is the
    // authority used by a real reconnect; the direct reconciliation below
    // deliberately does not take an OAuth callback observation.
    await admin('shopify_app_installations')
      .where({ shop_id: w.shopId, shop_domain: w.domain })
      .update({ uninstalled_at: null });

    const epochAfterReactivation = await withTenant(w.shopId, trx =>
      trx.raw(
        'SELECT public.privacy_installation_epoch(?, ?) AS epoch',
        [w.shopId, installation.id],
      ),
    );
    expect(Number(epochAfterReactivation.rows[0].epoch)).toBe(boundEpoch + 1);

    let releaseLock!: () => void;
    let lockAcquired!: () => void;
    const release = new Promise<void>(resolve => { releaseLock = resolve; });
    const acquired = new Promise<void>(resolve => { lockAcquired = resolve; });
    let lockHolder!: Promise<void>;
    let reconciliation!: Promise<unknown>;
    let reconciliationStarted = false;

    try {
      lockHolder = withTenant(w.shopId, async trx => {
        await lockShopSubscriptionTransition(trx, w.shopId);
        lockAcquired();
        await release;
      });
      await acquired;

      reconciliationStarted = true;
      reconciliation = withTenant(w.shopId, trx =>
        applyShopifyBillingState(w.shopId, trx),
      );

      const lockWaitDeadline = Date.now() + 10_000;
      let reachedCommercialLockWait = false;
      while (Date.now() < lockWaitDeadline) {
        const waited = await admin.raw(`
          SELECT EXISTS (
            SELECT 1
            FROM pg_locks
            WHERE locktype = 'advisory'
              AND classid = 91002
              AND objid = ?
              AND objsubid = 2
              AND NOT granted
          ) AS waiting
        `, [w.shopId]);
        if (waited.rows[0]?.waiting === true) {
          reachedCommercialLockWait = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      expect(reachedCommercialLockWait).toBe(true);
      expect(Date.now()).toBeLessThan(deadline.getTime());

      while (Date.now() <= deadline.getTime()) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    } finally {
      releaseLock();
      await Promise.allSettled([
        lockHolder,
        reconciliation ? Promise.resolve(reconciliation) : Promise.resolve(),
      ]);
    }

    expect(reconciliationStarted).toBe(true);

    expect(await subscription(w.shopId)).toMatchObject({
      tier: 'starter',
      status: 'canceled',
      trial_ends_at: null,
    });
    const access = await EntitlementsService.getForUser(w.ownerId);
    expect(access!.modules).not.toContain('demand'); // Growth only; Basic has 'wms' since PLAN-ACCESS-01
    expect(access!.modules).toContain('overview');
  });

  it('A2.9: a later unrelated commercial transition defeats an older trial-uninstall ledger entry', async () => {
    const w = await installedWorkspace();
    const before = await subscription(w.shopId);
    await fencedUninstall(w);
    await withTenant(w.shopId, async trx => {
      await transitionShopSubscription({ shopId: w.shopId, to: { tier: 'core', status: 'active' },
        source: 'test_paid_transition', reason: 'unrelated_change', actorType: 'system' }, trx);
      await transitionShopSubscription({ shopId: w.shopId, to: { tier: 'starter', status: 'canceled' },
        source: 'test_cancellation', reason: 'unrelated_cancellation', actorType: 'system' }, trx);
    });
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled', trial_ends_at: before!.trial_ends_at });
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled' });
    const access = await EntitlementsService.getForUser(w.ownerId);
    expect(access!.modules).not.toContain('demand'); // Growth only; Basic has 'wms' since PLAN-ACCESS-01
    expect(access!.modules).toContain('overview');
  });
});

describe('F2: uninstall during a paid cycle', () => {
  const DAY = 86_400_000;
  const paidWorkspace = async (end: Date | null) => {
    const w = await installedWorkspace();
    await admin('shop_subscriptions').where({ shop_id: w.shopId }).update({ tier: 'core', status: 'active',
      billing_provider: 'shopify', trial_ends_at: null, current_period_end: end });
    return w;
  };
  const plan = (shopId: number) => admin('shop_subscriptions').where({ shop_id: shopId })
    .first('tier', 'status', 'current_period_end');
  const accessAt = async (shopId: number, at: Date) => {
    const row = await plan(shopId);
    return resolveAccountStanding({ tier: row.tier, status: row.status, billingProvider: 'shopify',
      trialEndsAt: null, currentPeriodEnd: row.current_period_end }, at).effectiveTier;
  };

  it('keeps the paid plan to its exact end and records the cancellation once', async () => {
    const end = new Date(Date.now() + DAY);
    const w = await paidWorkspace(end);
    await fencedUninstall(w);
    await fencedUninstall(w);
    expect(await accessAt(w.shopId, new Date(end.getTime() - 1))).toBe('core');
    expect(await accessAt(w.shopId, end)).toBe('starter');
    expect(await plan(w.shopId)).toEqual({ tier: 'core', status: 'canceled', current_period_end: end });
    expect(await admin('shop_subscription_transitions').where({ shop_id: w.shopId, to_tier: 'core', to_status: 'canceled' })).toHaveLength(1);
  });

  it('the worker moves the shop to Basic after the paid end', async () => {
    const w = await paidWorkspace(new Date(Date.now() + DAY));
    await fencedUninstall(w);
    await admin('shop_subscriptions').where({ shop_id: w.shopId }).update({ current_period_end: new Date(Date.now() - 1_000) });
    await runShopifyUninstallGraceCycle();
    expect(await plan(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled' });
  });

  it('a reinstall without a plan keeps the paid time that is left, still as a cancellation', async () => {
    const end = new Date(Date.now() + DAY);
    const w = await paidWorkspace(end);
    await fencedUninstall(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    expect(await plan(w.shopId)).toEqual({ tier: 'core', status: 'canceled', current_period_end: end });
  });

  it('control: a reinstall with a live plan is active again', async () => {
    const w = await paidWorkspace(new Date(Date.now() + DAY));
    await fencedUninstall(w);
    const renewed = new Date(Date.now() + 30 * DAY);
    const harnessFetch = global.fetch;
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: unknown, init?: RequestInit) =>
      String(url) !== 'https://partners.shopify.com/123/api/2026-07/graphql.json' ? harnessFetch(url as string, init)
        : { ok: true, status: 200, json: async () => ({ data: { activeSubscription: {
          shop: { id: shopGid(w.domain) }, billingPeriod: 'EVERY_30_DAYS', cancelAtEndOfCycle: false, trialEndsAt: null,
          currentBillingCycle: { startTime: new Date().toISOString(), endTime: renewed.toISOString() },
          items: [{ handle: 'core', description: 'Core', price: null, usage: null }] } } }) });
    try { expect((await journey(w.domain, w.who)).session).not.toBeNull(); }
    finally { (global as unknown as { fetch: unknown }).fetch = harnessFetch; }
    expect(await plan(w.shopId)).toEqual({ tier: 'core', status: 'active', current_period_end: renewed });
  });

  it.each([['passed', () => new Date(Date.now() - 1_000)], ['unknown', () => null]])(
    'control: an uninstall with a %s paid end moves the shop to Basic at once', async (_name, end) => {
      const w = await paidWorkspace(end());
      await fencedUninstall(w);
      expect(await plan(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled' });
    });
});

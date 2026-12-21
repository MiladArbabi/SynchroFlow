import crypto from 'crypto';
import type { Request, Response } from 'express';
import {
  setTenantContext,
  systemTransaction,
  withTenant,
} from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { runTrialExpiryCycle } from 'api-src/services/trial-expiry.service';
import { getMyEntitlements } from 'api-src/api/entitlements/entitlements.controller';

jest.mock('api-src/utils/analytics', () => ({
  captureEvent: jest.fn(),
}));

async function fixture(days = 2.5, preferences: Record<string, unknown> = { channels: { email: true, push: false } }, neverTrialed = false) {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => { const id = await createTenantShop(trx, `f4-behavior-${suffix}`); await setTenantContext(trx, id); return id; });
  const deadline = new Date(Date.now() + days * 86400000);
  const email = `f4-${suffix}@example.test`;
  const userId = await withTenant(shopId, async trx => {
    const [u] = await trx('users').insert({ shop_id: shopId, email, password_hash: 'test', role: 'owner', email_verified_at: new Date() }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: u.id, role: 'owner', notification_preferences: JSON.stringify(preferences) });
    await transitionShopSubscription({ shopId, to: neverTrialed
      ? { tier: 'starter', status: 'active' }
      : { tier: 'growth', status: 'trialing' },
      fields: { trial_ends_at: neverTrialed ? null : deadline }, source: 'f4_test', reason: 'fixture', actorType: 'system', actorId: 'f4' }, trx);
    return Number(u.id);
  });
  return { shopId, userId, email, deadline };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function snapshot(f: Fixture) {
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };

  await withTenant(f.shopId, async () => {
    await getMyEntitlements(
      { user: { userId: f.userId } } as Request,
      res as unknown as Response,
    );
  });

  expect(res.status).not.toHaveBeenCalled();
  expect(res.json).toHaveBeenCalledTimes(1);

  const payload = res.json.mock.calls[0][0];
  expect(payload.shopId).toBe(f.shopId);
  return payload;
}

async function latestTransition(f: Fixture) {
  return withTenant(f.shopId, trx =>
    trx('shop_subscription_transitions')
      .where({ shop_id: f.shopId })
      .orderBy('id', 'desc')
      .first(),
  );
}

async function changePlan(
  f: Fixture,
  tier: 'starter' | 'core',
  status: 'active' | 'canceled' = 'active',
) {
  await withTenant(f.shopId, trx =>
    transitionShopSubscription({
      shopId: f.shopId,
      to: { tier, status },
      fields: { trial_ends_at: null },
      source: 'f4_test',
      reason: 'non_expiry_transition',
      actorType: 'system',
      actorId: 'f4',
    }, trx),
  );
}

const disabledChannels = {
  channels: { email: false, push: false },
};

describe('F4-R03 authoritative trial expiry evidence', () => {
  it('exposes genuine committed expiry with exact ledger identity', async () => {
    const f = await fixture(-0.2, disabledChannels);

    await runTrialExpiryCycle();

    const transition = await latestTransition(f);
    expect(transition.source).toBe('trial_expiry_worker');

    expect(await snapshot(f)).toMatchObject({
      tier: 'starter',
      subscriptionStatus: 'active',
      trialEndsAt: null,
      trialExpiry: {
        transitionId: String(transition.id),
        expiredAt: new Date(transition.occurred_at).toISOString(),
      },
    });
  });

  it('preserves active trial deadline without expiry evidence', async () => {
    const f = await fixture(5, disabledChannels);

    expect(await snapshot(f)).toMatchObject({
      tier: 'growth',
      subscriptionStatus: 'trialing',
      trialEndsAt: f.deadline.toISOString(),
      trialExpiry: null,
    });
  });

  it('does not fabricate expiry for an unrelated downgrade', async () => {
    const f = await fixture(5, disabledChannels);
    await changePlan(f, 'starter');

    expect(await snapshot(f)).toMatchObject({
      tier: 'starter',
      subscriptionStatus: 'active',
      trialExpiry: null,
    });
  });

  it('does not present expiry after cancellation', async () => {
    const f = await fixture(5, disabledChannels);
    await changePlan(f, 'starter', 'canceled');

    expect(await snapshot(f)).toMatchObject({
      subscriptionStatus: 'canceled',
      trialExpiry: null,
    });
  });

  it('withdraws historical expiry after paid activation', async () => {
    const f = await fixture(-0.2, disabledChannels);
    await runTrialExpiryCycle();
    expect((await snapshot(f)).trialExpiry).not.toBeNull();

    await changePlan(f, 'core');

    expect(await snapshot(f)).toMatchObject({
      tier: 'core',
      subscriptionStatus: 'active',
      trialExpiry: null,
    });
  });

  it('does not resurrect expiry after a subsequent unrelated downgrade', async () => {
    const f = await fixture(-0.2, disabledChannels);
    await runTrialExpiryCycle();
    await changePlan(f, 'core');
    await changePlan(f, 'starter');

    expect((await snapshot(f)).trialExpiry).toBeNull();
  });

  it('suppresses genuine expiry after the seven-day visibility window', async () => {
    const f = await fixture(-0.2, disabledChannels);
    await runTrialExpiryCycle();

    const transition = await latestTransition(f);
    const expiredAt = new Date(transition.occurred_at).getTime();
    const clock = jest.spyOn(Date, 'now')
      .mockReturnValue(expiredAt + 7 * 86400000);

    try {
      expect((await snapshot(f)).trialExpiry).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it('does not expose expiry evidence belonging to another tenant', async () => {
    const expired = await fixture(-0.2, disabledChannels);
    const active = await fixture(5, disabledChannels);

    await runTrialExpiryCycle();

    expect((await snapshot(expired)).trialExpiry).not.toBeNull();
    expect((await snapshot(active)).trialExpiry).toBeNull();

    const visible = await withTenant(active.shopId, trx =>
      trx('shop_subscription_transitions')
        .where({ shop_id: expired.shopId }),
    );

    expect(visible).toHaveLength(0);
  });
});


it('F4-R03: never-trialed Basic has no fabricated expiry evidence', async () => {
  const f = await fixture(5, disabledChannels, true);

  const history = await withTenant(f.shopId, trx =>
    trx('shop_subscription_transitions')
      .where({ shop_id: f.shopId, from_status: 'trialing' }),
  );

  expect(history).toHaveLength(0);

  expect(await snapshot(f)).toMatchObject({
    tier: 'starter',
    subscriptionStatus: 'active',
    trialEndsAt: null,
    trialExpiry: null,
  });
});

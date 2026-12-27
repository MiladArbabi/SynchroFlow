// PLAN-ACCESS-01 B1 — access ends at the stated time on the real routes, before any worker has run.
import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import db, { withTenant, systemTransaction, setTenantContext } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { resolveEffectiveAccessForShop } from '@lasyncro/backend-core/services/effective-access.service.js';
import { resolveTierForShop } from '@lasyncro/backend-core/services/shop-resolution.service.js';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { resolveSeatCapacity } from 'api-src/services/billing/seat-capacity.service';
import { runTrialExpiryCycle } from 'api-src/services/trial-expiry.service';
import { issueTestToken } from '../../unit/helpers/auth';

const app = createApp();
const GROWTH_ROUTE = '/api/v1/floor-planning/bin/A-1/stats';
const BASIC_ROUTE = '/api/v1/floor-planning/layout';

async function shop() {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `standing-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const userId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({ shop_id: shopId, email: `owner+${unique}@test.example`, password_hash: 'not_a_real_hash', first_name: 'Owner', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: row.id, role: 'owner' });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: row.id, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    return row.id as number;
  });
  const set = (to: { tier: string; status: string }, fields: Record<string, unknown> = {}, provider: 'shopify' | 'stripe' = 'shopify') =>
    withTenant(shopId, (trx) => transitionShopSubscription({
      shopId, to: { ...to, billingProvider: provider }, fields, source: 'standing_test', reason: 'fixture', actorType: 'system',
    }, trx));
  // The token claims Growth throughout; only the stored subscription may decide.
  const auth = () => `Bearer ${issueTestToken({ userId, shopId, tier: 'growth', roles: ['owner'] })}`;
  const get = (url: string) => request(app).get(url).set('Authorization', auth());
  const post = (url: string) => request(app).post(url).set('Authorization', auth()).send({});
  const row = () => withTenant(shopId, (trx) => trx('shop_subscriptions').where({ shop_id: shopId }).first('tier', 'status'));
  return { shopId, set, get, post, row };
}
const inMs = (ms: number) => new Date(Date.now() + ms);
const PAST = () => inMs(-1_000), FUTURE = () => inMs(3_600_000);

afterAll(async () => { await db.destroy(); });

it.each([
  ['trial', { tier: 'growth', status: 'trialing' }, 'trial_ends_at'],
  ['cancelled plan', { tier: 'growth', status: 'canceled' }, 'current_period_end'],
  ['Shopify payment problem', { tier: 'growth', status: 'past_due' }, 'current_period_end'],
])('%s: paid access until the stated end, then Basic, with no worker run', async (_name, to, column) => {
  const s = await shop();
  await s.set(to, { [column]: FUTURE() });
  expect((await s.get(GROWTH_ROUTE)).status).toBe(200);
  expect(await resolveTierForShop(s.shopId)).toBe('growth');

  await s.set(to, { [column]: PAST() });
  const after = await s.get(GROWTH_ROUTE);
  expect({ status: after.status, body: after.body }).toMatchObject({ status: 403, body: { error: 'COMMERCIAL_ACCESS_DENIED', capabilityId: 'warehouse.live_map', currentTier: 'starter', requiredTier: 'growth' } });
  expect((await s.get(BASIC_ROUTE)).status).toBe(200);
  expect(await resolveTierForShop(s.shopId)).toBe('starter');
  expect((await withTenant(s.shopId, (trx) => resolveSeatCapacity(trx, s.shopId))).limit).toBe(0);
  const entitlements = await s.get('/api/v1/entitlements/me');
  expect(entitlements.body).toMatchObject({ tier: 'starter', trialEndsAt: null, accountStanding: { state: 'ended', planTier: 'growth' } });
  expect(entitlements.body.modules).not.toContain('problem-center');
  // Reading access never rewrites the subscription.
  expect(await s.row()).toEqual(to);
});

it.each([
  ['an unconfirmed renewal', { tier: 'growth', status: 'active' }, 'shopify'],
  ['a Stripe payment problem', { tier: 'growth', status: 'past_due' }, 'stripe'],
] as const)('%s keeps paid access after the period end', async (_name, to, provider) => {
  const s = await shop();
  await s.set(to, { current_period_end: PAST() }, provider);
  expect((await s.get(GROWTH_ROUTE)).status).toBe(200);
});

it('an ended trial is still recorded once by the worker, and a purchase restores access at once', async () => {
  const s = await shop();
  await s.set({ tier: 'growth', status: 'trialing' }, { trial_ends_at: PAST() });
  expect((await s.get(GROWTH_ROUTE)).status).toBe(403);
  await runTrialExpiryCycle();
  await runTrialExpiryCycle();
  expect(await s.row()).toEqual({ tier: 'starter', status: 'active' });
  const recorded = await withTenant(s.shopId, (trx) => trx('shop_subscription_transitions').where({ shop_id: s.shopId, source: 'trial_expiry_worker' }));
  expect(recorded).toHaveLength(1);
  await s.set({ tier: 'growth', status: 'active' }, { current_period_end: FUTURE() });
  expect((await s.get(GROWTH_ROUTE)).status).toBe(200);
});

it('an existing Basic shop receives the newly included module, and only for itself', async () => {
  const s = await shop(), other = await shop();
  await s.set({ tier: 'starter', status: 'active' });
  await other.set({ tier: 'growth', status: 'active' });
  const effective = await resolveEffectiveAccessForShop(s.shopId);
  expect([...effective.modules].filter((m) => ['overview', 'products', 'alerts', 'floor-planning', 'wms', 'problem-center'].includes(m)).sort())
    .toEqual(['alerts', 'floor-planning', 'overview', 'products', 'wms']);
  expect((await s.get(BASIC_ROUTE)).status).toBe(200);
  // B2: Basic reaches batch release; order-admission-plan-access-01 proves the limit.
  const release = await s.post('/api/v1/wms/batch/release');
  expect(release.body.error).not.toBe('COMMERCIAL_ACCESS_DENIED');
});

it('an independently granted module survives the end of the plan', async () => {
  const s = await shop();
  await s.set({ tier: 'growth', status: 'canceled' }, { current_period_end: PAST() });
  await withTenant(s.shopId, (trx) => trx('shop_module_entitlements').insert({ shop_id: s.shopId, module_key: 'demand', flag_key: null, source: 'admin', valid_from: new Date(0) }));
  const effective = await resolveEffectiveAccessForShop(s.shopId);
  expect(effective.tier).toBe('starter');
  expect(effective.modules.has('demand')).toBe(true);
});

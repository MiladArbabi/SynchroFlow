// PLAN-ACCESS-01 B6 — what Billing reads. Real routes and disposable PostgreSQL. No provider call.
import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import db, { withTenant, systemTransaction, setTenantContext } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { issueTestToken } from '../../unit/helpers/auth';

const app = createApp();
jest.setTimeout(120_000);
afterAll(async () => { await db.destroy(); });

async function shop() {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => { const id = await createTenantShop(trx, `billing-${unique}`); await setTenantContext(trx, id); return id; });
  const ids = await withTenant(shopId, async (trx) => {
    const out: Record<string, number> = {};
    for (const role of ['owner', 'admin', 'operator']) {
      const [row] = await trx('users').insert({ shop_id: shopId, email: `${role}+${unique}@test.example`, password_hash: 'not_a_real_hash', first_name: role, role }).returning('id');
      await trx('shop_memberships').insert({ shop_id: shopId, user_id: row.id, role });
      if (role === 'owner') await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: row.id, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
      out[role] = row.id;
    }
    return out;
  });
  const set = (to: { tier: string; status: string }, fields: Record<string, unknown> = {}, provider: 'shopify' | 'stripe' = 'shopify') =>
    withTenant(shopId, (trx) => transitionShopSubscription({ shopId, to: { ...to, billingProvider: provider }, fields, source: 'b6_test', reason: 'fixture', actorType: 'system' }, trx));
  const auth = (role: string) => `Bearer ${issueTestToken({ userId: ids[role], shopId, tier: 'growth', roles: [role] })}`;
  const get = (path: string, role = 'owner') => request(app).get(`/api/v1/billing/${path}`).set('Authorization', auth(role));
  const post = (path: string, role = 'owner') => request(app).post(`/api/v1/billing/${path}`).set('Authorization', auth(role)).send({ tier: 'core' });
  const started = (n: number, at: Date, plan = 'starter') => withTenant(shopId, (trx) => trx('orders').insert(Array.from({ length: n }, () => ({
    lasyncro_order_id: crypto.randomUUID(), shop_id: shopId, payment_state: 'paid', currency: 'USD', total_price: '1.00', subtotal_price: '1.00', total_tax: '0.00',
    order_created_at: at, order_updated_at: at, created_at: at, updated_at: at, admitted_plan: plan, admitted_at: at }))));
  const row = () => withTenant(shopId, (trx) => trx('shop_subscriptions').where({ shop_id: shopId }).first('tier', 'status', 'billing_provider'));
  return { shopId, set, get, post, started, row };
}
const now = new Date();
const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 1);
const PAST = () => new Date(Date.now() - 1_000), FUTURE = () => new Date(Date.now() + 3_600_000);

it.each([49, 50])('Basic with %i orders started this month: places left, UTC reset, own shop only', async (n) => {
  const s = await shop(), other = await shop();
  await s.set({ tier: 'starter', status: 'active' }); await other.set({ tier: 'starter', status: 'active' });
  await s.started(n, new Date()); await s.started(3, lastMonth); await s.started(2, new Date(), 'growth');
  const { body } = await s.get('usage');
  expect(body).toMatchObject({ tier: 'starter', processed_orders: 0, included_allowance: 50, overage_units: 0, period_ends_at: nextMonth,
    order_admission: { limit: 50, used: n, remaining: 50 - n, resets_at: nextMonth }, team: { current: 2, limit: 0 } });
  expect((await other.get('usage')).body.order_admission).toMatchObject({ used: 0, remaining: 50 });
});

it('a paid plan has an allowance and no order admission', async () => {
  const s = await shop();
  await s.set({ tier: 'core', status: 'active' }, { current_period_end: FUTURE() });
  expect((await s.get('usage')).body).toMatchObject({ tier: 'core', included_allowance: 2000, order_admission: null, team: { current: 2, limit: 3 } });
});

it.each([
  ['trialing', 'trial_ends_at', 'trial'], ['canceled', 'current_period_end', 'ending'], ['past_due', 'current_period_end', 'payment_problem'],
])('%s: Billing reports the same standing as access, before and after the end', async (status, column, state) => {
  const s = await shop();
  const end = FUTURE();
  await s.set({ tier: 'growth', status }, { [column]: end });
  expect((await s.get('subscription')).body.standing).toEqual({ state, plan_tier: 'growth', effective_tier: 'growth', access_ends_at: end.toISOString() });
  await s.set({ tier: 'growth', status }, { [column]: PAST() });
  expect((await s.get('subscription')).body.standing).toMatchObject({ state: 'ended', effective_tier: 'starter' });
  expect((await s.get('usage')).body).toMatchObject({ tier: 'starter', included_allowance: 50, order_admission: { remaining: 50 } });
  expect(await s.row()).toMatchObject({ tier: 'growth', status });
});

it('an admin reads Billing and cannot open it in Shopify; an operator reads nothing', async () => {
  const s = await shop();
  await s.set({ tier: 'core', status: 'active' });
  expect((await s.get('subscription', 'admin')).body).toMatchObject({ can_manage_billing: false, standing: { state: 'active' } });
  expect((await s.get('usage', 'admin')).status).toBe(200);
  expect((await s.post('manage', 'admin')).status).toBe(403);
  expect((await s.get('usage', 'operator')).status).toBe(403);
});

it.each(['shopify', 'stripe'] as const)('a %s shop cannot reach a Stripe purchase; its subscription is untouched', async (provider) => {
  const s = await shop();
  await s.set({ tier: 'core', status: 'active' }, {}, provider);
  for (const path of ['checkout', 'portal', 'setup-payment-method', 'add-seats']) {
    const res = await s.post(path);
    expect({ path, status: res.status, body: res.body }).toEqual({ path, status: 409, body: { error: 'SHOPIFY_BILLING_REQUIRED' } });
  }
  expect(await s.row()).toEqual({ tier: 'core', status: 'active', billing_provider: provider });
});

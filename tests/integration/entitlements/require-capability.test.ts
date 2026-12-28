// requireCapability(capabilityId): the exact decision per plan, on a real shop.
//
// Moved here from tests/unit/backend/middleware (PLAN-ACCESS-01). That version put the
// plan in the token and had no shop; the plan has been read from shop_subscriptions since
// GH-1136. Here the saved plan decides, and every request also claims a wrong plan.
//
// Statuses are exact: 200 only from the handler, 403 only with its own error code. An
// error (500) is neither, so it fails every case. The route suite next to this file proves
// the wiring of real endpoints; it accepts any non-commercial outcome as "allowed".
import crypto from 'crypto';
import express from 'express';
import request from 'supertest';
import db, { runWithTenantContext, withTenant, systemTransaction, setTenantContext } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import type { CapabilityId } from '@lasyncro/commercial-policy';
import { requireCapability } from 'api-src/middleware/require-entitlement.middleware';
import { requireAction } from 'api-src/middleware/require-action.middleware';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';

type Tier = 'starter' | 'core' | 'growth' | 'scale';
const TIERS: Tier[] = ['starter', 'core', 'growth', 'scale'];

// The ratified first plan of each capability, written out rather than read from the policy.
const FIRST_PLAN: [CapabilityId, Tier][] = [
  ['warehouse.floor_map', 'starter'],
  ['warehouse.operations', 'starter'],
  ['warehouse.analytics', 'core'],
  ['warehouse.floor_planning', 'starter'],
  ['warehouse.floor_advanced', 'core'],
  ['warehouse.live_map', 'growth'],
  ['warehouse.problem_center', 'growth'],
  ['purchasing.core', 'starter'],
  ['purchasing.sourcing', 'growth'],
  ['demand.forecasting', 'growth'],
];

let shopId: number;

beforeAll(async () => {
  shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `require-capability-${crypto.randomBytes(6).toString('hex')}`);
    await setTenantContext(trx, id);
    return id;
  });
});
afterAll(async () => { await db.destroy(); });

const setPlan = (tier: Tier) => withTenant(shopId, (trx) => transitionShopSubscription({
  shopId, to: { tier, status: 'active', billingProvider: 'shopify' }, source: 'require_capability_test', reason: 'test_tier_fixture', actorType: 'shopify', actingProvider: 'shopify',
}, trx));

/** `claimed` is the plan in the token, `role` the role of the user. */
async function hit(capabilityId: CapabilityId, { claimed, role = 'owner', action }: { claimed: Tier; role?: string; action?: string }) {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { user: unknown }).user = { userId: 1, shopId, tier: claimed, roles: [role] };
    runWithTenantContext(shopId, next); // as authenticateToken does
  });
  app.post('/t', requireCapability(capabilityId), ...(action ? [requireAction(action)] : []), (_req, res) => res.json({ ok: true }));
  const res = await request(app).post('/t');
  return { status: res.status, body: res.body };
}

describe.each(TIERS)('a shop on %s', (tier) => {
  beforeAll(async () => { await setPlan(tier); });

  it.each(FIRST_PLAN)('%s, from %s', async (capabilityId, requiredTier) => {
    const allowed = TIERS.indexOf(tier) >= TIERS.indexOf(requiredTier);
    const res = await hit(capabilityId, { claimed: allowed ? 'starter' : 'scale' });
    expect(res).toEqual(allowed
      ? { status: 200, body: { ok: true } }
      : { status: 403, body: expect.objectContaining({ error: 'COMMERCIAL_ACCESS_DENIED', reason: 'TIER_TOO_LOW', capabilityId, currentTier: tier, requiredTier }) });
  });
});

it('a plan change applies to the next request with the same token', async () => {
  await setPlan('core');
  expect((await hit('demand.forecasting', { claimed: 'growth' })).status).toBe(403);
  await setPlan('growth');
  expect((await hit('demand.forecasting', { claimed: 'growth' })).status).toBe(200);
});

describe('plan and role are separate decisions', () => {
  const write = { claimed: 'growth' as Tier, action: 'suppliers:write' };

  it.each<[CapabilityId]>([['purchasing.core'], ['purchasing.sourcing']])('%s does not look at the role', async (capabilityId) => {
    await setPlan('growth');
    expect(await hit(capabilityId, { claimed: 'growth', role: 'operator' })).toEqual({ status: 200, body: { ok: true } });
  });

  it('on an entitled plan the owner may write and the operator is refused for the role', async () => {
    await setPlan('growth');
    expect(await hit('purchasing.core', write)).toEqual({ status: 200, body: { ok: true } });
    expect(await hit('purchasing.core', { ...write, role: 'operator' })).toEqual({ status: 403, body: expect.objectContaining({ error: 'ACTION_FORBIDDEN', action: 'suppliers:write' }) });
  });

  it('below the plan even the owner is refused, for the plan', async () => {
    await setPlan('core');
    expect(await hit('purchasing.sourcing', write)).toEqual({ status: 403, body: expect.objectContaining({ error: 'COMMERCIAL_ACCESS_DENIED', currentTier: 'core' }) });
  });
});

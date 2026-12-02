import crypto from 'crypto';
import request from 'supertest';
// W1-A D4: SDK boundary installed before importing the real app.
const mockCheckout = jest.fn();
const mockPortal = jest.fn();
const mockSeat = jest.fn();
const mockCustomer = jest.fn();
jest.mock('stripe', () => ({ __esModule: true, default: jest.fn(() => ({
  checkout: { sessions: { create: (...args: any[]) => mockCheckout(...args) } },
  billingPortal: { sessions: { create: (...args: any[]) => mockPortal(...args) } },
  subscriptionItems: { create: (...args: any[]) => mockSeat(...args) },
  customers: { create: (...args: any[]) => mockCustomer(...args) },
})) }));
jest.mock('api-src/utils/analytics', () => ({ captureEvent: jest.fn() }));

import { createApp } from 'api-src/bootstrap/express';
import db, {
  systemTransaction,
  setTenantContext,
  withTenant,
} from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { persistShopifyAdminCredentials } from 'api-src/services/shopify/shopifyAdminCredential.repository';
import { SHOPIFY_REQUIRED_SCOPE_STRING } from 'api-src/services/shopify/shopifyScopes';
import { issueTestToken } from '../../unit/helpers/auth';

const app = createApp();

const originalStripeKey = process.env.STRIPE_SECRET_KEY;

beforeAll(() => {
  // Safety: RED must never reach Stripe over the network.
  delete process.env.STRIPE_SECRET_KEY;
});

afterAll(async () => {
  if (originalStripeKey !== undefined) {
    process.env.STRIPE_SECRET_KEY = originalStripeKey;
  }
  await db.destroy();
});

async function unresolvedProviderFixture() {
  const suffix = crypto.randomBytes(5).toString('hex');

  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `provider-unresolved-${suffix}`);
    await setTenantContext(trx, id);
    return id;
  });

  const ownerId = await withTenant(shopId, async (trx) => {
    const [owner] = await trx('users')
      .insert({
        shop_id: shopId,
        email: `owner-${suffix}@test.example`,
        password_hash: 'test',
        first_name: 'Owner',
        role: 'owner',
      })
      .returning('id');

    await trx('shop_memberships').insert({
      shop_id: shopId,
      user_id: owner.id,
      role: 'owner',
    });

    for (const action of ['billing:read', 'billing:write']) {
      await trx('shop_role_permissions')
        .insert({
          shop_id: shopId,
          action,
          role: 'owner',
          granted: true,
        })
        .onConflict(['shop_id', 'action', 'role'])
        .merge({ granted: true });
    }

    return Number(owner.id);
  });

  return {
    shopId,
    ownerId,
    token: issueTestToken({
      userId: ownerId,
      shopId,
      tier: 'starter',
      roles: ['owner'],
    }),
  };
}

describe('MON-REM-01B-4 — billing provider routing fails closed', () => {
  it('RC06C: all merchant Stripe routes refuse before SDK calls for either provider', async () => {
    const shopify = await unresolvedProviderFixture();
    const stripe = await unresolvedProviderFixture();
    for (const f of [shopify, stripe]) {
      await withTenant(f.shopId, trx => trx('shop_subscriptions').insert({ shop_id: f.shopId, tier: 'growth', status: 'active', billing_provider: f === shopify ? 'shopify' : 'stripe', stripe_customer_id: `cus_w1_${f.shopId}`, stripe_subscription_id: `sub_w1_${f.shopId}`, billing_currency: 'USD' }));
    }
    const previousKey = process.env.STRIPE_SECRET_KEY;
    const envKeys = ['STRIPE_PRICE_SELF_SERVE_CORE_MONTHLY_USD', 'STRIPE_PRICE_SEAT_ADDON_GROWTH_USD'];
    const previousPrices = envKeys.map(key => process.env[key]);
    process.env.STRIPE_SECRET_KEY = 'sk_test_w1_local_stub_only';
    process.env.STRIPE_PRICE_SELF_SERVE_CORE_MONTHLY_USD = 'price_w1_core';
    process.env.STRIPE_PRICE_SEAT_ADDON_GROWTH_USD = 'price_w1_seat_growth';
    mockCheckout.mockReset().mockResolvedValue({ id: 'cs_w1_local', url: 'https://example.test/checkout' });
    mockPortal.mockReset().mockResolvedValue({ url: 'https://example.test/portal' });
    mockSeat.mockReset().mockResolvedValue({ id: 'si_w1_local' });
    mockCustomer.mockReset();
    try {
      const routes = [
        { path: '/api/v1/billing/checkout', body: { tier: 'core', interval: 'monthly' } },
        { path: '/api/v1/billing/setup-payment-method', body: {} },
        { path: '/api/v1/billing/portal', body: {} },
        { path: '/api/v1/billing/add-seats', body: { quantity: 1 } },
      ];
      for (const route of routes) {
        const rejected = await request(app).post(route.path).set('Authorization', `Bearer ${shopify.token}`).send(route.body);
        expect(rejected.status).toBe(409);
        expect(rejected.body).toEqual({ error: 'SHOPIFY_BILLING_REQUIRED' });
      }
      for (const mock of [mockCheckout, mockPortal, mockSeat, mockCustomer]) expect(mock).not.toHaveBeenCalled();
      for (const route of routes) {
        const accepted = await request(app).post(route.path).set('Authorization', `Bearer ${stripe.token}`).send(route.body);
        expect(accepted.status).toBe(409);
        expect(accepted.body).toEqual({ error: 'SHOPIFY_BILLING_REQUIRED' });
      }
      expect(mockCheckout).not.toHaveBeenCalled();
      expect(mockPortal).not.toHaveBeenCalled();
      expect(mockSeat).not.toHaveBeenCalled();
      expect(mockCustomer).not.toHaveBeenCalled();
    } finally {
      if (previousKey === undefined) delete process.env.STRIPE_SECRET_KEY;
      else process.env.STRIPE_SECRET_KEY = previousKey;
      envKeys.forEach((key, i) => { if (previousPrices[i] === undefined) delete process.env[key]; else process.env[key] = previousPrices[i]; });
    }
  });
  it('does not manufacture Stripe ownership when no subscription exists', async () => {
    const f = await unresolvedProviderFixture();

    const res = await request(app)
      .get('/api/v1/billing/subscription')
      .set('Authorization', `Bearer ${f.token}`);

    expect(res.status).toBe(200);
    expect(res.body.billing_provider).toBeNull();
    expect(res.body.manage_billing_url).toBeNull();
  });

  it.each([
    {
      name: 'checkout',
      path: '/api/v1/billing/checkout',
      body: { tier: 'core', interval: 'monthly' },
    },
    {
      name: 'setup payment method',
      path: '/api/v1/billing/setup-payment-method',
      body: {},
    },
    {
      name: 'portal',
      path: '/api/v1/billing/portal',
      body: {},
    },
    {
      name: 'add seats',
      path: '/api/v1/billing/add-seats',
      body: { quantity: 1 },
    },
  ])('$name fails closed before Stripe when provider is unresolved', async ({ path, body }) => {
    const f = await unresolvedProviderFixture();

    const res = await request(app)
      .post(path)
      .set('Authorization', `Bearer ${f.token}`)
      .send(body);

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: 'SHOPIFY_BILLING_REQUIRED',
    });
  });
});


// RC06C: real authorization, canonical connection classification and tenant DB.
describe('RC06C Shopify-only merchant management', () => {
 const previousHandle = process.env.SHOPIFY_APP_HANDLE;
 const previousEncryption = process.env.ENCRYPTION_KEY;
 beforeAll(() => {
  expect(process.env.SYNCHROFLOW_DISPOSABLE_TEST_DB).toBe('1');
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  process.env.SHOPIFY_APP_HANDLE = 'lasyncro';
  process.env.ENCRYPTION_KEY ||= 'rc06c-synthetic-encryption-key-no-provider';
 });
 afterAll(() => {
  if (previousHandle === undefined) delete process.env.SHOPIFY_APP_HANDLE;
  else process.env.SHOPIFY_APP_HANDLE = previousHandle;
  if (previousEncryption === undefined) delete process.env.ENCRYPTION_KEY;
  else process.env.ENCRYPTION_KEY = previousEncryption;
 });
 beforeEach(() => { for (const mock of [mockCheckout,mockPortal,mockSeat,mockCustomer]) mock.mockClear(); });
 async function connected(provider: 'stripe'|'shopify' = 'shopify') {
  const f = await unresolvedProviderFixture();
  const domain = `rc06c-${crypto.randomBytes(5).toString('hex')}.myshopify.com`;
  const installationId = await withTenant(f.shopId, async trx => {
   await trx('shop_subscriptions').insert({ shop_id:f.shopId, tier:'core', status:'active', billing_provider:provider });
   const [installation] = await trx('shopify_app_installations').insert({shop_id:f.shopId,shop_domain:domain,
    shop_gid:`gid://shopify/Shop/${f.shopId}`, scopes:SHOPIFY_REQUIRED_SCOPE_STRING}).returning('id');
   await persistShopifyAdminCredentials(trx, Number(installation.id), f.shopId, {
    accessToken:`rc06c-access-${f.shopId}`,refreshToken:`rc06c-refresh-${f.shopId}`,
    accessExpiresAt:new Date(Date.now()+86400000),refreshExpiresAt:new Date(Date.now()+604800000),grantedScopes:SHOPIFY_REQUIRED_SCOPE_STRING });
   return Number(installation.id);
  });
  return {...f,domain,installationId};
 }
 async function state(shopId:number) {
  return withTenant(shopId, async trx => ({
   subscription:await trx('shop_subscriptions').where({shop_id:shopId}).select('*'),
   transitions:await trx('shop_subscription_transitions').where({shop_id:shopId}).orderBy('id').select('*'),
   entitlements:await trx('shop_module_entitlements').where({shop_id:shopId}).orderBy('module_key').select('*'),
  }));
 }
 const manage = (token:string,body:unknown={}) => request(app).post('/api/v1/billing/manage').set('Authorization',`Bearer ${token}`).send(body);
 function noStripe() { for (const mock of [mockCheckout,mockPortal,mockSeat,mockCustomer]) expect(mock).not.toHaveBeenCalled(); }
 async function expectProjection(token: string, error?: string) {
  const response = await request(app).get('/api/v1/billing/subscription').set('Authorization', `Bearer ${token}`)
   .query({shopId: -1, shop_domain: 'attacker.myshopify.com', url: 'https://evil.invalid'});
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body.can_manage_billing).toBe(true);
  expect(response.body.billing_eligibility).toEqual(error ? {eligible:false,error} : {eligible:true});
  expect(response.body.manage_billing_url).toBeNull();
  expect(response.body.billing_eligibility).not.toHaveProperty('url');
  noStripe();
 }

 it('eligible owner obtains only their validated Shopify URL; body/return parameters cannot choose tenant or grant access',async()=>{
  const f=await connected(); const other=await connected(); const before=await state(f.shopId);
  await expectProjection(f.token);
  const result=await manage(f.token,{shopId:other.shopId,shop_domain:other.domain,tier:'scale',plan_handle:'scale',url:'https://evil.invalid'});
  expect(result.status).toBe(200);
  expect(result.body).toEqual({url:`https://admin.shopify.com/store/${f.domain.replace('.myshopify.com','')}/charges/lasyncro/pricing_plans`});
  expect(await state(f.shopId)).toEqual(before);noStripe();
  const forged=issueTestToken({userId:f.ownerId,shopId:other.shopId,roles:['owner']});
  expect((await manage(forged)).status).toBe(403);
  expect((await request(app).get('/api/v1/billing/subscription').set('Authorization',`Bearer ${forged}`)).status).toBe(403);
 });
 it('current admin/operator and revoked memberships cannot use management or any of the four Stripe routes',async()=>{
  const f=await connected();
  for(const role of ['admin','operator']) {
   const userId=await withTenant(f.shopId,async trx=>{
    const [u]=await trx('users').insert({shop_id:f.shopId,email:`rc06c-${crypto.randomUUID()}@test.invalid`,password_hash:'test',role}).returning('id');
    await trx('shop_memberships').insert({shop_id:f.shopId,user_id:u.id,role}); return Number(u.id);
   });
   // Deliberately stale owner claim: current membership must decide authority.
   const token=issueTestToken({userId,shopId:f.shopId,roles:['owner']});
   const before=await state(f.shopId);
   const projection=await request(app).get('/api/v1/billing/subscription').set('Authorization',`Bearer ${token}`);
   if(role==='admin') {
    expect(projection.status).toBe(200);
    expect(projection.body.can_manage_billing).toBe(false);
    expect(projection.body.billing_eligibility).toEqual({eligible:false,error:'BILLING_OWNER_REQUIRED'});
    expect(projection.body.manage_billing_url).toBeNull();
   } else expect(projection.status).toBe(403);
   for(const path of ['manage','checkout','setup-payment-method','portal','add-seats']) {
    expect((await request(app).post(`/api/v1/billing/${path}`).set('Authorization',`Bearer ${token}`).send({tier:'core'})).status).toBe(403);
   }
   expect(await state(f.shopId)).toEqual(before);
  }
  await withTenant(f.shopId,trx=>trx('shop_memberships').where({shop_id:f.shopId,user_id:f.ownerId}).delete());
  expect((await manage(f.token)).status).toBe(403);noStripe();
 });
 it('disconnected and reauthorization-required shops get connection guidance, never Stripe',async()=>{
  const f=await unresolvedProviderFixture();
  await expectProjection(f.token,'SHOPIFY_CONNECTION_REQUIRED');
  expect((await manage(f.token)).body).toEqual({error:'SHOPIFY_CONNECTION_REQUIRED'});
  const c=await connected();
  await withTenant(c.shopId,trx=>trx('shopify_admin_credentials').where({shop_id:c.shopId}).update({credential_state:'REAUTH_REQUIRED'}));
  const before=await state(c.shopId);
  await expectProjection(c.token,'SHOPIFY_CONNECTION_REQUIRED');
  const result=await manage(c.token);
  expect(result.status).toBe(409);expect(result.body).toEqual({error:'SHOPIFY_CONNECTION_REQUIRED'});
  expect(await state(c.shopId)).toEqual(before);noStripe();
 });
 it('connected Stripe ownership fails closed without provider migration',async()=>{
  const f=await connected('stripe');const before=await state(f.shopId);
  await expectProjection(f.token,'BILLING_OWNERSHIP_MISMATCH');
  const result=await manage(f.token);
  expect(result.status).toBe(409);expect(result.body).toEqual({error:'BILLING_OWNERSHIP_MISMATCH'});
  expect(await state(f.shopId)).toEqual(before);noStripe();
 });
 it('missing provider and missing/invalid configuration never produce a destination',async()=>{
  const f=await connected();
  await withTenant(f.shopId,trx=>trx('shop_subscriptions').where({shop_id:f.shopId}).delete());
  const missingProviderBefore=await state(f.shopId);
  await expectProjection(f.token,'BILLING_PROVIDER_UNRESOLVED');
  expect(await state(f.shopId)).toEqual(missingProviderBefore);
  expect((await manage(f.token)).body).toEqual({error:'BILLING_PROVIDER_UNRESOLVED'});
  const c=await connected(); const before=await state(c.shopId);
  for (const handle of ['', '../other?redirect=evil']) {
   process.env.SHOPIFY_APP_HANDLE=handle;
   await expectProjection(c.token,'SHOPIFY_BILLING_CONFIGURATION_UNAVAILABLE');
   const result=await manage(c.token);expect(result.status).toBe(409);
   expect(result.body).toEqual({error:'SHOPIFY_BILLING_CONFIGURATION_UNAVAILABLE'});
  }
  process.env.SHOPIFY_APP_HANDLE='lasyncro';
  await expectProjection(c.token);
  expect(await state(c.shopId)).toEqual(before);noStripe();
 });
 it('an active refresh lease is eligible without acquiring or refreshing credentials',async()=>{
  const f=await connected();
  await withTenant(f.shopId,trx=>trx('shopify_admin_credentials').where({shop_id:f.shopId}).update({access_expires_at:new Date(Date.now()-1000),rotation_lease_token:crypto.randomUUID(),rotation_lease_expires_at:new Date(Date.now()+60000),rotation_started_at:new Date()}));
  await expectProjection(f.token);
  expect((await manage(f.token)).status).toBe(200);noStripe();
 });
 it('ambiguous active installations fail closed without selecting either store',async()=>{
  const f=await connected();
  await withTenant(f.shopId,trx=>trx('shopify_app_installations').insert({shop_id:f.shopId,shop_domain:`other-${crypto.randomBytes(5).toString('hex')}.myshopify.com`,shop_gid:`gid://shopify/Shop/${f.shopId+1000000}`,scopes:SHOPIFY_REQUIRED_SCOPE_STRING}));
  const before=await state(f.shopId);
  await expectProjection(f.token,'SHOPIFY_CONNECTION_REQUIRED');
  const result=await manage(f.token);expect(result.status).toBe(409);
  expect(await state(f.shopId)).toEqual(before);
  expect(result.body).toEqual({error:'SHOPIFY_CONNECTION_REQUIRED'});noStripe();
 });
 it('all four merchant Stripe refusals preserve subscription/entitlement state',async()=>{
  const f=await connected('stripe');const before=await state(f.shopId);
  for(const path of ['checkout','setup-payment-method','portal','add-seats']) {
   const result=await request(app).post(`/api/v1/billing/${path}`).set('Authorization',`Bearer ${f.token}`).send({tier:'core',quantity:1});
   expect(result.status).toBe(409);expect(result.body).toEqual({error:'SHOPIFY_BILLING_REQUIRED'});
  }
  expect(await state(f.shopId)).toEqual(before);noStripe();
 });
});

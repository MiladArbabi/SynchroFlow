/**
 * SF-L2-SHOPIFY-LAUNCH-IDENTITY-001 — RED regression contract.
 *
 * Disposable-DB, provider-mocked. Drives the real Express app; only the Shopify
 * network boundary (axios + fetch) and Redis are doubled. Reuses the D07 harness
 * pattern from oauth-callback-provider-mocked.test.ts and the AUTH-PERM-01 shop
 * fixture pattern; it does not modify either suite.
 *
 * A. Shopify-originated identity (ratified contract I-1′, I-2′, I-4′, I-5′, T-12′).
 * B. GUARDS — immediate authorization enforcement already holds at HEAD through
 *    AUTH-ADMISSION-01 (auth.middleware.ts re-resolves membership and role per
 *    request): member revocation, role downgrade, role-level permission
 *    reduction, and refresh after revocation. Problem Center individual grants are enforced per request by
 *    requireProblemCenterAccess and already covered by
 *    tests/integration/wms/problem-center-access.test.ts (not duplicated).
 *
 * Token responses in A are a SUPERSET (offline refresh fields + online
 * associated_user) so the HEAD callback reaches session issuance; every A
 * expectation therefore fails at HEAD on the authorization decision itself,
 * not on a provider-shape rejection.
 */

jest.mock('axios', () => {
  const post = jest.fn();
  const get = jest.fn();
  const inst: Record<string, unknown> = {
    post, get, request: jest.fn(),
    interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } },
    defaults: { headers: { common: {} } },
  };
  const callable = jest.fn();
  Object.assign(callable, inst, {
    create: jest.fn(() => inst),
    isAxiosError: (p: unknown) =>
      !!(p && typeof p === 'object' && (p as { isAxiosError?: unknown }).isAxiosError === true),
  });
  return { __esModule: true, default: callable };
});

// Reads always miss: persisted rows decide admission (AUTH-PERM-01 precedent).
jest.mock('@lasyncro/backend-core/services/redis.client.js', () => ({
  getRedisClient: () => ({ get: async () => null, set: async () => 'OK', del: async () => 1 }),
}));

import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import axios from 'axios';
import { createApp } from 'api-src/bootstrap/express';
import db, { systemQuery, systemTransaction, setTenantContext, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { SHOPIFY_REQUIRED_SCOPES } from 'api-src/services/shopify/shopifyScopes';
import { closeShopifyReconnectExecutor } from 'api-src/services/shopify/shopifyReconnectExecutor.db';
import { issueAuthTokens } from 'api-src/api/auth/token.service';
import { issueTestToken } from '../unit/helpers/auth';
import 'api-src/api/shopify/shopify.webhook';

jest.setTimeout(60_000);

const app = createApp();
const axiosPost = (axios as unknown as { post: jest.Mock }).post;
const PARTNER_GRAPHQL_URL = 'https://partners.shopify.com/123/api/2026-07/graphql.json';
const realFetch = global.fetch;
const FULL_GRANT = [...SHOPIFY_REQUIRED_SCOPES].join(',');
const ONLINE_EXPIRES_IN = 120;
/** Shopify returns one stable Shop GID per store. */
const shopGid = (shopDomain: string) =>
  `gid://shopify/Shop/${parseInt(crypto.createHash('sha256').update(shopDomain).digest('hex').slice(0, 10), 16)}`;

let client = 0;
const ip = () => `198.51.100.${(++client % 250) + 1}`;

beforeAll(() => {
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_/);
  process.env.SHOPIFY_API_SECRET ||= 'test_shopify_secret';
  process.env.SHOPIFY_API_KEY ||= 'test_shopify_key';
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'test_shopify_webhook_secret';
  process.env.API_URL ||= 'https://api.test';
  process.env.FRONTEND_URL ||= 'https://app.test';
  process.env.JWT_SECRET ||= 'test_jwt_secret';
  // SF-L2-SHOPIFY-SESSION-HANDOFF-001: short handoff window so expiry is observable.
  process.env.SHOPIFY_HANDOFF_TTL_SECONDS ||= '2';
  process.env.JWT_REFRESH_SECRET ||= 'test_jwt_refresh_secret';
  process.env.ENCRYPTION_KEY ||= 'test-encryption-key-0123456789abcdef';
  process.env.SHOPIFY_PARTNER_ORG_ID = '123';
  process.env.SHOPIFY_APP_GID = 'gid://shopify/App/320563019777';
  process.env.SHOPIFY_PARTNER_API_ACCESS_TOKEN = 'test-partner-token-not-real';
  process.env.APP_BASE_URL = 'https://webhooks.provider-mocked.example';
  // Partner billing → no active subscription; per-shop webhook registration → success.
  (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: unknown) => {
    const href = String(url);
    if (href === PARTNER_GRAPHQL_URL) {
      return { ok: true, status: 200, json: async () => ({ data: { activeSubscription: null } }) };
    }
    if (/^https:\/\/[a-z0-9-]+\.myshopify\.com\/admin\/api\//.test(href)) {
      return { ok: true, status: 200, json: async () => ({ data: { webhookSubscriptionCreate: {
        webhookSubscription: { id: 'gid://shopify/WebhookSubscription/1' }, userErrors: [] } } }) };
    }
    throw new Error(`PROVIDER_NETWORK_ESCAPE_BLOCKED:${href}`);
  });
});

afterAll(async () => {
  (global as unknown as { fetch: unknown }).fetch = realFetch;
  await closeShopifyReconnectExecutor();
});

// ───────────────────────── Shopify harness ─────────────────────────

type AssociatedUser = { id: number; account_owner: boolean; collaborator: boolean; email_verified: boolean };

function programProvider(shopDomain: string, user?: AssociatedUser) {
  axiosPost.mockReset();
  axiosPost.mockImplementation(async (url: unknown) => {
    const href = String(url);
    if (href.includes('/admin/oauth/access_token')) {
      return { data: {
        access_token: `access-${crypto.randomBytes(6).toString('hex')}`,
        scope: FULL_GRANT,
        expires_in: ONLINE_EXPIRES_IN,
        refresh_token: `refresh-${crypto.randomBytes(6).toString('hex')}`,
        refresh_token_expires_in: 2_592_000,
        ...(user ? {
          associated_user_scope: FULL_GRANT,
          associated_user: { ...user, first_name: 'Staff', last_name: 'Member',
            email: `staff-${user.id}@red.example`, locale: 'en' },
        } : {}),
      } };
    }
    if (href.includes('/graphql.json')) {
      return { data: { data: { shop: { id: shopGid(shopDomain),
        currencyCode: 'USD', name: 'Identity RED Store', contactEmail: `owner+${shopDomain}@red.example`,
        ianaTimezone: 'UTC' } } } };
    }
    throw new Error(`PROVIDER_NETWORK_ESCAPE_BLOCKED:${href}`);
  });
}

function signed(params: Record<string, string>) {
  const message = Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('&');
  return { ...params, hmac: crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(message).digest('hex') };
}

/** Signed Shopify App URL entry (first install or Admin launch). */
// One merchant browser per shop: cookies set during launch / offline callback are
// carried to the next callback exactly as a browser would (name-agnostic jar).
const browserJar = new Map<string, Map<string, string>>();
function remember(shopDomain: string, res: request.Response) {
  const jar = browserJar.get(shopDomain) ?? new Map<string, string>();
  for (const c of ((res.headers['set-cookie'] ?? []) as string[])) {
    const [pair] = c.split(';'); const i = pair.indexOf('=');
    if (/max-age=0|expires=thu, 01 jan 1970/i.test(c)) jar.delete(pair.slice(0, i)); else jar.set(pair.slice(0, i), pair.slice(i + 1));
  }
  browserJar.set(shopDomain, jar);
}
const jarHeader = (shopDomain: string) =>
  [...(browserJar.get(shopDomain) ?? new Map()).entries()].map(([k, v]) => `${k}=${v}`).join('; ');

async function launch(shopDomain: string) {
  const res = await request(app).get('/api/v1/integrations/shopify/install')
    .query(signed({ shop: shopDomain, timestamp: String(Math.floor(Date.now() / 1000)) })).redirects(0);
  remember(shopDomain, res);
  expect(res.status).toBe(302);
  const location = new URL(String(res.headers.location));
  return { location, state: location.searchParams.get('state')! };
}

async function oauthCallback(shopDomain: string, state: string, opts: { browser?: 'same' | 'other' } = {}) {
  let req = request(app).get('/api/v1/integrations/oauth/callback/shopify')
    .set('X-Forwarded-For', ip())
    .query(signed({ code: `code-${crypto.randomBytes(4).toString('hex')}`, state, shop: shopDomain,
      timestamp: String(Math.floor(Date.now() / 1000)) }))
    .redirects(0);
  const cookies = opts.browser === 'other' ? '' : jarHeader(shopDomain);
  if (cookies) req = req.set('Cookie', cookies);
  const res = await req;
  if (opts.browser !== 'other') remember(shopDomain, res);
  return res;
}

// SF-L2-SHOPIFY-SESSION-HANDOFF-001 (SH-01/SH-02): the callback carries no token; it sets a
// short-lived HttpOnly handoff cookie scoped to the exchange endpoint, and the session is
// minted only by the single-use exchange.
const HANDOFF_PATH = '/api/v1/auth/shopify/handoff';
const JWT_SHAPE = /eyJ[\w-]+\.[\w-]+\.[\w-]+/;
const setCookies = (res: request.Response) => ((res.headers['set-cookie'] ?? []) as string[]);
const handoffCookieOf = (res: request.Response) =>
  setCookies(res).find(c => /;\s*path=([^;]+)/i.exec(c)?.[1].trim() === HANDOFF_PATH && !/max-age=0/i.test(c)) ?? null;
const cookiePair = (c: string) => c.split(';')[0];
// The non-secret correlation id names the handoff's own cookie (shopifyHandoff_<id>).
const handoffIdOf = (cookie: string | null) => /^shopifyHandoff_([0-9a-f]{32})=/.exec(cookie ?? '')?.[1] ?? null;
const exchange = (cookie: string | null, extra: Record<string, string> = {}) => {
  let req = request(app).post(HANDOFF_PATH).set('X-Forwarded-For', ip());
  const jar = [cookie, extra.cookie].filter(Boolean).join('; ');
  if (jar) req = req.set('Cookie', jar);
  if (extra.authorization) req = req.set('Authorization', extra.authorization);
  const handoff = extra.handoff ?? handoffIdOf(cookie);
  return req.send(handoff ? { handoff } : {});
};

function expectTokenlessRedirect(res: request.Response) {
  const raw = String(res.headers.location ?? '');
  expect(new URL(raw || '/', 'https://red.invalid').searchParams.get('token')).toBeNull();
  expect(JWT_SHAPE.test(raw)).toBe(false);
  expect(res.body?.token ?? res.body?.accessToken ?? null).toBeNull();
  // The callback never mints the session itself.
  expect(setCookies(res).filter(c => c.startsWith('refreshToken='))).toHaveLength(0);
}

async function founderSessionFrom(res: request.Response) {
  expectTokenlessRedirect(res);
  const handoff = handoffCookieOf(res);
  if (!handoff) return { token: null as string | null, refreshCookies: [] as string[], refreshToken: null as string | null, handoff };
  const ex = await exchange(cookiePair(handoff));
  const refreshCookies = setCookies(ex).filter(c => c.startsWith('refreshToken='));
  const token: string | null = ex.status === 200 ? (ex.body?.accessToken ?? null) : null;
  return { token, refreshCookies, handoff,
    refreshToken: refreshCookies[0] ? cookiePair(refreshCookies[0]).slice('refreshToken='.length) : null };
}

function expectNoSession(res: request.Response) {
  expectTokenlessRedirect(res);
  expect(handoffCookieOf(res)).toBeNull();
}

async function ghostOwner(shopDomain: string) {
  const r = await systemQuery(db.raw('SELECT public.resolve_auth_user_by_email(?) AS value',
    [`shopify-install+${shopDomain}@lasyncro.internal`]));
  const v = r.rows[0].value;
  return { shopId: Number(v.shop_id), userId: Number(v.id) };
}

/** An installed shop with an ACTIVE offline credential and no founder identity yet (legacy shape). */
async function installedShop() {
  const shopDomain = `identity-red-${crypto.randomBytes(6).toString('hex')}.myshopify.com`;
  const first = await launch(shopDomain);
  // Resolve before the callback: its ghost-identity backfill replaces the ghost email.
  const owner = await ghostOwner(shopDomain);
  programProvider(shopDomain);
  const done = await oauthCallback(shopDomain, first.state);
  expect(done.status).toBe(302);
  const credentials = await withTenant(owner.shopId, trx =>
    trx('shopify_admin_credentials').where({ shop_id: owner.shopId }).count<{ count: string }[]>('* as count'));
  expect(Number(credentials[0].count)).toBe(1);
  return { shopDomain, ...owner };
}

async function identityRows(shopId: number) {
  return withTenant(shopId, async trx => ({
    users: await trx('users').where({ shop_id: shopId }).orderBy('id').select('id', 'email', 'role'),
    memberships: await trx('shop_memberships').where({ shop_id: shopId }).orderBy('id')
      .select('id', 'user_id', 'role', 'revoked_at'),
  }));
}

async function founderIdentity(shopId: number) {
  return withTenant(shopId, trx => trx('shop_founder_identity').where({ shop_id: shopId }).select('*'));
}

const VERIFIED_OWNER = (id: number): AssociatedUser =>
  ({ id, account_owner: true, collaborator: false, email_verified: true });

// ───────────────────────── A. Shopify-originated identity ─────────────────────────

describe('A — Shopify launch identity (SF-L2-SHOPIFY-LAUNCH-IDENTITY-001)', () => {

  it.each(['healthy', 'expired', 'rejected', 'reauth', 'missing'] as const)(
    'D05-R1: %s offline credential does not select offline OAuth', async condition => {
      const shop = await installedShop();
      if (condition === 'missing') {
        await privileged(k => k.transaction(async trx => {
          await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shop.shopId)]);
          await trx('shopify_admin_credentials').where({ shop_id: shop.shopId }).delete();
        }));
      } else if (condition !== 'healthy') {
        await withTenant(shop.shopId, async trx => {
          const credentials = () => trx('shopify_admin_credentials').where({ shop_id: shop.shopId });
          if (condition === 'expired') await credentials().update({ access_expires_at: new Date(Date.now() - 60_000) });
          else if (condition === 'reauth') await credentials().update({ credential_state: 'REAUTH_REQUIRED' });
          else {
            await credentials().update({ rotation_lease_token: crypto.randomUUID(), rotation_lease_expires_at: new Date(Date.now() + 30_000), rotation_started_at: new Date() });
            await credentials().update({ rejected_generation: trx.ref('credential_generation'), rotation_lease_token: null, rotation_lease_expires_at: null, rotation_started_at: null });
          }
        });
      }
      const intentsBefore = await withTenant(shop.shopId, trx => trx('domain_events').where({ shop_id: shop.shopId, event_type: 'integration/sync_dispatch_requested' }).select('id', 'event_payload').orderBy('id'));
      const before = await withTenant(shop.shopId, trx => trx('shopify_admin_credentials').where({ shop_id: shop.shopId }).first());
      axiosPost.mockReset();
      const { location, state } = await launch(shop.shopDomain);
      expect(location.searchParams.getAll('grant_options[]')).toEqual(['per-user']);
      const intent = await systemQuery(db('integration_oauth_states').where({ state }).first('purpose', 'user_id'));
      expect(intent).toMatchObject({ purpose: 'online_launch', user_id: null });
      expect(axiosPost).not.toHaveBeenCalled();
      const after = await withTenant(shop.shopId, trx => trx('shopify_admin_credentials').where({ shop_id: shop.shopId }).first());
      expect(after).toEqual(before);
      expect(await withTenant(shop.shopId, trx => trx('domain_events').where({ shop_id: shop.shopId, event_type: 'integration/sync_dispatch_requested' }).select('id', 'event_payload').orderBy('id'))).toEqual(intentsBefore);
    },
  );

  it('D05-R3: stale App Store offline state cannot acquire credentials for an active installation', async () => {
    const shop = await installedShop();
    const state = `d05-stale-${crypto.randomBytes(12).toString('hex')}`;
    await systemQuery(db('integration_oauth_states').insert({
      user_id: shop.userId, platform: 'shopify', state, shop_domain: shop.shopDomain,
      install_source: 'app_store', purpose: 'offline', expires_at: new Date(Date.now() + 600_000),
    }));
    const before = await withTenant(shop.shopId, trx => trx('shopify_admin_credentials').where({ shop_id: shop.shopId }).first());
    const intentsBefore = await withTenant(shop.shopId, trx => trx('domain_events').where({ shop_id: shop.shopId, event_type: 'integration/sync_dispatch_requested' }).select('id', 'event_payload').orderBy('id'));
    programProvider(shop.shopDomain);
    axiosPost.mockClear();
    const response = await oauthCallback(shop.shopDomain, state);
    expect(response.status).not.toBe(200);
    expect(axiosPost).not.toHaveBeenCalled();
    const after = await withTenant(shop.shopId, trx => trx('shopify_admin_credentials').where({ shop_id: shop.shopId }).first());
    expect(after).toEqual(before);
    expect(await withTenant(shop.shopId, trx => trx('domain_events').where({ shop_id: shop.shopId, event_type: 'integration/sync_dispatch_requested' }).select('id', 'event_payload').orderBy('id'))).toEqual(intentsBefore);
  });
  it('T-02: first-install offline callback issues no session and continues to the per-user grant', async () => {
    const shopDomain = `identity-red-${crypto.randomBytes(6).toString('hex')}.myshopify.com`;
    const { state } = await launch(shopDomain);
    programProvider(shopDomain);
    const res = await oauthCallback(shopDomain, state);
    expect(res.status).toBe(302);
    expectNoSession(res);
    const next = new URL(String(res.headers.location));
    expect(next.hostname).toBe(shopDomain);
    expect(next.pathname).toBe('/admin/oauth/authorize');
    expect(next.searchParams.getAll('grant_options[]')).toEqual(['per-user']);
  });

  it('T-01: Admin launch on an ACTIVE installation requests the per-user grant with a user-unbound state', async () => {
    const shop = await installedShop();
    axiosPost.mockReset();
    const { location, state } = await launch(shop.shopDomain);
    expect(location.searchParams.getAll('grant_options[]')).toEqual(['per-user']);
    const row = await systemQuery(db('integration_oauth_states').where({ state }).first('user_id'));
    expect(row.user_id).toBeNull();
    expect(axiosPost).not.toHaveBeenCalled();
  });

  it('T-08: a launch callback without a verified associated_user issues no session and writes no identity', async () => {
    const shop = await installedShop();
    const before = await identityRows(shop.shopId);
    const { state } = await launch(shop.shopDomain);
    programProvider(shop.shopDomain); // offline-only grant: no individual identity
    const res = await oauthCallback(shop.shopDomain, state);
    expectNoSession(res);
    expect(await identityRows(shop.shopId)).toEqual(before); // T-12′
  });

  it.each([
    ['non-owner staff', { id: 7101, account_owner: false, collaborator: false, email_verified: true }],
    ['collaborator', { id: 7102, account_owner: true, collaborator: true, email_verified: true }],
    ['unverified account owner', { id: 7103, account_owner: true, collaborator: false, email_verified: false }],
  ])('T-05/T-07: %s receives no session and no identity writes', async (_label, user) => {
    const shop = await installedShop();
    const before = await identityRows(shop.shopId);
    const { state } = await launch(shop.shopDomain);
    programProvider(shop.shopDomain, user as AssociatedUser);
    const res = await oauthCallback(shop.shopDomain, state);
    expectNoSession(res);
    expect(await identityRows(shop.shopId)).toEqual(before); // T-12′
  });

  it('T-05/T-21/T-22: verified account owner claims the founder, bound to the founding user, session capped at verified_until', async () => {
    const shop = await installedShop();
    const before = await identityRows(shop.shopId);
    const { state } = await launch(shop.shopDomain);
    programProvider(shop.shopDomain, VERIFIED_OWNER(8101));
    const startedAt = Math.floor(Date.now() / 1000);
    const res = await oauthCallback(shop.shopDomain, state);
    expect({ status: res.status, error: res.body?.error ?? null }).toEqual({ status: 302, error: null });
    const session = await founderSessionFrom(res);
    expect(session.token).toBeTruthy();
    const claims = jwt.decode(session.token!) as { user_id: number; shop_roles: string[]; exp: number };
    expect(claims.user_id).toBe(shop.userId);
    expect(claims.shop_roles).toEqual(['owner']);
    expect(claims.exp).toBeLessThanOrEqual(startedAt + ONLINE_EXPIRES_IN + 5);
    const founder = await founderIdentity(shop.shopId);
    expect(founder).toHaveLength(1);
    expect(founder[0]).toMatchObject({ founder_user_id: shop.userId, claim_source: 'legacy_claim' });
    expect(String(founder[0].shopify_user_id)).toBe('8101');
    expect(await identityRows(shop.shopId)).toEqual(before); // claim never touches memberships
  });

  it('T-09: a different verified account owner cannot authenticate a claimed shop', async () => {
    const shop = await installedShop();
    const claim = await launch(shop.shopDomain);
    programProvider(shop.shopDomain, VERIFIED_OWNER(8201));
    expect((await founderSessionFrom(await oauthCallback(shop.shopDomain, claim.state))).token).toBeTruthy();
    const other = await launch(shop.shopDomain);
    programProvider(shop.shopDomain, VERIFIED_OWNER(8202));
    expectNoSession(await oauthCallback(shop.shopDomain, other.state));
    const founder = await founderIdentity(shop.shopId);
    expect(String(founder[0].shopify_user_id)).toBe('8201');
  });

  it('T-23: concurrent legacy founder claims produce exactly one founder identity and at most one session', async () => {
    const shop = await installedShop();
    const a = await launch(shop.shopDomain);
    const b = await launch(shop.shopDomain);
    let n = 0;
    axiosPost.mockReset();
    axiosPost.mockImplementation(async (url: unknown) => {
      const href = String(url);
      if (href.includes('/admin/oauth/access_token')) {
        const id = 8300 + (++n);
        return { data: { access_token: `access-${id}`, scope: FULL_GRANT, expires_in: ONLINE_EXPIRES_IN,
          refresh_token: `refresh-${id}`, refresh_token_expires_in: 2_592_000, associated_user_scope: FULL_GRANT,
          associated_user: { ...VERIFIED_OWNER(id), email: `owner-${id}@red.example` } } };
      }
      if (href.includes('/graphql.json')) {
        return { data: { data: { shop: { id: shopGid(shop.shopDomain), currencyCode: 'USD', name: 'x',
          contactEmail: `owner+${shop.shopDomain}@red.example`, ianaTimezone: 'UTC' } } } };
      }
      throw new Error(`PROVIDER_NETWORK_ESCAPE_BLOCKED:${href}`);
    });
    const results = await Promise.all([oauthCallback(shop.shopDomain, a.state), oauthCallback(shop.shopDomain, b.state)]);
    expect(await founderIdentity(shop.shopId)).toHaveLength(1);
    const sessions = await Promise.all(results.map(r => founderSessionFrom(r)));
    expect(sessions.filter(x => x.token).length).toBeLessThanOrEqual(1);
  });
});

/** First install through both grants; returns the online callback response. */
async function firstInstall(user: AssociatedUser) {
  const shopDomain = `identity-red-${crypto.randomBytes(6).toString('hex')}.myshopify.com`;
  const { state } = await launch(shopDomain);
  const owner = await ghostOwner(shopDomain);
  programProvider(shopDomain);
  const offline = await oauthCallback(shopDomain, state);
  expectNoSession(offline);
  const onlineState = new URL(String(offline.headers.location)).searchParams.get('state')!;
  programProvider(shopDomain, user);
  const online = await oauthCallback(shopDomain, onlineState);
  return { shopDomain, ...owner, online };
}

async function launchAs(shopDomain: string, user: AssociatedUser) {
  const { state } = await launch(shopDomain);
  programProvider(shopDomain, user);
  return oauthCallback(shopDomain, state);
}

describe('A2 — founder binding completion (SF-L2-SHOPIFY-LAUNCH-IDENTITY-001)', () => {

  it('D05: verified founder handoff authorizes reconnect without duplicating identity, workspace or trial', async () => {
    const shop = await installedShop();
    const session = await founderSessionFrom(await launchAs(shop.shopDomain, VERIFIED_OWNER(99001)));
    expect(session.token).toBeTruthy();
    const snapshot = () => withTenant(shop.shopId, async trx => ({
      identities: await trx('shop_founder_identity').where({ shop_id: shop.shopId }).select('shop_id', 'founder_user_id', 'shopify_user_id'),
      memberships: await trx('shop_memberships').where({ shop_id: shop.shopId }).select('id', 'user_id', 'role').orderBy('id'),
      installations: await trx('shopify_app_installations').where({ shop_id: shop.shopId }).select('id', 'shop_id').orderBy('id'),
      subscriptions: await trx('shop_subscriptions').where({ shop_id: shop.shopId }).select('*').orderBy('id'),
    }));
    const before = await snapshot();
    const initiated = await request(app).get('/api/v1/integrations/oauth/initiate')
      .set('Authorization', `Bearer ${session.token}`)
      .query({ platform: 'shopify', shop: shop.shopDomain });
    expect(initiated.status).toBe(200);
    const state = new URL(initiated.body.authorizationUrl).searchParams.get('state');
    expect(state).toBeTruthy();
    programProvider(shop.shopDomain);
    const result = await oauthCallback(shop.shopDomain, state!);
    expect(result.status).toBe(302);
    expect(await snapshot()).toEqual(before);
  });
  it('T-05 install: the verified account owner completing a first install is bound as founder (claim_source install)', async () => {
    const f = await firstInstall(VERIFIED_OWNER(9101));
    const session = await founderSessionFrom(f.online);
    expect(session.token).toBeTruthy();
    expect(session.refreshCookies).toHaveLength(1);
    expect((jwt.decode(session.token!) as { user_id: number }).user_id).toBe(f.userId);
    expect(await founderIdentity(f.shopId)).toEqual([expect.objectContaining({
      founder_user_id: f.userId, claim_source: 'install' })]);
    // GH-1132 carried to the founder session: a fresh App Store install with no active
    // Shopify contract enters the app on its Growth trial, never hosted billing entry.
    const landing = new URL(String(f.online.headers.location));
    expect(landing.origin).toBe(new URL(process.env.FRONTEND_URL!).origin);
    expect(landing.pathname).toBe('/');
    expect(landing.searchParams.get('connect')).toBe('app_store');
    expect(landing.searchParams.get('billing_entry')).toBeNull();
    expect((jwt.verify(session.token!, process.env.JWT_SECRET!) as { tier?: string }).tier).toBe('growth');
    const subscription = await withTenant(f.shopId, trx => trx('shop_subscriptions').where({ shop_id: f.shopId }).first());
    expect(subscription).toMatchObject({ tier: 'growth', status: 'trialing', billing_provider: 'shopify' });
  });

  it('T-06: non-owner staff completing a first install gets no session; offline credential kept; founder unclaimed', async () => {
    const f = await firstInstall({ id: 9201, account_owner: false, collaborator: false, email_verified: true });
    expectNoSession(f.online);
    const denied = new URL(String(f.online.headers.location));
    expect(denied.origin + denied.pathname).toBe(`${new URL(process.env.FRONTEND_URL!).origin}/login`);
    expect(denied.searchParams.get('connect')).toBe('access_denied');
    expect(await founderIdentity(f.shopId)).toHaveLength(0);
    const credentials = await withTenant(f.shopId, trx => trx('shopify_admin_credentials').where({ shop_id: f.shopId }));
    expect(credentials).toHaveLength(1);
    // The verified owner can still complete setup afterwards.
    expect((await founderSessionFrom(await launchAs(f.shopDomain, VERIFIED_OWNER(9202)))).token).toBeTruthy();
  });

  it('T-10: a legacy owner whose password was set through recovery cannot be claimed by Shopify sign-in; guidance is returned', async () => {
    const shop = await installedShop();
    expect(await provenance(shop.shopId, shop.userId)).toBe(true);
    // Password recovery replaces the ghost's unusable hash; entry_channel is unchanged.
    await withTenant(shop.shopId, trx => trx('users').where({ id: shop.userId })
      .update({ password_hash: '$2b$10$recoveredrecoveredrecoveredrecoveredrecoveredrecovere' }));
    expect(await provenance(shop.shopId, shop.userId)).toBe(false);
    const res = await launchAs(shop.shopDomain, VERIFIED_OWNER(9301));
    expectNoSession(res);
    const denied = new URL(String(res.headers.location));
    expect(denied.pathname).toBe('/login');
    expect(denied.searchParams.get('connect')).toBe('access_denied');
    expect(denied.searchParams.get('reason')).toBe('owner_linkage');
    expect(await founderIdentity(shop.shopId)).toHaveLength(0);
  });

  it('T-10: Shopify-exclusive provenance cannot be forged or restored by any application write', async () => {
    const shop = await installedShop();
    await withTenant(shop.shopId, trx => trx('users').where({ id: shop.userId })
      .update({ password_hash: '$2b$10$recoveredrecoveredrecoveredrecoveredrecoveredrecovere' }));
    await withTenant(shop.shopId, trx => trx('users').where({ id: shop.userId })
      .update({ shopify_exclusive_provenance: true }));
    expect(await provenance(shop.shopId, shop.userId)).toBe(false);
    const forged = await withTenant(shop.shopId, async trx => {
      const [u] = await trx('users').insert({ shop_id: shop.shopId, email: `forged-${shop.shopId}@red.example`,
        password_hash: 'x', first_name: 'Forged', entry_channel: 'shopify_app_store',
        shopify_exclusive_provenance: true }).returning('id');
      return Number(u.id);
    });
    expect(await provenance(shop.shopId, forged)).toBe(false);
    expectNoSession(await launchAs(shop.shopDomain, VERIFIED_OWNER(9302)));
    expect(await founderIdentity(shop.shopId)).toHaveLength(0);
  });

  it('T-10: a legacy claim with more than one active owner is denied', async () => {
    const shop = await installedShop();
    await withTenant(shop.shopId, async trx => {
      const [u] = await trx('users').insert({ shop_id: shop.shopId, email: `second-owner-${shop.shopId}@red.example`,
        password_hash: 'x', first_name: 'Second', role: 'owner' }).returning('id');
      await trx('shop_memberships').insert({ shop_id: shop.shopId, user_id: u.id, role: 'owner' });
    });
    // Existing install guard fails closed (SHOPIFY_INSTALL_OWNER_AMBIGUOUS) before any OAuth redirect.
    const res = await request(app).get('/api/v1/integrations/shopify/install')
      .query(signed({ shop: shop.shopDomain, timestamp: String(Math.floor(Date.now() / 1000)) })).redirects(0);
    expect(res.status).not.toBe(302);
    expectNoSession(res);
    expect(await founderIdentity(shop.shopId)).toHaveLength(0);
  });

  it('T-11: one Shopify account owner bound in two shops authenticates each shop only as that shop\'s founder', async () => {
    const a = await installedShop();
    const b = await installedShop();
    const ta = (await founderSessionFrom(await launchAs(a.shopDomain, VERIFIED_OWNER(9501)))).token;
    const tb = (await founderSessionFrom(await launchAs(b.shopDomain, VERIFIED_OWNER(9501)))).token;
    expect((jwt.decode(ta) as { user_id: number; shop_id: number })).toMatchObject({ user_id: a.userId, shop_id: a.shopId });
    expect((jwt.decode(tb) as { user_id: number; shop_id: number })).toMatchObject({ user_id: b.userId, shop_id: b.shopId });
  });
});

// ───────────────────────── C. Session validity, provenance and cutover ─────────────────────────

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const refreshWith = (refreshToken: string) => request(app).post('/api/v1/auth/refresh_token')
  .set('X-Forwarded-For', ip()).set('Cookie', `refreshToken=${refreshToken}`);
const prefs = (accessToken: string) => request(app).get('/api/v1/members/me/preferences')
  .set('Authorization', `Bearer ${accessToken}`);

async function privileged<T>(fn: (k: import('knex').Knex) => Promise<T>): Promise<T> {
  const knexFactory = (await import('knex')).default;
  const k = knexFactory({ client: 'pg', connection: { host: process.env.PGHOST, port: Number(process.env.PGPORT),
    database: process.env.PGDATABASE, user: process.env.PGMIGRATION_USER,
    password: String(process.env.PGMIGRATION_PASSWORD || '') }, pool: { min: 0, max: 1 } });
  try { return await fn(k); } finally { await k.destroy(); }
}

describe('C — session validity, provenance and cutover (SF-L2-SHOPIFY-LAUNCH-IDENTITY-001)', () => {
  it('T-22: a Shopify session refreshes with provenance kept and is refused at verified_until', async () => {
    const shop = await installedShop();
    const verifiedUntil = new Date(Date.now() + 3_000);
    const s = await issueAuthTokens({ userId: shop.userId, shopId: shop.shopId, actorType: 'shop_user',
      authProvider: 'shopify', shopRoles: ['owner'], scopes: [], tokenVersion: 1, verifiedUntil });
    const claims = jwt.decode(s.accessToken) as { exp: number; verified_until: number; auth_provider: string };
    expect(claims.auth_provider).toBe('shopify');
    expect(claims.exp).toBeLessThanOrEqual(Math.floor(verifiedUntil.getTime() / 1000));
    const refreshed = await refreshWith(s.refreshToken);
    expect(refreshed.status).toBe(200);
    const next = jwt.decode(refreshed.body.accessToken) as { auth_provider: string; verified_until: number };
    expect(next).toMatchObject({ auth_provider: 'shopify', verified_until: claims.verified_until });
    const rows = await withTenant(shop.shopId, trx => trx('refresh_tokens')
      .where({ shop_id: shop.shopId, user_id: shop.userId }).select('auth_provider', 'verified_until'));
    expect(rows.every((r: any) => r.auth_provider === 'shopify'
      && new Date(r.verified_until).getTime() === verifiedUntil.getTime())).toBe(true);
    const rotated = String((refreshed.headers['set-cookie'] as unknown as string[])
      .find(c => c.startsWith('refreshToken='))).split(';')[0].slice('refreshToken='.length);
    await sleep(3_200);
    const late = await refreshWith(rotated);
    // The refresh row and JWT are capped at verified_until, so the existing expiry gate refuses first.
    expect(late.status).toBe(401);
    expect(['SESSION_EXPIRED', 'SHOPIFY_REVERIFICATION_REQUIRED']).toContain(late.body?.error);
    expectNoSession(late);
  });

  it('T-15: a password session refreshes as password', async () => {
    const shop = await seedShop();
    const s = await realSession(shop, 'admin');
    const refreshed = await refreshWith(s.refreshToken);
    expect(refreshed.status).toBe(200);
    expect((jwt.decode(refreshed.body.accessToken) as { auth_provider: string }).auth_provider).toBe('password');
  });

  it('T-17: a pre-verification Shopify token (no verified window) is rejected on every request', async () => {
    const shop = await seedShop();
    const legacy = jwt.sign({ iss: 'auth.lasyncro.com', aud: 'api.lasyncro.com', actor_type: 'shop_user',
      user_id: shop.users.owner, shop_id: shop.shopId, shop_roles: ['owner'], scopes: [],
      session_id: crypto.randomUUID(), token_version: 1, auth_provider: 'shopify' },
      process.env.JWT_SECRET!, { expiresIn: '15m' });
    const res = await prefs(legacy);
    expect({ status: res.status, error: res.body?.error }).toEqual({ status: 401, error: 'SHOPIFY_REVERIFICATION_REQUIRED' });
  });

  it('T-24: cutover voids prior founder sessions of Shopify-installed shops only, is idempotent, and allows re-authentication', async () => {
    const installed = await installedShop();
    const other = await seedShop();
    const founderBefore = await issueAuthTokens({ userId: installed.userId, shopId: installed.shopId,
      actorType: 'shop_user', authProvider: 'password', shopRoles: ['owner'], scopes: [], tokenVersion: 1 });
    const otherBefore = await realSession(other, 'owner');
    expect((await prefs(founderBefore.accessToken)).status).toBe(200);

    const first = await privileged(k => k.raw('SELECT public.apply_shopify_founder_session_cutover() AS n'));
    expect(Number(first.rows[0].n)).toBeGreaterThanOrEqual(1);

    const voided = await prefs(founderBefore.accessToken);
    expect({ status: voided.status, error: voided.body?.error }).toEqual({ status: 401, error: 'SESSION_REVOKED' });
    expect([401, 403]).toContain((await refreshWith(founderBefore.refreshToken)).status);
    expect((await prefs(otherBefore.accessToken)).status).toBe(200);
    expect((await refreshWith(otherBefore.refreshToken)).status).toBe(200);

    await sleep(1_100);
    const second = await privileged(k => k.raw('SELECT public.apply_shopify_founder_session_cutover() AS n'));
    expect(Number(second.rows[0].n)).toBe(0);
    const after = (await founderSessionFrom(await launchAs(installed.shopDomain, VERIFIED_OWNER(9601)))).token;
    expect(after).toBeTruthy();
    expect((await prefs(after)).status).toBe(200);
  });
});

// ───────────────────────── B. Immediate authorization enforcement ─────────────────────────

type Role = 'owner' | 'admin' | 'operator';
type Shop = { shopId: number; users: Record<Role, number> };

async function provenance(shopId: number, userId: number): Promise<boolean> {
  const row = await withTenant(shopId, trx => trx('users').where({ id: userId }).first('shopify_exclusive_provenance'));
  return row?.shopify_exclusive_provenance === true;
}

/** A refresh row exactly as pre-cutover runtime code writes it: no auth_provider column. */
function preCutoverRefreshWrite(shopId: number, userId: number) {
  return withTenant(shopId, trx => trx('refresh_tokens').insert({ user_id: userId, shop_id: shopId,
    session_id: crypto.randomUUID(), token_version: 1, token_hash: crypto.randomBytes(32).toString('hex'),
    expires_at: new Date(Date.now() + 3_600_000) }));
}

async function seedShop(): Promise<Shop> {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `identity-red-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const users = {} as Record<Role, number>;
  for (const role of ['owner', 'admin', 'operator'] as const) {
    users[role] = await withTenant(shopId, async trx => {
      const [row] = await trx('users').insert({ shop_id: shopId, email: `identity-red-${role}-${unique}@test.example`,
        password_hash: 'not_a_real_hash', first_name: role, role }).returning('id');
      await trx('shop_memberships').insert({ shop_id: shopId, user_id: row.id, role, revoked_at: null });
      return Number(row.id);
    });
  }
  await withTenant(shopId, trx => trx('shop_subscriptions').insert({ shop_id: shopId, tier: 'core',
    allow_overage: true, billing_provider: 'stripe', stripe_customer_id: null }));
  return { shopId, users };
}

/** A real persisted session (refresh row + access token), as issued at login. */
function realSession(shop: Shop, role: Role) {
  return issueAuthTokens({ userId: shop.users[role], shopId: shop.shopId, actorType: 'shop_user',
    authProvider: 'password', shopRoles: [role], scopes: [], tokenVersion: 1 });
}
const ownerBearer = (shop: Shop) => `Bearer ${issueTestToken({ userId: shop.users.owner, shopId: shop.shopId })}`;

describe('B — immediate authorization enforcement (SF-L2-SHOPIFY-LAUNCH-IDENTITY-001)', () => {
  it('GUARD-01 (T-16′): revoking a member rejects their existing access token on the next request (AUTH-ADMISSION-01)', async () => {
    const shop = await seedShop();
    const s = await realSession(shop, 'operator');
    const probe = () => request(app).get('/api/v1/members/me/preferences').set('Authorization', `Bearer ${s.accessToken}`);
    expect((await probe()).status).toBe(200);
    const revoke = await request(app).delete(`/api/v1/members/${shop.users.operator}`).set('Authorization', ownerBearer(shop));
    expect(revoke.status).toBe(200);
    const after = await probe();
    expect({ status: after.status, error: after.body?.error }).toEqual({ status: 403, error: 'User shop not found.' });
  });

  it('GUARD-03: revoking a member rejects their refresh token', async () => {
    const shop = await seedShop();
    const s = await realSession(shop, 'operator');
    const revoke = await request(app).delete(`/api/v1/members/${shop.users.operator}`).set('Authorization', ownerBearer(shop));
    expect(revoke.status).toBe(200);
    const refresh = await request(app).post('/api/v1/auth/refresh_token').set('X-Forwarded-For', ip())
      .set('Cookie', `refreshToken=${s.refreshToken}`);
    expect([401, 403]).toContain(refresh.status);
    expect(refresh.body?.accessToken ?? refresh.body?.token ?? null).toBeNull();
    expect(((refresh.headers['set-cookie'] ?? []) as string[]).filter(c => /^refreshToken=[^;]+/.test(c))).toHaveLength(0);
  });

  it('GUARD-02 (T-18′): a role downgrade takes effect on the next request (AUTH-ADMISSION-01)', async () => {
    const shop = await seedShop();
    const s = await realSession(shop, 'admin');
    const probe = () => request(app).get('/api/v1/members').set('Authorization', `Bearer ${s.accessToken}`);
    expect((await probe()).status).toBe(200);
    const downgrade = await request(app).patch(`/api/v1/members/${shop.users.admin}/role`)
      .set('Authorization', ownerBearer(shop)).send({ role: 'operator' });
    expect(downgrade.status).toBe(200);
    const after = await probe();
    expect({ status: after.status, body: after.body })
      .toEqual({ status: 403, body: { error: 'ACTION_FORBIDDEN', action: 'members:read', current: ['operator'] } });
  });

  it('GUARD-04 (T-18b): a role-level permission reduction is enforced on the next request', async () => {
    const shop = await seedShop();
    const s = await realSession(shop, 'admin');
    const probe = () => request(app).get('/api/v1/members').set('Authorization', `Bearer ${s.accessToken}`);
    expect((await probe()).status).toBe(200);
    const reduce = await request(app).patch('/api/v1/settings/permissions').set('Authorization', ownerBearer(shop))
      .send({ updates: [{ action: 'members:read', role: 'admin', granted: false }] });
    expect(reduce.status).toBe(200);
    const after = await probe();
    expect({ status: after.status, error: after.body?.error }).toEqual({ status: 403, error: 'ACTION_FORBIDDEN' });
  });
});

describe('D — cutover boundary across deployment (SF-L2-SHOPIFY-LAUNCH-IDENTITY-001)', () => {
  it('pre-deploy runtime code cannot issue or refresh a founder session once the migration has run', async () => {
    const shop = await installedShop();
    await expect(preCutoverRefreshWrite(shop.shopId, shop.userId)).rejects.toThrow(/FOUNDER_SESSION_PROVENANCE_REQUIRED/);
    const rows = await withTenant(shop.shopId, trx => trx('refresh_tokens').where({ shop_id: shop.shopId, user_id: shop.userId }));
    expect(rows).toHaveLength(0);
  });

  it('pre-deploy runtime code keeps issuing unrelated sessions (non-owner members, non-Shopify shops)', async () => {
    const shop = await installedShop();
    const adminId = await withTenant(shop.shopId, async trx => {
      const [u] = await trx('users').insert({ shop_id: shop.shopId, email: `admin-${shop.shopId}@red.example`,
        password_hash: 'x', first_name: 'Admin' }).returning('id');
      await trx('shop_memberships').insert({ shop_id: shop.shopId, user_id: u.id, role: 'admin' });
      return Number(u.id);
    });
    await expect(preCutoverRefreshWrite(shop.shopId, adminId)).resolves.toBeDefined();
    const other = await seedShop();
    await expect(preCutoverRefreshWrite(other.shopId, other.users.owner)).resolves.toBeDefined();
  });

  it('post-deploy code always attests provenance, so founder password sessions issue and refresh normally', async () => {
    const shop = await installedShop();
    const s = await issueAuthTokens({ userId: shop.userId, shopId: shop.shopId, actorType: 'shop_user',
      shopRoles: ['owner'], scopes: [], tokenVersion: 1 });
    const row = await withTenant(shop.shopId, trx => trx('refresh_tokens')
      .where({ shop_id: shop.shopId, user_id: shop.userId }).first('auth_provider'));
    expect(row.auth_provider).toBe('password');
    expect((await refreshWith(s.refreshToken)).status).toBe(200);
  });
});

describe('E — Shopify session handoff (SF-L2-SHOPIFY-SESSION-HANDOFF-001)', () => {
  const sleepS = (s: number) => new Promise(r => setTimeout(r, s * 1000));
  const decode = (t: string) => jwt.verify(t, process.env.JWT_SECRET!) as Record<string, any>;
  const expectInvalid = (res: request.Response) => {
    expect(res.status).toBe(401);
    // SH-07: actionable recovery, no tokens.
    expect(res.body).toMatchObject({ error: 'SHOPIFY_HANDOFF_INVALID', action: 'RELAUNCH_FROM_SHOPIFY' });
    expect(res.body?.accessToken ?? null).toBeNull();
    expect(setCookies(res).filter(c => c.startsWith('refreshToken=') && !/max-age=0/i.test(c))).toHaveLength(0);
  };
  async function launchedFounder(id: number) {
    const shop = await installedShop();
    const res = await launchAs(shop.shopDomain, VERIFIED_OWNER(id));
    const handoff = handoffCookieOf(res);
    // SH-02: a verified founder callback must leave a handoff cookie to exchange.
    expect(handoff).not.toBeNull();
    return { shop, res, handoff };
  }

  it('SH-01/SH-09: the founder callback redirect carries no token and sets a secure, endpoint-scoped, short-lived handoff cookie', async () => {
    const { res, handoff } = await launchedFounder(9701);
    expect(res.status).toBe(302);
    expectTokenlessRedirect(res);
    expect(handoff).not.toBeNull();
    const attrs = handoff!.toLowerCase();
    expect(attrs).toContain('httponly');
    expect(attrs).toMatch(/samesite=(lax|strict)/);
    const maxAge = Number(/max-age=(\d+)/.exec(attrs)?.[1]);
    expect(maxAge).toBeGreaterThan(0);
    expect(maxAge).toBeLessThanOrEqual(120);
    expect(cookiePair(handoff!)).not.toMatch(JWT_SHAPE);
  });

  it('SH-02: the exchange mints exactly the verified founder session for that shop and clears the handoff', async () => {
    const { shop, handoff } = await launchedFounder(9702);
    const ex = await exchange(cookiePair(handoff!));
    expect(ex.status).toBe(200);
    expect(decode(ex.body.accessToken)).toMatchObject({ user_id: shop.userId, shop_id: shop.shopId,
      auth_provider: 'shopify', shop_roles: ['owner'] });
    expect(decode(ex.body.accessToken).verified_until).toEqual(expect.any(Number));
    const refresh = setCookies(ex).find(c => c.startsWith('refreshToken='))!;
    expect(refresh.toLowerCase()).toContain('httponly');
    expect(refresh.toLowerCase()).toContain('samesite=strict');
    expect(setCookies(ex).some(c => c.startsWith(cookiePair(handoff!).split('=')[0] + '=')
      && /max-age=0|expires=thu, 01 jan 1970/i.test(c))).toBe(true);
    expect((await prefs(ex.body.accessToken)).status).toBe(200);
  });

  it('SH-03: a replayed handoff is rejected', async () => {
    const { handoff } = await launchedFounder(9703);
    expect((await exchange(cookiePair(handoff!))).status).toBe(200);
    expectInvalid(await exchange(cookiePair(handoff!)));
  });

  it('SH-03: an expired handoff is rejected', async () => {
    const { handoff } = await launchedFounder(9704);
    const ttl = Number(process.env.SHOPIFY_HANDOFF_TTL_SECONDS);
    expect(ttl).toBeGreaterThan(0);
    await sleepS(ttl + 1);
    expectInvalid(await exchange(cookiePair(handoff!)));
  });

  it('SH-03: a tampered or absent handoff is rejected', async () => {
    const { handoff } = await launchedFounder(9705);
    const [name, value] = [cookiePair(handoff!).split('=')[0], cookiePair(handoff!).split('=').slice(1).join('=')];
    expectInvalid(await exchange(`${name}=${value.slice(0, -2)}${value.endsWith('A') ? 'BB' : 'AA'}`));
    expectInvalid(await exchange(null));
  });

  it('SH-02/SH-03: a handoff whose founder lost ownership before the exchange is rejected', async () => {
    const { shop, handoff } = await launchedFounder(9706);
    await withTenant(shop.shopId, trx => trx('shop_memberships').where({ shop_id: shop.shopId, user_id: shop.userId })
      .update({ role: 'admin' }));
    const res = await exchange(cookiePair(handoff!));
    expect([401, 403]).toContain(res.status);
    expect(res.body?.accessToken ?? null).toBeNull();
  });

  it('SH-04: stale browser credentials of another identity never select the session identity', async () => {
    const other = await seedShop();
    const stale = await realSession(other, 'owner');
    const { shop, handoff } = await launchedFounder(9707);
    const ex = await exchange(cookiePair(handoff!), { cookie: `refreshToken=${stale.refreshToken}`,
      authorization: `Bearer ${stale.accessToken}` });
    expect(ex.status).toBe(200);
    expect(decode(ex.body.accessToken)).toMatchObject({ user_id: shop.userId, shop_id: shop.shopId });
    const refresh = setCookies(ex).find(c => c.startsWith('refreshToken='))!;
    expect(cookiePair(refresh)).not.toBe(`refreshToken=${stale.refreshToken}`);
  });

  it('SH-05: a fresh install hands off a Growth-trial founder session (14-day trial) to the app root', async () => {
    const f = await firstInstall(VERIFIED_OWNER(9708));
    const landing = new URL(String(f.online.headers.location));
    expect(landing.pathname).toBe('/');
    expect(landing.searchParams.get('connect')).toBe('app_store');
    const session = await founderSessionFrom(f.online);
    expect(decode(session.token!).tier).toBe('growth');
    const sub = await withTenant(f.shopId, trx => trx('shop_subscriptions').where({ shop_id: f.shopId }).first());
    const days = (new Date(sub.trial_ends_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13);
    expect(days).toBeLessThanOrEqual(14.01);
  });

  it('SH-05: a canceled shop is handed off to the billing destination without a token', async () => {
    const shop = await installedShop();
    await withTenant(shop.shopId, trx => trx('shop_subscriptions').where({ shop_id: shop.shopId }).update({ status: 'canceled' }));
    const res = await launchAs(shop.shopDomain, VERIFIED_OWNER(9709));
    const landing = new URL(String(res.headers.location));
    expect(landing.pathname).toBe('/settings/billing');
    expect(landing.searchParams.get('billing_entry')).toBe('required');
    expect((await founderSessionFrom(res)).token).toBeTruthy();
  });

  it('SH-09: a callback completed in a different browser than the launch (login CSRF) yields no handoff', async () => {
    const shop = await installedShop();
    const { state } = await launch(shop.shopDomain);
    programProvider(shop.shopDomain, VERIFIED_OWNER(9710));
    const res = await oauthCallback(shop.shopDomain, state, { browser: 'other' });
    expectNoSession(res);
    const denied = new URL(String(res.headers.location));
    expect(denied.pathname).toBe('/login');
    expect(denied.searchParams.get('connect')).toBe('access_denied');
    expect(denied.searchParams.get('reason')).toBe('relaunch');
    expect(await founderIdentity(shop.shopId)).toHaveLength(0);
  });

  it('SH-06 guard: password sign-in sessions keep refreshing as password', async () => {
    const shop = await seedShop();
    const s = await realSession(shop, 'owner');
    const r = await refreshWith(s.refreshToken);
    expect(r.status).toBe(200);
    expect(decode(r.body.accessToken).auth_provider).toBe('password');
  });
});

describe('E2 — concurrent handoff isolation (SF-L2-SHOPIFY-SESSION-HANDOFF-001 correction)', () => {
  const decode = (t: string) => jwt.verify(t, process.env.JWT_SECRET!) as Record<string, any>;
  async function founderHandoff(id: number) {
    const shop = await installedShop();
    const res = await launchAs(shop.shopDomain, VERIFIED_OWNER(id));
    const cookie = handoffCookieOf(res);
    expect(cookie).not.toBeNull();
    return { shop, res, pair: cookiePair(cookie!), handoffId: handoffIdOf(cookiePair(cookie!))! };
  }

  it('the redirect carries only a non-secret correlation id naming its own cookie', async () => {
    const a = await founderHandoff(9801);
    const landing = new URL(String(a.res.headers.location));
    expect(landing.searchParams.get('handoff')).toMatch(/^[0-9a-f]{32}$/);
    expect(landing.searchParams.get('handoff')).toBe(a.handoffId);
    expect(a.pair.split('=').slice(1).join('=')).not.toContain(a.handoffId);
  });

  it('two concurrent handoffs in one browser coexist and each exchanges only its own founder session', async () => {
    const a = await founderHandoff(9802);
    const b = await founderHandoff(9803);
    expect(a.handoffId).not.toBe(b.handoffId);
    const both = `${a.pair}; ${b.pair}`;
    const exA = await exchange(null, { cookie: both, handoff: a.handoffId });
    const exB = await exchange(null, { cookie: both, handoff: b.handoffId });
    expect([exA.status, exB.status]).toEqual([200, 200]);
    expect(decode(exA.body.accessToken)).toMatchObject({ user_id: a.shop.userId, shop_id: a.shop.shopId });
    expect(decode(exB.body.accessToken)).toMatchObject({ user_id: b.shop.userId, shop_id: b.shop.shopId });
  });

  it('a correlation id never authorizes alone, and a mismatched secret is rejected without consuming either handoff', async () => {
    const a = await founderHandoff(9804);
    const b = await founderHandoff(9805);
    const bSecret = b.pair.split('=').slice(1).join('=');
    const idAlone = await exchange(null, { handoff: a.handoffId });
    expect(idAlone.status).toBe(401);
    const crossed = await exchange(null, { cookie: `shopifyHandoff_${a.handoffId}=${bSecret}`, handoff: a.handoffId });
    expect(crossed.status).toBe(401);
    expect(crossed.body?.accessToken ?? null).toBeNull();
    expect((await exchange(a.pair)).status).toBe(200);
    expect((await exchange(b.pair)).status).toBe(200);
  });
});

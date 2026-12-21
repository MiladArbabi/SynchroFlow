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
import knexFactory from 'knex';
import { ERASURE_RETAINED_PROTECTED } from '../../apps/backend/migrations/20261222120000_0266_shopify_customer_redaction';
import { handleAppUninstalled } from 'api-src/api/shopify/handlers/handleAppUninstalled';
import { closeShopifyReconnectExecutor } from 'api-src/services/shopify/shopifyReconnectExecutor.db';
import { issueAuthTokens } from 'api-src/api/auth/token.service';
import { issueTestToken } from '../unit/helpers/auth';
import 'api-src/api/shopify/shopify.webhook';

jest.setTimeout(60_000);

const app = createApp();
const adminDb = knexFactory({ client: 'pg', pool: { min: 0, max: 3 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD,
} });
async function erasedTenantResiduals(shopId: number) {
  const { rows } = await adminDb.raw(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'shop_id' AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p')`);
  const excluded = ['shops', 'users', 'shopify_app_installations', 'shopify_admin_credentials', 'integrations',
    'shopify_privacy_requests', 'shopify_privacy_installation_markers', 'shopify_privacy_shop_erasures', ...ERASURE_RETAINED_PROTECTED];
  const found: string[] = [];
  for (const { relname } of rows as Array<{ relname: string }>) {
    if (excluded.includes(relname)) continue;
    const result = await adminDb.raw('SELECT count(*)::int AS n FROM public.?? WHERE shop_id::text = ?', [relname, String(shopId)]);
    if (result.rows[0].n > 0) found.push(relname);
  }
  return found;
}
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
  await adminDb.destroy();
});

// ───────────────────────── Shopify harness ─────────────────────────

type AssociatedUser = { id: number; account_owner: boolean; collaborator: boolean; email_verified: boolean };

function programProvider(shopDomain: string, user?: AssociatedUser, profile: Record<string, unknown> = {}) {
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
            email: `staff-${user.id}@red.example`, locale: 'en', ...profile },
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


async function freshFounder(profile: Record<string, unknown> = {}) {
  const domain = `profile-${crypto.randomBytes(6).toString('hex')}.myshopify.com`;
  const start = await launch(domain);
  const founder = await ghostOwner(domain);
  programProvider(domain);
  const offline = await oauthCallback(domain, start.state);
  expect(offline.status).toBe(302);
  const onlineState = new URL(String(offline.headers.location)).searchParams.get('state');
  expect(onlineState).toBeTruthy();
  programProvider(domain, VERIFIED_OWNER(9101), profile);
  const completed = await oauthCallback(domain, onlineState!);
  const session = await founderSessionFrom(completed);
  expect(session.token).toBeTruthy();
  return { domain, ...founder, token: session.token! };
}

async function memberList(token: string) {
  return request(app).get('/api/v1/members').set('Authorization', `Bearer ${token}`);
}

it('GH-1381 fresh verified founder projects name and email while preserving internal login identity and store name', async () => {
  const founder = await freshFounder();
  const claims = jwt.verify(founder.token, process.env.JWT_SECRET!) as jwt.JwtPayload;
  expect(claims).toMatchObject({
    user_id: founder.userId, shop_id: founder.shopId, auth_provider: 'shopify',
    email: `shopify-install+${founder.domain}@lasyncro.internal`,
    display_first_name: 'Staff', display_last_name: 'Member', display_email: 'staff-9101@red.example',
  });
  const list = await memberList(founder.token);
  expect(list.status).toBe(200);
  const member = list.body.members.find((m: { user_id: number }) => m.user_id === founder.userId);
  expect(member).toMatchObject({ first_name: 'Staff', last_name: 'Member', email: 'staff-9101@red.example' });
  const state = await withTenant(founder.shopId, async trx => ({
    user: await trx('users').where({ id: founder.userId }).first('email'),
    shop: await trx('shops').where({ id: founder.shopId }).first('name'),
  }));
  expect(state.user.email).toBe(`shopify-install+${founder.domain}@lasyncro.internal`);
  expect(state.shop.name).toBe('Identity RED Store');
});

it('GH-1381 preserves synthetic authentication identity through installation', async () => {
  const founder = await freshFounder();
  const user = await withTenant(founder.shopId, trx => trx('users').where({ id: founder.userId }).first('email'));
  expect(user.email).toBe(`shopify-install+${founder.domain}@lasyncro.internal`);
});

it('GH-1381 projects the Shopify store name from the existing offline acquisition', async () => {
  const founder = await freshFounder();
  const shop = await withTenant(founder.shopId, trx => trx('shops').where({ id: founder.shopId }).first('name'));
  expect(shop.name).toBe('Identity RED Store');
});

it('GH-1381 keeps another tenant outside the founder member list and detail', async () => {
  const a = await freshFounder();
  const b = await freshFounder();
  const list = await memberList(a.token);
  expect(list.status).toBe(200);
  expect(list.body.members.some((m: { user_id: number }) => m.user_id === b.userId)).toBe(false);
  const other = await request(app).get(`/api/v1/members/${b.userId}`).set('Authorization', `Bearer ${a.token}`);
  expect(other.status).toBe(404);
});

it('GH-1381 returning founder refreshes presentation and cannot see another tenant', async () => {
  const a = await freshFounder();
  const b = await freshFounder();
  const launchAgain = await launch(a.domain);
  programProvider(a.domain, VERIFIED_OWNER(9101), { first_name: 'Updated', last_name: 'Founder', email: 'updated@example.test' });
  const session = await founderSessionFrom(await oauthCallback(a.domain, launchAgain.state));
  expect(session.token).toBeTruthy();
  const list = await memberList(session.token!);
  expect(list.status).toBe(200);
  expect(list.body.members.find((m: { user_id: number }) => m.user_id === a.userId))
    .toMatchObject({ first_name: 'Updated', last_name: 'Founder', email: 'updated@example.test' });
  expect(list.body.members.some((m: { user_id: number }) => m.user_id === b.userId)).toBe(false);
  const other = await request(app).get(`/api/v1/members/${b.userId}`).set('Authorization', `Bearer ${session.token}`);
  expect(other.status).toBe(404);
});

it('GH-1381 missing Shopify display values do not expose synthetic identity to team members', async () => {
  const founder = await freshFounder({ first_name: null, last_name: null, email: null });
  const list = await memberList(founder.token);
  expect(list.status).toBe(200);
  const member = list.body.members.find((m: { user_id: number }) => m.user_id === founder.userId);
  expect(JSON.stringify(member)).not.toContain('shopify-install+');
  expect(JSON.stringify(member)).not.toContain('@lasyncro.internal');
  expect(JSON.stringify(member)).not.toContain(`owner+${founder.domain}@red.example`);
});


it('GH-1381 missing values on a verified return preserve the last verified presentation', async () => {
  const founder = await freshFounder();
  const again = await launch(founder.domain);
  programProvider(founder.domain, VERIFIED_OWNER(9101), { first_name: null, last_name: null, email: null });
  const session = await founderSessionFrom(await oauthCallback(founder.domain, again.state));
  expect(session.token).toBeTruthy();
  const list = await memberList(session.token!);
  const member = list.body.members.find((m: { user_id: number }) => m.user_id === founder.userId);
  expect(member).toMatchObject({ first_name: 'Staff', last_name: 'Member', email: 'staff-9101@red.example' });
});

it('GH-1381 erases founder presentation for the fenced tenant and preserves another tenant', async () => {
  const a = await freshFounder();
  const b = await freshFounder();
  const aBefore = await memberList(a.token);
  expect(aBefore.body.members.find((m: { user_id: number }) => m.user_id === a.userId))
    .toMatchObject({ first_name: 'Staff', email: 'staff-9101@red.example' });
  const bBefore = await memberList(b.token);
  await withTenant(a.shopId, trx => handleAppUninstalled(a.shopId, trx));
  const payload = JSON.stringify({ shop_id: Number(shopGid(a.domain).split('/').pop()), shop_domain: a.domain });
  const webhook = await request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json').set('X-Shopify-Topic', 'shop/redact')
    .set('X-Shopify-Shop-Domain', a.domain).set('X-Shopify-Webhook-Id', crypto.randomUUID())
    .set('X-Shopify-Triggered-At', new Date().toISOString())
    .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', process.env.SHOPIFY_WEBHOOK_SECRET!).update(payload).digest('base64'))
    .send(payload);
  expect(webhook.status).toBe(200);
  const erased = await withTenant(a.shopId, async trx => ({
    user: await trx('users').where({ id: a.userId }).first('id'),
    founder: await trx('shop_founder_identity').where({ shop_id: a.shopId }).first('founder_user_id'),
    receipt: await trx('shopify_privacy_requests').where({ shop_id: a.shopId, topic: 'shop/redact' }).first('db_redacted_at'),
  }));
  expect(erased.receipt?.db_redacted_at).toBeTruthy();
  expect(erased.user).toBeUndefined();
  expect(erased.founder).toBeUndefined();
  expect(await erasedTenantResiduals(a.shopId)).toEqual([]);
  const bAfter = await memberList(b.token);
  expect(bAfter.status).toBe(200);
  expect(bAfter.body.members).toEqual(bBefore.body.members);
});

it('GH-1381 erases shop-scoped founder presentation while preserving a shared user and another shop', async () => {
  const a = await freshFounder();
  const b = await freshFounder();
  await adminDb('shop_memberships').insert({ shop_id: b.shopId, user_id: a.userId, role: 'operator' });
  await withTenant(a.shopId, trx => handleAppUninstalled(a.shopId, trx));
  const payload = JSON.stringify({ shop_id: Number(shopGid(a.domain).split('/').pop()), shop_domain: a.domain });
  const response = await request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json').set('X-Shopify-Topic', 'shop/redact')
    .set('X-Shopify-Shop-Domain', a.domain).set('X-Shopify-Webhook-Id', crypto.randomUUID())
    .set('X-Shopify-Triggered-At', new Date().toISOString())
    .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', process.env.SHOPIFY_WEBHOOK_SECRET!).update(payload).digest('base64'))
    .send(payload);
  expect(response.status).toBe(200);
  const receipt = await adminDb('shopify_privacy_requests').where({ shop_id: a.shopId, topic: 'shop/redact' }).first('db_redacted_at');
  expect(receipt?.db_redacted_at).toBeTruthy();
  expect(await adminDb('shop_founder_identity').where({ shop_id: a.shopId }).first()).toBeUndefined();
  expect(await adminDb('users').where({ id: a.userId }).first('id')).toBeDefined();
  expect(await adminDb('shop_memberships').where({ shop_id: b.shopId, user_id: a.userId }).first('id')).toBeDefined();
  expect(await adminDb('shop_founder_identity').where({ shop_id: b.shopId, founder_user_id: b.userId }).first('founder_user_id')).toBeDefined();
});

it('GH-1381 old-epoch erasure cannot remove a reinstalled founder profile', async () => {
  const a = await freshFounder();
  const installation = await withTenant(a.shopId, trx => trx('shopify_app_installations').where({ shop_id: a.shopId }).first('id'));
  await withTenant(a.shopId, trx => handleAppUninstalled(a.shopId, trx));
  const [receipt] = await withTenant(a.shopId, trx => trx('shopify_privacy_requests').insert({
    shop_id: a.shopId, shop_domain: a.domain, event_id: crypto.randomUUID(), topic: 'shop/redact',
    installation_id: installation.id, installation_epoch: 0,
    shopify_triggered_at: new Date(Date.now() - 60_000), payload_sha256: crypto.randomBytes(32).toString('hex'), status: 'PENDING',
  }).returning('id'));
  await adminDb('shopify_app_installations').where({ id: installation.id }).update({ uninstalled_at: null });
  await adminDb.raw(`INSERT INTO domain_events (shop_id, event_type, event_payload, event_time, event_version, external_event_id)
    VALUES (?, 'integration/sync_dispatch_requested', jsonb_build_object('installation_id', ?::integer, 'source', 'reconnect'),
      clock_timestamp(), 1, ?)`, [a.shopId, installation.id, `profile-reinstall-${crypto.randomUUID()}`]);
  const before = await withTenant(a.shopId, trx => trx('shop_founder_identity').where({ shop_id: a.shopId })
    .first('display_first_name', 'display_last_name', 'display_email'));
  const { executeShopRedaction } = await import('api-src/api/shopify/shopifyPrivacy.service');
  await executeShopRedaction(a.shopId, String(receipt.id));
  expect(await adminDb('shopify_privacy_requests').where({ id: receipt.id }).first())
    .toMatchObject({ status: 'ESCALATED', error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS', db_redacted_at: null });
  const after = await withTenant(a.shopId, trx => trx('shop_founder_identity').where({ shop_id: a.shopId })
    .first('display_first_name', 'display_last_name', 'display_email'));
  expect(after).toEqual(before);
});

it('GH-1381 migration is recorded, preserves privacy fencing and refuses a data-losing rollback', async () => {
  const founder = await freshFounder();
  const migration = await import('../../apps/backend/migrations/20270104120000_0280_founder_presentation');
  const recorded = await adminDb('knex_migrations').where('name', 'like', '%20270104120000_0280_founder_presentation%').first('name');
  expect(recorded).toBeDefined();
  await expect(migration.down(adminDb)).rejects.toThrow('FOUNDER_PRESENTATION_DOWN_WOULD_ERASE_DATA');
  const preserved = await withTenant(founder.shopId, trx => trx('shop_founder_identity')
    .where({ shop_id: founder.shopId }).first('display_first_name', 'display_email'));
  expect(preserved).toMatchObject({ display_first_name: 'Staff', display_email: 'staff-9101@red.example' });
});

it('GH-1381 uses the same founder name in Team and warehouse assignment rosters', async () => {
  const founder = await freshFounder();
  for (const path of ['/api/v1/operators/team', '/api/v1/operators/recount-assignees', '/api/v1/operators/receive-assignees']) {
    const response = await request(app).get(path).set('Authorization', `Bearer ${founder.token}`);
    expect(response.status).toBe(200);
    expect(response.body.operators.find((m: { user_id: number }) => m.user_id === founder.userId))
      .toMatchObject({ first_name: 'Staff', last_name: 'Member' });
  }
});

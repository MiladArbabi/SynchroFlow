/**
 * SHOP-REVIEW-OAUTH-REGRESSION-162 — Slice 162B.
 *
 * Provider-mocked, disposable-DB integration coverage for the CURRENT Shopify
 * OAuth callback / token-exchange path (`handleOAuthCallback`,
 * GET /api/v1/integrations/oauth/callback/:platform).
 *
 * Historical note: session-based callback unit tests
 * (tests/unit/api/integration.controller*.test.ts) were deleted at 1d32f58c and
 * targeted a pre-refactor, session-CSRF, pre-canonical-scope controller with no
 * DB-backed `integration_oauth_states`, no `shopify_app_installations` single
 * source of truth, and no `integration/sync_requested` emission. This slice does
 * NOT resurrect them — it drives the rewritten stateless DB-backed callback
 * through the real Express app against a disposable synchroflow_test_* database,
 * with only the Shopify network boundary mocked.
 *
 * Anti-duplication:
 *  - the `integrations` row is NEVER hand-inserted — it is created by the real
 *    callback;
 *  - WMS provisioning idempotency is owned by FRESH-INSTALL-03 and not re-asserted;
 *  - the pure scope-normalizer matrix is owned by Slice 162A and not repeated —
 *    only the callback's wiring/fail-closed behaviour around it is exercised.
 *
 * User states protected: S1 (REVIEWER_FRESH), S3 (PRE_OAUTH_FT_MINUS_ONE),
 * S6 (RECONNECT_REINSTALL).
 */

// --- Shopify network boundary: axios is mocked at module scope. Every expected
//     axios.post is configured per-test; any other URL rejects so no provider
//     HTTP call can silently escape to the network. ---
jest.mock('axios', () => {
  const post = jest.fn();
  const get = jest.fn();
  const inst: Record<string, unknown> = {
    post,
    get,
    request: jest.fn(),
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
    defaults: { headers: { common: {} } },
  };
  const callable = jest.fn();
  Object.assign(callable, inst, {
    create: jest.fn(() => inst),
    // Real axios sets `isAxiosError: true` on its errors; `safeProviderError`
    // in the controller narrows on this. Keep the mock's predicate faithful.
    isAxiosError: (p: unknown) =>
      !!(p && typeof p === 'object' && (p as { isAxiosError?: unknown }).isAxiosError === true),
  });
  return { __esModule: true, default: callable };
});

// Deterministic permission cache; canonical DB grants and policy remain real.
const mockOAuthPermissionCache = new Map<string, string>();
jest.mock('@lasyncro/backend-core/services/redis.client.js', () => ({
  getRedisClient: () => ({
    get: async (key: string) => mockOAuthPermissionCache.get(key) ?? null,
    set: async (key: string, value: string) => {
      mockOAuthPermissionCache.set(key, value);
      return 'OK';
    },
    del: async (key: string) => Number(mockOAuthPermissionCache.delete(key)),
  }),
}));

import crypto from 'crypto';
import { isDeepStrictEqual } from 'util';
import pg from 'pg';
import request from 'supertest';
import axios from 'axios';
import { createApp } from 'api-src/bootstrap/express';
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { SHOPIFY_REQUIRED_SCOPES } from 'api-src/services/shopify/shopifyScopes';
import { decrypt } from 'api-src/security/encryption.service';
import { invalidatePermissionCache, isActionAllowed } from 'api-src/services/permissions/permissionCache.service';
import { closeShopifyReconnectExecutor } from 'api-src/services/shopify/shopifyReconnectExecutor.db';
import {
  resolveShopifyAdminCredential,
  settleShopifyAdminCredentialRotation,
} from 'api-src/services/shopify/shopifyAdminCredentialLifecycle.service';
import { EntitlementsService } from '@lasyncro/backend-core/services/entitlements.service.js';
import { processShopifyUninstallVerificationOnce } from 'api-src/workers/shopifyUninstallVerification.worker';
import 'api-src/api/shopify/shopify.webhook';
import { issueTestToken } from '../unit/helpers/auth';

const app = createApp();

const axiosPost = (axios as unknown as { post: jest.Mock }).post;
const axiosGet = (axios as unknown as { get: jest.Mock }).get;

const TOKEN_URL_FRAGMENT = '/admin/oauth/access_token';
const GRAPHQL_URL_FRAGMENT = '/graphql.json';

// Partner billing uses fetch; keep the resolver and persistence real.
const PARTNER_GRAPHQL_URL = 'https://partners.shopify.com/123/api/2026-07/graphql.json';
const realFetch = global.fetch;
let billingFetch: jest.Mock;
const fixtureShops = new Map<string, number>();
// SF-L2-SHOPIFY-WEBHOOK-RELIABILITY-001 WR-04: canonical Admin API version (shopify.app.toml).
const adminUrl = (domain: string) => `https://${domain}/admin/api/2026-04/graphql.json`;
let rejectAdminForShop: number | undefined;
let adminObservations: { url: string; canonicalAccess: boolean }[];
let savedAppBaseUrl: string | undefined;

/** The effective normalized 10-scope grant the callback must persist. */
const EFFECTIVE_SCOPES_SORTED = [...SHOPIFY_REQUIRED_SCOPES].sort().join(',');
const FULL_GRANT_STRING = [...SHOPIFY_REQUIRED_SCOPES].join(',');
const GRANT_WITHOUT_READ_LOCATIONS = SHOPIFY_REQUIRED_SCOPES.filter(
  (s) => s !== 'read_locations',
).join(',');

const SHOP_GID = 'gid://shopify/Shop/999001';

// Slice 162C redaction sentinels — must never surface in any captured log.
const SENTINEL_CLIENT_SECRET = 'SENTINEL_CLIENT_SECRET_162C';
const SENTINEL_OAUTH_CODE = 'SENTINEL_OAUTH_CODE_162C';
const SENTINEL_ADMIN_TOKEN = 'SENTINEL_ADMIN_TOKEN_162C';

/** Canonicalise captured console.* arguments to a single searchable string. */
function stringifyArg(a: unknown): string {
  if (typeof a === 'string') return a;
  if (a instanceof Error) return `${a.name}: ${a.message}\n${a.stack ?? ''}`;
  try {
    return JSON.stringify(a);
  } catch {
    return String(a);
  }
}
function canonicaliseCalls(calls: unknown[][]): string {
  return calls.map((args) => args.map(stringifyArg).join(' ')).join('\n');
}

/**
 * Program axios.post for one callback invocation.
 *  - `token`   : resolve/reject the `/admin/oauth/access_token` call
 *  - `graphql` : resolve/reject the `/graphql.json` identity lookup (optional —
 *                only reached when a token is returned)
 * Any other URL rejects with a network-escape guard.
 */
function programAxios(plan: {
  token?: { resolve?: unknown; reject?: unknown };
  graphql?: { resolve?: unknown; reject?: unknown };
}) {
  axiosPost.mockReset();
  axiosGet.mockReset();
  axiosPost.mockImplementation(async (url: unknown) => {
    if (typeof url === 'string' && url.includes(TOKEN_URL_FRAGMENT)) {
      if (plan.token?.reject !== undefined) throw plan.token.reject;
      if (plan.token) return plan.token.resolve;
      throw new Error(`UNMOCKED_TOKEN_CALL:${url}`);
    }
    if (typeof url === 'string' && url.includes(GRAPHQL_URL_FRAGMENT)) {
      if (plan.graphql?.reject !== undefined) throw plan.graphql.reject;
      if (plan.graphql) return plan.graphql.resolve;
      throw new Error(`UNMOCKED_GRAPHQL_CALL:${url}`);
    }
    throw new Error(`PROVIDER_NETWORK_ESCAPE_BLOCKED:${String(url)}`);
  });
}

const ROTATING_TOKEN_DEFAULTS = {
  refresh_token: 'fake-shopify-refresh-token-default',
  expires_in: 86400,
  refresh_token_expires_in: 2592000,
};

function tokenOk(
  accessToken: string,
  scope: string,
  refreshToken = ROTATING_TOKEN_DEFAULTS.refresh_token,
) {
  return {
    resolve: {
      data: {
        ...ROTATING_TOKEN_DEFAULTS,
        access_token: accessToken,
        refresh_token: refreshToken,
        scope,
      },
    },
  };
}
function graphqlOk(shopDomain: string) {
  return {
    resolve: {
      data: {
        data: {
          shop: {
            id: SHOP_GID,
            currencyCode: 'USD',
            name: 'Provider Mocked Store',
            // Distinct per shop — real stores have distinct contact emails; a
            // shared value would collide on users_email_unique during the
            // (non-fatal) ghost-identity backfill.
            contactEmail: `owner+${shopDomain}@provider-mocked.example`,
            ianaTimezone: 'UTC',
          },
        },
      },
    },
  };
}

/** Fresh HMAC install — the established installFreshShop pattern (S3). */
async function installFreshShop(shopDomain: string) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const params = { shop: shopDomain, timestamp };
  const message = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key as keyof typeof params]}`)
    .join('&');
  const hmac = crypto
    .createHmac('sha256', process.env.SHOPIFY_API_SECRET!)
    .update(message)
    .digest('hex');

  const install = await request(app)
    .get('/api/v1/integrations/shopify/install')
    .query({ ...params, hmac })
    .redirects(0);

  expect(install.status).toBe(302);

  const ghostEmail = `shopify-install+${shopDomain}@lasyncro.internal`;
  const ghostLookup = await systemQuery(
    db.raw('SELECT public.resolve_auth_user_by_email(?) AS value', [ghostEmail]),
  );
  const ghostUser = ghostLookup.rows?.[0]?.value;
  expect(ghostUser).toBeTruthy();

  fixtureShops.set(adminUrl(shopDomain), ghostUser.shop_id as number);
  return {
    shopId: ghostUser.shop_id as number,
    userId: ghostUser.id as number,
    shopDomain,
  };
}

async function readOAuthState(userId: number): Promise<string> {
  const row = await systemQuery(
    db('integration_oauth_states')
      .where({ user_id: userId, platform: 'shopify' })
      .orderBy('id', 'desc')
      .first(),
  );
  const state = (row as { state?: string } | undefined)?.state;
  expect(typeof state).toBe('string');
  return state as string;
}

async function seedOAuthState(input: {
  userId: number;
  shopDomain: string;
  state: string;
  installSource?: 'app_store' | 'reconnect';
}) {
  await systemQuery(
    db('integration_oauth_states').insert({
      user_id: input.userId,
      platform: 'shopify',
      state: input.state,
      shop_domain: input.shopDomain,
      install_source: input.installSource ?? 'app_store',
      expires_at: new Date(Date.now() + 10 * 60 * 1000),
    }),
  );
}

function callback(query: Record<string, string>) {
  return request(app)
    .get('/api/v1/integrations/oauth/callback/shopify')
    .query(d07SignedQuery({ timestamp: String(Math.floor(Date.now() / 1000)), ...query }))
    .redirects(0);
}

// D07 rejection fixtures remain separate from the signed legacy callback helper.
// Shopify OAuth canonicalization: omit hmac, sort decoded scalar parameters,
// join key=value pairs with &, then HMAC-SHA256 with the app secret.
// https://shopify.dev/docs/apps/build/authentication-authorization/authenticate-standalone-apps
function d07SignedQuery(params: Record<string, string>): Record<string, string> {
  const message = Object.keys(params).filter(key => key !== 'hmac').sort()
    .map(key => `${key}=${params[key]}`).join('&');
  return { ...params, hmac: crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!)
    .update(message).digest('hex') };
}

let d07Client = 0;
function d07Callback(query: Record<string, string> | string) {
  // Isolate the callback's 20/minute IP budget from legacy cases. Keep the real
  // rate limiter enabled; no security middleware or controller is mocked.
  return request(app).get('/api/v1/integrations/oauth/callback/shopify')
    .set('X-Forwarded-For', `192.0.2.${++d07Client}`)
    .query(query).redirects(0)
    .timeout({ response: 5_000, deadline: 10_000 });
}

async function d07Authority(shopId: number) {
  return withTenant(shopId, async trx => ({
    integrations: await trx('integrations').where({ shop_id: shopId, platform: 'shopify' })
      .select('id', 'platform_shop_name').orderBy('id'),
    installations: await trx('shopify_app_installations').where({ shop_id: shopId })
      .select('id', 'shop_domain', 'shop_gid', 'scopes', 'uninstalled_at').orderBy('id'),
    credentials: await trx('shopify_admin_credentials').where({ shop_id: shopId })
      .select('id', 'installation_id', 'access_token_encrypted', 'refresh_token_encrypted',
        'access_expires_at', 'refresh_expires_at', 'granted_scopes', 'credential_state',
        'credential_generation', 'rejected_generation', 'rotation_lease_token',
        'rotation_lease_expires_at', 'rotation_started_at')
      .orderBy('id'),
  }));
}

async function setCurrentCredentialRejection(fixture: Awaited<ReturnType<typeof d07Fixture>>) {
  const now = new Date();
  await withTenant(fixture.shopId, trx => trx('shopify_admin_credentials')
    .where({ shop_id: fixture.shopId }).update({ access_expires_at: new Date(now.getTime() - 1_000) }));
  const claim = await resolveShopifyAdminCredential({ shopId: fixture.shopId, now });
  if (claim.kind !== 'ROTATION_CLAIMED') throw new Error('OAUTH_REJECTION_FIXTURE_CLAIM_FAILED');
  await settleShopifyAdminCredentialRotation({ shopId: fixture.shopId,
    installationId: claim.installationId, generation: claim.generation,
    leaseToken: claim.leaseToken, now, outcome: { kind: 'PROVIDER_REJECTED' } });
}

async function oauthStateCount(shopDomain: string): Promise<number> {
  const row = await systemQuery(db('integration_oauth_states')
    .where({ platform: 'shopify', shop_domain: shopDomain })
    .count('* as count').first());
  return Number((row as { count?: string } | undefined)?.count ?? 0);
}

async function d07Fixture() {
  const shopDomain = `oauth-d07-${crypto.randomBytes(8).toString('hex')}.myshopify.com`;
  const fixture = await installFreshShop(shopDomain);
  const state = await readOAuthState(fixture.userId);
  const query = d07SignedQuery({ code: 'd07-synthetic-code', state, shop: shopDomain,
    timestamp: String(Math.floor(Date.now() / 1000)) });
  return { ...fixture, state, query };
}


// SF-L2-SHOPIFY-LAUNCH-IDENTITY-001: the offline grant never issues a session; an
// App Store install continues to the per-user grant, which authenticates the founder.
function expectPerUserHandoff(res: { headers: Record<string, any>; body?: any }, shopDomain: string) {
  const location = new URL(String(res.headers.location));
  expect(location.origin).toBe(`https://${shopDomain}`);
  expect(location.pathname).toBe('/admin/oauth/authorize');
  expect(location.searchParams.getAll('grant_options[]')).toEqual(['per-user']);
  expect(location.searchParams.get('token')).toBeNull();
  expect(res.body?.token ?? res.body?.accessToken ?? null).toBeNull();
  expect(((res.headers['set-cookie'] ?? []) as string[]).filter(c => c.startsWith('refreshToken='))).toHaveLength(0);
}

function d07SessionEffects(res: request.Response) {
  const location = new URL(String(res.headers.location ?? '/'), 'https://d07.invalid');
  return {
    redirectToken: location.searchParams.get('token'),
    bodyToken: res.body?.token ?? res.body?.accessToken ?? res.body?.access_token ?? null,
    refreshCookies: (res.headers['set-cookie'] ?? []).filter((cookie: string) =>
      cookie.startsWith('refreshToken=')),
  };
}

async function d07Reject(fixture: Awaited<ReturnType<typeof d07Fixture>>,
  query: Record<string, string> | string) {
  const beforeState = await systemQuery(db('integration_oauth_states')
    .where({ platform: 'shopify', state: fixture.state }).select('*'));
  expect(beforeState).toHaveLength(1);
  const beforeAuthority = await d07Authority(fixture.shopId);
  // A valid mocked grant ensures a missing trust gate cannot look rejected merely
  // because the provider mock failed. All provider boundaries stay synthetic.
  programAxios({ token: tokenOk('d07-unauthorized-access', FULL_GRANT_STRING),
    graphql: graphqlOk(fixture.shopDomain) });
  const billingCallsBefore = billingFetch.mock.calls.length;
  const res = await d07Callback(query);
  const afterState = await systemQuery(db('integration_oauth_states')
    .where({ platform: 'shopify', state: fixture.state }).select('*'));
  const afterAuthority = await d07Authority(fixture.shopId);
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(res.status).toBeLessThan(500);
  expect(res.status).not.toBe(429);
  // Compare complete authority in memory; never print credential material on failure.
  expect(isDeepStrictEqual(afterState, beforeState)).toBe(true);
  expect(isDeepStrictEqual(afterAuthority.integrations, beforeAuthority.integrations)).toBe(true);
  expect(isDeepStrictEqual(afterAuthority.installations, beforeAuthority.installations)).toBe(true);
  expect(isDeepStrictEqual(afterAuthority.credentials, beforeAuthority.credentials)).toBe(true);
  expect(axiosPost.mock.calls.length).toBe(0);
  expect(axiosGet.mock.calls.length).toBe(0);
  expect(billingFetch.mock.calls.length).toBe(billingCallsBefore);
  const session = d07SessionEffects(res);
  expect(session.redirectToken === null).toBe(true);
  expect(session.bodyToken === null).toBe(true);
  expect(session.refreshCookies.length).toBe(0);
}

async function d07RejectHostname(fixture: Awaited<ReturnType<typeof d07Fixture>>,
  shopDomain: string) {
  // Match the signed query and persisted domain so shop-identity equality alone
  // cannot satisfy the strict-hostname contract. Reuse the real installed user's
  // membership; only the pending OAuth state's domain is intentionally invalid.
  const state = `d07-host-${crypto.randomBytes(8).toString('hex')}`;
  await seedOAuthState({ userId: fixture.userId, shopDomain, state });
  await d07Reject({ ...fixture, state }, d07SignedQuery({ ...fixture.query,
    state, shop: shopDomain }));
  expect(await oauthStateRows(fixture.state)).toBe(1);
}

/** Fixture-scoped counts. */
async function counts(shopId: number) {
  const one = async (
    table: string,
    where: Record<string, unknown> = { shop_id: shopId },
  ) => {
    const row = await withTenant(shopId, (trx) =>
      trx(table).where(where).count<{ count: string }>('* as count').first(),
    );
    return Number(row?.count ?? 0);
  };
  return {
    shops: await one('shops', { id: shopId }),
    integrationsShopify: await one('integrations', {
      shop_id: shopId,
      platform: 'shopify',
    }),
    installations: await one('shopify_app_installations'),
    warehouses: await one('warehouses'),
    warehouseLocations: await one('warehouse_locations'),
    binLocations: await one('warehouse_locations', {
      shop_id: shopId,
      type: 'bin',
    }),
    products: await one('products'),
    variants: await one('variants'),
    orders: await one('orders'),
    customers: await one('customers'),
  };
}

async function oauthStateRows(state: string) {
  const rows = (await systemQuery(
    db('integration_oauth_states').where({ platform: 'shopify', state }),
  )) as unknown[];
  return rows.length;
}

async function firstWarehouseLocation(shopId: number) {
  return withTenant(shopId, (trx) =>
    trx('warehouse_locations').where({ shop_id: shopId }).first(),
  );
}

async function syncRequestedEvents(shopId: number) {
  return withTenant(shopId, (trx) =>
    trx('domain_events')
      .where({ shop_id: shopId, event_type: 'integration/sync_requested' })
      .select('id', 'event_payload')
      .orderBy('id', 'asc'),
  );
}

async function outboxRowsForEvent(shopId: number, domainEventId: number) {
  return withTenant(shopId, (trx) =>
    trx('domain_event_outbox').where({ domain_event_id: domainEventId }).select('id'),
  );
}

/** GH-1068 T3-B durable sync intents with their owned outbox delivery state. */
async function syncDispatchIntents(shopId: number) {
  return withTenant(shopId, (trx) =>
    trx('domain_events as event')
      .join('domain_event_outbox as outbox', 'outbox.domain_event_id', 'event.id')
      .where({ 'event.shop_id': shopId, 'event.event_type': 'integration/sync_dispatch_requested' })
      .select('event.id', 'event.event_payload', 'outbox.published_at', 'outbox.processing_at')
      .orderBy('event.id', 'asc'),
  );
}

/**
 * GH-979: route the token endpoint by grant type. The prior refresh grant
 * (form-encoded) is definitively rejected; a fresh authorization code yields
 * the given synthetic pair. Returns the observed grant sequence.
 */
function programGh979Grants(shopDomain: string, accessToken: string, refreshToken: string): string[] {
  const grants: string[] = [];
  axiosPost.mockReset();
  axiosGet.mockReset();
  axiosPost.mockImplementation(async (url: unknown, body: unknown) => {
    if (typeof url === 'string' && url.includes(TOKEN_URL_FRAGMENT)) {
      if (typeof body === 'string' && new URLSearchParams(body).get('grant_type') === 'refresh_token') {
        grants.push('refresh_token');
        throw Object.assign(new Error('gh979 synthetic invalid_grant'), { isAxiosError: true,
          code: 'ERR_BAD_REQUEST', response: { status: 400, data: { error: 'invalid_grant' } } });
      }
      if (body && typeof body === 'object' && typeof (body as { code?: unknown }).code === 'string') {
        grants.push('authorization_code');
        return tokenOk(accessToken, FULL_GRANT_STRING, refreshToken).resolve;
      }
      throw new Error('UNMOCKED_TOKEN_GRANT');
    }
    if (typeof url === 'string' && url.includes(GRAPHQL_URL_FRAGMENT)) return graphqlOk(shopDomain).resolve;
    throw new Error(`PROVIDER_NETWORK_ESCAPE_BLOCKED:${String(url)}`);
  });
  return grants;
}

/** A genuinely signed app/uninstalled delivery through the canonical webhook route. */
function gh979SignedUninstall(shopId: number, shopDomain: string, webhookId: string) {
  const body = JSON.stringify({ id: shopId, domain: shopDomain, myshopify_domain: shopDomain });
  const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(body).digest('base64');
  return request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json').set('x-shopify-topic', 'app/uninstalled')
    .set('x-shopify-shop-domain', shopDomain).set('x-shopify-webhook-id', webhookId)
    .set('x-shopify-hmac-sha256', hmac).send(body);
}

async function gh979DrainVerification(maxCycles = 25) {
  for (let cycle = 0; cycle < maxCycles; cycle += 1) {
    if (await processShopifyUninstallVerificationOnce() === 'IDLE') return;
  }
  throw new Error('GH979_VERIFICATION_NOT_IDLE');
}

async function gh979Receipt(shopId: number, webhookId: string) {
  return withTenant(shopId, async trx => ({
    verifications: await trx('shopify_uninstall_verifications').where({ shop_id: shopId })
      .orderBy('created_at', 'asc').select('status', 'outcome_code'),
    ledger: await trx('integration_webhook_events')
      .where({ shop_id: shopId, integration: 'shopify', external_event_id: webhookId })
      .select('processing_status'),
    disconnectAttempts: Number((await trx('shopify_app_disconnect_attempts').where({ shop_id: shopId })
      .count<{ count: string }[]>({ count: '*' }))[0].count),
  }));
}

jest.setTimeout(120_000);

describe('SHOP-REVIEW-OAUTH-REGRESSION-162 — OAuth callback (provider-mocked, disposable DB)', () => {
  beforeAll(() => {
    process.env.SHOPIFY_API_SECRET =
      process.env.SHOPIFY_API_SECRET || 'test_shopify_secret';
    process.env.SHOPIFY_API_KEY =
      process.env.SHOPIFY_API_KEY || 'test_shopify_key';
    // GH-979 R55 delivers a signed webhook; the verifier requires both secrets.
    process.env.SHOPIFY_WEBHOOK_SECRET =
      process.env.SHOPIFY_WEBHOOK_SECRET || 'test_shopify_webhook_secret';
    process.env.API_URL = process.env.API_URL || 'https://api.test';
    process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'https://app.test';
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret';
    process.env.JWT_REFRESH_SECRET =
      process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret';
    process.env.ENCRYPTION_KEY =
      process.env.ENCRYPTION_KEY || 'test-encryption-key-0123456789abcdef';

    process.env.SHOPIFY_PARTNER_ORG_ID = '123';
    process.env.SHOPIFY_APP_GID = 'gid://shopify/App/320563019777';
    process.env.SHOPIFY_PARTNER_API_ACCESS_TOKEN = 'test-partner-token-not-real';
    billingFetch = jest.fn();
    (global as unknown as { fetch: unknown }).fetch = billingFetch;

    savedAppBaseUrl = process.env.APP_BASE_URL;
    process.env.APP_BASE_URL = 'https://webhooks.provider-mocked.example';
  });

  beforeEach(() => {
    mockOAuthPermissionCache.clear();
    billingFetch.mockReset();
    fixtureShops.clear();
    adminObservations = [];
    rejectAdminForShop = undefined;
    billingFetch.mockImplementation(async (url: unknown, init: RequestInit) => {
      const href = String(url);
      if (href === PARTNER_GRAPHQL_URL) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { activeSubscription: null } }),
        };
      }
      const shopId = fixtureShops.get(href);
      if (shopId === undefined) throw new Error(`PROVIDER_NETWORK_ESCAPE_BLOCKED:${href}`);
      // A separate DB transaction sees the committed canonical row at the
      // actual provider boundary; no resolver internals are mocked or spied on.
      const credential = await withTenant(shopId, trx =>
        trx('shopify_admin_credentials').where({ shop_id: shopId }).first());
      const access = new Headers(init.headers).get('X-Shopify-Access-Token');
      adminObservations.push({ url: href,
        canonicalAccess: !!credential && access === decrypt(credential.access_token_encrypted, 'shopify.dev') });
      if (rejectAdminForShop === shopId) throw new Error('A13_SYNTHETIC_WEBHOOK_PROVIDER_FAILURE');
      // WR-01: registration reads the shop's subscriptions first (none here), then creates.
      if (!/webhookSubscriptionCreate/.test(String(JSON.parse(String(init.body)).query))) {
        return { ok: true, status: 200, json: async () => ({ data: { webhookSubscriptions: {
          nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { webhookSubscriptionCreate: {
          webhookSubscription: { id: 'gid://shopify/WebhookSubscription/999001' }, userErrors: [],
        } } }),
      };
    });
  });

  afterAll(async () => {
    if (savedAppBaseUrl === undefined) delete process.env.APP_BASE_URL;
    else process.env.APP_BASE_URL = savedAppBaseUrl;
    (global as unknown as { fetch: unknown }).fetch = realFetch;
    // GH-1068 T3: release this suite's E sessions; no executor pool outlives the suite.
    await closeShopifyReconnectExecutor();
  });

  afterEach(() => {
    // Safety net: prove no axios.post reached anything other than the two mocked
    // Shopify endpoints, and axios.get / callable-axios were never used.
    for (const call of axiosPost.mock.calls) {
      const url = String(call[0]);
      expect(
        url.includes(TOKEN_URL_FRAGMENT) || url.includes(GRAPHQL_URL_FRAGMENT),
      ).toBe(true);
    }
    expect(axiosGet).not.toHaveBeenCalled();
    for (const call of billingFetch.mock.calls) {
      const href = String(call[0]);
      if (href === PARTNER_GRAPHQL_URL) {
        expect(href).toBe(PARTNER_GRAPHQL_URL);
      } else {
        expect(fixtureShops.has(href)).toBe(true);
        const init = call[1] as RequestInit;
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body)).query).toMatch(/\bwebhookSubscription(s|Create)\b/);
      }
    }
    const adminCalls = billingFetch.mock.calls.filter(call => String(call[0]) !== PARTNER_GRAPHQL_URL);
    expect(adminObservations).toHaveLength(adminCalls.length);
    for (const observed of adminObservations) {
      expect(observed.canonicalAccess).toBe(true);
    }
  });

  // D07 — ratified callback trust boundary and signed lifecycle controls.
  it('D07: missing callback HMAC rejects before state consumption or acquisition', async () => {
    const fixture = await d07Fixture();
    const { hmac: _hmac, ...unsigned } = fixture.query;
    await d07Reject(fixture, unsigned);
  });

  it('D07: malformed callback HMAC fails closed without an exception', async () => {
    const fixture = await d07Fixture();
    await d07Reject(fixture, { ...fixture.query, hmac: 'not-a-sha256-digest' });
  });

  it('D07: well-formed but incorrect callback HMAC rejects without side effects', async () => {
    const fixture = await d07Fixture();
    const hmac = (fixture.query.hmac[0] === '0' ? '1' : '0') + fixture.query.hmac.slice(1);
    await d07Reject(fixture, { ...fixture.query, hmac });
  });

  it('D07: signed callback for another valid shop preserves the persisted shop state', async () => {
    const fixture = await d07Fixture();
    await d07Reject(fixture, d07SignedQuery({ ...fixture.query,
      shop: 'd07-other-store.myshopify.com' }));
  });

  it('D07: signed suffix injection is rejected by strict shop hostname validation', async () => {
    const fixture = await d07Fixture();
    await d07RejectHostname(fixture, `${fixture.shopDomain}.attacker.example`);
  });

  it('D07: signed URL authority instead of a hostname is rejected by strict shop hostname validation', async () => {
    const fixture = await d07Fixture();
    await d07RejectHostname(fixture, `https://${fixture.shopDomain}`);
  });

  it('D07: signed invalid hostname label is rejected by strict shop hostname validation', async () => {
    const fixture = await d07Fixture();
    await d07RejectHostname(fixture, 'invalid_shop.myshopify.com');
  });

  it('D07: duplicate code parameters fail closed without consuming legitimate state', async () => {
    const fixture = await d07Fixture();
    const raw = new URLSearchParams(fixture.query);
    raw.append('code', fixture.query.code);
    await d07Reject(fixture, raw.toString());
  });

  it('D07: duplicate state parameters fail closed without consuming legitimate state', async () => {
    const fixture = await d07Fixture();
    const raw = new URLSearchParams(fixture.query);
    raw.append('state', fixture.query.state);
    await d07Reject(fixture, raw.toString());
  });

  it('D07: duplicate shop parameters fail closed without consuming legitimate state', async () => {
    const fixture = await d07Fixture();
    const raw = new URLSearchParams(fixture.query);
    raw.append('shop', fixture.query.shop);
    await d07Reject(fixture, raw.toString());
  });

  it('D07: duplicate hmac parameters fail closed without consuming legitimate state', async () => {
    const fixture = await d07Fixture();
    const raw = new URLSearchParams(fixture.query);
    raw.append('hmac', fixture.query.hmac);
    await d07Reject(fixture, raw.toString());
  });

  it('D07: duplicate timestamp parameters fail closed without consuming legitimate state', async () => {
    const fixture = await d07Fixture();
    const raw = new URLSearchParams(fixture.query);
    raw.append('timestamp', fixture.query.timestamp);
    await d07Reject(fixture, raw.toString());
  });

  it('D07: duplicate error parameters fail closed without consuming legitimate state', async () => {
    const fixture = await d07Fixture();
    const raw = new URLSearchParams(d07SignedQuery({
      state: fixture.state,
      shop: fixture.shopDomain,
      timestamp: fixture.query.timestamp,
      error: 'access_denied',
    }));
    raw.append('error', 'access_denied');
    await d07Reject(fixture, raw.toString());
  });

  it('D07: structured state query input fails closed without an unhandled exception', async () => {
    const fixture = await d07Fixture();
    const raw = new URLSearchParams(fixture.query);
    raw.delete('state');
    raw.append('state[value]', fixture.state);
    await d07Reject(fixture, raw.toString());
  });

  it('D07: unsigned OAuth denial cannot bypass callback authenticity checks', async () => {
    const fixture = await d07Fixture();
    const { hmac: _hmac, code: _code, ...query } = fixture.query;
    await d07Reject(fixture, { ...query, error: 'access_denied' });
  });

  it('D07: forged signed-looking OAuth denial cannot bypass callback authenticity checks', async () => {
    const fixture = await d07Fixture();
    const { code: _code, ...query } = fixture.query;
    await d07Reject(fixture, { ...query, error: 'access_denied', hmac: '0'.repeat(64) });
  });

  it('D07: authenticated authorization denial remains safely handled (positive control)', async () => {
    const fixture = await d07Fixture();
    const before = await d07Authority(fixture.shopId);
    const { code: _code, ...query } = fixture.query;
    programAxios({});
    const billingCallsBefore = billingFetch.mock.calls.length;
    const res = await d07Callback(d07SignedQuery({ ...query, error: 'access_denied',
      error_description: 'The merchant declined authorization' }));
    expect(res.status).toBe(302);
    const location = new URL(String(res.headers.location));
    expect(location.origin).toBe(new URL(process.env.FRONTEND_URL!).origin);
    expect(location.searchParams.get('connect')).toBe('error');
    const session = d07SessionEffects(res);
    expect(session.redirectToken === null).toBe(true);
    expect(session.bodyToken === null).toBe(true);
    expect(session.refreshCookies.length).toBe(0);
    expect(isDeepStrictEqual(await d07Authority(fixture.shopId), before)).toBe(true);
    expect(axiosPost.mock.calls.length).toBe(0);
    expect(billingFetch.mock.calls.length).toBe(billingCallsBefore);
  });


  // SF-L2-OAUTH-RECOVERY-001 RED
  it.each([
    ['access_denied', 'authorization_cancelled'],
    ['unknown_provider_error', 'connection_failed'],
  ])('OR-01/05: browser denial %s receives safe recovery guidance',
    async (error, reason) => {
      const fixture = await d07Fixture();
      const before = await d07Authority(fixture.shopId);
      const { code: _code, ...query } = fixture.query;
      programAxios({});

      const res = await d07Callback(d07SignedQuery({
        ...query,
        error,
        error_description: 'SENSITIVE_PROVIDER_DESCRIPTION',
      })).set('Accept', 'text/html');

      expect(res.status).toBe(302);
      const location = new URL(String(res.headers.location));
      expect(location.origin).toBe(new URL(process.env.FRONTEND_URL!).origin);
      expect(location.searchParams.get('connect')).toBe('error');
      expect(location.searchParams.get('reason')).toBe(reason);
      expect(location.searchParams.get('message')).toBeNull();
      expect(location.href).not.toContain('SENSITIVE_PROVIDER_DESCRIPTION');
      expect(isDeepStrictEqual(
        await d07Authority(fixture.shopId), before
      )).toBe(true);
      expect(await oauthStateRows(fixture.state)).toBe(1);
      expect(axiosPost).not.toHaveBeenCalled();
      expect(d07SessionEffects(res)).toEqual({
        redirectToken: null,
        bodyToken: null,
        refreshCookies: [],
      });
    }
  );

  it('OR-02/03: browser token failure offers safe recovery without persistence',
    async () => {
      const fixture = await d07Fixture();
      programAxios({
        token: { reject: new Error('SENSITIVE_TOKEN_FAILURE') },
      });

      const res = await d07Callback(fixture.query)
        .set('Accept', 'text/html');

      expect(res.status).toBe(302);
      const location = new URL(String(res.headers.location));
      expect(location.origin).toBe(new URL(process.env.FRONTEND_URL!).origin);
      expect(location.searchParams.get('connect')).toBe('error');
      expect(location.searchParams.get('reason')).toBe('connection_failed');
      expect(location.href).not.toContain('SENSITIVE_TOKEN_FAILURE');

      const c = await counts(fixture.shopId);
      expect(c.integrationsShopify).toBe(0);
      expect(c.installations).toBe(0);
      expect(await oauthStateRows(fixture.state)).toBe(0);
      expect(d07SessionEffects(res).refreshCookies).toHaveLength(0);
    }
  );


  // L2.5 — signed installation-entry recovery
  it.each([
    ['expired', 'installation_expired'],
    ['configuration', 'configuration_unavailable'],
  ])('OR: %s installation failure safely guides the browser',
    async (scenario, reason) => {
      const shop = `oauth-recovery-${crypto.randomBytes(8).toString('hex')}.myshopify.com`;
      const query = d07SignedQuery({
        shop,
        timestamp: String(Math.floor(Date.now() / 1000)
          - (scenario === 'expired' ? 600 : 0)),
      });

      const previous = process.env.SHOPIFY_API_KEY;
      programAxios({});

      try {
        if (scenario === 'configuration') {
          delete process.env.SHOPIFY_API_KEY;
        }

        const res = await request(app)
          .get('/api/v1/integrations/shopify/install')
          .query(query)
          .set('Accept', 'text/html')
          .redirects(0);

        expect(res.status).toBe(302);
        const url = new URL(String(res.headers.location));
        expect(url.origin).toBe(new URL(process.env.FRONTEND_URL!).origin);
        expect(url.pathname).toBe('/login');
        expect(url.searchParams.get('reason')).toBe(reason);
        expect(url.searchParams.get('token')).toBeNull();
        expect(url.searchParams.get('message')).toBeNull();
        expect(url.searchParams.get('shop')).toBeNull();
        expect(axiosPost).not.toHaveBeenCalled();

        const rows = await systemQuery(db('integration_oauth_states')
          .where({ platform: 'shopify', shop_domain: shop }));
        expect(rows).toHaveLength(0);

        const user = await systemQuery(db.raw(
          'SELECT public.resolve_auth_user_by_email(?) AS value',
          [`shopify-install+${shop}@lasyncro.internal`],
        ));
        expect(user.rows?.[0]?.value).toBeFalsy();
      } finally {
        if (previous === undefined) delete process.env.SHOPIFY_API_KEY;
        else process.env.SHOPIFY_API_KEY = previous;
      }
    }
  );

  it('D07: valid signed callback preserves credentials, state burn, sync and session issuance (positive control)', async () => {
    const fixture = await d07Fixture();
    programAxios({ token: tokenOk('d07-valid-access', FULL_GRANT_STRING, 'd07-valid-refresh'),
      graphql: graphqlOk(fixture.shopDomain) });
    const res = await d07Callback(fixture.query);
    expect(res.status).toBe(302);
    expectPerUserHandoff(res, fixture.shopDomain);
    expect(await oauthStateRows(fixture.state)).toBe(0);
    const authority = await d07Authority(fixture.shopId);
    expect(authority.integrations).toHaveLength(1);
    expect(authority.integrations[0].platform_shop_name).toBe(fixture.shopDomain);
    expect(authority.installations).toHaveLength(1);
    expect(authority.installations[0]).toMatchObject({ shop_domain: fixture.shopDomain,
      shop_gid: SHOP_GID, scopes: EFFECTIVE_SCOPES_SORTED, uninstalled_at: null });
    expect(authority.credentials).toHaveLength(1);
    expect(authority.credentials[0].installation_id).toBe(authority.installations[0].id);
    expect(decrypt(authority.credentials[0].access_token_encrypted, 'shopify.dev')).toBe('d07-valid-access');
    expect(decrypt(authority.credentials[0].refresh_token_encrypted, 'shopify.dev')).toBe('d07-valid-refresh');
    const events = await syncRequestedEvents(fixture.shopId);
    expect(events).toHaveLength(1);
    expect(Number(events[0].event_payload.integration_id)).toBe(Number(authority.integrations[0].id));
    expect(await outboxRowsForEvent(fixture.shopId, Number(events[0].id))).toHaveLength(1);
    // GH-1068 T3-B: first install commits exactly one durable, undispatched sync intent.
    const intents = await syncDispatchIntents(fixture.shopId);
    expect(intents).toHaveLength(1);
    expect(intents[0].event_payload).toEqual({ integration_id: Number(authority.integrations[0].id),
      installation_id: Number(authority.installations[0].id), source: 'install' });
    expect(intents[0]).toMatchObject({ published_at: null, processing_at: null });
    expect(axiosPost.mock.calls.filter(call => String(call[0]).includes(TOKEN_URL_FRAGMENT))).toHaveLength(1);
  });

  it('AUTH-OAUTH-REAUTH-01 A: authorized real reconnect completes without a callback browser JWT', async () => {
    const fixture = await d07Fixture();
    programAxios({ token: tokenOk('reauth-initial-access', FULL_GRANT_STRING, 'reauth-initial-refresh'),
      graphql: graphqlOk(fixture.shopDomain) });
    expect((await d07Callback(fixture.query)).status).toBe(302);
    const token = issueTestToken({ userId: fixture.userId, shopId: fixture.shopId, roles: ['owner'] });
    const initiated = await request(app).get('/api/v1/integrations/oauth/initiate')
      .set('Authorization', `Bearer ${token}`).query({ platform: 'shopify', shop: fixture.shopDomain });
    expect(initiated.status).toBe(200);
    const state = await readOAuthState(fixture.userId);
    expect(new URL(initiated.body.authorizationUrl).searchParams.get('state')).toBe(state);
    const eventsBefore = await syncRequestedEvents(fixture.shopId);
    programAxios({ token: tokenOk('reauth-authorized-access', FULL_GRANT_STRING, 'reauth-authorized-refresh'),
      graphql: graphqlOk(fixture.shopDomain) });
    const res = await d07Callback(d07SignedQuery({ code: 'reauth-authorized-code', state,
      shop: fixture.shopDomain, timestamp: String(Math.floor(Date.now() / 1000)) }));
    expect(res.status).toBe(302);
    expect(await oauthStateRows(state)).toBe(0);
    const authority = await d07Authority(fixture.shopId);
    expect(authority.credentials).toHaveLength(1);
    expect(decrypt(authority.credentials[0].access_token_encrypted, 'shopify.dev')).toBe('reauth-authorized-access');
    expect(decrypt(authority.credentials[0].refresh_token_encrypted, 'shopify.dev')).toBe('reauth-authorized-refresh');
    // Reconnect refreshes the offline credential only; the existing session is retained.
    expect(new URL(String(res.headers.location)).searchParams.get('connect')).toBe('success');
    expect(d07SessionEffects(res).redirectToken).toBeNull();
    expect(d07SessionEffects(res).refreshCookies).toHaveLength(0);
    const events = await syncRequestedEvents(fixture.shopId);
    expect(events).toHaveLength(eventsBefore.length + 1);
    expect(await outboxRowsForEvent(fixture.shopId, Number(events[events.length - 1].id))).toHaveLength(1);
    // GH-1068 T3-B: the reconnect intent is the finalizer's and supersedes the install intent.
    const intents = await syncDispatchIntents(fixture.shopId);
    expect(intents.map(intent => intent.event_payload.source)).toEqual(['install', 'reconnect']);
    expect(intents[1]).toMatchObject({ published_at: null, processing_at: null });
    expect(axiosPost.mock.calls.filter(call => String(call[0]).includes(TOKEN_URL_FRAGMENT))).toHaveLength(1);
  });

  it('CONNECTION_UNCONFIRMED recovery admits its owner and refuses operator and cross-tenant initiation without effects', async () => {
    const tenantA = await d07Fixture();
    const tenantB = await d07Fixture();
    for (const fixture of [tenantA, tenantB]) {
      programAxios({ token: tokenOk(`unconfirmed-initial-${fixture.shopId}`, FULL_GRANT_STRING,
        `unconfirmed-refresh-${fixture.shopId}`), graphql: graphqlOk(fixture.shopDomain) });
      expect((await d07Callback(fixture.query)).status).toBe(302);
      await setCurrentCredentialRejection(fixture);
    }

    const ownerToken = issueTestToken({ userId: tenantA.userId, shopId: tenantA.shopId, roles: ['owner'] });
    const status = await request(app).get('/api/v1/integrations/sync-status')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(status.body.connectionState).toBe('CONNECTION_UNCONFIRMED');
    const authorized = await request(app).get('/api/v1/integrations/oauth/initiate')
      .set('Authorization', `Bearer ${ownerToken}`)
      .query({ platform: 'shopify', shop: tenantA.shopDomain });
    expect(authorized.status).toBe(200);
    const state = await readOAuthState(tenantA.userId);
    expect(await systemQuery(db('integration_oauth_states').where({ state })
      .first('shop_domain', 'install_source'))).toMatchObject({
      shop_domain: tenantA.shopDomain, install_source: 'reconnect',
    });

    const operatorId = await withTenant(tenantA.shopId, async trx => {
      const [operator] = await trx('users').insert({
        shop_id: tenantA.shopId,
        email: `oauth-unconfirmed-operator-${crypto.randomUUID()}@test.invalid`,
        password_hash: 'not_a_real_password_hash',
        first_name: 'Synthetic Operator',
        role: 'operator',
      }).returning('id');
      await trx('shop_memberships').insert({
        shop_id: tenantA.shopId, user_id: operator.id, role: 'operator', revoked_at: null,
      });
      return Number(operator.id);
    });
    await invalidatePermissionCache(tenantA.shopId);
    const snapshot = async (fixture: Awaited<ReturnType<typeof d07Fixture>>) => ({
      authority: await d07Authority(fixture.shopId),
      syncEvents: await syncRequestedEvents(fixture.shopId),
      dispatchIntents: await syncDispatchIntents(fixture.shopId),
      oauthStates: await oauthStateCount(fixture.shopDomain),
    });
    const beforeOperator = await snapshot(tenantA);
    const operatorToken = issueTestToken({
      userId: operatorId, shopId: tenantA.shopId, roles: ['operator'],
    });
    const operatorResponse = await request(app).get('/api/v1/integrations/oauth/initiate')
      .set('Authorization', `Bearer ${operatorToken}`)
      .query({ platform: 'shopify', shop: tenantA.shopDomain });
    expect(operatorResponse.status).toBe(403);
    expect(operatorResponse.body).toMatchObject({
      error: 'ACTION_FORBIDDEN', action: 'integrations:write',
    });
    expect(await snapshot(tenantA)).toEqual(beforeOperator);

    const beforeCrossTenant = {
      tenantA: await snapshot(tenantA),
      tenantB: await snapshot(tenantB),
    };
    const crossTenantResponse = await request(app).get('/api/v1/integrations/oauth/initiate')
      .set('Authorization', `Bearer ${ownerToken}`)
      .query({ platform: 'shopify', shop: tenantB.shopDomain });
    expect(crossTenantResponse.status).toBe(403);
    expect(await snapshot(tenantA)).toEqual(beforeCrossTenant.tenantA);
    expect(await snapshot(tenantB)).toEqual(beforeCrossTenant.tenantB);
  });

  // GH-979 Reinstall RED Contract v1.0 T1: a provider-rejected prior refresh
  // token must not block a fresh, signed, owner-authorized OAuth grant.
  it.each([
    ['identity-first App Store launch then explicit reconnect', 'app_store'],
    ['owner-initiated reconnect', 'reconnect'],
  ] as const)('GH-979 T1: %s with expired access and a rejected prior refresh completes through canonical fencing',
    async (_label, entry) => {
      const fixture = await d07Fixture();
      programAxios({ token: tokenOk('gh979-t1-initial-access', FULL_GRANT_STRING, 'gh979-t1-initial-refresh'),
        graphql: graphqlOk(fixture.shopDomain) });
      expect((await d07Callback(fixture.query)).status).toBe(302);

      // Adverse state: access expired, refresh present and unexpired, no lease,
      // installation still locally active (uninstall never confirmed).
      await withTenant(fixture.shopId, trx => trx('shopify_admin_credentials')
        .where({ shop_id: fixture.shopId })
        .update({ access_expires_at: trx.raw("pg_catalog.now() - interval '1 hour'") }));
      const before = await d07Authority(fixture.shopId);
      expect(before.credentials).toHaveLength(1);
      expect(before.credentials[0]).toMatchObject({ credential_state: 'ACTIVE', rotation_lease_token: null });
      expect(before.credentials[0].refresh_expires_at.getTime()).toBeGreaterThan(Date.now());
      expect(before.installations[0].uninstalled_at).toBeNull();
      const countsBefore = await counts(fixture.shopId);
      const intentsBefore = await syncDispatchIntents(fixture.shopId);

      let state: string;
      if (entry === 'app_store') {
        const timestamp = String(Math.floor(Date.now() / 1000));
        const params = { shop: fixture.shopDomain, timestamp };
        const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!)
          .update(`shop=${params.shop}&timestamp=${params.timestamp}`).digest('hex');
        const install = await request(app).get('/api/v1/integrations/shopify/install')
          .query({ ...params, hmac }).redirects(0);
        expect(install.status).toBe(302);
        const row = await systemQuery(db('integration_oauth_states')
          .where({ platform: 'shopify', shop_domain: fixture.shopDomain }).orderBy('id', 'desc').first());
        expect(new URL(String(install.headers.location)).searchParams.getAll('grant_options[]')).toEqual(['per-user']);
        expect(row).toMatchObject({ user_id: null, purpose: 'online_launch', install_source: 'app_store' });
        expect(await d07Authority(fixture.shopId)).toEqual(before);
        expect(await syncDispatchIntents(fixture.shopId)).toEqual(intentsBefore);
      }
      // Founder identity/session handoff is covered by the launch identity suite.
      // Exercise the existing authenticated owner reconnect and its full postconditions.
      const token = issueTestToken({ userId: fixture.userId, shopId: fixture.shopId, roles: ['owner'] });
      const initiated = await request(app).get('/api/v1/integrations/oauth/initiate')
        .set('Authorization', `Bearer ${token}`).query({ platform: 'shopify', shop: fixture.shopDomain });
      expect(initiated.status).toBe(200);
      state = await readOAuthState(fixture.userId);

      const grants = programGh979Grants(fixture.shopDomain, 'gh979-t1-new-access', 'gh979-t1-new-refresh');

      const res = await d07Callback(d07SignedQuery({ code: 'gh979-t1-code', state,
        shop: fixture.shopDomain, timestamp: String(Math.floor(Date.now() / 1000)) }));
      const after = await d07Authority(fixture.shopId);
      const credential = after.credentials[0];
      const intentsAfter = await syncDispatchIntents(fixture.shopId);
      const observed = {
        status: res.status,
        error: res.body?.error ?? null,
        authorizationCodeGrants: grants.filter(g => g === 'authorization_code').length,
        stateRows: await oauthStateRows(state),
        integrations: after.integrations.map(i => Number(i.id)),
        installations: after.installations.map(i => Number(i.id)),
        credentials: after.credentials.length,
        credentialInstallation: Number(credential.installation_id),
        credentialState: credential.credential_state,
        generationAdvanced: BigInt(credential.credential_generation)
          > BigInt(before.credentials[0].credential_generation),
        leaseHeld: credential.rotation_lease_token !== null,
        oldAccessRetained: credential.access_token_encrypted === before.credentials[0].access_token_encrypted,
        oldRefreshRetained: credential.refresh_token_encrypted === before.credentials[0].refresh_token_encrypted,
        newAccessIsAuthority: decrypt(credential.access_token_encrypted, 'shopify.dev') === 'gh979-t1-new-access',
        newReconnectIntents: intentsAfter.length - intentsBefore.length,
        counts: await counts(fixture.shopId),
      };
      // Diagnostic only: grant mix observed at the provider boundary (no secrets).
      console.info('[GH979_T1_OBSERVED]', JSON.stringify({ entry, grants, ...observed,
        generationBefore: String(before.credentials[0].credential_generation),
        generationAfter: String(credential.credential_generation) }));
      expect(observed).toEqual({
        status: 302,
        error: null,
        authorizationCodeGrants: 1,
        stateRows: 0,
        integrations: before.integrations.map(i => Number(i.id)),
        installations: before.installations.map(i => Number(i.id)),
        credentials: 1,
        credentialInstallation: Number(before.installations[0].id),
        credentialState: 'ACTIVE',
        generationAdvanced: true,
        leaseHeld: false,
        oldAccessRetained: false,
        oldRefreshRetained: false,
        newAccessIsAuthority: true,
        newReconnectIntents: 1,
        counts: countsBefore,
      });
    });

  // GH-979 approved regression (#6397441487): the production uninstall/reinstall
  // shape. An UNRESOLVED / AUTHORITY_UNAVAILABLE uninstall receipt is not an
  // owner-disconnect attempt and must not block a fresh signed reinstall.
  it('GH-979 R55: unresolved uninstall requires identity-first launch and authorized reconnect', async () => {
    const fixture = await d07Fixture();
    programAxios({ token: tokenOk('gh979-r55-initial-access', FULL_GRANT_STRING, 'gh979-r55-initial-refresh'),
      graphql: graphqlOk(fixture.shopDomain) });
    expect((await d07Callback(fixture.query)).status).toBe(302);
    await withTenant(fixture.shopId, trx => trx('shopify_admin_credentials')
      .where({ shop_id: fixture.shopId })
      .update({ access_expires_at: trx.raw("pg_catalog.now() - interval '1 hour'") }));

    const webhookId = `gh979-r55-${crypto.randomUUID()}`;
    expect((await gh979SignedUninstall(fixture.shopId, fixture.shopDomain, webhookId)).status).toBe(200);
    await gh979DrainVerification();
    expect(await gh979Receipt(fixture.shopId, webhookId)).toEqual({
      verifications: [{ status: 'UNRESOLVED', outcome_code: 'AUTHORITY_UNAVAILABLE' }],
      ledger: [{ processing_status: 'received' }],
      disconnectAttempts: 0,
    });
    const before = await d07Authority(fixture.shopId);
    expect(before.credentials[0]).toMatchObject({ credential_state: 'ACTIVE', rotation_lease_token: null });
    expect(before.credentials[0].refresh_expires_at.getTime()).toBeGreaterThan(Date.now());
    expect(before.installations[0].uninstalled_at).toBeNull();
    const countsBefore = await counts(fixture.shopId);
    const intentsBefore = await syncDispatchIntents(fixture.shopId);

    const timestamp = String(Math.floor(Date.now() / 1000));
    const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!)
      .update(`shop=${fixture.shopDomain}&timestamp=${timestamp}`).digest('hex');
    const install = await request(app).get('/api/v1/integrations/shopify/install')
      .query({ shop: fixture.shopDomain, timestamp, hmac }).redirects(0);
    expect(install.status).toBe(302);
    const row = await systemQuery(db('integration_oauth_states')
      .where({ platform: 'shopify', shop_domain: fixture.shopDomain }).orderBy('id', 'desc').first());
    expect(new URL(String(install.headers.location)).searchParams.getAll('grant_options[]')).toEqual(['per-user']);
    expect(row).toMatchObject({ user_id: null, purpose: 'online_launch', install_source: 'app_store' });
    expect(await d07Authority(fixture.shopId)).toEqual(before);
    expect(await syncDispatchIntents(fixture.shopId)).toEqual(intentsBefore);
    const token = issueTestToken({ userId: fixture.userId, shopId: fixture.shopId, roles: ['owner'] });
    const initiated = await request(app).get('/api/v1/integrations/oauth/initiate')
      .set('Authorization', `Bearer ${token}`).query({ platform: 'shopify', shop: fixture.shopDomain });
    expect(initiated.status).toBe(200);
    const reconnectState = await readOAuthState(fixture.userId);

    const grants = programGh979Grants(fixture.shopDomain, 'gh979-r55-new-access', 'gh979-r55-new-refresh');
    const res = await d07Callback(d07SignedQuery({ code: 'gh979-r55-code', state: reconnectState,
      shop: fixture.shopDomain, timestamp: String(Math.floor(Date.now() / 1000)) }));
    expect(res.status).toBe(302);
    expect(grants).toEqual(['authorization_code']);
    expect(await oauthStateRows(reconnectState)).toBe(0);
    const exposed = JSON.stringify(res.headers) + (res.text ?? '');
    for (const secret of ['gh979-r55-new-access', 'gh979-r55-new-refresh',
      'gh979-r55-initial-access', 'gh979-r55-initial-refresh']) expect(exposed).not.toContain(secret);

    const after = await d07Authority(fixture.shopId);
    expect(after.integrations).toEqual(before.integrations);
    expect(after.installations.map(i => Number(i.id))).toEqual(before.installations.map(i => Number(i.id)));
    expect(after.installations[0].uninstalled_at).toBeNull();
    expect(after.credentials).toHaveLength(1);
    const credential = after.credentials[0];
    expect(credential).toMatchObject({ credential_state: 'ACTIVE', rotation_lease_token: null,
      installation_id: before.installations[0].id });
    expect(BigInt(credential.credential_generation)).toBe(BigInt(before.credentials[0].credential_generation) + 1n);
    expect(decrypt(credential.access_token_encrypted, 'shopify.dev')).toBe('gh979-r55-new-access');
    expect(decrypt(credential.refresh_token_encrypted, 'shopify.dev')).toBe('gh979-r55-new-refresh');
    expect(await counts(fixture.shopId)).toEqual(countsBefore);
    const intents = await syncDispatchIntents(fixture.shopId);
    expect(intents).toHaveLength(intentsBefore.length + 1);
    expect(intents[intents.length - 1].event_payload).toMatchObject({ source: 'reconnect',
      integration_id: Number(before.integrations[0].id), installation_id: Number(before.installations[0].id) });

    // The ordered receipt is superseded only by the existing later-exact-reconnect evidence.
    await gh979DrainVerification();
    expect(await gh979Receipt(fixture.shopId, webhookId)).toEqual({
      verifications: [{ status: 'SUPERSEDED', outcome_code: 'LATER_RECONNECT_VERIFIED' }],
      ledger: [{ processing_status: 'processed' }],
      disconnectAttempts: 0,
    });
    console.info('[GH979_R55_OBSERVED]', JSON.stringify({ grants,
      generationBefore: String(before.credentials[0].credential_generation),
      generationAfter: String(credential.credential_generation), intents: intents.map(i => i.event_payload.source) }));
  });

  it('GH-1068 T3-B: a failure after reconnect finalization cannot lose the committed durable sync intent', async () => {
    const fixture = await d07Fixture();
    programAxios({ token: tokenOk('t3b-post-final-initial', FULL_GRANT_STRING, 't3b-post-final-initial-r'),
      graphql: graphqlOk(fixture.shopDomain) });
    expect((await d07Callback(fixture.query)).status).toBe(302);
    const token = issueTestToken({ userId: fixture.userId, shopId: fixture.shopId, roles: ['owner'] });
    const initiated = await request(app).get('/api/v1/integrations/oauth/initiate')
      .set('Authorization', `Bearer ${token}`).query({ platform: 'shopify', shop: fixture.shopDomain });
    expect(initiated.status).toBe(200);
    const state = await readOAuthState(fixture.userId);
    const eventsBefore = await syncRequestedEvents(fixture.shopId);
    const intentsBefore = await syncDispatchIntents(fixture.shopId);
    expect(intentsBefore).toHaveLength(1);
    // The first post-commit side effect fails after the finalizer transaction committed.
    const postCommit = jest.spyOn(EntitlementsService, 'grantDefaultFreeTierForShop')
      .mockRejectedValueOnce(new Error('T3B_SYNTHETIC_POST_FINALIZATION_FAILURE'));
    let res: request.Response;
    try {
      programAxios({ token: tokenOk('t3b-post-final-access', FULL_GRANT_STRING, 't3b-post-final-refresh'),
        graphql: graphqlOk(fixture.shopDomain) });
      res = await d07Callback(d07SignedQuery({ code: 't3b-post-final-code', state,
        shop: fixture.shopDomain, timestamp: String(Math.floor(Date.now() / 1000)) }));
    } finally { postCommit.mockRestore(); }
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to finalize integration' });
    const authority = await d07Authority(fixture.shopId);
    expect(decrypt(authority.credentials[0].access_token_encrypted, 'shopify.dev')).toBe('t3b-post-final-access');
    expect(authority.credentials[0]).toMatchObject({ credential_state: 'ACTIVE', rotation_lease_token: null });
    const integration = await withTenant(fixture.shopId, (trx) =>
      trx('integrations').where({ shop_id: fixture.shopId, platform: 'shopify' })
        .first('id', 'sync_status', 'sync_progress_current', 'sync_progress_total', 'sync_last_error'));
    expect(integration).toEqual({ id: authority.integrations[0].id, sync_status: 'PENDING',
      sync_progress_current: 0, sync_progress_total: 0, sync_last_error: null });
    // Observability emission never ran; the durable intent did not depend on it.
    expect(await syncRequestedEvents(fixture.shopId)).toHaveLength(eventsBefore.length);
    const intents = await syncDispatchIntents(fixture.shopId);
    expect(intents).toHaveLength(2);
    expect(intents[1].event_payload).toMatchObject({ integration_id: Number(authority.integrations[0].id),
      installation_id: Number(authority.installations[0].id), source: 'reconnect',
      generation: String(authority.credentials[0].credential_generation) });
    expect(intents[1]).toMatchObject({ published_at: null, processing_at: null });
    expect(d07SessionEffects(res).refreshCookies).toHaveLength(0);
  });

  it('GH-1068 T3: executor readiness gates Shopify acquisition; a real readiness failure releases the lease without fallback', async () => {
    const fixture = await d07Fixture();
    programAxios({ token: tokenOk('t3-ready-initial-access', FULL_GRANT_STRING, 't3-ready-initial-refresh'),
      graphql: graphqlOk(fixture.shopDomain) });
    expect((await d07Callback(fixture.query)).status).toBe(302);
    const token = issueTestToken({ userId: fixture.userId, shopId: fixture.shopId, roles: ['owner'] });
    const reconnect = async (code: string) => {
      const initiated = await request(app).get('/api/v1/integrations/oauth/initiate')
        .set('Authorization', `Bearer ${token}`).query({ platform: 'shopify', shop: fixture.shopDomain });
      expect(initiated.status).toBe(200);
      const state = await readOAuthState(fixture.userId);
      return d07Callback(d07SignedQuery({ code, state, shop: fixture.shopDomain,
        timestamp: String(Math.floor(Date.now() / 1000)) }));
    };
    const before = await d07Authority(fixture.shopId);
    const eventsBefore = await syncRequestedEvents(fixture.shopId);

    // Real database-side readiness failure: E temporarily loses USAGE on the
    // private schema, so attestation fails on a live, authenticated E session.
    const admin = new pg.Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT),
      database: process.env.PGDATABASE, user: process.env.PGMIGRATION_USER,
      password: process.env.PGMIGRATION_PASSWORD, connectionTimeoutMillis: 3_000 });
    await admin.connect();
    // Exact ACL entry set (grantee, grantor, privilege, grantable); aclitem order is not semantic.
    const acl = async () => (await admin.query(`SELECT pg_get_userbyid(a.grantee) || '/' ||
        pg_get_userbyid(a.grantor) || '/' || a.privilege_type || '/' || a.is_grantable AS entry
      FROM pg_namespace n, aclexplode(n.nspacl) a WHERE n.nspname = 'shopify_reconnect_private'
      ORDER BY 1`)).rows.map(row => row.entry);
    const aclBefore = await acl();
    let aclAfter: string[] | undefined;
    let failed: request.Response | undefined;
    try {
      await admin.query('REVOKE USAGE ON SCHEMA shopify_reconnect_private FROM sf_shopify_reconnect_executor');
      programAxios({ token: tokenOk('t3-ready-forbidden-access', FULL_GRANT_STRING, 't3-ready-forbidden-refresh'),
        graphql: graphqlOk(fixture.shopDomain) });
      failed = await reconnect('t3-readiness-failure-code');
    } finally {
      try {
        await admin.query('GRANT USAGE ON SCHEMA shopify_reconnect_private TO sf_shopify_reconnect_executor');
        aclAfter = await acl();
      } finally { await admin.end(); }
    }
    expect(aclAfter).toEqual(aclBefore);
    expect(failed?.status).toBe(500);
    expect(axiosPost.mock.calls.length).toBe(0);
    const after = await d07Authority(fixture.shopId);
    expect(isDeepStrictEqual(after.integrations, before.integrations)).toBe(true);
    expect(isDeepStrictEqual(after.installations, before.installations)).toBe(true);
    expect(after.credentials).toHaveLength(1);
    // No sf_app fallback: predecessor material is untouched and the prepared lease is released.
    expect(after.credentials[0].access_token_encrypted).toBe(before.credentials[0].access_token_encrypted);
    expect(after.credentials[0].refresh_token_encrypted).toBe(before.credentials[0].refresh_token_encrypted);
    expect(after.credentials[0]).toMatchObject({ credential_state: 'ACTIVE', rotation_lease_token: null });
    expect(await syncRequestedEvents(fixture.shopId)).toHaveLength(eventsBefore.length);
    expect(d07SessionEffects(failed!).refreshCookies).toHaveLength(0);

    // Restored readiness: the same reconnect now acquires exactly once and finalizes through E.
    programAxios({ token: tokenOk('t3-ready-restored-access', FULL_GRANT_STRING, 't3-ready-restored-refresh'),
      graphql: graphqlOk(fixture.shopDomain) });
    const restored = await reconnect('t3-readiness-restored-code');
    expect(restored.status).toBe(302);
    expect(axiosPost.mock.calls.filter(call => String(call[0]).includes(TOKEN_URL_FRAGMENT))).toHaveLength(1);
    const reconnected = await d07Authority(fixture.shopId);
    expect(decrypt(reconnected.credentials[0].access_token_encrypted, 'shopify.dev')).toBe('t3-ready-restored-access');
    expect(reconnected.credentials[0]).toMatchObject({ credential_state: 'ACTIVE', rotation_lease_token: null });
  });

  it('AUTH-OAUTH-REAUTH-01 B/C: revoked Admin grant denies the original signed reconnect without privileged effects', async () => {
    const fixture = await d07Fixture();
    programAxios({ token: tokenOk('reauth-prior-access', FULL_GRANT_STRING, 'reauth-prior-refresh'),
      graphql: graphqlOk(fixture.shopDomain) });
    expect((await d07Callback(fixture.query)).status).toBe(302);
    const adminId = await withTenant(fixture.shopId, async trx => {
      const [admin] = await trx('users').insert({ shop_id: fixture.shopId,
        email: `reauth-admin-${crypto.randomBytes(8).toString('hex')}@test.example`,
        password_hash: 'not_a_real_password_hash', first_name: 'Synthetic Admin', role: 'admin' }).returning('id');
      await trx('shop_memberships').insert({ shop_id: fixture.shopId, user_id: admin.id,
        role: 'admin', revoked_at: null });
      await trx('shop_role_permissions').insert({ shop_id: fixture.shopId,
        action: 'integrations:write', role: 'admin', granted: true, locked: false })
        .onConflict(['shop_id', 'action', 'role']).merge({ granted: true });
      return Number(admin.id);
    });
    const token = issueTestToken({ userId: adminId, shopId: fixture.shopId, roles: ['admin'] });
    const initiated = await request(app).get('/api/v1/integrations/oauth/initiate')
      .set('Authorization', `Bearer ${token}`).query({ platform: 'shopify', shop: fixture.shopDomain });
    expect(initiated.status).toBe(200);
    const state = await readOAuthState(adminId);
    expect(new URL(initiated.body.authorizationUrl).searchParams.get('state')).toBe(state);
    const intent = await systemQuery(db('integration_oauth_states').where({ platform: 'shopify', state }).first());
    expect(intent).toMatchObject({ user_id: adminId, shop_domain: fixture.shopDomain, install_source: 'reconnect' });
    const cacheKey = `permissions:shop:${fixture.shopId}`;
    expect(JSON.parse(mockOAuthPermissionCache.get(cacheKey)!)).toMatchObject({ 'integrations:write:admin': true });
    await withTenant(fixture.shopId, trx => trx('shop_role_permissions')
      .where({ shop_id: fixture.shopId, action: 'integrations:write', role: 'admin' })
      .update({ granted: false, updated_at: trx.fn.now() }));
    await invalidatePermissionCache(fixture.shopId);
    expect(mockOAuthPermissionCache.has(cacheKey)).toBe(false);
    const deniedInitiation = await request(app).get('/api/v1/integrations/oauth/initiate')
      .set('Authorization', `Bearer ${token}`).query({ platform: 'shopify', shop: fixture.shopDomain });
    expect(deniedInitiation.status).toBe(403);
    expect(deniedInitiation.body).toMatchObject({ error: 'ACTION_FORBIDDEN', action: 'integrations:write' });
    expect(JSON.parse(mockOAuthPermissionCache.get(cacheKey)!)).toMatchObject({ 'integrations:write:admin': false });
    expect(await readOAuthState(adminId)).toBe(state);
    const snapshot = () => withTenant(fixture.shopId, async trx => ({
      credentials: await trx('shopify_admin_credentials').where({ shop_id: fixture.shopId }).select('*').orderBy('id'),
      integrations: await trx('integrations').where({ shop_id: fixture.shopId }).select('*').orderBy('id'),
      installations: await trx('shopify_app_installations').where({ shop_id: fixture.shopId }).select('*').orderBy('id'),
      syncEvents: await trx('domain_events').where({ shop_id: fixture.shopId, event_type: 'integration/sync_requested' })
        .select('*').orderBy('id'),
      outbox: await trx('domain_event_outbox as o').join('domain_events as e', 'e.id', 'o.domain_event_id')
        .where('e.shop_id', fixture.shopId).select('o.*').orderBy('o.id'),
      sessions: await trx('refresh_tokens').where({ shop_id: fixture.shopId }).select('*').orderBy('id'),
    }));
    const before = await snapshot();
    // A valid provider success response prevents an unrelated mock failure from
    // masquerading as an authorization denial. No real provider is invoked.
    programAxios({ token: tokenOk('reauth-forbidden-access', FULL_GRANT_STRING, 'reauth-forbidden-refresh'),
      graphql: graphqlOk(fixture.shopDomain) });
    const billingCallsBefore = billingFetch.mock.calls.length;
    const res = await d07Callback(d07SignedQuery({ code: 'reauth-revoked-code', state,
      shop: fixture.shopDomain, timestamp: String(Math.floor(Date.now() / 1000)) }));
    const after = await snapshot();
    const session = d07SessionEffects(res);
    const effects = {
      status: res.status,
      tokenAcquisitions: axiosPost.mock.calls.filter(call => String(call[0]).includes(TOKEN_URL_FRAGMENT)).length,
      providerPosts: axiosPost.mock.calls.length,
      providerGets: axiosGet.mock.calls.length,
      billingCalls: billingFetch.mock.calls.length - billingCallsBefore,
      credentialsChanged: !isDeepStrictEqual(after.credentials, before.credentials),
      integrationsChanged: !isDeepStrictEqual(after.integrations, before.integrations),
      installationsChanged: !isDeepStrictEqual(after.installations, before.installations),
      syncEventsChanged: !isDeepStrictEqual(after.syncEvents, before.syncEvents),
      outboxChanged: !isDeepStrictEqual(after.outbox, before.outbox),
      sessionsChanged: !isDeepStrictEqual(after.sessions, before.sessions),
      redirectTokenIssued: session.redirectToken !== null,
      bodyTokenIssued: session.bodyToken !== null,
      refreshCookies: session.refreshCookies.length,
    };
    // Failure evidence contains only counts/booleans, never credential material.
    expect(effects).toEqual({ status: 403, tokenAcquisitions: 0, providerPosts: 0, providerGets: 0,
      billingCalls: 0, credentialsChanged: false, integrationsChanged: false, installationsChanged: false,
      syncEventsChanged: false, outboxChanged: false, sessionsChanged: false,
      redirectTokenIssued: false, bodyTokenIssued: false, refreshCookies: 0 });
    expect(res.body).toMatchObject({ error: 'ACTION_FORBIDDEN', action: 'integrations:write' });
    expect(await oauthStateRows(state)).toBe(0); // Existing successful-state consumption remains single-use.
  });

  it('AUTH-OAUTH-REAUTH-01 B/C: revoked Admin grant with stale positive Redis denies reconnect without privileged effects', async () => {
    const fixture = await d07Fixture();
    programAxios({ token: tokenOk('reauth-prior-access', FULL_GRANT_STRING, 'reauth-prior-refresh'),
      graphql: graphqlOk(fixture.shopDomain) });
    expect((await d07Callback(fixture.query)).status).toBe(302);
    const adminId = await withTenant(fixture.shopId, async trx => {
      const [admin] = await trx('users').insert({ shop_id: fixture.shopId,
        email: `reauth-admin-${crypto.randomBytes(8).toString('hex')}@test.example`,
        password_hash: 'not_a_real_password_hash', first_name: 'Synthetic Admin', role: 'admin' }).returning('id');
      await trx('shop_memberships').insert({ shop_id: fixture.shopId, user_id: admin.id,
        role: 'admin', revoked_at: null });
      await trx('shop_role_permissions').insert({ shop_id: fixture.shopId,
        action: 'integrations:write', role: 'admin', granted: true, locked: false })
        .onConflict(['shop_id', 'action', 'role']).merge({ granted: true });
      return Number(admin.id);
    });
    const token = issueTestToken({ userId: adminId, shopId: fixture.shopId, roles: ['admin'] });
    const initiated = await request(app).get('/api/v1/integrations/oauth/initiate')
      .set('Authorization', `Bearer ${token}`).query({ platform: 'shopify', shop: fixture.shopDomain });
    expect(initiated.status).toBe(200);
    const state = await readOAuthState(adminId);
    expect(new URL(initiated.body.authorizationUrl).searchParams.get('state')).toBe(state);
    const intent = await systemQuery(db('integration_oauth_states').where({ platform: 'shopify', state }).first());
    expect(intent).toMatchObject({ user_id: adminId, shop_domain: fixture.shopDomain, install_source: 'reconnect' });
    const cacheKey = `permissions:shop:${fixture.shopId}`;
    expect(JSON.parse(mockOAuthPermissionCache.get(cacheKey)!)).toMatchObject({ 'integrations:write:admin': true });
    await withTenant(fixture.shopId, trx => trx('shop_role_permissions')
      .where({ shop_id: fixture.shopId, action: 'integrations:write', role: 'admin' })
      .update({ granted: false, updated_at: trx.fn.now() }));
    // Leave the initiation's positive Redis entry untouched after the DB revocation.
    const stalePositiveCache = mockOAuthPermissionCache.get(cacheKey)!;
    expect(await withTenant(fixture.shopId, () =>
      isActionAllowed(fixture.shopId, 'integrations:write', 'admin'))).toBe(true);
    expect(await withTenant(fixture.shopId, () =>
      isActionAllowed(fixture.shopId, 'integrations:write', 'admin', { freshDb: true }))).toBe(false);
    expect(mockOAuthPermissionCache.get(cacheKey)).toBe(stalePositiveCache);
    expect(JSON.parse(stalePositiveCache)).toMatchObject({ 'integrations:write:admin': true });
    expect(await readOAuthState(adminId)).toBe(state);
    const snapshot = () => withTenant(fixture.shopId, async trx => ({
      credentials: await trx('shopify_admin_credentials').where({ shop_id: fixture.shopId }).select('*').orderBy('id'),
      integrations: await trx('integrations').where({ shop_id: fixture.shopId }).select('*').orderBy('id'),
      installations: await trx('shopify_app_installations').where({ shop_id: fixture.shopId }).select('*').orderBy('id'),
      syncEvents: await trx('domain_events').where({ shop_id: fixture.shopId, event_type: 'integration/sync_requested' })
        .select('*').orderBy('id'),
      outbox: await trx('domain_event_outbox as o').join('domain_events as e', 'e.id', 'o.domain_event_id')
        .where('e.shop_id', fixture.shopId).select('o.*').orderBy('o.id'),
      sessions: await trx('refresh_tokens').where({ shop_id: fixture.shopId }).select('*').orderBy('id'),
    }));
    const before = await snapshot();
    // A valid provider success response prevents an unrelated mock failure from
    // masquerading as an authorization denial. No real provider is invoked.
    programAxios({ token: tokenOk('reauth-forbidden-access', FULL_GRANT_STRING, 'reauth-forbidden-refresh'),
      graphql: graphqlOk(fixture.shopDomain) });
    const billingCallsBefore = billingFetch.mock.calls.length;
    const res = await d07Callback(d07SignedQuery({ code: 'reauth-revoked-code', state,
      shop: fixture.shopDomain, timestamp: String(Math.floor(Date.now() / 1000)) }));
    const after = await snapshot();
    const session = d07SessionEffects(res);
    const effects = {
      status: res.status,
      tokenAcquisitions: axiosPost.mock.calls.filter(call => String(call[0]).includes(TOKEN_URL_FRAGMENT)).length,
      providerPosts: axiosPost.mock.calls.length,
      providerGets: axiosGet.mock.calls.length,
      billingCalls: billingFetch.mock.calls.length - billingCallsBefore,
      credentialsChanged: !isDeepStrictEqual(after.credentials, before.credentials),
      integrationsChanged: !isDeepStrictEqual(after.integrations, before.integrations),
      installationsChanged: !isDeepStrictEqual(after.installations, before.installations),
      syncEventsChanged: !isDeepStrictEqual(after.syncEvents, before.syncEvents),
      outboxChanged: !isDeepStrictEqual(after.outbox, before.outbox),
      sessionsChanged: !isDeepStrictEqual(after.sessions, before.sessions),
      redirectTokenIssued: session.redirectToken !== null,
      bodyTokenIssued: session.bodyToken !== null,
      refreshCookies: session.refreshCookies.length,
    };
    // Failure evidence contains only counts/booleans, never credential material.
    expect(effects).toEqual({ status: 403, tokenAcquisitions: 0, providerPosts: 0, providerGets: 0,
      billingCalls: 0, credentialsChanged: false, integrationsChanged: false, installationsChanged: false,
      syncEventsChanged: false, outboxChanged: false, sessionsChanged: false,
      redirectTokenIssued: false, bodyTokenIssued: false, refreshCookies: 0 });
    expect(res.body).toMatchObject({ error: 'ACTION_FORBIDDEN', action: 'integrations:write' });
    expect(mockOAuthPermissionCache.get(cacheKey)).toBe(stalePositiveCache);
    expect(await oauthStateRows(state)).toBe(0); // Existing successful-state consumption remains single-use.
  });

  it('D07: unauthenticated reconnect preserves existing canonical credentials and fencing generation', async () => {
    const fixture = await d07Fixture();
    programAxios({ token: tokenOk('d07-prior-access', FULL_GRANT_STRING, 'd07-prior-refresh'),
      graphql: graphqlOk(fixture.shopDomain) });
    expect((await d07Callback(fixture.query)).status).toBe(302);
    expect((await d07Authority(fixture.shopId)).credentials).toHaveLength(1);
    const state = `d07-reconnect-${crypto.randomBytes(8).toString('hex')}`;
    await seedOAuthState({ userId: fixture.userId, shopDomain: fixture.shopDomain,
      state, installSource: 'reconnect' });
    await d07Reject({ ...fixture, state }, { code: 'd07-untrusted-reconnect-code',
      shop: fixture.shopDomain, state, timestamp: fixture.query.timestamp });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Happy path — S3 -> S1
  // ─────────────────────────────────────────────────────────────────────────
  it('S3 -> S1: a valid callback exchanges the token, persists the integration + installation, burns the state, and emits integration/sync_requested — root-only shape unchanged', async () => {
    const shopDomain = `oauth-cb-happy-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);

    // --- S3 pre-callback fixture (truthful, install-endpoint produced) ---
    const before = await counts(shopId);
    expect(before.shops).toBe(1);
    expect(before.warehouses).toBe(1);
    expect(before.warehouseLocations).toBe(1);
    expect(before.binLocations).toBe(0);
    expect((await firstWarehouseLocation(shopId))?.type).toBe('warehouse');
    expect(before.integrationsShopify).toBe(0);
    expect(before.installations).toBe(0);
    expect(before.products).toBe(0);
    expect(before.variants).toBe(0);
    expect(before.orders).toBe(0);
    expect(before.customers).toBe(0);
    expect(await oauthStateRows(state)).toBe(1);

    programAxios({
      token: tokenOk('fake-shopify-access-token-happy', FULL_GRANT_STRING),
      graphql: graphqlOk(shopDomain),
    });

    const res = await callback({ code: 'fake-oauth-code', state, shop: shopDomain });

    // --- HTTP ---
    expect(res.status).toBe(302);
    expectPerUserHandoff(res, shopDomain);

    // --- integrations persistence ---
    const integration = await withTenant(shopId, (trx) =>
      trx('integrations').where({ shop_id: shopId, platform: 'shopify' }).first(),
    );
    expect(integration).toBeTruthy();
    expect(integration.platform_shop_name).toBe(shopDomain);

    // --- shopify_app_installations ---
    const install = await withTenant(shopId, (trx) =>
      trx('shopify_app_installations').where({ shop_id: shopId }).first(),
    );
    expect(install).toBeTruthy();
    expect(install.shop_domain).toBe(shopDomain);
    expect(install.shop_gid).toBe(SHOP_GID);
    expect(install.scopes).toBe(EFFECTIVE_SCOPES_SORTED);
    expect(install.scopes.split(',')).toContain('read_locations');
    expect(install.uninstalled_at).toBeNull();

    // --- OAuth state consumed ---
    expect(await oauthStateRows(state)).toBe(0);

    // --- sync_requested event + owned outbox row ---
    const events = await syncRequestedEvents(shopId);
    expect(events).toHaveLength(1);
    expect(Number(events[0].event_payload.integration_id)).toBe(
      Number(integration.id),
    );
    expect(await outboxRowsForEvent(shopId, Number(events[0].id))).toHaveLength(1);

    // --- GH-1068 T3-B: durable intent committed with the PENDING integration ---
    expect(integration.sync_status).toBe('PENDING');
    const intents = await syncDispatchIntents(shopId);
    expect(intents).toHaveLength(1);
    expect(intents[0].event_payload).toEqual({ integration_id: Number(integration.id),
      installation_id: Number(install.id), source: 'install' });
    expect(intents[0]).toMatchObject({ published_at: null, processing_at: null });

    // --- S1 lock: root-only, no bins, no operational data ---
    const after = await counts(shopId);
    expect(after.shops).toBe(1);
    expect(after.integrationsShopify).toBe(1);
    expect(after.installations).toBe(1);
    expect(after.warehouses).toBe(1);
    expect(after.warehouseLocations).toBe(1);
    expect(after.binLocations).toBe(0);
    expect((await firstWarehouseLocation(shopId))?.type).toBe('warehouse');
    expect(after.products).toBe(0);
    expect(after.variants).toBe(0);
    expect(after.orders).toBe(0);
    expect(after.customers).toBe(0);

    const adminCalls = billingFetch.mock.calls.filter(call => String(call[0]) === adminUrl(shopDomain));
    expect(adminCalls.length).toBeGreaterThan(0);
    expect(adminObservations.length).toBeGreaterThan(0);
    for (const call of adminCalls) {
      expect(new Headers(call[1].headers).get('X-Shopify-Access-Token') === 'fake-shopify-access-token-happy').toBe(true);
    }
    expect(axiosPost.mock.calls.filter(call => typeof call[1] === 'string'
      && new URLSearchParams(call[1]).get('grant_type') === 'refresh_token')).toHaveLength(0);
  });

  it('A13: failed post-OAuth Admin webhook registration preserves committed credentials, state burn, sync, JWT and redirect', async () => {
    const shopDomain = `oauth-cb-a13-nonfatal-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);
    const accessToken = 'A13_NONFATAL_CANONICAL_ACCESS';
    const refreshToken = 'A13_NONFATAL_CANONICAL_REFRESH';
    programAxios({ token: tokenOk(accessToken, FULL_GRANT_STRING, refreshToken), graphql: graphqlOk(shopDomain) });
    rejectAdminForShop = shopId;
    const logs: unknown[][] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(method =>
      jest.spyOn(console, method).mockImplementation((...args: unknown[]) => { logs.push(args); }));
    try {
      const res = await callback({ code: 'fake-oauth-code-a13', state, shop: shopDomain });
      expect(res.status).toBe(302);
      expectPerUserHandoff(res, shopDomain);
      expect(await oauthStateRows(state)).toBe(0);
      const integration = await withTenant(shopId, trx =>
        trx('integrations').where({ shop_id: shopId, platform: 'shopify' }).first());
      expect(integration).toBeTruthy();
      const installation = await withTenant(shopId, trx =>
        trx('shopify_app_installations').where({ shop_id: shopId }).first());
      expect(installation).toBeTruthy();
      expect(installation.uninstalled_at).toBeNull();
      const credentials = await withTenant(shopId, trx =>
        trx('shopify_admin_credentials').where({ shop_id: shopId }).select('*'));
      expect(credentials).toHaveLength(1);
      expect(credentials[0].installation_id).toBe(installation.id);
      expect(decrypt(credentials[0].access_token_encrypted, 'shopify.dev') === accessToken).toBe(true);
      expect(decrypt(credentials[0].refresh_token_encrypted, 'shopify.dev') === refreshToken).toBe(true);
      const persisted = await counts(shopId);
      expect(persisted.integrationsShopify).toBe(1);
      expect(persisted.installations).toBe(1);
      const events = await syncRequestedEvents(shopId);
      expect(events).toHaveLength(1);
      expect(Number(events[0].event_payload.integration_id)).toBe(Number(integration.id));
      expect(await outboxRowsForEvent(shopId, Number(events[0].id))).toHaveLength(1);
      // GH-1068 T3-B: sync dispatch survives the webhook failure as the committed durable intent.
      const intents = await syncDispatchIntents(shopId);
      expect(intents).toHaveLength(1);
      expect(intents[0].event_payload).toEqual({ integration_id: Number(integration.id),
        installation_id: Number(installation.id), source: 'install' });
      expect(intents[0]).toMatchObject({ published_at: null, processing_at: null });
      expect(billingFetch.mock.calls.some(call => String(call[0]) === PARTNER_GRAPHQL_URL)).toBe(true);
      // WR-06: the transient provider failure is retried within the bounded in-call budget (3).
      const a13AdminCalls = billingFetch.mock.calls.filter(call => String(call[0]) === adminUrl(shopDomain));
      expect(a13AdminCalls).toHaveLength(3);
      expect(adminObservations).toHaveLength(3);
      // WR-05: reported truthfully as incomplete, still non-fatal for OAuth.
      expect(logs.some(args => args[0] === '[SHOPIFY_WEBHOOK_REGISTRATION_FAILED_NON_FATAL]' &&
        /SHOPIFY_WEBHOOK_REGISTRATION_INCOMPLETE/.test(String((args[1] as { error?: string })?.error)))).toBe(true);
      expect(axiosPost.mock.calls.filter(call => typeof call[1] === 'string'
        && new URLSearchParams(call[1]).get('grant_type') === 'refresh_token')).toHaveLength(0);
      const publicAndLogs = canonicaliseCalls(logs) + JSON.stringify({ body: res.body, headers: res.headers });
      for (const secret of [accessToken, refreshToken, credentials[0].access_token_encrypted, credentials[0].refresh_token_encrypted]) {
        expect(publicAndLogs.includes(secret)).toBe(false);
      }
    } finally {
      spies.forEach(spy => spy.mockRestore());
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // A. Token endpoint non-2xx
  // ─────────────────────────────────────────────────────────────────────────
  it('A: token endpoint failure -> 502, no integration/installation persisted, state already burned', async () => {
    const shopDomain = `oauth-cb-tokenfail-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);

    programAxios({ token: { reject: new Error('Request failed with status code 500') } });

    const res = await callback({ code: 'fake-oauth-code', state, shop: shopDomain });

    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'Failed to exchange OAuth token' });

    const c = await counts(shopId);
    expect(c.integrationsShopify).toBe(0);
    expect(c.installations).toBe(0);
    // CURRENT implementation: state is burned during validation, BEFORE token exchange.
    expect(await oauthStateRows(state)).toBe(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // B. Missing access_token in token response
  // ─────────────────────────────────────────────────────────────────────────
  it('B: token response without access_token -> 502, NO GraphQL identity call, no persistence, state burned (OBS-162B-1)', async () => {
    const shopDomain = `oauth-cb-noatoken-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);

    // No `graphql` mock — after OBS-162B-1 the identity lookup must not fire when
    // Shopify returned no access token.
    programAxios({ token: { resolve: { data: { ...ROTATING_TOKEN_DEFAULTS, scope: FULL_GRANT_STRING } } } });

    const res = await callback({ code: 'fake-oauth-code', state, shop: shopDomain });

    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'Failed to exchange OAuth token' });

    // Exactly one axios.post — the token endpoint — and never `/graphql.json`.
    expect(axiosPost).toHaveBeenCalledTimes(1);
    expect(String(axiosPost.mock.calls[0][0])).toContain(TOKEN_URL_FRAGMENT);
    for (const call of axiosPost.mock.calls) {
      expect(String(call[0])).not.toContain(GRAPHQL_URL_FRAGMENT);
    }

    const c = await counts(shopId);
    expect(c.integrationsShopify).toBe(0);
    expect(c.installations).toBe(0);
    expect(await oauthStateRows(state)).toBe(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // C. Missing read_locations (fail-closed scope enforcement in the callback)
  // ─────────────────────────────────────────────────────────────────────────
  it('C: grant missing only read_locations -> 403 insufficient-permissions, SECURITY audit names read_locations, NO GraphQL call, no partial state (OBS-162B-2)', async () => {
    const shopDomain = `oauth-cb-noloc-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);

    // No `graphql` mock — scope validation fails before the identity lookup.
    programAxios({
      token: {
        resolve: {
          data: {
            ...ROTATING_TOKEN_DEFAULTS,
            access_token: 'fake-shopify-access-token-noloc',
            scope: GRANT_WITHOUT_READ_LOCATIONS,
          },
        },
      },
    });

    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const res = await callback({ code: 'fake-oauth-code', state, shop: shopDomain });
    const auditLines = logSpy.mock.calls
      .filter((a) => a[0] === '[AUDIT]')
      .map((a) => String(a[1]));
    logSpy.mockRestore();

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: 'Shopify did not grant all required permissions',
    });
    // The HTTP response must not leak the internal missing-scope names.
    const bodyStr = JSON.stringify(res.body);
    expect(bodyStr).not.toContain('read_locations');
    expect(bodyStr).not.toContain('SHOPIFY_REQUIRED_SCOPES_MISSING');

    const insufficient = auditLines.filter((l) =>
      l.includes('"event":"oauth_scopes_insufficient"'),
    );
    expect(insufficient).toHaveLength(1);
    const audited = JSON.parse(insufficient[0]);
    expect(audited.level).toBe('SECURITY');
    expect(audited.userId).toBe(userId);
    expect(audited.metadata.platform).toBe('shopify');
    expect(audited.metadata.reason).toBe('required_scopes_missing');
    expect(audited.metadata.missing).toEqual(['read_locations']);

    // Identity endpoint never touched.
    for (const call of axiosPost.mock.calls) {
      expect(String(call[0])).not.toContain(GRAPHQL_URL_FRAGMENT);
    }

    const c = await counts(shopId);
    expect(c.integrationsShopify).toBe(0);
    expect(c.installations).toBe(0);
    expect(await oauthStateRows(state)).toBe(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // C2. Empty / missing granted-scope value (route-level, OBS-162B-2)
  // ─────────────────────────────────────────────────────────────────────────
  it('C2: token response with an empty scope string -> same 403 public contract, SECURITY audit distinguishes the missing/empty grant, no GraphQL call, no partial state', async () => {
    const shopDomain = `oauth-cb-noscope-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);

    programAxios({
      token: {
        resolve: {
          data: { ...ROTATING_TOKEN_DEFAULTS, access_token: 'fake-shopify-access-token-noscope', scope: '' },
        },
      },
    });

    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const res = await callback({ code: 'fake-oauth-code', state, shop: shopDomain });
    const auditLines = logSpy.mock.calls
      .filter((a) => a[0] === '[AUDIT]')
      .map((a) => String(a[1]));
    logSpy.mockRestore();

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: 'Shopify did not grant all required permissions',
    });

    const insufficient = auditLines.filter((l) =>
      l.includes('"event":"oauth_scopes_insufficient"'),
    );
    expect(insufficient).toHaveLength(1);
    const audited = JSON.parse(insufficient[0]);
    expect(audited.level).toBe('SECURITY');
    expect(audited.metadata.reason).toBe('no_granted_scopes');
    // No fabricated missing-scope list for an empty grant.
    expect(audited.metadata.missing).toBeUndefined();

    for (const call of axiosPost.mock.calls) {
      expect(String(call[0])).not.toContain(GRAPHQL_URL_FRAGMENT);
    }

    const c = await counts(shopId);
    expect(c.integrationsShopify).toBe(0);
    expect(c.installations).toBe(0);
    expect(await oauthStateRows(state)).toBe(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // D. Unknown state
  // ─────────────────────────────────────────────────────────────────────────
  it('D: unknown state -> 403, no persistence, the legitimate state is untouched', async () => {
    const shopDomain = `oauth-cb-unknown-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const realState = await readOAuthState(userId);

    // No axios call is expected — validation rejects before token exchange.
    programAxios({});

    const res = await callback({
      code: 'fake-oauth-code',
      state: `does-not-exist-${Date.now()}`,
      shop: shopDomain,
    });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Invalid or reused OAuth state' });
    expect(axiosPost).not.toHaveBeenCalled();

    const c = await counts(shopId);
    expect(c.integrationsShopify).toBe(0);
    expect(c.installations).toBe(0);
    // The real state seeded by the install endpoint is still present/unconsumed.
    expect(await oauthStateRows(realState)).toBe(1);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // E. Burned state (replay)
  // ─────────────────────────────────────────────────────────────────────────
  it('E: replaying a burned state -> 403, no duplicate persistence', async () => {
    const shopDomain = `oauth-cb-replay-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);

    programAxios({
      token: {
        resolve: {
          data: {
            ...ROTATING_TOKEN_DEFAULTS,
            access_token: 'fake-shopify-access-token-replay',
            scope: FULL_GRANT_STRING,
          },
        },
      },
      graphql: graphqlOk(shopDomain),
    });

    const first = await callback({ code: 'fake-oauth-code', state, shop: shopDomain });
    expect(first.status).toBe(302);
    expect(await oauthStateRows(state)).toBe(0);

    const afterFirst = await counts(shopId);
    expect(afterFirst.integrationsShopify).toBe(1);
    expect(afterFirst.installations).toBe(1);

    const replay = await callback({ code: 'fake-oauth-code', state, shop: shopDomain });
    expect(replay.status).toBe(403);
    expect(replay.body).toEqual({ error: 'Invalid or reused OAuth state' });

    const afterReplay = await counts(shopId);
    expect(afterReplay.integrationsShopify).toBe(1);
    expect(afterReplay.installations).toBe(1);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // S6 — reconnect / reinstall: a second valid callback MERGES, never duplicates
  // ─────────────────────────────────────────────────────────────────────────
  it('S6: a second valid callback for the same shop merges the integration + installation metadata (uninstalled_at cleared, scopes refreshed) and emits a second sync_requested — no tenant/warehouse duplication', async () => {
    const shopDomain = `oauth-cb-reconnect-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state1 = await readOAuthState(userId);

    programAxios({
      token: {
        resolve: {
          data: {
            ...ROTATING_TOKEN_DEFAULTS,
            access_token: 'fake-shopify-access-token-first',
            scope: FULL_GRANT_STRING,
          },
        },
      },
      graphql: graphqlOk(shopDomain),
    });
    const first = await callback({ code: 'fake-oauth-code', state: state1, shop: shopDomain });
    expect(first.status).toBe(302);

    const installAfterFirst = await withTenant(shopId, (trx) =>
      trx('shopify_app_installations').where({ shop_id: shopId }).first(),
    );
    expect(installAfterFirst.uninstalled_at).toBeNull();
    // Simulate a prior uninstall so the merge's uninstalled_at clear is exercised.
    await withTenant(shopId, (trx) =>
      trx('shopify_app_installations')
        .where({ shop_id: shopId })
        .update({ uninstalled_at: new Date() }),
    );

    // New valid state for the SAME user + shop_domain (reinstall through the
    // App Store entry).
    const state2 = `reconnect-state-${Date.now()}`;
    await seedOAuthState({ userId, shopDomain, state: state2, installSource: 'app_store' });

    programAxios({
      token: {
        resolve: {
          data: {
            ...ROTATING_TOKEN_DEFAULTS,
            access_token: 'fake-shopify-access-token-second',
            scope: FULL_GRANT_STRING,
          },
        },
      },
      graphql: graphqlOk(shopDomain),
    });
    const second = await callback({ code: 'fake-oauth-code-2', state: state2, shop: shopDomain });
    expect(second.status).toBe(302);

    // --- merge, not duplicate ---
    const c = await counts(shopId);
    expect(c.shops).toBe(1);
    expect(c.integrationsShopify).toBe(1);
    expect(c.installations).toBe(1);
    expect(c.warehouses).toBe(1);
    expect(c.warehouseLocations).toBe(1);
    expect(c.binLocations).toBe(0);

    const installAfterSecond = await withTenant(shopId, (trx) =>
      trx('shopify_app_installations').where({ shop_id: shopId }).first(),
    );
    expect(installAfterSecond.uninstalled_at).toBeNull();
    expect(installAfterSecond.scopes).toBe(EFFECTIVE_SCOPES_SORTED);
    // --- a second sync_requested event exists ---
    const events = await syncRequestedEvents(shopId);
    expect(events.length).toBe(2);
    for (const ev of events) {
      expect(await outboxRowsForEvent(shopId, Number(ev.id))).toHaveLength(1);
    }
    // --- GH-1068 T3-B: the reinstall's finalizer intent supersedes the install intent ---
    const intents = await syncDispatchIntents(shopId);
    expect(intents.map(intent => intent.event_payload.source)).toEqual(['install', 'reconnect']);
    expect(intents.every(intent => Number(intent.event_payload.integration_id)
      === Number(intents[0].event_payload.integration_id))).toBe(true);

    expect(await oauthStateRows(state1)).toBe(0);
    expect(await oauthStateRows(state2)).toBe(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Redaction — OBS-162B-3
  // ─────────────────────────────────────────────────────────────────────────
  it('token-exchange failure: the raw Axios error (client_secret + OAuth code) never reaches console.error; safe diagnostics remain', async () => {
    const shopDomain = `oauth-cb-redact-token-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);

    const axiosError = Object.assign(
      new Error('Request failed with status code 400'),
      {
        isAxiosError: true,
        code: 'ERR_BAD_REQUEST',
        response: {
          status: 400,
          data: {
            error: 'invalid_request',
            error_description: `authorization code ${SENTINEL_OAUTH_CODE} rejected`,
          },
        },
        config: {
          url: `https://${shopDomain}/admin/oauth/access_token`,
          data: JSON.stringify({
            client_id: 'ci-key',
            client_secret: SENTINEL_CLIENT_SECRET,
            code: SENTINEL_OAUTH_CODE,
          }),
          headers: { 'Content-Type': 'application/json' },
        },
        request: {
          _header: `POST /admin/oauth/access_token HTTP/1.1\r\nbody=${SENTINEL_CLIENT_SECRET}`,
        },
      },
    );
    programAxios({ token: { reject: axiosError } });

    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await callback({ code: SENTINEL_OAUTH_CODE, state, shop: shopDomain });
    const logged = canonicaliseCalls(errSpy.mock.calls);
    errSpy.mockRestore();

    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'Failed to exchange OAuth token' });

    for (const needle of [
      SENTINEL_CLIENT_SECRET,
      SENTINEL_OAUTH_CODE,
      'client_secret',
      'error_description',
      '_header',
      '"config"',
      '"request"',
    ]) {
      expect(logged).not.toContain(needle);
    }
    // Safe diagnostics survive.
    expect(logged).toContain('[OAuth] Token exchange failed');
    expect(logged).toContain('Request failed with status code 400');
    expect(logged).toContain('400');
    expect(logged).toContain('ERR_BAD_REQUEST');

    const c = await counts(shopId);
    expect(c.integrationsShopify).toBe(0);
    expect(c.installations).toBe(0);
  });

  it('identity/GID lookup failure fails closed before provider-state persistence and never leaks the merchant Admin token', async () => {
    const shopDomain = `oauth-cb-redact-gql-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);

    const gqlError = Object.assign(
      new Error('Request failed with status code 401'),
      {
        isAxiosError: true,
        code: 'ERR_BAD_REQUEST',
        response: { status: 401, data: { errors: [{ message: 'unauthorized' }] } },
        config: {
          url: `https://${shopDomain}/admin/api/2024-01/graphql.json`,
          data: JSON.stringify({ query: '{ shop { id } }' }),
          headers: {
            'X-Shopify-Access-Token': SENTINEL_ADMIN_TOKEN,
            'Content-Type': 'application/json',
          },
        },
      },
    );
    programAxios({
      token: {
        resolve: {
          data: { ...ROTATING_TOKEN_DEFAULTS, access_token: SENTINEL_ADMIN_TOKEN, scope: FULL_GRANT_STRING },
        },
      },
      graphql: { reject: gqlError },
    });

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await callback({ code: 'fake-oauth-code', state, shop: shopDomain });
    const logged = canonicaliseCalls(warnSpy.mock.calls);
    warnSpy.mockRestore();

    // ARCH-04: canonical Shop GID is required installation infrastructure.
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'Failed to verify Shopify shop identity' });

    for (const needle of [
      SENTINEL_ADMIN_TOKEN,
      'X-Shopify-Access-Token',
      '"headers"',
      '"config"',
      '"request"',
    ]) {
      expect(logged).not.toContain(needle);
    }
    expect(logged).toContain(
      '[OAuth] Failed to fetch Shopify currency/identity/GID',
    );
    expect(logged).toContain('401');

    // Failed identity verification must not persist provider state or finalize OAuth.
    const c = await counts(shopId);
    expect(c.integrationsShopify).toBe(0);
    expect(c.installations).toBe(0);
    const credentials = await withTenant(shopId, (trx) =>
      trx('shopify_admin_credentials').where({ shop_id: shopId }).select('id'),
    );
    expect(credentials).toHaveLength(0);
    expect(billingFetch).not.toHaveBeenCalled();
    expect(await syncRequestedEvents(shopId)).toHaveLength(0);
    expect(await oauthStateRows(state)).toBe(0);
  });

  // SHOP-REVIEW-AUTH-01 — RED-2: expiring offline acquisition only.
  it('requests an expiring offline Shopify credential during token exchange', async () => {
    const shopDomain = `oauth-cb-red2a-${Date.now()}.myshopify.com`;
    const { userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);
    programAxios({
      token: tokenOk('fake-shopify-expiring-access-red2a', FULL_GRANT_STRING),
      graphql: graphqlOk(shopDomain),
    });

    const res = await callback({ code: 'fake-oauth-code-red2a', state, shop: shopDomain });
    expect(res.status).toBe(302);
    const exchanges = axiosPost.mock.calls.filter(call =>
      String(call[0]) === `https://${shopDomain}/admin/oauth/access_token`);
    expect(exchanges).toHaveLength(1);
    const body = exchanges[0][1];
    // Check presence without exposing environment-supplied credentials.
    expect(typeof body.client_id).toBe('string');
    expect(body.client_id.length).toBeGreaterThan(0);
    expect(typeof body.client_secret).toBe('string');
    expect(body.client_secret.length).toBeGreaterThan(0);
    expect(body.code).toBe('fake-oauth-code-red2a');
    expect(body.expiring).toBe(1);
  });

  it('persists one complete canonical rotating credential pair for a successful OAuth grant', async () => {
    const shopDomain = `oauth-cb-red2b-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);
    const accessToken = 'fake-shopify-expiring-access-red2';
    const refreshToken = 'fake-shopify-expiring-refresh-red2';
    const grant = tokenOk(accessToken, FULL_GRANT_STRING, refreshToken);
    const beforeState = await counts(shopId);
    expect(beforeState.integrationsShopify).toBe(0);
    expect(beforeState.installations).toBe(0);
    const beforeCredentials = await withTenant(shopId, trx =>
      trx('shopify_admin_credentials').where({ shop_id: shopId }).select('*'));
    expect(beforeCredentials).toHaveLength(0);
    programAxios({ token: grant, graphql: graphqlOk(shopDomain) });

    const before = Date.now();
    const res = await callback({ code: 'fake-oauth-code-red2b', state, shop: shopDomain });
    const after = Date.now();
    expect(res.status).toBe(302);
    const installation = await withTenant(shopId, trx =>
      trx('shopify_app_installations').where({ shop_id: shopId }).first());
    expect(installation).toBeTruthy();
    const credentials = await withTenant(shopId, trx =>
      trx('shopify_admin_credentials').where({ shop_id: shopId }).select('*'));
    expect(credentials).toHaveLength(1);
    const credential = credentials[0];
    expect(credential.shop_id).toBe(shopId);
    expect(credential.installation_id).toBe(installation.id);
    for (const [encrypted, plaintext] of [
      [credential.access_token_encrypted, accessToken],
      [credential.refresh_token_encrypted, refreshToken],
    ]) {
      expect(typeof encrypted).toBe('string');
      expect(encrypted.length).toBeGreaterThan(0);
      expect(encrypted).not.toBe(plaintext);
      expect(encrypted).not.toContain(plaintext);
      const payload = JSON.parse(encrypted);
      for (const field of ['ciphertext', 'iv', 'auth_tag']) {
        expect(typeof payload[field]).toBe('string');
        expect(payload[field].length).toBeGreaterThan(0);
      }
      expect(payload.key_version).toBe('v1');
      expect(decrypt(encrypted, 'shopify.dev')).toBe(plaintext);
    }
    expect(credential.granted_scopes).toBe(EFFECTIVE_SCOPES_SORTED);
    const toleranceMs = 2000;
    for (const [expiry, seconds] of [
      [credential.access_expires_at, grant.resolve.data.expires_in],
      [credential.refresh_expires_at, grant.resolve.data.refresh_token_expires_in],
    ] as const) {
      const timestamp = new Date(expiry).getTime();
      expect(Number.isFinite(timestamp)).toBe(true);
      expect(timestamp).toBeGreaterThanOrEqual(before + seconds * 1000 - toleranceMs);
      expect(timestamp).toBeLessThanOrEqual(after + seconds * 1000 + toleranceMs);
    }
  });

  it('fails closed when refresh_token is missing from an otherwise complete token response', async () => {
    const shopDomain = `oauth-cb-red2c-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);
    const complete = tokenOk('fake-shopify-expiring-access-red2c', FULL_GRANT_STRING);
    const { refresh_token: omitted, ...data } = complete.resolve.data;
    expect(omitted).toBeDefined();
    const beforeState = await counts(shopId);
    expect(beforeState.integrationsShopify).toBe(0);
    expect(beforeState.installations).toBe(0);
    const beforeCredentials = await withTenant(shopId, trx =>
      trx('shopify_admin_credentials').where({ shop_id: shopId }).select('id'));
    expect(beforeCredentials).toHaveLength(0);
    programAxios({
      token: { resolve: { data } },
      graphql: graphqlOk(shopDomain),
    });

    const res = await callback({ code: 'fake-oauth-code-red2c', state, shop: shopDomain });
    const afterState = await counts(shopId);
    const credentials = await withTenant(shopId, trx =>
      trx('shopify_admin_credentials').where({ shop_id: shopId }).select('id'));
    // Collect every boundary before asserting, so RED evidence includes HTTP,
    // identity lookup and all three fixture-scoped persistence surfaces.
    expect({
      status: res.status,
      body: res.body,
      adminGraphqlRequests: axiosPost.mock.calls.filter(call =>
        String(call[0]).includes(GRAPHQL_URL_FRAGMENT)).length,
      integrationsShopify: afterState.integrationsShopify,
      installations: afterState.installations,
      canonicalCredentials: credentials.length,
    }).toEqual({
      status: 502,
      body: { error: 'Failed to exchange OAuth token' },
      adminGraphqlRequests: 0,
      integrationsShopify: 0,
      installations: 0,
      canonicalCredentials: 0,
    });
  });

  it('fails closed when expires_in is missing from an otherwise complete rotating token response', async () => {
    const shopDomain = `oauth-cb-red2d-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);
    const complete = tokenOk('fake-shopify-expiring-access-red2d', FULL_GRANT_STRING);
    const { expires_in: omitted, ...data } = complete.resolve.data;
    expect(omitted).toBeDefined();
    const beforeState = await counts(shopId);
    expect(beforeState.integrationsShopify).toBe(0);
    expect(beforeState.installations).toBe(0);
    const beforeCredentials = await withTenant(shopId, trx =>
      trx('shopify_admin_credentials').where({ shop_id: shopId }).select('id'));
    expect(beforeCredentials).toHaveLength(0);
    programAxios({
      token: { resolve: { data } },
      graphql: graphqlOk(shopDomain),
    });

    const res = await callback({ code: 'fake-oauth-code-red2d', state, shop: shopDomain });
    const afterState = await counts(shopId);
    const credentials = await withTenant(shopId, trx =>
      trx('shopify_admin_credentials').where({ shop_id: shopId }).select('id'));
    // Collect every boundary before asserting, so RED evidence includes HTTP,
    // identity lookup and all three fixture-scoped persistence surfaces.
    expect({
      status: res.status,
      body: res.body,
      adminGraphqlRequests: axiosPost.mock.calls.filter(call =>
        String(call[0]).includes(GRAPHQL_URL_FRAGMENT)).length,
      integrationsShopify: afterState.integrationsShopify,
      installations: afterState.installations,
      canonicalCredentials: credentials.length,
    }).toEqual({
      status: 502,
      body: { error: 'Failed to exchange OAuth token' },
      adminGraphqlRequests: 0,
      integrationsShopify: 0,
      installations: 0,
      canonicalCredentials: 0,
    });
  });

  it('fails closed when refresh_token_expires_in is missing from an otherwise complete rotating token response', async () => {
    const shopDomain = `oauth-cb-red2e-${Date.now()}.myshopify.com`;
    const { shopId, userId } = await installFreshShop(shopDomain);
    const state = await readOAuthState(userId);
    const complete = tokenOk('fake-shopify-expiring-access-red2e', FULL_GRANT_STRING);
    const { refresh_token_expires_in: omitted, ...data } = complete.resolve.data;
    expect(omitted).toBeDefined();
    const beforeState = await counts(shopId);
    expect(beforeState.integrationsShopify).toBe(0);
    expect(beforeState.installations).toBe(0);
    const beforeCredentials = await withTenant(shopId, trx =>
      trx('shopify_admin_credentials').where({ shop_id: shopId }).select('id'));
    expect(beforeCredentials).toHaveLength(0);
    programAxios({
      token: { resolve: { data } },
      graphql: graphqlOk(shopDomain),
    });

    const res = await callback({ code: 'fake-oauth-code-red2e', state, shop: shopDomain });
    const afterState = await counts(shopId);
    const credentials = await withTenant(shopId, trx =>
      trx('shopify_admin_credentials').where({ shop_id: shopId }).select('id'));
    // Collect every boundary before asserting, so RED evidence includes HTTP,
    // identity lookup and all three fixture-scoped persistence surfaces.
    expect({
      status: res.status,
      body: res.body,
      adminGraphqlRequests: axiosPost.mock.calls.filter(call =>
        String(call[0]).includes(GRAPHQL_URL_FRAGMENT)).length,
      integrationsShopify: afterState.integrationsShopify,
      installations: afterState.installations,
      canonicalCredentials: credentials.length,
    }).toEqual({
      status: 502,
      body: { error: 'Failed to exchange OAuth token' },
      adminGraphqlRequests: 0,
      integrationsShopify: 0,
      installations: 0,
      canonicalCredentials: 0,
    });
  });
});

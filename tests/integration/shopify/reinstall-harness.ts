/**
 * Shared provider-mocked Shopify harness for the F1 reinstall and C1 privacy contracts.
 * Each suite declares its own jest.mock() boundaries (axios, Redis) before importing this.
 */
import crypto from 'crypto';
import request from 'supertest';
import axios from 'axios';
import knexFactory from 'knex';
import { createApp } from 'api-src/bootstrap/express';
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { SHOPIFY_REQUIRED_SCOPES } from 'api-src/services/shopify/shopifyScopes';
import { closeShopifyReconnectExecutor } from 'api-src/services/shopify/shopifyReconnectExecutor.db';
import { handleAppUninstalled } from 'api-src/api/shopify/handlers/handleAppUninstalled';
import 'api-src/api/shopify/shopify.webhook';

export const app = createApp();
export const axiosPost = (axios as unknown as { post: jest.Mock }).post;
const realFetch = global.fetch;
const FULL_GRANT = [...SHOPIFY_REQUIRED_SCOPES].join(',');
const PARTNER_GRAPHQL_URL = 'https://partners.shopify.com/123/api/2026-07/graphql.json';

// Read-only post-state (and the one shared-account fixture), independent of RLS.
export const admin = knexFactory({ client: 'pg', pool: { min: 0, max: 3 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: String(process.env.PGMIGRATION_PASSWORD || '') } });

/**
 * Suites share one database and the workers scan every shop, so this harness's shops must
 * leave no work behind: pending uninstall checks, undispatched sync intents, failed receipts.
 */
export async function retireRetainedWork() {
  const shops = admin('shopify_app_installations').where('shop_domain', 'like', 'f1-%').select('shop_id');
  await admin('shopify_uninstall_verifications').whereIn('shop_id', shops).del();
  await admin('integration_webhook_events').whereIn('shop_id', shops).whereIn('processing_status', ['received', 'failed']).del();
  await admin('domain_event_outbox').whereIn('domain_event_id', admin('domain_events').whereIn('shop_id', shops)
    .where({ event_type: 'integration/sync_dispatch_requested' }).select('id')).del();
}

export function useShopifyHarness() {
 beforeAll(() => {
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_/);
  process.env.SHOPIFY_API_SECRET ||= 'test_shopify_secret';
  process.env.SHOPIFY_API_KEY ||= 'test_shopify_key';
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'test_shopify_webhook_secret';
  process.env.API_URL ||= 'https://api.test';
  process.env.FRONTEND_URL ||= 'https://app.test';
  process.env.JWT_SECRET ||= 'test_jwt_secret';
  process.env.JWT_REFRESH_SECRET ||= 'test_jwt_refresh_secret';
  process.env.ENCRYPTION_KEY ||= 'test-encryption-key-0123456789abcdef';
  process.env.SHOPIFY_PARTNER_ORG_ID = '123';
  process.env.SHOPIFY_APP_GID = 'gid://shopify/App/320563019777';
  process.env.SHOPIFY_PARTNER_API_ACCESS_TOKEN = 'test-partner-token-not-real';
  process.env.APP_BASE_URL = 'https://webhooks.provider-mocked.example';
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
  await retireRetainedWork();
  (global as unknown as { fetch: unknown }).fetch = realFetch;
  await closeShopifyReconnectExecutor();
  await admin.destroy();
  await db.destroy();
 });
}

// ───────────────────────── Shopify harness ─────────────────────────

export type Person = { id: number; account_owner: boolean; collaborator: boolean; email_verified: boolean };
let person = 700_000;
export const founder = (): Person => ({ id: ++person, account_owner: true, collaborator: false, email_verified: true });
export const staff = (): Person => ({ id: ++person, account_owner: false, collaborator: false, email_verified: true });
export const collaborator = (): Person => ({ id: ++person, account_owner: false, collaborator: true, email_verified: true });

export const shopGid = (domain: string) =>
  `gid://shopify/Shop/${parseInt(crypto.createHash('sha256').update(domain).digest('hex').slice(0, 10), 16)}`;
export const newDomain = () => `f1-${crypto.randomBytes(6).toString('hex')}.myshopify.com`;
let client = 0;
export const ip = () => `198.51.${100 + Math.floor(++client / 250)}.${(client % 250) + 1}`;

/** `people` maps an online authorization code to the person who granted it. */
export const people = new Map<string, Person>();
/** What the provider answers as the shop's timezone. */
export const provided: { ianaTimezone: unknown } = { ianaTimezone: 'UTC' };
export function programProvider() {
  axiosPost.mockReset();
  axiosPost.mockImplementation(async (url: unknown, body: any) => {
    const href = String(url);
    const domain = new URL(href).hostname;
    if (href.includes('/admin/oauth/access_token')) {
      const code = typeof body === 'string' ? new URLSearchParams(body).get('code') : body?.code ?? body?.get?.('code');
      const user = people.get(String(code));
      return { data: {
        access_token: `access-${crypto.randomBytes(6).toString('hex')}`, scope: FULL_GRANT, expires_in: 3600,
        refresh_token: `refresh-${crypto.randomBytes(6).toString('hex')}`, refresh_token_expires_in: 2_592_000,
        ...(user ? { associated_user_scope: FULL_GRANT, associated_user: { ...user, first_name: 'Person',
          last_name: String(user.id), email: `person-${user.id}@red.example`, locale: 'en' } } : {}),
      } };
    }
    if (href.includes('/graphql.json')) {
      return { data: { data: { shop: { id: shopGid(domain), currencyCode: 'USD', name: 'F1 Store',
        contactEmail: `contact+${domain}@red.example`, ianaTimezone: provided.ianaTimezone } } } };
    }
    throw new Error(`PROVIDER_NETWORK_ESCAPE_BLOCKED:${href}`);
  });
}

export function signed(params: Record<string, string>) {
  const message = Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('&');
  return { ...params, hmac: crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(message).digest('hex') };
}

export type Browser = Map<string, string>;
export function remember(browser: Browser, res: request.Response) {
  for (const c of ((res.headers['set-cookie'] ?? []) as unknown as string[])) {
    const [pair] = c.split(';'); const i = pair.indexOf('=');
    if (/max-age=0|expires=thu, 01 jan 1970/i.test(c)) browser.delete(pair.slice(0, i));
    else browser.set(pair.slice(0, i), pair.slice(i + 1));
  }
}
export const cookieHeader = (browser: Browser) => [...browser.entries()].map(([k, v]) => `${k}=${v}`).join('; ');

export function install(domain: string, browser: Browser) {
  return request(app).get('/api/v1/integrations/shopify/install').set('X-Forwarded-For', ip())
    .query(signed({ shop: domain, timestamp: String(Math.floor(Date.now() / 1000)) })).redirects(0)
    .then(res => { remember(browser, res); return res; });
}
export async function callback(domain: string, state: string, browser: Browser, user: Person) {
  const code = `code-${crypto.randomBytes(6).toString('hex')}`;
  people.set(code, user);
  let req = request(app).get('/api/v1/integrations/oauth/callback/shopify').set('X-Forwarded-For', ip())
    .query(signed({ code, state, shop: domain, timestamp: String(Math.floor(Date.now() / 1000)) })).redirects(0);
  if (browser.size) req = req.set('Cookie', cookieHeader(browser));
  const res = await req;
  remember(browser, res);
  return res;
}
export const authorizeState = (res: request.Response, domain: string): string | null => {
  if (res.status !== 302 || !res.headers.location) return null;
  const url = new URL(String(res.headers.location), 'https://relative.invalid');
  return url.hostname === domain && url.pathname === '/admin/oauth/authorize' ? url.searchParams.get('state') : null;
};

export interface Session { token: string; refreshToken: string }
/** Signed App Store / Admin entry, following every authorization hop the app asks for. */
export async function journey(domain: string, user: Person): Promise<{ session: Session | null; final: request.Response; states: string[] }> {
  programProvider();
  const browser: Browser = new Map();
  let res = await install(domain, browser);
  const states: string[] = [];
  for (let hop = 0; hop < 4; hop += 1) {
    const state = authorizeState(res, domain);
    if (!state) break;
    states.push(state);
    res = await callback(domain, state, browser, user);
  }
  const handoff = [...browser.keys()].map(k => /^shopifyHandoff_([0-9a-f]{32})$/.exec(k)?.[1]).find(Boolean);
  if (!handoff) return { session: null, final: res, states };
  const ex = await request(app).post('/api/v1/auth/shopify/handoff').set('X-Forwarded-For', ip())
    .set('Cookie', cookieHeader(browser)).send({ handoff });
  const refresh = ((ex.headers['set-cookie'] ?? []) as unknown as string[]).find(c => c.startsWith('refreshToken='));
  return { final: res, states, session: ex.status === 200
    ? { token: ex.body.accessToken, refreshToken: (refresh ?? '').split(';')[0].slice('refreshToken='.length) } : null };
}

export const useSession = (s: Session) => request(app).get('/api/v1/members/me/preferences')
  .set('Authorization', `Bearer ${s.token}`);
export const refreshSession = (s: Session) => request(app).post('/api/v1/auth/refresh_token').set('X-Forwarded-For', ip())
  .set('Cookie', `refreshToken=${s.refreshToken}`);

// ───────────────────────── Fixtures and post-state ─────────────────────────

export async function shopIdOf(domain: string): Promise<number> {
  const r = await systemQuery(db.raw('SELECT shop_id FROM public.resolve_shopify_reinstall_shop(?)', [domain]));
  return Number(r.rows[0]?.shop_id);
}
export const count = async (table: string, where: Record<string, unknown>) =>
  Number((await admin(table).where(where).count('* as c').first())?.c);
export const activeOwners = (shopId: number) =>
  admin('shop_memberships').where({ shop_id: shopId, role: 'owner' }).whereNull('revoked_at').select('user_id');
export const subscription = (shopId: number) =>
  admin('shop_subscriptions').where({ shop_id: shopId }).first('tier', 'status', 'trial_ends_at');

/** First install completed through the real path, with one piece of business data. */
export async function installedWorkspace() {
  const domain = newDomain();
  const who = founder();
  const first = await journey(domain, who);
  expect(first.session).not.toBeNull();
  const shopId = await shopIdOf(domain);
  const owners = await activeOwners(shopId);
  expect(owners).toHaveLength(1);
  const customerEmail = `customer-${crypto.randomBytes(4).toString('hex')}@red.example`;
  await withTenant(shopId, trx => trx('customers').insert({ shop_id: shopId,
    external_customer_id: crypto.randomBytes(32).toString('hex'), email: customerEmail }));
  return { domain, who, shopId, ownerId: Number(owners[0].user_id), session: first.session!, customerEmail };
}
export type Workspace = Awaited<ReturnType<typeof installedWorkspace>>;

/** The canonical fence that an owner Disconnect applies after Shopify confirms the uninstall. */
export const fencedUninstall = (w: Workspace) => withTenant(w.shopId, trx => handleAppUninstalled(w.shopId, trx));

export const shopRedactBody = (w: Workspace) => JSON.stringify({ shop_id: 1, shop_domain: w.domain });
export function webhook(w: Workspace, topic: string, payload: string) {
  return request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json').set('X-Shopify-Topic', topic)
    .set('X-Shopify-Shop-Domain', w.domain).set('X-Shopify-Webhook-Id', crypto.randomUUID())
    .set('X-Shopify-Triggered-At', new Date().toISOString())
    .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', process.env.SHOPIFY_WEBHOOK_SECRET!)
      .update(payload).digest('base64'))
    .send(payload);
}
export const redactReceipts = (w: Workspace) => admin('shopify_privacy_requests')
  .where({ shop_id: w.shopId, topic: 'shop/redact' }).orderBy('created_at')
  .select('id', 'status', 'error_code', 'db_redacted_at');

export async function erase(w: Workspace) {
  await fencedUninstall(w);
  expect((await webhook(w, 'shop/redact', shopRedactBody(w))).status).toBe(200);
  // Setup proof: the erasure really happened before any reinstall is attempted.
  expect((await redactReceipts(w))[0]).toMatchObject({ error_code: 'EXTERNAL_ERASURE_OUTSTANDING' });
  expect(await count('users', { id: w.ownerId })).toBe(0);
  expect(await count('shop_memberships', { shop_id: w.shopId })).toBe(0);
  expect(await count('customers', { shop_id: w.shopId })).toBe(0);
}

export async function expectOneFreshWorkspace(w: Workspace, who: Person) {
  const shopId = await shopIdOf(w.domain);
  const owners = await activeOwners(shopId);
  expect(owners).toHaveLength(1);
  expect(await count('shopify_app_installations', { shop_domain: w.domain })).toBe(1);
  expect(await admin('shopify_app_installations').where({ shop_domain: w.domain }).first('uninstalled_at'))
    .toEqual({ uninstalled_at: null });
  const bound = await admin('shop_founder_identity').where({ shop_id: shopId }).select('shopify_user_id', 'founder_user_id');
  expect(bound).toHaveLength(1);
  expect(String(bound[0].shopify_user_id)).toBe(String(who.id));
  expect(Number(bound[0].founder_user_id)).toBe(Number(owners[0].user_id));
  return shopId;
}

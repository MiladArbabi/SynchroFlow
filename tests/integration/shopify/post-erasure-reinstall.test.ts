/**
 * SF-L2-CONNECTION-PRIVACY-UX-001 F1 — post-erasure reinstall integrity. RED regression contract.
 *
 * Disposable DB, provider-mocked. Every install, OAuth callback, session and privacy
 * webhook goes through the real Express app; only the Shopify network boundary and Redis
 * are doubled. Harness reused from shopify-launch-identity-red.test.ts. No row that the
 * install path is meant to provision is written by this suite.
 *
 * The journey helper follows whatever Shopify authorization hops the app asks for, so the
 * contract does not prescribe the order of the offline and online grants.
 *
 * GUARD = expected to pass at HEAD. RED = expected to fail at HEAD.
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

jest.mock('@lasyncro/backend-core/services/redis.client.js', () => ({
  getRedisClient: () => ({ get: async () => null, set: async () => 'OK', del: async () => 1 }),
}));

// The queue and the sync orchestrator are doubled so the real sync consumer can be driven.
const mockChannel = { consume: jest.fn(async () => ({ consumerTag: 'f1' })), ack: jest.fn(),
  nack: jest.fn(), cancel: jest.fn(async () => undefined), sendToQueue: jest.fn(async () => true) };
jest.mock('api-src/queue', () => ({
  ...jest.requireActual('api-src/queue'), getQueueChannel: () => mockChannel }));
jest.mock('api-src/services/shopify-sync-orchestrator.service', () => ({
  performSmartSync: jest.fn(async () => undefined) }));

import crypto from 'crypto';
import request from 'supertest';
import { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { ensurePostErasureBaseline } from 'api-src/services/shopify/shopifyPostErasureReinstall.service';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import {
  admin, app, authorizeState, activeOwners, callback, collaborator, cookieHeader, count, erase,
  expectOneFreshWorkspace, fencedUninstall, founder, install, installedWorkspace, ip, journey,
  programProvider, redactReceipts, refreshSession, shopIdOf, shopRedactBody, staff, subscription,
  useSession, useShopifyHarness, webhook, type Browser, type Workspace,
} from './reinstall-harness';

jest.setTimeout(120_000);
useShopifyHarness();

// ───────────────────────── Contract ─────────────────────────

describe('A — reinstall before erasure', () => {
  it('A1 GUARD: the existing workspace, owner and data are preserved', async () => {
    const w = await installedWorkspace();
    await fencedUninstall(w);
    const back = await journey(w.domain, w.who);
    expect(back.session).not.toBeNull();
    expect(await shopIdOf(w.domain)).toBe(w.shopId);
    expect((await activeOwners(w.shopId)).map(o => Number(o.user_id))).toEqual([w.ownerId]);
    expect(await count('customers', { shop_id: w.shopId, email: w.customerEmail })).toBe(1);
  });

  it('A2 RED: the original remaining trial is preserved, neither restarted nor extended', async () => {
    const w = await installedWorkspace();
    const before = await subscription(w.shopId);
    expect(before).toMatchObject({ status: 'trialing', tier: 'growth' });
    await fencedUninstall(w);
    await journey(w.domain, w.who);
    const after = await subscription(w.shopId);
    expect(after).toMatchObject({ status: 'trialing', tier: 'growth' });
    expect(after!.trial_ends_at).toEqual(before!.trial_ends_at);
  });

  it('A2.3 GUARD: reinstall after the original trial deadline cannot renew it', async () => {
    const w = await installedWorkspace();
    const expired = new Date(Date.now() - 60_000);
    await admin('shop_subscriptions').where({ shop_id: w.shopId }).update({ trial_ends_at: expired });
    await fencedUninstall(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    const after = await subscription(w.shopId);
    expect(after).toMatchObject({ tier: 'starter' });
    expect(after!.status).not.toBe('trialing');
    expect(after!.trial_ends_at).toBeNull();
  });

  it('A2.5 RED: repeated reinstalls preserve the same original trial deadline', async () => {
    const w = await installedWorkspace();
    const original = await subscription(w.shopId);
    expect(original).toMatchObject({ tier: 'growth', status: 'trialing' });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await fencedUninstall(w);
      expect((await journey(w.domain, w.who)).session).not.toBeNull();
      const after = await subscription(w.shopId);
      expect(after).toMatchObject({ tier: 'growth', status: 'trialing' });
      expect(after!.trial_ends_at).toEqual(original!.trial_ends_at);
    }
  });

  it('A2.9 GUARD: a future deadline without an uninstall trial transition is not restoration authority', async () => {
    const w = await installedWorkspace();
    const original = await subscription(w.shopId);
    expect(new Date(original!.trial_ends_at).getTime()).toBeGreaterThan(Date.now());
    await withTenant(w.shopId, trx => transitionShopSubscription({
      shopId: w.shopId,
      to: { tier: 'starter', status: 'canceled' },
      source: 'test_non_uninstall_transition', reason: 'unrelated_cancellation', actorType: 'system',
    }, trx));
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled', trial_ends_at: original!.trial_ends_at });
    await fencedUninstall(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled' });
  });

  it('A3 GUARD: a shop/redact arriving after the reinstall erases nothing', async () => {
    const w = await installedWorkspace();
    await fencedUninstall(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    expect((await webhook(w, 'shop/redact', shopRedactBody(w))).status).toBe(200);
    expect((await redactReceipts(w))[0]).toMatchObject({ status: 'ESCALATED', db_redacted_at: null });
    expect(await count('customers', { shop_id: w.shopId, email: w.customerEmail })).toBe(1);
    expect(await activeOwners(w.shopId)).toHaveLength(1);
  });
});

describe('B — reinstall after erasure', () => {
  it('B1 RED: the verified founder gets a working, fresh workspace', async () => {
    const w = await installedWorkspace();
    await erase(w);
    const back = await journey(w.domain, w.who);
    expect(back.session).not.toBeNull();
    await expectOneFreshWorkspace(w, w.who);
    expect((await useSession(back.session!)).status).toBe(200);
  });

  it('B2 RED: nothing erased returns, no trial is granted, and privacy evidence survives', async () => {
    const w = await installedWorkspace();
    await erase(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    const shopId = await shopIdOf(w.domain);
    expect(await count('users', { id: w.ownerId })).toBe(0);
    expect(await count('customers', { email: w.customerEmail })).toBe(0);
    // Post-erasure trial eligibility is an open L2.9 commercial decision: none until ratified.
    expect((await subscription(shopId))?.status).not.toBe('trialing');
    expect(await count('shopify_privacy_shop_erasures', { shop_id: w.shopId })).toBe(1);
    expect((await redactReceipts(w))[0]).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING' });
  });

  it.each([['staff', staff], ['collaborator', collaborator]] as const)(
    'B3 RED: %s cannot found a workspace, and does not block the founder afterwards', async (_label, make) => {
      const w = await installedWorkspace();
      await erase(w);
      expect((await journey(w.domain, make())).session).toBeNull();
      expect(await count('shop_memberships', { shop_id: w.shopId })).toBe(0);
      // Ratified B3: at most the inert placeholder, with no authority of any kind.
      await expectOnlyInertPlaceholder(w);
      expect(await count('shop_founder_identity', { shop_id: w.shopId })).toBe(0);
      const who = founder();
      expect((await journey(w.domain, who)).session).not.toBeNull();
      await expectOneFreshWorkspace(w, who);
    });

  it('B4 RED: concurrent and repeated installs create one workspace and one owner', async () => {
    const w = await installedWorkspace();
    await erase(w);
    // The provider double is shared; program it once, then race two signed entries.
    programProvider();
    const browsers: Browser[] = [new Map(), new Map()];
    const entries = await Promise.all(browsers.map(b => install(w.domain, b)));
    for (const res of entries) expect(authorizeState(res, w.domain)).not.toBeNull();
    await Promise.all(entries.map((res, i) => callback(w.domain, authorizeState(res, w.domain)!, browsers[i], w.who)));
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    const shopId = await expectOneFreshWorkspace(w, w.who);
    expect(await count('users', { shop_id: shopId })).toBe(1);
  });

  it('B5 GUARD: pre-erasure sessions and consumed OAuth states never regain authority', async () => {
    const w = await installedWorkspace();
    await fencedUninstall(w);
    programProvider();
    const browser: Browser = new Map();
    const pending = authorizeState(await install(w.domain, browser), w.domain)!;
    expect(pending).toBeTruthy();
    expect((await webhook(w, 'shop/redact', shopRedactBody(w))).status).toBe(200);
    expect(await count('users', { id: w.ownerId })).toBe(0);
    // An authorization started before the erasure is dead with the account that owned it.
    expect((await callback(w.domain, pending, browser, w.who)).status).toBe(403);
    expect((await useSession(w.session)).status).not.toBe(200);
    expect((await refreshSession(w.session)).status).not.toBe(200);
  });

  it('B6 RED: old sessions stay dead after the founder has a new workspace', async () => {
    const w = await installedWorkspace();
    await erase(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    expect((await useSession(w.session)).status).not.toBe(200);
    expect((await refreshSession(w.session)).status).not.toBe(200);
  });

  it('B7 RED: a replayed or delayed shop/redact cannot erase the new workspace', async () => {
    const w = await installedWorkspace();
    await erase(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    expect((await webhook(w, 'shop/redact', shopRedactBody(w))).status).toBe(200);
    await expectOneFreshWorkspace(w, w.who);
    const receipts = await redactReceipts(w);
    expect(receipts).toHaveLength(2);
    expect(receipts[1]).toMatchObject({ status: 'ESCALATED', db_redacted_at: null });
  });

  it('B8 RED: shared accounts and unrelated tenants are untouched', async () => {
    const w = await installedWorkspace();
    const other = await installedWorkspace();
    const [shared] = await admin('users').insert({ shop_id: w.shopId, role: 'operator',
      email: `shared-${crypto.randomBytes(4).toString('hex')}@red.example`, password_hash: 'synthetic' }).returning('id');
    await admin('shop_memberships').insert([{ shop_id: w.shopId, user_id: shared.id, role: 'operator' },
      { shop_id: other.shopId, user_id: shared.id, role: 'operator' }]);
    await erase(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    expect(await count('users', { id: shared.id })).toBe(1);
    expect(await count('shop_memberships', { shop_id: other.shopId, user_id: shared.id })).toBe(1);
    // The retained account does not silently regain access to the new workspace.
    expect(await count('shop_memberships', { shop_id: await shopIdOf(w.domain), user_id: shared.id })).toBe(0);
    expect(await count('customers', { shop_id: other.shopId, email: other.customerEmail })).toBe(1);
    expect((await activeOwners(other.shopId)).map(o => Number(o.user_id))).toEqual([other.ownerId]);
  });
});


// ───────────────────────── Ghost account, crash recovery, early sync ─────────────────────────

const ghostEmailOf = (w: Workspace) => `shopify-install+${w.domain}@lasyncro.internal`;

async function expectOnlyInertPlaceholder(w: Workspace) {
  const users = await admin('users').where({ shop_id: w.shopId });
  expect(users.length).toBeLessThanOrEqual(1);
  for (const u of users) {
    expect(u.email).toBe(ghostEmailOf(w));
    expect(u.shopify_exclusive_provenance).toBe(true);
    expect([u.first_name, u.last_name, u.password_reset_token].filter(Boolean)).toEqual([]);
    expect(await count('refresh_tokens', { user_id: u.id })).toBe(0);
  }
  expect(await count('shop_memberships', { shop_id: w.shopId })).toBe(0);
}

/** Fails one provisioning write inside the database, as a crash at that stage would. */
async function failingInsert<T>(table: string, shopId: number, run: () => Promise<T>): Promise<T> {
  const name = `f1_crash_${crypto.randomBytes(4).toString('hex')}`;
  await admin.raw(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN IF NEW.shop_id = ${Number(shopId)} THEN RAISE EXCEPTION 'F1_INJECTED_CRASH'; END IF; RETURN NEW; END $$`);
  await admin.raw(`GRANT EXECUTE ON FUNCTION public.${name}() TO PUBLIC`);
  await admin.raw(`CREATE TRIGGER ${name} BEFORE INSERT ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.${name}()`);
  try {
    return await run();
  } finally {
    await admin.raw(`DROP TRIGGER ${name} ON public.${table}`);
    await admin.raw(`DROP FUNCTION public.${name}()`);
  }
}

/** Signed entry plus the offline grant only: the browser stops before the online hop. */
async function offlineGrantOnly(w: Workspace) {
  programProvider();
  const browser: Browser = new Map();
  const state = authorizeState(await install(w.domain, browser), w.domain)!;
  expect(state).toBeTruthy();
  return callback(w.domain, state, browser, w.who);
}
const baselineRows = async (shopId: number) => ({
  warehouses: await count('warehouses', { shop_id: shopId }),
  locations: await count('warehouse_locations', { shop_id: shopId }),
  wms: await count('shop_wms_settings', { shop_id: shopId }),
  operational: await count('shop_operational_settings', { shop_id: shopId }),
  usage: await count('shop_usage_metrics', { shop_id: shopId }),
  subscriptions: await count('shop_subscriptions', { shop_id: shopId }),
});
const ONE_BASELINE = { warehouses: 1, locations: 1, wms: 1, operational: 1, usage: 1, subscriptions: 1 };
const post = (path: string, body: object) => request(app).post(`/api/v1/auth/${path}`)
  .set('X-Forwarded-For', ip()).send(body);

describe('D — placeholder account has no authentication or recovery path', () => {
  it('D1: login, forgot-password and reset-password are refused; founder can still bind', async () => {
    const w = await installedWorkspace();
    await erase(w);
    await offlineGrantOnly(w);
    await expectOnlyInertPlaceholder(w);
    const email = ghostEmailOf(w);
    const [ghost] = await admin('users').where({ shop_id: w.shopId });
    expect(ghost).toBeDefined();
    expect((await post('login', { email, password: 'whatever-123' })).status).not.toBe(200);
    expect((await post('forgot-password', { email })).status).toBe(200);
    expect((await admin('users').where({ id: ghost.id }).first()).password_reset_token).toBeNull();
    // Even a token that exists by some other route cannot set a password.
    const token = crypto.randomBytes(32).toString('hex');
    await admin('users').where({ id: ghost.id }).update({ password_reset_token: token,
      password_reset_expires_at: new Date(Date.now() + 60_000) });
    expect((await post('reset-password', { token, password: 'new-password-123' })).status).toBe(400);
    const after = await admin('users').where({ id: ghost.id }).first();
    expect(after.password_hash).toBe(ghost.password_hash);
    expect(after.shopify_exclusive_provenance).toBe(true);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    await expectOneFreshWorkspace(w, w.who);
  });
});

describe('E — recovery between provisioning stages', () => {
  it('E1: abandoned after the placeholder (S1) — the next entry reuses it', async () => {
    const w = await installedWorkspace();
    await erase(w);
    programProvider();
    expect(authorizeState(await install(w.domain, new Map()), w.domain)).not.toBeNull();
    expect(authorizeState(await install(w.domain, new Map()), w.domain)).not.toBeNull();
    expect(await count('users', { shop_id: w.shopId })).toBe(1);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    await expectOneFreshWorkspace(w, w.who);
    expect(await baselineRows(w.shopId)).toEqual(ONE_BASELINE);
  });

  it('E2: crash during the baseline (S3) leaves no partial rows and no authority; re-entry repairs', async () => {
    const w = await installedWorkspace();
    await erase(w);
    await failingInsert('shop_operational_settings', w.shopId, () => offlineGrantOnly(w));
    expect(await baselineRows(w.shopId)).toEqual(
      { warehouses: 0, locations: 0, wms: 0, operational: 0, usage: 0, subscriptions: 0 });
    await expectOnlyInertPlaceholder(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    await expectOneFreshWorkspace(w, w.who);
    expect(await baselineRows(w.shopId)).toEqual(ONE_BASELINE);
  });

  it('E3: abandoned before the founder grant (S4) — baseline exists, no membership', async () => {
    const w = await installedWorkspace();
    await erase(w);
    await offlineGrantOnly(w);
    expect(await baselineRows(w.shopId)).toEqual(ONE_BASELINE);
    await expectOnlyInertPlaceholder(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    await expectOneFreshWorkspace(w, w.who);
    expect(await baselineRows(w.shopId)).toEqual(ONE_BASELINE);
  });

  it('E4: crash during founder binding (S4) rolls the membership back', async () => {
    const w = await installedWorkspace();
    await erase(w);
    await offlineGrantOnly(w);
    const failed = await failingInsert('shop_founder_identity', w.shopId, () => journey(w.domain, w.who));
    expect(failed.session).toBeNull();
    await expectOnlyInertPlaceholder(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    await expectOneFreshWorkspace(w, w.who);
  });

  it('E5: retained merchant metadata is reset', async () => {
    const w = await installedWorkspace();
    await admin('shops').where({ id: w.shopId })
      .update({ name: 'Old Merchant Name', timezone: 'Asia/Tehran', timezone_source: 'manual' });
    await erase(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    const shop = await admin('shops').where({ id: w.shopId }).first();
    expect(shop).toMatchObject({ name: 'F1 Store', timezone: 'UTC', timezone_source: 'shopify' });
  });
});

describe('F — synchronization arriving before the baseline', () => {
  it('F1: the job writes nothing and stays retryable; it runs once the baseline exists', async () => {
    const { startSyncWorker, processSyncJob, stopSyncWorker } = await import('api-src/sync.worker');
    const { performSmartSync } = await import('api-src/services/shopify-sync-orchestrator.service');
    await startSyncWorker();
    const w = await installedWorkspace();
    await erase(w);
    await failingInsert('shop_operational_settings', w.shopId, () => offlineGrantOnly(w));
    const integration = await admin('integrations').where({ shop_id: w.shopId, platform: 'shopify' }).first();
    const intent = await admin('domain_events')
      .where({ shop_id: w.shopId, event_type: 'integration/sync_dispatch_requested' })
      .orderBy('id', 'desc').first();
    // The existing dispatcher produces every message the worker receives.
    const { dispatchShopifySyncIntentOnce } = await import('api-src/workers/domain-event-outbox.dispatcher');
    const dispatchOurs = async () => {
      const sent: { integrationId: number; intentDomainEventId: number }[] = [];
      for (let i = 0; i < 100; i += 1) {
        const result = await dispatchShopifySyncIntentOnce(async m => { sent.push(m); });
        if (result.kind !== 'PUBLISHED' || result.integrationId === Number(integration.id)) break;
      }
      const ours = sent.filter(m => m.integrationId === Number(integration.id));
      expect(ours).toEqual([{ integrationId: Number(integration.id), intentDomainEventId: Number(intent.id) }]);
      return { content: Buffer.from(JSON.stringify(ours[0])) };
    };
    const outbox = () => admin('domain_event_outbox').where({ domain_event_id: intent.id });
    const message = await dispatchOurs();
    expect((await outbox().first()).published_at).not.toBeNull();
    const events = () => count('domain_events', { shop_id: w.shopId });
    const before = await events();
    (performSmartSync as jest.Mock).mockClear();
    mockChannel.ack.mockClear(); mockChannel.nack.mockClear();

    await processSyncJob(message);
    expect(performSmartSync).not.toHaveBeenCalled();
    expect(mockChannel.ack).toHaveBeenCalledTimes(1);
    expect(mockChannel.nack).not.toHaveBeenCalled();
    expect(await events()).toBe(before);
    expect((await admin('integrations').where({ id: integration.id }).first()).sync_status).toBe('PENDING');

    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    // Redelivery is the dispatcher's own recovery of a published, unconsumed intent.
    // Only its backoff clock is advanced here.
    await outbox().update({ last_attempt_at: new Date(Date.now() - 3_600_000),
      processing_at: new Date(Date.now() - 3_600_000) });
    await processSyncJob(await dispatchOurs());
    expect(performSmartSync).toHaveBeenCalledTimes(1);
    expect(await count('domain_events', { shop_id: w.shopId,
      external_event_id: `internal:integration/sync_cycle_started:${intent.id}` })).toBe(1);
    expect((await outbox().first()).retry_count).toBe(1);
    await stopSyncWorker();
  });
});

describe('G — webhooks arriving between the offline grant and the baseline', () => {
  it('G1: app-level topics cause no partial operational writes and are not lost', async () => {
    const w = await installedWorkspace();
    await erase(w);
    await failingInsert('shop_operational_settings', w.shopId, () => offlineGrantOnly(w));
    // Every shop-scoped table except the two these topics are expected to write.
    const tables: string[] = (await admin.raw(`SELECT c.relname AS name FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'shop_id' AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relispartition
        AND c.relname NOT IN ('integration_webhook_events','shopify_product_source_watermarks')`))
      .rows.map((row: { name: string }) => row.name);
    expect(tables).toEqual(expect.arrayContaining(['orders', 'products', 'warehouses', 'domain_events']));
    const snapshot = async () => {
      const rows: Record<string, number> = {};
      for (const table of tables) rows[table] = await count(table, { shop_id: w.shopId });
      return rows;
    };
    const before = await snapshot();

    const orderUpdate = await webhook(w, 'orders/updated', JSON.stringify({
      id: 9001, admin_graphql_api_id: 'gid://shopify/Order/9001', updated_at: new Date().toISOString() }));
    // Refused and recorded: Shopify redelivers, and the existing recovery worker sees the receipt.
    expect(orderUpdate.status).toBe(500);
    const productDelete = await webhook(w, 'products/delete', JSON.stringify({ id: 7001 }));
    expect(productDelete.status).toBe(200);

    expect(await snapshot()).toEqual(before);
    const receipts = await admin('integration_webhook_events').where({ shop_id: w.shopId })
      .whereIn('event_type', ['orders/updated', 'products/delete']).orderBy('event_type')
      .select('event_type', 'processing_status');
    expect(receipts).toEqual([{ event_type: 'orders/updated', processing_status: 'failed' },
      { event_type: 'products/delete', processing_status: 'processed' }]);
    const tombstones = () => count('shopify_product_source_watermarks', { shop_id: w.shopId,
      external_product_id: 'gid://shopify/Product/7001', is_deleted: true });
    expect(await tombstones()).toBe(1);
    await expectOnlyInertPlaceholder(w);

    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    await expectOneFreshWorkspace(w, w.who);
    expect(await tombstones()).toBe(1);
  });
});

describe('H — bootstrap boundary: only the one initial warehouse, only for an eligible erased shop', () => {
  const NONE = { warehouses: 0, locations: 0, wms: 0, operational: 0, usage: 0, subscriptions: 0 };
  // Inserted as the fixture role inside the shop's tenant context, so the erased-period fence
  // sees the new installation period (it refuses the write only while the shop is still erased).
  const strayWarehouse = (shopId: number, isDefault: boolean) => admin.transaction(async trx => {
    await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shopId)]);
    await trx('warehouses').insert({ shop_id: shopId, name: `Stray ${isDefault ? 'default' : 'extra'}`,
      root_location_code: `WH-${shopId}-${isDefault ? 'ROOT' : 'STRAY'}`, is_default: isDefault, active: true });
  });
  const bootstrap = (shopId: number, domain: string) => systemTransaction(async trx => {
    await setTenantContext(trx, shopId);
    await ensurePostErasureBaseline(trx, { shopId, shopDomain: domain });
  });

  /** Erased shop, new installation period active (fence lifted), baseline not yet built, plus one stray warehouse. */
  const erasedWithStray = async (isDefault: boolean) => {
    const w = await installedWorkspace();
    await erase(w);
    await failingInsert('shop_wms_settings', w.shopId, () => offlineGrantOnly(w));
    expect(await baselineRows(w.shopId)).toEqual(NONE);
    await strayWarehouse(w.shopId, isDefault);
    return w;
  };

  it('H1 RED: a retained non-default warehouse is never joined by a second, quota-bypassing one', async () => {
    const w = await erasedWithStray(false);
    await journey(w.domain, w.who).catch(() => undefined);
    expect(await baselineRows(w.shopId)).toMatchObject({ warehouses: 1, locations: 0, wms: 0, subscriptions: 0 });
    expect(await count('warehouses', { shop_id: w.shopId, is_default: true })).toBe(0);
    await expectOnlyInertPlaceholder(w);
  });

  it('H2 GUARD: a default warehouse without the rest of the baseline fails closed, adding nothing', async () => {
    const w = await erasedWithStray(true);
    await journey(w.domain, w.who).catch(() => undefined);
    expect(await baselineRows(w.shopId)).toMatchObject({ warehouses: 1, locations: 0, wms: 0, subscriptions: 0 });
    await expectOnlyInertPlaceholder(w);
  });

  it('H3 RED: the bootstrap refuses a shop that is not an erased, unclaimed shop', async () => {
    const w = await installedWorkspace();
    const before = await baselineRows(w.shopId);
    await expect(bootstrap(w.shopId, w.domain)).rejects.toThrow('POST_ERASURE_BASELINE_NOT_ELIGIBLE');
    expect(await baselineRows(w.shopId)).toEqual(before);
  });

  it('H4 GUARD: an eligible erased shop gets exactly one default warehouse; repeats change nothing', async () => {
    const w = await installedWorkspace();
    await erase(w);
    expect(await baselineRows(w.shopId)).toMatchObject({ warehouses: 0 });
    await offlineGrantOnly(w);
    expect(await baselineRows(w.shopId)).toEqual(ONE_BASELINE);
    await bootstrap(w.shopId, w.domain);
    await Promise.all([bootstrap(w.shopId, w.domain), bootstrap(w.shopId, w.domain)]);
    expect(await baselineRows(w.shopId)).toEqual(ONE_BASELINE);
    expect(await count('warehouses', { shop_id: w.shopId, is_default: true })).toBe(1);
  });
});

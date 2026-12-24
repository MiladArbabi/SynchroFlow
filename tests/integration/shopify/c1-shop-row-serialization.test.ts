/** C1: shop-row serialization prerequisite and ingress contention RED. */
jest.mock('axios', () => {
  const post = jest.fn(); const get = jest.fn();
  const inst: Record<string, unknown> = { post, get, request: jest.fn(),
    interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } },
    defaults: { headers: { common: {} } } };
  const callable = jest.fn();
  Object.assign(callable, inst, { create: jest.fn(() => inst),
    isAxiosError: (p: unknown) => !!(p && typeof p === 'object' && (p as { isAxiosError?: unknown }).isAxiosError === true) });
  return { __esModule: true, default: callable };
});
const mockOrderFetch = jest.fn();
jest.mock('api-src/services/shopify-client.factory', () => ({
  createShopifyGraphQLClient: () => ({ request: (...args: unknown[]) => mockOrderFetch(...args) }),
}));
jest.mock('@lasyncro/backend-core/services/redis.client.js', () => ({
  getRedisClient: () => ({ get: async () => null, set: async () => 'OK', del: async () => 1 }),
}));
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { admin, app, axiosPost, fencedUninstall, installedWorkspace, shopGid, useShopifyHarness, type Workspace } from './reinstall-harness';
import { performInitialSync } from 'api-src/services/shopify.service';
import { resolveShopifyAdminCredentialForConsumer } from 'api-src/services/shopify/shopifyAdminCredentialConsumer.service';
import { SHOPIFY_REQUIRED_SCOPES } from 'api-src/services/shopify/shopifyScopes';
import { decrypt } from 'api-src/security/encryption.service';
import { prepareShopifyAdminCredentialReconnect, finalizeShopifyAdminCredentialReconnect } from 'api-src/services/shopify/shopifyAdminCredentialLifecycle.service';
import { settleShopifyUninstallRecovery } from 'api-src/services/shopify/shopifyUninstallVerification.repository';

jest.setTimeout(120_000);
useShopifyHarness();

function deliver(w: Workspace, eventId: string) {
  const payload = JSON.stringify({ id: 1, domain: w.domain });
  return request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json').set('X-Shopify-Topic', 'app/uninstalled')
    .set('X-Shopify-Shop-Domain', w.domain).set('X-Shopify-Webhook-Id', eventId)
    .set('X-Shopify-Triggered-At', new Date().toISOString())
    .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', process.env.SHOPIFY_WEBHOOK_SECRET!)
      .update(payload).digest('base64')).send(payload);
}

describe('C1 shop-row serialization', () => {
  it('sf_app can lock its own shop row, but not another tenant or an unset tenant', async () => {
    const a = await installedWorkspace(); const b = await installedWorkspace();
    await withTenant(a.shopId, async trx => {
      const roles = await trx.raw(`SELECT current_user AS role, r.rolsuper, r.rolbypassrls
        FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`);
      expect(roles.rows).toEqual([{ role: 'sf_app', rolsuper: false, rolbypassrls: false }]);
      const selected = await trx.raw('SELECT id FROM public.shops WHERE id IN (?, ?) ORDER BY id FOR NO KEY UPDATE',
        [a.shopId, b.shopId]);
      expect(selected.rows).toEqual([{ id: a.shopId }]);
      await withTenant(b.shopId, async other => {
        await other.raw("SET LOCAL lock_timeout = '250ms'");
        const row = await other.raw('SELECT id FROM public.shops WHERE id = ? FOR NO KEY UPDATE', [b.shopId]);
        expect(row.rows).toEqual([{ id: b.shopId }]);
      });
    });
    await db.transaction(async trx => {
      await trx.raw("SELECT set_config('app.current_tenant', '', true)");
      const rows = await trx.raw('SELECT id FROM public.shops WHERE id IN (?, ?) FOR NO KEY UPDATE', [a.shopId, b.shopId]);
      expect(rows.rows).toEqual([]);
    });
  });

  it('writer-first: ingress times out without acknowledging or persisting, then same receipt retries idempotently', async () => {
    const w = await installedWorkspace(); const id = crypto.randomUUID();
    let blockedStatus = 0;
    await withTenant(w.shopId, async trx => {
      const locked = await trx.raw('SELECT id FROM public.shops WHERE id = ? FOR NO KEY UPDATE', [w.shopId]);
      expect(locked.rows).toEqual([{ id: w.shopId }]);
      blockedStatus = (await deliver(w, id)).status;
    });
    const afterAttempt = await admin('integration_webhook_events').where({ shop_id: w.shopId, external_event_id: id }).count('* as n').first();
    const retry = await deliver(w, id);
    const duplicate = await deliver(w, id);
    const verifications = await admin('shopify_uninstall_verifications').where({ shop_id: w.shopId, external_event_id: id }).count('* as n').first();
    expect(blockedStatus).toBe(500);
    expect(Number(afterAttempt?.n)).toBe(0);
    expect(retry.status).toBe(200);
    expect(duplicate.status).toBe(200);
    expect(Number(verifications?.n)).toBe(1);
  });

  it('T2-only contention still accepts an ORDER_UNPROVEN receipt', async () => {
    const w = await installedWorkspace(); const id = crypto.randomUUID();
    let status = 0;
    await withTenant(w.shopId, async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), ?)', ['shopify_admin_credential_rotation', w.shopId]);
      status = (await deliver(w, id)).status;
    });
    expect(status).toBe(200);
    expect(await admin('shopify_uninstall_verifications').where({ shop_id: w.shopId, external_event_id: id })
      .first('status', 'outcome_code', 'observed_installation_id'))
      .toEqual({ status: 'UNRESOLVED', outcome_code: 'ORDER_UNPROVEN', observed_installation_id: null });
  });

  it('full sync refuses product apply after a hold arrives during catalog fetch', async () => {
    const w = await installedWorkspace();
    const installation = await admin('shopify_app_installations as i')
      .join('shopify_admin_credentials as c', 'c.installation_id', 'i.id')
      .where('i.shop_id', w.shopId).first('i.id', 'c.credential_generation');
    const integration = await admin('integrations').where({ shop_id: w.shopId, platform: 'shopify' }).first('id');
    let started!: () => void; let resume!: () => void;
    const active = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    let calls = 0;
    const client = { request: jest.fn(async () => {
      if (++calls === 1) { started(); await gate; }
      return { data: { products: { edges: [{ node: { id: 'gid://shopify/Product/7712233', title: 'C1 item',
        status: 'ACTIVE', productType: 'physical', variants: { edges: [{ node: {
          id: 'gid://shopify/ProductVariant/7712233', title: 'C1 variant', sku: 'C1-SKU',
          inventoryQuantity: 0, inventoryItem: { id: 'gid://shopify/InventoryItem/7712233', unitCost: { amount: '5.00' } },
        } }], pageInfo: { hasNextPage: false, endCursor: null } } } }],
        pageInfo: { hasNextPage: false, endCursor: null } },
        orders: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } } };
    }) };
    const pending = performInitialSync('synthetic-token', w.domain, w.shopId, Number(integration.id), {
      shopifyClient: client, executionAuthority: { installationId: Number(installation.id),
        shopDomain: w.domain, generation: String(installation.credential_generation) },
    }).then(() => null, (e: Error) => e.message);
    await active;
    expect((await deliver(w, crypto.randomUUID())).status).toBe(200);
    resume();
    const result = await pending;
    const products = await admin('products').where({ shop_id: w.shopId, title: 'C1 item' }).count('* as n').first();
    expect(Number(products?.n)).toBe(0);
    expect(result).toBe('SHOPIFY_UNINSTALL_VERIFICATION_UNRESOLVED');
  });

  it('refresh finishing during a hold retains replacement material but does not expose it', async () => {
    const w = await installedWorkspace();
    let started!: () => void; let resume!: () => void;
    const active = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const before = await admin('shopify_admin_credentials').where({ shop_id: w.shopId }).first('refresh_token_encrypted');
    axiosPost.mockImplementationOnce(async () => {
      started(); await gate;
      return { data: { access_token: 'synthetic-new-access', refresh_token: 'synthetic-new-refresh',
        expires_in: 3600, refresh_token_expires_in: 2592000, scope: [...SHOPIFY_REQUIRED_SCOPES].join(',') } };
    });
    const pending = resolveShopifyAdminCredentialForConsumer({ shopId: w.shopId, now: new Date(Date.now() + 7200000) });
    await active;
    expect((await deliver(w, crypto.randomUUID())).status).toBe(200);
    resume();
    const result = await pending;
    const after = await admin('shopify_admin_credentials').where({ shop_id: w.shopId })
      .first('access_token_encrypted', 'refresh_token_encrypted', 'rotation_lease_token');
    expect(decrypt(after.refresh_token_encrypted, 'shopify.adminCredential.lifecycle') === 'synthetic-new-refresh').toBe(true);
    expect(decrypt(after.access_token_encrypted, 'shopify.adminCredential.lifecycle') === 'synthetic-new-access').toBe(true);
    expect(typeof after.refresh_token_encrypted).toBe('string');
    expect(after.refresh_token_encrypted === before.refresh_token_encrypted).toBe(false);
    expect(after.rotation_lease_token).toBeNull();
    expect(result.kind).toBe('REAUTH_REQUIRED');
    expect(await admin('shopify_uninstall_verifications').where({ shop_id: w.shopId }).first('status'))
      .toEqual({ status: 'PENDING' });
  });


  it('duplicate receipts create one verification and do not suspend another tenant', async () => {
    const w = await installedWorkspace(); const other = await installedWorkspace();
    const id = crypto.randomUUID();
    expect((await deliver(w, id)).status).toBe(200);
    expect((await deliver(w, id)).status).toBe(200);
    const rows = await admin('shopify_uninstall_verifications').where({ shop_id: w.shopId, external_event_id: id });
    expect(rows).toHaveLength(1);
    expect((await resolveShopifyAdminCredentialForConsumer({ shopId: other.shopId, now: new Date() })).kind).toBe('READY');
  });

  it('a delayed refresh result cannot overwrite a canonical uninstall fence', async () => {
    const w = await installedWorkspace();
    let started!: () => void; let resume!: () => void;
    const active = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    axiosPost.mockImplementationOnce(async () => {
      started(); await gate;
      return { data: { access_token: 'synthetic-stale-access', refresh_token: 'synthetic-stale-refresh',
        expires_in: 3600, refresh_token_expires_in: 2592000, scope: [...SHOPIFY_REQUIRED_SCOPES].join(',') } };
    });
    const pending = resolveShopifyAdminCredentialForConsumer({ shopId: w.shopId, now: new Date(Date.now() + 7200000) });
    await active;
    await fencedUninstall(w);
    const fenced = await admin('shopify_admin_credentials').where({ shop_id: w.shopId })
      .first('credential_generation', 'credential_state', 'access_token_encrypted', 'refresh_token_encrypted');
    resume();
    const result = await pending;
    const after = await admin('shopify_admin_credentials').where({ shop_id: w.shopId })
      .first('credential_generation', 'credential_state', 'access_token_encrypted', 'refresh_token_encrypted');
    expect({ generation: String(after.credential_generation), state: after.credential_state,
      accessNull: after.access_token_encrypted === null, refreshNull: after.refresh_token_encrypted === null })
      .toEqual({ generation: String(fenced.credential_generation), state: fenced.credential_state,
        accessNull: true, refreshNull: true });
    expect(result.kind).toBe('REAUTH_REQUIRED');
  });


  it('a stale refresh cannot overwrite newer proof-backed reconnect authority', async () => {
    const w = await installedWorkspace();
    let started!: () => void; let resume!: () => void;
    const active = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    axiosPost.mockImplementationOnce(async () => {
      started(); await gate;
      return { data: { access_token: 'synthetic-stale-access', refresh_token: 'synthetic-stale-refresh',
        expires_in: 3600, refresh_token_expires_in: 2592000, scope: [...SHOPIFY_REQUIRED_SCOPES].join(',') } };
    });
    const pending = resolveShopifyAdminCredentialForConsumer({ shopId: w.shopId, now: new Date(Date.now() + 7200000) });
    await active;
    expect((await deliver(w, crypto.randomUUID())).status).toBe(200);
    const now = new Date(Date.now() + 14400000);
    const prepared = await prepareShopifyAdminCredentialReconnect({ shopId: w.shopId, shopDomain: w.domain, now });
    expect(prepared.kind).toBe('RECONNECT_PREPARED');
    if (prepared.kind !== 'RECONNECT_PREPARED') throw new Error('RECONNECT_PREPARATION_REQUIRED');
    const finalized = await finalizeShopifyAdminCredentialReconnect({ ...prepared, credentials: {
      accessToken: 'synthetic-newer-access', refreshToken: 'synthetic-newer-refresh',
      accessExpiresAt: new Date(Date.now() + 18000000), refreshExpiresAt: new Date(Date.now() + 2592000000),
      grantedScopes: [...SHOPIFY_REQUIRED_SCOPES].join(','),
      shopIdentity: { gid: shopGid(w.domain), currencyCode: 'USD', name: null, contactEmail: null, ianaTimezone: null },
    } });
    expect(finalized.kind).toBe('RECONNECTED');
    expect(await settleShopifyUninstallRecovery(w.shopId)).toBe(1);
    resume();
    const result = await pending;
    const after = await admin('shopify_admin_credentials').where({ shop_id: w.shopId })
      .first('access_token_encrypted', 'refresh_token_encrypted');
    expect(decrypt(after.access_token_encrypted, 'shopify.adminCredential.lifecycle') === 'synthetic-newer-access').toBe(true);
    expect(decrypt(after.refresh_token_encrypted, 'shopify.adminCredential.lifecycle') === 'synthetic-newer-refresh').toBe(true);
    expect(result.kind).toBe('READY');
  });


  it('privacy-erasure lock contention fails ingress boundedly and permits same-ID retry', async () => {
    const w = await installedWorkspace(); const id = crypto.randomUUID();
    let blocked = 0;
    await withTenant(w.shopId, async trx => {
      await trx.raw("SELECT pg_advisory_xact_lock(hashtextextended('privacy_shop_erasure:' || ?::text, 1076))", [w.shopId]);
      blocked = (await deliver(w, id)).status;
    });
    const beforeRetry = await admin('integration_webhook_events')
      .where({ shop_id: w.shopId, external_event_id: id }).count('* as n').first();
    const retried = await deliver(w, id);
    expect(blocked).toBe(500);
    expect(Number(beforeRetry?.n)).toBe(0);
    expect(retried.status).toBe(200);
    expect(await admin('shopify_uninstall_verifications').where({ shop_id: w.shopId, external_event_id: id })
      .first('status')).toEqual({ status: 'PENDING' });
  });


  it.each(['opening', 'orders'] as const)('blocks %s apply when a hold commits during its provider read', async phase => {
    const w = await installedWorkspace();
    const installation = await admin('shopify_app_installations as i')
      .join('shopify_admin_credentials as c', 'c.installation_id', 'i.id')
      .where('i.shop_id', w.shopId).first('i.id', 'c.credential_generation');
    const integration = await admin('integrations').where({ shop_id: w.shopId, platform: 'shopify' }).first('id');
    let started!: () => void; let resume!: () => void;
    const active = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const product = { node: { id: 'gid://shopify/Product/7712234', title: 'C1 opening item',
      status: 'ACTIVE', productType: 'physical', variants: { edges: [{ node: {
        id: 'gid://shopify/ProductVariant/7712234', title: 'C1 variant', sku: 'C1-OPENING',
        inventoryQuantity: 5, inventoryItem: { id: 'gid://shopify/InventoryItem/7712234', unitCost: { amount: '5.00' } },
      } }], pageInfo: { hasNextPage: false, endCursor: null } } } };
    const client = { request: jest.fn(async (query: string) => {
      const selected = phase === 'opening' ? query.includes('query getOpeningInventoryProducts')
        : query.includes('query getOrders');
      if (selected) { started(); await gate; }
      if (query.includes('query getOrders')) return { data: { orders: { edges: [{ node: {
        id: 'gid://shopify/Order/7712234', createdAt: new Date().toISOString(),
      } }], pageInfo: { hasNextPage: false, endCursor: null } } } };
      return { data: { products: { edges: [product], pageInfo: { hasNextPage: false, endCursor: null } } } };
    }) };
    const pending = performInitialSync('synthetic-token', w.domain, w.shopId, Number(integration.id), {
      shopifyClient: client, executionAuthority: { installationId: Number(installation.id),
        shopDomain: w.domain, generation: String(installation.credential_generation) },
    }).then(() => null, (error: Error) => error.message);
    await active;
    const count = async (table: string, extra: Record<string, unknown> = {}) =>
      Number((await admin(table).where({ shop_id: w.shopId, ...extra }).count('* as n').first())?.n);
    const before = phase === 'opening' ? await count('shopify_opening_inventory_expectations')
      : await count('domain_events', { event_type: 'orders/sync' });
    expect((await deliver(w, crypto.randomUUID())).status).toBe(200);
    resume();
    expect(await pending).toBe('SHOPIFY_UNINSTALL_VERIFICATION_UNRESOLVED');
    const after = phase === 'opening' ? await count('shopify_opening_inventory_expectations')
      : await count('domain_events', { event_type: 'orders/sync' });
    expect(after).toBe(before);
  });

  it('an order longer than one line page is synced with every line, or the sync stores no order', async () => {
    const line = (n: number) => ({ node: { id: `gid://shopify/LineItem/${7800000 + n}`, quantity: 1,
      variant: null, originalUnitPriceSet: { shopMoney: { amount: '1.00' } } } });
    const lines = Array.from({ length: 23 }, (_, i) => line(i + 1));
    const updatedAt = new Date().toISOString();
    const run = async (changedMidSync: boolean) => {
      const w = await installedWorkspace();
      const installation = await admin('shopify_app_installations as i')
        .join('shopify_admin_credentials as c', 'c.installation_id', 'i.id')
        .where('i.shop_id', w.shopId).first('i.id', 'c.credential_generation');
      const integration = await admin('integrations').where({ shop_id: w.shopId, platform: 'shopify' }).first('id');
      const done = { hasNextPage: false, endCursor: null };
      const client = { request: jest.fn(async (query: string, options?: any) => {
        if (query.includes('query getOrderLines')) {
          const rest = options.variables.cursor === 'page-2';
          return { data: { order: { updatedAt: changedMidSync && rest ? new Date(0).toISOString() : updatedAt,
            lineItems: { edges: rest ? lines.slice(20) : lines.slice(0, 20),
              pageInfo: rest ? done : { hasNextPage: true, endCursor: 'page-2' } } } } };
        }
        if (query.includes('query getOrders')) return { data: { orders: { edges: [{ node: {
          id: 'gid://shopify/Order/7800000', createdAt: updatedAt, updatedAt,
          lineItems: { edges: lines.slice(0, 20), pageInfo: { hasNextPage: true } },
        } }], pageInfo: done } } };
        return { data: { orders: { edges: [], pageInfo: done }, products: { edges: [], pageInfo: done } } };
      }) };
      const failure = await performInitialSync('synthetic-token', w.domain, w.shopId, Number(integration.id), {
        shopifyClient: client, executionAuthority: { installationId: Number(installation.id),
          shopDomain: w.domain, generation: String(installation.credential_generation) },
      }).then(() => null, (error: Error) => error.message);
      const stored = await admin('domain_events').where({ shop_id: w.shopId, event_type: 'orders/sync' })
        .select('event_payload');
      return { failure, stored: stored.map((e: any) => e.event_payload.lineItems) };
    };

    const whole = await run(false);
    expect(whole.stored).toHaveLength(1);
    expect(whole.stored[0].edges.map((e: any) => e.node.id)).toEqual(lines.map((l) => l.node.id));
    expect(whole.stored[0]).not.toHaveProperty('pageInfo');

    const torn = await run(true);
    expect(torn).toEqual({ failure: 'SHOPIFY_ORDER_LINES_INCOMPLETE', stored: [] });
  });

  it('a fulfilment that arrives before its order fetches every line, or stores no order until a retry can', async () => {
    const w = await installedWorkspace();
    const lines = Array.from({ length: 103 }, (_, i) => ({ node: { id: `gid://shopify/LineItem/${7900000 + i}`, quantity: 1 } }));
    const updatedAt = new Date().toISOString();
    const stored = async (order: string) => (await admin('domain_events')
      .where({ shop_id: w.shopId, event_type: 'orders/sync', external_event_id: order }).select('event_payload'))
      .map((e: any) => e.event_payload.lineItems);
    // The provider answers 100 lines and says there are more; the line query then pages through all of them.
    const provider = (order: string, secondPage: 'ok' | 'error') => mockOrderFetch.mockImplementation(
      async (query: string, options: any) => {
        const node = { id: `gid://shopify/Order/${order}`, createdAt: updatedAt, updatedAt };
        if (!query.includes('query getOrderLines')) {
          return { data: { order: { ...node, lineItems: { edges: lines.slice(0, 100), pageInfo: { hasNextPage: true } } } } };
        }
        const rest = options.variables.cursor === 'page-2';
        if (rest && secondPage === 'error') return { errors: [{ message: 'Throttled' }], data: null };
        return { data: { order: { updatedAt, lineItems: { edges: rest ? lines.slice(100) : lines.slice(0, 100),
          pageInfo: rest ? { hasNextPage: false, endCursor: null } : { hasNextPage: true, endCursor: 'page-2' } } } } };
      });
    const fulfilment = (order: string, eventId: string) => {
      const payload = JSON.stringify({ id: Number(order) + 1, order_id: Number(order), status: 'success',
        created_at: updatedAt, updated_at: updatedAt, line_items: [] });
      return request(app).post('/api/v1/shopify/webhooks')
        .set('Content-Type', 'application/json').set('X-Shopify-Topic', 'fulfillments/create')
        .set('X-Shopify-Shop-Domain', w.domain).set('X-Shopify-Webhook-Id', eventId)
        .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', process.env.SHOPIFY_WEBHOOK_SECRET!)
          .update(payload).digest('base64')).send(payload);
    };

    const order = '7900000001';
    const eventId = crypto.randomUUID();
    provider(order, 'error');
    expect((await fulfilment(order, eventId)).status).toBe(500);
    expect(mockOrderFetch).toHaveBeenCalledTimes(3);
    expect(await stored(order)).toEqual([]);

    provider(order, 'ok');
    await fulfilment(order, eventId);
    const [kept, ...others] = await stored(order);
    expect(others).toEqual([]);
    expect(kept.edges.map((e: any) => e.node.id)).toEqual(lines.map((l) => l.node.id));
    expect(kept).not.toHaveProperty('pageInfo');
  });
});

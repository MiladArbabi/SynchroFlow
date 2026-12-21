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
jest.mock('@lasyncro/backend-core/services/redis.client.js', () => ({
  getRedisClient: () => ({ get: async () => null, set: async () => 'OK', del: async () => 1 }),
}));
import crypto from 'crypto';
import request from 'supertest';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { app, admin, installedWorkspace, useShopifyHarness, type Workspace } from './reinstall-harness';
import { claimShopifySyncCycle, updateIntegrationStatus } from 'api-src/services/shopify/shopifyIntegrationStatus.service';
import { claimShopifyUninstallVerification, readOwnedShopifyUninstallVerification, settleShopifyUninstallVerification } from 'api-src/services/shopify/shopifyUninstallVerification.repository';

jest.setTimeout(120_000);
useShopifyHarness();
function deliver(w: Workspace, topic: string, eventId: string, payload: string) {
  return request(app).post('/api/v1/shopify/webhooks').set('Content-Type', 'application/json')
    .set('X-Shopify-Topic', topic).set('X-Shopify-Shop-Domain', w.domain).set('X-Shopify-Webhook-Id', eventId)
    .set('X-Shopify-Triggered-At', new Date().toISOString())
    .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', process.env.SHOPIFY_WEBHOOK_SECRET!).update(payload).digest('base64'))
    .send(payload);
}
async function hold(w: Workspace) {
  expect((await deliver(w, 'app/uninstalled', crypto.randomUUID(), JSON.stringify({ id: 1, domain: w.domain }))).status).toBe(200);
}
async function resolveLive(w: Workspace) {
  const claim = await claimShopifyUninstallVerification();
  expect(claim?.shopId).toBe(w.shopId);
  if (!claim) throw new Error('CLAIM_REQUIRED');
  const authority = await readOwnedShopifyUninstallVerification(claim);
  expect(authority).not.toBeNull();
  if (!authority) throw new Error('AUTHORITY_REQUIRED');
  expect(await settleShopifyUninstallVerification(authority, 'CURRENT_AUTHORITY_VERIFIED', 'CURRENT_AUTHORITY_LIVE')).toBe(true);
}

describe('C1 correction contracts', () => {
  it('resumes an interrupted consumed sync after valid live verification without reconnect and fences the old cycle', async () => {
    const w = await installedWorkspace();
    const row = await admin('shopify_app_installations as i').join('shopify_admin_credentials as c', 'c.installation_id', 'i.id')
      .where('i.shop_id', w.shopId).first('i.id', 'c.credential_generation');
    const integration = await admin('integrations').where({ shop_id: w.shopId, platform: 'shopify' }).first('id');
    const first = await admin('domain_events').where({ shop_id: w.shopId, event_type: 'integration/sync_dispatch_requested' }).orderBy('id', 'desc').first('id');
    const authority = { installationId: Number(row.id), shopDomain: w.domain, generation: String(row.credential_generation), intentDomainEventId: Number(first.id) };
    expect(await claimShopifySyncCycle({ shopId: w.shopId, integrationId: Number(integration.id), intentDomainEventId: Number(first.id), executionAuthority: authority })).toEqual({ kind: 'CLAIMED' });
    await hold(w);
    await expect(updateIntegrationStatus({ shopId: w.shopId, integrationId: Number(integration.id), status: 'SYNCING_ORDERS', executionAuthority: authority })).rejects.toThrow('SHOPIFY_UNINSTALL_VERIFICATION_UNRESOLVED');
    await resolveLive(w);
    const status = await withTenant(w.shopId, trx => trx('integrations').where({ id: integration.id }).first('sync_status'));
    expect(status?.sync_status).toBe('FAILED');
    const intents = await withTenant(w.shopId, trx => trx('domain_events').where({ shop_id: w.shopId, event_type: 'integration/sync_dispatch_requested' }).orderBy('id', 'desc').select('id', 'event_payload'));
    expect(intents[0].event_payload.source).toBe('recovery');
    expect(Number(intents[0].id)).not.toBe(Number(first.id));
    await expect(updateIntegrationStatus({ shopId: w.shopId, integrationId: Number(integration.id), status: 'SYNCING_ORDERS', executionAuthority: authority })).rejects.toThrow('SHOPIFY_SYNC_STALE_AUTHORITY');
    expect(await claimShopifySyncCycle({ shopId: w.shopId, integrationId: Number(integration.id), intentDomainEventId: Number(intents[0].id), executionAuthority: { ...authority, intentDomainEventId: Number(intents[0].id) } })).toEqual({ kind: 'CLAIMED' });
  });

  it.each(['products/create', 'products/update', 'products/delete'])('%s keeps a retryable receipt and applies only after hold resolution', async topic => {
    const w = await installedWorkspace();
    const productId = 1239901;
    const body = JSON.stringify({ id: productId, title: 'C1 original', status: 'active', variants: [{ id: 1239902, title: 'v', sku: 'C1-R' }] });
    if (topic !== 'products/create') expect((await deliver(w, 'products/create', crypto.randomUUID(), body)).status).toBe(200);
    await hold(w);
    const id = crypto.randomUUID();
    const payload = topic === 'products/delete' ? JSON.stringify({ id: productId })
      : JSON.stringify({ id: productId, title: 'C1 changed', status: 'active', variants: [{ id: 1239902, title: 'v', sku: 'C1-R' }] });
    expect((await deliver(w, topic, id, payload)).status).toBe(500);
    expect(await withTenant(w.shopId, trx => trx('integration_webhook_events').where({ shop_id: w.shopId, external_event_id: id }).first('processing_status'))).toEqual({ processing_status: 'failed' });
    expect(Number((await admin('products').where({ shop_id: w.shopId, title: 'C1 changed' }).count('* as n').first())?.n)).toBe(0);
    if (topic === 'products/delete') {
      expect((await admin('products').where({ shop_id: w.shopId, title: 'C1 original' }).first('status'))?.status).toBe('active');
    }
    await resolveLive(w);
    expect((await deliver(w, topic, id, payload)).status).toBe(200);
    expect(await withTenant(w.shopId, trx => trx('integration_webhook_events').where({ shop_id: w.shopId, external_event_id: id }).first('processing_status'))).toEqual({ processing_status: 'processed' });
    if (topic === 'products/delete') {
      expect((await admin('products').where({ shop_id: w.shopId, title: 'C1 original' }).first('status'))?.status).toBe('deleted');
    } else {
      expect(Number((await admin('products').where({ shop_id: w.shopId, title: 'C1 changed' }).count('* as n').first())?.n)).toBe(1);
    }
    expect((await deliver(w, topic, id, payload)).status).toBe(200);
  });
});

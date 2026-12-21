/** C1: a verified but unresolved uninstall suspends use and mutation, without deleting authority. */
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

import { withTenant } from '@lasyncro/backend-core/db.js';
import { SHOPIFY_REQUIRED_SCOPES } from 'api-src/services/shopify/shopifyScopes';
import { resolveShopifyAdminCredentialForConsumer } from 'api-src/services/shopify/shopifyAdminCredentialConsumer.service';
import { claimShopifySyncCycle, updateIntegrationStatus } from 'api-src/services/shopify/shopifyIntegrationStatus.service';
import { admin, axiosPost, installedWorkspace, useShopifyHarness, webhook, type Workspace } from './reinstall-harness';

jest.setTimeout(120_000);
useShopifyHarness();

async function hold(w: Workspace) {
  expect((await webhook(w, 'app/uninstalled', JSON.stringify({ id: 1, domain: w.domain }))).status).toBe(200);
  expect(await withTenant(w.shopId, trx => trx('shopify_uninstall_verifications')
    .where({ shop_id: w.shopId }).first('status'))).toEqual({ status: 'PENDING' });
}

async function execution(w: Workspace) {
  const row = await admin('shopify_app_installations as i')
    .join('shopify_admin_credentials as c', 'c.installation_id', 'i.id')
    .where('i.shop_id', w.shopId).first('i.id', 'i.shop_domain', 'c.credential_generation');
  const integration = await admin('integrations').where({ shop_id: w.shopId, platform: 'shopify' }).first('id', 'sync_status');
  const intent = await admin('domain_events').where({ shop_id: w.shopId, event_type: 'integration/sync_dispatch_requested' })
    .orderBy('id', 'desc').first('id');
  expect(row).toBeTruthy(); expect(integration).toBeTruthy(); expect(intent).toBeTruthy();
  return { integrationId: Number(integration.id), status: integration.sync_status,
    intentDomainEventId: Number(intent.id), executionAuthority: { installationId: Number(row.id),
      shopDomain: row.shop_domain, generation: String(row.credential_generation) } };
}

describe('C1 unresolved uninstall hold', () => {
  it('refuses refresh acquisition before contacting the provider, leaving another tenant usable', async () => {
    const w = await installedWorkspace();
    const other = await installedWorkspace();
    await hold(w);
    axiosPost.mockClear();
    const now = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const result = await resolveShopifyAdminCredentialForConsumer({ shopId: w.shopId, now });
    expect(result.kind).toBe('REAUTH_REQUIRED');
    expect(axiosPost).not.toHaveBeenCalled();
    expect((await resolveShopifyAdminCredentialForConsumer({ shopId: other.shopId, now: new Date() })).kind).toBe('READY');
  });

  it('does not consume a sync intent while an uninstall hold is unresolved', async () => {
    const w = await installedWorkspace();
    const e = await execution(w);
    expect(e.status).toBe('PENDING');
    await hold(w);
    const result = await claimShopifySyncCycle({ shopId: w.shopId, integrationId: e.integrationId,
      intentDomainEventId: e.intentDomainEventId, executionAuthority: e.executionAuthority });
    expect(result).toEqual({ kind: 'REJECTED', reason: 'UNINSTALL_VERIFICATION_UNRESOLVED' });
    expect((await admin('integrations').where({ id: e.integrationId }).first('sync_status')).sync_status).toBe('PENDING');
  });

  it('refuses an in-flight status write after the hold commits', async () => {
    const w = await installedWorkspace();
    const e = await execution(w);
    await hold(w);
    await expect(updateIntegrationStatus({ shopId: w.shopId, integrationId: e.integrationId,
      status: 'SYNCING_PRODUCTS', executionAuthority: e.executionAuthority }))
      .rejects.toThrow('SHOPIFY_UNINSTALL_VERIFICATION_UNRESOLVED');
    expect((await admin('integrations').where({ id: e.integrationId }).first('sync_status')).sync_status).toBe(e.status);
  });

  it('does not return refreshed authority when a hold commits during the provider call', async () => {
    const w = await installedWorkspace();
    let markStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    axiosPost.mockImplementationOnce(async () => {
      markStarted();
      await gate;
      return { data: { access_token: 'synthetic-access', refresh_token: 'synthetic-refresh',
        expires_in: 3600, refresh_token_expires_in: 2592000,
        scope: [...SHOPIFY_REQUIRED_SCOPES].join(',') } };
    });
    const pending = resolveShopifyAdminCredentialForConsumer({ shopId: w.shopId,
      now: new Date(Date.now() + 2 * 60 * 60 * 1000) });
    await started;
    await hold(w);
    release();
    const result = await pending;
    expect(result.kind).toBe('REAUTH_REQUIRED');
  });

});

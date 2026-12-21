/**
 * SF-L2-CONNECTION-PRIVACY-UX-001 C1 — Admin uninstall / privacy authority.
 * After an uninstall from Shopify admin, only verified evidence may fence the shop, and a signed
 * shop/redact must then erase it, in whichever order the two arrive.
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


jest.mock('api-src/services/shopify/shopifyClient.service', () => ({
  createShopifyGraphQLClient: () => ({ request: mockAdminRequest }),
}));

const mockAdminRequest = jest.fn();

import { HttpResponseError } from '@shopify/shopify-api';
import { processShopifyUninstallVerificationOnce } from 'api-src/workers/shopifyUninstallVerification.worker';
import { fetchShopifyUninstallOccurredAt } from 'api-src/services/shopify/shopifyBillingReconciliation.service';
import { runShopifyPrivacyRecoveryCycle } from 'api-src/api/shopify/shopifyPrivacy.service';
import {
  claimShopifyUninstallVerification, readOwnedShopifyUninstallVerification, settleShopifyUninstallVerification,
} from 'api-src/services/shopify/shopifyUninstallVerification.repository';
import {
  admin, count, installedWorkspace, journey, subscription, redactReceipts, shopGid, shopRedactBody, useShopifyHarness, webhook,
  retireRetainedWork, type Workspace,
} from './reinstall-harness';

jest.setTimeout(120_000);
useShopifyHarness();

const APP_GID = 'gid://shopify/App/320563019777';
type Ev = { type: string; occurredAt: Date; shopId?: string; subjectId?: string };
type Page = { events: Ev[]; hasNextPage?: boolean };
let restoreFetch: () => void = () => {};
const eventIds = { next: 0 };

/** Published 2026-07 signature: events(filter: EventFilterInput, orderBy: EventOrder, first: Int, after: String). */
const SCHEMA_VALID = /query\s+\w+\(\s*\$filter:\s*EventFilterInput!?,\s*\$after:\s*String\s*\)/;
/** The 2026-07 root `events` response. */
const eventsPage = (w: Workspace, page: Page) => ({ ok: true, status: 200, json: async () => ({ data: { events: {
  pageInfo: { hasNextPage: page.hasNextPage ?? false, endCursor: page.hasNextPage ? `cursor-${++eventIds.next}` : null },
  edges: page.events.map(e => ({ node: { __typename: 'Relationship', id: `gid://shopify/AppEvent/${++eventIds.next}`,
    occurredAt: e.occurredAt.toISOString(), eventType: e.type,
    shop: { id: e.shopId ?? shopGid(w.domain) }, subject: { id: e.subjectId ?? APP_GID } } })),
} } }) });

/** Shopify after an Admin uninstall: the Admin token is refused and Partner history holds the event. */
function providerHistory(w: Workspace, pages: Ev[] | Page[],
  options: { during?: () => Promise<unknown>; adminStatus?: number } = {}) {
  const status = options.adminStatus ?? 401;
  mockAdminRequest.mockReset();
  mockAdminRequest.mockRejectedValue(new HttpResponseError({
    message: String(status), code: status, statusText: String(status),
  }));
  const all = (pages.length && 'events' in pages[0] ? pages : [{ events: pages }]) as Page[];
  // Only the history query is intercepted; every other provider call stays with the harness.
  const harness = global.fetch;
  restoreFetch = () => { (global as unknown as { fetch: unknown }).fetch = harness; };
  let page = 0;
  const partner = jest.fn(async (_url: unknown, init: { body: string }) => {
    if (!SCHEMA_VALID.test(JSON.parse(init.body).query)) {
      return { ok: true, status: 200, json: async () => ({ errors: [{ message: 'variable type mismatch' }] }) };
    }
    await options.during?.();
    return eventsPage(w, all[page++]);
  });
  (global as unknown as { fetch: unknown }).fetch = jest.fn((url: unknown, init?: { body?: string }) => {
    const query = init?.body ? JSON.parse(init.body).query : '';
    return /events\s*\(\s*filter/.test(query)
      ? partner(url, init as { body: string })
      : harness(url as string, init);
  });
  return partner;
}
/** Shopify records the uninstall before it sends app/uninstalled: one fixed instant per workspace. */
const uninstalledInShopify = new Map<number, Date>();
const uninstall = (w: Workspace): Ev => ({ type: 'RELATIONSHIP_UNINSTALLED', occurredAt: uninstalledInShopify.get(w.shopId)! });
const sent = (partner: jest.Mock, call = 0) => JSON.parse(partner.mock.calls[call][1].body);

async function adminUninstall(w: Workspace) {
  if (!uninstalledInShopify.has(w.shopId)) uninstalledInShopify.set(w.shopId, new Date());
  expect((await webhook(w, 'app/uninstalled', JSON.stringify({ id: 1, domain: w.domain }))).status).toBe(200);
}
const verification = (w: Workspace) => admin('shopify_uninstall_verifications')
  .where({ shop_id: w.shopId }).first('status', 'outcome_code');
const uninstalledAt = async (w: Workspace) =>
  (await admin('shopify_app_installations').where({ shop_id: w.shopId }).first('uninstalled_at')).uninstalled_at;

describe('C — Admin uninstall privacy authority', () => {
  afterEach(async () => {
    restoreFetch();
    mockAdminRequest.mockReset();
    await retireRetainedWork();
  });

  it('A2 RED: verified Admin uninstall and reinstall preserves the original remaining trial', async () => {
    const w = await installedWorkspace();
    const before = await subscription(w.shopId);
    expect(before).toMatchObject({ tier: 'growth', status: 'trialing' });
    await adminUninstall(w);
    providerHistory(w, [uninstall(w)]);
    expect(await processShopifyUninstallVerificationOnce()).toBe('SETTLED');
    expect(await uninstalledAt(w)).not.toBeNull();
    expect(await subscription(w.shopId)).toMatchObject({ tier: 'starter', status: 'canceled', trial_ends_at: before!.trial_ends_at });
    restoreFetch();
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    const after = await subscription(w.shopId);
    expect(after).toMatchObject({ tier: 'growth', status: 'trialing', trial_ends_at: before!.trial_ends_at });
  });

  it('C1: after an uninstall from Shopify admin, shop/redact still erases', async () => {
    const w = await installedWorkspace();
    await adminUninstall(w);
    const partner = providerHistory(w, [uninstall(w)]);
    expect(await processShopifyUninstallVerificationOnce()).toBe('SETTLED');
    const { query, variables } = sent(partner);
    expect(query).toMatch(/events\s*\(\s*filter:\s*\$filter/);
    expect(variables).toEqual({ after: null, filter: {
      subjectType: 'APP', subjectId: APP_GID, shopId: shopGid(w.domain),
      eventTypes: ['RELATIONSHIP_INSTALLED', 'RELATIONSHIP_UNINSTALLED'],
      occurredAtMin: expect.any(String), occurredAtMax: expect.any(String),
    } });
    expect((await webhook(w, 'shop/redact', shopRedactBody(w))).status).toBe(200);
    expect((await redactReceipts(w))[0].error_code).toBe('EXTERNAL_ERASURE_OUTSTANDING');
    expect(await count('customers', { shop_id: w.shopId })).toBe(0);
  });

  it('erases for a shop/redact received before the uninstall settled', async () => {
    const w = await installedWorkspace();
    await adminUninstall(w);
    expect((await webhook(w, 'shop/redact', shopRedactBody(w))).status).toBe(200);
    expect((await redactReceipts(w))[0].error_code).toBe('SHOP_AUTHORITY_NOT_FENCED');
    providerHistory(w, [uninstall(w)]);
    expect(await processShopifyUninstallVerificationOnce()).toBe('SETTLED');
    await runShopifyPrivacyRecoveryCycle();
    expect((await redactReceipts(w))[0].error_code).toBe('EXTERNAL_ERASURE_OUTSTANDING');
    expect(await count('customers', { shop_id: w.shopId })).toBe(0);
  });

  it('does not revive a shop/redact that predates the confirmed uninstall', async () => {
    const w = await installedWorkspace();
    expect((await webhook(w, 'shop/redact', shopRedactBody(w))).status).toBe(200);
    expect((await redactReceipts(w))[0].error_code).toBe('SHOP_AUTHORITY_NOT_FENCED');
    await adminUninstall(w);
    providerHistory(w, [uninstall(w)]);
    expect(await processShopifyUninstallVerificationOnce()).toBe('SETTLED');
    expect(await uninstalledAt(w)).not.toBeNull();
    await runShopifyPrivacyRecoveryCycle();
    expect((await redactReceipts(w))[0]).toMatchObject({ status: 'ESCALATED', error_code: 'SHOP_AUTHORITY_NOT_FENCED', db_redacted_at: null });
    expect(await count('customers', { shop_id: w.shopId })).toBe(1);
  });

  it('keeps receipt identity and deadline, and re-opens the operator notice, when recovering an early redact', async () => {
    const w = await installedWorkspace();
    await adminUninstall(w);
    await webhook(w, 'shop/redact', shopRedactBody(w));
    const receipt = () => admin('shopify_privacy_requests').where({ shop_id: w.shopId }).first();
    const id = (await receipt()).id;
    await admin('shopify_privacy_requests').where({ id }).update({ escalation_notified_at: new Date(), escalation_notice_attempts: 1 });
    const before = await receipt();
    providerHistory(w, [uninstall(w)]);
    await processShopifyUninstallVerificationOnce();
    const requeued = await receipt();
    expect(requeued).toMatchObject({ id, status: 'PENDING', event_id: before.event_id, escalation_notified_at: null,
      installation_epoch: before.installation_epoch, deadline_at: before.deadline_at, payload_sha256: before.payload_sha256 });
  });

  it('a shop/redact blocked by an exhausted uninstall check makes that check run again', async () => {
    const w = await installedWorkspace();
    await adminUninstall(w);
    await admin('shopify_uninstall_verifications').where({ shop_id: w.shopId })
      .update({ status: 'UNRESOLVED', outcome_code: 'PROVIDER_UNVERIFIED', attempt_count: 5 });
    await webhook(w, 'shop/redact', shopRedactBody(w));
    providerHistory(w, [uninstall(w)]);
    expect(await processShopifyUninstallVerificationOnce()).toBe('SETTLED');
    await runShopifyPrivacyRecoveryCycle();
    expect((await redactReceipts(w))[0].error_code).toBe('EXTERNAL_ERASURE_OUTSTANDING');
  });

  it.each([['confirms', true], ['does not confirm', false]])(
    'with an expired stored token, fences only when Partner history %s the uninstall', async (_label, confirmed) => {
      const w = await installedWorkspace();
      await adminUninstall(w);
      await admin('shopify_admin_credentials').where({ shop_id: w.shopId }).update({ access_expires_at: new Date(0) });
      const partner = providerHistory(w, confirmed ? [uninstall(w)] : []);
      expect(await processShopifyUninstallVerificationOnce()).toBe('SETTLED');
      expect(mockAdminRequest).not.toHaveBeenCalled();
      expect(partner).toHaveBeenCalledTimes(1);
      expect(await verification(w)).toEqual(confirmed
        ? { status: 'ALREADY_UNINSTALLED', outcome_code: 'PARTNER_UNINSTALL_CONFIRMED' }
        : { status: 'UNRESOLVED', outcome_code: 'AUTHORITY_UNAVAILABLE' });
    });

  it('an installation older than the 365-day Partner window is still verifiable', async () => {
    const w = await installedWorkspace();
    await adminUninstall(w);
    const partner = providerHistory(w, [uninstall(w)]);
    expect(await fetchShopifyUninstallOccurredAt({ shopGid: shopGid(w.domain), shopDomain: w.domain,
      since: new Date(Date.now() - 500 * 86_400_000) })).toEqual(uninstalledInShopify.get(w.shopId));
    const { occurredAtMin, occurredAtMax } = sent(partner).variables.filter;
    expect(Date.parse(occurredAtMax) - Date.parse(occurredAtMin)).toBeLessThanOrEqual(365 * 86_400_000);
  });

  it('reads every page before deciding', async () => {
    const w = await installedWorkspace();
    await adminUninstall(w);
    const partner = providerHistory(w, [{ events: [uninstall(w)], hasNextPage: true },
      { events: [{ type: 'RELATIONSHIP_INSTALLED', occurredAt: new Date() }] }]);
    expect(await processShopifyUninstallVerificationOnce()).toBe('SETTLED');
    expect(sent(partner, 1).variables.after).toEqual(expect.stringMatching(/^cursor-/));
    expect(await uninstalledAt(w)).toBeNull();
  });

  it.each<[string, (w: Workspace) => Ev[] | Page[], number, number]>([
    ['a later install', (w) => [uninstall(w), { type: 'RELATIONSHIP_INSTALLED', occurredAt: new Date() }], 401, 1],
    ['an uninstall older than this installation period', () => [
      { type: 'RELATIONSHIP_UNINSTALLED', occurredAt: new Date(Date.now() - 86_400_000) }], 401, 1],
    ['no relationship event', () => [], 401, 1],
    ['another shop', (w) => [{ ...uninstall(w), shopId: 'gid://shopify/Shop/1' }], 401, 1],
    ['another app', (w) => [{ ...uninstall(w), subjectId: 'gid://shopify/App/1' }], 401, 1],
    ['a page sequence longer than the read bound', (w) => Array.from({ length: 10 }, (_, i) => (
      { events: i === 0 ? [uninstall(w)] : [], hasNextPage: true })), 401, 10],
    ['an uninstall while the Admin check failed without refusing the token', (w) => [uninstall(w)], 503, 0],
  ])('retains the hold when Partner history shows %s', async (_label, pages, adminStatus, reads) => {
    const w = await installedWorkspace();
    await adminUninstall(w);
    const partner = providerHistory(w, pages(w), { adminStatus });
    expect(await processShopifyUninstallVerificationOnce()).toBe('SETTLED');
    expect(partner).toHaveBeenCalledTimes(reads); // the intended provider path was exercised
    expect((await verification(w)).status).toBe('UNRESOLVED');
    expect(await uninstalledAt(w)).toBeNull();
  });

  it('does not fence authority that moved while the provider was being read', async () => {
    const w = await installedWorkspace();
    await adminUninstall(w);
    providerHistory(w, [uninstall(w)], { during: () =>
      admin('shopify_admin_credentials').where({ shop_id: w.shopId }).increment('credential_generation', 1) });
    expect(await processShopifyUninstallVerificationOnce()).toBe('SETTLED');
    expect(await verification(w)).toEqual({ status: 'UNRESOLVED', outcome_code: 'AUTHORITY_CHANGED' });
    expect(await uninstalledAt(w)).toBeNull();
  });

  it('settles every duplicate receipt of the ended installation together', async () => {
    const w = await installedWorkspace();
    await adminUninstall(w);
    await adminUninstall(w);
    providerHistory(w, [uninstall(w)]);
    expect(await processShopifyUninstallVerificationOnce()).toBe('SETTLED');
    expect(await admin('shopify_uninstall_verifications').where({ shop_id: w.shopId }).select('status'))
      .toEqual([{ status: 'ALREADY_UNINSTALLED' }, { status: 'ALREADY_UNINSTALLED' }]);
    expect(await admin('integration_webhook_events')
      .where({ shop_id: w.shopId, event_type: 'app/uninstalled' }).select('processing_status'))
      .toEqual([{ processing_status: 'processed' }, { processing_status: 'processed' }]);
  });

  it('rejects an expired claim: nothing is settled or fenced', async () => {
    const w = await installedWorkspace();
    await adminUninstall(w);
    const claim = await claimShopifyUninstallVerification();
    expect(claim?.shopId).toBe(w.shopId);
    const authority = await readOwnedShopifyUninstallVerification(claim!);
    await admin('shopify_uninstall_verifications').where({ id: claim!.id })
      .update({ lease_expires_at: new Date(Date.now() - 60_000) });
    expect(await settleShopifyUninstallVerification(authority!, 'ALREADY_UNINSTALLED',
      'PARTNER_UNINSTALL_CONFIRMED', uninstalledInShopify.get(w.shopId)!)).toBe(false);
    expect((await verification(w)).status).toBe('PROCESSING');
    expect(await uninstalledAt(w)).toBeNull();
  });
});

/**
 * SF-L2-CONNECTION-PRIVACY-UX-001 C2 — erasure / reinstall interlock and repeated erasure.
 * Disposable DB, provider-mocked. Every journey and privacy webhook uses the real app.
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

import crypto from 'crypto';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { executeShopRedaction, runShopifyPrivacyRecoveryCycle } from 'api-src/api/shopify/shopifyPrivacy.service';
import {
  admin, authorizeState, callback, count, erase, expectOneFreshWorkspace, fencedUninstall, founder, install,
  installedWorkspace, journey, programProvider, redactReceipts, shopRedactBody, useShopifyHarness, webhook,
  type Browser, type Workspace,
} from './reinstall-harness';

jest.setTimeout(120_000);
useShopifyHarness();

const HOUR = 3_600_000;
const T2 = ['shopify_admin_credential_rotation'];
const installationOf = (w: Workspace) => admin('shopify_app_installations').where({ shop_id: w.shopId }).first();
const customers = (w: Workspace) => count('customers', { shop_id: w.shopId });

/** A received, not yet executed shop/redact for the current period. */
async function pendingRedact(w: Workspace, fields: Record<string, unknown> = {}) {
  const installation = await installationOf(w);
  const [row] = await withTenant(w.shopId, async trx => trx('shopify_privacy_requests').insert({
    shop_id: w.shopId, shop_domain: w.domain, event_id: crypto.randomUUID(), topic: 'shop/redact',
    installation_id: installation.id, installation_epoch: trx.raw('public.privacy_installation_epoch(?, ?)', [w.shopId, installation.id]),
    shopify_triggered_at: new Date(), payload_sha256: crypto.randomBytes(32).toString('hex'),
    status: 'FAILED', error_code: 'SHOP_ERASURE_FAILED', next_attempt_at: new Date(Date.now() + HOUR), ...fields,
  }).returning('id'));
  return String(row.id);
}
const makeDue = (id: string) => admin('shopify_privacy_requests').where({ id }).update({ next_attempt_at: new Date(0) });

/** Move this shop's recorded lifecycle into the past (the event ledger is immutable to the app). */
async function age(w: Workspace, hours: number) {
  await admin.transaction(async trx => {
    await trx.raw("SET LOCAL session_replication_role = 'replica'");
    const shift = `interval '${hours} hours'`;
    await trx.raw(`UPDATE domain_events SET event_time = event_time - ${shift} WHERE shop_id = ?`, [w.shopId]);
    await trx.raw(`UPDATE shopify_privacy_installation_markers SET uninstalled_at = uninstalled_at - ${shift} WHERE shop_id = ?`, [w.shopId]);
    await trx.raw(`UPDATE shopify_app_installations SET uninstalled_at = uninstalled_at - ${shift}, installed_at = installed_at - ${shift} WHERE shop_id = ?`, [w.shopId]);
  });
}

/** Erased once, reinstalled with new data, then uninstalled again `hoursAgo`. */
async function secondCycle(hoursAgo: number) {
  const w = await installedWorkspace();
  await erase(w);
  expect((await journey(w.domain, w.who)).session).not.toBeNull();
  await withTenant(w.shopId, trx => trx('customers').insert({ shop_id: w.shopId,
    external_customer_id: crypto.randomBytes(32).toString('hex'), email: 'second@red.example' }));
  await fencedUninstall(w);
  await age(w, hoursAgo);
  return w;
}

describe('migration 0281', () => {
  it('changes only the gate body, down restores 0266, and up is re-appliable', async () => {
    const m = await import('../../../apps/backend/migrations/20270105120000_0281_repeated_shop_erasure_authority');
    const read = async () => (await admin.raw(`SELECT prosrc, proowner, proacl::text, prosecdef, provolatile, proconfig
      FROM pg_proc WHERE oid = 'public.privacy_request_in_current_epoch(public.shopify_privacy_requests)'::regprocedure`)).rows[0];
    // 0284 extends this gate; put the installed version back for the suites that follow.
    const { rows: [installed] } = await admin.raw(`SELECT pg_get_functiondef(
      'public.privacy_request_in_current_epoch(public.shopify_privacy_requests)'::regprocedure) AS source`);
    await admin.transaction(trx => m.up(trx)); // another suite may have re-created 0266's version
    const { prosrc: after, ...identity } = await read();
    await admin.transaction(trx => m.down(trx));
    const { prosrc: before, ...identityDown } = await read();
    await admin.transaction(trx => m.up(trx));
    expect(identityDown).toEqual(identity);
    expect((await read()).prosrc).toBe(after);
    await admin.raw(installed.source);
    expect(after).toContain("interval '48 hours'");
    const source = require('fs').readFileSync(require('path').resolve(__dirname,
      '../../../apps/backend/migrations/20261222120000_0266_shopify_customer_redaction.ts'), 'utf8');
    const original = /privacy_request_in_current_epoch\(r [\s\S]*?\$gate\$([\s\S]*?)\$gate\$/.exec(source)![1];
    const normal = (sql: string) => sql.replace(/\s+/g, ' ').trim();
    expect(normal(before)).toBe(normal(original));
  });
});

describe('C2.1 — reinstall and erasure never overlap', () => {
  it('an erasure that raced a committing reinstall revalidates and erases nothing', async () => {
    const w = await installedWorkspace();
    await fencedUninstall(w);
    const id = await pendingRedact(w);
    await makeDue(id);
    const installation = await installationOf(w);
    const reinstall = await admin.transaction();
    await reinstall.raw('SELECT pg_advisory_xact_lock(hashtext(?), ?)', [...T2, w.shopId]);
    await reinstall('shopify_app_installations').where({ id: installation.id }).update({ uninstalled_at: null });
    await reinstall.raw(`INSERT INTO domain_events (shop_id, event_type, event_payload, event_time, event_version, external_event_id)
      VALUES (?, 'integration/sync_dispatch_requested', jsonb_build_object('installation_id', ?::integer, 'source', 'reconnect'),
        clock_timestamp(), 1, ?)`, [w.shopId, installation.id, `c2-${crypto.randomUUID()}`]);
    const erasing = executeShopRedaction(w.shopId, id);
    await new Promise(r => setTimeout(r, 400));
    await reinstall.commit();
    await erasing;
    expect(await customers(w)).toBe(1);
    expect((await redactReceipts(w))[0]).toMatchObject({ status: 'ESCALATED', db_redacted_at: null });
  });

  it('yields to a writer already inside the tenant instead of deadlocking with it', async () => {
    const w = await installedWorkspace();
    await fencedUninstall(w);
    const id = await pendingRedact(w);
    await makeDue(id);
    const writer = await admin.transaction();
    await writer.raw("SELECT pg_advisory_xact_lock_shared(hashtextextended('privacy_shop_erasure:' || ?::text, 1076))", [w.shopId]);
    const erasing = executeShopRedaction(w.shopId, id);
    await new Promise(r => setTimeout(r, 300));
    await writer.raw('SELECT pg_advisory_xact_lock(hashtext(?), ?)', [...T2, w.shopId]);
    await writer.commit();
    await erasing;
    expect((await redactReceipts(w))[0].error_code).toBe('EXTERNAL_ERASURE_OUTSTANDING');
  });

  it.each([
    ['pending', { status: 'FAILED' }],
    ['executing', { status: 'PROCESSING', lease_expires_at: new Date(Date.now() + HOUR) }],
    ['partially erased', { status: 'ESCALATED', error_code: 'SHOP_ERASURE_RESIDUAL' }],
  ])('holds activation while an erasure is %s, at entry and at the callback', async (_label, fields) => {
    const w = await installedWorkspace();
    await fencedUninstall(w);
    programProvider();
    const browser: Browser = new Map();
    const state = authorizeState(await install(w.domain, browser), w.domain)!;
    expect(state).toBeTruthy();
    await pendingRedact(w, fields);
    const back = await callback(w.domain, state, browser, w.who);
    expect(back.status).toBe(409);
    expect(back.body).toMatchObject({ error: 'SHOPIFY_ERASURE_IN_PROGRESS' });
    const entry = await install(w.domain, new Map());
    expect(entry.status).toBe(409);
    expect(entry.body).toMatchObject({ error: 'SHOPIFY_ERASURE_IN_PROGRESS' });
    expect((await installationOf(w)).uninstalled_at).not.toBeNull();
  });

  it('releases the hold when the database erasure completes, then installs a fresh workspace', async () => {
    const w = await installedWorkspace();
    await fencedUninstall(w);
    const id = await pendingRedact(w);
    expect((await journey(w.domain, w.who)).session).toBeNull();
    await makeDue(id);
    await runShopifyPrivacyRecoveryCycle();
    expect((await redactReceipts(w))[0].error_code).toBe('EXTERNAL_ERASURE_OUTSTANDING');
    const who = founder();
    expect((await journey(w.domain, who)).session).not.toBeNull();
    await expectOneFreshWorkspace(w, who);
    expect(await customers(w)).toBe(0);
  });
});

describe('C2.2 — repeated erasure (Shopify sends the same signed body every time)', () => {
  it('erases again once this period’s verified uninstall is 48 hours old, and allows a third install', async () => {
    const w = await secondCycle(49);
    expect((await webhook(w, 'shop/redact', shopRedactBody(w))).status).toBe(200);
    const receipts = await redactReceipts(w);
    expect(receipts.map(r => r.error_code)).toEqual(['EXTERNAL_ERASURE_OUTSTANDING', 'EXTERNAL_ERASURE_OUTSTANDING']);
    expect(receipts[1].db_redacted_at).not.toBeNull();
    expect(await customers(w)).toBe(0);
    expect(await count('shopify_privacy_shop_erasures', { shop_id: w.shopId })).toBe(2);
    const who = founder();
    expect((await journey(w.domain, who)).session).not.toBeNull();
    await expectOneFreshWorkspace(w, who);
  });

  it('waits, holding activation, when it arrives just before 48 hours', async () => {
    const w = await secondCycle(47.5);
    await webhook(w, 'shop/redact', shopRedactBody(w));
    const second = (await redactReceipts(w))[1];
    expect(second).toMatchObject({ status: 'PENDING', error_code: 'PRIVACY_REDACTION_WINDOW_PENDING' });
    expect(await customers(w)).toBe(1);
    expect((await install(w.domain, new Map())).status).toBe(409);
    await age(w, 1);
    await makeDue(second.id);
    await runShopifyPrivacyRecoveryCycle();
    expect((await redactReceipts(w))[1].error_code).toBe('EXTERNAL_ERASURE_OUTSTANDING');
    expect(await customers(w)).toBe(0);
  });

  it('a copy arriving soon after the uninstall goes to the operator, blocks nobody, and does not block the real one', async () => {
    const w = await secondCycle(1);
    await webhook(w, 'shop/redact', shopRedactBody(w));
    expect((await redactReceipts(w))[1]).toMatchObject({ status: 'ESCALATED',
      error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS', db_redacted_at: null });
    expect(await customers(w)).toBe(1);
    expect((await install(w.domain, new Map())).status).toBe(302);
    await age(w, 48);
    await webhook(w, 'shop/redact', shopRedactBody(w));
    expect((await redactReceipts(w))[2].error_code).toBe('EXTERNAL_ERASURE_OUTSTANDING');
  });

  it('a copy received before this period’s uninstall never becomes authority', async () => {
    const w = await installedWorkspace();
    await erase(w);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    await age(w, 2); // the new period started two hours before the copy arrives
    const digest = crypto.createHash('sha256').update(shopRedactBody(w)).digest('hex');
    const id = await pendingRedact(w, { payload_sha256: digest });
    await fencedUninstall(w);
    await age(w, 49);
    // Every other condition now holds: only its arrival before the uninstall refuses it.
    const arrived = new Date(Date.now() - 49.5 * HOUR);
    await admin('shopify_privacy_requests').where({ id })
      .update({ created_at: arrived, shopify_triggered_at: arrived, next_attempt_at: new Date(0) });
    await executeShopRedaction(w.shopId, id);
    expect(await admin('shopify_privacy_requests').where({ id }).first()).toMatchObject({
      status: 'ESCALATED', error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS', db_redacted_at: null });
    expect(await count('shop_memberships', { shop_id: w.shopId })).toBe(1);
  });
});

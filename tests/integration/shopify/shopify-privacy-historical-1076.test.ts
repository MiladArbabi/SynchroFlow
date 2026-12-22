/**
 * Release A.1 (GH-1076) R1-R12: historical shop erasure, late genuine requests and retained
 * merchant identity. Disposable PostgreSQL only; every provider boundary is mocked.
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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { Knex } from 'knex';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { assertSecurityPostconditions as assert0277SecurityPostconditions } from '../../../apps/backend/migrations/20270101120000_0277_shopify_credential_rejection_health';
import * as m from '../../../apps/backend/migrations/20270108120000_0284_historical_shop_erasure';
import {
  executeShopRedaction, runShopifyPrivacyRecoveryCycle, sendPrivacyEscalation,
} from 'api-src/api/shopify/shopifyPrivacy.service';
import {
  startShopifyPrivacyRecoveryWorker, stopShopifyPrivacyRecoveryWorker,
} from 'api-src/workers/shopifyPrivacyRecovery.worker';
import {
  admin, count, erase, expectOneFreshWorkspace, fencedUninstall, installedWorkspace, journey,
  redactReceipts, shopRedactBody, useShopifyHarness, webhook, type Workspace,
} from './reinstall-harness';

jest.setTimeout(120_000);
// Registered before the harness, whose own afterAll closes the pool this needs.
afterAll(async () => {
  await admin.raw(m.HISTORICAL_TARGET_SQL);
  await m.assertSecurityPostconditions(admin);
});
useShopifyHarness();

const ROOT = path.resolve(__dirname, '../../..');
const CUTOFF = new Date('2026-12-13T00:00:00Z');
const OPERATOR = 'founder-milad';
const FUNCTIONS = {
  gate: 'public.privacy_request_in_current_epoch(public.shopify_privacy_requests)',
  executor: 'public.execute_shopify_shop_redaction(uuid)',
  completion: 'public.complete_shopify_privacy_request(integer,uuid,text,jsonb)',
} as const;

const installationOf = (w: Workspace) => admin('shopify_app_installations').where({ shop_id: w.shopId }).first();
const markerOf = async (w: Workspace) => new Date((await admin('shopify_privacy_installation_markers')
  .where({ shop_id: w.shopId }).orderBy('uninstalled_at', 'desc').first()).uninstalled_at);
const sourceOf = async (db: Knex, signature: string) =>
  String((await db.raw('SELECT prosrc FROM pg_proc WHERE oid = ?::regprocedure', [signature])).rows[0].prosrc);
const audits = (requestId: string) => admin('historical_shop_erasure_authorizations').where({ request_id: requestId });

/** Move the recorded lifecycle so the uninstall happened at exactly `at` (ledger is app-immutable). */
async function uninstalledAt(w: Workspace, at: Date) {
  const shift = `${(await markerOf(w)).getTime() - at.getTime()} milliseconds`;
  await admin.transaction(async trx => {
    await trx.raw("SET LOCAL session_replication_role = 'replica'");
    await trx.raw('UPDATE domain_events SET event_time = event_time - ?::interval WHERE shop_id = ?', [shift, w.shopId]);
    await trx('shopify_privacy_installation_markers').where({ shop_id: w.shopId }).update({ uninstalled_at: at });
    await trx.raw(`UPDATE shopify_app_installations SET uninstalled_at = ?, installed_at = installed_at - ?::interval
      WHERE shop_id = ?`, [at, shift, w.shopId]);
  });
}

/** The real allowlist names three production tenants; behaviour is exercised on synthetic ones. */
const targets = new Set<number>();
async function allowTarget(w: Workspace) {
  targets.add(w.shopId);
  await admin.raw(`CREATE OR REPLACE FUNCTION public.privacy_historical_erasure_target(p_shop integer) RETURNS boolean
    LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$ SELECT p_shop IN (${[...targets].join(',')}) $$`);
}

const IDENTITY = { name: 'Jane Owner Test Store', email: 'jane.owner@red.example', error: 'sync failed for jane.owner@red.example' };
async function giveIdentity(w: Workspace) {
  await admin('shops').where({ id: w.shopId }).update({ name: IDENTITY.name });
  await admin('integrations').where({ shop_id: w.shopId })
    .update({ sync_notify_email: IDENTITY.email, sync_last_error: IDENTITY.error });
}
async function identityOf(w: Workspace) {
  const shop = await admin('shops').where({ id: w.shopId }).first('name');
  const integration = await admin('integrations').where({ shop_id: w.shopId })
    .first('sync_notify_email', 'sync_last_error', 'platform_shop_name');
  return { name: shop.name, email: integration.sync_notify_email, error: integration.sync_last_error,
    domain: integration.platform_shop_name };
}
const cleared = (w: Workspace) => ({ name: w.domain, email: null, error: null, domain: w.domain });

/** An uninstall that predates the privacy pipeline: fenced, marked, no recorded request. */
async function historicalWorkspace(at = new Date('2026-08-05T18:29:48Z')) {
  const w = await installedWorkspace();
  await giveIdentity(w);
  await fencedUninstall(w);
  await uninstalledAt(w, at);
  await allowTarget(w);
  return w;
}

const evidence = async (w: Workspace, over: Record<string, unknown> = {}) => ({
  case_id: `case-${w.shopId}`,
  owner_authorization_ref: `owner-auth-${crypto.randomUUID()}`,
  partner_uninstalled_at: new Date((await markerOf(w).catch(() => CUTOFF)).getTime() - 2000).toISOString(),
  partner_history_ref: `partner-history-${w.shopId}`,
  partner_no_later_install: true,
  scope_review_ref: `scope-${w.shopId}`,
  offsite_evidence_ref: `offsite-${w.shopId}`,
  erasure_register_ref: `register-${w.shopId}`,
  manifest_sha256: crypto.createHash('sha256').update(`manifest-${w.shopId}`).digest('hex'),
  ...over,
});
async function authorize(w: Workspace, proof: Record<string, unknown>, execute = true, installationId?: number) {
  const installation = installationId ?? Number((await installationOf(w)).id);
  const result = await admin.raw(
    'SELECT public.authorize_historical_shop_erasure(?, ?, ?, ?::jsonb, ?) AS outcome',
    [w.shopId, installation, OPERATOR, JSON.stringify(proof), execute]);
  return String(result.rows[0].outcome);
}
/** Everything an authorization could write for this tenant. */
async function written(w: Workspace) {
  const requests = await admin('shopify_privacy_requests').where({ shop_id: w.shopId }).orderBy('id');
  return JSON.stringify({ requests, customers: await count('customers', { shop_id: w.shopId }),
    erasures: await count('shopify_privacy_shop_erasures', { shop_id: w.shopId }), identity: await identityOf(w),
    audits: Number((await admin('historical_shop_erasure_authorizations').count('* as c').first())?.c) });
}
async function refusedWithoutWrites(w: Workspace, proof: Record<string, unknown>, code: RegExp, installationId?: number) {
  const before = await written(w);
  for (const execute of [false, true]) {
    await expect(authorize(w, proof, execute, installationId)).rejects.toThrow(code);
  }
  expect(await written(w)).toBe(before);
}
const erasures = (w: Workspace) => count('shopify_privacy_shop_erasures', { shop_id: w.shopId });
const genuine = async (w: Workspace) => {
  expect((await webhook(w, 'shop/redact', shopRedactBody(w))).status).toBe(200);
};
const caseRow = (w: Workspace) => admin('shopify_privacy_requests').where({ shop_id: w.shopId })
  .whereNotNull('historical_case_id').first();
async function completeRequest(w: Workspace, requestId: string, over: Record<string, unknown> = {}) {
  const item = (ref: string, result = 'verified_absent') =>
    ({ result, evidence_ref: `${ref}-${w.shopId}`, verified_at: new Date(Date.now() - 1).toISOString() });
  const result = await admin.raw('SELECT public.complete_shopify_privacy_request(?, ?::uuid, ?, ?::jsonb) AS outcome',
    [w.shopId, requestId, OPERATOR, JSON.stringify({ historical_application_logs: item('logs'),
      external_label_files: item('labels'), backups: item('backups', 'expired'),
      retained_identifiers: item('retained', 'fulfilled'), ...over })]);
  return String(result.rows[0].outcome);
}

describe('R12 migration 0284', () => {
  it('runs down and up, restoring the exact earlier functions and the 0277 contract in between', async () => {
    const stale = await installedWorkspace();
    await erase(stale);
    await giveIdentity(stale); // what an erasure before A.1 left behind
    await expect(admin.transaction(async trx => {
      const now = Object.fromEntries(await Promise.all(Object.entries(FUNCTIONS)
        .map(async ([name, signature]) => [name, await sourceOf(trx, signature)])));
      await m.assertSecurityPostconditions(trx);
      await m.down(trx);
      await assert0277SecurityPostconditions(trx);
      await expect(trx.transaction(sp => m.assertSecurityPostconditions(sp))).rejects.toThrow();
      for (const [name, signature] of Object.entries(FUNCTIONS)) {
        const restored = await sourceOf(trx, signature);
        expect(restored).not.toBe(now[name]);
        expect(restored).not.toMatch(/RELEASE_A1/);
        // Removing the marked blocks is the only difference: the certified text is byte-identical.
        expect(now[name].replace(/\n\/\* RELEASE_A1_BEGIN \*\/[\s\S]*?\/\* RELEASE_A1_END \*\//g, '')).toBe(restored);
      }
      const { rows: [gone] } = await trx.raw(`SELECT
        to_regclass('public.historical_shop_erasure_authorizations') IS NULL AS audit,
        to_regprocedure('public.privacy_reset_erased_identity(integer,integer,bigint)') IS NULL AS helper,
        to_regprocedure('public.privacy_historical_erasure_target(integer)') IS NULL AS target,
        NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'shopify_privacy_requests'
          AND column_name = 'historical_case_id') AS field`);
      expect(gone).toEqual({ audit: true, helper: true, target: true, field: true });
      await m.up(trx);
      for (const [name, signature] of Object.entries(FUNCTIONS)) expect(await sourceOf(trx, signature)).toBe(now[name]);
      // The upgrade itself cleans the shop that was erased before it.
      expect((await trx('shops').where({ id: stale.shopId }).first('name')).name).toBe(stale.domain);
      expect(await trx('integrations').where({ shop_id: stale.shopId }).first('sync_notify_email', 'sync_last_error'))
        .toEqual({ sync_notify_email: null, sync_last_error: null });
      await trx('shopify_privacy_requests').where({ shop_id: stale.shopId }).update({ error_code: 'ERASURE_ALREADY_RECORDED' });
      await expect(trx.transaction(sp => m.down(sp))).rejects.toThrow('PRIVACY_HISTORICAL_DUPLICATES_OPEN');
      throw new Error('ROUND_TRIP_ROLLBACK');
    })).rejects.toThrow('ROUND_TRIP_ROLLBACK');
  });

  it.each([
    ['the identity helper opened to the runtime role',
      'GRANT EXECUTE ON FUNCTION public.privacy_reset_erased_identity(integer,integer,bigint) TO sf_app'],
    ['the authorization opened to the runtime role',
      'GRANT EXECUTE ON FUNCTION public.authorize_historical_shop_erasure(integer,integer,text,jsonb,boolean) TO sf_app'],
    ['a widened allowlist', `CREATE OR REPLACE FUNCTION public.privacy_historical_erasure_target(p_shop integer)
      RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$ SELECT true $$`],
    ['a disabled case guard', 'ALTER TABLE public.shopify_privacy_requests DISABLE TRIGGER historical_case_guard'],
    ['runtime access to the audit', 'GRANT INSERT ON public.historical_shop_erasure_authorizations TO sf_app'],
    ['a weakened case CHECK', `ALTER TABLE public.shopify_privacy_requests
      DROP CONSTRAINT shopify_privacy_requests_historical_check,
      ADD CONSTRAINT shopify_privacy_requests_historical_check CHECK (true)`],
    ['a dropped period index', 'DROP INDEX public.shopify_privacy_requests_historical_period_idx'],
    ['a dropped case index', 'DROP INDEX public.shopify_privacy_requests_historical_case_idx'],
    ['a period index that is no longer unique', `DROP INDEX public.shopify_privacy_requests_historical_period_idx;
      CREATE INDEX shopify_privacy_requests_historical_period_idx ON public.shopify_privacy_requests
        (shop_id, installation_id, installation_epoch) WHERE historical_case_id IS NOT NULL`],
    ['a gate that always agrees', `DO $x$ DECLARE s text := pg_get_functiondef(
      'public.privacy_request_in_current_epoch(public.shopify_privacy_requests)'::regprocedure); BEGIN
      EXECUTE replace(s, E'started timestamptz;\\n    BEGIN', E'started timestamptz;\\n    BEGIN RETURN true;'); END $x$`],
    ['an executor that skips the gate', `DO $x$ DECLARE s text := pg_get_functiondef(
      'public.execute_shopify_shop_redaction(uuid)'::regprocedure); BEGIN
      EXECUTE replace(s, 'IF NOT public.privacy_request_in_current_epoch(receipt) THEN', 'IF false THEN'); END $x$`],
    ['a completion without evidence order', `DO $x$ DECLARE s text := pg_get_functiondef(
      'public.complete_shopify_privacy_request(integer,uuid,text,jsonb)'::regprocedure); BEGIN
      EXECUTE replace(s, 'IF t > now() OR', 'IF false OR'); END $x$`],
    ['an executor opened to PUBLIC', 'GRANT EXECUTE ON FUNCTION public.execute_shopify_shop_redaction(uuid) TO PUBLIC'],
    ['a completion opened to the runtime role', `GRANT EXECUTE ON FUNCTION
      public.complete_shopify_privacy_request(integer,uuid,text,jsonb) TO sf_app`],
    ['an audit policy opened to everyone', `CREATE POLICY open_audit ON public.historical_shop_erasure_authorizations USING (true)`],
    ['an audit detached from its request', `ALTER TABLE public.historical_shop_erasure_authorizations
      DROP CONSTRAINT historical_shop_erasure_authorizations_request_id_fkey`],
    ['a manifest binding that is gone', `ALTER TABLE public.historical_shop_erasure_authorizations
      DROP CONSTRAINT historical_authorization_manifest_fkey`],
    ['manifests that may repeat', `ALTER TABLE public.historical_shop_erasure_manifests
      DROP CONSTRAINT historical_shop_erasure_manifests_pkey`],
    ['mutable manifests', `ALTER TABLE public.historical_shop_erasure_manifests DISABLE TRIGGER historical_manifest_immutable`],
    ['an immutability function that allows changes', `CREATE OR REPLACE FUNCTION public.privacy_completion_audit_immutable()
      RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $f$ BEGIN RETURN OLD; END $f$`],
    ['a mutable audit', `ALTER TABLE public.historical_shop_erasure_authorizations
      DISABLE TRIGGER historical_authorization_immutable`],
  ])('the protected assertion refuses %s', async (_name, drift) => {
    await expect(admin.transaction(async trx => {
      await trx.raw(m.HISTORICAL_TARGET_SQL);
      await m.assertSecurityPostconditions(trx);
      await trx.raw(drift);
      await m.assertSecurityPostconditions(trx);
      throw new Error('DRIFT_ACCEPTED'); // never commit a drift into the suites that follow
    })).rejects.toThrow(/PRIVACY_HISTORICAL_[A-Z_]+_INVALID|PRIVACY_IDENTITY_HELPER_INVALID|PRIVACY_EXECUTOR_FUNCTION_INVALID/);
  });
});

describe('R1 only the founder path can create or change a historical case', () => {
  it('refuses runtime and executor roles', async () => {
    const w = await historicalWorkspace();
    const installation = await installationOf(w);
    const proof = await evidence(w);
    await expect(withTenant(w.shopId, trx => trx.raw(
      'SELECT public.authorize_historical_shop_erasure(?, ?, ?, ?::jsonb, true)',
      [w.shopId, installation.id, OPERATOR, JSON.stringify(proof)]))).rejects.toThrow(/permission denied/);
    await expect(admin.transaction(async trx => {
      await trx.raw('SET LOCAL ROLE sf_privacy_executor');
      await trx.raw('SELECT public.authorize_historical_shop_erasure(?, ?, ?, ?::jsonb, true)',
        [w.shopId, installation.id, OPERATOR, JSON.stringify(proof)]);
    })).rejects.toThrow(/permission denied/);
    const forged = { shop_id: w.shopId, shop_domain: w.domain, topic: 'shop/redact', event_id: 'historical:forged-1',
      historical_case_id: 'forged-1', installation_id: installation.id, installation_epoch: 0 };
    await expect(withTenant(w.shopId, trx => trx('shopify_privacy_requests').insert(forged)))
      .rejects.toThrow(/PRIVACY_HISTORICAL_CASE_FORBIDDEN/);
    await expect(withTenant(w.shopId, trx => trx('historical_shop_erasure_authorizations').select('*')))
      .rejects.toThrow(/permission denied/);
    expect(await count('shopify_privacy_requests', { shop_id: w.shopId })).toBe(0);
  });

  it('the runtime can process a case but not turn a request into one, retarget it or re-queue it', async () => {
    const w = await historicalWorkspace();
    expect(await authorize(w, await evidence(w))).toBe('AUTHORIZED');
    const row = await caseRow(w);
    const set = (fields: Record<string, unknown>, id = row.id) => withTenant(w.shopId, trx =>
      trx('shopify_privacy_requests').where({ id }).update(fields));
    for (const fields of [{ historical_case_id: null }, { installation_epoch: 1 }, { event_id: 'historical:other' }]) {
      await expect(set(fields)).rejects.toThrow(/PRIVACY_HISTORICAL_CASE_FORBIDDEN/);
    }
    await admin('shopify_privacy_requests').where({ id: row.id })
      .update({ status: 'ESCALATED', error_code: 'PRIVACY_RETRY_EXHAUSTED' });
    await expect(set({ status: 'PENDING' })).rejects.toThrow(/PRIVACY_HISTORICAL_CASE_FORBIDDEN/);
    const other = await installedWorkspace();
    const [plain] = await withTenant(other.shopId, trx => trx('shopify_privacy_requests').insert({
      shop_id: other.shopId, shop_domain: other.domain, topic: 'shop/redact', event_id: crypto.randomUUID(),
      status: 'ESCALATED' }).returning('id'));
    await expect(withTenant(other.shopId, trx => trx('shopify_privacy_requests').where({ id: plain.id })
      .update({ historical_case_id: 'forged-2', event_id: 'historical:forged-2' })))
      .rejects.toThrow(/PRIVACY_HISTORICAL_CASE_FORBIDDEN/);
  });
});

describe('R2 eligibility', () => {
  it('the shipped allowlist is exactly shops 14, 15 and 24', async () => {
    await expect(admin.transaction(async trx => {
      await trx.raw(m.HISTORICAL_TARGET_SQL);
      const { rows } = await trx.raw(`SELECT s FROM generate_series(-10, 100000) s
        WHERE public.privacy_historical_erasure_target(s) ORDER BY s`);
      expect(rows.map((r: { s: number }) => r.s)).toEqual([14, 15, 24]);
      throw new Error('ALLOWLIST_ROLLBACK');
    })).rejects.toThrow('ALLOWLIST_ROLLBACK');
  });

  it('refuses a shop outside the allowlist, even when everything else qualifies', async () => {
    const w = await historicalWorkspace();
    targets.delete(w.shopId);
    await allowTarget({ ...w, shopId: 2_147_483_000 });
    await refusedWithoutWrites(w, await evidence(w), /PRIVACY_HISTORICAL_TARGET/);
  });

  it('refuses another installation, an installed shop and a shop with usable credentials', async () => {
    const w = await historicalWorkspace();
    await refusedWithoutWrites(w, await evidence(w), /PRIVACY_HISTORICAL_INSTALLATION/, 2_000_000_000);
    const live = await installedWorkspace();
    await allowTarget(live);
    await refusedWithoutWrites(live, await evidence(w, { case_id: 'case-live' }), /PRIVACY_HISTORICAL_NOT_UNINSTALLED/);
    await admin.transaction(async trx => {
      await trx.raw("SET LOCAL session_replication_role = 'replica'");
      await trx.raw('ALTER TABLE shopify_admin_credentials DISABLE TRIGGER USER');
      const updated = await trx.raw(`UPDATE shopify_admin_credentials c SET credential_state = live.credential_state,
          access_token_encrypted = live.access_token_encrypted, refresh_token_encrypted = live.refresh_token_encrypted,
          access_expires_at = live.access_expires_at, refresh_expires_at = live.refresh_expires_at
        FROM shopify_admin_credentials live WHERE c.shop_id = ? AND live.shop_id = ?`, [w.shopId, live.shopId]);
      expect(updated.rowCount).toBe(1);
      await trx.raw('ALTER TABLE shopify_admin_credentials ENABLE TRIGGER USER');
    });
    await refusedWithoutWrites(w, await evidence(w), /PRIVACY_HISTORICAL_NOT_FENCED/);
  });

  it('applies the pre-pipeline cutoff and the five-minute Partner match exactly', async () => {
    const at = await historicalWorkspace(CUTOFF);
    await refusedWithoutWrites(at, await evidence(at), /PRIVACY_HISTORICAL_CUTOFF/);
    const before = await historicalWorkspace(new Date(CUTOFF.getTime() - 1000));
    expect(await authorize(before, await evidence(before), false)).toBe('ELIGIBLE');
    const marker = (await markerOf(before)).getTime();
    const partner = async (offset: number) => evidence(before,
      { partner_uninstalled_at: new Date(marker + offset).toISOString() });
    for (const offset of [-300_000, 300_000]) expect(await authorize(before, await partner(offset), false)).toBe('ELIGIBLE');
    for (const offset of [-300_001, 300_001]) {
      await refusedWithoutWrites(before, await partner(offset), /PRIVACY_HISTORICAL_PARTNER_MISMATCH/);
    }
    await refusedWithoutWrites(before, await evidence(before, { partner_no_later_install: false }),
      /PRIVACY_HISTORICAL_EVIDENCE/);
  });

  it('refuses when Shopify already sent a request, or the period is already erased', async () => {
    const requested = await historicalWorkspace();
    await withTenant(requested.shopId, async trx => trx('shopify_privacy_requests').insert({
      shop_id: requested.shopId, shop_domain: requested.domain, topic: 'shop/redact', event_id: crypto.randomUUID(),
      status: 'ESCALATED', error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS' }));
    await refusedWithoutWrites(requested, await evidence(requested), /PRIVACY_HISTORICAL_GENUINE_REQUEST/);
    const erased = await installedWorkspace();
    await erase(erased);
    await uninstalledAt(erased, new Date('2026-08-05T18:29:48Z'));
    await allowTarget(erased);
    await refusedWithoutWrites(erased, await evidence(erased), /PRIVACY_HISTORICAL_GENUINE_REQUEST|PRIVACY_HISTORICAL_ALREADY_ERASED/);
  });

  it('a dry run reports eligibility, works in a read-only transaction and writes nothing', async () => {
    const w = await historicalWorkspace();
    const before = await written(w);
    const installation = await installationOf(w);
    const proof = JSON.stringify(await evidence(w));
    const outcome = await admin.transaction(async trx => {
      await trx.raw('SET TRANSACTION READ ONLY');
      return (await trx.raw('SELECT public.authorize_historical_shop_erasure(?, ?, ?, ?::jsonb, false) AS outcome',
        [w.shopId, installation.id, OPERATOR, proof])).rows[0].outcome;
    });
    expect(outcome).toBe('ELIGIBLE');
    expect(await written(w)).toBe(before);
  });
});

describe('R3 evidence', () => {
  it('refuses missing, malformed and unexpected evidence', async () => {
    const w = await historicalWorkspace();
    const good = await evidence(w);
    const bad: Record<string, unknown>[] = Object.keys(good).map(key => {
      const { [key]: _omitted, ...rest } = good as Record<string, unknown>;
      return rest;
    });
    bad.push({ ...good, note: 'unexpected' }, { ...good, case_id: 'a b' }, { ...good, case_id: 'person@example.com' },
      { ...good, manifest_sha256: 'abc' }, { ...good, partner_uninstalled_at: 'yesterday' },
      { ...good, partner_no_later_install: 'true' }, { ...good, offsite_evidence_ref: '' },
      { ...good, erasure_register_ref: null }, { ...good, owner_authorization_ref: 7 });
    for (const proof of bad) await refusedWithoutWrites(w, proof, /PRIVACY_HISTORICAL_EVIDENCE/);
  });

  it('refuses evidence or an owner authorization already used for another case', async () => {
    const first = await historicalWorkspace();
    const second = await historicalWorkspace();
    const used = await evidence(first);
    expect(await authorize(first, used)).toBe('AUTHORIZED');
    for (const reused of ['owner_authorization_ref', 'manifest_sha256', 'case_id'] as const) {
      await refusedWithoutWrites(second, await evidence(second, { [reused]: used[reused] }), /PRIVACY_HISTORICAL_REUSED/);
    }
    // The same authorization with altered evidence is not a repeat.
    await refusedWithoutWrites(first, { ...used, scope_review_ref: 'altered' }, /PRIVACY_HISTORICAL_REUSED/);
  });
});

describe('R4-R6 execution', () => {
  it('erases only the authorized shop, through the existing worker, and records who authorized it', async () => {
    const w = await historicalWorkspace();
    const bystander = await installedWorkspace();
    await giveIdentity(bystander);
    const [shared] = await admin('users').where({ id: bystander.ownerId }).select('id');
    await admin('shop_memberships').insert({ shop_id: w.shopId, user_id: shared.id, role: 'operator' }).catch(error => {
      throw error;
    });
    const proof = await evidence(w);
    expect(await authorize(w, proof)).toBe('AUTHORIZED');
    expect(await count('customers', { shop_id: w.shopId })).toBe(1);
    await runShopifyPrivacyRecoveryCycle();
    const row = await caseRow(w);
    expect(row).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING',
      event_id: `historical:${proof.case_id}`, shopify_triggered_at: null, payload_sha256: null });
    expect(row.db_redacted_at).not.toBeNull();
    for (const table of ['customers', 'shop_memberships', 'domain_events']) {
      expect(await count(table, { shop_id: w.shopId })).toBe(0);
    }
    expect(await count('users', { id: w.ownerId })).toBe(0);
    expect(await count('users', { id: bystander.ownerId })).toBe(1);
    expect(await count('customers', { shop_id: bystander.shopId })).toBe(1);
    expect(await count('shop_memberships', { shop_id: bystander.shopId })).toBe(1);
    expect(await identityOf(bystander)).toMatchObject({ name: IDENTITY.name, email: IDENTITY.email });
    const trail = await audits(row.id);
    expect(trail).toHaveLength(1);
    expect(trail[0]).toMatchObject({ case_id: proof.case_id, operator_identity: OPERATOR,
      owner_authorization_ref: proof.owner_authorization_ref, evidence: proof });
    await expect(admin('historical_shop_erasure_authorizations').where({ request_id: row.id })
      .update({ operator_identity: 'someone-else' })).rejects.toThrow(/IMMUTABLE/);
    await expect(admin('historical_shop_erasure_authorizations').where({ request_id: row.id }).del()).rejects.toThrow(/IMMUTABLE/);
  });

  it('R5 a reinstall that wins the race is untouched and the case cannot be re-authorized', async () => {
    const w = await historicalWorkspace();
    expect(await authorize(w, await evidence(w))).toBe('AUTHORIZED');
    const installation = await installationOf(w);
    await admin('shopify_app_installations').where({ id: installation.id }).update({ uninstalled_at: null });
    await admin.raw(`INSERT INTO domain_events (shop_id, event_type, event_payload, event_time, event_version, external_event_id)
      VALUES (?, 'integration/sync_dispatch_requested', jsonb_build_object('installation_id', ?::integer, 'source', 'reconnect'),
        clock_timestamp(), 1, ?)`, [w.shopId, installation.id, `a1-${crypto.randomUUID()}`]);
    await executeShopRedaction(w.shopId, String((await caseRow(w)).id));
    expect(await caseRow(w)).toMatchObject({ status: 'ESCALATED',
      error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS', db_redacted_at: null });
    expect(await count('customers', { shop_id: w.shopId })).toBe(1);
    expect(await erasures(w)).toBe(0);
    expect((await identityOf(w)).name).toBe(IDENTITY.name);
    // Permanent: neither while installed nor after a later uninstall does the old case reopen.
    await refusedWithoutWrites(w, await evidence(w), /PRIVACY_HISTORICAL_/);
    await fencedUninstall(w);
    await refusedWithoutWrites(w, await evidence(w), /PRIVACY_HISTORICAL_/);
  });

  it('holds activation while the authorized erasure is unfinished', async () => {
    const w = await historicalWorkspace();
    expect(await authorize(w, await evidence(w))).toBe('AUTHORIZED');
    expect((await journey(w.domain, w.who)).session).toBeNull();
    await runShopifyPrivacyRecoveryCycle();
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    await expectOneFreshWorkspace(w, w.who);
  });

  it('R6 repeated and concurrent authorizations and sweeps give one case, one erasure, one audit row', async () => {
    const w = await historicalWorkspace();
    const proof = await evidence(w);
    const outcomes = await Promise.all([1, 2, 3].map(() => authorize(w, proof)));
    expect(outcomes.sort()).toEqual(['ALREADY_AUTHORIZED', 'ALREADY_AUTHORIZED', 'AUTHORIZED']);
    const { id } = await caseRow(w);
    await Promise.all([1, 2, 3].map(() => executeShopRedaction(w.shopId, String(id))));
    await runShopifyPrivacyRecoveryCycle();
    expect(await authorize(w, proof)).toBe('ALREADY_AUTHORIZED');
    expect(await erasures(w)).toBe(1);
    expect(await audits(id)).toHaveLength(1);
    expect(await count('shopify_privacy_requests', { shop_id: w.shopId })).toBe(1);
    await refusedWithoutWrites(w, await evidence(w), /PRIVACY_HISTORICAL_ALREADY_ERASED/);
  });

  it('a transient failure is re-queued only with a new owner authorization, on the same case', async () => {
    const w = await historicalWorkspace();
    const first = await evidence(w);
    expect(await authorize(w, first)).toBe('AUTHORIZED');
    const { id } = await caseRow(w);
    // While automatic retries are still running there is nothing for the operator to do.
    await refusedWithoutWrites(w, await evidence(w), /PRIVACY_HISTORICAL_CASE_ACTIVE/);
    await admin('shopify_privacy_requests').where({ id }).update({ deadline_at: new Date(Date.now() - 1000) });
    await runShopifyPrivacyRecoveryCycle();
    expect(await caseRow(w)).toMatchObject({ status: 'ESCALATED', error_code: 'PRIVACY_DEADLINE_EXCEEDED' });
    expect(await count('customers', { shop_id: w.shopId })).toBe(1);
    expect(await authorize(w, first)).toBe('ALREADY_AUTHORIZED');
    expect(await caseRow(w)).toMatchObject({ status: 'ESCALATED' });
    await refusedWithoutWrites(w, await evidence(w, { case_id: 'case-second' }), /PRIVACY_HISTORICAL_CASE_EXISTS/);
    const second = await evidence(w);
    expect(await authorize(w, second, false)).toBe('ELIGIBLE_REAUTHORIZATION');
    expect(await authorize(w, second)).toBe('REAUTHORIZED');
    await runShopifyPrivacyRecoveryCycle();
    expect(await caseRow(w)).toMatchObject({ id, status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING' });
    expect(await erasures(w)).toBe(1);
    expect(await audits(id)).toHaveLength(2);
  });
});

describe('R7-R8 late genuine requests', () => {
  it('R7 a second request in an erased period deletes nothing, does not fail and does not hold a reinstall', async () => {
    const w = await installedWorkspace();
    await erase(w);
    await genuine(w);
    const [original, late] = await redactReceipts(w);
    expect(late).toMatchObject({ status: 'ESCALATED', error_code: 'ERASURE_ALREADY_RECORDED' });
    expect(new Date(late.db_redacted_at).getTime()).toBeGreaterThan(0);
    expect(original).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING' });
    expect(await erasures(w)).toBe(1);
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    await expectOneFreshWorkspace(w, w.who);
  });

  it('R7 the same holds after completion, and for a historical erasure', async () => {
    const w = await historicalWorkspace();
    await authorize(w, await evidence(w));
    await runShopifyPrivacyRecoveryCycle();
    await genuine(w);
    const { id } = await caseRow(w);
    const lateBefore = (await redactReceipts(w)).find(r => r.id !== id)!;
    expect(lateBefore).toMatchObject({ status: 'ESCALATED', error_code: 'ERASURE_ALREADY_RECORDED' });
    expect(await completeRequest(w, id)).toBe('COMPLETED');
    await genuine(w);
    const receipts = await redactReceipts(w);
    expect(receipts).toHaveLength(3);
    expect(receipts.map(r => [r.status, r.error_code])).toEqual(Array(3).fill(['COMPLETED', null]));
    expect(await erasures(w)).toBe(1);
  });

  it('R7 a genuine request arriving before the authorized case runs gives one erasure, closed together', async () => {
    const w = await historicalWorkspace();
    await authorize(w, await evidence(w));
    await genuine(w);
    await runShopifyPrivacyRecoveryCycle();
    const historical = await caseRow(w);
    const shopify = (await redactReceipts(w)).find(r => r.id !== historical.id)!;
    expect(shopify).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING' });
    expect(historical).toMatchObject({ status: 'ESCALATED', error_code: 'ERASURE_ALREADY_RECORDED' });
    expect(await erasures(w)).toBe(1);
    expect(await completeRequest(w, shopify.id)).toBe('COMPLETED');
    expect((await redactReceipts(w)).map(r => r.status)).toEqual(['COMPLETED', 'COMPLETED']);
  });

  it('R7 a late request racing completion is never left behind', async () => {
    const w = await installedWorkspace();
    await erase(w);
    const [original] = await redactReceipts(w);
    await Promise.all([completeRequest(w, original.id), genuine(w), genuine(w)]);
    const receipts = await redactReceipts(w);
    expect(receipts).toHaveLength(3);
    expect(receipts.map(r => r.status)).toEqual(['COMPLETED', 'COMPLETED', 'COMPLETED']);
  });

  it('R8 a late request after a reinstall erases nothing of the new workspace', async () => {
    const w = await historicalWorkspace();
    await authorize(w, await evidence(w));
    await runShopifyPrivacyRecoveryCycle();
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    await withTenant(w.shopId, trx => trx('customers').insert({ shop_id: w.shopId,
      external_customer_id: crypto.randomBytes(32).toString('hex'), email: 'new@red.example' }));
    await genuine(w);
    expect(await count('customers', { shop_id: w.shopId })).toBe(1);
    expect(await erasures(w)).toBe(1);
    await expectOneFreshWorkspace(w, w.who);
  });
});

describe('R9 retained merchant identity', () => {
  it('a genuine erasure clears it and a reinstall still builds one fresh workspace', async () => {
    const w = await installedWorkspace();
    await giveIdentity(w);
    const bystander = await installedWorkspace();
    await giveIdentity(bystander);
    await erase(w);
    expect(await identityOf(w)).toEqual(cleared(w));
    expect(await identityOf(bystander)).toMatchObject({ name: IDENTITY.name, email: IDENTITY.email, error: IDENTITY.error });
    expect((await journey(w.domain, w.who)).session).not.toBeNull();
    await expectOneFreshWorkspace(w, w.who);
    expect((await identityOf(w)).email).toBeNull();
  });

  it('a historical erasure clears it too', async () => {
    const w = await historicalWorkspace();
    await authorize(w, await evidence(w));
    await runShopifyPrivacyRecoveryCycle();
    expect(await identityOf(w)).toEqual(cleared(w));
  });

  it('the helper itself refuses every shop that is not erased, uninstalled and fenced in that exact period', async () => {
    const reset = async (w: Workspace, epoch: number, tenant = w.shopId) => admin.transaction(async trx => {
      await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(tenant)]);
      return (await trx.raw('SELECT public.privacy_reset_erased_identity(?, ?, ?) AS done',
        [w.shopId, (await installationOf(w)).id, epoch])).rows[0].done;
    });
    const live = await installedWorkspace();
    await giveIdentity(live);
    expect(await reset(live, 0)).toBe(false);
    await fencedUninstall(live);
    expect(await reset(live, 0)).toBe(false); // uninstalled, not erased
    const w = await installedWorkspace();
    await erase(w);
    await giveIdentity(w);
    expect(await reset(w, 1)).toBe(false);
    expect(await reset(w, 0, live.shopId)).toBe(false);
    expect((await identityOf(w)).name).toBe(IDENTITY.name);
    expect(await reset(w, 0)).toBe(true);
    expect(await identityOf(w)).toEqual(cleared(w));
    expect((await identityOf(live)).name).toBe(IDENTITY.name);
    await expect(withTenant(w.shopId, trx => trx.raw('SELECT public.privacy_reset_erased_identity(?, 1, 0)', [w.shopId])))
      .rejects.toThrow(/permission denied/);
  });

  it('the one-time cleanup resets shops erased before A.1 and never a reinstalled workspace', async () => {
    const stale = await installedWorkspace();
    await erase(stale);
    await giveIdentity(stale); // what an erasure before A.1 left behind
    const back = await installedWorkspace();
    await erase(back);
    expect((await journey(back.domain, back.who)).session).not.toBeNull();
    await giveIdentity(back);
    const again = await installedWorkspace();
    await erase(again);
    expect((await journey(again.domain, again.who)).session).not.toBeNull();
    await giveIdentity(again);
    await fencedUninstall(again); // a newer period, not yet erased
    const inventory = () => {
      const run = spawnSync(process.execPath, ['scripts/privacy/list-erased-identity-candidates.cjs'],
        { cwd: ROOT, encoding: 'utf8', env: process.env });
      expect(run.stderr).toBe('');
      expect(run.status).toBe(0);
      expect(run.stdout).not.toMatch(/jane|red\.example|myshopify/i);
      return (run.stdout.trim().split('\n').map(line => JSON.parse(line)) as Array<Record<string, unknown>>)
        .filter(row => row.kind === 'erased_identity');
    };
    const before = inventory();
    const of = (rows: Array<Record<string, unknown>>, w: Workspace) => rows.find(r => r.shop_id === w.shopId);
    expect(of(before, stale)).toMatchObject({ candidate: true, reason: 'ELIGIBLE', name_changes: true,
      notify_email_set: true, last_error_set: true });
    expect(of(before, back)).toMatchObject({ candidate: false, reason: 'PERIOD_NOT_CURRENT' });
    expect(of(before, again)).toMatchObject({ candidate: false, reason: 'PERIOD_NOT_CURRENT' });
    await admin.transaction(trx => trx.raw(m.ERASED_PERIOD_REPAIR_SQL));
    expect(await identityOf(stale)).toEqual(cleared(stale));
    for (const w of [back, again]) {
      expect(await identityOf(w)).toMatchObject({ name: IDENTITY.name, email: IDENTITY.email });
    }
    expect(of(inventory(), stale)).toMatchObject({ candidate: true, name_changes: false, notify_email_set: false, last_error_set: false });
  });
});

describe('R10 operator alert', () => {
  it('reports a missing address once at start, and delivers the waiting notice exactly once when it is set', async () => {
    const saved = process.env.PRIVACY_ESCALATION_EMAIL;
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      delete process.env.PRIVACY_ESCALATION_EMAIL;
      await startShopifyPrivacyRecoveryWorker();
      stopShopifyPrivacyRecoveryWorker();
      expect(errors.mock.calls.filter(c => c[0] === '[SHOPIFY_PRIVACY_ESCALATION_RECIPIENT_MISSING]')).toHaveLength(1);
      errors.mockClear();
      const w = await historicalWorkspace();
      await authorize(w, await evidence(w));
      await executeShopRedaction(w.shopId, String((await caseRow(w)).id));
      const { id } = await caseRow(w);
      const transport = jest.fn(async () => ({ kind: 'accepted' as const }));
      expect(await sendPrivacyEscalation(w.shopId, id, transport as never, undefined)).toBe('failed');
      expect(transport).not.toHaveBeenCalled();
      await admin('shopify_privacy_requests').where({ id }).update({ escalation_notice_next_at: new Date(0) });
      expect(await sendPrivacyEscalation(w.shopId, id, transport as never, 'operator@red.example')).toBe('sent');
      expect(await sendPrivacyEscalation(w.shopId, id, transport as never, 'operator@red.example')).toBe('skipped');
      expect(transport).toHaveBeenCalledTimes(1);
      errors.mockClear();
      process.env.PRIVACY_ESCALATION_EMAIL = 'operator@red.example';
      // Nothing may be left waiting: this start must not reach the real transport.
      await admin('shopify_privacy_requests').where({ status: 'ESCALATED' }).whereNull('escalation_notified_at')
        .update({ escalation_notified_at: new Date() });
      await startShopifyPrivacyRecoveryWorker();
      stopShopifyPrivacyRecoveryWorker();
      expect(errors.mock.calls.filter(c => c[0] === '[SHOPIFY_PRIVACY_ESCALATION_RECIPIENT_MISSING]')).toHaveLength(0);
    } finally {
      errors.mockRestore();
      if (saved === undefined) delete process.env.PRIVACY_ESCALATION_EMAIL; else process.env.PRIVACY_ESCALATION_EMAIL = saved;
    }
  });
});

describe('R11 completion', () => {
  it('needs all four items, refuses backup evidence older than the erasure, and closes the period together', async () => {
    const w = await historicalWorkspace();
    await authorize(w, await evidence(w));
    await runShopifyPrivacyRecoveryCycle();
    await genuine(w);
    const { id } = await caseRow(w);
    const late = (await redactReceipts(w)).find(r => r.id !== id)!;
    for (const item of ['historical_application_logs', 'external_label_files', 'backups', 'retained_identifiers']) {
      await expect(completeRequest(w, id, { [item]: undefined })).rejects.toThrow(/PRIVACY_COMPLETION_EVIDENCE/);
    }
    await expect(completeRequest(w, id, { backups: { result: 'expired', evidence_ref: 'too-early',
      verified_at: '2026-12-01T00:00:00Z' } })).rejects.toThrow(/PRIVACY_COMPLETION_EVIDENCE/);
    await expect(completeRequest(w, late.id)).rejects.toThrow(/PRIVACY_COMPLETION_NOT_ELIGIBLE/);
    expect((await redactReceipts(w)).map(r => r.status)).toEqual(['ESCALATED', 'ESCALATED']);
    expect(await completeRequest(w, id)).toBe('COMPLETED');
    expect((await redactReceipts(w)).map(r => r.status)).toEqual(['COMPLETED', 'COMPLETED']);
    expect(await count('shopify_privacy_completion_audit', { request_id: id })).toBe(1);
  });
});

// Independent review findings F1-F5 (2026-12-22), reproduced from the reviewer's own probes.
const EXHAUSTED = ['PRIVACY_RETRY_EXHAUSTED', 'PRIVACY_DEADLINE_EXCEEDED', 'SHOP_ERASURE_RESIDUAL'];
const DAY = 86_400_000;
/** Age one tenant's recorded lifecycle, so a repeated request passes the 48-hour uninstall rule. */
async function age(w: Workspace, ms: number) {
  const by = `${ms} milliseconds`;
  await admin.transaction(async trx => {
    await trx.raw("SET LOCAL session_replication_role = 'replica'");
    await trx.raw('UPDATE domain_events SET event_time = event_time - ?::interval WHERE shop_id = ?', [by, w.shopId]);
    await trx.raw(`UPDATE shopify_privacy_installation_markers SET uninstalled_at = uninstalled_at - ?::interval WHERE shop_id = ?`, [by, w.shopId]);
    await trx.raw('UPDATE shopify_privacy_requests SET created_at = created_at - ?::interval WHERE shop_id = ?', [by, w.shopId]);
    await trx.raw(`UPDATE shopify_app_installations SET uninstalled_at = uninstalled_at - ?::interval,
      installed_at = installed_at - ?::interval WHERE shop_id = ?`, [by, by, w.shopId]);
  });
}
/** Erased, reinstalled, uninstalled and erased again: the installation's second period. */
async function erasedTwice() {
  const w = await installedWorkspace();
  await erase(w);
  await age(w, 10 * DAY);
  expect((await journey(w.domain, w.who)).session).not.toBeNull();
  await fencedUninstall(w);
  await age(w, 3 * DAY);
  await genuine(w);
  expect(await erasures(w)).toBe(2);
  return w;
}
/** A Shopify request that this period already recorded, in any stored state. */
async function recorded(w: Workspace, over: Record<string, unknown> = {}) {
  const [row] = await admin('shopify_privacy_requests').insert({
    shop_id: w.shopId, shop_domain: w.domain, topic: 'shop/redact', event_id: crypto.randomUUID(),
    installation_id: (await installationOf(w)).id, installation_epoch: 0, shopify_triggered_at: new Date(),
    payload_sha256: crypto.createHash('sha256').update(shopRedactBody(w)).digest('hex'),
    status: 'ESCALATED', error_code: 'PRIVACY_RETRY_EXHAUSTED', attempt_count: 5, ...over }).returning('id');
  return String(row.id);
}
const requestRow = (id: string) => admin('shopify_privacy_requests').where({ id }).first();
const held = async (w: Workspace) => (await journey(w.domain, w.who)).session === null;
const asRole = (w: Workspace, role: 'sf_app' | 'sf_privacy_executor', id: string, fields: Record<string, unknown>) =>
  admin.transaction(async trx => {
    await trx.raw(`SET LOCAL ROLE ${role}`);
    await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(w.shopId)]);
    return trx('shopify_privacy_requests').where({ id }).update(fields);
  });

describe('F1 an authorization covers exactly one execution', () => {
  const requeue = { status: 'PENDING', error_code: null, attempt_count: 0, next_attempt_at: new Date(0) };

  it.each(['sf_app', 'sf_privacy_executor'] as const)('%s cannot restart, finish or relabel a stopped case', async role => {
    const w = await historicalWorkspace();
    await authorize(w, await evidence(w));
    const { id } = await caseRow(w);
    await admin('shopify_privacy_requests').where({ id }).update({ deadline_at: new Date(Date.now() - 1000) });
    await runShopifyPrivacyRecoveryCycle();
    const stopped = await requestRow(id);
    expect(stopped).toMatchObject({ status: 'ESCALATED', error_code: 'PRIVACY_DEADLINE_EXCEEDED' });
    for (const fields of [requeue, { status: 'COMPLETED' }, { status: 'FAILED' }, { status: 'PROCESSING' },
      { error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS' }, { error_code: 'ERASURE_ALREADY_RECORDED', db_redacted_at: new Date() },
      { db_redacted_at: new Date() }, { attempt_count: 1 }]) {
      await expect(asRole(w, role, id, fields)).rejects.toThrow(/PRIVACY_HISTORICAL_CASE_FORBIDDEN/);
    }
    expect(await requestRow(id)).toEqual(stopped);
    // The same holds for a finished case.
    await authorize(w, await evidence(w));
    await runShopifyPrivacyRecoveryCycle();
    expect(await completeRequest(w, id)).toBe('COMPLETED');
    for (const fields of [requeue, { status: 'ESCALATED', error_code: 'PRIVACY_RETRY_EXHAUSTED' }, { db_redacted_at: null }]) {
      await expect(asRole(w, role, id, fields)).rejects.toThrow(/PRIVACY_HISTORICAL_CASE_FORBIDDEN/);
    }
    expect(await requestRow(id)).toMatchObject({ status: 'COMPLETED' });
    expect(await count('shopify_privacy_requests', { shop_id: w.shopId })).toBe(1);
  });

  it.each(['sf_app', 'sf_privacy_executor'] as const)('%s cannot widen, skip or fake a running case', async role => {
    const w = await historicalWorkspace();
    await authorize(w, await evidence(w));
    const { id } = await caseRow(w);
    const refused: Record<string, unknown>[] = [{ attempt_count: 2 }, { status: 'COMPLETED' }, { db_redacted_at: new Date() },
      { status: 'ESCALATED', error_code: 'ERASURE_ALREADY_RECORDED' }, { status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING' }];
    // The executor role has no column right to the deadline at all; sf_app is stopped by the guard.
    if (role === 'sf_app') refused.push({ deadline_at: new Date(Date.now() + 365 * DAY) },
      // Only the executor may decide that a case is permanently ineligible (it releases the reinstall hold).
      { status: 'ESCALATED', error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS' });
    for (const fields of refused) await expect(asRole(w, role, id, fields)).rejects.toThrow(/PRIVACY_HISTORICAL_CASE_FORBIDDEN/);
    await admin('shopify_privacy_requests').where({ id }).update({ status: 'FAILED', attempt_count: 3 });
    for (const attempt_count of [0, 2, 4, 5]) {
      await expect(asRole(w, role, id, { attempt_count })).rejects.toThrow(/PRIVACY_HISTORICAL_CASE_FORBIDDEN/);
    }
    await expect(asRole(w, role, id, { status: 'PENDING' })).rejects.toThrow(/PRIVACY_HISTORICAL_CASE_FORBIDDEN/);
    expect(await count('customers', { shop_id: w.shopId })).toBe(1);
  });

  it('the runtime still retries a failed attempt within the same authorization', async () => {
    const w = await historicalWorkspace();
    await authorize(w, await evidence(w));
    const { id } = await caseRow(w);
    const signature = 'public.privacy_reset_erased_identity(integer,integer,bigint)';
    const { rows: [helper] } = await admin.raw(`SELECT pg_get_functiondef('${signature}'::regprocedure) AS source`);
    try {
      await admin.raw(`CREATE OR REPLACE FUNCTION public.privacy_reset_erased_identity(p_shop integer, p_installation integer, p_epoch bigint)
        RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
        AS $f$ BEGIN RAISE EXCEPTION 'TRANSIENT'; END $f$`);
      await expect(executeShopRedaction(w.shopId, String(id))).rejects.toThrow(/TRANSIENT/);
    } finally { await admin.raw(helper.source); }
    expect(await requestRow(id)).toMatchObject({ status: 'FAILED', attempt_count: 1 });
    expect(await count('customers', { shop_id: w.shopId })).toBe(1);
    await admin('shopify_privacy_requests').where({ id }).update({ next_attempt_at: new Date(0) });
    await runShopifyPrivacyRecoveryCycle();
    expect(await requestRow(id)).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING', attempt_count: 2 });
    expect(await audits(id)).toHaveLength(1);
  });

  it.each([['its deadline', { deadline_at: new Date(Date.now() - 1000) }, 'PRIVACY_DEADLINE_EXCEEDED'],
    ['its attempts', { status: 'FAILED', attempt_count: 6 }, 'PRIVACY_RETRY_EXHAUSTED'],
  ])('the database refuses to execute a case past %s, even when called directly', async (_name, over, code) => {
    const w = await historicalWorkspace();
    await authorize(w, await evidence(w));
    const { id } = await caseRow(w);
    await admin('shopify_privacy_requests').where({ id }).update(over);
    await withTenant(w.shopId, trx => trx.raw('SELECT public.execute_shopify_shop_redaction(?::uuid)', [id]));
    expect(await requestRow(id)).toMatchObject({ status: 'ESCALATED', error_code: code, db_redacted_at: null });
    expect(await count('customers', { shop_id: w.shopId })).toBe(1);
    expect(await authorize(w, await evidence(w))).toBe('REAUTHORIZED');
  });
});

describe('F2 late requests in a later installation period', () => {
  it('settles on the second period\'s own erasure and closes with it', async () => {
    const w = await erasedTwice();
    await genuine(w);
    const [first, second, late] = await redactReceipts(w);
    expect(late).toMatchObject({ status: 'ESCALATED', error_code: 'ERASURE_ALREADY_RECORDED' });
    expect(Number((await requestRow(late.id)).installation_epoch)).toBe(1);
    expect(await erasures(w)).toBe(2);
    expect(await completeRequest(w, second.id)).toBe('COMPLETED');
    expect(await requestRow(late.id)).toMatchObject({ status: 'COMPLETED', error_code: null });
    // The first period's own obligation is untouched by the second period's closure.
    expect(await requestRow(first.id)).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING' });
    await genuine(w);
    expect((await redactReceipts(w))[3]).toMatchObject({ status: 'COMPLETED', error_code: null });
    expect(await held(w)).toBe(false);
    await expectOneFreshWorkspace(w, w.who);
  });

  it('never settles a request of a period that is not the current one, or of a shop with usable credentials', async () => {
    const w = await installedWorkspace();
    await erase(w);
    const late = await recorded(w, { status: 'PENDING', error_code: null, attempt_count: 0 });
    const live = await installedWorkspace();
    await admin.transaction(async trx => {
      await trx.raw("SET LOCAL session_replication_role = 'replica'");
      await trx.raw(`UPDATE shopify_admin_credentials c SET credential_state = live.credential_state,
          access_token_encrypted = live.access_token_encrypted, refresh_token_encrypted = live.refresh_token_encrypted,
          access_expires_at = live.access_expires_at, refresh_expires_at = live.refresh_expires_at
        FROM shopify_admin_credentials live WHERE c.shop_id = ? AND live.shop_id = ?`, [w.shopId, live.shopId]);
    });
    await executeShopRedaction(w.shopId, late);
    expect(await requestRow(late)).toMatchObject({ status: 'ESCALATED', error_code: 'SHOP_AUTHORITY_NOT_FENCED', db_redacted_at: null });

    const back = await installedWorkspace();
    await erase(back);
    expect(await held(back)).toBe(false);
    const stale = await recorded(back, { status: 'PENDING', error_code: null, attempt_count: 0 });
    await executeShopRedaction(back.shopId, stale);
    expect(await requestRow(stale)).toMatchObject({ status: 'ESCALATED', error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS', db_redacted_at: null });
    await expectOneFreshWorkspace(back, back.who);
  });
});

describe('F3 exhausted requests of an erased period', () => {
  const settled = { status: 'ESCALATED', error_code: 'ERASURE_ALREADY_RECORDED' };

  it.each([...EXHAUSTED.map(code => [code, true] as const), ['SHOP_AUTHORITY_NOT_FENCED', false] as const,
  ])('a stopped request (%s) is settled by the erasure a second request performs', async (error_code, holds) => {
    const w = await installedWorkspace();
    await fencedUninstall(w);
    const first = await recorded(w, { error_code });
    if (holds) expect(await held(w)).toBe(true); // an unheld probe would really reinstall
    await genuine(w);
    const second = (await redactReceipts(w)).find(r => r.id !== first)!;
    expect(second).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING' });
    expect(await requestRow(first)).toMatchObject(settled);
    expect(await completeRequest(w, second.id)).toBe('COMPLETED');
    expect(await requestRow(first)).toMatchObject({ status: 'COMPLETED', error_code: null });
    expect(await held(w)).toBe(false);
    await expectOneFreshWorkspace(w, w.who);
  });

  it('a stopped historical case is settled by a later Shopify request', async () => {
    const w = await historicalWorkspace();
    await authorize(w, await evidence(w));
    const { id } = await caseRow(w);
    await admin('shopify_privacy_requests').where({ id }).update({ status: 'ESCALATED', error_code: 'PRIVACY_RETRY_EXHAUSTED' });
    await genuine(w);
    expect(await requestRow(id)).toMatchObject(settled);
    const shopify = (await redactReceipts(w)).find(r => r.id !== id)!;
    expect(await completeRequest(w, shopify.id)).toBe('COMPLETED');
    expect(await requestRow(id)).toMatchObject({ status: 'COMPLETED', error_code: null });
    expect(await held(w)).toBe(false);
  });

  it('a request that runs out after the erasure no longer holds a reinstall, and closes with the original', async () => {
    const w = await installedWorkspace();
    await erase(w);
    const [original] = await redactReceipts(w);
    const late = await recorded(w, { error_code: 'PRIVACY_DEADLINE_EXCEEDED' });
    expect(await held(w)).toBe(false);
    expect(await completeRequest(w, original.id)).toBe('COMPLETED');
    expect(await requestRow(late)).toMatchObject({ status: 'COMPLETED', error_code: null });
  });

  it('the upgrade settles rows stored before it, and leaves everything that is not proven covered', async () => {
    const open = await installedWorkspace();
    await erase(open);
    const covered = await Promise.all(EXHAUSTED.map(error_code => recorded(open, { error_code })));
    const closed = await installedWorkspace();
    await erase(closed);
    await completeRequest(closed, (await redactReceipts(closed))[0].id);
    const afterClosure = await recorded(closed);
    const ambiguous = await recorded(open, { error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS' });
    const otherPeriod = await recorded(open, { installation_epoch: 1 });
    const unknownPeriod = await recorded(open, { installation_epoch: null });
    const customer = await recorded(open, { topic: 'customers/data_request', customer_numeric_id: '77' });
    const notErased = await installedWorkspace();
    await fencedUninstall(notErased);
    const pending = await recorded(notErased);
    const kept = [ambiguous, otherPeriod, unknownPeriod, customer, pending];
    const before = await Promise.all(kept.map(requestRow));
    await admin.transaction(trx => trx.raw(m.ERASED_PERIOD_REPAIR_SQL));
    for (const id of covered) expect(await requestRow(id)).toMatchObject(settled);
    expect(await requestRow(afterClosure)).toMatchObject({ status: 'COMPLETED', error_code: null });
    expect(await Promise.all(kept.map(requestRow))).toEqual(before);
    expect(await held(notErased)).toBe(true);
  });

  it('open customer erasures are covered by the shop erasure; an undelivered data request is never called done', async () => {
    const w = await installedWorkspace();
    await fencedUninstall(w);
    const customer = (over: Record<string, unknown>) => recorded(w, { topic: 'customers/redact', customer_numeric_id: '4242', ...over });
    const covered = [await customer({ status: 'PENDING', error_code: null, attempt_count: 0, next_attempt_at: new Date(Date.now() + DAY) }),
      await customer({}), await customer({ error_code: 'EXTERNAL_ERASURE_OUTSTANDING', db_redacted_at: new Date(0), customer_numeric_id: null }),
      await customer({ error_code: 'CUSTOMER_ID_UNRESOLVED', customer_numeric_id: null })];
    const ambiguous = await customer({ error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS' });
    const undelivered = await recorded(w, { topic: 'customers/data_request', customer_numeric_id: '4242', status: 'REVIEW_REQUIRED',
      error_code: null, attempt_count: 1, review_available_until: new Date(Date.now() + DAY) });
    await genuine(w);
    for (const id of covered) expect(await requestRow(id)).toMatchObject({ ...settled, customer_numeric_id: null });
    expect((await requestRow(covered[2])).db_redacted_at).toEqual(new Date(0));
    const shop = (await redactReceipts(w))[0];
    expect(await completeRequest(w, shop.id)).toBe('COMPLETED');
    for (const id of covered) expect(await requestRow(id)).toMatchObject({ status: 'COMPLETED', error_code: null });
    expect(await requestRow(ambiguous)).toMatchObject({ status: 'ESCALATED', error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS' });
    expect(await requestRow(undelivered)).toMatchObject({ status: 'REVIEW_REQUIRED', db_redacted_at: null });
    await admin('shopify_privacy_requests').where({ id: undelivered }).update({ review_available_until: new Date(0) });
    await runShopifyPrivacyRecoveryCycle();
    expect(await requestRow(undelivered)).toMatchObject({ status: 'ESCALATED', error_code: 'REVIEW_WINDOW_EXPIRED' });
  });

  it('the read-only inventory lists open erasure and customer requests without personal data', async () => {
    const w = await installedWorkspace();
    await erase(w);
    const covered = await recorded(w);
    const customer = await recorded(w, { topic: 'customers/redact', customer_numeric_id: '991199', error_code: 'REVIEW_WINDOW_EXPIRED' });
    const open = await installedWorkspace();
    await fencedUninstall(open);
    const exhausted = await recorded(open);
    const run = spawnSync(process.execPath, ['scripts/privacy/list-erased-identity-candidates.cjs'],
      { cwd: ROOT, encoding: 'utf8', env: process.env });
    expect([run.status, run.stderr]).toEqual([0, '']);
    expect(run.stdout).not.toMatch(/991199|red\.example|myshopify/i);
    const rows = run.stdout.trim().split('\n').map(line => JSON.parse(line)) as Array<Record<string, unknown>>;
    const of = (id: string) => rows.find(row => row.request_id === id);
    expect(of(covered)).toMatchObject({ kind: 'open_request', shop_id: w.shopId, exhausted: true, period_erased: true, holds_reinstall: false });
    expect(of(exhausted)).toMatchObject({ kind: 'open_request', shop_id: open.shopId, exhausted: true, period_erased: false, holds_reinstall: true });
    expect(of(customer)).toMatchObject({ topic: 'customers/redact', exhausted: false, period_erased: true });
  });
});

describe('F4 one manifest, one case', () => {
  it('two simultaneous authorizations cannot share a manifest', async () => {
    const [a, b] = [await historicalWorkspace(), await historicalWorkspace()];
    const manifest_sha256 = crypto.randomBytes(32).toString('hex');
    const [pa, pb] = [await evidence(a, { manifest_sha256 }), await evidence(b, { manifest_sha256 })];
    const [ia, ib] = [await installationOf(a), await installationOf(b)];
    const call = (trx: Knex.Transaction, w: Workspace, installation: number, proof: object) => trx.raw(
      'SELECT public.authorize_historical_shop_erasure(?, ?, ?, ?::jsonb, true) AS outcome', [w.shopId, installation, OPERATOR, JSON.stringify(proof)]);
    const first = await admin.transaction();
    await call(first, a, ia.id, pa);
    const racing = admin.transaction(trx => call(trx, b, ib.id, pb)).then(() => 'AUTHORIZED', (e: Error) => e.message);
    await new Promise(done => setTimeout(done, 400));
    await first.commit();
    expect(await racing).toMatch(/PRIVACY_HISTORICAL_REUSED/);
    expect(await count('shopify_privacy_requests', { shop_id: b.shopId })).toBe(0);
    expect(await caseRow(a)).toMatchObject({ status: 'PENDING' });
    // Even the table owner cannot bind the manifest to a second case.
    expect(await authorize(b, await evidence(b))).toBe('AUTHORIZED');
    const other = await caseRow(b);
    await expect(admin('historical_shop_erasure_authorizations').insert({ owner_authorization_ref: `direct-${b.shopId}`,
      request_id: other.id, case_id: other.historical_case_id, operator_identity: OPERATOR, evidence: pa })).rejects.toThrow(/foreign key|unique/);
  });
});

describe('exhausted Shopify request: documented founder recovery', () => {
  it('re-queues exactly that request; the unchanged gates decide, and nothing else can be re-queued', async () => {
    const statement = fs.readFileSync(path.join(ROOT, 'scripts/privacy/requeue-exhausted-redaction.sql'), 'utf8');
    const requeue = async (w: Workspace, id: string) => admin.transaction(async trx => {
      const results = await trx.raw(statement.replace(/:'request_id'/g, `'${id}'`).replace(/:'shop_id'/g, `'${w.shopId}'`));
      return Number(results[results.length - 1].rowCount);
    });
    const w = await installedWorkspace();
    await fencedUninstall(w);
    const id = await recorded(w);
    expect(await requeue(w, id)).toBe(1);
    await runShopifyPrivacyRecoveryCycle();
    expect(await requestRow(id)).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING' });
    expect(await count('customers', { shop_id: w.shopId })).toBe(0);
    expect(await requeue(w, id)).toBe(0);
    // A stopped customer erasure uses the same recovery; other topics and outcomes do not.
    const live = await installedWorkspace();
    const customer = await recorded(live, { topic: 'customers/redact', customer_numeric_id: '51' });
    for (const over of [{ topic: 'customers/data_request', customer_numeric_id: '51' }, { topic: 'customers/redact' },
      { error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS' }, { error_code: 'SHOP_AUTHORITY_NOT_FENCED' }]) {
      expect(await requeue(live, await recorded(live, over))).toBe(0);
    }
    expect(await requeue(live, customer)).toBe(1);
    expect(await requestRow(customer)).toMatchObject({ status: 'PENDING', attempt_count: 0, error_code: null });
    const other = await historicalWorkspace();
    await authorize(other, await evidence(other));
    const { id: historical } = await caseRow(other);
    await admin('shopify_privacy_requests').where({ id: historical }).update({ status: 'ESCALATED', error_code: 'PRIVACY_RETRY_EXHAUSTED' });
    expect(await requeue(other, historical)).toBe(0);
    expect(await requeue(w, historical)).toBe(0);
  });
});

describe('founder command', () => {
  it('dry-runs by default, executes only when told to, and never prints evidence', async () => {
    const w = await historicalWorkspace();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-historical-'));
    try {
      const file = path.join(dir, 'case.json');
      fs.writeFileSync(file, JSON.stringify(await evidence(w)), { mode: 0o600 });
      const run = async (...extra: string[]) => spawnSync(process.execPath, ['scripts/privacy/authorize-historical-erasure.cjs',
        '--shop-id', String(w.shopId), '--installation-id', String((await installationOf(w)).id),
        '--operator', OPERATOR, '--case-file', file, ...extra],
        { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PRIVACY_COMPLETION_FOUNDERS: OPERATOR } });
      const before = await written(w);
      const dry = await run();
      expect([dry.status, dry.stdout.trim()]).toEqual([0, `PRIVACY_HISTORICAL=ELIGIBLE mode=DRY_RUN shop=${w.shopId}`]);
      expect(await written(w)).toBe(before);
      const executed = await run('--execute', 'yes', '--confirm-shop-id', String(w.shopId));
      expect([executed.status, executed.stdout.trim()])
        .toEqual([0, `PRIVACY_HISTORICAL=AUTHORIZED mode=EXECUTE shop=${w.shopId}`]);
      expect(await caseRow(w)).toMatchObject({ status: 'PENDING' });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('R12 rollback', () => {
  it('refuses to discard recorded authorizations', async () => {
    expect(Number((await admin('historical_shop_erasure_authorizations').count('* as c').first())?.c)).toBeGreaterThan(0);
    await expect(admin.transaction(trx => m.down(trx))).rejects.toThrow(/PRIVACY_HISTORICAL_AUDIT_IRREVERSIBLE/);
  });
});

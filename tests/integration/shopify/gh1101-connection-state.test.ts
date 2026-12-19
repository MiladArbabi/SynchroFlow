/**
 * GH-1101 — canonical Shopify connection truth across every connection surface.
 *
 * Real createApp routes, JWT admission, sf_app and forced RLS on a disposable
 * database. The stored users.shopify_connected flag is deliberately stale in
 * both directions; every surface must derive one tenant-level fact from the
 * installation and credential metadata instead, without provider calls,
 * credential exposure or writes.
 */
jest.mock('api-src/services/shopify/shopifyAdminCredentialRefreshProvider.service', () => ({
  refreshShopifyAdminCredential: jest.fn(async () => { throw new Error('GH1101_PROVIDER_CALLED'); }),
}));

import crypto from 'crypto';
import bcrypt from 'bcrypt';
import request from 'supertest';
import knexFactory, { type Knex } from 'knex';
import { createApp } from 'api-src/bootstrap/express';
import db, { systemTransaction, setTenantContext, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { ShopifyAppService } from '@lasyncro/backend-core/services/shopify-app.service.js';
import { decrypt } from 'api-src/security/encryption.service';
import { persistShopifyAdminCredentials } from 'api-src/services/shopify/shopifyAdminCredential.repository';
import {
  finalizeShopifyAdminCredentialReconnect,
  finalizeShopifyAdminCredentialRotation,
  resolveShopifyAdminCredential, settleShopifyAdminCredentialRotation,
  prepareShopifyAdminCredentialReconnect,
  settleShopifyAdminCredentialReconnect,
} from 'api-src/services/shopify/shopifyAdminCredentialLifecycle.service';
import { closeShopifyReconnectExecutor } from 'api-src/services/shopify/shopifyReconnectExecutor.db';
import { updateIntegrationStatus } from 'api-src/services/shopify/shopifyIntegrationStatus.service';
import { readShopifyConnection } from 'api-src/services/shopify/shopifyConnectionState.service';
import { refreshShopifyAdminCredential } from 'api-src/services/shopify/shopifyAdminCredentialRefreshProvider.service';
import { SHOPIFY_REQUIRED_SCOPE_STRING } from 'api-src/services/shopify/shopifyScopes';
import * as rejectionHealthMigration from '../../../apps/backend/migrations/20270101120000_0277_shopify_credential_rejection_health';
import { assertSecurityPostconditions as assert0266SecurityPostconditions }
  from '../../../apps/backend/migrations/20261222120000_0266_shopify_customer_redaction';
import { issueTestToken } from '../../unit/helpers/auth';

const app = createApp();
const adminDb = knexFactory({ client: 'pg', pool: { min: 0, max: 1 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD,
} });
const ROTATION_LOCK_NAMESPACE = 'shopify_admin_credential_rotation';
const LOCK_OBSERVATION_DEADLINE_MS = 5_000;
const PASSWORD = 'gh1101-synthetic-password';
let passwordHash = '';

type Fixture = {
  shopId: number; domain: string; integrationId: number; installationId?: number;
  owner: number; admin: number; ownerEmail: string;
};

async function fixture(label: string, options: {
  installation?: 'active' | 'uninstalled' | 'none'; credential?: boolean;
  ownerFlag?: boolean; adminFlag?: boolean;
} = {}): Promise<Fixture> {
  const { installation = 'active', credential = true, ownerFlag = false, adminFlag = false } = options;
  const unique = crypto.randomUUID();
  const domain = `gh1101-${label}-${unique}.myshopify.com`;
  return systemTransaction(async trx => {
    const shopId = await createTenantShop(trx, `gh1101-${label}-${unique}`);
    await setTenantContext(trx, shopId);
    const ownerEmail = `gh1101-${label}-owner-${unique}@test.invalid`;
    const [owner] = await trx('users').insert({ shop_id: shopId, role: 'owner', email: ownerEmail,
      password_hash: passwordHash, shopify_connected: ownerFlag }).returning('id');
    const [admin] = await trx('users').insert({ shop_id: shopId, role: 'admin',
      email: `gh1101-${label}-admin-${unique}@test.invalid`, password_hash: passwordHash,
      shopify_connected: adminFlag }).returning('id');
    await trx('shop_memberships').insert([{ shop_id: shopId, user_id: owner.id, role: 'owner' },
      { shop_id: shopId, user_id: admin.id, role: 'admin' }]);
    const [integration] = await trx('integrations').insert({ shop_id: shopId, platform: 'shopify',
      platform_shop_name: domain, updated_at: new Date() }).returning('id');
    let installationId: number | undefined;
    if (installation !== 'none') {
      const [row] = await trx('shopify_app_installations').insert({ shop_id: shopId, shop_domain: domain,
        shop_gid: `gid://shopify/Shop/${shopId}`, scopes: SHOPIFY_REQUIRED_SCOPE_STRING,
        uninstalled_at: installation === 'uninstalled' ? new Date() : null }).returning('id');
      installationId = Number(row.id);
      if (credential) {
        const now = Date.now();
        await persistShopifyAdminCredentials(trx, installationId, shopId, {
          accessToken: `gh1101-access-${unique}`, refreshToken: `gh1101-refresh-${unique}`,
          accessExpiresAt: new Date(now + 86_400_000), refreshExpiresAt: new Date(now + 604_800_000),
          grantedScopes: SHOPIFY_REQUIRED_SCOPE_STRING });
      }
    }
    return { shopId, domain, integrationId: Number(integration.id), installationId,
      owner: Number(owner.id), admin: Number(admin.id), ownerEmail };
  });
}

function get(f: Fixture, path: string, user: 'owner' | 'admin' = 'owner') {
  const token = issueTestToken({ userId: user === 'owner' ? f.owner : f.admin, shopId: f.shopId, roles: [user] });
  return request(app).get(path).set('Authorization', `Bearer ${token}`);
}

/** Every connection surface, as one comparable fact. */
async function surfaces(f: Fixture, user: 'owner' | 'admin' = 'owner') {
  const state = await get(f, '/api/v1/user-state/state', user);
  const verdict = await get(f, '/api/v1/activation/verdict', user);
  const readiness = await get(f, '/api/v1/onboarding/readiness', user);
  const sync = await get(f, '/api/v1/integrations/sync-status', user);
  expect([state.status, verdict.status, readiness.status, sync.status]).toEqual([200, 200, 200, 200]);
  const platform = readiness.body.modules.find((module: any) => module.moduleId === 'platform');
  return {
    userState: { connected: state.body.user.shopify_connected, state: state.body.user.shopify_connection_state,
      platforms: state.body.user.connected_platforms },
    verdict: { noIntegration: verdict.body.verdict.reason === 'NO_INTEGRATION',
      state: verdict.body.connection?.state, connected: verdict.body.connection?.connected },
    readiness: platform.signals.find((signal: any) => signal.name === 'integration.connected')?.value,
    sync: { state: sync.body.connectionState, legacyStatus: sync.body.connectionStatus },
  };
}

function expected(state: string, connected: boolean) {
  return {
    userState: { connected, state, platforms: connected ? ['shopify'] : [] },
    verdict: { noIntegration: !connected, state, connected },
    readiness: connected,
    sync: { state, legacyStatus: state === 'UNINSTALLED' ? 'UNINSTALLED' : undefined },
  };
}

async function storedFlags(f: Fixture) {
  return withTenant(f.shopId, trx => trx('users').where({ shop_id: f.shopId }).orderBy('id')
    .select('id', 'shopify_connected'));
}

async function credentialRow(f: Fixture) {
  return withTenant(f.shopId, trx => trx('shopify_admin_credentials').where({ shop_id: f.shopId }).first());
}

async function waitForCredentialRotationWaiters(shopId: number, holderPid: number, count: number) {
  const deadline = Date.now() + LOCK_OBSERVATION_DEADLINE_MS;
  while (Date.now() < deadline) {
    const result = await adminDb.raw(`
      SELECT lock.pid, lock.granted, activity.usename,
             pg_catalog.pg_blocking_pids(lock.pid) AS blockers
        FROM pg_catalog.pg_locks AS lock
        JOIN pg_catalog.pg_stat_activity AS activity ON activity.pid = lock.pid
       WHERE lock.locktype = 'advisory'
         AND lock.mode = 'ExclusiveLock'
         AND lock.database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
         AND lock.objsubid = 2
         AND lock.classid::bigint = (pg_catalog.hashtext(?)::bigint + 4294967296) % 4294967296
         AND lock.objid::bigint = ?`, [ROTATION_LOCK_NAMESPACE, shopId]);
    const holders = result.rows.filter((row: { granted: boolean }) => row.granted);
    const waiters = result.rows.filter((row: { granted: boolean }) => !row.granted);
    if (holders.length !== 1 || Number(holders[0].pid) !== holderPid) {
      throw new Error('SHOPIFY_ROTATION_LOCK_HOLDER_NOT_VISIBLE');
    }
    if (waiters.length > count) throw new Error('UNEXPECTED_SHOPIFY_ROTATION_LOCK_WAITER');
    if (waiters.length === count) {
      for (const waiter of waiters) {
        expect(waiter.usename).toBe('sf_app');
        expect(waiter.blockers.map(Number)).toContain(holderPid);
      }
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('SHOPIFY_ROTATION_LOCK_WAITERS_NOT_OBSERVED');
}

async function setCredential(f: Fixture, fields: Record<string, unknown>) {
  await withTenant(f.shopId, trx => trx('shopify_admin_credentials').where({ shop_id: f.shopId }).update(fields));
}

beforeAll(async () => {
  process.env.ENCRYPTION_KEY ||= 'gh1101-regression-encryption-key-2026-0123';
  expect(process.env.SYNCHROFLOW_DISPOSABLE_TEST_DB).toBe('1');
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  passwordHash = await bcrypt.hash(PASSWORD, 4);
});

beforeEach(() => jest.clearAllMocks());

afterAll(async () => {
  const results = await Promise.allSettled([db.destroy(), adminDb.destroy(), closeShopifyReconnectExecutor()]);
  expect(results.every(result => result.status === 'fulfilled')).toBe(true);
});

describe('GH-1101 — canonical connection truth on every surface', () => {
  it('retains fenced rejection as unconfirmed, rejects stale settlement and clears on rotation', async () => {
    const f = await fixture('rejection');
    const now = new Date();
    await setCredential(f, { access_expires_at: new Date(now.getTime() - 1000) });
    const claim = await resolveShopifyAdminCredential({ shopId: f.shopId, now });
    expect(claim.kind).toBe('ROTATION_CLAIMED');
    if (claim.kind !== 'ROTATION_CLAIMED') throw new Error('expected claim');
    const owner = { shopId: f.shopId, installationId: claim.installationId,
      generation: claim.generation, leaseToken: claim.leaseToken, now };
    await settleShopifyAdminCredentialRotation({ ...owner, outcome: { kind: 'PROVIDER_REJECTED' } });
    const rejected = await credentialRow(f);
    expect(String(rejected.rejected_generation)).toBe(String(rejected.credential_generation));
    expect(rejected.credential_state).toBe('ACTIVE');
    expect(await surfaces(f)).toEqual(expected('CONNECTION_UNCONFIRMED', false));
    await settleShopifyAdminCredentialRotation({ ...owner, outcome: { kind: 'PROVIDER_REJECTED' } });
    expect((await credentialRow(f)).rejected_generation).toBe(rejected.rejected_generation);
    // Retry through the normal fenced lifecycle, then replace the exact pair.
    const retry = await resolveShopifyAdminCredential({ shopId: f.shopId, now });
    expect(retry.kind).toBe('ROTATION_CLAIMED');
    if (retry.kind !== 'ROTATION_CLAIMED') throw new Error('expected retry claim');
    const rotation = { shopId: f.shopId, installationId: retry.installationId,
      generation: retry.generation, leaseToken: retry.leaseToken, now };
    await finalizeShopifyAdminCredentialRotation({ ...rotation, credentials: {
      accessToken: 'replacement-access', refreshToken: 'replacement-refresh',
      accessExpiresAt: new Date(now.getTime() + 3600000), refreshExpiresAt: new Date(now.getTime() + 86400000),
      grantedScopes: SHOPIFY_REQUIRED_SCOPE_STRING } });
    expect((await credentialRow(f)).rejected_generation).toBeNull();
    await settleShopifyAdminCredentialRotation({ ...rotation, outcome: { kind: 'PROVIDER_REJECTED' } });
    expect((await credentialRow(f)).rejected_generation).toBeNull();
    expect(await surfaces(f)).toEqual(expected('CONNECTED', true));
  });

  it('carries only current evidence across an unchanged reconnect fence and clears it on replacement', async () => {
    const f = await fixture('reconnect-rejection');
    const now = new Date();
    await setCredential(f, { access_expires_at: new Date(now.getTime() - 1000) });
    const claim = await resolveShopifyAdminCredential({ shopId: f.shopId, now });
    expect(claim.kind).toBe('ROTATION_CLAIMED');
    if (claim.kind !== 'ROTATION_CLAIMED') throw new Error('expected claim');
    await settleShopifyAdminCredentialRotation({ shopId: f.shopId, installationId: claim.installationId,
      generation: claim.generation, leaseToken: claim.leaseToken, now,
      outcome: { kind: 'PROVIDER_REJECTED' } });

    const rejected = await credentialRow(f);
    const reconnect = await prepareShopifyAdminCredentialReconnect({
      shopId: f.shopId, shopDomain: f.domain, now,
    });
    if (reconnect.kind !== 'RECONNECT_PREPARED') throw new Error('expected reconnect preparation');
    const fenced = await credentialRow(f);
    expect(String(fenced.rejected_generation)).toBe(String(fenced.credential_generation));
    expect(fenced.credential_state).toBe('REAUTH_REQUIRED');
    expect(fenced.access_token_encrypted).toBe(rejected.access_token_encrypted);
    expect(fenced.refresh_token_encrypted).toBe(rejected.refresh_token_encrypted);

    await settleShopifyAdminCredentialReconnect({ ...reconnect,
      outcome: { kind: 'DEFINITIVE_NO_ISSUANCE' } });
    expect(await credentialRow(f)).toMatchObject({
      credential_state: 'ACTIVE',
      rejected_generation: fenced.rejected_generation,
    });
    expect(await surfaces(f)).toEqual(expected('CONNECTION_UNCONFIRMED', false));

    const stale = await finalizeShopifyAdminCredentialReconnect({ ...reconnect, credentials: {
      accessToken: 'stale-reconnect-access', refreshToken: 'stale-reconnect-refresh',
      accessExpiresAt: new Date(now.getTime() + 3600000), refreshExpiresAt: new Date(now.getTime() + 86400000),
      grantedScopes: SHOPIFY_REQUIRED_SCOPE_STRING, shopIdentity: { gid: `gid://shopify/Shop/${f.shopId}`,
        currencyCode: 'USD', name: null, contactEmail: null, ianaTimezone: null },
    } });
    expect(stale.kind).toBe('STALE_RESULT');
    expect((await credentialRow(f)).rejected_generation).toBe(fenced.rejected_generation);

    const authorized = await prepareShopifyAdminCredentialReconnect({
      shopId: f.shopId, shopDomain: f.domain, now,
    });
    if (authorized.kind !== 'RECONNECT_PREPARED') throw new Error('expected authorized reconnect');
    const finalized = await finalizeShopifyAdminCredentialReconnect({ ...authorized, credentials: {
      accessToken: 'replacement-reconnect-access', refreshToken: 'replacement-reconnect-refresh',
      accessExpiresAt: new Date(now.getTime() + 3600000), refreshExpiresAt: new Date(now.getTime() + 86400000),
      grantedScopes: SHOPIFY_REQUIRED_SCOPE_STRING, shopIdentity: { gid: `gid://shopify/Shop/${f.shopId}`,
        currencyCode: 'USD', name: null, contactEmail: null, ianaTimezone: null },
    } });
    expect(finalized.kind).toBe('RECONNECTED');
    expect((await credentialRow(f)).rejected_generation).toBeNull();
    expect(await surfaces(f)).toEqual(expected('CONNECTED', true));
  });

  it('clears rejection evidence when credential material is fenced for privacy erasure', async () => {
    const f = await fixture('rejection-erasure');
    const now = new Date();
    await setCredential(f, { access_expires_at: new Date(now.getTime() - 1000) });
    const claim = await resolveShopifyAdminCredential({ shopId: f.shopId, now });
    expect(claim.kind).toBe('ROTATION_CLAIMED');
    if (claim.kind !== 'ROTATION_CLAIMED') throw new Error('expected claim');
    await settleShopifyAdminCredentialRotation({ shopId: f.shopId, installationId: claim.installationId,
      generation: claim.generation, leaseToken: claim.leaseToken, now,
      outcome: { kind: 'PROVIDER_REJECTED' } });
    expect((await credentialRow(f)).rejected_generation).not.toBeNull();

    await withTenant(f.shopId, trx =>
      ShopifyAppService.hardFenceAppUninstalled(f.shopId, trx, now, f.domain));
    await withTenant(f.shopId, trx => trx('shopify_admin_credentials')
      .where({ shop_id: f.shopId })
      .update({ access_token_encrypted: null, refresh_token_encrypted: null }));
    expect((await credentialRow(f)).rejected_generation).toBeNull();
    const erasureFence = await adminDb.transaction(async trx => {
      await trx.raw("SELECT pg_catalog.set_config('app.current_tenant', ?, true)", [String(f.shopId)]);
      return trx.raw('SELECT public.privacy_shop_credentials_fenced(?) AS fenced', [f.shopId]);
    });
    expect(erasureFence.rows[0].fenced).toBe(true);
  });

  it('an active installation with a stale false flag is connected everywhere; the stored flag is never overwritten', async () => {
    const f = await fixture('stale-false');
    const flagsBefore = await storedFlags(f);
    expect(await surfaces(f)).toEqual(expected('CONNECTED', true));
    expect(await storedFlags(f)).toEqual(flagsBefore);
    expect(flagsBefore.every(row => row.shopify_connected === false)).toBe(true);
  });

  it('an uninstalled installation with a stale true flag is disconnected everywhere', async () => {
    const f = await fixture('stale-true', { installation: 'uninstalled', ownerFlag: true, adminFlag: true });
    expect(await surfaces(f)).toEqual(expected('UNINSTALLED', false));
    expect((await storedFlags(f)).every(row => row.shopify_connected === true)).toBe(true);
  });

  it('every user of one tenant sees the identical tenant fact regardless of per-user flags', async () => {
    const f = await fixture('multi-user', { ownerFlag: false, adminFlag: true });
    expect(await surfaces(f, 'owner')).toEqual(expected('CONNECTED', true));
    expect(await surfaces(f, 'admin')).toEqual(expected('CONNECTED', true));
  });

  it('connection reads are tenant-isolated', async () => {
    const connected = await fixture('tenant-b');
    const notInstalled = await fixture('tenant-a', { installation: 'none' });
    expect(await surfaces(notInstalled)).toEqual(expected('NOT_INSTALLED', false));
    expect(await surfaces(connected)).toEqual(expected('CONNECTED', true));
    expect(await readShopifyConnection(notInstalled.shopId)).toMatchObject({ state: 'NOT_INSTALLED',
      installationId: null });
  });

  it('credential readiness is classified from metadata only, with server time and no provider call or write', async () => {
    const f = await fixture('credential-matrix');
    const hour = 3_600_000;
    const cases: Array<[string, Record<string, unknown>, string, boolean]> = [
      ['expired access, usable refresh', { access_expires_at: new Date(Date.now() - hour) }, 'CONNECTED', true],
      ['expired access, live lease', { access_expires_at: new Date(Date.now() - hour),
        rotation_lease_token: crypto.randomUUID(), rotation_lease_expires_at: new Date(Date.now() + hour),
        rotation_started_at: new Date() }, 'REFRESHING', true],
      ['expired access and refresh', { rotation_lease_token: null, rotation_lease_expires_at: null,
        rotation_started_at: null, refresh_expires_at: new Date(Date.now() - hour) }, 'REAUTH_REQUIRED', false],
      ['reauth required', { credential_state: 'REAUTH_REQUIRED' }, 'REAUTH_REQUIRED', false],
      ['reauth with live reconnect lease', { rotation_lease_token: crypto.randomUUID(),
        rotation_lease_expires_at: new Date(Date.now() + hour), rotation_started_at: new Date() },
        'RECONNECT_IN_PROGRESS', false],
    ];
    for (const [label, fields, state, connected] of cases) {
      await setCredential(f, fields);
      const before = await credentialRow(f);
      expect([label, await readShopifyConnection(f.shopId)]).toEqual([label, expect.objectContaining({
        state, connected, installed: true, installationId: f.installationId, shopDomain: f.domain })]);
      expect([label, (await surfaces(f)).userState]).toEqual([label, expected(state, connected).userState]);
      expect(await credentialRow(f)).toEqual(before);
    }
    expect(refreshShopifyAdminCredential).not.toHaveBeenCalled();
    const response = await get(f, '/api/v1/user-state/state');
    expect(JSON.stringify(response.body)).not.toMatch(/token|encrypted/i);
  });

  it('an installation without a credential (legacy bootstrap) requires reauthorization', async () => {
    const f = await fixture('no-credential', { credential: false });
    expect(await surfaces(f)).toEqual(expected('REAUTH_REQUIRED', false));
  });

  it('uninstall, reinstall and a failed reconnect move every surface with the canonical state', async () => {
    const f = await fixture('lifecycle');
    expect((await readShopifyConnection(f.shopId)).state).toBe('CONNECTED');
    await withTenant(f.shopId, trx => ShopifyAppService.hardFenceAppUninstalled(f.shopId, trx, new Date(), f.domain));
    expect(await surfaces(f)).toEqual(expected('UNINSTALLED', false));

    const reinstall = await prepareShopifyAdminCredentialReconnect({ shopId: f.shopId, shopDomain: f.domain,
      now: new Date() });
    if (reinstall.kind !== 'RECONNECT_PREPARED') throw new Error(`GH1101_NOT_PREPARED:${reinstall.kind}`);
    expect(reinstall.installationState).toBe('UNINSTALLED');
    const now = Date.now();
    const finalized = await finalizeShopifyAdminCredentialReconnect({ ...reinstall, credentials: {
      accessToken: 'gh1101-reinstall-access', refreshToken: 'gh1101-reinstall-refresh',
      accessExpiresAt: new Date(now + 86_400_000), refreshExpiresAt: new Date(now + 604_800_000),
      grantedScopes: SHOPIFY_REQUIRED_SCOPE_STRING, shopIdentity: { gid: `gid://shopify/Shop/${f.shopId}`,
        currencyCode: 'USD', name: null, contactEmail: null, ianaTimezone: null } } });
    expect(finalized.kind).toBe('RECONNECTED');
    expect(await surfaces(f)).toEqual(expected('CONNECTED', true));

    const reconnect = await prepareShopifyAdminCredentialReconnect({ shopId: f.shopId, shopDomain: f.domain,
      now: new Date() });
    if (reconnect.kind !== 'RECONNECT_PREPARED') throw new Error(`GH1101_NOT_PREPARED:${reconnect.kind}`);
    expect((await readShopifyConnection(f.shopId)).state).toBe('RECONNECT_IN_PROGRESS');
    await settleShopifyAdminCredentialReconnect({ ...reconnect, outcome: { kind: 'POSSIBLY_ISSUED' } });
    expect(await surfaces(f)).toEqual(expected('REAUTH_REQUIRED', false));
  });
});

describe('CR-2 overlapping credential settlement', () => {
  it('replacement wins an observed lock race; stale rejection cannot alter its material or a newer lease', async () => {
    const f = await fixture('settlement-race');
    const now = new Date();
    await setCredential(f, { access_expires_at: new Date(now.getTime() - 1_000) });
    const claim = await resolveShopifyAdminCredential({ shopId: f.shopId, now });
    expect(claim.kind).toBe('ROTATION_CLAIMED');
    if (claim.kind !== 'ROTATION_CLAIMED') throw new Error('expected initial rotation claim');
    const oldOwner = { shopId: f.shopId, installationId: claim.installationId,
      generation: claim.generation, leaseToken: claim.leaseToken, now };
    const original = await credentialRow(f);

    let releaseHolder!: () => void;
    let holderReady!: (pid: number) => void;
    const release = new Promise<void>(resolve => { releaseHolder = resolve; });
    const ready = new Promise<number>(resolve => { holderReady = resolve; });
    const holder = db.transaction(async trx => {
      await setTenantContext(trx, f.shopId);
      const { rows } = await trx.raw('SELECT pg_catalog.pg_backend_pid() AS pid');
      await trx.raw('SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(?), ?)',
        [ROTATION_LOCK_NAMESPACE, f.shopId]);
      holderReady(Number(rows[0].pid));
      await release;
    });
    const holderPid = await ready;
    let replacementPromise: ReturnType<typeof finalizeShopifyAdminCredentialRotation> | undefined;
    let stalePromise: ReturnType<typeof settleShopifyAdminCredentialRotation> | undefined;
    try {
      replacementPromise = finalizeShopifyAdminCredentialRotation({ ...oldOwner, credentials: {
        accessToken: 'race-replacement-access', refreshToken: 'race-replacement-refresh',
        accessExpiresAt: new Date(now.getTime() + 3_600_000),
        refreshExpiresAt: new Date(now.getTime() + 86_400_000),
        grantedScopes: SHOPIFY_REQUIRED_SCOPE_STRING,
      } });
      await waitForCredentialRotationWaiters(f.shopId, holderPid, 1);
      stalePromise = settleShopifyAdminCredentialRotation({ ...oldOwner,
        outcome: { kind: 'PROVIDER_REJECTED' } });
      await waitForCredentialRotationWaiters(f.shopId, holderPid, 2);
    } catch (error) {
      releaseHolder();
      await holder;
      await Promise.allSettled([replacementPromise, stalePromise].filter(
        (promise): promise is Promise<unknown> => promise !== undefined,
      ));
      throw error;
    }
    releaseHolder();
    await holder;
    if (!replacementPromise || !stalePromise) throw new Error('credential race was not fully queued');
    const [replacement, stale] = await Promise.all([replacementPromise, stalePromise]);
    expect(replacement.kind).toBe('ROTATED');
    expect(stale.kind).toBe('STALE_RESULT');

    const replaced = await credentialRow(f);
    expect(decrypt(replaced.access_token_encrypted!, 'shopify.dev')).toBe('race-replacement-access');
    expect(decrypt(replaced.refresh_token_encrypted!, 'shopify.dev')).toBe('race-replacement-refresh');
    expect(replaced.credential_generation).toBe(String(Number(oldOwner.generation) + 1));
    expect(replaced.rejected_generation).toBeNull();
    expect(replaced.rotation_lease_token).toBeNull();
    expect(await surfaces(f)).toEqual(expected('CONNECTED', true));

    await setCredential(f, { access_expires_at: new Date(now.getTime() - 1_000) });
    const newerClaim = await resolveShopifyAdminCredential({ shopId: f.shopId, now });
    expect(newerClaim.kind).toBe('ROTATION_CLAIMED');
    if (newerClaim.kind !== 'ROTATION_CLAIMED') throw new Error('expected newer rotation claim');
    const newerLease = await credentialRow(f);
    expect(newerLease.rotation_lease_token).toBe(newerClaim.leaseToken);

    const staleAgain = await settleShopifyAdminCredentialRotation({ ...oldOwner,
      outcome: { kind: 'PROVIDER_REJECTED' } });
    expect(staleAgain.kind).toBe('STALE_RESULT');
    const afterStale = await credentialRow(f);
    expect(afterStale.rotation_lease_token).toBe(newerClaim.leaseToken);
    expect(afterStale.rejected_generation).toBeNull();
    expect(decrypt(afterStale.access_token_encrypted!, 'shopify.dev')).toBe('race-replacement-access');
    expect(decrypt(afterStale.refresh_token_encrypted!, 'shopify.dev')).toBe('race-replacement-refresh');
    expect(await surfaces(f)).toEqual(expected('REFRESHING', true));
  });
});

describe('GH-1101 — compatibility responses and freshness', () => {

  it('returns null when authoritative recovery lookup fails', async () => {
    const f = await fixture('recovery-lookup-unavailable');
    const service = jest.requireActual(
      'api-src/services/shopify/shopifyIntegrationStatus.service'
    ) as typeof import('api-src/services/shopify/shopifyIntegrationStatus.service');

    const lookup = jest.spyOn(service, 'readShopifyRecoveryRequestOutstanding')
      .mockRejectedValueOnce(new Error('SYNTHETIC_RECOVERY_LOOKUP_FAILURE'));
    const logger = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const response = await get(f, '/api/v1/integrations/sync-status');

      expect(lookup).toHaveBeenCalledWith({
        shopId: f.shopId,
        integrationId: f.integrationId,
        status: 'PENDING',
      });
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        integrationId: f.integrationId,
        connectionState: 'CONNECTED',
        recoveryRequestOutstanding: null,
      });
      expect(JSON.stringify(response.body))
        .not.toContain('SYNTHETIC_RECOVERY_LOOKUP_FAILURE');
    } finally {
      lookup.mockRestore();
      logger.mockRestore();
    }
  });

  it('sync status exposes additive connection metadata with and without historical integrations', async () => {
    const historical = await fixture('historical-no-installation', { installation: 'none' });
    const historicalResponse = await get(historical, '/api/v1/integrations/sync-status');
    expect(historicalResponse.body).toMatchObject({
      integrationId: historical.integrationId,
      status: 'PENDING',
      connectionState: 'NOT_INSTALLED',
      shopDomain: null,
      recoveryRequestOutstanding: false,
      lastSyncedAt: null,
      progress: { current: 0, total: 0, percentage: 0 },
      lastError: null,
    });

    const noInstallation = await fixture('no-integration-no-installation', { installation: 'none' });
    await withTenant(noInstallation.shopId, trx => trx('integrations')
      .where({ shop_id: noInstallation.shopId, id: noInstallation.integrationId }).delete());
    expect((await get(noInstallation, '/api/v1/integrations/sync-status')).body).toEqual({
      integrationId: null,
      status: 'NOT_FOUND',
      connectionState: 'NOT_INSTALLED',
      shopDomain: null,
      lastSyncedAt: null,
      progress: { current: 0, total: 0, percentage: 0 },
      recoveryRequestOutstanding: false,
      lastError: null,
    });

    const installationOnly = await fixture('installation-only');
    await withTenant(installationOnly.shopId, trx => trx('integrations')
      .where({ shop_id: installationOnly.shopId, id: installationOnly.integrationId }).delete());
    expect((await get(installationOnly, '/api/v1/integrations/sync-status')).body).toEqual({
      integrationId: null,
      status: 'NOT_FOUND',
      connectionState: 'CONNECTED',
      shopDomain: installationOnly.domain,
      recoveryRequestOutstanding: false,
      lastSyncedAt: null,
      progress: { current: 0, total: 0, percentage: 0 },
      lastError: null,
    });
  });

  it('sync status fails closed when authenticated identity has no tenant context', async () => {
    const token = issueTestToken({ userId: 2_000_000_001, shopId: 2_000_000_001, roles: ['owner'] });
    const response = await request(app).get('/api/v1/integrations/sync-status')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: 'User shop not found.' });
  });

  it('login returns the unchanged public shape with a derived shopify_connected', async () => {
    const f = await fixture('login', { ownerFlag: false });
    const response = await request(app).post('/api/v1/auth/login')
      .send({ email: f.ownerEmail, password: PASSWORD });
    expect(response.status).toBe(200);
    expect(Object.keys(response.body).sort()).toEqual(['accessToken', 'refreshToken', 'user']);
    expect(response.body.user).not.toHaveProperty('password_hash');
    expect(response.body.user.shopify_connected).toBe(true);
    expect(response.body.user).not.toHaveProperty('shopify_connection_state');
    expect((await storedFlags(f))[0].shopify_connected).toBe(false);
  });

  it('register returns the unchanged public shape with a derived (not installed) shopify_connected', async () => {
    const email = `gh1101-register-${crypto.randomUUID()}@test.invalid`;
    const response = await request(app).post('/api/v1/auth/register')
      .send({ email, password: PASSWORD, firstName: 'Synthetic', lastName: 'Register' });
    expect(response.status).toBe(201);
    expect(Object.keys(response.body).sort()).toEqual(['accessToken', 'user']);
    expect(response.body.user).not.toHaveProperty('password_hash');
    expect(response.body.user.shopify_connected).toBe(false);
  });

  it('lastSyncedAt is the latest integration-scoped sync_completed fact, never integrations.updated_at', async () => {
    const f = await fixture('freshness');
    const authority = await withTenant(f.shopId, async trx => {
      const credential = await trx('shopify_admin_credentials').where({ shop_id: f.shopId }).first('credential_generation');
      return { installationId: f.installationId!, shopDomain: f.domain, generation: String(credential.credential_generation) };
    });
    expect((await get(f, '/api/v1/integrations/sync-status')).body.lastSyncedAt).toBeNull();
    // A completion fact for another integration id never counts.
    await withTenant(f.shopId, trx => trx('domain_events').insert({ shop_id: f.shopId,
      event_type: 'integration/sync_completed', event_payload: { integration_id: f.integrationId + 100000 },
      event_time: new Date('2026-01-01T00:00:00.000Z'), event_version: 1,
      external_event_id: `gh1101-foreign-completion-${crypto.randomUUID()}` }));
    expect((await get(f, '/api/v1/integrations/sync-status')).body.lastSyncedAt).toBeNull();
    for (const status of ['SYNCING_PRODUCTS', 'SYNCING_ORDERS', 'COMPLETED'] as const) {
      await updateIntegrationStatus({ integrationId: f.integrationId, shopId: f.shopId, status,
        executionAuthority: authority, error: null });
    }
    const fact = await withTenant(f.shopId, trx => trx('domain_events').where({ shop_id: f.shopId,
      event_type: 'integration/sync_completed' }).whereRaw("event_payload->>'integration_id' = ?",
      [String(f.integrationId)]).orderBy('id', 'desc').first('event_time'));
    await withTenant(f.shopId, trx => trx('integrations').where({ id: f.integrationId })
      .update({ updated_at: new Date('2030-01-01T00:00:00.000Z') }));
    const sync = await get(f, '/api/v1/integrations/sync-status');
    expect(sync.body.lastSyncedAt).toBe(new Date(fact.event_time).toISOString());
    expect(sync.body.status).toBe('COMPLETED');
    expect(sync.body.connectionState).toBe('CONNECTED');
    expect(sync.body.shopDomain).toBe(f.domain);
  });

  it('keeps historical completed synchronization separate after uninstall', async () => {
    const f = await fixture('completed-then-uninstalled');
    const authority = await withTenant(f.shopId, async trx => {
      const credential = await trx('shopify_admin_credentials').where({ shop_id: f.shopId })
        .first('credential_generation');
      return { installationId: f.installationId!, shopDomain: f.domain,
        generation: String(credential.credential_generation) };
    });
    for (const status of ['SYNCING_PRODUCTS', 'SYNCING_ORDERS', 'COMPLETED'] as const) {
      await updateIntegrationStatus({ integrationId: f.integrationId, shopId: f.shopId, status,
        executionAuthority: authority, error: null });
    }
    await withTenant(f.shopId, trx => ShopifyAppService.hardFenceAppUninstalled(
      f.shopId, trx, new Date(), f.domain));

    const response = await get(f, '/api/v1/integrations/sync-status');
    expect(response.body).toMatchObject({
      integrationId: f.integrationId,
      status: 'COMPLETED',
      connectionStatus: 'UNINSTALLED',
      connectionState: 'UNINSTALLED',
      shopDomain: f.domain,
    });
    expect(response.body.lastSyncedAt).not.toBeNull();
  });
});

async function rejectionSchema(knex: Knex) {
  const { rows } = await knex.raw(`
    SELECT
      EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
               WHERE attrelid = 'public.shopify_admin_credentials'::regclass
                 AND attname = 'rejected_generation' AND attnum > 0 AND NOT attisdropped)
        AS column_present,
      EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
               WHERE conrelid = 'public.shopify_admin_credentials'::regclass
                 AND conname = 'shopify_credential_rejected_generation_check')
        AS constraint_present,
      EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
               WHERE tgrelid = 'public.shopify_admin_credentials'::regclass
                 AND tgname = 'shopify_credential_rejection_integrity' AND NOT tgisinternal)
        AS trigger_present,
      EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
               JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
               WHERE n.nspname = 'public'
                 AND p.proname = 'clear_shopify_credential_rejection_on_replacement')
        AS function_present`);
  return rows[0] as {
    column_present: boolean;
    constraint_present: boolean;
    trigger_present: boolean;
    function_present: boolean;
  };
}

describe('CR-2 migration 0277 rollback', () => {
  it('refuses DOWN with current rejection evidence and preserves schema and evidence', async () => {
    const f = await fixture('down-current-rejection');
    const now = new Date();
    await setCredential(f, { access_expires_at: new Date(now.getTime() - 1_000) });
    const claim = await resolveShopifyAdminCredential({ shopId: f.shopId, now });
    expect(claim.kind).toBe('ROTATION_CLAIMED');
    if (claim.kind !== 'ROTATION_CLAIMED') throw new Error('expected rejection fixture lease');
    const owner = { shopId: f.shopId, installationId: claim.installationId,
      generation: claim.generation, leaseToken: claim.leaseToken, now };
    await settleShopifyAdminCredentialRotation({ ...owner, outcome: { kind: 'PROVIDER_REJECTED' } });
    const rejected = await credentialRow(f);
    expect(rejected.rejected_generation).toBe(rejected.credential_generation);

    let downError: unknown;
    try {
      await adminDb.transaction(async trx => {
        await rejectionHealthMigration.down(trx);
        throw new Error('DOWN_ROLLBACK_PROBE');
      });
    } catch (error) {
      downError = error;
    }

    try {
      expect(downError).toBeInstanceOf(Error);
      expect((downError as Error).message).toContain('SHOPIFY_REJECTION_ROLLBACK_BLOCKED');
      expect(await rejectionSchema(adminDb)).toEqual({
        column_present: true, constraint_present: true,
        trigger_present: true, function_present: true,
      });
      expect(await credentialRow(f)).toMatchObject({
        credential_generation: rejected.credential_generation,
        rejected_generation: rejected.rejected_generation,
        rotation_lease_token: null,
      });
      await rejectionHealthMigration.assertSecurityPostconditions(adminDb);
    } finally {
      const retry = await resolveShopifyAdminCredential({ shopId: f.shopId, now });
      if (retry.kind !== 'ROTATION_CLAIMED') throw new Error('expected cleanup rotation lease');
      await finalizeShopifyAdminCredentialRotation({ shopId: f.shopId,
        installationId: retry.installationId, generation: retry.generation,
        leaseToken: retry.leaseToken, now, credentials: {
          accessToken: 'rollback-test-replacement-access',
          refreshToken: 'rollback-test-replacement-refresh',
          accessExpiresAt: new Date(now.getTime() + 3_600_000),
          refreshExpiresAt: new Date(now.getTime() + 86_400_000),
          grantedScopes: SHOPIFY_REQUIRED_SCOPE_STRING,
        } });
    }
  });

  it('runs clean DOWN, preserves 0266, then reapplies 0277 in one transaction', async () => {
    const currentEvidence = await adminDb.raw(`
      SELECT count(*)::int AS count
        FROM public.shopify_admin_credentials
       WHERE rejected_generation = credential_generation`);
    expect(currentEvidence.rows[0].count).toBe(0);

    await adminDb.transaction(async trx => {
      await rejectionHealthMigration.down(trx);
      expect(await rejectionSchema(trx)).toEqual({
        column_present: false, constraint_present: false,
        trigger_present: false, function_present: false,
      });
      await assert0266SecurityPostconditions(trx);

      await rejectionHealthMigration.up(trx);
      expect(await rejectionSchema(trx)).toEqual({
        column_present: true, constraint_present: true,
        trigger_present: true, function_present: true,
      });
      await rejectionHealthMigration.assertSecurityPostconditions(trx);
    });
  });
});

import crypto from 'crypto';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import { withTenant, runWithTenantContext } from '@lasyncro/backend-core/db.js';
import { resolveAuthUserByEmail } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { seedFirstEntry } from 'api-src/scripts/seed_first_entry';
import { wmsOnboardingSignalProvider } from 'api-src/onboarding/readiness.providers';
import { getShopOpeningInventoryProgress } from 'api-src/services/wms/inventoryRecount.service';
import { FT2EvaluatorService } from 'api-src/services/ft2-evaluator.service';

const app = createApp();
const password = 'First-entry-fixture-1160';
const originalSeedMode = process.env.DEV_SEED_MODE;

beforeAll(() => {
  process.env.DEV_SEED_MODE = 'first_entry';
  process.env.SHOPIFY_API_SECRET ||= 'test_shopify_secret';
  process.env.SHOPIFY_API_KEY ||= 'test_shopify_key';
  process.env.API_URL ||= 'https://api.test';
});

afterAll(() => {
  if (originalSeedMode === undefined) delete process.env.DEV_SEED_MODE;
  else process.env.DEV_SEED_MODE = originalSeedMode;
});

async function installFreshShop() {
  const suffix = crypto.randomBytes(8).toString('hex');
  const shopDomain = `first-entry-${suffix}.myshopify.com`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!)
    .update(`shop=${shopDomain}&timestamp=${timestamp}`).digest('hex');
  const response = await request(app)
    .get('/api/v1/integrations/shopify/install')
    .query({ shop: shopDomain, timestamp, hmac }).redirects(0);
  expect(response.status).toBe(302);
  const user = await resolveAuthUserByEmail(`shopify-install+${shopDomain}@lasyncro.internal`);
  expect(user).toBeTruthy();
  return { shopId: Number(user!.shop_id), email: `first-entry-${suffix}@example.test` };
}

async function createFixture() {
  const { shopId, email } = await installFreshShop();
  return { ...await seedFirstEntry(shopId, { email, password }), email };
}

async function signalsFor(shopId: number) {
  const signals = await runWithTenantContext(shopId, () =>
    wmsOnboardingSignalProvider.getSignals({ shopId })
  );
  return Object.fromEntries(signals.map(({ name, value }) => [name, value]));
}

describe('GH-1160 first-entry fixture and readiness', () => {
  it('has a login-capable owner, FT2 durability, root only, and no mature operational data', async () => {
    const fixture = await createFixture();
    const user = await resolveAuthUserByEmail(fixture.email);
    expect(user).toMatchObject({ id: fixture.ownerId, shop_id: fixture.shopId, entry_channel: 'shopify_app_store' });
    expect(await bcrypt.compare(password, user!.password_hash)).toBe(true);

    await withTenant(fixture.shopId, async (trx) => {
      expect(await trx('shop_memberships').where({ shop_id: fixture.shopId, user_id: fixture.ownerId }).first())
        .toMatchObject({ role: 'owner', revoked_at: null });
      expect(await trx('shop_wms_settings').where({ shop_id: fixture.shopId }).first())
        .toMatchObject({ bootstrap_model: 'reconcile_opening_expectation_v2', opening_inventory_reconciliation_started_at: null });
      expect(await trx('warehouses').where({ shop_id: fixture.shopId }))
        .toEqual([expect.objectContaining({ warehouse_id: fixture.warehouseId, is_default: true, active: true })]);
      expect(await trx('warehouse_locations').where({ shop_id: fixture.shopId }))
        .toEqual([expect.objectContaining({ location_code: fixture.rootLocationCode, type: 'warehouse', active: true, parent_location_code: null })]);
      expect(await trx('warehouse_locations').where({ shop_id: fixture.shopId, type: 'bin', active: true })).toEqual([]);
      expect(await trx('integrations').where({ shop_id: fixture.shopId }).first())
        .toMatchObject({ platform: 'shopify', sync_status: 'COMPLETED', sync_last_error: null });
      expect(await trx('user_lifecycle_snapshot').where({ shop_id: fixture.shopId }).first()).toMatchObject({ phase: 'FT2' });
      expect(await trx('ft2_state').where({ shop_id: fixture.shopId }).first()).toBeDefined();
      for (const table of [
        'products', 'orders', 'inventory_movements', 'inventory_truth',
        'inventory_recount_tasks',
        'revenue_projection_daily', 'daily_operational_brief_snapshot',
      ]) {
        expect({ table, rows: await trx(table).where({ shop_id: fixture.shopId }) })
          .toEqual({ table, rows: [] });
      }
    });
    // FIRST_ENTRY_TEST_REVENUE_UNITS_INDIRECT_SCOPE:
    // order_revenue_units has no shop_id; tenant ownership derives
    // through its parent order.
    const revenueUnits = await withTenant(fixture.shopId, (trx) =>
      trx('order_revenue_units as ru')
        .join(
          'orders as o',
          'o.lasyncro_order_id',
          'ru.lasyncro_order_id'
        )
        .where('o.shop_id', fixture.shopId)
        .select('ru.lasyncro_order_id')
    );

    expect(revenueUnits).toEqual([]);

    const evaluation = await runWithTenantContext(fixture.shopId, () =>
      FT2EvaluatorService.evaluateReal(fixture.shopId)
    );
    expect(evaluation.eligible).toBe(true);
  });

  it('root-only readiness remains unmapped and never starts opening inventory', async () => {
    const fixture = await createFixture();
    const before = await withTenant(fixture.shopId, (trx) => getShopOpeningInventoryProgress(trx, fixture.shopId));
    expect(before).toMatchObject({ state: 'not_started', started_at: null, progress_pct: 0 });
    expect(await signalsFor(fixture.shopId)).toMatchObject({
      'wms.enabled': true,
      'wms.zonesConfigured': false,
      'wms.barcodesPrinted': false,
      'wms.carrierConfigured': false,
      'wms.openingInventoryReconciliationRequired': true,
      'wms.openingInventoryProgressPct': 0,
      'wms.openingInventoryNeedsReview': false,
      'wms.openingInventoryReconciled': false,
    });
    const after = await withTenant(fixture.shopId, (trx) => getShopOpeningInventoryProgress(trx, fixture.shopId));
    expect(after).toEqual(before);
    expect(await withTenant(fixture.shopId, (trx) => trx('inventory_recount_tasks')
      .where({ shop_id: fixture.shopId, purpose: 'opening_inventory' }))).toEqual([]);
  });

  it.each([
    { type: 'bin', zoneType: 'pick', active: false, warehouseActive: true, mapped: false },
    { type: 'bin', zoneType: 'pick', active: true, warehouseActive: true, mapped: true },
    { type: 'bin', zoneType: 'storage', active: true, warehouseActive: true, mapped: true },
    { type: 'bin', zoneType: 'pack', active: true, warehouseActive: true, mapped: false },
    { type: 'bin', zoneType: 'receive', active: true, warehouseActive: true, mapped: false },
    { type: 'bin', zoneType: 'ship', active: true, warehouseActive: true, mapped: false },
    { type: 'bin', zoneType: 'pick', active: true, warehouseActive: false, mapped: false },
    { type: 'lane', zoneType: 'pick', active: true, warehouseActive: true, mapped: false },
  ])('mapping requires an opening-eligible stock bin: %j', async ({
    type,
    zoneType,
    active,
    warehouseActive,
    mapped,
  }) => {
    const fixture = await createFixture();
    const warehouse = { shop_id: fixture.shopId, warehouse_id: fixture.warehouseId };
    await withTenant(fixture.shopId, async (trx) => {
      await trx('warehouse_locations').insert({
        shop_id: fixture.shopId,
        warehouse_id: fixture.warehouseId,
        location_code: 'A-1',
        parent_location_code: fixture.rootLocationCode,
        type,
        zone_type: zoneType,
        active,
      });
    });

    if (!warehouseActive) {
      // A warehouse with active locations cannot be switched off, so the legal
      // inactive hierarchy goes bottom up: bin, root, warehouse.
      await expect(withTenant(fixture.shopId, (trx) =>
        trx('warehouses').where(warehouse).update({ active: false })
      )).rejects.toThrow(/LOCATION_PARENT_IN_USE/);
      await withTenant(fixture.shopId, async (trx) => {
        for (const location_code of ['A-1', fixture.rootLocationCode]) {
          await trx('warehouse_locations').where({ ...warehouse, location_code }).update({ active: false });
        }
        await trx('warehouses').where(warehouse).update({ active: false });
      });
    }

    expect(
      (await signalsFor(fixture.shopId))['wms.zonesConfigured']
    ).toBe(mapped);
  });

  it('does not treat an active bin in a non-default warehouse as mapped', async () => {
    const fixture = await createFixture();
    const secondaryWarehouseId = crypto.randomUUID();
    const secondaryRoot = `WH-${fixture.shopId}-SECONDARY-ROOT`;

    await withTenant(fixture.shopId, async (trx) => {
      await trx('warehouses').insert({
        warehouse_id: secondaryWarehouseId,
        shop_id: fixture.shopId,
        name: 'Secondary warehouse',
        root_location_code: secondaryRoot,
        is_default: false,
        active: true,
      });

      await trx('warehouse_locations').insert([
        {
          shop_id: fixture.shopId,
          warehouse_id: secondaryWarehouseId,
          location_code: secondaryRoot,
          parent_location_code: null,
          type: 'warehouse',
          zone_type: null,
          active: true,
        },
        {
          shop_id: fixture.shopId,
          warehouse_id: secondaryWarehouseId,
          location_code: 'SECONDARY-A-1',
          parent_location_code: secondaryRoot,
          type: 'bin',
          zone_type: 'pick',
          active: true,
        },
      ]);
    });

    expect(
      (await signalsFor(fixture.shopId))['wms.zonesConfigured']
    ).toBe(false);
  });

  it('serves authenticated onboarding readiness after real password login', async () => {
    const fixture = await createFixture();
    const login = await request(app).post('/api/v1/auth/login').send({ email: fixture.email, password });
    expect(login.status).toBe(200);
    expect(login.body.accessToken).toEqual(expect.any(String));
    const response = await request(app).get('/api/v1/onboarding/readiness')
      .set('Authorization', `Bearer ${login.body.accessToken}`);
    expect(response.status).toBe(200);
    expect(response.body.shopId).toBe(fixture.shopId);
    const wms = response.body.modules.find((module: { moduleId: string }) => module.moduleId === 'wms');
    expect(wms.signals).toEqual(expect.arrayContaining([
      { name: 'wms.zonesConfigured', value: false },
      { name: 'wms.openingInventoryReconciliationRequired', value: true },
      { name: 'wms.openingInventoryReconciled', value: false },
    ]));
    expect(await withTenant(fixture.shopId, (trx) => trx('inventory_recount_tasks')
      .where({ shop_id: fixture.shopId, purpose: 'opening_inventory' }))).toEqual([]);
  });

  it('rejects reuse without resetting an existing fixture', async () => {
    const fixture = await createFixture();
    await expect(seedFirstEntry(fixture.shopId, { email: fixture.email, password }))
      .rejects.toThrow('FIRST_ENTRY_REQUIRES_EMPTY_TABLE: integrations');
    expect(await resolveAuthUserByEmail(fixture.email)).toMatchObject({ id: fixture.ownerId });
  });
});

// GH-1179 desired onboarding contract. Deliberately RED until readiness
// exposes the warehouse's external commerce location mapping
// (warehouses.external_location_id) as its own fact. It is separate from
// wms.zonesConfigured, which keeps meaning "an opening-eligible stock bin".
const EXTERNAL_LOCATION_MAPPED = 'wms.externalLocationMapped';
const MAPPED_EXTERNAL_LOCATION_ID = '1179001';

async function addOpeningEligibleBin(fixture: { shopId: number; warehouseId: string; rootLocationCode: string }) {
  await withTenant(fixture.shopId, (trx) => trx('warehouse_locations').insert({
    shop_id: fixture.shopId,
    warehouse_id: fixture.warehouseId,
    location_code: 'PICK-01',
    parent_location_code: fixture.rootLocationCode,
    type: 'bin',
    zone_type: 'pick',
    active: true,
  }));
}

async function externalLocationIdOf(fixture: { shopId: number; warehouseId: string }) {
  const warehouse = await withTenant(fixture.shopId, (trx) => trx('warehouses')
    .where({ shop_id: fixture.shopId, warehouse_id: fixture.warehouseId })
    .first('external_location_id'));
  return warehouse?.external_location_id ?? null;
}

describe('GH-1179 opening inventory requires external location mapping readiness', () => {
  it('stock bin + unmapped active warehouse => zones configured, external location NOT mapped', async () => {
    const fixture = await createFixture();
    await addOpeningEligibleBin(fixture);
    expect(await externalLocationIdOf(fixture)).toBeNull();

    expect(await signalsFor(fixture.shopId)).toMatchObject({
      'wms.zonesConfigured': true,
      [EXTERNAL_LOCATION_MAPPED]: false,
    });
  });

  it('stock bin + mapped active warehouse => zones configured and external location mapped', async () => {
    const fixture = await createFixture();
    await addOpeningEligibleBin(fixture);
    await withTenant(fixture.shopId, (trx) => trx('warehouses')
      .where({ shop_id: fixture.shopId, warehouse_id: fixture.warehouseId })
      .update({ external_location_id: MAPPED_EXTERNAL_LOCATION_ID }));
    expect(await externalLocationIdOf(fixture)).toBe(MAPPED_EXTERNAL_LOCATION_ID);

    expect(await signalsFor(fixture.shopId)).toMatchObject({
      'wms.zonesConfigured': true,
      [EXTERNAL_LOCATION_MAPPED]: true,
    });
  });

  it('authenticated onboarding readiness exposes the mapping fact beside zonesConfigured', async () => {
    const fixture = await createFixture();
    await addOpeningEligibleBin(fixture);
    const login = await request(app).post('/api/v1/auth/login').send({ email: fixture.email, password });
    expect(login.status).toBe(200);
    const response = await request(app).get('/api/v1/onboarding/readiness')
      .set('Authorization', `Bearer ${login.body.accessToken}`);
    expect(response.status).toBe(200);
    const wms = response.body.modules.find((module: { moduleId: string }) => module.moduleId === 'wms');
    expect(wms.signals).toEqual(expect.arrayContaining([
      { name: 'wms.zonesConfigured', value: true },
      { name: EXTERNAL_LOCATION_MAPPED, value: false },
    ]));
    expect(await withTenant(fixture.shopId, (trx) => trx('inventory_recount_tasks')
      .where({ shop_id: fixture.shopId, purpose: 'opening_inventory' }))).toEqual([]);
  });
});

describe('D4 durable guided setup', () => {
  async function signIn(email: string) {
    const login = await request(app).post('/api/v1/auth/login').send({ email, password });
    expect(login.status).toBe(200);
    return `Bearer ${login.body.accessToken}`;
  }
  async function wmsReadiness(authorization: string) {
    const response = await request(app).get('/api/v1/onboarding/readiness').set('Authorization', authorization);
    expect(response.status).toBe(200);
    const wms = response.body.modules.find((module: { moduleId: string }) => module.moduleId === 'wms');
    return {
      signals: Object.fromEntries(wms.signals.map((s: { name: string; value: unknown }) => [s.name, s.value])),
      tasks: Object.fromEntries(wms.tasks.map((t: { id: string; complete: boolean }) => [t.id, t.complete])),
    };
  }

  it('saved steps survive a new sign-in, the first location starts no count, and later edits keep completion', async () => {
    const fixture = await createFixture();
    await addOpeningEligibleBin(fixture);
    await withTenant(fixture.shopId, (trx) => trx('warehouses')
      .where({ shop_id: fixture.shopId, warehouse_id: fixture.warehouseId })
      .update({ external_location_id: MAPPED_EXTERNAL_LOCATION_ID }));

    const first = await signIn(fixture.email);
    const dismissed = await request(app)
      .post('/api/v1/user-state/spotlight/overview_setup_map/dismiss').set('Authorization', first);
    expect(dismissed.status).toBeLessThan(300);

    const second = await signIn(fixture.email);
    const flags = await request(app).get('/api/v1/user-state/onboarding-flags').set('Authorization', second);
    expect(flags.body['spotlight:dismissed:overview_setup_map']).toBe(true);
    const mapped = await wmsReadiness(second);
    expect(mapped.signals).toMatchObject({
      'wms.zonesConfigured': true,
      'wms.externalLocationMapped': true,
      'wms.openingInventoryReconciled': false,
    });
    expect(mapped.tasks).toMatchObject({ 'map-zones': true, 'reconcile-inventory': false });
    expect(await withTenant(fixture.shopId, (trx) => trx('inventory_recount_tasks')
      .where({ shop_id: fixture.shopId, purpose: 'opening_inventory' }))).toEqual([]);

    // Fixture-only stand-in for a completed cutover: its durable marker.
    await withTenant(fixture.shopId, async (trx) => {
      await trx('shop_wms_settings').where({ shop_id: fixture.shopId })
        .update({ opening_inventory_shopify_synced_at: new Date() });
      await trx('warehouse_locations').where({ shop_id: fixture.shopId, location_code: 'PICK-01' })
        .update({ active: false });
    });
    const edited = await wmsReadiness(second);
    expect(edited.signals).toMatchObject({
      'wms.zonesConfigured': false,
      'wms.openingInventoryReconciled': true,
    });
    expect(edited.tasks['reconcile-inventory']).toBe(true);
  });
});

import request from 'supertest';
import crypto from 'crypto';
import { createApp } from 'api-src/bootstrap/express';
import db, { withTenant, systemTransaction, setTenantContext } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueTestToken } from '../../unit/helpers/auth';

// RC04-A fixture (inline: one self-contained file per suite, run by exact path
// through scripts/with-test-db.js only — never against a shared database).
const app = createApp();

type Tier = 'starter' | 'core';
type Fx = {
  shopId: number; warehouseId: string; variantId: string; ownerId: number; operatorId: number;
  owner: string; admin: string; operator: string;
};

async function user(shopId: number, unique: string, role: 'owner' | 'admin' | 'operator'): Promise<number> {
  const id = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({
      shop_id: shopId, email: `rc04-${role}-${unique}@test.example`, password_hash: 'x', first_name: role, role,
    }).returning('id');
    return row.id as number;
  });
  await withTenant(shopId, (trx) => trx('shop_memberships').insert({ shop_id: shopId, user_id: id, role }));
  return id;
}

async function fixture(tier: Tier = 'core', opts: { converged?: boolean } = {}): Promise<Fx> {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `rc04-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const ownerId = await user(shopId, unique, 'owner');
  const adminId = await user(shopId, unique, 'admin');
  const operatorId = await user(shopId, unique, 'operator');
  const warehouseId = crypto.randomUUID();
  const root = `WH-${shopId}-ROOT`;
  const productId = crypto.randomUUID();
  const variantId = crypto.randomUUID();
  await withTenant(shopId, async (trx) => {
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier, allow_overage: true, billing_provider: 'stripe', stripe_customer_id: null });
    await trx('shop_wms_settings').insert({ shop_id: shopId, bootstrap_model: 'legacy_opening_balance_v1', problem_bin_location: 'PB-1' });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: ownerId, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    await trx('warehouses').insert({ warehouse_id: warehouseId, shop_id: shopId, name: 'Main', root_location_code: root, is_default: true, active: true });
    await trx('warehouse_locations').insert([
      { shop_id: shopId, warehouse_id: warehouseId, location_code: root, type: 'warehouse', parent_location_code: null, active: true, zone_type: null },
      { shop_id: shopId, warehouse_id: warehouseId, location_code: 'A-1', type: 'bin', parent_location_code: root, active: true, zone_type: 'pick' },
      { shop_id: shopId, warehouse_id: warehouseId, location_code: 'PB-1', type: 'bin', parent_location_code: root, active: true, zone_type: 'problem' },
    ]);
    await trx('products').insert({ lasyncro_product_id: productId, shop_id: shopId, title: 'RC04 product', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ lasyncro_variant_id: variantId, lasyncro_product_id: productId, shop_id: shopId, sku: `RC04-${unique}`, title: 'V', unit_cost: '1.00', status: 'active' });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_truth').insert({
      shop_id: shopId, lasyncro_variant_id: variantId, location_code: 'A-1',
      on_hand_quantity: 10, reserved_quantity: 0, committed_quantity: 0, available_quantity: 10, last_evaluated_at: new Date(),
    });
    // ATTEMPT-2: independent committed aggregate authority, not this request's method.
    const originAt = new Date(Date.now() - 180_000);
    const countedAt = new Date(Date.now() - 120_000);
    await trx('inventory_movements').insert({
      lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
      shop_id: shopId, lasyncro_variant_id: variantId, location_code: 'A-1',
      movement_type: 'manual_adjustment', quantity_delta: 10, reference_type: 'test_fixture',
      reference_id: crypto.randomUUID(), platform: 'wms', triggered_by: 'test_fixture',
      occurred_at: originAt, created_at: originAt,
    });
    const [anchorTask] = await trx('inventory_recount_tasks').insert({
      shop_id: shopId, warehouse_id: warehouseId, label: `CNT-ANCHOR-${unique}`, scope: 'location',
      purpose: 'cycle_count', status: 'committed', blind: true, created_by: ownerId,
      claimed_by: operatorId, counted_at: countedAt, committed_at: countedAt,
    }).returning('recount_task_id');
    await trx('inventory_recount_lines').insert({
      shop_id: shopId, recount_task_id: anchorTask.recount_task_id, lasyncro_variant_id: variantId,
      location_code: 'A-1', expected_quantity: 10, counted_quantity: 10, variance: 0,
      count_method: 'bin_quantity', scan_count: null, counted_by: operatorId, counted_at: countedAt,
      window_from: new Date(Date.now() - 150_000), window_computed_at: countedAt, window_delta: 0,
    });
    if (opts.converged) {
      await trx('shop_wms_settings').where({ shop_id: shopId }).update({ opening_inventory_shopify_synced_at: new Date() });
    }
  });
  return {
    shopId, warehouseId, variantId, ownerId, operatorId,
    owner: issueTestToken({ userId: ownerId, shopId, tier, roles: ['owner'] }),
    admin: issueTestToken({ userId: adminId, shopId, tier, roles: ['admin'] }),
    operator: issueTestToken({ userId: operatorId, shopId, tier, roles: ['operator'] }),
  };
}

type LineSeed = Partial<{
  location_code: string; expected_quantity: number; counted_quantity: number | null; variance: number | null;
  window_delta: number | null; window_from: Date; window_computed_at: Date | null; counted_at: Date | null;
  count_method: 'unit_scan' | 'bin_quantity' | null; scan_count: number | null; skip_reason: string | null; variance_reason: string | null;
}>;

/** A task already counted and waiting for review, with lines exactly as seeded. */
async function reviewTask(fx: Fx, lines: LineSeed[]): Promise<{ taskId: string; lineIds: string[] }> {
  const past = new Date(Date.now() - 60_000);
  return withTenant(fx.shopId, async (trx) => {
    const [task] = await trx('inventory_recount_tasks').insert({
      shop_id: fx.shopId, warehouse_id: fx.warehouseId, label: `CNT-RC04-${crypto.randomBytes(3).toString('hex')}`,
      scope: 'location', status: 'manual_review', blind: true, assigned_to: null, created_by: fx.ownerId,
      claimed_by: fx.operatorId, claimed_at: past, claim_generation: crypto.randomUUID(),
    }).returning(['recount_task_id']);
    const lineIds: string[] = [];
    for (const seed of lines) {
      const counted = seed.counted_quantity === undefined ? 8 : seed.counted_quantity;
      const [row] = await trx('inventory_recount_lines').insert({
        shop_id: fx.shopId, recount_task_id: task.recount_task_id, lasyncro_variant_id: fx.variantId,
        location_code: seed.location_code ?? 'A-1', expected_quantity: seed.expected_quantity ?? 10,
        counted_quantity: counted,
        variance: seed.variance === undefined ? (counted === null ? null : counted - 10) : seed.variance,
        window_delta: seed.window_delta === undefined ? (counted === null ? null : 0) : seed.window_delta,
        window_from: seed.window_from ?? past,
        window_computed_at: seed.window_computed_at === undefined ? (counted === null ? null : new Date(past.getTime() + 1000)) : seed.window_computed_at,
        counted_at: seed.counted_at === undefined ? (counted === null ? null : new Date(past.getTime() + 1000)) : seed.counted_at,
        counted_by: counted === null ? null : fx.operatorId,
        count_method: seed.count_method === undefined ? (counted === null ? null : 'bin_quantity') : seed.count_method,
        scan_count: seed.scan_count ?? null,
        skip_reason: seed.skip_reason ?? null,
        skipped_by: seed.skip_reason ? fx.operatorId : null,
        skipped_at: seed.skip_reason ? past : null,
        variance_reason: seed.variance_reason ?? null,
      }).returning(['recount_line_id']);
      lineIds.push(row.recount_line_id);
    }
    return { taskId: task.recount_task_id, lineIds };
  });
}

async function movement(fx: Fx, type: string, delta: number, occurredAt: Date, location = 'A-1', extra: Record<string, unknown> = {}) {
  await withTenant(fx.shopId, (trx) => trx('inventory_movements').insert({
    lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(), shop_id: fx.shopId,
    lasyncro_variant_id: fx.variantId, location_code: location, movement_type: type, quantity_delta: delta,
    reference_type: 'test_fixture', reference_id: crypto.randomUUID(), platform: 'wms', occurred_at: occurredAt,
    triggered_by: 'test_fixture', ...extra,
  }));
}

const review = (fx: Fx, token: string, taskId: string, lineId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/v1/wms/recount-tasks/${taskId}/lines/${lineId}/review`).set('Authorization', `Bearer ${token}`).send(body);
const commit = (fx: Fx, token: string, taskId: string) =>
  request(app).post(`/api/v1/wms/recount-tasks/${taskId}/commit`).set('Authorization', `Bearer ${token}`).send({});
const reviewLines = (fx: Fx, token: string, taskId: string) =>
  request(app).get(`/api/v1/wms/recount-tasks/${taskId}/review-lines`).set('Authorization', `Bearer ${token}`);
const rows = <T = any>(fx: Fx, fn: (trx: any) => Promise<T>) => withTenant(fx.shopId, fn);

afterAll(async () => { await db.destroy?.(); });

// SF-SCAN-ACT-01 RC04-A I3 (OD1) — Shopify publication intent is written
// atomically with each correction and classified conservatively. RC04-A has
// no dispatcher; nothing here calls Shopify. AUTHORED, NOT EXECUTED in RC04-A.

async function acceptedCommit(fx: Fx) {
  const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{}]);
  expect((await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'shrinkage' })).status).toBe(200);
  return { taskId, lineId, res: await commit(fx, fx.owner, taskId) };
}

describe('RC04-I3 publication intent (OD1)', () => {
  it('without a converged opening cutover the intent is held, durably and visibly', async () => {
    const fx = await fixture();
    const { lineId, res } = await acceptedCommit(fx);
    expect(res.status).toBe(200);
    expect(res.body.publication).toEqual({ pending: 0, held: 1 });
    const intent = await rows(fx, (trx) => trx('shopify_recount_correction_syncs').where({ shop_id: fx.shopId, recount_line_id: lineId }).first());
    expect(intent).toMatchObject({ status: 'held_no_baseline', hold_reason: 'NO_CONVERGED_CUTOVER', quantity_delta: -2 });
    const movement = await rows(fx, (trx) => trx('inventory_movements').where({ shop_id: fx.shopId, reference_id: lineId }).first());
    expect(intent.correction_movement_id).toBe(movement.lasyncro_inventory_movement_id);
  });

  it('the marker without exactly one converged execution still holds', async () => {
    const fx = await fixture('core', { converged: true });
    const { lineId } = await acceptedCommit(fx);
    const intent = await rows(fx, (trx) => trx('shopify_recount_correction_syncs').where({ shop_id: fx.shopId, recount_line_id: lineId }).first());
    expect(intent).toMatchObject({ status: 'held_no_baseline', hold_reason: 'MARKER_WITHOUT_CONVERGED_GENERATION' });
  });

  it('a failure after the correction leaves neither movement nor intent', async () => {
    const fx = await fixture();
    const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{}]);
    expect((await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'shrinkage' })).status).toBe(200);
    // Inject a driver-boundary failure at the real intent INSERT, after the
    // real correction INSERT has completed. All database guards stay enabled.
    let correctionObserved = false, intentFaultObserved = false;
    const fault = (query: {sql: string; bindings?: unknown[]}) => {
      if (!query.bindings?.includes(fx.shopId)) return;
      if (query.sql.startsWith('insert into "inventory_movements"')) correctionObserved = true;
      if (query.sql.startsWith('insert into "shopify_recount_correction_syncs"')) {
        intentFaultObserved = true;
        throw new Error('TEST_INTENT_INSERT_FAILURE');
      }
    };
    db.on('query', fault);
    let res: Awaited<ReturnType<typeof commit>>;
    try { res = await commit(fx, fx.owner, taskId); }
    finally { db.removeListener('query', fault); }
    expect(correctionObserved).toBe(true);
    expect(intentFaultObserved).toBe(true);
    expect(res!.status).toBe(500);
    expect(await rows(fx, (trx) => trx('shopify_recount_correction_syncs').where({shop_id:fx.shopId,recount_line_id:lineId}))).toHaveLength(0);
    expect(await rows(fx, (trx) => trx('inventory_movements').where({ shop_id: fx.shopId, reference_id: lineId }))).toHaveLength(0);
    expect((await rows(fx, (trx) => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first('status'))).status).toBe('manual_review');
  });

  it('the application role cannot release a held intent or fabricate one', async () => {
    const fx = await fixture();
    const { lineId } = await acceptedCommit(fx);
    await expect(rows(fx, (trx) => trx('shopify_recount_correction_syncs').where({ shop_id: fx.shopId, recount_line_id: lineId }).update({ status: 'pending' })))
      .rejects.toThrow(/RECOUNT_CORRECTION_SYNC_(TRANSITION_INVALID|BASELINE)/);
    await expect(rows(fx, (trx) => trx('shopify_recount_correction_syncs').insert({
      shop_id: fx.shopId, correction_movement_id: crypto.randomUUID(), recount_line_id: crypto.randomUUID(), lasyncro_variant_id: fx.variantId,
      location_code: 'A-1', quantity_delta: 5, idempotency_key: 'fabricated', reference_document_uri: 'u', status: 'held_no_baseline', hold_reason: 'X',
    }))).rejects.toThrow(/RECOUNT_CORRECTION_SYNC_MOVEMENT_INVALID/);
  });
});

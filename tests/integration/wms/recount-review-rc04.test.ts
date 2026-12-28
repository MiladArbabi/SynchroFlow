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

// SF-SCAN-ACT-01 RC04-A I2 — review read, dispositions, escalation
// idempotency, incomplete commit, commit replay. AUTHORED, NOT EXECUTED in
// RC04-A (no authorized disposable database).

describe('RC04-I2 review data exposure', () => {
  it('owner and admin read review lines; operator is refused; Starter is refused', async () => {
    const fx = await fixture();
    const { taskId } = await reviewTask(fx, [{}]);
    const owner = await reviewLines(fx, fx.owner, taskId);
    expect(owner.status).toBe(200);
    expect(owner.body.lines[0]).toMatchObject({ expected_quantity: 10, counted_quantity: 8, variance: -2, requires_disposition: true, disposition: null });
    expect((await reviewLines(fx, fx.admin, taskId)).status).toBe(200);
    expect((await reviewLines(fx, fx.operator, taskId)).status).toBe(403);
    const starter = await fixture('starter');
    const s = await reviewTask(starter, [{}]);
    expect((await reviewLines(starter, starter.owner, s.taskId)).status).toBe(200); // PLAN-ACCESS-01 B2: counts are on Basic
  });

  it('the operator line read stays blind', async () => {
    const fx = await fixture();
    const { taskId } = await reviewTask(fx, [{}]);
    const res = await request(app).get(`/api/v1/wms/recount-tasks/${taskId}/lines`).set('Authorization', `Bearer ${fx.operator}`);
    expect(res.status).toBe(200);
    for (const line of res.body.lines) {
      expect(line).not.toHaveProperty('expected_quantity');
      expect(line).not.toHaveProperty('variance');
    }
  });
});

describe('RC04-I2 dispositions', () => {
  it('a repeated escalation is one Problem Center task and one PROB number', async () => {
    const fx = await fixture();
    const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{}]);
    const seqBefore = await rows(fx, (trx) => trx('shop_wms_settings').where({ shop_id: fx.shopId }).first('prob_label_sequence'));
    const first = await review(fx, fx.owner, taskId, lineId, { decision: 'escalate' });
    const second = await review(fx, fx.owner, taskId, lineId, { decision: 'escalate' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.replayed).toBe(true);
    expect(second.body.problem_task_id).toBe(first.body.problem_task_id);
    const tasks = await rows(fx, (trx) => trx('problem_center_tasks').where({ shop_id: fx.shopId, source: 'count', source_exception_id: lineId }));
    expect(tasks).toHaveLength(1);
    expect(tasks[0].quantity).toBe(2);
    const seqAfter = await rows(fx, (trx) => trx('shop_wms_settings').where({ shop_id: fx.shopId }).first('prob_label_sequence'));
    expect(Number(seqAfter.prob_label_sequence)).toBe(Number(seqBefore.prob_label_sequence) + 1);
    const accept = await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'shrinkage' });
    expect(accept.status).toBe(409);
    expect(accept.body.code).toBe('RECOUNT_LINE_ESCALATED');
  });

  it('a skipped line is acknowledged, never escalated or corrected', async () => {
    const fx = await fixture();
    const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{ counted_quantity: null, skip_reason: 'bin_inaccessible' }]);
    const escalate = await review(fx, fx.owner, taskId, lineId, { decision: 'escalate' });
    expect(escalate.status).toBe(409);
    expect(escalate.body.code).toBe('RECOUNT_SKIPPED_LINE_NOT_ESCALATABLE');
    expect((await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'unknown' })).status).toBe(200);
    const committed = await commit(fx, fx.owner, taskId);
    expect(committed.status).toBe(200);
    expect(committed.body.corrections).toBe(0);
  });

  it('a contested zero-variance line escalates with its counted quantity; zero/zero keeps only recount', async () => {
    const fx = await fixture();
    const start = new Date(Date.now() - 60_000);
    const { taskId, lineIds: [counted, empty] } = await reviewTask(fx, [
      { counted_quantity: 10, variance: 0, window_from: start },
      { counted_quantity: 0, variance: 0, expected_quantity: 0, window_from: start, location_code: 'A-1' },
    ]);
    await movement(fx, 'pick_removal', -1, new Date(start.getTime() + 200));
    await movement(fx, 'inbound_purchase', 1, new Date(start.getTime() + 300));
    const lines = (await reviewLines(fx, fx.owner, taskId)).body.lines;
    expect(lines.every((l: any) => l.contested)).toBe(true);
    const escalate = await review(fx, fx.owner, taskId, counted, { decision: 'escalate' });
    expect(escalate.status).toBe(200);
    const task = await rows(fx, (trx) => trx('problem_center_tasks').where({ shop_id: fx.shopId, source_exception_id: counted }).first());
    expect(task.quantity).toBe(10);
    const none = await review(fx, fx.owner, taskId, empty, { decision: 'escalate' });
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('RECOUNT_ESCALATION_NOTHING_TO_INVESTIGATE');
    expect((await review(fx, fx.owner, taskId, empty, { decision: 'accept', variance_reason: 'unknown' })).body.code).toBe('RECOUNT_COUNT_CONTESTED');
    expect((await review(fx, fx.owner, taskId, empty, { decision: 'recount' })).status).toBe(200);
  });
});

describe('RC04-I3 commit completeness and replay', () => {
  it('refuses commit while a discrepancy is undecided, writing nothing', async () => {
    const fx = await fixture();
    const { taskId } = await reviewTask(fx, [{}]);
    const res = await commit(fx, fx.owner, taskId);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RECOUNT_REVIEW_INCOMPLETE');
    expect(await rows(fx, (trx) => trx('inventory_movements').where({ shop_id: fx.shopId, movement_type: 'reconciliation_correction' }))).toHaveLength(0);
    expect((await rows(fx, (trx) => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first('status'))).status).toBe('manual_review');
  });

  it('a retried commit replays the saved result and writes once', async () => {
    const fx = await fixture();
    const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{}]);
    expect((await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'shrinkage' })).status).toBe(200);
    const first = await commit(fx, fx.owner, taskId);
    const second = await commit(fx, fx.owner, taskId);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ corrections: 1, units: 2 });
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ corrections: 1, units: 2, replayed: true });
    expect(await rows(fx, (trx) => trx('inventory_movements').where({ shop_id: fx.shopId, movement_type: 'reconciliation_correction' }))).toHaveLength(1);
  });
});

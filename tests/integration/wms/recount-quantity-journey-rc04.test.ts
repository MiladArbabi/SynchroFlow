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

// ATTEMPT-2: real HTTP -> persisted count -> privileged review -> correction
// -> durable Shopify publication record. AUTHORED ONLY; NEVER run outside the approved disposable harness.
// AUTHORED, NOT EXECUTED in RC04-A (no authorized disposable database).

async function countingTask(fx: Fx): Promise<{ taskId: string; lineId: string; start: Date }> {
  const start = new Date(Date.now() - 60_000);
  const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{ counted_quantity: null, variance: null, window_delta: null, window_from: start, count_method: null }]);
  await rows(fx, (trx) => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).update({ status: 'claimed' }));
  return { taskId, lineId, start };
}
async function operationIdentity(fx: Fx, taskId: string) {
  const task = await rows(fx, trx => trx('inventory_recount_tasks').where({ shop_id: fx.shopId, recount_task_id: taskId }).first('claim_generation'));
  return { operation_id: crypto.randomUUID(), claim_generation: task?.claim_generation ?? crypto.randomUUID() };
}
const count = async (fx: Fx, taskId: string, lineId: string, quantity: number, method = 'bin_quantity') =>
  request(app).post(`/api/v1/wms/recount-tasks/${taskId}/lines/${lineId}/count`).set('Authorization', `Bearer ${fx.operator}`)
    .send({ counted_quantity: quantity, count_method: method, ...await operationIdentity(fx, taskId) });
const close = async (fx: Fx, taskId: string) =>
  request(app).post(`/api/v1/wms/recount-tasks/${taskId}/close`).set('Authorization', `Bearer ${fx.operator}`).send(await operationIdentity(fx, taskId));

describe('RC04 quantity journey across the real HTTP and persistence boundaries (authored only)', () => {
  async function noCorrection(fx: Fx, lineId: string) {
    expect(await rows(fx, (trx) => trx('inventory_movements').where({ shop_id: fx.shopId, reference_id: lineId }))).toHaveLength(0);
    expect(await rows(fx, (trx) => trx('shopify_recount_correction_syncs').where({ shop_id: fx.shopId, recount_line_id: lineId }))).toHaveLength(0);
  }

  it.each([0, 8, 12])('quantity %i stays blind and creates one authorized correction plus one durable held record', async (quantity) => {
    const fx = await fixture();
    const { taskId, lineId } = await countingTask(fx);
    const blind = await request(app).get(`/api/v1/wms/recount-tasks/${taskId}/lines`).set('Authorization', `Bearer ${fx.operator}`);
    expect(blind.status).toBe(200);
    expect(blind.body.lines[0]).not.toHaveProperty('expected_quantity');
    expect(blind.body.lines[0]).not.toHaveProperty('variance');
    const saved = await count(fx, taskId, lineId, quantity);
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ recount_line_id: lineId, recorded: true });
    await noCorrection(fx, lineId);
    const persisted = await rows(fx, (trx) => trx('inventory_recount_lines').where({ shop_id: fx.shopId, recount_line_id: lineId }).first());
    expect(persisted).toMatchObject({ counted_quantity: quantity, count_method: 'bin_quantity', variance: quantity - 10 });
    expect((await close(fx, taskId)).body).toEqual({ finished: true });
    expect((await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first('status'))).status).toBe('manual_review');
    expect((await commit(fx, fx.owner, taskId)).body.code).toBe('RECOUNT_REVIEW_INCOMPLETE');
    expect((await review(fx, fx.operator, taskId, lineId, { decision: 'accept', variance_reason: 'count_error' })).status).toBe(403);
    expect((await commit(fx, fx.operator, taskId)).status).toBe(403);
    await noCorrection(fx, lineId);
    expect((await review(fx, fx.admin, taskId, lineId, { decision: 'accept', variance_reason: 'count_error' })).status).toBe(200);
    const result = await commit(fx, fx.owner, taskId);
    expect(result.status).toBe(200);
    expect(result.body.corrections).toBe(1);
    const movements = await rows(fx, (trx) => trx('inventory_movements').where({ shop_id: fx.shopId, reference_id: lineId }));
    const publications = await rows(fx, (trx) => trx('shopify_recount_correction_syncs').where({ shop_id: fx.shopId, recount_line_id: lineId }));
    expect(movements).toHaveLength(1); expect(publications).toHaveLength(1);
    expect(movements[0]).toMatchObject({ movement_type: 'reconciliation_correction', quantity_delta: quantity - 10, reference_type: 'recount_line', triggered_by: 'inventory_recount' });
    expect(publications[0]).toMatchObject({ correction_movement_id: movements[0].lasyncro_inventory_movement_id,
      quantity_delta: quantity - 10, status: 'held_no_baseline', hold_reason: 'NO_CONVERGED_CUTOVER',
      idempotency_key: `lasyncro:recount-correction:${fx.shopId}:${movements[0].lasyncro_inventory_movement_id}` });
    const truth = await rows(fx, (trx) => trx('inventory_truth').where({ shop_id: fx.shopId, lasyncro_variant_id: fx.variantId, location_code: 'A-1' }).first());
    expect(Number(truth.on_hand_quantity)).toBe(quantity);
    expect((await commit(fx, fx.admin, taskId)).body.replayed).toBe(true);
    expect(await rows(fx, (trx) => trx('inventory_movements').where({ shop_id: fx.shopId, reference_id: lineId }))).toHaveLength(1);
    expect(await rows(fx, (trx) => trx('shopify_recount_correction_syncs').where({ shop_id: fx.shopId, recount_line_id: lineId }))).toHaveLength(1);
  });

  it('a selected quantity method without independent aggregate authority refuses with no effects and can escalate', async () => {
    const fx = await fixture();
    // Make the old anchor superseded through a genuine replacement row.
    const anchor = await rows(fx, (trx) => trx('inventory_recount_lines as l').join('inventory_recount_tasks as t', 't.recount_task_id', 'l.recount_task_id')
      .where({ 'l.shop_id': fx.shopId, 't.status': 'committed' }).first('l.*'));
    await rows(fx, (trx) => trx('inventory_recount_lines').insert({ shop_id: fx.shopId, recount_task_id: anchor.recount_task_id,
      lasyncro_variant_id: fx.variantId, location_code: 'A-1', expected_quantity: 10, recount_of_line_id: anchor.recount_line_id }));
    const { taskId, lineId } = await countingTask(fx);
    expect((await count(fx, taskId, lineId, 8)).status).toBe(200);
    expect((await close(fx, taskId)).body).toEqual({ finished: true });
    expect((await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first('status'))).status).toBe('manual_review');
    const accepted = await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'shrinkage' });
    expect(accepted.status).toBe(409); expect(accepted.body.code).toBe('RECOUNT_AGGREGATE_UNVERIFIED');
    await noCorrection(fx, lineId);
    expect((await review(fx, fx.owner, taskId, lineId, { decision: 'escalate' })).status).toBe(200);
    expect((await commit(fx, fx.owner, taskId)).body.corrections).toBe(0);
    await noCorrection(fx, lineId);
  });

  it('aggregate authority is re-proved at commit when history changes after acceptance', async () => {
    const fx = await fixture();
    const { taskId, lineId } = await countingTask(fx);
    await count(fx, taskId, lineId, 8); await close(fx, taskId);
    expect((await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'shrinkage' })).status).toBe(200);
    // Physical activity after observation invalidates the unchanged anchor, even if net zero.
    await movement(fx, 'manual_adjustment', 1, new Date());
    await movement(fx, 'damage', -1, new Date());
    const result = await commit(fx, fx.owner, taskId);
    expect(result.status).toBe(409);
    expect(result.body.lines).toEqual([{ recount_line_id: lineId, code: 'RECOUNT_AGGREGATE_UNVERIFIED' }]);
    await noCorrection(fx, lineId);
  });

  it.each([1, 10])('quantity entry cannot authorize correction of %i labelled units; escalation remains available', async (unitCount) => {
    const fx = await fixture();
    const { taskId, lineId } = await countingTask(fx);
    await count(fx, taskId, lineId, 8); await close(fx, taskId);
    // Accepted while aggregate-only; LSU evidence appears before commit.
    expect((await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'shrinkage' })).status).toBe(200);
    const opening = await reviewTask(fx, [{ counted_quantity: unitCount, variance: 0 }]);
    await rows(fx, async (trx) => {
      await trx('inventory_recount_tasks').where({ shop_id: fx.shopId, recount_task_id: opening.taskId }).update({ status: 'committed', purpose: 'opening_inventory', scope_location_code: 'A-1' });
      for (let seq = 1; seq <= unitCount; seq++) await trx('inventory_units').insert({
        shop_id: fx.shopId, lasyncro_unit_id: `LSU-${crypto.randomBytes(4).toString('hex')}`,
        lasyncro_variant_id: fx.variantId, recount_line_id: opening.lineIds[0], receive_sequence: seq,
        source: 'opening_inventory_reconcile', status: 'stowed', current_location_code: 'A-1', identity_unverified: false,
      });
    });
    const expected = unitCount === 10 ? 'RECOUNT_EXACT_UNIT_INVESTIGATION_REQUIRED' : 'RECOUNT_REPRESENTATION_UNCERTAIN';
    const result = await commit(fx, fx.owner, taskId);
    expect(result.status).toBe(409);
    expect(result.body.lines).toEqual([{ recount_line_id: lineId, code: expected }]);
    await noCorrection(fx, lineId);
    const refused = await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'shrinkage' });
    expect(refused.body.code).toBe(expected);
    expect((await review(fx, fx.owner, taskId, lineId, { decision: 'escalate' })).status).toBe(200);
    expect((await commit(fx, fx.owner, taskId)).body.corrections).toBe(0);
    await noCorrection(fx, lineId);
  });

  it('a stale claimant cannot save a quantity and a different tenant cannot count or review it', async () => {
    const fx = await fixture(); const other = await fixture();
    const { taskId, lineId } = await countingTask(fx);
    const reassigned = await request(app).post(`/api/v1/wms/recount-tasks/${taskId}/reassign`).set('Authorization', `Bearer ${fx.owner}`).send({ target_user_id: fx.ownerId });
    expect(reassigned.status).toBe(200);
    const stale = await count(fx, taskId, lineId, 0);
    expect(stale.status).toBe(409); expect(stale.body.code).toBe('RECOUNT_OWNERSHIP_CHANGED');
    const alien = await count(other, taskId, lineId, 0);
    expect(alien.status).toBe(404);
    expect((await reviewLines(other, other.owner, taskId)).status).toBe(404);
    await noCorrection(fx, lineId);
  });

  it.each([-1, 1.5, '0'])('rejects invalid API quantity %s without resolving the line', async (quantity) => {
    const fx = await fixture(); const { taskId, lineId } = await countingTask(fx);
    const result = await request(app).post(`/api/v1/wms/recount-tasks/${taskId}/lines/${lineId}/count`).set('Authorization', `Bearer ${fx.operator}`).send({ counted_quantity: quantity, count_method: 'bin_quantity' });
    expect(result.status).toBe(400);
    const line = await rows(fx, (trx) => trx('inventory_recount_lines').where({ shop_id: fx.shopId, recount_line_id: lineId }).first());
    expect(line.counted_quantity).toBeNull(); await noCorrection(fx, lineId);
  });

  it('a superseded contested line no longer prevents close after a clean replacement', async () => {
    const fx = await fixture();
    const { taskId, lineIds: [old] } = await reviewTask(fx, [{ counted_quantity: 10, variance: 0, window_delta: null }]);
    expect((await review(fx, fx.owner, taskId, old, { decision: 'recount' })).status).toBe(200);
    const replacement = await rows(fx, (trx) => trx('inventory_recount_lines').where({ shop_id: fx.shopId, recount_of_line_id: old }).first());
    expect((await close(fx, taskId)).body.code).toBe('RECOUNT_LINES_UNRESOLVED');
    expect((await count(fx, taskId, replacement.recount_line_id, 10)).status).toBe(200);
    const result = await close(fx, taskId);
    expect(result.status).toBe(200); expect(result.body).toEqual({ finished: true });
    expect((await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first('status'))).status).toBe('committed');
    const audit = await rows(fx, trx => trx('operator_audit_log').where({ shop_id: fx.shopId, entity_id: taskId, action_type: 'recount_close' }).first('metadata'));
    expect(audit.metadata).toMatchObject({ status: 'committed', contested: 0, unresolved: 0 });
    await noCorrection(fx, old); await noCorrection(fx, replacement.recount_line_id);
  });

  it('an escalated contested line does not block close after another line is recounted', async () => {
    const fx = await fixture();
    const { taskId, lineIds: [escalated, recounted] } = await reviewTask(fx, [
      { counted_quantity: 10, variance: 0, window_delta: null }, { counted_quantity: 10, variance: 0, window_delta: null },
    ]);
    expect((await review(fx, fx.owner, taskId, escalated, { decision: 'escalate' })).status).toBe(200);
    expect((await review(fx, fx.owner, taskId, recounted, { decision: 'recount' })).status).toBe(200);
    const replacement = await rows(fx, (trx) => trx('inventory_recount_lines').where({ shop_id: fx.shopId, recount_of_line_id: recounted }).first());
    expect((await count(fx, taskId, replacement.recount_line_id, 10)).status).toBe(200);
    expect((await close(fx, taskId)).body).toEqual({ finished: true });
    expect((await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first('status'))).status).toBe('committed');
    await noCorrection(fx, escalated); await noCorrection(fx, replacement.recount_line_id);
    expect(await rows(fx, (trx) => trx('problem_center_tasks').where({ shop_id: fx.shopId, source_exception_id: escalated }))).toHaveLength(1);
  });

  it('unresolved active lines cannot commit even with a stale variance reason', async () => {
    const fx = await fixture();
    const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{ counted_quantity: null, variance_reason: 'unknown' }]);
    const result = await commit(fx, fx.owner, taskId);
    expect(result.status).toBe(409); expect(result.body.code).toBe('RECOUNT_REVIEW_INCOMPLETE');
    await noCorrection(fx, lineId);
    expect((await rows(fx, (trx) => trx('inventory_recount_tasks').where({ shop_id: fx.shopId, recount_task_id: taskId }).first())).status).toBe('manual_review');
  });
});

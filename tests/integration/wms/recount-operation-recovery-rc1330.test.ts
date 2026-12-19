import request from 'supertest';
import crypto from 'crypto';
import { createApp } from 'api-src/bootstrap/express';
import db, { withTenant, systemTransaction, setTenantContext } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueTestToken } from '../../unit/helpers/auth';

// RC04-A fixture (inline: one self-contained file per suite, run by exact path
// through scripts/with-test-db.js only — never against a shared database).
const app = createApp();
import { recordCount, reassignRecountTask, getOperatorLines, completeOpeningInventoryBin, addOpeningInventoryRecountLine } from 'api-src/services/wms/inventoryRecount.service';
import { resolveRecountOperation, type RecountOperationRequest } from 'api-src/services/wms/recountOperationRecovery.service';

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


// AUTHORED ONLY. Requires separately authorized migration 0248 in the canonical
// disposable harness. No provider calls, migrations, or DB work at import time.
afterAll(async () => { await db.destroy(); });
const rows = <T = any>(fx: Fx, fn: (trx: any) => Promise<T>) => withTenant(fx.shopId, fn);
async function task(fx: Fx, dispatched = false) {
  const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{ counted_quantity: null, variance: null, window_delta: null, count_method: null }]);
  const generation = dispatched ? null : crypto.randomUUID();
  await rows(fx, trx => trx('inventory_recount_tasks').where({ shop_id: fx.shopId, recount_task_id: taskId }).update({ status: dispatched ? 'dispatched' : 'claimed', claimed_by: dispatched ? null : fx.operatorId, claim_generation: generation }));
  return { taskId, lineId, generation };
}
type Work = Awaited<ReturnType<typeof task>>;
function envelope(w: Work, action: RecountOperationRequest['action'] = 'count', payload?: Record<string, unknown>): RecountOperationRequest {
  return { operation_id: crypto.randomUUID(), task_id: w.taskId, action, claim_generation: w.generation,
    payload: payload ?? { line_id: w.lineId, counted_quantity: 8, count_method: 'bin_quantity', scan_count: null } };
}
const base = (b: RecountOperationRequest) => `/api/v1/wms/recount-tasks/${b.task_id}`;
const resolve = (fx: Fx, b: RecountOperationRequest, token = fx.operator) => request(app).post(`${base(b)}/operations/${b.operation_id}/resolve`).set('Authorization', `Bearer ${token}`).send(b);
const outcome = (fx: Fx, b: RecountOperationRequest, token = fx.operator) => request(app).get(`${base(b)}/operations/${b.operation_id}`).set('Authorization', `Bearer ${token}`);
function submit(fx: Fx, b: RecountOperationRequest, token = fx.operator) {
  const p = b.payload;
  const suffix = b.action === 'claim' ? '/claim' : b.action === 'finish' ? '/close' : b.action === 'finding' ? '/findings' : `/lines/${p.line_id}/${b.action}`;
  const { line_id, ...payload } = p;
  return request(app).post(`${base(b)}${suffix}`).set('Authorization', `Bearer ${token}`).send({
    ...payload, ...(b.action === 'finding' ? { recount_line_id: line_id } : {}), operation_id: b.operation_id, claim_generation: b.claim_generation,
  });
}
async function inventory(fx: Fx) {
  return rows(fx, async trx => ({
    truth: await trx('inventory_truth').where({ shop_id: fx.shopId }).orderBy('location_code').select('*'),
    movements: await trx('inventory_movements').where({ shop_id: fx.shopId }).orderBy('lasyncro_inventory_movement_id').select('*'),
    units: await trx('inventory_units').where({ shop_id: fx.shopId }).orderBy('id').select('*'),
    publication: await trx('shopify_recount_correction_syncs').where({ shop_id: fx.shopId }).select('*'),
  }));
}
function blind(value: unknown) {
  expect(JSON.stringify(value)).not.toMatch(/"(expected_quantity|variance|variances|windowDelta|window_delta)"/);
}
async function directCount(trx: any, fx: Fx, b: RecountOperationRequest) {
  return recordCount(trx, { shopId: fx.shopId, recountTaskId: b.task_id, recountLineId: String(b.payload.line_id), countedQuantity: Number(b.payload.counted_quantity), countMethod: 'bin_quantity', recovery: b, countedBy: fx.operatorId });
}
async function waiting(trx: any, blocker: number) {
  const deadline = Date.now() + 10000;
  for (;;) {
    // Refresh transaction-local statistics so newly connected contenders are visible.
    await trx.raw('SELECT pg_stat_clear_snapshot()');
    const result = await trx.raw('SELECT count(*)::int AS n FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid))', [blocker]);
    if (result.rows[0].n > 0) return;
    if (Date.now() > deadline) throw new Error('RECOUNT_REAL_OVERLAP_NOT_ESTABLISHED');
    await new Promise(done => setTimeout(done, 10));
  }
}
async function movement(fx: Fx, type: string, delta: number, occurredAt: Date) {
  await rows(fx, (trx) => trx('inventory_movements').insert({
    lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(), shop_id: fx.shopId,
    lasyncro_variant_id: fx.variantId, location_code: 'A-1', movement_type: type, quantity_delta: delta,
    reference_type: 'test_fixture', reference_id: crypto.randomUUID(), platform: 'wms', occurred_at: occurredAt,
    triggered_by: 'test_fixture',
  }));
}

describe('RC1330 ordinary Recount authoritative operation recovery (authored only)', () => {
  it.each(['claim', 'count', 'skip', 'finding', 'finish'] as const)('%s: a lost committed response is recovered by exact receipt without inventory effects', async action => {
    const fx = await fixture(); const w = await task(fx, action === 'claim');
    if (action === 'finish') expect((await submit(fx, envelope(w))).status).toBe(200);
    const payload = action === 'claim' || action === 'finish' ? {} : action === 'skip' ? { line_id: w.lineId, skip_reason: 'bin_inaccessible', notes: null } : action === 'finding' ? {
      line_id: w.lineId, client_event_id: crypto.randomUUID(), lasyncro_variant_id: fx.variantId,
      location_code: 'A-1', finding_type: 'product_defect', quantity: 1, notes: null,
    } : undefined;
    const b = envelope(w, action, payload); const before = await inventory(fx);
    expect((await submit(fx, b)).status).toBe(action === 'finding' ? 201 : 200);
    const found = await outcome(fx, b); expect(found.status).toBe(200);
    expect(found.body).toMatchObject({ status: 'recorded', request: b }); blind(found.body);
    const resolved = await resolve(fx, b); expect(resolved.status).toBe(200); expect(resolved.body).toEqual(found.body);
    expect((await submit(fx, b)).status).toBe(action === 'finding' ? 201 : 200);
    expect(await inventory(fx)).toEqual(before);
    expect(await rows(fx, trx => trx('recount_operation_receipts').where({ shop_id: fx.shopId, operation_id: b.operation_id }))).toHaveLength(1);
  });

  it.each(['matching', 'discrepant', 'skipped', 'contested'] as const)('%s finish has the same acknowledgement and receipt while management routing and audit stay accurate', async scenario => {
    const fx = await fixture();
    const skipped = scenario === 'skipped', contested = scenario === 'contested';
    const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{
      expected_quantity: scenario === 'discrepant' ? 12 : 10,
      counted_quantity: skipped ? null : 10, variance: skipped ? null : scenario === 'discrepant' ? -2 : 0,
      skip_reason: skipped ? 'bin_inaccessible' : null,
      count_method: skipped ? null : 'bin_quantity', window_delta: skipped || contested ? null : 0,
    }]);
    const generation = crypto.randomUUID();
    await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).update({ status: 'counting', claim_generation: generation }));
    const b = envelope({ taskId, lineId, generation }, 'finish', {}), before = await inventory(fx);
    const acknowledgement = { finished: true };
    const response = await submit(fx, b);
    expect(response.status).toBe(200); expect(response.body).toEqual(acknowledgement);
    const expectedStatus = scenario === 'matching' ? 'committed' : 'manual_review';
    const persisted = await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first());
    expect(persisted.status).toBe(expectedStatus); expect(persisted.counted_at).not.toBeNull();
    expect(persisted.committed_at === null).toBe(expectedStatus !== 'committed');
    // Ordinary operators must not infer the result of a completed count.
    for (const status of [undefined, 'committed', 'manual_review', 'committed,manual_review']) {
      const listing = request(app).get('/api/v1/wms/recount-tasks')
        .set('Authorization', `Bearer ${fx.operator}`);
      if (status) listing.query({ status });
      const result = await listing;
      expect(result.status).toBe(200);
      expect(result.body.tasks.some((t: any) => t.recount_task_id === taskId)).toBe(false);
    }

    const management = await request(app).get('/api/v1/wms/recount-tasks').query({ status: 'committed,manual_review' }).set('Authorization', `Bearer ${fx.owner}`);
    expect(management.status).toBe(200);
    expect(management.body.tasks.find((t: any) => t.recount_task_id === taskId)).toMatchObject({ status: expectedStatus, variance_count: scenario === 'discrepant' ? 1 : 0 });
    const receipt = await rows(fx, trx => trx('recount_operation_receipts').where({ operation_id: b.operation_id }).first());
    expect(receipt.request).toEqual(b); expect(receipt.result).toEqual(acknowledgement);
    for (const recovered of [await outcome(fx, b), await resolve(fx, b)]) {
      expect(recovered.status).toBe(200);
      expect(recovered.body).toEqual({ status: 'recorded', request: b, result: acknowledgement, operation_identity: b.operation_id, shop_id: fx.shopId, operator_id: fx.operatorId });
    }
    const replay = await submit(fx, b); expect(replay.status).toBe(200); expect(replay.body).toEqual(response.body);
    const audit = await rows(fx, trx => trx('operator_audit_log').where({ shop_id: fx.shopId, entity_id: taskId, action_type: 'recount_close' }));
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toEqual({ status: expectedStatus, unresolved: 0, skipped: skipped ? 1 : 0, contested: contested ? 1 : 0, replayed: false });
    expect(await inventory(fx)).toEqual(before);
  });

  it.each(['committed', 'manual_review'] as const)('historical %s finish evidence is projected safely without rewriting its immutable receipt', async status => {
    const fx = await fixture(), w = await task(fx), b = envelope(w, 'finish', {});
    const historicalResult = { status, unresolved: 0, skipped: 0, contested: 0 };
    await rows(fx, async trx => {
      await trx('inventory_recount_tasks').where({ recount_task_id: w.taskId }).update({ status });
      await trx('recount_operation_receipts').insert({ shop_id: fx.shopId, operator_id: fx.operatorId, operation_id: b.operation_id, recount_task_id: w.taskId, request: JSON.stringify(b), result: JSON.stringify(historicalResult) });
    });
    const before = await inventory(fx);
    for (const recovered of [await outcome(fx, b), await resolve(fx, b)]) {
      expect(recovered.status).toBe(200);
      expect(recovered.body).toEqual({ status: 'recorded', request: b, result: { finished: true }, operation_identity: b.operation_id, shop_id: fx.shopId, operator_id: fx.operatorId });
    }
    const replay = await submit(fx, b); expect(replay.status).toBe(200); expect(replay.body).toEqual({ finished: true });
    expect((await rows(fx, trx => trx('recount_operation_receipts').where({ operation_id: b.operation_id }).first())).result).toEqual(historicalResult);
    expect(await rows(fx, trx => trx('operator_audit_log').where({ entity_id: w.taskId, action_type: 'recount_close' }))).toHaveLength(0);
    expect(await inventory(fx)).toEqual(before);
  });

  it.each([
    ['owner', 'claimed'], ['owner', 'counting'], ['admin', 'claimed'], ['admin', 'counting'],
  ] as const)('%s explicitly continues a historical NULL-generation %s task through same-claimant reassignment', async (role, status) => {
    const fx = await fixture();
    const { taskId, lineIds: [historicalLine, pendingLine] } = await reviewTask(fx, [
      status === 'counting' ? { counted_quantity: 10, variance: 0 } : { counted_quantity: null, variance: null, window_delta: null, count_method: null },
      { counted_quantity: null, variance: null, window_delta: null, count_method: null },
    ]);
    const generation = crypto.randomUUID();
    await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).update({ status, claim_generation: generation }));
    const w = { taskId, lineId: pendingLine, generation };
    const finding = envelope(w, 'finding', { line_id: historicalLine, client_event_id: crypto.randomUUID(), lasyncro_variant_id: fx.variantId, location_code: 'A-1', finding_type: 'product_defect', quantity: 1, notes: 'historical observation' });
    expect((await submit(fx, finding)).status).toBe(201);
    await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).update({ claim_generation: null }));
    const historical = { ...w, generation: null };
    const linesBefore = await rows(fx, trx => trx('inventory_recount_lines').where({ recount_task_id: taskId }).orderBy('recount_line_id'));
    const findingsBefore = await rows(fx, trx => trx('inventory_recount_findings').where({ recount_task_id: taskId }).orderBy('recount_finding_id'));
    const before = await inventory(fx);
    const blocked = await submit(fx, envelope(historical));
    expect(blocked.status).toBe(409); expect(blocked.body.code).toBe('RECOUNT_OPERATION_IDENTITY_REQUIRED');
    const terminalAttempt = await resolve(fx, envelope(historical));
    expect(terminalAttempt.status).toBe(409); expect(terminalAttempt.body.code).toBe('RECOUNT_OPERATION_IDENTITY_REQUIRED');
    expect((await submit(fx, envelope({ ...w, generation: crypto.randomUUID() }))).body.code).toBe('RECOUNT_STALE_CLAIM_GENERATION');
    const path = `/api/v1/wms/recount-tasks/${taskId}/reassign`;
    const unauthorized = await request(app).post(path).set('Authorization', `Bearer ${fx.operator}`).send({ target_user_id: fx.operatorId });
    expect(unauthorized.status).toBe(403);
    expect((await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first())).claim_generation).toBeNull();
    const reassigned = await request(app).post(path).set('Authorization', `Bearer ${fx[role]}`).send({ target_user_id: fx.operatorId });
    expect(reassigned.status).toBe(200);
    expect(reassigned.body.task).toMatchObject({ status, previous_claimed_by: fx.operatorId, new_claimed_by: fx.operatorId, previous_claim_generation: null });
    const current = await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first());
    expect(current).toMatchObject({ status, claimed_by: fx.operatorId });
    expect(current.claim_generation).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(reassigned.body.task.new_claim_generation).toBe(current.claim_generation);
    expect(await rows(fx, trx => trx('inventory_recount_lines').where({ recount_task_id: taskId }).orderBy('recount_line_id'))).toEqual(linesBefore);
    expect(await rows(fx, trx => trx('inventory_recount_findings').where({ recount_task_id: taskId }).orderBy('recount_finding_id'))).toEqual(findingsBefore);
    const newOperation = envelope({ ...w, generation: current.claim_generation });
    expect((await submit(fx, newOperation)).status).toBe(200);
    expect((await outcome(fx, newOperation)).body).toMatchObject({ status: 'recorded', request: newOperation });
    expect(await rows(fx, trx => trx('inventory_recount_lines').where({ recount_line_id: historicalLine }))).toEqual(linesBefore.filter((line: any) => line.recount_line_id === historicalLine));
    expect(await rows(fx, trx => trx('inventory_recount_findings').where({ recount_task_id: taskId }).orderBy('recount_finding_id'))).toEqual(findingsBefore);
    expect(await inventory(fx)).toEqual(before);
  });

  it('GET absence stays unresolved and writes no terminal closure; POST closes idempotently before a delayed submission', async () => {
    const fx = await fixture(), w = await task(fx), b = envelope(w); const before = await inventory(fx);
    expect((await outcome(fx, b)).body.status).toBe('unresolved');
    expect(await rows(fx, trx => trx('scan_act_terminal_noncommitments').where({ operation_id: b.operation_id }))).toHaveLength(0);
    const closed = await resolve(fx, b); expect(closed.status).toBe(200); expect(closed.body.status).toBe('not_committed'); blind(closed.body);
    expect((await resolve(fx, b)).body).toEqual(closed.body);
    expect((await submit(fx, b)).body.code).toBe('SCAN_ACT_OPERATION_CLOSED');
    expect((await outcome(fx, b)).body).toEqual(closed.body);
    expect((await rows(fx, trx => trx('inventory_recount_lines').where({ recount_line_id: w.lineId }).first())).counted_at).toBeNull();
    expect(await inventory(fx)).toEqual(before);
  });

  it.each(['claim', 'skip', 'finding', 'finish'] as const)('%s: terminal closure prevents the delayed business action', async action => {
    const fx = await fixture(), w = await task(fx, action === 'claim');
    if (action === 'finish') expect((await submit(fx, envelope(w))).status).toBe(200);
    const payload = action === 'claim' || action === 'finish' ? {} : action === 'skip' ? { line_id: w.lineId, skip_reason: 'bin_not_found', notes: null } : {
      line_id: w.lineId, client_event_id: crypto.randomUUID(), lasyncro_variant_id: fx.variantId, location_code: 'A-1', finding_type: 'product_defect', quantity: 1, notes: null,
    };
    const b = envelope(w, action, payload), before = await inventory(fx);
    expect((await resolve(fx, b)).body.status).toBe('not_committed');
    expect((await submit(fx, b)).body.code).toBe('SCAN_ACT_OPERATION_CLOSED');
    expect(await rows(fx, trx => trx('recount_operation_receipts').where({ operation_id: b.operation_id }))).toHaveLength(0);
    expect(await rows(fx, trx => trx('inventory_recount_findings').where({ recount_task_id: w.taskId }))).toHaveLength(0);
    const persisted = await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: w.taskId }).first());
    expect(persisted.status).toBe(action === 'claim' ? 'dispatched' : action === 'finish' ? 'counting' : 'claimed');
    expect(await inventory(fx)).toEqual(before);
  });

  it.each(['original', 'closure'] as const)('real overlapping transactions: %s acquires the serialization boundary first', async first => {
    const fx = await fixture(), w = await task(fx), b = envelope(w); const before = await inventory(fx);
    let pending: Promise<any> | undefined;
    try {
      await rows(fx, async trx => {
        if (first === 'original') await directCount(trx, fx, b);
        else await resolveRecountOperation(trx, fx.shopId, fx.operatorId, b);
        const pid = (await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        pending = Promise.resolve(first === 'original' ? resolve(fx, b) : submit(fx, b));
        await waiting(trx, pid);
      });
      const response = await pending!;
      expect(response.status).toBe(first === 'original' ? 200 : 409);
      expect(response.body[first === 'original' ? 'status' : 'code']).toBe(first === 'original' ? 'recorded' : 'SCAN_ACT_OPERATION_CLOSED');
    } finally { if (pending) await pending; }
    expect(await inventory(fx)).toEqual(before);
  }, 30000);

  it('rolled-back original transaction leaves no receipt; terminal resolution then prevents a late retry', async () => {
    const fx = await fixture(), w = await task(fx), b = envelope(w); const before = await inventory(fx);
    await expect(rows(fx, async trx => { await directCount(trx, fx, b); throw new Error('INTENTIONAL_ORIGINAL_ROLLBACK'); })).rejects.toThrow('INTENTIONAL_ORIGINAL_ROLLBACK');
    expect((await outcome(fx, b)).body.status).toBe('unresolved');
    expect((await resolve(fx, b)).body.status).toBe('not_committed');
    expect((await submit(fx, b)).body.code).toBe('SCAN_ACT_OPERATION_CLOSED');
    expect(await inventory(fx)).toEqual(before);
  });

  it.each(['recorded', 'not_committed'] as const)('same operation cannot change request after %s', async state => {
    const fx = await fixture(), w = await task(fx), b = envelope(w);
    expect((await (state === 'recorded' ? submit(fx, b) : resolve(fx, b))).status).toBe(200);
    const changed = { ...b, payload: { ...b.payload, counted_quantity: 9 } };
    expect((await resolve(fx, changed)).body.code).toBe('SCAN_ACT_RECOVERY_REQUEST_MISMATCH');
    expect((await submit(fx, changed)).body.code).toBe('SCAN_ACT_RECOVERY_REQUEST_MISMATCH');
    const differentTask = await task(fx);
    expect((await resolve(fx, { ...b, task_id: differentTask.taskId })).body.code).toBe('SCAN_ACT_RECOVERY_REQUEST_MISMATCH');
    expect((await resolve(fx, { ...b, action: 'finish', payload: {} })).body.code).toBe('SCAN_ACT_RECOVERY_REQUEST_MISMATCH');
  });

  it('stale generation and reassignment away and back cannot count, close, skip, or report new findings', async () => {
    const fx = await fixture(), w = await task(fx);
    const stale = envelope(w);
    expect((await submit(fx, { ...stale, claim_generation: crypto.randomUUID() })).body.code).toBe('RECOUNT_STALE_CLAIM_GENERATION');
    await rows(fx, trx => reassignRecountTask(trx, fx.shopId, w.taskId, fx.ownerId, fx.ownerId));
    await rows(fx, trx => reassignRecountTask(trx, fx.shopId, w.taskId, fx.ownerId, fx.operatorId));
    for (const b of [stale, envelope(w, 'finish', {}), envelope(w, 'skip', { line_id: w.lineId, skip_reason: 'bin_not_found', notes: null }), envelope(w, 'finding', {
      line_id: w.lineId, client_event_id: crypto.randomUUID(), lasyncro_variant_id: fx.variantId, location_code: 'A-1', finding_type: 'product_defect', quantity: 1, notes: null,
    })]) {
      expect((await submit(fx, b)).body.code).toBe('RECOUNT_STALE_CLAIM_GENERATION');
      expect((await resolve(fx, b)).body.code).toBe('RECOUNT_STALE_CLAIM_GENERATION');
    }
  });

  it('allows explicit count correction while preserving history and recovery', async () => {
    const fx = await fixture(), w = await task(fx);
    const before = await inventory(fx);

    expect((await submit(fx, envelope(w))).status).toBe(200);

    const original = await rows(fx, trx =>
      trx('inventory_recount_lines')
        .where({ recount_line_id: w.lineId }).first());

    const correction = envelope(w, 'count', {
      line_id: w.lineId,
      counted_quantity: 10,
      count_method: 'bin_quantity',
      scan_count: null,
      correction: true,
    });

    const edit = (operationId: string) => request(app)
      .post(`${base(correction)}/lines/${w.lineId}/count`)
      .set('Authorization', `Bearer ${fx.operator}`)
      .send({
        operation_id: operationId,
        claim_generation: w.generation,
        counted_quantity: 10,
        count_method: 'bin_quantity',
        correction: true,
      });

    const result = await edit(correction.operation_id);
    expect(result.status).toBe(200);

    const replacement = await rows(fx, trx =>
      trx('inventory_recount_lines')
        .where({ recount_of_line_id: w.lineId }).first());

    expect(replacement.counted_quantity).toBe(10);
    expect(await rows(fx, trx =>
      trx('inventory_recount_lines')
        .where({ recount_line_id: w.lineId }).first()
    )).toEqual(original);

    expect((await edit(correction.operation_id)).body)
      .toEqual(result.body);
    expect((await outcome(fx, correction)).body.status)
      .toBe('recorded');

    expect((await edit(crypto.randomUUID())).status).toBe(409);

    expect(await rows(fx, trx =>
      trx('inventory_recount_lines')
        .where({ recount_of_line_id: w.lineId })
    )).toHaveLength(1);

    expect(await inventory(fx)).toEqual(before);
  });

  it('a delayed finish cannot close a later review counting pass, even after replacement lines resolve', async () => {
    const fx = await fixture(), w = await task(fx);
    expect((await submit(fx, envelope(w))).status).toBe(200);
    const finish = envelope(w, 'finish', {}), neverSubmitted = envelope(w, 'finish', {});
    expect((await submit(fx, finish)).body).toEqual({ finished: true });
    expect((await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: w.taskId }).first('status'))).status).toBe('manual_review');
    const review = await request(app).post(`${base(finish)}/lines/${w.lineId}/review`).set('Authorization', `Bearer ${fx.owner}`).send({ decision: 'recount' });
    expect(review.status).toBe(200);
    const current = await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: w.taskId }).first());
    expect(current.claim_generation).not.toBe(w.generation);
    const replacement = await rows(fx, trx => trx('inventory_recount_lines').where({ recount_of_line_id: w.lineId }).first());
    expect((await submit(fx, envelope({ ...w, lineId: replacement.recount_line_id, generation: current.claim_generation }))).status).toBe(200);
    expect((await submit(fx, neverSubmitted)).body.code).toBe('RECOUNT_STALE_CLAIM_GENERATION');
    expect((await resolve(fx, neverSubmitted)).body.code).toBe('RECOUNT_STALE_CLAIM_GENERATION');
    expect((await submit(fx, finish)).body).toEqual({ finished: true });
    expect((await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: w.taskId }).first())).status).toBe('counting');
  });

  it('committed own-operation evidence remains readable after reassignment away and back', async () => {
    const fx = await fixture(), w = await task(fx), b = envelope(w);
    expect((await submit(fx, b)).status).toBe(200);
    await rows(fx, trx => reassignRecountTask(trx, fx.shopId, w.taskId, fx.ownerId, fx.ownerId));
    await rows(fx, trx => reassignRecountTask(trx, fx.shopId, w.taskId, fx.ownerId, fx.operatorId));
    expect((await resolve(fx, b)).body).toMatchObject({ status: 'recorded', request: b });
    expect((await outcome(fx, b)).body.status).toBe('recorded');
  });

  describe('OC04 opening count operation evidence', () => {
    async function opening() {
      const fx = await fixture(), w = await task(fx);
      await rows(fx, trx => trx('inventory_recount_tasks').where({ recount_task_id: w.taskId }).update({ purpose: 'opening_inventory', scope_location_code: 'A-1' }));
      return { fx, w };
    }
    it('requires operation identity and preserves inventory on refusal', async () => {
      const { fx, w } = await opening(), before = await inventory(fx);
      const response = await request(app).post(`/api/v1/wms/recount-tasks/${w.taskId}/lines/${w.lineId}/count`).set('Authorization', `Bearer ${fx.operator}`).send({ counted_quantity: 2, count_method: 'unit_scan' });
      expect(response.status).toBe(409);
      expect(await inventory(fx)).toEqual(before);
      expect((await rows(fx, trx => trx('inventory_recount_lines').where({ recount_line_id: w.lineId }).first())).counted_quantity).toBeNull();
    });
    it.each([0, 2])('records %i exactly once and recovers its blind receipt without physical or publication effects', async quantity => {
      const { fx, w } = await opening(), before = await inventory(fx);
      const b = envelope(w, 'count', { line_id: w.lineId, counted_quantity: quantity, count_method: 'unit_scan', scan_count: null });
      expect((await submit(fx, b)).status).toBe(200);
      const receipt = await outcome(fx, b); expect(receipt.status).toBe(200); expect(receipt.body).toMatchObject({ status: 'recorded', request: b }); blind(receipt.body);
      expect((await resolve(fx, b)).body).toEqual(receipt.body);
      expect((await submit(fx, b)).status).toBe(200);
      expect(await rows(fx, trx => trx('recount_operation_receipts').where({ operation_id: b.operation_id }))).toHaveLength(1);
      expect(await inventory(fx)).toEqual(before);
      const mismatch = { ...b, payload: { ...b.payload, counted_quantity: 5 } };
      expect((await submit(fx, mismatch)).status).toBe(409);
      expect((await resolve(fx, mismatch)).status).toBe(409);
    });
    it.each([0, 2, 5])('a previous 5 cannot confirm a new operation submitting %i', async quantity => {
      const { fx, w } = await opening();
      const first = envelope(w, 'count', { line_id: w.lineId, counted_quantity: 5, count_method: 'unit_scan', scan_count: null });
      expect((await submit(fx, first)).status).toBe(200);
      const next = { ...first, operation_id: crypto.randomUUID(), payload: { ...first.payload, counted_quantity: quantity } };
      expect((await submit(fx, next)).status).toBe(409);
      expect((await outcome(fx, next)).body.status).toBe('unresolved');
      expect((await resolve(fx, next)).body).toMatchObject({ status: 'not_committed', request: next });
    });
    it('rejects stale reassigned work and superseded targets without a receipt', async () => {
      const { fx, w } = await opening(), b = envelope(w);
      await rows(fx, trx => reassignRecountTask(trx, fx.shopId, w.taskId, fx.ownerId, fx.ownerId));
      expect((await submit(fx, b)).status).toBe(409);
      expect((await resolve(fx, b)).status).toBe(409);
      const { fx: other, w: target } = await opening(), stale = envelope(target);
      await rows(other, trx => trx('inventory_recount_lines').insert({ shop_id: other.shopId, recount_task_id: target.taskId, lasyncro_variant_id: other.variantId, location_code: 'A-1', expected_quantity: 10, recount_of_line_id: target.lineId }));
      expect((await submit(other, stale)).status).toBe(409);
      expect((await outcome(other, stale)).body.status).toBe('unresolved');
    });
    it('does not open ordinary recovery mutations for opening claim, skip, finding or finish', async () => {
      const { fx, w } = await opening();
      expect((await resolve(fx, envelope(w, 'finish', {}))).status).toBe(404);
    });
  });

  it('finding client event idempotency survives a different operation id without duplicate business effects', async () => {
    const fx = await fixture(), w = await task(fx), b = envelope(w, 'finding', {
      line_id: w.lineId, client_event_id: crypto.randomUUID(), lasyncro_variant_id: fx.variantId, location_code: 'A-1', finding_type: 'product_defect', quantity: 1, notes: null,
    });
    const first = await submit(fx, b); expect(first.status).toBe(201);
    const again = await submit(fx, { ...b, operation_id: crypto.randomUUID() }); expect(again.status).toBe(201);
    expect(again.body.finding.recount_finding_id).toBe(first.body.finding.recount_finding_id);
    expect((await submit(fx, { ...b, operation_id: crypto.randomUUID(), payload: { ...b.payload, quantity: 2 } })).status).toBe(409);
    expect(await rows(fx, trx => trx('inventory_recount_findings').where({ client_event_id: b.payload.client_event_id }))).toHaveLength(1);
  });

  it('tenant, actor and revoked membership isolation; own recovery grants no new action permission', async () => {
    const fx = await fixture(), alien = await fixture(), w = await task(fx), b = envelope(w);
    expect((await submit(fx, b)).status).toBe(200);
    expect((await outcome(fx, b, fx.owner)).body.status).toBe('unresolved');
    expect((await outcome(alien, b)).body.status).toBe('unresolved');
    expect((await resolve(alien, b)).status).toBe(404);
    expect((await resolve(fx, b, fx.owner)).status).toBe(409);
    await rows(fx, trx => trx('shop_role_permissions').insert({ shop_id: fx.shopId, action: 'wms:recount:count', role: 'operator', granted: false }).onConflict(['shop_id', 'action', 'role']).merge({ granted: false }));
    expect((await resolve(fx, b)).body.status).toBe('recorded');
    const newOp = envelope(w);
    await expect(rows(fx, trx => directCount(trx, fx, newOp))).rejects.toMatchObject({ errorCode: 'RECOUNT_ACTION_FORBIDDEN' });
    await rows(fx, trx => trx('shop_memberships').where({ shop_id: fx.shopId, user_id: fx.operatorId }).update({ revoked_at: new Date() }));
    expect((await outcome(fx, b)).status).toBe(403);
    expect((await resolve(fx, b)).status).toBe(403);
  });

  it('receipt is immutable, tenant scoped and restricted to SELECT/INSERT for sf_app', async () => {
    const fx = await fixture(), alien = await fixture(), w = await task(fx), b = envelope(w);
    expect((await submit(fx, b)).status).toBe(200);
    const table = 'recount_operation_receipts';
    expect(await rows(alien, trx => trx(table).where({ shop_id: fx.shopId }))).toHaveLength(0);
    await expect(rows(fx, trx => trx(table).where({ operation_id: b.operation_id }).update({ result: '{}' }))).rejects.toThrow();
    await expect(rows(fx, trx => trx(table).where({ operation_id: b.operation_id }).del())).rejects.toThrow();
    const grants = await rows(fx, trx => trx.raw("SELECT has_table_privilege(current_user, ?, 'SELECT') AS sel, has_table_privilege(current_user, ?, 'INSERT') AS ins, has_table_privilege(current_user, ?, 'UPDATE') AS upd, has_table_privilege(current_user, ?, 'DELETE') AS del", [table, table, table, table]));
    expect(grants.rows[0]).toEqual({ sel: true, ins: true, upd: false, del: false });
    const policy = await rows(fx, trx => trx.raw('SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = ?::regclass', [table]));
    expect(policy.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const trigger = await rows(fx, trx => trx.raw("SELECT pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgrelid = ?::regclass AND tgname = 'recount_operation_receipt_immutable'", [table]));
    expect(trigger.rows[0].definition).toContain('BEFORE DELETE OR UPDATE');
    const alienTask = await task(alien);
    const alienRequest = { ...b, operation_id: crypto.randomUUID(), task_id: alienTask.taskId };
    await expect(rows(fx, trx => trx(table).insert({ shop_id: fx.shopId, operator_id: fx.operatorId, operation_id: alienRequest.operation_id, recount_task_id: alienTask.taskId, request: JSON.stringify(alienRequest), result: '{}' }))).rejects.toThrow();
  });

  it('legacy ordinary submission cannot bypass identity protection; count/skip remain write-once', async () => {
    const fx = await fixture(), w = await task(fx), b = envelope(w);
    const legacy = await request(app).post(`${base(b)}/lines/${w.lineId}/count`).set('Authorization', `Bearer ${fx.operator}`).send({ counted_quantity: 8, count_method: 'bin_quantity' });
    expect(legacy.status).toBe(409); expect(legacy.body.code).toBe('RECOUNT_OPERATION_IDENTITY_REQUIRED');
    expect((await submit(fx, b)).status).toBe(200);
    expect((await submit(fx, envelope(w))).body.code).toBe('RECOUNT_LINE_ALREADY_RESOLVED');
    expect((await submit(fx, envelope(w, 'skip', { line_id: w.lineId, skip_reason: 'bin_not_found', notes: null }))).body.code).toBe('RECOUNT_LINE_ALREADY_RESOLVED');
  });

  it('reservation activity does not contest a physical count', async () => {
    const fx = await fixture(), w = await task(fx);
    await movement(fx, 'reservation_hold', 2, new Date(Date.now() - 30_000));
    const count = envelope(w, 'count', {
      line_id: w.lineId, counted_quantity: 10, count_method: 'bin_quantity', scan_count: null,
    });
    expect((await submit(fx, count)).status).toBe(200);
    expect((await submit(fx, envelope(w, 'finish', {}))).status).toBe(200);
    const line = await rows(fx, (trx) => trx('inventory_recount_lines').where({ recount_line_id: w.lineId }).first());
    expect(Number(line.variance)).toBe(0);
    expect(Number(line.window_delta)).toBe(0);
    expect((await rows(fx, (trx) => trx('inventory_recount_tasks').where({ recount_task_id: w.taskId }).first('status'))).status).toBe('committed');
  });

  it('offsetting physical movements contest a count despite zero net quantity', async () => {
    const fx = await fixture(), w = await task(fx);
    await movement(fx, 'pick_removal', -1, new Date(Date.now() - 30_000));
    await movement(fx, 'inbound_purchase', 1, new Date(Date.now() - 20_000));
    const count = envelope(w, 'count', {
      line_id: w.lineId, counted_quantity: 10, count_method: 'bin_quantity', scan_count: null,
    });
    expect((await submit(fx, count)).status).toBe(200);
    expect((await submit(fx, envelope(w, 'finish', {}))).status).toBe(200);
    expect((await rows(fx, (trx) => trx('inventory_recount_tasks').where({ recount_task_id: w.taskId }).first('status'))).status).toBe('manual_review');
    const review = await request(app).get(`/api/v1/wms/recount-tasks/${w.taskId}/review-lines`).set('Authorization', `Bearer ${fx.owner}`);
    expect(review.status).toBe(200);
    expect(review.body.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({
        window_delta: 0, contested: true, window_state: 'physical_activity', window_movement_count: 2,
      }),
    ]));
  });
});


describe('OC02 opening saved quantity corrections',()=>{
 async function opening() {
  const fx=await fixture(),w=await task(fx);
  await rows(fx,async trx=>{
   // A fresh empty opening bin: retain the ordinary fixture's physical A-1 history.
   await trx('warehouse_locations').insert({shop_id:fx.shopId,warehouse_id:fx.warehouseId,location_code:'OC02',type:'bin',parent_location_code:`WH-${fx.shopId}-ROOT`,active:true,zone_type:'pick'});
   await trx('inventory_recount_tasks').where({recount_task_id:w.taskId}).update({purpose:'opening_inventory',scope_location_code:'OC02'});
   await trx('inventory_recount_lines').where({recount_line_id:w.lineId}).update({location_code:'OC02'});
  });
  expect((await submit(fx,envelope(w,'count',{line_id:w.lineId,counted_quantity:5,count_method:'bin_quantity',scan_count:null}))).status).toBe(200);
  return {fx,w};
 }
 const correction=(w:Work,quantity:number,lineId=w.lineId)=>envelope(w,'count',{line_id:lineId,counted_quantity:quantity,count_method:'bin_quantity',scan_count:null,correction:true});
 async function correct(trx:any,fx:Fx,b:RecountOperationRequest) {
  return recordCount(trx,{shopId:fx.shopId,recountTaskId:b.task_id,recountLineId:String(b.payload.line_id),countedQuantity:Number(b.payload.counted_quantity),countMethod:'bin_quantity',countedBy:fx.operatorId,recovery:b,correction:true});
 }
 it.each([0,3])('replaces five with %i, preserves lineage and settles only the latest observation',async quantity=>{
  const {fx,w}=await opening(),before=await inventory(fx);
  const original=await rows(fx,trx=>trx('inventory_recount_lines').where({recount_line_id:w.lineId}).first());
  const b=correction(w,2),first=await submit(fx,b);expect(first.status).toBe(200);blind(first.body);
  const middle=await rows(fx,trx=>trx('inventory_recount_lines').where({recount_line_id:first.body.replacement_line_id}).first());
  const c=correction(w,quantity,first.body.replacement_line_id),last=await submit(fx,c);expect(last.status).toBe(200);
  expect((await submit(fx,c)).body).toEqual(last.body);expect((await outcome(fx,c)).body).toMatchObject({status:'recorded',request:c,result:last.body});
  expect(await rows(fx,trx=>trx('inventory_recount_lines').where({recount_line_id:w.lineId}).first())).toEqual(original);
  expect(await rows(fx,trx=>trx('inventory_recount_lines').where({recount_line_id:middle.recount_line_id}).first())).toEqual(middle);
  const active=await rows(fx,trx=>getOperatorLines(trx,fx.shopId,w.taskId));blind(active);expect(active).toHaveLength(1);expect(active[0]).toMatchObject({recount_line_id:last.body.replacement_line_id,counted_quantity:quantity,recount_of_line_id:middle.recount_line_id});
  expect(await inventory(fx)).toEqual(before);
  const stale=await submit(fx,correction(w,9));expect(stale.status).toBe(409);
  const settled=await rows(fx,trx=>completeOpeningForTest(trx,fx.shopId,w.taskId,fx.operatorId));expect(settled.status).toBe('committed');expect(settled.units).toBe(quantity);
  const physical=await inventory(fx);const newMovements=physical.movements.filter((m:any)=>m.location_code==='OC02');
  expect(newMovements.reduce((sum:number,m:any)=>sum+Number(m.quantity_delta),0)).toBe(quantity);
  expect(newMovements.every((m:any)=>m.reference_id===last.body.replacement_line_id)).toBe(true);
  expect(physical.units.filter((u:any)=>u.recount_line_id===last.body.replacement_line_id)).toHaveLength(quantity);
  expect(physical.publication).toEqual(before.publication);
  expect((await submit(fx,correction(w,8,last.body.replacement_line_id))).status).toBe(409);
  expect((await submit(fx,c)).body).toEqual(last.body);expect(await inventory(fx)).toEqual(physical);
 });
 it('rescanning a corrected product resolves to the effective observation without new lines or stock',async()=>{
  const {fx,w}=await opening(),before=await inventory(fx);
  const root=await rows(fx,trx=>trx('inventory_recount_lines').where({recount_line_id:w.lineId}).first());
  const discover=()=>rows(fx,trx=>addOpeningInventoryRecountLine(trx,{shopId:fx.shopId,recountTaskId:w.taskId,lasyncroVariantId:root.lasyncro_variant_id,addedBy:fx.operatorId}));
  const first=await submit(fx,correction(w,2));expect(first.status).toBe(200);
  const again=await discover();expect(again.recount_line_id).toBe(first.body.replacement_line_id);
  const second=await submit(fx,correction(w,0,again.recount_line_id));expect(second.status).toBe(200);
  expect((await discover()).recount_line_id).toBe(second.body.replacement_line_id);
  expect(await rows(fx,trx=>trx('inventory_recount_lines').where({recount_task_id:w.taskId}))).toHaveLength(3);
  const active=await rows(fx,trx=>getOperatorLines(trx,fx.shopId,w.taskId));expect(active).toHaveLength(1);
  expect(active[0]).toMatchObject({recount_line_id:second.body.replacement_line_id,counted_quantity:0});
  expect(await inventory(fx)).toEqual(before);
  // Using the superseded identity after rediscovery is refused.
  expect((await submit(fx,correction(w,4,again.recount_line_id))).status).toBe(409);
  const settled=await rows(fx,trx=>completeOpeningForTest(trx,fx.shopId,w.taskId,fx.operatorId));
  expect(settled.status).toBe('committed');expect(settled.units).toBe(0);
  const after=await inventory(fx);
  expect(after.movements.filter((m:any)=>m.location_code==='OC02')).toHaveLength(0);
  expect(after.units.filter((u:any)=>u.current_location_code==='OC02')).toHaveLength(0);
  expect(after.publication).toEqual(before.publication);
 });
 it('rejects unauthorized, stale-generation, malformed and cross-tenant corrections without changes',async()=>{
  const {fx,w}=await opening(),before=await inventory(fx),b=correction(w,0),alien=await fixture();
  expect((await submit(fx,b,fx.admin)).status).toBe(409);
  expect((await submit(fx,{...b,claim_generation:crypto.randomUUID()})).status).toBe(409);
  // Tenant-hidden controller contract: a foreign operator cannot learn the task exists.
  expect((await submit(fx,b,alien.operator)).status).toBe(404);
  for(const quantity of [-1,1.5])expect((await submit(fx,correction(w,quantity))).status).toBe(400);
  expect(await rows(fx,trx=>trx('inventory_recount_lines').where({recount_task_id:w.taskId}))).toHaveLength(1);expect(await inventory(fx)).toEqual(before);
 });
 it('serializes genuinely overlapping corrections: one replacement wins and the stale writer refuses',async()=>{
  const {fx,w}=await opening(),before=await inventory(fx),b=correction(w,2);let pending:Promise<any>|undefined;
  try{
   await rows(fx,async trx=>{
    await correct(trx,fx,b);const pid=(await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    pending=Promise.resolve(submit(fx,correction(w,9)));await waiting(trx,pid);
   });
   expect((await pending!).status).toBe(409);
  }finally{if(pending)await pending;}
  expect(await rows(fx,trx=>trx('inventory_recount_lines').where({recount_task_id:w.taskId,recount_of_line_id:w.lineId}))).toHaveLength(1);expect(await inventory(fx)).toEqual(before);
 }, 30000);
 it.each(['correction','settlement'])('real overlapping %s wins the correction/settlement boundary safely',async first=>{
  const {fx,w}=await opening(),b=correction(w,2);let pending:Promise<any>|undefined;
  try{
   await rows(fx,async trx=>{
    if(first==='correction')await correct(trx,fx,b);else await completeOpeningForTest(trx,fx.shopId,w.taskId,fx.operatorId);
    const pid=(await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    pending=first==='correction'?rows(fx,trx=>completeOpeningForTest(trx,fx.shopId,w.taskId,fx.operatorId)):Promise.resolve(submit(fx,b));await waiting(trx,pid);
   });
   const result=await pending!;expect(result.status).toBe(first==='correction'?'committed':409);
  }finally{if(pending)await pending;}
  const state=await inventory(fx),expected=first==='correction'?2:5;
  expect(state.movements.filter((m:any)=>m.location_code==='OC02').reduce((n:number,m:any)=>n+Number(m.quantity_delta),0)).toBe(expected);
  expect(state.units.filter((u:any)=>u.current_location_code==='OC02')).toHaveLength(expected);
 }, 30000);
});

// Existing settlement contracts exercise the current claim generation.
async function completeOpeningForTest(trx: any, shopId: number, taskId: string, userId: number) {
  const task = await trx('inventory_recount_tasks').where({ shop_id: shopId, recount_task_id: taskId }).first('claim_generation');
  return completeOpeningInventoryBin(trx, shopId, taskId, userId, task?.claim_generation ?? '00000000-0000-4000-8000-000000000000');
}

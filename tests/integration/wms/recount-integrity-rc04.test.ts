import request from 'supertest';
import crypto from 'crypto';
import { createApp } from 'api-src/bootstrap/express';
import db, { withTenant, systemTransaction, setTenantContext, systemQuery } from '@lasyncro/backend-core/db.js';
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

// SF-SCAN-ACT-01 RC04-A I1/I3 — physical window, representation, workflow
// custody, competing corrections, protected bins and concurrent commits.
// AUTHORED, NOT EXECUTED in RC04-A (no authorized disposable database).

async function countingTask(fx: Fx): Promise<{ taskId: string; lineId: string; start: Date }> {
  const start = new Date(Date.now() - 60_000);
  const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{ counted_quantity: null, variance: null, window_delta: null, window_from: start, count_method: null }]);
  await rows(fx, (trx) => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).update({ status: 'claimed' }));
  return { taskId, lineId, start };
}
const count = (fx: Fx, taskId: string, lineId: string, quantity: number, method = 'bin_quantity') =>
  request(app).post(`/api/v1/wms/recount-tasks/${taskId}/lines/${lineId}/count`).set('Authorization', `Bearer ${fx.operator}`)
    .send({ counted_quantity: quantity, count_method: method });
const close = (fx: Fx, taskId: string) =>
  request(app).post(`/api/v1/wms/recount-tasks/${taskId}/close`).set('Authorization', `Bearer ${fx.operator}`).send({});

describe('RC04-I1 physical movement window (F23)', () => {
  it('a reservation during the count is not physical: clean count commits', async () => {
    const fx = await fixture();
    const { taskId, lineId, start } = await countingTask(fx);
    await movement(fx, 'reservation_hold', 2, new Date(start.getTime() + 100));
    expect((await count(fx, taskId, lineId, 10)).status).toBe(200);
    const closed = await close(fx, taskId);
    expect(closed.status).toBe(200);
    const line = await rows(fx, (trx) => trx('inventory_recount_lines').where({ recount_line_id: lineId }).first());
    expect(Number(line.variance)).toBe(0);
    expect(Number(line.window_delta)).toBe(0);
    expect((await rows(fx, (trx) => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first('status'))).status).toBe('committed');
  });

  it('offsetting physical legs net to zero but still contest the count', async () => {
    const fx = await fixture();
    const { taskId, lineId, start } = await countingTask(fx);
    await movement(fx, 'pick_removal', -1, new Date(start.getTime() + 100));
    await movement(fx, 'inbound_purchase', 1, new Date(start.getTime() + 200));
    expect((await count(fx, taskId, lineId, 10)).status).toBe(200);
    await close(fx, taskId);
    expect((await rows(fx, (trx) => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first('status'))).status).toBe('manual_review');
    const [line] = (await reviewLines(fx, fx.owner, taskId)).body.lines;
    expect(line).toMatchObject({ window_delta: 0, contested: true, window_state: 'physical_activity', window_movement_count: 2 });
  });

  it('a count recorded under the old window semantics is never clean (C4)', async () => {
    const fx = await fixture();
    const { taskId } = await reviewTask(fx, [
      { counted_quantity: 10, variance: -2, window_delta: 2 },
      { counted_quantity: 10, variance: 0, window_delta: null },
    ]);
    const lines = (await reviewLines(fx, fx.owner, taskId)).body.lines;
    expect(lines.map((l: any) => l.window_state).sort()).toEqual(['legacy_window_mismatch', 'window_unverified']);
    expect(lines.every((l: any) => l.contested && l.requires_disposition)).toBe(true);
  });
});

describe('RC04-I3 representation (OD2)', () => {
  it('scan-tallied stock without positive aggregate proof is not corrected directly', async () => {
    const fx = await fixture();
    const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{ count_method: 'unit_scan' }]);
    const res = await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'shrinkage' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RECOUNT_AGGREGATE_UNVERIFIED');
  });

  it('labelled stock requires exact-unit investigation', async () => {
    const fx = await fixture();
    const opening = await reviewTask(fx, [{ counted_quantity: 2, variance: 0 }]);
    await rows(fx, async (trx) => {
      await trx('inventory_recount_tasks').where({ recount_task_id: opening.taskId }).update({ status: 'committed', purpose: 'opening_inventory', scope_location_code: 'A-1' });
      for (let seq = 1; seq <= 10; seq++) {
        await trx('inventory_units').insert({
          shop_id: fx.shopId, lasyncro_unit_id: `LSU-${crypto.randomBytes(4).toString('hex')}`, lasyncro_variant_id: fx.variantId,
          recount_line_id: opening.lineIds[0], receive_sequence: seq, source: 'opening_inventory_reconcile',
          status: 'stowed', current_location_code: 'A-1', identity_unverified: false,
        });
      }
    });
    const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{}]);
    const res = await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'shrinkage' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RECOUNT_EXACT_UNIT_INVESTIGATION_REQUIRED');
  });

  it('positively verified aggregate stock corrects directly', async () => {
    const fx = await fixture();
    const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{}]);
    expect((await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'shrinkage' })).status).toBe(200);
    const res = await commit(fx, fx.owner, taskId);
    expect(res.status).toBe(200);
    const truth = await rows(fx, (trx) => trx('inventory_truth').where({ shop_id: fx.shopId, location_code: 'A-1' }).first('on_hand_quantity'));
    expect(Number(truth.on_hand_quantity)).toBe(8);
  });
});

describe('RC04-I3 workflow custody revalidated at commit (OD3)', () => {
  async function accepted(fx: Fx) {
    const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{}]);
    expect((await review(fx, fx.owner, taskId, lineId, { decision: 'accept', variance_reason: 'shrinkage' })).status).toBe(200);
    return { taskId, lineId };
  }

  it.each([
    ['stow', 'RECOUNT_CUSTODY_ACTIVE_STOW', (fx: Fx) => rows(fx, (trx) => trx('stow_tasks').insert({ shop_id: fx.shopId, lasyncro_variant_id: fx.variantId, quantity: 1, location_code: 'A-1', status: 'pending', trigger: 'inbound_stock' }))],
    ['pick', 'RECOUNT_CUSTODY_ACTIVE_PICK', (fx: Fx) => rows(fx, async (trx) => { await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`); await trx('inventory_truth').where({ shop_id: fx.shopId, location_code: 'A-1' }).update({ reserved_quantity: 2, available_quantity: 8 }); })],
    ['problem', 'RECOUNT_CUSTODY_ACTIVE_PROBLEM', (fx: Fx) => rows(fx, (trx) => trx('problem_center_tasks').insert({ shop_id: fx.shopId, status: 'open', source: 'stow', lasyncro_variant_id: fx.variantId, quantity: 1, exception_type: 'damaged' }))],
  ])('%s custody refuses the whole commit with no write', async (_name, code, arrange) => {
    const fx = await fixture();
    const { taskId, lineId } = await accepted(fx);
    await arrange(fx);
    const res = await commit(fx, fx.owner, taskId);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RECOUNT_COMMIT_REFUSED');
    expect(res.body.lines).toEqual([{ recount_line_id: lineId, code }]);
    expect(await rows(fx, (trx) => trx('inventory_movements').where({ shop_id: fx.shopId, movement_type: 'reconciliation_correction' }))).toHaveLength(0);
  });

  it('a second count of the same bin cannot correct it again (F25)', async () => {
    const fx = await fixture();
    const a = await accepted(fx);
    const b = await accepted(fx);
    expect((await commit(fx, fx.owner, a.taskId)).status).toBe(200);
    const second = await commit(fx, fx.owner, b.taskId);
    expect(second.status).toBe(409);
    expect(second.body.lines).toEqual([{ recount_line_id: b.lineId, code: 'RECOUNT_COMPETING_CORRECTION' }]);
  });

  it('protected bins stay refused (B-S1 regression)', async () => {
    const fx = await fixture();
    const { taskId, lineIds: [lineId] } = await reviewTask(fx, [{ location_code: 'PB-1' }]);
    await rows(fx, (trx) => trx('inventory_recount_lines').where({ recount_line_id: lineId }).update({ variance_reason: 'shrinkage' }));
    const res = await commit(fx, fx.owner, taskId);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RECOUNT_LOCATION_PROTECTED');
  });

  it('two concurrent commits write one correction; one of them replays', async () => {
    const fx = await fixture();
    const { taskId } = await accepted(fx);
    const [x, y] = await Promise.all([commit(fx, fx.owner, taskId), commit(fx, fx.admin, taskId)]);
    expect([x.status, y.status]).toEqual([200, 200]);
    expect([x.body.replayed, y.body.replayed].filter(Boolean)).toHaveLength(1);
    expect(await rows(fx, (trx) => trx('inventory_movements').where({ shop_id: fx.shopId, movement_type: 'reconciliation_correction' }))).toHaveLength(1);
  });

  async function c6State(fx:Fx,t:any){const state:Record<string,any[]>={};for(const table of ['inventory_truth','inventory_units','inventory_movements','inventory_recount_tasks','inventory_recount_lines','shopify_recount_correction_syncs','stow_tasks','problem_center_tasks','operator_audit_log','shop_snapshot_jobs'])state[table]=await t(table).where({shop_id:fx.shopId}).orderByRaw('to_jsonb(??)::text',[table]);return state;}
  async function c6Wait(holderPid:number,pid:number){const deadline=Date.now()+10000;for(;;){const r=await systemQuery(db.raw(`SELECT a.pid,a.usename,a.state,a.xact_start,a.wait_event_type,a.wait_event,pg_blocking_pids(a.pid) AS blockers,r.rolsuper,r.rolbypassrls FROM pg_stat_activity a JOIN pg_roles r ON r.rolname=a.usename WHERE a.pid=?`,[pid]));const a=r.rows[0];if(a?.blockers.includes(holderPid)){expect(a).toMatchObject({usename:'sf_app',state:'active',wait_event_type:'Lock',rolsuper:false,rolbypassrls:false});expect(pid).not.toBe(holderPid);console.log('C6_RECOUNT_OVERLAP',JSON.stringify({holderPid,...a}));return;}if(Date.now()>deadline)throw new Error('C6_RECOUNT_OVERLAP_NOT_ESTABLISHED');await new Promise(r=>setTimeout(r,10));}}
  it('C6 different-task commits serialize and the loser has no correction or intent',async()=>{
    const fx=await fixture(),a=await accepted(fx),b=await accepted(fx);const {commitRecount}=await import('api-src/services/wms/inventoryRecount.service');const holder=await db.transaction(),contender=await db.transaction();
    try{
      for(const t of [holder,contender])await setTenantContext(t,fx.shopId);
      const holderPid=Number((await holder.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid),pid=Number((await contender.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      await commitRecount(holder,fx.shopId,a.taskId,fx.ownerId);
      const attempt=commitRecount(contender,fx.shopId,b.taskId,fx.ownerId).then(value=>({ok:true,value}),error=>({ok:false,error}));await c6Wait(holderPid,pid);const expected=await c6State(fx,holder);await holder.commit();expect(await attempt).toMatchObject({ok:false,error:{code:'RECOUNT_COMMIT_REFUSED',lines:[{recount_line_id:b.lineId,code:'RECOUNT_COMPETING_CORRECTION'}]}});await contender.rollback();
      const after=await withTenant(fx.shopId,t=>c6State(fx,t));expect(after).toEqual(expected);expect(after.inventory_movements.filter(r=>r.movement_type==='reconciliation_correction')).toHaveLength(1);expect(after.shopify_recount_correction_syncs).toHaveLength(1);expect(after.shopify_recount_correction_syncs[0].recount_line_id).toBe(a.lineId);expect(Number(after.inventory_truth[0].on_hand_quantity)).toBe(8);
    }finally{if(!holder.isCompleted())await holder.rollback();if(!contender.isCompleted())await contender.rollback();}
  });
  it.each(['physical-window','stow','pick','problem'] as const)('C6 recount revalidates %s writer committed during observed overlap',async mode=>{
    const fx=await fixture(),a=await accepted(fx);const {commitRecount}=await import('api-src/services/wms/inventoryRecount.service');const holder=await db.transaction(),contender=await db.transaction();
    try{
      for(const t of [holder,contender])await setTenantContext(t,fx.shopId);
      const holderPid=Number((await holder.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid),pid=Number((await contender.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);await holder.raw('SELECT pg_advisory_xact_lock(1305,?)',[fx.shopId]);
      const attempt=commitRecount(contender,fx.shopId,a.taskId,fx.ownerId).then(value=>({ok:true,value}),error=>({ok:false,error}));await c6Wait(holderPid,pid);
      if(mode==='physical-window'){for(const [movement_type,quantity_delta] of [['manual_adjustment',1],['damage',-1]] as const)await holder('inventory_movements').insert({shop_id:fx.shopId,lasyncro_variant_id:fx.variantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),location_code:'A-1',movement_type,quantity_delta,reference_type:'test_fixture',reference_id:crypto.randomUUID(),triggered_by:'test_fixture',platform:'wms',occurred_at:new Date()});}
      else if(mode==='stow')await holder('stow_tasks').insert({shop_id:fx.shopId,lasyncro_variant_id:fx.variantId,quantity:1,location_code:'A-1',status:'pending',trigger:'inbound_stock'});
      else if(mode==='pick'){await holder.raw(`SET LOCAL "synchroflow.projection"='true'`);await holder('inventory_truth').where({shop_id:fx.shopId,lasyncro_variant_id:fx.variantId,location_code:'A-1'}).update({reserved_quantity:2,available_quantity:8});}
      else await holder('problem_center_tasks').insert({shop_id:fx.shopId,lasyncro_variant_id:fx.variantId,status:'open',source:'stow',quantity:1,exception_type:'damaged'});
      const expected=await c6State(fx,holder);await holder.commit();const code={'physical-window':'RECOUNT_AGGREGATE_UNVERIFIED',stow:'RECOUNT_CUSTODY_ACTIVE_STOW',pick:'RECOUNT_CUSTODY_ACTIVE_PICK',problem:'RECOUNT_CUSTODY_ACTIVE_PROBLEM'}[mode];expect(await attempt).toMatchObject({ok:false,error:{code:'RECOUNT_COMMIT_REFUSED',lines:[{recount_line_id:a.lineId,code}]}});await contender.rollback();const after=await withTenant(fx.shopId,t=>c6State(fx,t));expect(after).toEqual(expected);expect(after.inventory_movements.filter(r=>r.movement_type==='reconciliation_correction')).toHaveLength(0);expect(after.shopify_recount_correction_syncs).toHaveLength(0);
    }finally{if(!holder.isCompleted())await holder.rollback();if(!contender.isCompleted())await contender.rollback();}
  });
  it('C6 an actual Receive-insert variant FK fence causes NOWAIT refusal with no correction',async()=>{
    const fx=await fixture(),a=await accepted(fx);const {commitRecount}=await import('api-src/services/wms/inventoryRecount.service');
    // Use the accepted Receive issuance fixture: inventory_units has the real variant FK; stow_tasks does not.
    const receiveLine=await rows(fx,async(trx:any)=>{
      const [supplier]=await trx('suppliers').insert({shop_id:fx.shopId,name:'C6 Receive FK',active:true}).returning('id');
      const [po]=await trx('purchase_orders').insert({shop_id:fx.shopId,supplier_id:supplier.id,status:'shipped'}).returning('id');
      const [line]=await trx('purchase_order_line_items').insert({shop_id:fx.shopId,po_id:po.id,lasyncro_variant_id:fx.variantId,description:'C6 Receive FK',quantity_ordered:1,quantity_received:0}).returning('id');
      const [job]=await trx('receive_jobs').insert({shop_id:fx.shopId,po_id:po.id,status:'pending',total_variants:1,total_units:1}).returning('receive_job_id');
      const [r]=await trx('receive_job_lines').insert({shop_id:fx.shopId,receive_job_id:job.receive_job_id,po_line_item_id:line.id,lasyncro_variant_id:fx.variantId,quantity_expected:1,quantity_accepted:0,inspection_complete:false}).returning('receive_job_line_id');return r.receive_job_line_id as string;
    });
    const {batchConfirmUnits}=await import('api-src/services/wms/inventoryUnit.service');const holder=await db.transaction(),contender=await db.transaction();let sawNoWait=false;
    const observe=(q:{sql:string;bindings?:unknown[]})=>{if(q.sql.includes('for update nowait')&&q.bindings?.includes(fx.variantId))sawNoWait=true;};
    try{
      for(const t of [holder,contender])await setTenantContext(t,fx.shopId);
      const holderPid=Number((await holder.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid),pid=Number((await contender.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);expect(pid).not.toBe(holderPid);
      expect(await batchConfirmUnits(holder,{shopId:fx.shopId,receiveJobLineId:receiveLine,lasyncroVariantId:fx.variantId,quantity:1,createdBy:fx.ownerId})).toHaveLength(1);
      const parentLocks=(await systemQuery(db.raw("SELECT relation::regclass::text AS relation,mode,granted FROM pg_locks WHERE pid=? AND relation='variants'::regclass",[holderPid]))).rows;expect(parentLocks).toEqual(expect.arrayContaining([{relation:'variants',mode:'RowShareLock',granted:true}]));
      const live=await systemQuery(db.raw(`SELECT a.pid,a.usename,a.state,a.xact_start,r.rolsuper,r.rolbypassrls FROM pg_stat_activity a JOIN pg_roles r ON r.rolname=a.usename WHERE a.pid=?`,[holderPid]));expect(live.rows[0]).toMatchObject({usename:'sf_app',state:'idle in transaction',rolsuper:false,rolbypassrls:false});expect(live.rows[0].xact_start).not.toBeNull();console.log('C6_VARIANT_FK_FENCE',JSON.stringify({holder:live.rows[0],contender:pid,locks:(await systemQuery(db.raw("SELECT relation::regclass::text AS relation,mode,granted FROM pg_locks WHERE pid=? AND relation='variants'::regclass",[holderPid]))).rows}));
      db.on('query',observe);await expect(commitRecount(contender,fx.shopId,a.taskId,fx.ownerId)).rejects.toMatchObject({code:'RECOUNT_CUSTODY_BUSY'});expect(sawNoWait).toBe(true);await contender.rollback();const expected=await c6State(fx,holder);await holder.commit();expect(await withTenant(fx.shopId,t=>c6State(fx,t))).toEqual(expected);expect(expected.inventory_movements.filter(r=>r.movement_type==='reconciliation_correction')).toHaveLength(0);expect(expected.shopify_recount_correction_syncs).toHaveLength(0);
    }finally{db.removeListener('query',observe);if(!holder.isCompleted())await holder.rollback();if(!contender.isCompleted())await contender.rollback();}
  });

  it('C6 destination-less Stow activation during a truth wait refuses recount correction',async()=>{
    const fx=await fixture(),a=await accepted(fx);const {commitRecount}=await import('api-src/services/wms/inventoryRecount.service');const {createStowTask}=await import('api-src/services/wms/stow.service');const holder=await db.transaction(),contender=await db.transaction();
    try{
      for(const t of [holder,contender])await setTenantContext(t,fx.shopId);
      const holderPid=Number((await holder.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid),pid=Number((await contender.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);await holder('inventory_truth').where({shop_id:fx.shopId,lasyncro_variant_id:fx.variantId,location_code:'A-1'}).forUpdate().first();
      const attempt=commitRecount(contender,fx.shopId,a.taskId,fx.ownerId).then(value=>({ok:true,value}),error=>({ok:false,error}));await c6Wait(holderPid,pid);
      const writer=await withTenant(fx.shopId,async trx=>{const identity=(await trx.raw('SELECT session_user,current_user,pg_backend_pid() AS pid')).rows[0];const task=await createStowTask(trx,{shopId:fx.shopId,lasyncroVariantId:fx.variantId,quantity:1,trigger:'return_restock'});return{identity,task};});expect([holderPid,pid]).not.toContain(Number(writer.identity.pid));expect(writer.identity).toMatchObject({session_user:'sf_app',current_user:'sf_app'});
      const expected=await c6State(fx,holder);await holder.commit();const result=await attempt;console.log('C6_RECOUNT_STOW_ACTIVATION',JSON.stringify({writer,result}));await contender.rollback();expect(result).toMatchObject({ok:false,error:{code:'RECOUNT_COMMIT_REFUSED',lines:[{recount_line_id:a.lineId,code:'RECOUNT_CUSTODY_ACTIVE_STOW'}]}});expect(await withTenant(fx.shopId,t=>c6State(fx,t))).toEqual(expected);expect(expected.shopify_recount_correction_syncs).toHaveLength(0);expect(expected.inventory_movements.filter(r=>r.movement_type==='reconciliation_correction')).toHaveLength(0);
    }finally{if(!holder.isCompleted())await holder.rollback();if(!contender.isCompleted())await contender.rollback();}
  });
});

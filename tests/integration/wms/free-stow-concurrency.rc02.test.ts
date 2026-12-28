import crypto from 'crypto';
import request from 'supertest';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { createApp } from 'api-src/bootstrap/express';
import { issueTestToken } from '../../unit/helpers/auth';
import { claimStowTask, confirmStow } from 'api-src/services/wms/stow.service';
jest.setTimeout(180000); // Existing real-route fixture budget; overlap barriers fail independently.
// Authored only. Execution requires the canonical disposable harness.
const BIN = 'A';
const app = createApp();
const originalFlag = process.env.FREE_STOW_ENABLED;
beforeAll(() => {
  expect(process.env.SYNCHROFLOW_DISPOSABLE_TEST_DB).toBe('1');
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  process.env.FREE_STOW_ENABLED = 'true';
});
afterAll(async () => { if (originalFlag === undefined) delete process.env.FREE_STOW_ENABLED; else process.env.FREE_STOW_ENABLED = originalFlag; await db.destroy(); });
async function createShopWithUser(prefix: string, role: 'operator' | 'owner' = 'operator') {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `${prefix}-${unique}`);
    await setTenantContext(trx, id);
    // B4: operators need a plan with work seats.
    await trx('shop_subscriptions').insert({ shop_id: id, tier: 'growth', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: null }).onConflict('shop_id').merge(['tier', 'allow_overage', 'billing_provider']);
    await trx('shop_wms_settings')
      .insert({ shop_id: id, bootstrap_model: 'reconcile_opening_expectation_v2' })
      .onConflict('shop_id').ignore();
    return id;
  });
  const operatorId = await addUser(shopId, prefix, role);
  return { shopId, operatorId };
}

async function addUser(shopId: number, prefix: string, role: 'operator' | 'owner' = 'operator') {
  const unique = crypto.randomBytes(6).toString('hex');
  return withTenant(shopId, async (trx) => {
    const [row] = await trx('users')
      .insert({ shop_id: shopId, email: `${prefix}-${role}-${unique}@test.example`, password_hash: 'not_a_real_hash',
        first_name: 'Problem', last_name: 'Bin', role })
      .returning('id');
    const id = Number((row as any).id ?? row);
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: id, role });
    return id;
  });
}

/** GH-1305 S3A inbound fixture: received LSUs at ROOT plus an inbound Stow task. */
async function seedTask(shopId: number, unitCount: number) {
  return withTenant(shopId, async (trx) => {
    const productId = crypto.randomUUID();
    const variantId = crypto.randomUUID();
    const rootCode = `WH-${shopId}-ROOT`;
    await trx('products').insert({ lasyncro_product_id: productId, shop_id: shopId, title: 'Cap product', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ lasyncro_variant_id: variantId, lasyncro_product_id: productId, shop_id: shopId,
      sku: `CAP-${variantId.slice(0, 8)}`, title: 'Cap variant', unit_cost: '5.00', status: 'active' });
    await trx('warehouses')
      .insert({ warehouse_id: crypto.randomUUID(), shop_id: shopId, name: `Cap wh ${crypto.randomUUID().slice(0, 8)}`,
        root_location_code: rootCode, is_default: true, active: true })
      .onConflict(['shop_id', 'root_location_code']).ignore();
    const wh = await trx('warehouses').where({ shop_id: shopId, root_location_code: rootCode }).first('warehouse_id');
    if (!(await trx('warehouse_locations').where({ shop_id: shopId, location_code: rootCode }).first())) {
      await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: wh.warehouse_id, location_code: rootCode,
        type: 'warehouse', parent_location_code: null, active: true, zone_type: null });
    }
    if (!(await trx('warehouse_locations').where({ shop_id: shopId, location_code: BIN }).first())) {
      await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: wh.warehouse_id, location_code: BIN,
        type: 'bin', parent_location_code: rootCode, active: true, zone_type: 'pick' });
    }
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `Cap supplier ${crypto.randomUUID().slice(0, 8)}`, active: true }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: (supplier as any).id ?? supplier, status: 'shipped' }).returning('id');
    const poId = String((po as any).id ?? po);
    const [poLine] = await trx('purchase_order_line_items').insert({ po_id: poId, shop_id: shopId, lasyncro_variant_id: variantId,
      description: 'Cap PO line', quantity_ordered: unitCount, quantity_received: unitCount }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: poId, status: 'closed', total_variants: 1, total_units: unitCount }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines').insert({ shop_id: shopId, receive_job_id: String((job as any).receive_job_id ?? job),
      po_line_item_id: (poLine as any).id ?? poLine, lasyncro_variant_id: variantId, quantity_expected: unitCount,
      quantity_accepted: unitCount, inspection_complete: true }).returning('receive_job_line_id');
    const receiveJobLineId = String((line as any).receive_job_line_id ?? line);
    const lasyncroUnitIds: string[] = [];
    for (let i = 1; i <= unitCount; i++) {
      const id = `LSU-${crypto.randomUUID().slice(0, 12)}`;
      await trx('inventory_units').insert({ shop_id: shopId, lasyncro_variant_id: variantId, receive_job_line_id: receiveJobLineId,
        receive_sequence: i, status: 'received', current_location_code: null, lasyncro_unit_id: id });
      lasyncroUnitIds.push(id);
    }
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_truth')
      .insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: rootCode, on_hand_quantity: unitCount,
        reserved_quantity: 0, committed_quantity: 0, available_quantity: unitCount, last_evaluated_at: new Date() });
    await trx('inventory_movements').insert({ lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
      shop_id: shopId, lasyncro_variant_id: variantId, movement_type: 'inbound_purchase', quantity_delta: unitCount,
      location_code: rootCode, reference_type: 'test_seed', reference_id: crypto.randomUUID(), platform: 'wms',
      triggered_by: 'test_seed', occurred_at: new Date() });
    const [task] = await trx('stow_tasks').insert({ shop_id: shopId, lasyncro_variant_id: variantId, receive_job_line_id: receiveJobLineId,
      quantity: unitCount, location_code: BIN, status: 'pending', trigger: 'inbound_stock', po_id: poId }).returning('stow_task_id');
    return { taskId: String((task as any).stow_task_id ?? task), variantId, lasyncroUnitIds, rootCode };
  });
}

async function tokenFor(shopId: number, userId: number, roles: string[] = ['operator']) {
  await withTenant(shopId, async trx => {
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: userId, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() }).onConflict().ignore();
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier: 'growth', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: null }).onConflict('shop_id').ignore();
  });
  process.env.JWT_SECRET ||= 'test_jwt_secret';
  return issueTestToken({ shopId, userId, tier: 'growth', roles });
}


async function fixture(count = 1, stowed = true) {
  const shop = await createShopWithUser('free-stow');
  const work = await seedTask(shop.shopId, count);
  await withTenant(shop.shopId, async trx => {
    const source = await trx('warehouse_locations').where({ shop_id: shop.shopId, location_code: BIN }).first();
    await trx('warehouse_locations').insert({ shop_id: shop.shopId, warehouse_id: source.warehouse_id, location_code: 'B', parent_location_code: source.parent_location_code, type: 'bin', zone_type: 'pick', active: true, max_capacity: 1 });
  });
  if (stowed) {
    await withTenant(shop.shopId, trx => claimStowTask(trx, work.taskId, shop.shopId, shop.operatorId));
    for (const id of work.lasyncroUnitIds) await withTenant(shop.shopId, async trx => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await confirmStow(trx, { shopId: shop.shopId, stowTaskId: work.taskId, claimedBy: shop.operatorId, quantityPlaced: 1, lasyncroUnitId: id });
    });
  }
  const token = await tokenFor(shop.shopId, shop.operatorId);
  return { ...shop, ...work, token };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const post = (f: Pick<Fixture, 'shopId' | 'token'>, body: object, token = f.token) => request(app).post('/api/v1/wms/free-stow/placements').set('Authorization', `Bearer ${token}`).send(body);
const outcome = (f: Pick<Fixture, 'shopId' | 'token'>, id: string, token = f.token) => request(app).get(`/api/v1/wms/free-stow/operations/${id}/outcome`).set('Authorization', `Bearer ${token}`);

test('LSU issuance permits Free Stow while preserving custody and issuance history', async () => {
  const f = await fixture(1);
  const unitId = f.lasyncroUnitIds[0];
  await withTenant(f.shopId, async trx => {
    const unit = await trx('inventory_units').where({ shop_id: f.shopId, lasyncro_unit_id: unitId }).first('id');
    const truth = await trx('inventory_truth').where({ shop_id: f.shopId, lasyncro_variant_id: f.variantId, location_code: BIN }).first('updated_at');
    await trx('unit_label_issuances').insert({ shop_id: f.shopId, unit_id: unit.id, operation_id: crypto.randomUUID(),
      operator_id: f.operatorId, variant_id: f.variantId, location_code: BIN, requested_quantity: 1,
      stock_version: truth.updated_at });
  });
  const before = await state(f);
  const issuanceBefore = await withTenant(f.shopId, trx =>
    trx('unit_label_issuances').where({ shop_id: f.shopId }));

  expect(issuanceBefore).toHaveLength(1);

  const body = await envelope(f, unitId, BIN, 'B');
  expect(await state(f)).toEqual(before);

  const response = await post(f, body);
  expect(response.status).toBe(200);

  const after = await state(f);
  const issuanceAfter = await withTenant(f.shopId, trx =>
    trx('unit_label_issuances').where({ shop_id: f.shopId }));

  expect(issuanceAfter).toEqual(issuanceBefore);
  expect(after.units).toHaveLength(1);
  expect(after.units[0]).toMatchObject({
    lasyncro_unit_id: unitId,
    status: 'stowed',
    current_location_code: 'B',
  });
  expect(Number(after.truth.find(r => r.location_code === BIN)?.on_hand_quantity)).toBe(0);
  expect(Number(after.truth.find(r => r.location_code === 'B')?.on_hand_quantity)).toBe(1);
  expect(after.truth.reduce((n, r) => n + Number(r.on_hand_quantity), 0))
    .toBe(before.truth.reduce((n, r) => n + Number(r.on_hand_quantity), 0));
  expect(after.receipts).toHaveLength(before.receipts.length + 1);

  const movements = after.movements.filter(m => m.reference_type === 'free_stow');
  expect(movements).toHaveLength(2);
  expect(movements.map(m => Number(m.quantity_delta)).sort((a, b) => a - b))
    .toEqual([-1, 1]);
});
async function envelope(f: Fixture, unit = f.lasyncroUnitIds[0], source = 'A', destination = 'B') {
  const r = await request(app).get('/api/v1/wms/free-stow/preview').set('Authorization', `Bearer ${f.token}`).query({ source_scan: source, destination_scan: destination, lasyncro_unit_id: unit });
  expect({ status: r.status, body: r.body }).toMatchObject({ status: 200 });
  return { operation_id: crypto.randomUUID(), source_scan: source, destination_scan: destination, lasyncro_unit_id: unit, custody_version: r.body.custody_version };
}
async function state(f: Pick<Fixture, 'shopId' | 'token'>) {
  return withTenant(f.shopId, async trx => ({
    truth: await trx('inventory_truth').where({ shop_id: f.shopId }).orderBy(['lasyncro_variant_id', 'location_code']),
    units: await trx('inventory_units').where({ shop_id: f.shopId }).orderBy('lasyncro_unit_id'),
    movements: await trx('inventory_movements').where({ shop_id: f.shopId }).orderBy('lasyncro_inventory_movement_id'),
    receipts: await trx('free_stow_operations').where({ shop_id: f.shopId }).orderBy('operation_id'),
    tasks: await trx('stow_tasks').where({ shop_id: f.shopId }).orderBy('stow_task_id'),
  }));
}

// Establish real blocked overlap using the same hierarchy advisory lock. No
// Promise.all-only race claim: each request must be visibly waiting first.
async function overlap(f:Pick<Fixture, 'shopId' | 'token'>,bodies:object[], first?:number) {
 let calls:Promise<any>[]=[];
 await withTenant(f.shopId,async trx=>{
  await trx.raw('SELECT pg_advisory_xact_lock(1305, ?)',[f.shopId]);
  if(first===undefined) calls=bodies.map(b=>Promise.resolve(post(f,b)));
  else {
   expect(bodies).toHaveLength(2);
   const queued=async(n:number)=>{const deadline=Date.now()+10000;for(;;){const r=await trx.raw("SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND classid=1305 AND objid=? AND NOT granted",[f.shopId]);if(r.rows[0].n>=n)return;if(Date.now()>deadline)throw new Error('WINNER_OVERLAP_NOT_ESTABLISHED');await new Promise(r=>setTimeout(r,10));}};
   calls[first]=Promise.resolve(post(f,bodies[first]));await queued(1);
   calls[1-first]=Promise.resolve(post(f,bodies[1-first]));await queued(2);
   console.log('CONTROLLED_AGGREGATE_OVERLAP',JSON.stringify({first,shopId:f.shopId,waiters:(await trx.raw("SELECT pid,mode,granted FROM pg_locks WHERE locktype='advisory' AND classid=1305 AND objid=?",[f.shopId])).rows}));
  }
  const deadline=Date.now()+10000;
  for(;;){
   const r=await trx.raw('SELECT count(*)::int AS n FROM pg_locks WHERE locktype = ? AND classid = 1305 AND objid = ? AND NOT granted',['advisory',f.shopId]);
   if(r.rows[0].n>=bodies.length)break;
   if(Date.now()>deadline)throw new Error('OVERLAP_NOT_ESTABLISHED');
   await new Promise(r=>setTimeout(r,10));
  }
 });
 return Promise.all(calls);
}
test('same operation overlaps, records one receipt and one balanced pair',async()=>{
 const f=await fixture();const b=await envelope(f);const out=await overlap(f,[b,b]);expect(out.map(r=>r.status)).toEqual([200,200]);
 const s=await state(f);expect(s.receipts).toHaveLength(1);expect(s.movements.filter(r=>r.reference_id===b.operation_id)).toHaveLength(2);
});
test('competing operations on one LSU cannot both move it',async()=>{
 const f=await fixture();const b=await envelope(f);const alternative={...b,operation_id:crypto.randomUUID()};const out=await overlap(f,[b,alternative]);
 expect(out.map(r=>r.status).sort()).toEqual([200,409]);expect((await state(f)).receipts).toHaveLength(1);
});
test('capacity last slot admits one of two LSUs and preserves source + destination total',async()=>{
 const f=await fixture(2);await withTenant(f.shopId,trx=>trx('shop_wms_settings').where({shop_id:f.shopId}).update({enforce_location_capacity:true}));
 const a=await envelope(f,f.lasyncroUnitIds[0]),b=await envelope(f,f.lasyncroUnitIds[1]);const out=await overlap(f,[a,b]);
 expect(out.map(r=>r.status).sort()).toEqual([200,409]);const s=await state(f);expect(s.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(2);
 expect(Number(s.truth.find(r=>r.location_code==='B')?.on_hand_quantity)).toBe(1);
});
test('hierarchy change committed while placement waits is revalidated',async()=>{
 const f=await fixture();const b=await envelope(f);let result:Promise<any>;
 await withTenant(f.shopId,async trx=>{
  await trx.raw('SELECT pg_advisory_xact_lock(1305, ?)',[f.shopId]);
  result=Promise.resolve(post(f,b));
  const deadline=Date.now()+10000;
  for(;;){const r=await trx.raw('SELECT count(*)::int AS n FROM pg_locks WHERE locktype = ? AND classid = 1305 AND objid = ? AND NOT granted',['advisory',f.shopId]);if(r.rows[0].n>0)break;if(Date.now()>deadline)throw new Error('OVERLAP_NOT_ESTABLISHED');await new Promise(r=>setTimeout(r,10));}
  await trx('warehouse_locations').where({shop_id:f.shopId,location_code:'B'}).update({active:false});
 });
 expect((await result!).status).toBe(409);expect((await state(f)).receipts).toHaveLength(0);
});

async function blockedBy(trx:any, blocker:number, count:number, fresh = false) {
 const deadline=Date.now()+10000;
 for(;;){
  // PostgreSQL caches pg_stat_activity per transaction; newly authenticated writers must be visible.
  await trx.raw('SELECT pg_stat_clear_snapshot()');
  const r=await trx.raw('WITH RECURSIVE waiting(pid) AS (SELECT pid FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid)) UNION SELECT a.pid FROM pg_stat_activity a JOIN waiting w ON w.pid = ANY(pg_blocking_pids(a.pid))) SELECT count(DISTINCT pid)::int AS n FROM waiting',[blocker]);
  if(r.rows[0].n>=count){
   if(fresh){
    const observed=await trx.raw(`SELECT a.pid,a.usename,a.state,a.xact_start,a.wait_event_type,a.wait_event,pg_blocking_pids(a.pid) AS blockers,a.query,r.rolsuper,r.rolbypassrls FROM pg_stat_activity a JOIN pg_roles r ON r.rolname=a.usename WHERE a.datname=current_database() AND a.pid<>pg_backend_pid() AND a.xact_start IS NOT NULL`);
    const writers=observed.rows.filter((a:any)=>a.blockers.length>0);
    expect(new Set(writers.map((a:any)=>a.pid)).size).toBeGreaterThanOrEqual(count);
    expect(writers.every((a:any)=>a.usename==='sf_app'&&!a.rolsuper&&!a.rolbypassrls&&a.wait_event_type==='Lock')).toBe(true);
    console.log('RESERVATION_MOVEMENT_OVERLAP',JSON.stringify({blocker,writers}));
   }
   return;
  }if(Date.now()>deadline)throw new Error('OVERLAP_NOT_ESTABLISHED');await new Promise(r=>setTimeout(r,10));}
}
async function releaseOrder(f:Pick<Fixture, 'shopId' | 'variantId'>) {
 const {seedOrder}=await import('./pick-assign-sf-01.fixture');
 const variant=await withTenant(f.shopId,trx=>trx('variants').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId}).first());
 const ownerId=await addUser(f.shopId,'release','owner');const ownerToken=await tokenFor(f.shopId,ownerId,['owner']);
 const id=await seedOrder(f.shopId,variant,1);
 return ()=>request(app).post('/api/v1/wms/batch/release').set('Authorization',`Bearer ${ownerToken}`).send({priority_order_ids:[id],exclusive:true});
}
test('reservation release and movement overlap on source truth without consuming a reservation',async()=>{
 const f=await fixture();const body=await envelope(f);const release=await releaseOrder(f);let calls:Promise<any>[]=[];
 await withTenant(f.shopId,async trx=>{
  const pid=Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  await trx('inventory_truth').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId,location_code:'A'}).forUpdate().first();
  calls=[Promise.resolve(release()),Promise.resolve(post(f,body))];await blockedBy(trx,pid,2,true);
 });
 const [reservation,movement]=await Promise.all(calls);expect([201,409]).toContain(reservation.status);expect([200,409]).toContain(movement.status);
 const s=await state(f);expect(s.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(1);
 for(const row of s.truth){expect(Number(row.reserved_quantity)).toBeGreaterThanOrEqual(0);expect(Number(row.available_quantity)).toBe(Math.max(0,Number(row.on_hand_quantity)-Number(row.reserved_quantity)));}
 if(reservation.status===201&&movement.status===200){const allocations=await withTenant(f.shopId,trx=>trx('pick_reservation_allocations').where({shop_id:f.shopId,pick_batch_id:reservation.body.pick_batch_id}));expect(allocations.every(a=>a.location_code==='B')).toBe(true);}
});
test('real Pick scan and Free Stow compete for the same locked LSU; only Pick consumes reserved custody',async()=>{
 const f=await fixture();const body=await envelope(f);const release=await releaseOrder(f);const released=await release();expect(released.status).toBe(201);
 const batch=released.body.pick_batch_id;
 const claimed=await request(app).post(`/api/v1/wms/batch/${batch}/claim`).set('Authorization',`Bearer ${f.token}`).send({});expect(claimed.status).toBe(200);
 const generation=claimed.body.pick_claim_generation;
 expect(claimed.body.custody_ack_required).toBe(false); // Fresh claim: no takeover acknowledgement is pending.
 const allocation=await withTenant(f.shopId,trx=>trx('pick_reservation_allocations').where({shop_id:f.shopId,pick_batch_id:batch}).first());
 const verified=await request(app).post('/api/v1/wms/pick/location/verify').set('Authorization',`Bearer ${f.token}`).send({pick_batch_id:batch,lasyncro_line_item_id:allocation.lasyncro_line_item_id,reservation_allocation_id:allocation.allocation_id,location_code:'A',scanned_value:'A',pick_claim_generation:generation});expect(verified.status).toBe(200);
 let calls:Promise<any>[]=[];
 await withTenant(f.shopId,async trx=>{
  const pid=Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  await trx('inventory_units').where({shop_id:f.shopId,lasyncro_unit_id:body.lasyncro_unit_id}).forUpdate().first();
  const pick=request(app).post('/api/v1/wms/pick/scan').set('Authorization',`Bearer ${f.token}`).send({pick_batch_id:batch,lasyncro_line_item_id:allocation.lasyncro_line_item_id,lasyncro_variant_id:f.variantId,reservation_allocation_id:allocation.allocation_id,location_code:'A',quantity_confirmed:1,lasyncro_unit_ids:[body.lasyncro_unit_id],pick_claim_generation:generation});
  calls=[Promise.resolve(pick),Promise.resolve(post(f,body))];await blockedBy(trx,pid,2,true);
 });
 const [picked,moved]=await Promise.all(calls);expect(picked.status).toBe(201);expect(moved.status).toBe(409);
 const s=await state(f);expect(s.receipts).toHaveLength(0);expect(s.units[0].status).toBe('picked');expect(s.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(0);
});
test('Free Stow moves available LSU stock without disturbing reservations', async () => {
 const f = await fixture(2);
 const release = await releaseOrder(f);
 expect((await release()).status).toBe(201);

 const before = await state(f);
 const source = before.truth.find(r => r.location_code === 'A');
 expect(Number(source.reserved_quantity)).toBe(1);
 expect(Number(source.available_quantity)).toBe(1);

 const body = await envelope(f, f.lasyncroUnitIds[0], 'A', 'B');
 expect((await post(f, body)).status).toBe(200);

 const after = await state(f);
 const remaining = after.truth.find(r => r.location_code === 'A');
 expect(Number(remaining.on_hand_quantity)).toBe(1);
 expect(Number(remaining.reserved_quantity)).toBe(1);
 expect(Number(remaining.available_quantity)).toBe(0);

 const blocked = await request(app)
   .get('/api/v1/wms/free-stow/preview')
   .set('Authorization', `Bearer ${f.token}`)
   .query({
     source_scan: 'A',
     destination_scan: 'B',
     lasyncro_unit_id: f.lasyncroUnitIds[1]
   });

 expect(blocked.status).toBe(409);
 expect(await state(f)).toEqual(after);

 const back = await envelope(f, f.lasyncroUnitIds[0], 'B', 'A');
 expect((await post(f, back)).status).toBe(200);

 const final = await state(f);
 const restored = final.truth.find(r => r.location_code === 'A');
 expect(Number(restored.on_hand_quantity)).toBe(2);
 expect(Number(restored.reserved_quantity)).toBe(1);
 expect(Number(restored.available_quantity)).toBe(1);
 expect(final.truth.reduce((n,r) => n + Number(r.on_hand_quantity), 0)).toBe(2);
});

test('real assigned Stow and Free placement overlap; the task keeps ownership and accounting',async()=>{
 const f=await fixture(1,false);await withTenant(f.shopId,trx=>claimStowTask(trx,f.taskId,f.shopId,f.operatorId));
 const version=await withTenant(f.shopId,trx=>trx('inventory_units').where({shop_id:f.shopId,lasyncro_unit_id:f.lasyncroUnitIds[0]}).first(trx.raw('updated_at::text AS version')));
 const body={operation_id:crypto.randomUUID(),source_scan:f.rootCode,destination_scan:'B',lasyncro_unit_id:f.lasyncroUnitIds[0],custody_version:version.version};let calls:Promise<any>[]=[];
 await withTenant(f.shopId,async trx=>{
  const pid=Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);await trx.raw('SELECT pg_advisory_xact_lock(1305, ?)',[f.shopId]);
  calls=[Promise.resolve(post(f,body)),Promise.resolve(request(app).post(`/api/v1/wms/stow-tasks/${f.taskId}/confirm`).set('Authorization',`Bearer ${f.token}`).send({quantity_placed:1,lasyncro_unit_id:f.lasyncroUnitIds[0]}))];await blockedBy(trx,pid,2);
 });
 const [free,assigned]=await Promise.all(calls);expect(free.status).toBe(409);expect(assigned.status).toBe(200);
 const s=await state(f);expect(s.receipts).toHaveLength(0);expect(Number(s.tasks[0].quantity_placed)).toBe(1);expect(s.units[0].current_location_code).toBe('A');
});
test('opposite transfers preserve both LSUs and sorted truth locking',async()=>{
 const f=await fixture(2);expect((await post(f,await envelope(f,f.lasyncroUnitIds[1]))).status).toBe(200);
 const a=await envelope(f,f.lasyncroUnitIds[0],'A','B'),b=await envelope(f,f.lasyncroUnitIds[1],'B','A');
 const out=await overlap(f,[a,b]);expect(out.map(r=>r.status)).toEqual([200,200]);
 const s=await state(f);expect(s.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(2);expect(s.units.map(u=>u.current_location_code).sort()).toEqual(['A','B']);
});
test('recount creation overlaps movement under the shared hierarchy lock',async()=>{
 // Two stowed units at A keep the counting scope non-empty whichever request wins the shared hierarchy lock.
 const f=await fixture(2);const body=await envelope(f);const owner=await addUser(f.shopId,'counter','owner');const ownerToken=await tokenFor(f.shopId,owner,['owner']);let calls:Promise<any>[]=[];
 await withTenant(f.shopId,async trx=>{
  const pid=Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);await trx.raw('SELECT pg_advisory_xact_lock(1305, ?)',[f.shopId]);
  calls=[Promise.resolve(request(app).post('/api/v1/wms/recount-tasks').set('Authorization',`Bearer ${ownerToken}`).send({scope:'location',location_code:'A'})),Promise.resolve(post(f,body))];await blockedBy(trx,pid,2);
 });
 const [count,movement]=await Promise.all(calls);expect(count.status).toBe(201);expect([200,409]).toContain(movement.status);
 const s=await state(f);expect(s.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(2);
 if(movement.status===409)expect(s.receipts).toHaveLength(0);
 else{expect(s.receipts).toHaveLength(1);expect(s.units.find(u=>u.lasyncro_unit_id===body.lasyncro_unit_id)!.current_location_code).toBe('B');}
});

// RC02B: raw aggregate stock is only setup; admission evidence is produced by
// actual Recount routes, with no LSU records or fabricated committed count.
async function aggregateFixture(quantity=5) {
 const shop=await createShopWithUser('rc02b-aggregate','owner');const token=await tokenFor(shop.shopId,shop.operatorId,['owner']);
 const variantId=crypto.randomUUID(),productId=crypto.randomUUID(),warehouseId=crypto.randomUUID(),rootCode=`WH-${shop.shopId}-ROOT`;
 const barcode=`EAN-${crypto.randomBytes(5).toString('hex')}`,lsp=`LSP-${crypto.randomBytes(4).toString('hex')}`;
 await withTenant(shop.shopId,async trx=>{
  await trx('products').insert({shop_id:shop.shopId,lasyncro_product_id:productId,title:'Aggregate',status:'active',product_type:'physical'});
  await trx('variants').insert({shop_id:shop.shopId,lasyncro_product_id:productId,lasyncro_variant_id:variantId,title:'Counted',sku:barcode+'-SKU',barcode,lasyncro_barcode:lsp,unit_cost:5,status:'active'});
  await trx('warehouses').insert({shop_id:shop.shopId,warehouse_id:warehouseId,name:'Quantity warehouse',root_location_code:rootCode,is_default:true,active:true});
  for(const code of [rootCode,'A','B'])await trx('warehouse_locations').insert({shop_id:shop.shopId,warehouse_id:warehouseId,location_code:code,type:code===rootCode?'warehouse':'bin',zone_type:code===rootCode?null:'pick',parent_location_code:code===rootCode?null:rootCode,active:true,max_capacity:code==='B'?5:null});
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  // B receives positive opening stock that is then counted to zero through the real Recount routes.
  for(const [code,n] of [['A',quantity],['B',1]] as const){
   await trx('inventory_truth').insert({shop_id:shop.shopId,lasyncro_variant_id:variantId,location_code:code,on_hand_quantity:n,available_quantity:n,reserved_quantity:0,committed_quantity:0,last_evaluated_at:new Date()});
   await trx('inventory_movements').insert({shop_id:shop.shopId,lasyncro_variant_id:variantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),movement_type:'opening_balance',quantity_delta:n,location_code:code,reference_type:'test_seed',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()});
  }
 });
 const f={...shop,token,variantId,productId,warehouseId,rootCode,barcode,lsp};
 // A matching count anchors each aggregate representation; B's positive opening stock is then
 // counted to zero and the variance accepted through owner review before it commits.
 for(const [code,n,review] of [['A',quantity,false],['B',1,false],['B',0,true]] as const){
  const created=await request(app).post('/api/v1/wms/recount-tasks').set('Authorization',`Bearer ${token}`).send({scope:'location',location_code:code});expect(created.status).toBe(201);
  const id=created.body.task.recount_task_id;
  const recountClaim=await request(app).post(`/api/v1/wms/recount-tasks/${id}/claim`).set('Authorization',`Bearer ${token}`).send({operation_id:crypto.randomUUID(),claim_generation:null});expect(recountClaim.status).toBe(200);const recountGeneration=recountClaim.body.claim_generation;expect(typeof recountGeneration).toBe('string');
  const line=await withTenant(f.shopId,trx=>trx('inventory_recount_lines').where({shop_id:f.shopId,recount_task_id:id,lasyncro_variant_id:variantId}).first());expect(line).toBeDefined();
  expect((await request(app).post(`/api/v1/wms/recount-tasks/${id}/lines/${line.recount_line_id}/count`).set('Authorization',`Bearer ${token}`).send({counted_quantity:n,count_method:'bin_quantity',operation_id:crypto.randomUUID(),claim_generation:recountGeneration})).status).toBe(200);
  const closed=await request(app).post(`/api/v1/wms/recount-tasks/${id}/close`).set('Authorization',`Bearer ${token}`).send({operation_id:crypto.randomUUID(),claim_generation:recountGeneration});expect(closed.status).toBe(200);
  const taskStatus=async()=>(await withTenant(f.shopId,trx=>trx('inventory_recount_tasks').where({shop_id:f.shopId,recount_task_id:id}).first('status'))).status;
  if(review){
   expect(await taskStatus()).toBe('manual_review');
   expect((await request(app).post(`/api/v1/wms/recount-tasks/${id}/lines/${line.recount_line_id}/review`).set('Authorization',`Bearer ${token}`).send({decision:'accept',variance_reason:'count_error'})).status).toBe(200);
   expect((await request(app).post(`/api/v1/wms/recount-tasks/${id}/commit`).set('Authorization',`Bearer ${token}`).send({})).status).toBe(200);
  }
  expect(await taskStatus()).toBe('committed');
 }
 expect((await withTenant(f.shopId,trx=>trx('inventory_truth').where({shop_id:f.shopId,lasyncro_variant_id:variantId}).orderBy('location_code').select('location_code','on_hand_quantity','available_quantity'))).filter(r=>r.location_code!==rootCode)).toEqual([{location_code:'A',on_hand_quantity:quantity,available_quantity:quantity},{location_code:'B',on_hand_quantity:0,available_quantity:0}]);
 return f;
}
async function quantityEnvelope(f:{token:string;barcode?:string},quantity:number,source='A',destination='B',scan=f.barcode!) {
 const r=await request(app).get('/api/v1/wms/free-stow/preview').set('Authorization',`Bearer ${f.token}`).query({source_scan:source,destination_scan:destination,product_scan:scan});
 expect({status:r.status,body:r.body}).toMatchObject({status:200});
 return {operation_id:crypto.randomUUID(),mode:'quantity' as const,representation:r.body.representation,source_scan:r.body.source_location,destination_scan:r.body.destination_location,product_scan:scan,variant_id:r.body.variant_id,quantity,custody_version:r.body.custody_version};
}

test.each([0,1])('RC02B overlapping aggregate operations serialize with duplicate protection and conserved post-state (winner %i)',async first=>{
 const f=await aggregateFixture(),b=await quantityEnvelope(f,3);const alternative={...b,operation_id:crypto.randomUUID()};const out=await overlap(f,[b,alternative],first);
 expect(out[first].status).toBe(200);
 expect(out.map(r=>r.status).sort()).toEqual([200,409]);const s=await state(f);expect(s.units).toHaveLength(0);expect(s.receipts).toHaveLength(1);expect(s.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(5);
 const winner=out[0].status===200?b:alternative;const duplicate=await overlap(f,[winner,winner]);expect(duplicate.map(r=>r.status)).toEqual([200,200]);expect(await state(f)).toEqual(s);
});
test('RC02B aggregate capacity and changed count authority are revalidated after real blocking',async()=>{
 const f=await aggregateFixture(),b=await quantityEnvelope(f,3);await withTenant(f.shopId,trx=>trx('shop_wms_settings').where({shop_id:f.shopId}).update({enforce_location_capacity:true}));
 const current=await quantityEnvelope(f,3);let response:Promise<any>;
 await withTenant(f.shopId,async trx=>{const pid=Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);await trx.raw('SELECT pg_advisory_xact_lock(1305, ?)',[f.shopId]);response=Promise.resolve(post(f,current));await blockedBy(trx,pid,1);await trx('warehouse_locations').where({shop_id:f.shopId,location_code:'B'}).update({max_capacity:2});});
 expect((await response!).status).toBe(409);expect((await state(f)).receipts).toHaveLength(0);
 const g=await aggregateFixture(),gb=await quantityEnvelope(g,1);await withTenant(g.shopId,async trx=>{const pid=Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);await trx.raw('SELECT pg_advisory_xact_lock(1305, ?)',[g.shopId]);response=Promise.resolve(post(g,gb));await blockedBy(trx,pid,1);await trx('inventory_recount_lines').where({shop_id:g.shopId,location_code:'A'}).update({window_delta:1});});
 expect((await response!).status).toBe(409);expect((await state(g)).receipts).toHaveLength(0);
 expect(b.quantity).toBe(3);
});
test('RC02B existing Receive issuance and quantity admission overlap at the actual variant FK fence',async()=>{
 const f=await aggregateFixture(),body=await quantityEnvelope(f,2);
 const lineId=await withTenant(f.shopId,async trx=>{
  const [supplier]=await trx('suppliers').insert({shop_id:f.shopId,name:'Incoming quantity',active:true}).returning('id');
  const [po]=await trx('purchase_orders').insert({shop_id:f.shopId,supplier_id:supplier.id,status:'shipped'}).returning('id');
  const [pol]=await trx('purchase_order_line_items').insert({shop_id:f.shopId,po_id:po.id,lasyncro_variant_id:f.variantId,description:'Incoming',quantity_ordered:1,quantity_received:0}).returning('id');
  const [job]=await trx('receive_jobs').insert({shop_id:f.shopId,po_id:po.id,status:'pending',total_variants:1,total_units:1}).returning('receive_job_id');
  const [line]=await trx('receive_job_lines').insert({shop_id:f.shopId,receive_job_id:job.receive_job_id,po_line_item_id:pol.id,lasyncro_variant_id:f.variantId,quantity_expected:1,quantity_accepted:0,inspection_complete:false}).returning('receive_job_line_id');return line.receive_job_line_id;
 });
 const {batchConfirmUnits}=await import('api-src/services/wms/inventoryUnit.service');let calls:Promise<any>[]=[];
 await withTenant(f.shopId,async trx=>{
  const pid=Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);await trx('variants').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId}).forUpdate().first();
  const issued=withTenant(f.shopId,t=>batchConfirmUnits(t,{shopId:f.shopId,receiveJobLineId:lineId,lasyncroVariantId:f.variantId,quantity:1,createdBy:f.operatorId}));
  await blockedBy(trx,pid,1);
  const refused=await post(f,body);expect(refused.status).toBe(409);
  calls=[Promise.resolve(refused),issued];
 });
 const [move,issued]=await Promise.all(calls);expect([200,409]).toContain(move.status);expect(issued).toHaveLength(1);
 const s=await state(f);expect(s.units).toHaveLength(1);expect(s.units[0]).toMatchObject({status:'received',current_location_code:null,receive_job_line_id:lineId});expect(s.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(5);
 if(move.status===200)expect(s.receipts).toHaveLength(1);else expect(s.receipts).toHaveLength(0);
});
test('RC02B reservation release and quantity transfer overlap without consuming committed stock',async()=>{
 const f=await aggregateFixture(),b=await quantityEnvelope(f,3);
 const release=await releaseOrder(f);let calls:Promise<any>[]=[];
 await withTenant(f.shopId,async trx=>{const pid=Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);await trx('inventory_truth').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId,location_code:'A'}).forUpdate().first();
  calls=[Promise.resolve(release()),Promise.resolve(post(f,b))];await blockedBy(trx,pid,2);
 });
 const [released,moved]=await Promise.all(calls);expect([201,409]).toContain(released.status);expect([200,409]).toContain(moved.status);
 const s=await state(f);expect(s.units).toHaveLength(0);expect(s.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(5);for(const row of s.truth){expect(Number(row.available_quantity)).toBe(Math.max(0,Number(row.on_hand_quantity)-Number(row.reserved_quantity)));expect(Number(row.on_hand_quantity)).toBeGreaterThanOrEqual(Number(row.reserved_quantity));}
 // Both may succeed if the move linearizes first; every final commitment must remain physically backed.
 if(moved.status===200)expect(s.receipts).toHaveLength(1);else expect(s.receipts).toHaveLength(0);
});

test('Free Stow quantity movement preserves reserved stock', async () => {
 const f = await aggregateFixture(5);
 const release = await releaseOrder(f);
 expect((await release()).status).toBe(201);

 const body = await quantityEnvelope(f,4);
 const before = await state(f);

 expect((await post(f,{...body,quantity:5})).status).toBe(409);
 expect(await state(f)).toEqual(before);

 expect((await post(f,body)).status).toBe(200);

 const after = await state(f);
 const source = after.truth.find(r => r.location_code === 'A');
 const destination = after.truth.find(r => r.location_code === 'B');

 expect(Number(source.on_hand_quantity)).toBe(1);
 expect(Number(source.reserved_quantity)).toBe(1);
 expect(Number(source.available_quantity)).toBe(0);
 expect(Number(destination.on_hand_quantity)).toBe(4);
 expect(after.units).toEqual(before.units);
 expect(after.receipts).toHaveLength(1);
 expect(after.truth.reduce((n,r) => n + Number(r.on_hand_quantity),0)).toBe(5);
});

test('RC02B real quantity Pick and aggregate relocation overlap without consuming reserved stock',async()=>{
 const f=await aggregateFixture();const body=await quantityEnvelope(f,3);const release=await releaseOrder(f);const released=await release();expect(released.status).toBe(201);
 const batch=released.body.pick_batch_id;
 const claimed=await request(app).post(`/api/v1/wms/batch/${batch}/claim`).set('Authorization',`Bearer ${f.token}`).send({});expect(claimed.status).toBe(200);
 const generation=claimed.body.pick_claim_generation;
 expect(claimed.body.custody_ack_required).toBe(false); // Fresh claim: no takeover acknowledgement is pending.
 const allocation=await withTenant(f.shopId,trx=>trx('pick_reservation_allocations').where({shop_id:f.shopId,pick_batch_id:batch}).first());
 const verified=await request(app).post('/api/v1/wms/pick/location/verify').set('Authorization',`Bearer ${f.token}`).send({pick_batch_id:batch,lasyncro_line_item_id:allocation.lasyncro_line_item_id,reservation_allocation_id:allocation.allocation_id,location_code:'A',scanned_value:'A',pick_claim_generation:generation});expect(verified.status).toBe(200);
 let calls:Promise<any>[]=[];
 await withTenant(f.shopId,async trx=>{
  const pid=Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  await trx('inventory_truth').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId,location_code:'A'}).forUpdate().first();
  const pick=request(app).post('/api/v1/wms/pick/scan').set('Authorization',`Bearer ${f.token}`).send({pick_batch_id:batch,lasyncro_line_item_id:allocation.lasyncro_line_item_id,lasyncro_variant_id:f.variantId,reservation_allocation_id:allocation.allocation_id,location_code:'A',quantity_confirmed:1,pick_claim_generation:generation});
  calls=[Promise.resolve(pick),Promise.resolve(post(f,body))];await blockedBy(trx,pid,2);
 });
 const [picked,moved]=await Promise.all(calls);expect(picked.status).toBe(201);expect(moved.status).toBe(409);
 const s=await state(f);expect(s.receipts).toHaveLength(0);expect(s.units).toHaveLength(0);expect(s.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(4);
});

test('RC02B whole cohort and exact LSU movement overlap without double custody',async()=>{
 const f=await fixture(3,false);
 await withTenant(f.shopId,async trx=>{await trx('variants').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId}).update({barcode:'COHORT-RACE'});await trx('stow_tasks').where({shop_id:f.shopId,stow_task_id:f.taskId}).update({status:'cancelled'});});
 const whole=await quantityEnvelope(f,3,f.rootCode,'B','COHORT-RACE');const exact=await envelope(f,f.lasyncroUnitIds[0],f.rootCode,'B');
 const results=await overlap(f,[whole,exact]);expect(results.map(r=>r.status).sort()).toEqual([200,409]);
 const s=await state(f);expect(s.receipts).toHaveLength(1);expect(s.units).toHaveLength(3);expect(s.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(3);
 const moved=results[0].status===200?3:1;expect(s.units.filter(u=>u.current_location_code==='B')).toHaveLength(moved);expect(s.movements.filter(m=>m.reference_type==='free_stow').reduce((n,m)=>n+Number(m.quantity_delta),0)).toBe(0);
});
test('RC02B newly assigned Stow retains authority over a previously previewed whole cohort',async()=>{
 const f=await fixture(1,false);
 await withTenant(f.shopId,async trx=>{await trx('variants').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId}).update({barcode:'ASSIGNED-COHORT'});await trx('stow_tasks').where({shop_id:f.shopId,stow_task_id:f.taskId}).update({status:'cancelled'});});
 const body=await quantityEnvelope(f,1,f.rootCode,'B','ASSIGNED-COHORT');
 // Fixture activates a new obligation after preview; execution uses the real claim/confirm path.
 await withTenant(f.shopId,async trx=>{await trx('stow_tasks').where({shop_id:f.shopId,stow_task_id:f.taskId}).update({status:'pending'});await claimStowTask(trx,f.taskId,f.shopId,f.operatorId);});
 let calls:Promise<any>[]=[];
 await withTenant(f.shopId,async trx=>{const pid=Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);await trx.raw('SELECT pg_advisory_xact_lock(1305, ?)',[f.shopId]);
  calls=[Promise.resolve(post(f,body)),Promise.resolve(request(app).post(`/api/v1/wms/stow-tasks/${f.taskId}/confirm`).set('Authorization',`Bearer ${f.token}`).send({quantity_placed:1,lasyncro_unit_id:f.lasyncroUnitIds[0]}))];await blockedBy(trx,pid,2);
 });
 const [free,assigned]=await Promise.all(calls);expect(free.status).toBe(409);expect(assigned.status).toBe(200);
 const s=await state(f);expect(s.receipts).toHaveLength(0);expect(s.units[0].current_location_code).toBe('A');expect(s.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(1);
});

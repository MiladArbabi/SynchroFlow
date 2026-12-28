import { syncStowedQuantityToShopify } from 'api-src/services/wms/shopifyInventorySync.service';
jest.mock('api-src/services/wms/shopifyInventorySync.service', () => ({ syncStowedQuantityToShopify: jest.fn(() => { throw new Error('UNEXPECTED_CHANNEL_ADJUSTMENT'); }) }));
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
async function createShopWithUser(prefix: string, role: 'operator' | 'owner' | 'admin' = 'operator') {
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

async function addUser(shopId: number, prefix: string, role: 'operator' | 'owner' | 'admin' = 'operator') {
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

test('real route conserves exact stock, custody and paired ledger; duplicate and repeated movement identities stay distinct', async () => {
 const f=await fixture(); const before=await state(f); const body=await envelope(f);
 expect((await post(f,body)).status).toBe(200); const after=await state(f);
 expect(syncStowedQuantityToShopify).not.toHaveBeenCalled();
 expect(after.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(before.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0));
 expect(after.tasks).toEqual(before.tasks); expect(after.receipts).toHaveLength(1);
 expect(after.units[0]).toMatchObject({status:'stowed',current_location_code:'B'});
 const legs=after.movements.filter(r=>r.reference_id===body.operation_id);expect(legs).toHaveLength(2);expect(legs.reduce((n,r)=>n+Number(r.quantity_delta),0)).toBe(0);
 expect((await post(f,body)).status).toBe(200); expect(await state(f)).toEqual(after);
 expect((await post(f,{...body,destination_scan:'A'})).status).toBe(409);expect(await state(f)).toEqual(after);
 const back=await envelope(f,body.lasyncro_unit_id,'B','A');expect((await post(f,back)).status).toBe(200);
 const again=await envelope(f);expect((await post(f,again)).status).toBe(200);expect((await state(f)).receipts).toHaveLength(3);
 const receipt=await outcome(f,body.operation_id);expect(receipt.body).toMatchObject({status:'recorded',shop_id:f.shopId,operator_id:f.operatorId,request:body});
});
test('strict envelope, unknown identity, same location, reserved stock and assigned Stow refuse without mutation',async()=>{
 const f=await fixture();const body=await envelope(f);const before=await state(f);
 for(const input of [{...body,quantity:2},{...body,lasyncro_unit_id:'SKU'},{...body,source_scan:'B'},{...body,destination_scan:'A'}])expect([400,409]).toContain((await post(f,input)).status);
 expect(await state(f)).toEqual(before);
 await withTenant(f.shopId,async trx=>{await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);await trx('inventory_truth').where({shop_id:f.shopId,location_code:'A'}).update({reserved_quantity:1,available_quantity:0});});
 const reserved=await state(f);expect((await post(f,body)).status).toBe(409);expect(await state(f)).toEqual(reserved);
 const inbound=await fixture(1,false);const response=await request(app).get('/api/v1/wms/free-stow/preview').set('Authorization',`Bearer ${inbound.token}`).query({source_scan:inbound.rootCode,destination_scan:'B',lasyncro_unit_id:inbound.lasyncroUnitIds[0]});
 expect(response.status).toBe(409);expect(response.body.error).toBe('FREE_STOW_ASSIGNED_STOW_REQUIRED');
});
test('Free Stow permits an already placed LSU while its sibling remains assigned', async () => {
 const f = await fixture(2, false);
 const [placed, awaiting] = f.lasyncroUnitIds;

 await withTenant(f.shopId, trx =>
   claimStowTask(trx, f.taskId, f.shopId, f.operatorId));

 await withTenant(f.shopId, async trx => {
   await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
   await confirmStow(trx, {
     shopId: f.shopId,
     stowTaskId: f.taskId,
     claimedBy: f.operatorId,
     quantityPlaced: 1,
     lasyncroUnitId: placed
   });
 });

 const before = await state(f);
 expect(before.tasks[0].status).toBe('in_progress');

 const body = await envelope(f, placed, 'A', 'B');
 expect((await post(f, body)).status).toBe(200);

 const after = await state(f);
 expect(after.tasks).toEqual(before.tasks);
 expect(after.units.find(u => u.lasyncro_unit_id === placed))
   .toMatchObject({status: 'stowed', current_location_code: 'B'});
 expect(after.units.find(u => u.lasyncro_unit_id === awaiting))
   .toEqual(before.units.find(u => u.lasyncro_unit_id === awaiting));
 expect(after.truth.reduce((n,r) => n + Number(r.on_hand_quantity), 0))
   .toBe(before.truth.reduce((n,r) => n + Number(r.on_hand_quantity), 0));

 const blocked = await request(app)
   .get('/api/v1/wms/free-stow/preview')
   .set('Authorization', `Bearer ${f.token}`)
   .query({
     source_scan: f.rootCode,
     destination_scan: 'B',
     lasyncro_unit_id: awaiting
   });

 expect(blocked.status).toBe(409);
 expect(blocked.body.error).toBe('FREE_STOW_ASSIGNED_STOW_REQUIRED');
 expect(await state(f)).toEqual(after);
});

test('Starter mutation is denied while same-actor receipt GET survives downgrade; other actors/tenants see unresolved',async()=>{
 const f=await fixture();const body=await envelope(f);expect((await post(f,body)).status).toBe(200);
 const otherId=await addUser(f.shopId,'other');const other=await tokenFor(f.shopId,otherId);
 expect((await outcome(f,body.operation_id,other)).body.status).toBe('unresolved');
 const foreign=await fixture();expect((await outcome(f,body.operation_id,foreign.token)).body.status).toBe('unresolved');
 await withTenant(f.shopId,trx=>trx('shop_subscriptions').where({shop_id:f.shopId}).update({tier:'starter'}));
 const starter=issueTestToken({shopId:f.shopId,userId:f.operatorId,tier:'starter',roles:['operator']});
 const before=await state(f);
 expect((await outcome(f,body.operation_id,starter)).body.status).toBe('recorded');expect(await state(f)).toEqual(before);
 // PLAN-ACCESS-01 B2: stowing is on Basic; only the stock rules can refuse it.
 expect((await post(f,{...body,operation_id:crypto.randomUUID()},starter)).body.error).not.toBe('COMMERCIAL_ACCESS_DENIED');
 expect((await request(app).post('/api/v1/wms/free-stow/placements').send(body)).status).toBe(401);
});
test('closed Receive placement requires proven root stock and no live assigned obligation',async()=>{
 const f=await fixture(1,false);
 await withTenant(f.shopId,trx=>trx('stow_tasks').where({shop_id:f.shopId,stow_task_id:f.taskId}).update({status:'cancelled'}));
 const b=await envelope(f,f.lasyncroUnitIds[0],f.rootCode,'B');const before=await state(f);expect((await post(f,b)).status).toBe(200);
 const after=await state(f);expect(after.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(before.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0));expect(after.tasks).toEqual(before.tasks);expect(after.units[0].current_location_code).toBe('B');
});
test('environment switch does not gate writes; FT2 lifecycle still gates writes and GET recovery remains available',async()=>{
 const f=await fixture();const b=await envelope(f);const before=await state(f);
 const priorFlag=process.env.FREE_STOW_ENABLED;
 try {
  process.env.FREE_STOW_ENABLED='false';expect((await post(f,b)).status).toBe(200);expect((await outcome(f,b.operation_id)).body.status).toBe('recorded');
 } finally { if(priorFlag===undefined) delete process.env.FREE_STOW_ENABLED; else process.env.FREE_STOW_ENABLED=priorFlag; }
 const moved=await state(f);expect(moved).not.toEqual(before);
 await withTenant(f.shopId,trx=>trx('user_lifecycle_snapshot').where({shop_id:f.shopId,user_id:f.operatorId}).update({phase:'FT1'}));
 expect((await post(f,{...b,operation_id:crypto.randomUUID()})).status).toBe(403);expect((await outcome(f,b.operation_id)).status).toBe(200);expect(await state(f)).toEqual(moved);
});
test('uncertain identities and inconsistent stock refuse with no side effects',async()=>{
 const f=await fixture();const b=await envelope(f);await withTenant(f.shopId,trx=>trx('inventory_units').where({shop_id:f.shopId,lasyncro_unit_id:b.lasyncro_unit_id}).update({identity_unverified:true}));
 const before=await state(f);expect((await post(f,b)).status).toBe(409);expect(await state(f)).toEqual(before);
 await withTenant(f.shopId,async trx=>{await trx('inventory_units').where({shop_id:f.shopId,lasyncro_unit_id:b.lasyncro_unit_id}).update({identity_unverified:false});await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);await trx('inventory_truth').where({shop_id:f.shopId,location_code:'A'}).update({on_hand_quantity:2,available_quantity:2});});
 const inconsistent=await state(f);expect((await post(f,b)).status).toBe(409);expect(await state(f)).toEqual(inconsistent);
});
test.each(['owner','admin','operator'] as const)('current %s authority can register only its own receipt',async role=>{
 const f=await fixture();const id=role==='operator'?f.operatorId:await addUser(f.shopId,role,role);const token=await tokenFor(f.shopId,id,[role]);const b=await envelope(f);
 expect((await post(f,b,token)).status).toBe(200);expect((await outcome(f,b.operation_id,token)).body).toMatchObject({status:'recorded',operator_id:id});
 if(id!==f.operatorId)expect((await outcome(f,b.operation_id)).body.status).toBe('unresolved');
});
test('forged tenant and revoked current membership cannot mutate or read an operation',async()=>{
 const f=await fixture(),other=await fixture();const b=await envelope(f);const before=await state(f);
 const forged=issueTestToken({shopId:other.shopId,userId:f.operatorId,tier:'growth',roles:['owner']});expect((await post(f,b,forged)).status).toBe(403);
 await withTenant(f.shopId,trx=>trx('shop_memberships').where({shop_id:f.shopId,user_id:f.operatorId}).delete());
 expect((await post(f,b)).status).toBe(403);expect((await outcome(f,b.operation_id)).status).toBe(403);expect(await state(f)).toEqual(before);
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
  // A positive B scope is counted to zero through the ordinary review path.
  for(const [code,n] of [['A',quantity],['B',1]] as const){
   await trx('inventory_truth').insert({shop_id:shop.shopId,lasyncro_variant_id:variantId,location_code:code,on_hand_quantity:n,available_quantity:n,reserved_quantity:0,committed_quantity:0,last_evaluated_at:new Date()});
   await trx('inventory_movements').insert({shop_id:shop.shopId,lasyncro_variant_id:variantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),movement_type:'opening_balance',quantity_delta:n,location_code:code,reference_type:'test_seed',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()});
  }
 });
 const f={...shop,token,variantId,productId,warehouseId,rootCode,barcode,lsp};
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
 return f;
}
async function quantityEnvelope(f:{token:string;barcode?:string},quantity:number,source='A',destination='B',scan=f.barcode!) {
 const r=await request(app).get('/api/v1/wms/free-stow/preview').set('Authorization',`Bearer ${f.token}`).query({source_scan:source,destination_scan:destination,product_scan:scan});
 expect({status:r.status,body:r.body}).toMatchObject({status:200});
 return {operation_id:crypto.randomUUID(),mode:'quantity' as const,representation:r.body.representation,source_scan:r.body.source_location,destination_scan:r.body.destination_location,product_scan:scan,variant_id:r.body.variant_id,quantity,custody_version:r.body.custody_version};
}

test('RC02B real counted aggregate partial/full transfers conserve stock and provenance without touching any LSU',async()=>{
 const f=await aggregateFixture(),before=await state(f);const b=await quantityEnvelope(f,3);
 expect(b.representation).toBe('aggregate_counted');expect((await post(f,b)).status).toBe(200);const after=await state(f);
 expect(after.units).toEqual(before.units);expect(after.units).toHaveLength(0);expect(after.tasks).toEqual(before.tasks);
 expect(after.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(5);expect(after.truth.find(r=>r.location_code==='A')?.on_hand_quantity).toBe(2);expect(after.truth.find(r=>r.location_code==='B')?.on_hand_quantity).toBe(3);
 const legs=after.movements.filter(r=>r.reference_id===b.operation_id);expect(legs.map(r=>Number(r.quantity_delta)).sort((a,b)=>a-b)).toEqual([-3,3]);
 expect(after.receipts[0].result).toMatchObject({representation:'aggregate_counted',quantity:3,verification:'aggregate_count',scanned_unit_ids:[]});expect(after.receipts[0].result.member_ids).toBeUndefined();expect(after.receipts[0].result.count_anchor).toEqual(expect.any(String));
 expect((await post(f,b)).status).toBe(200);expect(await state(f)).toEqual(after);expect((await post(f,{...b,quantity:2})).status).toBe(409);expect(await state(f)).toEqual(after);
 expect((await post(f,await quantityEnvelope(f,2))).status).toBe(200);const end=await state(f);expect(end.truth.find(r=>r.location_code==='A')?.on_hand_quantity).toBe(0);expect(end.truth.find(r=>r.location_code==='B')?.on_hand_quantity).toBe(5);expect(end.units).toEqual(before.units);
 expect(syncStowedQuantityToShopify).not.toHaveBeenCalled();
});
test('RC02B unproven counts, unknown post-count history and reserved buckets cannot become aggregate authority',async()=>{
 const f=await aggregateFixture(),b=await quantityEnvelope(f,1);
 await withTenant(f.shopId,trx=>trx('inventory_recount_lines').where({shop_id:f.shopId,location_code:'A'}).update({window_delta:null}));
 const before=await state(f);expect((await post(f,b)).status).toBe(409);expect(await state(f)).toEqual(before);
 const reserved=await aggregateFixture(),rb=await quantityEnvelope(reserved,1);
 await withTenant(reserved.shopId,async trx=>{await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);await trx('inventory_truth').where({shop_id:reserved.shopId,location_code:'A'}).update({reserved_quantity:1,available_quantity:4});});
 const held=await state(reserved);expect((await post(reserved,rb)).status).toBe(409);expect(await state(reserved)).toEqual(held);
 const changed=await aggregateFixture(),cb=await quantityEnvelope(changed,1);
 await withTenant(changed.shopId,trx=>trx('inventory_movements').insert({shop_id:changed.shopId,lasyncro_variant_id:changed.variantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),movement_type:'manual_adjustment',quantity_delta:1,location_code:'A',reference_type:'test_seed',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()}));
 await withTenant(changed.shopId,trx=>trx('inventory_movements').insert({shop_id:changed.shopId,lasyncro_variant_id:changed.variantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),movement_type:'damage',quantity_delta:-1,location_code:'A',reference_type:'test_seed',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()}));
 const invalid=await state(changed);expect((await post(changed,cb)).status).toBe(409);expect(await state(changed)).toEqual(invalid);
});
test('RC02B whole trusted cohort moves every member, refuses partial/labelled/uncertain members and records no individual scans',async()=>{
 const f=await fixture(3,false);const barcode=`EAN-${crypto.randomBytes(5).toString('hex')}`;
 await withTenant(f.shopId,async trx=>{await trx('variants').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId}).update({barcode});await trx('stow_tasks').where({shop_id:f.shopId,stow_task_id:f.taskId}).update({status:'cancelled'});});
 const b=await quantityEnvelope({...f,barcode},3,f.rootCode,'B',barcode);expect(b.representation).toBe('whole_cohort');const before=await state(f);
 expect((await post(f,{...b,quantity:2})).status).toBe(409);expect(await state(f)).toEqual(before);
 expect((await post(f,b)).status).toBe(200);const after=await state(f);expect(after.units).toHaveLength(3);expect(after.units.every(u=>u.status==='stowed'&&u.current_location_code==='B'&&!u.identity_unverified)).toBe(true);
 expect(after.units.map(u=>u.id)).toEqual(before.units.map(u=>u.id));expect(after.receipts[0].result.member_ids.sort()).toEqual(before.units.map(u=>u.id).sort());expect(after.receipts[0].result.scanned_unit_ids).toEqual([]);
 expect(after.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(3);expect(after.tasks).toEqual(before.tasks);
 for(const field of ['label_printed_at','identity_unverified']){
  const x=await fixture(1,false);await withTenant(x.shopId,async trx=>{await trx('variants').where({shop_id:x.shopId,lasyncro_variant_id:x.variantId}).update({barcode});await trx('stow_tasks').where({shop_id:x.shopId,stow_task_id:x.taskId}).update({status:'cancelled'});await trx('inventory_units').where({shop_id:x.shopId}).update({[field]:field==='label_printed_at'?new Date():true});});
  const r=await request(app).get('/api/v1/wms/free-stow/preview').set('Authorization',`Bearer ${x.token}`).query({source_scan:x.rootCode,destination_scan:'B',product_scan:barcode});expect(r.status).toBe(409);
 }
});
test('RC02B barcode policy, strict quantity bounds, size refusal and downgrade GET preserve current authority',async()=>{
 const f=await aggregateFixture();const b=await quantityEnvelope(f,1);
 for(const quantity of [0,-1,1.5,2147483648])expect((await post(f,{...b,quantity})).status).toBe(400);
 expect((await post(f,{...b,extra:'x'.repeat(8192)})).status).toBe(400);
 await withTenant(f.shopId,trx=>trx('shop_wms_settings').where({shop_id:f.shopId}).update({legacy_barcode_fallback_enabled:false}));
 expect((await post(f,b)).status).toBe(409);
 const lspBody=await quantityEnvelope(f,1,'A','B',f.lsp);expect((await post(f,lspBody)).status).toBe(200);
 await withTenant(f.shopId,trx=>trx('shop_subscriptions').where({shop_id:f.shopId}).update({tier:'starter'}));
 const starter=issueTestToken({shopId:f.shopId,userId:f.operatorId,tier:'starter',roles:['owner']});const before=await state(f);
 const receipt=await outcome(f,lspBody.operation_id,starter);expect(receipt.body.status).toBe('recorded');expect(Buffer.byteLength(JSON.stringify(receipt.body),'utf8')).toBeLessThanOrEqual(16384);expect(await state(f)).toEqual(before);
});

test('RC02B a post-write dependency failure rolls back both legs, custody and receipt',async()=>{
 const f=await aggregateFixture(),b=await quantityEnvelope(f,2),before=await state(f);
 const snapshots=await import('api-src/services/shop-snapshot/enqueueShopSnapshotJob');const spy=jest.spyOn(snapshots,'enqueueShopSnapshotJob').mockRejectedValueOnce(new Error('RC02B_POST_WRITE_FAILURE'));
 try{expect((await post(f,b)).status).toBe(500);expect(await state(f)).toEqual(before);expect((await outcome(f,b.operation_id)).body.status).toBe('unresolved');}finally{spy.mockRestore();}
});
test('RC02B mixed cardinality and ambiguity never silently select a representative LSU',async()=>{
 const f=await fixture(1,false);const barcode=`EAN-${crypto.randomBytes(5).toString('hex')}`;
 await withTenant(f.shopId,async trx=>{await trx('variants').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId}).update({barcode});await trx('stow_tasks').where({shop_id:f.shopId,stow_task_id:f.taskId}).update({status:'cancelled'});await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);await trx('inventory_truth').where({shop_id:f.shopId,location_code:f.rootCode}).update({on_hand_quantity:2,available_quantity:2});await trx('inventory_movements').insert({shop_id:f.shopId,lasyncro_variant_id:f.variantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),movement_type:'manual_adjustment',quantity_delta:1,location_code:f.rootCode,reference_type:'test_seed',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()});});
 const before=await state(f);expect((await request(app).get('/api/v1/wms/free-stow/preview').set('Authorization',`Bearer ${f.token}`).query({source_scan:f.rootCode,destination_scan:'B',product_scan:barcode})).status).toBe(409);expect(await state(f)).toEqual(before);
 const a=await aggregateFixture();await withTenant(a.shopId,trx=>trx('variants').insert({shop_id:a.shopId,lasyncro_variant_id:crypto.randomUUID(),lasyncro_product_id:a.productId,title:'Ambiguous',sku:'OTHER',barcode:a.barcode,unit_cost:5,status:'active'}));
 const stable=await state(a);expect((await request(app).get('/api/v1/wms/free-stow/preview').set('Authorization',`Bearer ${a.token}`).query({source_scan:'A',destination_scan:'B',product_scan:a.barcode})).status).toBe(409);expect(await state(a)).toEqual(stable);
});
test('RC02B actual whole-cohort receipt size refuses before pending intent or stock mutation',async()=>{
 const f=await fixture(416,false),barcode=`EAN-${crypto.randomBytes(5).toString('hex')}`;
 await withTenant(f.shopId,async trx=>{await trx('variants').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId}).update({barcode});await trx('stow_tasks').where({shop_id:f.shopId,stow_task_id:f.taskId}).update({status:'cancelled'});});
 const before=await state(f);const result=await request(app).get('/api/v1/wms/free-stow/preview').set('Authorization',`Bearer ${f.token}`).query({source_scan:f.rootCode,destination_scan:'B',product_scan:barcode});
 expect(result.status).toBe(413);expect(result.body.error).toBe('FREE_STOW_RECEIPT_TOO_LARGE');expect(await state(f)).toEqual(before);
});


// RC1330 quantity free stow — verify both stock representations.
async function rc1330VerifyQuantityFreeStow(
  f: Pick<Fixture, 'shopId' | 'token'>,
  body: Awaited<ReturnType<typeof quantityEnvelope>>,
  freshPreview: () => ReturnType<typeof quantityEnvelope>
) {
  const resolve = (value: typeof body) =>
    request(app)
      .post(`/api/v1/wms/free-stow/operations/${value.operation_id}/resolve-outcome`)
      .set('Authorization', `Bearer ${f.token}`)
      .send(value);

  const before = await state(f);
  const flag = process.env.FREE_STOW_ENABLED;

  try {
    process.env.FREE_STOW_ENABLED = 'false';

    const closed = await resolve(body);

    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({
      status: 'not_committed',
      operation_identity: body.operation_id,
      shop_id: f.shopId,
      operator_id: expect.any(Number),
      request: body
    });

    expect((await resolve(body)).body).toEqual(closed.body);
    expect(await state(f)).toEqual(before);

    process.env.FREE_STOW_ENABLED = 'true';

    const delayed = await post(f, body);

    expect(delayed.status).toBe(409);
    expect(delayed.body.error).toBe('SCAN_ACT_OPERATION_CLOSED');
    expect(await state(f)).toEqual(before);

    // Revalidate physical custody before issuing a new operation.
    const fresh = await freshPreview();

    expect(fresh.operation_id).not.toBe(body.operation_id);
    expect(fresh.representation).toBe(body.representation);
    expect(fresh.quantity).toBe(body.quantity);

    const moved = await post(f, fresh);
    expect(moved.status).toBe(200);

    const after = await state(f);

    expect(after.receipts).toHaveLength(before.receipts.length + 1);

    expect(
      after.truth.reduce((n, r) => n + Number(r.on_hand_quantity), 0)
    ).toBe(
      before.truth.reduce((n, r) => n + Number(r.on_hand_quantity), 0)
    );

    expect(
      after.movements.filter(r => r.reference_id === fresh.operation_id)
        .map(r => Number(r.quantity_delta)).sort((a,b) => a-b)
    ).toEqual([-fresh.quantity, fresh.quantity]);

    expect(after.tasks).toEqual(before.tasks);

    process.env.FREE_STOW_ENABLED = 'false';

    const recorded = await outcome(f, fresh.operation_id);

    expect(recorded.status).toBe(200);
    expect(recorded.body.status).toBe('recorded');
    expect(recorded.body.request).toEqual(fresh);
    expect(recorded.body.result).toEqual(moved.body);

    const recovered = await resolve(fresh);

    expect(recovered.status).toBe(200);
    expect(recovered.body).toEqual(recorded.body);
    expect(recovered.body.operator_id).toBe(closed.body.operator_id);
    expect(await state(f)).toEqual(after);

    expect(syncStowedQuantityToShopify).not.toHaveBeenCalled();

    return { before, after };

  } finally {
    if (flag === undefined) {
      delete process.env.FREE_STOW_ENABLED;
    } else {
      process.env.FREE_STOW_ENABLED = flag;
    }
  }
}

test('RC1330 quantity free stow aggregate recovery', async () => {
  const f = await aggregateFixture();
  const preview = () => quantityEnvelope(f, 3);
  const body = await preview();

  expect(body.representation).toBe('aggregate_counted');

  const { before, after } = await rc1330VerifyQuantityFreeStow(
    f, body, preview
  );

  expect(after.units).toEqual(before.units);
  expect(after.units).toHaveLength(0);

  expect(after.truth.find(r => r.location_code === 'A')?.on_hand_quantity)
    .toBe(2);

  expect(after.truth.find(r => r.location_code === 'B')?.on_hand_quantity)
    .toBe(3);
});

test('RC1330 quantity free stow whole-cohort recovery', async () => {
  const f = await fixture(3, false);
  const barcode = `EAN-${crypto.randomBytes(5).toString('hex')}`;

  await withTenant(f.shopId, async trx => {
    await trx('variants')
      .where({ shop_id: f.shopId, lasyncro_variant_id: f.variantId })
      .update({ barcode });

    await trx('stow_tasks')
      .where({ shop_id: f.shopId, stow_task_id: f.taskId })
      .update({ status: 'cancelled' });
  });

  const preview = () =>
    quantityEnvelope({...f, barcode}, 3, f.rootCode, 'B', barcode);

  const body = await preview();

  expect(body.representation).toBe('whole_cohort');

  const { before, after } = await rc1330VerifyQuantityFreeStow(
    f, body, preview
  );

  expect(after.units).toHaveLength(3);
  expect(after.units.map(u => u.id)).toEqual(before.units.map(u => u.id));

  expect(after.units.every(u =>
    u.status === 'stowed' &&
    u.current_location_code === 'B' &&
    !u.identity_unverified
  )).toBe(true);
});

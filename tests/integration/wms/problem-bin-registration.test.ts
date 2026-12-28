import {quarantineUnitToProblemBin} from 'api-src/services/inventory/problemBinQuarantine.service';
// AUTHORED ONLY: requires an accepted disposable restricted-role DB context. Never run directly.
import crypto from 'crypto';
import request from 'supertest';
import knexLib,{Knex} from 'knex';
import * as rootedMigration from '../../../apps/backend/migrations/20261209120000_0251_rooted_operational_locations';
import {repairOrphanedLocationParents} from 'api-src/services/inventory/locationHierarchyRepair.service';
import {assertLocationLifecycleEligible} from 'api-src/services/inventory/locationLifecycleEligibility.service';
import db,{setTenantContext,systemTransaction,withTenant,systemQuery} from '@lasyncro/backend-core/db.js';
import {createTenantShop} from '@lasyncro/backend-core/services/pre-tenant.service.js';
import {createApp} from 'api-src/bootstrap/express';
import {issueTestToken} from '../../unit/helpers/auth';
import {changeProblemCenterAccess,requireProblemCenterAccess} from 'api-src/services/permissions/problemCenterAccess.service';
import {registerExactUnit,inspectRegistration,inspectAggregateRegistration,inspectCohortRegistration,parseRegistrationBody,registerAggregateStock,registerCohortStock} from 'api-src/services/inventory/problemBinRegistration.service';
import {settleExactRegistration} from 'api-src/services/inventory/problemBinRegistrationResolution.service';
const app=createApp();const PB='PB-1',PB_BARCODE='PB-BARCODE-1',A1='A-1',A2='A-2';type Role='owner'|'admin'|'operator';
const previousFlag=process.env.PROBLEM_BIN_REGISTRATION_ENABLED;
beforeAll(()=>{expect(process.env.SYNCHROFLOW_DISPOSABLE_TEST_DB).toBe('1');expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_/);process.env.PROBLEM_BIN_REGISTRATION_ENABLED='true';});
afterAll(async()=>{if(previousFlag===undefined)delete process.env.PROBLEM_BIN_REGISTRATION_ENABLED;else process.env.PROBLEM_BIN_REGISTRATION_ENABLED=previousFlag;await db.destroy();});
async function addUser(shopId: number, role: Role, tag: string) {
  return withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({ shop_id: shopId, email: `pbs2-${tag}-${crypto.randomBytes(4).toString('hex')}@test.example`,
      password_hash: 'x', first_name: tag, role }).returning('id');
    const id = Number((row as any).id ?? row);
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: id, role });
    return id;
  });
}

async function createFixture(units = 4, labelled = true, received = false, split = false, withAccounting = true) {
  const unique = crypto.randomBytes(5).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `pbs2-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const ownerId = await addUser(shopId, 'owner', 'owner');
  const adminId = await addUser(shopId, 'admin', 'admin');
  const solverId = await addUser(shopId, 'operator', 'solver');
  const operatorId = await addUser(shopId, 'operator', 'plain');
  const rootCode = `WH-${shopId}-ROOT`;
  const variantId = crypto.randomUUID();
  const lsus: string[] = [];
  await withTenant(shopId, async (trx) => {
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: ownerId, phase: 'FT2', since: new Date(),
      last_event_id: crypto.randomUUID() });
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: null });
    await trx('shop_wms_settings').insert({ shop_id: shopId, bootstrap_model: 'reconcile_opening_expectation_v2' }).onConflict('shop_id').ignore();
    const warehouseId = crypto.randomUUID();
    await trx('warehouses').insert({ warehouse_id: warehouseId, shop_id: shopId, name: 'Main', root_location_code: rootCode, is_default: true, active: true });
    const loc = (location_code: string, zone_type: string | null, type = 'bin', extra: Record<string, unknown> = {}) => ({
      shop_id: shopId, warehouse_id: warehouseId, location_code, type, active: true, zone_type,
      parent_location_code: type === 'warehouse' ? null : rootCode, ...extra });
    await trx('warehouse_locations').insert([loc(rootCode, null, 'warehouse'), loc(A1, 'pick'), loc(A2, 'pick'),
      loc('S-1', 'storage', 'bin', { barcode: 'S-1-BARCODE' }), loc(PB, 'problem', 'bin', { barcode: PB_BARCODE }),
      // D-3 refusal fixtures: staging zone, unzoned legacy, inactive storage, structural storage parent.
      loc('R-1', 'receive'), loc('U-1', null), loc('S-OFF', 'storage', 'bin', { active: false }), loc('S-RACK', 'storage')]);
    await trx('warehouse_locations').insert(loc('S-RACK-1', 'storage', 'bin', { parent_location_code: 'S-RACK' }));
    const productId = crypto.randomUUID();
    await trx('products').insert({ lasyncro_product_id: productId, shop_id: shopId, title: 'S2', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ lasyncro_variant_id: variantId, lasyncro_product_id: productId, shop_id: shopId,
      sku: `PBS2-${unique}`, title: 'S2 variant', unit_cost: '5.00', status: 'active' });
    // Closed Receive lineage (inventory_units_source_anchor_xor), as in the Phase A fixture.
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `S2 supplier ${unique}`, active: true }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: (supplier as any).id ?? supplier, status: 'received' }).returning('id');
    const poId = String((po as any).id ?? po);
    const [poLine] = await trx('purchase_order_line_items').insert({ po_id: poId, shop_id: shopId, lasyncro_variant_id: variantId,
      description: 'S2 PO line', quantity_ordered: units, quantity_received: units }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: poId, status: 'closed', total_variants: 1, total_units: units }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines').insert({ shop_id: shopId, receive_job_id: String((job as any).receive_job_id ?? job),
      po_line_item_id: (poLine as any).id ?? poLine, lasyncro_variant_id: variantId, quantity_expected: units,
      quantity_accepted: units, inspection_complete: true }).returning('receive_job_line_id');
    const receiveJobLineId = String((line as any).receive_job_line_id ?? line);
    for (let i = 0; i < units; i++) {
      const id = `LSU-${crypto.randomUUID().slice(0, 12)}`;
      await trx('inventory_units').insert({ shop_id: shopId, lasyncro_variant_id: variantId, status: received ? 'received' : 'stowed', receive_sequence: i + 1,
        receive_job_line_id: receiveJobLineId, current_location_code: received ? null : split && i >= units / 2 ? A2 : A1, lasyncro_unit_id: id, identity_unverified: false, label_printed_at: labelled ? new Date() : null });
      lsus.push(id);
    }
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    if (withAccounting) for(const [location,quantity] of (split ? [[A1,units/2],[A2,units/2]] : [[received ? rootCode : A1,units]]) as Array<[string,number]>) {
    await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: location,
      on_hand_quantity: quantity, reserved_quantity: 0, committed_quantity: 0, available_quantity: quantity, last_evaluated_at: new Date() });
    await trx('inventory_movements').insert({ lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
      shop_id: shopId, lasyncro_variant_id: variantId, movement_type: 'inbound_purchase', quantity_delta: quantity,
      location_code: location, reference_type: 'test_seed', reference_id: crypto.randomUUID(), platform: 'wms',
      triggered_by: 'test_seed', occurred_at: new Date() });
    }
  });
  const token = (userId: number, roles: Role[]) => issueTestToken({ userId, shopId, tier: 'core', roles });
  return { shopId, ownerId, adminId, solverId, operatorId, variantId, lsus, rootCode,
    owner: token(ownerId, ['owner']), admin: token(adminId, ['admin']), solver: token(solverId, ['operator']),
    operator: token(operatorId, ['operator']), token };
}
type Fixture = Awaited<ReturnType<typeof createFixture>>;


async function registrationBody(f:Fixture,index=0){const proof=await withTenant(f.shopId,trx=>inspectRegistration(trx,f.shopId,f.lsus[index],PB));return {operation_id:crypto.randomUUID(),mode:'exact' as const,lasyncro_unit_id:f.lsus[index],problem_bin_location:PB,custody_version:proof.custody_version!};}
const tx=<T>(f:Fixture,fn:(trx:Knex.Transaction)=>Promise<T>)=>withTenant(f.shopId,async trx=>{await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);return fn(trx);});
async function state(f:Fixture){return withTenant(f.shopId,async trx=>({truth:await trx('inventory_truth').where({shop_id:f.shopId}).orderBy('location_code'),units:await trx('inventory_units').where({shop_id:f.shopId}).orderBy('lasyncro_unit_id'),movements:await trx('inventory_movements').where({shop_id:f.shopId}).orderBy('lasyncro_inventory_movement_id'),registrations:await trx('problem_bin_registration_operations').where({shop_id:f.shopId}),settlements:await trx('problem_bin_registration_resolutions').where({shop_id:f.shopId}),incidents:await trx('problem_center_tasks').where({shop_id:f.shopId})}));}
const auth=(token:string)=>({Authorization:`Bearer ${token}`});

// Historical receipt fixtures exercise the original custody services directly.
// Settlement and outcome APIs below still run through the real Express app.
async function historicalResult(work: () => Promise<unknown>) {
  try {
    return { status: 200, body: await work() as any };
  } catch (error) {
    const failure = error as { statusCode?: number; errorCode?: string; code?: string };
    if (failure.statusCode) return { status: failure.statusCode, body: { code: failure.errorCode } };
    if (['P0001', '23505', '55P03'].includes(failure.code ?? '')) {
      return { status: 409, body: { code: failure.errorCode } };
    }
    throw error;
  }
}

function historicalRegistration(f: Fixture, value: unknown, actor = f.operatorId) {
  const body = parseRegistrationBody(value);
  if (!body) return Promise.resolve({ status: 400, body: { code: 'INVALID_REGISTRATION' } });
  return historicalResult(() => tx(f, trx => {
    if (body.mode === 'exact') return registerExactUnit(trx, f.shopId, actor, body);
    if (body.representation === 'whole_cohort') return registerCohortStock(trx, f.shopId, actor, body);
    return registerAggregateStock(trx, f.shopId, actor, body);
  }));
}

function historicalAggregatePreview(f: Fixture, scan: string, source: string) {
  return historicalResult(() => tx(f, trx => inspectAggregateRegistration(trx, f.shopId, f.operatorId, scan, source, PB)));
}

test('retired Problem Bin registration and preview routes refuse requests without effects', async () => {
  const f = await createFixture(1);
  const before = await state(f);
  const base = '/api/v1/wms/problem-bin';
  const registration = await request(app).post(`${base}/registrations`).set(auth(f.owner)).send(await registrationBody(f));
  const preview = await request(app).get(`${base}/registration-preview`).set(auth(f.owner)).query({ lasyncro_unit_id: f.lsus[0], problem_bin_location: PB });
  expect(registration.status).toBe(404);
  expect(preview.status).toBe(404);
  expect(await state(f)).toEqual(before);
});


test('standard operator registers exact custody without an incident, then authorized operator releases independently',async()=>{
 const f=await createFixture(1),body=await registrationBody(f);const before=await state(f);
 const r=await historicalRegistration(f, body);expect(r.status).toBe(200);
 const after=await state(f);expect(after.incidents).toHaveLength(0);expect(after.registrations).toHaveLength(1);expect(after.movements).toHaveLength(before.movements.length+2);expect(after.units[0].status).toBe('quarantined');
 expect((await request(app).get('/api/v1/wms/problem-center').set(auth(f.operator))).status).toBe(403);
 await withTenant(f.shopId,trx=>changeProblemCenterAccess(trx,f.shopId,f.ownerId,f.solverId,true));
 const pc=await request(app).get('/api/v1/wms/problem-center').set(auth(f.solver));expect(pc.status).toBe(200);expect(pc.body.custody).toEqual(expect.arrayContaining([expect.objectContaining({id:body.operation_id,kind:'registration',quantity:1})]));
 const settle={operation_id:crypto.randomUUID(),problem_bin_scan:PB_BARCODE,lasyncro_unit_id:body.lasyncro_unit_id,destination_scan:A2};
 const release=await request(app).post(`/api/v1/wms/problem-bin/registrations/${body.operation_id}/release`).set(auth(f.solver)).send(settle);expect(release.status).toBe(200);
 const settled=await state(f);expect(settled.settlements).toHaveLength(1);expect(settled.units[0].status).toBe('stowed');expect(settled.units[0].current_location_code).toBe(A2);expect(settled.incidents).toHaveLength(0);
 expect(settled.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(before.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0));
 const refused=await request(app).post(`/api/v1/wms/problem-bin/registrations/${body.operation_id}/write-off`).set(auth(f.solver)).send({operation_id:crypto.randomUUID(),problem_bin_scan:PB,lasyncro_unit_id:body.lasyncro_unit_id,write_off_reason:'damaged'});expect([refused.status,refused.body.code]).toEqual([403,'ACTION_FORBIDDEN']);expect(await state(f)).toEqual(settled);
});
// SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001: supersedes the granted-operator write-off contract; write-off is owner/admin only.
test('exact write-off: granted operator is refused 403 ACTION_FORBIDDEN without effects; admin writes off and its outcome survives Starter and disabled writes',async()=>{
 const f=await createFixture(1),body=await registrationBody(f);await tx(f,trx=>registerExactUnit(trx,f.shopId,f.operatorId,body));
 await withTenant(f.shopId,trx=>changeProblemCenterAccess(trx,f.shopId,f.adminId,f.solverId,true));
 const refusedBody={operation_id:crypto.randomUUID(),problem_bin_scan:PB,lasyncro_unit_id:body.lasyncro_unit_id,write_off_reason:'defective'};
 const unchanged=await state(f);const refused=await request(app).post(`/api/v1/wms/problem-bin/registrations/${body.operation_id}/write-off`).set(auth(f.solver)).send(refusedBody);
 expect(refused.status).toBe(403);expect(refused.body.code).toBe('ACTION_FORBIDDEN');expect(await state(f)).toEqual(unchanged);
 const settlement={operation_id:crypto.randomUUID(),registration_id:body.operation_id,action:'write_off' as const,lasyncro_unit_id:body.lasyncro_unit_id,problem_bin_scan:PB,write_off_reason:'defective' as const};
 const settled=await tx(f,trx=>settleExactRegistration(trx,f.shopId,f.adminId,settlement));expect(settled).toMatchObject({authority:'management',outcome:'written_off'});
 await withTenant(f.shopId,async trx=>{await trx('shop_subscriptions').where({shop_id:f.shopId}).update({tier:'starter'});});process.env.PROBLEM_BIN_REGISTRATION_ENABLED='false';
 try {const r=await request(app).get(`/api/v1/wms/problem-bin/registration-resolutions/${settlement.operation_id}/outcome`).set(auth(f.admin));expect(r.status).toBe(200);expect(r.body.request).toEqual(settlement);expect(r.body.result.remaining_quantity).toBe(0);expect((await state(f)).units[0].status).toBe('written_off');}
 finally {process.env.PROBLEM_BIN_REGISTRATION_ENABLED='true';}
});
test('changed custody, identity and protected ownership refuse without partial writes',async()=>{
 const f=await createFixture(1),body=await registrationBody(f);await withTenant(f.shopId,trx=>trx('inventory_units').where({shop_id:f.shopId,lasyncro_unit_id:body.lasyncro_unit_id}).update({identity_unverified:true}));const before=await state(f);
 await expect(tx(f,trx=>registerExactUnit(trx,f.shopId,f.operatorId,body))).rejects.toThrow();expect(await state(f)).toEqual(before);
});
test('cross-tenant/actor outcomes are indistinguishable unresolved and receipts remain immutable',async()=>{
 const f=await createFixture(1),body=await registrationBody(f);await tx(f,trx=>registerExactUnit(trx,f.shopId,f.operatorId,body));
 const other=await createFixture(1);for(const token of [f.solver,other.operator]){const r=await request(app).get(`/api/v1/wms/problem-bin/registrations/${body.operation_id}/outcome`).set(auth(token));expect(r.status).toBe(200);expect(r.body).toEqual({status:'unresolved',operation_identity:body.operation_id});}
 await expect(withTenant(f.shopId,trx=>trx('problem_bin_registration_operations').where({shop_id:f.shopId}).update({result:{}}))).rejects.toThrow();
});

// SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001: supersedes the granted-operator write-off contract; write-off is owner/admin only.
test('legacy exact custody retains its receipt bytes; granted operator write-off is refused and owner write-off succeeds',async()=>{
 const f=await createFixture(1);const oldFlag=process.env.PROBLEM_BIN_QUARANTINE_ENABLED;process.env.PROBLEM_BIN_QUARANTINE_ENABLED='true';
 let legacy:any;try{legacy=await tx(f,trx=>quarantineUnitToProblemBin(trx,{shopId:f.shopId,actorId:f.operatorId,lasyncroUnitId:f.lsus[0],problemBinScan:PB,deviceEventId:crypto.randomUUID(),quarantineReason:'routine'}));}finally{if(oldFlag===undefined)delete process.env.PROBLEM_BIN_QUARANTINE_ENABLED;else process.env.PROBLEM_BIN_QUARANTINE_ENABLED=oldFlag;}
 const before=await withTenant(f.shopId,trx=>trx('problem_bin_custody_events').where({shop_id:f.shopId}).first());
 await withTenant(f.shopId,trx=>changeProblemCenterAccess(trx,f.shopId,f.ownerId,f.solverId,true));
 const unchanged=await state(f);const denied=await request(app).post(`/api/v1/wms/problem-bin/incidents/${legacy.problem_task_id}/write-off`).set(auth(f.solver)).send({device_event_id:crypto.randomUUID(),problem_bin_scan:PB_BARCODE,lasyncro_unit_id:f.lsus[0],write_off_reason:'damaged'});
 expect(denied.status).toBe(403);expect(denied.body.code).toBe('ACTION_FORBIDDEN');expect(await state(f)).toEqual(unchanged);
 const operation=crypto.randomUUID();const r=await request(app).post(`/api/v1/wms/problem-bin/incidents/${legacy.problem_task_id}/write-off`).set(auth(f.owner)).send({device_event_id:operation,problem_bin_scan:PB_BARCODE,lasyncro_unit_id:f.lsus[0],write_off_reason:'damaged'});expect(r.status).toBe(200);
 expect(await withTenant(f.shopId,trx=>trx('problem_bin_custody_events').where({shop_id:f.shopId}).first())).toEqual(before);
 const out=await request(app).get(`/api/v1/wms/problem-bin/resolution-operations/${operation}/outcome`).set(auth(f.owner));expect(out.status).toBe(200);expect(out.body.request).toMatchObject({operation_id:operation,problem_task_id:legacy.problem_task_id,action:'write_off',problem_bin_scan:PB_BARCODE});expect(out.body.result.authority).toBe('management');
});
// Owner-ratified (SF-INTEGRATION-COMBINED-MIGRATION-REHEARSAL-001 F2): an already-stowed, independently
// eligible LSU may be registered while sibling units await Stow; outstanding task-owned stock stays protected.
const pendingInboundStow=(f:Fixture)=>withTenant(f.shopId,async trx=>{const unit=await trx('inventory_units').where({shop_id:f.shopId,lasyncro_unit_id:f.lsus[0]}).first();const [row]=await trx('stow_tasks').insert({shop_id:f.shopId,lasyncro_variant_id:f.variantId,receive_job_line_id:unit.receive_job_line_id,quantity:1,location_code:A2,status:'pending',trigger:'inbound_stock'}).returning('*');return row;});
const stowTask=(f:Fixture,id:string)=>withTenant(f.shopId,trx=>trx('stow_tasks').where({shop_id:f.shopId,stow_task_id:id}).first());
test('aggregate payload is refused without registration effects',async()=>{
 const f=await createFixture(1),body=await registrationBody(f);const before=await state(f);
 expect((await historicalRegistration(f, {...body,mode:'quantity',quantity:1})).status).toBe(400);expect(await state(f)).toEqual(before);
});
test('outstanding task-owned stock (unstowed unit with pending inbound Stow) is refused without registration effects',async()=>{
 const f=await createFixture(1,true,true),body=await registrationBody(f);const task=await pendingInboundStow(f);const before=await state(f);
 await expect(tx(f,trx=>registerExactUnit(trx,f.shopId,f.operatorId,body))).rejects.toMatchObject({errorCode:'FREE_STOW_ASSIGNED_STOW_REQUIRED'});
 expect(await state(f)).toEqual(before);expect(await stowTask(f,task.stow_task_id)).toEqual(task);
});
test('already-stowed eligible LSU registers while a sibling awaits Stow, with zero accounting mutations',async()=>{
 const f=await createFixture(1),body=await registrationBody(f);const task=await pendingInboundStow(f);const before=await state(f);
 await tx(f,trx=>registerExactUnit(trx,f.shopId,f.operatorId,body));
 const after=await state(f);
 expect(after.registrations).toHaveLength(before.registrations.length+1);
 expect(after.units[0].lasyncro_unit_id).toBe(body.lasyncro_unit_id);expect(after.units[0].current_location_code).not.toBe(before.units[0].current_location_code);
 const totals=(rows:any[])=>['on_hand_quantity','available_quantity','reserved_quantity','committed_quantity'].map(k=>rows.reduce((n,r)=>n+Number(r[k]),0));
 expect(totals(after.truth)).toEqual(totals(before.truth));
 const added=after.movements.filter((m:any)=>!before.movements.some((b:any)=>b.lasyncro_inventory_movement_id===m.lasyncro_inventory_movement_id));
 expect(added.reduce((n:number,m:any)=>n+Number(m.quantity_delta),0)).toBe(0);
 expect(after.settlements).toEqual(before.settlements);expect(after.incidents).toEqual(before.incidents);
 expect(await stowTask(f,task.stow_task_id)).toEqual(task);
});

// I2A AUTHORING ONLY. Recount authority is established through real routes;
// a raw positive projection or absence of LSUs is never the admission proof.
async function countedRegistrationFixture(counted=true) {
 const f=await createFixture(1),variantId=crypto.randomUUID(),sku=`AGG-${crypto.randomUUID()}`,source='AGG-SRC';
 await withTenant(f.shopId,async trx=>{
  const wh=await trx('warehouses').where({shop_id:f.shopId,root_location_code:f.rootCode}).first();
  await trx('warehouse_locations').insert({shop_id:f.shopId,warehouse_id:wh.warehouse_id,location_code:source,type:'bin',zone_type:'storage',parent_location_code:f.rootCode,active:true});
  const productId=crypto.randomUUID();await trx('products').insert({shop_id:f.shopId,lasyncro_product_id:productId,title:'Aggregate registration',status:'active',product_type:'physical'});
  await trx('variants').insert({shop_id:f.shopId,lasyncro_product_id:productId,lasyncro_variant_id:variantId,title:'Counted stock',sku,barcode:sku,unit_cost:5,status:'active'});
  await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);
  await trx('inventory_truth').insert({shop_id:f.shopId,lasyncro_variant_id:variantId,location_code:source,on_hand_quantity:5,available_quantity:5,reserved_quantity:0,committed_quantity:0,last_evaluated_at:new Date()});
  await trx('inventory_movements').insert({shop_id:f.shopId,lasyncro_variant_id:variantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),movement_type:'opening_balance',quantity_delta:5,location_code:source,reference_type:'test_seed',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()});
  await trx('user_lifecycle_snapshot').insert({shop_id:f.shopId,user_id:f.operatorId,phase:'FT2',since:new Date(),last_event_id:crypto.randomUUID()}).onConflict().ignore();
 });
 if(!counted)return {...f,aggregateVariantId:variantId,sku,source};
 const create=await request(app).post('/api/v1/wms/recount-tasks').set(auth(f.owner)).send({scope:'location',location_code:source});expect(create.status).toBe(201);
 const id=create.body.task.recount_task_id;
 const recountClaim=await request(app).post(`/api/v1/wms/recount-tasks/${id}/claim`).set(auth(f.owner)).send({operation_id:crypto.randomUUID(),claim_generation:null});expect(recountClaim.status).toBe(200);const recountGeneration=recountClaim.body.claim_generation;expect(typeof recountGeneration).toBe('string');
 const line=await withTenant(f.shopId,trx=>trx('inventory_recount_lines').where({shop_id:f.shopId,recount_task_id:id,lasyncro_variant_id:variantId}).first());expect(line).toBeDefined();
 expect((await request(app).post(`/api/v1/wms/recount-tasks/${id}/lines/${line.recount_line_id}/count`).set(auth(f.owner)).send({counted_quantity:5,count_method:'bin_quantity',operation_id:crypto.randomUUID(),claim_generation:recountGeneration})).status).toBe(200);
 const close=await request(app).post(`/api/v1/wms/recount-tasks/${id}/close`).set(auth(f.owner)).send({operation_id:crypto.randomUUID(),claim_generation:recountGeneration});expect(close.status).toBe(200);expect((await withTenant(f.shopId,trx=>trx('inventory_recount_tasks').where({shop_id:f.shopId,recount_task_id:id}).first('status'))).status).toBe('committed');
 return {...f,aggregateVariantId:variantId,sku,source};
}
type AggregateFixture=Awaited<ReturnType<typeof countedRegistrationFixture>>;
async function aggregateRequest(f:AggregateFixture,quantity:number) {
 const preview=await historicalAggregatePreview(f, f.sku, f.source);
 expect(preview.status).toBe(200);expect(preview.body).toMatchObject({mode:'quantity',representation:'aggregate_counted',variant_id:f.aggregateVariantId,source_location:f.source,problem_bin_location:PB});
 return {operation_id:crypto.randomUUID(),mode:'quantity',representation:'aggregate_counted',product_scan:f.sku,variant_id:f.aggregateVariantId,source_location:f.source,problem_bin_location:PB,quantity,custody_version:preview.body.custody_version};
}
async function aggregateState(f:AggregateFixture) {
 return withTenant(f.shopId,async trx=>({
  truth:await trx('inventory_truth').where({shop_id:f.shopId,lasyncro_variant_id:f.aggregateVariantId}).orderBy('location_code'),
  units:await trx('inventory_units').where({shop_id:f.shopId}).orderBy('id'),
  movements:await trx('inventory_movements').where({shop_id:f.shopId,lasyncro_variant_id:f.aggregateVariantId}).orderBy('lasyncro_inventory_movement_id'),
  registrations:await trx('problem_bin_registration_operations').where({shop_id:f.shopId}).orderBy('operation_id'),
  balances:await trx('problem_bin_registration_balances').where({shop_id:f.shopId}).orderBy('registration_id'),
  incidents:await trx('problem_center_tasks').where({shop_id:f.shopId}).orderBy('problem_task_id')
 }));
}
test('I2A independent partial-source lots conserve truth and ledger, without LSU or incident mutation',async()=>{
 const f=await countedRegistrationFixture(),before=await aggregateState(f),a=await aggregateRequest(f,3);
 const post=()=>historicalRegistration(f, a);
 const first=await post();expect(first.status).toBe(200);expect(first.body).toMatchObject({registration_id:a.operation_id,quantity:3,representation:'aggregate_counted',source_quantity_before:5,problem_bin_quantity_before:0});
 expect(first.body.movement_ids).toHaveLength(2);expect(first.body.lasyncro_unit_id).toBeUndefined();
 const after=await aggregateState(f);expect(after.units).toEqual(before.units);expect(after.incidents).toEqual(before.incidents);
 expect(after.balances).toEqual([expect.objectContaining({registration_id:a.operation_id,original_quantity:3,remaining_quantity:3,released_quantity:0,written_off_quantity:0,version:0})]);
 expect(after.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(5);
 expect(after.movements.filter(m=>m.reference_id===a.operation_id).map(m=>Number(m.quantity_delta)).sort((x,y)=>x-y)).toEqual([-3,3]);
 expect((await post()).body).toEqual(first.body);expect(await aggregateState(f)).toEqual(after);
 const b=await aggregateRequest(f,2);expect((await historicalRegistration(f, b)).status).toBe(200);
 const full=await aggregateState(f);expect(full.balances).toHaveLength(2);expect(full.balances.reduce((n,r)=>n+r.remaining_quantity,0)).toBe(5);
 expect(full.truth.find(r=>r.location_code===f.source)?.on_hand_quantity).toBe(0);expect(full.truth.find(r=>r.location_code===PB)?.on_hand_quantity).toBe(5);
 expect(full.units).toEqual(before.units);expect(full.incidents).toEqual(before.incidents);
 await expect(withTenant(f.shopId,trx=>trx('problem_bin_registration_balances').where({shop_id:f.shopId,registration_id:a.operation_id}).update({remaining_quantity:0,written_off_quantity:3,version:1}))).rejects.toThrow();
 await expect(withTenant(f.shopId,trx=>trx('problem_bin_registration_operations').where({shop_id:f.shopId,operation_id:a.operation_id}).update({result:{}}))).rejects.toThrow();
});
test('I2A stale proof, excess Q, representation forgery and replay conflicts leave all state unchanged',async()=>{
 const f=await countedRegistrationFixture(),a=await aggregateRequest(f,2),stale=await aggregateRequest(f,1);
 expect((await historicalRegistration(f, a)).status).toBe(200);
 const before=await aggregateState(f);
 expect((await historicalRegistration(f, stale)).status).toBe(409);
 expect((await historicalRegistration(f, {...a,quantity:1})).status).toBe(409);
 expect((await historicalRegistration(f, a, f.ownerId)).status).toBe(409);
 const excess=await aggregateRequest(f,4);expect((await historicalRegistration(f, excess)).status).toBe(409);
 expect((await historicalRegistration(f, {...excess,representation:'whole_cohort'})).status).toBe(400);
 expect(await aggregateState(f)).toEqual(before);
});
test('I2A unknown history cannot authorize aggregate registration',async()=>{
 const f=await countedRegistrationFixture(),body=await aggregateRequest(f,1);
 await withTenant(f.shopId,trx=>trx('inventory_movements').insert({shop_id:f.shopId,lasyncro_variant_id:f.aggregateVariantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),movement_type:'manual_adjustment',quantity_delta:1,location_code:f.source,reference_type:'test_unknown',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()}));
 await withTenant(f.shopId,trx=>trx('inventory_movements').insert({shop_id:f.shopId,lasyncro_variant_id:f.aggregateVariantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),movement_type:'damage',quantity_delta:-1,location_code:f.source,reference_type:'test_unknown',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()}));
 const before=await aggregateState(f);expect((await historicalRegistration(f, body)).status).toBe(409);expect(await aggregateState(f)).toEqual(before);
});
test('I2A a later transaction failure rolls back transfer, ledger, balance and receipt atomically',async()=>{
 const f=await countedRegistrationFixture(),body=await aggregateRequest(f,2),before=await aggregateState(f);
 // A real transaction failure after service success must roll back every effect.
 await expect(tx(f,async trx=>{
  const {registerAggregateStock}=await import('api-src/services/inventory/problemBinRegistration.service');
  await registerAggregateStock(trx,f.shopId,f.operatorId,body as any);
  const balance=await trx('problem_bin_registration_balances').where({shop_id:f.shopId,registration_id:body.operation_id}).first();expect(balance.remaining_quantity).toBe(2);
  await trx('problem_bin_registration_balances').insert({shop_id:f.shopId,registration_id:body.operation_id,original_quantity:1,remaining_quantity:1});
 })).rejects.toThrow();expect(await aggregateState(f)).toEqual(before);
});
test('I2A immutable same-actor GET survives disabled writes and Starter; foreign actors remain unresolved',async()=>{
 const f=await countedRegistrationFixture(),body=await aggregateRequest(f,2);
 const registered=await historicalRegistration(f, body);expect(registered.status).toBe(200);
 await withTenant(f.shopId,trx=>trx('shop_subscriptions').where({shop_id:f.shopId}).update({tier:'starter'}));process.env.PROBLEM_BIN_REGISTRATION_ENABLED='false';
 try{
  const before=await aggregateState(f),url=`/api/v1/wms/problem-bin/registrations/${body.operation_id}/outcome`;
  const outcome=await request(app).get(url).set(auth(f.operator));expect(outcome.status).toBe(200);expect(outcome.headers['cache-control']).toBe('no-store');expect(outcome.body).toMatchObject({status:'recorded',operator_id:f.operatorId,request:body,result:registered.body});
  const foreign=await request(app).get(url).set(auth(f.owner));expect(foreign.body).toEqual({status:'unresolved',operation_identity:body.operation_id});
  // Basic has no member seats, so only the owner can start work: an operator is refused before the request is read.
  const seatless=await request(app).post('/api/v1/wms/problem-bin/physical-presence').set(auth(f.operator)).send({});
  expect(seatless.status).toBe(403);expect(seatless.body.code).toBe('WORK_SEAT_REQUIRED');
  // PLAN-ACCESS-01 B2: Basic reaches this route; the empty request itself is refused, exactly as on Core.
  const refused=await request(app).post('/api/v1/wms/problem-bin/physical-presence').set(auth(f.owner)).send({});
  expect(refused.status).toBe(400);expect(refused.body.code).toBe('PROBLEM_BIN_INVALID_OPERATION');
  expect(await aggregateState(f)).toEqual(before);
 }finally{process.env.PROBLEM_BIN_REGISTRATION_ENABLED='true';}
});

test('I2A reserved stock refuses and database forgery cannot create a receipt or balance',async()=>{
 const f=await countedRegistrationFixture(),body=await aggregateRequest(f,1);
 await withTenant(f.shopId,async trx=>{
  await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);
  await trx('inventory_truth').where({shop_id:f.shopId,lasyncro_variant_id:f.aggregateVariantId,location_code:f.source}).update({reserved_quantity:1,available_quantity:4});
  await trx('inventory_movements').insert({shop_id:f.shopId,lasyncro_variant_id:f.aggregateVariantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),movement_type:'reservation_hold',quantity_delta:1,location_code:f.source,reference_type:'test_reservation',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()});
 });
 const before=await aggregateState(f);expect((await historicalRegistration(f, body)).status).toBe(409);
 await expect(withTenant(f.shopId,trx=>trx('problem_bin_registration_operations').insert({shop_id:f.shopId,operation_id:body.operation_id,operator_id:f.operatorId,lasyncro_unit_id:null,request:body,result:{context:'problem_bin_registration',mode:'quantity',representation:'aggregate_counted',operation_id:body.operation_id,registration_id:body.operation_id,variant_id:f.aggregateVariantId,source_location:f.source,problem_bin_location:PB,quantity:1,custody_version:body.custody_version,count_anchor:crypto.randomUUID(),movement_ids:[crypto.randomUUID(),crypto.randomUUID()]}}))).rejects.toThrow();
 expect(await aggregateState(f)).toEqual(before);
});
test('I2A forced RLS hides other-tenant lots and rejects foreign balance inserts',async()=>{
 const f=await countedRegistrationFixture(),body=await aggregateRequest(f,1);expect((await historicalRegistration(f, body)).status).toBe(200);
 const other=await createFixture(1);
 const hidden=await withTenant(other.shopId,trx=>trx('problem_bin_registration_balances').where({shop_id:f.shopId,registration_id:body.operation_id}));expect(hidden).toHaveLength(0);
 await expect(withTenant(other.shopId,trx=>trx('problem_bin_registration_balances').insert({shop_id:f.shopId,registration_id:body.operation_id,original_quantity:1,remaining_quantity:1}))).rejects.toThrow();
 expect((await aggregateState(f)).balances).toHaveLength(1);
});
test('I2A overlapping registrations visibly serialize and the stale loser adds no effects',async()=>{
 const f=await countedRegistrationFixture(),a=await aggregateRequest(f,3),b=await aggregateRequest(f,3);
 const first=await db.transaction(),second=await db.transaction();
 try{
  for(const trx of [first,second]){await trx.raw("SELECT set_config('app.current_tenant',?,true)",[String(f.shopId)]);await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);}
  const {registerAggregateStock}=await import('api-src/services/inventory/problemBinRegistration.service');
  await registerAggregateStock(first,f.shopId,f.operatorId,a as any);
  const pid=Number((await second.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  const attempt=registerAggregateStock(second,f.shopId,f.operatorId,b as any).then(()=>({ok:true}),error=>({ok:false,error}));
  let observed=false;for(let i=0;i<500;i++){const wait=await systemQuery(db.raw('SELECT cardinality(pg_blocking_pids(?)) AS n',[pid]));if(Number(wait.rows[0].n)>0){observed=true;break;}}
  expect(observed).toBe(true);await first.commit();expect((await attempt).ok).toBe(false);await second.rollback();
  const after=await aggregateState(f);expect(after.registrations).toHaveLength(1);expect(after.balances).toHaveLength(1);expect(after.movements.filter(m=>m.reference_type==='problem_bin_registration')).toHaveLength(2);
  expect(after.truth.find(r=>r.location_code===f.source)?.on_hand_quantity).toBe(2);expect(after.truth.find(r=>r.location_code===PB)?.on_hand_quantity).toBe(3);
 }finally{if(!first.isCompleted())await first.rollback();if(!second.isCompleted())await second.rollback();}
});

test('I2A raw aggregate totals and labelled exact inventory never become counted-source authority',async()=>{
 const f=await countedRegistrationFixture(false),before=await aggregateState(f);
 const uncounted=await historicalAggregatePreview(f, f.sku, f.source);expect(uncounted.status).toBe(409);
 const variant=await withTenant(f.shopId,trx=>trx('variants').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId}).first());
 const labelled=await historicalAggregatePreview(f, variant.sku, A1);expect(labelled.status).toBe(409);
 expect(await aggregateState(f)).toEqual(before);
});

// Authorized Recount workflow helper: create, claim, count and finish with per-operation identities.
// A variance on aggregate stock is accepted only through owner review after a prior matching count anchored it.
async function recountLocation(f:{shopId:number;owner:string},variantId:string,location:string,counted:number,review:boolean){
 const create=await request(app).post('/api/v1/wms/recount-tasks').set(auth(f.owner)).send({scope:'location',location_code:location});expect(create.status).toBe(201);const id=create.body.task.recount_task_id;
 const recountClaim=await request(app).post(`/api/v1/wms/recount-tasks/${id}/claim`).set(auth(f.owner)).send({operation_id:crypto.randomUUID(),claim_generation:null});expect(recountClaim.status).toBe(200);const recountGeneration=recountClaim.body.claim_generation;expect(typeof recountGeneration).toBe('string');
 const line=await withTenant(f.shopId,trx=>trx('inventory_recount_lines').where({shop_id:f.shopId,recount_task_id:id,lasyncro_variant_id:variantId}).first());expect(line).toBeDefined();
 expect((await request(app).post(`/api/v1/wms/recount-tasks/${id}/lines/${line.recount_line_id}/count`).set(auth(f.owner)).send({counted_quantity:counted,count_method:'bin_quantity',operation_id:crypto.randomUUID(),claim_generation:recountGeneration})).status).toBe(200);
 expect((await request(app).post(`/api/v1/wms/recount-tasks/${id}/close`).set(auth(f.owner)).send({operation_id:crypto.randomUUID(),claim_generation:recountGeneration})).status).toBe(200);
 const status=async()=>(await withTenant(f.shopId,trx=>trx('inventory_recount_tasks').where({shop_id:f.shopId,recount_task_id:id}).first('status'))).status;
 if(review){
  expect(await status()).toBe('manual_review');
  expect((await request(app).post(`/api/v1/wms/recount-tasks/${id}/lines/${line.recount_line_id}/review`).set(auth(f.owner)).send({decision:'accept',variance_reason:'count_error'})).status).toBe(200);
  expect((await request(app).post(`/api/v1/wms/recount-tasks/${id}/commit`).set(auth(f.owner)).send({})).status).toBe(200);
 }
 expect(await status()).toBe('committed');
}
// I2B authoring only: all executions require a separately accepted disposable DB.
async function countedReleaseDestination(f:AggregateFixture) {
 await withTenant(f.shopId,async trx=>{
  await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);
  // Legitimate positive opening stock with a matching ledger row; the real Recount workflow below anchors it, then counts it to zero.
  await trx('inventory_truth').insert({shop_id:f.shopId,lasyncro_variant_id:f.aggregateVariantId,location_code:A2,on_hand_quantity:1,available_quantity:1,reserved_quantity:0,committed_quantity:0,last_evaluated_at:new Date()});
  await trx('inventory_movements').insert({shop_id:f.shopId,lasyncro_variant_id:f.aggregateVariantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),movement_type:'opening_balance',quantity_delta:1,location_code:A2,reference_type:'test_seed',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()});
 });
 await recountLocation(f,f.aggregateVariantId,A2,1,false);
 await recountLocation(f,f.aggregateVariantId,A2,0,true);
 expect(await withTenant(f.shopId,trx=>trx('inventory_truth').where({shop_id:f.shopId,lasyncro_variant_id:f.aggregateVariantId,location_code:A2}).first('on_hand_quantity','available_quantity'))).toEqual({on_hand_quantity:0,available_quantity:0});
}
async function aggregateSettlementFixture() {
 const f=await countedRegistrationFixture();await countedReleaseDestination(f);
 const registration=await aggregateRequest(f,5);expect((await historicalRegistration(f, registration)).status).toBe(200);
 await withTenant(f.shopId,trx=>changeProblemCenterAccess(trx,f.shopId,f.ownerId,f.operatorId,true));
 return {...f,registration};
}
type SettlementFixture=Awaited<ReturnType<typeof aggregateSettlementFixture>>;
function settlementBody(f:SettlementFixture,quantity:number,expected_version:number) {
 return {operation_id:crypto.randomUUID(),mode:'quantity',representation:'aggregate_counted',variant_id:f.aggregateVariantId,problem_bin_scan:PB_BARCODE,product_scan:f.sku,quantity,expected_version};
}
// Each action is sent by its authorized actor: release by the granted operator,
// write-off by the owner (loss decisions are owner/admin only).
const aggregateSettle=(f:SettlementFixture,body:Record<string,unknown>,action='release',registrationId=f.registration.operation_id)=>request(app).post(`/api/v1/wms/problem-bin/registrations/${registrationId}/${action}`).set(auth(action==='write-off'?f.owner:f.operator)).send(body);
async function settlementState(f:SettlementFixture) {return {...await aggregateState(f),settlements:await withTenant(f.shopId,trx=>trx('problem_bin_registration_resolutions').where({shop_id:f.shopId}).orderBy('operation_id'))};}
test('I2B separate partial release/write-off/full release conserve lot totals and historical receipts',async()=>{
 const f=await aggregateSettlementFixture(),before=await settlementState(f);
 const a={...settlementBody(f,2,0),destination_scan:A2};const first=await aggregateSettle(f,a);expect(first.status).toBe(200);
 expect(first.body).toMatchObject({registration_id:f.registration.operation_id,quantity:2,original_quantity:5,remaining_quantity:3,released_quantity:2,written_off_quantity:0,balance_version:1});
 const pc=await request(app).get('/api/v1/wms/problem-center').set(auth(f.operator));expect(pc.status).toBe(200);expect(pc.body.custody).toEqual(expect.arrayContaining([expect.objectContaining({id:f.registration.operation_id,representation:'aggregate_counted',quantity:3,remaining_quantity:3,original_quantity:5,released_quantity:2,written_off_quantity:0,expected_version:1})]));
 const writeOff=await aggregateSettle(f,{...settlementBody(f,1,1),write_off_reason:'damaged'},'write-off');expect(writeOff.status).toBe(200);expect(writeOff.body).toMatchObject({remaining_quantity:2,released_quantity:2,written_off_quantity:1,balance_version:2});
 const full=await aggregateSettle(f,{...settlementBody(f,2,2),destination_scan:A2});expect(full.status).toBe(200);expect(full.body).toMatchObject({remaining_quantity:0,released_quantity:4,written_off_quantity:1,balance_version:3});
 const after=await settlementState(f);expect(after.settlements).toHaveLength(3);expect(after.balances).toEqual([expect.objectContaining({original_quantity:5,remaining_quantity:0,released_quantity:4,written_off_quantity:1,version:3})]);
 expect(after.units).toEqual(before.units);expect(after.incidents).toEqual(before.incidents);expect(after.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(4);
 expect((await aggregateSettle(f,a)).body).toEqual(first.body);expect(await settlementState(f)).toEqual(after);
 const projection=await request(app).get('/api/v1/wms/problem-center').set(auth(f.operator));expect(projection.body.custody.some((r:any)=>r.id===f.registration.operation_id)).toBe(false);
 const outcome=await request(app).get(`/api/v1/wms/problem-bin/registration-resolutions/${a.operation_id}/outcome`).set(auth(f.operator));expect(outcome.body.result).toEqual(first.body);expect(outcome.body.request).toEqual({...a,registration_id:f.registration.operation_id,action:'release'});
});
test('I2B overdraw, stale/invalid versions, physical mismatch and replay conflicts have no effects',async()=>{
 const f=await aggregateSettlementFixture(),a={...settlementBody(f,2,0),destination_scan:A2};expect((await aggregateSettle(f,a)).status).toBe(200);const before=await settlementState(f);
 expect((await aggregateSettle(f,{...settlementBody(f,4,1),write_off_reason:'defective'},'write-off')).status).toBe(409);
 expect((await aggregateSettle(f,{...settlementBody(f,1,0),destination_scan:A2})).status).toBe(409);
 expect((await aggregateSettle(f,{...settlementBody(f,0,1),destination_scan:A2})).status).toBe(400);
 expect((await aggregateSettle(f,{...settlementBody(f,1,-1),destination_scan:A2})).status).toBe(400);
 expect((await aggregateSettle(f,{...settlementBody(f,1,1),problem_bin_scan:A1,destination_scan:A2})).status).toBe(409);
 expect((await aggregateSettle(f,{...settlementBody(f,1,1),destination_scan:'R-1'})).status).toBe(409);
 expect((await aggregateSettle(f,{...a,quantity:1})).status).toBe(409);expect(await settlementState(f)).toEqual(before);
});
test('I2B one lot cannot borrow another lot remaining balance',async()=>{
 const f=await countedRegistrationFixture();await countedReleaseDestination(f);
 const a=await aggregateRequest(f,2);expect((await historicalRegistration(f, a)).status).toBe(200);
 const b=await aggregateRequest(f,3);expect((await historicalRegistration(f, b)).status).toBe(200);
 await withTenant(f.shopId,trx=>changeProblemCenterAccess(trx,f.shopId,f.ownerId,f.operatorId,true));const sf={...f,registration:a},before=await settlementState(sf);
 expect((await aggregateSettle(sf,{...settlementBody(sf,3,0),write_off_reason:'damaged'},'write-off')).status).toBe(409);expect(await settlementState(sf)).toEqual(before);
 expect((await aggregateSettle(sf,{...settlementBody(sf,2,0),write_off_reason:'damaged'},'write-off')).status).toBe(200);
 const after=await settlementState(sf);expect(after.balances.find(r=>r.registration_id===a.operation_id)?.remaining_quantity).toBe(0);expect(after.balances.find(r=>r.registration_id===b.operation_id)?.remaining_quantity).toBe(3);
});
// SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001: own-outcome recovery after revocation is proven on the operator's release.
test('I2B revoked authority and disabled writes deny mutation while GET-only recovery remains immutable',async()=>{
 const f=await aggregateSettlementFixture(),body={...settlementBody(f,1,0),destination_scan:A2};
 const saved=await aggregateSettle(f,body);expect(saved.status).toBe(200);
 await withTenant(f.shopId,async trx=>{await changeProblemCenterAccess(trx,f.shopId,f.ownerId,f.operatorId,false);await trx('shop_subscriptions').where({shop_id:f.shopId}).update({tier:'starter'});});
 process.env.PROBLEM_BIN_REGISTRATION_ENABLED='false';try{
  const before=await settlementState(f);const out=await request(app).get(`/api/v1/wms/problem-bin/registration-resolutions/${body.operation_id}/outcome`).set(auth(f.operator));expect(out.status).toBe(200);expect(out.headers['cache-control']).toBe('no-store');expect(out.body.result).toEqual(saved.body);expect(out.body.request).toEqual({...body,registration_id:f.registration.operation_id,action:'release'});
  const foreign=await request(app).get(`/api/v1/wms/problem-bin/registration-resolutions/${body.operation_id}/outcome`).set(auth(f.owner));expect(foreign.body).toEqual({status:'unresolved',operation_identity:body.operation_id});
  expect((await aggregateSettle(f,{...settlementBody(f,1,1),destination_scan:A2})).status).toBe(403);expect(await settlementState(f)).toEqual(before);
 }finally{process.env.PROBLEM_BIN_REGISTRATION_ENABLED='true';}
});
test('I2B later transaction failure rolls back inventory, balance and receipt; direct balance edits remain forbidden',async()=>{
 const f=await aggregateSettlementFixture(),before=await settlementState(f);
 await expect(tx(f,async trx=>{
  const {settleAggregateRegistration}=await import('api-src/services/inventory/problemBinRegistrationResolution.service');
  await settleAggregateRegistration(trx,f.shopId,f.ownerId,{...settlementBody(f,2,0),registration_id:f.registration.operation_id,action:'write_off',write_off_reason:'damaged'} as any);
  await trx('problem_bin_registration_balances').where({shop_id:f.shopId,registration_id:f.registration.operation_id}).update({remaining_quantity:0,written_off_quantity:5,version:2});
 })).rejects.toThrow();expect(await settlementState(f)).toEqual(before);
 await expect(withTenant(f.shopId,trx=>trx('problem_bin_registration_balances').where({shop_id:f.shopId}).update({remaining_quantity:0,written_off_quantity:5,version:1}))).rejects.toThrow();expect(await settlementState(f)).toEqual(before);
});
test('I2B release credits remain recognized when registering back from the same counted source',async()=>{
 const f=await aggregateSettlementFixture();const body={...settlementBody(f,2,0),destination_scan:f.source};expect((await aggregateSettle(f,body)).status).toBe(200);
 const back=await aggregateRequest(f,2);expect((await historicalRegistration(f, back)).status).toBe(200);
 const after=await settlementState(f);expect(after.balances).toHaveLength(2);expect(after.balances.reduce((n,r)=>n+r.remaining_quantity,0)).toBe(5);expect(after.units.filter(u=>u.lasyncro_variant_id===f.aggregateVariantId)).toHaveLength(0);
});
test('I2B release/write-off overlap visibly blocks and only one expected-version operation wins',async()=>{
 const f=await aggregateSettlementFixture(),first=await db.transaction(),second=await db.transaction();
 try{
  for(const trx of [first,second]){await trx.raw("SELECT set_config('app.current_tenant',?,true)",[String(f.shopId)]);await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);}
  const {settleAggregateRegistration}=await import('api-src/services/inventory/problemBinRegistrationResolution.service');
  await settleAggregateRegistration(first,f.shopId,f.operatorId,{...settlementBody(f,3,0),registration_id:f.registration.operation_id,action:'release',destination_scan:A2} as any);
  const pid=Number((await second.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  const attempt=settleAggregateRegistration(second,f.shopId,f.ownerId,{...settlementBody(f,3,0),registration_id:f.registration.operation_id,action:'write_off',write_off_reason:'defective'} as any).then(()=>({ok:true}),error=>({ok:false,error}));
  let observed=false;for(let i=0;i<500;i++){const wait=await systemQuery(db.raw('SELECT cardinality(pg_blocking_pids(?)) AS n',[pid]));if(Number(wait.rows[0].n)>0){observed=true;break;}}expect(observed).toBe(true);
  await first.commit();expect((await attempt).ok).toBe(false);await second.rollback();const after=await settlementState(f);expect(after.settlements).toHaveLength(1);expect(after.balances[0]).toMatchObject({remaining_quantity:2,released_quantity:3,written_off_quantity:0,version:1});
 }finally{if(!first.isCompleted())await first.rollback();if(!second.isCompleted())await second.rollback();}
});
// SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001: supersedes the granted-operator write-off contract; write-off is owner/admin only.
test('I2B authority locks visibly serialize a settlement with revocation',async()=>{
 const f=await aggregateSettlementFixture(),writer=await db.transaction(),revoker=await db.transaction();
 try{
  for(const trx of [writer,revoker]){await trx.raw("SELECT set_config('app.current_tenant',?,true)",[String(f.shopId)]);await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);}
  const {settleAggregateRegistration}=await import('api-src/services/inventory/problemBinRegistrationResolution.service');
  await settleAggregateRegistration(writer,f.shopId,f.operatorId,{...settlementBody(f,1,0),registration_id:f.registration.operation_id,action:'release',destination_scan:A2} as any);
  const pid=Number((await revoker.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);const revoke=changeProblemCenterAccess(revoker,f.shopId,f.ownerId,f.operatorId,false);
  let observed=false;for(let i=0;i<500;i++){const wait=await systemQuery(db.raw('SELECT cardinality(pg_blocking_pids(?)) AS n',[pid]));if(Number(wait.rows[0].n)>0){observed=true;break;}}expect(observed).toBe(true);
  await writer.commit();await revoke;await revoker.commit();const before=await settlementState(f);const late=await aggregateSettle(f,{...settlementBody(f,1,1),destination_scan:A2});expect(late.status).toBe(403);expect(late.body.code).toBe('PROBLEM_CENTER_ACCESS_FORBIDDEN');expect(await settlementState(f)).toEqual(before);
 }finally{if(!writer.isCompleted())await writer.rollback();if(!revoker.isCompleted())await revoker.rollback();}
});

// I3A AUTHORING ONLY. Trusted units are created unlabelled from the start,
// with closed Receive lineage; no printed unit is retroactively unlabelled.
async function trustedCohortFixture(received = false, split = false) {
 const f=await createFixture(split?6:3,false,received,split),productScan=`COHORT-${crypto.randomUUID()}`;
 await withTenant(f.shopId,async trx=>{
  await trx('variants').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId}).update({barcode:productScan});
  await trx('user_lifecycle_snapshot').insert({shop_id:f.shopId,user_id:f.operatorId,phase:'FT2',since:new Date(),last_event_id:crypto.randomUUID()}).onConflict().ignore();
 });return {...f,productScan};
}
type CohortFixture=Awaited<ReturnType<typeof trustedCohortFixture>>;
async function cohortRequest(f:CohortFixture, source = A1) {
 const r=await historicalResult(() => tx(f, trx => inspectCohortRegistration(trx, f.shopId, f.operatorId, f.productScan, source, PB)));
 expect(r.status).toBe(200);expect(r.body).toMatchObject({representation:'whole_cohort',quantity:3,quantity_required:3,quantity_max:3});
 return {operation_id:crypto.randomUUID(),mode:'quantity',representation:'whole_cohort',product_scan:f.productScan,variant_id:f.variantId,source_location:r.body.source_location,problem_bin_location:PB,quantity:3,custody_version:r.body.custody_version,member_ids:r.body.member_ids,cohort_fingerprint:r.body.cohort_fingerprint};
}
async function cohortState(f:CohortFixture) {return {...await state(f),members:await withTenant(f.shopId,trx=>trx('problem_bin_registration_members').where({shop_id:f.shopId}).orderBy('unit_id')),balances:await withTenant(f.shopId,trx=>trx('problem_bin_registration_balances').where({shop_id:f.shopId}).orderBy('registration_id'))};}
test('I3A complete trusted cohort transfers all original units and immutable membership without an incident',async()=>{
 const f=await trustedCohortFixture(),body=await cohortRequest(f),before=await cohortState(f);
 const r=await historicalRegistration(f, body);expect(r.status).toBe(200);expect(r.body).toMatchObject({representation:'whole_cohort',member_ids:body.member_ids,cohort_fingerprint:body.cohort_fingerprint,quantity:3});
 const after=await cohortState(f);expect(after.members).toHaveLength(3);expect(after.members.map(m=>m.unit_id)).toEqual(body.member_ids);expect(after.units.map(u=>u.id).sort()).toEqual(before.units.map(u=>u.id).sort());
 expect(after.units.every(u=>u.status==='quarantined'&&u.current_location_code===PB&&u.quarantined_from_location===A1&&u.quarantined_from_status==='stowed'&&u.label_printed_at==null&&u.identity_unverified===false)).toBe(true);
 expect(after.balances).toEqual([expect.objectContaining({registration_id:body.operation_id,original_quantity:3,remaining_quantity:3,released_quantity:0,written_off_quantity:0,version:0})]);expect(after.incidents).toEqual(before.incidents);
 expect(after.truth.reduce((n,x)=>n+Number(x.on_hand_quantity),0)).toBe(3);expect(after.movements.filter(m=>m.reference_id===body.operation_id).map(m=>Number(m.quantity_delta)).sort((a,b)=>a-b)).toEqual([-3,3]);
 expect((await historicalRegistration(f, body)).body).toEqual(r.body);expect(await cohortState(f)).toEqual(after);
 await expect(withTenant(f.shopId,trx=>trx('problem_bin_registration_members').where({shop_id:f.shopId}).update({cohort_fingerprint:'b'.repeat(64)}))).rejects.toThrow();
 await expect(withTenant(f.shopId,trx=>trx('inventory_units').where({shop_id:f.shopId,id:body.member_ids[0]}).update({current_location_code:A2,status:'stowed',quarantined_from_location:null,quarantined_from_status:null}))).rejects.toThrow();
 const pc=await request(app).get('/api/v1/wms/problem-center').set(auth(f.owner));expect(pc.status).toBe(200);expect(pc.body.custody.find((x:any)=>x.id===body.operation_id)).toMatchObject({representation:'whole_cohort',settlement_scope:'whole_cohort',member_ids:body.member_ids,cohort_fingerprint:body.cohort_fingerprint,original_quantity:3,remaining_quantity:3,expected_version:0}); // I3B exposes discriminated authoritative whole-only custody.
});
test('I3A partial, changed, labelled and uncertain membership cannot transfer custody',async()=>{
 const f=await trustedCohortFixture(),body=await cohortRequest(f),before=await cohortState(f);
 expect((await historicalRegistration(f, {...body,quantity:2})).status).toBe(400);
 const ids=body.member_ids.slice(0,2);const subset={...body,quantity:2,member_ids:ids,cohort_fingerprint:crypto.createHash('sha256').update(ids.join(',')).digest('hex')};expect((await historicalRegistration(f, subset)).status).toBe(409);expect(await cohortState(f)).toEqual(before);
 await withTenant(f.shopId,trx=>trx('inventory_units').where({shop_id:f.shopId,id:body.member_ids[0]}).update({label_printed_at:new Date()}));const labelled=await cohortState(f);expect((await historicalRegistration(f, body)).status).toBe(409);expect(await cohortState(f)).toEqual(labelled);
 const u=await trustedCohortFixture(),uncertain=await cohortRequest(u);await withTenant(u.shopId,trx=>trx('inventory_units').where({shop_id:u.shopId,id:uncertain.member_ids[0]}).update({identity_unverified:true}));const uncertainState=await cohortState(u);expect((await historicalRegistration(u, uncertain)).status).toBe(409);expect(await cohortState(u)).toEqual(uncertainState);
});
test('I3A changed member version and mixed backing refuse without side effects',async()=>{
 const f=await trustedCohortFixture(),body=await cohortRequest(f);
 await withTenant(f.shopId,trx=>trx('inventory_units').where({shop_id:f.shopId,id:body.member_ids[0]}).update({updated_at:trx.raw('clock_timestamp()')}));let before=await cohortState(f);expect((await historicalRegistration(f, body)).status).toBe(409);expect(await cohortState(f)).toEqual(before);
 const fresh=await cohortRequest(f);await withTenant(f.shopId,async trx=>{await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);await trx('inventory_truth').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId,location_code:A1}).update({on_hand_quantity:4,available_quantity:4});await trx('inventory_movements').insert({shop_id:f.shopId,lasyncro_variant_id:f.variantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),movement_type:'opening_balance',quantity_delta:1,location_code:A1,reference_type:'test_mixed',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()});});
 before=await cohortState(f);expect((await historicalRegistration(f, fresh)).status).toBe(409);expect(await cohortState(f)).toEqual(before);
});
test('I3A reserved and assigned-owner cohorts remain in their owning workflow',async()=>{
 const f=await trustedCohortFixture(),body=await cohortRequest(f);await withTenant(f.shopId,async trx=>{await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);await trx('inventory_truth').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId,location_code:A1}).update({reserved_quantity:1,available_quantity:2});});const before=await cohortState(f);expect((await historicalRegistration(f, body)).status).toBe(409);expect(await cohortState(f)).toEqual(before);
 const own=await trustedCohortFixture(),b=await cohortRequest(own);await withTenant(own.shopId,async trx=>{const unit=await trx('inventory_units').where({shop_id:own.shopId}).first();await trx('stow_tasks').insert({shop_id:own.shopId,lasyncro_variant_id:own.variantId,receive_job_line_id:unit.receive_job_line_id,quantity:3,location_code:A2,status:'pending',trigger:'inbound_stock'});});const owned=await cohortState(own);expect((await historicalRegistration(own, b)).status).toBe(409);expect(await cohortState(own)).toEqual(owned);
});
test('I3A own complete-cohort GET receipt survives flag OFF and Starter without replay or foreign disclosure',async()=>{
 const f=await trustedCohortFixture(),body=await cohortRequest(f);const r=await historicalRegistration(f, body);expect(r.status).toBe(200);
 await withTenant(f.shopId,trx=>trx('shop_subscriptions').where({shop_id:f.shopId}).update({tier:'starter'}));process.env.PROBLEM_BIN_REGISTRATION_ENABLED='false';try{const before=await cohortState(f),url=`/api/v1/wms/problem-bin/registrations/${body.operation_id}/outcome`;const own=await request(app).get(url).set(auth(f.operator));expect(own.status).toBe(200);expect(own.headers['cache-control']).toBe('no-store');expect(own.body.request).toEqual(body);expect(own.body.result).toEqual(r.body);expect((await request(app).get(url).set(auth(f.owner))).body).toEqual({status:'unresolved',operation_identity:body.operation_id});expect(await cohortState(f)).toEqual(before);}finally{process.env.PROBLEM_BIN_REGISTRATION_ENABLED='true';}
});
test('I3A later failure rolls back every ledger, member, unit, balance and receipt effect',async()=>{
 const f=await trustedCohortFixture(),body=await cohortRequest(f),before=await cohortState(f);await expect(tx(f,async trx=>{const {registerCohortStock}=await import('api-src/services/inventory/problemBinRegistration.service');await registerCohortStock(trx,f.shopId,f.operatorId,body as any);expect(await trx('problem_bin_registration_members').where({shop_id:f.shopId})).toHaveLength(3);await trx('problem_bin_registration_members').where({shop_id:f.shopId}).delete();})).rejects.toThrow();expect(await cohortState(f)).toEqual(before);
});
test('I3A concurrent label change visibly blocks registration then is revalidated',async()=>{
 const f=await trustedCohortFixture(),body=await cohortRequest(f),holder=await db.transaction(),contender=await db.transaction();
 try{for(const trx of [holder,contender]){await trx.raw("SELECT set_config('app.current_tenant',?,true)",[String(f.shopId)]);await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);}await holder('inventory_units').where({shop_id:f.shopId,id:body.member_ids[0]}).forUpdate().first();
 const {registerCohortStock}=await import('api-src/services/inventory/problemBinRegistration.service');const pid=Number((await contender.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);const result=registerCohortStock(contender,f.shopId,f.operatorId,body as any).then(()=>({ok:true}),error=>({ok:false,error}));
 let observed=false;for(let i=0;i<500;i++){const wait=await systemQuery(db.raw('SELECT cardinality(pg_blocking_pids(?)) AS n',[pid]));if(Number(wait.rows[0].n)>0){observed=true;break;}}expect(observed).toBe(true);await holder('inventory_units').where({shop_id:f.shopId,id:body.member_ids[0]}).update({label_printed_at:new Date()});await holder.commit();expect((await result).ok).toBe(false);await contender.rollback();const after=await cohortState(f);expect(after.members).toHaveLength(0);expect(after.registrations).toHaveLength(0);expect(after.balances).toHaveLength(0);
 }finally{if(!holder.isCompleted())await holder.rollback();if(!contender.isCompleted())await contender.rollback();}
});

test('I3A virtual received root with structural children preserves exact complete cohort custody',async()=>{
 const f=await trustedCohortFixture(true),body=await cohortRequest(f,f.rootCode);
 const r=await historicalRegistration(f, body);expect(r.status).toBe(200);
 const after=await cohortState(f);expect(after.members).toHaveLength(3);expect(after.members.every(m=>m.source_location===f.rootCode&&m.source_status==='received')).toBe(true);
 expect(after.units.every(u=>u.status==='quarantined'&&u.current_location_code===PB&&u.quarantined_from_status==='received'&&u.quarantined_from_location===f.rootCode)).toBe(true);
 expect(after.balances[0]).toMatchObject({original_quantity:3,remaining_quantity:3});
 // No per-unit legacy route or label/held mutation may release an active cohort.
 for(const mutation of [{label_printed_at:new Date()},{held_placed_at:new Date()},{identity_unverified:true},{status:'written_off',current_location_code:null,quarantined_from_location:null,quarantined_from_status:null}]){
  await expect(withTenant(f.shopId,trx=>trx('inventory_units').where({shop_id:f.shopId,id:body.member_ids[0]}).update(mutation))).rejects.toThrow();
 }
 expect(await cohortState(f)).toEqual(after);
});

// I3B AUTHORING ONLY: no database or concurrency execution in this attempt.
async function cohortSettlementFixture(split = false) {
 const f=await trustedCohortFixture(false,split),registration=await cohortRequest(f);
 expect((await historicalRegistration(f, registration)).status).toBe(200);
 await withTenant(f.shopId,async trx=>{
  await changeProblemCenterAccess(trx,f.shopId,f.ownerId,f.solverId,true);
  await trx('user_lifecycle_snapshot').insert({shop_id:f.shopId,user_id:f.solverId,phase:'FT2',since:new Date(),last_event_id:crypto.randomUUID()}).onConflict().ignore();
 });return {...f,registration};
}
type CohortSettlementFixture=Awaited<ReturnType<typeof cohortSettlementFixture>>;
function cohortSettlementBody(f:CohortSettlementFixture) {return {operation_id:crypto.randomUUID(),mode:'quantity',representation:'whole_cohort',variant_id:f.variantId,problem_bin_scan:PB,product_scan:f.productScan,quantity:3,expected_version:0,member_ids:f.registration.member_ids,cohort_fingerprint:f.registration.cohort_fingerprint};}
// Release by the granted operator; write-off by the owner (owner/admin only).
const cohortSettle=(f:CohortSettlementFixture,body:Record<string,unknown>,action='release',token=action==='write-off'?f.owner:f.solver)=>request(app).post(`/api/v1/wms/problem-bin/registrations/${f.registration.operation_id}/${action}`).set(auth(token)).send(body);
test('I3B independent authorized operator releases every immutable member and historical receipt survives re-registration',async()=>{
 const f=await cohortSettlementFixture(),body={...cohortSettlementBody(f),destination_scan:A2},before=await cohortState(f);
 const r=await cohortSettle(f,body);expect(r.status).toBe(200);expect(r.body).toMatchObject({representation:'whole_cohort',quantity:3,original_quantity:3,remaining_quantity:0,released_quantity:3,written_off_quantity:0,balance_version:1,member_ids:body.member_ids,cohort_fingerprint:body.cohort_fingerprint});
 const after=await cohortState(f);expect(after.members).toEqual(before.members);expect(after.units.map(u=>u.id).sort()).toEqual(before.units.map(u=>u.id).sort());expect(after.units.every(u=>u.status==='stowed'&&u.current_location_code===A2&&u.quarantined_from_location==null&&u.quarantined_from_status==null)).toBe(true);expect(after.balances[0]).toMatchObject({remaining_quantity:0,released_quantity:3,written_off_quantity:0,version:1});expect(after.movements.filter(m=>m.reference_id===body.operation_id).map(m=>Number(m.quantity_delta)).sort((a,b)=>a-b)).toEqual([-3,3]);expect(after.truth.reduce((n,x)=>n+Number(x.on_hand_quantity),0)).toBe(3);
 expect((await cohortSettle(f,body)).body).toEqual(r.body);expect(await cohortState(f)).toEqual(after);
 const next=await cohortRequest(f,A2);expect((await historicalRegistration(f, next)).status).toBe(200);
 const now=await cohortState(f);expect((await cohortSettle(f,body)).body).toEqual(r.body);expect(await cohortState(f)).toEqual(now);
 const pc=await request(app).get('/api/v1/wms/problem-center').set(auth(f.owner));expect(pc.body.custody.some((x:any)=>x.id===f.registration.operation_id)).toBe(false);expect(pc.body.custody.find((x:any)=>x.id===next.operation_id)).toMatchObject({representation:'whole_cohort',remaining_quantity:3,expected_version:0});
});
test('I3B full write-off removes all member custody and only its lot balance with immutable receipt',async()=>{
 const f=await cohortSettlementFixture(),body={...cohortSettlementBody(f),write_off_reason:'defective'},before=await cohortState(f);const r=await cohortSettle(f,body,'write-off');expect(r.status).toBe(200);expect(r.body).toMatchObject({outcome:'written_off',quantity:3,remaining_quantity:0,released_quantity:0,written_off_quantity:3,balance_version:1,destination_location:null});
 const after=await cohortState(f);expect(after.members).toEqual(before.members);expect(after.units.every(u=>u.status==='written_off'&&u.current_location_code==null&&u.quarantined_from_location==null)).toBe(true);expect(after.movements.filter(m=>m.reference_id===body.operation_id)).toEqual([expect.objectContaining({movement_type:'damage',quantity_delta:-3})]);expect(after.truth.reduce((n,x)=>n+Number(x.on_hand_quantity),0)).toBe(0);
 await expect(withTenant(f.shopId,trx=>trx('problem_bin_registration_resolutions').where({shop_id:f.shopId,operation_id:body.operation_id}).update({result:{}}))).rejects.toThrow();expect(await cohortState(f)).toEqual(after);
});
test('I3B partial, cross-lot member set, stale version and invalid physical/destination proof cannot mutate',async()=>{
 const f=await cohortSettlementFixture(),base={...cohortSettlementBody(f),destination_scan:A2},before=await cohortState(f);
 const subset=base.member_ids.slice(0,2);for(const bad of [{...base,quantity:2},{...base,quantity:2,member_ids:subset,cohort_fingerprint:crypto.createHash('sha256').update(subset.join(',')).digest('hex')},{...base,expected_version:1},{...base,problem_bin_scan:A1},{...base,destination_scan:'R-1'},{...base,member_ids:[...base.member_ids].reverse()}]){expect([400,409]).toContain((await cohortSettle(f,bad)).status);expect(await cohortState(f)).toEqual(before);}
 await expect(withTenant(f.shopId,trx=>trx('inventory_units').where({shop_id:f.shopId,id:base.member_ids[0]}).update({identity_unverified:true}))).rejects.toThrow();await expect(withTenant(f.shopId,trx=>trx('problem_bin_registration_members').where({shop_id:f.shopId}).delete())).rejects.toThrow();expect(await cohortState(f)).toEqual(before);
});
test('I3B independent same-variant lots cannot borrow or consume the other immutable member set',async()=>{
 const f=await cohortSettlementFixture(true),second=await cohortRequest(f,A2);expect((await historicalRegistration(f, second)).status).toBe(200);const before=await cohortState(f);
 const swapped={...cohortSettlementBody(f),member_ids:second.member_ids,cohort_fingerprint:second.cohort_fingerprint,write_off_reason:'damaged'};expect((await cohortSettle(f,swapped,'write-off')).status).toBe(409);expect(await cohortState(f)).toEqual(before);
 expect((await cohortSettle(f,{...cohortSettlementBody(f),write_off_reason:'damaged'},'write-off')).status).toBe(200);const mid=await cohortState(f);expect(mid.balances.find(b=>b.registration_id===second.operation_id)).toMatchObject({original_quantity:3,remaining_quantity:3,version:0});expect(mid.units.filter(u=>second.member_ids.includes(u.id)).every(u=>u.status==='quarantined'&&u.current_location_code===PB)).toBe(true);
 const secondF={...f,registration:second};expect((await cohortSettle(secondF,{...cohortSettlementBody(secondF),destination_scan:A1})).status).toBe(200);const end=await cohortState(f);expect(end.balances.every(b=>b.remaining_quantity===0&&b.original_quantity===b.released_quantity+b.written_off_quantity)).toBe(true);
});
test('I3B capacity, mixed backing and reserved custody refuse before settlement',async()=>{
 const f=await cohortSettlementFixture(),body={...cohortSettlementBody(f),destination_scan:A2};await withTenant(f.shopId,async trx=>{await trx('shop_wms_settings').where({shop_id:f.shopId}).update({enforce_location_capacity:true});await trx('warehouse_locations').where({shop_id:f.shopId,location_code:A2}).update({max_capacity:2});});let before=await cohortState(f);const capacityRefusal=await cohortSettle(f,body);expect(capacityRefusal.status).toBe(409);expect(capacityRefusal.body.code).toBe('LOCATION_CAPACITY_EXCEEDED');expect(await cohortState(f)).toEqual(before);
 await withTenant(f.shopId,async trx=>{await trx('warehouse_locations').where({shop_id:f.shopId,location_code:A2}).update({max_capacity:3});});expect((await cohortSettle(f,body)).status).toBe(200);
 const mixed=await cohortSettlementFixture(),b={...cohortSettlementBody(mixed),write_off_reason:'damaged'};await withTenant(mixed.shopId,async trx=>{await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);await trx('inventory_truth').where({shop_id:mixed.shopId,lasyncro_variant_id:mixed.variantId,location_code:PB}).update({on_hand_quantity:4,available_quantity:4});await trx('inventory_movements').insert({shop_id:mixed.shopId,lasyncro_variant_id:mixed.variantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),movement_type:'opening_balance',quantity_delta:1,location_code:PB,reference_type:'test_mixed',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()});});before=await cohortState(mixed);expect((await cohortSettle(mixed,b,'write-off')).status).toBe(409);expect(await cohortState(mixed)).toEqual(before);
 const reserved=await cohortSettlementFixture(),rb={...cohortSettlementBody(reserved),write_off_reason:'damaged'};await withTenant(reserved.shopId,async trx=>{await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);await trx('inventory_truth').where({shop_id:reserved.shopId,lasyncro_variant_id:reserved.variantId,location_code:PB}).update({reserved_quantity:1,available_quantity:2});});before=await cohortState(reserved);expect((await cohortSettle(reserved,rb,'write-off')).status).toBe(409);expect(await cohortState(reserved)).toEqual(before);
});
test('I3B revoked access and flag OFF deny writes while own request-bound GET remains historical',async()=>{
 // Own-outcome recovery after revocation is proven on the granted operator's release (write-off is owner/admin only).
 const f=await cohortSettlementFixture(),body={...cohortSettlementBody(f),destination_scan:A2};const r=await cohortSettle(f,body);expect(r.status).toBe(200);
 await withTenant(f.shopId,async trx=>{await changeProblemCenterAccess(trx,f.shopId,f.ownerId,f.solverId,false);await trx('shop_subscriptions').where({shop_id:f.shopId}).update({tier:'starter'});});process.env.PROBLEM_BIN_REGISTRATION_ENABLED='false';try{const before=await cohortState(f),url=`/api/v1/wms/problem-bin/registration-resolutions/${body.operation_id}/outcome`;const own=await request(app).get(url).set(auth(f.solver));expect(own.status).toBe(200);expect(own.headers['cache-control']).toBe('no-store');expect(own.body.request).toEqual({...body,registration_id:f.registration.operation_id,action:'release'});expect(own.body.result).toEqual(r.body);expect((await request(app).get(url).set(auth(f.operator))).body).toEqual({status:'unresolved',operation_identity:body.operation_id});expect((await cohortSettle(f,{...body,operation_id:crypto.randomUUID()})).status).not.toBe(200);expect(await cohortState(f)).toEqual(before);}finally{process.env.PROBLEM_BIN_REGISTRATION_ENABLED='true';}
});
test('I3B late failure rolls back truth, ledger, every member, balance and settlement receipt',async()=>{
 const f=await cohortSettlementFixture(),body={...cohortSettlementBody(f),registration_id:f.registration.operation_id,action:'write_off',write_off_reason:'damaged'},before=await cohortState(f);
 await expect(tx(f,async trx=>{const {settleCohortRegistration}=await import('api-src/services/inventory/problemBinRegistrationResolution.service');await settleCohortRegistration(trx,f.shopId,f.solverId,body as any);expect((await trx('problem_bin_registration_balances').where({shop_id:f.shopId,registration_id:f.registration.operation_id}).first()).remaining_quantity).toBe(0);await trx('problem_bin_registration_resolutions').where({shop_id:f.shopId,operation_id:body.operation_id}).delete();})).rejects.toThrow();expect(await cohortState(f)).toEqual(before);
});
test('I3B concurrent release/write-off visibly serializes and only one complete disposition wins',async()=>{
 const f=await cohortSettlementFixture(),writer=await db.transaction(),loser=await db.transaction();try{
 for(const trx of [writer,loser]){await trx.raw("SELECT set_config('app.current_tenant',?,true)",[String(f.shopId)]);await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);}
 const {settleCohortRegistration}=await import('api-src/services/inventory/problemBinRegistrationResolution.service');const release={...cohortSettlementBody(f),registration_id:f.registration.operation_id,action:'release',destination_scan:A2};await settleCohortRegistration(writer,f.shopId,f.solverId,release as any);
 const pid=Number((await loser.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);const attempt=settleCohortRegistration(loser,f.shopId,f.ownerId,{...cohortSettlementBody(f),registration_id:f.registration.operation_id,action:'write_off',write_off_reason:'damaged'} as any).then(()=>({ok:true}),error=>({ok:false,error}));let observed=false;for(let i=0;i<500;i++){if(Number((await systemQuery(db.raw('SELECT cardinality(pg_blocking_pids(?)) AS n',[pid]))).rows[0].n)>0){observed=true;break;}}expect(observed).toBe(true);await writer.commit();expect((await attempt).ok).toBe(false);await loser.rollback();const after=await cohortState(f);expect(after.settlements).toHaveLength(1);expect(after.balances[0]).toMatchObject({remaining_quantity:0,released_quantity:3,written_off_quantity:0,version:1});expect(after.units.every(u=>u.status==='stowed'&&u.current_location_code===A2)).toBe(true);
 }finally{if(!writer.isCompleted())await writer.rollback();if(!loser.isCompleted())await loser.rollback();}
});
// SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001: supersedes the granted-operator write-off contract; write-off is owner/admin only.
test('I3B authorization locks visibly serialize settlement and grant revocation',async()=>{
 const f=await cohortSettlementFixture(),writer=await db.transaction(),revoker=await db.transaction();try{
 for(const trx of [writer,revoker]){await trx.raw("SELECT set_config('app.current_tenant',?,true)",[String(f.shopId)]);await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);}
 const {settleCohortRegistration}=await import('api-src/services/inventory/problemBinRegistrationResolution.service');await settleCohortRegistration(writer,f.shopId,f.solverId,{...cohortSettlementBody(f),registration_id:f.registration.operation_id,action:'release',destination_scan:A2} as any);
 const pid=Number((await revoker.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);const revoke=changeProblemCenterAccess(revoker,f.shopId,f.ownerId,f.solverId,false);let observed=false;for(let i=0;i<500;i++){if(Number((await systemQuery(db.raw('SELECT cardinality(pg_blocking_pids(?)) AS n',[pid]))).rows[0].n)>0){observed=true;break;}}expect(observed).toBe(true);await writer.commit();await revoke;await revoker.commit();const before=await cohortState(f);const late=await cohortSettle(f,{...cohortSettlementBody(f),destination_scan:A2});expect(late.status).toBe(403);expect(late.body.code).toBe('PROBLEM_CENTER_ACCESS_FORBIDDEN');expect(await cohortState(f)).toEqual(before);
 }finally{if(!writer.isCompleted())await writer.rollback();if(!revoker.isCompleted())await revoker.rollback();}
});
test('I3B direct forged partial receipt, direct balance edit and unreceipted member exit are rejected',async()=>{
 const f=await cohortSettlementFixture(),before=await cohortState(f),ids=f.registration.member_ids.slice(0,2),id=crypto.randomUUID();
 const forged={...cohortSettlementBody(f),operation_id:id,registration_id:f.registration.operation_id,action:'write_off',write_off_reason:'damaged',quantity:2,member_ids:ids,cohort_fingerprint:crypto.createHash('sha256').update(ids.join(',')).digest('hex')};
 await expect(tx(f,trx=>trx('problem_bin_registration_resolutions').insert({shop_id:f.shopId,operation_id:id,registration_id:f.registration.operation_id,operator_id:f.ownerId,request:forged,result:{context:'problem_bin_registration_resolution',operation_id:id,registration_id:f.registration.operation_id,mode:'quantity',representation:'whole_cohort',variant_id:f.variantId,member_ids:ids,cohort_fingerprint:forged.cohort_fingerprint,authority:'management',outcome:'written_off',problem_bin_location:PB,destination_location:null,quantity:2,expected_version:0,original_quantity:3,remaining_quantity:0,released_quantity:0,written_off_quantity:2,balance_version:1,movement_ids:[]}}))).rejects.toThrow('PROBLEM_BIN_LOT_MISMATCH');
 await expect(withTenant(f.shopId,trx=>trx('problem_bin_registration_balances').where({shop_id:f.shopId,registration_id:f.registration.operation_id}).update({remaining_quantity:0,released_quantity:3,version:1}))).rejects.toThrow();
 await expect(withTenant(f.shopId,trx=>trx('inventory_units').where({shop_id:f.shopId,id:f.registration.member_ids[0]}).update({status:'stowed',current_location_code:A2,quarantined_from_location:null,quarantined_from_status:null}))).rejects.toThrow();expect(await cohortState(f)).toEqual(before);
});

// Independent F1/F2 corrections — AUTHOR ONLY. Keep countedRegistrationFixture
// and the original AGG-SRC storage regression unchanged. These additional real
// route/post-state cases must run only in the separately accepted V1–V8 context.
test('F1 exact registration from eligible storage preserves truth/ledger conservation', async () => {
 const f=await createFixture(1);
 await withTenant(f.shopId,trx=>trx('warehouse_locations').where({shop_id:f.shopId,location_code:A1}).update({zone_type:'storage'}));
 const before=await state(f),body=await registrationBody(f);
 const r=await historicalRegistration(f, body);
 expect(r.status).toBe(200);expect(r.body.source_location).toBe(A1);
 const after=await state(f);expect(after.registrations).toHaveLength(1);expect(after.units[0]).toMatchObject({lasyncro_unit_id:f.lsus[0],status:'quarantined',current_location_code:PB});
 expect(after.truth.reduce((n,row)=>n+Number(row.on_hand_quantity),0)).toBe(before.truth.reduce((n,row)=>n+Number(row.on_hand_quantity),0));
 expect(after.movements.filter(row=>row.reference_id===body.operation_id).map(row=>Number(row.quantity_delta)).sort((a,b)=>a-b)).toEqual([-1,1]);
 expect(after.incidents).toEqual(before.incidents);
});

test('F1 trusted whole-cohort registration also admits an eligible storage source', async () => {
 const f=await trustedCohortFixture();
 await withTenant(f.shopId,trx=>trx('warehouse_locations').where({shop_id:f.shopId,location_code:A1}).update({zone_type:'storage'}));
 const before=await cohortState(f),body=await cohortRequest(f);
 const r=await historicalRegistration(f, body);
 expect(r.status).toBe(200);expect(r.body).toMatchObject({source_location:A1,representation:'whole_cohort',quantity:3,member_ids:body.member_ids});
 const after=await cohortState(f);expect(after.units.every(unit=>unit.status==='quarantined'&&unit.current_location_code===PB)).toBe(true);
 expect(after.truth.reduce((n,row)=>n+Number(row.on_hand_quantity),0)).toBe(before.truth.reduce((n,row)=>n+Number(row.on_hand_quantity),0));
 expect(after.movements.filter(row=>row.reference_id===body.operation_id).map(row=>Number(row.quantity_delta)).sort((a,b)=>a-b)).toEqual([-3,3]);
 expect(after.incidents).toEqual(before.incidents);expect(after.members).toHaveLength(3);
});

test.each(['release','write-off'] as const)('F2 exact %s ignores rollout switch while preserving resolution authority and GET recovery',async action=>{
 const f=await createFixture(2),first=await registrationBody(f,0),second=await registrationBody(f,1);
 await tx(f,trx=>registerExactUnit(trx,f.shopId,f.operatorId,first));
 await tx(f,trx=>registerExactUnit(trx,f.shopId,f.operatorId,second));
 await withTenant(f.shopId,trx=>changeProblemCenterAccess(trx,f.shopId,f.ownerId,f.solverId,true));
 expect(await withTenant(f.shopId,trx=>requireProblemCenterAccess(trx,f.shopId,f.solverId))).toBe('problem_center');
 const settled={operation_id:crypto.randomUUID(),registration_id:first.operation_id,action:'release' as const,lasyncro_unit_id:first.lasyncro_unit_id,problem_bin_scan:PB,destination_scan:A2};
 await tx(f,trx=>settleExactRegistration(trx,f.shopId,f.solverId,settled));
 const snapshot=async()=>({...await state(f),audit:await withTenant(f.shopId,trx=>trx('operator_audit_log').where({shop_id:f.shopId}).orderBy('id')),balances:await withTenant(f.shopId,trx=>trx('problem_bin_registration_balances').where({shop_id:f.shopId}).orderBy('registration_id')),members:await withTenant(f.shopId,trx=>trx('problem_bin_registration_members').where({shop_id:f.shopId}).orderBy('unit_id'))});
 const before=await snapshot(),operation=crypto.randomUUID(),body={operation_id:operation,problem_bin_scan:PB_BARCODE,lasyncro_unit_id:second.lasyncro_unit_id,...(action==='release'?{destination_scan:A2}:{write_off_reason:'damaged'})};
 const flag=process.env.PROBLEM_BIN_REGISTRATION_ENABLED;process.env.PROBLEM_BIN_REGISTRATION_ENABLED='false';
 try {
  const r=await request(app).post(`/api/v1/wms/problem-bin/registrations/${second.operation_id}/${action}`).set(auth(f.solver)).send(body);
  expect(r.status).toBe(action==='release'?200:403);
  const after=await snapshot();expect(after.registrations.length).toBe(before.registrations.length);
  if(action==='release')expect(after).not.toEqual(before);else expect(after).toEqual(before);
  const registration=await request(app).get(`/api/v1/wms/problem-bin/registrations/${second.operation_id}/outcome`).set(auth(f.operator));expect(registration.status).toBe(200);expect(registration.body).toMatchObject({status:'recorded',operation_identity:second.operation_id,operator_id:f.operatorId});
  const historical=await request(app).get(`/api/v1/wms/problem-bin/registration-resolutions/${settled.operation_id}/outcome`).set(auth(f.solver));expect(historical.status).toBe(200);expect(historical.body).toMatchObject({status:'recorded',operation_identity:settled.operation_id,operator_id:f.solverId,request:settled});
  const foreign=await request(app).get(`/api/v1/wms/problem-bin/registration-resolutions/${settled.operation_id}/outcome`).set(auth(f.operator));expect(foreign.status).toBe(200);expect(foreign.body).toEqual({status:'unresolved',operation_identity:settled.operation_id});
  const missing=await request(app).get(`/api/v1/wms/problem-bin/registration-resolutions/${operation}/outcome`).set(auth(f.solver));expect(missing.status).toBe(200);expect(missing.body.status).toBe(action==='release'?'recorded':'unresolved');
  expect(await snapshot()).toEqual(after);
 } finally {if(flag===undefined)delete process.env.PROBLEM_BIN_REGISTRATION_ENABLED;else process.env.PROBLEM_BIN_REGISTRATION_ENABLED=flag;}
});

test('F1 exact storage source with even an inactive child remains structurally ineligible',async()=>{
 const f=await createFixture(1);
 await withTenant(f.shopId,async trx=>{
  const source=await trx('warehouse_locations').where({shop_id:f.shopId,location_code:A1}).first();
  await trx('warehouse_locations').where({shop_id:f.shopId,location_code:A1}).update({zone_type:'storage'});
  await trx('warehouse_locations').insert({shop_id:f.shopId,warehouse_id:source.warehouse_id,location_code:'STORAGE-CHILD',parent_location_code:A1,type:'bin',zone_type:'storage',active:false});
 });
 const before=await state(f);
 await expect(withTenant(f.shopId,trx=>inspectRegistration(trx,f.shopId,f.lsus[0],PB))).rejects.toThrow('STOW_DESTINATION_STRUCTURAL');
 expect(await state(f)).toEqual(before);
});

test('counted registration rechecks destination-less Stow committed during its truth wait',async()=>{
 const f=await countedRegistrationFixture();
 const {inspectAggregateRegistration,registerAggregateStock}=await import('api-src/services/inventory/problemBinRegistration.service');
 const proof=await withTenant(f.shopId,t=>inspectAggregateRegistration(t,f.shopId,f.operatorId,f.sku,f.source,PB));
 const body={operation_id:crypto.randomUUID(),mode:'quantity' as const,representation:'aggregate_counted' as const,product_scan:f.sku,variant_id:f.aggregateVariantId,source_location:f.source,problem_bin_location:PB,quantity:1,custody_version:proof.custody_version};
 const holder=await db.transaction(),contender=await db.transaction();
 try{
  for(const t of [holder,contender]){await setTenantContext(t,f.shopId);await t.raw(`SET LOCAL "synchroflow.projection"='true'`);}
  await holder('inventory_truth').where({shop_id:f.shopId,lasyncro_variant_id:f.aggregateVariantId,location_code:f.source}).forUpdate().first();
  const pid=Number((await contender.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  const result=registerAggregateStock(contender,f.shopId,f.operatorId,body).then(value=>({ok:true,value}),error=>({ok:false,error}));
  let observed=false;for(let i=0;i<500;i++){const wait=await systemQuery(db.raw('SELECT cardinality(pg_blocking_pids(?)) AS n',[pid]));if(Number(wait.rows[0].n)>0){observed=true;break;}}expect(observed).toBe(true);
  const {createStowTask}=await import('api-src/services/wms/stow.service');
  const task=await withTenant(f.shopId,t=>createStowTask(t,{shopId:f.shopId,lasyncroVariantId:f.aggregateVariantId,quantity:1,trigger:'return_restock'}));
  const before=await aggregateState(f);await holder.commit();expect(await result).toMatchObject({ok:false,error:{errorCode:'FREE_STOW_ASSIGNED_STOW_REQUIRED'}});await contender.rollback();
  expect(await aggregateState(f)).toEqual(before);
  expect(await withTenant(f.shopId,t=>t('stow_tasks').where({shop_id:f.shopId,stow_task_id:task}).first('status'))).toEqual({status:'pending'});
 }finally{if(!holder.isCompleted())await holder.rollback();if(!contender.isCompleted())await contender.rollback();}
});


// RC1330 terminal recovery — owner-ratified PD-01 / PD-02.
test('RC1330 terminal recovery prevents delayed original registration', async () => {
  const f = await createFixture(1);
  const body = await registrationBody(f);
  const before = await state(f);

  const path = `/api/v1/wms/problem-bin/registrations/${body.operation_id}/resolve-outcome`;

  const closed = await request(app)
    .post(path).set(auth(f.operator)).send(body);

  expect(closed.status).toBe(200);
  expect(closed.body).toMatchObject({
    status: 'not_committed',
    operation_identity: body.operation_id,
    operator_id: f.operatorId,
    request: body
  });

  const repeated = await request(app)
    .post(path).set(auth(f.operator)).send(body);

  expect(repeated.status).toBe(200);
  expect(repeated.body).toEqual(closed.body);

  const delayed = await historicalRegistration(f, body);

  expect(delayed.status).toBe(409);
  expect(delayed.body.code).toBe('SCAN_ACT_OPERATION_CLOSED');

  await expect(tx(f, trx =>
    registerExactUnit(trx, f.shopId, f.operatorId, body)
  )).rejects.toMatchObject({
    errorCode: 'SCAN_ACT_OPERATION_CLOSED'
  });

  expect(await state(f)).toEqual(before);
});

test('RC1330 terminal recovery preserves committed registration', async () => {
  const f = await createFixture(1);
  const body = await registrationBody(f);

  await tx(f, trx =>
    registerExactUnit(trx, f.shopId, f.operatorId, body)
  );

  const before = await state(f);
  const base = `/api/v1/wms/problem-bin/registrations/${body.operation_id}`;

  const recorded = await request(app)
    .get(`${base}/outcome`).set(auth(f.operator));

  expect(recorded.status).toBe(200);
  expect(recorded.body.status).toBe('recorded');

  const recovered = await request(app)
    .post(`${base}/resolve-outcome`)
    .set(auth(f.operator)).send(body);

  expect(recovered.status).toBe(200);
  expect(recovered.body).toEqual(recorded.body);
  expect(await state(f)).toEqual(before);
});

test('RC1330 terminal recovery cannot block another actor', async () => {
  const f = await createFixture(1);
  const body = await registrationBody(f);

  const closed = await request(app)
    .post(`/api/v1/wms/problem-bin/registrations/${body.operation_id}/resolve-outcome`)
    .set(auth(f.admin)).send(body);

  expect(closed.status).toBe(200);
  expect(closed.body).toMatchObject({
    status: 'not_committed',
    operator_id: f.adminId
  });

  const original = await historicalRegistration(f, body);

  expect(original.status).toBe(200);
});


// RC1330 race — observe genuine database blocking.
async function rc1330WaitBlocked(holderPid: number) {
  const deadline = Date.now() + 10000;

  while (Date.now() < deadline) {
    const result = await systemQuery(db.raw(`
      SELECT pid, usename, wait_event_type
      FROM pg_stat_activity
      WHERE ? = ANY(pg_blocking_pids(pid))
        AND usename = 'sf_app'
        AND wait_event_type = 'Lock'
    `, [holderPid]));

    if (result.rows.length) {
      console.log('RC1330_OBSERVED_BLOCKING',
        JSON.stringify({ holderPid, blocked: result.rows }));
      return;
    }

    await new Promise(resolve => setTimeout(resolve, 20));
  }

  throw new Error('RC1330_EXPECTED_DATABASE_BLOCKING');
}

test.each(['commit', 'rollback'] as const)(
  'RC1330 race original transaction %s before recovery',
  async disposition => {
    const f = await createFixture(1);
    const body = await registrationBody(f);
    const before = await state(f);
    const holder = await db.transaction();

    let pending: Promise<any> | undefined;

    try {
      await setTenantContext(holder, f.shopId);
      await holder.raw(
        `SET LOCAL "synchroflow.projection" = 'true'`
      );

      const pid = Number((await holder.raw(
        'SELECT pg_backend_pid() AS pid'
      )).rows[0].pid);

      await registerExactUnit(
        holder, f.shopId, f.operatorId, body
      );

      const base = `/api/v1/wms/problem-bin/registrations/${body.operation_id}`;

      pending = request(app)
        .post(`${base}/resolve-outcome`)
        .set(auth(f.operator))
        .send(body)
        .then(response => response);

      await rc1330WaitBlocked(pid);

      if (disposition === 'commit') {
        await holder.commit();
      } else {
        await holder.rollback();
      }

      const recovered = await pending;
      expect(recovered.status).toBe(200);

      if (disposition === 'commit') {
        const recorded = await request(app)
          .get(`${base}/outcome`)
          .set(auth(f.operator));

        expect(recorded.body.status).toBe('recorded');
        expect(recovered.body).toEqual(recorded.body);
        expect((await state(f)).registrations).toHaveLength(1);
      } else {
        expect(recovered.body.status).toBe('not_committed');

        const delayed = await historicalRegistration(f, body);

        expect(delayed.status).toBe(409);
        expect(delayed.body.code).toBe('SCAN_ACT_OPERATION_CLOSED');
        expect(await state(f)).toEqual(before);
      }

    } finally {
      if (!holder.isCompleted()) await holder.rollback();
      if (pending) await pending.catch(() => undefined);
    }
  },
  30000
);

test('RC1330 race terminal closure wins before original write',
  async () => {
    const { lockStowDestinationHierarchy } = await import(
      'api-src/services/wms/stowDestinationEligibility.service'
    );

    const { recordScanActNoncommitment } = await import(
      'api-src/services/inventory/scanActTerminalNoncommitment.service'
    );

    const f = await createFixture(1);
    const body = await registrationBody(f);
    const before = await state(f);
    const holder = await db.transaction();

    let pending: Promise<any> | undefined;

    try {
      await setTenantContext(holder, f.shopId);
      await lockStowDestinationHierarchy(holder, f.shopId);

      const pid = Number((await holder.raw(
        'SELECT pg_backend_pid() AS pid'
      )).rows[0].pid);

      await recordScanActNoncommitment(
        holder, f.shopId, f.operatorId,
        'problem-bin-registration',
        body.operation_id, body
      );

      pending = historicalRegistration(f, body)
        .then(response => response);

      await rc1330WaitBlocked(pid);
      await holder.commit();

      const delayed = await pending;

      expect(delayed.status).toBe(409);
      expect(delayed.body.code).toBe('SCAN_ACT_OPERATION_CLOSED');
      expect(await state(f)).toEqual(before);

    } finally {
      if (!holder.isCompleted()) await holder.rollback();
      if (pending) await pending.catch(() => undefined);
    }
  },
  30000
);

test('RC1330 race terminal record is immutable and request-bound',
  async () => {
    const f = await createFixture(1);
    const body = await registrationBody(f);
    const before = await state(f);

    const path = `/api/v1/wms/problem-bin/registrations/${body.operation_id}/resolve-outcome`;

    const closed = await request(app)
      .post(path).set(auth(f.operator)).send(body);

    expect(closed.status).toBe(200);

    const altered = await request(app)
      .post(path).set(auth(f.operator))
      .send({ ...body, problem_bin_location: 'OTHER-BIN' });

    expect(altered.status).toBe(409);
    expect(altered.body.code).toBe(
      'SCAN_ACT_RECOVERY_REQUEST_MISMATCH'
    );

    const table = 'scan_act_terminal_noncommitments';

    await expect(withTenant(f.shopId, trx =>
      trx(table).where({ operation_id: body.operation_id })
        .update({ request: {} })
    )).rejects.toThrow();

    await expect(withTenant(f.shopId, trx =>
      trx(table).where({ operation_id: body.operation_id }).delete()
    )).rejects.toThrow();

    const other = await createFixture(1);

    const foreign = await withTenant(other.shopId, trx =>
      trx(table).where({ operation_id: body.operation_id })
    );

    expect(foreign).toHaveLength(0);
    expect(await state(f)).toEqual(before);
  }
);


// RC1330 free stow — reuse the existing custody fixture.
// FREE_STOW_ENABLED is a default-off production gate checked before operation
// closure; opt in for these tests only, as the free-stow rc02 suites do.
describe('RC1330 free stow operation recovery', () => {
const previousFreeStowFlag = process.env.FREE_STOW_ENABLED;
beforeAll(() => { process.env.FREE_STOW_ENABLED = 'true'; });
afterAll(() => {
  if (previousFreeStowFlag === undefined) delete process.env.FREE_STOW_ENABLED;
  else process.env.FREE_STOW_ENABLED = previousFreeStowFlag;
});

async function rc1330FreeStowBody(f: Fixture) {
  const { inspectFreeStow } = await import(
    'api-src/services/wms/freeStow.service'
  );

  const proof = await withTenant(f.shopId, trx =>
    inspectFreeStow(trx, f.shopId, A1, A2, f.lsus[0])
  );

  return {
    operation_id: crypto.randomUUID(),
    source_scan: A1,
    destination_scan: A2,
    lasyncro_unit_id: f.lsus[0],
    custody_version: proof.custody_version!
  };
}

test('RC1330 free stow closes an unsent or delayed movement', async () => {
  const f = await createFixture(1);
  const body = await rc1330FreeStowBody(f);
  const before = await state(f);

  const base = `/api/v1/wms/free-stow/operations/${body.operation_id}`;

  const closed = await request(app)
    .post(`${base}/resolve-outcome`)
    .set(auth(f.owner)).send(body);

  expect(closed.status).toBe(200);
  expect(closed.body).toMatchObject({
    status: 'not_committed',
    operation_identity: body.operation_id,
    shop_id: f.shopId,
    operator_id: f.ownerId,
    request: body
  });

  const repeated = await request(app)
    .post(`${base}/resolve-outcome`)
    .set(auth(f.owner)).send(body);

  expect(repeated.body).toEqual(closed.body);

  const delayed = await request(app)
    .post('/api/v1/wms/free-stow/placements')
    .set(auth(f.owner)).send(body);

  expect(delayed.status).toBe(409);
  expect(delayed.body.error).toBe('SCAN_ACT_OPERATION_CLOSED');
  expect(await state(f)).toEqual(before);

  const receipts = await withTenant(f.shopId, trx =>
    trx('free_stow_operations').where({
      shop_id: f.shopId,
      operation_id: body.operation_id
    })
  );

  expect(receipts).toHaveLength(0);
});

test('RC1330 free stow recovers a committed movement', async () => {
  const f = await createFixture(1);
  const body = await rc1330FreeStowBody(f);

  const moved = await request(app)
    .post('/api/v1/wms/free-stow/placements')
    .set(auth(f.owner)).send(body);

  expect(moved.status).toBe(200);

  const before = await state(f);
  const base = `/api/v1/wms/free-stow/operations/${body.operation_id}`;

  const recorded = await request(app)
    .get(`${base}/outcome`).set(auth(f.owner));

  expect(recorded.body.status).toBe('recorded');

  const recovered = await request(app)
    .post(`${base}/resolve-outcome`)
    .set(auth(f.owner)).send(body);

  expect(recovered.status).toBe(200);
  expect(recovered.body).toEqual(recorded.body);
  expect(await state(f)).toEqual(before);
});
});


// RC1330 legacy quarantine — Free Scan only.
function rc1330QuarantineBody(f: Fixture) {
  return {
    device_event_id: crypto.randomUUID(),
    lasyncro_unit_id: f.lsus[0],
    problem_bin_location: PB,
    quarantine_reason: 'damaged' as const
  };
}

async function rc1330QuarantineState(f: Fixture) {
  return {
    inventory: await state(f),
    custody: await withTenant(f.shopId, trx =>
      trx('problem_bin_custody_events')
        .where({ shop_id: f.shopId })
        .orderBy('device_event_id')
    )
  };
}

test('RC1330 legacy quarantine closes uncommitted operation with writes OFF',
  async () => {
    const f = await createFixture(1);
    const body = rc1330QuarantineBody(f);
    const before = await rc1330QuarantineState(f);
    const base = `/api/v1/wms/problem-bin/operations/${body.device_event_id}`;

    process.env.PROBLEM_BIN_QUARANTINE_ENABLED = 'false';

    try {
      const closed = await request(app)
        .post(`${base}/resolve-outcome`)
        .set(auth(f.operator)).send(body);

      expect(closed.status).toBe(200);
      expect(closed.body).toMatchObject({
        status: 'not_committed',
        operation_identity: body.device_event_id,
        operator_id: f.operatorId,
        request: body
      });

      const repeated = await request(app)
        .post(`${base}/resolve-outcome`)
        .set(auth(f.operator)).send(body);

      expect(repeated.status).toBe(200);
      expect(repeated.body).toEqual(closed.body);

      const altered = await request(app)
        .post(`${base}/resolve-outcome`)
        .set(auth(f.operator))
        .send({ ...body, quarantine_reason: 'routine' });

      expect(altered.status).toBe(409);
      expect(altered.body.code).toBe(
        'SCAN_ACT_RECOVERY_REQUEST_MISMATCH'
      );
    } finally {
      process.env.PROBLEM_BIN_QUARANTINE_ENABLED = 'true';
    }

    const delayed = await request(app)
      .post('/api/v1/wms/problem-bin/quarantine')
      .set(auth(f.operator)).send(body);

    expect(delayed.status).toBe(404);

    await expect(tx(f, trx =>
      quarantineUnitToProblemBin(trx, {
        shopId: f.shopId,
        actorId: f.operatorId,
        lasyncroUnitId: body.lasyncro_unit_id,
        problemBinScan: body.problem_bin_location,
        deviceEventId: body.device_event_id,
        quarantineReason: body.quarantine_reason
      })
    )).rejects.toMatchObject({
      errorCode: 'SCAN_ACT_OPERATION_CLOSED'
    });

    expect(await rc1330QuarantineState(f)).toEqual(before);
  }
);

test('RC1330 legacy quarantine preserves committed operation with writes OFF',
  async () => {
    const f = await createFixture(1);
    const body = rc1330QuarantineBody(f);

    const written = await tx(f, trx => quarantineUnitToProblemBin(trx, {
      shopId: f.shopId, actorId: f.operatorId, lasyncroUnitId: body.lasyncro_unit_id,
      problemBinScan: body.problem_bin_location, deviceEventId: body.device_event_id,
      quarantineReason: body.quarantine_reason,
    }));
    expect(written.replayed).toBe(false);

    const before = await rc1330QuarantineState(f);
    const base = `/api/v1/wms/problem-bin/operations/${body.device_event_id}`;

    process.env.PROBLEM_BIN_QUARANTINE_ENABLED = 'false';

    try {
      const recorded = await request(app)
        .get(`${base}/outcome`).set(auth(f.operator));

      expect(recorded.status).toBe(200);
      expect(recorded.body.status).toBe('recorded');

      const recovered = await request(app)
        .post(`${base}/resolve-outcome`)
        .set(auth(f.operator)).send(body);

      expect(recovered.status).toBe(200);
      expect(recovered.body).toEqual(recorded.body);
      expect(await rc1330QuarantineState(f)).toEqual(before);
    } finally {
      process.env.PROBLEM_BIN_QUARANTINE_ENABLED = 'true';
    }
  }
);


// RC1330 legacy settlement — existing exact custody and authority.
async function rc1330LegacySettlementFixture() {
  const f = await createFixture(1);
  const legacy = await tx(f, trx =>
    quarantineUnitToProblemBin(trx, {
      shopId: f.shopId,
      actorId: f.operatorId,
      lasyncroUnitId: f.lsus[0],
      problemBinScan: PB,
      deviceEventId: crypto.randomUUID(),
      quarantineReason: 'damaged'
    })
  );

  await withTenant(f.shopId, trx =>
    changeProblemCenterAccess(trx, f.shopId, f.ownerId, f.solverId, true)
  );

  return { f, legacy };
}

async function rc1330LegacySettlementState(f: Fixture) {
  return {
    custody: await rc1330QuarantineState(f),
    settlements: await withTenant(f.shopId, trx =>
      trx('problem_bin_resolution_events')
        .where({ shop_id: f.shopId })
        .orderBy('device_event_id')
    )
  };
}

test('RC1330 legacy settlement closes delayed release without custody effects',
  async () => {
    const { f, legacy } = await rc1330LegacySettlementFixture();

    const body = {
      operation_id: crypto.randomUUID(),
      problem_task_id: legacy.problem_task_id,
      action: 'release',
      problem_bin_scan: PB,
      lasyncro_unit_id: f.lsus[0],
      destination_scan: A2
    };

    const before = await rc1330LegacySettlementState(f);
    const base = `/api/v1/wms/problem-bin/resolution-operations/${body.operation_id}`;
    const path = `/api/v1/wms/problem-bin/incidents/${legacy.problem_task_id}/release`;

    const closed = await request(app)
      .post(`${base}/resolve-outcome`)
      .set(auth(f.solver)).send(body);

    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({
      status: 'not_committed',
      operation_identity: body.operation_id,
      operator_id: f.solverId,
      request: body
    });

    const repeated = await request(app)
      .post(`${base}/resolve-outcome`)
      .set(auth(f.solver)).send(body);

    expect(repeated.status).toBe(200);
    expect(repeated.body).toEqual(closed.body);

    const altered = await request(app)
      .post(`${base}/resolve-outcome`)
      .set(auth(f.solver))
      .send({ ...body, destination_scan: A1 });

    expect(altered.status).toBe(409);
    expect(altered.body.code).toBe('SCAN_ACT_RECOVERY_REQUEST_MISMATCH');

    const delayed = await request(app)
      .post(path).set(auth(f.solver)).send({
        device_event_id: body.operation_id,
        problem_bin_scan: PB,
        lasyncro_unit_id: f.lsus[0],
        destination_scan: A2
      });

    expect(delayed.status).toBe(409);
    expect(delayed.body.code).toBe('SCAN_ACT_OPERATION_CLOSED');
    expect(await rc1330LegacySettlementState(f)).toEqual(before);

    // A genuinely new, authorized operation remains possible.
    const fresh = await request(app)
      .post(path).set(auth(f.solver)).send({
        device_event_id: crypto.randomUUID(),
        problem_bin_scan: PB,
        lasyncro_unit_id: f.lsus[0],
        destination_scan: A2
      });

    expect(fresh.status).toBe(200);
    const after = await rc1330LegacySettlementState(f);
    expect(after.settlements).toHaveLength(1);
  }
);

// SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001: a granted operator can no
// longer write off, so own-outcome recovery after revocation is proven on release.
test('RC1330 legacy settlement recovers committed release after grant revocation',
  async () => {
    const { f, legacy } = await rc1330LegacySettlementFixture();

    const body = {
      operation_id: crypto.randomUUID(),
      problem_task_id: legacy.problem_task_id,
      action: 'release',
      problem_bin_scan: PB,
      lasyncro_unit_id: f.lsus[0],
      destination_scan: A2
    };

    const written = await request(app)
      .post(`/api/v1/wms/problem-bin/incidents/${legacy.problem_task_id}/release`)
      .set(auth(f.solver)).send({
        device_event_id: body.operation_id,
        problem_bin_scan: PB,
        lasyncro_unit_id: f.lsus[0],
        destination_scan: A2
      });

    expect(written.status).toBe(200);

    await withTenant(f.shopId, trx =>
      changeProblemCenterAccess(trx, f.shopId, f.ownerId, f.solverId, false)
    );

    const before = await rc1330LegacySettlementState(f);
    const base = `/api/v1/wms/problem-bin/resolution-operations/${body.operation_id}`;

    const recorded = await request(app)
      .get(`${base}/outcome`).set(auth(f.solver));

    expect(recorded.status).toBe(200);
    expect(recorded.body.status).toBe('recorded');

    const recovered = await request(app)
      .post(`${base}/resolve-outcome`)
      .set(auth(f.solver)).send(body);

    expect(recovered.status).toBe(200);
    expect(recovered.body).toEqual(recorded.body);
    expect(await rc1330LegacySettlementState(f)).toEqual(before);
  }
);


// RC1330 registration settlement — shared contract, three representations.
async function rc1330VerifyRegistrationSettlement(
  shopId: number,
  ownerId: number,
  actorId: number,
  token: Parameters<typeof auth>[0],
  registrationId: string,
  body: Record<string, unknown> & { operation_id: string },
  snapshot: () => Promise<unknown>
) {
  const original = {
    ...body, registration_id: registrationId, action: 'release'
  };

  const base = (id: string) =>
    `/api/v1/wms/problem-bin/registration-resolutions/${id}`;

  const resolve = (id: string, value: unknown) =>
    request(app).post(`${base(id)}/resolve-outcome`)
      .set(auth(token)).send(value as object);

  const settle = (value: object) =>
    request(app)
      .post(`/api/v1/wms/problem-bin/registrations/${registrationId}/release`)
      .set(auth(token)).send(value);

  const before = await snapshot();

  const closed = await resolve(body.operation_id, original);

  expect(closed.status).toBe(200);
  expect(closed.body).toEqual({
    status: 'not_committed',
    operation_identity: body.operation_id,
    operator_id: actorId,
    request: original
  });

  expect((await resolve(body.operation_id, original)).body)
    .toEqual(closed.body);

  const changed = await resolve(body.operation_id, {
    ...original, destination_scan: A1
  });

  expect(changed.status).toBe(409);
  expect(changed.body.code).toBe('SCAN_ACT_RECOVERY_REQUEST_MISMATCH');

  const delayed = await settle(body);

  expect(delayed.status).toBe(409);
  expect(delayed.body.code).toBe('SCAN_ACT_OPERATION_CLOSED');
  expect(await snapshot()).toEqual(before);

  const fresh = { ...body, operation_id: crypto.randomUUID() };
  const committed = await settle(fresh);

  expect(committed.status).toBe(200);

  await withTenant(shopId, async trx => {
    await changeProblemCenterAccess(trx, shopId, ownerId, actorId, false);

    await trx('shop_subscriptions').where({ shop_id: shopId })
      .update({ tier: 'starter' });
  });

  const previousFlag = process.env.PROBLEM_BIN_REGISTRATION_ENABLED;
  process.env.PROBLEM_BIN_REGISTRATION_ENABLED = 'false';

  try {
    const settled = await snapshot();

    const recorded = await request(app)
      .get(`${base(fresh.operation_id)}/outcome`)
      .set(auth(token));

    expect(recorded.status).toBe(200);
    expect(recorded.body.status).toBe('recorded');
    expect(recorded.body.result).toEqual(committed.body);

    const recovered = await resolve(fresh.operation_id, {
      ...fresh, registration_id: registrationId, action: 'release'
    });

    expect(recovered.status).toBe(200);
    expect(recovered.body).toEqual(recorded.body);

    // Non-commitment recovery also survives disabled writes.
    const unsent = {
      ...original, operation_id: crypto.randomUUID()
    };

    const restored = await resolve(unsent.operation_id, unsent);

    expect(restored.status).toBe(200);
    expect(restored.body.status).toBe('not_committed');
    expect(await snapshot()).toEqual(settled);

  } finally {
    if (previousFlag === undefined) {
      delete process.env.PROBLEM_BIN_REGISTRATION_ENABLED;
    } else {
      process.env.PROBLEM_BIN_REGISTRATION_ENABLED = previousFlag;
    }
  }
}

test('RC1330 registration settlement exact recovery', async () => {
  const f = await createFixture(1);
  const registration = await registrationBody(f);

  await tx(f, trx =>
    registerExactUnit(trx, f.shopId, f.operatorId, registration)
  );

  await withTenant(f.shopId, trx =>
    changeProblemCenterAccess(trx, f.shopId, f.ownerId, f.solverId, true)
  );

  await rc1330VerifyRegistrationSettlement(
    f.shopId, f.ownerId, f.solverId, f.solver,
    registration.operation_id,
    {
      operation_id: crypto.randomUUID(),
      problem_bin_scan: PB,
      lasyncro_unit_id: f.lsus[0],
      destination_scan: A2
    },
    async () => ({
      inventory: await state(f),
      settlements: await withTenant(f.shopId, trx =>
        trx('problem_bin_registration_resolutions')
          .where({ shop_id: f.shopId }).orderBy('operation_id')
      )
    })
  );
});

test('RC1330 registration settlement aggregate recovery', async () => {
  const f = await aggregateSettlementFixture();

  await rc1330VerifyRegistrationSettlement(
    f.shopId, f.ownerId, f.operatorId, f.operator,
    f.registration.operation_id,
    { ...settlementBody(f, 2, 0), destination_scan: A2 },
    () => settlementState(f)
  );
});

test('RC1330 registration settlement whole-cohort recovery', async () => {
  const f = await cohortSettlementFixture();

  await rc1330VerifyRegistrationSettlement(
    f.shopId, f.ownerId, f.solverId, f.solver,
    f.registration.operation_id,
    { ...cohortSettlementBody(f), destination_scan: A2 },
    async () => ({
      inventory: await cohortState(f),
      settlements: await withTenant(f.shopId, trx =>
        trx('problem_bin_registration_resolutions')
          .where({ shop_id: f.shopId }).orderBy('operation_id')
      )
    })
  );
});


// RC1330 quantity registration — both supported stock representations.
async function rc1330VerifyQuantityRegistration(
  f: Fixture,
  token: Parameters<typeof auth>[0],
  actorId: number,
  body: Record<string, unknown> & { operation_id: string },
  snapshot: () => Promise<unknown>
) {
  const base = (id: string) =>
    `/api/v1/wms/problem-bin/registrations/${id}`;

  const resolve = (value: typeof body) =>
    request(app)
      .post(`${base(value.operation_id)}/resolve-outcome`)
      .set(auth(token)).send(value);

  const submit = (value: typeof body) =>
    historicalRegistration(f, value, actorId);

  const before = await snapshot();
  const flag = process.env.PROBLEM_BIN_REGISTRATION_ENABLED;

  try {
    process.env.PROBLEM_BIN_REGISTRATION_ENABLED = 'false';

    const closed = await resolve(body);

    expect(closed.status).toBe(200);
    expect(closed.body).toEqual({
      status: 'not_committed',
      operation_identity: body.operation_id,
      operator_id: actorId,
      request: body
    });

    expect((await resolve(body)).body).toEqual(closed.body);
    expect(await snapshot()).toEqual(before);

    process.env.PROBLEM_BIN_REGISTRATION_ENABLED = 'true';

    const delayed = await submit(body);

    expect(delayed.status).toBe(409);
    expect(delayed.body.code).toBe('SCAN_ACT_OPERATION_CLOSED');
    expect(await snapshot()).toEqual(before);

    const fresh = { ...body, operation_id: crypto.randomUUID() };
    const committed = await submit(fresh);

    expect(committed.status).toBe(200);

    const after = await snapshot();

    process.env.PROBLEM_BIN_REGISTRATION_ENABLED = 'false';

    const recorded = await request(app)
      .get(`${base(fresh.operation_id)}/outcome`)
      .set(auth(token));

    expect(recorded.status).toBe(200);
    expect(recorded.body.status).toBe('recorded');
    expect(recorded.body.request).toEqual(fresh);
    expect(recorded.body.result).toEqual(committed.body);

    const recovered = await resolve(fresh);

    expect(recovered.status).toBe(200);
    expect(recovered.body).toEqual(recorded.body);
    expect(await snapshot()).toEqual(after);

  } finally {
    if (flag === undefined) {
      delete process.env.PROBLEM_BIN_REGISTRATION_ENABLED;
    } else {
      process.env.PROBLEM_BIN_REGISTRATION_ENABLED = flag;
    }
  }
}

test('RC1330 quantity registration aggregate recovery', async () => {
  const f = await countedRegistrationFixture();
  const body = await aggregateRequest(f, 2);

  await rc1330VerifyQuantityRegistration(
    f, f.operator, f.operatorId, body, () => aggregateState(f)
  );
});

test('RC1330 quantity registration whole-cohort recovery', async () => {
  const f = await trustedCohortFixture();
  const body = await cohortRequest(f);

  await rc1330VerifyQuantityRegistration(
    f, f.operator, f.operatorId, body, () => cohortState(f)
  );
});

test('physical presence permits missing truth and pending Stow, preserves exceptions, and replays without accounting writes', async () => {
  const f = await createFixture(1, false, true, false, false);
  const unitId = f.lsus[0];
  const path = '/api/v1/wms/problem-bin/physical-presence';
  const [exception] = await withTenant(f.shopId, async trx => {
    const unit = await trx('inventory_units').where({ shop_id: f.shopId, lasyncro_unit_id: unitId }).first();
    await trx('stow_tasks').insert({ shop_id: f.shopId, lasyncro_variant_id: f.variantId,
      receive_job_line_id: unit.receive_job_line_id, quantity: 1, status: 'pending', trigger: 'inbound_stock' });
    return trx('problem_center_tasks').insert({ shop_id: f.shopId, status: 'open', source: 'stow',
      lasyncro_variant_id: f.variantId, lasyncro_unit_id: unitId, quantity: 1, exception_type: 'damaged' }).returning('problem_task_id');
  });
  const neighbours = async () => withTenant(f.shopId, async trx => {
    const tables = ['stow_tasks', 'pick_reservation_allocations', 'orders', 'problem_bin_custody_events'];
    return Promise.all(tables.map(table => trx(table).where({ shop_id: f.shopId }).select('*')));
  });
  const before = await state(f);
  const beforeNeighbours = await neighbours();
  expect(before.truth).toHaveLength(0);
  const register = { action: 'register', operation_id: crypto.randomUUID(), unit: unitId, bin: PB_BARCODE, previous: null };
  const post = (body: object, token = f.owner) => request(app).post(path).set(auth(token)).send(body);
  const overlap = await Promise.all([post(register), post({ ...register, operation_id: crypto.randomUUID() })]);
  expect(overlap.map(result => result.status).sort()).toEqual([200, 409]);
  const inspect = await request(app).get(path).set(auth(f.owner)).query({ unit: unitId });
  expect(inspect.status).toBe(200);
  const registration = inspect.body.active.registration;
  const winning = overlap[0].status === 200 ? register : { ...register, operation_id: registration };
  expect((await post(winning)).body).toEqual({ operation_id: winning.operation_id, action: 'register', location: PB });
  expect((await post(winning, f.admin)).status).toBe(409);
  const outcome = (token: string) => request(app).get(`${path}/${winning.operation_id}/outcome`).set(auth(token));
  expect((await outcome(f.owner)).body).toMatchObject({ status: 'recorded', request: winning });
  expect((await outcome(f.admin)).body).toEqual({ status: 'unresolved', operation_id: winning.operation_id });
  expect(await state(f)).toEqual(before);
  expect(await neighbours()).toEqual(beforeNeighbours);
  const tasks = async () => {
    const result = await request(app).get('/api/v1/wms/problem-center').set(auth(f.owner));
    expect(result.status).toBe(200);
    return result.body.problem_tasks;
  };
  expect(await tasks()).toEqual(expect.arrayContaining([expect.objectContaining({
    problem_task_id: exception.problem_task_id, status: 'open', registered_problem_bin_location: PB,
  })]));
  const collect = { action: 'collect', unit: unitId, registration, operation_id: crypto.randomUUID() };
  expect((await post(collect)).body).toEqual({ operation_id: collect.operation_id, action: 'collect', location: PB });
  expect(await tasks()).toEqual(expect.arrayContaining([expect.objectContaining({
    problem_task_id: exception.problem_task_id, status: 'open', registered_problem_bin_location: null,
  })]));
  const again = { ...register, operation_id: crypto.randomUUID(), previous: registration };
  expect((await post(again)).status).toBe(200);
  expect((await post(collect)).body).toEqual({ operation_id: collect.operation_id, action: 'collect', location: PB });
  const active = await request(app).get(path).set(auth(f.owner)).query({ unit: unitId });
  expect(active.body.active.registration).toBe(again.operation_id);
  expect(await state(f)).toEqual(before);
  expect(await neighbours()).toEqual(beforeNeighbours);
});

test('physical presence leaves an active Pick reservation and order untouched', async () => {
  const { seedOrder } = await import('./pick-assign-sf-01.fixture');
  const { releaseBatch } = await import('api-src/services/wms/pickBatch.service');
  const { runWithTenantContext } = await import('@lasyncro/backend-core/db.js');
  const f = await createFixture(1);
  const variant = await withTenant(f.shopId, trx => trx('variants').where({
    shop_id: f.shopId, lasyncro_variant_id: f.variantId,
  }).first());
  const order = await seedOrder(f.shopId, variant, 1);
  expect(await tx(f, trx => runWithTenantContext(f.shopId, () =>
    releaseBatch(trx, f.shopId, 'manual', f.ownerId, null, null, [order], true)))).not.toBeNull();

  const snapshot = () => withTenant(f.shopId, async trx => ({
    reservations: await trx('pick_reservation_allocations').where({ shop_id: f.shopId }),
    orders: await trx('orders').where({ shop_id: f.shopId }),
    pick: await trx('pick_batches').where({ shop_id: f.shopId }),
  }));
  const before = await snapshot();
  const accounting = await state(f);
  expect(before.reservations.length).toBeGreaterThan(0);
  expect(before.pick.length).toBeGreaterThan(0);
  const unit = f.lsus[0];
  const path = '/api/v1/wms/problem-bin/physical-presence';
  const registration = crypto.randomUUID();
  const register = await request(app).post(path).set(auth(f.owner)).send({
    action: 'register', unit, bin: PB_BARCODE, operation_id: registration, previous: null,
  });
  expect(register.status).toBe(200);
  expect(await snapshot()).toEqual(before);
  expect(await state(f)).toEqual(accounting);

  const other = await createFixture(1);
  expect((await request(app).get(path).set(auth(other.owner)).query({ unit })).status).toBe(404);
  const collect = await request(app).post(path).set(auth(f.owner)).send({
    action: 'collect', unit, registration, operation_id: crypto.randomUUID(),
  });
  expect(collect.status).toBe(200);
  expect(await snapshot()).toEqual(before);
  expect(await state(f)).toEqual(accounting);
});

// Legacy populated repair + custody integration. Reconstruct only the prior
// schema in a disposable, unconditionally rolled-back migration transaction.
test('root repair conserves populated custody and enables strict Problem Bin registration', async () => {
  const f = await createFixture(1);
  const admin = knexLib({ client: 'pg', connection: { host: process.env.PGHOST, port: Number(process.env.PGPORT), user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD, database: process.env.PGDATABASE }, pool: { min: 0, max: 1 } });
  const rollback = new Error('ROOTED_REPAIR_TEST_ROLLBACK');
  try {
    await admin.transaction(async trx => {
      await trx.raw('SET LOCAL row_security=off');
      await setTenantContext(trx,f.shopId);
      await trx.raw(`
        DROP TRIGGER warehouse_locations_write_lock_0251 ON public.warehouse_locations;
        DROP TRIGGER warehouse_locations_rooted_0251 ON public.warehouse_locations;
        DROP TRIGGER warehouse_locations_root_delete_0251 ON public.warehouse_locations;
        DROP TRIGGER warehouses_write_lock_0251 ON public.warehouses;
        DROP TRIGGER warehouses_root_0251 ON public.warehouses;
        DROP FUNCTION public.guard_rooted_location_0251();
        DROP FUNCTION public.guard_warehouse_root_0251();
        DROP FUNCTION public.resolve_location_parent_0251(integer,uuid,text,text,text,boolean);
        DROP FUNCTION public.lock_location_hierarchy_write_0251();
      `);
      await trx('warehouse_locations').where({shop_id:f.shopId,location_code:A1}).update({parent_location_code:null});
      await rootedMigration.up(trx);
      await trx.raw('SET LOCAL ROLE sf_app');
      await trx.raw('SET LOCAL row_security=on');
      await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);
      const warehouse = await trx('warehouses').where({shop_id:f.shopId,root_location_code:f.rootCode}).first('warehouse_id');
      const snapshot = async () => {
        const result: Record<string,unknown> = {};
        for (const table of ['inventory_truth','inventory_movements','inventory_units','variants','pick_reservation_allocations','pick_batches','stow_tasks']) result[table]=await trx(table).where({shop_id:f.shopId}).orderByRaw('to_jsonb(??)::text',[table]).select('*');
        return result;
      };
      const before=await snapshot();
      const input={shopId:f.shopId,warehouseId:warehouse.warehouse_id,actorId:f.ownerId,locationCodes:[A1],operationId:crypto.randomUUID(),reason:'Ratified legacy orphan repair regression'};
      const repaired=await repairOrphanedLocationParents(trx,input);
      expect(repaired.repaired_codes).toEqual([A1]);
      expect(await snapshot()).toEqual(before);
      expect((await repairOrphanedLocationParents(trx,input)).replayed).toBe(true);
      await expect(assertLocationLifecycleEligible(trx,f.shopId,[A1])).rejects.toThrow('LOCATION_LIFECYCLE_BLOCKED');
      const proof=await inspectRegistration(trx,f.shopId,f.lsus[0],PB);
      const result=await registerExactUnit(trx,f.shopId,f.ownerId,{operation_id:crypto.randomUUID(),mode:'exact',lasyncro_unit_id:f.lsus[0],problem_bin_location:PB,custody_version:proof.custody_version!});
      expect(result.quantity).toBe(1);
      expect((await trx('inventory_units').where({shop_id:f.shopId,lasyncro_unit_id:f.lsus[0]}).first()).current_location_code).toBe(PB);
      const total=await trx('inventory_truth').where({shop_id:f.shopId}).sum('on_hand_quantity as n').first();
      expect(Number(total.n)).toBe(1);
      throw rollback;
    });
  } catch(error) { if(error!==rollback)throw error; } finally { await admin.destroy(); }
});

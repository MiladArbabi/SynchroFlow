// AUTHORED ONLY: requires an accepted disposable restricted-role DB context. Never run directly.
import crypto from 'crypto';
import request from 'supertest';
import {Knex} from 'knex';
import db,{setTenantContext,systemTransaction,withTenant,systemQuery,runWithTenantContext} from '@lasyncro/backend-core/db.js';
import {createTenantShop} from '@lasyncro/backend-core/services/pre-tenant.service.js';
import {createApp} from 'api-src/bootstrap/express';
import {issueTestToken} from '../../unit/helpers/auth';
import {changeProblemCenterAccess,requireProblemCenterAccess} from 'api-src/services/permissions/problemCenterAccess.service';
import {registerExactUnit,inspectRegistration} from 'api-src/services/inventory/problemBinRegistration.service';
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

async function createFixture(units = 4) {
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
      await trx('inventory_units').insert({ shop_id: shopId, lasyncro_variant_id: variantId, status: 'stowed', receive_sequence: i + 1,
        receive_job_line_id: receiveJobLineId, current_location_code: A1, lasyncro_unit_id: id, identity_unverified: false, label_printed_at: new Date() });
      lsus.push(id);
    }
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: A1,
      on_hand_quantity: units, reserved_quantity: 0, committed_quantity: 0, available_quantity: units, last_evaluated_at: new Date() });
    await trx('inventory_movements').insert({ lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
      shop_id: shopId, lasyncro_variant_id: variantId, movement_type: 'inbound_purchase', quantity_delta: units,
      location_code: A1, reference_type: 'test_seed', reference_id: crypto.randomUUID(), platform: 'wms',
      triggered_by: 'test_seed', occurred_at: new Date() });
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

// Observe actual database lock waits before releasing the blocker. No Promise.all-only proof.
async function waitBlocked(pid:number){for(let i=0;i<500;i++){const r=await systemQuery(db.raw('SELECT cardinality(pg_blocking_pids(?)) AS n',[pid]));if(Number(r.rows[0].n)>0)return;}throw new Error('EXPECTED_VISIBLE_DATABASE_BLOCKING');}
test('registration waits on the actual unit lock and rechecks changed identity',async()=>{
 const f=await createFixture(1),body=await registrationBody(f);const holder=await db.transaction();const contender=await db.transaction();
 try {await holder.raw("SELECT set_config('app.current_tenant',?,true)",[String(f.shopId)]);await contender.raw("SELECT set_config('app.current_tenant',?,true)",[String(f.shopId)]);await contender.raw(`SET LOCAL "synchroflow.projection"='true'`);
 await holder('inventory_units').where({shop_id:f.shopId,lasyncro_unit_id:body.lasyncro_unit_id}).forUpdate().first();const pid=Number((await contender.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
 const attempt=registerExactUnit(contender,f.shopId,f.operatorId,body);const outcome=attempt.then(()=>({ok:true}),e=>({ok:false,error:e}));await waitBlocked(pid);
 await holder('inventory_units').where({shop_id:f.shopId,lasyncro_unit_id:body.lasyncro_unit_id}).update({identity_unverified:true});await holder.commit();expect((await outcome).ok).toBe(false);await contender.rollback();expect((await state(f)).registrations).toHaveLength(0);
 }finally {if(!holder.isCompleted())await holder.rollback();if(!contender.isCompleted())await contender.rollback();}
});
test('revocation visibly waits for active authority; subsequent authorization fails',async()=>{
 const f=await createFixture(1);await withTenant(f.shopId,trx=>changeProblemCenterAccess(trx,f.shopId,f.ownerId,f.solverId,true));
 const actor=await db.transaction(),revoker=await db.transaction();try{for(const t of [actor,revoker])await t.raw("SELECT set_config('app.current_tenant',?,true)",[String(f.shopId)]);
 await requireProblemCenterAccess(actor,f.shopId,f.solverId);const pid=Number((await revoker.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
 const revoke=changeProblemCenterAccess(revoker,f.shopId,f.ownerId,f.solverId,false);await waitBlocked(pid);await actor.commit();await revoke;await revoker.commit();await expect(withTenant(f.shopId,trx=>requireProblemCenterAccess(trx,f.shopId,f.solverId))).rejects.toThrow();
 }finally{if(!actor.isCompleted())await actor.rollback();if(!revoker.isCompleted())await revoker.rollback();}
});
test('overlapping release and write-off serialize on actual hierarchy lock; one receipt wins',async()=>{
 const f=await createFixture(1),body=await registrationBody(f);await tx(f,trx=>registerExactUnit(trx,f.shopId,f.operatorId,body));await withTenant(f.shopId,trx=>changeProblemCenterAccess(trx,f.shopId,f.ownerId,f.solverId,true));
 const first=await db.transaction(),second=await db.transaction();try{for(const t of [first,second]){await t.raw("SELECT set_config('app.current_tenant',?,true)",[String(f.shopId)]);await t.raw(`SET LOCAL "synchroflow.projection"='true'`);}
 await settleExactRegistration(first,f.shopId,f.solverId,{operation_id:crypto.randomUUID(),registration_id:body.operation_id,action:'release',problem_bin_scan:PB,lasyncro_unit_id:body.lasyncro_unit_id,destination_scan:A2});
 const pid=Number((await second.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);const attempt=settleExactRegistration(second,f.shopId,f.solverId,{operation_id:crypto.randomUUID(),registration_id:body.operation_id,action:'write_off',problem_bin_scan:PB,lasyncro_unit_id:body.lasyncro_unit_id,write_off_reason:'damaged'}).then(()=>({ok:true}),e=>({ok:false,error:e}));
 await waitBlocked(pid);await first.commit();expect((await attempt).ok).toBe(false);await second.rollback();expect((await state(f)).settlements).toHaveLength(1);
 }finally{if(!first.isCompleted())await first.rollback();if(!second.isCompleted())await second.rollback();}
});

// C6 delta: adverse ordering and protected writers use real restricted transactions.
async function c6Snapshot(f:Fixture,trx?:Knex.Transaction){
 const read=async(t:Knex.Transaction)=>{const out:Record<string,unknown>={};for(const table of ['inventory_truth','inventory_units','inventory_movements','problem_bin_registration_operations','problem_bin_registration_resolutions','problem_bin_registration_balances','problem_bin_registration_members','problem_center_tasks','stow_tasks','inventory_recount_tasks','inventory_recount_lines','pick_reservation_allocations','shop_memberships','problem_center_access_grants','operator_audit_log'])out[table]=await t(table).where({shop_id:f.shopId}).orderByRaw('to_jsonb(??)::text',[table]);return out;};
 return trx?read(trx):withTenant(f.shopId,read);
}
async function c6Observed(holderPid:number,pid:number){
 const deadline=Date.now()+10000;
 for(;;){const r=await systemQuery(db.raw(`SELECT a.pid,a.usename,a.state,a.xact_start,a.wait_event_type,a.wait_event,pg_blocking_pids(a.pid) AS blockers,r.rolsuper,r.rolbypassrls FROM pg_stat_activity a JOIN pg_roles r ON r.rolname=a.usename WHERE a.pid=?`,[pid]));const row=r.rows[0];if(row?.blockers.includes(holderPid)){expect(pid).not.toBe(holderPid);expect(row).toMatchObject({usename:'sf_app',state:'active',wait_event_type:'Lock',rolsuper:false,rolbypassrls:false});expect(row.xact_start).not.toBeNull();console.log('C6_OBSERVED_BLOCKING',JSON.stringify({holderPid,...row}));return;}if(Date.now()>deadline)throw new Error('C6_OVERLAP_NOT_ESTABLISHED');await new Promise(r=>setTimeout(r,10));}
}
test.each(['revocation-first','live-role-change','membership-revocation'] as const)('C6 adverse authorization %s wins before a waiting mutation',async mode=>{
 const f=await createFixture(1),body=await registrationBody(f);
 if(mode!=='membership-revocation')await tx(f,t=>registerExactUnit(t,f.shopId,f.operatorId,body));
 if(mode==='revocation-first')await withTenant(f.shopId,t=>changeProblemCenterAccess(t,f.shopId,f.ownerId,f.solverId,true));
 const holder=await db.transaction(),contender=await db.transaction();
 try{
  for(const t of [holder,contender]){await setTenantContext(t,f.shopId);await t.raw(`SET LOCAL "synchroflow.projection"='true'`);}
  const holderPid=Number((await holder.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid),pid=Number((await contender.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  if(mode==='revocation-first')await changeProblemCenterAccess(holder,f.shopId,f.ownerId,f.solverId,false);
  else if(mode==='live-role-change'){await holder('shop_memberships').where({shop_id:f.shopId,user_id:f.adminId}).update({role:'operator'});await holder('users').where({shop_id:f.shopId,id:f.adminId}).update({role:'operator'});}
  else await holder('shop_memberships').where({shop_id:f.shopId,user_id:f.operatorId}).update({revoked_at:new Date()});
  const expected=await c6Snapshot(f,holder);
  const attempt=(mode==='membership-revocation'?registerExactUnit(contender,f.shopId,f.operatorId,body):settleExactRegistration(contender,f.shopId,mode==='live-role-change'?f.adminId:f.solverId,{operation_id:crypto.randomUUID(),registration_id:body.operation_id,action:'write_off',problem_bin_scan:PB,lasyncro_unit_id:body.lasyncro_unit_id,write_off_reason:'damaged'})).then(value=>({ok:true,value}),error=>({ok:false,error}));
  await c6Observed(holderPid,pid);await holder.commit();const result=await attempt;expect(result).toMatchObject({ok:false,error:{statusCode:403,errorCode:mode==='membership-revocation'?'PROBLEM_BIN_REGISTRATION_FORBIDDEN':'PROBLEM_CENTER_ACCESS_FORBIDDEN'}});await contender.rollback();expect(await c6Snapshot(f)).toEqual(expected);
 }finally{if(!holder.isCompleted())await holder.rollback();if(!contender.isCompleted())await contender.rollback();}
});
test.each(['hierarchy','assigned-stow','incident','recount','reservation'] as const)('C6 registration revalidates %s writer committed during observed overlap',async mode=>{
 const f=await createFixture(1),body=await registrationBody(f);let order:string|undefined;
 if(mode==='reservation'){const {seedOrder}=await import('./pick-assign-sf-01.fixture');const variant=await withTenant(f.shopId,t=>t('variants').where({shop_id:f.shopId,lasyncro_variant_id:f.variantId}).first());order=await seedOrder(f.shopId,variant,1);}
 const holder=await db.transaction(),contender=await db.transaction();
 try{
  for(const t of [holder,contender]){await setTenantContext(t,f.shopId);await t.raw(`SET LOCAL "synchroflow.projection"='true'`);}
  const holderPid=Number((await holder.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid),pid=Number((await contender.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  await holder.raw('SELECT pg_advisory_xact_lock(1305,?)',[f.shopId]);
  const attempt=registerExactUnit(contender,f.shopId,f.operatorId,body).then(value=>({ok:true,value}),error=>({ok:false,error}));await c6Observed(holderPid,pid);
  if(mode==='hierarchy')await holder('warehouse_locations').where({shop_id:f.shopId,location_code:A1}).update({active:false});
  else if(mode==='assigned-stow')await holder('stow_tasks').insert({shop_id:f.shopId,lasyncro_variant_id:f.variantId,quantity:1,location_code:A1,status:'pending',trigger:'inbound_stock'});
  else if(mode==='incident')await holder('problem_center_tasks').insert({shop_id:f.shopId,status:'open',source:'stow',lasyncro_variant_id:f.variantId,lasyncro_unit_id:f.lsus[0],quantity:1,exception_type:'damaged'});
  else if(mode==='recount'){const {createRecountTask}=await import('api-src/services/wms/inventoryRecount.service');await createRecountTask(holder,{shopId:f.shopId,scope:'location',locationCode:A1,createdBy:f.ownerId});}
  else{const {releaseBatch}=await import('api-src/services/wms/pickBatch.service');expect(await runWithTenantContext(f.shopId,()=>releaseBatch(holder,f.shopId,'manual',f.ownerId,null,null,[order!],true))).not.toBeNull();}
  const expected=await c6Snapshot(f,holder);await holder.commit();const code={hierarchy:'FREE_STOW_LOCATION_INELIGIBLE','assigned-stow':'FREE_STOW_ASSIGNED_STOW_REQUIRED',incident:'FREE_STOW_PROTECTED_CUSTODY',recount:'FREE_STOW_UNDER_RECOUNT',reservation:'FREE_STOW_STOCK_RESERVED'}[mode];expect(await attempt).toMatchObject({ok:false,error:{statusCode:409,errorCode:code}});await contender.rollback();expect(await c6Snapshot(f)).toEqual(expected);
 }finally{if(!holder.isCompleted())await holder.rollback();if(!contender.isCompleted())await contender.rollback();}
});

test('C6 destination-less Stow activation during a unit wait refuses exact registration',async()=>{
 const f=await createFixture(1),body=await registrationBody(f);const holder=await db.transaction(),contender=await db.transaction();
 try{
  for(const t of [holder,contender]){await setTenantContext(t,f.shopId);await t.raw(`SET LOCAL "synchroflow.projection"='true'`);}
  const holderPid=Number((await holder.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid),pid=Number((await contender.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  await holder('inventory_units').where({shop_id:f.shopId,lasyncro_unit_id:f.lsus[0]}).forUpdate().first();
  const attempt=registerExactUnit(contender,f.shopId,f.operatorId,body).then(value=>({ok:true,value}),error=>({ok:false,error}));await c6Observed(holderPid,pid);
  const {createStowTask}=await import('api-src/services/wms/stow.service');
  const writer=await withTenant(f.shopId,async trx=>{const identity=(await trx.raw('SELECT session_user,current_user,pg_backend_pid() AS pid')).rows[0];const task=await createStowTask(trx,{shopId:f.shopId,lasyncroVariantId:f.variantId,quantity:1,trigger:'return_restock'});return{identity,task};});
  expect([holderPid,pid]).not.toContain(Number(writer.identity.pid));expect(writer.identity).toMatchObject({session_user:'sf_app',current_user:'sf_app'});
  const expected=await c6Snapshot(f,holder);await holder.commit();const result=await attempt;
  // Capture the actual uncommitted result before rollback; never commit an unexpected admission.
  console.log('C6_STOW_ACTIVATION_RESULT',JSON.stringify({writer,result,uncommitted:await c6Snapshot(f,contender)}));await contender.rollback();
  expect(result).toMatchObject({ok:false,error:{statusCode:409,errorCode:'FREE_STOW_ASSIGNED_STOW_REQUIRED'}});expect(await c6Snapshot(f)).toEqual(expected);
 }finally{if(!holder.isCompleted())await holder.rollback();if(!contender.isCompleted())await contender.rollback();}
});

// Correction-002: real overlapping transactions exercise both sides of the
// parent-row fence. NOWAIT refusals need no artificial sleep or waiter release.
test('custody fence refuses destination-less activation until exact registration commits',async()=>{
 const f=await createFixture(1),body=await registrationBody(f),registration=await db.transaction(),writer=await db.transaction();
 try{
  for(const t of [registration,writer]){await setTenantContext(t,f.shopId);await t.raw(`SET LOCAL "synchroflow.projection"='true'`);}
  const identities=[];for(const t of [registration,writer])identities.push((await t.raw('SELECT session_user,current_user,pg_backend_pid() AS pid,txid_current()::text AS xid')).rows[0]);
  expect(identities[0].pid).not.toBe(identities[1].pid);expect(identities[0].xid).not.toBe(identities[1].xid);for(const i of identities)expect(i).toMatchObject({session_user:'sf_app',current_user:'sf_app'});
  const result=await registerExactUnit(registration,f.shopId,f.operatorId,body),expected=await c6Snapshot(f,registration);
  const {createStowTask}=await import('api-src/services/wms/stow.service');
  await expect(createStowTask(writer,{shopId:f.shopId,lasyncroVariantId:f.variantId,quantity:1,trigger:'return_restock'})).rejects.toMatchObject({code:'55P03'});
  console.log('CUSTODY_REGISTRATION_FIRST',JSON.stringify({identities,operation:result.operation_id,writer_refusal:'55P03',registration_still_open:!registration.isCompleted()}));
  await writer.rollback();await registration.commit();expect(await c6Snapshot(f)).toEqual(expected);
  const after=await state(f);expect(after.registrations).toHaveLength(1);expect(after.movements.filter(m=>m.reference_id===body.operation_id)).toHaveLength(2);expect(after.truth.reduce((n,r)=>n+Number(r.on_hand_quantity),0)).toBe(1);
 }finally{if(!registration.isCompleted())await registration.rollback();if(!writer.isCompleted())await writer.rollback();}
});
test('uncommitted destination-less task fences exact registration with zero losing effects',async()=>{
 const f=await createFixture(1),body=await registrationBody(f),writer=await db.transaction(),registration=await db.transaction();
 try{
  for(const t of [writer,registration]){await setTenantContext(t,f.shopId);await t.raw(`SET LOCAL "synchroflow.projection"='true'`);}
  const identities=[];for(const t of [writer,registration])identities.push((await t.raw('SELECT session_user,current_user,pg_backend_pid() AS pid,txid_current()::text AS xid')).rows[0]);
  expect(identities[0].pid).not.toBe(identities[1].pid);expect(identities[0].xid).not.toBe(identities[1].xid);for(const i of identities)expect(i).toMatchObject({session_user:'sf_app',current_user:'sf_app'});
  const {createStowTask}=await import('api-src/services/wms/stow.service');const task=await createStowTask(writer,{shopId:f.shopId,lasyncroVariantId:f.variantId,quantity:1,trigger:'return_restock'}),expected=await c6Snapshot(f,writer);
  await expect(registerExactUnit(registration,f.shopId,f.operatorId,body)).rejects.toMatchObject({code:'55P03'});
  console.log('CUSTODY_STOW_FIRST',JSON.stringify({identities,task,registration_refusal:'55P03',writer_still_open:!writer.isCompleted()}));
  await registration.rollback();await writer.commit();expect(await c6Snapshot(f)).toEqual(expected);
  const after=await state(f);expect(after.registrations).toHaveLength(0);expect(after.movements.filter(m=>m.reference_id===body.operation_id)).toHaveLength(0);expect(after.units[0]).toMatchObject({status:'stowed',current_location_code:A1});
 }finally{if(!writer.isCompleted())await writer.rollback();if(!registration.isCompleted())await registration.rollback();}
});

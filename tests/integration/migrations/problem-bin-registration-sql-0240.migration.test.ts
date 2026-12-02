import crypto from 'node:crypto';
import knex, { type Knex } from 'knex';
import db, { setTenantContext, systemQuery } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { inspectAggregateRegistration, inspectCohortRegistration, registerAggregateStock, registerCohortStock } from 'api-src/services/inventory/problemBinRegistration.service';
import { settleAggregateRegistration, settleCohortRegistration } from 'api-src/services/inventory/problemBinRegistrationResolution.service';

// Require the canonical TypeScript output, not an in-memory migration substitute.
const correction: typeof import('../../../apps/backend/migrations/20261129120000_0240_problem_bin_registration_sql_guards') =
  require('../../../apps/backend/dist/migrations/20261129120000_0240_problem_bin_registration_sql_guards.js');
const names = ['validate_problem_bin_aggregate_registration', 'validate_problem_bin_cohort_registration', 'validate_problem_bin_aggregate_settlement', 'validate_problem_bin_cohort_settlement'];
const rollback = new Error('ROLLBACK_0240_REHEARSAL');
let admin: Knex;
const savedFlag = process.env.PROBLEM_BIN_REGISTRATION_ENABLED;

beforeAll(async () => {
  expect(process.env.SYNCHROFLOW_DISPOSABLE_TEST_DB).toBe('1');
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_/);
  const identity = await systemQuery(db.raw(`SELECT session_user, current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user`));
  expect(identity.rows[0]).toEqual({session_user:'sf_app',current_user:'sf_app',rolsuper:false,rolbypassrls:false});
  admin = knex({client:'pg', connection:{host:process.env.PGHOST,port:Number(process.env.PGPORT),database:process.env.PGDATABASE,user:process.env.PGMIGRATION_USER,password:process.env.PGMIGRATION_PASSWORD}});
  process.env.PROBLEM_BIN_REGISTRATION_ENABLED = 'true';
});
afterAll(async () => {
  if(savedFlag === undefined) delete process.env.PROBLEM_BIN_REGISTRATION_ENABLED; else process.env.PROBLEM_BIN_REGISTRATION_ENABLED=savedFlag;
  await admin?.destroy(); await db.destroy();
});

async function catalog(connection: Knex) {
  const functions = (await connection.raw(`SELECT p.oid,p.proname,p.proowner,p.proacl::text,p.prosecdef,p.proleakproof,p.provolatile,p.proconfig,p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=ANY(?::text[]) ORDER BY p.proname`,[names])).rows;
  const tables = (await connection.raw(`SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,c.relacl::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN('r','p','v') ORDER BY c.relname`)).rows;
  const triggers = (await connection.raw(`SELECT c.relname,t.tgname,t.tgfoid,pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal ORDER BY c.relname,t.tgname`)).rows;
  const policies = (await connection.raw(`SELECT * FROM pg_policies WHERE schemaname='public' ORDER BY tablename,policyname`)).rows;
  const migrations = await connection('knex_migrations').select('*').orderBy('id');
  const checksums = await connection('migration_checksums').select('*').orderBy('name');
  return {functions,tables,triggers,policies,migrations,checksums};
}
async function sequenceState(connection: Knex) {
  const rows = (await connection.raw(`SELECT sequencename FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename`)).rows;
  const state: Record<string, unknown> = {};
  for(const row of rows) state[row.sequencename] = (await connection.raw('SELECT last_value::text,is_called FROM ??',[`public.${row.sequencename}`])).rows[0];
  return state;
}
// Roll back AND release the savepoint: registration guards require movement
// xmin to be the outer transaction ID, not a surviving savepoint subtransaction.
async function guardedProbe<T>(trx: Knex.Transaction, fn: (connection: Knex.Transaction) => Promise<T>) {
  await trx.raw('SAVEPOINT guard_probe');
  try {
    const value = await fn(trx);
    await trx.raw('RELEASE SAVEPOINT guard_probe');
    return value;
  } catch(error) {
    await trx.raw('ROLLBACK TO SAVEPOINT guard_probe');
    await trx.raw('RELEASE SAVEPOINT guard_probe');
    throw error;
  }
}
async function fixture(trx: Knex.Transaction, cohort: boolean) {
  const nonce=crypto.randomBytes(6).toString('hex');
  const shopId=await createTenantShop(trx,`sql0240-${nonce}`); await setTenantContext(trx,shopId);
  const [actor]=await trx('users').insert({shop_id:shopId,email:`sql0240-${nonce}@test.example`,password_hash:'test',first_name:'0240',role:'operator'}).returning('id');
  const actorId=Number(actor.id);await trx('shop_memberships').insert({shop_id:shopId,user_id:actorId,role:'operator'});
  await trx('shop_wms_settings').insert({shop_id:shopId,bootstrap_model:'reconcile_opening_expectation_v2'}).onConflict('shop_id').ignore();
  const warehouse=crypto.randomUUID(),root=`WH-${shopId}-ROOT`,variantId=crypto.randomUUID(),productId=crypto.randomUUID(),scan=`SQL0240-${nonce}`;
  await trx('warehouses').insert({shop_id:shopId,warehouse_id:warehouse,name:'0240',root_location_code:root,is_default:true,active:true});
  await trx('warehouse_locations').insert([{shop_id:shopId,warehouse_id:warehouse,location_code:root,type:'warehouse',parent_location_code:null,active:true},...['SRC','PB'].map(code=>({shop_id:shopId,warehouse_id:warehouse,location_code:code,type:'bin',parent_location_code:root,zone_type:code==='SRC'?'storage':'problem',active:true}))]);
  await trx('products').insert({shop_id:shopId,lasyncro_product_id:productId,title:'0240',status:'active',product_type:'physical'});
  await trx('variants').insert({shop_id:shopId,lasyncro_product_id:productId,lasyncro_variant_id:variantId,title:'0240',sku:scan,barcode:scan,unit_cost:5,status:'active'});
  const quantity=cohort?3:5;await trx.raw(`SET LOCAL "synchroflow.projection"='true'`);
  await trx('inventory_truth').insert({shop_id:shopId,lasyncro_variant_id:variantId,location_code:'SRC',on_hand_quantity:quantity,available_quantity:quantity,reserved_quantity:0,committed_quantity:0,last_evaluated_at:new Date()});
  const originAt=new Date(Date.now()-180000),countedAt=new Date(Date.now()-120000);
  await trx('inventory_movements').insert({shop_id:shopId,lasyncro_variant_id:variantId,lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),location_code:'SRC',movement_type:cohort?'inbound_purchase':'opening_balance',quantity_delta:quantity,reference_type:'test_seed',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:originAt,created_at:originAt});
  if(cohort) {
    const [supplier]=await trx('suppliers').insert({shop_id:shopId,name:'0240 supplier',active:true}).returning('id');
    const [po]=await trx('purchase_orders').insert({shop_id:shopId,supplier_id:supplier.id,status:'received'}).returning('id');
    const [poLine]=await trx('purchase_order_line_items').insert({shop_id:shopId,po_id:po.id,lasyncro_variant_id:variantId,description:'0240',quantity_ordered:quantity,quantity_received:quantity}).returning('id');
    const [job]=await trx('receive_jobs').insert({shop_id:shopId,po_id:po.id,status:'closed',total_variants:1,total_units:quantity}).returning('receive_job_id');
    const [line]=await trx('receive_job_lines').insert({shop_id:shopId,receive_job_id:job.receive_job_id,po_line_item_id:poLine.id,lasyncro_variant_id:variantId,quantity_expected:quantity,quantity_accepted:quantity,inspection_complete:true}).returning('receive_job_line_id');
    for(let n=0;n<quantity;n++) await trx('inventory_units').insert({shop_id:shopId,lasyncro_variant_id:variantId,lasyncro_unit_id:`LSU-${crypto.randomUUID().slice(0,12)}`,receive_job_line_id:line.receive_job_line_id,receive_sequence:n+1,status:'stowed',current_location_code:'SRC',identity_unverified:false,label_printed_at:null});
  } else {
    const [task]=await trx('inventory_recount_tasks').insert({shop_id:shopId,warehouse_id:warehouse,label:`CNT-0240-${nonce}`,scope:'location',scope_location_code:'SRC',purpose:'cycle_count',status:'committed',blind:true,created_by:actorId,claimed_by:actorId,counted_at:countedAt,committed_at:countedAt}).returning('recount_task_id');
    await trx('inventory_recount_lines').insert({shop_id:shopId,recount_task_id:task.recount_task_id,lasyncro_variant_id:variantId,location_code:'SRC',expected_quantity:quantity,counted_quantity:quantity,variance:0,count_method:'bin_quantity',scan_count:null,counted_by:actorId,counted_at:countedAt,window_from:new Date(Date.now()-150000),window_computed_at:countedAt,window_delta:0});
  }
  return {shopId,actorId,variantId,scan,quantity};
}
async function state(trx: Knex.Transaction, shopId: number) {
  const tables=['inventory_truth','inventory_units','inventory_movements','problem_bin_registration_operations','problem_bin_registration_balances','problem_bin_registration_members','problem_center_tasks','operator_audit_log'];
  const rows:Record<string,any[]>={};
  for(const table of tables) rows[table]=await trx(table).where({shop_id:shopId}).orderByRaw('to_jsonb(??)::text',[table]);
  return rows;
}

test.each([false,true])('compiled 0240 repairs cohort=%s with restricted guards, conservation and complete rollback',async cohort=>{
  const before=await catalog(admin),sequences=await sequenceState(admin),ids:number[]=[];
  const auth=(await admin.raw('SELECT session_user,current_user')).rows[0];
  const trx=await admin.transaction();
  try {
    // Transactional RESTART isolates allocations; outer ROLLBACK restores exact
    // sequence states as well as rows. No committed setval/reset is performed.
    const owned=(await trx.raw(`SELECT DISTINCT pg_get_serial_sequence(t,c) AS name FROM (VALUES ('public.shops','id'),('public.users','id'),('public.shop_memberships','id'),('public.suppliers','id'),('public.operator_audit_log','id')) AS x(t,c)`)).rows;
    for(const row of owned.filter((x:{name:string|null})=>x.name)) {
      const current=(await trx.raw('SELECT last_value::text,is_called FROM ??',[row.name])).rows[0];
      const increment=(await trx.raw('SELECT seqincrement::text FROM pg_sequence WHERE seqrelid=?::regclass',[row.name])).rows[0].seqincrement;
      const next=BigInt(current.last_value)+(current.is_called?BigInt(increment):0n);
      await trx.raw(`ALTER SEQUENCE ?? RESTART WITH ${next.toString()}`,[row.name]);
    }
    await correction.up(trx);
    const installed=await catalog(trx);
    const attributes=(rows:any[])=>rows.map(({prosrc,...attributes})=>attributes);
    expect(attributes(installed.functions)).toEqual(attributes(before.functions));
    for(const key of ['tables','triggers','policies','migrations','checksums'] as const) expect(installed[key]).toEqual(before[key]);
    // The original login is the setup principal; only local authorization is
    // reduced after DDL, making both session_user/current_user sf_app. Uncommitted
    // corrected definitions cannot be seen by a separate runtime connection.
    await trx.raw('SET LOCAL SESSION AUTHORIZATION sf_app');
    expect((await trx.raw(`SELECT session_user,current_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`)).rows[0]).toEqual({session_user:'sf_app',current_user:'sf_app',rolsuper:false,rolbypassrls:false});
    const f=await fixture(trx,cohort);ids.push(f.shopId);
    const original=await state(trx,f.shopId);
    const proof=cohort?await inspectCohortRegistration(trx,f.shopId,f.actorId,f.scan,'SRC','PB'):await inspectAggregateRegistration(trx,f.shopId,f.actorId,f.scan,'SRC','PB');
    const body:any={operation_id:crypto.randomUUID(),mode:'quantity',representation:cohort?'whole_cohort':'aggregate_counted',product_scan:f.scan,variant_id:f.variantId,source_location:'SRC',problem_bin_location:'PB',quantity:3,custody_version:proof.custody_version};
    if(cohort) Object.assign(body,{member_ids:(proof as any).member_ids,cohort_fingerprint:(proof as any).cohort_fingerprint});
    const register=(connection:Knex.Transaction,input=body,actor=f.actorId)=>cohort?registerCohortStock(connection,f.shopId,actor,input):registerAggregateStock(connection,f.shopId,actor,input);
    // Refusals retain complete named pre-state, including audit and receipts.
    await expect(guardedProbe(trx,sp=>register(sp,{...body,operation_id:crypto.randomUUID(),quantity:cohort?2:6}))).rejects.toThrow();
    await expect(guardedProbe(trx,sp=>register(sp,body,f.actorId+1000000))).rejects.toThrow();
    expect(await state(trx,f.shopId)).toEqual(original);
    const result=await register(trx);expect(result).toMatchObject({registration_id:body.operation_id,representation:body.representation,quantity:3});
    const after=await state(trx,f.shopId);
    expect(after.inventory_truth.reduce((n,row)=>n+Number(row.on_hand_quantity),0)).toBe(f.quantity);
    expect(after.inventory_truth.find(row=>row.location_code==='SRC').on_hand_quantity).toBe(f.quantity-3);
    expect(after.inventory_truth.find(row=>row.location_code==='PB').on_hand_quantity).toBe(3);
    expect(after.inventory_movements.filter(row=>row.reference_id===body.operation_id).map(row=>Number(row.quantity_delta)).sort((a,b)=>a-b)).toEqual([-3,3]);
    expect(after.problem_bin_registration_operations).toHaveLength(1);
    expect(after.problem_bin_registration_balances).toEqual([expect.objectContaining({registration_id:body.operation_id,original_quantity:3,remaining_quantity:3,released_quantity:0,written_off_quantity:0,version:0})]);
    expect(after.problem_center_tasks).toEqual(original.problem_center_tasks);
    expect(after.operator_audit_log).toHaveLength(1);
    if(cohort) {
      expect(after.inventory_units.map(u=>u.id).sort()).toEqual(original.inventory_units.map(u=>u.id).sort());
      expect(after.inventory_units.every(u=>u.status==='quarantined'&&u.current_location_code==='PB'&&u.quarantined_from_location==='SRC')).toBe(true);
      expect(after.problem_bin_registration_members.map(m=>m.unit_id).sort()).toEqual(body.member_ids);
    } else {expect(after.inventory_units).toEqual(original.inventory_units);expect(after.problem_bin_registration_members).toEqual([]);}
    expect(await register(trx)).toEqual(result);expect(await state(trx,f.shopId)).toEqual(after);
    await expect(guardedProbe(trx,sp=>sp('problem_bin_registration_operations').where({shop_id:f.shopId,operation_id:body.operation_id}).update({operator_id:f.actorId+1}))).rejects.toThrow();
    await expect(guardedProbe(trx,sp=>sp('problem_bin_registration_balances').where({shop_id:f.shopId,registration_id:body.operation_id}).update({remaining_quantity:0}))).rejects.toThrow();
    expect(await state(trx,f.shopId)).toEqual(after);
    const foreign=await createTenantShop(trx,`sql0240-foreign-${crypto.randomUUID()}`);ids.push(foreign);await setTenantContext(trx,foreign);
    expect(await trx('problem_bin_registration_operations').where({operation_id:body.operation_id})).toEqual([]);
    await expect(guardedProbe(trx,sp=>sp('problem_bin_registration_operations').insert({shop_id:f.shopId,operation_id:crypto.randomUUID(),operator_id:f.actorId,request:body,result}))).rejects.toThrow();
    throw rollback;
  } catch(error) { if(error!==rollback) throw error; }
  finally { await trx.rollback(); }
  expect((await admin.raw('SELECT session_user,current_user')).rows[0]).toEqual(auth);
  expect(await catalog(admin)).toEqual(before);
  expect(await sequenceState(admin)).toEqual(sequences);
  expect(await admin('shops').whereIn('id',ids)).toEqual([]);
});


async function settlementState(trx: Knex.Transaction, shopId: number): Promise<Record<string, any[]> & {resolutions: any[]}> {
  return {...await state(trx,shopId),resolutions:await trx('problem_bin_registration_resolutions').where({shop_id:shopId}).orderBy('operation_id')};
}

test.each([
  {cohort:false,action:'release' as const}, {cohort:false,action:'write_off' as const},
  {cohort:true,action:'release' as const}, {cohort:true,action:'write_off' as const},
])('0240 settlement cohort=$cohort action=$action preserves conservation, custody and replay',async ({cohort,action})=>{
  const before=await catalog(admin),sequences=await sequenceState(admin),ids:number[]=[];
  const auth=(await admin.raw('SELECT session_user,current_user')).rows[0];
  const trx=await admin.transaction();
  try {
    const owned=(await trx.raw(`SELECT DISTINCT pg_get_serial_sequence(t,c) AS name FROM (VALUES ('public.shops','id'),('public.users','id'),('public.shop_memberships','id'),('public.suppliers','id'),('public.operator_audit_log','id')) AS x(t,c)`)).rows;
    for(const row of owned.filter((x:{name:string|null})=>x.name)) {
      const current=(await trx.raw('SELECT last_value::text,is_called FROM ??',[row.name])).rows[0];
      const increment=(await trx.raw('SELECT seqincrement::text FROM pg_sequence WHERE seqrelid=?::regclass',[row.name])).rows[0].seqincrement;
      await trx.raw(`ALTER SEQUENCE ?? RESTART WITH ${(BigInt(current.last_value)+(current.is_called?BigInt(increment):0n)).toString()}`,[row.name]);
    }
    await correction.up(trx);
    const installed=await catalog(trx);
    expect(installed.functions.map(({prosrc,...attributes}:any)=>attributes)).toEqual(before.functions.map(({prosrc,...attributes}:any)=>attributes));
    for(const key of ['tables','triggers','policies','migrations','checksums'] as const) expect(installed[key]).toEqual(before[key]);
    await trx.raw('SET LOCAL SESSION AUTHORIZATION sf_app');
    expect((await trx.raw(`SELECT session_user,current_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`)).rows[0]).toEqual({session_user:'sf_app',current_user:'sf_app',rolsuper:false,rolbypassrls:false});
    const f=await fixture(trx,cohort);ids.push(f.shopId);
    // A genuine management actor may settle; PostgreSQL identity remains sf_app.
    await trx('users').where({id:f.actorId,shop_id:f.shopId}).update({role:'owner'});
    await trx('shop_memberships').where({user_id:f.actorId,shop_id:f.shopId}).update({role:'owner'});
    const source=await trx('warehouse_locations').where({shop_id:f.shopId,location_code:'SRC'}).first();
    await trx('warehouse_locations').insert({shop_id:f.shopId,warehouse_id:source.warehouse_id,location_code:'DST',type:'bin',parent_location_code:source.parent_location_code,zone_type:'storage',active:true});
    await trx('inventory_truth').insert({shop_id:f.shopId,lasyncro_variant_id:f.variantId,location_code:'DST',on_hand_quantity:0,available_quantity:0,reserved_quantity:0,committed_quantity:0,last_evaluated_at:new Date()});
    if(!cohort) {
      // Independent zero destination count is required for aggregate release.
      const countedAt=new Date(Date.now()-120000);
      const [task]=await trx('inventory_recount_tasks').insert({shop_id:f.shopId,warehouse_id:source.warehouse_id,label:`CNT-DST-${crypto.randomBytes(5).toString('hex')}`,scope:'location',scope_location_code:'DST',purpose:'cycle_count',status:'committed',blind:true,created_by:f.actorId,claimed_by:f.actorId,counted_at:countedAt,committed_at:countedAt}).returning('recount_task_id');
      await trx('inventory_recount_lines').insert({shop_id:f.shopId,recount_task_id:task.recount_task_id,lasyncro_variant_id:f.variantId,location_code:'DST',expected_quantity:0,counted_quantity:0,variance:0,count_method:'bin_quantity',scan_count:null,counted_by:f.actorId,counted_at:countedAt,window_from:new Date(Date.now()-150000),window_computed_at:countedAt,window_delta:0});
    }
    const proof=cohort?await inspectCohortRegistration(trx,f.shopId,f.actorId,f.scan,'SRC','PB'):await inspectAggregateRegistration(trx,f.shopId,f.actorId,f.scan,'SRC','PB');
    const registration:any={operation_id:crypto.randomUUID(),mode:'quantity',representation:cohort?'whole_cohort':'aggregate_counted',product_scan:f.scan,variant_id:f.variantId,source_location:'SRC',problem_bin_location:'PB',quantity:3,custody_version:proof.custody_version};
    if(cohort)Object.assign(registration,{member_ids:(proof as any).member_ids,cohort_fingerprint:(proof as any).cohort_fingerprint});
    if(cohort)await registerCohortStock(trx,f.shopId,f.actorId,registration);else await registerAggregateStock(trx,f.shopId,f.actorId,registration);
    const registered=await settlementState(trx,f.shopId),q=cohort?3:1;
    const body:any={operation_id:crypto.randomUUID(),registration_id:registration.operation_id,mode:'quantity',representation:registration.representation,variant_id:f.variantId,action,problem_bin_scan:'PB',product_scan:f.scan,quantity:q,expected_version:0,...(action==='release'?{destination_scan:'DST'}:{write_off_reason:'damaged'})};
    if(cohort)Object.assign(body,{member_ids:registration.member_ids,cohort_fingerprint:registration.cohort_fingerprint});
    const settle=(connection:Knex.Transaction,input=body,actor=f.actorId)=>cohort?settleCohortRegistration(connection,f.shopId,actor,input):settleAggregateRegistration(connection,f.shopId,actor,input);
    const result=await settle(trx);
    expect(result).toMatchObject({operation_id:body.operation_id,registration_id:registration.operation_id,quantity:q,representation:body.representation,authority:'management',outcome:action==='release'?'released':'written_off',remaining_quantity:3-q,balance_version:1});
    const after=await settlementState(trx,f.shopId);
    expect(after.inventory_truth.reduce((n,row)=>n+Number(row.on_hand_quantity),0)).toBe(f.quantity-(action==='write_off'?q:0));
    expect(after.inventory_truth.find(row=>row.location_code==='PB').on_hand_quantity).toBe(3-q);
    expect(after.inventory_truth.find(row=>row.location_code==='DST').on_hand_quantity).toBe(action==='release'?q:0);
    expect(after.inventory_movements.filter(row=>row.reference_id===body.operation_id).map(row=>Number(row.quantity_delta)).sort((a,b)=>a-b)).toEqual(action==='release'?[-q,q]:[-q]);
    expect(after.problem_bin_registration_operations).toEqual(registered.problem_bin_registration_operations);
    expect(after.problem_bin_registration_members).toEqual(registered.problem_bin_registration_members);
    expect(after.problem_center_tasks).toEqual(registered.problem_center_tasks);
    expect(after.resolutions).toHaveLength(1);expect(after.operator_audit_log).toHaveLength(registered.operator_audit_log.length+1);
    expect(after.problem_bin_registration_balances).toEqual([expect.objectContaining({registration_id:registration.operation_id,original_quantity:3,remaining_quantity:3-q,released_quantity:action==='release'?q:0,written_off_quantity:action==='write_off'?q:0,version:1})]);
    if(cohort) {
      expect(after.inventory_units.map(u=>u.id).sort()).toEqual(registered.inventory_units.map(u=>u.id).sort());
      expect(after.inventory_units.every(u=>u.status===(action==='release'?'stowed':'written_off')&&u.current_location_code===(action==='release'?'DST':null)&&u.quarantined_from_location===null&&u.quarantined_from_status===null)).toBe(true);
    } else expect(after.inventory_units).toEqual(registered.inventory_units);
    expect(await settle(trx)).toEqual(result);expect(await settlementState(trx,f.shopId)).toEqual(after);
    await expect(guardedProbe(trx,sp=>settle(sp,{...body,operation_id:crypto.randomUUID()}))).rejects.toThrow();
    await expect(guardedProbe(trx,sp=>settle(sp,{...body,operation_id:crypto.randomUUID(),representation:cohort?'aggregate_counted':'whole_cohort'}))).rejects.toThrow();
    await expect(guardedProbe(trx,sp=>settle(sp,body,f.actorId+1000000))).rejects.toThrow();
    await expect(guardedProbe(trx,sp=>sp('problem_bin_registration_resolutions').where({shop_id:f.shopId,operation_id:body.operation_id}).update({operator_id:f.actorId+1}))).rejects.toThrow();
    await expect(guardedProbe(trx,sp=>sp('problem_bin_registration_balances').where({shop_id:f.shopId,registration_id:registration.operation_id}).update({remaining_quantity:0}))).rejects.toThrow();
    expect(await settlementState(trx,f.shopId)).toEqual(after);
    const foreign=await createTenantShop(trx,`sql0240-settlement-foreign-${crypto.randomUUID()}`);ids.push(foreign);await setTenantContext(trx,foreign);
    expect(await trx('problem_bin_registration_resolutions').where({operation_id:body.operation_id})).toEqual([]);
    throw rollback;
  }catch(error){if(error!==rollback)throw error;}
  finally{await trx.rollback();}
  expect((await admin.raw('SELECT session_user,current_user')).rows[0]).toEqual(auth);
  expect(await catalog(admin)).toEqual(before);expect(await sequenceState(admin)).toEqual(sequences);
  expect(await admin('shops').whereIn('id',ids)).toEqual([]);
});

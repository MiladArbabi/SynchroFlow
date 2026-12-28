import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import db, { withTenant, systemTransaction, setTenantContext } from '@lasyncro/backend-core/db.js';
import * as tenantDb from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { invalidatePermissionCache } from 'api-src/services/permissions/permissionCache.service';
import { issueTestToken } from '../../unit/helpers/auth';

// Real app, auth, lifecycle, capability, tenant DB and projection. Never run
// outside the canonical disposable harness. This suite has NOT been executed
// while DISPOSABLE_TEST_CONTEXT_REJECTED remains outstanding.
const app = createApp();
beforeAll(()=>{
 expect(process.env.SYNCHROFLOW_DISPOSABLE_TEST_DB).toBe('1');
 expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
 process.env.JWT_SECRET ||= 'test_jwt_secret';
});
afterAll(async()=>{await db.destroy();});
const get=(token:string,scan:unknown)=>request(app).get('/api/v1/wms/scan-info').query({scan,shopId:-1}).set('Authorization',`Bearer ${token}`);
async function fixture(role='owner',tier:'starter'|'core'|'growth'|'scale'='starter') {
 const suffix=crypto.randomBytes(6).toString('hex');
 const shopId=await systemTransaction(async trx=>{const id=await createTenantShop(trx,`rc05-${suffix}`);await setTenantContext(trx,id);return id;});
 const productId=crypto.randomUUID(),variantId=crypto.randomUUID(),warehouseId=crypto.randomUUID();
 const root=`WH-${shopId}-ROOT`,barcode=`EAN-${suffix}`,lsp=`LSP-${suffix}`,sku=`SKU-${suffix}`,alias=`PRINT-${suffix}`,lsu=`LSU-${suffix}`;
 const userId=await withTenant(shopId,async trx=>{
  const [user]=await trx('users').insert({shop_id:shopId,email:`rc05-${suffix}@test.invalid`,password_hash:'test',role}).returning('id');
  await trx('shop_memberships').insert({shop_id:shopId,user_id:user.id,role});
  await trx('user_lifecycle_snapshot').insert({shop_id:shopId,user_id:user.id,phase:'FT2',since:new Date(),last_event_id:crypto.randomUUID()});
  await trx('shop_subscriptions').insert({shop_id:shopId,tier,billing_provider:'shopify'}).onConflict('shop_id').merge({tier});
  await trx('products').insert({shop_id:shopId,lasyncro_product_id:productId,title:'Widget',status:'active',product_type:'physical'});
  await trx('variants').insert({shop_id:shopId,lasyncro_product_id:productId,lasyncro_variant_id:variantId,title:'Blue',sku,barcode,lasyncro_barcode:lsp,unit_cost:99,status:'active',image_url:'https://example.test/widget.png'});
  await trx('warehouses').insert({shop_id:shopId,warehouse_id:warehouseId,name:'Main',root_location_code:root,is_default:true,active:true});
  for(const code of [root,'A','B'])await trx('warehouse_locations').insert({shop_id:shopId,warehouse_id:warehouseId,location_code:code,type:code===root?'warehouse':'bin',parent_location_code:code===root?null:root,zone_type:code===root?null:'pick',active:true,barcode:code==='A'?`LOC-${suffix}`:null});
  await trx('barcode_print_jobs').insert({shop_id:shopId,lasyncro_variant_id:variantId,quantity:1,barcode_value:alias,status:'pending',created_by:user.id});
  return Number(user.id);
 });
 return {shopId,userId,productId,variantId,warehouseId,root,barcode,lsp,sku,alias,lsu,locationBarcode:`LOC-${suffix}`,token:issueTestToken({shopId,userId,tier,roles:[role]})};
}
type Fixture=Awaited<ReturnType<typeof fixture>>;
async function quantity(f:Fixture,location:string,n:number,physicalEvidence=true) {
 await withTenant(f.shopId,async trx=>{
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  await trx('inventory_truth').insert({shop_id:f.shopId,lasyncro_variant_id:f.variantId,location_code:location,on_hand_quantity:n,reserved_quantity:0,committed_quantity:0,available_quantity:Math.max(0,n),last_evaluated_at:new Date()});
  if(physicalEvidence)await trx('inventory_movements').insert({lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),shop_id:f.shopId,lasyncro_variant_id:f.variantId,movement_type:n<0?'damage':'opening_balance',quantity_delta:n,location_code:location,reference_type:'test_seed',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()});
 });
}
async function unit(f:Fixture) {
 await withTenant(f.shopId,async trx=>{
  const [supplier]=await trx('suppliers').insert({shop_id:f.shopId,name:'RC05 supplier',active:true}).returning('id');
  const [po]=await trx('purchase_orders').insert({shop_id:f.shopId,supplier_id:supplier.id,status:'shipped'}).returning('id');
  const [poLine]=await trx('purchase_order_line_items').insert({shop_id:f.shopId,po_id:po.id,lasyncro_variant_id:f.variantId,description:'Widget',quantity_ordered:1,quantity_received:1}).returning('id');
  const [job]=await trx('receive_jobs').insert({shop_id:f.shopId,po_id:po.id,status:'closed',total_variants:1,total_units:1}).returning('receive_job_id');
  const [line]=await trx('receive_job_lines').insert({shop_id:f.shopId,receive_job_id:job.receive_job_id,po_line_item_id:poLine.id,lasyncro_variant_id:f.variantId,quantity_expected:1,quantity_accepted:1,inspection_complete:true}).returning('receive_job_line_id');
  await trx('inventory_units').insert({shop_id:f.shopId,lasyncro_variant_id:f.variantId,lasyncro_unit_id:f.lsu,receive_job_line_id:line.receive_job_line_id,receive_sequence:1,status:'received',current_location_code:null});
 });
}
async function state(f:Fixture) {
 return withTenant(f.shopId,async trx=>{
  const result:Record<string,unknown>={};
  for(const table of ['inventory_truth','inventory_units','inventory_movements','stow_tasks','problem_center_tasks','shop_subscriptions','orders','pick_reservation_allocations']) {
   // Stable JSON ordering without relying on each table's incidental primary key.
   const rows=await trx(table).where({shop_id:f.shopId}).select('*');result[table]=rows.map(r=>JSON.stringify(r)).sort();
  }
  return result;
 });
}
function safe(product:Record<string,unknown>,withStock=true) {
 expect(Object.keys(product).sort()).toEqual(['barcode','image_url','product_name','sku','variant','variant_id',...(withStock?['stock']:[])].sort());
 if(withStock){expect(Object.keys(product.stock as object).sort()).toEqual(['locations','quantity','state']);for(const row of (product.stock as any).locations)expect(Object.keys(row).sort()).toEqual(['location_code','quantity','state']);}
}
describe('RC05 real-route safe Scan Info',()=>{
 it.each(['starter','core','growth'] as const)('every authorized owner/admin/operator reads the same narrow projection on %s',async tier=>{
  for(const role of ['owner','admin','operator']){
   const f=await fixture(role,tier);await quantity(f,'A',2);const before=await state(f);
   const out=await get(f.token,f.barcode);expect(out.status).toBe(200);expect(out.headers['cache-control']).toBe('no-store');expect(out.body.status).toBe('found');
   const {kind,...product}=out.body.matches[0];expect(kind).toBe('product');safe(product);expect(product.stock).toMatchObject({state:'positive',quantity:2});expect(await state(f)).toEqual(before);
  }
 });
 it('resolves barcode, SKU, LSP and print aliases without multiplying the same variant',async()=>{
  const f=await fixture();for(const scan of [f.barcode,f.sku,f.lsp,f.alias]){const out=await get(f.token,scan);expect(out.body.status).toBe('found');expect(out.body.matches).toHaveLength(1);expect(out.body.matches[0]).toMatchObject({kind:'product',variant_id:f.variantId,image_url:'https://example.test/widget.png'});}
  await withTenant(f.shopId,trx=>trx('barcode_print_jobs').insert({shop_id:f.shopId,lasyncro_variant_id:f.variantId,quantity:1,barcode_value:f.barcode,status:'pending',created_by:f.userId}));
  expect((await get(f.token,f.barcode)).body.matches).toHaveLength(1);
 });
 it('preserves product ambiguity and cross-namespace matches, including exact LSU versus SKU',async()=>{
  const f=await fixture();await unit(f);
  await withTenant(f.shopId,async trx=>{
   await trx('variants').insert({shop_id:f.shopId,lasyncro_product_id:f.productId,lasyncro_variant_id:crypto.randomUUID(),title:'Other',sku:f.lsu,barcode:f.barcode,unit_cost:99,status:'active'});
   await trx('warehouse_locations').where({shop_id:f.shopId,location_code:'A'}).update({barcode:f.barcode});
  });
  const out=await get(f.token,f.barcode);expect(out.body.status).toBe('ambiguous');expect(out.body.matches.filter((m:any)=>m.kind==='product')).toHaveLength(2);expect(out.body.matches.filter((m:any)=>m.kind==='location')).toHaveLength(1);
  const exact=await get(f.token,f.lsu);expect(exact.body.status).toBe('ambiguous');expect(exact.body.matches.map((m:any)=>m.kind).sort()).toEqual(['lsu','product']);
 });
 it('exact LSU includes its own recorded status/null location and never variant-wide quantity',async()=>{
  const f=await fixture();await unit(f);await quantity(f,'A',5);const before=await state(f);const out=await get(f.token,f.lsu);
  const {kind,lsu,...product}=out.body.matches[0];expect(kind).toBe('lsu');safe(product,false);/* PLAN-ACCESS-01 B2: Operations is on Basic, so the receive job shows as on Core. */expect(lsu).toEqual({identity:f.lsu,status:'received',location_code:null,receive:{receive_job_id:expect.any(String),status:'closed'},order:null});expect(await state(f)).toEqual(before);
 });
 it('location codes/overrides return safe contents once, independent of LSU counts',async()=>{
  const f=await fixture();await unit(f);await quantity(f,'A',3);await quantity(f,'B',2);const before=await state(f);
  for(const scan of ['A',f.locationBarcode]){const out=await get(f.token,scan);expect(out.body.status).toBe('found');const location=out.body.matches[0];expect(Object.keys(location).sort()).toEqual(['contents','kind','location_code']);expect(location.kind).toBe('location');expect(location.contents).toHaveLength(1);safe(location.contents[0]);expect(location.contents[0].stock.quantity).toBe(3);}
  const product=await get(f.token,f.barcode);expect(product.body.matches[0].stock.quantity).toBe(5);expect(product.body.matches[0].stock.locations).toHaveLength(2);expect(await state(f)).toEqual(before);
 });
 it('a recorded LSU location without a stock projection exposes identity with unknown quantity, never an inferred count',async()=>{
  const f=await fixture();await unit(f);await withTenant(f.shopId,trx=>trx('inventory_units').where({shop_id:f.shopId,lasyncro_unit_id:f.lsu}).update({current_location_code:'A'}));
  const r=await get(f.token,'A');expect(r.body.matches[0].contents).toHaveLength(1);expect(r.body.matches[0].contents[0].stock).toEqual({state:'unknown',quantity:null,locations:[]});
 });
 it('canonical location identity rejects collisions without changing Scan Info state',async()=>{
  const f=await fixture();const before=await state(f);
  await expect(withTenant(f.shopId,trx=>trx('warehouse_locations').where({shop_id:f.shopId,location_code:'B'}).update({barcode:'A'}))).rejects.toThrow('LOCATION_IDENTITY_COLLISION');
  expect(await state(f)).toEqual(before);
  const out=await get(f.token,'A');expect(out.body.status).toBe('found');expect(out.body.matches.map((m:any)=>m.location_code)).toEqual(['A']);
 });
 // Retired unreachable location-only collision:0229 refuses historical/current collisions.
 // Canonical prevention and supported cross-namespace ambiguity remain executable above.
 it.each([[2,true,'positive',2],[0,true,'confirmed_zero',0],[0,false,'unknown',null],[-2,true,'inconsistent',-2]])('stock quantity %s with physical evidence %s preserves certainty',async(n,evidence,stateName,total)=>{
  const f=await fixture();await quantity(f,'A',n as number,evidence as boolean);const out=await get(f.token,f.barcode);expect(out.body.matches[0].stock).toMatchObject({state:stateName,quantity:total});
 });
 it('missing stock evidence is unknown; mixed negative stock is not hidden by positive-only totals',async()=>{
  const f=await fixture();expect((await get(f.token,f.barcode)).body.matches[0].stock).toEqual({state:'unknown',quantity:null,locations:[]});await quantity(f,'A',5);await quantity(f,'B',-2);const s=(await get(f.token,f.barcode)).body.matches[0].stock;expect(s.state).toBe('inconsistent');expect(s.quantity).toBe(3);expect(s.locations.map((r:any)=>r.quantity)).toEqual([5,-2]);
 });
 it('blank/malformed/overlength identifiers differ from unknown and invoice/order identifiers',async()=>{
  const f=await fixture();for(const scan of ['', 'x'.repeat(256)]){const r=await get(f.token,scan);expect(r.status).toBe(400);expect(r.body.error).toBe('SCAN_INFO_INVALID_IDENTIFIER');}
  for(const scan of ['unknown','LSO-not-an-inventory-entity','gid://shopify/Order/123']){const r=await get(f.token,scan);expect(r.status).toBe(200);expect(r.body).toEqual({status:'not_found',matches:[]});}
 });
 it('refuses unauthenticated, revoked read authority, pre-FT2 and forged tenant actors',async()=>{
  expect((await request(app).get('/api/v1/wms/scan-info').query({scan:'x'})).status).toBe(401);
  const f=await fixture(),other=await fixture();const forged=issueTestToken({shopId:other.shopId,userId:f.userId,roles:['owner']});expect((await get(forged,other.barcode)).status).toBe(403);
  expect((await get(f.token,other.barcode)).body).toEqual({status:'not_found',matches:[]});
  await withTenant(f.shopId,trx=>trx('user_lifecycle_snapshot').where({shop_id:f.shopId,user_id:f.userId}).update({phase:'FT1'}));expect((await get(f.token,f.barcode)).status).toBe(403);
  await withTenant(f.shopId,async trx=>{await trx('user_lifecycle_snapshot').where({shop_id:f.shopId,user_id:f.userId}).update({phase:'FT2'});await trx('shop_role_permissions').insert({shop_id:f.shopId,action:'wms:read',role:'owner',granted:false}).onConflict(['shop_id','action','role']).merge({granted:false});});await invalidatePermissionCache(f.shopId);expect((await get(f.token,f.barcode)).status).toBe(403);
 });
 it('Shopify opening expectations are never physical quantity evidence',async()=>{
  const f=await fixture();await withTenant(f.shopId,trx=>trx('shopify_opening_inventory_expectations').insert({shop_id:f.shopId,lasyncro_variant_id:f.variantId,external_variant_id:'gid://shopify/ProductVariant/123',reported_quantity:50,expected_quantity:50,observed_at:new Date()}));
  const r=await get(f.token,f.barcode);expect(r.body.matches[0].stock).toEqual({state:'unknown',quantity:null,locations:[]});
 });
 it('a zero projection that conflicts with physical evidence is inconsistent, not confirmed zero',async()=>{
  const f=await fixture();await quantity(f,'A',0,false);await withTenant(f.shopId,trx=>trx('inventory_movements').insert({lasyncro_inventory_movement_id:crypto.randomUUID(),device_event_id:crypto.randomUUID(),shop_id:f.shopId,lasyncro_variant_id:f.variantId,movement_type:'opening_balance',quantity_delta:3,location_code:'A',reference_type:'test_seed',reference_id:crypto.randomUUID(),platform:'wms',triggered_by:'test_seed',occurred_at:new Date()}));
  expect((await get(f.token,f.barcode)).body.matches[0].stock.state).toBe('inconsistent');
 });
 it('foreign tenant identities in every namespace remain hidden and revoked actors lose read admission',async()=>{
  const f=await fixture(),other=await fixture();await unit(other);
  for(const scan of [other.barcode,other.sku,other.lsp,other.alias,other.lsu,other.locationBarcode])expect((await get(f.token,scan)).body).toEqual({status:'not_found',matches:[]});
  await withTenant(f.shopId,trx=>trx('shop_memberships').where({shop_id:f.shopId,user_id:f.userId}).delete());expect((await get(f.token,f.barcode)).status).toBe(403);
 });
 it('the real tenant lookup transaction is read-only, repeatable-read and restricted sf_app',async()=>{
  const f=await fixture();const original=tenantDb.withTenant;const observed:any[]=[];
  const spy=jest.spyOn(tenantDb,'withTenant').mockImplementation(((shopId:any,fn:any,config:any)=>original(shopId,async trx=>{
   const r=await trx.raw("SELECT current_setting('transaction_read_only') AS read_only, current_setting('transaction_isolation') AS isolation, current_user AS role, (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname=current_user) AS bypass");
   const entry={...r.rows[0],lookup:false};observed.push(entry);
   const listener=(query:{sql:string})=>{if(/from "variants" as "v"/i.test(query.sql))entry.lookup=true;};
   trx.on('query',listener);
   try{return await fn(trx);}finally{trx.removeListener('query',listener);}
  },config)) as any);
  try{const before=await state(f);expect((await get(f.token,f.barcode)).status).toBe(200);const lookups=observed.filter(r=>r.lookup);expect(lookups).toHaveLength(1);for(const r of lookups)expect(r).toEqual({lookup:true,read_only:'on',isolation:'repeatable read',role:'sf_app',bypass:false});expect(await state(f)).toEqual(before);}finally{spy.mockRestore();}
 });
});

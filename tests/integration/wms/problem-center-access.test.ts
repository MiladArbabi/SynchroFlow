// AUTHORED ONLY: requires an accepted disposable restricted-role DB context. Never run directly.
import crypto from 'crypto';
import request from 'supertest';
import {Knex} from 'knex';
import db,{setTenantContext,systemTransaction,withTenant} from '@lasyncro/backend-core/db.js';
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


test('owner/admin grant and revoke; standard and granted operators cannot manage access or Pack',async()=>{
 const f=await createFixture(1);
 for(const manager of [f.owner,f.admin]){const r=await request(app).post(`/api/v1/wms/problem-center/access/${f.solverId}`).set({Authorization:`Bearer ${manager}`}).send({});expect(r.status).toBe(200);}
 const access=await request(app).get('/api/v1/wms/problem-center/access').set({Authorization:`Bearer ${f.solver}`});expect(access.body).toMatchObject({can_access:true,can_resolve:true,can_manage_access:false});
 for(const actor of [f.operator,f.solver]){expect((await request(app).post(`/api/v1/wms/problem-center/access/${f.operatorId}`).set({Authorization:`Bearer ${actor}`}).send({})).status).toBe(403);expect((await request(app).get('/api/v1/wms/pack/decision-requests').set({Authorization:`Bearer ${actor}`})).status).toBe(403);}
 await withTenant(f.shopId,trx=>changeProblemCenterAccess(trx,f.shopId,f.ownerId,f.solverId,false));
 expect((await request(app).get('/api/v1/wms/problem-center').set({Authorization:`Bearer ${f.solver}`})).status).toBe(403);
 const grants=await withTenant(f.shopId,trx=>trx('problem_center_access_grants').where({shop_id:f.shopId}));expect(grants).toHaveLength(1);expect(grants[0].revoked_by).toBe(f.ownerId);
 const audit=await withTenant(f.shopId,trx=>trx('operator_audit_log').where({shop_id:f.shopId,entity_id:String(f.solverId)}).whereRaw("metadata->>'scope'='problem_center'"));expect(audit).toHaveLength(2);expect(audit.map(r=>r.action_type).sort()).toEqual(['problem_solver_grant','problem_solver_revoke']);
});
test('historical designation never promotes access; forged/revoked membership authority fails',async()=>{
 const f=await createFixture(1);await withTenant(f.shopId,trx=>trx('problem_solver_designations').insert({shop_id:f.shopId,user_id:f.solverId,granted_by:f.ownerId}));
 await expect(withTenant(f.shopId,trx=>requireProblemCenterAccess(trx,f.shopId,f.solverId))).rejects.toThrow();
 await expect(withTenant(f.shopId,trx=>trx('problem_center_access_grants').insert({shop_id:f.shopId,user_id:f.solverId,granted_by:f.operatorId}))).rejects.toThrow();
 await withTenant(f.shopId,trx=>changeProblemCenterAccess(trx,f.shopId,f.ownerId,f.solverId,true));
 await withTenant(f.shopId,trx=>trx('shop_memberships').where({shop_id:f.shopId,user_id:f.solverId}).update({revoked_at:new Date()}));
 await expect(withTenant(f.shopId,trx=>requireProblemCenterAccess(trx,f.shopId,f.solverId))).rejects.toThrow();
 expect((await request(app).get('/api/v1/wms/problem-center').set({Authorization:`Bearer ${f.token(f.operatorId,['owner'])}`})).status).toBe(403);
 expect((await request(app).get('/api/v1/wms/problem-solvers').set({Authorization:`Bearer ${f.token(f.operatorId,['owner'])}`})).status).toBe(403);
});

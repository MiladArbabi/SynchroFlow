import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import * as emailService from 'api-src/services/email/email.service';
import db, { withTenant, systemTransaction, setTenantContext } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { getOperatorPerformance, getCostStory } from 'api-src/services/wms/wmsAnalytics.service';
import { getAnalyticsV1HistoricalBlocks } from 'api-src/services/wms/wmsAnalyticsV1.service';
import { issueTestToken } from '../../unit/helpers/auth';

const app = createApp();
const unique = () => crypto.randomBytes(8).toString('hex');
async function fixture() {
  const key = unique();
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `team-rollback-${key}`);
    await setTenantContext(trx, id);
    return id;
  });
  const userId = await withTenant(shopId, async trx => {
    const [user] = await trx('users').insert({ shop_id: shopId, email: `owner-${key}@example.test`,
      password_hash: 'test-hash', first_name: 'Owner', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role: 'owner' });
    await trx('shop_subscriptions').insert({ shop_id: shopId, tier: 'growth', status: 'active', extra_seats: 0 });
    return Number(user.id);
  });
  return { shopId, userId, token: issueTestToken({ userId, shopId, roles: ['owner'], tier: 'growth' }) };
}
async function state(shopId: number) {
  return withTenant(shopId, async trx => ({
    users: await trx('users').where({ shop_id: shopId }).orderBy('id').select('id', 'email'),
    memberships: await trx('shop_memberships').where({ shop_id: shopId }).orderBy('id').select('id', 'user_id', 'role'),
  }));
}

beforeAll(() => { jest.spyOn(emailService, 'sendOperatorInviteEmail').mockResolvedValue(undefined); });
afterAll(async () => { jest.restoreAllMocks(); await db.destroy(); });

it('GH-1381 preserves labour-cost Analytics while projecting verified founder names', async () => {
  const a = await fixture();
  const now = new Date();
  const started = new Date(now.getTime() - 3_600_000);
  const batch = crypto.randomUUID(); const order = crypto.randomUUID();
  const product = crypto.randomUUID(); const variant = crypto.randomUUID(); const line = crypto.randomUUID();
  await withTenant(a.shopId, async trx => {
    await trx('shop_founder_identity').insert({ shop_id: a.shopId, founder_user_id: a.userId, shopify_user_id: 7123,
      claim_source: 'install', display_first_name: 'Sample', display_last_name: 'Founder', display_email: 'founder@example.test' });
    await trx('shop_memberships').where({ shop_id: a.shopId, user_id: a.userId }).update({ hourly_cost: 20 });
    await trx('orders').insert({ lasyncro_order_id: order, shop_id: a.shopId, currency: 'USD', total_price: '0.00',
      subtotal_price: '0.00', total_tax: '0.00', order_created_at: started, order_updated_at: started, created_at: started, updated_at: started });
    await trx('products').insert({ lasyncro_product_id: product, shop_id: a.shopId, title: 'Sample product' });
    await trx('variants').insert({ lasyncro_variant_id: variant, lasyncro_product_id: product, shop_id: a.shopId,
      title: 'Sample variant', status: 'active', unit_cost: '1.00' });
    await trx('order_line_items').insert({ lasyncro_line_item_id: line, lasyncro_order_id: order,
      lasyncro_product_id: product, lasyncro_variant_id: variant, title: 'Sample line', quantity: 5, unit_price: '1.00', line_total: '5.00', created_at: started, updated_at: started });
    await trx('pick_batches').insert({ pick_batch_id: batch, shop_id: a.shopId, status: 'pick_complete',
      release_trigger: 'manual', max_line_items: 10, total_line_items: 1, total_units: 5, units_picked: 5,
      released_at: started, picked_by: a.userId, pick_claimed_at: started, pick_completed_at: now });
    await trx('pick_scan_log').insert({ scan_id: crypto.randomUUID(), shop_id: a.shopId, pick_batch_id: batch,
      lasyncro_line_item_id: line, lasyncro_variant_id: variant, location_code: 'A-01', quantity_confirmed: 5,
      status: 'confirmed', scanned_by: a.userId, scanned_at: new Date(now.getTime() - 1000) });
  });
  const people = await getOperatorPerformance(a.shopId, 30, db);
  expect(people.find((u: any) => u.user_id === a.userId)).toMatchObject({ first_name: 'Sample', last_name: 'Founder', picks: 5 });
  expect(await getCostStory(a.shopId, 30, db)).toMatchObject({ unlocked: true, total_cost: 20, cost_per_unit: 4 });
  const historical = await withTenant(a.shopId, trx => getAnalyticsV1HistoricalBlocks(a.shopId, 7, now, trx));
  expect(historical.team_activity?.find((u: any) => u.user_id === a.userId)).toMatchObject({ display_name: 'Sample Founder', items_picked: 5 });
});

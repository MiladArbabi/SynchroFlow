// D4-C — the reads that give a notification its destination. Real routes and DB.
import crypto from 'crypto';
import request from 'supertest';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { createProblemCenterTask } from 'api-src/services/wms/problemCenterTask.service';
import { app, fixture, seedOrder, type Fx } from '../wms/pick-assign-sf-01.fixture';

jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn(async () => undefined),
}));

jest.setTimeout(240_000);

let fx: Fx;
let shopId: number;
beforeAll(async () => {
  fx = await fixture();
  shopId = fx.shop.shopId;
  await withTenant(shopId, (trx) => trx('shop_wms_settings').where({ shop_id: shopId })
    .update({ problem_bin_location: `WH-${shopId}-PROBLEM` }));
});
const owner = () => ({ Authorization: `Bearer ${fx.shop.ownerToken}` });

it('offers a resend only while its authorization is awaited', async () => {
  const orderId = await seedOrder(shopId, fx.variants[0], 1);
  const attemptId = crypto.randomUUID();
  await withTenant(shopId, async (trx) => {
    await trx('shopify_fulfillment_writebacks').insert({
      attempt_id: attemptId, shop_id: shopId, lasyncro_order_id: orderId, state: 'pending', request: '{}',
    });
    await trx('shopify_fulfillment_writebacks').where({ attempt_id: attemptId }).update({ state: 'uncertain' });
  });
  const actions = async () => {
    const res = await request(app).get('/api/v1/wms/problem-center/shipping').set(owner());
    expect(res.status).toBe(200);
    return res.body.items.find((i: { attempt_id?: string }) => i.attempt_id === attemptId).actions;
  };
  expect(await actions()).toEqual(['reconcile', 'acknowledge']);
  await withTenant(shopId, (trx) => trx('alerts').insert({
    shop_id: shopId, alert_key: `shopify_writeback:${attemptId}:resend_authorization`, source: 'shopify_fulfillment',
    alert_type: 'shopify_writeback_resend_authorization', severity: 'warning', title: 't', message: 'm',
    entity_id: orderId, entity_type: 'order', is_active: true, category: 'data_trust', audience: 'operator',
  }));
  expect(await actions()).toEqual(['authorize_resend', 'reconcile', 'acknowledge']);
});

it('names the source record of each Problem Center task', async () => {
  const sourceId = crypto.randomUUID();
  await withTenant(shopId, (trx) => createProblemCenterTask(trx, {
    shopId, source: 'reconciliation', sourceExceptionId: sourceId, lasyncroVariantId: fx.variants[0].lasyncro_variant_id,
    quantity: 1, exceptionType: 'fulfillment_location_ambiguous', notes: 'd4c',
  }));
  const res = await request(app).get('/api/v1/wms/problem-center').set(owner());
  expect(res.status).toBe(200);
  expect(res.body.problem_tasks).toEqual(expect.arrayContaining([
    expect.objectContaining({ source_exception_id: sourceId, pick_batch_id: null }),
  ]));
});

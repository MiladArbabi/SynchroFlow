// D4-C — a reconciliation conflict notification stays exactly while its Problem
// Center case is open. Real route and DB under the restricted role.
import crypto from 'crypto';
import request from 'supertest';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { createProblemCenterTask } from 'api-src/services/wms/problemCenterTask.service';
import { app, fixture, type Fx } from '../wms/pick-assign-sf-01.fixture';

jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn(async () => undefined),
}));

jest.setTimeout(240_000);

let fx: Fx;
beforeAll(async () => {
  fx = await fixture();
  await withTenant(fx.shop.shopId, (trx) => trx('shop_wms_settings').where({ shop_id: fx.shop.shopId })
    .update({ problem_bin_location: `WH-${fx.shop.shopId}-PROBLEM` }));
});

it('keeps the alert through investigation and retires it once the case is resolved', async () => {
  const shopId = fx.shop.shopId;
  const conflictId = crypto.randomUUID();
  const key = `reconciliation:${conflictId}:inventory_reconciliation_conflict`;
  await withTenant(shopId, async (trx) => {
    await createProblemCenterTask(trx, {
      shopId, source: 'reconciliation', sourceExceptionId: conflictId,
      lasyncroVariantId: fx.variants[0].lasyncro_variant_id, quantity: 1, exceptionType: 'fulfillment_location_ambiguous', notes: 'd4c',
    });
    await trx('alerts').insert({
      shop_id: shopId, alert_key: key, source: 'reconciliation', alert_type: 'inventory_reconciliation_conflict',
      severity: 'warning', title: 'Conflict', message: 'd4c', entity_id: conflictId,
      entity_type: 'inventory_reconciliation_conflict', is_active: true, category: 'data_trust', audience: 'operator',
    });
  });
  const inbox = async () => {
    const res = await request(app).get('/api/v1/alerts').set({ Authorization: `Bearer ${fx.shop.ownerToken}` });
    expect(res.status).toBe(200);
    return res.body.data.map((a: { alert_key: string }) => a.alert_key);
  };
  const setStatus = (status: string) => withTenant(shopId, (trx) => trx('problem_center_tasks')
    .where({ shop_id: shopId, source_exception_id: conflictId })
    .update({ status, resolved_at: status === 'resolved' ? new Date() : null }));

  expect(await inbox()).toContain(key);
  await setStatus('investigating');
  expect(await inbox()).toContain(key);
  await setStatus('resolved');
  expect(await inbox()).not.toContain(key);
});

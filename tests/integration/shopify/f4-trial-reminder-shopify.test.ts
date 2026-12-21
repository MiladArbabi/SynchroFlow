jest.mock('axios', () => {
  const post = jest.fn(); const get = jest.fn();
  const inst: Record<string, unknown> = { post, get, request: jest.fn(), interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } }, defaults: { headers: { common: {} } } };
  const callable = jest.fn(); Object.assign(callable, inst, { create: jest.fn(() => inst), isAxiosError: (p: unknown) => !!(p && typeof p === 'object' && (p as { isAxiosError?: unknown }).isAxiosError === true) });
  return { __esModule: true, default: callable };
});
jest.mock('@lasyncro/backend-core/services/redis.client.js', () => ({ getRedisClient: () => ({ get: async () => null, set: async () => 'OK', del: async () => 1 }) }));
import { withTenant } from '@lasyncro/backend-core/db.js';
import { planTrialReminder } from 'api-src/services/trialReminder.service';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { claimNotificationDeliveries, executeClaimedNotificationDelivery } from 'api-src/services/notifications/notificationDeliveryExecution.service';
import { fencedUninstall, installedWorkspace, useShopifyHarness } from './reinstall-harness';
jest.setTimeout(120_000);
useShopifyHarness();

async function planned() {
  const w = await installedWorkspace(); const deadline = new Date(Date.now() + 2.5 * 86400000);
  await withTenant(w.shopId, async trx => {
    await trx('shop_memberships').where({ shop_id: w.shopId, user_id: w.ownerId }).update({ notification_preferences: JSON.stringify({ channels: { email: true, push: false } }) });
    await transitionShopSubscription({ shopId: w.shopId, to: { tier: 'growth', status: 'trialing' }, fields: { trial_ends_at: deadline }, source: 'f4_test', reason: 'fixture', actorType: 'system', actorId: 'f4' }, trx);
  });
  await withTenant(w.shopId, trx => planTrialReminder(trx, w.shopId, deadline));
  const delivery = await withTenant(w.shopId, trx => trx('notification_deliveries as d').join('notification_events as e', 'e.id', 'd.notification_event_id').where({ 'e.shop_id': w.shopId, 'd.channel': 'email' }).first('d.id'));
  expect(delivery).toBeTruthy(); const locators = await claimNotificationDeliveries({ limit: 1000 }); const locator = locators.find(l => l.delivery_id === delivery.id); expect(locator).toBeTruthy();
  return { w, locator: locator! };
}
test('verified Shopify founder presentation is the actual email destination', async () => {
  const { w, locator } = await planned(); const transport = jest.fn(async (_delivery: any) => ({ kind: 'accepted' as const }));
  expect(await executeClaimedNotificationDelivery({ locator, transport })).toEqual({ status: 'sent' });
  expect(transport.mock.calls[0][0].recipient).toBe(`person-${w.who.id}@red.example`);
});
test('uninstall invalidates a claimed reminder before provider I/O', async () => {
  const { w, locator } = await planned(); await fencedUninstall(w); const transport = jest.fn(async () => ({ kind: 'accepted' as const }));
  expect((await executeClaimedNotificationDelivery({ locator, transport })).status).toBe('cancelled'); expect(transport).not.toHaveBeenCalled();
});

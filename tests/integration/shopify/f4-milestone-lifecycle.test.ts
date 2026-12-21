jest.mock('axios', () => {
  const post = jest.fn(); const get = jest.fn();
  const inst: Record<string, unknown> = { post, get, request: jest.fn(), interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } }, defaults: { headers: { common: {} } } };
  const callable = jest.fn();
  Object.assign(callable, inst, { create: jest.fn(() => inst), isAxiosError: (p: unknown) => !!(p && typeof p === 'object' && (p as { isAxiosError?: unknown }).isAxiosError === true) });
  return { __esModule: true, default: callable };
});
jest.mock('@lasyncro/backend-core/services/redis.client.js', () => ({ getRedisClient: () => ({ get: async () => null, set: async () => 'OK', del: async () => 1 }) }));
jest.mock('api-src/services/email/email.service', () => ({ ...jest.requireActual('api-src/services/email/email.service'), sendTrialExpiryEmail: jest.fn(), sendTrialReminderEmail: jest.fn() }));
import { withTenant } from '@lasyncro/backend-core/db.js';
import { count, erase, fencedUninstall, installedWorkspace, journey, subscription, useShopifyHarness } from './reinstall-harness';
jest.setTimeout(120_000);
useShopifyHarness();

test('D12 milestone survives eligible uninstall and restoration of the original deadline', async () => {
  const w = await installedWorkspace(); const original = await subscription(w.shopId);
  await withTenant(w.shopId, trx => trx('notification_trial_milestones').insert({ shop_id: w.shopId, trial_deadline: original!.trial_ends_at, milestone_days: 3 }));
  await fencedUninstall(w);
  expect((await journey(w.domain, w.who)).session).not.toBeNull();
  expect((await subscription(w.shopId))!.trial_ends_at).toEqual(original!.trial_ends_at);
  expect(await count('notification_trial_milestones', { shop_id: w.shopId })).toBe(1);
});

test('D12 authoritative shop erasure removes milestone evidence', async () => {
  const w = await installedWorkspace(); const original = await subscription(w.shopId);
  await withTenant(w.shopId, async trx => {
    const [m] = await trx('notification_trial_milestones').insert({ shop_id: w.shopId, trial_deadline: original!.trial_ends_at, milestone_days: 3, outcome: 'pending' }).returning('id');
    await trx('notification_events').insert({ shop_id: w.shopId, user_id: w.ownerId, trial_milestone_id: m.id, condition_key: 'orders_cannot_be_fulfilled', source_type: 'test', occurrence_key: 'f4-privacy', source_fingerprint: 'test', urgency: 'critical', title: 'test', message: 'test' });
  });
  await erase(w);
  expect(await count('notification_trial_milestones', { shop_id: w.shopId })).toBe(0);
});

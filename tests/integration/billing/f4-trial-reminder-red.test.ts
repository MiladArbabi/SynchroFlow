import crypto from 'crypto';
import { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { runTrialExpiryCycle } from 'api-src/services/trial-expiry.service';
import { sendTrialReminderEmail } from 'api-src/services/email/email.service';

jest.mock('api-src/services/email/email.service', () => ({
  sendTrialExpiryEmail: jest.fn(),
  sendTrialReminderEmail: jest.fn(async () => undefined),
}));
jest.mock('api-src/utils/analytics', () => ({ captureEvent: jest.fn() }));

async function trial(days: number, emailEnabled: boolean) {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `f4-${suffix}`);
    await setTenantContext(trx, id);
    return id;
  });
  const deadline = new Date(Date.now() + days * 86400000);
  const userId = await withTenant(shopId, async trx => {
    const [user] = await trx('users').insert({ shop_id: shopId, email: `owner-${suffix}@example.test`, password_hash: 'test', role: 'owner', email_verified_at: new Date() }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role: 'owner', notification_preferences: JSON.stringify({ channels: { email: emailEnabled } }) });
    await transitionShopSubscription({ shopId, to: { tier: 'growth', status: 'trialing', billingProvider: 'shopify' }, fields: { trial_ends_at: deadline }, source: 'f4_test', reason: 'fixture', actorType: 'system', actorId: 'f4', actingProvider: 'shopify' }, trx);
    return Number(user.id);
  });
  return { shopId, userId, email: `owner-${suffix}@example.test` };
}

beforeEach(() => jest.clearAllMocks());

test('R05: disabled email preference prevents reminder email', async () => {
  const { shopId } = await trial(2.5, false);
  await runTrialExpiryCycle();
  const deliveries = await withTenant(shopId, trx => trx('notification_deliveries as d').join('notification_events as e', 'e.id', 'd.notification_event_id').where({ 'e.shop_id': shopId, 'd.channel': 'email' }).select('d.id'));
  expect(deliveries).toHaveLength(0);
  expect(sendTrialReminderEmail).not.toHaveBeenCalled();
});

test('R04: a D-7 opportunity persists a notification for the owner', async () => {
  const { shopId, userId } = await trial(6.5, true);
  await runTrialExpiryCycle();
  const events = await withTenant(shopId, trx => trx('notification_events').where({ shop_id: shopId, user_id: userId }));
  expect(events).toHaveLength(1);
  const deliveries = await withTenant(shopId, trx => trx('notification_deliveries').where({ notification_event_id: events[0].id, channel: 'email' }));
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0].status).toBe('queued');
});

test('R06: repeated polling does not dispatch the same milestone twice', async () => {
  const { shopId, userId } = await trial(2.5, true);
  await runTrialExpiryCycle();
  await runTrialExpiryCycle();
  const events = await withTenant(shopId, trx => trx('notification_events').where({ shop_id: shopId, user_id: userId }));
  expect(events).toHaveLength(1);
  const deliveries = await withTenant(shopId, trx => trx('notification_deliveries').where({ notification_event_id: events[0].id, channel: 'email' }));
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0].status).toBe('queued');
});

test('R06: concurrent polls persist only one milestone occurrence', async () => {
  const { shopId, userId } = await trial(2.5, true);
  await Promise.all([runTrialExpiryCycle(), runTrialExpiryCycle()]);
  const events = await withTenant(shopId, trx => trx('notification_events').where({ shop_id: shopId, user_id: userId }));
  expect(events).toHaveLength(1);
  const deliveries = await withTenant(shopId, trx => trx('notification_deliveries').where({ notification_event_id: events[0].id, channel: 'email' }));
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0].status).toBe('queued');
});

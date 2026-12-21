import crypto from 'crypto';
import db, { setTenantContext, systemQuery, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { lockTrialAuthority, planTrialReminder, trialWindow } from 'api-src/services/trialReminder.service';
import { runTrialExpiryCycle } from 'api-src/services/trial-expiry.service';
import { claimNotificationDeliveries, executeClaimedNotificationDelivery } from 'api-src/services/notifications/notificationDeliveryExecution.service';
import { captureEvent } from 'api-src/utils/analytics';

jest.mock('api-src/utils/analytics', () => ({ captureEvent: jest.fn() }));

async function fixture(days = 2.5, preferences: Record<string, unknown> = { channels: { email: true, push: false } }) {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => { const id = await createTenantShop(trx, `f4-behavior-${suffix}`); await setTenantContext(trx, id); return id; });
  const deadline = new Date(Date.now() + days * 86400000);
  const email = `f4-${suffix}@example.test`;
  const userId = await withTenant(shopId, async trx => {
    const [u] = await trx('users').insert({ shop_id: shopId, email, password_hash: 'test', role: 'owner', email_verified_at: new Date() }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: u.id, role: 'owner', notification_preferences: JSON.stringify(preferences) });
    await transitionShopSubscription({ shopId, to: { tier: 'growth', status: 'trialing' }, fields: { trial_ends_at: deadline }, source: 'f4_test', reason: 'fixture', actorType: 'system', actorId: 'f4' }, trx);
    return Number(u.id);
  });
  return { shopId, userId, email, deadline };
}
async function plan(f: Awaited<ReturnType<typeof fixture>>) { await withTenant(f.shopId, trx => planTrialReminder(trx, f.shopId, f.deadline)); }
async function rows(f: Awaited<ReturnType<typeof fixture>>) {
  return withTenant(f.shopId, async trx => ({ milestone: await trx('notification_trial_milestones').where({ shop_id: f.shopId }).first(), events: await trx('notification_events').where({ shop_id: f.shopId }), deliveries: await trx('notification_deliveries as d').join('notification_events as e', 'e.id', 'd.notification_event_id').where({ 'e.shop_id': f.shopId }).select('d.*') }));
}
async function claim(f: Awaited<ReturnType<typeof fixture>>) {
  const state = await rows(f); const delivery = state.deliveries.find(d => d.channel === 'email'); expect(delivery).toBeTruthy();
  const claims = await claimNotificationDeliveries({ limit: 1000, leaseSeconds: 60 });
  const locator = claims.find(c => c.delivery_id === delivery.id); expect(locator).toBeTruthy(); return locator!;
}
const accepted = () => ({ kind: 'accepted' as const, providerMessageId: 'f4-test' });
beforeEach(() => jest.clearAllMocks());

test.each([[6.5, 7], [2.5, 3], [0.5, 1]])('R04 plans D-%s opportunity as milestone %s', async (days, milestoneDays) => {
  const f = await fixture(days); await plan(f); const r = await rows(f);
  expect(r.milestone).toMatchObject({ milestone_days: milestoneDays, outcome: 'pending' });
  expect(r.events).toHaveLength(1); expect(r.deliveries.find(d => d.channel === 'email')).toMatchObject({ status: 'queued' });
});
test('R05 disabled email persists no email delivery', async () => {
  const f = await fixture(2.5, { channels: { email: false, push: false } }); await plan(f); const r = await rows(f);
  expect(r.deliveries.some(d => d.channel === 'email')).toBe(false); expect(r.milestone.outcome).toBe('recorded');
});
test('R06 concurrent planning creates one occurrence and one email delivery', async () => {
  const f = await fixture(); await Promise.all([plan(f), plan(f), plan(f)]); const r = await rows(f);
  expect(r.events).toHaveLength(1); expect(r.deliveries.filter(d => d.channel === 'email')).toHaveLength(1);
});
test('R06 accepted transport commits milestone and emits analytics once', async () => {
  const f = await fixture(); await plan(f); const locator = await claim(f); const transport = jest.fn(async (_delivery: any) => accepted());
  expect(await executeClaimedNotificationDelivery({ locator, transport })).toEqual({ status: 'sent' });
  expect(transport.mock.calls[0][0]).toMatchObject({ channel: 'email', recipient: f.email });
  expect((await rows(f)).milestone.outcome).toBe('accepted');
  expect(captureEvent).toHaveBeenCalledTimes(1); await plan(f); expect((await rows(f)).events).toHaveLength(1);
  expect(await executeClaimedNotificationDelivery({ locator, transport })).toEqual({ status: 'not_found' }); expect(captureEvent).toHaveBeenCalledTimes(1);
});
test('R07 preference change cancels persisted email before transport', async () => {
  const f = await fixture(); await plan(f); const locator = await claim(f);
  await withTenant(f.shopId, trx => trx('shop_memberships').where({ shop_id: f.shopId, user_id: f.userId }).update({ notification_preferences: JSON.stringify({ channels: { email: false } }) }));
  const transport = jest.fn(async () => accepted()); expect((await executeClaimedNotificationDelivery({ locator, transport })).status).toBe('cancelled'); expect(transport).not.toHaveBeenCalled(); expect((await rows(f)).milestone.outcome).toBe('cancelled');
});
test('R07 changed trial deadline cancels queued reminder', async () => {
  const f = await fixture(); await plan(f); const locator = await claim(f);
  await withTenant(f.shopId, trx => transitionShopSubscription({ shopId: f.shopId, to: { tier: 'growth', status: 'trialing' }, fields: { trial_ends_at: new Date(f.deadline.getTime() + 86400000) }, source: 'f4_test', reason: 'extension', actorType: 'system', actorId: 'f4' }, trx));
  const transport = jest.fn(async () => accepted()); expect((await executeClaimedNotificationDelivery({ locator, transport })).status).toBe('cancelled'); expect(transport).not.toHaveBeenCalled(); expect((await rows(f)).milestone.outcome).toBe('cancelled');
});
test('R07 revoked owner cancels queued reminder', async () => {
  const f = await fixture(); await plan(f); const locator = await claim(f); await withTenant(f.shopId, trx => trx('shop_memberships').where({ shop_id: f.shopId, user_id: f.userId }).update({ revoked_at: new Date() }));
  const transport = jest.fn(async () => accepted()); expect((await executeClaimedNotificationDelivery({ locator, transport })).status).toBe('cancelled'); expect(transport).not.toHaveBeenCalled(); expect((await rows(f)).milestone.outcome).toBe('cancelled');
});
test('R08 retryable transport failure retains pending milestone without analytics', async () => {
  const f = await fixture(); await plan(f); const locator = await claim(f); const transport = jest.fn(async () => ({ kind: 'retryable_failure' as const, error: 'temporary' }));
  expect((await executeClaimedNotificationDelivery({ locator, transport })).status).toBe('queued'); expect((await rows(f)).milestone.outcome).toBe('pending'); expect(captureEvent).not.toHaveBeenCalled();
});
test('D12 recorded opportunity can later be planned within its window', async () => {
  const f = await fixture(); await withTenant(f.shopId, trx => trx('users').where({ id: f.userId }).update({ email_verified_at: null })); await plan(f);
  expect((await rows(f)).milestone.outcome).toBe('recorded');
  await withTenant(f.shopId, trx => trx('users').where({ id: f.userId }).update({ email_verified_at: new Date() })); await plan(f);
  expect((await rows(f)).milestone.outcome).toBe('pending');
});

test('R07 quiet hours defer the queued delivery without provider I/O', async () => {
  const f = await fixture(); await plan(f); const locator = await claim(f);
  const now = new Date(); const start = new Date(now.getTime() - 60000); const end = new Date(now.getTime() + 3600000);
  const hm = (d: Date) => `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  await withTenant(f.shopId, async trx => {
    await trx('shops').where({ id: f.shopId }).update({ timezone: 'UTC' });
    await trx('shop_memberships').where({ shop_id: f.shopId, user_id: f.userId }).update({ notification_preferences: JSON.stringify({ channels: { email: true }, quiet_hours: { enabled: true, start: hm(start), end: hm(end), allow_critical: false } }) });
  });
  const transport = jest.fn(async () => accepted()); expect(await executeClaimedNotificationDelivery({ locator, transport, now })).toEqual({ status: 'queued', reason: 'quiet_hours' });
  expect(transport).not.toHaveBeenCalled(); expect((await rows(f)).milestone.outcome).toBe('pending');
});
test('R08 terminal provider failure is persisted without sent analytics', async () => {
  const f = await fixture(); await plan(f); const locator = await claim(f);
  const transport = jest.fn(async () => ({ kind: 'terminal_failure' as const, error: 'rejected', terminalReason: 'provider_rejected' }));
  expect((await executeClaimedNotificationDelivery({ locator, transport })).status).toBe('failed'); expect((await rows(f)).milestone.outcome).toBe('failed'); expect(captureEvent).not.toHaveBeenCalled();
});
test('D12 deleting planned recipient cannot reissue to a replacement owner', async () => {
  const f = await fixture(); await plan(f);
  await withTenant(f.shopId, async trx => {
    await trx('shop_memberships').where({ shop_id: f.shopId, user_id: f.userId }).delete();
    const [u] = await trx('users').insert({ shop_id: f.shopId, email: `replacement-${crypto.randomUUID()}@example.test`, password_hash: 'test', role: 'owner', email_verified_at: new Date() }).returning('id');
    await trx('shop_memberships').insert({ shop_id: f.shopId, user_id: u.id, role: 'owner', notification_preferences: JSON.stringify({ channels: { email: true } }) });
  });
  await plan(f); const state = await rows(f); expect(state.milestone.outcome).toBe('cancelled'); expect(state.events).toHaveLength(0);
});
test('R04 ambiguous ownership does not plan a delivery', async () => {
  const f = await fixture(); await withTenant(f.shopId, async trx => {
    const [u] = await trx('users').insert({ shop_id: f.shopId, email: `other-${crypto.randomUUID()}@example.test`, password_hash: 'test', role: 'owner', email_verified_at: new Date() }).returning('id');
    await trx('shop_memberships').insert({ shop_id: f.shopId, user_id: u.id, role: 'owner' });
  }); await plan(f); expect((await rows(f)).milestone.outcome).toBe('recorded'); expect((await rows(f)).events).toHaveLength(0);
});

test('expiry transition plans preference-aware delivery and sends to the verified owner', async () => {
  const f = await fixture(-0.2); await runTrialExpiryCycle();
  const state = await rows(f); expect(state.events).toHaveLength(1); expect(state.events[0].source_type).toBe('trial_expiry');
  const subscription = await withTenant(f.shopId, trx => trx('shop_subscriptions').where({ shop_id: f.shopId }).first('tier', 'status', 'trial_ends_at'));
  expect(subscription).toMatchObject({ tier: 'starter', status: 'active', trial_ends_at: null });
  const locator = await claim(f); const transport = jest.fn(async (_delivery: any) => accepted());
  expect(await executeClaimedNotificationDelivery({ locator, transport })).toEqual({ status: 'sent' }); expect(transport.mock.calls[0][0].recipient).toBe(f.email);
  expect(captureEvent).toHaveBeenCalledWith(expect.objectContaining({ shopId: f.shopId, event: 'trial_expired' }));
});

test('expiry still revokes the trial when email is disabled', async () => {
  const f = await fixture(-0.2, { channels: { email: false, push: false } }); await runTrialExpiryCycle();
  const state = await rows(f); expect(state.deliveries.some(d => d.channel === 'email')).toBe(false);
  const subscription = await withTenant(f.shopId, trx => trx('shop_subscriptions').where({ shop_id: f.shopId }).first('tier', 'status', 'trial_ends_at'));
  expect(subscription).toMatchObject({ tier: 'starter', status: 'active', trial_ends_at: null });
  expect(captureEvent).toHaveBeenCalledWith(expect.objectContaining({ shopId: f.shopId, event: 'trial_expired' }));
});
test('synthetic owner email is never used for a reminder', async () => {
  const f = await fixture(); await withTenant(f.shopId, trx => trx('users').where({ id: f.userId }).update({ email: `shopify-install+${f.shopId}@lasyncro.internal` }));
  await plan(f); const state = await rows(f); expect(state.milestone.outcome).toBe('recorded'); expect(state.deliveries).toHaveLength(0);
});

test('email disabled does not suppress an independently enabled push', async () => {
  const f = await fixture(2.5, { channels: { email: false, push: true } });
  await withTenant(f.shopId, trx => trx('push_subscriptions').insert({ shop_id: f.shopId, user_id: f.userId, device_type: 'web', endpoint: `https://push.example.test/${crypto.randomUUID()}`, p256dh: 'test', auth: 'test' }));
  await plan(f); const state = await rows(f); const push = state.deliveries.find(d => d.channel === 'push'); expect(push).toBeTruthy();
  const locator = (await claimNotificationDeliveries({ limit: 1000, leaseSeconds: 60 })).find(c => c.delivery_id === push.id); expect(locator).toBeTruthy();
  const transport = jest.fn(async (_delivery: any) => accepted()); expect(await executeClaimedNotificationDelivery({ locator: locator!, transport })).toEqual({ status: 'sent' });
  expect(transport.mock.calls[0][0].channel).toBe('push'); expect(captureEvent).not.toHaveBeenCalled();
});

test('reminder window boundaries do not overlap', () => {
  const now = new Date('2030-01-01T00:00:00Z'); const at = (days: number) => new Date(now.getTime() + days * 86400000);
  expect([0, 1, 2, 3, 6, 7].map(days => trialWindow(at(days), now))).toEqual([null, 1, null, 3, null, 7]);
});
test('planning rereads the deadline after waiting on lifecycle authority', async () => {
  const f = await fixture(); let release!: () => void; let acquired!: () => void;
  const held = new Promise<void>(resolve => { acquired = resolve; }); const unblock = new Promise<void>(resolve => { release = resolve; });
  const writer = withTenant(f.shopId, async trx => {
    await lockTrialAuthority(trx, f.shopId); acquired(); await unblock;
    await transitionShopSubscription({ shopId: f.shopId, to: { tier: 'growth', status: 'trialing' }, fields: { trial_ends_at: new Date(f.deadline.getTime() + 86400000) }, source: 'f4_test', reason: 'race', actorType: 'system', actorId: 'f4' }, trx);
  });
  await held; const planning = plan(f); let waiting = false;
  try {
    for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
      const result = await systemQuery(db.raw("SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND classid = hashtext('shopify_admin_credential_rotation')::oid AND objid = ?::oid) AS waiting", [f.shopId]));
      waiting = result.rows[0].waiting; if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(waiting).toBe(true);
  } finally { release(); await Promise.all([writer, planning]); }
  const state = await rows(f); expect(state.milestone).toBeUndefined(); expect(state.events).toHaveLength(0);
});

test('D12 enables email within the original window without duplicating in-app delivery', async () => {
  const f = await fixture(2.5, { channels: { email: false, push: false } });
  await plan(f);

  const before = await rows(f);
  expect(before.milestone.outcome).toBe('recorded');
  expect(before.deliveries.map(d => d.channel)).toEqual(['in_app']);

  await withTenant(f.shopId, trx =>
    trx('shop_memberships')
      .where({ shop_id: f.shopId, user_id: f.userId })
      .update({
        notification_preferences: JSON.stringify({
          channels: { email: true, push: false },
        }),
      }));

  await Promise.all([plan(f), plan(f), plan(f)]);

  const after = await rows(f);
  expect(after.milestone.id).toBe(before.milestone.id);
  expect(after.milestone.outcome).toBe('pending');
  expect(after.events).toHaveLength(1);
  expect(after.events[0].id).toBe(before.events[0].id);
  expect(after.deliveries.filter(d => d.channel === 'in_app')).toHaveLength(1);
  expect(after.deliveries.filter(d => d.channel === 'email')).toHaveLength(1);
});

test('D12 enables push independently after accepted email', async () => {
  const f = await fixture();
  await plan(f);

  const locator = await claim(f);
  expect(await executeClaimedNotificationDelivery({
    locator,
    transport: jest.fn(async () => accepted()),
  })).toEqual({ status: 'sent' });

  await withTenant(f.shopId, async trx => {
    await trx('push_subscriptions').insert({
      shop_id: f.shopId,
      user_id: f.userId,
      device_type: 'web',
      endpoint: `https://push.example.test/${crypto.randomUUID()}`,
      p256dh: 'test',
      auth: 'test',
    });

    await trx('shop_memberships')
      .where({ shop_id: f.shopId, user_id: f.userId })
      .update({
        notification_preferences: JSON.stringify({
          channels: { email: true, push: true },
        }),
      });
  });

  await Promise.all([plan(f), plan(f)]);

  const state = await rows(f);
  expect(state.milestone.outcome).toBe('accepted');
  expect(state.events).toHaveLength(1);
  expect(state.deliveries.filter(d => d.channel === 'email')).toHaveLength(1);
  expect(state.deliveries.filter(d => d.channel === 'push')).toHaveLength(1);

  const push = state.deliveries.find(d => d.channel === 'push');
  const claims = await claimNotificationDeliveries({
    limit: 1000, leaseSeconds: 60,
  });
  const pushLocator = claims.find(c => c.delivery_id === push.id);
  expect(pushLocator).toBeTruthy();

  expect(await executeClaimedNotificationDelivery({
    locator: pushLocator!,
    transport: jest.fn(async () => accepted()),
  })).toEqual({ status: 'sent' });

  expect((await rows(f)).milestone.outcome).toBe('accepted');
  expect(captureEvent).toHaveBeenCalledTimes(1);
});

test('D12 deleting an in-app-only recipient prevents replacement delivery', async () => {
  const f = await fixture(2.5, { channels: { email: false, push: false } });
  await plan(f);
  expect((await rows(f)).milestone.outcome).toBe('recorded');

  await withTenant(f.shopId, async trx => {
    await trx('shop_memberships')
      .where({ shop_id: f.shopId, user_id: f.userId })
      .delete();

    const [u] = await trx('users').insert({
      shop_id: f.shopId,
      email: `replacement-${crypto.randomUUID()}@example.test`,
      password_hash: 'test',
      role: 'owner',
      email_verified_at: new Date(),
    }).returning('id');

    await trx('shop_memberships').insert({
      shop_id: f.shopId,
      user_id: u.id,
      role: 'owner',
      notification_preferences: JSON.stringify({
        channels: { email: true },
      }),
    });
  });

  await plan(f);

  const state = await rows(f);
  expect(state.milestone.outcome).toBe('cancelled');
  expect(state.events).toHaveLength(0);
  expect(state.deliveries).toHaveLength(0);
});

test.each(['cancelled', 'failed'] as const)(
  'D12 does not reissue an email after terminal outcome %s',
  async outcome => {
    const f = await fixture();
    await plan(f);
    const locator = await claim(f);

    if (outcome === 'cancelled') {
      await withTenant(f.shopId, trx =>
        trx('shop_memberships')
          .where({ shop_id: f.shopId, user_id: f.userId })
          .update({
            notification_preferences: JSON.stringify({
              channels: { email: false },
            }),
          }));

      await executeClaimedNotificationDelivery({
        locator,
        transport: jest.fn(async () => accepted()),
      });
    } else {
      await executeClaimedNotificationDelivery({
        locator,
        transport: jest.fn(async () => ({
          kind: 'terminal_failure' as const,
          error: 'rejected',
          terminalReason: 'provider_rejected',
        })),
      });
    }

    const before = await rows(f);
    expect(before.milestone.outcome).toBe(outcome);

    await withTenant(f.shopId, trx =>
      trx('shop_memberships')
        .where({ shop_id: f.shopId, user_id: f.userId })
        .update({
          notification_preferences: JSON.stringify({
            channels: { email: true },
          }),
        }));

    await plan(f);

    const after = await rows(f);
    expect(after.milestone.outcome).toBe(outcome);
    const emails = after.deliveries.filter(d => d.channel === 'email');
    expect(emails).toHaveLength(1);
    expect(emails[0].id).toBe(
      before.deliveries.find(d => d.channel === 'email').id,
    );
    expect(emails[0].status).toBe(outcome);
    expect(captureEvent).not.toHaveBeenCalled();
  },
);

test('D12 enabling email after the original reminder window does not backfill delivery', async () => {
  const f = await fixture(2.5, {
    channels: { email: false, push: false },
  });
  await plan(f);

  const before = await rows(f);
  expect(before.events).toHaveLength(1);
  expect(before.deliveries.some(d => d.channel === 'email')).toBe(false);

  await withTenant(f.shopId, trx =>
    trx('shop_memberships')
      .where({ shop_id: f.shopId, user_id: f.userId })
      .update({
        notification_preferences: JSON.stringify({
          channels: { email: true, push: false },
        }),
      }));

  const originalNow = Date.now();
  jest.useFakeTimers({
    now: originalNow + 86400000,
    doNotFake: [
      'nextTick', 'setImmediate', 'clearImmediate',
      'setTimeout', 'clearTimeout',
      'setInterval', 'clearInterval',
      'performance', 'hrtime',
    ],
  });

  try {
    await plan(f);
  } finally {
    jest.useRealTimers();
  }

  const after = await rows(f);
  expect(after.milestone.id).toBe(before.milestone.id);
  expect(after.events).toHaveLength(1);
  expect(after.deliveries.some(d => d.channel === 'email')).toBe(false);
  expect(captureEvent).not.toHaveBeenCalled();
});

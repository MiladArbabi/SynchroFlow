// D4-A (B6) — direct push reaches only current members of the shop, under the
// real restricted role and RLS. Both providers are replaced: nothing is sent.
import crypto from 'node:crypto';
import webpush from 'web-push';

import db, { runWithTenantContext, setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { dispatchNotification } from 'api-src/services/notifications/notificationDispatch.service';

// The shared Jest mock of the Expo SDK has no token check; this one records sends.
const mockSendExpo = jest.fn(async (_messages: any[]) => [{ status: 'ok', id: 'x' }]);
jest.mock('expo-server-sdk', () => ({
  Expo: class {
    static isExpoPushToken = (token: unknown) => typeof token === 'string' && token.startsWith('ExponentPushToken[');
    chunkPushNotifications = (messages: unknown[]) => [messages];
    sendPushNotificationsAsync = (messages: any[]) => mockSendExpo(messages);
  },
}));

const sendWeb = jest.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201 } as any);

jest.setTimeout(120_000);

beforeAll(() => {
  const keys = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = keys.publicKey;
  process.env.VAPID_PRIVATE_KEY = keys.privateKey;
  process.env.VAPID_MAILTO = 'mailto:test@example.invalid';
});
beforeEach(() => { sendWeb.mockClear(); mockSendExpo.mockClear(); });
afterAll(async () => { await db.destroy(); });

type Member = { userId: number; endpoint: string };

async function shop(): Promise<number> {
  return systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `d4a-${crypto.randomUUID()}`);
    await setTenantContext(trx, id);
    return id;
  });
}

async function member(shopId: number, role: 'owner' | 'operator', revoked = false): Promise<Member> {
  const endpoint = `https://push.example.invalid/${crypto.randomUUID()}`;
  return withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({
      shop_id: shopId, email: `d4a-${crypto.randomUUID()}@example.invalid`,
      password_hash: 'not_a_real_hash', first_name: 'M', role,
    }).returning('id');
    const userId = Number(row.id ?? row);
    await trx('shop_memberships').insert({
      shop_id: shopId, user_id: userId, role, revoked_at: revoked ? new Date() : null,
    });
    await trx('push_subscriptions').insert([
      { shop_id: shopId, user_id: userId, device_type: 'web', endpoint, p256dh: 'p', auth: 'a' },
      { shop_id: shopId, user_id: userId, device_type: 'expo', expo_push_token: `ExponentPushToken[${userId}]` },
    ]);
    return { userId, endpoint };
  });
}

const dispatch = (shopId: number, target: { targetUserIds?: number[]; broadcastToRole?: 'owner' | 'operator' }) =>
  runWithTenantContext(shopId, () => dispatchNotification({
    shopId, ...target,
    payload: { title: 't', body: 'b', url: '/warehouse/operations', data: { batchId: 'b1' } },
  }));

const webEndpoints = () => sendWeb.mock.calls.map(([subscription]) => subscription.endpoint).sort();
const expoTokens = () => mockSendExpo.mock.calls.flatMap(([messages]) => messages.map((m) => m.to)).sort();

describe('D4-A direct push recipients', () => {
  let shopId: number;
  let current: Member;
  let revoked: Member;
  let outsider: Member;

  beforeAll(async () => {
    shopId = await shop();
    current = await member(shopId, 'operator');
    revoked = await member(shopId, 'operator', true);
    await member(shopId, 'owner');
    outsider = await member(await shop(), 'operator');
  });

  it('broadcasts to a role without its revoked members or another shop', async () => {
    await dispatch(shopId, { broadcastToRole: 'operator' });

    expect(webEndpoints()).toEqual([current.endpoint]);
    expect(expoTokens()).toEqual([`ExponentPushToken[${current.userId}]`]);
  });

  it('does not deliver a targeted push to a revoked member or a non-member', async () => {
    await dispatch(shopId, { targetUserIds: [revoked.userId, outsider.userId] });

    expect(sendWeb).not.toHaveBeenCalled();
    expect(mockSendExpo).not.toHaveBeenCalled();
  });

  it('delivers a targeted push to a current member with the destination on both channels', async () => {
    await dispatch(shopId, { targetUserIds: [current.userId, revoked.userId] });

    expect(webEndpoints()).toEqual([current.endpoint]);
    expect(JSON.parse(sendWeb.mock.calls[0][1] as string)).toEqual({
      title: 't', body: 'b', url: '/warehouse/operations', data: { batchId: 'b1' },
    });
    expect(mockSendExpo.mock.calls[0][0][0]).toMatchObject({
      data: { batchId: 'b1', url: '/warehouse/operations' },
    });
  });
});

/** MAP-02 11.16: the first-location spotlight is dismissed per person, through the existing spotlight
 * route. Execute ONLY with the disposable integration harness; never against a development DB. */
import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueTestToken } from '../../unit/helpers/auth';

const app = createApp();
const KEY = 'floor_first_stock_location';
const FLAG = `spotlight:dismissed:${KEY}`;
const FLAGS_URL = '/api/v1/user-state/onboarding-flags';
const DISMISS_URL = `/api/v1/user-state/spotlight/${KEY}/dismiss`;

jest.setTimeout(120000);
beforeAll(() => { process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret'; });

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
async function createShop() {
  return systemTransaction(async trx => {
    const id = await createTenantShop(trx, `floor-spotlight-${crypto.randomBytes(6).toString('hex')}`);
    await setTenantContext(trx, id);
    return id;
  });
}
async function createOwner(shopId: number) {
  const userId = await withTenant(shopId, async trx => {
    const [user] = await trx('users').insert({ shop_id: shopId, email: `floor-spotlight-${crypto.randomBytes(6).toString('hex')}@test.example`,
      password_hash: 'not_a_real_hash', first_name: 'Owner', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role: 'owner', revoked_at: null });
    return user.id as number;
  });
  return { userId, token: issueTestToken({ userId, shopId, tier: 'growth', roles: ['owner'] }) };
}
const flag = async (token: string) => {
  const response = await request(app).get(FLAGS_URL).set(auth(token));
  expect(response.status).toBe(200);
  return response.body[FLAG];
};

describe('MAP-02 11.16 first-location spotlight', () => {
  it('stays dismissed for that person only, and dismissing twice changes nothing', async () => {
    const shopId = await createShop();
    const [person, colleague] = [await createOwner(shopId), await createOwner(shopId)];
    expect(await flag(person.token)).toBeUndefined();
    for (let i = 0; i < 2; i++) {
      const dismissed = await request(app).post(DISMISS_URL).set(auth(person.token));
      expect([dismissed.status, dismissed.body]).toEqual([200, { dismissed: true, key: KEY }]);
    }
    expect(await flag(person.token)).toBe(true);
    expect(await flag(colleague.token)).toBeUndefined();
    expect(await withTenant(shopId, trx => trx('user_states').where({ user_id: person.userId, key: FLAG }))).toHaveLength(1);
  });

  it('needs a signed-in person', async () => {
    expect((await request(app).post(DISMISS_URL)).status).toBe(401);
  });
});

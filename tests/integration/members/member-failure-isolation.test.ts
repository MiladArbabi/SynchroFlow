import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import * as emailService from 'api-src/services/email/email.service';
import db, { withTenant, systemTransaction, setTenantContext } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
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

it('GH-1381 rolls back a user insert when the membership write fails and leaves the other tenant unchanged', async () => {
  const a = await fixture(); const b = await fixture();
  const beforeA = await state(a.shopId); const beforeB = await state(b.shopId);
  const email = `candidate-${unique()}@example.test`;
  let injected = false; let userInserted = false;
  const failMembership = (query: { sql?: string }) => {
    const sql = query.sql ?? '';
    if (/insert into "users"/i.test(sql)) userInserted = true;
    if (userInserted && /insert into "shop_memberships"/i.test(sql)) {
      injected = true;
      throw new Error('SYNTHETIC_MEMBERSHIP_WRITE_FAILURE');
    }
  };
  db.on('query', failMembership);
  let response;
  try {
    response = await request(app).post('/api/v1/members').set('Authorization', `Bearer ${a.token}`)
      .send({ email, first_name: 'Sample', last_name: 'Member', role: 'operator' });
  } finally { db.removeListener('query', failMembership); }
  expect(userInserted).toBe(true);
  expect(injected).toBe(true);
  expect(response.status).toBe(500);
  expect(await state(a.shopId)).toEqual(beforeA);
  expect(await state(b.shopId)).toEqual(beforeB);
});

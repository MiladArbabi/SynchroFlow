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

it('GH-1381 exposes only safe recorded actions attributable to the selected member and tenant', async () => {
  const a = await fixture(); const b = await fixture();
  await withTenant(a.shopId, trx => trx('operator_audit_log').insert({
    shop_id: a.shopId, operator_id: a.userId, action_type: 'stow_confirm',
    entity_type: 'stow_task', entity_id: 'sample-task',
    metadata: { private_marker: 'DO_NOT_EXPOSE_PRIVATE_AUDIT_METADATA' }, occurred_at: '2026-04-14T09:00:00Z',
  }));
  const sameShopOther = await withTenant(a.shopId, async trx => {
    const [user] = await trx('users').insert({ shop_id: a.shopId, email: `member-${unique()}@example.test`,
      password_hash: 'test-hash', first_name: 'Member', role: 'operator' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: a.shopId, user_id: user.id, role: 'operator' });
    await trx('operator_audit_log').insert({ shop_id: a.shopId, operator_id: user.id, action_type: 'stow_confirm',
      entity_type: 'stow_task', entity_id: 'same-shop-other', occurred_at: '2026-04-16T09:00:00Z' });
    return Number(user.id);
  });
  const operatorToken = issueTestToken({ userId: sameShopOther, shopId: a.shopId, roles: ['operator'], tier: 'growth' });
  const denied = await request(app).get(`/api/v1/members/${a.userId}`).set('Authorization', `Bearer ${operatorToken}`);
  expect(denied.status).toBe(403);
  await withTenant(b.shopId, trx => trx('operator_audit_log').insert({
    shop_id: b.shopId, operator_id: b.userId, action_type: 'stow_confirm',
    entity_type: 'stow_task', entity_id: 'other-task', occurred_at: '2026-04-15T09:00:00Z',
  }));
  const other = await request(app).get(`/api/v1/members/${b.userId}`).set('Authorization', `Bearer ${a.token}`);
  expect(other.status).toBe(404);
  const response = await request(app).get(`/api/v1/members/${a.userId}`).set('Authorization', `Bearer ${a.token}`);
  expect(response.status).toBe(200);
  const activity = JSON.stringify(response.body.recent_activity);
  expect(activity).not.toContain('DO_NOT_EXPOSE_PRIVATE_AUDIT_METADATA');
  expect(activity).not.toContain('2026-04-15');
  expect(activity).not.toContain('2026-04-16');
  expect(activity).toContain('2026-04-14');
});

it('GH-1381 paginates allowlisted actions deterministically without exposing excluded actions', async () => {
  const a = await fixture();
  const events = Array.from({ length: 13 }, (_, index) => ({
    id: crypto.randomUUID(), shop_id: a.shopId, operator_id: a.userId,
    action_type: 'stow_confirm', entity_type: 'stow_task', entity_id: `task-${index}`,
    occurred_at: new Date(Date.UTC(2026, 3, 14, 9, 0, index)),
  }));
  await withTenant(a.shopId, async trx => {
    await trx('operator_audit_log').insert(events);
    await trx('operator_audit_log').insert({ shop_id: a.shopId, operator_id: a.userId,
      action_type: 'problem_solver_grant', entity_type: 'problem_solver_designation', entity_id: 'protected-action',
      occurred_at: new Date(Date.UTC(2026, 3, 15, 9, 0, 0)) });
  });
  const first = await request(app).get(`/api/v1/members/${a.userId}`).query({ activity_page: 0 }).set('Authorization', `Bearer ${a.token}`);
  const second = await request(app).get(`/api/v1/members/${a.userId}`).query({ activity_page: 1 }).set('Authorization', `Bearer ${a.token}`);
  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect(first.body.recent_activity).toHaveLength(10);
  expect(first.body.recent_activity_has_more).toBe(true);
  expect(second.body.recent_activity).toHaveLength(3);
  expect(second.body.recent_activity_has_more).toBe(false);
  const rows = [...first.body.recent_activity, ...second.body.recent_activity];
  expect(new Set(rows.map((r: any) => r.activity_id)).size).toBe(13);
  expect(rows.every((r: any) => r.action === 'stow_confirm')).toBe(true);
  expect(rows.map((r: any) => new Date(r.occurred_at).getTime()))
    .toEqual(events.map(e => e.occurred_at.getTime()).sort((x, y) => y - x));
});

it('GH-1381 does not expose a recorded action when its workflow permission is denied', async () => {
  const a = await fixture();
  await withTenant(a.shopId, async trx => {
    await trx('shop_role_permissions').insert({ shop_id: a.shopId, action: 'wms:stow:confirm', role: 'owner', granted: false })
      .onConflict(['shop_id', 'action', 'role']).merge({ granted: false });
    await trx('operator_audit_log').insert({ shop_id: a.shopId, operator_id: a.userId,
      action_type: 'stow_confirm', entity_type: 'stow_task', entity_id: 'denied-task', occurred_at: new Date() });
  });
  const response = await request(app).get(`/api/v1/members/${a.userId}`).set('Authorization', `Bearer ${a.token}`);
  expect(response.status).toBe(200);
  expect(response.body.recent_activity.some((r: any) => r.action === 'stow_confirm')).toBe(false);
});

it('GH-1381 does not expose warehouse actions when the current commercial capability is unavailable', async () => {
  const a = await fixture();
  await withTenant(a.shopId, async trx => {
    await trx('shop_subscriptions').where({ shop_id: a.shopId }).update({ tier: 'starter' });
    await trx('operator_audit_log').insert({ shop_id: a.shopId, operator_id: a.userId,
      action_type: 'stow_confirm', entity_type: 'stow_task', entity_id: 'denied-capability', occurred_at: new Date() });
  });
  const response = await request(app).get(`/api/v1/members/${a.userId}`).set('Authorization', `Bearer ${a.token}`);
  expect(response.status).toBe(200);
  expect(response.body.recent_activity.some((r: any) => r.action === 'stow_confirm')).toBe(false);
});

it('B2: human-readable search, category and date filters apply before pagination', async () => {
  const a = await fixture();
  await withTenant(a.shopId, async trx => {
    await trx('operator_audit_log').insert([
      { shop_id: a.shopId, operator_id: a.userId, action_type: 'stow_confirm', entity_type: 'stow_task',
        entity_id: 'warehouse-april', occurred_at: new Date('2026-04-14T09:00:00Z') },
      { shop_id: a.shopId, operator_id: a.userId, action_type: 'receive_close', entity_type: 'receive_job',
        entity_id: 'receiving-april', occurred_at: new Date('2026-04-15T09:00:00Z') },
      { shop_id: a.shopId, operator_id: a.userId, action_type: 'stow_confirm', entity_type: 'stow_task',
        entity_id: 'warehouse-may', occurred_at: new Date('2026-05-14T09:00:00Z') },
    ]);
  });
  const search = await request(app).get(`/api/v1/members/${a.userId}`)
    .query({ activity_search: 'putaway', activity_category: 'Warehouse', activity_from: '2026-04-01', activity_to: '2026-04-30' })
    .set('Authorization', `Bearer ${a.token}`);
  expect(search.status).toBe(200);
  expect(search.body.recent_activity).toHaveLength(1);
  expect(search.body.recent_activity[0].activity_id).toContain('audit:');
  expect(search.body.recent_activity[0].occurred_at).toBe('2026-04-14T09:00:00.000Z');
  expect(search.body.recent_activity_has_more).toBe(false);
});

it('B2: combined filters return deterministic newest-first results and clear to unfiltered history', async () => {
  const a = await fixture();
  await withTenant(a.shopId, async trx => {
    await trx('operator_audit_log').insert([
      { shop_id: a.shopId, operator_id: a.userId, action_type: 'stow_confirm', entity_type: 'stow_task',
        entity_id: 'april-old', occurred_at: new Date('2026-04-14T09:00:01Z') },
      { shop_id: a.shopId, operator_id: a.userId, action_type: 'stow_confirm', entity_type: 'stow_task',
        entity_id: 'april-new', occurred_at: new Date('2026-04-14T09:00:02Z') },
      { shop_id: a.shopId, operator_id: a.userId, action_type: 'return_job_complete', entity_type: 'return_job',
        entity_id: 'return-april', occurred_at: new Date('2026-04-14T09:00:03Z') },
    ]);
  });
  const filtered = await request(app).get(`/api/v1/members/${a.userId}`)
    .query({ activity_search: 'putaway', activity_category: 'Warehouse', activity_from: '2026-04-14', activity_to: '2026-04-14', activity_page: 0 })
    .set('Authorization', `Bearer ${a.token}`);
  expect(filtered.status).toBe(200);
  expect(filtered.body.recent_activity.map((row: any) => row.action)).toEqual(['stow_confirm', 'stow_confirm']);
  expect(filtered.body.recent_activity.map((row: any) => new Date(row.occurred_at).getTime()))
    .toEqual([...filtered.body.recent_activity.map((row: any) => new Date(row.occurred_at).getTime())].sort((x: number, y: number) => y - x));

  const cleared = await request(app).get(`/api/v1/members/${a.userId}`)
    .query({ activity_page: 0 })
    .set('Authorization', `Bearer ${a.token}`);
  expect(cleared.status).toBe(200);
  expect(cleared.body.recent_activity.map((row: any) => row.action))
    .toEqual(['return_job_complete', 'stow_confirm', 'stow_confirm']);
});

it('B2: category and date filtering preserve tenant and action authorization', async () => {
  const a = await fixture();
  const b = await fixture();
  await withTenant(a.shopId, async trx => {
    await trx('operator_audit_log').insert({ shop_id: a.shopId, operator_id: a.userId,
      action_type: 'stow_confirm', entity_type: 'stow_task', entity_id: 'tenant-a',
      occurred_at: new Date('2026-04-14T09:00:00Z') });
  });
  await withTenant(b.shopId, async trx => {
    await trx('operator_audit_log').insert({ shop_id: b.shopId, operator_id: b.userId,
      action_type: 'stow_confirm', entity_type: 'stow_task', entity_id: 'tenant-b',
      occurred_at: new Date('2026-04-14T09:00:00Z') });
  });
  const response = await request(app).get(`/api/v1/members/${a.userId}`)
    .query({ activity_category: 'Warehouse', activity_from: '2026-04-14', activity_to: '2026-04-14' })
    .set('Authorization', `Bearer ${a.token}`);
  expect(response.status).toBe(200);
  expect(JSON.stringify(response.body.recent_activity)).not.toContain('tenant-b');
  expect(response.body.recent_activity.every((row: any) => row.action === 'stow_confirm')).toBe(true);
});

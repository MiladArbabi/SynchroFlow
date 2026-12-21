import crypto from 'crypto';
import { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';

async function fixture() {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `f4-schema-${suffix}`);
    await setTenantContext(trx, id);
    return id;
  });
  const userId = await withTenant(shopId, async trx => {
    const [u] = await trx('users').insert({ shop_id: shopId, email: `${suffix}@example.test`, password_hash: 'test', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: u.id, role: 'owner' });
    return Number(u.id);
  });
  return { shopId, userId };
}
const deadline = new Date('2030-01-01T00:00:00Z');
async function milestone(shopId: number, outcome = 'recorded') {
  return withTenant(shopId, async trx => {
    const [row] = await trx('notification_trial_milestones').insert({ shop_id: shopId, trial_deadline: deadline, milestone_days: 3, outcome }).returning('id');
    return row.id as string;
  });
}
async function event(shopId: number, userId: number, milestoneId: string) {
  await withTenant(shopId, trx => trx('notification_events').insert({ shop_id: shopId, user_id: userId, trial_milestone_id: milestoneId, condition_key: 'orders_cannot_be_fulfilled', source_type: 'test', occurrence_key: crypto.randomUUID(), source_fingerprint: 'test', urgency: 'critical', title: 'test', message: 'test' }));
}

test('D12 unique shop deadline milestone and tenant isolation', async () => {
  const a = await fixture(); const b = await fixture();
  await milestone(a.shopId);
  await expect(milestone(a.shopId)).rejects.toThrow();
  await milestone(b.shopId);
  const rows = await withTenant(b.shopId, trx => trx('notification_trial_milestones').where({ shop_id: a.shopId }));
  expect(rows).toHaveLength(0);
});

test.each(['pending', 'accepted'])('D12 recipient deletion preserves %s evidence', async outcome => {
  const f = await fixture(); const id = await milestone(f.shopId, outcome);
  await event(f.shopId, f.userId, id);
  await withTenant(f.shopId, trx => trx('shop_memberships').where({ shop_id: f.shopId, user_id: f.userId }).delete());
  const row = await withTenant(f.shopId, trx => trx('notification_trial_milestones').where({ id }).first());
  expect(row.outcome).toBe(outcome === 'pending' ? 'cancelled' : 'accepted');
});

test('D12 accepted outcome cannot be changed', async () => {
  const f = await fixture(); const id = await milestone(f.shopId, 'accepted');
  await expect(withTenant(f.shopId, trx => trx('notification_trial_milestones').where({ id }).update({ outcome: 'cancelled' }))).rejects.toThrow('NOTIFICATION_TRIAL_ACCEPTED_IMMUTABLE');
});

test('D12 event cannot link another tenant milestone', async () => {
  const a = await fixture(); const b = await fixture(); const id = await milestone(a.shopId);
  await expect(event(b.shopId, b.userId, id)).rejects.toThrow();
});

test('D12 rollback refuses to erase milestone evidence', async () => {
  const knexFactory = (await import('knex')).default;
  const admin = knexFactory({ client: 'pg', connection: {
    host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
    user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD,
  } });
  try {
    const f = await fixture();
    await milestone(f.shopId);
    const migration = await import('../../../apps/backend/migrations/20270106120000_0282_notification_trial_milestones');
    await expect(admin.transaction(trx => migration.down(trx))).rejects.toThrow('NOTIFICATION_TRIAL_MILESTONE_DOWN_WOULD_ERASE_EVIDENCE');
  } finally { await admin.destroy(); }
});

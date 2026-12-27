/** PLAN-ACCESS-01 B4 — upgrade existing memberships with an active pick. */
import knexFactory from 'knex';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { claim, fixture, release } from '../wms/pick-assign-sf-01.fixture';
import * as migration from '../../../apps/backend/migrations/20270118120000_0294_membership_seat_selection';

const admin = knexFactory({ client: 'pg', connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD,
} });
afterAll(async () => { await admin.destroy(); await db.destroy(); });

it('preserves active and revoked memberships and work across rollback and upgrade', async () => {
  const fx = await fixture();
  const { shop, A, B } = fx;
  const { shopId } = shop;
  const { batchId } = await release(fx);
  expect((await claim(A.token, batchId)).status).toBe(200);
  const read = () => withTenant(shopId, async (trx) => ({
    members: await trx('shop_memberships').where({ shop_id: shopId }).orderBy('id'),
    batch: await trx('pick_batches').where({ shop_id: shopId, pick_batch_id: batchId }).first(),
  }));
  await withTenant(shopId, (trx) => trx('shop_memberships')
    .where({ shop_id: shopId, user_id: B.userId }).update({ revoked_at: trx.fn.now() }));
  const before = await read();
  expect(before.batch.picked_by).toBe(A.userId);
  expect(before.members.some((member) => member.revoked_at != null)).toBe(true);
  await admin.transaction(async (trx) => {
    await migration.down(trx);
    expect(await trx.schema.hasColumn('shop_memberships', 'seat_selected_at')).toBe(false);
    expect(await trx.schema.hasColumn('stow_tasks', 'return_job_id')).toBe(false);
    await migration.up(trx);
  });
  const column = await admin('information_schema.columns')
    .where({ table_schema: 'public', table_name: 'shop_memberships', column_name: 'seat_selected_at' })
    .first('is_nullable', 'column_default', 'data_type');
  expect(column).toEqual({ is_nullable: 'YES', column_default: null, data_type: 'timestamp with time zone' });
  const source = await admin('information_schema.columns')
    .where({ table_schema: 'public', table_name: 'stow_tasks', column_name: 'return_job_id' })
    .first('is_nullable', 'column_default', 'data_type');
  expect(source).toEqual({ is_nullable: 'YES', column_default: null, data_type: 'uuid' });
  expect(await read()).toEqual(before);
  expect(before.members.every((member) => member.seat_selected_at === null)).toBe(true);
});

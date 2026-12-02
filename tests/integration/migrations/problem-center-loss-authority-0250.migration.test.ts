/** Prepared for the authorized combined rehearsal only; never run on development.
 * Schema tests roll back. M4 commits one isolated membership fixture for MVCC;
 * the disposable harness drops that database on teardown. Existing
 * G1/G2/G3 and Pack suites supply valid receipt/custody end-to-end fixtures.
 */
import crypto from 'crypto';
import knexLib, { Knex } from 'knex';
import * as migration from '../../../apps/backend/migrations/20261208120000_0250_problem_center_loss_authority';

jest.setTimeout(60_000);
let admin: Knex;
const SENTINEL = new Error('rollback-0250');
const TABLES = ['problem_bin_resolution_events', 'problem_bin_registration_resolutions', 'receive_held_recovery_events', 'problem_center_tasks'];
const REQUIRED = { code: 'P0001', constraint: 'problem_center_loss_management_required' };

beforeAll(() => {
  if (!/^synchroflow_test_[A-Za-z0-9_]+$/.test(process.env.PGDATABASE ?? '')) throw new Error('0250 requires disposable database');
  admin = knexLib({ client: 'pg', pool: { min: 0, max: 3 }, connection: {
    host: process.env.PGHOST, port: Number(process.env.PGPORT ?? 5432), database: process.env.PGDATABASE,
    user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD,
  } });
});
afterAll(async () => { if (admin) await admin.destroy(); });
async function rollback(work: (trx: Knex.Transaction) => Promise<void>) {
  await admin.transaction(async trx => { await work(trx); throw SENTINEL; }).catch(e => { if (e !== SENTINEL) throw e; });
}
async function fixture(trx: Knex.Transaction) {
  const tag = crypto.randomUUID();
  const shop = Number((await trx.raw('SELECT public.create_tenant_shop(?) AS id', [`loss-${tag}`])).rows[0].id);
  await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shop)]);
  const actors: Record<string, number> = {};
  for (const role of ['owner', 'admin', 'operator']) {
    const [u] = await trx('users').insert({ shop_id: shop, email: `${role}-${tag}@test.example`, password_hash: 'x', first_name: role, role }).returning('id');
    actors[role] = Number(u.id);
    await trx('shop_memberships').insert({ shop_id: shop, user_id: u.id, role });
  }
  await trx('problem_center_access_grants').insert({ shop_id: shop, user_id: actors.operator, granted_by: actors.owner });
  const product = crypto.randomUUID(), variant = crypto.randomUUID();
  await trx('products').insert({ shop_id: shop, lasyncro_product_id: product, title: 'Loss guard fixture', status: 'active', product_type: 'physical' });
  await trx('variants').insert({ shop_id: shop, lasyncro_product_id: product, lasyncro_variant_id: variant, sku: tag, title: 'Fixture', status: 'active', unit_cost: '5.00' });
  const task = { shop_id: shop, source: 'receive', lasyncro_variant_id: variant, quantity: 1, exception_type: 'over_delivery' };
  return { shop, actors, task };
}
async function expectRefused(trx: Knex.Transaction, work: (savepoint: Knex.Transaction) => Promise<unknown>) {
  // The rejection aborts a savepoint, never the outer fixture transaction.
  const error = await trx.transaction(work).then(() => null, e => e);
  expect(error).toMatchObject(REQUIRED);
  expect(error.message).toMatch(/(?:^| - )PROBLEM_CENTER_LOSS_MANAGEMENT_REQUIRED$/);
}
async function catalog(trx: Knex.Transaction) {
  return (await trx.raw(`SELECT c.relname,t.tgname,t.tgenabled,p.prosecdef,pg_get_triggerdef(t.oid) AS trigger_definition,
    pg_get_functiondef(t.tgfoid) AS function_definition,c.relrowsecurity,c.relforcerowsecurity
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE NOT t.tgisinternal AND c.relname=ANY(?) ORDER BY c.relname,t.tgname`, [TABLES])).rows;
}

it('M0: four enabled invoker guards sort first; DOWN/UP leaves every existing trigger definition and RLS intact', async () => {
  await rollback(async trx => {
    const head = await catalog(trx);
    const guards = head.filter((x: any) => x.tgname === 'aa_loss_management_guard');
    expect(guards.map((x: any) => x.relname).sort()).toEqual(TABLES.slice().sort());
    for (const table of TABLES) expect(head.find((x: any) => x.relname === table).tgname).toBe('aa_loss_management_guard');
    const original = head.filter((x: any) => x.tgname !== 'aa_loss_management_guard');
    await migration.down(trx);
    expect(await catalog(trx)).toEqual(original);
    await migration.up(trx);
    expect(await catalog(trx)).toEqual(head);
    expect(guards.every((x: any) => x.relrowsecurity && x.relforcerowsecurity && x.tgenabled === 'O' && !x.prosecdef)).toBe(true);
    // Full composition is a rehearsal prerequisite, not silently optional.
    expect((await trx.raw("SELECT to_regclass('public.pack_order_resolution_events') AS t")).rows[0].t).not.toBeNull();
    expect((await trx.raw("SELECT count(*)::int AS n FROM pg_trigger WHERE tgname IN ('pack_atomic_resolution_commit_guard','pack_owned_task_clearance_guard','pack_outbound_registration_resolution_guard')")).rows[0].n).toBe(3);
  });
});

it('M1: attributed owner/admin pass; operator, null, revoked and foreign tenant fail, with no membership writes', async () => {
  await rollback(async trx => {
    const f = await fixture(trx);
    for (const role of ['owner', 'admin']) await trx.raw('SELECT public.require_problem_center_loss_management(?,?)', [f.shop, f.actors[role]]);
    const before = await trx('shop_memberships').where({ shop_id: f.shop }).orderBy('id');
    for (const actor of [f.actors.operator, null]) await expectRefused(trx, s => s.raw('SELECT public.require_problem_center_loss_management(?,?)', [f.shop, actor]));
    await expectRefused(trx, async s => { await s.raw("SELECT set_config('app.current_tenant',?,true)", [String(f.shop + 1)]); await s.raw('SELECT public.require_problem_center_loss_management(?,?)', [f.shop, f.actors.owner]); });
    await expectRefused(trx, async s => { await s.raw("SELECT set_config('app.current_tenant','',true)"); await s.raw('SELECT public.require_problem_center_loss_management(?,?)', [f.shop, f.actors.owner]); });
    expect(await trx('shop_memberships').where({ shop_id: f.shop }).orderBy('id')).toEqual(before);
    await trx('shop_memberships').where({ shop_id: f.shop, user_id: f.actors.admin }).update({ revoked_at: trx.fn.now() });
    await expectRefused(trx, s => s.raw('SELECT public.require_problem_center_loss_management(?,?)', [f.shop, f.actors.admin]));
  });
});

it('M2: all four guards reject fresh operator loss before custody writes, including outbound receipt variants', async () => {
  await rollback(async trx => {
    const f = await fixture(trx);
    const before = await Promise.all(TABLES.map(t => trx(t).where({ shop_id: f.shop })));
    await expectRefused(trx, s => s('problem_bin_resolution_events').insert({ shop_id: f.shop, operator_id: f.actors.operator, outcome: 'written_off', authority: 'management' }));
    for (const mode of ['exact', 'quantity', 'pack_outbound', 'pack_outbound_cancelled']) {
      for (const representation of mode === 'quantity' ? ['aggregate_counted', 'whole_cohort'] : [null]) {
        await expectRefused(trx, s => s('problem_bin_registration_resolutions').insert({ shop_id: f.shop, operator_id: f.actors.operator,
          request: { mode, representation, action: 'write_off' }, result: { outcome: 'written_off', authority: 'management' } }));
      }
    }
    // Result-side loss cannot evade the gate by forging request.action.
    await expectRefused(trx, s => s('problem_bin_registration_resolutions').insert({ shop_id: f.shop, operator_id: f.actors.operator, request: { action: 'release' }, result: { outcome: 'written_off' } }));
    for (const actor of [f.actors.operator, null]) await expectRefused(trx, s => s('receive_held_recovery_events').insert({ shop_id: f.shop, recorded_by: actor, outcome: 'discarded' }));
    await expectRefused(trx, s => s('problem_center_tasks').insert({ ...f.task, status: 'resolved', resolution_action: 'discard', resolved_by: f.actors.operator }));
    expect(await Promise.all(TABLES.map(t => trx(t).where({ shop_id: f.shop })))).toEqual(before);
  });
});

it('M3: historical operator decision survives install and no-op/assignment updates; new decisions and terminal edits require management', async () => {
  await rollback(async trx => {
    const f = await fixture(trx);
    await migration.down(trx);
    const [old] = await trx('problem_center_tasks').insert({ ...f.task, status: 'resolved', resolution_action: 'discard', resolved_by: f.actors.operator, resolved_at: new Date() }).returning('*');
    await migration.up(trx);
    expect(await trx('problem_center_tasks').where({ problem_task_id: old.problem_task_id }).first()).toEqual(old);
    await trx('problem_center_tasks').where({ problem_task_id: old.problem_task_id }).update({ resolution_action: 'discard' });
    await trx('problem_center_tasks').where({ problem_task_id: old.problem_task_id }).update({ assigned_operator_id: f.actors.operator });
    await expectRefused(trx, s => s('problem_center_tasks').where({ problem_task_id: old.problem_task_id }).update({ resolution_notes: 'changed decision' }));
    for (const action of ['discard', 'write_off']) {
      await trx('problem_center_tasks').insert({ ...f.task, status: 'resolved', resolution_action: action, resolved_by: f.actors.owner });
    }
    const [ordinary] = await trx('problem_center_tasks').insert({ ...f.task, status: 'investigating', resolution_action: 'find_replacement', resolved_by: f.actors.operator }).returning('*');
    await expectRefused(trx, s => s('problem_center_tasks').where({ problem_task_id: ordinary.problem_task_id }).update({ resolution_action: 'write_off' }));
    // Membership downgrade does not force historical receipt reauthorization.
    await trx('shop_memberships').where({ shop_id: f.shop, user_id: f.actors.owner }).update({ role: 'operator' });
    expect((await trx('problem_center_tasks').where({ problem_task_id: old.problem_task_id }).first()).resolution_action).toBe('discard');
  });
});

it('M4: membership writer contention produces 55P03, never a definitive loss refusal', async () => {
  // A second session needs a committed MVCC row. This fixture is isolated to
  // the disposable database, which with-test-db.js drops in its finally block.
  const member = await admin.transaction(async trx => {
    const tag = crypto.randomUUID();
    const shop = Number((await trx.raw('SELECT public.create_tenant_shop(?) AS id', [`loss-lock-${tag}`])).rows[0].id);
    await trx.raw("SELECT set_config('app.current_tenant',?,true)", [String(shop)]);
    const [user] = await trx('users').insert({ shop_id: shop, email: `lock-${tag}@test.example`, password_hash: 'x', first_name: 'lock', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shop, user_id: user.id, role: 'owner' });
    return { shop_id: shop, user_id: user.id };
  });
  const writer = await admin.transaction(), resolver = await admin.transaction();
  try {
    await writer.raw("SELECT set_config('app.current_tenant',?,true)", [String(member.shop_id)]);
    await resolver.raw("SELECT set_config('app.current_tenant',?,true)", [String(member.shop_id)]);
    await writer('shop_memberships').where({ shop_id: member.shop_id, user_id: member.user_id }).forUpdate().first();
    await expect(resolver.raw('SELECT public.require_problem_center_loss_management(?,?)', [member.shop_id, member.user_id])).rejects.toMatchObject({ code: '55P03' });
  } finally { await resolver.rollback(); await writer.rollback(); }
});


it('M5: restricted runtime role enforces loss refusal and permits management plus ordinary operator decisions without side effects', async () => {
  await rollback(async trx => {
    const f = await fixture(trx);
    // Positive control: a permitted, non-loss record exists before the role switch.
    const [existing] = await trx('problem_center_tasks').insert({ ...f.task }).returning('problem_task_id');
    await trx.raw('SET LOCAL ROLE sf_app');
    expect((await trx.raw('SELECT current_user AS role')).rows[0].role).toBe('sf_app');
    const observed = [...TABLES, 'inventory_truth', 'inventory_movements', 'operator_audit_log', 'problem_bin_physical_presence'];
    const before = await Promise.all(observed.map(t => trx(t).where({ shop_id: f.shop })));
    // The restricted session observes tenant rows, so the zero-mutation snapshot is not vacuous.
    expect(before[observed.indexOf('problem_center_tasks')].map((r: { problem_task_id: string }) => r.problem_task_id)).toEqual([existing.problem_task_id]);
    expect(await trx('variants').where({ shop_id: f.shop }).count({ n: '*' }).first()).toEqual({ n: '1' });
    expect(await trx('problem_center_access_grants').where({ shop_id: f.shop, user_id: f.actors.operator }).count({ n: '*' }).first()).toEqual({ n: '1' });
    await expectRefused(trx, s => s('problem_center_tasks').insert({ ...f.task, status: 'resolved', resolution_action: 'discard', resolved_by: f.actors.operator }));
    await expectRefused(trx, s => s('problem_bin_resolution_events').insert({ shop_id: f.shop, operator_id: f.actors.operator, outcome: 'written_off', authority: 'management' }));
    await expectRefused(trx, s => s('problem_bin_registration_resolutions').insert({ shop_id: f.shop, operator_id: f.actors.operator, request: { action: 'write_off' }, result: { outcome: 'written_off' } }));
    await expectRefused(trx, s => s('receive_held_recovery_events').insert({ shop_id: f.shop, recorded_by: f.actors.operator, outcome: 'discarded' }));
    expect(await Promise.all(observed.map(t => trx(t).where({ shop_id: f.shop })))).toEqual(before);
    const [management] = await trx('problem_center_tasks').insert({ ...f.task, status: 'resolved', resolution_action: 'discard', resolved_by: f.actors.owner }).returning('problem_task_id');
    const [ordinary] = await trx('problem_center_tasks').insert({ ...f.task, status: 'investigating', resolution_action: 'find_replacement', resolved_by: f.actors.operator }).returning('problem_task_id');
    // The permitted decisions are visible to the same restricted session, with no other rows added.
    const visible = await trx('problem_center_tasks').where({ shop_id: f.shop }).orderBy('problem_task_id').select('problem_task_id', 'status', 'resolution_action', 'resolved_by');
    expect(visible.map(r => r.problem_task_id).sort()).toEqual([existing.problem_task_id, management.problem_task_id, ordinary.problem_task_id].sort());
    expect(visible.find(r => r.problem_task_id === management.problem_task_id)).toMatchObject({ status: 'resolved', resolution_action: 'discard', resolved_by: f.actors.owner });
    expect(visible.find(r => r.problem_task_id === ordinary.problem_task_id)).toMatchObject({ status: 'investigating', resolution_action: 'find_replacement', resolved_by: f.actors.operator });
    for (const t of observed.filter(t => t !== 'problem_center_tasks')) expect(await trx(t).where({ shop_id: f.shop })).toEqual(before[observed.indexOf(t)]);
    // Tenant isolation control: under a foreign tenant context the same session sees none of these rows.
    await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(f.shop + 1_000_000)]);
    expect(await trx('problem_center_tasks').where({ shop_id: f.shop })).toEqual([]);
    expect(await trx('variants').where({ shop_id: f.shop })).toEqual([]);
  });
});

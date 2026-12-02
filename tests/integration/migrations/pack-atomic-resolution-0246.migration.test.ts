/**
 * SF-PACK-POSTGRESQL-CERTIFICATION-001 — migration 0246 integrity on a
 * disposable synchroflow_test_* database (migration role, rolled back).
 *
 *  M0 head carries every 0246 object, RLS forced, sf_app SELECT + INSERT only.
 *  M1 DOWN → UP round-trips with no 0246 evidence; every function 0246 patches
 *     in place (0236/0243/0244) returns byte-identical to head; nothing leaks.
 *  M2 DOWN refuses while 0246 evidence exists, leaving 0246 in place.
 *
 * Run alone on a fresh database so no committed 0246 evidence precedes M1.
 * 0247 (RC1330) is forward-only and independent of 0246; it stays in place.
 */
import knexLib, { Knex } from 'knex';
import * as migration0246 from '../../../apps/backend/migrations/20261205130000_0246_pack_atomic_resolution';

jest.setTimeout(180_000);

let admin: Knex;
const SENTINEL = new Error('__rollback__');
beforeAll(() => {
  if (!/^synchroflow_test_[A-Za-z0-9_]+$/.test(process.env.PGDATABASE ?? '')) throw new Error('not a disposable DB');
  admin = knexLib({ client: 'pg', pool: { min: 0, max: 2 }, connection: { host: process.env.PGHOST, port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD, database: process.env.PGDATABASE } });
});
afterAll(async () => { if (admin) await admin.destroy(); });

const rolledBack = (body: (trx: Knex.Transaction) => Promise<void>) =>
  admin.transaction(async (trx) => { await body(trx); throw SENTINEL; }).catch((e) => { if (e !== SENTINEL) throw e; });

const TABLES = ['pack_order_resolution_events', 'pack_defect_unit_evidence', 'pack_replacement_acquisitions', 'pack_replacement_acquisition_units'];
const OWN_FUNCTIONS = [
  'guard_pack_order_resolution_event()', 'require_pack_atomic_resolution_commit()', 'guard_pack_defect_unit_evidence()',
  'public.validate_pack_outbound_disposition(public.problem_bin_registration_resolutions)',
  'public.validate_pack_outbound_cancelled_recovery(public.problem_bin_registration_resolutions)',
  'public.require_pack_outbound_disposition_commit()', 'public.require_pack_outbound_cancelled_commit()',
  'public.require_pack_residual_resolution_commit()', 'public.guard_pack_owned_source_clearance()',
  'public.guard_pack_owned_task_clearance()', 'public.pack_resumption_epoch_ready(uuid,uuid)',
  'public.guard_pack_replacement_acquisition()', 'public.guard_pack_replacement_unit()',
];
// Pre-existing functions 0246 extends in place by exact anchor.
const PATCHED = [
  'public.guard_pack_exception_cycle_request()', 'public.require_pack_exception_creation_evidence()',
  'public.guard_pack_verification_epoch()', 'public.guard_pack_outbound_registration_resolution()',
  'public.validate_problem_bin_registration()', 'public.guard_problem_bin_unit_custody()',
];

async function state(trx: Knex.Transaction) {
  const tables = await trx.raw(`SELECT c.relname, c.relrowsecurity AND c.relforcerowsecurity AS forced
    FROM pg_class c WHERE c.relname = ANY(?) ORDER BY c.relname`, [TABLES]);
  const grants = await trx.raw(`SELECT table_name, array_agg(DISTINCT privilege_type::text ORDER BY privilege_type::text) AS p
    FROM information_schema.role_table_grants WHERE grantee = 'sf_app' AND table_name = ANY(?) GROUP BY table_name ORDER BY table_name`, [TABLES]);
  const own: Record<string, boolean> = {};
  for (const f of OWN_FUNCTIONS) own[f] = (await trx.raw('SELECT to_regprocedure(?) IS NOT NULL AS ok', [f])).rows[0].ok;
  const patched: Record<string, string> = {};
  for (const f of PATCHED) patched[f] = (await trx.raw('SELECT pg_get_functiondef(to_regprocedure(?)) AS d', [f])).rows[0].d;
  const triggers = (await trx.raw(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname = ANY(?) ORDER BY tgname`, [[
    'pack_atomic_resolution_commit_guard', 'pack_outbound_disposition_commit_guard', 'pack_outbound_cancelled_commit_guard',
    'pack_residual_resolution_commit_guard', 'pack_owned_source_clearance_guard', 'pack_owned_task_clearance_guard',
    'pack_replacement_acquisition_guard', 'pack_replacement_unit_guard', 'pack_defect_unit_evidence_guard',
    'pack_order_resolution_event_guard']])).rows.map((r: any) => r.tgname);
  return { tables: tables.rows, grants: grants.rows, own, patched, triggers };
}

let head: Awaited<ReturnType<typeof state>>;

it('M0: head carries every 0246 object; RLS forced; sf_app SELECT + INSERT only; no temporary refusal', async () => {
  await rolledBack(async (trx) => {
    head = await state(trx);
    expect(head.tables).toEqual(TABLES.slice().sort().map((relname) => ({ relname, forced: true })));
    expect(head.grants.map((g: any) => [g.table_name, g.p])).toEqual(TABLES.slice().sort().map((t) => [t, ['INSERT', 'SELECT']]));
    expect(Object.values(head.own).every(Boolean)).toBe(true);
    expect(head.triggers).toHaveLength(10);
    expect((await trx.raw("SELECT to_regprocedure('public.require_pack_replacement_certification()') AS f")).rows[0].f).toBeNull();
    const guard = (await trx.raw("SELECT pg_get_functiondef('require_pack_atomic_resolution_commit()'::regprocedure) AS d")).rows[0].d;
    expect(guard).not.toContain('PACK_ATOMIC_RESOLUTION_TERMINAL_INTEGRATION_REQUIRED');
    expect(head.patched['public.guard_pack_verification_epoch()']).toContain('pack_resumption_epoch_ready');
    expect(head.patched['public.require_pack_exception_creation_evidence()']).toContain("NEW.status = 'pending'");
  });
});

it('M1: DOWN → UP round-trips when no 0246 evidence exists; patched functions restored byte-identically', async () => {
  await rolledBack(async (trx) => {
    for (const t of TABLES) {
      expect(Number((await trx.raw(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n)).toBe(0);
    }
    await migration0246.down(trx);
    const down = await state(trx);
    expect(down.tables).toEqual([]);
    expect(Object.values(down.own).some(Boolean)).toBe(false);
    expect(down.triggers).toEqual([]);
    for (const f of PATCHED) {
      expect(down.patched[f]).not.toContain('pack_order_resolution_events');
      expect(down.patched[f]).not.toContain('pack_resumption_epoch_ready');
      expect(down.patched[f]).not.toContain('pack_outbound_cancelled');
    }
    await migration0246.up(trx);
    const up = await state(trx);
    expect(up).toEqual(head);
  });
});

it('M2: DOWN refuses while 0246 evidence exists, leaving 0246 in place', async () => {
  await rolledBack(async (trx) => {
    // Evidence row inside the rolled-back migration-role transaction only:
    // replication mode skips FK/trigger checks for this one insert, then is reset.
    await trx.raw("SET LOCAL session_replication_role = 'replica'");
    await trx('pack_order_resolution_events').insert({ shop_id: 2147483000, operation_id: '00000000-0000-4000-8000-000000000001',
      lasyncro_order_id: '00000000-0000-4000-8000-000000000002', pick_batch_id: '00000000-0000-4000-8000-000000000003',
      cycle_id: '00000000-0000-4000-8000-000000000004', actor_id: 2147483000, outcome: 'full', payload_fingerprint: 'a'.repeat(64),
      request: {}, result: {} });
    await trx.raw("SET LOCAL session_replication_role = 'origin'");
    await expect(trx.transaction((sp) => migration0246.down(sp))).rejects.toThrow('PACK_DEFECT_EVIDENCE_ROLLBACK_BLOCKED');
    expect(await state(trx)).toEqual(head);
  });
});

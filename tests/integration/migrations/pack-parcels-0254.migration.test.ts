/**
 * SF-SHIP-OPERATIONS-S1-001 — migration 0254 integrity on a disposable synchroflow_test_* database
 * (migration role; every down/up exercise is rolled back).
 *
 * Additive only: three new tables with forced RLS and narrowed sf_app grants; nothing pre-existing
 * (pack_scan_log, pack_order_sessions, label/shipment tables) changes; down removes exactly what up adds.
 */
import knexLib, { Knex } from 'knex';
import * as migration0254 from '../../../apps/backend/migrations/20261210120000_0254_pack_parcels';
// S3: 0255 depends on 0254 (parcel claims / measurements); it is rolled back first and restored last.
import * as migration0255 from '../../../apps/backend/migrations/20261211120000_0255_label_intelligence';
// S3 C02: 0256 adds packaging_profiles.is_default (updatable by sf_app); rolled back before 0255, restored last.
import * as migration0256 from '../../../apps/backend/migrations/20261212120000_0256_default_packaging';

import * as migration0257 from '../../../apps/backend/migrations/20261213120000_0257_carrier_interoperability';
import * as migration0258 from '../../../apps/backend/migrations/20261214120000_0258_shopify_shipping';
import * as migration0259 from '../../../apps/backend/migrations/20261215120000_0259_nshift_carrier';
import * as migration0260 from '../../../apps/backend/migrations/20261216120000_0260_carrier_test_bookings';
import * as migration0261 from '../../../apps/backend/migrations/20261217120000_0261_parcel_departures';
import * as migration0262 from '../../../apps/backend/migrations/20261218120000_0262_shipment_monitoring';
import * as migration0263 from '../../../apps/backend/migrations/20261219120000_0263_returns_expected_parcel';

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

const TABLES = ['pack_parcel_contents', 'pack_parcels', 'packaging_profiles'];
const FUNCTIONS = ['guard_pack_parcels()', 'guard_pack_parcel_contents()'];
// Pre-existing objects S1 must not alter.
const UNCHANGED = ['pack_scan_log', 'pack_order_sessions', 'order_shipment_tracking', 'carrier_label_purchase_attempts', 'order_warehouse_status'];

async function state(trx: Knex.Transaction) {
  const tables = (await trx.raw(`SELECT c.relname, c.relrowsecurity AND c.relforcerowsecurity AS forced
    FROM pg_class c WHERE c.relname = ANY(?) AND c.relkind = 'r' ORDER BY c.relname`, [TABLES])).rows;
  const grants = (await trx.raw(`SELECT table_name, array_agg(DISTINCT privilege_type::text ORDER BY privilege_type::text) AS p
    FROM information_schema.role_table_grants WHERE grantee = 'sf_app' AND table_name = ANY(?) GROUP BY table_name ORDER BY table_name`, [TABLES])).rows;
  const columnUpdates = (await trx.raw(`SELECT table_name, array_agg(column_name::text ORDER BY column_name::text) AS cols
    FROM information_schema.column_privileges WHERE grantee = 'sf_app' AND privilege_type = 'UPDATE' AND table_name = ANY(?)
    GROUP BY table_name ORDER BY table_name`, [TABLES])).rows;
  const functions: Record<string, boolean> = {};
  for (const f of FUNCTIONS) functions[f] = (await trx.raw('SELECT to_regprocedure(?) IS NOT NULL AS ok', [f])).rows[0].ok;
  const unchanged = (await trx.raw(`SELECT c.relname,
      (SELECT md5(string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull, ',' ORDER BY a.attnum))
         FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS cols,
      (SELECT md5(COALESCE(string_agg(pg_get_constraintdef(k.oid), ',' ORDER BY k.conname), '')) FROM pg_constraint k WHERE k.conrelid = c.oid) AS cons,
      (SELECT md5(COALESCE(string_agg(t.tgname, ',' ORDER BY t.tgname), '')) FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal) AS trig,
      (SELECT md5(COALESCE(string_agg(i.indexrelid::regclass::text, ',' ORDER BY i.indexrelid::regclass::text), '')) FROM pg_index i WHERE i.indrelid = c.oid) AS idx,
      c.relacl::text AS acl
    FROM pg_class c WHERE c.relname = ANY(?) AND c.relkind = 'r' ORDER BY c.relname`, [UNCHANGED])).rows;
  return { tables, grants, columnUpdates, functions, unchanged };
}

let head: Awaited<ReturnType<typeof state>>;

it('M0: head carries every 0254 object; RLS forced; sf_app SELECT + INSERT and lifecycle-column UPDATE only', async () => {
  await rolledBack(async (trx) => {
    head = await state(trx);
    expect(head.tables).toEqual(TABLES.map((relname) => ({ relname, forced: true })));
    expect(head.grants.map((g: any) => [g.table_name, g.p])).toEqual([
      ['pack_parcel_contents', ['INSERT', 'SELECT']],
      ['pack_parcels', ['INSERT', 'SELECT']],
      ['packaging_profiles', ['INSERT', 'SELECT']],
    ]);
    expect(head.columnUpdates.map((g: any) => [g.table_name, g.cols])).toEqual([
      ['pack_parcels', ['closed_at', 'closed_by', 'closure_basis', 'packaging_profile_id', 'status']],
      ['packaging_profiles', ['active', 'cost_amount', 'cost_currency', 'height_mm', 'is_default', 'length_mm', 'max_load_g', 'name',
        'packaging_type', 'tare_weight_g', 'updated_at', 'width_mm']],
    ]);
    expect(head.functions).toEqual(Object.fromEntries(FUNCTIONS.map((f) => [f, true])));
    expect(head.unchanged.map((r: any) => r.relname)).toEqual([...UNCHANGED].sort());
  });
});

it('M1: down removes exactly the 0254 objects and leaves every pre-existing table unchanged; up restores head', async () => {
  await rolledBack(async (trx) => {
    // 0255 down refuses while parcel-scoped purchases exist (other suites in this DB create them). Inside this
    // rolled-back transaction only, remove them with triggers/FKs suspended so the schema round-trip can run.
    await trx.raw(`SET LOCAL session_replication_role = replica`);
    await trx.raw(`DELETE FROM carrier_label_attempt_parcels; DELETE FROM carrier_label_purchase_attempts WHERE label_scope = 'parcel'`);
    await trx.raw(`SET LOCAL session_replication_role = origin`);
    await migration0263.down(trx);
    await migration0262.down(trx);
    await migration0261.down(trx);
    await migration0260.down(trx);
    await migration0259.down(trx);
    await migration0258.down(trx);
    await migration0257.down(trx);
    await migration0256.down(trx);
    await migration0255.down(trx);
    const pre = await state(trx);
    await migration0254.down(trx);
    const down = await state(trx);
    expect({ tables: down.tables, grants: down.grants, functions: down.functions })
      .toEqual({ tables: [], grants: [], functions: Object.fromEntries(FUNCTIONS.map((f) => [f, false])) });
    expect(down.unchanged).toEqual(pre.unchanged);
    await migration0254.up(trx);
    expect(await state(trx)).toEqual(pre);
    await migration0255.up(trx);
    await migration0256.up(trx);
    await migration0257.up(trx);
    await migration0258.up(trx);
    await migration0259.up(trx);
    await migration0260.up(trx);
    await migration0261.up(trx);
    await migration0262.up(trx);
    await migration0263.up(trx);
    expect(await state(trx)).toEqual(head);
  });
});

// Current-head structural checks preserve the historical prefix; they do not prove bounded 0238 shippability.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import db,{withTenant,systemQuery} from '@lasyncro/backend-core/db.js';
import * as migration from '../../../apps/backend/migrations/20261126190000_0236_problem_bin_registration';
import * as cohortMigration from '../../../apps/backend/migrations/20261127120000_0238_problem_bin_registration_cohort';
import * as aggregateMigration from '../../../apps/backend/migrations/20261126200000_0237_problem_bin_aggregate_custody';
beforeAll(()=>{expect(process.env.SYNCHROFLOW_DISPOSABLE_TEST_DB).toBe('1');expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_/);});
afterAll(()=>db.destroy());
test('historical 0236 through 0238 prefix and checksums survive successors with forced RLS and immutable receipts',async()=>{
 const result=await systemQuery(db.raw(`SELECT c.relname,c.relforcerowsecurity FROM pg_class c WHERE c.oid IN ('problem_center_access_grants'::regclass,'problem_bin_registration_operations'::regclass,'problem_bin_registration_resolutions'::regclass)`));expect(result.rows).toHaveLength(3);expect(result.rows.every((r:any)=>r.relforcerowsecurity)).toBe(true);
 const grants=await systemQuery(db.raw(`SELECT table_name,privilege_type FROM information_schema.role_table_grants WHERE grantee='sf_app' AND table_name IN ('problem_bin_registration_operations','problem_bin_registration_resolutions')`));expect(grants.rows.every((r:any)=>['SELECT','INSERT'].includes(r.privilege_type))).toBe(true);expect(grants.rows).toHaveLength(4);
 const order:string[]=await systemQuery(db('knex_migrations').orderBy('id').pluck('name'));
 const boundary=order.indexOf('20261127120000_0238_problem_bin_registration_cohort.js');
 expect(boundary).toBe(230);expect(order.slice(boundary-2,boundary+1)).toEqual(['20261126190000_0236_problem_bin_registration.js','20261126200000_0237_problem_bin_aggregate_custody.js','20261127120000_0238_problem_bin_registration_cohort.js']);
 expect(order.slice(boundary+1)).toEqual(['20261128120000_0239_shopify_recount_correction_sync.js','20261129120000_0240_problem_bin_registration_sql_guards.js']);
 const sums:{name:string;checksum:string}[]=await systemQuery(db('migration_checksums').select('name','checksum').orderBy('name'));
 expect(sums.map(r=>r.name)).toEqual([...order].sort());
 for(const row of sums)expect(createHash('sha256').update(readFileSync(resolve('apps/backend/dist/migrations',row.name))).digest('hex')).toBe(row.checksum);
 // Historical absence of successors/schema at 0238 needs accepted bounded evidence, never inferred from this head.

 await expect(migration.down(db)).rejects.toThrow('PROBLEM_BIN_REGISTRATION_FORWARD_ONLY');
});

test('bounded 0237 has forced-RLS guarded balances, invoker-only history and safe reverse refusal',async()=>{
 const r=await systemQuery(db.raw(`SELECT relforcerowsecurity FROM pg_class WHERE oid='problem_bin_registration_balances'::regclass`));expect(r.rows).toEqual([{relforcerowsecurity:true}]);
 const grants=await systemQuery(db.raw(`SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee='sf_app' AND table_name='problem_bin_registration_balances' ORDER BY privilege_type`));expect(grants.rows.map((r:any)=>r.privilege_type)).toEqual(['INSERT','SELECT','UPDATE']);
 const view=await systemQuery(db.raw(`SELECT reloptions FROM pg_class WHERE oid='problem_bin_aggregate_registration_legs'::regclass`));expect(view.rows[0].reloptions).toEqual(expect.arrayContaining(['security_invoker=true','security_barrier=true']));
 const triggers=await systemQuery(db.raw(`SELECT tgname FROM pg_trigger WHERE tgrelid IN ('problem_bin_registration_operations'::regclass,'problem_bin_registration_balances'::regclass) AND NOT tgisinternal`));expect(triggers.rows.map((r:any)=>r.tgname)).toEqual(expect.arrayContaining(['problem_bin_registration_operations_immutable','problem_bin_registration_operations_validate','problem_bin_aggregate_registration_validate','problem_bin_aggregate_balance_initialize','problem_bin_registration_balance_guard']));
 await expect(aggregateMigration.down(db)).rejects.toThrow('PROBLEM_BIN_AGGREGATE_CUSTODY_FORWARD_ONLY');
});

test('I2B schema separates exact uniqueness from aggregate version uniqueness and keeps receipts immutable',async()=>{
 const indexes=await systemQuery(db.raw(`SELECT indexname,indexdef FROM pg_indexes WHERE tablename='problem_bin_registration_resolutions'`));
 expect(indexes.rows.map((r:any)=>r.indexname)).toEqual(expect.arrayContaining(['problem_bin_exact_registration_settlement','problem_bin_aggregate_settlement_version']));
 expect(indexes.rows.find((r:any)=>r.indexname==='problem_bin_aggregate_settlement_version').indexdef).toContain('expected_version');
 const grants=await systemQuery(db.raw(`SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee='sf_app' AND table_name='problem_bin_registration_resolutions' ORDER BY privilege_type`));expect(grants.rows.map((r:any)=>r.privilege_type)).toEqual(['INSERT','SELECT']);
 const triggers=await systemQuery(db.raw(`SELECT tgname FROM pg_trigger WHERE tgrelid='problem_bin_registration_resolutions'::regclass AND NOT tgisinternal`));expect(triggers.rows.map((r:any)=>r.tgname)).toEqual(expect.arrayContaining(['problem_bin_registration_resolutions_immutable','problem_bin_registration_resolutions_validate','problem_bin_aggregate_settlement_validate','problem_bin_aggregate_balance_advance']));
});

test('I3A bounded 0238 adds forced-RLS immutable relational membership and whole-only settlement guards',async()=>{
 const t=await systemQuery(db.raw(`SELECT relforcerowsecurity FROM pg_class WHERE oid='problem_bin_registration_members'::regclass`));expect(t.rows).toEqual([{relforcerowsecurity:true}]);
 const grants=await systemQuery(db.raw(`SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee='sf_app' AND table_name='problem_bin_registration_members' ORDER BY privilege_type`));expect(grants.rows.map((r:any)=>r.privilege_type)).toEqual(['INSERT','SELECT']);
 const triggers=await systemQuery(db.raw(`SELECT tgname FROM pg_trigger WHERE tgrelid IN('problem_bin_registration_operations'::regclass,'problem_bin_registration_members'::regclass) AND NOT tgisinternal`));expect(triggers.rows.map((r:any)=>r.tgname)).toEqual(expect.arrayContaining(['problem_bin_registration_operations_immutable','problem_bin_cohort_registration_validate','problem_bin_cohort_registration_initialize','problem_bin_registration_members_immutable','problem_bin_registration_member_validate']));
 await expect(cohortMigration.down(db)).rejects.toThrow('PROBLEM_BIN_COHORT_FORWARD_ONLY');
});

test('I3B bounded 0238 preserves exact/aggregate validation and adds immutable receipt-owned whole-cohort settlement',async()=>{
 const triggers=await systemQuery(db.raw(`SELECT tgname FROM pg_trigger WHERE tgrelid='problem_bin_registration_resolutions'::regclass AND NOT tgisinternal`));
 expect(triggers.rows.map((r:any)=>r.tgname)).toEqual(expect.arrayContaining(['problem_bin_registration_resolutions_immutable','problem_bin_registration_resolutions_validate','problem_bin_aggregate_settlement_validate','problem_bin_aggregate_balance_advance','problem_bin_cohort_settlement_validate','problem_bin_cohort_settlement_advance']));
 const view=await systemQuery(db.raw(`SELECT reloptions FROM pg_class WHERE oid='problem_bin_cohort_custody_legs'::regclass`));expect(view.rows[0].reloptions).toEqual(expect.arrayContaining(['security_invoker=true','security_barrier=true']));
 const indexes=await systemQuery(db.raw(`SELECT indexname FROM pg_indexes WHERE tablename='problem_bin_registration_resolutions'`));expect(indexes.rows.map((r:any)=>r.indexname)).toEqual(expect.arrayContaining(['problem_bin_exact_registration_settlement','problem_bin_aggregate_settlement_version','problem_bin_cohort_settlement_version']));
 const grants=await systemQuery(db.raw(`SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee='sf_app' AND table_name='problem_bin_registration_resolutions' ORDER BY privilege_type`));expect(grants.rows.map((r:any)=>r.privilege_type)).toEqual(['INSERT','SELECT']);
});

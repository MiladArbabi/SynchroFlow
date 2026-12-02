import crypto from 'crypto';
import knexLib, { type Knex } from 'knex';
import * as migration from '../../../apps/backend/migrations/20261125190000_0235_free_stow_operations';
describe('DB-free migration SQL rendering', () => {
 async function renderedUp() {
  const compiler = knexLib({ client: 'pg' });
  const statements: { sql: string; bindings: readonly unknown[] }[] = [];
  try {
   // Capture the execution boundary; use the real Knex PostgreSQL renderer.
   await migration.up({ raw: async (sql: string) => {
    statements.push(compiler.raw(sql).toSQL().toNative());
   } } as unknown as Knex);
   expect(statements).toHaveLength(1);
   return statements[0];
  } finally { await compiler.destroy(); }
 }
 test('UP renders no phantom PostgreSQL parameters for JSONB existence', async () => {
  const rendered = await renderedUp();
  expect(rendered.bindings).toEqual([]);
  expect(rendered.sql).not.toMatch(/\$[0-9]+/);
  expect(rendered.sql).toContain("jsonb_exists(request, 'operation_id')");
  expect(rendered.sql).toContain("jsonb_exists(result, 'operation_id')");
 });
 test('both identity checks retain existence, non-null extraction and UUID equality', async () => {
  const { sql } = await renderedUp();
  for (const column of ['request', 'result']) {
   expect(sql).toContain(`CHECK (jsonb_exists(${column}, 'operation_id') AND ${column}->>'operation_id' IS NOT NULL AND ${column}->>'operation_id' = operation_id::text)`);
  }
 });
});

describe('disposable database migration proof', () => {
let db: typeof import('@lasyncro/backend-core/db.js').default;
let withTenant: typeof import('@lasyncro/backend-core/db.js').withTenant;
let systemTransaction: typeof import('@lasyncro/backend-core/db.js').systemTransaction;
let setTenantContext: typeof import('@lasyncro/backend-core/db.js').setTenantContext;
let createTenantShop: typeof import('@lasyncro/backend-core/services/pre-tenant.service.js').createTenantShop;
jest.setTimeout(180000); // Existing real-route fixture budget; overlap barriers fail independently.
// Authored only: migration rehearsal and restricted-role proof remain deferred.
let admin: Knex;
const rollback = new Error('ROLLBACK_MIGRATION_PROBE');
beforeAll(async () => {
 expect(process.env.SYNCHROFLOW_DISPOSABLE_TEST_DB).toBe('1');expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
 ({ default: db, withTenant, systemTransaction, setTenantContext } = await import('@lasyncro/backend-core/db.js'));
 ({ createTenantShop } = await import('@lasyncro/backend-core/services/pre-tenant.service.js'));
 admin=knexLib({client:'pg',connection:{host:process.env.PGHOST,port:Number(process.env.PGPORT),database:process.env.PGDATABASE,user:process.env.PGMIGRATION_USER,password:process.env.PGMIGRATION_PASSWORD}});
});
afterAll(async()=>{await admin?.destroy();await db?.destroy();});
test('bounded target UP/DOWN on an isolated predecessor schema, always rolled back',async()=>{
 const schema=`rc02_${crypto.randomBytes(8).toString('hex')}`;
 await expect(admin.transaction(async trx=>{
  await trx.raw('CREATE SCHEMA ??',[schema]);await trx.raw('SET LOCAL search_path TO ??',[schema]);
  await trx.raw('CREATE TABLE shops (id integer PRIMARY KEY)');
  await migration.up(trx);expect(await trx.schema.hasTable('free_stow_operations')).toBe(true);
  const flags=await trx.raw('SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = ?::regclass',[`${schema}.free_stow_operations`]);
  expect(flags.rows[0]).toEqual({relrowsecurity:true,relforcerowsecurity:true});
  await migration.down(trx);expect(await trx.schema.hasTable('free_stow_operations')).toBe(false);
  await migration.up(trx);expect(await trx.schema.hasTable('free_stow_operations')).toBe(true);
  throw rollback;
 })).rejects.toBe(rollback);
 expect((await admin.raw('SELECT to_regnamespace(?) AS schema',[schema])).rows[0].schema).toBeNull();
});
test('head receipts are tenant isolated and immutable for the actual restricted runtime role',async()=>{
 const shop=await systemTransaction(async trx=>{const id=await createTenantShop(trx,`rc02-rls-${crypto.randomBytes(6).toString('hex')}`);await setTenantContext(trx,id);return id;});
 const other=await systemTransaction(trx=>createTenantShop(trx,`rc02-other-${crypto.randomBytes(6).toString('hex')}`));
 const id=crypto.randomUUID();const row={shop_id:shop,operation_id:id,operator_id:1,request:{operation_id:id},result:{operation_id:id}};
 await withTenant(shop,async trx=>{
  const role=await trx.raw('SELECT current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user');
  expect(role.rows[0]).toEqual({current_user:'sf_app',rolsuper:false,rolbypassrls:false});
  // Each savepoint proves a missing, JSON-null or mismatched identity cannot
  // exploit PostgreSQL CHECK's acceptance of SQL NULL on either JSON column.
  for (const column of ['request', 'result'] as const) {
   for (const invalid of [{}, {operation_id:null}, {operation_id:crypto.randomUUID()}]) {
    await expect(trx.transaction(sp=>sp('free_stow_operations').insert({...row,[column]:invalid}))).rejects.toThrow(/check constraint/);
   }
  }
  await trx('free_stow_operations').insert(row);
  for(const op of ['update','delete'] as const)await expect(trx.transaction(sp=>op==='update'?sp('free_stow_operations').where({shop_id:shop,operation_id:id}).update({operator_id:2}):sp('free_stow_operations').where({shop_id:shop,operation_id:id}).delete())).rejects.toThrow(/permission denied|IMMUTABLE/);
  await expect(trx.transaction(sp=>sp('free_stow_operations').insert({...row,shop_id:other,operation_id:crypto.randomUUID()}))).rejects.toThrow(/row-level security|check constraint/);
 });
 expect(await withTenant(other,trx=>trx('free_stow_operations').where({operation_id:id}))).toEqual([]);
 expect((await withTenant(shop,trx=>trx('free_stow_operations').where({operation_id:id})))).toHaveLength(1);
});

});

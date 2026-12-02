// tests/integration/migrations/shopify-recount-correction-sync-0239.migration.test.ts
//
// SF-SCAN-ACT-01 RC04-A — migration 0239 schema contract. AUTHORED, NOT
// EXECUTED in RC04-A: migrations are applied only by scripts/with-test-db.js
// on a disposable database, never the shared development database.
//
// REQUIRED RED (before 0239): the table and discovery function do not exist.
import db, { systemTransaction } from '@lasyncro/backend-core/db.js';

const sql = (text: string): Promise<{ rows: any[] }> => systemTransaction((trx: any) => trx.raw(text)) as Promise<{ rows: any[] }>;

afterAll(async () => { await db.destroy?.(); });

describe('0239 shopify_recount_correction_syncs', () => {
  it('exists with forced row-level security', async () => {
    const result = await sql(`
      SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
        FROM pg_class c WHERE c.relname = 'shopify_recount_correction_syncs'`);
    expect(result.rows[0]).toEqual({ enabled: true, forced: true });
  });

  it('application role may read, insert and update but never delete', async () => {
    const result = await sql(`
      SELECT privilege_type FROM information_schema.role_table_grants
       WHERE table_name = 'shopify_recount_correction_syncs' AND grantee = 'sf_app' ORDER BY privilege_type`);
    expect(result.rows.map((r: any) => r.privilege_type)).toEqual(['INSERT', 'SELECT', 'UPDATE']);
  });

  it('enforces identity, initial status, held reason and non-zero delta constraints', async () => {
    const result = await sql(`
      SELECT conname FROM pg_constraint
       WHERE conrelid = 'shopify_recount_correction_syncs'::regclass ORDER BY conname`);
    const names = result.rows.map((r: any) => r.conname);
    for (const name of [
      'shopify_recount_correction_syncs_line_unique',
      'shopify_recount_correction_syncs_key_unique',
      'shopify_recount_correction_syncs_delta_nonzero',
      'shopify_recount_correction_syncs_status',
      'shopify_recount_correction_syncs_baseline_required',
      'shopify_recount_correction_syncs_held_reason',
      'shopify_recount_correction_syncs_dispatch_shape',
    ]) expect(names).toContain(name);
  });

  it('installs the enforcement and no-delete triggers and the discovery function', async () => {
    const triggers = await sql(`
      SELECT tgname FROM pg_trigger WHERE tgrelid = 'shopify_recount_correction_syncs'::regclass AND NOT tgisinternal ORDER BY tgname`);
    expect(triggers.rows.map((r: any) => r.tgname)).toEqual([
      'shopify_recount_correction_syncs_enforce',
      'shopify_recount_correction_syncs_no_delete',
    ]);
    const fn = await sql(`
      SELECT p.prosecdef AS definer FROM pg_proc p WHERE p.proname = 'list_shopify_recount_correction_sync_tenants'`);
    expect(fn.rows[0]).toEqual({ definer: true });
  });
});

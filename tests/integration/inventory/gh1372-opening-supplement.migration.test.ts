/**
 * GH-1372 — migration rollback safety for the opening-recovery schema.
 *
 * 0272 opening_inventory_supplements      supplement lineage + bin uniqueness
 * 0273 opening_cohort_supersession        immutable receipts + unit guard
 * 0274 opening_supplement_identity_capture sealed scan capture + unit guard
 *
 * Schema and database invariants only: no Shopify client, controller or UI.
 * Both rollbacks must fail CLOSED while the evidence they would discard still
 * exists, and must succeed on a clean database so the branch stays reversible.
 */
import crypto from 'crypto';

import knexFactory, { type Knex } from 'knex';

import {
  setTenantContext,
  systemTransaction,
  withTenant,
} from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';

import { down as down0272 } from
  '../../../apps/backend/migrations/20261228120000_0272_opening_inventory_supplements';
import { down as down0273 } from
  '../../../apps/backend/migrations/20261229120000_0273_opening_cohort_supersession';
import { down as down0274 } from
  '../../../apps/backend/migrations/20261230120000_0274_opening_supplement_identity_capture';

jest.setTimeout(60000);

const RECEIPTS = 'opening_cohort_supersession_receipts';
const CAPTURES = 'opening_supplement_identity_captures';
const SCANS = 'opening_supplement_identity_scans';

/**
 * `down()` runs as the MIGRATION role, never as the runtime role: that is the
 * only way to exercise the real rollback path, and the only role that may lift
 * FORCE row-level security so a guard can see every tenant's evidence.
 */
let migrationDb: Knex;

beforeAll(() => {
  expect(String(process.env.PGDATABASE)).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  const role = String(process.env.PGMIGRATION_USER ?? '');
  if (!role || role === 'sf_app') {
    throw new Error('GH1372_MIGRATION_ROLE_REQUIRED');
  }
  migrationDb = knexFactory({
    client: 'pg',
    connection: {
      host: process.env.PGHOST,
      port: Number(process.env.PGPORT),
      database: process.env.PGDATABASE,
      user: role,
      password: String(process.env.PGMIGRATION_PASSWORD ?? ''),
      connectionTimeoutMillis: 5_000,
    },
    pool: { min: 0, max: 1 },
  });
});

afterAll(async () => {
  if (migrationDb) await migrationDb.destroy();
});

/** Apply a rollback exactly as the runner does, then discard it. */
async function attemptRollback(
  down: (knex: Knex) => Promise<void>
): Promise<void> {
  await migrationDb.transaction(async (trx) => {
    await down(trx);
    // Never leave a rollback applied to the shared per-run database.
    throw new Error('GH1372_ROLLBACK_PROBE_ROLLED_BACK');
  });
}

async function fixtureShop(prefix: string): Promise<number> {
  return systemTransaction(async (trx) => {
    const shopId = await createTenantShop(trx, `${prefix}-${crypto.randomUUID().slice(0, 8)}`);
    await setTenantContext(trx, shopId);
    return shopId;
  });
}

/** inventory_recount_tasks.created_by is a real FK; these suites need one owner. */
async function fixtureOwner(shopId: number): Promise<number> {
  return withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({
      shop_id: shopId,
      email: `gh1372-m-${crypto.randomUUID().slice(0, 8)}@example.com`,
      password_hash: 'test-hash',
      role: 'owner',
    }).returning('id');
    const userId = Number((row as any).id ?? row);
    await trx('shop_memberships').insert({
      shop_id: shopId, user_id: userId, role: 'owner', revoked_at: null,
    });
    return userId;
  });
}

async function columnExists(table: string, column: string): Promise<boolean> {
  const rows = await systemTransaction((trx) => trx.raw(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ? AND column_name = ?`,
    [table, column]
  ));
  return rows.rows.length === 1;
}

async function tableExists(table: string): Promise<boolean> {
  const rows = await systemTransaction((trx) => trx.raw(
    `SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = ?`,
    [table]
  ));
  return rows.rows.length === 1;
}

describe('GH-1372 migration 0272 — opening supplement lineage', () => {
  it('GH1372-M0272-01 the applied schema carries the supplement lineage it owns', async () => {
    expect(await columnExists('inventory_recount_tasks', 'supplements_task_id')).toBe(true);
    expect(await columnExists('shop_wms_settings', 'opening_inventory_scope_revised_at')).toBe(true);

    const indexes = await systemTransaction((trx) => trx.raw(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'inventory_recount_tasks'`
    ));
    const names = indexes.rows.map((row: any) => String(row.indexname));
    expect(names).toEqual(expect.arrayContaining([
      'inventory_recount_tasks_supplements_once',
      'inventory_recount_tasks_opening_bin_original_unique',
      'inventory_recount_tasks_opening_bin_open_unique',
    ]));
    // The pre-0272 one-task-per-bin index must be gone, or a supplement could
    // never be created at all.
    expect(names).not.toContain('inventory_recount_tasks_opening_bin_unique');
  });

  it('GH1372-M0272-02 rollback is refused while supplement lineage exists', async () => {
    const shopId = await fixtureShop('gh1372-m272');
    const ownerId = await fixtureOwner(shopId);
    const warehouseId = crypto.randomUUID();
    const rootCode = `WH-${shopId}-ROOT`;

    await withTenant(shopId, async (trx) => {
      await trx('warehouses').insert({
        warehouse_id: warehouseId, shop_id: shopId, name: 'M0272 warehouse',
        root_location_code: rootCode, is_default: true, active: true,
        external_location_id: `${shopId}0001`,
      });
      await trx('warehouse_locations').insert([
        { shop_id: shopId, warehouse_id: warehouseId, location_code: rootCode,
          type: 'warehouse', parent_location_code: null, active: true, zone_type: null },
        { shop_id: shopId, warehouse_id: warehouseId, location_code: 'M-1', type: 'bin',
          parent_location_code: rootCode, active: true, zone_type: 'pick' },
      ]);
      const original = await trx('inventory_recount_tasks').insert({
        shop_id: shopId, warehouse_id: warehouseId, label: `CNT-${shopId}-M1`,
        scope: 'location', scope_location_code: 'M-1', purpose: 'opening_inventory',
        status: 'committed', blind: true, created_by: ownerId, committed_at: new Date(),
      }).returning('recount_task_id');
      await trx('inventory_recount_tasks').insert({
        shop_id: shopId, warehouse_id: warehouseId, label: `CNT-${shopId}-M2`,
        scope: 'location', scope_location_code: 'M-1', purpose: 'opening_inventory',
        status: 'dispatched', blind: true, created_by: ownerId,
        supplements_task_id: (original[0] as any).recount_task_id ?? original[0],
      });
    });

    await expect(attemptRollback(down0272))
      .rejects.toThrow(/MIGRATION_0272_DOWN_BLOCKED/);

    // Refused, and nothing was dropped on the way to refusing.
    expect(await columnExists('inventory_recount_tasks', 'supplements_task_id')).toBe(true);
    expect(await columnExists('shop_wms_settings', 'opening_inventory_scope_revised_at')).toBe(true);
  });
});

describe('GH-1372 migration 0273 — whole-cohort supersession', () => {
  it('GH1372-M0273-01 the receipt table is tenant-fenced and append-only to sf_app', async () => {
    expect(await tableExists(RECEIPTS)).toBe(true);

    const rls = await systemTransaction((trx) => trx.raw(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE oid = 'public.${RECEIPTS}'::regclass`
    ));
    expect(rls.rows[0]).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });

    const grants = await systemTransaction((trx) => trx.raw(
      `SELECT privilege_type FROM information_schema.role_table_grants
        WHERE table_schema = 'public' AND table_name = ? AND grantee = 'sf_app'`,
      [RECEIPTS]
    ));
    const privileges = grants.rows.map((row: any) => String(row.privilege_type)).sort();
    expect(privileges).toEqual(['INSERT', 'SELECT']);

    const fence = await systemTransaction((trx) => trx.raw(
      `SELECT tgname FROM pg_trigger
        WHERE tgrelid = 'public.${RECEIPTS}'::regclass AND NOT tgisinternal`
    ));
    const triggers = fence.rows.map((row: any) => String(row.tgname));
    expect(triggers).toEqual(expect.arrayContaining([
      'privacy_erased_shop_write_fence',
      'opening_cohort_receipt_immutable_trg',
    ]));

    const unitGuard = await systemTransaction((trx) => trx.raw(
      `SELECT tgname FROM pg_trigger
        WHERE tgrelid = 'public.inventory_units'::regclass AND NOT tgisinternal`
    ));
    expect(unitGuard.rows.map((row: any) => String(row.tgname)))
      .toContain('opening_cohort_supersession_guard_trg');
  });

  it('GH1372-M0273-02 a unit cannot reach the superseded state without a receipt', async () => {
    const shopId = await fixtureShop('gh1372-m273');
    const ownerId = await fixtureOwner(shopId);
    const warehouseId = crypto.randomUUID();
    const rootCode = `WH-${shopId}-ROOT`;
    const productId = crypto.randomUUID();
    const variantId = crypto.randomUUID();

    await withTenant(shopId, async (trx) => {
      await trx('warehouses').insert({
        warehouse_id: warehouseId, shop_id: shopId, name: 'M0273 warehouse',
        root_location_code: rootCode, is_default: true, active: true,
        external_location_id: `${shopId}0002`,
      });
      await trx('warehouse_locations').insert([
        { shop_id: shopId, warehouse_id: warehouseId, location_code: rootCode,
          type: 'warehouse', parent_location_code: null, active: true, zone_type: null },
        { shop_id: shopId, warehouse_id: warehouseId, location_code: 'N-1', type: 'bin',
          parent_location_code: rootCode, active: true, zone_type: 'pick' },
      ]);
      await trx('products').insert({
        lasyncro_product_id: productId, shop_id: shopId, title: 'M0273 product',
        status: 'active', product_type: 'physical',
      });
      await trx('variants').insert({
        lasyncro_variant_id: variantId, lasyncro_product_id: productId, shop_id: shopId,
        sku: `M0273-${variantId.slice(0, 8)}`, title: 'M0273 variant',
        unit_cost: '1.00', status: 'active',
      });
      const task = await trx('inventory_recount_tasks').insert({
        shop_id: shopId, warehouse_id: warehouseId, label: `CNT-${shopId}-N1`,
        scope: 'location', scope_location_code: 'N-1', purpose: 'opening_inventory',
        status: 'committed', blind: true, created_by: ownerId, committed_at: new Date(),
      }).returning('recount_task_id');
      const taskId = (task[0] as any).recount_task_id ?? task[0];
      const line = await trx('inventory_recount_lines').insert({
        shop_id: shopId, recount_task_id: taskId, lasyncro_variant_id: variantId,
        location_code: 'N-1', expected_quantity: 0, counted_quantity: 1,
      }).returning('recount_line_id');
      const lineId = (line[0] as any).recount_line_id ?? line[0];
      await trx('inventory_units').insert({
        lasyncro_unit_id: `LSU-M273-${shopId}`, shop_id: shopId,
        lasyncro_variant_id: variantId, recount_line_id: lineId,
        receive_job_line_id: null, receive_sequence: 1,
        source: 'opening_inventory_reconcile', status: 'stowed',
        current_location_code: 'N-1', reprint_count: 0, received_at: new Date(),
      });
    });

    // No receipt names this unit: the database refuses the retirement outright.
    await expect(withTenant(shopId, (trx) => trx('inventory_units')
      .where({ shop_id: shopId, lasyncro_variant_id: variantId })
      .update({ status: 'opening_superseded', current_location_code: null })))
      .rejects.toThrow(/OPENING_COHORT_RECEIPT_REQUIRED/);

    const unchanged = await withTenant(shopId, (trx) => trx('inventory_units')
      .where({ shop_id: shopId, lasyncro_variant_id: variantId })
      .first('status', 'current_location_code'));
    expect(unchanged).toMatchObject({ status: 'stowed', current_location_code: 'N-1' });
  });

  it('GH1372-M0273-03 rollback is refused while a supersession receipt exists', async () => {
    const shopId = await fixtureShop('gh1372-m273-down');

    await withTenant(shopId, (trx) => trx(RECEIPTS).insert({
      shop_id: shopId,
      receipt_id: crypto.randomUUID(),
      recount_line_id: crypto.randomUUID(),
      recount_task_id: crypto.randomUUID(),
      supplements_task_id: crypto.randomUUID(),
      lasyncro_variant_id: crypto.randomUUID(),
      location_code: 'D-1',
      operator_id: 1,
      original_quantity: 3,
      counted_quantity: 1,
      cohort_unit_ids: [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()],
      origin_line_ids: [crypto.randomUUID()],
      cohort_fingerprint: 'fingerprint',
      stock_version: new Date(),
    }));

    await expect(attemptRollback(down0273))
      .rejects.toThrow(/MIGRATION_0273_DOWN_BLOCKED/);

    expect(await tableExists(RECEIPTS)).toBe(true);
    const guard = await systemTransaction((trx) => trx.raw(
      `SELECT tgname FROM pg_trigger
        WHERE tgrelid = 'public.inventory_units'::regclass AND NOT tgisinternal`
    ));
    expect(guard.rows.map((row: any) => String(row.tgname)))
      .toContain('opening_cohort_supersession_guard_trg');
  });

  it('GH1372-M0273-04 an immutable receipt refuses UPDATE and DELETE (grant, then trigger)', async () => {
    const shopId = await fixtureShop('gh1372-m273-immutable');
    const receiptId = crypto.randomUUID();

    await withTenant(shopId, (trx) => trx(RECEIPTS).insert({
      shop_id: shopId,
      receipt_id: receiptId,
      recount_line_id: crypto.randomUUID(),
      recount_task_id: crypto.randomUUID(),
      supplements_task_id: crypto.randomUUID(),
      lasyncro_variant_id: crypto.randomUUID(),
      location_code: 'I-1',
      operator_id: 1,
      original_quantity: 2,
      counted_quantity: 0,
      cohort_unit_ids: [crypto.randomUUID(), crypto.randomUUID()],
      origin_line_ids: [crypto.randomUUID()],
      cohort_fingerprint: 'fingerprint',
      stock_version: new Date(),
    }));

    await expect(withTenant(shopId, (trx) => trx(RECEIPTS)
      .where({ shop_id: shopId, receipt_id: receiptId })
      .update({ counted_quantity: 1 })))
      .rejects.toThrow(/OPENING_COHORT_RECEIPT_IMMUTABLE|permission denied/);

    await expect(withTenant(shopId, (trx) => trx(RECEIPTS)
      .where({ shop_id: shopId, receipt_id: receiptId }).del()))
      .rejects.toThrow(/OPENING_COHORT_RECEIPT_IMMUTABLE|permission denied/);

    // The trigger is the second fence: it fires for a role that DOES hold the
    // grant, so a future GRANT cannot silently make receipts mutable.
    await migrationDb.transaction(async (trx) => {
      await trx.raw('SET LOCAL row_security = off');
      await expect(trx(RECEIPTS).where({ shop_id: shopId, receipt_id: receiptId })
        .update({ counted_quantity: 1 }))
        .rejects.toThrow(/OPENING_COHORT_RECEIPT_IMMUTABLE/);
    });
  });

  it('GH1372-M0273-05 a cohort receipt must be downward and exactly sized', async () => {
    const shopId = await fixtureShop('gh1372-m273-shape');
    const base = () => ({
      shop_id: shopId,
      receipt_id: crypto.randomUUID(),
      recount_line_id: crypto.randomUUID(),
      recount_task_id: crypto.randomUUID(),
      supplements_task_id: crypto.randomUUID(),
      lasyncro_variant_id: crypto.randomUUID(),
      location_code: 'S-1',
      operator_id: 1,
      origin_line_ids: [crypto.randomUUID()],
      cohort_fingerprint: 'fingerprint',
      stock_version: new Date(),
    });

    // Cardinality must equal the original quantity: a partial list would be an
    // arbitrary selection of units, which the contract prohibits.
    await expect(withTenant(shopId, (trx) => trx(RECEIPTS).insert({
      ...base(), original_quantity: 3, counted_quantity: 1,
      cohort_unit_ids: [crypto.randomUUID()],
    }))).rejects.toThrow(/opening_cohort_receipts_cohort_cardinality/);

    // A receipt only ever records a DOWNWARD settlement.
    await expect(withTenant(shopId, (trx) => trx(RECEIPTS).insert({
      ...base(), original_quantity: 2, counted_quantity: 5,
      cohort_unit_ids: [crypto.randomUUID(), crypto.randomUUID()],
    }))).rejects.toThrow(/opening_cohort_receipts_downward/);
  });
});

/**
 * GH-1372 migration 0274 — exhaustive scan-identity capture.
 *
 * The safety this schema carries is narrow and worth stating: a unit may reach
 * `opening_scan_retired` only when a SEALED capture froze the set at its bin,
 * that set contains the unit, and the capture's scans do NOT. Every case below
 * drives the DATABASE directly, with no service in the path, so a future writer
 * cannot reach the state by another route.
 */
interface CaptureFixture {
  shopId: number;
  ownerId: number;
  variantId: string;
  taskId: string;
  lineId: string;
  unitIds: string[];
}

async function captureFixture(unitCount: number): Promise<CaptureFixture> {
  const shopId = await fixtureShop('gh1372-m274');
  const ownerId = await fixtureOwner(shopId);
  const warehouseId = crypto.randomUUID();
  const rootCode = `WH-${shopId}-ROOT`;
  const productId = crypto.randomUUID();
  const variantId = crypto.randomUUID();

  const built = await withTenant(shopId, async (trx) => {
    await trx('warehouses').insert({
      warehouse_id: warehouseId, shop_id: shopId, name: 'M0274 warehouse',
      root_location_code: rootCode, is_default: true, active: true,
      external_location_id: `${shopId}0004`,
    });
    await trx('warehouse_locations').insert([
      { shop_id: shopId, warehouse_id: warehouseId, location_code: rootCode,
        type: 'warehouse', parent_location_code: null, active: true, zone_type: null },
      { shop_id: shopId, warehouse_id: warehouseId, location_code: 'S-1', type: 'bin',
        parent_location_code: rootCode, active: true, zone_type: 'pick' },
    ]);
    await trx('products').insert({
      lasyncro_product_id: productId, shop_id: shopId, title: 'M0274 product',
      status: 'active', product_type: 'physical',
    });
    await trx('variants').insert({
      lasyncro_variant_id: variantId, lasyncro_product_id: productId, shop_id: shopId,
      sku: `M0274-${variantId.slice(0, 8)}`, title: 'M0274 variant',
      unit_cost: '1.00', status: 'active',
    });
    const task = await trx('inventory_recount_tasks').insert({
      shop_id: shopId, warehouse_id: warehouseId, label: `CNT-${shopId}-S1`,
      scope: 'location', scope_location_code: 'S-1', purpose: 'opening_inventory',
      status: 'committed', blind: true, created_by: ownerId, committed_at: new Date(),
    }).returning('recount_task_id');
    const taskId = String((task[0] as any).recount_task_id ?? task[0]);
    const line = await trx('inventory_recount_lines').insert({
      shop_id: shopId, recount_task_id: taskId, lasyncro_variant_id: variantId,
      location_code: 'S-1', expected_quantity: 0, counted_quantity: unitCount,
    }).returning('recount_line_id');
    const lineId = String((line[0] as any).recount_line_id ?? line[0]);
    const unitIds: string[] = [];
    for (let i = 1; i <= unitCount; i += 1) {
      const unit = await trx('inventory_units').insert({
        lasyncro_unit_id: `LSU-M274-${shopId}-${i}`, shop_id: shopId,
        lasyncro_variant_id: variantId, recount_line_id: lineId,
        receive_job_line_id: null, receive_sequence: i,
        source: 'opening_inventory_reconcile', status: 'stowed',
        current_location_code: 'S-1', reprint_count: 0, received_at: new Date(),
      }).returning('id');
      unitIds.push(String((unit[0] as any).id ?? unit[0]));
    }
    return { taskId, lineId, unitIds };
  });

  return { shopId, ownerId, variantId, ...built };
}

/** Open a capture for the line — the state the operator scans into. */
async function openCapture(f: CaptureFixture): Promise<void> {
  await withTenant(f.shopId, (trx) => trx(CAPTURES).insert({
    shop_id: f.shopId, recount_line_id: f.lineId, capture_id: crypto.randomUUID(),
    recount_task_id: f.taskId, supplements_task_id: f.taskId,
    lasyncro_variant_id: f.variantId, location_code: 'S-1', opened_by: f.ownerId,
  }));
}

async function scanUnit(f: CaptureFixture, unitId: string, index: number): Promise<void> {
  await withTenant(f.shopId, (trx) => trx(SCANS).insert({
    shop_id: f.shopId, recount_line_id: f.lineId, unit_id: unitId,
    lasyncro_unit_id: `LSU-M274-${f.shopId}-${index}`,
    scanned_value: `LSU-M274-${f.shopId}-${index}`, scanned_by: f.ownerId,
  }));
}

/** The operator's exhaustive-scan declaration: freeze the set at the bin. */
async function sealCapture(f: CaptureFixture, frozen = f.unitIds): Promise<number> {
  return withTenant(f.shopId, (trx) => trx(CAPTURES)
    .where({ shop_id: f.shopId, recount_line_id: f.lineId })
    .update({
      sealed_at: new Date(), declared_by: f.ownerId,
      frozen_unit_ids: frozen as any, frozen_fingerprint: frozen.join('|'),
      origin_line_ids: [f.lineId] as any,
    }));
}

function retire(f: CaptureFixture, unitId: string) {
  return withTenant(f.shopId, (trx) => trx('inventory_units')
    .where({ shop_id: f.shopId, id: unitId })
    .update({ status: 'opening_scan_retired', current_location_code: null }));
}

describe('GH-1372 migration 0274 — sealed scan-identity capture', () => {
  it('GH1372-M0274-01 the applied schema carries the capture tables, isolation and grants', async () => {
    expect(await tableExists(CAPTURES)).toBe(true);
    expect(await tableExists(SCANS)).toBe(true);

    const security = await systemTransaction((trx) => trx.raw(
      `SELECT relname, relrowsecurity, relforcerowsecurity
         FROM pg_class WHERE relname IN (?, ?) ORDER BY relname`, [CAPTURES, SCANS]
    ));
    expect(security.rows).toHaveLength(2);
    for (const row of security.rows) {
      expect({ t: row.relname, rls: row.relrowsecurity, force: row.relforcerowsecurity })
        .toEqual({ t: row.relname, rls: true, force: true });
    }

    const captureGrants = await systemTransaction((trx) => trx.raw(
      `SELECT privilege_type FROM information_schema.role_table_grants
        WHERE table_name = ? AND grantee = 'sf_app' ORDER BY privilege_type`, [CAPTURES]
    ));
    // UPDATE exists for the SEAL alone; the trigger permits no other update.
    expect(captureGrants.rows.map((r: any) => r.privilege_type))
      .toEqual(['INSERT', 'SELECT', 'UPDATE']);

    const scanGrants = await systemTransaction((trx) => trx.raw(
      `SELECT privilege_type FROM information_schema.role_table_grants
        WHERE table_name = ? AND grantee = 'sf_app' ORDER BY privilege_type`, [SCANS]
    ));
    expect(scanGrants.rows.map((r: any) => r.privilege_type)).toEqual(['INSERT', 'SELECT']);

    const triggers = await systemTransaction((trx) => trx.raw(
      `SELECT tgname FROM pg_trigger
        WHERE NOT tgisinternal AND tgname IN (
          'opening_identity_capture_seal_only_trg',
          'opening_identity_scan_append_only_trg',
          'opening_scan_retirement_guard_trg',
          'privacy_erased_shop_write_fence'
        ) ORDER BY tgname`
    ));
    const names = triggers.rows.map((r: any) => r.tgname);
    expect(names).toContain('opening_identity_capture_seal_only_trg');
    expect(names).toContain('opening_identity_scan_append_only_trg');
    expect(names).toContain('opening_scan_retirement_guard_trg');
    expect(names).toContain('privacy_erased_shop_write_fence');

    const enumValue = await systemTransaction((trx) => trx.raw(
      `SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = 'inventory_unit_lifecycle_status'
          AND e.enumlabel = 'opening_scan_retired'`
    ));
    expect(enumValue.rows).toHaveLength(1);
  });

  it('GH1372-M0274-02 a sealed capture retires exactly the unscanned identity', async () => {
    const f = await captureFixture(3);
    await openCapture(f);
    await scanUnit(f, f.unitIds[0], 1);
    await scanUnit(f, f.unitIds[2], 3);
    expect(await sealCapture(f)).toBe(1);

    await expect(retire(f, f.unitIds[1])).resolves.toBe(1);

    const retired = await withTenant(f.shopId, (trx) => trx('inventory_units')
      .where({ shop_id: f.shopId, id: f.unitIds[1] })
      .first('status', 'current_location_code', 'recount_line_id'));
    expect(retired.status).toBe('opening_scan_retired');
    expect(retired.current_location_code).toBeNull();
    // Lineage is kept: the unit leaves the building, not the record.
    expect(String(retired.recount_line_id)).toBe(f.lineId);
  });

  it('GH1372-M0274-03 a scanned-present unit can never be retired', async () => {
    const f = await captureFixture(3);
    await openCapture(f);
    await scanUnit(f, f.unitIds[0], 1);
    await scanUnit(f, f.unitIds[2], 3);
    await sealCapture(f);

    await expect(retire(f, f.unitIds[0])).rejects.toThrow(/OPENING_SCAN_UNIT_PRESENT/);
    await expect(retire(f, f.unitIds[2])).rejects.toThrow(/OPENING_SCAN_UNIT_PRESENT/);

    const still = await withTenant(f.shopId, (trx) => trx('inventory_units')
      .where({ shop_id: f.shopId })
      .whereIn('id', [f.unitIds[0], f.unitIds[2]])
      .pluck('status'));
    expect(still).toEqual(['stowed', 'stowed']);
  });

  it('GH1372-M0274-04 no capture, and an UNSEALED capture, both refuse retirement', async () => {
    const f = await captureFixture(2);
    await expect(retire(f, f.unitIds[1])).rejects.toThrow(/OPENING_SCAN_CAPTURE_REQUIRED/);

    await openCapture(f);
    await scanUnit(f, f.unitIds[0], 1);
    // The scan is complete in fact, but the operator has not DECLARED it so.
    await expect(retire(f, f.unitIds[1])).rejects.toThrow(/OPENING_SCAN_CAPTURE_REQUIRED/);

    expect(await withTenant(f.shopId, (trx) => trx('inventory_units')
      .where({ shop_id: f.shopId, id: f.unitIds[1] }).first('status')))
      .toEqual({ status: 'stowed' });
  });

  it('GH1372-M0274-05 a unit outside the frozen set is refused', async () => {
    const f = await captureFixture(3);
    await openCapture(f);
    await scanUnit(f, f.unitIds[0], 1);
    // The set is frozen WITHOUT unit 3, so unit 3 is not this capture's business.
    await sealCapture(f, [f.unitIds[0], f.unitIds[1]]);

    await expect(retire(f, f.unitIds[2])).rejects.toThrow(/OPENING_SCAN_CAPTURE_REQUIRED/);
    await expect(retire(f, f.unitIds[1])).resolves.toBe(1);
  });

  /**
   * The guard's custody clause also covers held and quarantined units, but
   * neither state can be fabricated here: `held_placed_at` raises
   * RECEIVE_HELD_CUSTODY_EVENT_REQUIRED and the quarantine columns raise
   * PROBLEM_BIN_CUSTODY_EVENT_REQUIRED unless a real custody event accompanies
   * them. That is a pre-existing invariant working as intended, so this case
   * exercises the settable predicate of the same clause and leaves the custody
   * states to the end-to-end service contracts.
   */
  it('GH1372-M0274-06 an unverified identity blocks retirement, but a LABEL does not', async () => {
    const f = await captureFixture(2);
    await openCapture(f);
    await scanUnit(f, f.unitIds[0], 1);
    await sealCapture(f);

    // An unverified identity is exactly what this path must not guess about.
    await withTenant(f.shopId, (trx) => trx('inventory_units')
      .where({ shop_id: f.shopId, id: f.unitIds[1] })
      .update({ identity_unverified: true }));
    await expect(retire(f, f.unitIds[1])).rejects.toThrow(/OPENING_SCAN_MEMBER_NOT_RETIREABLE/);

    // A printed label is EXPECTED on this path — it is what made exhaustive
    // identity capture necessary — so it must not block the retirement.
    await withTenant(f.shopId, (trx) => trx('inventory_units')
      .where({ shop_id: f.shopId, id: f.unitIds[1] })
      .update({ identity_unverified: false, label_printed_at: new Date(), reprint_count: 2 }));
    await expect(retire(f, f.unitIds[1])).resolves.toBe(1);
  });

  it('GH1372-M0274-07 the retired state is terminal', async () => {
    const f = await captureFixture(2);
    await openCapture(f);
    await scanUnit(f, f.unitIds[0], 1);
    await sealCapture(f);
    await retire(f, f.unitIds[1]);

    await expect(withTenant(f.shopId, (trx) => trx('inventory_units')
      .where({ shop_id: f.shopId, id: f.unitIds[1] })
      .update({ status: 'stowed', current_location_code: 'S-1' })))
      .rejects.toThrow(/OPENING_SCAN_RETIREMENT_TERMINAL/);
  });

  it('GH1372-M0274-08 the capture travels one way only: open, then sealed, once', async () => {
    const f = await captureFixture(2);
    await openCapture(f);
    await scanUnit(f, f.unitIds[0], 1);
    await sealCapture(f);

    // A second declaration, by anyone, for any reason.
    await expect(sealCapture(f)).rejects.toThrow(/OPENING_SCAN_CAPTURE_SEALED/);
    // Any other edit, sealed or not.
    await expect(withTenant(f.shopId, (trx) => trx(CAPTURES)
      .where({ shop_id: f.shopId, recount_line_id: f.lineId })
      .update({ location_code: 'S-2' })))
      .rejects.toThrow(/OPENING_SCAN_CAPTURE_SEALED|OPENING_SCAN_CAPTURE_IMMUTABLE/);
    await expect(withTenant(f.shopId, (trx) => trx(CAPTURES)
      .where({ shop_id: f.shopId, recount_line_id: f.lineId }).del()))
      .rejects.toThrow(/permission denied|OPENING_SCAN_CAPTURE_IMMUTABLE/);
  });

  it('GH1372-M0274-09 scans are append-only, and only while the capture is open', async () => {
    const f = await captureFixture(3);
    await openCapture(f);
    await scanUnit(f, f.unitIds[0], 1);

    // Rescanning the same identity captures it once, by the primary key.
    await expect(scanUnit(f, f.unitIds[0], 1)).rejects.toThrow(/duplicate key/);
    expect(await withTenant(f.shopId, (trx) =>
      trx(SCANS).where({ shop_id: f.shopId, recount_line_id: f.lineId }))).toHaveLength(1);

    // An identity that is not at this bin is not evidence about this bin.
    const elsewhere = await captureFixture(1);
    await expect(scanUnit(f, elsewhere.unitIds[0], 1))
      .rejects.toThrow(/OPENING_SCAN_UNIT_NOT_AT_BIN/);

    await expect(withTenant(f.shopId, (trx) => trx(SCANS)
      .where({ shop_id: f.shopId, recount_line_id: f.lineId })
      .update({ scanned_by: f.ownerId + 1 })))
      .rejects.toThrow(/permission denied|OPENING_SCAN_IMMUTABLE/);
    await expect(withTenant(f.shopId, (trx) => trx(SCANS)
      .where({ shop_id: f.shopId, recount_line_id: f.lineId }).del()))
      .rejects.toThrow(/permission denied|OPENING_SCAN_IMMUTABLE/);

    await sealCapture(f);
    await expect(scanUnit(f, f.unitIds[1], 2)).rejects.toThrow(/OPENING_SCAN_CAPTURE_SEALED/);
  });

  it('GH1372-M0274-10 sealing a set that contradicts the scans is refused', async () => {
    const f = await captureFixture(3);
    await openCapture(f);
    await scanUnit(f, f.unitIds[0], 1);
    await scanUnit(f, f.unitIds[1], 2);

    // Freezing a set that omits an already-scanned identity would make the set
    // difference meaningless, so the declaration itself is refused.
    await expect(sealCapture(f, [f.unitIds[1], f.unitIds[2]]))
      .rejects.toThrow(/OPENING_SCAN_FROZEN_SET_MISMATCH/);
    expect(await withTenant(f.shopId, (trx) => trx(CAPTURES)
      .where({ shop_id: f.shopId, recount_line_id: f.lineId }).first('sealed_at')))
      .toEqual({ sealed_at: null });
  });

  it('GH1372-M0274-11 another tenant can neither read nor extend the capture', async () => {
    const f = await captureFixture(2);
    const other = await captureFixture(1);
    await openCapture(f);
    await scanUnit(f, f.unitIds[0], 1);

    expect(await withTenant(other.shopId, (trx) =>
      trx(CAPTURES).where({ recount_line_id: f.lineId }))).toHaveLength(0);
    expect(await withTenant(other.shopId, (trx) =>
      trx(SCANS).where({ recount_line_id: f.lineId }))).toHaveLength(0);
    await expect(withTenant(other.shopId, (trx) => trx(SCANS).insert({
      shop_id: f.shopId, recount_line_id: f.lineId, unit_id: f.unitIds[1],
      lasyncro_unit_id: 'LSU-CROSS', scanned_value: 'LSU-CROSS',
      scanned_by: other.ownerId,
    }))).rejects.toThrow();
  });

  it('GH1372-M0274-12 rollback is refused while any capture or scan evidence exists', async () => {
    const f = await captureFixture(2);
    await openCapture(f);
    await expect(attemptRollback(down0274)).rejects.toThrow(/MIGRATION_0274_DOWN_BLOCKED/);

    await scanUnit(f, f.unitIds[0], 1);
    await sealCapture(f);
    await retire(f, f.unitIds[1]);
    await expect(attemptRollback(down0274)).rejects.toThrow(/MIGRATION_0274_DOWN_BLOCKED/);

    // The guard must still SEE the evidence it is protecting: a down() that
    // read an empty table under FORCE row-level security would drop it.
    expect(await withTenant(f.shopId, (trx) => trx(CAPTURES)
      .where({ shop_id: f.shopId }))).toHaveLength(1);
  });
});

describe('SF-PRIVACY-AUTHORITY-SIGNATURE-001 — migration 0276', () => {
  it('M0276-01 the three 0275 trigger functions use the text privacy authority exactly', async () => {
    const textHelper = await systemTransaction((trx) => trx.raw(
      `SELECT to_regprocedure('public.privacy_erasure_active(text)') AS oid`
    ));
    expect(textHelper.rows[0].oid).not.toBeNull();

    const functions = await systemTransaction((trx) => trx.raw(
      `SELECT p.proname, pg_get_functiondef(p.oid) AS definition
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
            'opening_cohort_receipt_immutable',
            'opening_identity_capture_seal_only',
            'opening_identity_scan_append_only'
          )
        ORDER BY p.proname`
    ));
    expect(functions.rows).toHaveLength(3);
    for (const row of functions.rows) {
      expect(String(row.definition)).toContain('privacy_erasure_active(OLD.shop_id::text)');
      expect(String(row.definition)).not.toContain('privacy_erasure_active(OLD.shop_id)');
    }
  });

  it('M0276-02 integer text identity stays tenant-exact and does not grant another tenant authority', async () => {
    const result = await systemTransaction((trx) => trx.raw(
      `SELECT public.privacy_erasure_active('63') AS text_63,
              public.privacy_erasure_active('64') AS text_other`
    ));
    expect(result.rows[0].text_63).toBe(false);
    expect(result.rows[0].text_other).toBe(false);

    await expect(systemTransaction((trx) => trx.raw(
      `SELECT public.privacy_erasure_active(63)`
    ))).rejects.toThrow(/function public\.privacy_erasure_active\(integer\) does not exist/);
  });
});

/** A second labelled line (another variant, same bin) with its own open capture and units. */
async function addSecondLine(first: CaptureFixture): Promise<CaptureFixture> {
  const productId = crypto.randomUUID();
  const variantId = crypto.randomUUID();
  const built = await withTenant(first.shopId, async (trx) => {
    await trx('products').insert({
      lasyncro_product_id: productId, shop_id: first.shopId, title: 'M0278 product',
      status: 'active', product_type: 'physical',
    });
    await trx('variants').insert({
      lasyncro_variant_id: variantId, lasyncro_product_id: productId, shop_id: first.shopId,
      sku: `M0278-${variantId.slice(0, 8)}`, title: 'M0278 variant',
      unit_cost: '1.00', status: 'active',
    });
    const line = await trx('inventory_recount_lines').insert({
      shop_id: first.shopId, recount_task_id: first.taskId, lasyncro_variant_id: variantId,
      location_code: 'S-1', expected_quantity: 0, counted_quantity: 2,
    }).returning('recount_line_id');
    const lineId = String((line[0] as any).recount_line_id ?? line[0]);
    const unitIds: string[] = [];
    for (let i = 1; i <= 2; i += 1) {
      const unit = await trx('inventory_units').insert({
        lasyncro_unit_id: `LSU-M278-${first.shopId}-${i}`, shop_id: first.shopId,
        lasyncro_variant_id: variantId, recount_line_id: lineId,
        receive_job_line_id: null, receive_sequence: i,
        source: 'opening_inventory_reconcile', status: 'stowed',
        current_location_code: 'S-1', reprint_count: 0, received_at: new Date(),
      }).returning('id');
      unitIds.push(String((unit[0] as any).id ?? unit[0]));
    }
    return { lineId, unitIds };
  });
  return { ...first, variantId, ...built };
}

async function twoScannedCaptures(): Promise<[CaptureFixture, CaptureFixture]> {
  const a = await captureFixture(2);
  const b = await addSecondLine(a);
  for (const f of [a, b]) {
    await openCapture(f);
    await scanUnit(f, f.unitIds[0], 1);
  }
  return [a, b];
}

/** Read the live seal function inside the given transaction or connection. */
async function sealFunction(trx: Knex): Promise<{ lineScoped: boolean; textCall: boolean }> {
  const { rows } = await trx.raw(
    `SELECT pg_get_functiondef('public.opening_identity_capture_seal_only'::regproc) AS def`
  );
  const def = String(rows[0].def);
  return {
    lineScoped: def.includes('s.recount_line_id = OLD.recount_line_id'),
    textCall: def.includes('privacy_erasure_active(OLD.shop_id::text)'),
  };
}

describe('GH-1372 migration 0278 — line-scoped capture sealing', () => {
  it.each(['first then second', 'second then first'])(
    'M0278-01 two captures in one shop each seal against their own set (%s)', async (order) => {
      const captures = await twoScannedCaptures();
      if (order === 'second then first') captures.reverse();
      for (const f of captures) await expect(sealCapture(f)).resolves.toBe(1);
    });

  it('M0278-02 a set omitting its own scan is still refused beside another line', async () => {
    const [a, b] = await twoScannedCaptures();
    await expect(sealCapture(a, [a.unitIds[1]])).rejects.toThrow(/OPENING_SCAN_FROZEN_SET_MISMATCH/);
    // Another line's units never stand in for this line's scan.
    await expect(sealCapture(a, b.unitIds)).rejects.toThrow(/OPENING_SCAN_FROZEN_SET_MISMATCH/);
    await expect(sealCapture(a)).resolves.toBe(1);
    await expect(sealCapture(a)).rejects.toThrow(/OPENING_SCAN_CAPTURE_SEALED/);
  });

  it('M0278-03 replaces the 0276 body and its rollback keeps the correction', async () => {
    // Loaded here so a missing migration fails only this contract.
    const m0276 = require('../../../apps/backend/migrations/20261231130000_0276_privacy_erasure_authority_signature');
    const m0278 = require('../../../apps/backend/migrations/20270102120000_0278_opening_capture_seal_line_scope');
    await expect(migrationDb.transaction(async (trx) => {
      await m0276.up(trx);
      expect(await sealFunction(trx)).toEqual({ lineScoped: false, textCall: true });
      await m0278.up(trx);
      expect(await sealFunction(trx)).toEqual({ lineScoped: true, textCall: true });
      await m0278.down(trx);
      expect(await sealFunction(trx)).toEqual({ lineScoped: true, textCall: true });
      throw new Error('GH1372_ROLLBACK_PROBE_ROLLED_BACK');
    })).rejects.toThrow(/GH1372_ROLLBACK_PROBE_ROLLED_BACK/);
  });
});

describe('GH-1372 migration 0279 — retirement follows the current capture', () => {
  async function sealedWithOneAbsent() {
    const f = await captureFixture(2);
    await openCapture(f);
    await scanUnit(f, f.unitIds[0], 1);
    await sealCapture(f);
    return f;
  }

  it('M0279-01 a capture whose line was counted again no longer authorizes', async () => {
    const f = await sealedWithOneAbsent();
    await withTenant(f.shopId, (trx) => trx('inventory_recount_lines').insert({
      shop_id: f.shopId, recount_task_id: f.taskId, lasyncro_variant_id: f.variantId,
      location_code: 'S-1', expected_quantity: 0, recount_of_line_id: f.lineId,
    }));
    await expect(retire(f, f.unitIds[1])).rejects.toThrow(/OPENING_SCAN_CAPTURE_REQUIRED/);
  });

  it('M0279-02 a capture of a superseded correction no longer authorizes', async () => {
    const f = await sealedWithOneAbsent();
    await withTenant(f.shopId, async (trx) => {
      const task = await trx('inventory_recount_tasks')
        .where({ shop_id: f.shopId, recount_task_id: f.taskId }).first('warehouse_id');
      await trx('inventory_recount_tasks').insert({
        shop_id: f.shopId, warehouse_id: task.warehouse_id, label: `CNT-${f.shopId}-S2`,
        scope: 'location', scope_location_code: 'S-1', purpose: 'opening_inventory',
        status: 'dispatched', blind: true, created_by: f.ownerId, supplements_task_id: f.taskId,
      });
    });
    await expect(retire(f, f.unitIds[1])).rejects.toThrow(/OPENING_SCAN_CAPTURE_REQUIRED/);
  });

  it('M0279-03 the current capture still retires only an unscanned unit, and rollback keeps it', async () => {
    const f = await sealedWithOneAbsent();
    await expect(retire(f, f.unitIds[0])).rejects.toThrow(/OPENING_SCAN_UNIT_PRESENT/);
    await expect(retire(f, f.unitIds[1])).resolves.toBe(1);
    const m0279 = require('../../../apps/backend/migrations/20270103120000_0279_opening_retirement_current_capture');
    await expect(migrationDb.transaction(async (trx) => {
      await m0279.up(trx);
      await m0279.down(trx);
      const { rows } = await trx.raw(
        `SELECT pg_get_functiondef('public.opening_scan_retirement_guard'::regproc) AS def`);
      expect(String(rows[0].def)).toContain('t.supplements_task_id = c.recount_task_id');
      throw new Error('GH1372_ROLLBACK_PROBE_ROLLED_BACK');
    })).rejects.toThrow(/GH1372_ROLLBACK_PROBE_ROLLED_BACK/);
  });
});

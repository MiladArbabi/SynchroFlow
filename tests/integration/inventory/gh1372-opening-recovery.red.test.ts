/**
 * GH-1372 — opening-inventory recovery (owner-ratified contract C1–C5, D1–D6).
 * Disposable PostgreSQL only; the Shopify transport is an injected fake.
 *
 * RED TESTS ONLY. New authorities named by this contract (ledger, GH-1372):
 *   createOpeningInventorySupplement(trx, { shopId, locationCode, requestedBy, assignedTo? })
 *     → { recount_task_id, supplements_task_id: string | null }
 *     Pre-sync only. Settled bin → linked supplemental opening task (C1);
 *     mapped bin outside the frozen cohort → new opening task (C2).
 *   createRecountTask(..., { discoveredVariantIds }) — post-sync bounded line for a
 *     variant whose truth at the bin is zero (C5).
 * Missing exports are resolved dynamically so each contract fails on its own.
 */
import crypto from 'crypto';

import {
  setTenantContext,
  systemTransaction,
  withTenant,
} from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import * as recount from 'api-src/services/wms/inventoryRecount.service';
import { acknowledgeIssuedUnitLabel, issueUnitLabels } from 'api-src/services/wms/bulkUnitLabelIssuance.service';
import { placeHeldUnitInProblemBin } from 'api-src/services/wms/receiveHeldCustody.service';
import { custodyBlocker, readCustodyEvidence } from 'api-src/services/wms/recountCorrectionEligibility.service';
import {
  startShopOpeningInventory,
  type OpeningInventoryLocationPageReader,
} from 'api-src/services/wms/shopifyOpeningInventorySnapshot.service';

jest.setTimeout(60000);

type Fixture = {
  shopId: number;
  warehouseId: string;
  rootCode: string;
  ownerId: number;
  operatorId: number;
  variantA: string;
  variantB: string;
};

const emptyMappedLocationReader: OpeningInventoryLocationPageReader =
  async ({ variables }) => ({
    data: {
      location: {
        id: variables.locationId,
        isActive: true,
        inventoryLevels: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [],
        },
      },
    },
  });

function supplementAuthority(): (trx: any, params: any) => Promise<any> {
  const fn = (recount as any).createOpeningInventorySupplement;
  if (typeof fn !== 'function') {
    throw new Error('GH1372_RED: createOpeningInventorySupplement is not implemented');
  }
  return fn;
}

async function createFixture(): Promise<Fixture> {
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `gh1372-${crypto.randomUUID().slice(0, 8)}`);
    await setTenantContext(trx, id);
    return id;
  });

  return withTenant(shopId, async (trx) => {
    const insertUser = async (role: 'owner' | 'operator') => {
      const [row] = await trx('users').insert({
        shop_id: shopId,
        email: `gh1372-${role}-${crypto.randomUUID().slice(0, 8)}@example.com`,
        password_hash: 'test-hash',
        role,
      }).returning('id');
      const id = Number((row as any).id ?? row);
      await trx('shop_memberships').insert({ shop_id: shopId, user_id: id, role, revoked_at: null });
      return id;
    };
    const ownerId = await insertUser('owner');
    const operatorId = await insertUser('operator');

    // The operator who runs the count needs a seat.
    await trx('shop_subscriptions').insert({
      shop_id: shopId, tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: null,
    });
    await trx('shop_wms_settings').insert({
      shop_id: shopId,
      bootstrap_model: 'reconcile_opening_expectation_v2',
    });

    const warehouseId = crypto.randomUUID();
    const rootCode = `WH-${shopId}-ROOT`;
    await trx('warehouses').insert({
      warehouse_id: warehouseId,
      shop_id: shopId,
      name: 'GH-1372 warehouse',
      root_location_code: rootCode,
      is_default: true,
      active: true,
      external_location_id: `${shopId}0001`,
    });
    await trx('warehouse_locations').insert([
      { shop_id: shopId, warehouse_id: warehouseId, location_code: rootCode, type: 'warehouse', parent_location_code: null, active: true, zone_type: null },
      { shop_id: shopId, warehouse_id: warehouseId, location_code: 'A-1', type: 'bin', parent_location_code: rootCode, active: true, zone_type: 'pick' },
      { shop_id: shopId, warehouse_id: warehouseId, location_code: 'A-2', type: 'bin', parent_location_code: rootCode, active: true, zone_type: 'pick' },
    ]);

    const variants: string[] = [];
    for (const label of ['A', 'B']) {
      const productId = crypto.randomUUID();
      const variantId = crypto.randomUUID();
      await trx('products').insert({
        lasyncro_product_id: productId, shop_id: shopId,
        title: `GH-1372 product ${label}`, status: 'active', product_type: 'physical',
      });
      await trx('variants').insert({
        lasyncro_variant_id: variantId, lasyncro_product_id: productId, shop_id: shopId,
        sku: `GH1372-${label}-${variantId.slice(0, 8)}`, title: `Variant ${label}`,
        unit_cost: '1.00', status: 'active',
      });
      variants.push(variantId);
    }

    return { shopId, warehouseId, rootCode, ownerId, operatorId, variantA: variants[0], variantB: variants[1] };
  });
}

async function identity(trx: any, shopId: number, taskId: string) {
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: taskId }).first('claim_generation');
  return { operation_id: crypto.randomUUID(), claim_generation: String(task.claim_generation) };
}

/** Claim, count each (variant, total) and settle one opening task. */
async function countAndSettle(
  f: Fixture, taskId: string, counts: Array<[string, number]>
) {
  await withTenant(f.shopId, (trx) => recount.claimRecountTask(trx, f.shopId, taskId, f.operatorId));
  for (const [variantId, quantity] of counts) {
    const line = await withTenant(f.shopId, (trx) =>
      recount.addOpeningInventoryRecountLine(trx, {
        shopId: f.shopId, recountTaskId: taskId, lasyncroVariantId: variantId, addedBy: f.operatorId,
      }));
    await withTenant(f.shopId, async (trx) => recount.recordCount(trx, {
      shopId: f.shopId,
      recovery: await identity(trx, f.shopId, taskId),
      recountTaskId: taskId,
      recountLineId: line.recount_line_id,
      countedQuantity: quantity,
      countMethod: 'bin_quantity',
      countedBy: f.operatorId,
    }));
  }
  return withTenant(f.shopId, (trx) =>
    completeOpeningForTest(trx, f.shopId, taskId, f.operatorId));
}

/** Start the shop-wide cohort; A-1 settles with the given counts, A-2 empty. */
async function settledCohort(f: Fixture, a1: Array<[string, number]>) {
  const started = await startShopOpeningInventory(
    { shopId: f.shopId, createdBy: f.ownerId, assignedTo: f.operatorId },
    { readLocationPage: emptyMappedLocationReader }
  );
  const task = (code: string) => {
    const bin = started.bins.find((b: any) => b.location_code === code);
    if (!bin) throw new Error(`cohort task ${code} missing`);
    return bin.recount_task_id as string;
  };
  await countAndSettle(f, task('A-1'), a1);
  await countAndSettle(f, task('A-2'), []);
  return { a1: task('A-1'), a2: task('A-2') };
}

async function evidence(f: Fixture) {
  return withTenant(f.shopId, async (trx) => ({
    truth: await trx('inventory_truth').where({ shop_id: f.shopId })
      .select('lasyncro_variant_id', 'location_code', 'on_hand_quantity'),
    movements: await trx('inventory_movements').where({ shop_id: f.shopId })
      .orderBy('lasyncro_inventory_movement_id')
      .select('lasyncro_inventory_movement_id', 'lasyncro_variant_id', 'location_code', 'movement_type', 'quantity_delta', 'reference_id'),
    stowed: await trx('inventory_units').where({ shop_id: f.shopId, status: 'stowed' })
      .select('lasyncro_variant_id', 'current_location_code'),
    tasks: await trx('inventory_recount_tasks').where({ shop_id: f.shopId })
      .select('recount_task_id', 'scope_location_code', 'status', 'purpose', 'committed_at'),
    lines: await trx('inventory_recount_lines').where({ shop_id: f.shopId })
      .select('recount_line_id', 'recount_task_id', 'lasyncro_variant_id', 'counted_quantity', 'inventory_movement_id'),
  }));
}

const onHand = (e: any, variantId: string, code: string) =>
  Number(e.truth.find((t: any) => t.lasyncro_variant_id === variantId && t.location_code === code)?.on_hand_quantity ?? 0);
const stowedAt = (e: any, variantId: string, code: string) =>
  e.stowed.filter((u: any) => u.lasyncro_variant_id === variantId && u.current_location_code === code).length;

async function progress(f: Fixture) {
  return withTenant(f.shopId, (trx) => recount.getShopOpeningInventoryProgress(trx, f.shopId));
}

async function addMappedBin(f: Fixture, code: string) {
  await withTenant(f.shopId, (trx) => trx('warehouse_locations').insert({
    shop_id: f.shopId, warehouse_id: f.warehouseId, location_code: code, type: 'bin',
    parent_location_code: f.rootCode, active: true, zone_type: 'storage',
  }));
}

async function supplement(f: Fixture, locationCode: string, requestedBy = f.ownerId) {
  const fn = supplementAuthority();
  return withTenant(f.shopId, (trx) => fn(trx, {
    shopId: f.shopId, locationCode, requestedBy, assignedTo: f.operatorId,
  }));
}

describe('GH-1372 C3 — approval requires every active stock bin to be counted', () => {
  it('GH1372-C3-01 a bin mapped after the cohort froze blocks ready_for_cutover (no implicit zero)', async () => {
    const f = await createFixture();
    await settledCohort(f, []);
    expect((await progress(f)).state).toBe('ready_for_cutover'); // baseline guard

    await addMappedBin(f, 'B-NEW');

    const after: any = await progress(f);
    expect(after.all_bins_settled).toBe(false);
    expect(after.state).not.toBe('ready_for_cutover');
    expect(after.uncounted_locations).toEqual(['B-NEW']);
  });
});

describe('GH-1372 C2 — scope extension for an uncounted mapped bin', () => {
  it('GH1372-C2-01 owner adds one opening task for the new bin; progress denominator grows', async () => {
    const f = await createFixture();
    await settledCohort(f, []);
    await addMappedBin(f, 'B-NEW');

    const created = await supplement(f, 'B-NEW');
    expect(created.supplements_task_id).toBeNull();

    const p = await progress(f);
    expect(p.total_bins).toBe(3);
    expect(p.all_bins_settled).toBe(false);

    const settled = await countAndSettle(f, created.recount_task_id, [[f.variantA, 4]]);
    expect(settled.status).toBe('committed');
    const e = await evidence(f);
    expect(onHand(e, f.variantA, 'B-NEW')).toBe(4);
    expect(stowedAt(e, f.variantA, 'B-NEW')).toBe(4);
    expect((await progress(f)).all_bins_settled).toBe(true);
  });

  it('GH1372-C2-02 replaying the extension returns the same task, never a duplicate', async () => {
    const f = await createFixture();
    await settledCohort(f, []);
    await addMappedBin(f, 'B-NEW');
    const first = await supplement(f, 'B-NEW');
    const second = await supplement(f, 'B-NEW');
    expect(second.recount_task_id).toBe(first.recount_task_id);
    const e = await evidence(f);
    expect(e.tasks.filter((t: any) => t.scope_location_code === 'B-NEW')).toHaveLength(1);
  });
});

describe('GH-1372 C1 — supplemental count of a settled bin (physical totals)', () => {
  it('GH1372-C1-01 increase: total 5 over settled 3 writes +2; originals and other bins untouched', async () => {
    const f = await createFixture();
    const cohort = await settledCohort(f, [[f.variantA, 3]]);
    const before = await evidence(f);

    const created = await supplement(f, 'A-1');
    expect(created.supplements_task_id).toBe(cohort.a1);
    expect((await progress(f)).all_bins_settled).toBe(false); // D3

    await countAndSettle(f, created.recount_task_id, [[f.variantA, 5]]);
    const after = await evidence(f);

    expect(onHand(after, f.variantA, 'A-1')).toBe(5);
    expect(stowedAt(after, f.variantA, 'A-1')).toBe(5);
    // Original settled records are immutable.
    for (const m of before.movements) expect(after.movements).toContainEqual(m);
    for (const l of before.lines) expect(after.lines).toContainEqual(l);
    expect(after.tasks.find((t: any) => t.recount_task_id === cohort.a1))
      .toEqual(before.tasks.find((t: any) => t.recount_task_id === cohort.a1));
    const added = after.movements.filter((m: any) =>
      !before.movements.some((b: any) => b.lasyncro_inventory_movement_id === m.lasyncro_inventory_movement_id));
    expect(added).toHaveLength(1);
    expect(Number(added[0].quantity_delta)).toBe(2);
    expect(added[0].location_code).toBe('A-1');
    expect(onHand(after, f.variantA, 'A-2')).toBe(0);
    expect((await progress(f)).all_bins_settled).toBe(true);
  });

  it('GH1372-C1-02 decrease: total 1 over settled 3 writes -2 and retires two LSUs', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    const created = await supplement(f, 'A-1');
    await countAndSettle(f, created.recount_task_id, [[f.variantA, 1]]);
    const e = await evidence(f);
    expect(onHand(e, f.variantA, 'A-1')).toBe(1);
    expect(stowedAt(e, f.variantA, 'A-1')).toBe(1);
  });

  it('GH1372-D2-ISSUED a claimed but unacknowledged LSU label blocks whole-cohort supersession', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    await withTenant(f.shopId, async (trx) => {
      const unit = await trx('inventory_units').where({ shop_id: f.shopId,
        lasyncro_variant_id: f.variantA, current_location_code: 'A-1' }).first('id');
      const truth = await trx('inventory_truth').where({ shop_id: f.shopId,
        lasyncro_variant_id: f.variantA, location_code: 'A-1' }).first('updated_at');
      await trx('unit_label_issuances').insert({ shop_id: f.shopId, unit_id: unit.id,
        operation_id: crypto.randomUUID(), operator_id: f.operatorId,
        variant_id: f.variantA, location_code: 'A-1', requested_quantity: 1,
        stock_version: truth.updated_at });
    });
    const created = await supplement(f, 'A-1');
    const before = await evidence(f);
    const settled = await countAndSettle(f, created.recount_task_id, [[f.variantA, 1]]);
    expect(settled.status).toBe('manual_review');
    const after = await evidence(f);
    expect(after.movements).toEqual(before.movements);
    expect(after.stowed).toEqual(before.stowed);
    expect(onHand(after, f.variantA, 'A-1')).toBe(3);
  });

  it('GH1372-D2-INVESTIGATION a refused downward settlement opens one Problem Center investigation', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    // A configured Problem Bin is what makes the authorized investigation
    // fallback reachable; the refusal itself never depends on it.
    await withTenant(f.shopId, (trx) => trx('shop_wms_settings')
      .where({ shop_id: f.shopId })
      .update({ problem_bin_location: 'A-2', prob_label_sequence: 0 }));
    await withTenant(f.shopId, async (trx) => {
      const unit = await trx('inventory_units').where({ shop_id: f.shopId,
        lasyncro_variant_id: f.variantA, current_location_code: 'A-1' }).first('id');
      const truth = await trx('inventory_truth').where({ shop_id: f.shopId,
        lasyncro_variant_id: f.variantA, location_code: 'A-1' }).first('updated_at');
      await trx('unit_label_issuances').insert({ shop_id: f.shopId, unit_id: unit.id,
        operation_id: crypto.randomUUID(), operator_id: f.operatorId,
        variant_id: f.variantA, location_code: 'A-1', requested_quantity: 1,
        stock_version: truth.updated_at });
    });

    const created = await supplement(f, 'A-1');
    const before = await evidence(f);
    const settled = await countAndSettle(f, created.recount_task_id, [[f.variantA, 1]]);
    expect(settled.status).toBe('manual_review');

    const tasks = await withTenant(f.shopId, (trx) => trx('problem_center_tasks')
      .where({ shop_id: f.shopId })
      .select('status', 'source', 'exception_type', 'quantity', 'lasyncro_variant_id'));
    expect(tasks).toEqual([{
      status: 'open', source: 'count', exception_type: 'opening_cohort_identity',
      quantity: 2, lasyncro_variant_id: f.variantA,
    }]);

    // Nothing physical moved. A task under review is not re-completable, so a
    // retry cannot open a second investigation or settle behind the refusal.
    const after = await evidence(f);
    expect(after.movements).toEqual(before.movements);
    expect(after.stowed).toEqual(before.stowed);
    await expect(withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId)))
      .rejects.toThrow(/Task not completable in status: manual_review/);
    expect(await withTenant(f.shopId, (trx) => trx('problem_center_tasks')
      .where({ shop_id: f.shopId }).count<{ count: string }>('* as count').first()))
      .toEqual({ count: '1' });
    expect(onHand(await evidence(f), f.variantA, 'A-1')).toBe(3);
  });

  it('GH1372-C1-03 measured zero is a total; an explicitly confirmed unchanged variant keeps its settled quantity', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3], [f.variantB, 4]]);
    const created = await supplement(f, 'A-1');
    // Consolidation contract: every settled variant needs an explicit
    // observation, so the unchanged variant is confirmed rather than omitted.
    await countAndSettle(f, created.recount_task_id, [[f.variantA, 0], [f.variantB, 4]]);
    const e = await evidence(f);
    expect(onHand(e, f.variantA, 'A-1')).toBe(0);
    expect(stowedAt(e, f.variantA, 'A-1')).toBe(0);
    expect(onHand(e, f.variantB, 'A-1')).toBe(4);
    expect(stowedAt(e, f.variantB, 'A-1')).toBe(4);
  });

  it('GH1372-CONSOLIDATION omitted settled variant requires explicit resolution', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3], [f.variantB, 4]]);
    const created = await supplement(f, 'A-1');

    await withTenant(f.shopId, async (trx) => {
      await recount.claimRecountTask(trx, f.shopId, created.recount_task_id, f.operatorId);
      const line = await recount.addOpeningInventoryRecountLine(trx, {
        shopId: f.shopId,
        recountTaskId: created.recount_task_id,
        lasyncroVariantId: f.variantA,
        addedBy: f.operatorId,
      });
      await recount.recordCount(trx, {
        shopId: f.shopId,
        recovery: await identity(trx, f.shopId, created.recount_task_id),
        recountTaskId: created.recount_task_id,
        recountLineId: line.recount_line_id,
        countedQuantity: 0,
        countMethod: 'bin_quantity',
        countedBy: f.operatorId,
      });
    });

    const before = await evidence(f);
    const settled = await withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId));

    expect(settled.status).toBe('manual_review');
    expect(settled.movements).toBe(0);
    expect(settled.units).toBe(0);
    const after = await evidence(f);
    expect(after.movements).toEqual(before.movements);
    expect(onHand(after, f.variantA, 'A-1')).toBe(3);
    expect(onHand(after, f.variantB, 'A-1')).toBe(4);
  });

  it('GH1372-CONSOLIDATION settled correction task prepopulates exact variant totals', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3], [f.variantB, 2]]);
    const created = await supplement(f, 'A-1');

    await withTenant(f.shopId, (trx) =>
      recount.claimRecountTask(trx, f.shopId, created.recount_task_id, f.operatorId));

    const lines = await withTenant(f.shopId, (trx) =>
      recount.getOperatorLines(trx, f.shopId, created.recount_task_id));

    expect(lines).toEqual(expect.arrayContaining([
      expect.objectContaining({
        lasyncro_variant_id: f.variantA,
        location_code: 'A-1',
        counted_quantity: 3,
        count_method: 'bin_quantity',
      }),
      expect.objectContaining({
        lasyncro_variant_id: f.variantB,
        location_code: 'A-1',
        counted_quantity: 2,
        count_method: 'bin_quantity',
      }),
    ]));
  });

  it('GH1372-CONSOLIDATION empty bin requires explicit zeros for every settled variant and replay is exact', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3], [f.variantB, 4]]);
    const created = await supplement(f, 'A-1');

    await countAndSettle(f, created.recount_task_id, [[f.variantA, 0], [f.variantB, 0]]);
    const once = await evidence(f);
    expect(onHand(once, f.variantA, 'A-1')).toBe(0);
    expect(onHand(once, f.variantB, 'A-1')).toBe(0);
    expect(stowedAt(once, f.variantA, 'A-1')).toBe(0);
    expect(stowedAt(once, f.variantB, 'A-1')).toBe(0);

    await withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId));
    const twice = await evidence(f);
    expect(twice.movements).toEqual(once.movements);
    expect(twice.stowed).toEqual(once.stowed);
  });

  it('GH1372-CONSOLIDATION legitimate cross-bin redistribution preserves exact identities', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);

    const source = await supplement(f, 'A-1');
    await countAndSettle(f, source.recount_task_id, [[f.variantA, 1]]);

    const destination = await supplement(f, 'A-2');
    await countAndSettle(f, destination.recount_task_id, [[f.variantA, 2]]);

    const e = await evidence(f);
    expect(onHand(e, f.variantA, 'A-1')).toBe(1);
    expect(onHand(e, f.variantA, 'A-2')).toBe(2);
    expect(stowedAt(e, f.variantA, 'A-1')).toBe(1);
    expect(stowedAt(e, f.variantA, 'A-2')).toBe(2);

    const variantMovements = e.movements.filter((m: any) => m.lasyncro_variant_id === f.variantA);
    expect(variantMovements.reduce((sum: number, m: any) => sum + Number(m.quantity_delta), 0)).toBe(3);
  });

  it('GH1372-CLOSURE redistribution: source and destination truth, aggregate, LSU custody/lineage, replay and cutover block', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3], [f.variantB, 2]]);
    const units = () => withTenant(f.shopId, (trx) => trx('inventory_units').where({ shop_id: f.shopId })
      .select('id', 'lasyncro_variant_id', 'status', 'current_location_code', 'recount_line_id'));
    const before = await units();
    const bBefore = before.filter((u: any) => u.lasyncro_variant_id === f.variantB).map((u: any) => u.id).sort();
    const aBefore = before.filter((u: any) => u.lasyncro_variant_id === f.variantA).map((u: any) => u.id).sort();
    expect(aBefore).toHaveLength(3);

    // Source: 3 -> 1 (variant B explicitly confirmed unchanged at 2).
    const source = await supplement(f, 'A-1');
    await countAndSettle(f, source.recount_task_id, [[f.variantA, 1], [f.variantB, 2]]);

    // While the destination correction is open, the scope is incomplete: no cutover readiness.
    const destination = await supplement(f, 'A-2');
    const open = await progress(f);
    expect(open.all_bins_settled).toBe(false);
    expect(open.state).not.toBe('ready_for_cutover');

    await countAndSettle(f, destination.recount_task_id, [[f.variantA, 2]]);
    const done = await progress(f);
    expect(done.all_bins_settled).toBe(true);

    const e = await evidence(f);
    // Product/location truth and aggregate truth.
    expect(onHand(e, f.variantA, 'A-1')).toBe(1);
    expect(onHand(e, f.variantA, 'A-2')).toBe(2);
    expect(onHand(e, f.variantA, 'A-1') + onHand(e, f.variantA, 'A-2')).toBe(3);
    expect(onHand(e, f.variantB, 'A-1')).toBe(2);
    expect(onHand(e, f.variantB, 'A-2')).toBe(0);
    expect(stowedAt(e, f.variantA, 'A-1')).toBe(1);
    expect(stowedAt(e, f.variantA, 'A-2')).toBe(2);
    expect(stowedAt(e, f.variantB, 'A-1')).toBe(2);

    // LSU custody and lineage: the unrelated variant's units are untouched, the
    // source cohort is superseded (never reused), and the destination units are
    // new units anchored to the destination's own line.
    const after = await units();
    const bAfter = after.filter((u: any) => u.lasyncro_variant_id === f.variantB);
    expect(bAfter.map((u: any) => u.id).sort()).toEqual(bBefore);
    expect(bAfter.every((u: any) => u.status === 'stowed' && u.current_location_code === 'A-1')).toBe(true);
    const aOriginals = after.filter((u: any) => aBefore.includes(u.id));
    expect(aOriginals.every((u: any) => u.status !== 'stowed' && u.current_location_code === null)).toBe(true);
    const aDestination = after.filter((u: any) => u.lasyncro_variant_id === f.variantA && u.current_location_code === 'A-2');
    expect(aDestination).toHaveLength(2);
    expect(aDestination.every((u: any) => !aBefore.includes(u.id) && u.status === 'stowed')).toBe(true);
    const destLines = e.lines.filter((l: any) => l.recount_task_id === destination.recount_task_id).map((l: any) => l.recount_line_id);
    expect(aDestination.every((u: any) => destLines.includes(u.recount_line_id))).toBe(true);

    // Movements: variant A nets to the physical total; variant B gained nothing from corrections.
    const sum = (v: string) => e.movements.filter((m: any) => m.lasyncro_variant_id === v)
      .reduce((n: number, m: any) => n + Number(m.quantity_delta), 0);
    expect(sum(f.variantA)).toBe(3);
    expect(sum(f.variantB)).toBe(2);

    // Replay of both settlements is exact: no duplicate movements or units.
    for (const t of [source.recount_task_id, destination.recount_task_id]) {
      await withTenant(f.shopId, (trx) =>
        completeOpeningForTest(trx, f.shopId, t, f.operatorId));
    }
    const replay = await evidence(f);
    expect(replay.movements).toEqual(e.movements);
    expect(await units()).toHaveLength(after.length);
  });

  it('GH1372-CLOSURE replaying a correction never reassigns an existing open task and reports its ownership', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    const first = await supplement(f, 'A-1');
    expect(first).toMatchObject({ replayed: false, assigned_to: f.operatorId, claimed_by: null, status: 'dispatched' });
    const fn = supplementAuthority();
    const again = await withTenant(f.shopId, (trx) => fn(trx, {
      shopId: f.shopId, locationCode: 'A-1', requestedBy: f.ownerId, assignedTo: f.ownerId,
    }));
    expect(again).toMatchObject({ replayed: true, recount_task_id: first.recount_task_id, assigned_to: f.operatorId });
    expect((await evidence(f)).tasks.filter((t: any) => t.scope_location_code === 'A-1' && t.status !== 'committed')).toHaveLength(1);
  });

  it('GH1372-C1-04 missed product added to a settled bin; settlement replay is exact', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    const created = await supplement(f, 'A-1');
    await countAndSettle(f, created.recount_task_id, [[f.variantA, 3], [f.variantB, 2]]);
    const once = await evidence(f);
    await withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId));
    const twice = await evidence(f);
    expect(onHand(twice, f.variantA, 'A-1')).toBe(3);
    expect(onHand(twice, f.variantB, 'A-1')).toBe(2);
    expect(twice.movements).toEqual(once.movements);
    expect(twice.stowed).toHaveLength(once.stowed.length);
  });
});

describe('GH-1372 D1 / boundaries — authorization, tenancy and sync boundary', () => {
  it('GH1372-D1-01 an operator cannot start a supplement; nothing is created', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    const before = await evidence(f);
    await expect(supplement(f, 'A-1', f.operatorId)).rejects.toThrow(/OPENING_SUPPLEMENT_FORBIDDEN/);
    expect((await evidence(f)).tasks).toEqual(before.tasks);
  });

  it('refuses an assignee without count authority without changing tasks or ownership', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    await withTenant(f.shopId, (trx) => trx('shop_role_permissions').insert({
      shop_id: f.shopId, action: 'wms:recount:count', role: 'operator', granted: false,
    }).onConflict(['shop_id', 'action', 'role']).merge({ granted: false }));
    const tasks = () => withTenant(f.shopId, (trx) => trx('inventory_recount_tasks')
      .where({ shop_id: f.shopId }).orderBy('recount_task_id')
      .select('recount_task_id', 'assigned_to', 'claimed_by', 'status'));
    const before = await tasks();
    await expect(supplement(f, 'A-1')).rejects.toMatchObject({ code: 'OPENING_SUPPLEMENT_ASSIGNEE_INVALID' });
    expect(await tasks()).toEqual(before);
  });

  it('GH1372-T-01 a location of another tenant is refused', async () => {
    const f = await createFixture();
    const g = await createFixture();
    await settledCohort(f, []);
    await addMappedBin(g, 'G-ONLY');
    await expect(supplement(f, 'G-ONLY')).rejects.toThrow(/OPENING_SUPPLEMENT_LOCATION/);
  });

  it('GH1372-C5-00 after Shopify sync the opening authority refuses (no bootstrap replay)', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    await withTenant(f.shopId, (trx) => trx('shop_wms_settings').where({ shop_id: f.shopId })
      .update({ opening_inventory_shopify_synced_at: new Date() }));
    await expect(supplement(f, 'A-1')).rejects.toThrow(/OPENING_SUPPLEMENT_AFTER_SYNC/);
  });
});

describe('GH-1372 R — concurrency', () => {
  it('GH1372-R-01 concurrent supplements for one bin create exactly one task', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    const results = await Promise.allSettled([supplement(f, 'A-1'), supplement(f, 'A-1')]);
    const ok = results.filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled');
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok.map((r) => r.value.recount_task_id)).size).toBe(1);
    const e = await evidence(f);
    expect(e.tasks.filter((t: any) => t.scope_location_code === 'A-1')).toHaveLength(2);
  });

  it('GH1372-R-02 a supplement and an original-bin settlement replay never double-count', async () => {
    const f = await createFixture();
    const cohort = await settledCohort(f, [[f.variantA, 3]]);
    const created = await supplement(f, 'A-1');
    await withTenant(f.shopId, (trx) => recount.claimRecountTask(trx, f.shopId, created.recount_task_id, f.operatorId));
    const line = await withTenant(f.shopId, (trx) => recount.addOpeningInventoryRecountLine(trx, {
      shopId: f.shopId, recountTaskId: created.recount_task_id, lasyncroVariantId: f.variantA, addedBy: f.operatorId,
    }));
    await withTenant(f.shopId, async (trx) => recount.recordCount(trx, {
      shopId: f.shopId, recovery: await identity(trx, f.shopId, created.recount_task_id),
      recountTaskId: created.recount_task_id, recountLineId: line.recount_line_id,
      countedQuantity: 5, countMethod: 'bin_quantity', countedBy: f.operatorId,
    }));
    await Promise.allSettled([
      withTenant(f.shopId, (trx) => completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId)),
      withTenant(f.shopId, (trx) => completeOpeningForTest(trx, f.shopId, cohort.a1, f.operatorId)),
    ]);
    const e = await evidence(f);
    expect(onHand(e, f.variantA, 'A-1')).toBe(5);
    expect(stowedAt(e, f.variantA, 'A-1')).toBe(5);
  });
});

describe('GH-1372 C5 — post-sync recovery of previously unrecorded stock', () => {
  it('GH1372-C5-01 a Reconcile Inventory task can include a variant with zero truth at an empty bin', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    const created = await withTenant(f.shopId, (trx) => recount.createRecountTask(trx, {
      shopId: f.shopId,
      warehouseId: f.warehouseId,
      scope: 'location',
      locationCode: 'A-2',
      createdBy: f.ownerId,
      assignedTo: f.operatorId,
      discoveredVariantIds: [f.variantB],
    } as any));
    const lines = await withTenant(f.shopId, (trx) => trx('inventory_recount_lines')
      .where({ shop_id: f.shopId, recount_task_id: created.recount_task_id })
      .select('lasyncro_variant_id', 'location_code', 'expected_quantity'));
    expect(lines).toEqual([
      { lasyncro_variant_id: f.variantB, location_code: 'A-2', expected_quantity: 0 },
    ]);
  });
});

/**
 * GH-1372 D2 labelled-cohort path — exhaustive scan-identity capture.
 *
 * Whole-cohort supersession is refused once ANY member carries a label issuance
 * (GH1372-D2-ISSUED): a printed identity may be on a physical unit, so the set
 * cannot be retired wholesale. The ratified alternative is an exhaustive scan of
 * the REMAINING identities against the authoritative frozen set at the bin. The
 * units absent from that scan are then known exactly, by set difference, never
 * by age or table order, and only those are retired.
 *
 * New authorities named by this contract:
 *   recordOpeningSupplementUnitScan(trx, { shopId, recountLineId, scannedValue, scannedBy })
 *     Appends one resolved LSU identity to this line's capture. Reuses the
 *     canonical LSU- barcode resolution. Idempotent per (line, unit).
 *   sealOpeningSupplementIdentityCapture(trx, { shopId, recountLineId, declaredBy })
 *     The operator's explicit, attributable declaration that the scan is
 *     complete. Immutable: no scan may follow it.
 */
function scanAuthority(): (trx: any, params: any) => Promise<any> {
  const fn = (recount as any).recordOpeningSupplementUnitScan;
  if (typeof fn !== 'function') {
    throw new Error('GH1372_RED: recordOpeningSupplementUnitScan is not implemented');
  }
  return fn;
}

function sealAuthority(): (trx: any, params: any) => Promise<any> {
  const fn = (recount as any).sealOpeningSupplementIdentityCapture;
  if (typeof fn !== 'function') {
    throw new Error('GH1372_RED: sealOpeningSupplementIdentityCapture is not implemented');
  }
  return fn;
}

/** Label every current unit of (variant, bin): the cohort becomes labelled. */
async function labelCohort(f: Fixture, variantId: string, locationCode: string) {
  await withTenant(f.shopId, async (trx) => {
    const units = await trx('inventory_units').where({ shop_id: f.shopId,
      lasyncro_variant_id: variantId, current_location_code: locationCode })
      .orderBy('id').select('id');
    const truth = await trx('inventory_truth').where({ shop_id: f.shopId,
      lasyncro_variant_id: variantId, location_code: locationCode }).first('updated_at');
    for (const unit of units) {
      await trx('unit_label_issuances').insert({ shop_id: f.shopId, unit_id: unit.id,
        operation_id: crypto.randomUUID(), operator_id: f.operatorId,
        variant_id: variantId, location_code: locationCode, requested_quantity: 1,
        stock_version: truth.updated_at, acknowledged_at: new Date() });
    }
  });
}

/** LSU barcodes of the units currently at (variant, bin), in id order. */
async function cohortBarcodes(f: Fixture, variantId: string, locationCode: string) {
  return withTenant(f.shopId, (trx) => trx('inventory_units')
    .where({ shop_id: f.shopId, lasyncro_variant_id: variantId,
      current_location_code: locationCode })
    .orderBy('id').pluck('lasyncro_unit_id'));
}

/** The supplemental line of a task, for the scan authorities. */
async function supplementLine(f: Fixture, taskId: string, variantId: string) {
  const line = await withTenant(f.shopId, (trx) => trx('inventory_recount_lines')
    .where({ shop_id: f.shopId, recount_task_id: taskId, lasyncro_variant_id: variantId })
    .first('recount_line_id'));
  return String(line.recount_line_id);
}

/** Claim, add the line and record the total — WITHOUT completing the bin. */
async function countWithoutSettling(
  f: Fixture, taskId: string, variantId: string, quantity: number
) {
  await withTenant(f.shopId, (trx) => recount.claimRecountTask(trx, f.shopId, taskId, f.operatorId));
  const line = await withTenant(f.shopId, (trx) =>
    recount.addOpeningInventoryRecountLine(trx, {
      shopId: f.shopId, recountTaskId: taskId, lasyncroVariantId: variantId, addedBy: f.operatorId,
    }));
  await withTenant(f.shopId, async (trx) => recount.recordCount(trx, {
    shopId: f.shopId,
    recovery: await identity(trx, f.shopId, taskId),
    recountTaskId: taskId,
    recountLineId: line.recount_line_id,
    countedQuantity: quantity,
    countMethod: 'unit_scan',
    countedBy: f.operatorId,
  }));
  return String(line.recount_line_id);
}

async function lineGeneration(f: Fixture, recountLineId: string): Promise<string> {
  const row = await withTenant(f.shopId, (trx) => trx('inventory_recount_lines as l')
    .join('inventory_recount_tasks as t', 't.recount_task_id', 'l.recount_task_id')
    .where({ 'l.shop_id': f.shopId, 'l.recount_line_id': recountLineId })
    .first('t.claim_generation'));
  return String(row.claim_generation);
}

async function scan(f: Fixture, recountLineId: string, scannedValue: string) {
  const fn = scanAuthority();
  const claimGeneration = await lineGeneration(f, recountLineId);
  return withTenant(f.shopId, (trx) => fn(trx, {
    shopId: f.shopId, recountLineId, scannedValue, scannedBy: f.operatorId, claimGeneration,
  }));
}

async function seal(f: Fixture, recountLineId: string) {
  const fn = sealAuthority();
  const claimGeneration = await lineGeneration(f, recountLineId);
  return withTenant(f.shopId, (trx) => fn(trx, {
    shopId: f.shopId, recountLineId, declaredBy: f.operatorId, claimGeneration,
  }));
}

/** An active problem-zone bin, the only kind that can hold custody. */
async function addProblemBin(f: Fixture, code: string) {
  await withTenant(f.shopId, (trx) => trx('warehouse_locations').insert({
    shop_id: f.shopId, warehouse_id: f.warehouseId, location_code: code,
    type: 'bin', parent_location_code: f.rootCode, active: true, zone_type: 'problem',
  }));
}

/**
 * Put one received unit of `variantId` into authorized problem-bin custody via
 * placeHeldUnitInProblemBin — never by fabricating held_placed_at directly.
 * Returns the identities so a caller can assert the placement survived.
 */
async function placeCustodyUnit(
  f: Fixture, variantId: string, locationCode: string, seq: number, directEvent = false
) {
  const custodyUnitId = crypto.randomUUID();
  const lasyncroCustodyUnitId = `LSU-CUST${seq}-${f.shopId}`;
  const poId = crypto.randomUUID();
  const receiveJobId = crypto.randomUUID();
  const receiveJobLineId = crypto.randomUUID();
  const problemTaskId = crypto.randomUUID();
  const deviceEventId = crypto.randomUUID();

  await withTenant(f.shopId, async (trx) => {
    const [supplier] = await trx('suppliers')
      .insert({ shop_id: f.shopId, name: `custody-supplier-${seq}` })
      .returning('id');
    const supplierId = Number(supplier.id ?? supplier);
    await trx('purchase_orders').insert({
      id: poId, shop_id: f.shopId, supplier_id: supplierId, status: 'shipped',
    });
    await trx('receive_jobs').insert({
      receive_job_id: receiveJobId, shop_id: f.shopId, po_id: poId, status: 'pending',
    });
    await trx('receive_job_lines').insert({
      receive_job_line_id: receiveJobLineId, shop_id: f.shopId,
      receive_job_id: receiveJobId, lasyncro_variant_id: variantId,
      // NOT NULL with no default (0098); the line carries this one held unit.
      quantity_expected: 1,
    });
    await trx('inventory_units').insert({
      id: custodyUnitId, lasyncro_unit_id: lasyncroCustodyUnitId, shop_id: f.shopId,
      lasyncro_variant_id: variantId, receive_job_line_id: receiveJobLineId,
      // inventory_unit_provenance (0115 + 0195) admits only lasyncro_receive,
      // legacy_stocktake, manual_entry, opening_inventory_reconcile. A receive
      // unit is 'lasyncro_receive'; 'receive' below is problem_center_source,
      // a different enum.
      receive_sequence: 1, source: 'lasyncro_receive', status: 'held',
      current_location_code: null, reprint_count: 0, label_printed_at: new Date(),
    });
    await trx('problem_center_tasks').insert({
      problem_task_id: problemTaskId, shop_id: f.shopId, status: 'open', source: 'receive',
      lasyncro_variant_id: variantId, exception_type: 'defect', quantity: 1,
      lasyncro_unit_id: lasyncroCustodyUnitId,
    });
  });

  if (directEvent) {
    // Regression fixture for legacy/conflicting geography: the DB custody
    // event and guards establish a real held placement at a countable bin.
    // The normal placement service correctly admits only Problem Bins.
    await withTenant(f.shopId, async (trx) => {
      const [event] = await trx('receive_held_custody_events').insert({
        shop_id: f.shopId, device_event_id: deviceEventId,
        lasyncro_unit_id: lasyncroCustodyUnitId, problem_task_id: problemTaskId,
        location_code: locationCode, placed_by: f.operatorId,
      }).returning('placed_at');
      await trx('inventory_units')
        .where({ shop_id: f.shopId, lasyncro_unit_id: lasyncroCustodyUnitId })
        .update({ held_placed_at: event.placed_at, current_location_code: locationCode });
      await trx('problem_center_tasks')
        .where({ shop_id: f.shopId, problem_task_id: problemTaskId })
        .update({ problem_bin_location: locationCode });
    });
  } else {
    const custody = await withTenant(f.shopId, (trx) =>
      placeHeldUnitInProblemBin(trx, {
        shopId: f.shopId, receiveJobId, lasyncroUnitId: lasyncroCustodyUnitId,
        locationCode, deviceEventId, placedBy: f.operatorId,
      }));
    expect(custody.location_code).toBe(locationCode);
  }
  return { custodyUnitId, lasyncroCustodyUnitId, problemTaskId, receiveJobId };
}

/** The custody placement, exactly as it must still look after settlement. */
async function custodyState(f: Fixture, lasyncroUnitId: string) {
  return withTenant(f.shopId, (trx) =>
    trx('inventory_units').where({ shop_id: f.shopId, lasyncro_unit_id: lasyncroUnitId })
      .first('status', 'held_placed_at', 'current_location_code'));
}

describe('GH-1372 D2 labelled cohort — exhaustive scan-identity capture', () => {
  it('GH1372-SCAN-01 scanning every remaining unit retires exactly the absent identity', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');
    expect(barcodes).toHaveLength(3);

    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 2);
    // The operator finds two of the three labelled units.
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[2]);
    await seal(f, lineId);

    const settled = await withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId));
    expect(settled.status).toBe('committed');

    const e = await evidence(f);
    expect(onHand(e, f.variantA, 'A-1')).toBe(2);
    expect(stowedAt(e, f.variantA, 'A-1')).toBe(2);

    // Exactly the UNSCANNED identity left, and the scanned ones are untouched.
    const remaining = await cohortBarcodes(f, f.variantA, 'A-1');
    expect(remaining.sort()).toEqual([barcodes[0], barcodes[2]].sort());
    const retired = await withTenant(f.shopId, (trx) => trx('inventory_units')
      .where({ shop_id: f.shopId, lasyncro_unit_id: barcodes[1] })
      .first('status', 'current_location_code'));
    expect(retired.current_location_code).toBeNull();
    expect(retired.status).not.toBe('stowed');
  });

  it('GH1372-SCAN-02 an unsealed capture never authorizes settlement', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');

    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[2]);
    const before = await evidence(f);

    const settled = await withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId));
    expect(settled.status).toBe('manual_review');
    const after = await evidence(f);
    expect(after.movements).toEqual(before.movements);
    expect(after.stowed).toEqual(before.stowed);
    expect(onHand(after, f.variantA, 'A-1')).toBe(3);
  });

  it('GH1372-SCAN-03 a unit that is not at this bin is refused and never captured', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3], [f.variantB, 1]]);
    await labelCohort(f, f.variantA, 'A-1');
    const foreign = await cohortBarcodes(f, f.variantB, 'A-1');

    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 2);

    await expect(scan(f, lineId, foreign[0])).rejects.toThrow(/OPENING_SCAN_UNIT_NOT_AT_BIN/);
    await expect(scan(f, lineId, 'LSU-NOTREAL')).rejects.toThrow(/OPENING_SCAN_UNRESOLVED/);
    // Only LSU identities are accepted: a product barcode is not an identity.
    await expect(scan(f, lineId, '5012345678901')).rejects.toThrow(/OPENING_SCAN_NOT_A_UNIT/);
  });

  it('GH1372-SCAN-04 scanning the same unit twice captures it once', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 2]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');

    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 1);
    const first = await scan(f, lineId, barcodes[0]);
    const again = await scan(f, lineId, barcodes[0]);
    expect(again.scanned_units).toBe(first.scanned_units);
    expect(again.scanned_units).toBe(1);
  });

  it('GH1372-SCAN-05 the sealed declaration is immutable; no scan may follow it', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 2]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');

    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 1);
    await scan(f, lineId, barcodes[0]);
    await seal(f, lineId);

    await expect(scan(f, lineId, barcodes[1])).rejects.toThrow(/OPENING_SCAN_CAPTURE_SEALED/);
    // Re-sealing is idempotent, never a second declaration.
    const resealed = await seal(f, lineId);
    expect(resealed.scanned_units).toBe(1);
  });

  it('GH1372-SCAN-06 a scanned set that disagrees with the counted total is refused', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');

    const created = await supplement(f, 'A-1');
    // Counted 1, but two identities are declared present: the count and the
    // identities contradict each other, so nothing may settle.
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 1);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[1]);
    const before = await evidence(f);

    await expect(seal(f, lineId)).rejects.toThrow(/OPENING_SCAN_COUNT_MISMATCH/);
    const capture = await withTenant(f.shopId, (trx) => trx('opening_supplement_identity_captures')
      .where({ shop_id: f.shopId, recount_line_id: lineId }).first('sealed_at'));
    expect(capture.sealed_at).toBeNull();
    expect((await evidence(f)).movements).toEqual(before.movements);
    expect(onHand(await evidence(f), f.variantA, 'A-1')).toBe(3);
  });

  it('GH1372-SCAN-07 a scanned-present unit can never be retired by the database', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');

    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[2]);
    await seal(f, lineId);
    await withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId));

    // barcodes[0] was declared PRESENT: no capture authorizes retiring it.
    await expect(withTenant(f.shopId, (trx) => trx('inventory_units')
      .where({ shop_id: f.shopId, lasyncro_unit_id: barcodes[0] })
      .update({ status: 'opening_scan_retired', current_location_code: null })))
      .rejects.toThrow(/OPENING_SCAN_RETIREMENT_UNAUTHORIZED|OPENING_SCAN_UNIT_PRESENT/);
  });

  it('GH1372-SCAN-08 another tenant can neither read nor extend this capture', async () => {
    const f = await createFixture();
    const g = await createFixture();
    await settledCohort(f, [[f.variantA, 2]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');

    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 1);
    await scan(f, lineId, barcodes[0]);
    await seal(f, lineId);

    const fn = scanAuthority();
    await expect(withTenant(g.shopId, (trx) => fn(trx, {
      shopId: g.shopId, recountLineId: lineId, scannedValue: barcodes[0], scannedBy: g.operatorId,
    }))).rejects.toThrow();
    expect(await withTenant(g.shopId, (trx) =>
      trx('opening_supplement_identity_scans').where({ shop_id: g.shopId }))).toHaveLength(0);
  });

  it('GH1372-SCAN-09 unrelated-origin unit at same bin is never retired, fail-closed', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');
    expect(barcodes).toHaveLength(3);

    const unrelatedTask = await withTenant(f.shopId, (trx) =>
      recount.createRecountTask(trx, {
        shopId: f.shopId,
        warehouseId: f.warehouseId,
        scope: 'location',
        locationCode: 'A-1',
        createdBy: f.ownerId,
        assignedTo: f.operatorId,
      }));
    expect(unrelatedTask.line_count).toBe(1);
    const unrelatedLine = await withTenant(f.shopId, (trx) =>
      trx('inventory_recount_lines')
        .where({ shop_id: f.shopId, recount_task_id: unrelatedTask.recount_task_id })
        .first('recount_line_id'));

    const unrelatedUnitId = crypto.randomUUID();
    await withTenant(f.shopId, async (trx) => {
      await trx('inventory_units').insert({
        id: unrelatedUnitId,
        // lasyncro_unit_id is varchar(20) and the canonical identity bound is
        // /^LSU-[A-Za-z0-9-]{1,16}$/; keep the prefix short enough that a
        // five-or-more-digit shop_id cannot overflow either.
        lasyncro_unit_id: `LSU-UNREL-${f.shopId}-1`,
        shop_id: f.shopId,
        lasyncro_variant_id: f.variantA,
        recount_line_id: unrelatedLine.recount_line_id,
        receive_job_line_id: null,
        receive_sequence: 999,
        source: 'opening_inventory_reconcile',
        status: 'stowed',
        current_location_code: 'A-1',
        reprint_count: 0,
        received_at: new Date(),
      });
      await trx('inventory_truth')
        .where({ shop_id: f.shopId, lasyncro_variant_id: f.variantA, location_code: 'A-1' })
        .update({ on_hand_quantity: 4, updated_at: new Date() });
    });

    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[2]);
    await seal(f, lineId);

    // Baseline AFTER the ambiguous unit is in place. The settled cohort already
    // carries its one +3 opening movement, and this fixture then added a fourth
    // stowed unit at the bin and raised truth to 4. "Unchanged" is measured from
    // HERE, never from the pre-fixture state: asserting zero movements or an
    // on-hand of 3 would assert the fixture away rather than the refusal.
    const before = await evidence(f);
    expect(before.movements).toHaveLength(1); // baseline guard: the +3 opening leg
    expect(Number(before.movements[0].quantity_delta)).toBe(3);
    expect(onHand(before, f.variantA, 'A-1')).toBe(4);
    expect(stowedAt(before, f.variantA, 'A-1')).toBe(4);

    // Ambiguous cohort membership (unrelated-origin unit at same bin) must fail
    // closed: manual review, no inventory writes, unrelated unit untouched.
    const settled = await withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId));
    expect(settled.status).toBe('manual_review');

    const e = await evidence(f);
    // No ADDITIONAL movement, and no edit to the settled one.
    expect(e.movements).toEqual(before.movements);
    expect(e.stowed).toEqual(before.stowed);
    const unrelated = await withTenant(f.shopId, (trx) =>
      trx('inventory_units').where({ shop_id: f.shopId, id: unrelatedUnitId })
        .first('status', 'current_location_code', 'recount_line_id'));
    expect(unrelated.status).toBe('stowed');
    expect(unrelated.current_location_code).toBe('A-1');
    // Its foreign origin lineage is what the refusal turns on; it must survive.
    expect(unrelated.recount_line_id).toBe(unrelatedLine.recount_line_id);
    expect(onHand(e, f.variantA, 'A-1')).toBe(4);
    expect(stowedAt(e, f.variantA, 'A-1')).toBe(4);
  });

  it('GH1372-SCAN-10 custody established via authorized path is not disturbed by settlement', async () => {
    const f = await createFixture();
    await addProblemBin(f, 'PB-1');

    await settledCohort(f, [[f.variantA, 3]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');
    expect(barcodes).toHaveLength(3);

    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[2]);
    await seal(f, lineId);

    // Custody of a DIFFERENT variant: unrelated on every axis, including the
    // variant the variant-wide fence keys on.
    const held = await placeCustodyUnit(f, f.variantB, 'PB-1', 1);

    const result = await withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId));

    // Settlement proceeds for opening units; custody unit is not disturbed.
    expect(result.status).toBe('committed');
    expect(stowedAt(await evidence(f), f.variantA, 'A-1')).toBe(2);

    const heldUnit = await custodyState(f, held.lasyncroCustodyUnitId);
    expect(heldUnit.status).toBe('held');
    expect(heldUnit.held_placed_at).not.toBeNull();
    expect(heldUnit.current_location_code).toBe('PB-1');
  });

  it('GH1372-SCAN-11 same-variant custody proven to be other stock does not block settlement', async () => {
    const f = await createFixture();
    await addProblemBin(f, 'PB-1');

    await settledCohort(f, [[f.variantA, 3]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');

    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[2]);
    await seal(f, lineId);

    // GH-1372 Step 1: SAME variant as the bin being settled, but the evidence
    // positively proves the task is about other stock — a resolvable identity,
    // placed in PB-1 rather than A-1, receive-anchored rather than part of any
    // opening cohort. Its quantity carries no truth or movement credit at A-1,
    // so the count arithmetic cannot be affected by it.
    const held = await placeCustodyUnit(f, f.variantA, 'PB-1', 1);

    const result = await withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId));

    expect(result.status).toBe('committed');
    const e = await evidence(f);
    expect(onHand(e, f.variantA, 'A-1')).toBe(2);
    expect(stowedAt(e, f.variantA, 'A-1')).toBe(2);

    // The placement is untouched, and the held unit is still not stowed stock.
    const heldUnit = await custodyState(f, held.lasyncroCustodyUnitId);
    expect(heldUnit.status).toBe('held');
    expect(heldUnit.held_placed_at).not.toBeNull();
    expect(heldUnit.current_location_code).toBe('PB-1');
    expect(stowedAt(e, f.variantA, 'PB-1')).toBe(0);
    // Held stock is never credited to the ledger at its custody bin.
    expect(onHand(e, f.variantA, 'PB-1')).toBe(0);
  });

  it('GH1372-SCAN-12 ambiguous same-variant custody with no unit identity still blocks', async () => {
    const f = await createFixture();
    await addProblemBin(f, 'PB-1');

    await settledCohort(f, [[f.variantA, 3]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');

    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[2]);
    await seal(f, lineId);

    // An AGGREGATE exception for this variant: no lasyncro_unit_id, so nothing
    // proves which stock it concerns — it may well be about this very bin.
    // Narrowing is by proof, never by absence of proof, so this must block.
    await withTenant(f.shopId, (trx) => trx('problem_center_tasks').insert({
      problem_task_id: crypto.randomUUID(), shop_id: f.shopId, status: 'open',
      source: 'receive', lasyncro_variant_id: f.variantA,
      exception_type: 'over_delivery', quantity: 1, lasyncro_unit_id: null,
    }));

    const before = await evidence(f);
    await expect(withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId)))
      .rejects.toThrow(/RECOUNT_CUSTODY_ACTIVE_PROBLEM/);

    const after = await evidence(f);
    expect(after.movements).toEqual(before.movements);
    expect(after.stowed).toEqual(before.stowed);
    expect(onHand(after, f.variantA, 'A-1')).toBe(3);
  });

  it('GH1372-SCAN-13 custody at the settled bin itself still blocks', async () => {
    const f = await createFixture();

    await settledCohort(f, [[f.variantA, 3]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');

    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[2]);
    await seal(f, lineId);

    // A real, resolvable receive-held unit has an authorized custody event
    // at A-1. Its identity and task location agree, but it is at the settled
    // bin, so the opt-in discount must still refuse it.
    const held = await placeCustodyUnit(f, f.variantA, 'A-1', 13, true);
    expect((await custodyState(f, held.lasyncroCustodyUnitId)).current_location_code).toBe('A-1');

    // The added held unit makes representation mixed, so settlement correctly
    // refuses before it reaches custody. Check the custody predicate directly
    // to prove this exact, resolvable task remains blocking under the opt-in.
    const custody = await withTenant(f.shopId, (trx) => readCustodyEvidence(
      trx, f.shopId, { lasyncro_variant_id: f.variantA, location_code: 'A-1' },
      [lineId], { excludeProvenElsewhere: true },
    ));
    expect(custody.openProblemTasks).toBe(1);
    expect(custodyBlocker(custody)).toBe('RECOUNT_CUSTODY_ACTIVE_PROBLEM');

    const before = await evidence(f);
    await expect(withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId)))
      .rejects.toThrow(/OPENING_SUPPLEMENT_REPRESENTATION_UNCERTAIN/);
    expect((await evidence(f)).movements).toEqual(before.movements);
  });

  it.each([
    ['variant', 'mismatched variant'],
    ['location', 'mismatched Problem Bin'],
  ])('GH1372-SCAN-14 %s evidence remains blocking', async (kind) => {
    const f = await createFixture();
    await addProblemBin(f, 'PB-1');
    await settledCohort(f, [[f.variantA, 3]]);
    await labelCohort(f, f.variantA, 'A-1');
    const barcodes = await cohortBarcodes(f, f.variantA, 'A-1');
    const created = await supplement(f, 'A-1');
    const lineId = await countWithoutSettling(f, created.recount_task_id, f.variantA, 2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[2]);
    await seal(f, lineId);

    const held = await placeCustodyUnit(f, kind === 'variant' ? f.variantB : f.variantA, 'PB-1', 14);
    await withTenant(f.shopId, (trx) => trx('problem_center_tasks').insert({
      problem_task_id: crypto.randomUUID(), shop_id: f.shopId, status: 'open',
      source: 'pick', lasyncro_variant_id: f.variantA,
      exception_type: 'defect', quantity: 1,
      lasyncro_unit_id: held.lasyncroCustodyUnitId,
      problem_bin_location: kind === 'variant' ? 'PB-1' : 'A-2',
    }));

    const before = await evidence(f);
    await expect(withTenant(f.shopId, (trx) =>
      completeOpeningForTest(trx, f.shopId, created.recount_task_id, f.operatorId)))
      .rejects.toThrow(/RECOUNT_CUSTODY_ACTIVE_PROBLEM/);
    const after = await evidence(f);
    expect(after.movements).toEqual(before.movements);
    expect(after.stowed).toEqual(before.stowed);
    expect(onHand(after, f.variantA, 'A-1')).toBe(3);
  });

});

describe('GH-1372 LU — labelled-unit execution closure', () => {
  /** Real issuance and acknowledgement: what a merchant's labelling produces. */
  async function issueAndAcknowledge(f: Fixture, variantId: string, locationCode: string, quantity: number) {
    const operationId = crypto.randomUUID();
    const issued: any[] = await withTenant(f.shopId, (trx) => issueUnitLabels(trx, {
      shopId: f.shopId, operatorId: f.operatorId, operationId, variantId, locationCode, quantity,
    }));
    for (const row of issued) {
      await withTenant(f.shopId, (trx) => acknowledgeIssuedUnitLabel(
        trx, f.shopId, f.operatorId, operationId, row.lasyncro_unit_id));
    }
  }

  async function labelledCorrection(counted: number) {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    await issueAndAcknowledge(f, f.variantA, 'A-1', 3);
    const barcodes: string[] = await cohortBarcodes(f, f.variantA, 'A-1');
    const created = await supplement(f, 'A-1');
    const taskId = created.recount_task_id as string;
    const lineId = await countWithoutSettling(f, taskId, f.variantA, counted);
    return { f, barcodes, taskId, lineId };
  }

  const addMovement = (trx: any, f: Fixture, variantId: string, code: string, quantity_delta: number) =>
    trx('inventory_movements').insert({
      lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
      shop_id: f.shopId, lasyncro_variant_id: variantId, movement_type: 'reconciliation_correction',
      quantity_delta, reference_type: 'test', reference_id: crypto.randomUUID(),
      location_code: code, platform: 'wms', occurred_at: new Date(), operator_id: f.operatorId,
      triggered_by: 'test',
    });

  const complete = (f: Fixture, taskId: string) => withTenant(f.shopId, (trx) =>
    completeOpeningForTest(trx, f.shopId, taskId, f.operatorId));

  it('GH1372-LU-01 acknowledged labels: scan, seal, complete retires exactly the absent LSU', async () => {
    const { f, barcodes, taskId, lineId } = await labelledCorrection(2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[2]);
    await seal(f, lineId);
    expect((await complete(f, taskId)).status).toBe('committed');
    expect((await cohortBarcodes(f, f.variantA, 'A-1')).sort()).toEqual([barcodes[0], barcodes[2]].sort());
    expect(onHand(await evidence(f), f.variantA, 'A-1')).toBe(2);
    // LU-07 replay: no further movement.
    const after = await evidence(f);
    await complete(f, taskId);
    expect((await evidence(f)).movements).toEqual(after.movements);
  });

  it('GH1372-LU-02 a counted zero seals with no scans and retires the cohort', async () => {
    const { f, taskId, lineId } = await labelledCorrection(0);
    await seal(f, lineId);
    expect((await complete(f, taskId)).status).toBe('committed');
    const e = await evidence(f);
    expect(onHand(e, f.variantA, 'A-1')).toBe(0);
    expect(stowedAt(e, f.variantA, 'A-1')).toBe(0);
  });

  it('GH1372-LU-03 individual unit history refuses the sealed path with no inventory writes', async () => {
    const { f, barcodes, taskId, lineId } = await labelledCorrection(2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[1]);
    await seal(f, lineId);
    await withTenant(f.shopId, async (trx) => {
      const unit = await trx('inventory_units')
        .where({ shop_id: f.shopId, lasyncro_unit_id: barcodes[0] }).first('id');
      await trx('inventory_movements').insert({
        lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
        shop_id: f.shopId, lasyncro_variant_id: f.variantA, movement_type: 'location_transfer',
        quantity_delta: -1, reference_type: 'inventory_unit', reference_id: unit.id,
        location_code: 'A-1', platform: 'wms', occurred_at: new Date(), operator_id: f.operatorId,
        triggered_by: 'test',
      });
    });
    const before = await evidence(f);
    expect((await complete(f, taskId)).status).toBe('manual_review');
    const after = await evidence(f);
    expect(after.movements).toEqual(before.movements);
    expect(after.stowed).toEqual(before.stowed);
  });

  it('GH1372-LU-05 only the current claimant and generation may scan or seal', async () => {
    const { f, barcodes, lineId } = await labelledCorrection(2);
    const claimGeneration = await lineGeneration(f, lineId);
    const call = (over: Record<string, unknown>) => withTenant(f.shopId, (trx) =>
      scanAuthority()(trx, { shopId: f.shopId, recountLineId: lineId, scannedValue: barcodes[0],
        scannedBy: f.operatorId, claimGeneration, ...over }));
    await expect(call({ scannedBy: f.ownerId })).rejects.toThrow(/OPENING_SCAN_NOT_CLAIMANT/);
    await expect(call({ claimGeneration: crypto.randomUUID() })).rejects.toThrow(/OPENING_SCAN_STALE_CLAIM/);
    await expect(withTenant(f.shopId, (trx) => sealAuthority()(trx, {
      shopId: f.shopId, recountLineId: lineId, declaredBy: f.ownerId, claimGeneration,
    }))).rejects.toThrow(/OPENING_SCAN_NOT_CLAIMANT/);
  });

  it('GH1372-LU-06 the count is frozen once sealed', async () => {
    const { f, barcodes, taskId, lineId } = await labelledCorrection(2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[1]);
    await seal(f, lineId);
    await expect(withTenant(f.shopId, async (trx) => recount.recordCount(trx, {
      shopId: f.shopId, recovery: await identity(trx, f.shopId, taskId), recountTaskId: taskId,
      recountLineId: lineId, countedQuantity: 1, countMethod: 'bin_quantity', countedBy: f.operatorId,
    }))).rejects.toThrow(/OPENING_COUNT_SEALED/);
  });

  it('GH1372-LU-03b an unexplained ledger remainder refuses the sealed path with no inventory writes', async () => {
    const { f, barcodes, taskId, lineId } = await labelledCorrection(2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[1]);
    await seal(f, lineId);
    await withTenant(f.shopId, (trx) => addMovement(trx, f, f.variantA, 'A-1', -1));
    const before = await evidence(f);
    expect((await complete(f, taskId)).status).toBe('manual_review');
    const after = await evidence(f);
    expect(after.movements).toEqual(before.movements);
    expect(after.stowed).toEqual(before.stowed);
  });

  it('GH1372-LU-04 a cohort changed after seal refuses with no inventory writes', async () => {
    const { f, barcodes, taskId, lineId } = await labelledCorrection(2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[1]);
    await seal(f, lineId);
    await withTenant(f.shopId, async (trx) => {
      const member = await trx('inventory_units')
        .where({ shop_id: f.shopId, lasyncro_unit_id: barcodes[0] }).first('recount_line_id');
      await trx('inventory_units').insert({
        id: crypto.randomUUID(), lasyncro_unit_id: `LSU-LATE-${f.shopId}`, shop_id: f.shopId,
        lasyncro_variant_id: f.variantA, recount_line_id: member.recount_line_id,
        receive_sequence: 998, source: 'opening_inventory_reconcile', status: 'stowed',
        current_location_code: 'A-1', reprint_count: 0, received_at: new Date(),
      });
      await addMovement(trx, f, f.variantA, 'A-1', 1);
      await trx('inventory_truth')
        .where({ shop_id: f.shopId, lasyncro_variant_id: f.variantA, location_code: 'A-1' })
        .update({ on_hand_quantity: 4, updated_at: new Date() });
    });
    const before = await evidence(f);
    expect((await complete(f, taskId)).status).toBe('manual_review');
    const after = await evidence(f);
    expect(after.movements).toEqual(before.movements);
    expect(after.stowed).toEqual(before.stowed);
  });

  it('GH1372-LU-05b a completed correction accepts no further scan or seal', async () => {
    const { f, barcodes, taskId, lineId } = await labelledCorrection(2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[1]);
    await seal(f, lineId);
    await complete(f, taskId);
    await expect(scan(f, lineId, barcodes[0])).rejects.toThrow(/OPENING_SCAN_TASK_CLOSED/);
    await expect(seal(f, lineId)).rejects.toThrow(/OPENING_SCAN_TASK_CLOSED/);
  });

  it('GH1372-LU-06b a seal refused for a short scan succeeds once the scan is complete', async () => {
    const { f, barcodes, lineId } = await labelledCorrection(2);
    await scan(f, lineId, barcodes[0]);
    await expect(seal(f, lineId)).rejects.toThrow(/OPENING_SCAN_COUNT_MISMATCH/);
    await scan(f, lineId, barcodes[1]);
    expect((await seal(f, lineId)).scanned_units).toBe(2);
  });

  it('GH1372-LU-10b an empty bin refuses an increase while unit-less stock exists outside opening lineage', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    await addMappedBin(f, 'A-3');
    await withTenant(f.shopId, (trx) => trx('inventory_truth').insert({
      shop_id: f.shopId, lasyncro_variant_id: f.variantB, location_code: 'A-3', on_hand_quantity: 2,
      available_quantity: 2, reserved_quantity: 0, committed_quantity: 0, last_evaluated_at: new Date(),
    }));
    const empty = await supplement(f, 'A-2');
    await countWithoutSettling(f, empty.recount_task_id, f.variantB, 1);
    const before = await evidence(f);
    await expect(complete(f, empty.recount_task_id))
      .rejects.toThrow(/OPENING_SUPPLEMENT_REPRESENTATION_UNCERTAIN/);
    expect((await evidence(f)).movements).toEqual(before.movements);
  });

  const statusOf = async (f: Fixture, taskId: string) =>
    (await evidence(f)).tasks.find((t: any) => t.recount_task_id === taskId)?.status;

  it('GH1372-BYPASS-01 a correction in review cannot be committed around settlement', async () => {
    // Counted zero with no sealed scan: the investigation fallback.
    const { f, taskId } = await labelledCorrection(0);
    expect((await complete(f, taskId)).status).toBe('manual_review');
    const before = await evidence(f);
    await expect(withTenant(f.shopId, (trx) => recount.commitRecount(trx, f.shopId, taskId, f.ownerId)))
      .rejects.toMatchObject({ code: 'OPENING_CORRECTION_SETTLEMENT_REQUIRED' });
    expect(await statusOf(f, taskId)).toBe('manual_review');
    expect((await evidence(f)).movements).toEqual(before.movements);
  });

  it('GH1372-BYPASS-02 the ordinary close cannot settle an opening correction', async () => {
    const { f, taskId } = await labelledCorrection(0);
    await expect(withTenant(f.shopId, (trx) => recount.closeCount(trx, f.shopId, taskId, f.operatorId)))
      .rejects.toMatchObject({ code: 'OPENING_CORRECTION_SETTLEMENT_REQUIRED' });
    expect(await statusOf(f, taskId)).not.toBe('committed');
    expect(onHand(await evidence(f), f.variantA, 'A-1')).toBe(3);
  });

  it('GH1372-LU-09 the lines read reports the identity step for resume', async () => {
    const { f, barcodes, taskId, lineId } = await labelledCorrection(2);
    await scan(f, lineId, barcodes[0]);
    const lines: any[] = await withTenant(f.shopId, (trx) => recount.getOperatorLines(trx, f.shopId, taskId));
    expect(lines.find((l) => l.recount_line_id === lineId)).toMatchObject({
      capture_required: true, scanned_units: 1, identity_sealed: false,
    });
  });

  it('GH1372-LU-10 an empty bin refuses an increase while received stock exists', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    await addProblemBin(f, 'PB-1');
    await placeCustodyUnit(f, f.variantB, 'PB-1', 1);
    await addMappedBin(f, 'A-3');
    const created = await supplement(f, 'A-1');
    await countWithoutSettling(f, created.recount_task_id, f.variantA, 3);
    await complete(f, created.recount_task_id);
    // A-2 settled empty; B exists only as received stock.
    const empty = await supplement(f, 'A-2');
    await countWithoutSettling(f, empty.recount_task_id, f.variantB, 1);
    const before = await evidence(f);
    await expect(complete(f, empty.recount_task_id)).rejects.toThrow(
      /OPENING_SUPPLEMENT_REPRESENTATION_UNCERTAIN/);
    expect((await evidence(f)).movements).toEqual(before.movements);
  });
});

describe('GH-1372 REC — recovering an opening correction from review', () => {
  const run = <T>(f: Fixture, fn: (trx: any) => Promise<T>) => withTenant(f.shopId, fn);

  const complete = (f: Fixture, taskId: string) => run(f, (trx) =>
    completeOpeningForTest(trx, f.shopId, taskId, f.operatorId));

  const review = (f: Fixture, taskId: string, lineId: string, decision: 'accept' | 'recount' | 'escalate') =>
    run(f, (trx) => recount.reviewLine(trx, {
      shopId: f.shopId, recountTaskId: taskId, recountLineId: lineId, decision,
      varianceReason: 'count_error', reviewedBy: f.ownerId,
    }));

  const replacementOf = (f: Fixture, lineId: string) => run(f, async (trx) => {
    const rows = await trx('inventory_recount_lines')
      .where({ shop_id: f.shopId, recount_of_line_id: lineId }).pluck('recount_line_id');
    expect(rows).toHaveLength(1);
    return String(rows[0]);
  });

  const countAgain = async (f: Fixture, taskId: string, lineId: string) => {
    await review(f, taskId, lineId, 'recount');
    return replacementOf(f, lineId);
  };

  const record = (f: Fixture, taskId: string, lineId: string, quantity: number) =>
    run(f, async (trx) => recount.recordCount(trx, {
      shopId: f.shopId, recovery: await identity(trx, f.shopId, taskId), recountTaskId: taskId,
      recountLineId: lineId, countedQuantity: quantity, countMethod: 'bin_quantity', countedBy: f.operatorId,
    }));

  const move = (trx: any, f: Fixture, variantId: string, code: string, quantity_delta: number) =>
    trx('inventory_movements').insert({
      lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
      shop_id: f.shopId, lasyncro_variant_id: variantId, movement_type: 'reconciliation_correction',
      quantity_delta, reference_type: 'test', reference_id: crypto.randomUUID(),
      location_code: code, platform: 'wms', occurred_at: new Date(), operator_id: f.operatorId,
      triggered_by: 'test',
    });

  /** One more real unit at A-1: the cohort and the ledger move together. */
  const addUnit = (f: Fixture) => run(f, async (trx) => {
    const member = await trx('inventory_units')
      .where({ shop_id: f.shopId, lasyncro_variant_id: f.variantA, current_location_code: 'A-1' })
      .first('recount_line_id');
    await trx('inventory_units').insert({
      id: crypto.randomUUID(), lasyncro_unit_id: `LSU-LATE-${f.shopId}`, shop_id: f.shopId,
      lasyncro_variant_id: f.variantA, recount_line_id: member.recount_line_id,
      receive_sequence: 998, source: 'opening_inventory_reconcile', status: 'stowed',
      current_location_code: 'A-1', reprint_count: 0, received_at: new Date(),
    });
    await move(trx, f, f.variantA, 'A-1', 1);
    await trx('inventory_truth')
      .where({ shop_id: f.shopId, lasyncro_variant_id: f.variantA, location_code: 'A-1' })
      .update({ on_hand_quantity: 4, updated_at: new Date() });
  });

  async function correction(counted: number, options: { labelled?: boolean; problemBin?: boolean } = {}) {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    if (options.problemBin) {
      await addProblemBin(f, 'PB-1');
      await run(f, (trx) => trx('shop_wms_settings').where({ shop_id: f.shopId })
        .update({ problem_bin_location: 'PB-1', prob_label_sequence: 0 }));
    }
    if (options.labelled !== false) {
      const operationId = crypto.randomUUID();
      const issued: any[] = await run(f, (trx) => issueUnitLabels(trx, {
        shopId: f.shopId, operatorId: f.operatorId, operationId,
        variantId: f.variantA, locationCode: 'A-1', quantity: 3,
      }));
      for (const row of issued) {
        await run(f, (trx) => acknowledgeIssuedUnitLabel(
          trx, f.shopId, f.operatorId, operationId, row.lasyncro_unit_id));
      }
    }
    const barcodes: string[] = await cohortBarcodes(f, f.variantA, 'A-1');
    const taskId = (await supplement(f, 'A-1')).recount_task_id as string;
    const lineId = await countWithoutSettling(f, taskId, f.variantA, counted);
    return { f, barcodes, taskId, lineId };
  }

  const problemTasks = (f: Fixture) => run(f, (trx) => trx('problem_center_tasks')
    .where({ shop_id: f.shopId }).orderBy('created_at')
    .select('status', 'resolution_action', 'exception_type', 'source_exception_id'));

  const report = (f: Fixture, taskId: string) => run(f, (trx) => recount.createRecountFinding(trx, {
    shopId: f.shopId, recountTaskId: taskId, reportedBy: f.operatorId,
    finding: {
      clientEventId: crypto.randomUUID(), recountLineId: null, lasyncroVariantId: f.variantB,
      locationCode: 'A-1', findingType: 'unexpected_item', quantity: 1, notes: 'seen on shelf',
    } as any,
  }));

  const findingRows = (f: Fixture) => run(f, (trx) => trx('inventory_recount_findings')
    .where({ shop_id: f.shopId }).orderBy('recount_finding_id').select('*'));

  it('GH1372-REC-01 a counted zero with no variance can be counted again and settled', async () => {
    const { f, taskId, lineId } = await correction(0);
    expect((await complete(f, taskId)).status).toBe('manual_review');
    const next = await countAgain(f, taskId, lineId);
    await record(f, taskId, next, 0);
    await seal(f, next);
    expect((await complete(f, taskId)).status).toBe('committed');
    expect(onHand(await evidence(f), f.variantA, 'A-1')).toBe(0);
  });

  it('GH1372-REC-02/11 an escalated line is recounted; settlement closes only its own investigation', async () => {
    const { f, barcodes, taskId, lineId } = await correction(2, { problemBin: true });
    await run(f, (trx) => trx('problem_center_tasks').insert({
      shop_id: f.shopId, status: 'open', source: 'count', source_exception_id: crypto.randomUUID(),
      lasyncro_variant_id: f.variantB, quantity: 1, exception_type: 'opening_cohort_identity',
      problem_bin_location: 'PB-1', notes: 'another count',
    }));
    expect((await complete(f, taskId)).status).toBe('manual_review');
    const next = await countAgain(f, taskId, lineId);
    const open = (await problemTasks(f)).filter((t: any) => t.source_exception_id === lineId);
    expect(open.map((t: any) => t.status)).toEqual(['open']);
    await record(f, taskId, next, 2);
    await scan(f, next, barcodes[0]);
    await scan(f, next, barcodes[1]);
    await seal(f, next);
    const movementsBefore = (await evidence(f)).movements.length;
    expect((await complete(f, taskId)).status).toBe('committed');
    const tasks = await problemTasks(f);
    expect(tasks.find((t: any) => t.source_exception_id === lineId))
      .toMatchObject({ status: 'resolved', resolution_action: 'opening_correction_settled' });
    expect(tasks.filter((t: any) => t.status === 'open')).toHaveLength(1);
    expect((await evidence(f)).movements).toHaveLength(movementsBefore + 1);
    await complete(f, taskId);
    expect((await evidence(f)).movements).toHaveLength(movementsBefore + 1);
    expect(await problemTasks(f)).toEqual(tasks);
  });

  it('GH1372-REC-03 a unit scanned in the sealed first count and now missing settles', async () => {
    const { f, barcodes, taskId, lineId } = await correction(2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[1]);
    await seal(f, lineId);
    await addUnit(f);
    expect((await complete(f, taskId)).status).toBe('manual_review');
    const next = await countAgain(f, taskId, lineId);
    await record(f, taskId, next, 2);
    await scan(f, next, barcodes[0]);
    await scan(f, next, barcodes[2]);
    await seal(f, next);
    expect((await complete(f, taskId)).status).toBe('committed');
    expect((await cohortBarcodes(f, f.variantA, 'A-1')).sort()).toEqual([barcodes[0], barcodes[2]].sort());
  });

  it('GH1372-REC-04 after an unsealed count the old line refuses and the new one starts empty', async () => {
    const { f, barcodes, taskId, lineId } = await correction(2);
    await scan(f, lineId, barcodes[0]);
    expect((await complete(f, taskId)).status).toBe('manual_review');
    const next = await countAgain(f, taskId, lineId);
    await expect(scan(f, lineId, barcodes[1])).rejects.toThrow(/OPENING_SCAN_LINE_REPLACED/);
    await expect(seal(f, lineId)).rejects.toThrow(/OPENING_SCAN_LINE_REPLACED/);
    await record(f, taskId, next, 2);
    expect(await scan(f, next, barcodes[1])).toEqual({ scanned_units: 1 });
  });

  it('GH1372-REC-05 a contested count settles after a fresh recount', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    const taskId = (await supplement(f, 'A-1')).recount_task_id as string;
    await run(f, (trx) => recount.claimRecountTask(trx, f.shopId, taskId, f.operatorId));
    const line = await run(f, (trx) => recount.addOpeningInventoryRecountLine(trx, {
      shopId: f.shopId, recountTaskId: taskId, lasyncroVariantId: f.variantA, addedBy: f.operatorId,
    }));
    await addUnit(f);
    await record(f, taskId, line.recount_line_id, 3);
    expect((await complete(f, taskId)).status).toBe('manual_review');
    const next = await countAgain(f, taskId, line.recount_line_id);
    await record(f, taskId, next, 3);
    expect((await complete(f, taskId)).status).toBe('committed');
    expect(onHand(await evidence(f), f.variantA, 'A-1')).toBe(3);
  });

  it('GH1372-REC-06/07 accept, escalate, commit and close refuse; a repeated recount adds one line', async () => {
    const { f, taskId, lineId } = await correction(2);
    await complete(f, taskId);
    const before = await evidence(f);
    for (const attempt of [
      () => review(f, taskId, lineId, 'accept'),
      () => review(f, taskId, lineId, 'escalate'),
      () => run(f, (trx) => recount.commitRecount(trx, f.shopId, taskId, f.ownerId)),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ code: 'OPENING_CORRECTION_SETTLEMENT_REQUIRED' });
    }
    expect((await evidence(f)).movements).toEqual(before.movements);
    await countAgain(f, taskId, lineId);
    await expect(review(f, taskId, lineId, 'recount')).rejects.toThrow(/not in review/);
    await replacementOf(f, lineId);
  });

  it('GH1372-REC-09 an initial opening count keeps the ordinary review rules', async () => {
    const f = await createFixture();
    const started = await startShopOpeningInventory(
      { shopId: f.shopId, createdBy: f.ownerId, assignedTo: f.operatorId },
      { readLocationPage: emptyMappedLocationReader });
    const taskId = started.bins.find((b: any) => b.location_code === 'A-1')!.recount_task_id as string;
    const lineId = await countWithoutSettling(f, taskId, f.variantA, 0);
    await report(f, taskId);
    expect((await complete(f, taskId)).status).toBe('manual_review');
    const view: any = await run(f, (trx) => recount.getReviewLines(trx, f.shopId, taskId));
    expect(view.task.opening_correction).toBe(false);
    await expect(review(f, taskId, lineId, 'recount'))
      .rejects.toMatchObject({ code: 'RECOUNT_LINE_NO_DISCREPANCY' });
  });

  it('GH1372-REC-12/13 reviewed findings stay on record without blocking; a new one does', async () => {
    const { f, taskId, lineId } = await correction(3, { labelled: false });
    await report(f, taskId);
    expect((await complete(f, taskId)).status).toBe('manual_review');
    const view: any = await run(f, (trx) => recount.getReviewLines(trx, f.shopId, taskId));
    expect(view.task.opening_correction).toBe(true);
    expect(view.findings).toEqual([expect.objectContaining({ finding_type: 'unexpected_item', quantity: 1 })]);
    const recorded = await findingRows(f);
    const next = await countAgain(f, taskId, lineId);
    await record(f, taskId, next, 3);
    await report(f, taskId);
    expect((await complete(f, taskId)).status).toBe('manual_review');
    const third = await countAgain(f, taskId, next);
    await record(f, taskId, third, 3);
    expect((await complete(f, taskId)).status).toBe('committed');
    const after = await findingRows(f);
    expect(after).toHaveLength(2);
    expect(after).toEqual(expect.arrayContaining(recorded));
    const audited = await run(f, (trx) => trx('operator_audit_log')
      .where({ shop_id: f.shopId, entity_id: taskId }).pluck('metadata'));
    const ids = audited.flatMap((m: any) =>
      (typeof m === 'string' ? JSON.parse(m) : m).acknowledgedFindingIds ?? []);
    expect(new Set(ids)).toEqual(new Set(after.map((r: any) => r.recount_finding_id)));
  });

  it('GH1372-REC-14 a second correction of the same bin settles on its own scan', async () => {
    const { f, barcodes, taskId, lineId } = await correction(2);
    await scan(f, lineId, barcodes[0]);
    await scan(f, lineId, barcodes[1]);
    await seal(f, lineId);
    expect((await complete(f, taskId)).status).toBe('committed');

    // The unit the first correction saw is the one now missing.
    const second = (await supplement(f, 'A-1')).recount_task_id as string;
    const secondLine = await countWithoutSettling(f, second, f.variantA, 1);
    await scan(f, secondLine, barcodes[0]);
    await seal(f, secondLine);
    expect((await complete(f, second)).status).toBe('committed');
    expect(await cohortBarcodes(f, f.variantA, 'A-1')).toEqual([barcodes[0]]);
    expect(onHand(await evidence(f), f.variantA, 'A-1')).toBe(1);
  });

  it('GH1372-LU-03c a cohort with pick lineage goes to review with no inventory writes', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 3]]);
    await run(f, async (trx) => {
      const now = new Date();
      const [orderId, lineItemId, batchId, scanId] = [0, 1, 2, 3].map(() => crypto.randomUUID());
      const variant = await trx('variants').where({ lasyncro_variant_id: f.variantA }).first('lasyncro_product_id');
      const unit = await trx('inventory_units')
        .where({ shop_id: f.shopId, lasyncro_variant_id: f.variantA, current_location_code: 'A-1' })
        .first('lasyncro_unit_id');
      await trx('orders').insert({
        lasyncro_order_id: orderId, shop_id: f.shopId, payment_state: 'paid', currency: 'USD',
        total_price: '10.00', subtotal_price: '10.00', total_tax: '0.00',
        order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
      });
      await trx('order_line_items').insert({
        lasyncro_line_item_id: lineItemId, lasyncro_order_id: orderId,
        lasyncro_product_id: variant.lasyncro_product_id, lasyncro_variant_id: f.variantA,
        title: 'Picked line', quantity: 1, unit_price: '10.00', line_total: '10.00',
        created_at: now, updated_at: now,
      });
      await trx('pick_batches').insert({
        pick_batch_id: batchId, shop_id: f.shopId, status: 'picking', release_trigger: 'manual',
        max_line_items: 10, total_line_items: 1, total_units: 1, released_at: now,
        picked_by: f.operatorId, pick_last_activity_at: now,
      });
      await trx('pick_scan_log').insert({
        scan_id: scanId, shop_id: f.shopId, pick_batch_id: batchId, lasyncro_line_item_id: lineItemId,
        lasyncro_variant_id: f.variantA, location_code: 'A-1', quantity_confirmed: 1,
        status: 'confirmed', scanned_by: f.operatorId, scanned_at: now,
      });
      await trx('pick_scan_unit_lineage').insert({
        scan_id: scanId, shop_id: f.shopId, lasyncro_unit_id: unit.lasyncro_unit_id,
      });
    });
    const taskId = (await supplement(f, 'A-1')).recount_task_id as string;
    await countWithoutSettling(f, taskId, f.variantA, 2);
    const before = await evidence(f);
    expect((await complete(f, taskId)).status).toBe('manual_review');
    expect((await evidence(f)).movements).toEqual(before.movements);
    expect((await evidence(f)).stowed).toEqual(before.stowed);
  });
});

describe('GH-1372 Issue C correction reference authority', () => {
  it('DP-07: an existing zero projection is a real reference for a selected product', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 2]]);
    const first = await supplement(f, 'A-1');
    await countAndSettle(f, first.recount_task_id, [[f.variantA, 0]]);
    const correction = await supplement(f, 'A-1');
    await withTenant(f.shopId, (trx) => recount.claimRecountTask(trx, f.shopId, correction.recount_task_id, f.operatorId));
    await withTenant(f.shopId, (trx) => recount.addOpeningInventoryRecountLine(trx, {
      shopId: f.shopId, recountTaskId: correction.recount_task_id, lasyncroVariantId: f.variantA, addedBy: f.operatorId,
    }));
    const lines = await withTenant(f.shopId, (trx) => recount.getOperatorLines(trx, f.shopId, correction.recount_task_id));
    const line = lines.find((entry: any) => entry.lasyncro_variant_id === f.variantA);
    expect(line).toMatchObject({ reference_quantity: 0, removal_eligible: true });
    const before = await evidence(f);
    await withTenant(f.shopId, async trx => recount.removeOpeningInventoryRecountLine(trx, {
      shopId: f.shopId, recountTaskId: correction.recount_task_id, recountLineId: line.recount_line_id,
      removedBy: f.operatorId, claimGeneration: (await identity(trx, f.shopId, correction.recount_task_id)).claim_generation,
    }));
    const after = await evidence(f);
    expect(after.truth).toEqual(before.truth);
    expect(after.movements).toEqual(before.movements);
    expect(after.stowed).toEqual(before.stowed);
    expect(after.lines.some((entry: any) => entry.recount_line_id === line.recount_line_id)).toBe(false);
  });

  it('DP-01/07: an absent selected product has no reference while settled stock keeps its reference', async () => {
    const f = await createFixture();
    await settledCohort(f, [[f.variantA, 2]]);
    const correction = await supplement(f, 'A-1');
    await withTenant(f.shopId, (trx) => recount.claimRecountTask(trx, f.shopId, correction.recount_task_id, f.operatorId));
    await withTenant(f.shopId, (trx) => recount.addOpeningInventoryRecountLine(trx, {
      shopId: f.shopId, recountTaskId: correction.recount_task_id, lasyncroVariantId: f.variantB, addedBy: f.operatorId,
    }));
    const lines = await withTenant(f.shopId, (trx) => recount.getOperatorLines(trx, f.shopId, correction.recount_task_id));
    expect(lines.find((line: any) => line.lasyncro_variant_id === f.variantA)?.reference_quantity).toBe(2);
    expect(lines.find((line: any) => line.lasyncro_variant_id === f.variantB)?.reference_quantity).toBeNull();
  });
});

// Existing settlement contracts exercise the current claim generation.
async function completeOpeningForTest(trx: any, shopId: number, taskId: string, userId: number) {
  const task = await trx('inventory_recount_tasks').where({ shop_id: shopId, recount_task_id: taskId }).first('claim_generation');
  return recount.completeOpeningInventoryBin(trx, shopId, taskId, userId, task?.claim_generation ?? '00000000-0000-4000-8000-000000000000');
}

/**
 * D6 — settling a fulfilment review by counting (R01–R24). Real PostgreSQL (disposable synchroflow_test_* only). Deliveries
 * enter through the real ingress and projection; counts run through the real recount services. Only Shopify Admin
 * GraphQL is replaced.
 */
const mockShopify = jest.fn();
jest.mock('api-src/services/shopify/shopifyClient.service', () => ({
  ...jest.requireActual('api-src/services/shopify/shopifyClient.service'),
  createShopifyGraphQLClient: () => ({ request: (...args: unknown[]) => mockShopify(...args) }),
}));
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(undefined),
}));

import crypto from 'crypto';
import knexFactory from 'knex';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { rebuildInventoryProjectionForVariants } from 'api-src/services/inventory/rebuildInventoryProjection';
import {
  claimRecountTask, closeCount, commitRecount, createRecountTask, recordCount, recordOpeningSupplementUnitScan,
  reviewLine, sealOpeningSupplementIdentityCapture,
} from 'api-src/services/wms/inventoryRecount.service';
import {
  finalizeFulfillmentReconciliationRecount, requestFulfillmentReconciliationRecount,
} from 'api-src/services/wms/fulfillmentReconciliationConflict.service';
import { inspectFreeStowQuantity } from 'api-src/services/wms/freeStow.service';
import { batchConfirmUnits, issueReconciledUnits } from 'api-src/services/wms/inventoryUnit.service';
import { assertLocationLifecycleEligible } from 'api-src/services/inventory/locationLifecycleEligibility.service';
import { down, up } from '../../../apps/backend/migrations/20270112120000_0288_review_count_settlement';
import { ago, drain, numericId, pickAndOpenPack, post, seed, type Order } from './order-amendment.fixture';

jest.setTimeout(300_000);
let base: Order;
/** The Shopify Location the fixture warehouse is mapped to; these fulfilments ship from it. */
const LOCATION = 7001;
beforeAll(async () => {
  if (!/^synchroflow_test_[A-Za-z0-9_]+$/.test(process.env.PGDATABASE ?? '')) throw new Error('disposable database required');
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'd6-test-webhook-secret';
  process.env.SHOPIFY_API_SECRET ||= 'd6-test-api-secret';
  base = await seed(1);
  await withTenant(base.shopId, (trx: any) => trx('warehouses').where({ shop_id: base.shopId }).update({ external_location_id: String(LOCATION) }));
  // Escalating a count needs a Problem Bin.
  await withTenant(base.shopId, async (trx: any) => {
    const root = await trx('warehouses').where({ shop_id: base.shopId, is_default: true }).first('warehouse_id', 'root_location_code');
    await trx('warehouse_locations').insert({
      shop_id: base.shopId, warehouse_id: root.warehouse_id, location_code: 'D6S-PB', type: 'bin',
      parent_location_code: root.root_location_code, active: true, zone_type: 'problem',
    });
    await trx('shop_wms_settings').insert({ shop_id: base.shopId, problem_bin_location: 'D6S-PB', bootstrap_model: 'legacy_opening_balance_v1' })
      .onConflict('shop_id').merge(['problem_bin_location']);
  });
});
afterAll(() => db.destroy());
beforeEach(() => mockShopify.mockReset());

const T = <R>(fn: (trx: any) => Promise<R>) => withTenant(base.shopId, fn) as Promise<R>;
const owner = () => base.fx.shop.ownerId;

type Product = { variantId: string; productId: string; bins: string[] };
let serial = 0;

/** A new product whose recorded stock is only in new pick bins, one per quantity given, an hour old. */
async function product(...quantities: number[]): Promise<Product> {
  const p = { variantId: crypto.randomUUID(), productId: crypto.randomUUID(), bins: quantities.map(() => `D6S-${++serial}`) };
  await T(async (trx) => {
    const shop = { shop_id: base.shopId };
    const root = await trx('warehouses').where({ ...shop, is_default: true }).first('warehouse_id', 'root_location_code');
    await trx('products').insert({ ...shop, lasyncro_product_id: p.productId, title: 'D6S', status: 'active', product_type: 'physical' });
    await trx('variants').insert({
      ...shop, lasyncro_variant_id: p.variantId, lasyncro_product_id: p.productId, sku: `D6S-${p.variantId.slice(0, 8)}`,
      title: 'D6S', unit_cost: '3.00', status: 'active', barcode: `D6S${p.variantId.slice(0, 8)}`,
    });
    await trx('warehouse_locations').insert(p.bins.map((code) => ({
      ...shop, warehouse_id: root.warehouse_id, location_code: code, type: 'bin',
      parent_location_code: root.root_location_code, active: true, zone_type: 'pick',
    })));
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    const stock = quantities.map((quantity, i) => ({
      ...shop, lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
      lasyncro_variant_id: p.variantId, location_code: p.bins[i], movement_type: 'manual_adjustment', quantity_delta: quantity,
      reference_type: 'test_fixture', reference_id: crypto.randomUUID(), platform: 'wms', triggered_by: 'test_fixture',
      occurred_at: ago(3600), created_at: ago(3600),
    })).filter((row) => row.quantity_delta !== 0);
    if (stock.length > 0) await trx('inventory_movements').insert(stock);
    await rebuildInventoryProjectionForVariants(base.shopId, [p.variantId], trx, new Date());
  });
  return p;
}
const order = (p: Product, quantity = 1): Promise<Order> => seed(quantity, {
  ...base.fx, variants: [{ lasyncro_variant_id: p.variantId, lasyncro_product_id: p.productId }],
} as Order['fx']);

/** Shopify reports the whole order fulfilled at `at`. */
const fulfil = (o: Order, at: string) => drain(o, async () => {
  const payload = {
    id: numericId(), order_id: Number(o.externalOrderId), status: 'success', created_at: at, updated_at: at, location_id: LOCATION,
    line_items: [{ id: Number(o.lineGid.split('/').pop()), quantity: o.quantity, variant_id: null }],
  };
  expect((await post(o, 'fulfillments/create', payload, `d6s-${crypto.randomUUID()}`)).status).toBe(200);
});

const operation = (generation: string | null) => ({ operation_id: crypto.randomUUID(), claim_generation: generation });
const linesOf = (taskId: string): Promise<any[]> => T((trx) => trx('inventory_recount_lines as l')
  .where({ 'l.shop_id': base.shopId, 'l.recount_task_id': taskId })
  .whereNotExists(function counted() {
    this.select(trx.raw('1')).from('inventory_recount_lines as n').whereRaw('n.recount_of_line_id = l.recount_line_id');
  }).select('l.*'));

/** Claim, count each bin as `found`, and close the count. */
async function countOnly(taskId: string, p: Product, found: Record<string, number>, scans?: Record<string, string[]>) {
  const by = owner();
  const status = (await T((trx) => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first('status', 'claim_generation'))) as any;
  const claimed: any = status.status === 'counting' ? status
    : await T((trx) => claimRecountTask(trx, base.shopId, taskId, by, operation(null)));
  for (const line of (await linesOf(taskId)).filter((l) => l.lasyncro_variant_id === p.variantId && l.counted_quantity === null)) {
    await T((trx) => recordCount(trx, {
      shopId: base.shopId, recountTaskId: taskId, recountLineId: line.recount_line_id, countMethod: 'bin_quantity',
      countedBy: by, countedQuantity: found[line.location_code], recovery: operation(claimed.claim_generation),
    }));
    const units = scans?.[line.location_code];
    if (!units) continue;
    const at = { shopId: base.shopId, recountLineId: line.recount_line_id, claimGeneration: claimed.claim_generation };
    for (const scannedValue of units) await T((trx) => recordOpeningSupplementUnitScan(trx, { ...at, scannedValue, scannedBy: by }));
    await T((trx) => sealOpeningSupplementIdentityCapture(trx, { ...at, declaredBy: by }));
  }
  await T((trx) => closeCount(trx, base.shopId, taskId, by, operation(claimed.claim_generation)));
}
const createCount = (codes: string[]): Promise<string> => T((trx) => createRecountTask(trx, {
  shopId: base.shopId, scope: 'locations', createdBy: owner(), locationCodes: codes,
})).then((t: any) => t.recount_task_id);
const codesOf = (error: any): string => (error.lines ?? []).map((l: any) => l.code).join() || error.code || String(error);
const review = (taskId: string, lineId: string, decision: 'accept' | 'recount' | 'escalate'): Promise<string> => T((trx) => reviewLine(trx, {
  shopId: base.shopId, recountTaskId: taskId, recountLineId: lineId, decision,
  varianceReason: 'unrecorded_external_workflow', notes: 'D6', reviewedBy: owner(),
})).then(() => 'ok', codesOf);
/** What the commit route does: corrections and the reviews they settle, in one transaction. */
const commit = (taskId: string): Promise<string> => T(async (trx) => {
  const committed = await commitRecount(trx, base.shopId, taskId, owner());
  if (!(committed as any).replayed) await finalizeFulfillmentReconciliationRecount(trx, { shopId: base.shopId, recountTaskId: taskId, resolvedBy: owner() });
}).then(() => 'committed', codesOf);
const settle = (taskId: string) => T((trx) =>
  finalizeFulfillmentReconciliationRecount(trx, { shopId: base.shopId, recountTaskId: taskId, resolvedBy: owner() }));

/** Count, accept every difference and commit. */
async function count(p: Product, found: Record<string, number>, scans?: Record<string, string[]>): Promise<string> {
  const taskId = await createCount(Object.keys(found));
  await countOnly(taskId, p, found, scans);
  return decide(taskId);
}
/** Accept every difference, commit, and settle, as the owner does. */
async function decide(taskId: string): Promise<string> {
  const varied = (await linesOf(taskId)).filter((l) => Number(l.variance) !== 0);
  for (const line of varied) {
    const outcome = await review(taskId, line.recount_line_id, 'accept');
    if (outcome !== 'ok') return outcome;
  }
  if (varied.length > 0) return commit(taskId);
  await settle(taskId);
  return 'committed';
}

const onHand = (p: Product): Promise<number> => T((trx) => trx('inventory_truth')
  .where({ shop_id: base.shopId, lasyncro_variant_id: p.variantId }).sum({ n: 'on_hand_quantity' }).first()).then((r: any) => Number(r.n));
const reviews = (o: Order): Promise<string[]> => T((trx) => trx('inventory_reconciliation_conflicts')
  .where({ lasyncro_line_item_id: o.lineId }).orderBy('created_at').pluck('status'));

// ── unit-tracked stock ───────────────────────────────────────────────────────

type Unit = { id: string; lasyncro_unit_id: string; status: string; current_location_code: string | null; [k: string]: any };
const units = (p: Product): Promise<Unit[]> => T((trx) => trx('inventory_units')
  .where({ shop_id: base.shopId, lasyncro_variant_id: p.variantId }).orderBy('receive_sequence').select('*'));
const stowed = async (p: Product) => (await units(p)).filter((u) => u.status === 'stowed');
const ids = (list: Unit[]) => list.map((u) => u.lasyncro_unit_id);

/** Stock issued by a settled opening count: one unit record each, no label. */
async function opening(quantity: number): Promise<Product> {
  const p = await product(0);
  await T(async (trx) => {
    const root = await trx('warehouses').where({ shop_id: base.shopId, is_default: true }).first('warehouse_id');
    const at = new Date(Date.now() - 3_600_000);
    const [task] = await trx('inventory_recount_tasks').insert({
      shop_id: base.shopId, warehouse_id: root.warehouse_id, label: `D6S-O-${serial}`, scope: 'location', purpose: 'opening_inventory',
      scope_location_code: p.bins[0], status: 'committed', blind: true, created_by: owner(), counted_at: at, committed_at: at,
    }).returning('recount_task_id');
    const [line] = await trx('inventory_recount_lines').insert({
      shop_id: base.shopId, recount_task_id: task.recount_task_id, lasyncro_variant_id: p.variantId, location_code: p.bins[0],
      expected_quantity: 0, counted_quantity: quantity, variance: quantity, count_method: 'bin_quantity', counted_by: owner(), counted_at: at,
    }).returning('recount_line_id');
    await addStock(trx, p, quantity, 'opening_inventory_reconcile', 'recount_line', line.recount_line_id);
    await issueReconciledUnits(trx, {
      shopId: base.shopId, recountLineId: line.recount_line_id, lasyncroVariantId: p.variantId, quantity,
      currentLocationCode: p.bins[0], canonicalizedAt: at,
    });
  });
  return p;
}
async function addStock(trx: any, p: Product, quantity: number, type: string, referenceType: string, referenceId: string) {
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  await trx('inventory_movements').insert({
    lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(), shop_id: base.shopId,
    lasyncro_variant_id: p.variantId, location_code: p.bins[0], movement_type: type, quantity_delta: quantity,
    reference_type: referenceType, reference_id: referenceId, platform: 'wms', triggered_by: 'test_fixture',
    occurred_at: ago(3600), created_at: ago(3600),
  });
  await rebuildInventoryProjectionForVariants(base.shopId, [p.variantId], trx, new Date());
}
/** Received stock already stowed in the product's first bin; `labelled` as Receive leaves it. */
async function receive(p: Product, quantity: number, labelled = true): Promise<string> {
  return T(async (trx) => {
    const shop = { shop_id: base.shopId };
    const [supplier] = await trx('suppliers').insert({ ...shop, name: `D6S ${++serial}`, active: true }).returning('id');
    const [po] = await trx('purchase_orders').insert({ ...shop, supplier_id: supplier.id, status: 'shipped' }).returning('id');
    const [item] = await trx('purchase_order_line_items').insert({
      ...shop, po_id: po.id, lasyncro_variant_id: p.variantId, description: 'D6S', quantity_ordered: quantity, quantity_received: quantity,
    }).returning('id');
    const [job] = await trx('receive_jobs').insert({ ...shop, po_id: po.id, status: 'closed', total_variants: 1, total_units: quantity }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines').insert({
      ...shop, receive_job_id: job.receive_job_id, po_line_item_id: item.id, lasyncro_variant_id: p.variantId,
      quantity_expected: quantity, quantity_accepted: quantity, inspection_complete: true,
    }).returning('receive_job_line_id');
    await batchConfirmUnits(trx, { shopId: base.shopId, receiveJobLineId: line.receive_job_line_id, lasyncroVariantId: p.variantId, quantity, createdBy: owner() });
    await trx('inventory_units').where({ ...shop, receive_job_line_id: line.receive_job_line_id })
      .update({ status: 'stowed', current_location_code: p.bins[0], ...(labelled ? { label_printed_at: new Date() } : {}) });
    await addStock(trx, p, quantity, 'manual_adjustment', 'test_fixture', crypto.randomUUID());
    return line.receive_job_line_id as string;
  });
}
const label = (list: Unit[]) => T((trx) => trx('inventory_units').whereIn('id', list.map((u) => u.id)).update({ label_printed_at: new Date() }));

/** An order whose fulfilment is under review because its bin was counted since. */
async function underReview(p: Product, quantity = 1): Promise<Order> {
  const o = await order(p, quantity);
  const at = ago(0);
  const now = Object.fromEntries(await T((trx) => trx('inventory_truth')
    .where({ shop_id: base.shopId, lasyncro_variant_id: p.variantId }).whereIn('location_code', p.bins)
    .select('location_code', 'on_hand_quantity')).then((rows: any) => rows.map((r: any) => [r.location_code, Number(r.on_hand_quantity)])));
  expect(await count(p, now)).toBe('committed');
  await fulfil(o, at);
  expect(await reviews(o)).toEqual(['open']);
  return o;
}
const conflictOf = (o: Order): Promise<any> => T((trx) => trx('inventory_reconciliation_conflicts')
  .where({ lasyncro_line_item_id: o.lineId }).first('*'));
const movements = (p: Product): Promise<any[]> => T((trx) => trx('inventory_movements')
  .where({ shop_id: base.shopId, lasyncro_variant_id: p.variantId }).orderBy('lasyncro_inventory_movement_id').select('*'));
const corrections = async (p: Product) => (await movements(p)).filter((m) => m.movement_type === 'reconciliation_correction').map((m) => Number(m.quantity_delta));
const cost = (p: Product) => T((trx) => trx('variants').where({ lasyncro_variant_id: p.variantId }).first('unit_cost')).then((r: any) => String(r.unit_cost));
const reserved = (p: Product): Promise<number> => T((trx) => trx('inventory_truth')
  .where({ shop_id: base.shopId, lasyncro_variant_id: p.variantId }).sum({ n: 'reserved_quantity' }).first()).then((r: any) => Number(r.n));

describe('opening stock without labels', () => {
  it('R01, R08, R21: a shortage is corrected once and in full, the review closes, and the records equal the count', async () => {
    const p = await opening(5);
    const o = await underReview(p);
    const before = { units: await units(p), movements: await movements(p), cost: await cost(p) };
    expect(await count(p, { [p.bins[0]]: 2 })).toBe('committed');
    expect({ onHand: await onHand(p), corrections: await corrections(p), review: await reviews(o), records: (await stowed(p)).length, reserved: await reserved(p) })
      .toEqual({ onHand: 2, corrections: [-3], review: ['resolved'], records: 2, reserved: 0 });
    const after = await units(p);
    for (const old of before.units) {
      expect(after.find((u) => u.id === old.id)).toMatchObject({
        status: 'opening_superseded', current_location_code: null, recount_line_id: old.recount_line_id, source: old.source, received_at: old.received_at,
      });
    }
    const receipt: any = await T((trx) => trx('opening_cohort_supersession_receipts').where({ lasyncro_variant_id: p.variantId }).first('*'));
    expect(receipt).toMatchObject({ original_quantity: 5, counted_quantity: 2, supplements_task_id: null });
    expect([...receipt.cohort_unit_ids].sort()).toEqual(before.units.map((u) => u.id).sort());
    expect(await movements(p)).toEqual(expect.arrayContaining(before.movements));
    expect(await cost(p)).toBe(before.cost);
  });

  it('R21: the reissued records can still be moved by quantity', async () => {
    const p = await opening(4);
    await underReview(p);
    expect(await count(p, { [p.bins[0]]: 3 })).toBe('committed');
    const elsewhere = await product(0);
    const barcode = `D6S${p.variantId.slice(0, 8)}`;
    await expect(T((trx) => inspectFreeStowQuantity(trx, base.shopId, p.bins[0], elsewhere.bins[0], barcode, owner()))).resolves.toBeDefined();
  });

  it('R01: the same bin can be corrected again under a later review, down to nothing, and then retired (R21)', async () => {
    const p = await opening(4);
    await underReview(p);
    expect(await count(p, { [p.bins[0]]: 3 })).toBe('committed');
    const later = await underReview(p);
    expect(await count(p, { [p.bins[0]]: 0 })).toBe('committed');
    expect({ onHand: await onHand(p), records: (await stowed(p)).length, review: await reviews(later) })
      .toEqual({ onHand: 0, records: 0, review: ['resolved'] });
    await expect(T((trx) => assertLocationLifecycleEligible(trx, base.shopId, [p.bins[0]]))).resolves.toBeUndefined();
  });

  it('R09: units already deducted automatically are not deducted again', async () => {
    const p = await opening(5);
    const deducted = await order(p);
    await fulfil(deducted, new Date().toISOString());
    expect({ onHand: await onHand(p), records: (await stowed(p)).length }).toEqual({ onHand: 4, records: 5 });
    await underReview(p);
    expect(await count(p, { [p.bins[0]]: 3 })).toBe('committed');
    expect({ onHand: await onHand(p), corrections: await corrections(p), records: (await stowed(p)).length })
      .toEqual({ onHand: 3, corrections: [-1], records: 3 });
  });

  it('R20: records no recorded deduction explains, or a unit with its own history, refuse; nothing is written', async () => {
    const extra = await opening(4);
    await T((trx) => addStock(trx, extra, -1, 'shrinkage', 'test_fixture', crypto.randomUUID()));
    await underReview(extra);
    const history = await opening(4);
    const [scanned] = await units(history);
    await T(async (trx) => {
      const holding = await trx('warehouse_locations').where({ shop_id: base.shopId, location_code: 'D6S-PB' }).first('location_code');
      for (const [code, delta] of [[history.bins[0], -1], [holding.location_code, 1], [holding.location_code, -1], [history.bins[0], 1]] as const) {
        await trx('inventory_movements').insert({
          lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(), shop_id: base.shopId,
          lasyncro_variant_id: history.variantId, location_code: code, movement_type: delta < 0 ? 'shrinkage' : 'manual_adjustment', quantity_delta: delta,
          reference_type: 'inventory_unit', reference_id: scanned.id, platform: 'wms', triggered_by: `test_fixture_${code}_${delta}`,
          occurred_at: ago(1800), created_at: ago(1800),
        });
      }
    });
    await underReview(history);
    for (const [p, found] of [[extra, 2], [history, 3]] as const) {
      const before = [await units(p), await movements(p)];
      expect(await count(p, { [p.bins[0]]: found })).not.toBe('committed');
      expect([await units(p), await movements(p)]).toEqual(before);
    }
  });

  it('R05: a label issued but not confirmed protects its unit', async () => {
    const p = await opening(3);
    const [unit] = await units(p);
    await T(async (trx) => {
      const truth = await trx('inventory_truth').where({ shop_id: base.shopId, lasyncro_variant_id: p.variantId }).first('updated_at');
      await trx('unit_label_issuances').insert({
        shop_id: base.shopId, unit_id: unit.id, operation_id: crypto.randomUUID(), operator_id: owner(), variant_id: p.variantId,
        location_code: p.bins[0], requested_quantity: 1, stock_version: truth.updated_at,
      });
    });
    const o = await underReview(p);
    expect(await count(p, { [p.bins[0]]: 2 })).toBe('RECOUNT_IDENTITY_SCAN_REQUIRED');
    expect({ onHand: await onHand(p), records: (await stowed(p)).length, review: await reviews(o) }).toEqual({ onHand: 3, records: 3, review: ['open'] });
  });

  it('a surplus on unit-tracked stock keeps the present refusal', async () => {
    const p = await opening(3);
    await underReview(p);
    expect(await count(p, { [p.bins[0]]: 4 })).toBe('RECOUNT_EXACT_UNIT_INVESTIGATION_REQUIRED');
  });

  it('R15: without an open stock review the present refusal is unchanged', async () => {
    const p = await opening(3);
    expect(await count(p, { [p.bins[0]]: 2 })).toBe('RECOUNT_EXACT_UNIT_INVESTIGATION_REQUIRED');
    expect({ onHand: await onHand(p), records: (await stowed(p)).length }).toEqual({ onHand: 3, records: 3 });
  });
});
describe('labelled and received units', () => {
  it('R03: only the unit that was not scanned is retired; the scanned ones are unchanged', async () => {
    const p = await opening(3);
    await label(await units(p));
    const o = await underReview(p);
    const [a, b, c] = await units(p);
    expect(await count(p, { [p.bins[0]]: 2 }, { [p.bins[0]]: ids([a, c]) })).toBe('committed');
    const after = new Map((await units(p)).map((u) => [u.id, u]));
    expect(after.get(b.id)).toMatchObject({ status: 'opening_scan_retired', current_location_code: null, label_printed_at: b.label_printed_at });
    for (const kept of [a, c]) expect(after.get(kept.id)).toEqual(kept);
    expect({ onHand: await onHand(p), corrections: await corrections(p), review: await reviews(o) })
      .toEqual({ onHand: 2, corrections: [-1], review: ['resolved'] });
  });

  it('R02: received stock settles only by scan, labelled or not, and keeps its receipt', async () => {
    for (const labelled of [true, false]) {
      const p = await product(0);
      const receiptLine = await receive(p, 3, labelled);
      const o = await underReview(p);
      const [a, b, c] = await units(p);
      expect(await count(p, { [p.bins[0]]: 2 })).toBe('RECOUNT_IDENTITY_SCAN_REQUIRED');
      expect(await count(p, { [p.bins[0]]: 2 }, { [p.bins[0]]: ids([a, b]) })).toBe('committed');
      expect((await units(p)).map((u) => [u.id, u.status, u.receive_job_line_id])).toEqual([
        [a.id, 'stowed', receiptLine], [b.id, 'stowed', receiptLine], [c.id, 'opening_scan_retired', receiptLine]]);
      expect({ onHand: await onHand(p), review: await reviews(o) }).toEqual({ onHand: 2, review: ['resolved'] });
    }
  });

  it('R02: after a quantity pick, a scanned unit recorded as picked changes places with an unverified one', async () => {
    const p = await product(0);
    await receive(p, 4, false);
    const picked = await order(p);
    await pickAndOpenPack(picked);
    const [gone] = (await units(p)).filter((u) => u.status === 'picked');
    expect((await stowed(p)).every((u) => u.identity_unverified)).toBe(true);
    const o = await underReview(p);
    const here = await stowed(p);
    expect(await count(p, { [p.bins[0]]: 2 }, { [p.bins[0]]: [gone.lasyncro_unit_id, here[2].lasyncro_unit_id] })).toBe('committed');
    const after = await units(p);
    expect({
      stowed: ids(after.filter((u) => u.status === 'stowed')).sort(), picked: after.filter((u) => u.status === 'picked').length,
      retired: after.filter((u) => u.status === 'opening_scan_retired').length, onHand: await onHand(p), review: await reviews(o),
    }).toEqual({ stowed: [gone.lasyncro_unit_id, here[2].lasyncro_unit_id].sort(), picked: 1, retired: 1, onHand: 2, review: ['resolved'] });
  });

  it('R04: a bin with labelled and unlabelled stock settles what the scan proves and refuses what it cannot', async () => {
    const kept = await opening(5); // both labelled units scanned: the shortage is among the others
    await label((await units(kept)).slice(0, 2));
    await underReview(kept);
    const labelled = (await units(kept)).slice(0, 2);
    expect(await count(kept, { [kept.bins[0]]: 4 }, { [kept.bins[0]]: ids(labelled) })).toBe('committed');
    expect((await stowed(kept)).length).toBe(4);
    expect((await stowed(kept)).map((u) => u.id)).toEqual(expect.arrayContaining(labelled.map((u) => u.id)));

    const only = await opening(4); // only one labelled unit is left
    await label((await units(only)).slice(0, 2));
    await underReview(only);
    const [first, second] = await units(only);
    expect(await count(only, { [only.bins[0]]: 1 }, { [only.bins[0]]: ids([first]) })).toBe('committed');
    expect({ left: ids(await stowed(only)), second: (await units(only)).find((u) => u.id === second.id)!.status })
      .toEqual({ left: ids([first]), second: 'opening_scan_retired' });

    const unclear = await opening(4); // a labelled unit is missing and unlabelled ones are present
    await label((await units(unclear)).slice(0, 2));
    await underReview(unclear);
    const before = [await units(unclear), await movements(unclear)];
    expect(await count(unclear, { [unclear.bins[0]]: 2 }, { [unclear.bins[0]]: ids([before[0][0] as Unit]) })).toBe('RECOUNT_IDENTITY_AMBIGUOUS');
    expect([await units(unclear), await movements(unclear)]).toEqual(before);
  });

  it('R16: the database refuses a retirement without a sealed scan, a scanned unit, and another shop', async () => {
    const p = await product(0);
    await receive(p, 2);
    await underReview(p);
    const [unit] = await units(p);
    const retire = (shopId: number, status: string) => (withTenant(shopId, (trx: any) => trx('inventory_units').where({ id: unit.id })
      .update({ status, current_location_code: null })) as Promise<number>).then(String, (e: any) => String(e.message));
    expect(await retire(base.shopId, 'opening_scan_retired')).toContain('OPENING_SCAN');
    expect(await retire(base.shopId, 'opening_superseded')).toContain('OPENING_COHORT');
    const other = await seed(1);
    expect(await retire(other.shopId, 'opening_scan_retired')).toBe('0');
  });
});

describe('stock never tracked by unit', () => {
  it('R06: one count refuses, a second matching count settles it', async () => {
    const p = await product(6);
    const o = await underReviewUnverified(p);
    expect(await countTwice(p, 4)).toBe('committed');
    expect({ onHand: await onHand(p), corrections: await corrections(p), review: await reviews(o) })
      .toEqual({ onHand: 4, corrections: [-2], review: ['resolved'] });
  });

  it('R06: differing counts, an operator correcting an entry, and a movement in between do not settle it', async () => {
    const differ = await product(6);
    await underReviewUnverified(differ);
    const taskId = await createCount(differ.bins);
    await countOnly(taskId, differ, { [differ.bins[0]]: 4 });
    await review(taskId, (await linesOf(taskId))[0].recount_line_id, 'recount');
    await countOnly(taskId, differ, { [differ.bins[0]]: 3 });
    expect(await decide(taskId)).toBe('RECOUNT_SECOND_COUNT_REQUIRED');

    const corrected = await product(6);
    await underReviewUnverified(corrected);
    const own = await createCount(corrected.bins);
    const claimed: any = await T((trx) => claimRecountTask(trx, base.shopId, own, owner(), operation(null)));
    const [line] = await linesOf(own);
    for (const correction of [undefined, true] as const) {
      await T((trx) => recordCount(trx, {
        shopId: base.shopId, recountTaskId: own, recountLineId: line.recount_line_id, countMethod: 'bin_quantity', countedBy: owner(),
        countedQuantity: 4, recovery: operation(claimed.claim_generation), ...(correction ? { correction } : {}),
      }));
    }
    await T((trx) => closeCount(trx, base.shopId, own, owner(), operation(claimed.claim_generation)));
    expect(await decide(own)).toBe('RECOUNT_SECOND_COUNT_REQUIRED');

    const moved = await product(6);
    await underReviewUnverified(moved);
    const between = await createCount(moved.bins);
    await countOnly(between, moved, { [moved.bins[0]]: 4 });
    await review(between, (await linesOf(between))[0].recount_line_id, 'recount');
    await T(async (trx) => {
      for (const delta of [1, -1]) await addStockNow(trx, moved, delta);
    });
    await countOnly(between, moved, { [moved.bins[0]]: 4 });
    expect(await decide(between)).not.toBe('committed');
    expect(await onHand(moved)).toBe(6);
  });

  it('R15: without an open stock review two matching counts still refuse', async () => {
    const p = await product(6);
    const taskId = await createCount(p.bins);
    await countOnly(taskId, p, { [p.bins[0]]: 4 });
    await review(taskId, (await linesOf(taskId))[0].recount_line_id, 'recount');
    await countOnly(taskId, p, { [p.bins[0]]: 4 });
    expect(await decide(taskId)).toBe('RECOUNT_AGGREGATE_UNVERIFIED');
  });
});
/** One count is refused; the same count, asked for again by the owner, is decided. */
async function countTwice(p: Product, found: number): Promise<string> {
  const taskId = await createCount([p.bins[0]]);
  await countOnly(taskId, p, { [p.bins[0]]: found });
  const [first] = await linesOf(taskId);
  expect(await review(taskId, first.recount_line_id, 'accept')).toBe('RECOUNT_SECOND_COUNT_REQUIRED');
  expect(await review(taskId, first.recount_line_id, 'recount')).toBe('ok');
  await countOnly(taskId, p, { [p.bins[0]]: found });
  return decide(taskId);
}
/** A review raised without any earlier clean count of the bin: its stock was written off since the order. */
async function underReviewUnverified(p: Product): Promise<Order> {
  const o = await order(p);
  await T(async (trx) => addStockNow(trx, p, -1));
  await T(async (trx) => addStockNow(trx, p, 1));
  await fulfil(o, new Date().toISOString());
  expect(await reviews(o)).toEqual(['open']);
  return o;
}
async function addStockNow(trx: any, p: Product, delta: number, type = delta < 0 ? 'shrinkage' : 'manual_adjustment') {
  const now = new Date();
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  await trx('inventory_movements').insert({
    lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(), shop_id: base.shopId,
    lasyncro_variant_id: p.variantId, location_code: p.bins[0], movement_type: type, quantity_delta: delta,
    reference_type: 'test_fixture', reference_id: crypto.randomUUID(), platform: 'wms', triggered_by: 'test_fixture', occurred_at: now, created_at: now,
  });
  await rebuildInventoryProjectionForVariants(base.shopId, [p.variantId], trx, now);
}

describe('what a settlement touches', () => {
  it('R07, R10: every named bin is needed; another product and its review stay as they are', async () => {
    const p = await product(3, 3);
    const other = await opening(3);
    const otherOrder = await underReview(other);
    const otherBefore = [await units(other), await movements(other), await reserved(other)];
    const o = await order(p);
    await fulfil(o, ago(0));
    expect(await reviews(o)).toEqual(['open']);
    expect(await count(p, { [p.bins[0]]: 3 })).toBe('committed');
    expect({ review: await reviews(o), reserved: await reserved(p) }).toEqual({ review: ['open'], reserved: 1 });
    expect(await count(p, { [p.bins[1]]: 3 })).toBe('committed');
    expect({ review: await reviews(o), reserved: await reserved(p) }).toEqual({ review: ['resolved'], reserved: 0 });
    expect([await units(other), await movements(other), await reserved(other)]).toEqual(otherBefore);
    expect(await reviews(otherOrder)).toEqual(['open']);
  });

  it('R11, R12, R13: repeated and simultaneous commits write once; a failure after the stock write leaves nothing', async () => {
    const p = await opening(5);
    const o = await underReview(p);
    const taskId = await createCount(p.bins);
    await countOnly(taskId, p, { [p.bins[0]]: 3 });
    expect(await review(taskId, (await linesOf(taskId))[0].recount_line_id, 'accept')).toBe('ok');
    const before = [await units(p), await movements(p)];
    await expect(T(async (trx) => {
      await commitRecount(trx, base.shopId, taskId, owner());
      throw new Error('after the stock write');
    })).rejects.toThrow();
    expect([await units(p), await movements(p)]).toEqual(before);
    const outcomes = await Promise.all([commit(taskId), commit(taskId)]);
    expect(outcomes).toContain('committed');
    expect(await commit(taskId)).toBe('committed');
    expect({ onHand: await onHand(p), corrections: await corrections(p), records: (await stowed(p)).length, review: await reviews(o) })
      .toEqual({ onHand: 3, corrections: [-2], records: 3, review: ['resolved'] });
  });

  it('R12: a fulfilment arriving while the count is committed leaves records and stock consistent', async () => {
    const p = await opening(6);
    await underReview(p);
    const b = await order(p);
    const taskId = await createCount(p.bins);
    await countOnly(taskId, p, { [p.bins[0]]: 4 });
    expect(await review(taskId, (await linesOf(taskId))[0].recount_line_id, 'accept')).toBe('ok');
    await Promise.all([commit(taskId), fulfil(b, new Date().toISOString())]);
    expect({ onHand: await onHand(p), b: await reviews(b) }).toEqual({ onHand: 4, b: ['open'] });
    expect((await stowed(p)).length).toBe(4);
  });
});

describe('an investigation raised by the review\'s own count (R17)', () => {
  /** The review's requested count, with its difference sent to Problem Center. */
  async function escalated(p: Product, o: Order) {
    const { recountTaskId } = await T(async (trx) => requestFulfillmentReconciliationRecount(trx, {
      shopId: base.shopId, conflictId: (await conflictOf(o)).conflict_id, requestedBy: owner(),
    }));
    await countOnly(recountTaskId, p, { [p.bins[0]]: 4 });
    const [line] = await linesOf(recountTaskId);
    expect(await review(recountTaskId, line.recount_line_id, 'escalate')).toBe('ok');
    expect(await commit(recountTaskId)).toBe('committed');
    expect(await reviews(o)).toEqual(['open']);
    return line.recount_line_id as string;
  }
  const investigations = (p: Product): Promise<any[]> => T((trx) => trx('problem_center_tasks')
    .where({ shop_id: base.shopId, lasyncro_variant_id: p.variantId, source: 'count' }).select('source_exception_id', 'status'));

  it('a later complete count closes it together with the review', async () => {
    const p = await opening(5);
    const o = await underReview(p);
    const lineId = await escalated(p, o);
    expect(await count(p, { [p.bins[0]]: 4 })).toBe('committed');
    expect({ review: await reviews(o), investigations: await investigations(p), onHand: await onHand(p) })
      .toEqual({ review: ['resolved'], investigations: [{ source_exception_id: lineId, status: 'resolved' }], onHand: 4 });
  });

  it('one raised by any other count of the same bin stays open and still blocks', async () => {
    const p = await opening(5);
    const taskId = await createCount(p.bins);
    await countOnly(taskId, p, { [p.bins[0]]: 4 });
    expect(await review(taskId, (await linesOf(taskId))[0].recount_line_id, 'escalate')).toBe('ok');
    expect(await commit(taskId)).toBe('committed');
    const o = await underReview(p);
    expect(await count(p, { [p.bins[0]]: 4 })).toBe('RECOUNT_CUSTODY_ACTIVE_PROBLEM');
    expect({ review: await reviews(o), status: (await investigations(p)).map((i) => i.status) }).toEqual({ review: ['open'], status: ['open'] });
  });
});

describe('a fulfilment that arrives after a count settled another order\'s review (Q4)', () => {
  /** A's review is settled by a count that found one unit missing; B was placed before that count. */
  async function settledByCorrection() {
    const p = await product(10);
    const [bin] = p.bins;
    expect(await count(p, { [bin]: 10 })).toBe('committed');
    const a = await order(p);
    const at = ago(0);
    expect(await count(p, { [bin]: 10 })).toBe('committed');
    await fulfil(a, at);
    expect(await reviews(a)).toEqual(['open']);
    const b = await order(p);
    expect(await count(p, { [bin]: 9 })).toBe('committed');
    expect({ a: await reviews(a), onHand: await onHand(p) }).toEqual({ a: ['resolved'], onHand: 9 });
    return { p, bin, b };
  }

  it('R18: the missing unit may be this order\'s, so it is not deducted again; a matching count closes it', async () => {
    const { p, bin, b } = await settledByCorrection();
    await fulfil(b, new Date().toISOString());
    expect({ onHand: await onHand(p), b: await reviews(b) }).toEqual({ onHand: 9, b: ['open'] });
    expect(await count(p, { [bin]: 9 })).toBe('committed');
    expect({ onHand: await onHand(p), b: await reviews(b) }).toEqual({ onHand: 9, b: ['resolved'] });
  });

  it('control: R19: when both units really left, the counts end at what is on the shelf', async () => {
    const { p, b } = await settledByCorrection();
    await fulfil(b, new Date().toISOString());
    expect(await countTwice(p, 8)).toBe('committed');
    expect({ onHand: await onHand(p), b: await reviews(b) }).toEqual({ onHand: 8, b: ['resolved'] });
  });
});

// Last: the tests above left the evidence it is about. As the migration role; every attempt is rolled back.
describe('migration 0288', () => {
  const role = String(process.env.PGMIGRATION_USER ?? '');
  const migrator = knexFactory({ client: 'pg', pool: { min: 0, max: 1 }, connection: {
    host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
    user: role, password: String(process.env.PGMIGRATION_PASSWORD ?? ''),
  } });
  afterAll(() => migrator.destroy());
  const probe = async (work: (trx: any) => Promise<void>) => {
    await expect(migrator.transaction(async (trx) => { await work(trx); throw new Error('PROBE_ROLLED_BACK'); }))
      .rejects.toThrow('PROBE_ROLLED_BACK');
  };
  const forced = async (trx: any) => (await trx.raw(`SELECT relname FROM pg_class WHERE relname IN
    ('opening_cohort_supersession_receipts','opening_supplement_identity_captures','shopify_recount_correction_syncs','inventory_units')
    AND relrowsecurity AND relforcerowsecurity`)).rows.length;
  const nullable = async (trx: any) => (await trx('information_schema.columns').where({ table_schema: 'public', column_name: 'supplements_task_id' })
    .whereIn('table_name', ['opening_cohort_supersession_receipts', 'opening_supplement_identity_captures']).pluck('is_nullable')).join();

  it('refuses to roll back while a count has settled a review, and keeps tenant isolation', async () => {
    expect(role).not.toBe('sf_app');
    await expect(migrator.transaction((trx) => down(trx))).rejects.toThrow(/MIGRATION_0288_DOWN_BLOCKED/);
    expect(await forced(migrator)).toBe(4);
    expect(await nullable(migrator)).toBe('YES,YES');
  });

  it('rolls back when no such evidence exists, and can be applied again', async () => {
    await probe(async (trx) => {
      await trx.raw(`SET LOCAL session_replication_role = 'replica'`);
      await trx('opening_supplement_identity_scans').del();
      await trx('opening_supplement_identity_captures').del();
      await trx('opening_cohort_supersession_receipts').del();
      await trx('inventory_units').where({ status: 'opening_scan_retired' }).del();
      await trx('shopify_recount_correction_syncs').where({ status: 'reconciled' }).del();
      await trx.raw(`SET LOCAL session_replication_role = 'origin'`);
      await down(trx);
      expect(await nullable(trx)).toBe('NO,NO');
      expect(await forced(trx)).toBe(4);
      await up(trx);
      expect(await nullable(trx)).toBe('YES,YES');
      expect(await forced(trx)).toBe(4);
    });
  });
});

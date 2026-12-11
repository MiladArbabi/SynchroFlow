/**
 * SF-PACK-LSU-ENFORCEMENT-01 — RED contract only (no production change).
 *
 * Ratified product contract: every individually labelled LSU must be physically
 * scanned during Pack, one by one. A quantity-only Pack request never
 * substitutes for individual LSU verification. Unlabelled (generic) stock keeps
 * quantity confirmation. Pick quantity custody (0234) and Pack identity
 * verification are different: Pack verifies the LSUs physically presented
 * without inventing individual Pick lineage.
 *
 * Real FT2 install, release, allocation-backed Pick (incl. quantity custody),
 * Pack claim, POST /pack/scan and POST /pack/free-scan. No mocks, no carrier,
 * no Shopify. Fixture + bin/shelf helpers follow pick-quantity-custody-001.
 *
 * Reused, not duplicated (see SF-PACK-LSU-ENFORCEMENT-01 report):
 *  - B (one unit per valid LSU, duplicates never add): pack-quantity-identity A/D,
 *    pack-auto-complete-sf-pack-ux-01 2/3.
 *  - D (generic quantity Pack): pack-gate-1086 G short line (no labelled Pick
 *    evidence) and pick-unit-lineage "legacy product-only Pick".
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { app, claim, complete, createMember, fixture, seedOrder, type Fx } from './pick-assign-sf-01.fixture';

jest.setTimeout(180_000);
// Release the app knex pool so Jest exits on its own (no --forceExit).
afterAll(async () => { await db.destroy(); });

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const rootOf = (fx: Fx) => `WH-${fx.shop.shopId}-ROOT`;

// ── Pick-side setup (same shape as pick-quantity-custody-001) ────────────────

async function stockBin(fx: Fx, variantId: string, qty: number) {
  const shopId = fx.shop.shopId;
  const bin = `PACK-LSU-${crypto.randomBytes(3).toString('hex')}`;
  await withTenant(shopId, async (trx) => {
    const rootRow = await trx('warehouse_locations').where({ shop_id: shopId, location_code: rootOf(fx) }).first('warehouse_id');
    await trx('warehouse_locations').insert({
      shop_id: shopId, warehouse_id: rootRow.warehouse_id, location_code: bin,
      type: 'bin', zone_type: 'pick', active: true, parent_location_code: rootOf(fx),
    });
    expect(await trx('inventory_truth')
      .where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: rootOf(fx) })
      .where('available_quantity', '>=', qty)
      .update({
        on_hand_quantity: trx.raw('on_hand_quantity - ?', [qty]),
        available_quantity: trx.raw('available_quantity - ?', [qty]),
      })).toBe(1);
    await trx('inventory_truth').insert({
      shop_id: shopId, lasyncro_variant_id: variantId, location_code: bin, on_hand_quantity: qty,
      reserved_quantity: 0, committed_quantity: 0, available_quantity: qty, last_evaluated_at: new Date(),
    });
  });
  return bin;
}

/**
 * `labels.length` LSU records stowed at `bin`, returned ordered by
 * inventory_units.id (Pick settlement order). Physical label evidence is set
 * EXPLICITLY per returned position (UQ-01 Option D): labels[i] === true writes
 * label_printed_at, false leaves it NULL. An LSU row alone never implies a label.
 */
async function shelfUnits(fx: Fx, variantId: string, bin: string, labels: readonly boolean[]) {
  const shopId = fx.shop.shopId;
  const count = labels.length;
  return withTenant(shopId, async (trx) => {
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `PACK-LSU ${crypto.randomUUID()}` }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines')
      .insert({ shop_id: shopId, receive_job_id: job.receive_job_id, lasyncro_variant_id: variantId, quantity_expected: count })
      .returning('receive_job_line_id');
    for (let i = 1; i <= count; i++) {
      await trx('inventory_units').insert({
        shop_id: shopId, lasyncro_unit_id: `LSU-${crypto.randomBytes(4).toString('hex')}`, lasyncro_variant_id: variantId,
        receive_job_line_id: line.receive_job_line_id, receive_sequence: i, status: 'stowed', current_location_code: bin,
        label_printed_at: null,
      });
    }
    const ordered = (await trx('inventory_units').where({ shop_id: shopId, receive_job_line_id: line.receive_job_line_id })
      .orderBy('id').pluck('lasyncro_unit_id')) as string[];
    const acknowledged = ordered.filter((_, i) => labels[i]);
    if (acknowledged.length > 0) {
      await trx('inventory_units').where({ shop_id: shopId }).whereIn('lasyncro_unit_id', acknowledged)
        .update({ label_printed_at: new Date() });
    }
    return ordered;
  });
}

/**
 * One order line of quantity 2 for a labelled product, Picked from one bin
 * holding exactly two labelled LSUs, then Pick-completed.
 *  - 'individual': both LSUs scanned at Pick → both carry verified lineage.
 *  - 'custody':    one LSU scanned + quantity 2 (0234) → shelf[1] lineage,
 *                  shelf[0] settled by count only. Both physically left the bin.
 * `labels[i]` is the explicit physical-label acknowledgement of shelf[i].
 */
async function labelledLine(mode: 'individual' | 'custody', labels: readonly [boolean, boolean]) {
  const fx = await fixture();
  const v = fx.variants[0];
  const bin = await stockBin(fx, v.lasyncro_variant_id, 2);
  const shelf = await shelfUnits(fx, v.lasyncro_variant_id, bin, labels);
  const orderId = await seedOrder(fx.shop.shopId, v, 2);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [orderId], exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const [alloc] = await withTenant(fx.shop.shopId, (trx) => trx('pick_reservation_allocations')
    .where({ shop_id: fx.shop.shopId, pick_batch_id: batchId }).select('*'));
  expect({ location: alloc.location_code, quantity: Number(alloc.quantity) }).toEqual({ location: bin, quantity: 2 });

  const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
  const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.A.token)).send({
    pick_batch_id: batchId, lasyncro_line_item_id: alloc.lasyncro_line_item_id, lasyncro_variant_id: alloc.lasyncro_variant_id,
    reservation_allocation_id: alloc.allocation_id, location_code: alloc.location_code, quantity_confirmed: 2,
    lasyncro_unit_ids: mode === 'individual' ? shelf : [shelf[1]], pick_claim_generation: gen,
  });
  expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);

  const f = {
    fx, shopId: fx.shop.shopId, token: fx.A.token, batchId, orderId,
    lineItemId: alloc.lasyncro_line_item_id as string, variantId: v.lasyncro_variant_id as string, shelf,
  };
  // Pick-side preconditions, asserted from persisted evidence.
  const pre = await state(f);
  expect(pre.units.map((u: any) => u.status)).toEqual(['picked', 'picked']);
  // Explicit physical-label evidence, exactly as declared (never inferred from LSU rows).
  expect(Object.fromEntries(pre.units.map((u: any) => [u.lasyncro_unit_id, u.label_printed_at !== null])))
    .toEqual(Object.fromEntries(shelf.map((id, i) => [id, labels[i]])));
  expect(pre.lineage.map((r: any) => r.lasyncro_unit_id).sort())
    .toEqual((mode === 'individual' ? [...shelf] : [shelf[1]]).sort());
  expect(pre.settlement.map((r: any) => r.lasyncro_unit_id))
    .toEqual(mode === 'individual' ? [] : [shelf[0]]);
  expect(pre.packScans).toEqual([]);
  return f;
}
type F = Awaited<ReturnType<typeof labelledLine>>;

// Full persisted Pack + custody + inventory state for the shop/variant/order.
async function state(f: Pick<F, 'shopId' | 'batchId' | 'orderId' | 'lineItemId' | 'variantId'>) {
  return withTenant(f.shopId, async (trx) => ({
    batch: await trx('pick_batches').where({ shop_id: f.shopId, pick_batch_id: f.batchId }).first(),
    packScans: await trx('pack_scan_log').where({ shop_id: f.shopId, pick_batch_id: f.batchId })
      .orderBy('scan_id').select('*'),
    ows: await trx('order_warehouse_status').where({ lasyncro_order_id: f.orderId }).first(),
    olws: await trx('order_line_item_warehouse_status')
      .where({ shop_id: f.shopId, lasyncro_line_item_id: f.lineItemId }).first(),
    // Shop-wide for the variant: any fallback write beyond the scanned unit is visible.
    units: await trx('inventory_units').where({ shop_id: f.shopId, lasyncro_variant_id: f.variantId })
      .orderBy('id').select('*'),
    lineage: await trx('pick_scan_unit_lineage').where({ shop_id: f.shopId })
      .orderBy(['scan_id', 'lasyncro_unit_id']).select('*'),
    settlement: await trx('pick_scan_unit_settlement').where({ shop_id: f.shopId })
      .orderBy(['scan_id', 'lasyncro_unit_id']).select('*'),
    truth: await trx('inventory_truth').where({ shop_id: f.shopId, lasyncro_variant_id: f.variantId })
      .orderBy('location_code').select('*'),
    movements: await trx('inventory_movements').where({ shop_id: f.shopId, lasyncro_variant_id: f.variantId })
      .orderBy('lasyncro_inventory_movement_id').select('*'),
    fulfillment: await trx('order_fulfillment_status').where({ lasyncro_order_id: f.orderId }).first(),
    // UQ-07 provenance for this batch only (append-only operator audit, action pack_scan).
    audit: await trx('operator_audit_log')
      .where({ shop_id: f.shopId, action_type: 'pack_scan', entity_type: 'pick_batch', entity_id: f.batchId })
      .orderBy(['occurred_at', 'id']).select('operator_id', 'metadata'),
    shipments: await trx('order_shipment_tracking').where({ shop_id: f.shopId, lasyncro_order_id: f.orderId })
      .select('*'),
  }));
}

const packSessions = new Map<string, string>();
async function freeScan(f: F, value: string) {
  const orderId = f.orderId;
  const res = await request(app).post('/api/v1/wms/pack/free-scan').set(bearer(f.token)).send({
    scanned_value: value, expected_lasyncro_order_id: f.orderId,
    pack_session_id: packSessions.get(`${f.batchId}:${orderId}`),
  });
  if (res.status === 200 && res.body.pack_session?.id) packSessions.set(`${f.batchId}:${res.body.lasyncro_order_id}`, res.body.pack_session.id);
  return res;
}

describe('SF-PACK-LSU-ENFORCEMENT-01', () => {
  it('A — quantity-only Pack of an individually labelled line is refused before any Pack or inventory mutation', async () => {
    const f = await labelledLine('individual', [false, false]);
    const packClaim = await request(app).post(`/api/v1/wms/batch/${f.batchId}/pack/orders/${f.orderId}/open`)
      .set(bearer(f.token)).send({});
    expect(packClaim.status).toBe(200);
    packSessions.set(`${f.batchId}:${f.orderId}`, packClaim.body.pack_session.id);
    const before = await state(f);
    expect(before.batch).toMatchObject({ status: 'packing', units_packed: 0 });
    expect(before.ows).toMatchObject({ status: 'packing', packed_at: null });

    // Direct API: the line's quantity with no LSU identity at all. (UQ-07: the
    // correct product barcode is sent so the refusal is the LSU rule, not a
    // missing barcode.)
    const scannedValue = await productBarcode(f);
    const response = await request(app).post('/api/v1/wms/pack/scan').set(bearer(f.token)).send({
      pick_batch_id: f.batchId, lasyncro_order_id: f.orderId, lasyncro_line_item_id: f.lineItemId,
      lasyncro_variant_id: f.variantId, quantity_confirmed: 2, scanned_value: scannedValue,
      pack_session_id: packSessions.get(`${f.batchId}:${f.orderId}`),
    });
    const after = await state(f);
    console.info('[PACK_LSU_01_A_OBSERVED]', {
      status: response.status, body: response.body,
      orderStatus: after.ows?.status, unitsPacked: after.batch?.units_packed,
      unitStatuses: after.units.map((u: any) => u.status), packScans: after.packScans.length,
    });
    // One compound assertion: a wrong response AND every durable mutation show in RED.
    expect({ refused: response.status === 409, orderPacked: response.body?.order_packed === true, state: after })
      .toEqual({ refused: true, orderPacked: false, state: before });
  });

  it('C — after quantity-custody Pick, each physically presented labelled LSU is verified one by one without fabricating Pick lineage', async () => {
    const f = await labelledLine('custody', [false, false]);
    const [settled, verified] = f.shelf; // shelf[1] verified at Pick; shelf[0] settled by count.
    const pickBefore = await state(f);

    // The LSU verified at Pick: one unit, order still incomplete (2 required).
    const first = await freeScan(f, verified);
    expect({ status: first.status, type: first.body.type, complete: first.body.order_complete, packed: first.body.order_packed })
      .toEqual({ status: 200, type: 'unit_resolved', complete: false, packed: false });

    // The second physically presented unit carries the settled LSU.
    const second = await freeScan(f, settled);
    const after = await state(f);
    console.info('[PACK_LSU_01_C_OBSERVED]', {
      status: second.status, body: second.body,
      orderStatus: after.ows?.status, unitsPacked: after.batch?.units_packed,
      packedUnits: after.packScans.map((r: any) => r.lasyncro_unit_id),
    });
    expect({
      response: { status: second.status, type: second.body.type, complete: second.body.order_complete,
        packed: second.body.order_packed },
      packScans: after.packScans
        .map((r: any) => ({ unit: r.lasyncro_unit_id, qty: r.quantity_confirmed, status: r.status }))
        .sort((a: any, b: any) => a.unit.localeCompare(b.unit)),
      units: Object.fromEntries(after.units.map((u: any) => [u.lasyncro_unit_id, u.status])),
      unitsPacked: after.batch.units_packed,
      orderStatus: after.ows.status,
      // Pack never fabricates individual Pick lineage or rewrites custody evidence.
      lineage: after.lineage,
      settlement: after.settlement,
      fulfillment: after.fulfillment.status,
      shipments: after.shipments,
    }).toEqual({
      response: { status: 200, type: 'unit_resolved', complete: true, packed: true },
      packScans: [
        { unit: settled, qty: 1, status: 'confirmed' },
        { unit: verified, qty: 1, status: 'confirmed' },
      ].sort((a, b) => a.unit.localeCompare(b.unit)),
      units: { [settled]: 'packed', [verified]: 'packed' },
      unitsPacked: 2,
      orderStatus: 'packed',
      lineage: pickBefore.lineage,
      settlement: pickBefore.settlement,
      fulfillment: 'pending',
      shipments: [],
    });
  });
});

// ── UQ-01 OWNER-RATIFIED OPTION D + UQ-07 (2026-11-20) ───────────────────────
// Pack verification follows PHYSICAL identity evidence, never LSU-row existence:
//  1. settled units with acknowledged labels (label_printed_at) → individual LSU scan;
//  2. units LSU-scanned at Pick (lineage) → individual LSU scan, label ack or not;
//  3. settled units without label evidence → generic product barcode + quantity;
//  4. a settled LSU scanned at Pack is accepted (test C above);
//  5. Pack never writes Pick lineage/settlement; 6. generic Pack never touches
//  other units/orders/batches; 7. no second inventory deduction; 8. duplicates,
//  wrong products and excess fail without mutation.
// UQ-07: generic Pack requires a product barcode resolved SERVER-SIDE inside the
// Pack transaction and verified against the order line; truthful provenance is
// persisted (pack_scan_log with no unit + append-only pack_scan audit); manual
// fallback is owner/admin-only, reasoned, audited, and never covers an LSU.

type PackState = Awaited<ReturnType<typeof state>>;

/** The variant's external product barcode (seeded Shopify barcode). */
async function productBarcode(f: Pick<F, 'shopId' | 'variantId'>, variantId: string = f.variantId): Promise<string> {
  const row = await withTenant(f.shopId, (trx) =>
    trx('variants').where({ shop_id: f.shopId, lasyncro_variant_id: variantId }).first('barcode'));
  expect(row?.barcode).toBeTruthy();
  return row.barcode as string;
}

async function packClaim(f: F, token: string = f.token) {
  const r = await request(app).post(`/api/v1/wms/batch/${f.batchId}/pack/orders/${f.orderId}/open`).set(bearer(token)).send({});
  expect({ status: r.status, body: r.body }).toMatchObject({ status: 200 });
  packSessions.set(`${f.batchId}:${f.orderId}`, r.body.pack_session.id);
}

interface GenericOpts {
  barcode?: string | null;
  variantId?: string;
  lineItemId?: string;
  token?: string;
  manualReason?: string | null;
  manual?: boolean;
  clientEventId?: string;
}
function genericPack(f: F, quantity: number, o: GenericOpts = {}) {
  return request(app).post('/api/v1/wms/pack/scan').set(bearer(o.token ?? f.token)).send({
    pick_batch_id: f.batchId, lasyncro_order_id: f.orderId,
    lasyncro_line_item_id: o.lineItemId ?? f.lineItemId,
    lasyncro_variant_id: o.variantId ?? f.variantId,
    quantity_confirmed: quantity,
    pack_session_id: packSessions.get(`${f.batchId}:${f.orderId}`),
    ...(o.barcode ? { scanned_value: o.barcode } : {}),
    ...(o.manual ? { verification_method: 'manual_fallback' } : {}),
    ...(o.manualReason ? { manual_reason: o.manualReason } : {}),
    ...(o.clientEventId ? { client_event_id: o.clientEventId } : {}),
  });
}
const freeScanAs = (f: F, value: string, token: string) =>
  request(app).post('/api/v1/wms/pack/free-scan').set(bearer(token))
    .send({ scanned_value: value, expected_lasyncro_order_id: f.orderId, pack_session_id: packSessions.get(`${f.batchId}:${f.orderId}`) });
const unitStatuses = (s: PackState) =>
  Object.fromEntries(s.units.map((u: any) => [u.lasyncro_unit_id, u.status]));
const packRows = (s: PackState) =>
  s.packScans.map((r: any) => ({ unit: r.lasyncro_unit_id ?? null, qty: Number(r.quantity_confirmed), status: r.status }))
    .sort((a: any, b: any) => String(a.unit).localeCompare(String(b.unit)));
const auditRows = (s: PackState) => s.audit.map((a: any) => ({
  operator: a.operator_id, ...(typeof a.metadata === 'string' ? JSON.parse(a.metadata) : a.metadata),
}));

/** Mixed evidence: shelf[1] = exact Pick LSU (labelled), shelf[0] = settled by count, NO label. */
const mixedLine = () => labelledLine('custody', [false, true]);

/** Product-only line (no LSU records consumed): Pick at the root, Pick complete. */
async function productOnlyLine(quantity: number, existing?: Fx): Promise<F> {
  const fx = existing ?? await fixture();
  const v = fx.variants[0];
  const orderId = await seedOrder(fx.shop.shopId, v, quantity);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [orderId], exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const [alloc] = await withTenant(fx.shop.shopId, (trx) => trx('pick_reservation_allocations')
    .where({ shop_id: fx.shop.shopId, pick_batch_id: batchId }).select('*'));
  expect({ location: alloc.location_code, quantity: Number(alloc.quantity) }).toEqual({ location: rootOf(fx), quantity });
  const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
  const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.A.token)).send({
    pick_batch_id: batchId, lasyncro_line_item_id: alloc.lasyncro_line_item_id, lasyncro_variant_id: alloc.lasyncro_variant_id,
    reservation_allocation_id: alloc.allocation_id, location_code: alloc.location_code, quantity_confirmed: quantity,
    pick_claim_generation: gen,
  });
  expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);
  return {
    fx, shopId: fx.shop.shopId, token: fx.A.token, batchId, orderId,
    lineItemId: alloc.lasyncro_line_item_id as string, variantId: v.lasyncro_variant_id as string, shelf: [],
  };
}

/** Order 2 labelled + individually Pick-scanned (not packed); order 1 product-only, same variant. */
async function twoOrders() {
  const other = await labelledLine('individual', [true, true]);
  const mine = await productOnlyLine(1, other.fx);
  return { other, mine };
}

describe('SF-PACK-LSU-ENFORCEMENT-01 — UQ-01 Option D', () => {
  it.each([1, 2])('OD-A%s — acknowledged-label units (one Pick-scanned, one settled): that quantity with a correct product barcode is refused with zero mutation', async (quantity) => {
    const f = await labelledLine('custody', [false, true]);

    // Seed historical acknowledged-label custody without bypassing
    // the current Pick identity requirements.
    const updated = await withTenant(f.shopId, (trx) =>
      trx('inventory_units')
        .where({ shop_id: f.shopId, lasyncro_unit_id: f.shelf[0] })
        .update({ label_printed_at: new Date() }));
    expect(updated).toBe(1);

    await packClaim(f);
    const before = await state(f);
    const res = await genericPack(f, quantity, { barcode: await productBarcode(f) });
    const after = await state(f);
    console.info('[PACK_LSU_OD_A_OBSERVED]', { quantity, status: res.status, body: res.body });
    expect({ status: res.status, error: res.body?.error, packed: res.body?.order_packed === true, after })
      .toEqual({ status: 409, error: 'PACK_LSU_VERIFICATION_REQUIRED', packed: false, after: before });
  });

  it('OD-B — mixed evidence: LSU cannot be covered by count; after its exact scan the unlabelled remainder is confirmed by product barcode, with truthful provenance', async () => {
    const f = await mixedLine();
    const [unlabelled, exact] = f.shelf;
    const barcode = await productBarcode(f);
    await packClaim(f);
    const before = await state(f);

    const covering = await genericPack(f, 2, { barcode }); // would cover the exact Pick LSU by count
    const afterCovering = await state(f);
    expect({ status: covering.status, error: covering.body?.error, state: afterCovering })
      .toEqual({ status: 409, error: 'PACK_LSU_VERIFICATION_REQUIRED', state: before });

    const x = await freeScan(f, exact);
    expect({ status: x.status, type: x.body.type, complete: x.body.order_complete, packed: x.body.order_packed })
      .toEqual({ status: 200, type: 'unit_resolved', complete: false, packed: false });

    const g = await genericPack(f, 1, { barcode }); // within the eligible unlabelled quantity (1)
    const after = await state(f);
    console.info('[PACK_LSU_OD_B_OBSERVED]', { g: [g.status, g.body], packScans: packRows(after), audit: auditRows(after) });
    expect({
      g: { status: g.status, complete: g.body.order_complete, packed: g.body.order_packed },
      packScans: packRows(after),
      units: unitStatuses(after),
      unitsPacked: after.batch.units_packed,
      orderStatus: after.ows.status,
      lineage: after.lineage, settlement: after.settlement, movements: after.movements, truth: after.truth,
      fulfillment: after.fulfillment.status, shipments: after.shipments,
      audit: auditRows(after).map(({ pack_scan_id, ...rest }: any) => ({ ...rest, pack_scan_id: typeof pack_scan_id })),
    }).toEqual({
      g: { status: 201, complete: true, packed: true },
      // The generic confirmation is recorded without a unit identity: count is never exact evidence.
      packScans: [{ unit: exact, qty: 1, status: 'confirmed' }, { unit: null, qty: 1, status: 'confirmed' }]
        .sort((a, b) => String(a.unit).localeCompare(String(b.unit))),
      units: { [unlabelled]: 'packed', [exact]: 'packed' },
      unitsPacked: 2,
      orderStatus: 'packed',
      lineage: before.lineage, settlement: before.settlement, movements: before.movements, truth: before.truth,
      fulfillment: 'pending', shipments: [],
      audit: [
        expect.objectContaining({
          operator: f.fx.A.userId, pack_scan_id: 'string', verification_method: 'exact_lsu',
          lasyncro_unit_id: exact, pick_custody: 'pick_lineage', quantity: 1,
          lasyncro_order_id: f.orderId, lasyncro_line_item_id: f.lineItemId,
        }),
        expect.objectContaining({
          operator: f.fx.A.userId, pack_scan_id: 'string', verification_method: 'product_barcode',
          scanned_value: barcode, resolution_method: 'barcode', resolved_variant_id: f.variantId, quantity: 1,
          lasyncro_order_id: f.orderId, lasyncro_line_item_id: f.lineItemId,
        }),
      ],
    });
    // A product scan is never recorded as an individual LSU verification.
    expect(auditRows(after)[1]).not.toHaveProperty('lasyncro_unit_id');
  });

  it('OD-D — two orders of one variant: generic Pack of one never mutates the other order\'s units, custody or inventory', async () => {
    const { other, mine } = await twoOrders();
    await packClaim(mine);
    const otherBefore = await state(other);
    expect(Object.values(unitStatuses(otherBefore))).toEqual(['picked', 'picked']);
    const g = await genericPack(mine, 1, { barcode: await productBarcode(mine) });
    const otherAfter = await state(other);
    console.info('[PACK_LSU_OD_D_OBSERVED]', { g: [g.status, g.body], otherUnits: unitStatuses(otherAfter) });
    // `state(other)` covers the other order's batch, order status, every unit of
    // the variant, Pick lineage/settlement, inventory_truth, movements and audit.
    expect({ g: { status: g.status, packed: g.body?.order_packed }, other: otherAfter })
      .toEqual({ g: { status: 201, packed: true }, other: otherBefore });
  });

  it('OD-E — duplicate LSU, excess quantity and wrong product are refused without additional writes', async () => {
    const f = await mixedLine();
    const [, exact] = f.shelf;
    await packClaim(f);
    const x = await freeScan(f, exact);
    expect(x.status).toBe(200);
    const s1 = await state(f);

    const dup = await freeScan(f, exact);
    const afterDup = await state(f);
    const excess = await genericPack(f, 2, { barcode: await productBarcode(f) }); // only 1 unlabelled unit is generic-eligible
    const afterExcess = await state(f);
    const wrong = await genericPack(f, 1, { barcode: await productBarcode(f, f.fx.variants[1].lasyncro_variant_id) });
    const afterWrong = await state(f);
    console.info('[PACK_LSU_OD_E_OBSERVED]', { dup: [dup.status, dup.body], excess: [excess.status, excess.body], wrong: [wrong.status, wrong.body] });
    expect({
      dup: dup.status, afterDup, excess: excess.status, afterExcess, wrong: wrong.status, afterWrong,
    }).toEqual({
      dup: 409, afterDup: s1, excess: 409, afterExcess: s1, wrong: 409, afterWrong: s1,
    });
  });

  it('OD-F — completion only after all eligible contents are verified; fulfillment stays pending', async () => {
    const f = await mixedLine();
    const [unlabelled, exact] = f.shelf;
    await packClaim(f);
    const before = await state(f);

    const g = await genericPack(f, 1, { barcode: await productBarcode(f) }); // the unlabelled remainder first
    const mid = await state(f);
    console.info('[PACK_LSU_OD_F_MID_OBSERVED]', { g: [g.status, g.body], units: unitStatuses(mid), orderStatus: mid.ows?.status });
    expect({
      g: { status: g.status, complete: g.body.order_complete, packed: g.body.order_packed },
      units: unitStatuses(mid), orderStatus: mid.ows.status,
    }).toEqual({
      g: { status: 201, complete: false, packed: false },
      // The exact Pick LSU is still outstanding and must not be swept by the count.
      units: { [unlabelled]: 'packed', [exact]: 'picked' }, orderStatus: 'packing',
    });

    const x = await freeScan(f, exact);
    const after = await state(f);
    expect({
      x: { status: x.status, complete: x.body.order_complete, packed: x.body.order_packed },
      orderStatus: after.ows.status, units: unitStatuses(after),
      lineage: after.lineage, settlement: after.settlement,
      fulfillment: after.fulfillment.status, shipments: after.shipments,
    }).toEqual({
      x: { status: 200, complete: true, packed: true },
      orderStatus: 'packed', units: { [unlabelled]: 'packed', [exact]: 'packed' },
      lineage: before.lineage, settlement: before.settlement,
      fulfillment: 'pending', shipments: [],
    });
  });
});

describe('SF-PACK-LSU-ENFORCEMENT-01 — UQ-07 generic product verification', () => {
  it('UQ7-A — missing product barcode is refused before any write', async () => {
    const f = await productOnlyLine(1);
    await packClaim(f);
    const before = await state(f);
    const res = await genericPack(f, 1); // no scanned_value
    const after = await state(f);
    expect({ status: res.status, error: res.body?.error, after })
      .toEqual({ status: 400, error: 'PACK_PRODUCT_BARCODE_REQUIRED', after: before });
  });

  it('UQ7-B — wrong, unknown and LSU values on the generic channel are refused with zero writes', async () => {
    const f = await productOnlyLine(1);
    await packClaim(f);
    const before = await state(f);
    const other = await productBarcode(f, f.fx.variants[1].lasyncro_variant_id);
    const wrong = await genericPack(f, 1, { barcode: other });
    // A client-asserted variant cannot override the server-resolved barcode.
    const spoof = await genericPack(f, 1, { barcode: other, variantId: f.variantId });
    const unknown = await genericPack(f, 1, { barcode: `NO-SUCH-${crypto.randomBytes(3).toString('hex')}` });
    const lsu = await genericPack(f, 1, { barcode: 'LSU-00000000' });
    const after = await state(f);
    expect({
      wrong: [wrong.status, wrong.body?.error], spoof: [spoof.status, spoof.body?.error],
      unknown: [unknown.status, unknown.body?.error], lsu: [lsu.status, lsu.body?.error], after,
    }).toEqual({
      wrong: [409, 'PACK_VARIANT_MISMATCH'], spoof: [409, 'PACK_VARIANT_MISMATCH'],
      unknown: [404, 'PACK_PRODUCT_BARCODE_NOT_RECOGNISED'], lsu: [409, 'PACK_GENERIC_LSU_NOT_ALLOWED'], after: before,
    });
  });

  it('UQ7-C — correct barcode within generic eligibility packs; above it is refused; the line is chosen server-side when omitted', async () => {
    const f = await productOnlyLine(2);
    await packClaim(f);
    const barcode = await productBarcode(f);
    const before = await state(f);
    const over = await genericPack(f, 3, { barcode });
    expect({ status: over.status, state: await state(f) }).toEqual({ status: 409, state: before });
    // Line omitted: the server selects this order's line from the resolved variant.
    const first = await request(app).post('/api/v1/wms/pack/scan').set(bearer(f.token)).send({
      pick_batch_id: f.batchId, lasyncro_order_id: f.orderId, quantity_confirmed: 1, scanned_value: barcode,
      pack_session_id: packSessions.get(`${f.batchId}:${f.orderId}`),
    });
    expect({ status: first.status, complete: first.body.order_complete }).toEqual({ status: 201, complete: false });
    const second = await genericPack(f, 1, { barcode });
    const after = await state(f);
    expect({
      second: { status: second.status, complete: second.body.order_complete, packed: second.body.order_packed },
      packScans: packRows(after), orderStatus: after.ows.status, movements: after.movements, truth: after.truth,
      methods: auditRows(after).map((a: any) => [a.verification_method, a.scanned_value, a.quantity]),
    }).toEqual({
      second: { status: 201, complete: true, packed: true },
      packScans: [{ unit: null, qty: 1, status: 'confirmed' }, { unit: null, qty: 1, status: 'confirmed' }],
      orderStatus: 'packed', movements: before.movements, truth: before.truth,
      methods: [['product_barcode', barcode, 1], ['product_barcode', barcode, 1]],
    });
  });

  it('UQ7-D — manual fallback: operator refused, reason required, owner/admin audited, never covers an LSU', async () => {
    const f = await mixedLine();
    const [unlabelled, exact] = f.shelf;
    const admin = await createMember(f.shopId, 'pack-admin', 'admin');
    const asAdmin: F = { ...f, token: admin.token };
    await packClaim(asAdmin);
    const before = await state(f);

    const operator = await genericPack(f, 1, { manual: true, manualReason: 'label unreadable', token: f.fx.A.token });
    const noReason = await genericPack(asAdmin, 1, { manual: true });
    const coverLsu = await genericPack(asAdmin, 2, { manual: true, manualReason: 'label unreadable' });
    const afterRefusals = await state(f);
    expect({
      operator: [operator.status, operator.body?.error], noReason: [noReason.status, noReason.body?.error],
      coverLsu: [coverLsu.status, coverLsu.body?.error], afterRefusals,
    }).toEqual({
      operator: [403, 'PACK_MANUAL_FALLBACK_NOT_AUTHORIZED'], noReason: [400, 'PACK_MANUAL_REASON_REQUIRED'],
      coverLsu: [409, 'PACK_LSU_VERIFICATION_REQUIRED'], afterRefusals: before,
    });

    const manual = await genericPack(asAdmin, 1, { manual: true, manualReason: 'product barcode unreadable' });
    const mid = await state(f);
    expect({
      manual: { status: manual.status, complete: manual.body.order_complete, packed: manual.body.order_packed },
      units: unitStatuses(mid),
      audit: auditRows(mid),
    }).toEqual({
      manual: { status: 201, complete: false, packed: false },
      units: { [unlabelled]: 'packed', [exact]: 'picked' },
      audit: [expect.objectContaining({
        operator: admin.userId, verification_method: 'manual_fallback', manual_reason: 'product barcode unreadable',
        authorized_roles: ['admin'], quantity: 1, scanned_value: null,
      })],
    });

    const x = await freeScanAs(f, exact, admin.token);
    expect({ status: x.status, packed: x.body.order_packed }).toEqual({ status: 200, packed: true });
  });

  it('UQ7-E — a replayed generic verification (same client_event_id) is refused without additional writes', async () => {
    const f = await productOnlyLine(2);
    await packClaim(f);
    const barcode = await productBarcode(f);
    const eventId = crypto.randomUUID();
    const first = await genericPack(f, 1, { barcode, clientEventId: eventId });
    expect(first.status).toBe(201);
    const s1 = await state(f);
    const replay = await genericPack(f, 1, { barcode, clientEventId: eventId });
    const afterReplay = await state(f);
    expect({ status: replay.status, error: replay.body?.error, afterReplay })
      .toEqual({ status: 409, error: 'PACK_SCAN_ALREADY_RECORDED', afterReplay: s1 });
    const next = await genericPack(f, 1, { barcode, clientEventId: crypto.randomUUID() });
    expect({ status: next.status, packed: next.body.order_packed }).toEqual({ status: 201, packed: true });
  });

  it('UQ7-F — cross-order and cross-tenant Pack attempts are refused without touching either order or tenant', async () => {
    const { other, mine } = await twoOrders();
    await packClaim(mine);
    const mineBefore = await state(mine);
    const otherBefore = await state(other);

    // Cross-order: this order's Pack cannot verify another order's line or unit.
    const crossLine = await genericPack(mine, 1, { barcode: await productBarcode(mine), lineItemId: other.lineItemId });
    const crossUnit = await freeScan(mine, other.shelf[0]);

    // Cross-tenant: another shop can neither resolve nor pack this tenant's evidence.
    const foreignFx = await fixture();
    const foreign = await freeScanAs(mine, other.shelf[1], foreignFx.A.token);
    const foreignGeneric = await genericPack(mine, 1, { barcode: await productBarcode(mine), token: foreignFx.A.token });

    expect({
      crossLine: crossLine.status, crossUnit: [crossUnit.status, crossUnit.body?.error],
      foreign: [foreign.status, foreign.body?.error], foreignGeneric: foreignGeneric.status,
      mine: await state(mine), other: await state(other),
    }).toEqual({
      crossLine: 404, crossUnit: [409, 'pack_context_mismatch'],
      foreign: [404, 'unit_not_found'], foreignGeneric: 404,
      mine: mineBefore, other: otherBefore,
    });
  });
});

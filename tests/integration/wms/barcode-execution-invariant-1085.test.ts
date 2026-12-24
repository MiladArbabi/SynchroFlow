/**
 * GH-1085 / BARCODE-LIFECYCLE-01 — Slice C.
 *
 * The execution invariant for Stow and Pick: inventory may not be moved by
 * a Stow unless the operator scanned the exact physical unit, and Pick
 * execution owns scan identity/recovery for the stock it picks.
 *
 * GH-1145 SUPERSEDES the original Release-time prerequisites of this suite.
 * Release eligibility is canonical physical stock only: stock releases and
 * reserves regardless of variant barcode, inventory_units rows,
 * label_printed_at or barcode_print_jobs. C3/C4/C7 were converted from
 * "release is refused" into "release succeeds" regressions; the Stow identity
 * cases (C1/C2/C2b) are unchanged.
 *
 * TWO KINDS OF EVIDENCE, NEVER INTERCHANGEABLE
 *   exact-unit   LSU- — one physical unit, one sticker. The only thing that
 *                can prove "this box in my hand is the one the task means".
 *   product      variants.barcode (EAN/UPC/GTIN) and the LSP- catalog
 *                identity. Both identify a SKU, not a unit.
 *
 * Slice B established that a printed LSU- label (label_printed_at) is the
 * acknowledgement that a unit is physically identifiable. Slice C originally
 * carried that through to Stow confirm and Pick release/reservation; after
 * GH-1145 it remains a Stow and Pick-execution concern, not a Release gate.
 *
 * GH-1396 (R5–R10) adds ONE counted route: on a Receive line whose laSyncro
 * product code the operator confirmed, a scan of that code plus a count places
 * that many unlabelled units. It is recorded as a count, never as a scan of a
 * physical unit. Every other Stow keeps C1/C2/C2b exactly.
 *
 * Real services and the real release route against the disposable
 * synchroflow_test_* database (`npm run test:integration`).
 */
const mockSyncStowed = jest.fn((..._args: unknown[]) => Promise.resolve());
// No provider call may leave the test, and a replay must not repeat the sync.
jest.mock('api-src/services/wms/shopifyInventorySync.service', () => ({
  ...jest.requireActual('api-src/services/wms/shopifyInventorySync.service'),
  syncStowedQuantityToShopify: (...args: unknown[]) => mockSyncStowed(...args),
}));

import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import db, { systemQuery, withTenant, runWithTenantContext } from '@lasyncro/backend-core/db.js';
import { seedFreshInstall } from 'api-src/scripts/seed_fresh_install';
import { processDomainEvent } from 'api-src/events/processDomainEvent';
import { syncProducts } from 'api-src/services/shopify/shopifyProducts.core';
import { confirmStow } from 'api-src/services/wms/stow.service';
import {
  confirmReceiveJobLineCount, createReceiveJob, inspectReceiveJobLine,
} from 'api-src/services/wms/receiveJob.service';
import { issueTestToken } from '../../unit/helpers/auth';

const app = createApp();
jest.setTimeout(240000);

/**
 * The exact trigger closeReceiveJob writes for its Stow tasks
 * (receiveJob.service.ts — createStowTask({ trigger: 'inbound_stock' })).
 * Read from source, not assumed.
 */
const RECEIVE_STOW_TRIGGER = 'inbound_stock';

beforeAll(() => {
  process.env.SHOPIFY_API_SECRET = process.env.SHOPIFY_API_SECRET || 'test_shopify_secret';
  process.env.SHOPIFY_API_KEY = process.env.SHOPIFY_API_KEY || 'test_shopify_key';
  process.env.API_URL = process.env.API_URL || 'https://api.test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret';
});

// ── provisioning (same pattern as the other GH-1085 suites) ────────────────

async function pumpEvents(shopId: number, afterId = 0): Promise<number> {
  const rows = await withTenant(shopId, (trx) =>
    trx('domain_events').where({ shop_id: shopId }).andWhere('id', '>', afterId)
      .orderBy('id', 'asc').select('id'));
  for (const row of rows) {
    await runWithTenantContext(shopId, () => processDomainEvent(row.id));
  }
  return rows.length > 0 ? Number(rows[rows.length - 1].id) : afterId;
}

async function hmacInstall(shopDomain: string): Promise<{ shopId: number; userId: number }> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const params = { shop: shopDomain, timestamp };
  const message = Object.keys(params).sort()
    .map((k) => `${k}=${params[k as keyof typeof params]}`).join('&');
  const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(message).digest('hex');
  const install = await request(app)
    .get('/api/v1/integrations/shopify/install').query({ ...params, hmac }).redirects(0);
  expect(install.status).toBe(302);
  const lookup = await systemQuery(
    db.raw('SELECT public.resolve_auth_user_by_email(?) AS value',
      [`shopify-install+${shopDomain}@lasyncro.internal`]));
  const ghost = lookup.rows?.[0]?.value;
  expect(ghost).toBeTruthy();
  return { shopId: ghost.shop_id as number, userId: ghost.id as number };
}

async function provisionFt2Shop(label: string) {
  const shopDomain = `bei1085-${label}-${Date.now()}.myshopify.com`;
  const { shopId, userId } = await hmacInstall(shopDomain);
  await seedFreshInstall(shopId);
  await withTenant(shopId, (trx) =>
    trx('integrations').insert({
      shop_id: shopId, platform: 'shopify', platform_shop_name: shopDomain,
      sync_status: 'COMPLETED', updated_at: new Date(),
    }));
  let c = 0;
  c = await pumpEvents(shopId, c);
  c = await pumpEvents(shopId, c);
  c = await pumpEvents(shopId, c);
  const token = issueTestToken({ userId, shopId });
  const confirm = await request(app).post('/api/v1/lifecycle/ft2/confirm')
    .set('Authorization', `Bearer ${token}`).send({});
  expect(confirm.status).toBe(200);
  await pumpEvents(shopId);
  return { shopId, userId, token, rootLocationCode: `WH-${shopId}-ROOT` };
}

// ── catalog / warehouse fixtures ───────────────────────────────────────────

async function seedMappedVariant(shopId: number, externalBarcode: string | null): Promise<string> {
  const nonce = crypto.randomBytes(5).toString('hex');
  const externalVariantId = `gid://shopify/ProductVariant/1085C${nonce}`;
  await withTenant(shopId, (trx) =>
    syncProducts(trx, shopId, [{
      node: {
        id: `gid://shopify/Product/1085C${nonce}`,
        title: `GH1085C fixture ${nonce}`,
        status: 'ACTIVE',
        productType: 'Widgets',
        featuredImage: null,
        variants: { edges: [{ node: {
          id: externalVariantId,
          title: 'Default Title',
          sku: `GH1085C-${nonce}`,
          barcode: externalBarcode,
          image: null,
          inventoryItem: { id: `gid://shopify/InventoryItem/1085C${nonce}`, unitCost: { amount: '4.00' } },
        } }] },
      },
    }]));
  const mapping = await withTenant(shopId, (trx) =>
    trx('external_product_identity_map')
      .where({ shop_id: shopId, platform: 'shopify', external_variant_id: externalVariantId })
      .first('lasyncro_variant_id'));
  expect(mapping?.lasyncro_variant_id).toBeTruthy();
  return mapping!.lasyncro_variant_id as string;
}

/** An active pick bin under the tenant's warehouse root. */
async function createPickBin(shopId: number, rootLocationCode: string): Promise<string> {
  const binCode = `BIN-C${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  await withTenant(shopId, async (trx) => {
    const root = await trx('warehouse_locations')
      .where({ shop_id: shopId, location_code: rootLocationCode })
      .first('warehouse_id');
    expect(root?.warehouse_id).toBeTruthy();
    await trx('warehouse_locations').insert({
      shop_id: shopId,
      warehouse_id: root!.warehouse_id,
      location_code: binCode,
      type: 'bin',
      parent_location_code: rootLocationCode,
      active: true,
      zone_type: 'pick',
    });
  });
  return binCode;
}

async function seedTruth(
  shopId: number,
  lasyncroVariantId: string,
  locationCode: string,
  quantity: number
): Promise<void> {
  await withTenant(shopId, (trx) =>
    trx('inventory_truth').insert({
      shop_id: shopId,
      lasyncro_variant_id: lasyncroVariantId,
      location_code: locationCode,
      on_hand_quantity: quantity,
      reserved_quantity: 0,
      committed_quantity: 0,
      available_quantity: quantity,
      last_evaluated_at: new Date(),
    }));
}

/** supplier → PO → receive_job → receive_job_line, the anchor units require. */
async function seedReceiveJobLine(shopId: number, lasyncroVariantId: string): Promise<string> {
  return withTenant(shopId, async (trx) => {
    const [supplier] = await trx('suppliers')
      .insert({ shop_id: shopId, name: `GH1085C supplier ${crypto.randomUUID()}` })
      .returning('id');
    const [po] = await trx('purchase_orders')
      .insert({ shop_id: shopId, supplier_id: supplier.id, status: 'draft' })
      .returning('id');
    const [job] = await trx('receive_jobs')
      .insert({ shop_id: shopId, po_id: po.id })
      .returning('receive_job_id');
    const [jobLine] = await trx('receive_job_lines')
      .insert({
        shop_id: shopId,
        receive_job_id: job.receive_job_id,
        lasyncro_variant_id: lasyncroVariantId,
        quantity_expected: 10,
      })
      .returning('receive_job_line_id');
    return jobLine.receive_job_line_id as string;
  });
}

/**
 * Units in the CANONICAL RECEIVE SHAPE at warehouse root:
 * status 'received' and current_location_code NULL. That null is not missing
 * data — stow.service.ts's STOW-LSU-01 note states a received unit "has never
 * had one", its stock having been credited to WH-{shopId}-ROOT by
 * closeReceiveJob. batchConfirmUnits writes exactly this shape.
 */
async function seedReceivedUnits(
  shopId: number,
  opts: { lasyncroVariantId: string; receiveJobLineId: string; count: number; labelPrinted?: boolean }
): Promise<string[]> {
  const ids: string[] = [];
  await withTenant(shopId, async (trx) => {
    for (let seq = 1; seq <= opts.count; seq++) {
      const unitId = `LSU-${crypto.randomBytes(4).toString('hex')}`;
      await trx('inventory_units').insert({
        shop_id: shopId,
        lasyncro_unit_id: unitId,
        lasyncro_variant_id: opts.lasyncroVariantId,
        receive_job_line_id: opts.receiveJobLineId,
        receive_sequence: seq,
        status: 'received',
        current_location_code: null,
        label_printed_at: opts.labelPrinted ? new Date() : null,
      });
      ids.push(unitId);
    }
  });
  return ids;
}

/** Units physically stowed into a pick bin — the shape a bin allocation draws on. */
async function seedStowedUnits(
  shopId: number,
  opts: {
    lasyncroVariantId: string;
    receiveJobLineId: string;
    count: number;
    locationCode: string;
    labelPrinted: boolean;
    startSequence?: number;
  }
): Promise<string[]> {
  const ids: string[] = [];
  const start = opts.startSequence ?? 1;
  await withTenant(shopId, async (trx) => {
    for (let i = 0; i < opts.count; i++) {
      const unitId = `LSU-${crypto.randomBytes(4).toString('hex')}`;
      await trx('inventory_units').insert({
        shop_id: shopId,
        lasyncro_unit_id: unitId,
        lasyncro_variant_id: opts.lasyncroVariantId,
        receive_job_line_id: opts.receiveJobLineId,
        receive_sequence: start + i,
        status: 'stowed',
        current_location_code: opts.locationCode,
        label_printed_at: opts.labelPrinted ? new Date() : null,
      });
      ids.push(unitId);
    }
  });
  return ids;
}

/** A releasable order carrying exactly the fixture variant. */
async function seedOrder(
  shopId: number,
  lasyncroVariantId: string,
  quantity: number
): Promise<string> {
  const lasyncroOrderId = crypto.randomUUID();
  const now = new Date();
  const variant = await withTenant(shopId, (trx) =>
    trx('variants').where({ shop_id: shopId, lasyncro_variant_id: lasyncroVariantId })
      .first('lasyncro_product_id'));

  await withTenant(shopId, async (trx) => {
    await trx('orders').insert({
      lasyncro_order_id: lasyncroOrderId, shop_id: shopId, payment_state: 'paid',
      currency: 'USD', total_price: '100.00', subtotal_price: '100.00', total_tax: '0.00',
      order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
    });
    await trx('external_order_identity_map').insert({
      lasyncro_order_id: lasyncroOrderId, shop_id: shopId, platform: 'shopify',
      external_order_id: String(Date.now()) + String(Math.floor(Math.random() * 1e6)).padStart(6, '0'),
    });
    await trx('order_line_items').insert({
      lasyncro_line_item_id: crypto.randomUUID(),
      lasyncro_order_id: lasyncroOrderId,
      lasyncro_product_id: variant!.lasyncro_product_id,
      lasyncro_variant_id: lasyncroVariantId,
      sku: null, title: 'GH1085C order line', quantity,
      unit_price: '10.00', line_total: (10 * quantity).toFixed(2),
      created_at: now, updated_at: now,
    });
    // Projection-single-writer guarded (migration 0076) — same transaction-local
    // guard the other GH-1085 suites use for an authorised fixture.
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({
      lasyncro_fulfillment_id: crypto.randomUUID(),
      lasyncro_order_id: lasyncroOrderId, status: 'pending', status_updated_at: now,
    });
  });

  return lasyncroOrderId;
}

// ── state readers ──────────────────────────────────────────────────────────

async function variantState(shopId: number, lasyncroVariantId: string) {
  return withTenant(shopId, async (trx) => ({
    truth: await trx('inventory_truth')
      .where({ shop_id: shopId, lasyncro_variant_id: lasyncroVariantId })
      .orderBy('location_code')
      .select('location_code', 'on_hand_quantity', 'reserved_quantity', 'available_quantity'),
    movements: await trx('inventory_movements')
      .where({ shop_id: shopId, lasyncro_variant_id: lasyncroVariantId })
      .orderBy('lasyncro_inventory_movement_id')
      .select('movement_type', 'quantity_delta', 'location_code'),
    allocations: await trx('pick_reservation_allocations')
      .where({ shop_id: shopId, lasyncro_variant_id: lasyncroVariantId })
      .select('pick_batch_id', 'location_code', 'quantity'),
    units: await trx('inventory_units')
      .where({ shop_id: shopId, lasyncro_variant_id: lasyncroVariantId })
      .orderBy('receive_sequence')
      .select('lasyncro_unit_id', 'status', 'current_location_code', 'label_printed_at'),
  }));
}

async function stowTaskRow(shopId: number, stowTaskId: string) {
  return withTenant(shopId, (trx) =>
    trx('stow_tasks').where({ shop_id: shopId, stow_task_id: stowTaskId })
      .first('status', 'quantity', 'location_code', 'completed_at'));
}

/**
 * An in-progress Receive-created Stow task, claimed and destined for a bin.
 * Carries its Receive-line lineage exactly as closeReceiveJob → createStowTask
 * writes it (migration 0184), so confirmStow reaches the LSU checks.
 */
async function seedInProgressReceiveStow(
  shopId: number,
  userId: number,
  opts: { lasyncroVariantId: string; receiveJobLineId: string; quantity: number; locationCode: string }
): Promise<string> {
  const [row] = await withTenant(shopId, (trx) =>
    trx('stow_tasks').insert({
      shop_id: shopId,
      lasyncro_variant_id: opts.lasyncroVariantId,
      receive_job_line_id: opts.receiveJobLineId,
      quantity: opts.quantity,
      location_code: opts.locationCode,
      status: 'in_progress',
      trigger: RECEIVE_STOW_TRIGGER,
      claimed_by: userId,
      claimed_at: new Date(),
    }).returning('stow_task_id'));
  return row.stow_task_id as string;
}

function releaseBatch(token: string, orderId: string) {
  return request(app).post('/api/v1/wms/batch/release')
    .set('Authorization', `Bearer ${token}`)
    .send({ priority_order_ids: [orderId], exclusive: true });
}

/**
 * GH-1145: a Release of canonical physical stock succeeds and reserves exactly
 * the expected quantity at the expected bin — on_hand unchanged, reserved up,
 * available down.
 */
async function expectReleasedAt(
  shopId: number,
  lasyncroVariantId: string,
  release: request.Response,
  before: Awaited<ReturnType<typeof variantState>>,
  locationCode: string,
  quantity: number
) {
  expect({ status: release.status, body: release.body })
    .toMatchObject({ status: 201, body: { pick_batch_id: expect.any(String) } });

  const after = await variantState(shopId, lasyncroVariantId);

  expect(after.allocations).toEqual([
    expect.objectContaining({
      pick_batch_id: release.body.pick_batch_id,
      location_code: locationCode,
      quantity,
    }),
  ]);

  expect(after.movements.filter((m: any) => m.movement_type === 'reservation_hold')).toEqual([
    expect.objectContaining({ movement_type: 'reservation_hold', location_code: locationCode }),
  ]);

  const truthAfter = after.truth.find((t: any) => t.location_code === locationCode)!;
  const truthBefore = before.truth.find((t: any) => t.location_code === locationCode)!;
  expect(Number(truthAfter.on_hand_quantity)).toBe(Number(truthBefore.on_hand_quantity));
  expect(Number(truthAfter.reserved_quantity)).toBe(Number(truthBefore.reserved_quantity) + quantity);
  expect(Number(truthAfter.available_quantity)).toBe(Number(truthBefore.available_quantity) - quantity);
}

// ── C1 ─────────────────────────────────────────────────────────────────────

it('C1 — a Receive-created Stow cannot move inventory without an exact LSU scan', async () => {
  const shop = await provisionFt2Shop(crypto.randomUUID());
  const variantId = await seedMappedVariant(shop.shopId, null);
  const binCode = await createPickBin(shop.shopId, shop.rootLocationCode);

  await seedTruth(shop.shopId, variantId, shop.rootLocationCode, 2);
  const jobLineId = await seedReceiveJobLine(shop.shopId, variantId);
  // Units DO exist, so a refusal cannot be blamed on "no units resolved" —
  // today's FIFO fallback has everything it needs to succeed.
  await seedReceivedUnits(shop.shopId, {
    lasyncroVariantId: variantId, receiveJobLineId: jobLineId, count: 2, labelPrinted: true,
  });

  const stowTaskId = await seedInProgressReceiveStow(shop.shopId, shop.userId, {
    lasyncroVariantId: variantId, receiveJobLineId: jobLineId, quantity: 2, locationCode: binCode,
  });

  const before = await variantState(shop.shopId, variantId);
  const beforeTask = await stowTaskRow(shop.shopId, stowTaskId);

  // No lasyncroUnitId — the operator never scanned a physical unit.
  await expect(
    withTenant(shop.shopId, (trx) =>
      confirmStow(trx, { stowTaskId, shopId: shop.shopId, claimedBy: shop.userId }))
  ).rejects.toThrow(/unit|LSU/i);

  const after = await variantState(shop.shopId, variantId);

  // Nothing physical may be inferred from a task alone.
  expect(await stowTaskRow(shop.shopId, stowTaskId)).toEqual(beforeTask);
  expect(after.truth).toEqual(before.truth);
  expect(after.units).toEqual(before.units);
  expect(after.movements).toEqual(before.movements);
});

// ── C2 ─────────────────────────────────────────────────────────────────────

it('C2 — a Stow scan of another variant\'s LSU fails closed', async () => {
  const shop = await provisionFt2Shop(crypto.randomUUID());
  const variantA = await seedMappedVariant(shop.shopId, null);
  const variantB = await seedMappedVariant(shop.shopId, null);
  const binCode = await createPickBin(shop.shopId, shop.rootLocationCode);

  // Plenty of variant-A stock at source, so a refusal can never be a shortage.
  await seedTruth(shop.shopId, variantA, shop.rootLocationCode, 10);

  const lineA = await seedReceiveJobLine(shop.shopId, variantA);
  await seedReceivedUnits(shop.shopId, {
    lasyncroVariantId: variantA, receiveJobLineId: lineA, count: 2, labelPrinted: true,
  });

  const lineB = await seedReceiveJobLine(shop.shopId, variantB);
  const [foreignUnitId] = await seedReceivedUnits(shop.shopId, {
    lasyncroVariantId: variantB, receiveJobLineId: lineB, count: 1, labelPrinted: true,
  });

  const stowTaskId = await seedInProgressReceiveStow(shop.shopId, shop.userId, {
    lasyncroVariantId: variantA, receiveJobLineId: lineA, quantity: 1, locationCode: binCode,
  });

  const beforeA = await variantState(shop.shopId, variantA);
  const beforeB = await variantState(shop.shopId, variantB);
  const beforeTask = await stowTaskRow(shop.shopId, stowTaskId);

  await expect(
    withTenant(shop.shopId, (trx) =>
      confirmStow(trx, {
        stowTaskId, shopId: shop.shopId, claimedBy: shop.userId,
        lasyncroUnitId: foreignUnitId,
      }))
  ).rejects.toThrow(/mismatch|variant|unit/i);

  // The scanned unit belongs to a different product — nothing may move.
  expect(await stowTaskRow(shop.shopId, stowTaskId)).toEqual(beforeTask);
  expect(await variantState(shop.shopId, variantA)).toEqual(beforeA);
  expect(await variantState(shop.shopId, variantB)).toEqual(beforeB);
});

// ── C2b ────────────────────────────────────────────────────────────────────

it('C2b — one LSU scan cannot bulk-stow additional inbound units', async () => {
  const shop = await provisionFt2Shop(crypto.randomUUID());
  const variantId = await seedMappedVariant(shop.shopId, null);
  const binCode = await createPickBin(shop.shopId, shop.rootLocationCode);

  // Generous source stock, so a refusal can never be a shortage.
  await seedTruth(shop.shopId, variantId, shop.rootLocationCode, 5);

  // Two units on ONE receive line — exactly the shape the sibling FIFO
  // currently reaches for once the scanned unit is consumed.
  const jobLineId = await seedReceiveJobLine(shop.shopId, variantId);
  const unitIds = await seedReceivedUnits(shop.shopId, {
    lasyncroVariantId: variantId, receiveJobLineId: jobLineId, count: 2, labelPrinted: true,
  });
  expect(unitIds).toHaveLength(2);

  const stowTaskId = await seedInProgressReceiveStow(shop.shopId, shop.userId, {
    lasyncroVariantId: variantId, receiveJobLineId: jobLineId, quantity: 2, locationCode: binCode,
  });

  const before = await variantState(shop.shopId, variantId);
  const beforeTask = await stowTaskRow(shop.shopId, stowTaskId);

  /**
   * The operator scanned ONE box and claimed TWO were placed. The second unit
   * was never in anyone's hand, so the backend must not infer it — inbound
   * Stow is one physical scan to one exact physical unit.
   *
   * Scoped to 'inbound_stock' deliberately. return_restock,
   * order_cancelled_mid_pick and problem_center carry their own identity
   * contracts and are untouched by this invariant.
   */
  await expect(
    withTenant(shop.shopId, (trx) =>
      confirmStow(trx, {
        stowTaskId,
        shopId: shop.shopId,
        claimedBy: shop.userId,
        lasyncroUnitId: unitIds[0],
        quantityPlaced: 2,
      }))
  ).rejects.toThrow(/unit|LSU|quantity/i);

  const after = await variantState(shop.shopId, variantId);

  // Nothing moved: not the task, not the source, not the destination, and in
  // particular not the unscanned sibling.
  expect(await stowTaskRow(shop.shopId, stowTaskId)).toEqual(beforeTask);
  expect(after.truth).toEqual(before.truth);
  expect(after.units).toEqual(before.units);
  expect(after.movements).toEqual(before.movements);
});

// ── C3 ─────────────────────────────────────────────────────────────────────

it('C3 — canonical physical stock with no external barcode and no LSU rows releases; identity/recovery belongs to Pick execution', async () => {
  const shop = await provisionFt2Shop(crypto.randomUUID());
  const variantId = await seedMappedVariant(shop.shopId, null);
  const binCode = await createPickBin(shop.shopId, shop.rootLocationCode);

  await seedTruth(shop.shopId, variantId, binCode, 2);
  const orderId = await seedOrder(shop.shopId, variantId, 2);

  // Fixture identity: no external barcode, only the LSP- catalog identity
  // from ingestion, and no LSU rows. GH-1145: none of that gates Release —
  // scan identity/recovery is resolved at Pick execution.
  const variantRow = await withTenant(shop.shopId, (trx) =>
    trx('variants').where({ shop_id: shop.shopId, lasyncro_variant_id: variantId })
      .first('barcode', 'lasyncro_barcode'));
  expect(variantRow!.barcode).toBeNull();
  expect(variantRow!.lasyncro_barcode).toMatch(/^LSP-/);

  const before = await variantState(shop.shopId, variantId);
  expect(before.units).toEqual([]);

  const release = await releaseBatch(shop.token, orderId);

  await expectReleasedAt(shop.shopId, variantId, release, before, binCode, 2);
});

// ── C4 ─────────────────────────────────────────────────────────────────────

it('C4 — missing label_printed_at does not block Release', async () => {
  const shop = await provisionFt2Shop(crypto.randomUUID());
  const variantId = await seedMappedVariant(shop.shopId, null);
  const binCode = await createPickBin(shop.shopId, shop.rootLocationCode);

  await seedTruth(shop.shopId, variantId, binCode, 2);
  const jobLineId = await seedReceiveJobLine(shop.shopId, variantId);

  // Enough units, in the right bin, but no label has ever been acknowledged.
  // GH-1145: label acknowledgement is not a Release prerequisite.
  await seedStowedUnits(shop.shopId, {
    lasyncroVariantId: variantId, receiveJobLineId: jobLineId, count: 2,
    locationCode: binCode, labelPrinted: false,
  });

  const orderId = await seedOrder(shop.shopId, variantId, 2);
  const before = await variantState(shop.shopId, variantId);
  expect(before.units).toHaveLength(2);
  expect(before.units.every((u: any) => u.label_printed_at === null)).toBe(true);

  const release = await releaseBatch(shop.token, orderId);

  await expectReleasedAt(shop.shopId, variantId, release, before, binCode, 2);
});

// ── C5 ─────────────────────────────────────────────────────────────────────

it('C5 — stock covered by physically acknowledged LSU labels releases normally', async () => {
  const shop = await provisionFt2Shop(crypto.randomUUID());
  const variantId = await seedMappedVariant(shop.shopId, null);
  const binCode = await createPickBin(shop.shopId, shop.rootLocationCode);

  await seedTruth(shop.shopId, variantId, binCode, 2);
  const jobLineId = await seedReceiveJobLine(shop.shopId, variantId);

  // Location-aware coverage: same shop, same variant, stowed INTO the
  // allocation bin, labels acknowledged.
  await seedStowedUnits(shop.shopId, {
    lasyncroVariantId: variantId, receiveJobLineId: jobLineId, count: 2,
    locationCode: binCode, labelPrinted: true,
  });

  const orderId = await seedOrder(shop.shopId, variantId, 2);
  const before = await variantState(shop.shopId, variantId);

  const release = await releaseBatch(shop.token, orderId);
  expect({ status: release.status, body: release.body })
    .toMatchObject({ status: 201, body: { pick_batch_id: expect.any(String) } });

  const after = await variantState(shop.shopId, variantId);

  expect(after.allocations).toEqual([
    expect.objectContaining({
      pick_batch_id: release.body.pick_batch_id,
      location_code: binCode,
      quantity: 2,
    }),
  ]);

  expect(after.movements.filter((m: any) => m.movement_type === 'reservation_hold')).toEqual([
    expect.objectContaining({ movement_type: 'reservation_hold', location_code: binCode }),
  ]);

  const binTruth = after.truth.find((t: any) => t.location_code === binCode)!;
  const binBefore = before.truth.find((t: any) => t.location_code === binCode)!;
  expect(Number(binTruth.on_hand_quantity)).toBe(Number(binBefore.on_hand_quantity));
  expect(Number(binTruth.reserved_quantity)).toBe(Number(binBefore.reserved_quantity) + 2);
  expect(Number(binTruth.available_quantity)).toBe(Number(binBefore.available_quantity) - 2);
});

// ── C6 ─────────────────────────────────────────────────────────────────────

it('C6 — stock with a real external barcode releases without any LSU relabelling', async () => {
  const shop = await provisionFt2Shop(crypto.randomUUID());
  // A BYO-barcode merchant. Historical stock like this has no LSU rows at all
  // and must never be forced through relabelling to stay sellable.
  const variantId = await seedMappedVariant(shop.shopId, '5012345678900');
  const binCode = await createPickBin(shop.shopId, shop.rootLocationCode);

  await seedTruth(shop.shopId, variantId, binCode, 2);
  const orderId = await seedOrder(shop.shopId, variantId, 2);

  const before = await variantState(shop.shopId, variantId);
  expect(before.units).toEqual([]);

  const release = await releaseBatch(shop.token, orderId);
  expect({ status: release.status, body: release.body })
    .toMatchObject({ status: 201, body: { pick_batch_id: expect.any(String) } });

  const after = await variantState(shop.shopId, variantId);
  expect(after.allocations).toEqual([
    expect.objectContaining({ location_code: binCode, quantity: 2 }),
  ]);
  expect(after.movements.filter((m: any) => m.movement_type === 'reservation_hold')).toHaveLength(1);
});

// ── C7 ─────────────────────────────────────────────────────────────────────

it('C7 — barcode_print_jobs is irrelevant to Release eligibility; canonical physical stock releases independently of it', async () => {
  const shop = await provisionFt2Shop(crypto.randomUUID());
  const variantId = await seedMappedVariant(shop.shopId, null);
  const binCode = await createPickBin(shop.shopId, shop.rootLocationCode);

  await seedTruth(shop.shopId, variantId, binCode, 2);

  /**
   * The artefact closeReceiveJob still writes today: one row per VARIANT,
   * barcode_value = SKU or a slice of the variant UUID. It is not per-unit, it
   * is not acknowledged by anyone, and for a barcode-less variant its value is
   * invented from a UUID. GH-1145: it is irrelevant to Release — the stock
   * releases on canonical physical quantity alone, with or without it.
   */
  await withTenant(shop.shopId, (trx) =>
    trx('barcode_print_jobs').insert({
      shop_id: shop.shopId,
      lasyncro_variant_id: variantId,
      quantity: 2,
      barcode_value: variantId.replace(/-/g, '').slice(0, 12).toUpperCase(),
      status: 'pending',
      created_by: shop.userId,
    }));

  const orderId = await seedOrder(shop.shopId, variantId, 2);
  const before = await variantState(shop.shopId, variantId);

  const release = await releaseBatch(shop.token, orderId);

  await expectReleasedAt(shop.shopId, variantId, release, before, binCode, 2);
});

// ── GH-1396 R5–R10 — counted Stow of product-code-confirmed stock ──────────

type TestShop = Awaited<ReturnType<typeof provisionFt2Shop>>;
type Member = { userId: number; token: string };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** A real operator membership: no owner authority, so no manual fallback either. */
async function createOperator(shopId: number): Promise<Member> {
  const userId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({
      shop_id: shopId, email: `gh1396-${crypto.randomBytes(6).toString('hex')}@test.example`,
      password_hash: 'not_a_real_hash', first_name: 'operator', role: 'operator',
    }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: row.id, role: 'operator', revoked_at: null });
    return row.id as number;
  });
  return { userId, token: issueTestToken({ userId, shopId, tier: 'scale', roles: ['operator'] }) };
}

const productCodeOf = (shopId: number, variantId: string) => withTenant(shopId, async (trx) =>
  (await trx('variants').where({ shop_id: shopId, lasyncro_variant_id: variantId }).first('lasyncro_barcode'))
    ?.lasyncro_barcode as string);

/** A claimed inbound task over received units of one Receive line, stock at root. */
async function countedStow(shop: TestShop, operator: Member, opts: {
  units: number; barcode?: string | null; confirmed?: boolean; binCode?: string;
}) {
  const variantId = await seedMappedVariant(shop.shopId, opts.barcode ?? null);
  const binCode = opts.binCode ?? await createPickBin(shop.shopId, shop.rootLocationCode);
  await seedTruth(shop.shopId, variantId, shop.rootLocationCode, opts.units);
  const lineId = await seedReceiveJobLine(shop.shopId, variantId);
  const unitIds = await seedReceivedUnits(shop.shopId, { lasyncroVariantId: variantId, receiveJobLineId: lineId, count: opts.units });
  if (opts.confirmed !== false) {
    await withTenant(shop.shopId, (trx) => trx('receive_job_lines')
      .where({ shop_id: shop.shopId, receive_job_line_id: lineId })
      .update({ product_code_confirmed_at: new Date(), product_code_confirmed_by: operator.userId }));
  }
  const taskId = await seedInProgressReceiveStow(shop.shopId, operator.userId, {
    lasyncroVariantId: variantId, receiveJobLineId: lineId, quantity: opts.units, locationCode: binCode,
  });
  return { variantId, binCode, lineId, unitIds, taskId, productCode: await productCodeOf(shop.shopId, variantId) };
}
type CountedStow = Awaited<ReturnType<typeof countedStow>>;

const countBody = (f: CountedStow, quantity: unknown, over: Record<string, unknown> = {}) => ({
  mode: 'quantity', operation_id: crypto.randomUUID(), quantity_placed: quantity,
  product_scan: f.productCode, location_code: f.binCode, ...over,
});
const postStow = (token: string, taskId: string, body: object) =>
  request(app).post(`/api/v1/wms/stow-tasks/${taskId}/confirm`).set(bearer(token)).send(body);

/** Everything a counted Stow may write for this product, task and shop. */
async function stowEvidence(shopId: number, f: { variantId: string; taskId: string }) {
  const product = await variantState(shopId, f.variantId);
  return withTenant(shopId, async (trx) => ({
    ...product,
    unitFlags: await trx('inventory_units').where({ shop_id: shopId, lasyncro_variant_id: f.variantId })
      .orderBy('receive_sequence').select('lasyncro_unit_id', 'identity_unverified', 'label_printed_at'),
    task: await trx('stow_tasks').where({ shop_id: shopId, stow_task_id: f.taskId })
      .first('status', 'quantity_placed', 'quantity_excepted', 'completed_at', 'inventory_movement_id'),
    receipts: await trx('free_stow_operations').where({ shop_id: shopId })
      .whereRaw(`request->>'stow_task_id' = ?`, [f.taskId]).select('operation_id', 'operator_id', 'request', 'result'),
    audits: await trx('operator_audit_log')
      .where({ shop_id: shopId, action_type: 'stow_confirm', entity_id: f.taskId }).orderBy('occurred_at').select('metadata'),
  }));
}
const onHand = (e: { truth: any[] }, code: string) =>
  Number(e.truth.find((t) => t.location_code === code)?.on_hand_quantity ?? 0);
const syncCallsFor = (variantId: string) =>
  mockSyncStowed.mock.calls.filter(([input]) => (input as any)?.lasyncroVariantId === variantId);

describe('GH-1396 — counted Stow for product-code-confirmed stock', () => {
  let shop: TestShop;
  let operator: Member;
  let other: Member;

  beforeAll(async () => {
    shop = await provisionFt2Shop(crypto.randomUUID());
    operator = await createOperator(shop.shopId);
    other = await createOperator(shop.shopId);
  });

  it('R5 — placing 2 of 3 moves exactly two units by count and marks none as labelled or scanned', async () => {
    const f = await countedStow(shop, operator, { units: 3 });
    const before = await stowEvidence(shop.shopId, f);

    const listed = await request(app).get('/api/v1/wms/stow-tasks').set(bearer(operator.token));
    expect(listed.body.stow_tasks.find((t: any) => t.stow_task_id === f.taskId))
      .toMatchObject({ product_code: f.productCode, counted_stow_quantity: 3 });

    const body = countBody(f, 2);
    const res = await postStow(operator.token, f.taskId, body);
    expect({ status: res.status, body: res.body }).toMatchObject({
      status: 200,
      body: { status: 'in_progress', is_fully_placed: false, quantity_placed: 2, quantity_total: 3, placed_now: 2 },
    });

    const after = await stowEvidence(shop.shopId, f);
    expect(onHand(after, shop.rootLocationCode)).toBe(1);
    expect(onHand(after, f.binCode)).toBe(2);
    expect(after.movements.map((m: any) => ({ d: Number(m.quantity_delta), at: m.location_code, t: m.movement_type }))
      .sort((a, b) => a.d - b.d)).toEqual([
      { d: -1, at: shop.rootLocationCode, t: 'location_transfer' }, { d: -1, at: shop.rootLocationCode, t: 'location_transfer' },
      { d: 1, at: f.binCode, t: 'location_transfer' }, { d: 1, at: f.binCode, t: 'location_transfer' },
    ]);
    expect(after.task).toMatchObject({ status: 'in_progress', quantity_placed: 2 });
    expect(after.units.map((u: any) => u.status).sort()).toEqual(['received', 'stowed', 'stowed']);
    expect(after.unitFlags).toEqual(before.unitFlags);

    // Count evidence: never a claim that a unit label was scanned.
    expect(after.audits).toHaveLength(1);
    expect(after.audits[0].metadata).toMatchObject({ quantity: 2, verification: 'operator_count', scanned_unit_ids: [] });
    expect(after.receipts).toEqual([expect.objectContaining({ operation_id: body.operation_id, operator_id: operator.userId })]);
    const placements = await request(app).get(`/api/v1/wms/stow-tasks/${f.taskId}/placements`).set(bearer(operator.token));
    expect(placements.body.placements.map((p: any) => p.placed_by_count)).toEqual([true, true]);
    expect(syncCallsFor(f.variantId)).toEqual([[expect.objectContaining({ quantityDelta: 2, locationCode: f.binCode })]]);
  });

  it('R6 — repeating an operation returns its recorded result and writes nothing, also after completion; a changed one is refused', async () => {
    const f = await countedStow(shop, operator, { units: 3 });
    const first = countBody(f, 2);
    const firstRes = await postStow(operator.token, f.taskId, first);
    expect(firstRes.status).toBe(200);
    const afterFirst = await stowEvidence(shop.shopId, f);

    const again = await postStow(operator.token, f.taskId, first);
    expect({ status: again.status, body: again.body }).toEqual({ status: 200, body: firstRes.body });
    expect(await stowEvidence(shop.shopId, f)).toEqual(afterFirst);

    // Same ID, different payload, operator or task.
    const elsewhere = await countedStow(shop, operator, { units: 2 });
    const refusals = [
      await postStow(operator.token, f.taskId, { ...first, quantity_placed: 1 }),
      await postStow(operator.token, f.taskId, { ...first, location_code: elsewhere.binCode }),
      await postStow(other.token, f.taskId, first),
      await postStow(operator.token, elsewhere.taskId, { ...countBody(elsewhere, 2), operation_id: first.operation_id }),
    ];
    expect(refusals.map((r) => [r.status, r.body.code])).toEqual(Array(4).fill([409, 'STOW_OPERATION_CONFLICT']));
    expect(await stowEvidence(shop.shopId, f)).toEqual(afterFirst);

    const last = countBody(f, 1);
    const lastRes = await postStow(operator.token, f.taskId, last);
    expect({ status: lastRes.status, body: lastRes.body }).toMatchObject({ status: 200, body: { status: 'completed', quantity_placed: 3 } });
    const completed = await stowEvidence(shop.shopId, f);
    const lastAgain = await postStow(operator.token, f.taskId, last);
    expect({ status: lastAgain.status, body: lastAgain.body }).toEqual({ status: 200, body: lastRes.body });
    expect(await stowEvidence(shop.shopId, f)).toEqual(completed);
    expect(syncCallsFor(f.variantId)).toHaveLength(2);
  });

  it('R7 — parallel requests: one ID has one effect, and different IDs never exceed what is outstanding', async () => {
    const same = await countedStow(shop, operator, { units: 3 });
    const body = countBody(same, 2);
    const repeats = await Promise.all(Array.from({ length: 4 }, () => postStow(operator.token, same.taskId, body)));
    expect(repeats.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(repeats.map((r) => JSON.stringify(r.body))).size).toBe(1);
    const one = await stowEvidence(shop.shopId, same);
    expect({ placed: Number(one.task.quantity_placed), bin: onHand(one, same.binCode), moves: one.movements.length, receipts: one.receipts.length })
      .toEqual({ placed: 2, bin: 2, moves: 4, receipts: 1 });
    expect(syncCallsFor(same.variantId)).toHaveLength(1);

    const race = await countedStow(shop, operator, { units: 3 });
    const results = await Promise.all(Array.from({ length: 3 }, () => postStow(operator.token, race.taskId, countBody(race, 2))));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const bounded = await stowEvidence(shop.shopId, race);
    expect({ placed: Number(bounded.task.quantity_placed), root: onHand(bounded, shop.rootLocationCode), bin: onHand(bounded, race.binCode) })
      .toEqual({ placed: 2, root: 1, bin: 2 });
    expect(bounded.receipts).toHaveLength(1);
  });

  it('R8 — refuses with zero writes: bad quantities, wrong product, merchant barcode, protected units, bad bin, full bin, another operator', async () => {
    const refuse = async (f: CountedStow, body: object, status: number, code: string | null, token = operator.token) => {
      const before = await stowEvidence(shop.shopId, f);
      const res = await postStow(token, f.taskId, body);
      expect({ status: res.status, code: res.body.code ?? null }).toEqual({ status, code });
      expect(await stowEvidence(shop.shopId, f)).toEqual(before);
    };
    const f = await countedStow(shop, operator, { units: 3 });
    const foreign = await seedMappedVariant(shop.shopId, null);

    for (const bad of [0, -1, 1.5, '2', null]) await refuse(f, countBody(f, bad), 400, 'STOW_QUANTITY_INVALID');
    await refuse(f, countBody(f, 1, { operation_id: 'not-a-uuid' }), 400, 'STOW_QUANTITY_INVALID');
    await refuse(f, countBody(f, 1, { lasyncro_unit_id: f.unitIds[0] }), 400, 'STOW_QUANTITY_INVALID');
    await refuse(f, countBody(f, 4), 409, 'STOW_QUANTITY_EXCEEDS_OUTSTANDING');
    await refuse(f, countBody(f, 1, { product_scan: await productCodeOf(shop.shopId, foreign) }), 409, 'STOW_PRODUCT_CODE_MISMATCH');
    await refuse(f, countBody(f, 1, { location_code: shop.rootLocationCode }), 409, 'STOW_DESTINATION_CHANGED');
    await refuse(f, countBody(f, 1), 403, null, other.token);
    const stranger = await provisionFt2Shop(crypto.randomUUID());
    await refuse(f, countBody(f, 1), 404, null, stranger.token);

    // Never confirmed: a merchant-barcoded line and an unconfirmed barcode-less one.
    const barcoded = await countedStow(shop, operator, { units: 2, barcode: '5012345678924', confirmed: false });
    await refuse(barcoded, countBody(barcoded, 1), 409, 'STOW_QUANTITY_NOT_ALLOWED');
    const unconfirmed = await countedStow(shop, operator, { units: 2, confirmed: false });
    await refuse(unconfirmed, countBody(unconfirmed, 1), 409, 'STOW_QUANTITY_NOT_ALLOWED');

    // Individually labelled and held units never go by count; the rest do.
    const mixed = await countedStow(shop, operator, { units: 3 });
    await withTenant(shop.shopId, async (trx) => {
      const unit = (id: string) => trx('inventory_units').where({ shop_id: shop.shopId, lasyncro_unit_id: id });
      await unit(mixed.unitIds[0]).update({ label_printed_at: new Date() });
      await unit(mixed.unitIds[1]).update({ status: 'held' });
    });
    await refuse(mixed, countBody(mixed, 2), 409, 'STOW_QUANTITY_UNITS_PROTECTED');
    expect((await postStow(operator.token, mixed.taskId, countBody(mixed, 1))).status).toBe(200);
    expect((await stowEvidence(shop.shopId, mixed)).units.map((u: any) => u.status)).toEqual(['received', 'held', 'stowed']);

    // Capacity is the existing opt-in guard.
    const full = await countedStow(shop, operator, { units: 2 });
    const setCapacity = (enforced: boolean, max: number | null) => withTenant(shop.shopId, async (trx) => {
      await trx('shop_wms_settings').where({ shop_id: shop.shopId }).update({ enforce_location_capacity: enforced });
      await trx('warehouse_locations').where({ shop_id: shop.shopId, location_code: full.binCode }).update({ max_capacity: max });
    });
    await setCapacity(true, 1);
    await refuse(full, countBody(full, 2), 409, 'LOCATION_CAPACITY_EXCEEDED');
    await setCapacity(false, null);

    // Bounds that must pass: one, and everything outstanding.
    expect((await postStow(operator.token, f.taskId, countBody(f, 1))).status).toBe(200);
    expect((await postStow(operator.token, f.taskId, countBody(f, 2))).body).toMatchObject({ status: 'completed', quantity_placed: 3 });

    // An inactive destination is refused by the existing eligibility rule.
    const inactive = await countedStow(shop, operator, { units: 1 });
    await withTenant(shop.shopId, async (trx) => {
      await trx('stow_tasks').where({ shop_id: shop.shopId, stow_task_id: inactive.taskId }).update({ location_code: 'GH1396-MISSING' });
    });
    await refuse(inactive, countBody(inactive, 1, { location_code: 'GH1396-MISSING' }), 404, 'STOW_DESTINATION_NOT_FOUND');
  });

  it('R9 — choosing a bin warns only when another barcode-less product is stored there, and never blocks', async () => {
    const assign = async (f: CountedStow, code: string) => {
      const res = await request(app).patch(`/api/v1/wms/stow-tasks/${f.taskId}/location`)
        .set(bearer(operator.token)).send({ location_code: code });
      expect({ status: res.status, success: res.body.success }).toEqual({ status: 200, success: true });
      return res.body.warning ?? null;
    };
    const f = await countedStow(shop, operator, { units: 2 });
    const [empty, ownBin, eanBin, mixedBin] = [
      await createPickBin(shop.shopId, shop.rootLocationCode), await createPickBin(shop.shopId, shop.rootLocationCode),
      await createPickBin(shop.shopId, shop.rootLocationCode), await createPickBin(shop.shopId, shop.rootLocationCode),
    ];
    await seedTruth(shop.shopId, f.variantId, ownBin, 1);
    await seedTruth(shop.shopId, await seedMappedVariant(shop.shopId, '5012345678931'), eanBin, 1);
    await seedTruth(shop.shopId, await seedMappedVariant(shop.shopId, null), mixedBin, 1);

    expect(await assign(f, empty)).toBeNull();
    expect(await assign(f, ownBin)).toBeNull();
    expect(await assign(f, eanBin)).toBeNull();
    expect(await assign(f, mixedBin)).toMatchObject({ code: 'BIN_HOLDS_OTHER_BARCODELESS_PRODUCT', location_code: mixedBin });
    // Scanning the already-active bin again still warns.
    expect(await assign(f, mixedBin)).toMatchObject({ code: 'BIN_HOLDS_OTHER_BARCODELESS_PRODUCT' });
    expect((await postStow(operator.token, f.taskId, countBody(f, 2, { location_code: mixedBin }))).status).toBe(200);
  });

  it('R10 — an operator takes barcode-less stock from Receive to Pack with the product code only', async () => {
    const { shopId } = shop;
    const variantId = await seedMappedVariant(shopId, null);
    const binCode = await createPickBin(shopId, shop.rootLocationCode);
    const post = (url: string, body: object = {}) => request(app).post(`/api/v1${url}`).set(bearer(operator.token)).send(body);
    const ok = (r: request.Response, status = 200) => {
      expect({ url: r.request.url, status: r.status, body: r.body }).toMatchObject({ status });
      return r.body;
    };

    // Receive
    const { jobId, lineId } = await withTenant(shopId, async (trx) => {
      const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `GH1396 ${crypto.randomUUID()}` }).returning('id');
      const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id, status: 'draft' }).returning('id');
      await trx('purchase_order_line_items').insert({
        po_id: po.id, shop_id: shopId, lasyncro_variant_id: variantId, description: 'GH1396 line', quantity_ordered: 2, unit_cost_cents: 400,
      });
      const id = await createReceiveJob(trx, { shopId, poId: po.id, operatorId: operator.userId });
      const line = await trx('receive_job_lines').where({ shop_id: shopId, receive_job_id: id }).first('receive_job_line_id');
      return { jobId: id, lineId: line.receive_job_line_id as string };
    });
    ok(await post(`/suppliers/receive-jobs/${jobId}/claim`));
    await withTenant(shopId, async (trx) => {
      await confirmReceiveJobLineCount(trx, {
        shopId, receiveJobId: jobId, receiveJobLineId: lineId, quantityConfirmed: 2,
        confirmationEventId: crypto.randomUUID(), confirmedBy: operator.userId,
      });
      await inspectReceiveJobLine(trx, {
        shopId, receiveJobId: jobId, lasyncroVariantId: null, receiveJobLineId: lineId,
        quantityAccepted: 2, quantityRejected: 0, inspectedBy: operator.userId,
      });
    });
    ok(await post(`/wms/receive-job-lines/${lineId}/product-code/labels`));
    ok(await post(`/wms/receive-job-lines/${lineId}/product-code/confirmed`));
    ok(await post(`/suppliers/receive-jobs/${jobId}/close`, { actual_delivery_date: '2026-09-14' }));

    // Stow
    const productCode = await productCodeOf(shopId, variantId);
    const tasks = ok(await request(app).get('/api/v1/wms/stow-tasks').set(bearer(operator.token))).stow_tasks;
    const task = tasks.find((t: any) => t.lasyncro_variant_id === variantId);
    expect(task).toMatchObject({ product_code: productCode, counted_stow_quantity: 2 });
    ok(await request(app).patch(`/api/v1/wms/stow-tasks/${task.stow_task_id}/location`)
      .set(bearer(operator.token)).send({ location_code: binCode }));
    ok(await post(`/wms/stow-tasks/${task.stow_task_id}/claim`));
    expect(ok(await post(`/wms/stow-tasks/${task.stow_task_id}/confirm`, {
      mode: 'quantity', operation_id: crypto.randomUUID(), quantity_placed: 2, product_scan: productCode, location_code: binCode,
    }))).toMatchObject({ status: 'completed', quantity_placed: 2 });

    // Release (owner/admin work), then Pick and Pack as the operator.
    const orderId = await seedOrder(shopId, variantId, 2);
    const release = await releaseBatch(shop.token, orderId);
    expect({ status: release.status, body: release.body }).toMatchObject({ status: 201 });
    const batchId = release.body.pick_batch_id as string;
    const generation = ok(await post(`/wms/batch/${batchId}/claim`)).pick_claim_generation;
    const allocations = await withTenant(shopId, (trx) => trx('pick_reservation_allocations')
      .where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
    expect(allocations.map((a: any) => [a.location_code, Number(a.quantity)])).toEqual([[binCode, 2]]);
    const [a] = allocations;
    ok(await post('/wms/pick/location/verify', {
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, reservation_allocation_id: a.allocation_id,
      location_code: binCode, scanned_value: binCode, pick_claim_generation: generation,
    }));
    expect(ok(await post('/wms/barcode/resolve', { scanned_value: productCode })))
      .toMatchObject({ lasyncro_variant_id: variantId, resolution_method: 'product_barcode' });
    ok(await post('/wms/pick/scan', {
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: variantId,
      reservation_allocation_id: a.allocation_id, location_code: binCode, quantity_confirmed: 2, pick_claim_generation: generation,
    }), 201);
    ok(await post(`/wms/batch/${batchId}/pick-complete`, { pick_claim_generation: generation }));

    const opened = ok(await post(`/wms/batch/${batchId}/pack/orders/${orderId}/open`));
    expect(ok(await post('/wms/pack/scan', {
      pick_batch_id: batchId, lasyncro_order_id: orderId, lasyncro_line_item_id: a.lasyncro_line_item_id,
      lasyncro_variant_id: variantId, quantity_confirmed: 2, scanned_value: productCode, pack_session_id: opened.pack_session.id,
    }), 201)).toMatchObject({ verification_method: 'product_barcode' });

    const end = await variantState(shopId, variantId);
    expect(end.units).toHaveLength(2);
    expect(end.units.map((u: any) => u.label_printed_at)).toEqual([null, null]);
    expect(onHand(end, binCode)).toBe(0);
    expect(onHand(end, shop.rootLocationCode)).toBe(0);
    const packed = await withTenant(shopId, (trx) => trx('pack_scan_log')
      .where({ shop_id: shopId, pick_batch_id: batchId, status: 'confirmed' }).select('lasyncro_unit_id', 'quantity_confirmed'));
    expect(packed.reduce((n: number, r: any) => n + Number(r.quantity_confirmed), 0)).toBe(2);
    expect(packed.every((r: any) => r.lasyncro_unit_id === null)).toBe(true);
  });
});

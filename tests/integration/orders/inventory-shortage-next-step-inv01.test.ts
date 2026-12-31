// INV-01 — shortage figures and next step on the order (INV-EXCEPTION-01, T1–T6, T8, T12, T13, T15, T16).
// INV-02 — the same figures in the item panel (T17–T20), at the end of this file.
// Fixture builders match inventory-treatment-assist-contract.test.ts.

import crypto from 'crypto';
import knexFactory from 'knex';
import request from 'supertest';

import { evaluateStockProtectionForShop } from 'api-src/services/inventory/stockProtectionMonitoring';
import { createApp } from 'api-src/bootstrap/express';
import { evaluateInventoryConstraint } from 'api-src/services/constraints/evaluators/inventoryConstraintEvaluator';
import { projectOrderConstraints } from 'api-src/projections/orderConstraintProjection';
import { aggregateAlertsForShop } from 'api-src/services/alerts/alerts.aggregator';
import { readReleaseCapacity } from 'api-src/services/inventory/releaseCapacity.service';
import { computeVariantPlanning } from 'api-src/services/demand/demandIntelligence.service';
import { readStockPage } from 'api-src/services/inventory/stockSupply.service';
import { confirmReceiveJobLineCount, createReceiveJob, inspectReceiveJobLine } from 'api-src/services/wms/receiveJob.service';
import { quarantineUnitToProblemBin } from 'api-src/services/inventory/problemBinQuarantine.service';
import db, {
  setTenantContext,
  systemTransaction,
  withTenant,
} from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueTestToken } from '../../unit/helpers/auth';

const app = createApp();
const now = new Date('2026-09-07T12:00:00.000Z');
const PICK_BIN = 'A-1';
const PICK_BIN_2 = 'A-2';
const QUARANTINE_BIN = 'QUARANTINE-1';
const RECEIVE_BIN = 'RECEIVE-1';
const PROBLEM_BIN = 'PB-1';

beforeAll(() => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret';
});

type Tenant = {
  shopId: number;
  userId: number;
  token: string;
  rootCode: string;
};

async function createTenant(label: string): Promise<Tenant> {
  const unique = crypto.randomBytes(6).toString('hex');

  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `${label}-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });

  const userId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users')
      .insert({
        shop_id: shopId,
        email: `${label}+${unique}@test.example`,
        password_hash: 'not-a-real-hash',
        first_name: 'Owner',
        role: 'owner',
      })
      .returning('id');

    const id = Number(row.id ?? row);

    await trx('shop_memberships').insert({
      shop_id: shopId,
      user_id: id,
      role: 'owner',
    });

    return id;
  });

  const rootCode = `WH-${shopId}-ROOT`;
  const warehouseId = crypto.randomUUID();

  await withTenant(shopId, async (trx) => {
    await trx('warehouses').insert({
      warehouse_id: warehouseId,
      shop_id: shopId,
      name: 'Inventory treatment warehouse',
      root_location_code: rootCode,
      is_default: true,
      active: true,
    });

    await trx('warehouse_locations').insert([
      {
        shop_id: shopId,
        warehouse_id: warehouseId,
        location_code: rootCode,
        type: 'warehouse',
        parent_location_code: null,
        active: true,
        zone_type: null,
      },
      {
        shop_id: shopId,
        warehouse_id: warehouseId,
        location_code: PICK_BIN,
        type: 'bin',
        parent_location_code: rootCode,
        active: true,
        zone_type: 'pick',
      },
      {
        shop_id: shopId,
        warehouse_id: warehouseId,
        location_code: QUARANTINE_BIN,
        type: 'bin',
        parent_location_code: rootCode,
        active: true,
        zone_type: 'quarantine',
      },
      {
        shop_id: shopId,
        warehouse_id: warehouseId,
        location_code: RECEIVE_BIN,
        type: 'bin',
        parent_location_code: rootCode,
        active: true,
        zone_type: 'receive',
      },
    ]);
  });

  return {
    shopId,
    userId,
    token: issueTestToken({ userId, shopId, tier: 'core' }),
    rootCode,
  };
}

type Catalogue = {
  productId: string;
  productTitle: string;
  variantId: string;
  variantTitle: string;
  sku: string;
  imageUrl: string | null;
};

async function seedCatalogue(
  shopId: number,
  opts: {
    productTitle: string;
    variantTitle: string;
    imageUrl?: string | null;
  }
): Promise<Catalogue> {
  const unique = crypto.randomBytes(4).toString('hex');
  const productId = crypto.randomUUID();
  const variantId = crypto.randomUUID();
  const sku = `INV-TREAT-${unique}`;

  await withTenant(shopId, async (trx) => {
    await trx('products').insert({
      lasyncro_product_id: productId,
      shop_id: shopId,
      title: opts.productTitle,
      status: 'active',
      product_type: 'physical',
    });

    await trx('variants').insert({
      lasyncro_variant_id: variantId,
      lasyncro_product_id: productId,
      shop_id: shopId,
      sku,
      title: opts.variantTitle,
      image_url: opts.imageUrl ?? null,
      unit_cost: '5.00',
      status: 'active',
    });
  });

  return {
    productId,
    productTitle: opts.productTitle,
    variantId,
    variantTitle: opts.variantTitle,
    sku,
    imageUrl: opts.imageUrl ?? null,
  };
}

type OrderLine = {
  productId: string;
  variantId: string;
  quantity: number;
  fulfilled?: number;
};

/**
 * Seeds a real PAID order with canonical demand rows. Shipping address is left
 * complete by default so no customer blocker is materialised by accident; the
 * eligibility case overrides it deliberately.
 */
async function seedOrder(
  shopId: number,
  lines: OrderLine[],
  opts: { completeAddress?: boolean; createFulfillmentStatus?: boolean } = {}
): Promise<string> {
  const orderId = crypto.randomUUID();
  const complete = opts.completeAddress ?? true;

  await withTenant(shopId, async (trx) => {
    await trx('orders').insert({
      lasyncro_order_id: orderId,
      shop_id: shopId,
      aggregate_version: 1,
      payment_state: 'paid',
      currency: 'USD',
      total_price: '100.00',
      subtotal_price: '100.00',
      total_tax: '0.00',
      shipping_name: 'Jane Doe',
      shipping_address1: complete ? '221B Baker Street' : null,
      shipping_city: complete ? 'London' : null,
      shipping_zip: complete ? 'NW1 6XE' : null,
      shipping_country_code: complete ? 'GB' : null,
      order_created_at: now,
      order_updated_at: now,
      created_at: now,
      updated_at: now,
    });

    await trx('external_order_identity_map').insert({
      lasyncro_order_id: orderId,
      shop_id: shopId,
      platform: 'shopify',
      external_order_id:
        String(Date.now()) +
        String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0'),
    });

    for (const line of lines) {
      await trx('order_revenue_units').insert({
        lasyncro_revenue_unit_id: crypto.randomUUID(),
        lasyncro_order_id: orderId,
        lasyncro_product_id: line.productId,
        lasyncro_variant_id: line.variantId,
        sku: null,
        title: 'Inventory treatment line',
        quantity: line.quantity,
        fulfilled_quantity: line.fulfilled ?? 0,
        unit_price: '100.00',
        line_total: (100 * line.quantity).toFixed(2),
        estimated_unit_cost: '5.00',
      });

      await trx('order_line_items').insert({
        lasyncro_line_item_id: crypto.randomUUID(),
        lasyncro_order_id: orderId,
        lasyncro_product_id: line.productId,
        lasyncro_variant_id: line.variantId,
        sku: null,
        title: 'Inventory treatment line',
        quantity: line.quantity,
        unit_price: '100.00',
        line_total: (100 * line.quantity).toFixed(2),
        created_at: now,
        updated_at: now,
      });
    }

    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);

    if (opts.createFulfillmentStatus ?? true) {
      await trx('order_fulfillment_status').insert({
        lasyncro_fulfillment_id: crypto.randomUUID(),
        lasyncro_order_id: orderId,
        status: 'pending',
        status_updated_at: now,
        created_at: now,
        updated_at: now,
      });
    }
  });

  return orderId;
}

/** Location-level stock. Only PICK_BIN and the warehouse root are pickable. */
async function setStock(
  shopId: number,
  variantId: string,
  entries: { location: string; available: number }[]
) {
  await withTenant(shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);

    for (const entry of entries) {
      const existing = await trx('inventory_truth')
        .where({
          shop_id: shopId,
          lasyncro_variant_id: variantId,
          location_code: entry.location,
        })
        .first('lasyncro_variant_id');

      if (existing) {
        await trx('inventory_truth')
          .where({
            shop_id: shopId,
            lasyncro_variant_id: variantId,
            location_code: entry.location,
          })
          .update({
            on_hand_quantity: entry.available,
            available_quantity: entry.available,
            last_evaluated_at: now,
          });
      } else {
        await trx('inventory_truth').insert({
          shop_id: shopId,
          lasyncro_variant_id: variantId,
          location_code: entry.location,
          on_hand_quantity: entry.available,
          reserved_quantity: 0,
          committed_quantity: 0,
          available_quantity: entry.available,
          last_evaluated_at: now,
        });
      }
    }
  });
}

/**
 * Materialises the REAL inventory constraint through the canonical chain
 * (evaluateInventoryConstraint -> projectOrderConstraints). The suite never
 * hand-writes an oversell row, so it cannot invent a second definition of
 * pickable stock.
 */
async function materialiseInventoryConstraint(shopId: number, orderId: string) {
  await withTenant(shopId, async (trx) => {
    const evaluations = await evaluateInventoryConstraint(trx, orderId, shopId);
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await projectOrderConstraints(trx, orderId, shopId, 1, now, evaluations);
  });
}

async function activeConstraints(shopId: number, orderId: string) {
  return withTenant(shopId, (trx) =>
    trx('order_constraints')
      .where({ lasyncro_order_id: orderId })
      .orderBy('constraint_type', 'asc')
      .select('constraint_type', 'block_type', 'target_id', 'is_active')
  );
}

async function seedSupplier(shopId: number, name: string): Promise<number> {
  return withTenant(shopId, async (trx) => {
    const [row] = await trx('suppliers')
      .insert({ shop_id: shopId, name, active: true })
      .returning('id');

    return Number(row.id ?? row);
  });
}

async function seedPoLine(
  shopId: number,
  supplierId: number,
  variantId: string,
  line: { status: string; ordered: number; received?: number; expected?: string }
) {
  return withTenant(shopId, async (trx) => {
    const [po] = await trx('purchase_orders')
      .insert({ shop_id: shopId, supplier_id: supplierId, status: line.status, expected_delivery_date: line.expected ?? null })
      .returning('id');

    await trx('purchase_order_line_items').insert({
      po_id: po.id ?? po,
      shop_id: shopId,
      lasyncro_variant_id: variantId,
      description: `Inbound line (${line.status})`,
      quantity_ordered: line.ordered,
      quantity_received: line.received ?? 0,
    });
    return String(po.id ?? po);
  });
}

async function seedReorderRequest(
  shopId: number,
  supplierId: number,
  variantId: string,
  qty: number
) {
  await withTenant(shopId, (trx) =>
    trx('reorder_requests').insert({
      shop_id: shopId,
      lasyncro_variant_id: variantId,
      supplier_id: supplierId,
      qty_requested: qty,
      source: 'manual',
      status: 'pending',
    })
  );
}

const getOrderDetail = (token: string, orderId: string) =>
  request(app)
    .get(`/api/v1/orders/${orderId}`)
    .set('Authorization', `Bearer ${token}`);


async function addLocations(tenant: Tenant) {
  await withTenant(tenant.shopId, async (trx) => {
    const { warehouse_id } = await trx('warehouses').where({ shop_id: tenant.shopId }).first('warehouse_id');
    await trx('warehouse_locations').insert([[PICK_BIN_2, 'pick'], [PROBLEM_BIN, 'problem']].map(([location_code, zone_type]) => ({
      shop_id: tenant.shopId, warehouse_id, location_code, zone_type, type: 'bin', active: true,
      parent_location_code: tenant.rootCode, barcode: `${location_code}-BC`,
    })));
  });
}

/** A set-up shop on a given plan. */
async function activate(tenant: Tenant, tier: string) {
  await withTenant(tenant.shopId, async (trx) => {
    await trx('user_lifecycle_snapshot').insert({
      shop_id: tenant.shopId, user_id: tenant.userId, phase: 'FT2', since: now, last_event_id: crypto.randomUUID(),
    }).onConflict().ignore();
    await trx('shop_subscriptions').insert({ shop_id: tenant.shopId, tier, billing_provider: 'stripe', stripe_customer_id: null })
      .onConflict('shop_id').merge(['tier']);
  });
}

/** Released: the order sits in a pick batch and its units have left Available. */
async function release(tenant: Tenant, orderId: string, status = 'picking') {
  await withTenant(tenant.shopId, async (trx) => {
    const batchId = crypto.randomUUID();
    await trx('pick_batches').insert({
      shop_id: tenant.shopId, pick_batch_id: batchId, status, released_at: new Date(),
      release_trigger: 'manual', max_line_items: 10, total_line_items: 1, total_units: 1,
    });
    await trx('pick_batch_orders').insert({ shop_id: tenant.shopId, pick_batch_id: batchId, lasyncro_order_id: orderId });
  });
}

async function setOrderCreated(tenant: Tenant, orderId: string, at: string) {
  await withTenant(tenant.shopId, (trx) =>
    trx('orders').where({ lasyncro_order_id: orderId }).update({ order_created_at: new Date(at) }));
}

/** One stowed, labelled unit with real receive lineage. */
async function seedUnit(tenant: Tenant, variantId: string, supplierId: number): Promise<string> {
  return withTenant(tenant.shopId, async (trx) => {
    const shop_id = tenant.shopId;
    const [po] = await trx('purchase_orders').insert({ shop_id, supplier_id: supplierId, status: 'received' }).returning('id');
    const [poLine] = await trx('purchase_order_line_items').insert({
      po_id: po.id, shop_id, lasyncro_variant_id: variantId, description: 'Unit line', quantity_ordered: 1, quantity_received: 1,
    }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id, po_id: po.id, status: 'closed', total_variants: 1, total_units: 1 }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines').insert({
      shop_id, receive_job_id: job.receive_job_id, po_line_item_id: poLine.id, lasyncro_variant_id: variantId,
      quantity_expected: 1, quantity_accepted: 1, inspection_complete: true,
    }).returning('receive_job_line_id');
    const id = `LSU-${crypto.randomUUID().slice(0, 12)}`;
    await trx('inventory_units').insert({
      shop_id, lasyncro_variant_id: variantId, status: 'stowed', receive_sequence: 1, receive_job_line_id: line.receive_job_line_id,
      current_location_code: PICK_BIN, lasyncro_unit_id: id, identity_unverified: false, label_printed_at: new Date(),
    });
    return id;
  });
}

async function holdInProblemBin(tenant: Tenant, unitId: string): Promise<string> {
  const flag = process.env.PROBLEM_BIN_QUARANTINE_ENABLED;
  process.env.PROBLEM_BIN_QUARANTINE_ENABLED = 'true';
  try {
    const held: any = await withTenant(tenant.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      return quarantineUnitToProblemBin(trx, {
        shopId: tenant.shopId, actorId: tenant.userId, lasyncroUnitId: unitId, problemBinScan: PROBLEM_BIN,
        deviceEventId: crypto.randomUUID(), quarantineReason: 'routine',
      });
    });
    return held.problem_task_id;
  } finally {
    if (flag === undefined) delete process.env.PROBLEM_BIN_QUARANTINE_ENABLED;
    else process.env.PROBLEM_BIN_QUARANTINE_ENABLED = flag;
  }
}

async function shortOrder(tenant: Tenant, catalogue: Catalogue, quantity: number) {
  const orderId = await seedOrder(tenant.shopId, [
    { productId: catalogue.productId, variantId: catalogue.variantId, quantity },
  ]);
  await materialiseInventoryConstraint(tenant.shopId, orderId);
  return orderId;
}

const product = (tenant: Tenant) =>
  seedCatalogue(tenant.shopId, { productTitle: 'Wool sweater', variantTitle: 'M' });

async function itemOf(tenant: Tenant, orderId: string, variantId: string, token = tenant.token): Promise<any> {
  const res = await getOrderDetail(token, orderId);
  expect(res.status).toBe(200);
  const item = res.body.inventoryAssist?.items.find((i: any) => i.variantId === variantId);
  expect(item).toBeTruthy();
  return item;
}

const tokenFor = (tenant: Tenant, tier: 'starter' | 'core' | 'growth' | 'scale', roles = ['owner'], userId = tenant.userId) =>
  issueTestToken({ userId, shopId: tenant.shopId, tier, roles });

async function addOperator(tenant: Tenant) {
  return withTenant(tenant.shopId, async (trx) => {
    const [row] = await trx('users').insert({
      shop_id: tenant.shopId, email: `op-${crypto.randomUUID()}@test.example`, password_hash: 'x', first_name: 'Op', role: 'operator',
    }).returning('id');
    await trx('shop_memberships').insert({ shop_id: tenant.shopId, user_id: row.id, role: 'operator' });
    return Number(row.id);
  });
}

describe('INV-01 — shortage figures and next step', () => {
  it('T1: a released order is not counted again; 5 in stock, 5 released, 3 needed gives To order 3', async () => {
    const tenant = await createTenant('inv01-t1');
    const p = await product(tenant);
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
    const released = await seedOrder(tenant.shopId, [{ productId: p.productId, variantId: p.variantId, quantity: 5 }]);
    await release(tenant, released);
    const orderId = await shortOrder(tenant, p, 3);

    const item = await itemOf(tenant, orderId, p.variantId);
    expect(item.purchasingEvidence.variantOpenDemandQty).toBe(3);
    expect(item.treatments[0].quantity).toBe(3);
    expect(item.supply).toMatchObject({ available: 0, needed: 3, short: 3, toOrder: 3 });
    expect(item.nextStep.main).toEqual({ type: 'order', quantity: 3 });
  });

  it('T2: picked but unshipped units are not needed again', async () => {
    const tenant = await createTenant('inv01-t2');
    const p = await product(tenant);
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
    const picked = await seedOrder(tenant.shopId, [{ productId: p.productId, variantId: p.variantId, quantity: 4 }]);
    await release(tenant, picked, 'pick_complete');
    const orderId = await shortOrder(tenant, p, 2);

    const item = await itemOf(tenant, orderId, p.variantId);
    expect(item.purchasingEvidence.variantOpenDemandQty).toBe(2);
    expect(item.supply).toMatchObject({ needed: 2, toOrder: 2 });
  });

  it('T3: a bin at -2 and another at +5 gives Available 5 and Below zero -2', async () => {
    const tenant = await createTenant('inv01-t3');
    await addLocations(tenant);
    const p = await product(tenant);
    await setStock(tenant.shopId, p.variantId, [
      { location: PICK_BIN, available: -2 },
      { location: PICK_BIN_2, available: 5 },
    ]);
    const orderId = await shortOrder(tenant, p, 9);

    const item = await itemOf(tenant, orderId, p.variantId);
    expect(item.blockerEvidence).toMatchObject({ pickableAvailableQty: 5, shortageQty: 4 });
    expect(item.supply).toMatchObject({
      available: 5, short: 4, toOrder: 4, belowZero: [{ locationCode: PICK_BIN, quantity: -2 }],
    });
    // Below zero: the count comes first and ordering stays possible.
    expect(item.stockRecord).toMatchObject({ type: 'count', warning: true });
    expect(item.nextStep).toMatchObject({ main: { type: 'count' }, order: { quantity: 4 } });
  });

  it('T4 + T5: a held unit seen by two records counts once, leaves Available and To order unchanged, and counts 0 once resolved', async () => {
    const tenant = await createTenant('inv01-t4');
    await activate(tenant, 'core');
    await addLocations(tenant);
    const p = await product(tenant);
    const supplierId = await seedSupplier(tenant.shopId, 'T4 supplier');
    const unitId = await seedUnit(tenant, p.variantId, supplierId);
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 1 }]);
    const taskId = await holdInProblemBin(tenant, unitId);
    const orderId = await shortOrder(tenant, p, 4);
    // A missing-unit case holds nothing.
    await withTenant(tenant.shopId, (trx) => trx('problem_center_tasks').insert({
      shop_id: tenant.shopId, source: 'pick', status: 'open', lasyncro_variant_id: p.variantId, quantity: 3, exception_type: 'item_missing',
    }));

    const item = await itemOf(tenant, orderId, p.variantId);
    expect(item.supply).toMatchObject({ available: 0, short: 4, toOrder: 4, problemBin: { quantity: 1, unverified: false, taskId } });
    expect(item.nextStep).toMatchObject({
      main: { type: 'check_problem_bin', taskId }, order: { quantity: 4 }, stillShort: 3,
    });

    const wroteOff = await request(app).post(`/api/v1/wms/problem-bin/incidents/${taskId}/write-off`)
      .set('Authorization', `Bearer ${tenant.token}`)
      .send({ device_event_id: crypto.randomUUID(), problem_bin_scan: `${PROBLEM_BIN}-BC`, lasyncro_unit_id: unitId, write_off_reason: 'damaged' });
    expect(wroteOff.status).toBe(200);
    const after = await itemOf(tenant, orderId, p.variantId);
    expect(after.supply.problemBin).toMatchObject({ quantity: 0, unverified: false });
    expect(after.nextStep.main).toEqual({ type: 'order', quantity: 4 });
  });

  it('T5: a case whose stock is not proven to be in the bin shows no quantity', async () => {
    const tenant = await createTenant('inv01-t5');
    await addLocations(tenant);
    const p = await product(tenant);
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
    const orderId = await shortOrder(tenant, p, 4);
    await withTenant(tenant.shopId, (trx) => trx('problem_center_tasks').insert({
      shop_id: tenant.shopId, source: 'pick', status: 'open', lasyncro_variant_id: p.variantId, quantity: 2,
      exception_type: 'order_cancelled', problem_bin_location: PROBLEM_BIN,
    }));
    const item = await itemOf(tenant, orderId, p.variantId);
    expect(item.supply.problemBin).toMatchObject({ quantity: 0, unverified: true });
    expect(item.nextStep).toMatchObject({ main: { type: 'check_problem_bin' }, order: { quantity: 4 }, stillShort: null });
  });

  it('T6: Draft and Planned lower To order but are never On the way and carry no date', async () => {
    const tenant = await createTenant('inv01-t6');
    const p = await product(tenant);
    const supplierId = await seedSupplier(tenant.shopId, 'T6 supplier');
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
    const orderId = await shortOrder(tenant, p, 10);
    await seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'draft', ordered: 4, expected: '2027-01-03' });
    await seedReorderRequest(tenant.shopId, supplierId, p.variantId, 1);

    await activate(tenant, 'growth');
    const growth = await itemOf(tenant, orderId, p.variantId, tokenFor(tenant, 'growth'));
    expect(growth.supply).toMatchObject({ arrived: 0, onTheWay: 0, deliveries: [], draft: 4, planned: 1, toOrder: 5 });
    // Below Growth the planned order is not visible, so it cannot silently reduce what to order.
    await activate(tenant, 'core');
    const core = await itemOf(tenant, orderId, p.variantId, tokenFor(tenant, 'core'));
    expect(core.supply).not.toHaveProperty('planned');
    expect(core.supply).toMatchObject({ draft: 4, toOrder: 6 });
  });

  it('separates arrived from on the way, with calendar dates and the exact PO', async () => {
    const tenant = await createTenant('inv01-inbound');
    const p = await product(tenant);
    const supplierId = await seedSupplier(tenant.shopId, 'Inbound supplier');
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
    const orderId = await shortOrder(tenant, p, 10);
    const later = await seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'ordered', ordered: 2, expected: '2027-02-01' });
    const sooner = await seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'partially_received', ordered: 5, received: 2, expected: '2027-01-03' });
    const arrived = await seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'shipped', ordered: 4 });

    const item = await itemOf(tenant, orderId, p.variantId);
    expect(item.supply).toMatchObject({ arrived: 4, onTheWay: 5, toOrder: 1 });
    expect(item.supply.deliveries).toEqual([
      expect.objectContaining({ stage: 'arrived', quantity: 4, poId: arrived, expectedDate: null }),
      expect.objectContaining({ stage: 'on_the_way', quantity: 3, poId: sooner, expectedDate: '2027-01-03', partReceived: true }),
      expect.objectContaining({ stage: 'on_the_way', quantity: 2, poId: later, expectedDate: '2027-02-01', partReceived: false }),
    ]);
    expect(item.nextStep).toMatchObject({ main: { type: 'receive', poId: arrived }, order: { quantity: 1 }, stillShort: 6 });
  });

  it('role: an operator sees figures without PO, draft or order actions', async () => {
    const tenant = await createTenant('inv01-role');
    const p = await product(tenant);
    const supplierId = await seedSupplier(tenant.shopId, 'Hidden supplier');
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
    const orderId = await shortOrder(tenant, p, 10);
    const poId = await seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'ordered', ordered: 2, expected: '2027-01-03' });
    await seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'draft', ordered: 3 });
    const operator = await addOperator(tenant);

    const item = await itemOf(tenant, orderId, p.variantId, tokenFor(tenant, 'core', ['operator'], operator));
    expect(item.supply).toMatchObject({ needed: 10, short: 10, onTheWay: 2 });
    for (const field of ['draft', 'planned', 'toOrder', 'problemBin']) expect(item.supply).not.toHaveProperty(field);
    expect(JSON.stringify([item.supply, item.nextStep, item.stockRecord])).not.toContain(poId);
    expect(item.nextStep).toMatchObject({ main: null, order: null });
    expect(item.stockRecord).toBeNull();
  });

  it('T8: a newer order behind older ones is not told to recheck or count', async () => {
    const tenant = await createTenant('inv01-t8');
    const p = await product(tenant);
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
    const older = await seedOrder(tenant.shopId, [{ productId: p.productId, variantId: p.variantId, quantity: 4 }]);
    await setOrderCreated(tenant, older, '2026-09-01T00:00:00Z');
    const orderId = await shortOrder(tenant, p, 3);
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 5 }]);

    const item = await itemOf(tenant, orderId, p.variantId);
    expect(item.treatments[0]).toMatchObject({ type: 'wait_for_stock', action: null });
    expect(JSON.stringify(item.treatments)).not.toMatch(/recheck|count|investigate/i);
    expect(item.supply).toMatchObject({ available: 5, needed: 7, short: 2, toOrder: 2 });
    expect(item.nextStep).toMatchObject({ waiting: 'older_orders_first', main: { type: 'order', quantity: 2 } });

    // Enough for everyone: nothing to buy, and the stale block is left alone.
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 7 }]);
    const before = await activeConstraints(tenant.shopId, orderId);
    const covered = await itemOf(tenant, orderId, p.variantId);
    expect(covered.nextStep).toMatchObject({ waiting: 'stock_covers_orders', main: null, order: null });
    expect(await activeConstraints(tenant.shopId, orderId)).toEqual(before);
  });

  it.each(['bin', 'root'])('T12 + T13: Count covers this item only and a solo owner approves the difference (%s)', async (where) => {
    const tenant = await createTenant(`inv01-t12-${where}`);
    await activate(tenant, 'starter');
    await withTenant(tenant.shopId, (trx) => trx('shop_wms_settings').insert({
      shop_id: tenant.shopId, bootstrap_model: 'legacy_opening_balance_v1', problem_bin_location: 'PB-1',
      opening_inventory_shopify_synced_at: new Date(),
    }).onConflict('shop_id').merge());
    const p = await product(tenant);
    const other = await product(tenant);
    const location = where === 'root' ? tenant.rootCode : PICK_BIN;
    await setStock(tenant.shopId, p.variantId, [{ location, available: 2 }]);
    await withTenant(tenant.shopId, (trx) => trx('inventory_movements').insert({
      lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(), shop_id: tenant.shopId,
      lasyncro_variant_id: p.variantId, location_code: location, movement_type: 'inbound_purchase', quantity_delta: 2,
      reference_type: 'test_fixture', reference_id: crypto.randomUUID(), platform: 'wms', occurred_at: now, triggered_by: 'test_fixture',
    }));
    await setStock(tenant.shopId, other.variantId, [{ location, available: 9 }]);
    const orderId = await shortOrder(tenant, p, 5);
    expect((await itemOf(tenant, orderId, p.variantId)).stockRecord).toMatchObject({ type: 'count', warning: false });

    const auth = { Authorization: `Bearer ${tenant.token}` };
    const onHand = () => withTenant(tenant.shopId, async (trx) => Number((await trx('inventory_truth')
      .where({ shop_id: tenant.shopId, lasyncro_variant_id: p.variantId, location_code: location }).first('on_hand_quantity')).on_hand_quantity));
    const ok = (r: { status: number; body: any }, status = 200) => expect([r.status, r.body.error, r.body.code]).toEqual([status, undefined, undefined]);

    /** One person starts, claims, counts and finishes a count of this item. */
    const countTo = async (quantity: number) => {
      const created = await request(app).post('/api/v1/wms/recount-tasks').set(auth)
        .send({ scope: 'variant_set', variant_ids: [p.variantId] });
      ok(created, 201);
      const taskId = created.body.task.recount_task_id;
      const lines = await withTenant(tenant.shopId, (trx) => trx('inventory_recount_lines').where({ recount_task_id: taskId }));
      expect(lines.map((l: any) => [l.lasyncro_variant_id, l.location_code])).toEqual([[p.variantId, location]]);
      expect((await itemOf(tenant, orderId, p.variantId)).stockRecord).toMatchObject({ type: 'open_count', countTaskId: taskId });
      const send = (path: string, body: object = {}) => request(app).post(`/api/v1/wms/recount-tasks/${taskId}${path}`).set(auth).send(body);
      const operation = async () => {
        const task = await withTenant(tenant.shopId, (trx) => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first('claim_generation'));
        return { operation_id: crypto.randomUUID(), claim_generation: task.claim_generation };
      };
      // A first claim has no claim id yet, exactly as the screens send it.
      ok(await send('/claim', { operation_id: crypto.randomUUID(), claim_generation: null }));
      ok(await send(`/lines/${lines[0].recount_line_id}/count`, { counted_quantity: quantity, count_method: 'bin_quantity', ...await operation() }));
      ok(await send('/close', await operation()));
      return { taskId, lineId: lines[0].recount_line_id, send };
    };

    // An earlier count that matches is what lets a later difference on unlabelled stock be approved.
    const matching = await countTo(2);
    ok(await matching.send('/commit'));
    expect(await onHand()).toBe(2);

    const { taskId, lineId, send } = await countTo(4);
    expect(await onHand()).toBe(2);
    expect((await itemOf(tenant, orderId, p.variantId)).stockRecord).toMatchObject({ type: 'review_count', countTaskId: taskId });
    ok(await send(`/lines/${lineId}/review`, { decision: 'accept', variance_reason: 'count_error' }));
    expect(await onHand()).toBe(2);
    ok(await send('/commit'));
    expect(await onHand()).toBe(4);
  });

  it('T15: loading the figures changes no row', async () => {
    const tenant = await createTenant('inv01-t15');
    const p = await product(tenant);
    const supplierId = await seedSupplier(tenant.shopId, 'T15 supplier');
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 1 }]);
    const orderId = await shortOrder(tenant, p, 6);
    await seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'ordered', ordered: 2 });
    const tables = ['inventory_truth', 'inventory_movements', 'purchase_orders', 'purchase_order_line_items', 'reorder_requests',
      'inventory_recount_tasks', 'problem_center_tasks', 'domain_events', 'alerts'];
    const snapshot = () => withTenant(tenant.shopId, async (trx) =>
      Object.fromEntries(await Promise.all([
        ...tables.map(async (t) => [t, await trx(t).where({ shop_id: tenant.shopId }).orderByRaw('1')]),
        (async () => ['order_constraints', await trx('order_constraints').where({ lasyncro_order_id: orderId }).orderByRaw('1')])(),
      ])));
    const before = await snapshot();
    expect((await itemOf(tenant, orderId, p.variantId)).supply).toBeTruthy();
    expect(await snapshot()).toEqual(before);
  });

  it("T16: another shop's stock, POs and cases never influence a figure", async () => {
    const tenant = await createTenant('inv01-t16a');
    const other = await createTenant('inv01-t16b');
    const p = await product(tenant);
    const q = await product(other);
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
    const orderId = await shortOrder(tenant, p, 3);
    const before = await itemOf(tenant, orderId, p.variantId);

    await setStock(other.shopId, q.variantId, [{ location: PICK_BIN, available: 50 }]);
    await seedOrder(other.shopId, [{ productId: q.productId, variantId: q.variantId, quantity: 40 }]);
    await seedPoLine(other.shopId, await seedSupplier(other.shopId, 'Other'), q.variantId, { status: 'ordered', ordered: 30 });
    const after = await itemOf(tenant, orderId, p.variantId);
    expect(after.supply).toEqual(before.supply);
    expect(after.supply).toMatchObject({ needed: 3, toOrder: 3, onTheWay: 0 });
    expect((await getOrderDetail(other.token, orderId)).status).toBe(404);
  });
});

describe('INV-01 — T14 low-stock alerts reach no plan wall', () => {
  it.each(['starter', 'core', 'growth', 'scale'] as const)('%s', async (tier) => {
    const tenant = await createTenant(`inv01-t14-${tier}`);
    const p = await product(tenant);
    await activate(tenant, tier);
    await withTenant(tenant.shopId, (trx) => trx('alerts').insert([
      { shop_id: tenant.shopId, alert_key: `inventory:shop-${tenant.shopId}:low_stock`, source: 'snapshot', alert_type: 'low_stock_reorder',
        severity: 'warning', title: '1 product low on stock', message: 'm', entity_type: 'shop', is_active: true, category: 'stock_reorder', audience: 'all' },
      { shop_id: tenant.shopId, alert_key: `inventory:${p.variantId}:stockout`, source: 'snapshot', alert_type: 'stockout_risk',
        severity: 'warning', title: 'Stockout risk', message: 'm', entity_type: 'variant', entity_id: p.variantId, is_active: true, category: 'stock_reorder', audience: 'all' },
    ]));
    const res = await request(app).get('/api/v1/alerts').set('Authorization', `Bearer ${tokenFor(tenant, tier)}`);
    expect(res.status).toBe(200);
    const actionOf = (type: string) => res.body.data.find((a: any) => a.alert_type === type).action;
    expect(actionOf('low_stock_reorder')).toEqual({ route: '/inventory/items?filter=low-stock', label: 'See low stock' });
    const premium = tier === 'growth' || tier === 'scale';
    expect(actionOf('stockout_risk')).toEqual(premium ? null
      : { route: `/inventory/items?variant=${p.variantId}`, label: 'Open item' });
  });

  it.each(['starter', 'core', 'growth', 'scale'] as const)('first-use stock signal on %s', async (tier) => {
    const tenant = await createTenant(`inv01-aha-${tier}`);
    const p = await product(tenant);
    await activate(tenant, tier);
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
    // Only items that have sold are counted by the signal.
    const soldOrder = crypto.randomUUID();
    await withTenant(tenant.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('orders').insert({ lasyncro_order_id: soldOrder, shop_id: tenant.shopId, aggregate_version: 1, payment_state: 'paid', currency: 'USD',
        total_price: '10.00', subtotal_price: '10.00', total_tax: '0.00', order_created_at: now, order_updated_at: now, created_at: now, updated_at: now });
      const { lasyncro_product_id } = await trx('variants').where({ lasyncro_variant_id: p.variantId }).first('lasyncro_product_id');
      await trx('order_revenue_units').insert({ lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: soldOrder, lasyncro_product_id,
        lasyncro_variant_id: p.variantId, sku: 'SOLD', title: 'Sold', quantity: 1, fulfilled_quantity: 1, unit_price: '10.00', line_total: '10.00', estimated_unit_cost: '5.00' });
      await trx('order_fulfillment_status').insert({ lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: soldOrder,
        status: 'fulfilled', status_updated_at: now, fulfilled_at: now });
    });
    const res = await request(app).get('/api/v1/aha/signal').set('Authorization', `Bearer ${tokenFor(tenant, tier)}`);
    expect([res.status, res.body.signal.priority]).toEqual([200, 1]);
    expect(res.body.signal.deepLink).toBe(tier === 'growth' || tier === 'scale'
      ? '/inventory?view=reorder&filter=critical' : '/inventory/items?filter=low-stock');
  });
});

describe('INV-02 — item panel', () => {
  const panel = (tenant: Tenant, variantId: string, options: { token?: string; orderId?: string } = {}) =>
    request(app).get(`/api/v1/modules/products/items/${variantId}/stock`).query(options.orderId ? { orderId: options.orderId } : {})
      .set('Authorization', `Bearer ${options.token ?? tenant.token}`);
  const panelItem = async (...args: Parameters<typeof panel>): Promise<any> => {
    const res = await panel(...args);
    expect(res.status).toBe(200);
    return res.body.item;
  };
  const keysOf = (value: unknown): string[] => value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, child]) => [...(Array.isArray(value) ? [] : [key]), ...keysOf(child)]) : [];

  const stockPage = (token: string, query: Record<string, string | number> = {}) =>
    request(app).get('/api/v1/modules/products/stock').query(query).set('Authorization', `Bearer ${token}`);

  it('T22: Stock, panel, order and Items use the same release capacity, including root stock', async () => {
    const tenant = await createTenant('inv03-t22');
    await activate(tenant, 'starter');
    const p = await product(tenant);
    await setStock(tenant.shopId, p.variantId, [
      { location: tenant.rootCode, available: 3 }, { location: QUARANTINE_BIN, available: 8 },
    ]);
    const orderId = await shortOrder(tenant, p, 7);
    const token = tokenFor(tenant, 'starter');
    const order = await itemOf(tenant, orderId, p.variantId, token);
    const detail = await panelItem(tenant, p.variantId, { token, orderId });
    const list = await stockPage(token, { view: 'low' });
    expect(list.status).toBe(200);
    expect(list.body.counts).toMatchObject({ low: 1, needs: 1 });
    const [row] = list.body.rows;
    expect(row.variantId).toBe(p.variantId);
    expect(row.supply).toMatchObject({ available: 3, needed: 7, short: 4 });
    for (const key of ['supply', 'nextStep', 'stockRecord']) {
      expect(row[key]).toEqual(detail[key]);
      expect(row[key]).toEqual(order[key]);
    }
    const items = await request(app).get('/api/v1/modules/products/items').set('Authorization', `Bearer ${token}`);
    expect(items.body.variants.find((v: any) => v.lasyncro_variant_id === p.variantId).available_quantity).toBe(3);
  });

  it('T22: stock status follows release eligibility, in Stock and in the item panel', async () => {
    const tenant = await createTenant('inv03-t26');
    await activate(tenant, 'core');
    const token = tokenFor(tenant, 'core');
    const p = await product(tenant);
    const need = (quantity: number, opts = {}) =>
      seedOrder(tenant.shopId, [{ productId: p.productId, variantId: p.variantId, quantity }], opts);
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 10 }]);
    const orderId = await need(1);
    const update = (table: string, values: object) =>
      withTenant(tenant.shopId, async trx => {
        await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
        await trx(table).where({ lasyncro_order_id: orderId }).update(values);
      });
    const waiting = async () => {
      const list = await stockPage(token, { view: 'all' });
      const row = list.body.rows.find((r: any) => r.variantId === p.variantId);
      expect((await panelItem(tenant, p.variantId, { token })).nextStep).toEqual(row.nextStep);
      return row.nextStep.waiting;
    };
    const pool = async () => {
      const res = await request(app).get('/api/v1/wms/order-pool').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      return res.body.orders.map((o: any) => o.lasyncro_order_id);
    };
    expect(await pool()).toEqual([orderId]);
    expect(await waiting()).toBe('ready_to_release');

    // One order is held back for a reason that is not stock: no promise that it can be released.
    await withTenant(tenant.shopId, async trx => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_constraints').insert({
        constraint_id: crypto.randomUUID(), lasyncro_order_id: orderId, constraint_type: 'customer', block_type: 'incomplete_address',
        target_id: null, is_active: true, started_at: now, created_at: now, write_source: 'inv03-t26',
      });
    });
    expect(await pool()).toEqual([]);
    expect(await waiting()).toBe('stock_covers_orders');
    await update('order_constraints', { is_active: false, resolved_at: now });
    expect(await waiting()).toBe('ready_to_release');

    // Batch release refuses an order while a Shopify change to it is unread.
    const receipt = await withTenant(tenant.shopId, async trx => {
      const { external_order_id } = await trx('external_order_identity_map').where({ lasyncro_order_id: orderId }).first();
      const [row] = await trx('integration_webhook_events').insert({
        shop_id: tenant.shopId, integration: 'shopify', external_event_id: crypto.randomUUID(), event_type: 'orders/updated',
        idempotency_key: crypto.randomUUID(), verified: true, processing_status: 'received', received_at: now,
        payload: JSON.stringify({ admin_graphql_api_id: `gid://shopify/Order/${external_order_id}` }),
      }).returning('id');
      return row.id;
    });
    expect(await waiting()).toBe('stock_covers_orders');
    await withTenant(tenant.shopId, trx => trx('integration_webhook_events').where({ id: receipt }).update({ processing_status: 'processed' }));
    expect(await waiting()).toBe('ready_to_release');

    // Ready and held-back orders for the same item: still not all ready.
    await need(2, { createFulfillmentStatus: false });
    expect(await waiting()).toBe('stock_covers_orders');

    // Together they need more than is available.
    await need(8);
    expect(await waiting()).toBeNull();
    expect((await panelItem(tenant, p.variantId, { token })).supply).toMatchObject({ available: 10, needed: 11, short: 1 });
  });

  describe('T26 (INV-04A): Sourcing, forecast and PO lines use the Stock demand', () => {
    const get = async (tenant: Tenant, path: string, tier: Parameters<typeof tokenFor>[1] = 'growth') => {
      const res = await request(app).get(`/api/v1/suppliers${path}`).set('Authorization', `Bearer ${tokenFor(tenant, tier)}`);
      expect({ status: res.status, error: res.body.error }).toEqual({ status: 200, error: undefined });
      return res.body;
    };
    const order = (tenant: Tenant, items: Array<[Catalogue, number]>) =>
      seedOrder(tenant.shopId, items.map(([p, quantity]) => ({ productId: p.productId, variantId: p.variantId, quantity })));
    const setStatus = (tenant: Tenant, orderId: string, status: string) => withTenant(tenant.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId })
        .update({ status, fulfilled_at: status === 'fulfilled' ? now : null });
    });
    /** Shopify changed the order: these are its line quantities now. */
    const amend = (tenant: Tenant, orderId: string, items: Array<[Catalogue, number]>) => withTenant(tenant.shopId, async (trx) => {
      for (const [p, quantity] of items) {
        const line = trx('order_line_items').where({ lasyncro_order_id: orderId, lasyncro_variant_id: p.variantId });
        await (quantity === 0 ? line.del() : line.update({ quantity }));
      }
      await trx('orders').where({ lasyncro_order_id: orderId })
        .update({ shopify_amendment_revision_at: now, shopify_amendment_revision_hash: 'a'.repeat(64) });
    });
    const addPo = (tenant: Tenant, supplierId: number, status: string, variantIds: Array<string | null>) =>
      withTenant(tenant.shopId, async (trx) => {
        const [po] = await trx('purchase_orders').insert({ shop_id: tenant.shopId, supplier_id: supplierId, status }).returning('id');
        await trx('purchase_order_line_items').insert(variantIds.map((id, i) => ({
          po_id: po.id, shop_id: tenant.shopId, lasyncro_variant_id: id, description: `Line ${i}`, quantity_ordered: 2, quantity_received: 0,
        })));
        return String(po.id);
      });
    const linesOf = async (tenant: Tenant, poId: string, tier?: Parameters<typeof tokenFor>[1]) =>
      (await get(tenant, `/purchase-orders/${poId}/line-items`, tier)).line_items;

    it('5 in stock, 5 released, 3 needed: Sourcing says 3, as Stock does', async () => {
      const tenant = await createTenant('inv04-released');
      await activate(tenant, 'growth');
      const p = await product(tenant);
      await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
      const released = await order(tenant, [[p, 5]]);
      await setOrderCreated(tenant, released, '2026-08-01T00:00:00Z');
      await release(tenant, released);
      const waiting = await order(tenant, [[p, 3]]);

      const stock = await panelItem(tenant, p.variantId, { token: tokenFor(tenant, 'growth') });
      expect(stock.supply).toMatchObject({ available: 0, needed: 3, short: 3 });
      const one = await get(tenant, `/sourcing-recommendations/${p.variantId}?orderId=${released}`);
      expect(one).toMatchObject({ open_demand: 3, available: 0, short_now: 3, still_to_source: 3, unplanned: 3, originating_order_id: null });
      expect(one.blocking_orders.map((o: any) => [o.order_id, o.units])).toEqual([[waiting, 3]]);
      const { items } = await get(tenant, '/sourcing-worklist?category=all');
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ open_demand: 3, available: 0, short_now: 3, blocked_order_count: 1, oldest_open_order_at: now.toISOString() });
    });

    it('an order edited in Shopify needs only what is left, everywhere', async () => {
      const tenant = await createTenant('inv04-amended');
      await activate(tenant, 'growth');
      const [kept, removed, added] = [await product(tenant), await product(tenant), await product(tenant)];
      const items = [kept, removed, added];
      for (const p of items) await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
      const orderId = await order(tenant, [[kept, 9], [removed, 4], [added, 1]]);
      await amend(tenant, orderId, [[kept, 3], [removed, 0], [added, 6]]);
      const poId = await addPo(tenant, await seedSupplier(tenant.shopId, 'Amended'), 'ordered', items.map((p) => p.variantId));

      const list = (await get(tenant, '/sourcing-worklist?category=all')).items;
      const lines = await linesOf(tenant, poId);
      for (const [p, needed] of [[kept, 3], [removed, 0], [added, 6]] as Array<[Catalogue, number]>) {
        const stock = await panelItem(tenant, p.variantId, { token: tokenFor(tenant, 'growth') });
        expect(stock.supply.needed).toBe(needed);
        const one = await get(tenant, `/sourcing-recommendations/${p.variantId}?orderId=${orderId}`);
        expect(one).toMatchObject({ open_demand: needed, short_now: needed, originating_order_id: needed ? orderId : null });
        expect(one.blocking_orders.map((o: any) => [o.order_id, o.units])).toEqual(needed ? [[orderId, needed]] : []);
        const row = list.find((i: any) => i.lasyncro_variant_id === p.variantId);
        expect(row && [row.open_demand, row.blocked_order_count]).toEqual(needed ? [needed, 1] : undefined);
        expect(lines.find((l: any) => l.lasyncro_variant_id === p.variantId).waiting_orders).toEqual({
          needed, order_count: stock.waitingOrders.length,
          orders: stock.waitingOrders.map((o: any) => ({ order_id: o.orderId, reference: o.reference, needed: o.needed })),
        });
      }
    });

    it('the suggested quantity counts open orders as Stock does; the forecast itself stays the same', async () => {
      const tenant = await createTenant('inv04-forecast');
      const p = await product(tenant);
      await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
      const supplierId = await seedSupplier(tenant.shopId, 'Forecast');
      await withTenant(tenant.shopId, (trx) => trx('suppliers').where({ id: supplierId }).update({ lead_time_days: 7 }));
      await seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'received', ordered: 1, received: 1 });
      const sold = await seedOrder(tenant.shopId, [{ productId: p.productId, variantId: p.variantId, quantity: 30, fulfilled: 30 }]);
      await setStatus(tenant, sold, 'fulfilled');
      await withTenant(tenant.shopId, async (trx) => {
        await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
        await trx('order_fulfillment_status').where({ lasyncro_order_id: sold }).update({ fulfilled_at: new Date(Date.now() - 5 * 86_400_000) });
      });
      const plan = () => withTenant(tenant.shopId, async (trx) => {
        // The stockout date is the time of the call, so it differs between two calls.
        const { estimated_stockout_date: _at, ...row } = (await computeVariantPlanning(trx, tenant.shopId, [p.variantId]))[0];
        return row;
      });
      const base = await plan();
      expect(base.suggested_reorder_qty).toBeGreaterThan(0);

      const released = await order(tenant, [[p, 5]]);
      await release(tenant, released);
      expect(await plan()).toEqual(base);
      const edited = await order(tenant, [[p, 9]]);
      await amend(tenant, edited, [[p, 2]]);
      await order(tenant, [[p, 3]]);
      // Only the open-order part moves: 2 + 3.
      expect(await plan()).toEqual({ ...base, suggested_reorder_qty: base.suggested_reorder_qty! + 5 });
    });

    it('an item whose only orders are released stays under Stock Protection', async () => {
      const tenant = await createTenant('inv04-protection');
      const p = await product(tenant);
      await release(tenant, await order(tenant, [[p, 5]]));
      const rows = await withTenant(tenant.shopId, (trx) =>
        computeVariantPlanning(trx, tenant.shopId, [p.variantId], { eligibilityMode: 'stock_protection' }));
      expect(rows.map((r) => [r.lasyncro_variant_id, r.reorder_urgency])).toEqual([[p.variantId, 'critical']]);
    });

    it.each(['starter', 'core', 'growth', 'scale'] as const)('%s sees on each PO line the orders the item panel lists', async (tier) => {
      const tenant = await createTenant(`inv04-lines-${tier}`);
      const other = await createTenant('inv04-lines-other');
      await activate(tenant, tier);
      const [p, idle] = [await product(tenant), await product(tenant)];
      await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
      const orders: string[] = [];
      for (const [i, quantity] of [4, 2, 1].entries()) {
        orders.push(await order(tenant, [[p, quantity]]));
        await setOrderCreated(tenant, orders[i], `2026-09-0${3 - i}T00:00:00Z`);
      }
      await materialiseInventoryConstraint(tenant.shopId, orders[0]); // Blocked orders still wait.
      await release(tenant, await order(tenant, [[p, 50]]));
      for (const status of ['fulfilled', 'cancelled']) await setStatus(tenant, await order(tenant, [[p, 60]]), status);
      const foreign = await product(other);
      await seedOrder(other.shopId, [{ productId: foreign.productId, variantId: foreign.variantId, quantity: 70 }]);
      const poId = await addPo(tenant, await seedSupplier(tenant.shopId, 'Lines'), 'ordered', [p.variantId, p.variantId, idle.variantId, null]);

      const tables = ['inventory_truth', 'inventory_movements', 'purchase_orders', 'purchase_order_line_items', 'reorder_requests', 'domain_events', 'alerts'];
      const snapshot = () => withTenant(tenant.shopId, async (trx) => {
        const rows: unknown[] = [];
        for (const t of tables) rows.push(await trx(t).where({ shop_id: tenant.shopId }).orderByRaw('1'));
        return rows;
      });
      const before = await snapshot();
      const lines = await linesOf(tenant, poId, tier);
      expect(await snapshot()).toEqual(before);

      const stock = await panelItem(tenant, p.variantId, { token: tokenFor(tenant, tier) });
      expect(stock.supply.needed).toBe(7);
      expect(stock.waitingOrders.map((o: any) => o.orderId)).toEqual([...orders].reverse());
      const oldest = stock.waitingOrders.slice(0, 2).map((o: any) => ({ order_id: o.orderId, reference: o.reference, needed: o.needed }));
      const byItem = (id: string | null) => lines.filter((l: any) => l.lasyncro_variant_id === id).map((l: any) => l.waiting_orders);
      // The same item on two lines: each line shows the item's own 7, never 14.
      expect(byItem(p.variantId)).toEqual(Array(2).fill({ needed: 7, order_count: 3, orders: oldest }));
      expect(byItem(idle.variantId)).toEqual([{ needed: 0, order_count: 0, orders: [] }]);
      expect(byItem(null)).toEqual([null]);

      // Another shop cannot read them; an operator has no purchase orders.
      const asOther = await request(app).get(`/api/v1/suppliers/purchase-orders/${poId}/line-items`).set('Authorization', `Bearer ${tokenFor(other, tier)}`);
      expect(asOther.body.line_items ?? []).toEqual([]);
      const operator = tokenFor(tenant, tier, ['operator'], await addOperator(tenant));
      expect((await request(app).get(`/api/v1/suppliers/purchase-orders/${poId}/line-items`).set('Authorization', `Bearer ${operator}`)).status).toBe(403);
    });

    it('reads 1 and 50 lines with the same number of queries', async () => {
      const tenant = await createTenant('inv04-queries');
      await activate(tenant, 'core');
      const supplierId = await seedSupplier(tenant.shopId, 'Queries');
      const items: Catalogue[] = [];
      for (let i = 0; i < 50; i++) items.push(await product(tenant));
      for (const p of items) await order(tenant, [[p, 2]]);
      const small = await addPo(tenant, supplierId, 'ordered', [items[0].variantId]);
      const large = await addPo(tenant, supplierId, 'ordered', items.map((p) => p.variantId));
      const count = async (poId: string, expected: number) => {
        let queries = 0;
        const collect = () => { queries += 1; };
        db.on('query', collect);
        try {
          const lines = await linesOf(tenant, poId, 'core');
          expect(lines.map((l: any) => l.waiting_orders.needed)).toEqual(Array(expected).fill(2));
        } finally { db.removeListener('query', collect); }
        return queries;
      };
      await count(small, 1);
      const one = await count(small, 1);
      expect(await count(large, 50)).toBe(one);
    });
  });

  describe('INV-04B: buying from Stock, the panel and purchase orders (T28–T30, T32, T33)', () => {
    type Tier = Parameters<typeof tokenFor>[1];
    const SUPPLIERS = '/api/v1/suppliers';
    const as = (tenant: Tenant, tier: Tier = 'growth') => ({
      get: (path: string) => request(app).get(path).set('Authorization', `Bearer ${tokenFor(tenant, tier)}`),
      post: (path: string, body: object) => request(app).post(path).set('Authorization', `Bearer ${tokenFor(tenant, tier)}`).send(body),
      patch: (path: string, body: object) => request(app).patch(path).set('Authorization', `Bearer ${tokenFor(tenant, tier)}`).send(body),
      del: (path: string) => request(app).delete(path).set('Authorization', `Bearer ${tokenFor(tenant, tier)}`),
    });
    const named = (tenant: Tenant, productTitle: string) => seedCatalogue(tenant.shopId, { productTitle, variantTitle: 'M' });
    /** Three sales, the least the forecast works with. */
    const sell = async (tenant: Tenant, p: Catalogue, units: number, daysAgo = 5) => {
      for (let i = 0; i < 3; i++) {
        const sold = await seedOrder(tenant.shopId, [{ productId: p.productId, variantId: p.variantId, quantity: units / 3, fulfilled: units / 3 }]);
        await withTenant(tenant.shopId, async (trx) => {
          await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
          await trx('order_fulfillment_status').where({ lasyncro_order_id: sold })
            .update({ status: 'fulfilled', fulfilled_at: new Date(Date.now() - daysAgo * 86_400_000) });
        });
      }
    };
    const supplier = async (tenant: Tenant, name: string, values: object = { lead_time_days: 7 }) => {
      const id = await seedSupplier(tenant.shopId, name);
      await withTenant(tenant.shopId, (trx) => trx('suppliers').where({ id }).update(values));
      return id;
    };
    const boughtFrom = (tenant: Tenant, supplierId: number, p: Catalogue) =>
      seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'received', ordered: 1, received: 1 });
    const waitFor = async (tenant: Tenant, p: Catalogue, quantity: number, createdAt?: string) => {
      const id = await seedOrder(tenant.shopId, [{ productId: p.productId, variantId: p.variantId, quantity }]);
      if (createdAt) await setOrderCreated(tenant, id, createdAt);
      return id;
    };
    const ids = (body: any): string[] => body.rows.map((r: any) => r.variantId);

    /** One shop where every Sourcing category, purchasing stage and forecast state occurs. */
    const everyState = async (tenant: Tenant) => {
      const s = await supplier(tenant, 'Nordic Knit');
      const noTime = await supplier(tenant, 'No time', { lead_time_days: null });
      const names = ['noSupplier', 'toBuy', 'planned', 'draft', 'coming', 'arrived', 'soon', 'warning', 'dataMissing', 'healthy', 'noSales'] as const;
      const p = {} as Record<typeof names[number], Catalogue>;
      for (const name of names) p[name] = await named(tenant, name);
      const stock: Record<typeof names[number], number> = {
        noSupplier: 0, toBuy: 0, planned: 0, draft: 0, coming: 0, arrived: 0, soon: 5, warning: 9, dataMissing: 20, healthy: 90, noSales: 40,
      };
      for (const name of names) await setStock(tenant.shopId, p[name].variantId, [{ location: PICK_BIN, available: stock[name] }]);
      for (const name of ['toBuy', 'planned', 'draft', 'coming', 'arrived', 'soon', 'warning', 'healthy', 'noSales'] as const) await boughtFrom(tenant, s, p[name]);
      await boughtFrom(tenant, noTime, p.dataMissing);
      for (const name of ['soon', 'warning', 'dataMissing', 'healthy'] as const) await sell(tenant, p[name], 30);
      await waitFor(tenant, p.noSupplier, 2, '2026-08-05T00:00:00Z');
      await waitFor(tenant, p.toBuy, 9, '2026-08-04T00:00:00Z');
      await waitFor(tenant, p.planned, 3, '2026-08-01T00:00:00Z');
      await seedReorderRequest(tenant.shopId, s, p.planned.variantId, 3);
      await waitFor(tenant, p.draft, 4, '2026-08-02T00:00:00Z');
      await seedPoLine(tenant.shopId, s, p.draft.variantId, { status: 'draft', ordered: 4 });
      await waitFor(tenant, p.coming, 5, '2026-08-03T00:00:00Z');
      await seedPoLine(tenant.shopId, s, p.coming.variantId, { status: 'ordered', ordered: 5 });
      await waitFor(tenant, p.arrived, 6, '2026-08-06T00:00:00Z');
      await seedPoLine(tenant.shopId, s, p.arrived.variantId, { status: 'shipped', ordered: 6 });
      return p;
    };

    it('T33: views, filters and sorts give what Replenishment and Sourcing gave', async () => {
      const tenant = await createTenant('inv04b-same');
      await activate(tenant, 'growth');
      const p = await everyState(tenant);
      const token = tokenFor(tenant, 'growth');
      const list = async (query: Record<string, string>) => {
        const res = await stockPage(token, query);
        expect(res.status).toBe(200);
        return res.body;
      };
      const demand = (await as(tenant).get('/api/v1/modules/demand')).body.variants;
      const work = (await as(tenant).get(`${SUPPLIERS}/sourcing-worklist?category=all&page_size=200`)).body.items;
      const inWork = new Set(work.map((i: any) => i.lasyncro_variant_id));
      const sorted = (values: string[]) => [...values].sort();
      const byUrgency = (...wanted: string[]) =>
        sorted(demand.filter((d: any) => wanted.includes(d.reorder_urgency)).map((d: any) => d.lasyncro_variant_id));

      const reorder = await list({ view: 'reorder' });
      expect(sorted(ids(reorder))).toEqual(byUrgency('critical', 'warning'));
      expect(reorder.counts.reorder).toBe(reorder.rows.length);
      expect(ids(reorder)).toEqual(expect.arrayContaining([p.soon.variantId, p.warning.variantId]));
      for (const [filter, urgency] of [['critical', 'critical'], ['soon', 'warning'], ['data_missing', 'planning_data_required'],
        ['healthy', 'healthy'], ['no_sales', 'no_velocity']]) {
        const page = await list({ view: 'all', filter });
        expect([filter, sorted(ids(page))]).toEqual([filter, byUrgency(urgency)]);
        expect(page.counts.all).toBe(page.rows.length);
      }
      const facets: Array<[string, (i: any) => boolean]> = [
        ['no_supplier', (i) => !i.has_usable_supplier], ['no_history', (i) => !i.has_supplier_history],
        ['not_started', (i) => i.pending_queue_qty === 0 && i.draft_po_qty === 0 && i.committed_inbound === 0],
        ['planned', (i) => i.pending_queue_qty > 0], ['draft', (i) => i.draft_po_qty > 0], ['ordered', (i) => i.committed_inbound > 0],
      ];
      for (const [filter, matches] of facets) {
        const page = await list({ view: 'all', filter });
        expect([filter, sorted(ids(page).filter((id) => inWork.has(id)))])
          .toEqual([filter, sorted(work.filter(matches).map((i: any) => i.lasyncro_variant_id))]);
      }
      // An item must match every chosen filter.
      expect(ids(await list({ view: 'needs', filter: 'no_supplier,not_started' }))).toEqual([p.noSupplier.variantId]);
      for (const [sort, old] of [['priority', 'action_priority'], ['oldest', 'oldest_demand'], ['short', 'still_to_source'], ['soonest', 'stockout_soonest']]) {
        const before = (await as(tenant).get(`${SUPPLIERS}/sourcing-worklist?category=all&sort=${old}&page_size=200`)).body.items;
        const now_ = ids(await list({ view: 'all', sort })).filter((id) => inWork.has(id));
        expect([sort, now_]).toEqual([sort, before.map((i: any) => i.lasyncro_variant_id)]);
      }
      // Paging keeps the order and repeats nothing.
      const whole = ids(await list({ view: 'all', sort: 'priority' }));
      const paged = [];
      for (const page of ['1', '2', '3', '4']) paged.push(...ids(await list({ view: 'all', sort: 'priority', limit: '3', page })));
      expect(paged).toEqual(whole);

      const row = (id: string) => reorder.rows.find((r: any) => r.variantId === id);
      const planned = demand.find((d: any) => d.lasyncro_variant_id === p.soon.variantId);
      expect(row(p.soon.variantId).forecast).toMatchObject({
        urgency: planned.reorder_urgency, daysLeft: planned.days_of_stock_remaining, suggested: planned.suggested_reorder_qty,
      });
      // The button buys what the forecast suggests, the same in the list and the panel.
      expect(row(p.soon.variantId).nextStep.main).toEqual({ type: 'order', quantity: planned.suggested_reorder_qty });
      expect((await panelItem(tenant, p.soon.variantId, { token })).nextStep).toEqual(row(p.soon.variantId).nextStep);
      // Unknown is never 0.
      const all = await list({ view: 'all' });
      const idle = all.rows.find((r: any) => r.variantId === p.noSales.variantId);
      expect(idle.forecast).toMatchObject({ urgency: 'no_velocity', daysLeft: null, soldPerDay: null, suggested: null });
      expect(idle.nextStep.main).toBeNull();
      expect(all.counts).not.toHaveProperty('reorder');
      for (const [query, bad] of [[{ filter: 'nope' }, 'filter'], [{ sort: 'nope' }, 'sort'], [{ view: 'nope' }, 'view']] as const) {
        expect([bad, (await stockPage(token, query)).status]).toEqual([bad, 400]);
      }
    });

    it('B1: the button counts every purchase once, and finishes one that was started', async () => {
      const tenant = await createTenant('inv04b-b1');
      await activate(tenant, 'growth');
      const s = await supplier(tenant, 'Nordic Knit');
      const token = tokenFor(tenant, 'growth');
      const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
      type Line = Parameters<typeof seedPoLine>[3];
      const make = async (name: string, stock: number, lines: Line[] = [], planned = 0) => {
        const p = await named(tenant, name);
        await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: stock }]);
        await boughtFrom(tenant, s, p);
        await sell(tenant, p, 30);
        const pos: string[] = [];
        for (const line of lines) pos.push(String(await seedPoLine(tenant.shopId, s, p.variantId, line)));
        if (planned) await seedReorderRequest(tenant.shopId, s, p.variantId, planned);
        return { id: p.variantId, p, po: pos[0] };
      };
      const plain = await make('plain', 5);
      const low = await make('low', 2);
      const suggestedFor = async () => new Map<string, any>((await as(tenant).get('/api/v1/modules/demand')).body.variants
        .map((v: any) => [v.lasyncro_variant_id, v]));
      const N = (await suggestedFor()).get(plain.id).suggested_reorder_qty;
      const LOW = (await suggestedFor()).get(low.id).suggested_reorder_qty;
      expect(N).toBeGreaterThan(5);
      expect(LOW).toBeGreaterThan(N);

      const arrived = await make('arrived', 5, [{ status: 'shipped', ordered: 100 }]);
      const waiting = await make('arrived, order waiting', 5, [{ status: 'shipped', ordered: 100 }]);
      await waitFor(tenant, waiting.p, 1);
      const lowArrived = await make('low, arrived', 2, [{ status: 'shipped', ordered: 100 }]);
      const someArrived = await make('some arrived', 5, [{ status: 'shipped', ordered: 2 }]);
      const partCovers = await make('part-received covers', 2, [{ status: 'partially_received', ordered: 100, received: 60 }]);
      const partSome = await make('part-received, some', 5, [{ status: 'partially_received', ordered: 5, received: 2 }]);
      const partLate = await make('part-received, too late', 5, [{ status: 'partially_received', ordered: 100, received: 60, expected: inDays(300) }]);
      const ordered = await make('ordered', 5, [{ status: 'ordered', ordered: 3 }]);
      const mixed = await make('ordered and part-received', 5, [{ status: 'ordered', ordered: 3 }, { status: 'partially_received', ordered: 3, received: 1 }]);
      const draft = await make('draft', 5, [{ status: 'draft', ordered: 30 }]);
      const plan = await make('plan', 5, [], 30);

      const page = await stockPage(token, { view: 'reorder' });
      expect(page.status).toBe(200);
      const steps = (id: string) => { const { main, order } = page.body.rows.find((r: any) => r.variantId === id).nextStep; return { main, order }; };
      const order = (quantity: number) => ({ main: { type: 'order', quantity }, order: null });
      const receive = (poId: string, quantity?: number) => ({ main: { type: 'receive', poId }, order: quantity ? { quantity } : null });
      const want: Array<[string, { id: string }, object]> = [
        ['plain', plain, order(N)],
        ['low', low, order(LOW)],
        ['arrived', arrived, receive(arrived.po)],
        ['arrived, order waiting', waiting, receive(waiting.po)],
        ['low, arrived', lowArrived, receive(lowArrived.po)],
        ['some arrived', someArrived, receive(someArrived.po, N - 2)],
        ['part-received covers', partCovers, { main: { type: 'on_the_way', poId: partCovers.po }, order: null }],
        ['part-received, some', partSome, order(N - 3)],
        ['part-received, too late', partLate, order(N)],
        ['ordered', ordered, order(N - 3)],
        ['ordered and part-received', mixed, order(N - 5)],
        ['draft', draft, { main: { type: 'open_draft', poId: draft.po }, order: null }],
        ['plan', plan, { main: { type: 'open_plan' }, order: null }],
      ];
      expect(want.map(([name, item]) => [name, steps(item.id)])).toEqual(want.map(([name, , step]) => [name, step]));
      // The panel answers as the list does.
      for (const [name, item] of want) {
        const { main, order: second } = (await panelItem(tenant, item.id, { token })).nextStep;
        expect([name, { main, order: second }]).toEqual([name, steps(item.id)]);
      }
      // The forecast itself is unchanged: it counts ordered purchases only.
      const forecast = await suggestedFor();
      expect([arrived, someArrived, partSome, draft, plan].map((i) => forecast.get(i.id).suggested_reorder_qty)).toEqual([N, N, N, N, N]);
      expect(forecast.get(ordered.id).suggested_reorder_qty).toBe(N - 3);
      expect(page.body.rows.find((r: any) => r.variantId === arrived.id).forecast.suggested).toBe(N);
    });

    it('T33: a preferred supplier counts as a supplier, as in the panel', async () => {
      const tenant = await createTenant('inv04b-preferred');
      await activate(tenant, 'growth');
      const [byItem, byProduct, none] = [await named(tenant, 'A'), await named(tenant, 'B'), await named(tenant, 'C')];
      const s = await supplier(tenant, 'Preferred');
      for (const [scope_type, scope_id] of [['variant', byItem.variantId], ['product', byProduct.productId]]) {
        expect((await as(tenant).post(`${SUPPLIERS}/preferences`, { supplier_id: s, scope_type, scope_id, priority: 1 })).status).toBeLessThan(300);
      }
      const list = () => stockPage(tokenFor(tenant, 'growth'), { view: 'all', filter: 'no_supplier' });
      expect(ids((await list()).body)).toEqual([none.variantId]);
      const { preferences } = (await as(tenant).get(`${SUPPLIERS}/preferences`)).body;
      expect(preferences.map((x: any) => [x.scope_type, x.product_title, x.variant_title]).sort()).toEqual([['product', 'B', null], ['variant', 'A', 'M']]);
      await withTenant(tenant.shopId, (trx) => trx('suppliers').where({ id: s }).update({ active: false }));
      expect(ids((await list()).body)).toHaveLength(3);
    });

    it('T30: arrived and on the way are the same in Stock, panel, order, PO lines and both Sourcing responses', async () => {
      const tenant = await createTenant('inv04b-inbound');
      await activate(tenant, 'growth');
      const p = await product(tenant);
      await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 1 }]);
      const orderId = await shortOrder(tenant, p, 40);
      const s = await supplier(tenant, 'Inbound');
      await seedPoLine(tenant.shopId, s, p.variantId, { status: 'shipped', ordered: 4 });
      const part = await seedPoLine(tenant.shopId, s, p.variantId, { status: 'partially_received', ordered: 10, received: 3 });
      await seedPoLine(tenant.shopId, s, p.variantId, { status: 'confirmed', ordered: 5 });
      await seedPoLine(tenant.shopId, s, p.variantId, { status: 'draft', ordered: 6 });
      await seedReorderRequest(tenant.shopId, s, p.variantId, 2);
      const token = tokenFor(tenant, 'growth');
      const want = { arrived: 4, onTheWay: 12 };
      expect((await stockPage(token, { view: 'all' })).body.rows[0].supply).toMatchObject({ ...want, draft: 6, planned: 2, short: 39, toOrder: 15 });
      expect((await panelItem(tenant, p.variantId, { token })).supply).toMatchObject(want);
      expect((await itemOf(tenant, orderId, p.variantId, token)).supply).toMatchObject(want);
      const one = (await as(tenant).get(`${SUPPLIERS}/sourcing-recommendations/${p.variantId}`)).body;
      const row = (await as(tenant).get(`${SUPPLIERS}/sourcing-worklist?category=all`)).body.items[0];
      for (const sourcing of [one, row]) {
        expect(sourcing).toMatchObject({ arrived: 4, on_the_way: 12, committed_inbound: 16, still_to_source: 23, in_purchasing: 8, unplanned: 15 });
      }
      const [line] = (await as(tenant).get(`${SUPPLIERS}/purchase-orders/${part}/line-items`)).body.line_items;
      expect(line).toMatchObject({ quantity_ordered: 10, quantity_received: 3 });
    });

    it('T28: Basic and Core get no forecast or supplier data, and Reorder soon shows Low', async () => {
      const tenant = await createTenant('inv04b-plans');
      await activate(tenant, 'growth');
      const p = await everyState(tenant);
      for (const tier of ['starter', 'core'] as const) {
        await activate(tenant, tier);
        const token = tokenFor(tenant, tier);
        const res = await stockPage(token, { view: 'reorder', filter: 'critical,no_supplier', sort: 'priority' });
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ view: 'low', filters: [], sort: 'name' });
        expect(ids(res.body)).toEqual(ids((await stockPage(token, { view: 'low' })).body));
        const detail = await panelItem(tenant, p.planned.variantId, { token });
        for (const key of ['forecast', 'daysLeft', 'suggested', 'hasSupplier', 'canChooseSupplier', 'planned', 'reorder']) {
          expect([key, keysOf(res.body).includes(key) || keysOf(detail).includes(key)]).toEqual([key, false]);
        }
        const plan = (await withTenant(tenant.shopId, (trx) => trx('reorder_requests').where({ shop_id: tenant.shopId }).first())).id;
        const api = as(tenant, tier);
        const refused = [
          await api.get(`${SUPPLIERS}/sourcing-recommendations/${p.toBuy.variantId}`), await api.get(`${SUPPLIERS}/sourcing-worklist`),
          await api.get(`${SUPPLIERS}/preferences`), await api.post(`${SUPPLIERS}/preferences`, {}),
          await api.patch(`${SUPPLIERS}/preferences/${crypto.randomUUID()}`, { priority: 2 }), await api.del(`${SUPPLIERS}/preferences/${crypto.randomUUID()}`),
          await api.get(`${SUPPLIERS}/reorder-requests`), await api.post(`${SUPPLIERS}/reorder-requests`, {}),
          await api.del(`${SUPPLIERS}/reorder-requests/${plan}`), await api.post(`${SUPPLIERS}/reorder-requests/convert`, {}),
          await api.get('/api/v1/modules/demand'),
        ];
        expect(refused.map((r) => r.status)).toEqual(refused.map(() => 403));
      }
      await activate(tenant, 'growth');
      const operator = tokenFor(tenant, 'growth', ['operator'], await addOperator(tenant));
      const seen = (await stockPage(operator, { view: 'reorder' })).body;
      if (seen.rows) for (const key of ['forecast', 'hasSupplier', 'planned', 'draft']) expect(keysOf(seen)).not.toContain(key);
      expect(keysOf(await panelItem(tenant, p.toBuy.variantId, { token: operator }))).not.toContain('canChooseSupplier');
      expect((await panelItem(tenant, p.toBuy.variantId, { token: tokenFor(tenant, 'growth') })).canChooseSupplier).toBe(true);
    });

    it('T28: forecast and supplier data each follow their own capability', async () => {
      const tenant = await createTenant('inv04b-gates');
      const p = await everyState(tenant);
      const read = (canPlan: boolean, canForecast: boolean) => withTenant(tenant.shopId, (trx) => readStockPage(trx, {
        shopId: tenant.shopId, viewer: { userId: tenant.userId, canPurchase: true, canPlan, canForecast },
        view: 'reorder', search: '', page: 1, limit: 50, filters: ['no_supplier', 'critical'],
      }));
      const forecastOnly = await read(false, true);
      expect([forecastOnly.view, forecastOnly.filters]).toEqual(['reorder', ['critical']]);
      expect(keysOf(forecastOnly)).toContain('forecast');
      expect(keysOf(forecastOnly)).not.toContain('hasSupplier');
      const sourcingOnly = await read(true, false);
      expect([sourcingOnly.view, sourcingOnly.filters]).toEqual(['low', ['no_supplier']]);
      expect(sourcingOnly.rows.map((r) => r.variantId)).toEqual([p.noSupplier.variantId]);
      expect(keysOf(sourcingOnly)).not.toContain('forecast');
    });

    it('T29: after a downgrade planned orders are kept, hidden and ignored, and come back', async () => {
      const tenant = await createTenant('inv04b-down');
      await activate(tenant, 'growth');
      const p = await product(tenant);
      await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
      await waitFor(tenant, p, 8);
      const s = await supplier(tenant, 'Kept');
      await seedReorderRequest(tenant.shopId, s, p.variantId, 8);
      const plans = () => withTenant(tenant.shopId, (trx) => trx('reorder_requests').where({ shop_id: tenant.shopId }).orderBy('id'));
      const before = await plans();
      const step = async (tier: Tier) => {
        await activate(tenant, tier);
        const item = await panelItem(tenant, p.variantId, { token: tokenFor(tenant, tier) });
        return [item.nextStep.main.type, item.supply.toOrder, item.supply.planned];
      };
      expect(await step('growth')).toEqual(['open_plan', 0, 8]);
      for (const tier of ['core', 'starter'] as const) expect(await step(tier)).toEqual(['order', 8, undefined]);
      expect(await plans()).toEqual(before);
      expect(await step('growth')).toEqual(['open_plan', 0, 8]);
      const draft = await seedPoLine(tenant.shopId, s, p.variantId, { status: 'draft', ordered: 8 });
      await activate(tenant, 'core');
      expect((await as(tenant, 'core').patch(`${SUPPLIERS}/purchase-orders/${draft}/status`, { status: 'ordered' })).status).toBe(200);
    });

    it('T32: minimum, missing SKU or delivery time, one draft on a retry, and removing one planned item', async () => {
      const tenant = await createTenant('inv04b-planned');
      await activate(tenant, 'growth');
      const s = await supplier(tenant, 'Minimum', { moq: 100, lead_time_days: null });
      const [a, b] = [await named(tenant, 'Wool sweater'), await named(tenant, 'Wool scarf')];
      await withTenant(tenant.shopId, async (trx) => {
        await trx('shopify_app_installations').insert({
          shop_id: tenant.shopId, shop_domain: `inv04b-${crypto.randomBytes(5).toString('hex')}.myshopify.com`, scopes: 'read_products',
        });
        await trx('external_product_identity_map').insert([a, b].map((p) => ({
          id: crypto.randomUUID(), shop_id: tenant.shopId, lasyncro_variant_id: p.variantId, platform: 'shopify',
          external_product_id: `gid://shopify/Product/${crypto.randomInt(1_000_000, 9_999_999)}`,
          external_variant_id: `gid://shopify/ProductVariant/${crypto.randomInt(1_000_000, 9_999_999)}`, external_inventory_item_id: null,
        })));
      });
      const api = as(tenant);
      const add = async (p: Catalogue, qty_requested: number) => {
        const res = await api.post(`${SUPPLIERS}/reorder-requests`, { lasyncro_variant_id: p.variantId, supplier_id: s, qty_requested, source: 'manual' });
        expect(res.status).toBeLessThan(300);
      };
      await add(a, 8); await add(b, 32);
      const group = async () => (await api.get(`${SUPPLIERS}/reorder-requests`)).body.by_supplier[0];
      const convert = (override_moq = false) => api.post(`${SUPPLIERS}/reorder-requests/convert`, { supplier_id: s, ...(override_moq ? { override_moq } : {}) });
      expect(await group()).toMatchObject({ total_qty: 40, moq: 100, gates: { moq_met: false, lead_time_set: false } });
      expect((await group()).requests.map((r: any) => r.product_title)).toEqual(['Wool sweater', 'Wool scarf']);
      expect((await convert(true)).status).toBe(422);
      await withTenant(tenant.shopId, (trx) => trx('suppliers').where({ id: s }).update({ lead_time_days: 7 }));
      const sku = (value: string | null) => withTenant(tenant.shopId, (trx) => trx('variants').where({ lasyncro_variant_id: a.variantId }).update({ sku: value }));
      await sku(null);
      expect((await group()).gates.all_lines_have_sku).toBe(false);
      expect((await convert(true)).status).toBe(422);
      await sku(a.sku);
      expect((await convert()).status).toBe(422);
      const wrong = (await group()).requests[0].id;
      expect((await api.del(`${SUPPLIERS}/reorder-requests/${wrong}`)).status).toBeLessThan(300);
      expect(await group()).toMatchObject({ total_qty: 32, requests: [{ lasyncro_variant_id: b.variantId }] });
      const made = await convert(true);
      expect(made.status).toBeLessThan(300);
      expect((await convert(true)).status).toBeGreaterThanOrEqual(400);
      const drafts = await withTenant(tenant.shopId, (trx) => trx('purchase_orders').where({ shop_id: tenant.shopId }));
      expect(drafts.map((d: any) => [String(d.id), d.status])).toEqual([[String(made.body.po_id), 'draft']]);
      expect((await api.get(`${SUPPLIERS}/reorder-requests`)).body.by_supplier).toEqual([]);
    });
  });

  it('T23: server totals and stable paging across tied names, later-page search and shop isolation', async () => {
    const tenant = await createTenant('inv03-t23');
    const other = await createTenant('inv03-other');
    await activate(tenant, 'core');
    const item = await seedCatalogue(tenant.shopId, { productTitle: 'Coat', variantTitle: 'Blue' });
    const ids = Array.from({ length: 100 }, () => crypto.randomUUID());
    await withTenant(tenant.shopId, async trx => {
      await trx('variants').insert(ids.map((id, index) => ({
        lasyncro_variant_id: id, lasyncro_product_id: item.productId, shop_id: tenant.shopId,
        title: 'Blue', sku: `COAT-${String(index).padStart(3, "0")}`, status: 'active', unit_cost: 5,
      })));
    });
    const foreign = await product(other);
    await setStock(other.shopId, foreign.variantId, [{ location: PICK_BIN, available: 1 }]);
    const token = tokenFor(tenant, 'core');
    const seen: string[] = [];
    for (const page of [1, 2, 3]) {
      const result = await stockPage(token, { view: 'all', page, limit: 100 });
      expect(result.status).toBe(200);
      expect(result.body.counts).toEqual({ all: 101, low: 0, needs: 0, incoming: 0 });
      expect(result.body.rows).toHaveLength(page === 3 ? 1 : 50);
      seen.push(...result.body.rows.map((row: any) => row.variantId));
    }
    expect(seen).toEqual([...ids, item.variantId].sort());
    const later = await withTenant(tenant.shopId, trx => trx('variants').where({ lasyncro_variant_id: seen[100] }).first('sku'));
    const search = await stockPage(token, { view: 'all', search: later.sku });
    expect(search.body.rows.map((row: any) => row.variantId)).toEqual([seen[100]]);
    expect(search.body.counts.all).toBe(1);
  });

  it('a page past the end shows the last page, and an amended order needs only its remaining lines', async () => {
    const tenant = await createTenant('inv03-pages');
    await activate(tenant, 'core');
    const token = tokenFor(tenant, 'core');
    const empty = await stockPage(token, { view: 'low', page: 4 });
    expect(empty.body).toMatchObject({ counts: { all: 0, needs: 0, incoming: 0, low: 0 }, page: 1, rows: [] });

    const [a, b, c] = [await product(tenant), await product(tenant), await product(tenant)];
    for (const p of [a, b, c]) await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 4 }]);
    const orderId = await seedOrder(tenant.shopId, [{ productId: a.productId, variantId: a.variantId, quantity: 9 }]);
    const needs = async () => (await stockPage(token, { view: 'needs' })).body;
    expect((await needs()).rows.map((row: any) => row.variantId)).toEqual([a.variantId]);
    // Shopify reduced the line to 3: the original 9 no longer counts.
    await withTenant(tenant.shopId, async trx => {
      await trx('order_line_items').where({ lasyncro_order_id: orderId }).update({ quantity: 3 });
      await trx('orders').where({ lasyncro_order_id: orderId }).update({ shopify_amendment_revision_at: now, shopify_amendment_revision_hash: 'a'.repeat(64) });
    });
    expect((await needs()).counts).toEqual({ all: 3, needs: 0, incoming: 0, low: 0 });
    const last = await stockPage(token, { view: 'all', page: 9, limit: 2 });
    expect(last.body).toMatchObject({ page: 2, total: 3 });
    expect(last.body.rows).toHaveLength(1);
    const all = await stockPage(token, { view: 'all' });
    expect(all.body.rows.find((row: any) => row.variantId === a.variantId).supply).toMatchObject({ available: 4, needed: 3, short: 0 });
  });

  it('P6: reading Stock and releasing or receiving never wait for each other', async () => {
    const tenant = await createTenant('inv03-p6');
    const shop_id = tenant.shopId;
    await activate(tenant, 'core');
    const token = tokenFor(tenant, 'core');
    const auth = { Authorization: `Bearer ${token}` };
    const item = await product(tenant);
    await setStock(shop_id, item.variantId, [{ location: PICK_BIN, available: 10 }]);
    await withTenant(shop_id, trx => trx('shop_wms_settings').insert({ shop_id, bootstrap_model: 'legacy_opening_balance_v1' }).onConflict('shop_id').ignore());
    await withTenant(shop_id, trx => trx('variants').where({ lasyncro_variant_id: item.variantId }).update({ barcode: '5012345678900' }));
    const orderId = await seedOrder(shop_id, [{ productId: item.productId, variantId: item.variantId, quantity: 2 }]);
    const supplier = await seedSupplier(shop_id, 'P6');
    const poId = await seedPoLine(shop_id, supplier, item.variantId, { status: 'ordered', ordered: 5 });
    const receiveJobId = await withTenant(shop_id, trx => createReceiveJob(trx, { shopId: shop_id, poId, operatorId: tenant.userId }));
    const claim = await request(app).post(`/api/v1/suppliers/receive-jobs/${receiveJobId}/claim`).set(auth).send({});
    expect(claim.status).toBe(200);
    await withTenant(shop_id, async trx => {
      const { receive_job_line_id: receiveJobLineId } = await trx('receive_job_lines').where({ receive_job_id: receiveJobId }).first('receive_job_line_id');
      await confirmReceiveJobLineCount(trx, {
        shopId: shop_id, receiveJobId, receiveJobLineId, quantityConfirmed: 5, confirmationEventId: crypto.randomUUID(), confirmedBy: tenant.userId,
      });
      await inspectReceiveJobLine(trx, {
        shopId: shop_id, receiveJobId, receiveJobLineId, lasyncroVariantId: null, quantityAccepted: 5, quantityRejected: 0, inspectedBy: tenant.userId,
      });
    });
    const supply = async () => {
      const page = await stockPage(token, { view: 'all' });
      expect(page.status).toBe(200);
      return page.body.rows[0].supply;
    };
    expect(await supply()).toMatchObject({ available: 10, needed: 2 });

    // The read stays open while the real release and receive routes run to completion.
    await withTenant(shop_id, async trx => {
      const viewer = { userId: tenant.userId, canPurchase: true, canPlan: false };
      await readStockPage(trx, { shopId: shop_id, viewer, view: 'needs', search: '', page: 1, limit: 50 });
      const locks = await trx('pg_locks').whereRaw('pid = pg_backend_pid()').where({ locktype: 'relation' }).distinct('mode').pluck('mode');
      expect(locks).toEqual(['AccessShareLock']);
      const released = await request(app).post('/api/v1/wms/batch/release').set(auth).send({ priority_order_ids: [orderId], exclusive: true });
      expect({ status: released.status, body: released.body }).toMatchObject({ status: 201 });
      const closed = await request(app).post(`/api/v1/suppliers/receive-jobs/${receiveJobId}/close`).set(auth).send({ actual_delivery_date: '2026-10-10' });
      expect({ status: closed.status, body: closed.body }).toMatchObject({ status: 200 });
    });
    // 10 less 2 released, plus 5 received and not yet stowed.
    expect(await supply()).toMatchObject({ available: 13, needed: 0 });

    // Stock answers from committed figures while a reservation holds its row locks.
    await withTenant(shop_id, async trx => {
      await readReleaseCapacity(trx, { shopId: shop_id, variantIds: [item.variantId], lock: 'for_update' });
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('inventory_truth').where({ shop_id, lasyncro_variant_id: item.variantId, location_code: PICK_BIN }).update({ available_quantity: 1 });
      expect(await supply()).toMatchObject({ available: 13 });
    });
    expect(await supply()).toMatchObject({ available: 6 });
  });

  let scaleToken: string;
  let scale: { tenant: Tenant; ids: string[]; productId: string };
  it('P1–P3: bounded SQL paging and constant query count at catalogue scale', async () => {
    const tenant = await createTenant('inv03-scale');
    const shop_id = tenant.shopId;
    await activate(tenant, 'core');
    await addLocations(tenant);
    const item = await product(tenant);
    const supplier_id = await seedSupplier(shop_id, 'Stock scale');
    const ids = [item.variantId, ...Array.from({ length: 9999 }, () => crypto.randomUUID())];
    const addVariants = (from: number, to: number) => withTenant(shop_id, async trx => {
      for (let offset = from; offset < to; offset += 500) {
        await trx('variants').insert(ids.slice(offset, Math.min(offset + 500, to)).map((id, i) => ({
          shop_id, lasyncro_product_id: item.productId, lasyncro_variant_id: id,
          title: 'Coat', sku: `SCALE-${offset + i}`, status: 'active', unit_cost: 5,
        })));
      }
    });
    const token = tokenFor(tenant, 'core');
    const sample = async (limit: number, total: number) => {
      const statements: string[] = [];
      const collect = (query: { sql: string }) => statements.push(query.sql);
      db.on('query', collect);
      try {
        const res = await stockPage(token, { view: 'all', limit, search: 'Wool' });
        expect(res.status).toBe(200);
        expect(res.body.rows).toHaveLength(limit);
        expect(res.body.counts.all).toBe(total);
        expect(statements.some(sql => /count\(\*\) FILTER/i.test(sql) && /strpos/i.test(sql))).toBe(true);
        expect(statements.some(sql => /order by.*limit/i.test(sql) && /variant_id/i.test(sql))).toBe(true);
        expect(statements.some(sql => /for update|for share/i.test(sql))).toBe(false);
        return statements.length;
      } finally {
        db.removeListener('query', collect);
      }
    };
    await addVariants(1, 100);
    await stockPage(token, { view: 'all' });
    const one = await sample(1, 100);
    expect(await sample(50, 100)).toBe(one);
    await addVariants(100, 10000);
    await withTenant(shop_id, async trx => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      for (let offset = 0; offset < ids.length; offset += 500) {
        const batch = ids.slice(offset, offset + 500);
        await trx('inventory_truth').insert(batch.flatMap(lasyncro_variant_id =>
          [tenant.rootCode, PICK_BIN, QUARANTINE_BIN].map(location_code => ({
            shop_id, lasyncro_variant_id, location_code, on_hand_quantity: 1, available_quantity: 1,
            committed_quantity: 0, reserved_quantity: 0, last_evaluated_at: now,
          }))));
        if (offset >= 5000) continue;
        const orders = batch.map(() => ({
          shop_id, lasyncro_order_id: crypto.randomUUID(), aggregate_version: 1, payment_state: 'paid',
          currency: 'USD', total_price: '100', subtotal_price: '100', total_tax: '0',
          order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
        }));
        await trx('orders').insert(orders);
        await trx('order_revenue_units').insert(orders.map((order, i) => ({
          lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: order.lasyncro_order_id,
          lasyncro_product_id: item.productId, lasyncro_variant_id: batch[i], title: 'Coat',
          quantity: 5, fulfilled_quantity: 0, unit_price: '20', line_total: '100', estimated_unit_cost: '5',
        })));
      }
      const pos = await trx('purchase_orders').insert(ids.slice(0, 500).map(() => ({
        shop_id, supplier_id, status: 'ordered',
      }))).returning('id');
      await trx('purchase_order_line_items').insert(pos.map((po, i) => ({
        shop_id, po_id: po.id, lasyncro_variant_id: ids[i], description: 'Coat', quantity_ordered: 2, quantity_received: 0,
      })));
      await trx('problem_center_tasks').insert(ids.slice(0, 200).map(lasyncro_variant_id => ({
        shop_id, lasyncro_variant_id, status: 'open', source: 'pick', quantity: 1,
        exception_type: 'order_cancelled', problem_bin_location: PROBLEM_BIN,
      })));
    });
    // What autovacuum does in a real database. Needs the table owner.
    const owner = knexFactory({ client: 'pg', pool: { min: 0, max: 1 }, connection: {
      host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
      user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD,
    } });
    try {
      await owner.raw('ANALYZE variants, inventory_truth, orders, order_revenue_units, purchase_orders, purchase_order_line_items, problem_center_tasks');
    } finally {
      await owner.destroy();
    }
    expect(await sample(1, 10000)).toBe(one);
    expect(await sample(50, 10000)).toBe(one);
    const page = await stockPage(token, { view: 'incoming' });
    expect(page.body.counts).toEqual({ all: 10000, needs: 5000, incoming: 500, low: 10000 });
    expect(page.body.rows).toHaveLength(50);
    // Rows sort by random ID, so check each row against whether that item was given a case.
    const withCase = new Set(ids.slice(0, 200));
    expect(page.body.rows.some((row: any) => withCase.has(row.variantId))).toBe(true);
    for (const row of page.body.rows) {
      expect(row.supply).toMatchObject({
        available: 2, needed: 5, onTheWay: 2, problemBin: { unverified: withCase.has(row.variantId) },
      });
    }
    // INV-04A on the same catalogue: the PO lines and the whole-shop Sourcing read.
    const growth = tokenFor(tenant, 'growth');
    await activate(tenant, 'growth');
    const [bigPo] = await withTenant(shop_id, trx => trx('purchase_orders').insert({ shop_id, supplier_id, status: 'ordered' }).returning('id'));
    await withTenant(shop_id, trx => trx('purchase_order_line_items').insert(ids.slice(0, 50).map(id => ({
      shop_id, po_id: bigPo.id, lasyncro_variant_id: id, description: 'Coat', quantity_ordered: 1, quantity_received: 0,
    }))));
    for (const [name, path, runs] of [['po_lines', `purchase-orders/${bigPo.id}/line-items`, 20], ['worklist', 'sourcing-worklist', 5]] as const) {
      const times: number[] = [];
      for (let i = 0; i < runs; i++) {
        const start = performance.now();
        const res = await request(app).get(`/api/v1/suppliers/${path}`).set('Authorization', `Bearer ${growth}`);
        times.push(performance.now() - start);
        expect(res.status).toBe(200);
      }
      console.info('INV04A_TIMING', name, 'slowest_ms', Math.round(Math.max(...times)));
    }
    // INV-04B: the forecast for the whole shop, filtered and sorted on the server.
    await stockPage(growth, { view: 'reorder' });
    for (const query of [{ view: 'needs' }, { view: 'reorder' }, { view: 'needs', sort: 'priority' }, { view: 'all', filter: 'critical', sort: 'soonest' }]) {
      const times: number[] = [];
      for (let i = 0; i < 8; i++) {
        const start = performance.now();
        const res = await stockPage(growth, query);
        times.push(performance.now() - start);
        expect(res.status).toBe(200);
        expect(res.body.rows.length).toBeLessThanOrEqual(50);
      }
      // Recorded, not gated: P4 is a p95 over 50 warm requests, measured below. Shared runners are too uneven for more.
      console.info('INV04B_TIMING', JSON.stringify(query), 'slowest_ms', Math.round(Math.max(...times)), 'target_ms', 800);
    }
    await withTenant(shop_id, async trx => {
      await trx('purchase_order_line_items').where({ po_id: bigPo.id }).del();
      await trx('purchase_orders').where({ id: bigPo.id }).del();
    });
    await activate(tenant, 'core');
    scaleToken = token;
    scale = { tenant, ids, productId: item.productId };
    console.info('INV03_P4', 'query count per page', one);
  }, 90000);

  // Separate the 100 timed requests from fixture setup and permanent P1–P3 checks.
  for (const search of ['', 'Coat']) {
    it(`P4: record warm ${search ? 'search' : 'list'} timing for the large catalogue`, async () => {
      expect(scaleToken).toBeDefined();
      const times: number[] = [];
      for (let i = 0; i < 50; i++) {
        const start = performance.now();
        const response = await stockPage(scaleToken, { view: 'needs', search });
        times.push(performance.now() - start);
        expect(response.status).toBe(200);
      }
      times.sort((a, b) => a - b);
      console.info('INV03_P4', search ? 'search' : 'list', 'route_p95_ms', Math.round(times[47]));
    }, 90000);
  }

  // P4 for Growth, on the same catalogue with sales, delivery times, arrived and part-received purchases.
  it('P4 (INV-04B): record warm Growth timings, 50 requests a path', async () => {
    expect(scale).toBeDefined();
    const { tenant, ids, productId } = scale;
    const shop_id = tenant.shopId;
    const growth = tokenFor(tenant, 'growth');
    await activate(tenant, 'growth');
    await withTenant(shop_id, async trx => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('suppliers').where({ shop_id }).update({ lead_time_days: 7 });
      const supplier_id = (await trx('suppliers').where({ shop_id }).first('id')).id;
      const at = new Date(Date.now() - 5 * 86_400_000);
      // Three sales for each of 3,000 items; the last 1,000 of them also have a purchase.
      for (let offset = 4000; offset < 7000; offset += 500) {
        const batch = ids.slice(offset, offset + 500).flatMap(id => [id, id, id]);
        const orders = batch.map(() => ({
          shop_id, lasyncro_order_id: crypto.randomUUID(), aggregate_version: 1, payment_state: 'paid',
          currency: 'USD', total_price: '100', subtotal_price: '100', total_tax: '0',
          order_created_at: at, order_updated_at: at, created_at: at, updated_at: at,
        }));
        await trx('orders').insert(orders);
        await trx('order_revenue_units').insert(orders.map((order, i) => ({
          lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: order.lasyncro_order_id,
          lasyncro_product_id: productId, lasyncro_variant_id: batch[i], title: 'Coat',
          quantity: 10, fulfilled_quantity: 10, unit_price: '10', line_total: '100', estimated_unit_cost: '5',
        })));
        await trx('order_fulfillment_status').insert(orders.map(order => ({
          lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: order.lasyncro_order_id,
          status: 'fulfilled', fulfilled_at: at, status_updated_at: at, created_at: at, updated_at: at,
        })));
      }
      for (const [status, from, received] of [['received', 4000, 5], ['shipped', 6000, 0], ['partially_received', 6500, 2]] as const) {
        const to = status === 'received' ? 7000 : from + 500;
        for (let offset = from; offset < to; offset += 500) {
          const batch = ids.slice(offset, offset + 500);
          const pos = await trx('purchase_orders').insert(batch.map(() => ({ shop_id, supplier_id, status }))).returning('id');
          await trx('purchase_order_line_items').insert(pos.map((po, i) => ({
            shop_id, po_id: po.id, lasyncro_variant_id: batch[i], description: 'Coat', quantity_ordered: 5, quantity_received: received,
          })));
        }
      }
    });
    const orderId = await shortOrder(tenant, { productId, variantId: ids[4500] } as Catalogue, 5);
    const stock = (query: Record<string, string>) => () => stockPage(growth, query);
    const paths: Array<[string, number, () => request.Test]> = [
      ['needs', 800, stock({ view: 'needs' })],
      ['search', 800, stock({ view: 'all', search: 'Coat' })],
      ['reorder', 800, stock({ view: 'reorder' })],
      ['needs by priority', 800, stock({ view: 'needs', sort: 'priority' })],
      ['critical, soonest first', 800, stock({ view: 'all', filter: 'critical', sort: 'soonest' })],
      ['panel', 300, () => panel(tenant, ids[6000], { token: growth })],
      ['order', 300, () => getOrderDetail(growth, orderId)],
    ];
    for (const [name, limit, send] of paths) {
      const warm = await send();
      expect([name, warm.status]).toEqual([name, 200]);
      if (['reorder', 'critical, soonest first'].includes(name)) expect(warm.body.rows).toHaveLength(50);
      const times: number[] = [];
      for (let i = 0; i < 50; i++) {
        const start = performance.now();
        const response = await send();
        times.push(performance.now() - start);
        expect(response.status).toBe(200);
      }
      times.sort((a, b) => a - b);
      console.info('INV04B_P4', JSON.stringify({ name, n: times.length, p50: Math.round(times[24]), p95: Math.round(times[47]), max: Math.round(times[49]), limit, withinLimit: times[47] <= limit }));
    }
  }, 300000);

  it('T17: the order and the panel return the same figures and action', async () => {
    const tenant = await createTenant('inv02-t17');
    await activate(tenant, 'starter');
    await addLocations(tenant);
    const p = await product(tenant);
    const supplierId = await seedSupplier(tenant.shopId, 'Supplier');
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
    const older = await seedOrder(tenant.shopId, [{ productId: p.productId, variantId: p.variantId, quantity: 6 }]);
    await setOrderCreated(tenant, older, '2026-09-01T00:00:00Z');
    const orderId = await shortOrder(tenant, p, 4);
    await seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'ordered', ordered: 2, expected: '2027-01-03' });
    await seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'draft', ordered: 3 });

    const token = tokenFor(tenant, 'starter');
    const onOrder = await itemOf(tenant, orderId, p.variantId, token);
    const inPanel = await panelItem(tenant, p.variantId, { token, orderId });
    for (const part of ['supply', 'nextStep', 'stockRecord', 'identity']) expect(inPanel[part]).toEqual(onOrder[part]);
    expect(inPanel.supply).toMatchObject({ available: 0, needed: 10, short: 10, onTheWay: 2, draft: 3, toOrder: 5 });
    expect(inPanel.nextStep.main).toEqual({ type: 'order', quantity: 5 });
    // Opened from Items, a PO or an alert there is no order: same figures, same action.
    const fromItems = await panelItem(tenant, p.variantId, { token });
    // INV-04B T28: only purchasing.sourcing, for an owner or admin, may compare suppliers.
    expect(fromItems).not.toHaveProperty('canChooseSupplier');
    expect(fromItems.supply).toEqual(onOrder.supply);
    expect(fromItems.nextStep.main).toEqual(onOrder.nextStep.main);
    // The waiting orders add up to Needed.
    expect(inPanel.waitingOrders.map((o: any) => [o.orderId, o.needed]).sort()).toEqual([[older, 6], [orderId, 4]].sort());
  });

  it('T17: an item that is low with no order waiting offers Order, after stock that is already coming', async () => {
    const tenant = await createTenant('inv02-low');
    const p = await product(tenant);
    await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 2 }]);
    expect((await panelItem(tenant, p.variantId)).nextStep).toEqual({ main: { type: 'order', quantity: null }, order: null, stillShort: 0, waiting: null });
    const poId = await seedPoLine(tenant.shopId, await seedSupplier(tenant.shopId, 'S'), p.variantId, { status: 'ordered', ordered: 5 });
    expect((await panelItem(tenant, p.variantId)).nextStep.main).toEqual({ type: 'on_the_way', poId });
    const plenty = await product(tenant);
    await setStock(tenant.shopId, plenty.variantId, [{ location: PICK_BIN, available: 4 }]);
    expect((await panelItem(tenant, plenty.variantId)).nextStep).toMatchObject({ main: null, order: null, waiting: null });
  });

  it('T18: an operator gets no PO, supplier, cost or draft field, and Problem Bin only with access', async () => {
    const tenant = await createTenant('inv02-t18');
    await activate(tenant, 'core');
    await addLocations(tenant);
    const p = await product(tenant);
    const supplierId = await seedSupplier(tenant.shopId, 'Hidden supplier');
    const poId = await seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'ordered', ordered: 2 });
    await seedPoLine(tenant.shopId, supplierId, p.variantId, { status: 'draft', ordered: 3 });
    await shortOrder(tenant, p, 9);
    const operator = await addOperator(tenant);
    const token = tokenFor(tenant, 'core', ['operator'], operator);

    const res = await panel(tenant, p.variantId, { token });
    expect(res.status).toBe(200);
    expect(res.body.item.supply).toMatchObject({ needed: 9, short: 9, onTheWay: 2 });
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(poId);
    expect(text).not.toContain('Hidden supplier');
    expect(keysOf(res.body).filter((k) => /cost|price|supplier|draft|planned|toOrder|poId|poNumber|problemBin|countBins/i.test(k))).toEqual([]);
    const list = await stockPage(token, { view: 'incoming' });
    expect(list.status).toBe(200);
    expect(list.body.rows[0].supply).toEqual(res.body.item.supply);
    expect(keysOf(list.body).filter(k => /cost|price|supplier|draft|planned|toOrder|poId|poNumber|problemBin|countBins/i.test(k))).toEqual([]);
    expect(res.body.item.stockRecord).toBeNull();
    expect(res.body.item.nextStep).toMatchObject({ main: null, order: null });

    await withTenant(tenant.shopId, (trx) => trx('problem_center_access_grants')
      .insert({ shop_id: tenant.shopId, user_id: operator, granted_by: tenant.userId }));
    expect((await panelItem(tenant, p.variantId, { token })).supply).toHaveProperty('problemBin');
  });

  it.each(['starter', 'core', 'growth', 'scale'] as const)('T20: premium fields on %s', async (tier) => {
    const tenant = await createTenant(`inv02-t20-${tier}`);
    await activate(tenant, tier);
    const p = await product(tenant);
    await shortOrder(tenant, p, 5);
    await seedReorderRequest(tenant.shopId, await seedSupplier(tenant.shopId, 'S'), p.variantId, 2);
    const res = await panel(tenant, p.variantId, { token: tokenFor(tenant, tier) });
    expect(res.status).toBe(200);
    const premium = keysOf(res.body).filter((k) => /planned|forecast|velocity|daysLeft|suggested|reorderPoint|purchasingEvidence|pendingQueue|supplierOption/i.test(k));
    expect(premium).toEqual(tier === 'growth' || tier === 'scale' ? ['planned'] : []);
    const list = await stockPage(tokenFor(tenant, tier));
    expect(list.status).toBe(200);
    expect(list.body.rows[0].supply).toEqual(res.body.item.supply);
  });

  describe('Release D, D6: stock is unknown until the opening count reaches it', () => {
    async function opening(label: string, settings: object = {}) {
      const tenant = await createTenant(label);
      await activate(tenant, 'starter');
      await addLocations(tenant);
      await withTenant(tenant.shopId, (trx) => trx('shop_wms_settings').insert({
        shop_id: tenant.shopId, bootstrap_model: 'reconcile_opening_expectation_v2', ...settings,
      }).onConflict('shop_id').merge());
      return { tenant, p: await product(tenant) };
    }
    /** One opening task for each bin; a bin outside the list has none. */
    const openingTasks = (tenant: Tenant, bins: Record<string, string>) => withTenant(tenant.shopId, async (trx) => {
      const { warehouse_id } = await trx('warehouses').where({ shop_id: tenant.shopId }).first('warehouse_id');
      for (const [scope_location_code, status] of Object.entries(bins)) {
        await trx('inventory_recount_tasks').insert({
          shop_id: tenant.shopId, warehouse_id, purpose: 'opening_inventory', scope: 'location', scope_location_code, status, label: `Opening ${scope_location_code}`,
        });
      }
    });

    it('before the count: unknown, not zero; Count comes first and Order stays possible, on every screen', async () => {
      const { tenant, p } = await opening('d6-before');
      const orderId = await shortOrder(tenant, p, 5);
      const item = await panelItem(tenant, p.variantId);
      expect(item.supply.uncounted).toBe(true);
      expect(item.stockRecord).toEqual({ type: 'opening_count', warning: false });
      expect(item.nextStep).toMatchObject({ main: { type: 'opening_count' }, order: { quantity: null }, stillShort: null });
      expect(item.supply).not.toHaveProperty('toOrder');
      expect(item).not.toHaveProperty('countBins');
      const onOrder = await itemOf(tenant, orderId, p.variantId);
      expect([onOrder.supply, onOrder.nextStep]).toEqual([item.supply, item.nextStep]);
      const [row] = (await stockPage(tenant.token)).body.rows;
      expect([row.supply, row.nextStep]).toEqual([item.supply, item.nextStep]);
    });

    it('an operator sees that it is not counted, and gets no owner action', async () => {
      const { tenant, p } = await opening('d6-operator');
      await shortOrder(tenant, p, 5);
      const operatorId = await addOperator(tenant);
      const item = await panelItem(tenant, p.variantId, { token: tokenFor(tenant, 'starter', ['operator'], operatorId) });
      expect(item.supply.uncounted).toBe(true);
      expect(item).toMatchObject({ stockRecord: null, nextStep: { main: null, order: null } });
    });

    it('no order waits: Count first, and buying stays possible without a quantity', async () => {
      const { tenant, p } = await opening('d6-idle');
      expect((await panelItem(tenant, p.variantId)).nextStep).toMatchObject({ main: { type: 'opening_count' }, order: { quantity: null } });
    });

    it.each([['before the count', {}, true], ['once the count was sent to Shopify', { opening_inventory_shopify_synced_at: new Date() }, false]] as const)(
      '%s, supplier advice and stock alerts follow the same rule', async (_name, settings, unknown) => {
        const { tenant, p } = await opening('d6-sources', settings);
        await activate(tenant, 'growth');
        await shortOrder(tenant, p, 5);
        const get = async (path: string) => {
          const res = await request(app).get(`/api/v1/suppliers/${path}`).set('Authorization', `Bearer ${tokenFor(tenant, 'growth')}`);
          expect([res.status, res.body.error]).toEqual([200, undefined]);
          return res.body;
        };
        const missing = unknown ? null : 5;
        expect(await get(`sourcing-recommendations/${p.variantId}`)).toMatchObject({
          open_demand: 5, queue_qty: missing, shortfall: missing, short_now: missing, still_to_source: missing, unplanned: missing, suggested_reorder_qty: null });
        expect((await get('sourcing-worklist')).items).toEqual([expect.objectContaining({
          open_demand: 5, short_now: missing, still_to_source: missing, unplanned: missing })]);
        const [alert] = await withTenant(tenant.shopId, (trx) => evaluateStockProtectionForShop(trx, tenant.shopId, [p.variantId]));
        expect(alert).toMatchObject({ treatment: unknown ? 'none' : 'reorder_now', suggested_reorder_qty: null });
      });

    // The forecast plans only items with a stock record, so an uncounted item gets none.
    it('no quantity and no days left come from uncounted stock: item, list, supplier advice and phone demand', async () => {
      const { tenant, p } = await opening('d6-forecast');
      await activate(tenant, 'growth');
      const token = tokenFor(tenant, 'growth');
      for (let i = 0; i < 3; i++) {
        const sold = await seedOrder(tenant.shopId, [{ productId: p.productId, variantId: p.variantId, quantity: 10, fulfilled: 10 }]);
        await withTenant(tenant.shopId, async (trx) => {
          await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
          await trx('order_fulfillment_status').where({ lasyncro_order_id: sold })
            .update({ status: 'fulfilled', fulfilled_at: new Date(Date.now() - 5 * 86_400_000) });
        });
      }
      await shortOrder(tenant, p, 5);
      const get = async (path: string) => {
        const res = await request(app).get(`/api/v1/${path}`).set('Authorization', `Bearer ${token}`);
        expect([res.status, res.body.error]).toEqual([200, undefined]);
        return res.body;
      };
      const item = await panelItem(tenant, p.variantId, { token });
      expect(item.supply.uncounted).toBe(true);
      expect(item).not.toHaveProperty('forecast');
      expect((await stockPage(token)).body.rows[0]).not.toHaveProperty('forecast');
      expect((await stockPage(token, { view: 'reorder' })).body.rows).toEqual([]);

      expect(await get(`suppliers/sourcing-recommendations/${p.variantId}`))
        .toMatchObject({ suggested_reorder_qty: null, planning_context: null });
      expect((await get('suppliers/sourcing-worklist')).items[0]).toMatchObject({ suggested_reorder_qty: null, days_of_stock_remaining: null });

      const demand = await get('modules/demand');
      expect(demand.variants).toEqual([]);
      expect(demand.summary).toMatchObject({ critical_reorder_count: 0, stockout_count: 0 });
    });

    it('a recorded zero is a real zero, and a counted item is not affected by the others', async () => {
      const { tenant, p } = await opening('d6-zero');
      const other = await product(tenant);
      await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 0 }]);
      await shortOrder(tenant, p, 5);
      const item = await panelItem(tenant, p.variantId);
      expect(item.supply).toMatchObject({ available: 0, short: 5 });
      expect(item.supply).not.toHaveProperty('uncounted');
      expect(item.nextStep.main).toEqual({ type: 'order', quantity: 5 });
      expect((await panelItem(tenant, other.variantId)).supply.uncounted).toBe(true);
    });

    it('stays unknown while any bin is open or has no opening task', async () => {
      const { tenant, p } = await opening('d6-partly');
      await openingTasks(tenant, { [PICK_BIN]: 'committed' });
      expect((await panelItem(tenant, p.variantId)).supply.uncounted).toBe(true);
      await openingTasks(tenant, { [PICK_BIN_2]: 'dispatched' });
      expect((await panelItem(tenant, p.variantId)).supply.uncounted).toBe(true);
    });

    it.each([
      ['every bin is counted', {}, true],
      ['the count was sent to Shopify', { opening_inventory_shopify_synced_at: new Date() }, false],
      ['the shop never had an opening count', { bootstrap_model: 'legacy_opening_balance_v1' }, false],
    ] as const)('once %s, no record means none was found: Order comes first again', async (_name, settings, counted) => {
      const { tenant, p } = await opening('d6-after', settings);
      if (counted) await openingTasks(tenant, { [PICK_BIN]: 'committed', [PICK_BIN_2]: 'committed' });
      await shortOrder(tenant, p, 5);
      const item = await panelItem(tenant, p.variantId);
      expect(item.supply).not.toHaveProperty('uncounted');
      expect(item.stockRecord).toEqual({ type: 'count_in_bin', warning: false });
      expect(item.nextStep).toMatchObject({ main: { type: 'order', quantity: 5 }, order: null });
    });
  });

  describe('T19: an item with no recorded stock', () => {
    async function unrecorded(label: string) {
      const tenant = await createTenant(label);
      await activate(tenant, 'starter');
      await addLocations(tenant);
      await withTenant(tenant.shopId, (trx) => trx('shop_wms_settings').insert({
        shop_id: tenant.shopId, bootstrap_model: 'legacy_opening_balance_v1', problem_bin_location: PROBLEM_BIN,
        opening_inventory_shopify_synced_at: new Date(),
      }).onConflict('shop_id').merge());
      const p = await product(tenant);
      const countIn = (location_code: string) => request(app).post('/api/v1/wms/recount-tasks')
        .set('Authorization', `Bearer ${tenant.token}`).send({ scope: 'location', location_code, discovered_variant_ids: [p.variantId] });
      return { tenant, p, countIn };
    }

    it('is counted in the chosen bin, and the difference still needs the existing proof', async () => {
      const { tenant, p, countIn } = await unrecorded('inv02-t19');
      const orderId = await shortOrder(tenant, p, 5);
      const before = await panelItem(tenant, p.variantId);
      expect(before.stockRecord).toEqual({ type: 'count_in_bin', warning: false });
      expect((await itemOf(tenant, orderId, p.variantId)).stockRecord).toEqual(before.stockRecord);
      // Ordering stays the main step: a possible count never comes first.
      expect(before.nextStep.main).toEqual({ type: 'order', quantity: 5 });
      expect(before.countBins).toEqual(expect.arrayContaining([PICK_BIN, PICK_BIN_2]));
      for (const held of [PROBLEM_BIN, QUARANTINE_BIN]) expect(before.countBins).not.toContain(held);

      const created = await countIn(PICK_BIN);
      expect([created.status, created.body.error]).toEqual([201, undefined]);
      const taskId = created.body.task.recount_task_id;
      const [line, ...others] = await withTenant(tenant.shopId, (trx) => trx('inventory_recount_lines').where({ recount_task_id: taskId }));
      expect(others).toEqual([]);
      expect(line).toMatchObject({ lasyncro_variant_id: p.variantId, location_code: PICK_BIN, expected_quantity: 0 });
      const after = await panelItem(tenant, p.variantId);
      expect(after.stockRecord).toMatchObject({ type: 'open_count', countTaskId: taskId });
      expect(after).not.toHaveProperty('countBins');

      const send = (path: string, body: object = {}) => request(app).post(`/api/v1/wms/recount-tasks/${taskId}${path}`)
        .set('Authorization', `Bearer ${tenant.token}`).send(body);
      const operation = async () => ({ operation_id: crypto.randomUUID(), claim_generation: (await withTenant(tenant.shopId, (trx) =>
        trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first('claim_generation'))).claim_generation });
      expect((await send('/claim', { operation_id: crypto.randomUUID(), claim_generation: null })).status).toBe(200);
      expect((await send(`/lines/${line.recount_line_id}/count`, { counted_quantity: 3, count_method: 'bin_quantity', ...await operation() })).status).toBe(200);
      expect((await send('/close', await operation())).status).toBe(200);
      const refused = await send(`/lines/${line.recount_line_id}/review`, { decision: 'accept', variance_reason: 'count_error' });
      expect([refused.status, refused.body.code]).toEqual([409, 'RECOUNT_AGGREGATE_UNVERIFIED']);
      expect((await panelItem(tenant, p.variantId)).supply).toMatchObject({ available: 0, short: 5 });
    });

    it('the count is of the whole bin: a count of this item alone is refused', async () => {
      const { tenant, p, countIn } = await unrecorded('inv02-t19-bin');
      const neighbour = await product(tenant);
      await setStock(tenant.shopId, neighbour.variantId, [{ location: PICK_BIN, available: 6 }]);
      const alone = await request(app).post('/api/v1/wms/recount-tasks').set('Authorization', `Bearer ${tenant.token}`)
        .send({ scope: 'variant_set', variant_ids: [p.variantId] });
      expect(alone.status).not.toBe(201);
      const created = await countIn(PICK_BIN);
      expect(created.status).toBe(201);
      const lines = await withTenant(tenant.shopId, (trx) => trx('inventory_recount_lines')
        .where({ recount_task_id: created.body.task.recount_task_id }).pluck('lasyncro_variant_id'));
      expect(lines.sort()).toEqual([p.variantId, neighbour.variantId].sort());
    });

    it('each refusal carries its own code', async () => {
      const { tenant, p, countIn } = await unrecorded('inv02-t19-refuse');
      const refusal = async (bin: string) => { const r = await countIn(bin); return [r.status, r.body.code]; };
      expect(await refusal(PROBLEM_BIN)).toEqual([409, 'RECOUNT_LOCATION_PROTECTED']);
      expect(await refusal('NO-SUCH-BIN')).toEqual([409, 'RECOUNT_LOCATION_INELIGIBLE']);
      await seedUnit(tenant, p.variantId, await seedSupplier(tenant.shopId, 'S'));
      expect(await refusal(PICK_BIN)).toEqual([409, 'RECOUNT_DISCOVERED_VARIANT_LABELLED']);
      const other = await createTenant('inv02-t19-other');
      const foreign = await product(other);
      const unknown = await request(app).post('/api/v1/wms/recount-tasks').set('Authorization', `Bearer ${tenant.token}`)
        .send({ scope: 'location', location_code: PICK_BIN, discovered_variant_ids: [foreign.variantId] });
      expect([unknown.status, unknown.body.code]).toEqual([400, 'RECOUNT_DISCOVERED_VARIANT_UNKNOWN']);
      expect(await withTenant(tenant.shopId, (trx) => trx('inventory_recount_tasks').where({ shop_id: tenant.shopId }))).toEqual([]);
    });

    it('a bin where this item is reserved says so', async () => {
      const { tenant, p, countIn } = await unrecorded('inv02-t19-custody');
      await withTenant(tenant.shopId, async (trx) => {
        await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
        await trx('inventory_truth').insert({ shop_id: tenant.shopId, lasyncro_variant_id: p.variantId, location_code: PICK_BIN,
          on_hand_quantity: 0, available_quantity: 0, reserved_quantity: 1, committed_quantity: 0, last_evaluated_at: now });
      });
      const r = await countIn(PICK_BIN);
      expect([r.status, r.body.code]).toEqual([409, 'RECOUNT_DISCOVERED_VARIANT_CUSTODY']);
    });
  });

  it("another shop's item, and an id that is no item, are not found; reading changes nothing", async () => {
    const tenant = await createTenant('inv02-tenant');
    const other = await createTenant('inv02-tenant-other');
    const p = await product(tenant);
    await shortOrder(tenant, p, 2);
    expect((await panel(other, p.variantId)).status).toBe(404);
    expect((await panel(tenant, 'not-an-id')).status).toBe(404);
    const rows = () => withTenant(tenant.shopId, async (trx) => Promise.all(['inventory_truth', 'inventory_movements', 'inventory_recount_tasks',
      'purchase_orders', 'alerts', 'domain_events'].map((table) => trx(table).where({ shop_id: tenant.shopId }).select('*'))));
    const before = await rows();
    await panelItem(tenant, p.variantId);
    expect(await rows()).toEqual(before);
  });

  it.each(['starter', 'core', 'growth', 'scale'] as const)('a low item has an alert this plan can open: %s', async (tier) => {
    const tenant = await createTenant(`inv02-alert-${tier}`);
    await activate(tenant, tier);
    const low = await product(tenant);
    const plenty = await product(tenant);
    await setStock(tenant.shopId, low.variantId, [{ location: PICK_BIN, available: 2 }]);
    await setStock(tenant.shopId, plenty.variantId, [{ location: PICK_BIN, available: 40 }]);
    await withTenant(tenant.shopId, (trx) => trx('alerts').insert([low, plenty].map(({ variantId }) => ({
      shop_id: tenant.shopId, alert_key: `stock_protection:${variantId}`, source: 'stock_protection', alert_type: 'stock_protection',
      severity: 'warning', title: 'Reorder now', message: 'm', entity_type: 'variant', entity_id: variantId, treatment: 'reorder_now',
      is_active: true, category: 'stock_reorder', audience: 'all',
    }))));
    const res = await request(app).get('/api/v1/alerts').set('Authorization', `Bearer ${tokenFor(tenant, tier)}`);
    const alertOf = (variantId: string) => res.body.data.find((a: any) => a.entity_id === variantId);
    if (tier === 'growth' || tier === 'scale') {
      expect(alertOf(low.variantId)).toMatchObject({ title: 'Reorder now', action: expect.any(Object) });
      expect(alertOf(low.variantId)).not.toHaveProperty('itemAction');
      return;
    }
    expect(alertOf(low.variantId)).toMatchObject({
      action: null, title: 'Low on stock', message: '2 available.',
      itemAction: { route: `/inventory/items?variant=${low.variantId}`, label: 'Open item' },
    });
    expect(alertOf(plenty.variantId)).not.toHaveProperty('itemAction');
  });

  describe('the scheduled low-stock alert', () => {
    const lowAlert = (tenant: Tenant) => withTenant(tenant.shopId, (trx) => trx('alerts')
      .where({ shop_id: tenant.shopId, alert_type: 'low_stock_reorder' }).select('*'));
    const inbox = async (tenant: Tenant, tier: any, query: object = {}) => (await request(app).get('/api/v1/alerts').query(query)
      .set('Authorization', `Bearer ${tokenFor(tenant, tier)}`)).body.data as any[];

    it.each(['starter', 'core'] as const)('%s: one alert for all low items, kept as one across runs, closed when restocked', async (tier) => {
      const tenant = await createTenant(`inv02-low-${tier}`);
      await activate(tenant, tier);
      const [two, none, plenty] = [await product(tenant), await product(tenant), await product(tenant)];
      await product(tenant); // never received: not low, it has no recorded stock
      await setStock(tenant.shopId, two.variantId, [{ location: PICK_BIN, available: 2 }]);
      await setStock(tenant.shopId, none.variantId, [{ location: PICK_BIN, available: 0 }]);
      await setStock(tenant.shopId, plenty.variantId, [{ location: PICK_BIN, available: 40 }]);
      await aggregateAlertsForShop(tenant.shopId);
      const [first, ...extra] = await lowAlert(tenant);
      expect(extra).toEqual([]);
      expect(first).toMatchObject({ is_active: true, severity: 'critical', title: '2 items low on stock', entity_type: 'shop', entity_id: null });

      // Stock Protection flags the same items: the merchant still sees them once.
      await withTenant(tenant.shopId, (trx) => trx('alerts').insert([two, plenty].map(({ variantId }) => ({
        shop_id: tenant.shopId, alert_key: `stock_protection:${variantId}`, source: 'stock_protection', alert_type: 'stock_protection',
        severity: 'warning', title: 'Reorder needed', message: 'm', entity_type: 'variant', entity_id: variantId, treatment: 'reorder_now',
        is_active: true, category: 'stock_reorder', audience: 'all',
      }))).onConflict(['shop_id', 'alert_key']).merge());
      const shown = await inbox(tenant, tier);
      expect(shown.filter((a) => a.alert_type === 'low_stock_reorder').map((a) => a.action))
        .toEqual([{ route: '/inventory/items?filter=low-stock', label: 'See low stock' }]);
      expect(shown.filter((a) => a.entity_id === two.variantId)).toEqual([]);
      expect(shown.find((a) => a.entity_id === plenty.variantId)).toMatchObject({ action: null, title: 'Reorder needed' });

      // A second run refreshes the same row and keeps a snooze.
      const until = new Date(Date.now() + 3_600_000);
      await withTenant(tenant.shopId, (trx) => trx('alerts').where({ id: first.id }).update({ snoozed_until: until }));
      await setStock(tenant.shopId, none.variantId, [{ location: PICK_BIN, available: 9 }]);
      await aggregateAlertsForShop(tenant.shopId);
      const [again, ...more] = await lowAlert(tenant);
      expect(more).toEqual([]);
      expect(again).toMatchObject({ id: first.id, is_active: true, severity: 'warning', snoozed_until: until,
        message: '2 available.', entity_type: 'variant', entity_id: two.variantId });
      expect(again.title).toBe('Low stock: Wool sweater, M');
      expect((await inbox(tenant, tier)).filter((a) => a.entity_id === two.variantId)).toEqual([]);
      expect((await inbox(tenant, tier, { status: 'snoozed' })).map((a) => a.action))
        .toEqual([{ route: `/inventory/items?variant=${two.variantId}`, label: 'Open item' }]);

      await setStock(tenant.shopId, two.variantId, [{ location: PICK_BIN, available: 9 }]);
      await aggregateAlertsForShop(tenant.shopId);
      expect(await lowAlert(tenant)).toEqual([expect.objectContaining({ id: first.id, is_active: false })]);
    });

    it.each(['growth', 'scale'] as const)('%s keeps Stock Protection only; an upgrade closes the low-stock alert', async (tier) => {
      const tenant = await createTenant(`inv02-low-${tier}`);
      const p = await product(tenant);
      await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 1 }]);
      await activate(tenant, tier);
      await aggregateAlertsForShop(tenant.shopId);
      expect((await lowAlert(tenant)).filter((a: any) => a.is_active)).toEqual([]);
      await withTenant(tenant.shopId, (trx) => trx('alerts').insert({ shop_id: tenant.shopId, alert_key: `inventory:shop-${tenant.shopId}:low_stock`,
        source: 'snapshot', alert_type: 'low_stock_reorder', severity: 'warning', title: 'x is low on stock', message: 'm', entity_type: 'shop',
        is_active: true, category: 'stock_reorder', audience: 'owner' }));
      await aggregateAlertsForShop(tenant.shopId);
      expect(await lowAlert(tenant)).toEqual([expect.objectContaining({ is_active: false })]);
    });

    it('is not sent to operators, who cannot open Items', async () => {
      const tenant = await createTenant('inv02-low-operator');
      await activate(tenant, 'core');
      const p = await product(tenant);
      await setStock(tenant.shopId, p.variantId, [{ location: PICK_BIN, available: 1 }]);
      await aggregateAlertsForShop(tenant.shopId);
      const operatorId = await addOperator(tenant);
      const typesFor = async (token: string) => (await request(app).get('/api/v1/alerts')
        .set('Authorization', `Bearer ${token}`)).body.data.map((a: any) => a.alert_type);
      expect(await typesFor(tenant.token)).toContain('low_stock_reorder');
      expect(await typesFor(tokenFor(tenant, 'core', ['operator'], operatorId))).not.toContain('low_stock_reorder');
    });
  });
});

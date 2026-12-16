// RECOUNT-CTA-33b
//
// CONTRACT-RECOUNT-LOCATIONS-01
// One explicit multi-location request creates one blind recount task containing
// only lines belonging to the selected locations.
//
// CONTRACT-RECOUNT-LOCATIONS-02
// Empty, malformed, or duplicate location_codes are rejected before mutation.

import request from 'supertest';
import crypto from 'crypto';
import { createApp } from 'api-src/bootstrap/express';
import db, {
  withTenant,
  systemTransaction,
  setTenantContext,
} from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueTestToken } from '../../unit/helpers/auth';

const app = createApp();

type Fixture = {
  shopId: number;
  userId: number;
  warehouseId: string;
  token: string;
};

async function createFixture(): Promise<Fixture> {
  const unique = crypto.randomBytes(6).toString('hex');

  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `recount-locations-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });

  const userId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users')
      .insert({
        shop_id: shopId,
        email: `recount-locations+${unique}@test.example`,
        password_hash: 'not_a_real_hash',
        first_name: 'Owner',
        role: 'owner',
      })
      .returning('id');

    return row.id as number;
  });

  await withTenant(shopId, async (trx) => {
    await trx('shop_memberships').insert({
      shop_id: shopId,
      user_id: userId,
      role: 'owner',
    });

    await trx('user_lifecycle_snapshot').insert({
      shop_id: shopId,
      user_id: userId,
      phase: 'FT2',
      since: new Date(),
      last_event_id: crypto.randomUUID(),
    });

    await trx('shop_subscriptions').insert({
      shop_id: shopId,
      tier: 'core',
      allow_overage: true,
      billing_provider: 'stripe',
      stripe_customer_id: null,
    });

    await trx('shop_wms_settings').insert({
      shop_id: shopId,
      bootstrap_model: 'legacy_opening_balance_v1',
    });
  });

  const warehouseId = crypto.randomUUID();
  const rootCode = `WH-${shopId}-ROOT`;

  await withTenant(shopId, async (trx) => {
    await trx('warehouses').insert({
      warehouse_id: warehouseId,
      shop_id: shopId,
      name: 'Main warehouse',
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
        location_code: 'A-1',
        type: 'bin',
        parent_location_code: rootCode,
        active: true,
        zone_type: 'pick',
      },
      {
        shop_id: shopId,
        warehouse_id: warehouseId,
        location_code: 'A-2',
        type: 'bin',
        parent_location_code: rootCode,
        active: true,
        zone_type: 'pick',
      },
      {
        shop_id: shopId,
        warehouse_id: warehouseId,
        location_code: 'A-3',
        type: 'bin',
        parent_location_code: rootCode,
        active: true,
        zone_type: 'pick',
      },
    ]);
  });

  const productId = crypto.randomUUID();
  const variants = [
    { id: crypto.randomUUID(), code: 'A-1', qty: 5 },
    { id: crypto.randomUUID(), code: 'A-2', qty: 7 },
    { id: crypto.randomUUID(), code: 'A-3', qty: 11 },
  ];

  await withTenant(shopId, async (trx) => {
    await trx('products').insert({
      lasyncro_product_id: productId,
      shop_id: shopId,
      title: 'Recount fixture product',
      status: 'active',
      product_type: 'physical',
    });

    await trx('variants').insert(
      variants.map((variant, index) => ({
        lasyncro_variant_id: variant.id,
        lasyncro_product_id: productId,
        shop_id: shopId,
        sku: `RECOUNT-${unique}-${index + 1}`,
        title: `Variant ${index + 1}`,
        unit_cost: '1.00',
        status: 'active',
      }))
    );

    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);

    await trx('inventory_truth').insert(
      variants.map((variant) => ({
        shop_id: shopId,
        lasyncro_variant_id: variant.id,
        location_code: variant.code,
        on_hand_quantity: variant.qty,
        reserved_quantity: 0,
        committed_quantity: 0,
        available_quantity: variant.qty,
        last_evaluated_at: new Date(),
      }))
    );
  });

  return {
    shopId,
    userId,
    warehouseId,
    token: issueTestToken({ userId, shopId, tier: 'core' }),
  };
}

describe('RECOUNT-CTA-33b multi-location recount creation', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await createFixture();
  });

  it('CONTRACT-RECOUNT-LOCATIONS-01: creates one task containing only selected bins', async () => {
    const response = await request(app)
      .post('/api/v1/wms/recount-tasks')
      .set('Authorization', `Bearer ${fixture.token}`)
      .send({
        scope: 'locations',
        location_codes: ['A-1', 'A-2'],
      });

    expect(response.status).toBe(201);
    expect(response.body?.task?.recount_task_id).toEqual(expect.any(String));
    expect(response.body?.task?.line_count).toBe(2);

    const taskId = response.body.task.recount_task_id as string;

    const task = await withTenant(fixture.shopId, (trx) =>
      trx('inventory_recount_tasks')
        .where({
          shop_id: fixture.shopId,
          recount_task_id: taskId,
        })
        .first('scope', 'warehouse_id', 'blind')
    );

    expect(task.scope).toBe('locations');
    expect(task.warehouse_id).toBe(fixture.warehouseId);
    expect(task.blind).toBe(true);

    const lines = await withTenant(fixture.shopId, (trx) =>
      trx('inventory_recount_lines')
        .where({
          shop_id: fixture.shopId,
          recount_task_id: taskId,
        })
        .orderBy('location_code', 'asc')
        .select('location_code')
    );

    expect(lines.map((line) => line.location_code)).toEqual(['A-1', 'A-2']);
    expect(lines.some((line) => line.location_code === 'A-3')).toBe(false);
  });

  it.each([
    ['empty', []],
    ['duplicate', ['A-1', 'A-1']],
    ['blank', ['A-1', '   ']],
  ])(
    'CONTRACT-RECOUNT-LOCATIONS-02: rejects %s location_codes before mutation',
    async (_caseName, locationCodes) => {
      const before = await withTenant(fixture.shopId, async (trx) => {
        const [{ count }] = await trx('inventory_recount_tasks')
          .where({ shop_id: fixture.shopId })
          .count<{ count: string }[]>('* as count');
        return Number(count);
      });

      const response = await request(app)
        .post('/api/v1/wms/recount-tasks')
        .set('Authorization', `Bearer ${fixture.token}`)
        .send({
          scope: 'locations',
          location_codes: locationCodes,
        });

      expect(response.status).toBe(400);

      const after = await withTenant(fixture.shopId, async (trx) => {
        const [{ count }] = await trx('inventory_recount_tasks')
          .where({ shop_id: fixture.shopId })
          .count<{ count: string }[]>('* as count');
        return Number(count);
      });

      expect(after).toBe(before);
    }
  );
});


it('MI-03A: suggested bins respect stock and warehouse eligibility', async () => {
  const { previewSuggestedBins, selectSuggestedLines } =
    await import('api-src/services/wms/inventoryRecount.service');

  const f = await createFixture();

  await withTenant(f.shopId, async (trx) => {
    const rows = await trx('inventory_truth')
      .where({ shop_id: f.shopId })
      .whereIn('location_code', ['A-1', 'A-2', 'A-3']);

    const variantAt = (code: string) =>
      rows.find(row => row.location_code === code)!.lasyncro_variant_id;

    const root = `WH-${f.shopId}-ROOT`;
    const otherWarehouse = crypto.randomUUID();
    const otherRoot = `WH-${f.shopId}-SECOND-ROOT`;

    await trx('warehouses').insert({
      warehouse_id: otherWarehouse,
      shop_id: f.shopId,
      name: 'Second warehouse',
      root_location_code: otherRoot,
      is_default: false,
      active: true,
    });

    await trx('warehouse_locations').insert({
      shop_id: f.shopId,
      warehouse_id: otherWarehouse,
      location_code: otherRoot,
      type: 'warehouse',
      parent_location_code: null,
      active: true,
      zone_type: null,
    });

    await trx('warehouse_locations').insert(
      [
        ['A-4', f.warehouseId, root, true],
        ['A-5', f.warehouseId, root, false],
        ['B-1', otherWarehouse, otherRoot, true],
      ].map(([code, warehouse, parent, active]) => ({
        shop_id: f.shopId,
        warehouse_id: warehouse,
        location_code: code,
        type: 'bin',
        parent_location_code: parent,
        active,
        zone_type: 'pick',
      }))
    );

    await trx('inventory_movements').insert(
      ['A-1', 'A-2'].map(code => ({
        lasyncro_inventory_movement_id: crypto.randomUUID(),
        shop_id: f.shopId,
        lasyncro_variant_id: variantAt(code),
        movement_type: 'sale',
        quantity_delta: -1,
        location_code: root,
        reference_type: 'order_revenue_unit',
        reference_id: crypto.randomUUID(),
        platform: null,
        triggered_by: 'reconciliation_unlocated',
        occurred_at: new Date(),
      }))
    );

    await trx.raw(
      `SET LOCAL "synchroflow.projection" = 'true'`
    );

    await trx('inventory_truth')
      .where({
        shop_id: f.shopId,
        location_code: 'A-1',
        lasyncro_variant_id: variantAt('A-1'),
      })
      .update({
        on_hand_quantity: 0,
        available_quantity: 0,
      });

    await trx('inventory_truth').insert(
      [
        { code: 'A-4', qty: -2 },
        { code: 'A-5', qty: 3 },
        { code: 'B-1', qty: 4 },
      ].map(({ code, qty }) => ({
        shop_id: f.shopId,
        lasyncro_variant_id: variantAt('A-3'),
        location_code: code,
        on_hand_quantity: qty,
        reserved_quantity: 0,
        committed_quantity: 0,
        available_quantity: qty,
        last_evaluated_at: new Date(),
      }))
    );
  });

  const result = await withTenant(f.shopId, async (trx) => {
    const preview = await previewSuggestedBins(
      trx, f.shopId, f.warehouseId
    );

    const lines = await selectSuggestedLines(
      trx, f.shopId, f.warehouseId
    );

    return {
      preview: preview.map(row =>
        `${row.location_code}:${row.reason}`
      ).sort(),
      lines: lines.map(row => row.location_code).sort(),
    };
  });

  expect(result).toEqual({
    preview: [
      'A-2:unlocated_sale',
      'A-3:dormant',
      'A-4:negative_on_hand',
    ],
    lines: ['A-2', 'A-3', 'A-4'],
  });
});

// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 4 — an addressable rack level is a
// real Count destination: selectable by exact code, counted and closed at that
// identity; its rack host keeps its own exact record (no merged lines).
it('MI-D17 Count: a rack level is created, counted and closed at its exact identity', async () => {
  const f = await createFixture();
  const variantId = crypto.randomUUID();
  await withTenant(f.shopId, async (trx) => {
    const root = await trx('warehouses').where({ shop_id: f.shopId, warehouse_id: f.warehouseId }).first('root_location_code');
    await trx('warehouse_locations').insert([
      { shop_id: f.shopId, warehouse_id: f.warehouseId, location_code: 'RK-1', type: 'bin', parent_location_code: root.root_location_code,
        active: true, zone_type: 'pick', rack_levels: 3, position_x: 2, position_y: 2 },
    ]);
    await trx('warehouse_locations').insert({ shop_id: f.shopId, warehouse_id: f.warehouseId, location_code: 'RK-1-B-01',
      type: 'bin', parent_location_code: 'RK-1', active: true, zone_type: 'pick', rack_level: 2 });
    const product = await trx('products').where({ shop_id: f.shopId }).first('lasyncro_product_id');
    await trx('variants').insert({ lasyncro_variant_id: variantId, lasyncro_product_id: product.lasyncro_product_id, shop_id: f.shopId,
      sku: `LVL-${variantId.slice(0, 8)}`, title: 'Level variant', unit_cost: '1.00', status: 'active' });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_truth').insert({ shop_id: f.shopId, lasyncro_variant_id: variantId, location_code: 'RK-1-B-01',
      on_hand_quantity: 4, reserved_quantity: 0, committed_quantity: 0, available_quantity: 4, last_evaluated_at: new Date() });
  });
  const auth = { Authorization: `Bearer ${f.token}` };
  const created = await request(app).post('/api/v1/wms/recount-tasks').set(auth)
    .send({ scope: 'locations', location_codes: ['RK-1-B-01'] });
  expect(created.status).toBe(201);
  const taskId = created.body.task.recount_task_id as string;
  const lines = await withTenant(f.shopId, (trx) => trx('inventory_recount_lines')
    .where({ shop_id: f.shopId, recount_task_id: taskId }).select('recount_line_id', 'location_code', 'expected_quantity'));
  expect(lines.map((l: any) => [l.location_code, Number(l.expected_quantity)])).toEqual([['RK-1-B-01', 4]]);

  const claimed = await request(app).post(`/api/v1/wms/recount-tasks/${taskId}/claim`).set(auth).send({ operation_id: crypto.randomUUID(), claim_generation: null });
  expect(claimed.status).toBe(200);
  const identity = async () => {
    const task = await withTenant(f.shopId, (trx) => trx('inventory_recount_tasks')
      .where({ shop_id: f.shopId, recount_task_id: taskId }).first('claim_generation'));
    return { operation_id: crypto.randomUUID(), claim_generation: task?.claim_generation };
  };
  const counted = await request(app).post(`/api/v1/wms/recount-tasks/${taskId}/lines/${lines[0].recount_line_id}/count`).set(auth)
    .send({ counted_quantity: 4, count_method: 'bin_quantity', ...await identity() });
  expect(counted.status).toBe(200);
  const closed = await request(app).post(`/api/v1/wms/recount-tasks/${taskId}/close`).set(auth).send(await identity());
  expect(closed.status).toBe(200);
  const line = await withTenant(f.shopId, (trx) => trx('inventory_recount_lines')
    .where({ shop_id: f.shopId, recount_line_id: lines[0].recount_line_id }).first('location_code', 'counted_quantity'));
  expect(line).toEqual({ location_code: 'RK-1-B-01', counted_quantity: 4 });
  // No record was created or merged at the rack host.
  const host = await withTenant(f.shopId, (trx) => trx('inventory_truth').where({ shop_id: f.shopId, location_code: 'RK-1' }));
  expect(host).toEqual([]);
});

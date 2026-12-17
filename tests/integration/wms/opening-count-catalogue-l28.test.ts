// SF-L2-MERCHANT-ACCEPTANCE-001 — L2.8 opening count backend contract.
//
// Frontend L28-OC contracts live in
// tests/unit/ui/wms/CountingSessionPage.opening-acceptance-l28.test.tsx. This
// file protects the server side of the same ratified decisions, so frontend
// eligibility guidance and backend enforcement agree:
//
// L28-BE-CAT-01 (OC-01/02/10, U2): the claimant of an opening task can browse
//   the countable catalogue with no query. No-SKU, no-barcode products are
//   listed with title, variant, image and product status. Archived and draft
//   products stay listed. Nothing quantity-bearing is returned (OC-09 blind).
// L28-BE-CAT-02 (U1.1): non-physical products (gift cards) are excluded.
// L28-BE-CAT-03 (U1.2): physical variants without a compatible Shopify
//   inventory level at the mapped Location stay listed, with a warning code.
// L28-BE-CAT-04 (OC-02): a query of any length matches title, variant, SKU or
//   barcode.
// L28-BE-CAT-05 (U1.1): a non-physical variant that already holds physical
//   stock in the warehouse is surfaced as an exception, never as countable.
// L28-BE-CAT-06 (OC-09): only the claimant of an opening task may browse;
//   another operator, an ordinary recount and another tenant are refused.
// L28-BE-LINE-07 (U1.1): the server refuses a new opening line for a
//   non-physical variant and creates nothing.
// L28-BE-LINE-08 (U1.2/U2): an archived physical variant with no Shopify
//   level at the Location is still countable.
//
// Fixture: real Postgres through the disposable harness, a REAL complete
// Shopify snapshot via startShopOpeningInventory with an injected Location
// reader (no network), and HTTP through createApp.

import request from 'supertest';
import crypto from 'crypto';
import { createApp } from 'api-src/bootstrap/express';
import {
  setTenantContext,
  systemTransaction,
  withTenant,
} from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueTestToken } from '../../unit/helpers/auth';
import { claimRecountTask } from 'api-src/services/wms/inventoryRecount.service';
import {
  startShopOpeningInventory,
  type OpeningInventoryLocationPageReader,
} from 'api-src/services/wms/shopifyOpeningInventorySnapshot.service';

jest.setTimeout(60000);

const app = createApp();

const BIN_A = 'PICK-01';
const BIN_B = 'PICK-02';

type VariantKey = 'noSku' | 'archived' | 'draftUntracked' | 'withSku' | 'giftCard' | 'giftCardStocked';

type Fixture = {
  shopId: number;
  warehouseId: string;
  operatorAToken: string;
  operatorBToken: string;
  openingTaskA: string;
  cycleTaskId: string;
  variants: Record<VariantKey, string>;
  sku: string;
  barcode: string;
};

async function insertVariant(
  trx: any,
  shopId: number,
  spec: {
    title: string;
    variantTitle: string;
    productStatus: 'active' | 'archived' | 'draft';
    productType: string;
    sku: string | null;
    barcode: string | null;
    image: string | null;
    itemNumber: number | null;
  }
): Promise<string> {
  const productId = crypto.randomUUID();
  const variantId = crypto.randomUUID();

  await trx('products').insert({
    lasyncro_product_id: productId,
    shop_id: shopId,
    title: spec.title,
    status: spec.productStatus,
    product_type: spec.productType,
  });

  await trx('variants').insert({
    lasyncro_variant_id: variantId,
    lasyncro_product_id: productId,
    shop_id: shopId,
    sku: spec.sku,
    barcode: spec.barcode,
    title: spec.variantTitle,
    image_url: spec.image,
    unit_cost: '1.00',
    status: 'active',
  });

  if (spec.itemNumber !== null) {
    await trx('external_product_identity_map').insert({
      id: crypto.randomUUID(),
      lasyncro_variant_id: variantId,
      shop_id: shopId,
      platform: 'shopify',
      external_product_id: `gid://shopify/Product/${shopId}${spec.itemNumber}`,
      external_variant_id: `gid://shopify/ProductVariant/${shopId}${spec.itemNumber}`,
      external_inventory_item_id: `${shopId}00${spec.itemNumber}`,
      external_sku: spec.sku,
    });
  }

  return variantId;
}

function locationReader(shopId: number): OpeningInventoryLocationPageReader {
  const level = (n: number, tracked: boolean, onHand: number) => ({
    isActive: true,
    item: { id: `gid://shopify/InventoryItem/${shopId}00${n}`, tracked, variant: null },
    quantities: [{ name: 'on_hand', quantity: onHand }],
  });

  return async ({ variables }) => ({
    data: {
      location: {
        id: variables.locationId,
        isActive: true,
        inventoryLevels: {
          pageInfo: { hasNextPage: false, endCursor: null },
          // 1 = no-SKU tracked (Shopify on_hand 5: must never leak),
          // 3 = draft untracked at zero, 4 = SKU/barcode tracked.
          // 2 (archived) has no level at this Location.
          nodes: [level(1, true, 5), level(3, false, 0), level(4, true, 2)],
        },
      },
    },
  });
}

async function createFixture(): Promise<Fixture> {
  const unique = crypto.randomBytes(6).toString('hex');

  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `opening-l28-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });

  const sku = `L28-XYZ-${unique}`;
  const barcode = `7350${parseInt(unique.slice(0, 8), 16)}`;

  const seeded = await withTenant(shopId, async (trx) => {
    const users = await trx('users')
      .insert(['owner', 'opA', 'opB'].map((label) => ({
        shop_id: shopId,
        email: `opening-l28-${label}-${unique}@test.example`,
        password_hash: 'not_a_real_hash',
        first_name: label,
        role: label === 'owner' ? 'owner' : 'operator',
      })))
      .returning(['id', 'first_name']);
    const idOf = (label: string) => Number(users.find((row: any) => row.first_name === label)!.id);
    const ownerId = idOf('owner');
    const operatorAId = idOf('opA');
    const operatorBId = idOf('opB');

    await trx('shop_memberships').insert([
      { shop_id: shopId, user_id: ownerId, role: 'owner' },
      { shop_id: shopId, user_id: operatorAId, role: 'operator' },
      { shop_id: shopId, user_id: operatorBId, role: 'operator' },
    ]);

    await trx('shop_subscriptions').insert({
      shop_id: shopId,
      tier: 'core',
      allow_overage: true,
      billing_provider: 'stripe',
      stripe_customer_id: null,
    });

    await trx('shop_wms_settings').insert({
      shop_id: shopId,
      bootstrap_model: 'reconcile_opening_expectation_v2',
    });

    await trx('user_lifecycle_snapshot').insert({
      shop_id: shopId,
      user_id: ownerId,
      phase: 'FT2',
      since: new Date(),
      last_event_id: crypto.randomUUID(),
    });

    await trx('shopify_app_installations').insert({
      shop_id: shopId,
      shop_domain: `opening-l28-${unique}.myshopify.com`,
      scopes: 'read_products,write_inventory',
    });

    const warehouseId = crypto.randomUUID();
    const rootCode = `WH-${shopId}-ROOT`;
    await trx('warehouses').insert({
      warehouse_id: warehouseId,
      shop_id: shopId,
      name: `Opening L28 warehouse ${unique}`,
      root_location_code: rootCode,
      is_default: true,
      active: true,
      external_location_id: `30${shopId}`,
    });
    await trx('warehouse_locations').insert([
      { shop_id: shopId, warehouse_id: warehouseId, location_code: rootCode, type: 'warehouse', parent_location_code: null, active: true, zone_type: null },
      { shop_id: shopId, warehouse_id: warehouseId, location_code: BIN_A, type: 'bin', parent_location_code: rootCode, active: true, zone_type: 'pick' },
      { shop_id: shopId, warehouse_id: warehouseId, location_code: BIN_B, type: 'bin', parent_location_code: rootCode, active: true, zone_type: 'pick' },
    ]);

    const variants: Record<VariantKey, string> = {
      noSku: await insertVariant(trx, shopId, {
        title: 'L28 Complete Snowboard', variantTitle: 'Ice', productStatus: 'active', productType: 'physical',
        sku: null, barcode: null, image: 'https://cdn.example/snowboard.png', itemNumber: 1,
      }),
      archived: await insertVariant(trx, shopId, {
        title: 'L28 Archived Board', variantTitle: 'Default Title', productStatus: 'archived', productType: 'physical',
        sku: null, barcode: null, image: null, itemNumber: 2,
      }),
      draftUntracked: await insertVariant(trx, shopId, {
        title: 'L28 Draft Wax', variantTitle: 'Default Title', productStatus: 'draft', productType: 'physical',
        sku: null, barcode: null, image: null, itemNumber: 3,
      }),
      withSku: await insertVariant(trx, shopId, {
        title: 'L28 Ski Wax', variantTitle: 'Blue', productStatus: 'active', productType: 'physical',
        sku, barcode, image: null, itemNumber: 4,
      }),
      giftCard: await insertVariant(trx, shopId, {
        title: 'L28 Gift Card', variantTitle: '$10', productStatus: 'active', productType: 'gift_card',
        sku: null, barcode: null, image: null, itemNumber: null,
      }),
      giftCardStocked: await insertVariant(trx, shopId, {
        title: 'L28 Legacy Gift Card', variantTitle: '$25', productStatus: 'active', productType: 'gift_card',
        sku: null, barcode: null, image: null, itemNumber: null,
      }),
    };

    return { ownerId, operatorAId, operatorBId, warehouseId, variants };
  });

  const started = await startShopOpeningInventory(
    { shopId, createdBy: seeded.ownerId, assignedTo: seeded.operatorAId },
    { readLocationPage: locationReader(shopId) }
  );
  const openingTaskA = started.bins.find((bin) => bin.location_code === BIN_A)?.recount_task_id;
  if (!openingTaskA) throw new Error(`[L28_FIXTURE] no opening task for ${BIN_A}`);

  await withTenant(shopId, (trx) => claimRecountTask(trx, shopId, openingTaskA, seeded.operatorAId));

  // Inconsistent existing record: physical stock on a non-physical variant.
  await withTenant(shopId, (trx) =>
    trx('inventory_truth').insert({
      shop_id: shopId,
      lasyncro_variant_id: seeded.variants.giftCardStocked,
      location_code: BIN_B,
      on_hand_quantity: 3,
      reserved_quantity: 0,
      committed_quantity: 0,
      available_quantity: 3,
      last_evaluated_at: new Date(),
    })
  );

  const cycleTaskId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('inventory_recount_tasks')
      .insert({
        shop_id: shopId,
        warehouse_id: seeded.warehouseId,
        label: `CNT-L28-${unique}`,
        scope: 'location',
        purpose: 'cycle_count',
        status: 'claimed',
        blind: true,
        assigned_to: null,
        created_by: seeded.ownerId,
        claimed_by: seeded.operatorAId,
        claimed_at: new Date(),
        claim_generation: crypto.randomUUID(),
      })
      .returning(['recount_task_id']);
    return String(row.recount_task_id);
  });

  return {
    shopId,
    warehouseId: seeded.warehouseId,
    operatorAToken: issueTestToken({ userId: seeded.operatorAId, shopId, tier: 'core', roles: ['operator'] }),
    operatorBToken: issueTestToken({ userId: seeded.operatorBId, shopId, tier: 'core', roles: ['operator'] }),
    openingTaskA,
    cycleTaskId,
    variants: seeded.variants,
    sku,
    barcode,
  };
}

function getCatalogue(taskId: string, token: string, query?: string) {
  const req = request(app)
    .get(`/api/v1/wms/recount-tasks/${taskId}/opening-catalogue`)
    .set('Authorization', `Bearer ${token}`);
  return query === undefined ? req : req.query({ q: query });
}

function postOpeningLine(taskId: string, token: string, variantId: string) {
  return request(app)
    .post(`/api/v1/wms/recount-tasks/${taskId}/opening-lines`)
    .set('Authorization', `Bearer ${token}`)
    .send({ lasyncro_variant_id: variantId });
}

async function lineCount(fixture: Fixture, taskId: string, variantId: string): Promise<number> {
  const rows = await withTenant(fixture.shopId, (trx) =>
    trx('inventory_recount_lines')
      .where({ shop_id: fixture.shopId, recount_task_id: taskId, lasyncro_variant_id: variantId })
      .select('recount_line_id')
  );
  return rows.length;
}

const ids = (items: Array<{ lasyncro_variant_id: string }>) => items.map((item) => item.lasyncro_variant_id);

describe('L2.8 opening count catalogue — GET /recount-tasks/:taskId/opening-catalogue', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await createFixture();
  });

  it('L28-BE-CAT-01: claimant browses physical products with no query; blind identity only', async () => {
    const response = await getCatalogue(fixture.openingTaskA, fixture.operatorAToken);

    expect(response.status).toBe(200);
    const items = response.body.items as Array<Record<string, unknown>>;
    expect(ids(items as any)).toEqual(expect.arrayContaining([
      fixture.variants.noSku,
      fixture.variants.archived,
      fixture.variants.draftUntracked,
      fixture.variants.withSku,
    ]));

    const snowboard = items.find((item) => item.lasyncro_variant_id === fixture.variants.noSku)!;
    expect(snowboard).toMatchObject({
      product_title: 'L28 Complete Snowboard',
      variant_title: 'Ice',
      sku: null,
      barcode: null,
      image_url: 'https://cdn.example/snowboard.png',
      product_status: 'active',
      inventory_warning: null,
    });
    expect(items.find((item) => item.lasyncro_variant_id === fixture.variants.archived))
      .toMatchObject({ product_status: 'archived' });
    expect(items.find((item) => item.lasyncro_variant_id === fixture.variants.draftUntracked))
      .toMatchObject({ product_status: 'draft' });

    // Blind counting: no expectation, on-hand or availability of any kind.
    for (const item of [...items, ...(response.body.exceptions ?? [])]) {
      for (const key of Object.keys(item)) {
        expect(key).not.toMatch(/quantity|on_hand|available|expected|stock/i);
      }
    }
  });

  it('L28-BE-CAT-02: non-physical products are not countable catalogue items', async () => {
    const response = await getCatalogue(fixture.openingTaskA, fixture.operatorAToken);

    expect(response.status).toBe(200);
    expect(ids(response.body.items)).not.toContain(fixture.variants.giftCard);
    expect(ids(response.body.items)).not.toContain(fixture.variants.giftCardStocked);
  });

  it('L28-BE-CAT-03: physical variants without a compatible Shopify level stay listed with a warning', async () => {
    const response = await getCatalogue(fixture.openingTaskA, fixture.operatorAToken);
    const warningOf = (variantId: string) =>
      response.body.items.find((item: any) => item.lasyncro_variant_id === variantId)?.inventory_warning;

    expect(warningOf(fixture.variants.noSku)).toBeNull();
    expect(warningOf(fixture.variants.withSku)).toBeNull();
    expect(warningOf(fixture.variants.archived)).toBe('not_stocked_at_location');
    expect(warningOf(fixture.variants.draftUntracked)).toBe('not_tracked');
  });

  it('L28-BE-CAT-04: a query of any length matches title, variant, SKU or barcode', async () => {
    const byTitle = await getCatalogue(fixture.openingTaskA, fixture.operatorAToken, 'Snowb');
    expect(ids(byTitle.body.items)).toEqual([fixture.variants.noSku]);

    const byVariant = await getCatalogue(fixture.openingTaskA, fixture.operatorAToken, 'Ice');
    expect(ids(byVariant.body.items)).toContain(fixture.variants.noSku);

    const bySku = await getCatalogue(fixture.openingTaskA, fixture.operatorAToken, fixture.sku.toLowerCase());
    expect(ids(bySku.body.items)).toEqual([fixture.variants.withSku]);

    const byBarcode = await getCatalogue(fixture.openingTaskA, fixture.operatorAToken, fixture.barcode);
    expect(ids(byBarcode.body.items)).toEqual([fixture.variants.withSku]);

    const oneCharacter = await getCatalogue(fixture.openingTaskA, fixture.operatorAToken, 'W');
    expect(oneCharacter.status).toBe(200);
    expect(ids(oneCharacter.body.items)).toEqual(expect.arrayContaining([
      fixture.variants.draftUntracked,
      fixture.variants.withSku,
    ]));
  });

  it('L28-BE-CAT-05: a non-physical variant holding warehouse stock is surfaced as an exception', async () => {
    const response = await getCatalogue(fixture.openingTaskA, fixture.operatorAToken);

    expect(response.status).toBe(200);
    expect(response.body.exceptions).toEqual([
      expect.objectContaining({
        lasyncro_variant_id: fixture.variants.giftCardStocked,
        product_title: 'L28 Legacy Gift Card',
        reason: 'non_physical_has_stock',
      }),
    ]);
  });

  it('L28-BE-CAT-06: only the claimant of an opening task may browse', async () => {
    const otherOperator = await getCatalogue(fixture.openingTaskA, fixture.operatorBToken);
    expect(otherOperator.status).toBe(409);
    expect(otherOperator.body.code).toBe('RECOUNT_OWNERSHIP_CHANGED');

    const ordinaryRecount = await getCatalogue(fixture.cycleTaskId, fixture.operatorAToken);
    expect(ordinaryRecount.status).toBe(409);

    const other = await createFixture();
    const crossTenant = await getCatalogue(fixture.openingTaskA, other.operatorAToken);
    expect(crossTenant.status).toBe(404);
    expect(crossTenant.body.items).toBeUndefined();
  });
});

describe('L2.8 opening line eligibility — POST /recount-tasks/:taskId/opening-lines', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await createFixture();
  });

  it('L28-BE-LINE-07: a non-physical variant is refused and no line is created', async () => {
    const response = await postOpeningLine(fixture.openingTaskA, fixture.operatorAToken, fixture.variants.giftCard);

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('OPENING_VARIANT_NOT_COUNTABLE');
    expect(await lineCount(fixture, fixture.openingTaskA, fixture.variants.giftCard)).toBe(0);
  });

  it('L28-BE-LINE-08: an archived physical variant with no Shopify level is still countable', async () => {
    const response = await postOpeningLine(fixture.openingTaskA, fixture.operatorAToken, fixture.variants.archived);

    expect(response.status).toBe(200);
    expect(response.body.line).toMatchObject({
      lasyncro_variant_id: fixture.variants.archived,
      location_code: BIN_A,
    });
    expect(await lineCount(fixture, fixture.openingTaskA, fixture.variants.archived)).toBe(1);
  });
});

// apps/backend/src/services/shopify.service.ts
import { enqueueShopSnapshotJob } from './shop-snapshot/enqueueShopSnapshotJob.js';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { createShopifyGraphQLClient } from './shopify/shopifyClient.service.js';
import {
  GET_PRODUCTS_QUERY,
  GET_PRODUCT_VARIANTS_QUERY,
  GET_ORDERS_QUERY,
  GET_ORDER_FINANCIALS_QUERY,
  GET_ORDER_DELIVERY_QUERY,
  GET_OPENING_INVENTORY_PRODUCTS_QUERY,
  GET_OPENING_INVENTORY_VARIANTS_QUERY,
} from './shopify/shopify.queries.js';
import { collectShopifyCatalogProducts } from './shopify/shopifyCatalogPagination.service.js';
import { completeShopifyOrderLines, paginateShopify } from './shopify/shopifyPagination.service.js';
import { registerWebhooksForShop } from './shopify/shopifyWebhook.service.js';
import { syncShopifyProducts } from './shopify/shopifyProductSync.service.js';
import {
  updateIntegrationStatus,
  assertActiveExecutionAuthority,
  type ShopifySyncExecutionAuthority,
} from './shopify/shopifyIntegrationStatus.service.js';

import { lockShopifyAdminCredentialRotation } from './shopify/shopifyAdminCredential.repository.js';
import { lockShopifyUninstallHoldGuard } from './shopify/shopifyUninstallVerification.repository.js';
import { syncShopifyOrders } from './shopify/shopifyOrderSync.service.js';

/**
 * Minimal Shopify GraphQL client shape used by the initial sync. The real
 * `createShopifyGraphQLClient(...)` return value satisfies it. When
 * `deps.shopifyClient` is supplied it replaces BOTH the product/order client
 * here and the client `seedShopifyOpeningBalances` would otherwise build. When
 * omitted, production behaviour is unchanged — no caller passes `deps`.
 */
type ShopifyGraphqlLike = {
  // `data` is optional to match @shopify/shopify-api's GraphQLClientResponse.
  request: (query: string, opts?: any) => Promise<{ data?: any }>;
};

export const performInitialSync = async (
  accessToken: string,
  platformShopName: string,
  shopId: number,
  integrationId: number,
  deps?: {
    shopifyClient?: ShopifyGraphqlLike;
    executionAuthority?: ShopifySyncExecutionAuthority;
  }
) => {

  const executionAuthority = deps?.executionAuthority;

  if (
    !executionAuthority ||
    executionAuthority.shopDomain !== platformShopName
  ) {
    throw new Error('SHOPIFY_SYNC_AUTHORITY_REQUIRED');
  }

  const syncStart = Date.now();

  console.info('[SHOPIFY_SYNC_STARTED]', {
    shopId,
    integrationId,
  });

  console.log(`[ShopifyService] Starting initial sync for shopId: ${shopId}`);

  /**
   * HARD GUARD — Prevent illegal re-sync
   *
   * Once COMPLETED, sync must not restart.
   * DB enforces this invariant — we mirror it here.
   */
  const integration = await withTenant(shopId, (trx) =>
    trx('integrations')
      .where({ id: integrationId, shop_id: shopId })
      .first()
  );

  if (integration?.sync_status === 'COMPLETED') {
    console.warn('[SHOPIFY_SYNC_SKIPPED_ALREADY_COMPLETED]', {
      shopId,
      integrationId,
    });

    return;
  }

  const client: ShopifyGraphqlLike =
    deps?.shopifyClient ??
    createShopifyGraphQLClient({
      accessToken,
      platformShopName,
      shopId,
    });

  const ordersQuery = GET_ORDERS_QUERY;

  try {
    // GH-1262 A2.1 — enter the legal in-progress state before
    // catalog collection. Provider failure must transition
    // SYNCING_PRODUCTS -> FAILED, never PENDING -> FAILED.
    await updateIntegrationStatus({
      integrationId,
      shopId,
      status: 'SYNCING_PRODUCTS',
      executionAuthority,
      progressCurrent: 0,
      progressTotal: 0,
      error: null,
    });

    console.log(`[ShopifyService] Making GraphQL request to Shopify...`);
    /**
     * COMPLETE CATALOG COLLECTION (GH-1262 A2.1)
     * ------------------------------------------
     * Every product page and every nested variant page is collected before
     * anything is persisted. A pagination failure throws into the FAILED
     * path below, so COMPLETED is never reported for a partial catalog.
     */
    const productEdges = await collectShopifyCatalogProducts({
      client,
      productsQuery: GET_PRODUCTS_QUERY,
      variantsQuery: GET_PRODUCT_VARIANTS_QUERY,
      shopId,
    });
    const totalProducts = productEdges.length;
    const totalOrders = 0;
    const totalLineItems = 0;

    const totalProgress = totalProducts + totalOrders + totalLineItems;
    // --- Report: STARTING (Products) ---
    await updateIntegrationStatus({
      integrationId,
      shopId,
      status: 'SYNCING_PRODUCTS',
      executionAuthority,
      progressCurrent: 0,
      progressTotal: totalProgress,
      error: null,
    });

    /**
     * PRODUCT SYNC TRANSACTION
     * ------------------------
     * Isolated from order ingestion to prevent:
     * - cross-domain rollback coupling
     * - unnecessary contention
     */
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL app.current_tenant = '${shopId}'`);
      await lockShopifyAdminCredentialRotation(trx, shopId);
      await lockShopifyUninstallHoldGuard(trx, shopId);
      await assertActiveExecutionAuthority(trx, shopId, executionAuthority);
      await syncShopifyProducts({
        trx,
        shopId,
        integrationId,
        accessToken,
        platformShopName,
        products: productEdges,
      });
    });

    /**
     * OPENING BALANCE SEEDING (POST-PRODUCT-SYNC)
     * -------------------------------------------
     * MUST run after product + identity mappings are committed.
     * Runs outside transaction to:
     * - guarantee visibility of committed mappings
     * - avoid rollback coupling with product ingestion
     */
    const openingProducts = await collectShopifyCatalogProducts({
      client, productsQuery: GET_OPENING_INVENTORY_PRODUCTS_QUERY,
      variantsQuery: GET_OPENING_INVENTORY_VARIANTS_QUERY, shopId,
    });
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL app.current_tenant = '${shopId}'`);
      await lockShopifyAdminCredentialRotation(trx, shopId);
      await lockShopifyUninstallHoldGuard(trx, shopId);
      await assertActiveExecutionAuthority(trx, shopId, executionAuthority);
      const { seedShopifyOpeningBalances } = await import(
        './inventory/seedShopifyOpeningBalances.js'
      );
      await seedShopifyOpeningBalances(
        trx,
        accessToken,
        platformShopName,
        shopId,
        deps?.shopifyClient,
        openingProducts
      );

      /**
       * INVENTORY TRUTH REBUILD (C-05)
       * ------------------------------
       * After opening balances are seeded into inventory_movements,
       * immediately rebuild inventory_truth for all shop variants.
       *
       * This ensures:
       * - inventory_truth is populated on first sync
       * - inventoryConstraintEvaluator has data to work with
       * - Out of Stock swimlane in Fulfillment Queue renders correctly
       * - WMS-lite physical execution layer has accurate stock state
       *
       * eventAnchor = now() for initial sync (no reconciliation event)
       */
      const { rebuildInventoryProjectionForVariants } = await import(
        './inventory/rebuildInventoryProjection.js'
      );

      const variantRows = await trx('variants')
        .where({ shop_id: shopId })
        .select('lasyncro_variant_id');

      const variantIds = variantRows.map((r: { lasyncro_variant_id: string }) =>
        r.lasyncro_variant_id
      );

      if (variantIds.length > 0) {
        await rebuildInventoryProjectionForVariants(
          shopId,
          variantIds,
          trx,
          new Date()
        );

        await enqueueShopSnapshotJob(trx, shopId);
        console.info('[INVENTORY_TRUTH_SEEDED]', {
          shopId,
          variantCount: variantIds.length,
        });
      }
    });

    await updateIntegrationStatus({
      integrationId,
      shopId,
      status: 'SYNCING_ORDERS',
      executionAuthority,
      progressCurrent: totalProducts,
    });

    /**
     * ORDER SYNC TRANSACTION (ISOLATED)
     * ---------------------------------
     * Prevents product sync failures from affecting order ingestion.
     */
    const orderPages: any[][] = [];
    await paginateShopify({
      shopId,
      fetchPage: async cursor => (await client.request(ordersQuery, { variables: cursor ? { cursor } : {} })).data,
      handlePage: async page => { orderPages.push(page.orders.edges); },
    });
    // A failure here fails the sync: an order stored with some of its lines would be picked and counted short.
    for (const { node } of orderPages.flat()) await completeShopifyOrderLines(client, node);
    /**
     * AMD-2: collected, refunded and outstanding money for the same orders. Isolated: without it the orders are
     * still synced, with Shopify's payment status, and their next update brings the figures.
     */
    try {
      const nodes = new Map(orderPages.flat().map(({ node }) => [node.id, node]));
      await paginateShopify({
        shopId,
        fetchPage: async cursor => (await client.request(GET_ORDER_FINANCIALS_QUERY, { variables: cursor ? { cursor } : {} })).data,
        handlePage: async page => {
          for (const { node } of page.orders.edges) {
            const order = nodes.get(node.id);
            if (order && order.updatedAt === node.updatedAt) Object.assign(order, node);
          }
        },
      });
    } catch (err) {
      console.warn('[SHOPIFY_ORDER_FINANCIALS_SYNC_FAILED]', { shopId, error: err instanceof Error ? err.message : String(err) });
    }
    await db.transaction(async trx => {
      await trx.raw(`SET LOCAL app.current_tenant = '${shopId}'`);
      await lockShopifyAdminCredentialRotation(trx, shopId);
      await lockShopifyUninstallHoldGuard(trx, shopId);
      await assertActiveExecutionAuthority(trx, shopId, executionAuthority);
      let totalOrdersIngested = 0;
      for (const orderEdges of orderPages) {
        totalOrdersIngested += orderEdges.length;
        await syncShopifyOrders({ trx, shopId, orderEdges });
      }
      console.info('[SHOPIFY_ORDER_SYNC_TOTAL]', { shopId, totalOrdersIngested });
    });

    /**
     * SF-SHIP-S3 C01 — customer delivery commitments (shipping lines + fulfillment-order delivery methods).
     * Isolated: a failure never fails the order sync; an order left without a commitment stays "unknown" and is
     * refreshed read-only at label time (no label is bought on an unknown commitment).
     */
    try {
      const { recordDeliveryCommitmentsFromOrderPage } = await import('./shipping/deliveryCommitment.service.js');
      const totals = { recorded: 0, stale: 0, skipped: 0 };
      await paginateShopify({
        shopId,
        fetchPage: async (cursor) => (await client.request(GET_ORDER_DELIVERY_QUERY, { variables: cursor ? { cursor } : {} })).data,
        handlePage: async (page) => {
          const r = await withTenant(shopId, async trx => {
            await lockShopifyAdminCredentialRotation(trx, shopId);
            await lockShopifyUninstallHoldGuard(trx, shopId);
            await assertActiveExecutionAuthority(trx, shopId, executionAuthority);
            return recordDeliveryCommitmentsFromOrderPage(trx, shopId, page.orders.edges);
          });
          totals.recorded += r.recorded; totals.stale += r.stale; totals.skipped += r.skipped;
        },
      });
      console.info('[SHOPIFY_DELIVERY_COMMITMENT_SYNC]', { shopId, ...totals });
    } catch (err) {
      console.warn('[SHOPIFY_DELIVERY_COMMITMENT_SYNC_FAILED]', { shopId, error: err instanceof Error ? err.message : String(err) });
    }

    console.info('[SHOPIFY_SYNC_COMPLETED]', {
      shopId,
      integrationId,
      durationMs: Date.now() - syncStart,
    });

    // --- Report: COMPLETED ---
    await updateIntegrationStatus({
      integrationId,
      shopId,
      status: 'COMPLETED',
      executionAuthority,
      error: null,
    });

    console.log(`[ShopifyService] Sync COMPLETED for shopId: ${shopId}`);

    /**
     * HISTORICAL REFUND BACKFILL (POST-ORDER-SYNC)
     * --------------------------------------------
     * Webhooks only deliver future refunds.
     * Must run after orders are ingested AND projected —
     * external_order_identity_map is populated by projection,
     * not by sync. Poll until projection catches up before backfill.
     * Fire-and-forget — never block sync completion.
     */
    (async () => {
      try {
        const { backfillShopifyRefunds } = await import(
          './shopify/shopifyRefundBackfill.service.js'
        );

        // Wait for projection to catch up — poll every 2s, max 60s
        const latestEvent = await withTenant(shopId, (trx) =>
          trx('domain_events')
            .where({ shop_id: shopId })
            .orderBy('id', 'desc')
            .select('id')
            .first()
        );

        if (latestEvent?.id) {
          const targetEventId = Number(latestEvent.id);
          const maxWaitMs = 60_000;
          const pollMs = 2_000;
          const start = Date.now();

          while (Date.now() - start < maxWaitMs) {
            const cursor = await withTenant(shopId, (trx) =>
              trx('projection_cursors')
                .where({ projection_name: 'orders_projection' })
                .select('last_processed_event_id')
                .first()
            );

            const processed = Number(cursor?.last_processed_event_id ?? 0);
            if (processed >= targetEventId) break;

            console.info('[REFUND_BACKFILL_AWAITING_PROJECTION]', {
              shopId,
              processed,
              target: targetEventId,
            });
            await new Promise(r => setTimeout(r, pollMs));
          }
        }

        const result = await backfillShopifyRefunds(shopId);
        console.info('[REFUND_BACKFILL_POST_SYNC]', result);
      } catch (err) {
        console.error('[REFUND_BACKFILL_POST_SYNC_FAILED]', {
          error: (err as Error).message,
        });
      }
    })();

    /**
     * WEBHOOK REGISTRATION (ISOLATED SIDE-EFFECT)
     */
    // Webhook registration is a non-fatal side effect — never block or crash sync
    try {
      await registerWebhooksForShop(shopId, { trigger: 'sync' });
    } catch (webhookErr) {
      console.warn('[WEBHOOK_REGISTRATION_FAILED] Non-fatal — sync already completed', {
        shopId,
        error: (webhookErr as Error).message,
      });
    }

    } catch (error: any) {
    console.error(`[ShopifyService] FAILED to sync shopId: ${shopId}`, error);
    console.error(`[ShopifyService] Error details:`, error.response?.errors || error.message);
    
    console.error('[SHOPIFY_SYNC_FAILED]', {
      shopId,
      integrationId,
      durationMs: Date.now() - syncStart,
      error: error.message,
    });

    console.error('[SHOPIFY_GRAPHQL_ERROR]', {
      shopId,
      errors: error?.response?.errors,
    });

    // Update integration status to FAILED
    await updateIntegrationStatus({
      integrationId,
      shopId,
      status: 'FAILED',
      executionAuthority,
      error: error.message,
    });
    
    throw error;
  }
};

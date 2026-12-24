// apps/backend/src/projection/handlers/orders.create.ts
import crypto from 'crypto';
import { Knex } from 'knex';

import { FirstInsightService } from '../../services/first-insight.service.js';
import { resolveFoundingOwner } from '../../services/founding-owner.service.js';

/**
 * REVENUE UNIT MATERIALIZATION
 * ----------------------------
 * Revenue units represent immutable economic atoms
 * derived from order_line_items.
 *
 * They MUST be created at order creation time,
 * not at fulfillment.
 */
import { writeOrderRevenueUnits } from '../../workers/reconciliation/revenue-units.writer.js';
import { debugLog } from '../projection.utils.js';
import { evaluateAlertRulesForOrder } from '../../services/alerts/alertRules.service.js';
import { upsertOrderIntakeException } from '../orderIntakeException.js';
import { shopifyLineItemGid } from '../../services/mappers/shopifyLineItemId.js';
import { CanonicalContractError } from '../../services/mappers/canonicalContractError.js';
import { commitmentFromRestOrder, recordDeliveryCommitment } from '../../services/shipping/deliveryCommitment.service.js';
import { recordOrderFinancials } from '../../services/shopify/shopifyOrderFinancials.service.js';

/**
 * S3-1: the customer-selected delivery commitment comes from the RAW provider payload (REST shipping_lines).
 * The canonical payload never carries shipping lines, so it is never used here (no fabricated "none").
 */
async function projectDeliveryCommitment(trx: Knex.Transaction, shopId: number, orderId: string, raw: any) {
  await recordDeliveryCommitment(trx, {
    shopId, orderId, commitment: commitmentFromRestOrder(raw), sourceKind: 'rest_webhook', sourceUpdatedAt: raw?.updated_at,
  });
}

const ORDER_UUID_NAMESPACE =
  '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

/**
 * PROJ-NULLGUARD-26
 * -----------------
 * `orders`.subtotal_price/total_tax/total_price/currency are all NOT NULL
 * (0001_sovereign_baseline:115-118). Passing null reached Postgres and raised
 * a bare 23502 naming no event, no shop, and no projection stage — the caller
 * could only see a SQL string.
 *
 * The mapper normally rejects these payloads first, so this guard should be
 * unreachable. If it ever fires, a producer bypassed canonical normalization —
 * which is exactly the case that must fail loudly and by name, not as a
 * driver-level constraint error.
 */
function requireMonetary(value: number | null, column: string): number {
  if (value == null) {
    throw new Error(
      `[ORDERS_CREATE] ${column} is required (NOT NULL) but resolved to null`
    );
  }
  return value;
}

/**
 * LINE ITEM EXTERNAL ID BACKFILL (REPLAY-SAFE, AMD-1)
 * ---------------------------------------------------
 * Runs for new and existing orders. A row is matched by its own line identity, never by variant: two
 * lines of one variant are two rows. A row holding the bare number takes the GID in place (same row key).
 * A row with no usable ID is filled only when its variant leaves exactly one row and one line to pair.
 */
async function backfillLineItemIds(
  trx: Knex.Transaction, shopId: number, orderId: string, payload: any
): Promise<void> {
  const edges = Array.isArray(payload.lineItems)
    ? payload.lineItems
    : payload.lineItems?.edges
    ?? payload.line_items
    ?? [];

  const rows: { lasyncro_line_item_id: string; lasyncro_variant_id: string; external_line_item_id: string | null }[] =
    await trx('order_line_items')
      .where({ lasyncro_order_id: orderId })
      .select('lasyncro_line_item_id', 'lasyncro_variant_id', 'external_line_item_id');

  const assign = (rowId: string, gid: string) => trx('order_line_items')
    .where({ lasyncro_order_id: orderId, lasyncro_line_item_id: rowId })
    .update({ external_line_item_id: gid, updated_at: trx.fn.now() });

  const unmatched = new Map<string, string[]>();

  for (const edge of edges) {
    const li = edge.node ?? edge;
    const gid = shopifyLineItemGid(li.lineItemId ?? li.id);
    if (!gid) continue;

    const own = rows.filter(row => shopifyLineItemGid(row.external_line_item_id) === gid);
    if (own.length) {
      // Two rows for one line are left alone: merging them is a repair, not ingestion.
      if (own.length === 1 && own[0].external_line_item_id !== gid) await assign(own[0].lasyncro_line_item_id, gid);
      continue;
    }

    const variantGid = String(li.variant?.id ?? li.variantId ?? li.variant_id ?? '');
    if (!variantGid) continue;

    const identity = await trx('external_product_identity_map')
      .where({
        shop_id: shopId,
        platform: 'shopify',
        external_variant_id: variantGid.startsWith('gid://')
          ? variantGid
          : `gid://shopify/ProductVariant/${variantGid}`,
      })
      .first('lasyncro_variant_id');
    if (!identity) continue;

    unmatched.set(identity.lasyncro_variant_id, [...(unmatched.get(identity.lasyncro_variant_id) ?? []), gid]);
  }

  for (const [variantId, gids] of unmatched) {
    const blank = rows.filter(row =>
      row.lasyncro_variant_id === variantId && !shopifyLineItemGid(row.external_line_item_id));
    if (blank.length === 1 && gids.length === 1) await assign(blank[0].lasyncro_line_item_id, gids[0]);
  }
}

export async function handleOrdersCreate({
  domainEvent,
  domain_event_id,
  canonicalEventTime,
  trx,
}: {
  domainEvent: any;
  domain_event_id: number;
  canonicalEventTime: Date;
  trx: Knex.Transaction;
}) {

  const traceId = domainEvent.event_payload?.trace_id;

  debugLog('[ORDER_INGESTION_TRACE]', {
    eventId: domain_event_id,
    shopId: domainEvent.shop_id,
    traceId,
  });

  debugLog('[ORDER_HANDLER_ENTER]', {
    eventId: domain_event_id,
    eventType: domainEvent.event_type,
  });

  /**
   * 🚀 FT0 ENTRY — INGESTION-DRIVEN (CANONICAL)
   * -------------------------------------------
   * First real data ingestion marks FT0.
   *
   * Guarantees:
   * - deterministic (domain event driven)
   * - replay safe
   * - single authority (no integration coupling)
   */
  const shopId = domainEvent.shop_id;

  const existingSnapshot = await trx('user_lifecycle_snapshot')
    .where({ shop_id: shopId })
    .first('phase');

  if (!existingSnapshot) {
    const { LifecycleTransitionService } = await import(
      '../../services/lifecycle-transition.service.js'
    );

    const foundingOwnerUserId = await resolveFoundingOwner(shopId, trx);

    await LifecycleTransitionService.auditIfTransitioned(
      {
        // Lifecycle is shop-scoped but permanently anchored to the founding owner.
        userId: foundingOwnerUserId,
        shopId,
        currentPhase: 'FT0',
      },
      trx
    );

    debugLog('[FT0_ENTRY_FROM_INGESTION]', {
      shopId,
      userId: foundingOwnerUserId,
    });
  }

  /**
   * CANONICAL PAYLOAD SWITCH
   * ------------------------
   * Prefer canonical payload when available.
   * Fallback to raw for backward compatibility.
   */
  const payload =
    (domainEvent as any).canonical_payload ??
    domainEvent.event_payload;

  /**
   * PAYMENT STATE (SOURCE OF TRUTH FIX)
   * -----------------------------------
   * orders/create MUST NOT infer payment.
   * This operational flag is established ONLY via:
   * - orders/paid event
   * What merchants see is Shopify's own status (projectFinancials, AMD-2).
   */
  const paymentState = 'unpaid';

  /**
   * UNIFIED ORDER ID RESOLUTION (CRITICAL FIX)
   * ------------------------------------------
   * Supports multiple event schemas:
   * - orders/create, orders/sync → payload.id
   * - orders/fulfilled → payload.order_id
   * - future-proof against schema drift
   *
   * Guarantees:
   * - no identity collapse
   * - consistent hashing across event types
   */
  const rawId =
    (domainEvent as any).canonical_payload?.id ??
    domainEvent.event_payload?.id ??
    domainEvent.event_payload?.order_id;

  if (!rawId) {
    console.error('[ORDER_ID_RESOLUTION_FAILED]', {
      eventId: domain_event_id,
      eventType: domainEvent.event_type,
      shopId: domainEvent.shop_id,
    });
    throw new Error('[ORDER_ID_MISSING]');
  }

  let externalOrderId = String(rawId);

  debugLog('[ORDER_ID_TRACE]', {
    eventId: domain_event_id,
    eventType: domainEvent.event_type,
    rawId,
    externalOrderId,
  });

  if (domainEvent.event_payload?.order_id && !domainEvent.event_payload?.id) {
    debugLog('[ORDER_ID_FALLBACK_USED]', {
      eventType: domainEvent.event_type,
      used: 'order_id',
      eventId: domain_event_id,
    });
  }

  if (externalOrderId.startsWith('gid://')) {
    const parts = externalOrderId.split('/');
    externalOrderId = parts[parts.length - 1];
  }

  if (!/^\d+$/.test(externalOrderId)) {
    throw new Error(
      `[IDENTITY_CANONICAL_VIOLATION] Invalid Shopify Order ID: ${externalOrderId}`
    );
  };

  const lasyncroOrderId = crypto
    .createHash('sha1')
    .update(
      `${ORDER_UUID_NAMESPACE}:${domainEvent.shop_id}:shopify:${externalOrderId}`
    )
    .digest('hex')
    .slice(0, 32)
    .replace(
      /^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/,
      '$1-$2-$3-$4-$5'
    );

  debugLog('[ORDER_HASH_TRACE]', {
    eventId: domain_event_id,
    externalOrderId,
    lasyncroOrderId,
  });

  const existingOrder = await trx('orders')
    .where({
      shop_id: shopId,
      lasyncro_order_id: lasyncroOrderId,
    })
    .forUpdate()
    .first();

  // Existing amended orders cannot be overwritten by
  // historical creation or initial-sync replay.
  if (existingOrder?.shopify_amendment_revision_hash) {
    return;
  }

  debugLog('[ORDER_EXISTENCE_CHECK]', {
    eventId: domain_event_id,
    lasyncroOrderId,
    exists: !!existingOrder,
  });

  if (existingOrder) {
      console.warn('[ORDER_DUPLICATE_DETECTED]', {
        lasyncroOrderId,
        externalOrderId,
        eventId: domain_event_id,
      });
      // OPS-RESOLVE-AUTH-01
      // Once a merchant explicitly corrects this order's shipping address,
      // that operational correction outranks stale Shopify replay until the
      // durable Shopify address-writeback contract is implemented.
      const merchantAddressCorrection = await trx('order_fulfillment_history')
        .where({
          lasyncro_order_id: lasyncroOrderId,
          status: 'address_corrected',
        })
        .first('status');

      if (merchantAddressCorrection) {
        console.info('[ORDER_SHIPPING_REPLAY_SUPPRESSED]', {
          lasyncroOrderId,
          externalOrderId,
          eventType: domainEvent.event_type,
          reason: 'MERCHANT_ADDRESS_CORRECTION_AUTHORITATIVE',
        });
      } else {
        // Normal provider convergence remains unchanged for orders that have
        // never received an explicit merchant address correction.
        await trx('orders')
          .where({ lasyncro_order_id: lasyncroOrderId })
          .update({
            shipping_name: payload.shippingAddress?.name ?? payload.shipping_address?.name ?? null,
            shipping_address1: payload.shippingAddress?.address1 ?? payload.shipping_address?.address1 ?? null,
            shipping_address2: payload.shippingAddress?.address2 ?? payload.shipping_address?.address2 ?? null,
            shipping_city: payload.shippingAddress?.city ?? payload.shipping_address?.city ?? null,
            shipping_zip: payload.shippingAddress?.zip ?? payload.shipping_address?.zip ?? null,
            shipping_phone: payload.shippingAddress?.phone ?? payload.shipping_address?.phone ?? null,
            shipping_province: payload.shippingAddress?.provinceCode ?? payload.shipping_address?.province_code ?? null,
            shipping_country_code: payload.shippingAddress?.countryCode ?? payload.shipping_address?.country_code ?? null,
            updated_at: new Date(),
          });
      }
    }

  // AMD-2: Shopify's own status and present totals, from the raw provider payload like the delivery commitment.
  const projectFinancials = () => recordOrderFinancials(trx, {
    shopId, orderId: lasyncroOrderId, source: domainEvent.event_payload,
    sourceUpdatedAt: domainEvent.event_payload?.updatedAt ?? domainEvent.event_payload?.updated_at ?? canonicalEventTime,
  });

  if (existingOrder) {
    await projectDeliveryCommitment(trx, shopId, lasyncroOrderId, domainEvent.event_payload);
    await projectFinancials();
  }

  if (!existingOrder) {

    /**
     * CURRENCY INVARIANT ENFORCEMENT
     * ------------------------------
     * Currency is a non-null domain invariant.
     * Must be resolved BEFORE persistence.
     */
    const currency =
      payload.currency ?? payload.currencyCode;

    if (!currency) {
      throw new Error('[ORDERS_CREATE] Currency missing from both canonical and raw');
    }

    const totalPrice =
      payload.totalPrice ??
      (payload.totalPriceSet?.shopMoney?.amount != null
        ? Number(payload.totalPriceSet.shopMoney.amount)
        : payload.total_price);

    if (totalPrice == null) {
      throw new Error('[ORDERS_CREATE] total_price is required');
    }

    await trx('orders').insert({
      lasyncro_order_id: lasyncroOrderId,
      shop_id: domainEvent.shop_id,
      /**
       * CURRENCY RESOLUTION (CANONICAL-FIRST)
       */
      currency,
      total_price: totalPrice,
      /**
       * SUBTOTAL RESOLUTION (CANONICAL-FIRST)
       */
      subtotal_price: requireMonetary(
        payload.subtotalPrice ??
          (payload.subtotalPriceSet?.shopMoney?.amount != null
            ? Number(payload.subtotalPriceSet.shopMoney.amount)
            : null),
        'subtotal_price'
      ),
      total_tax: requireMonetary(
        payload.totalTax ??
          (payload.totalTaxSet?.shopMoney?.amount != null
            ? Number(payload.totalTaxSet.shopMoney.amount)
            : null),
        'total_tax'
      ),

      order_created_at: canonicalEventTime,
      order_updated_at: canonicalEventTime,
      payment_state: paymentState,
      aggregate_version: 1,
      /**
       * CUSTOMER IDENTITY (CL-INF-01 FIX)
       * -----------------------------------
       * Populated from canonical payload customer.hashedId.
       * Null for guest checkouts — expected and allowed.
       */
      customer_hashed_id: payload.customer?.hashedId ?? null,
      /**
       * SHIPPING REGION (PP3-04)
       * -------------------------
       * Supports both REST and GraphQL Shopify payloads.
       * REST:    shipping_address.province_code / country_code
       * GraphQL: shippingAddress.provinceCode / countryCode
       *
       * Used by shop_alert_rules.rule_type = 'order_from_region'
       * to fire per-order region alerts.
       */
      shipping_province:
        payload.shippingAddress?.provinceCode ??
        payload.shipping_address?.province_code ??
        null,
      shipping_country_code:
        payload.shippingAddress?.countryCode ??
        payload.shipping_address?.country_code ??
        null,

      /**
       * FULL SHIPPING ADDRESS (WM-34)
       * ------------------------------
       * Captured for invoice PDF generation.
       * Supports both REST and GraphQL Shopify payloads.
       * All nullable — digital/gift card orders have no shipping address.
       */
      shipping_name:
        payload.shippingAddress?.name ??
        payload.shipping_address?.name ??
        null,
      shipping_address1:
        payload.shippingAddress?.address1 ??
        payload.shipping_address?.address1 ??
        null,
      shipping_address2:
        payload.shippingAddress?.address2 ??
        payload.shipping_address?.address2 ??
        null,
      shipping_city:
        payload.shippingAddress?.city ??
        payload.shipping_address?.city ??
        null,
      shipping_zip:
        payload.shippingAddress?.zip ??
        payload.shipping_address?.zip ??
        null,
      shipping_phone:
        payload.shippingAddress?.phone ??
        payload.shipping_address?.phone ??
        null,

      created_at: canonicalEventTime,
      updated_at: canonicalEventTime,
    })
    .onConflict('lasyncro_order_id')
    .merge({
      // Update shipping address fields on re-projection — captures data
      // added after initial sync (WM-34: invoice PDF generation).
      shipping_name: payload.shippingAddress?.name ?? payload.shipping_address?.name ?? null,
      shipping_address1: payload.shippingAddress?.address1 ?? payload.shipping_address?.address1 ?? null,
      shipping_address2: payload.shippingAddress?.address2 ?? payload.shipping_address?.address2 ?? null,
      shipping_city: payload.shippingAddress?.city ?? payload.shipping_address?.city ?? null,
      shipping_zip: payload.shippingAddress?.zip ?? payload.shipping_address?.zip ?? null,
      shipping_phone: payload.shippingAddress?.phone ?? payload.shipping_address?.phone ?? null,
      shipping_province: payload.shippingAddress?.provinceCode ?? payload.shipping_address?.province_code ?? null,
      shipping_country_code: payload.shippingAddress?.countryCode ?? payload.shipping_address?.country_code ?? null,
      updated_at: canonicalEventTime,
    });
    debugLog('[ORDER_INSERTED]', { lasyncroOrderId });
    await projectDeliveryCommitment(trx, shopId, lasyncroOrderId, domainEvent.event_payload);
    await projectFinancials();

    /**
     * ALERT RULES EVALUATION (PP3-01, PP3-02)
     * ----------------------------------------
     * Evaluates shop_alert_rules against the new order.
     * Non-blocking — errors logged, never thrown.
     * Runs inside the same transaction for atomicity.
     */
    await evaluateAlertRulesForOrder(trx, {
      lasyncroOrderId,
      shopId: domainEvent.shop_id,
      totalPrice: totalPrice ?? 0,
      shippingProvince:
        payload.shippingAddress?.provinceCode ??
        payload.shipping_address?.province_code ??
        null,
      shippingCountryCode:
        payload.shippingAddress?.countryCode ??
        payload.shipping_address?.country_code ??
        null,
    });

    /**
     * CUSTOMER UPSERT
     * ---------------------------------
     * When a registered customer order arrives, upsert a customer record.
     * Uses external_customer_id = hashed Shopify customer ID.
     * Idempotent — safe on replay.
     * Guest checkouts (no customer) are silently skipped.
     */
    if (payload.customer?.hashedId) {
      await trx('customers')
        .insert({
          shop_id: domainEvent.shop_id,
          external_customer_id: payload.customer.hashedId,
          created_at: canonicalEventTime,
          updated_at: canonicalEventTime,
        })
        .onConflict(['shop_id', 'external_customer_id'])
        .ignore();

      debugLog('[CUSTOMER_UPSERTED]', {
        hashedId: payload.customer.hashedId,
        orderId: lasyncroOrderId,
      });
    }

    const tenantCheck = await trx.raw(
      `SELECT current_setting('app.current_tenant', true) as tenant`
    );

    debugLog('[RLS_TENANT_CHECK]', tenantCheck.rows[0]);

    await trx('external_order_identity_map')
      .insert({
        lasyncro_order_id: lasyncroOrderId,
        shop_id: domainEvent.shop_id,
        platform: 'shopify',
        external_order_id: externalOrderId,
        external_order_name: payload.platformOrderName ?? null,
      })
      /**
       * CONFLICT STRATEGY: MERGE (ORDER IDENTITY)
       * ----------------------------------------
       * Prevents silent drop on duplicate external order.
       * Ensures deterministic replay and idempotent ingestion.
       */
      .onConflict(['shop_id', 'platform', 'external_order_id'])
      .merge({
        updated_at: trx.fn.now(),
        // A stored name is never replaced or cleared by a replay.
        external_order_name: trx.raw('COALESCE(external_order_identity_map.external_order_name, excluded.external_order_name)'),
      });

    /**
     * LINE ITEM INSERT (NEW ORDERS ONLY)
     * -----------------------------------
     * Full insert with all fields.
     * Runs only when order is new.
     * Replay safety for existing orders handled by the
     * unconditional update loop below.
     */
    const lineEdges = Array.isArray(payload.lineItems)
      ? payload.lineItems
      : payload.lineItems?.edges
      ?? payload.line_items
      ?? [];

    /**
     * SHOP-REVIEW-ORDER-INTAKE-CLASSIFICATION-10 — intake accounting.
     * -------------------------------------------------------------------------
     * A Shopify line with no variant identity used to `continue` silently.
     * It is still omitted (there is no valid WMS variant to persist — nothing
     * is fabricated), but the omission is now counted and logged, and an
     * order-level intake exception is persisted after the loop when the order
     * did not fully map. Fatal integrity paths below stay fail-closed and are
     * only annotated with structured diagnostics.
     */
    const sourceLineCount = lineEdges.length;
    let usableLineCount = 0;
    let nonWmsLineCount = 0;

    for (const edge of lineEdges) {
      const li = edge.node ?? edge;
      let variantGid = li.variant?.id ?? li.variantId ?? li.variant_id ?? null;
      if (!variantGid) {
        nonWmsLineCount++;
        console.warn('[ORDER_LINE_INTAKE_EXCEPTION]', {
          shopId: domainEvent.shop_id,
          externalOrderId,
          lasyncroOrderId,
          classification: 'SOURCE_NON_WMS',
          reason: 'NO_VARIANT_ID',
          sourceLineId: li.lineItemId ?? li.id ?? null,
          quantity: li.quantity ?? null,
          hasProductId:
            (li.product?.id ?? li.productId ?? li.product_id ?? null) != null,
          hasSku: (li.sku ?? li.variant?.sku ?? null) != null,
        });
        continue;
      }
      variantGid = String(variantGid);
      const variantId = variantGid.startsWith('gid://')
        ? variantGid
        : `gid://shopify/ProductVariant/${variantGid}`;

      const variantIdentity = await trx('external_product_identity_map')
        .where({ shop_id: domainEvent.shop_id, platform: 'shopify', external_variant_id: variantId })
        .first();

      if (!variantIdentity) {
        // INGESTION_INTEGRITY_ERROR — Shopify supplied a variant id laSyncro
        // cannot resolve. Stays fatal (fail-closed): this order does not
        // progress into WMS. Diagnostics only; no intake-exception row is
        // written because the transaction rolls back on the throw.
        console.error('[ORDER_LINE_INTAKE_EXCEPTION]', {
          shopId: domainEvent.shop_id,
          externalOrderId,
          lasyncroOrderId,
          classification: 'INGESTION_INTEGRITY_ERROR',
          reason: 'VARIANT_IDENTITY_MISSING',
          externalVariantId: variantId,
        });
        throw new Error(
          `[ORDER_LINE_ITEM_VARIANT_IDENTITY_MISSING] shopId=${domainEvent.shop_id} order=${externalOrderId} variant=${variantId}`
        );
      }

      const variantRow = await trx('variants')
        .where({ lasyncro_variant_id: variantIdentity.lasyncro_variant_id })
        .first();

      if (!variantRow) {
        // INGESTION_INTEGRITY_ERROR — resolved identity points at no canonical
        // variant row. Stays fatal (fail-closed). Diagnostics only.
        console.error('[ORDER_LINE_INTAKE_EXCEPTION]', {
          shopId: domainEvent.shop_id,
          externalOrderId,
          lasyncroOrderId,
          classification: 'INGESTION_INTEGRITY_ERROR',
          reason: 'VARIANT_ROW_MISSING',
          externalVariantId: variantId,
          lasyncroVariantId: variantIdentity.lasyncro_variant_id,
        });
        throw new Error(
          `[ORDER_LINE_ITEM_VARIANT_ROW_MISSING] shopId=${domainEvent.shop_id} order=${externalOrderId} variant=${variantId}`
        );
      }

      const quantity = li.quantity ?? 0;
      const unitPrice =
        li.unitPrice != null ? Number(li.unitPrice)
        : li.originalUnitPriceSet?.shopMoney?.amount != null ? Number(li.originalUnitPriceSet.shopMoney.amount)
        : li.price != null ? Number(li.price)
        : 0;

      // Canonical payload uses lineItemId; raw GraphQL uses id
      const lineItemId = li.lineItemId ?? li.id;
      await trx('order_line_items')
        .insert({
          lasyncro_line_item_id: crypto
            .createHash('sha1')
            .update(`${ORDER_UUID_NAMESPACE}:${domainEvent.shop_id}:shopify:${externalOrderId}:line:${lineItemId}`)
            .digest('hex').slice(0, 32)
            .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5'),
          lasyncro_order_id: lasyncroOrderId,
          lasyncro_product_id: variantRow.lasyncro_product_id,
          lasyncro_variant_id: variantIdentity.lasyncro_variant_id,
          title: variantRow.title ?? li.variant?.title ?? li.title ?? '',
          sku: li.sku ?? variantRow.sku ?? null,
          quantity,
          unit_price: unitPrice,
          // Exact after discounts; unit_price is its rounding when a discount does not divide evenly (AMD-2).
          line_total: li.discountedTotal ?? unitPrice * quantity,
          platform: 'shopify',
          external_line_item_id: lineItemId,
          created_at: canonicalEventTime,
          updated_at: canonicalEventTime,
        })
        .onConflict('lasyncro_line_item_id')
        .merge({ external_line_item_id: lineItemId, updated_at: trx.fn.now() })
        .catch((error: any) => {
          // Only this constraint is a data fault of the event itself; every other database error stays fatal.
          if (error?.constraint !== 'order_line_items_platform_external_line_unique') throw error;
          throw new CanonicalContractError(
            'CANONICAL_ORDER_LINE_ID_CONFLICT',
            '[CANONICAL_ORDER_LINE_ID_CONFLICT]'
          );
        });

        // USABLE WMS LINE == a persisted order_line_items row with quantity > 0
        // and a non-null lasyncro_variant_id (same contract as Slice A's
        // HAS_USABLE_WMS_LINE_SQL). lasyncro_variant_id is always set on this
        // path; quantity is the discriminator.
        if (Number(quantity) > 0) usableLineCount++;

        debugLog('[ORDER_LINE_ITEM_INSERT_SUCCESS]', { externalLineItemId: lineItemId });
    }

    /**
     * ORDER-LEVEL INTAKE RESULT (SHOP-REVIEW-ORDER-INTAKE-CLASSIFICATION-10).
     * -------------------------------------------------------------------------
     * Persist an order-level intake exception when the Shopify order did not
     * fully become a WMS-executable order. Two shapes:
     *
     *   sourceLineCount > 0 && usableLineCount === 0
     *     -> NO_USABLE_WMS_LINES (the reproduced reviewer failure)
     *
     *   sourceLineCount > usableLineCount && usableLineCount > 0
     *     -> PARTIALLY_MAPPED. Fail closed: there is NO product contract for a
     *        warehouse batch fulfilling only a hidden subset of a Shopify order
     *        while laSyncro represents it as fully executable (release reserves
     *        every persisted line; shipConfirmation marks the whole order
     *        fulfilled). PART 9 excludes an order with an active intake
     *        exception from READY.
     *
     * Kind is SOURCE_NON_WMS for both: the only non-fatal drop reason on this
     * path is NO_VARIANT_ID; the INGESTION_INTEGRITY_ERROR paths above threw
     * and rolled back, so they never reach here.
     *
     * order_constraints is NOT written — this is an intake condition, not an
     * operational blocker.
     */
    if (sourceLineCount > 0 && usableLineCount === 0) {
      await upsertOrderIntakeException(trx, {
        lasyncroOrderId,
        shopId: domainEvent.shop_id,
        kind: 'SOURCE_NON_WMS',
        reason: 'NO_USABLE_WMS_LINES',
        sourceLineCount,
        usableLineCount,
        detail: { nonWmsLineCount, lineReasons: ['NO_VARIANT_ID'] },
      });
      console.warn('[ORDER_INTAKE_EXCEPTION]', {
        shopId: domainEvent.shop_id,
        externalOrderId,
        lasyncroOrderId,
        kind: 'SOURCE_NON_WMS',
        reason: 'NO_USABLE_WMS_LINES',
        sourceLineCount,
        usableLineCount,
      });
    } else if (sourceLineCount > usableLineCount && usableLineCount > 0) {
      await upsertOrderIntakeException(trx, {
        lasyncroOrderId,
        shopId: domainEvent.shop_id,
        kind: 'SOURCE_NON_WMS',
        reason: 'PARTIALLY_MAPPED',
        sourceLineCount,
        usableLineCount,
        detail: {
          nonWmsLineCount,
          droppedLineCount: sourceLineCount - usableLineCount,
          lineReasons: nonWmsLineCount > 0 ? ['NO_VARIANT_ID'] : [],
        },
      });
      console.warn('[ORDER_INTAKE_EXCEPTION]', {
        shopId: domainEvent.shop_id,
        externalOrderId,
        lasyncroOrderId,
        kind: 'SOURCE_NON_WMS',
        reason: 'PARTIALLY_MAPPED',
        sourceLineCount,
        usableLineCount,
      });
    }
  } // end if (!existingOrder)

  await backfillLineItemIds(trx, shopId, lasyncroOrderId, payload);

    let baselineStatus:
      | 'pending'
      | 'processing'
      | 'fulfilled'
      | 'partially_fulfilled'
      | 'cancelled'
      | 'failed' = 'pending';

    /**
     * FULFILLMENT SOURCE NORMALIZATION
     * --------------------------------
     * Shopify GraphQL + REST mismatch:
     *
     * Possible fields:
     * - displayFulfillmentStatus (GraphQL)
     * - fulfillment_status (REST)
     * - fulfillmentStatus (GraphQL alt)
     */
    const snapshotStatus =
      payload.displayFulfillmentStatus ??
      payload.fulfillmentStatus ??
      payload.fulfillment_status ??
      null;

    const normalizedStatus =
      typeof snapshotStatus === 'string'
        ? snapshotStatus.toLowerCase()
        : null;

    switch (normalizedStatus) {
      case 'fulfilled':
        baselineStatus = 'fulfilled';
        break;

      case 'partial':
      case 'partially_fulfilled':
        baselineStatus = 'partially_fulfilled';
        break;

      case 'unfulfilled':
      case 'null':
        baselineStatus = 'pending';
        break;

      case 'cancelled':
        baselineStatus = 'cancelled';
        break;

      default:
        baselineStatus = 'pending';
    }

    /**
     * INITIAL FULFILLMENT STATE PROJECTION
     * -------------------------------------
     * Derived directly from order creation event.
     * No external service calls allowed.
     */
    await trx('order_fulfillment_status')
      .insert({
        lasyncro_fulfillment_id: crypto.randomUUID(),
        lasyncro_order_id: lasyncroOrderId,
        status: 'pending',
        status_updated_at: new Date(domainEvent.event_time),
        fulfilled_at: null,
      })
      /**
       * CONFLICT STRATEGY: MERGE (CANONICAL ORDER)
       * -----------------------------------------
       * Ensures order row is always up-to-date.
       * Prevents silent drops and guarantees deterministic replay.
       */
      .onConflict('lasyncro_order_id')
      .merge({
        updated_at: trx.fn.now()
      });

    /**
     * PROJECTION TRACE
     */
    /* debugLog('[FULFILLMENT_PROJECTED_INITIAL]', {
      lasyncroOrderId,
    }); */

  try {
    await writeOrderRevenueUnits(lasyncroOrderId, trx);
  } catch (err: any) {

      /**
       * REVENUE UNIT FAILURE IS NON-FATAL
       * ---------------------------------
       * Must NOT break order projection.
       * Revenue can be rebuilt later.
       */
      console.error('[ORDER_REVENUE_UNITS_FAILED]', {
        lasyncroOrderId,
        error: err?.message ?? err,
      });
    }

  const orderRow = await trx('orders')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .select('aggregate_version')
    .first();

  if (!orderRow) {
    /**
     * INVARIANT VIOLATION (FATAL)
     * ---------------------------
     * Order row must exist after insert.
     * Silent continuation here causes an immediate null dereference
     * on orderRow.aggregate_version below — crash is guaranteed.
     *
     * Throwing surfaces the real failure and preserves transaction
     * rollback semantics (event will be retried deterministically).
     */
    console.error('[ORDER_VERSION_MISSING_AFTER_CREATE_FATAL]', {
      lasyncroOrderId,
      shopId: domainEvent.shop_id,
    });
    throw new Error(`[ORDER_VERSION_MISSING_AFTER_CREATE] order=${lasyncroOrderId}`);
  }

  /**
   * RECONCILIATION INTENT CAPTURE (REBUILD SAFE)
   */
  await trx('order_reconciliation_intents')
    .insert({
      lasyncro_order_id: lasyncroOrderId,
      aggregate_version: orderRow.aggregate_version,
      // THREAD A-2 (2026-06-29): shop_id added to this table's base
      // migration (0037) for the new tenant-isolation RLS policy.
      // Required on every insert now — WITH CHECK fails on NULL.
      shop_id: domainEvent.shop_id,
      observed: JSON.stringify({
        observedAt: domainEvent.event_time,
        source: domainEvent.event_type
      }),
      created_at: domainEvent.event_time
    })
    /**
     * CONFLICT STRATEGY: MERGE (EVENT VERSIONING)
     * ------------------------------------------
     * Prevents loss of versioned order events.
     * Ensures idempotent replay and consistent event history.
     */
    .onConflict(['lasyncro_order_id', 'aggregate_version'])
    .merge({
      updated_at: trx.fn.now()
    });

  const countRow = await trx('orders')
    .where({ shop_id: domainEvent.shop_id })
    .count<{ count: string }>('* as count')
    .first();

  const currentCount = Number(countRow?.count ?? 0);

  if (currentCount >= 1) {
    /**
     * POST-COMMIT SIDE EFFECT (CRITICAL)
     * -----------------------------------
     * FirstInsightService.computeAndPersist uses its own DB connection
     * and cannot participate in the projection transaction.
     *
     * Calling it inside the transaction risks:
     * - reading uncommitted order data (sees 0 orders)
     * - firing on a transaction that later rolls back
     *
     * Chaining onto trx.executionPromise ensures:
     * - fires only after commit
     * - order row is visible to the service's own DB read
     */
    const shopIdSnapshot = domainEvent.shop_id;
    trx.executionPromise.then(async () => {
      try {
        await FirstInsightService.computeAndPersist(shopIdSnapshot);
      } catch (err) {
        // Non-fatal: insight delivery can be retried independently.
        console.error('[FIRST_INSIGHT_POST_COMMIT_FAILED]', {
          shopId: shopIdSnapshot,
          error: err,
        });
      }
    });
  }
}

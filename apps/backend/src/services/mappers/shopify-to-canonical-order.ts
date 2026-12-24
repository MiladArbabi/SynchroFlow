//apps/backend/src/services/mappers/shopify-to-canonical-order.ts
import { createHash } from 'crypto';
import type { FT0CanonicalOrder } 
  from '@lasyncro/shared/contracts/ft0-canonical-order';
import { CanonicalContractError } from './canonicalContractError.js';
import { shopifyLineItemGid } from './shopifyLineItemId.js';
import { shopifyOrderName } from '../orders/orderReference.js';

/**
 * Shopify → Canonical Order Mapper (FT0 / FT2 compliant)
 * -----------------------------------------------------
 * Invariants:
 * - No fabricated values
 * - All monetary fields must come from Shopify sets
 * - Temporal fields must reflect actual Shopify timestamps
 * - Missing fields remain null (never defaulted)
 */

export function mapShopifyOrderNodeToCanonical(
  node: any,
  shopId: number
): FT0CanonicalOrder {
  const rawId = node.id ?? node.order_id;

    if (!rawId) {
      console.error('[CANONICAL_ORDER_ID_MISSING]', {
        shopId,
        node,
      });
      throw new CanonicalContractError(
        'CANONICAL_ORDER_ID_MISSING',
        '[CANONICAL_ORDER_ID_MISSING]'
      );
    }

    let orderId = String(rawId);

    if (orderId.startsWith('gid://')) {
      const parts = orderId.split('/');
      orderId = parts[parts.length - 1];
    }

    /**
     * CRITICAL INVARIANT
     * ------------------
     * Canonical layer MUST emit normalized numeric ID.
     */
    if (!/^\d+$/.test(orderId)) {
      throw new CanonicalContractError(
        'CANONICAL_ORDER_INVALID_ID',
        '[CANONICAL_ORDER_INVALID_ID]'
      );
    }

  const currency =
    node.currencyCode ??
    node.currency ??
    node.presentment_currency ??
    node.total_price_set?.shop_money?.currency_code ??
    node.current_total_price_set?.shop_money?.currency_code ??
    null;

  if (!currency) {
    console.error('[CANONICAL_ORDER][CURRENCY_MISSING]', {
      shopifyOrderId: node.id,
      raw: node,
    });

    throw new CanonicalContractError(
      'CANONICAL_ORDER_CURRENCY_MISSING',
      '[CANONICAL_ORDER] currencyCode is required'
    );
  }

  const totalPriceRaw =
    node.totalPriceSet?.shopMoney?.amount ??
    node.total_price_set?.shop_money?.amount ??
    node.current_total_price_set?.shop_money?.amount ??
    node.total_price ??
    node.current_total_price ??
    null;

  if (totalPriceRaw == null) {
    throw new CanonicalContractError(
      'CANONICAL_ORDER_TOTAL_MISSING',
      '[CANONICAL_ORDER] totalPrice missing'
    );
  }

  const totalPrice = Number(totalPriceRaw);

  const subtotalRaw =
    node.subtotalPriceSet?.shopMoney?.amount ??
    node.subtotal_price_set?.shop_money?.amount ??
    node.current_subtotal_price_set?.shop_money?.amount ??
    node.subtotal_price ??
    node.current_subtotal_price ??
    null;

  /**
   * CANONICAL-STRICTNESS-25 — investigated, throw retained
   * ------------------------------------------------------
   * FT0CanonicalOrder declares subtotalPrice nullable, but `orders`
   * .subtotal_price is NOT NULL (0001_sovereign_baseline:117). The SCHEMA is
   * the binding contract; the TS type is the looser of the two. Relaxing this
   * throw was tried and only moved the failure into the insert as an
   * unreadable PG 23502. Real Shopify orders always carry a subtotal.
   */
  if (subtotalRaw == null) {
    throw new CanonicalContractError(
      'CANONICAL_ORDER_SUBTOTAL_MISSING',
      '[CANONICAL_ORDER] subtotalPrice missing'
    );
  }

  const subtotalPrice = Number(subtotalRaw);

  const totalTaxRaw =
    node.totalTaxSet?.shopMoney?.amount ??
    node.total_tax_set?.shop_money?.amount ??
    node.current_total_tax_set?.shop_money?.amount ??
    node.total_tax ??
    node.current_total_tax ??
    null;

  /**
   * CANONICAL-STRICTNESS-25: same as subtotal — `orders`.total_tax is NOT NULL
   * (0001_sovereign_baseline:118). Tax is deliberately NOT a product-logic
   * consideration in laSyncro (no margin, valuation, or display decisions read
   * it); it is stored because the schema requires it and accounting needs it.
   */
  if (totalTaxRaw == null) {
    throw new CanonicalContractError(
      'CANONICAL_ORDER_TAX_MISSING',
      '[CANONICAL_ORDER] totalTax missing'
    );
  }

  const totalTax = Number(totalTaxRaw);

    /**
   * SHOPIFY ORDER SHAPE NORMALIZATION
   * ---------------------------------
   * orders/create webhooks use REST field names while initial sync uses
   * GraphQL field names. Normalize both before building the canonical order
   * so webhook ingestion cannot silently drop addresses or line items.
   */
  const rawShippingAddress =
    node.shippingAddress ??
    node.shipping_address ??
    null;

  const shippingAddress = rawShippingAddress
    ? {
        name: rawShippingAddress.name ?? null,
        address1: rawShippingAddress.address1 ?? null,
        address2: rawShippingAddress.address2 ?? null,
        city: rawShippingAddress.city ?? null,
        zip: rawShippingAddress.zip ?? null,
        phone: rawShippingAddress.phone ?? null,
        provinceCode:
          rawShippingAddress.provinceCode ??
          rawShippingAddress.province_code ??
          null,
        countryCode:
          rawShippingAddress.countryCode ??
          rawShippingAddress.country_code ??
          null,
      }
    : null;

  const rawLineItems = Array.isArray(node.lineItems)
    ? node.lineItems
    : Array.isArray(node.lineItems?.edges)
      ? node.lineItems.edges.map((edge: any) => edge.node ?? edge)
      : Array.isArray(node.line_items)
        ? node.line_items
        : [];

  const lineItemIds = rawLineItems.map((li: any) => {
    const gid = shopifyLineItemGid(li.lineItemId ?? li.id);
    if (!gid) {
      throw new CanonicalContractError(
        'CANONICAL_ORDER_INVALID_LINE_ID',
        '[CANONICAL_ORDER_INVALID_LINE_ID]'
      );
    }
    return gid;
  });

  if (new Set(lineItemIds).size !== lineItemIds.length) {
    throw new CanonicalContractError(
      'CANONICAL_ORDER_DUPLICATE_LINE_ID',
      '[CANONICAL_ORDER_DUPLICATE_LINE_ID]'
    );
  }

  return {
    id: orderId,
    shopId,

    // ── Temporal anchors ─────────────────────────────
    createdAt: node.createdAt ?? null,
    updatedAt: node.updatedAt ?? null,
    processedAt: node.processedAt ?? null,

    // ── Currency ────────────────────────────────────
    currency,

    // ── Monetary completeness (NO inference) ─────────
    totalPrice,

    subtotalPrice,
    totalTax,

        // ── Line items (GraphQL sync + REST webhook) ─────
    lineItems: rawLineItems.map((li: any, index: number) => {
      const unitPriceRaw =
        li.discountedUnitPriceSet?.shopMoney?.amount ??
        li.originalUnitPriceSet?.shopMoney?.amount ??
        li.price_set?.shop_money?.amount ??
        li.price ??
        null;

      /**
       * AMD-2: a line's worth is its price before discounts less every discount given to it, order-level and code
       * discounts included. Shopify lists those per line, in shop currency, for webhooks and synced orders alike;
       * its own discounted unit price leaves order-level discounts out.
       */
      const allocations = li.discount_allocations ?? li.discountAllocations ?? [];
      const discounts = allocations.reduce((sum: number, d: any) => sum + Number(
        d.allocatedAmountSet?.shopMoney?.amount ?? d.amount_set?.shop_money?.amount ?? d.amount ?? 0), 0);
      const undiscounted = li.originalUnitPriceSet?.shopMoney?.amount ?? unitPriceRaw;
      const discountedTotal = discounts > 0 && li.quantity > 0
        ? Number(Math.max(Number(undiscounted) * li.quantity - discounts, 0).toFixed(2))
        : null;

      const totalPriceRaw =
        li.originalTotalSet?.shopMoney?.amount ??
        li.discountedTotalSet?.shopMoney?.amount ??
        li.line_price_set?.shop_money?.amount ??
        li.line_price ??
        null;

      const productId =
        li.product?.id ??
        li.productId ??
        li.product_id ??
        null;

      const variantId =
        li.variant?.id ??
        li.variantId ??
        li.variant_id ??
        null;

      const lineItemId = lineItemIds[index];

      return {
        lineItemId,
        orderId,

        productId:
          productId != null
            ? String(productId)
            : null,

        // Shopify REST sends variant_id; GraphQL sends variant.id.
        variantId:
          variantId != null
            ? String(variantId)
            : null,

        title:
          li.variant?.title ??
          li.title ??
          '',

        sku:
          li.sku ??
          li.variant?.sku ??
          null,

        quantity: li.quantity,

        unitPrice:
          discountedTotal != null
            ? discountedTotal / li.quantity
            : unitPriceRaw != null
              ? Number(unitPriceRaw)
              : null,

        discountedTotal,

        totalPrice:
          totalPriceRaw != null
            ? Number(totalPriceRaw)
            : null,

        estimatedUnitCost: null,

        platform: 'shopify',
        platformLineItemId: lineItemId,
      };
    }),

    // ── Optional / absent signals ───────────────────
    shippingLines: [],
    shippingAddress,
    /**
     * CUSTOMER IDENTITY
     * -----------------------------------
     * Extract Shopify customer GID and hash it deterministically.
     * SHA256(shopId:customerId) — anonymous, non-reversible.
     * Null for guest checkouts (no customer attached to order).
     *
     * Uses synchronous createHash — safe in mapper context.
     */
    customer: (() => {
      const customerId = node.customer?.id;
      if (!customerId) return undefined;
      // createHash imported at top of file
      const raw = String(customerId).replace('gid://shopify/Customer/', '');
      const hashed = createHash('sha256')
        .update(`${shopId}:${raw}`)
        .digest('hex');
      return { hashedId: hashed, customerType: 'registered' as const };
    })(),
    source: node.sourceName ?? null,
    referrerMedium: null,

    // ── Platform identity ───────────────────────────
    platform: 'shopify',
    platformOrderId: orderId, // normalized later in ingestion
    // Release B: the merchant's reference, exactly as Shopify states it.
    platformOrderName: shopifyOrderName(node.name),
  };
}
/**
 * SF-SHIP-S4-CARRIER-INTEROPERABILITY-001 — the ONE purchasing authority for a new label (ratified provider strategy).
 * -------------------------------------------------------------------------------------------------------------
 * Pure decision, no I/O. Precedence:
 *   1. an explicit merchant provider preference (shop_shipping_rules.preferred_provider) is preserved: if it cannot
 *      buy, the purchase is refused — never silently moved to another provider;
 *   2. otherwise Shopify Shipping, when it is eligible, accessible and authorized for this shop;
 *   3. otherwise the merchant's existing Carrier Settings — only when exactly ONE purchasing carrier is active.
 *      Several active carriers without a preference are ambiguous and refused (never "the first row").
 * The customer's delivery commitment is applied afterwards by selectLabelService against THIS authority only, so an
 * incompatible service is refused, not substituted. An attempt's provider is frozen on the attempt (provider_api);
 * reconciliation of an uncertain outcome always uses that provider, whatever the current preference says.
 */

/** Providers SynchroFlow can buy NEW labels with (registered adapters). */
export const PURCHASING_CARRIERS = ['shippo', 'sendcloud', 'shipmondo', 'nshift'] as const;
export type PurchasingCarrier = typeof PURCHASING_CARRIERS[number];
/** Values a merchant may choose as preferred provider. */
export const PROVIDER_PREFERENCES = ['shopify_shipping', ...PURCHASING_CARRIERS] as const;
export type ProviderPreference = typeof PROVIDER_PREFERENCES[number];

/**
 * Shopify Shipping availability for app-initiated purchases. Shopify documents `shippingLabelPurchase` only from Admin
 * API 2026-07 with write_orders + fulfillment-order write scopes and the shop's acceptance of the Shopify Shipping
 * terms. The backend runs 2026-04 with read scopes, and no API-version or scope change is authorized in S4, so
 * eligibility is NOT established and Shopify Shipping is never used as an authority. Never fabricated.
 */
export type ShopifyShippingAvailability =
  | { status: 'eligible' }
  | { status: 'unavailable'; reason: 'ADMIN_API_VERSION' | 'SCOPES' | 'TERMS_NOT_ACCEPTED' | 'UNKNOWN'; detail: string };

export const SHOPIFY_SHIPPING_REQUIRED_API_VERSION = '2026-07';
export function shopifyShippingAvailability(adminApiVersion: string): ShopifyShippingAvailability {
  if (adminApiVersion < SHOPIFY_SHIPPING_REQUIRED_API_VERSION) {
    return { status: 'unavailable', reason: 'ADMIN_API_VERSION',
      detail: `Shopify Shipping label purchase needs Admin API ${SHOPIFY_SHIPPING_REQUIRED_API_VERSION}; this app uses ${adminApiVersion}.` };
  }
  // A newer version alone proves nothing: scopes and the shop's Shopify Shipping terms are not verified here.
  return { status: 'unavailable', reason: 'UNKNOWN', detail: 'Shopify Shipping eligibility for this shop is not verified.' };
}

/**
 * S4/5 — per-shipment Shopify Shipping decision. Shopify Shipping is used only when ALL are established:
 *   the merchant confirmed Shopify Shipping is set up (terms accepted; no API exposes it), the shop granted
 *   write_orders (read-only probe), exactly one parcel, a mapped Shopify Shipping rate for the customer's delivery
 *   commitment, and exactly one open shipping fulfillment order. Anything unknown is NOT eligible. With no explicit
 *   preference an unusable shipment falls back to Carrier Settings BEFORE any purchase; an explicit Shopify Shipping
 *   preference is refused instead (never substituted); an explicit carrier preference never uses Shopify Shipping.
 */
export type ShopifyShippingDecision =
  | { kind: 'use'; fulfillmentOrderId: string; service: { kind: 'service'; code: string } }
  | { kind: 'fallback'; reason: string }
  | { kind: 'refuse'; code: 'LABEL_PREFERRED_PROVIDER_UNAVAILABLE'; reason: string; message: string };

const SS_REASON_TEXT: Record<string, string> = {
  PROVIDER_DISABLED: 'Shopify Shipping purchasing is not activated for this environment',
  NOT_CONFIRMED: 'Shopify Shipping is not confirmed as set up in Settings → Carriers',
  ELIGIBILITY_UNKNOWN: 'Shopify could not be asked whether this shipment is eligible',
  SCOPE_NOT_GRANTED: 'the store has not granted SynchroFlow permission to buy labels (write_orders)',
  FULFILLMENT_ORDER_AMBIGUOUS: 'the order does not have exactly one open Shopify fulfillment order',
  MULTI_PARCEL_UNSUPPORTED: 'orders with more than one package are not supported by Shopify Shipping here yet',
  SERVICE_NOT_MAPPED: 'the customer’s delivery option has no Shopify Shipping rate mapped',
};

export function decideShopifyShipping(p: {
  /** SHOPIFY_SHIPPING_PURCHASE_ENABLED; absent = off. */
  enabled?: boolean;
  preference: string | null; confirmed: boolean; probe: { scopeGranted: boolean; fulfillmentOrderId: string | null } | null;
  parcelCount: number;
  selection: { decision: string; service?: { kind: string; code?: string } };
}): ShopifyShippingDecision {
  if (p.preference && p.preference !== 'shopify_shipping') return { kind: 'fallback', reason: 'OTHER_PROVIDER_PREFERRED' };
  const reason =
    p.enabled !== true ? 'PROVIDER_DISABLED'
    : !p.confirmed ? 'NOT_CONFIRMED'
    : p.parcelCount !== 1 ? 'MULTI_PARCEL_UNSUPPORTED'
    : !(p.selection.decision === 'purchase' && p.selection.service?.kind === 'service' && p.selection.service.code) ? 'SERVICE_NOT_MAPPED'
    : !p.probe ? 'ELIGIBILITY_UNKNOWN'
    : !p.probe.scopeGranted ? 'SCOPE_NOT_GRANTED'
    : !p.probe.fulfillmentOrderId ? 'FULFILLMENT_ORDER_AMBIGUOUS'
    : null;
  if (!reason) {
    return { kind: 'use', fulfillmentOrderId: p.probe!.fulfillmentOrderId!, service: { kind: 'service', code: p.selection.service!.code! } };
  }
  if (p.preference === 'shopify_shipping') {
    return { kind: 'refuse', code: 'LABEL_PREFERRED_PROVIDER_UNAVAILABLE', reason,
      message: `Shopify Shipping is your preferred provider, but it cannot buy this label: ${SS_REASON_TEXT[reason]}. No other carrier is used instead.` };
  }
  return { kind: 'fallback', reason };
}

export type ProviderAuthorityRefusalCode =
  | 'LABEL_CARRIER_NOT_CONFIGURED' | 'LABEL_PROVIDER_AMBIGUOUS' | 'LABEL_PREFERRED_PROVIDER_UNAVAILABLE';

export type ProviderAuthority =
  | { decision: 'authority'; carrierCode: PurchasingCarrier; basis: 'preference' | 'single_configured' }
  | { decision: 'refuse'; code: ProviderAuthorityRefusalCode; message: string };

const isPurchasing = (c: string): c is PurchasingCarrier => (PURCHASING_CARRIERS as readonly string[]).includes(c);

export function resolvePurchasingAuthority(p: {
  activeCarriers: string[];
  preference: string | null;
  shopifyShipping: ShopifyShippingAvailability;
}): ProviderAuthority {
  const active = [...new Set(p.activeCarriers)].filter(isPurchasing).sort();
  const refuse = (code: ProviderAuthorityRefusalCode, message: string): ProviderAuthority => ({ decision: 'refuse', code, message });

  if (p.preference) {
    if (p.preference === 'shopify_shipping') {
      // Eligible Shopify Shipping would be the authority, but no Shopify Shipping adapter can buy here yet.
      return refuse('LABEL_PREFERRED_PROVIDER_UNAVAILABLE', p.shopifyShipping.status === 'unavailable'
        ? `Shopify Shipping is your preferred provider, but labels cannot be bought with it from SynchroFlow yet (${p.shopifyShipping.detail}) No other carrier is used instead. Buy the label in Shopify, or choose another provider in Settings → Carriers.`
        : 'Shopify Shipping is your preferred provider, but SynchroFlow cannot buy Shopify Shipping labels yet. No other carrier is used instead.');
    }
    if (!active.includes(p.preference as PurchasingCarrier)) {
      return refuse('LABEL_PREFERRED_PROVIDER_UNAVAILABLE',
        `Your preferred provider (${p.preference}) is not connected in Settings → Carriers. No other carrier is used instead.`);
    }
    return { decision: 'authority', carrierCode: p.preference as PurchasingCarrier, basis: 'preference' };
  }
  // Default preference: eligible Shopify Shipping. Not purchasable here even when eligible, so it never becomes the
  // authority by default; the merchant's Carrier Settings decide (ratified strategy step 3).
  if (active.length === 0) {
    return refuse('LABEL_CARRIER_NOT_CONFIGURED', 'No active carrier is configured for this shop. Set one up in Settings → Carriers before buying labels.');
  }
  if (active.length > 1) {
    return refuse('LABEL_PROVIDER_AMBIGUOUS',
      `More than one carrier is connected (${active.join(', ')}). Choose the provider that buys labels in Settings → Carriers; no label is bought until then.`);
  }
  return { decision: 'authority', carrierCode: active[0], basis: 'single_configured' };
}

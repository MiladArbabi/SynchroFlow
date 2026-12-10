// apps/backend/src/services/wms/carriers/labelPurchaseGuard.ts
//
// SF-PACK-B2-1-CARRIER-PURCHASE-GUARD-027 — server-side, fail-closed switch for NEW paid carrier-label purchases.
//
// Limited Pack MVP: Shippo / Sendcloud purchasing stays OFF until provider sandbox certification (021).
// Purchasing is enabled ONLY when the deployment environment sets CARRIER_LABEL_PURCHASE_ENABLED to the exact
// string "true". Unset, empty, "false" or any other value (e.g. "TRUE", "1", "yes") means DISABLED; a value
// other than unset / "" / "false" is additionally logged once as invalid configuration.
//
// It is a deployment setting, never a merchant setting: nothing in Settings → Carriers or any API request can
// change it. It gates only the paid purchase request. Label reuse, status reads, lookup-only reconciliation and
// owner/admin resolution do not purchase and are not gated.

export const LABEL_PURCHASE_DISABLED = 'LABEL_PURCHASE_DISABLED';
export const LABEL_PURCHASE_ENV = 'CARRIER_LABEL_PURCHASE_ENABLED';

export const LABEL_PURCHASE_DISABLED_MESSAGE =
  'Buying shipping labels in SynchroFlow is turned off while the carrier integration is being certified. ' +
  'Create the shipping label in your carrier’s own tool for this order.';

let warnedInvalid: string | null = null;

/** True only for CARRIER_LABEL_PURCHASE_ENABLED === "true". Read on every call (no caching of the decision). */
export function isLabelPurchaseEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[LABEL_PURCHASE_ENV];
  if (raw === 'true') return true;
  if (raw !== undefined && raw !== '' && raw !== 'false' && warnedInvalid !== raw) {
    warnedInvalid = raw;
    console.warn('[CARRIER_LABEL_PURCHASE_CONFIG_INVALID]', { variable: LABEL_PURCHASE_ENV, accepted: ['true', 'false'], purchasing: 'disabled' });
  }
  return false;
}

export class LabelPurchaseDisabledError extends Error {
  readonly code = LABEL_PURCHASE_DISABLED;
  constructor() { super(LABEL_PURCHASE_DISABLED_MESSAGE); this.name = 'LabelPurchaseDisabledError'; }
}

/** Backstop placed immediately before every charge-capable provider call. Throws before any request is sent. */
export function assertLabelPurchaseEnabled(): void {
  if (!isLabelPurchaseEnabled()) throw new LabelPurchaseDisabledError();
}

/**
 * SF-SHIP-S4 — provider-specific activation for native Shopify Shipping purchases. Disabled unless exactly 'true',
 * independently of CARRIER_LABEL_PURCHASE_ENABLED (both must be on). Off → shipments fall back to Carrier Settings
 * before any Shopify call (an explicit Shopify Shipping preference is refused); existing attempts still reconcile.
 * Must stay off until live Shopify Shipping certification has passed.
 */
export const SHOPIFY_SHIPPING_PURCHASE_ENV = 'SHOPIFY_SHIPPING_PURCHASE_ENABLED';
export function isShopifyShippingPurchaseEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[SHOPIFY_SHIPPING_PURCHASE_ENV] === 'true';
}

/**
 * SF-SHIP-S4 attempt 11 — provider-specific activation for new purchases, default OFF, independent of the global
 * switch (both must be on). Off → the purchase is refused before any attempt or request; it never moves to another
 * provider. Reconciliation of existing attempts is unaffected. Shippo/Sendcloud are governed by the global switch.
 */
export const PROVIDER_PURCHASE_ENVS: Readonly<Record<string, string>> = {
  shopify_shipping: SHOPIFY_SHIPPING_PURCHASE_ENV, nshift: 'NSHIFT_PURCHASE_ENABLED', shipmondo: 'SHIPMONDO_PURCHASE_ENABLED',
};
export const LABEL_PROVIDER_NOT_ACTIVATED = 'LABEL_PROVIDER_NOT_ACTIVATED';
export function isProviderPurchaseEnabled(carrierCode: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const key = PROVIDER_PURCHASE_ENVS[carrierCode];
  return key ? env[key] === 'true' : true;
}

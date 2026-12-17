/**
 * SF-L2-SHOPIFY-WEBHOOK-RELIABILITY-001 (WR-04) — canonical Shopify Admin API version.
 * Must equal shopify.app.toml [webhooks] api_version (asserted by
 * tests/contract/shopify-webhook-subscription-ownership.contract.test.ts).
 */
export const SHOPIFY_ADMIN_API_VERSION = '2026-04';

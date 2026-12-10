export const SHOPIFY_REQUIRED_SCOPES = [
  'read_products',
  'read_orders',
  'read_customers',
  'read_inventory',
  'write_inventory',
  'read_locations',
  'read_fulfillments',
  'write_fulfillments',
  'read_merchant_managed_fulfillment_orders',
  'write_merchant_managed_fulfillment_orders',
] as const;

export const SHOPIFY_REQUIRED_SCOPE_STRING =
  SHOPIFY_REQUIRED_SCOPES.join(',');

/**
 * SF-SHIP-S4 (owner-authorized): OPTIONAL scopes (shopify.app.toml [access_scopes].optional_scopes). Never requested at
 * install / reconnect; requested only through Shopify's optional-scope consent URL when the merchant enables Shopify
 * Shipping. Declined or revoked → Shopify Shipping is not used (checked live before every purchase); external carriers
 * are unaffected.
 */
export const SHOPIFY_OPTIONAL_SCOPES = ['write_orders'] as const;

/** Shopify's documented optional-scope request URL (Shopify-managed installation). */
export function buildOptionalScopeRequestUrl(shopDomain: string, clientId: string, scopes: readonly string[]): string {
  const store = shopDomain.replace(/\.myshopify\.com$/i, '');
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(store)) throw new Error('Invalid shop domain');
  return `https://admin.shopify.com/store/${store}/oauth/install?client_id=${encodeURIComponent(clientId)}`
    + `&optional_scopes=${encodeURIComponent(scopes.join(','))}`;
}

export function normalizeAndValidateShopifyGrantedScopes(
  rawScope: unknown
): string {
  if (typeof rawScope !== 'string' || !rawScope.trim()) {
    throw new Error('SHOPIFY_GRANTED_SCOPES_MISSING');
  }

  const grantedScopeSet = new Set(
  rawScope
    .split(',')
    .map((scope) => scope.trim())
    .filter(Boolean)
);

// Shopify write grants imply their corresponding read capability.
// Persist the effective grant set so local scope state matches
// currentAppInstallation.accessScopes rather than only the compact
// token-response representation.
if (grantedScopeSet.has('write_orders')) {
  grantedScopeSet.add('read_orders');
}

if (grantedScopeSet.has('write_inventory')) {
  grantedScopeSet.add('read_inventory');
}

if (grantedScopeSet.has('write_fulfillments')) {
  grantedScopeSet.add('read_fulfillments');
}

if (
  grantedScopeSet.has(
    'write_merchant_managed_fulfillment_orders'
  )
) {
  grantedScopeSet.add(
    'read_merchant_managed_fulfillment_orders'
  );
}

const grantedScopes =
  Array.from(grantedScopeSet).sort();

const missingScopes =
  SHOPIFY_REQUIRED_SCOPES.filter(
    (scope) => !grantedScopeSet.has(scope)
  );

  if (missingScopes.length > 0) {
    throw new Error(
      `SHOPIFY_REQUIRED_SCOPES_MISSING:${missingScopes.join(',')}`
    );
  }

  return grantedScopes.join(',');
}
/**
 * How an order is named to a merchant: Shopify's order name, exactly as Shopify states it (custom prefix and suffix
 * included). It is never derived from the numeric ID. An order whose name is not yet known shows its Shopify ID,
 * labelled as an ID, so it can still be located. Mirrors apps/backend/src/services/orders/orderReference.ts.
 */
export function orderReference(
  name: string | null | undefined,
  externalOrderId: string | null | undefined,
  lasyncroOrderId: string | null | undefined,
): string {
  if (name) return name;
  if (externalOrderId) return `ID ${externalOrderId}`;
  return lasyncroOrderId ? lasyncroOrderId.slice(0, 8).toUpperCase() : '—';
}

/**
 * The one identity of a Shopify order line: `gid://shopify/LineItem/<id>` (contract 031 C1).
 * REST webhooks state the bare number and GraphQL states the GID; both normalize to the GID, so stored
 * numeric rows and incoming IDs compare equal. Anything else is not a line identity and yields null.
 */
export function shopifyLineItemGid(value: unknown): string | null {
  if (typeof value === 'number' ? !Number.isSafeInteger(value) : typeof value !== 'string') return null;
  const match = /^(?:gid:\/\/shopify\/LineItem\/)?([1-9]\d*)$/.exec(String(value));
  return match ? `gid://shopify/LineItem/${match[1]}` : null;
}

/** Both forms a stored `external_line_item_id` can hold for one line. */
export function storedLineItemIdForms(gid: string): string[] {
  return [gid, gid.slice(gid.lastIndexOf('/') + 1)];
}

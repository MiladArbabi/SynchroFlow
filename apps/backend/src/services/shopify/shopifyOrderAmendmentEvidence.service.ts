/**
 * Read-only evidence questions asked before an amendment is recorded. Nothing here writes, and nothing here
 * authorizes a physical change.
 */
import type { Knex } from 'knex';

const lineGid = (value: unknown): string | null => {
  const match = /^(?:gid:\/\/shopify\/LineItem\/)?([1-9]\d*)$/.exec(String(value ?? ''));
  return match ? `gid://shopify/LineItem/${match[1]}` : null;
};

/** Creation-event lines that explicitly carried no variant identity (GraphQL or REST shape). */
async function linesPlacedWithoutVariant(
  trx: Knex.Transaction, shopId: number, externalOrderId: string
): Promise<Set<string>> {
  const events = await trx('domain_events')
    .where({ shop_id: shopId })
    .whereIn('event_type', ['orders/create', 'orders/sync'])
    .whereRaw(`event_payload->>'id' IN (?, ?)`, [externalOrderId, `gid://shopify/Order/${externalOrderId}`])
    .select('event_payload');

  const found = new Set<string>();
  for (const { event_payload: payload } of events) {
    const lines = Array.isArray(payload?.lineItems)
      ? payload.lineItems
      : payload?.lineItems?.edges ?? payload?.line_items ?? [];
    for (const edge of lines) {
      const line = edge?.node ?? edge;
      const withoutVariant = line?.variant === null || line?.variant_id === null || line?.variantId === null;
      const id = lineGid(line?.lineItemId ?? line?.id);
      if (withoutVariant && id) found.add(id);
    }
  }
  return found;
}

/**
 * Lines that are not warehouse obligations: never stored, no variant in Shopify now, and either nothing left to
 * fulfil on that line, or a placed line whose own creation payload carried no variant. An order-level intake
 * exception names no line, so it is deliberately not evidence.
 */
export async function nonCatalogLineIds(
  trx: Knex.Transaction,
  input: { shopId: number; externalOrderId: string; snapshot: any; agreements: any[]; storedIds: Set<string> }
): Promise<Set<string>> {
  const candidates = input.snapshot.lineItems.edges
    .map((e: any) => e.node)
    .filter((n: any) => n.variant === null && !input.storedIds.has(n.id));

  const excluded = new Set<string>(
    candidates.filter((n: any) => n.unfulfilledQuantity === 0).map((n: any) => n.id)
  );
  if (excluded.size === candidates.length) return excluded;

  const placed = new Set<string>(input.agreements
    .filter(a => a.reason === 'ORDER')
    .flatMap(a => a.sales.edges)
    .map((e: any) => e.node.lineItem?.id));
  const evidenced = await linesPlacedWithoutVariant(trx, input.shopId, input.externalOrderId);
  for (const n of candidates) {
    if (placed.has(n.id) && evidenced.has(n.id)) excluded.add(n.id);
  }
  return excluded;
}

// ── recorded versus current commercial evidence ──────────────────────────────

const decimal = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const [whole, fraction = ''] = String(value).split('.');
  return `${whole}.${fraction.padEnd(6, '0')}`;
};
const amount = (money: any) => decimal(money?.shopMoney?.amount);
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function saleEvidence(sale: any, lineItemId: unknown) {
  return JSON.stringify([
    sale.id, sale.actionType, sale.lineType, sale.quantity ?? null, lineItemId ?? null,
    amount(sale.totalAmount), amount(sale.totalTaxAmount),
    amount(sale.totalDiscountAmountBeforeTaxes), amount(sale.totalDiscountAmountAfterTaxes),
  ]);
}

const currentAgreements = (agreements: any[]) => new Map<string, string>(
  agreements.map(a => ({ id: a.id as string, value: JSON.stringify([
    a.reason, a.sales.edges.map((e: any) => e.node).sort(byId).map((s: any) => saleEvidence(s, s.lineItem?.id)),
  ]) })).map(a => [a.id, a.value]));

const recordedAgreements = (payload: any) => new Map<string, string>(
  (payload.agreements as any[]).map(a => [a.id, JSON.stringify([
    a.reason, [...a.sales].sort(byId).map((s: any) => saleEvidence(s, s.lineItemId)),
  ])]));

export async function recordedAmendmentEvidence(
  trx: Knex.Transaction, shopId: number, revisionHash: string | null
): Promise<any | null> {
  if (!revisionHash) return null;
  const event = await trx('domain_events')
    .where({
      shop_id: shopId,
      event_type: 'orders/amendment_applied',
      external_event_id: `system:shopify:${revisionHash}:amendment`,
    })
    .first('event_payload');
  return event?.event_payload ?? null;
}

const TOTAL_FIELDS = {
  subtotal: 'currentSubtotalPriceSet', total: 'currentTotalPriceSet',
  tax: 'currentTotalTaxSet', discounts: 'currentTotalDiscountsSet',
} as const;

/**
 * Whether Shopify states something commercially new. An order never stamped is only changed by an ORDER_EDIT:
 * refunds and returns are already owned by the refund rows.
 */
export function hasNewCommercialEvidence(
  input: { stamped: boolean; recorded: any | null; snapshot: any; agreements: any[] }
): boolean {
  if (!input.stamped) return input.agreements.some(a => a.reason === 'ORDER_EDIT');
  const { recorded, snapshot } = input;
  if (!recorded) return true;
  if (recorded.currency !== snapshot.currencyCode) return true;
  if (Object.entries(TOTAL_FIELDS).some(([key, field]) =>
    decimal(recorded.current_totals?.[key]) !== amount(snapshot[field]))) return true;
  const before = recordedAgreements(recorded);
  const after = currentAgreements(input.agreements);
  return before.size !== after.size || [...after].some(([id, value]) => before.get(id) !== value);
}

/**
 * Same Shopify revision, different content: accepted only when every recorded agreement is unchanged and the
 * sole additions are refunds or returns (Shopify need not advance updatedAt for them). Anything else is a
 * genuine conflict.
 */
export function onlyAddsRefundEvidence(recorded: any | null, snapshot: any, agreements: any[]): boolean {
  if (!recorded || recorded.currency !== snapshot.currencyCode) return false;
  const before = recordedAgreements(recorded);
  const after = currentAgreements(agreements);
  if ([...before].some(([id, value]) => after.get(id) !== value)) return false;
  const added = agreements.filter(a => !before.has(a.id));
  return added.length > 0 && added.every(a => a.reason === 'REFUND' || a.reason === 'RETURN');
}

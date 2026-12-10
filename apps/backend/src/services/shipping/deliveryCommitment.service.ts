import type { Knex } from 'knex';

/**
 * SF-SHIP-S3-LABEL-INTELLIGENCE-001 (S3-1) — customer-selected delivery commitments.
 * --------------------------------------------------------------------------------
 * Sources (Admin API 2026-04, read_orders / fulfillment-order read scopes already granted):
 *   rest_webhook      orders/create REST payload `shipping_lines[]` (title, code, source, carrier_identifier, …).
 *   graphql_snapshot  the authoritative single-order snapshot (orders/updated and label-time refresh):
 *                     Order.shippingLines + FulfillmentOrder.deliveryMethod { methodType, serviceCode, … }.
 * The bulk initial-sync orders query is deliberately unchanged (its requested query cost is unverified);
 * such orders have NO commitment row until a snapshot records one — "unknown", never fabricated.
 *
 * Kinds:  shipping      a shipping line / SHIPPING or PICKUP_POINT delivery method exists
 *         non_shipping  every fulfillment order's delivery method is PICK_UP, LOCAL, RETAIL or NONE
 *         absent        the source authoritatively carried no shipping line and no delivery method
 * Fence: a row is replaced only by a source at least as new; at equal time a REST payload never replaces a
 * snapshot (the snapshot also carries the fulfillment-order delivery method).
 */

export type DeliveryCommitment = {
  commitment_kind: 'shipping' | 'non_shipping' | 'absent';
  method_type: string | null;
  service_code: string | null;
  service_title: string | null;
  service_source: string | null;
  carrier_identifier: string | null;
  delivery_category: string | null;
  presented_name: string | null;
  min_delivery_at: string | null;
  max_delivery_at: string | null;
  shipping_lines: Array<Record<string, unknown>>;
};

const NON_SHIPPING_METHODS = new Set(['PICK_UP', 'LOCAL', 'RETAIL', 'NONE']);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const iso = (v: unknown): string | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);

function fromLines(lines: Array<Record<string, any>>, methods: Array<Record<string, any>>): DeliveryCommitment {
  const active = lines.filter((l) => l.is_removed !== true);
  const primary = active[0] ?? null;
  const methodTypes = [...new Set(methods.map((m) => str(m.methodType)).filter((m): m is string => !!m))];
  // Conflicting fulfillment-order methods are recorded as MIXED; selection refuses them (ambiguous).
  const methodType = methodTypes.length === 1 ? methodTypes[0] : methodTypes.length > 1 ? 'MIXED' : null;
  const method = methods.find((m) => str(m.methodType) === methodType) ?? null;
  let kind: DeliveryCommitment['commitment_kind'];
  if (methodType && methodType !== 'MIXED' && NON_SHIPPING_METHODS.has(methodType)) kind = 'non_shipping';
  else if (primary || methodType) kind = 'shipping';
  else kind = 'absent';
  return {
    commitment_kind: kind,
    method_type: methodType,
    service_code: str(primary?.code) ?? str(method?.serviceCode),
    service_title: str(primary?.title),
    service_source: str(primary?.source),
    carrier_identifier: str(primary?.carrier_identifier),
    delivery_category: str(primary?.delivery_category),
    presented_name: str(method?.presentedName),
    min_delivery_at: iso(method?.minDeliveryDateTime),
    max_delivery_at: iso(method?.maxDeliveryDateTime),
    shipping_lines: active.map((l) => ({
      title: str(l.title), code: str(l.code), source: str(l.source), carrier_identifier: str(l.carrier_identifier),
      delivery_category: str(l.delivery_category), price: l.price ?? null, currency: l.currency ?? null,
    })),
  };
}

/** orders/create (REST) payload. Returns null when the payload did not carry `shipping_lines` at all (unknown). */
export function commitmentFromRestOrder(raw: any): DeliveryCommitment | null {
  if (!raw || !Array.isArray(raw.shipping_lines)) return null;
  return fromLines(raw.shipping_lines.map((l: any) => ({
    title: l?.title, code: l?.code, source: l?.source, carrier_identifier: l?.carrier_identifier,
    delivery_category: l?.delivery_category, is_removed: l?.is_removed === true,
    price: l?.price ?? null, currency: l?.price_set?.shop_money?.currency_code ?? null,
  })), []);
}

/** GraphQL order snapshot (GET_ORDER_SNAPSHOT_QUERY). Null when the snapshot did not carry the fields. */
export function commitmentFromGraphqlSnapshot(order: any): DeliveryCommitment | null {
  const lineEdges = order?.shippingLines?.edges;
  const foEdges = order?.fulfillmentOrders?.edges;
  if (!Array.isArray(lineEdges) || !Array.isArray(foEdges)) return null;
  // A truncated connection cannot prove absence or uniqueness: fail closed as unknown.
  if (order.shippingLines.pageInfo?.hasNextPage === true || order.fulfillmentOrders.pageInfo?.hasNextPage === true) return null;
  const lines = lineEdges.map((e: any) => e?.node ?? {}).map((n: any) => ({
    title: n.title, code: n.code, source: n.source, carrier_identifier: n.carrierIdentifier,
    delivery_category: n.deliveryCategory, is_removed: n.isRemoved === true,
    price: n.originalPriceSet?.shopMoney?.amount ?? null, currency: n.originalPriceSet?.shopMoney?.currencyCode ?? null,
  }));
  const methods = foEdges.map((e: any) => e?.node?.deliveryMethod).filter((m: any) => m && typeof m === 'object');
  return fromLines(lines, methods);
}

/** Fenced upsert. Returns whether the stored commitment changed. */
export async function recordDeliveryCommitment(
  trx: Knex.Transaction,
  p: { shopId: number; orderId: string; commitment: DeliveryCommitment | null; sourceKind: 'rest_webhook' | 'graphql_snapshot'; sourceUpdatedAt: unknown },
): Promise<'recorded' | 'stale' | 'skipped'> {
  const at = iso(p.sourceUpdatedAt);
  if (!p.commitment || !at) return 'skipped';
  const c = p.commitment;
  const row = {
    shop_id: p.shopId, lasyncro_order_id: p.orderId, commitment_kind: c.commitment_kind, method_type: c.method_type,
    service_code: c.service_code, service_title: c.service_title, service_source: c.service_source,
    carrier_identifier: c.carrier_identifier, delivery_category: c.delivery_category, presented_name: c.presented_name,
    min_delivery_at: c.min_delivery_at, max_delivery_at: c.max_delivery_at, shipping_lines: JSON.stringify(c.shipping_lines),
    source_kind: p.sourceKind, source_updated_at: at,
  };
  const res = await trx.raw(
    `INSERT INTO order_delivery_commitments AS cur (${Object.keys(row).join(', ')}, recorded_at)
     VALUES (${Object.keys(row).map(() => '?').join(', ')}, now())
     ON CONFLICT (shop_id, lasyncro_order_id) DO UPDATE SET
       ${Object.keys(row).filter((k) => k !== 'shop_id' && k !== 'lasyncro_order_id').map((k) => `${k} = EXCLUDED.${k}`).join(', ')},
       recorded_at = now()
     WHERE cur.source_updated_at < EXCLUDED.source_updated_at
        OR (cur.source_updated_at = EXCLUDED.source_updated_at
            AND NOT (cur.source_kind = 'graphql_snapshot' AND EXCLUDED.source_kind = 'rest_webhook'))
     RETURNING 1`,
    Object.values(row),
  );
  return res.rows.length > 0 ? 'recorded' : 'stale';
}

export async function readDeliveryCommitment(trx: Knex.Transaction, shopId: number, orderId: string) {
  return trx('order_delivery_commitments').where({ shop_id: shopId, lasyncro_order_id: orderId }).first();
}

/**
 * Label-time refresh of an UNKNOWN commitment from the authoritative single-order snapshot (read-only Shopify
 * GraphQL; no external effect). Used only when no commitment row exists, e.g. an order from the bulk initial
 * sync. Any failure leaves the commitment unknown, and selection then refuses (fail closed).
 */
export type OrderSnapshotFetcher = (shopId: number, externalOrderGid: string) => Promise<any>;

let snapshotFetcherOverride: OrderSnapshotFetcher | null = null;
/** Test seam: deterministic snapshot source (never used in production code paths). */
export function setOrderSnapshotFetcherForTests(fetcher: OrderSnapshotFetcher | null) { snapshotFetcherOverride = fetcher; }

async function defaultSnapshotFetcher(shopId: number, externalOrderGid: string): Promise<any> {
  const { resolveShopifyAdminCredentialForConsumer } = await import('../shopify/shopifyAdminCredentialConsumer.service.js');
  const { createShopifyGraphQLClient } = await import('../shopify/shopifyClient.service.js');
  const { collectShopifyOrderSnapshot } = await import('../shopify/shopifyPagination.service.js');
  const credential = await resolveShopifyAdminCredentialForConsumer({ shopId, now: new Date() });
  if (credential.kind !== 'READY') throw new Error('DELIVERY_COMMITMENT_REFRESH_AUTHORITY_UNAVAILABLE');
  const client = createShopifyGraphQLClient({ shopId, platformShopName: credential.shopDomain, accessToken: credential.accessToken });
  return collectShopifyOrderSnapshot({ client, orderId: externalOrderGid, signal: AbortSignal.timeout(15_000) });
}

export async function refreshDeliveryCommitment(
  shopId: number, orderId: string, tenantTx: <T>(fn: (trx: Knex.Transaction) => Promise<T>) => Promise<T>,
): Promise<'recorded' | 'stale' | 'skipped' | 'unavailable'> {
  const identity = await tenantTx((trx) => trx('external_order_identity_map')
    .where({ shop_id: shopId, lasyncro_order_id: orderId, platform: 'shopify' }).first('external_order_id'));
  if (!identity?.external_order_id || !/^[1-9]\d*$/.test(String(identity.external_order_id))) return 'unavailable';
  let snapshot: any;
  try {
    snapshot = await (snapshotFetcherOverride ?? defaultSnapshotFetcher)(shopId, `gid://shopify/Order/${identity.external_order_id}`);
  } catch (err) {
    console.warn('[DELIVERY_COMMITMENT_REFRESH_FAILED]', { shopId, orderId, error: err instanceof Error ? err.message : String(err) });
    return 'unavailable';
  }
  return tenantTx((trx) => recordDeliveryCommitment(trx, {
    shopId, orderId, commitment: commitmentFromGraphqlSnapshot(snapshot), sourceKind: 'graphql_snapshot', sourceUpdatedAt: snapshot?.updatedAt,
  }));
}

/**
 * C01 — bulk order synchronization: record the commitment of every order in one GET_ORDER_DELIVERY_QUERY page.
 * Orders not (yet) known to SynchroFlow are skipped; the per-order fence keeps newer webhook / snapshot data.
 */
export async function recordDeliveryCommitmentsFromOrderPage(
  trx: Knex.Transaction, shopId: number, edges: Array<{ node?: any }>,
): Promise<{ recorded: number; stale: number; skipped: number }> {
  const out = { recorded: 0, stale: 0, skipped: 0 };
  const byExternal = new Map<string, any>();
  for (const e of edges) {
    const m = /^gid:\/\/shopify\/Order\/(\d+)$/.exec(String(e?.node?.id ?? ''));
    if (m) byExternal.set(m[1], e.node);
  }
  if (byExternal.size === 0) return out;
  const ids = await trx('external_order_identity_map')
    .where({ shop_id: shopId, platform: 'shopify' }).whereIn('external_order_id', [...byExternal.keys()])
    .select('external_order_id', 'lasyncro_order_id');
  for (const row of ids) {
    const node = byExternal.get(String(row.external_order_id));
    const r = await recordDeliveryCommitment(trx, { shopId, orderId: row.lasyncro_order_id,
      commitment: commitmentFromGraphqlSnapshot(node), sourceKind: 'graphql_snapshot', sourceUpdatedAt: node?.updatedAt });
    out[r] += 1;
  }
  out.skipped += byExternal.size - ids.length;
  return out;
}

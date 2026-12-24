import { Knex } from 'knex';
import { isAddressScannable, locationScanIdentity } from '@lasyncro/shared';
import { loadLocationAddresses } from '../../services/inventory/locationAddress.service.js';
import {
  rankSearchResults,
  SearchCandidate,
  SearchResult,
  SearchResultType,
} from './searchRanking.js';
import { presentPaymentStatus, presentTotal } from '../../services/shopify/shopifyOrderFinancials.service.js';
import { orderReference } from '../../services/orders/orderReference.js';

const SOURCE_LIMIT = 12;
const RESULT_LIMIT = 6;

/**
 * MI-D27 — a category narrows the backend SOURCE fan-out (extending the
 * existing `type` contract), so the six-result cap is applied only after the
 * category is chosen, never to a merged list truncated beforehand.
 */
export type SearchCategory = SearchResultType;
const ADDRESS_SEED_LIMIT = 24;
const ADDRESS_CANDIDATE_LIMIT = 60;
export const SEARCH_CATEGORIES: readonly SearchCategory[] = ['order', 'variant', 'batch', 'location'];

function searchTerm(query: string): string {
  return query
    .trim()
    .replace(/^#\s*/, '')
    .replace(/^order\s+/i, '')
    .replace(/^(product|sku|batch|location)\s+/i, '')
    .trim();
}

function variantLabel(row: {
  product_title: string | null;
  variant_title: string | null;
}): string {
  const productTitle = row.product_title?.trim();
  const variantTitle = row.variant_title?.trim();

  if (productTitle && variantTitle && variantTitle !== 'Default Title') {
    return `${productTitle} - ${variantTitle}`;
  }

  return productTitle || variantTitle || 'Untitled variant';
}

export async function searchOperationalEntities(
  trx: Knex.Transaction,
  shopId: number,
  query: string,
  entityType?: SearchCategory,
  options: { locations?: boolean } = {}
): Promise<SearchResult[]> {
  const q = searchTerm(query);
  if (q.length < 2) return [];

  const like = `%${q}%`;
  const prefix = `${q}%`;
  const wants = (category: SearchCategory) => !entityType || entityType === category;

  const orders = !wants('order') ? [] : await trx('external_order_identity_map as eim')
    .join('orders as o', function joinOrders() {
      this.on('o.lasyncro_order_id', 'eim.lasyncro_order_id')
        .andOn('o.shop_id', 'eim.shop_id');
    })
    .leftJoin('order_fulfillment_status as ofs', 'ofs.lasyncro_order_id', 'o.lasyncro_order_id')
    .where('eim.shop_id', shopId)
    .andWhere(function orderMatches() {
      this.whereILike('eim.external_order_name', like)
        .orWhereILike('eim.external_order_id', like);
    })
    .select(
      'eim.lasyncro_order_id',
      'eim.external_order_id',
      'eim.external_order_name',
      trx.raw(`${presentPaymentStatus()} AS payment_state`),
      'ofs.status as fulfillment_status',
      trx.raw(`${presentTotal()} AS total_price`),
      'o.currency'
    )
    .orderByRaw(
      `CASE
        WHEN ltrim(eim.external_order_name, '#') ILIKE ? OR eim.external_order_id = ? THEN 0
        WHEN ltrim(eim.external_order_name, '#') ILIKE ? OR eim.external_order_id ILIKE ? THEN 1
        ELSE 2
      END`,
      [q, q, prefix, prefix]
    )
    .orderBy('eim.external_order_id', 'asc')
    .limit(SOURCE_LIMIT);

  const variants = !wants('variant') ? [] : await trx('variants as v')
    .join('products as p', function joinProducts() {
      this.on('p.lasyncro_product_id', 'v.lasyncro_product_id')
        .andOn('p.shop_id', 'v.shop_id');
    })
    .where('v.shop_id', shopId)
    .andWhere(function variantMatches() {
      this.whereILike('v.sku', like)
        .orWhereILike('v.title', like)
        .orWhereILike('p.title', like)
        .orWhereILike('v.barcode', like)
        .orWhereILike('v.lasyncro_barcode', like);
    })
    .select(
      'v.lasyncro_variant_id',
      'v.sku',
      'v.title as variant_title',
      'v.barcode',
      'v.lasyncro_barcode',
      'p.title as product_title'
    )
    .orderBy('p.title', 'asc')
    .orderBy('v.title', 'asc')
    .limit(SOURCE_LIMIT);

  const batches = !wants('batch') ? [] : await trx('pick_batches')
    .where('shop_id', shopId)
    .whereNotIn('status', ['pack_complete', 'cancelled'])
    .andWhereRaw('pick_batch_id::text ILIKE ?', [like])
    .select('pick_batch_id', 'status', 'release_trigger')
    .orderByRaw(
      `CASE
        WHEN pick_batch_id::text = ? THEN 0
        WHEN pick_batch_id::text ILIKE ? THEN 1
        ELSE 2
      END`,
      [q, prefix]
    )
    .orderBy('released_at', 'desc')
    .limit(SOURCE_LIMIT);

  // MI-D27 / MI-D21 — Location discovery reuses existing location identities
  // (location_code and barcode override) exactly as stored; warehouse roots
  // are not inspectable locations. Only callers the controller authorized for
  // spatial inspection receive this source.
  const locations = !(wants('location') && options.locations) ? [] : await trx('warehouse_locations')
    .where('shop_id', shopId)
    .whereNot('type', 'warehouse')
    .andWhere(function locationMatches() {
      this.whereILike('location_code', like).orWhereILike('barcode', like);
    })
    .select('location_code', 'type', 'zone_type', 'barcode', 'active')
    .orderByRaw(
      `CASE
        WHEN location_code = ? OR barcode = ? THEN 0
        WHEN location_code ILIKE ? OR barcode ILIKE ? THEN 1
        ELSE 2
      END`,
      [q, q, prefix, prefix]
    )
    .orderBy('location_code', 'asc')
    .limit(SOURCE_LIMIT);
  // MI-D26 closure — discovery by the DISPLAYED address (tenant-scoped; the
  // address is never an identity and scan resolution is untouched).
  //
  // Exact: a displayed address always ends with the location's own code at a
  // '-' segment boundary (shared formatter), so the only possible exact
  // matches are locations whose code is such a suffix of the query. That set
  // is bounded by the query's own segments — no arbitrary truncation — and
  // each is confirmed by the shared formatter before it is kept.
  const exactAddressRows: typeof locations = [];
  if (wants('location') && options.locations && q.includes('-')) {
    const suffixes = q.split('-').map((_, i, parts) => parts.slice(i).join('-')).filter((x) => x.length > 0);
    const exactSeeds = await trx('warehouse_locations')
      .where('shop_id', shopId)
      .whereNot('type', 'warehouse')
      .whereRaw('upper(location_code) = ANY(?::text[])', [suffixes.map((x) => x.toUpperCase())])
      .select('location_code', 'type', 'zone_type', 'barcode', 'active')
      .orderBy('location_code', 'asc');
    const exactAddresses = await loadLocationAddresses(trx, shopId, exactSeeds.map((row) => row.location_code as string));
    for (const row of exactSeeds) {
      if ((exactAddresses.get(row.location_code) ?? '').toUpperCase() === q.toUpperCase()) exactAddressRows.push(row);
    }

    // Partial: bounded seeds (codes inside the query) plus their direct
    // children, kept only if the formatted address contains the query.
    const seen = new Set([...locations, ...exactAddressRows].map((row) => row.location_code as string));
    const contained = trx('warehouse_locations')
      .where('shop_id', shopId)
      .whereNot('type', 'warehouse')
      .whereRaw('length(location_code) >= 2 AND strpos(upper(?), upper(location_code)) > 0', [q])
      .select('location_code')
      .limit(ADDRESS_SEED_LIMIT);
    const nearby = await trx('warehouse_locations')
      .where('shop_id', shopId)
      .whereNot('type', 'warehouse')
      .where((builder) => {
        builder.whereIn('location_code', contained.clone()).orWhereIn('parent_location_code', contained.clone());
      })
      .select('location_code', 'type', 'zone_type', 'barcode', 'active')
      .orderBy('location_code', 'asc')
      .limit(ADDRESS_CANDIDATE_LIMIT);
    const fresh = nearby.filter((row) => !seen.has(row.location_code));
    const freshAddresses = await loadLocationAddresses(trx, shopId, fresh.map((row) => row.location_code as string));
    const needle = q.toUpperCase();
    for (const row of fresh) {
      if ((freshAddresses.get(row.location_code) ?? '').toUpperCase().includes(needle)) locations.push(row);
    }
  }
  // Exact displayed addresses first, so the bounded source limit can never
  // drop them before ranking; direct identity matches keep their SQL order.
  const exactIds = new Set(exactAddressRows.map((row) => row.location_code as string));
  locations.splice(0, locations.length,
    ...[...exactAddressRows, ...locations.filter((row) => !exactIds.has(row.location_code))].slice(0, SOURCE_LIMIT));

  // MI-D26 — results are named by the shared full address; identity unchanged.
  const addresses = await loadLocationAddresses(trx, shopId, locations.map((row) => row.location_code as string));

  const candidates: SearchCandidate[] = [
    ...orders.map((row) => ({
      type: 'order' as const,
      id: row.lasyncro_order_id as string,
      label: orderReference(row.external_order_name, row.external_order_id, row.lasyncro_order_id),
      secondary: row.payment_state ?? null,
      meta: row.currency && row.total_price ? `${row.currency} ${row.total_price}` : row.fulfillment_status ?? null,
      // The query is matched without its leading '#', so the name is listed in both forms.
      identifiers: [row.external_order_name, row.external_order_name?.replace(/^#/, ''), row.external_order_id].filter(Boolean),
      text: [row.payment_state, row.fulfillment_status].filter(Boolean),
      match: 'text' as const,
    })),
    ...variants.map((row) => ({
      type: 'variant' as const,
      id: row.lasyncro_variant_id as string,
      label: variantLabel(row),
      secondary: row.sku ?? row.barcode ?? row.lasyncro_barcode ?? null,
      meta: row.barcode ?? row.lasyncro_barcode ?? null,
      identifiers: [row.sku, row.barcode, row.lasyncro_barcode].filter(Boolean),
      text: [row.product_title, row.variant_title].filter(Boolean),
      match: 'text' as const,
    })),
    ...batches.map((row) => ({
      type: 'batch' as const,
      id: row.pick_batch_id as string,
      label: row.pick_batch_id as string,
      secondary: row.status ?? null,
      meta: row.release_trigger ?? null,
      identifiers: [row.pick_batch_id],
      text: [row.status, row.release_trigger].filter(Boolean),
      match: 'text' as const,
    })),
    ...locations.map((row) => {
      const address = addresses.get(row.location_code) ?? row.location_code;
      // MI-D25 — a generated address is never presented as scannable: name the
      // existing scan identity whenever the address is not one of them.
      const meta = isAddressScannable(address, row)
        ? (row.barcode && row.barcode !== row.location_code ? row.barcode : null)
        : `SCAN ${locationScanIdentity(row)}`;
      return {
        type: 'location' as const,
        id: row.location_code as string,
        label: address,
        secondary: [row.type, row.zone_type, row.active === false ? 'inactive' : null].filter(Boolean).join(' · ') || null,
        meta,
        identifiers: [row.location_code, row.barcode].filter(Boolean),
        text: [address],
        addresses: [address],
        match: 'text' as const,
      };
    }),
  ];

  return rankSearchResults(query, candidates, RESULT_LIMIT);
}

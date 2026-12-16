// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 3 — MI-D08 / MI-D09.
//
// The ONE contract that names an exact-location stock record and matches a
// contextual product query against it. Used by every map consumer (Floor
// Planning, Overview, Products) so names and matches never drift.
//
// Rules:
// - A display name is product + variant. A variant title is NEVER presented
//   as a SKU, and a SKU is never presented as a name.
// - A query matches product name, variant name or SKU by substring
//   (case-insensitive), and a supplier / laSyncro barcode only exactly.
// - Matching reads exact-location inventory records as they are: fully
//   reserved, zero and negative records still record the product there.
//   A location with no record is unknown and never matches.

export interface ProductRecordLike {
  product_title?: string | null;
  variant_title?: string | null;
  sku?: string | null;
  barcode?: string | null;
  lasyncro_barcode?: string | null;
}

const SHOPIFY_DEFAULT_VARIANT = 'default title';

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Variant title worth showing: not Shopify's placeholder, not a repeat of the product. */
export function meaningfulVariantTitle(record: ProductRecordLike): string | null {
  const variant = clean(record.variant_title);
  const product = clean(record.product_title);
  if (!variant || variant.toLowerCase() === SHOPIFY_DEFAULT_VARIANT) return null;
  if (product && variant.toLowerCase() === product.toLowerCase()) return null;
  return variant;
}

/** "Product · Variant", the variant alone, or an honest unnamed label — never the SKU. */
export function productDisplayName(record: ProductRecordLike): string {
  const product = clean(record.product_title);
  const variant = meaningfulVariantTitle(record);
  if (product && variant) return `${product} · ${variant}`;
  return product ?? variant ?? 'Unnamed product';
}

/** Name plus the actual SKU, explicitly labelled: "Blue Mug · Large · SKU MUG-L". */
export function productStockLabel(record: ProductRecordLike): string {
  const sku = clean(record.sku);
  return sku ? `${productDisplayName(record)} · SKU ${sku}` : productDisplayName(record);
}

/** Normalised query, or null when it is too short to be meaningful. */
export function normalizeProductQuery(query: string | null | undefined): string | null {
  const normalized = (query ?? '').trim().toLowerCase();
  return normalized.length >= 2 ? normalized : null;
}

/** `query` must come from normalizeProductQuery. */
export function variantMatchesProductQuery(record: ProductRecordLike, query: string): boolean {
  const textual = [record.product_title, record.variant_title, record.sku];
  if (textual.some((value) => clean(value)?.toLowerCase().includes(query))) return true;
  return [record.barcode, record.lasyncro_barcode].some((value) => clean(value)?.toLowerCase() === query);
}

/** Location codes whose exact-location records hold a product matching `query`. */
export function productMatchLocationCodes(
  inspection: Readonly<Record<string, { variants: readonly ProductRecordLike[] }>> | undefined,
  query: string | null | undefined,
): Set<string> {
  const normalized = normalizeProductQuery(query);
  const codes = new Set<string>();
  if (!normalized || !inspection) return codes;
  for (const [code, detail] of Object.entries(inspection)) {
    if (detail.variants.some((variant) => variantMatchesProductQuery(variant, normalized))) codes.add(code);
  }
  return codes;
}

// ── MI-D08 closure — truthful match semantics ──────────────────────────────
// A match is a RECORD of the product at a location, not proof of stock. Each
// matching location is classified from its matching records only:
//   negative       — any matching record is negative (signed discrepancy)
//   zero           — recorded at zero on hand: NOT physical presence, not marked
//   fully_reserved — on hand, none available
//   in_stock       — on hand with availability
// Placed locations without any record are unknown, never "no match".
export type ProductMatchState = 'in_stock' | 'fully_reserved' | 'negative' | 'zero';

export interface ProductMatchSummary {
  /** false when no inventory inspection is loaded: the result is unknown. */
  available: boolean;
  byCode: Map<string, ProductMatchState>;
  counts: Record<ProductMatchState, number>;
  /** Codes to mark on the map: stock and discrepancies, never zero records. */
  markedCodes: Set<string>;
  /** Placed locations with no inventory record at all. */
  unknown: number;
}

interface QuantityRecord extends ProductRecordLike {
  on_hand_quantity: number;
  available_quantity: number;
  reserved_quantity: number;
}

export function classifyProductMatches(
  inspection: Readonly<Record<string, { variants: readonly QuantityRecord[] }>> | undefined,
  query: string | null | undefined,
  placedLocationCodes: Iterable<string> = [],
): ProductMatchSummary {
  const counts: Record<ProductMatchState, number> = { in_stock: 0, fully_reserved: 0, negative: 0, zero: 0 };
  const byCode = new Map<string, ProductMatchState>();
  const markedCodes = new Set<string>();
  const normalized = normalizeProductQuery(query);
  if (!inspection) return { available: false, byCode, counts, markedCodes, unknown: 0 };
  // Only placed map locations are search results; frames (e.g. the warehouse
  // root) and unplaced records are not locations a merchant can be sent to.
  const placed = new Set(placedLocationCodes);
  let unknown = 0;
  for (const code of placed) if (!(code in inspection)) unknown += 1;
  if (!normalized) return { available: true, byCode, counts, markedCodes, unknown };
  for (const [code, detail] of Object.entries(inspection)) {
    if (placed.size > 0 && !placed.has(code)) continue;
    const matching = detail.variants.filter((variant) => variantMatchesProductQuery(variant, normalized));
    if (!matching.length) continue;
    const onHand = matching.reduce((sum, r) => sum + r.on_hand_quantity, 0);
    const available = matching.reduce((sum, r) => sum + r.available_quantity, 0);
    const state: ProductMatchState = matching.some((r) => r.on_hand_quantity < 0 || r.available_quantity < 0)
      ? 'negative'
      : onHand === 0 ? 'zero'
      : available <= 0 ? 'fully_reserved'
      : 'in_stock';
    byCode.set(code, state);
    counts[state] += 1;
    if (state !== 'zero') markedCodes.add(code);
  }
  return { available: true, byCode, counts, markedCodes, unknown };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One truthful sentence for the search status line. */
export function describeProductMatches(summary: ProductMatchSummary): string {
  if (!summary.available) return 'Stock information unavailable · product search needs stock records';
  const { counts } = summary;
  const parts: string[] = [];
  if (summary.markedCodes.size === 0) parts.push('No location holds a matching product');
  if (counts.in_stock) parts.push(`${plural(counts.in_stock, 'location', 'locations')} with stock`);
  if (counts.fully_reserved) parts.push(`${counts.fully_reserved} fully reserved`);
  if (counts.negative) parts.push(`${counts.negative} negative (discrepancy)`);
  if (counts.zero) parts.push(`${counts.zero} recorded at zero, not marked`);
  if (summary.unknown) parts.push(`${plural(summary.unknown, 'location', 'locations')} unknown`);
  return parts.join(' · ');
}

// ── UX-C12 / UX-C14 — map product search: suggestions and per-location matches ──
// Both read the same exact-location records and matching rule as the map
// highlight, so suggestions, highlighted locations and anchored lists agree.

interface VariantQuantityRecord extends QuantityRecord {
  lasyncro_variant_id: string;
}

/** "Large · SKU MUG-L", "SKU PLT", or null — the line under the product name. */
function variantDetail(record: ProductRecordLike): string | null {
  const parts = [meaningfulVariantTitle(record), clean(record.sku) ? `SKU ${clean(record.sku)}` : null].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

export interface ProductSuggestion {
  variantId: string;
  title: string;
  detail: string | null;
  /** Map locations holding a record of this variant. */
  locations: number;
  /** Signed on-hand sum across those locations. */
  onHand: number;
}

/** Compact, bounded variant suggestions for a 2+ character query, in map scope. */
export function productSuggestions(
  inspection: Readonly<Record<string, { variants: readonly VariantQuantityRecord[] }>> | undefined,
  query: string | null | undefined,
  scope: ReadonlySet<string> | null,
  limit = 6,
): ProductSuggestion[] {
  const normalized = normalizeProductQuery(query);
  if (!normalized || !inspection) return [];
  const byVariant = new Map<string, ProductSuggestion>();
  for (const [code, detail] of Object.entries(inspection)) {
    if (scope && !scope.has(code)) continue;
    for (const record of detail.variants) {
      if (!variantMatchesProductQuery(record, normalized)) continue;
      const existing = byVariant.get(record.lasyncro_variant_id);
      if (existing) { existing.locations += 1; existing.onHand += record.on_hand_quantity; continue; }
      byVariant.set(record.lasyncro_variant_id, {
        variantId: record.lasyncro_variant_id,
        title: clean(record.product_title) ?? productDisplayName(record),
        detail: variantDetail(record),
        locations: 1,
        onHand: record.on_hand_quantity,
      });
    }
  }
  return [...byVariant.values()]
    .sort((a, b) => a.title.localeCompare(b.title) || (a.detail ?? '').localeCompare(b.detail ?? ''))
    .slice(0, limit);
}

export interface LocationProductMatch {
  variantId: string;
  title: string;
  detail: string | null;
  /** Local, signed quantities at this location only. */
  quantity: string;
  critical: boolean;
}

/** The matching variants recorded at ONE location, with their local quantities. */
export function locationProductMatches(
  variants: readonly VariantQuantityRecord[],
  query: string | null | undefined,
): LocationProductMatch[] {
  const normalized = normalizeProductQuery(query);
  if (!normalized) return [];
  return variants.filter((record) => variantMatchesProductQuery(record, normalized)).map((record) => ({
    variantId: record.lasyncro_variant_id,
    title: clean(record.product_title) ?? productDisplayName(record),
    detail: variantDetail(record),
    quantity: `${record.on_hand_quantity.toLocaleString()} on hand · ${record.available_quantity.toLocaleString()} available`,
    critical: record.on_hand_quantity < 0 || record.available_quantity < 0,
  }));
}

// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 3 — MI-D08 / MI-D09.
// One shared contract names stock records and matches a product query
// (name, variant, SKU or barcode) against exact-location inventory records.
import {
  productDisplayName,
  variantMatchesProductQuery,
  productMatchLocationCodes,
  normalizeProductQuery,
} from '@lasyncro/shared';

const v = (over: Record<string, unknown> = {}) => ({
  lasyncro_variant_id: 'v1', product_title: 'Blue Mug', variant_title: 'Large', sku: 'MUG-L',
  barcode: '0123456789012', lasyncro_barcode: 'LSP-000042',
  on_hand_quantity: 3, available_quantity: 1, reserved_quantity: 2, ...over,
});

describe('MI-D09 — meaningful names; a variant title is never a SKU', () => {
  it('names product and variant, never the SKU', () => {
    expect(productDisplayName(v())).toBe('Blue Mug · Large');
  });
  it('drops Shopify "Default Title" and a variant title equal to the product title', () => {
    expect(productDisplayName(v({ variant_title: 'Default Title' }))).toBe('Blue Mug');
    expect(productDisplayName(v({ variant_title: 'Blue Mug' }))).toBe('Blue Mug');
  });
  it('falls back to the variant title, then an honest unnamed label — never the SKU', () => {
    expect(productDisplayName(v({ product_title: null }))).toBe('Large');
    expect(productDisplayName(v({ product_title: null, variant_title: null }))).toBe('Unnamed product');
  });
});

describe('MI-D08 — product query matching', () => {
  it('needs at least two meaningful characters', () => {
    expect(normalizeProductQuery(' m ')).toBeNull();
    expect(normalizeProductQuery('  Mu ')).toBe('mu');
  });
  it.each([
    ['product name', 'blue mug'],
    ['variant name', 'large'],
    ['SKU (partial)', 'mug-'],
    ['supplier barcode (exact)', '0123456789012'],
    ['laSyncro barcode (exact, any case)', 'lsp-000042'],
  ])('matches by %s', (_l, q) => {
    expect(variantMatchesProductQuery(v(), normalizeProductQuery(q)!)).toBe(true);
  });
  it('does not match a barcode fragment (barcodes are exact identities)', () => {
    expect(variantMatchesProductQuery(v(), normalizeProductQuery('0123456')!)).toBe(false);
  });
  it('does not match unrelated text', () => {
    expect(variantMatchesProductQuery(v(), normalizeProductQuery('teapot')!)).toBe(false);
  });
});

describe('MI-D08 — matching locations from exact-location records only', () => {
  const inspection = {
    'BIN-A': { on_hand_quantity: 3, available_quantity: 1, reserved_quantity: 2, variants: [v()] },
    // Fully reserved, zero and negative records are still real records of the product.
    'BIN-R': { on_hand_quantity: 2, available_quantity: 0, reserved_quantity: 2, variants: [v({ on_hand_quantity: 2, available_quantity: 0, reserved_quantity: 2 })] },
    'BIN-Z': { on_hand_quantity: 0, available_quantity: 0, reserved_quantity: 0, variants: [v({ on_hand_quantity: 0, available_quantity: 0, reserved_quantity: 0 })] },
    'BIN-N': { on_hand_quantity: -1, available_quantity: -1, reserved_quantity: 0, variants: [v({ on_hand_quantity: -1, available_quantity: -1, reserved_quantity: 0 })] },
    'BIN-X': { on_hand_quantity: 5, available_quantity: 5, reserved_quantity: 0, variants: [v({ lasyncro_variant_id: 'v2', product_title: 'Teapot', variant_title: null, sku: 'TEA', barcode: null, lasyncro_barcode: null })] },
  };
  it('returns every location holding a matching record, whatever its quantity state', () => {
    expect([...productMatchLocationCodes(inspection, 'mug-l')].sort()).toEqual(['BIN-A', 'BIN-N', 'BIN-R', 'BIN-Z']);
  });
  it('unknown inspection yields no matches (absence is unknown, not a match)', () => {
    expect(productMatchLocationCodes(undefined, 'mug').size).toBe(0);
  });
  it('a too-short query yields no matches', () => {
    expect(productMatchLocationCodes(inspection, 'm').size).toBe(0);
  });
});

// ── Package 3 closure — truthful search-result semantics ─────────────────────
import { classifyProductMatches, describeProductMatches } from '@lasyncro/shared';

describe('MI-D08 closure — match classification never calls a zero record stock', () => {
  const rec = (on: number, av: number, re: number, over: Record<string, unknown> = {}) =>
    ({ on_hand_quantity: on, available_quantity: av, reserved_quantity: re, variants: [v({ on_hand_quantity: on, available_quantity: av, reserved_quantity: re, ...over })] });
  const inspection = {
    'IN-1': rec(3, 1, 2), 'IN-2': rec(4, 4, 0),
    'RES-1': rec(2, 0, 2),
    'NEG-1': rec(-1, -1, 0),
    'ZERO-1': rec(0, 0, 0),
    'OTHER': rec(5, 5, 0, { product_title: 'Teapot', variant_title: null, sku: 'TEA', barcode: null, lasyncro_barcode: null }),
  };
  const placed = ['IN-1', 'IN-2', 'RES-1', 'NEG-1', 'ZERO-1', 'OTHER', 'UNK-1', 'UNK-2'];

  it('classifies each matching location by its matching records', () => {
    const r = classifyProductMatches(inspection, 'mug-l', placed);
    expect(Object.fromEntries(r.byCode)).toEqual({ 'IN-1': 'in_stock', 'IN-2': 'in_stock', 'RES-1': 'fully_reserved', 'NEG-1': 'negative', 'ZERO-1': 'zero' });
    expect(r.counts).toEqual({ in_stock: 2, fully_reserved: 1, negative: 1, zero: 1 });
    expect(r.unknown).toBe(2);
  });
  it('marks stock and discrepancies on the map, but not zero records', () => {
    expect([...classifyProductMatches(inspection, 'mug-l', placed).markedCodes].sort()).toEqual(['IN-1', 'IN-2', 'NEG-1', 'RES-1']);
  });
  it('describes every category truthfully', () => {
    expect(describeProductMatches(classifyProductMatches(inspection, 'mug-l', placed)))
      .toBe('2 locations with stock · 1 fully reserved · 1 negative (discrepancy) · 1 recorded at zero, not marked · 2 locations unknown');
  });
  it('a product only recorded at zero is not described as held anywhere', () => {
    const r = classifyProductMatches({ 'ZERO-1': inspection['ZERO-1'] }, 'mug-l', ['ZERO-1']);
    expect(r.markedCodes.size).toBe(0);
    expect(describeProductMatches(r)).toBe('No location holds a matching product · 1 recorded at zero, not marked');
  });
  it('without stock data the result is unknown, not empty', () => {
    expect(describeProductMatches(classifyProductMatches(undefined, 'mug', placed))).toBe('Stock information unavailable · product search needs stock records');
  });
});

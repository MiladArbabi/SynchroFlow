// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C12 / UX-C14 — shared product search helpers.
import { productSuggestions, locationProductMatches } from '../../../modules/shared/src/contracts/location-product';

const v = (id: string, product: string, variant: string | null, sku: string | null, onHand: number, available = onHand, reserved = 0) => ({
  lasyncro_variant_id: id, product_title: product, variant_title: variant, sku, barcode: null, lasyncro_barcode: null,
  on_hand_quantity: onHand, available_quantity: available, reserved_quantity: reserved,
});
const INSPECTION = {
  'A-1': { variants: [v('v1', 'Blue Mug', 'Large', 'MUG-L', 5), v('v2', 'Blue Mug', 'Small', 'MUG-S', 0)] },
  'A-2': { variants: [v('v1', 'Blue Mug', 'Large', 'MUG-L', 3, 1, 2)] },
  'B-1': { variants: [v('v3', 'Red Plate', null, 'PLT', -2, -2)] },
  'OFF': { variants: [v('v1', 'Blue Mug', 'Large', 'MUG-L', 99)] },
};

describe('productSuggestions (UX-C12)', () => {
  it('needs 2+ characters', () => {
    expect(productSuggestions(INSPECTION, 'm', new Set(['A-1']))).toEqual([]);
  });
  it('one suggestion per exact variant within map scope, with truthful local totals', () => {
    expect(productSuggestions(INSPECTION, 'mug', new Set(['A-1', 'A-2', 'B-1']))).toEqual([
      { variantId: 'v1', title: 'Blue Mug', detail: 'Large · SKU MUG-L', locations: 2, onHand: 8 },
      { variantId: 'v2', title: 'Blue Mug', detail: 'Small · SKU MUG-S', locations: 1, onHand: 0 },
    ]);
  });
  it('is bounded', () => {
    expect(productSuggestions(INSPECTION, 'mug', new Set(['A-1', 'A-2']), 1)).toHaveLength(1);
  });
});

describe('locationProductMatches (UX-C14)', () => {
  it('lists the matching variants at one location with local quantities and discrepancy tone', () => {
    expect(locationProductMatches(INSPECTION['A-2'].variants, 'mug-l')).toEqual([
      { variantId: 'v1', title: 'Blue Mug', detail: 'Large · SKU MUG-L', quantity: '3 on hand · 1 available', critical: false },
    ]);
    expect(locationProductMatches(INSPECTION['B-1'].variants, 'plate')).toEqual([
      { variantId: 'v3', title: 'Red Plate', detail: 'SKU PLT', quantity: '-2 on hand · -2 available', critical: true },
    ]);
    expect(locationProductMatches(INSPECTION['A-1'].variants, 'x')).toEqual([]);
  });
});

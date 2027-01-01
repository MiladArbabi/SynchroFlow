import { projectOverviewStock, stockQuality } from '../../../../apps/frontend/src/pages/overview/overviewMapStock';
import type { LocationStockDetail, WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, type: WarehouseZone['type'], parent_location_code: string | null, positioned = true): WarehouseZone => ({
  location_code, type, parent_location_code, active: true, barcode: null, children_count: 0,
  position_x: positioned ? 1 : null, position_y: positioned ? 1 : null, width: 1, depth: 1, orientation: 0,
  rack_levels: 1, zone_type: null, dock_face: null,
});
const stock = (on_hand_quantity: number, available_quantity: number, reserved_quantity: number, id = 'variant-1'): LocationStockDetail => ({
  on_hand_quantity, available_quantity, reserved_quantity,
  variants: [{lasyncro_variant_id: id, sku: id, product_title: 'Product', variant_title: 'Variant', on_hand_quantity, available_quantity, reserved_quantity}],
});

describe('Overview signed stock inspection', () => {
  it('exposes independent typed quantities for pinned SKU and parent inspection', () => {
    const zones = [zone('P', 'shelf', null), zone('B', 'bin', 'P')];
    const inspection = {P: stock(0, 0, 0, 'parent'), B: stock(-2, -3, 1, 'child')};
    const child = projectOverviewStock(zones, inspection, 'B', false).pulses.B;
    expect(child.table?.columns).toEqual(['Product', 'On hand', 'Available', 'Reserved']);
    expect(child.table?.rows[0]).toEqual(expect.objectContaining({label: 'Total', values: [-2, -3, 1]}));
    expect(child.table?.rows).toContainEqual({label: 'Product · Variant · SKU child', variantId: 'child', values: [-2, -3, 1], tone: 'critical'});
    const parent = projectOverviewStock(zones, inspection, 'P', true).pulses.P;
    expect(parent.table?.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({label: 'Total', values: [-2, -3, 1]}),
      expect.objectContaining({label: 'P', values: [0, 0, 0]}),
      expect.objectContaining({label: 'B', values: [-2, -3, 1], tone: 'critical'}),
    ]));
    expect(parent.qualification).toBe('Last loaded');
  });
  it('distinguishes signed discrepancy, confirmed empty, normal fully reserved, and missing evidence', () => {
    const zones = [zone('P', 'shelf', null), zone('NEG', 'bin', 'P'), zone('ZERO', 'bin', 'P'), zone('RESERVED', 'bin', 'P'), zone('UNKNOWN', 'bin', 'P')];
    const inspection = {NEG: stock(-2, -2, 0), ZERO: stock(0, 0, 0), RESERVED: stock(5, 0, 5)};
    const result = projectOverviewStock(zones, inspection, 'NEG', false);
    expect(stockQuality(inspection.NEG)).toBe('Phantom');
    expect(stockQuality(inspection.ZERO)).toBe('Physically empty');
    expect(stockQuality(inspection.RESERVED)).toBe('Fully reserved');
    expect(result.presentation.NEG.state).toBe('critical');
    expect(result.presentation.ZERO.state).toBe('neutral');
    expect(result.presentation.RESERVED.state).toBe('neutral');
    // C5 (owner, 2026-12-25): unknown stock is inspectable, says so, and claims no quantity.
    expect(result.pulses.UNKNOWN.rows).toEqual([{label: 'Stock', value: 'No stock record'}]);
    expect(result.presentation.UNKNOWN).toBeUndefined();
    expect(result.pulses.NEG.rows).toEqual(expect.arrayContaining([{label: 'On hand', value: '-2 units'}]));
    expect(result.pulses.NEG.rows).toEqual(expect.arrayContaining([{label: 'Available', value: '-2 units'}]));
  });

  it('says an answer without a record is the last loaded one after a failed refresh', () => {
    const bin = [zone('B', 'bin', null)];
    expect(projectOverviewStock(bin, {}, null, true).pulses.B).toMatchObject({ qualification: 'Last loaded', rows: [{label: 'Stock', value: 'No stock record'}] });
    expect(projectOverviewStock(bin, {}, null, false).pulses.B.qualification).toBeUndefined();
    expect(projectOverviewStock(bin, undefined, null, true).pulses.B).toMatchObject({ qualification: undefined, rows: [{label: 'Stock', value: 'Unavailable'}] });
  });

  it('aggregates recorded descendants once and reports unpositioned unknown descendants', () => {
    const zones = [zone('P', 'shelf', null), zone('B', 'bin', 'P'), zone('C', 'bin', 'B', false), zone('U', 'bin', 'P', false)];
    const result = projectOverviewStock(zones, {P: stock(1, 1, 0), B: stock(2, 1, 1), C: stock(3, 3, 0)}, 'P', true);
    expect(result.pulses.P.rows).toEqual(expect.arrayContaining([
      {label: 'Recorded sum (partial)', value: '6 on hand · 5 available · 1 reserved'},
      {label: 'No stock record', value: '1 location'},
    ]));
    expect(result.pulses.P.qualification).toBe('Last loaded');
    expect(result.pulses.P.rows.some(row => row.label === 'U' && row.value === 'No stock record')).toBe(true);
  });
  it('prioritizes negative variants in the bounded hover while retaining every pinned variant', () => {
    const variants = Array.from({length: 22}, (_, i) => ({
      lasyncro_variant_id: `variant-${i}`, sku: `LONG-SKU-${i}-` + 'X'.repeat(80),
      product_title: 'Product', variant_title: `Variant ${i}`,
      on_hand_quantity: i === 21 ? -3 : 1, available_quantity: i === 21 ? -3 : 1, reserved_quantity: 0,
    }));
    const detail: LocationStockDetail = {on_hand_quantity: 18, available_quantity: 18, reserved_quantity: 0, variants};
    const result = projectOverviewStock([zone('B', 'bin', null)], {B: detail}, 'B', false);
    expect(result.presentation.B.state).toBe('critical');
    expect(result.pulses.B.preview).toHaveLength(3);
    // MI-D10: the compact hover names the product; the SKU belongs to the pinned detail.
    expect(result.pulses.B.preview?.[0].label).toBe('Product · Variant 21');
    expect(result.pulses.B.previewRemainder).toBe(19);
    for (const variant of variants) expect(result.pulses.B.rows.filter(row => row.label === `Product · ${variant.variant_title} · SKU ${variant.sku}`)).toHaveLength(1);
  });

  it('labels an entirely unknown parent total unknown instead of reporting zero', () => {
    const result = projectOverviewStock([zone('P', 'shelf', null), zone('B', 'bin', 'P')], {}, 'P', false);
    expect(result.pulses.P.rows).toContainEqual({label: 'Recorded sum (partial)', value: 'No stock record'});
    expect(result.pulses.P.rows).toContainEqual({label: 'No stock record', value: '2 locations'});
  });

});


it('distinguishes unknown direct parent stock from confirmed direct zero', () => {
  const zones = [
    zone('P', 'shelf', null),
    zone('B', 'bin', 'P', false),
  ];

  const partial = projectOverviewStock(
    zones, {B: stock(4, 3, 1)}, 'P', false,
  );

  expect(partial.inspectable.has('P')).toBe(true);
  expect(partial.pulses.P.rows).toEqual(expect.arrayContaining([
    {label: 'Recorded sum (partial)', value: '4 on hand · 3 available · 1 reserved'},
    {label: 'No stock record', value: '1 location'},
    expect.objectContaining({label: 'P', value: 'No stock record'}),
  ]));

  const complete = projectOverviewStock(
    zones, {P: stock(0, 0, 0), B: stock(4, 3, 1)}, 'P', false,
  );

  expect(complete.pulses.P.rows).toEqual(expect.arrayContaining([
    {label: 'Total', value: '4 on hand · 3 available · 1 reserved'},
    expect.objectContaining({label: 'P', value: '0 on hand · 0 available · 0 reserved'}),
  ]));
});

describe('MI-D09 — product naming', () => {
  // MI-D09 — meaningful product and variant names; a variant title is never
  // presented as a SKU and the SKU column is never filled with a name.
  it('MI-D09: names product + variant, shows the actual SKU explicitly, never a variant title as SKU', () => {
    const detail: LocationStockDetail = {on_hand_quantity: 4, available_quantity: 4, reserved_quantity: 0, variants: [
      {lasyncro_variant_id: 'a', sku: null, product_title: 'Blue Mug', variant_title: 'Large', on_hand_quantity: 1, available_quantity: 1, reserved_quantity: 0},
      {lasyncro_variant_id: 'b', sku: 'MUG-S', product_title: 'Blue Mug', variant_title: 'Default Title', on_hand_quantity: 3, available_quantity: 3, reserved_quantity: 0},
    ]};
    const pulse = projectOverviewStock([zone('B', 'bin', null)], {B: detail}, 'B', false).pulses.B;
    expect(pulse.table?.columns[0]).toBe('Product');
    const labels = pulse.table!.rows.slice(1).map(row => row.label);
    expect(labels).toEqual(['Blue Mug · Large', 'Blue Mug · SKU MUG-S']);
    expect(pulse.rows.some(row => row.label === 'SKU')).toBe(false);
    expect(pulse.rows.some(row => row.label === 'Large')).toBe(false);
  });
});

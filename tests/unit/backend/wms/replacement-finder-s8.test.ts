import { readFileSync } from 'fs';
import { join } from 'path';
/**
 * SF-S8-FIND-REPLACEMENT-001 — pure contract checks for the canonical
 * Replacement Finder (no database).
 *
 * Scope per owner clarification (ATTEMPT 2):
 *   B1 — transfers and generic operational deductions are out of scope.
 *   B2 — an existing Pick/Pack order exception supplies the context.
 *   B3 — the Finder's map is a TASK-SCOPED operational floor at Core+; it
 *        must never carry stock or occupancy (that stays Growth+ Live Map).
 *   RC01 — exact variant identity is verified against the affected order line.
 *   RC03 — map highlight and availability list are driven by ONE eligible set.
 */
import {
  eligibleHighlight,
  projectTaskFloor,
  projectVariantStock,
  selectReplacementContexts,
  verifyScannedVariant,
} from '../../../../apps/backend/src/services/wms/packReplacementFinder.service';

const VARIANT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

describe('RC01 — exact variant identification against the affected line', () => {
  it('accepts a product barcode that resolves to the line variant', () => {
    expect(verifyScannedVariant(
      { lasyncro_variant_id: VARIANT, resolution_method: 'product_barcode' }, VARIANT,
    )).toEqual({ ok: true, exact_unit: null });
  });

  it('accepts an LSU of the line variant and carries the exact unit', () => {
    expect(verifyScannedVariant(
      { lasyncro_variant_id: VARIANT, resolution_method: 'unit_barcode', lasyncro_unit_id: 'LSU-ABC' }, VARIANT,
    )).toEqual({ ok: true, exact_unit: 'LSU-ABC' });
  });

  it('refuses a different variant — the Finder never substitutes a product', () => {
    expect(verifyScannedVariant(
      { lasyncro_variant_id: OTHER, resolution_method: 'product_barcode' }, VARIANT,
    )).toEqual({ ok: false, reason: 'wrong_variant' });
  });

  it('refuses an unresolvable scan', () => {
    expect(verifyScannedVariant(null, VARIANT)).toEqual({ ok: false, reason: 'unresolved' });
  });

  it('refuses an LSU whose variant differs, even though it is an exact unit', () => {
    expect(verifyScannedVariant(
      { lasyncro_variant_id: OTHER, resolution_method: 'unit_barcode', lasyncro_unit_id: 'LSU-XYZ' }, VARIANT,
    )).toEqual({ ok: false, reason: 'wrong_variant' });
  });
});

describe('B3 — task-scoped operational floor carries geometry only', () => {
  const row = {
    location_code: 'BIN-A1', type: 'bin', parent_location_code: 'SHELF-A', barcode: 'LOC-A1',
    active: true, children_count: 0, position_x: 3, position_y: 4, width: 1, depth: 1,
    orientation: 0, rack_levels: null, zone_type: 'pick', dock_face: null,
    last_printed_at: null, warehouse_name: null,
    // Fields that must NEVER reach the client through this task surface:
    on_hand_quantity: 42, available_quantity: 40, reserved_quantity: 2,
    occupancy: { units: 42 }, inventoryInspection: { variants: [] },
  };

  it('projects every geometry field IsometricCanvas requires', () => {
    const [zone] = projectTaskFloor([row]);
    expect(zone).toEqual({
      location_code: 'BIN-A1', type: 'bin', parent_location_code: 'SHELF-A', barcode: 'LOC-A1',
      active: true, children_count: 0, position_x: 3, position_y: 4, width: 1, depth: 1,
      orientation: 0, rack_levels: null, zone_type: 'pick', dock_face: null,
      last_printed_at: null, warehouse_name: null,
    });
  });

  it('strips stock and occupancy — the Growth+ Live Map stays locked', () => {
    const [zone] = projectTaskFloor([row]) as unknown as Record<string, unknown>[];
    for (const leaked of ['on_hand_quantity', 'available_quantity', 'reserved_quantity', 'occupancy', 'inventoryInspection']) {
      expect(zone).not.toHaveProperty(leaked);
    }
  });

  it('normalises orientation and children_count rather than emitting null', () => {
    const [zone] = projectTaskFloor([{ ...row, orientation: null, children_count: null }]);
    expect(zone.orientation).toBe(0);
    expect(zone.children_count).toBe(0);
  });
});

describe('RC03 — one eligible set drives both the map highlight and the list', () => {
  const candidates = [
    { location_code: 'BIN-A1', acquirable: true, ineligible_reason: null },
    { location_code: 'BIN-B2', acquirable: false, ineligible_reason: 'unstowed_root_stock_requires_stow' },
  ];
  const located = [
    { location_code: 'BIN-C3', acquirable: true },
    { location_code: null, acquirable: false },
  ];

  it('highlights every discovered location and marks only the acquirable ones', () => {
    expect(eligibleHighlight(candidates, located)).toEqual({
      codes: ['BIN-A1', 'BIN-B2', 'BIN-C3'],
      acquirable: ['BIN-A1', 'BIN-C3'],
    });
  });

  it('omits a located original with no known location', () => {
    expect(eligibleHighlight([], located).codes).toEqual(['BIN-C3']);
  });

  it('de-duplicates a location that is both the original spot and free stock', () => {
    const r = eligibleHighlight([{ location_code: 'BIN-C3', acquirable: true, ineligible_reason: null }], located);
    expect(r.codes).toEqual(['BIN-C3']);
    expect(r.acquirable).toEqual(['BIN-C3']);
  });

  it('never marks an ineligible location acquirable', () => {
    expect(eligibleHighlight(candidates, []).acquirable).toEqual(['BIN-A1']);
  });
});

describe('B2 — global entry resolves a scan to real open exception contexts', () => {
  const base = {
    pick_batch_id: 'b1', lasyncro_order_id: 'o1', lasyncro_line_item_id: 'l1',
    exception_cycle_id: 'c1', lasyncro_variant_id: VARIANT, order_name: '#1001',
    exception_type: 'item_missing', outstanding: 2, status: 'pending', batch_status: 'packing',
  };

  it('shapes a pending context for the scanned variant', () => {
    expect(selectReplacementContexts([base], VARIANT)).toEqual([{
      batch_id: 'b1', order_id: 'o1', line_id: 'l1', cycle_id: 'c1',
      order_name: '#1001', exception_type: 'item_missing', outstanding: 2,
    }]);
  });

  it('excludes a context whose variant is not the scanned one', () => {
    expect(selectReplacementContexts([{ ...base, lasyncro_variant_id: OTHER }], VARIANT)).toEqual([]);
  });

  it('excludes a non-pending decision request', () => {
    expect(selectReplacementContexts([{ ...base, status: 'resolved' }], VARIANT)).toEqual([]);
  });

  it('excludes a context with nothing outstanding', () => {
    expect(selectReplacementContexts([{ ...base, outstanding: 0 }], VARIANT)).toEqual([]);
  });

  it('excludes a batch that is no longer active', () => {
    expect(selectReplacementContexts([{ ...base, batch_status: 'closed' }], VARIANT)).toEqual([]);
  });

  it('admits both active batch phases', () => {
    const rows = [
      { ...base, batch_status: 'pick_complete' },
      { ...base, exception_cycle_id: 'c2', batch_status: 'packing' },
    ];
    expect(selectReplacementContexts(rows, VARIANT).map(c => c.cycle_id)).toEqual(['c1', 'c2']);
  });
});

describe('context discovery reads the order number from its owning table', () => {
  // ATTEMPT 3 root cause: `orders` has no external_order_id column — the
  // merchant-facing order number lives on external_order_identity_map, which
  // is why the global scan returned PACK_REPLACEMENT_CONTEXT_DISCOVERY_FAILED.
  const source = readFileSync(
    join(__dirname, '../../../../apps/backend/src/services/wms/packReplacementFinder.service.ts'),
    'utf8',
  );

  it('joins external_order_identity_map for the order number', () => {
    expect(source).toContain("leftJoin('external_order_identity_map as eim'");
    expect(source).toContain("'eim.external_order_id'");
  });

  it('never selects external_order_id from orders', () => {
    expect(source).not.toMatch(/['"]o\.external_order_id['"]/);
  });
});

describe('ATTEMPT 4 — variant stock is discovered independently of exceptions', () => {
  const SHOP = 7;
  const pickBin = {
    location_code: 'A-1', type: 'bin', zone_type: 'pick', active: true,
    warehouse_id: 'wh-1', parent_location_code: 'A', barcode: 'LOC-A-1',
    on_hand_quantity: 6, available_quantity: 4, reserved_quantity: 2,
  };

  it('splits available from unavailable using on hand minus available', () => {
    const [row] = projectVariantStock([pickBin], SHOP);
    expect(row.available_quantity).toBe(4);
    expect(row.unavailable_quantity).toBe(2);
    expect(row.on_hand_quantity).toBe(6);
  });

  it('reports the physical location and its barcode', () => {
    const [row] = projectVariantStock([pickBin], SHOP);
    expect(row.location_code).toBe('A-1');
    expect(row.location_barcode).toBe('LOC-A-1');
    expect(row.zone_type).toBe('pick');
    expect(row.location_type).toBe('bin');
  });

  it('marks a pickable bin acquirable with no blocking reason', () => {
    const [row] = projectVariantStock([pickBin], SHOP);
    expect(row.acquirable).toBe(true);
    expect(row.ineligible_reason).toBeNull();
  });

  it('never reports negative unavailable when available exceeds on hand', () => {
    const [row] = projectVariantStock([{ ...pickBin, on_hand_quantity: 2, available_quantity: 5 }], SHOP);
    expect(row.unavailable_quantity).toBe(0);
  });

  it('lists fully reserved stock as unavailable rather than hiding it', () => {
    const [row] = projectVariantStock([{ ...pickBin, available_quantity: 0, reserved_quantity: 6 }], SHOP);
    expect(row.available_quantity).toBe(0);
    expect(row.unavailable_quantity).toBe(6);
  });

  it('requires per-unit verification where the bin holds labelled units', () => {
    const [row] = projectVariantStock([pickBin], SHOP, [{ current_location_code: 'A-1', labelled: 3 }]);
    expect(row.identity).toEqual({ verification: 'scan_each_lsu', exact_lsu_required: true });
  });

  it('falls back to product-barcode verification for unlabelled stock', () => {
    const [row] = projectVariantStock([pickBin], SHOP, [{ current_location_code: 'A-1', labelled: 0 }]);
    expect(row.identity).toEqual({ verification: 'scan_product_barcode', exact_lsu_required: false });
  });

  it('marks unstowed root stock ineligible but still lists it', () => {
    const [row] = projectVariantStock(
      [{ ...pickBin, location_code: `WH-${SHOP}-ROOT`, type: 'warehouse', zone_type: 'storage' }], SHOP);
    expect(row.acquirable).toBe(false);
    expect(row.ineligible_reason).toBe('unstowed_root_stock_requires_stow');
    expect(row.available_quantity).toBe(4);
  });
});

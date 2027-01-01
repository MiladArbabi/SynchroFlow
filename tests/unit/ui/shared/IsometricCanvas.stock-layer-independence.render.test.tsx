/** Hiding "Stock recorded" removes the cardboard symbols and nothing else. */
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, x: number | null, y: number | null, over: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 1, depth: 0.6, orientation: 0, rack_levels: 3, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...over } as WarehouseZone);
const level = (host: string, n: number) => zone(`${host}-L${n}`, null, null, { parent_location_code: host, rack_level: n, rack_levels: null });
const zones = [
  zone('FLOOR', 0, 0, { type: 'warehouse', width: 16, depth: 14, rack_levels: null, zone_type: null }),
  zone('ONE', 1, 1, { rack_levels: 1 }), zone('ONE-LOW', 3, 1, { rack_levels: 1 }), zone('ONE-NONE', 5, 1, { rack_levels: 1 }),
  zone('TWO', 7, 1, { rack_levels: 2 }), zone('TWO-LOW', 9, 1, { rack_levels: 2 }),
  zone('MANY', 1, 4), zone('CODED', 4, 4), level('CODED', 1), level('CODED', 2), level('CODED', 3),
  zone('PACK', 8, 8, { zone_type: 'pack', rack_levels: 1, width: 3, depth: 1.2 }), zone('BACK', 8, 11, { zone_type: 'returns', rack_levels: 1, width: 2, depth: 1 }),
];
const stock = { ONE: 'stocked', 'ONE-LOW': 'below', 'ONE-NONE': 'empty', TWO: 'stocked', 'TWO-LOW': 'below', MANY: 'stocked', 'CODED-L1': 'stocked', 'CODED-L2': 'below', PACK: 'stocked' } as const;
const legend = [{ mark: 'empty' as const, label: '0 units' }, { mark: 'below' as const, label: 'Stock discrepancy' },
  { mark: 'stocked' as const, label: 'Stock recorded', shown: true, onToggle: () => {} }];

const shot = (hideStock: boolean) => {
  cleanup();
  const { container } = render(<IsometricCanvas zones={zones} enableHoverFocus stockByLocation={stock} hideStock={hideStock} legend={legend} legendPlacement="top" />);
  const svg = container.querySelector('svg')!;
  const symbols = svg.querySelectorAll('[data-stock-bin],[data-rack-stock]').length;
  const camera = svg.querySelector(':scope > g[transform]')!.getAttribute('transform');
  const words = container.textContent;
  svg.querySelectorAll('[data-stock-bin],[data-rack-stock]').forEach(e => e.remove());
  const drawn = Array.from(svg.querySelectorAll('[data-location-code] polygon, [data-location-code] path'))
    .map(e => `${e.closest('[data-location-code]')!.getAttribute('data-location-code')}|${e.getAttribute('points') ?? e.getAttribute('d')}|${e.getAttribute('fill')}`);
  return { symbols, camera, words, drawn };
};

describe('the stock layer and the warehouse', () => {
  const on = shot(false), off = shot(true);
  it('removes every cardboard symbol, and only those', () => {
    expect(on.symbols).toBeGreaterThanOrEqual(4);
    expect(off.symbols).toBe(0);
  });
  it.each(['ONE', 'ONE-LOW', 'ONE-NONE', 'TWO', 'TWO-LOW', 'MANY', 'CODED', 'PACK', 'BACK'])('draws %s identically, its discrepancy and shelf marks included', (code) => {
    const of = (s: typeof on) => s.drawn.filter(line => line.startsWith(`${code}|`));
    expect(of(on).length).toBeGreaterThan(0);
    expect(of(off)).toEqual(of(on));
  });
  it('keeps the camera and the legend entries', () => {
    expect(off.camera).toBe(on.camera);
    for (const label of ['0 units', 'Stock discrepancy', 'Stock recorded']) expect(off.words).toContain(label);
  });
});

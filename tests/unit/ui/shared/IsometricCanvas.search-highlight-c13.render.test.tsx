// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C13 — prominent search highlight.
// Exact matching locations (and addressable levels) carry an amber highlight
// with a subtle pulse; non-matches dim. Critical status and selection keep their
// own channels; prefers-reduced-motion removes the pulse but keeps the amber.
import React from 'react';
import { render } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, x: number, extra: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true,
  children_count: 0, position_x: x, position_y: 1, width: 1, depth: 1, orientation: 0,
  rack_levels: 1, zone_type: 'storage', last_printed_at: null, warehouse_name: null, ...extra,
} as WarehouseZone);
const ZONES = [zone('A-1', 1), zone('B-1', 4), zone('C-1', 7)];

function setReducedMotion(reduce: boolean) {
  window.matchMedia = ((q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as never;
}

it('amber highlight with a pulse on each exact match; none on non-matches', () => {
  setReducedMotion(false);
  const { container } = render(<IsometricCanvas zones={ZONES} searchMatchCodes={new Set(['A-1'])} />);
  const hl = container.querySelector('[data-search-highlight="A-1"]')!;
  expect(hl).not.toBeNull();
  expect(hl.querySelector('polygon')!.getAttribute('fill')).toBe('var(--warning-ink)');
  expect(hl.querySelector('animate')).not.toBeNull();
  expect(container.querySelector('[data-search-highlight="B-1"]')).toBeNull();
});

it('reduced motion keeps the amber highlight without any pulse', () => {
  setReducedMotion(true);
  const { container } = render(<IsometricCanvas zones={ZONES} searchMatchCodes={new Set(['A-1'])} />);
  expect(container.querySelector('[data-search-highlight="A-1"] polygon')).not.toBeNull();
  expect(container.querySelector('[data-search-highlight] animate')).toBeNull();
});

it('critical status and selection keep their own channels on a highlighted match', () => {
  setReducedMotion(false);
  const { container } = render(<IsometricCanvas zones={ZONES} searchMatchCodes={new Set(['A-1', 'B-1'])}
    selectedLocationCode="A-1" operationalStateByLocation={{ 'B-1': 'critical' }} />);
  expect(container.querySelector('[data-search-highlight="A-1"]')).not.toBeNull();
  expect(container.querySelector('polygon[stroke-dasharray="4 2"]')).not.toBeNull();
  expect(container.querySelector('polygon[stroke="var(--critical-ink)"]')).not.toBeNull();
});

it('an exact matching addressable level slice is outlined in amber', () => {
  setReducedMotion(false);
  const zones = [zone('R-1', 1, { rack_levels: 3 }), zone('R-1-L2', 1, { parent_location_code: 'R-1', rack_level: 2, position_x: null as never, position_y: null as never })];
  const { container } = render(<IsometricCanvas zones={zones} searchMatchCodes={new Set(['R-1-L2'])} onSelectLevel={() => {}} />);
  const slice = container.querySelector('[data-rack-level-code="R-1-L2"]')!;
  expect(slice.getAttribute('data-level-search-match')).toBe('true');
  expect(slice.querySelector('polygon[stroke="var(--warning-ink)"]')).not.toBeNull();
});

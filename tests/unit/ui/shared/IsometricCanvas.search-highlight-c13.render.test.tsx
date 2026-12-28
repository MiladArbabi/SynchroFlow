// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C13 — prominent search highlight.
// Exact matching locations (and addressable levels) carry ink brackets or a ring;
// non-matches dim. VISUAL-SEMANTICS-01 VS04 retired the amber wash and its pulse:
// amber means that something has to be done, never that something was found.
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

const match = (c: HTMLElement, code: string) => c.querySelector(`[data-search-match="${code}"]`);

it.each([false, true])('marks each exact match in ink, without amber or motion; none on non-matches (reduced motion: %s)', (reduce) => {
  setReducedMotion(reduce);
  const { container } = render(<IsometricCanvas zones={ZONES} searchMatchCodes={new Set(['A-1'])} />);
  const mark = match(container, 'A-1')!;
  expect(mark).not.toBeNull();
  expect(mark.querySelectorAll('[stroke="var(--ink)"]').length).toBeGreaterThan(0);
  expect(container.innerHTML).not.toContain('var(--warning-ink)');
  expect(mark.querySelector('animate')).toBeNull();
  expect(match(container, 'B-1')).toBeNull();
});

it('critical status and selection keep their own channels on a match', () => {
  setReducedMotion(false);
  const { container } = render(<IsometricCanvas zones={ZONES} searchMatchCodes={new Set(['A-1', 'B-1'])}
    selectedLocationCode="A-1" operationalStateByLocation={{ 'B-1': 'critical' }} />);
  expect(match(container, 'A-1')).not.toBeNull();
  expect(container.querySelector('polygon[stroke-dasharray="4 2"]')).not.toBeNull();
  expect(container.querySelector('polygon[stroke="var(--critical-ink)"]')).not.toBeNull();
});

it('an exact matching addressable level carries its own ring', () => {
  setReducedMotion(false);
  const zones = [zone('R-1', 1, { rack_levels: 3 }), zone('R-1-L2', 1, { parent_location_code: 'R-1', rack_level: 2, position_x: null as never, position_y: null as never })];
  const { container } = render(<IsometricCanvas zones={zones} searchMatchCodes={new Set(['R-1-L2'])} onSelectLevel={() => {}} />);
  expect(container.querySelector('[data-rack-level-code="R-1-L2"]')!.getAttribute('data-level-search-match')).toBe('true');
  expect(match(container, 'R-1-L2')!.querySelector('[data-level-ring]')).not.toBeNull();
  expect(match(container, 'R-1')).toBeNull();
});

// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 3 — MI-D11.
// Search matches own an independent visual channel (a marker glyph plus
// dimming of non-matches). They never reuse the selection stroke, the
// operational-status ring or the hover stroke, and those channels stay intact
// when a matched bin is also selected or carries status. Absent = unchanged.
import React from 'react';
import { render } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, x: number): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true,
  children_count: 0, position_x: x, position_y: 1, width: 1, depth: 1, orientation: 0,
  rack_levels: 1, zone_type: 'storage', last_printed_at: null, warehouse_name: null,
});
const ZONES = [zone('A-1', 1), zone('B-1', 4), zone('C-1', 7)];

function group(container: HTMLElement, code: string): Element {
  const label = Array.from(container.querySelectorAll('text')).find((t) => t.textContent === code);
  const g = label?.closest('g');
  if (!g) throw new Error(`no box ${code}`);
  return g;
}

it('absent: no search markers and no dimming (rendering unchanged)', () => {
  const { container } = render(<IsometricCanvas zones={ZONES} />);
  expect(container.querySelectorAll('[data-search-match]')).toHaveLength(0);
  expect(group(container, 'B-1').getAttribute('opacity')).toBe('1');
});

it('marks matches and dims non-matches without touching selection or status channels', () => {
  const { container } = render(
    <IsometricCanvas zones={ZONES} searchMatchCodes={new Set(['A-1', 'B-1'])}
      selectedLocationCode="A-1" operationalStateByLocation={{ 'B-1': 'critical' }} />,
  );
  const markers = Array.from(container.querySelectorAll('[data-search-match]')).map((m) => m.getAttribute('data-search-match'));
  expect(markers.sort()).toEqual(['A-1', 'B-1']);
  expect(group(container, 'C-1').getAttribute('opacity')).not.toBe('1');
  expect(group(container, 'A-1').getAttribute('opacity')).toBe('1');
  // Selection keeps its own dashed accent outline on a matched bin.
  expect(group(container, 'A-1').querySelector('polygon[stroke-dasharray="4 2"]')).not.toBeNull();
  // Status keeps its own critical ring on a matched bin.
  expect(group(container, 'B-1').querySelector('polygon[stroke="var(--critical-ink)"]')).not.toBeNull();
  // The marker never uses the selection or status colours.
  for (const m of container.querySelectorAll('[data-search-match] *')) {
    expect(['var(--accent)', 'var(--critical-ink)', 'var(--space-azure)']).not.toContain(m.getAttribute('fill'));
  }
});

it('an empty match set dims every bin (search with zero matches is visible, not silent)', () => {
  const { container } = render(<IsometricCanvas zones={ZONES} searchMatchCodes={new Set()} />);
  expect(container.querySelectorAll('[data-search-match]')).toHaveLength(0);
  expect(group(container, 'A-1').getAttribute('opacity')).not.toBe('1');
});

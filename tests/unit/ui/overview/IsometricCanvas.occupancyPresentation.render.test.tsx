// tests/unit/ui/overview/IsometricCanvas.occupancyPresentation.render.test.tsx
//
// OVERVIEW-LIVE-MAP-01 Slice D.1 — operational state owns the strong colours of
// the map. The quantity scale it was once separated from no longer exists
// (MAP-05 R5, see IsometricCanvas.occupancy-knowledge.render.test.tsx).
//
// Assertions read the top-face polygon's `fill`/`stroke` attributes — no
// pixel/visual snapshotting.

import React from 'react';
import { render, fireEvent } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

function makeZone(overrides: Partial<WarehouseZone> = {}): WarehouseZone {
  return {
    location_code: 'A-1-B-1',
    type: 'bin',
    parent_location_code: null,
    barcode: null,
    active: true,
    children_count: 0,
    position_x: 1,
    position_y: 1,
    width: 1,
    depth: 0.5,
    orientation: 0,
    rack_levels: 1,
    zone_type: 'storage',
    last_printed_at: null,
    warehouse_name: null,
    ...overrides,
  };
}

function topFacePolygonForZone(container: HTMLElement, locationCode: string): SVGPolygonElement {
  const boxGroup = container.querySelector(`[data-location-code="${locationCode}"]`);
  if (!boxGroup) throw new Error(`No enclosing <g> found for ${locationCode}`);
  const polygon = boxGroup.querySelector('[data-face="top"]');
  if (!polygon) throw new Error(`No top-face polygon found for ${locationCode}`);
  return polygon as unknown as SVGPolygonElement;
}

describe('3-5: operational-state treatment stays fully visible', () => {
  it('3: active still renders blue', () => {
    const { container } = render(
      <IsometricCanvas
        zones={[makeZone()]}
        operationalStateByLocation={{ 'A-1-B-1': 'active' }}
      />
    );
    const polygon = topFacePolygonForZone(container, 'A-1-B-1');
    expect(polygon.getAttribute('stroke')).toBe('var(--space-azure)');
  });

  it('4a: stale still amber', () => {
    const { container } = render(
      <IsometricCanvas
        zones={[makeZone()]}
        operationalStateByLocation={{ 'A-1-B-1': 'stale' }}
      />
    );
    const polygon = topFacePolygonForZone(container, 'A-1-B-1');
    expect(polygon.getAttribute('stroke')).toBe('var(--warning-ink)');
  });

  it('4b: warning still amber', () => {
    const { container } = render(
      <IsometricCanvas
        zones={[makeZone()]}
        operationalStateByLocation={{ 'A-1-B-1': 'warning' }}
      />
    );
    const polygon = topFacePolygonForZone(container, 'A-1-B-1');
    expect(polygon.getAttribute('stroke')).toBe('var(--warning-ink)');
  });

  it('5: critical still red', () => {
    const { container } = render(
      <IsometricCanvas
        zones={[makeZone()]}
        operationalStateByLocation={{ 'A-1-B-1': 'critical' }}
      />
    );
    const polygon = topFacePolygonForZone(container, 'A-1-B-1');
    expect(polygon.getAttribute('stroke')).toBe('var(--critical-ink)');
  });
});

describe('6: selected critical location remains both selected and critical', () => {
  it('selection outline and the critical ring both render', () => {
    const { container } = render(
      <IsometricCanvas
        zones={[makeZone()]}
        operationalStateByLocation={{ 'A-1-B-1': 'critical' }}
      />
    );
    const boxGroup = container.querySelector('[data-location-code="A-1-B-1"]')!;
    fireEvent.click(boxGroup);

    const dashedSelectionRing = Array.from(boxGroup.querySelectorAll('polygon')).find(
      (p) => p.getAttribute('stroke-dasharray') === '4 2'
    );
    expect(dashedSelectionRing).toBeTruthy();
    expect(dashedSelectionRing!.getAttribute('stroke')).toBe('var(--accent)');

    const criticalRing = Array.from(boxGroup.querySelectorAll('polygon')).find(
      (p) => p.getAttribute('fill') === 'var(--critical-ink)'
    );
    expect(criticalRing).toBeTruthy();
  });
});

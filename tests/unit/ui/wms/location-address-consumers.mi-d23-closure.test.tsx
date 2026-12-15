// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 — Package 2 closure (MI-D23).
// Free Stow, Replacement Finder, Counting and Reconcile review present the
// shared hierarchical address where operational precision matters. Flat codes
// stay unchanged, and the scan identity is never replaced by the address.
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import FreeStowSessionPage from '../../../../modules/wms/src/ui/pages/FreeStowSessionPage';
import RecountReviewPanel, { type RecountReviewLine } from '../../../../modules/wms/src/ui/components/RecountReviewPanel';
import CountingSessionPage, { type CountingLine, type CountingTask } from '../../../../modules/wms/src/ui/pages/CountingSessionPage';
import ReplacementFinderPanels from '../../../../apps/frontend/src/pages/problem-center/ReplacementFinderPanels';

jest.mock('@lasyncro/shared/ui', () => ({
  ...jest.requireActual('@lasyncro/shared/ui'),
  IsometricCanvas: () => <div data-testid="warehouse-canvas">Warehouse map</div>,
}));

const z = (location_code: string, type: string, parent_location_code: string | null, x: number | null = null) => ({
  location_code, type, parent_location_code, barcode: null, active: true, children_count: 0,
  position_x: x, position_y: x == null ? null : 1, width: 1, depth: 1, orientation: 0,
  rack_levels: 1, zone_type: 'pick', last_printed_at: null, warehouse_name: null,
}) as any;

// A → LANE-1 → SHELF-2 → BIN-A ; FLAT is a top-level bin (address == code).
const FLOOR = [
  z('WH', 'warehouse', null, 0), z('LANE-1', 'aisle', 'WH'), z('SHELF-2', 'shelf', 'LANE-1'),
  z('BIN-A', 'bin', 'SHELF-2', 1), z('BIN-B', 'bin', 'SHELF-2', 2), z('FLAT', 'bin', 'WH', 3),
];

describe('Free Stow', () => {
  const recovery = () => ({
    scopeKey: '7:9:1', writesEnabled: true, read: jest.fn(() => null),
    preview: jest.fn(async () => ({ source_location: 'BIN-A' })),
    submit: jest.fn(), check: jest.fn(),
  });
  it('shows the current location as its full address', async () => {
    render(<FreeStowSessionPage recovery={recovery() as any} floorZones={FLOOR} onExit={jest.fn()} />);
    const input = screen.getByRole('textbox', { name: /Scan/ });
    fireEvent.change(input, { target: { value: 'BIN-A' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('Current location: LANE-1-SHELF-2-BIN-A')).toBeInTheDocument();
  });
});

describe('Replacement Finder', () => {
  const props = {
    floor: FLOOR,
    eligible: { codes: ['BIN-A', 'FLAT'], acquirable: ['BIN-A', 'FLAT'] },
    candidates: [
      { location_code: 'BIN-A', available_quantity: 4, acquirable: true, ineligible_reason: null,
        identity: { verification: 'scan_product_barcode', exact_lsu_required: false } },
      { location_code: 'FLAT', available_quantity: 2, acquirable: true, ineligible_reason: null,
        identity: { verification: 'scan_product_barcode', exact_lsu_required: false } },
    ],
    located: [], selectedLocation: null, onSelectLocation: jest.fn(),
    renderAction: (row: { location_code: string }) => <button type="button">{`Take from ${row.location_code}`}</button>,
  } as any;
  it('lists hierarchical locations by full address; flat codes and take actions unchanged', () => {
    render(<ReplacementFinderPanels {...props} />);
    expect(screen.getByTestId('finder-row-BIN-A')).toHaveTextContent('LANE-1-SHELF-2-BIN-A · ');
    expect(screen.getByTestId('finder-row-FLAT')).toHaveTextContent(/^FLAT · /);
    expect(screen.getByRole('button', { name: 'Take from BIN-A' })).toBeInTheDocument();
  });
});

describe('Reconcile review', () => {
  const line = (id: string, location_code: string): RecountReviewLine => ({
    recount_line_id: id, lasyncro_variant_id: 'v1', location_code, product_title: 'Blue mug',
    variant_title: null, sku: 'SKU-1', image_url: null, expected_quantity: 10, window_delta: 0,
    expected_at_count: 10, counted_quantity: 8, variance: -2, count_method: 'bin_quantity',
    contested: false, window_state: 'clean', window_movement_count: 0, skip_reason: null,
    variance_reason: null, notes: null, recount_of_line_id: null, superseded: false,
    requires_disposition: true, disposition: null, escalation: null,
    representation: { class: 'quantity_managed', code: null }, correction_movement_id: null, publication: null,
  } as RecountReviewLine);
  it('shows each discrepancy location as its full address', async () => {
    render(<RecountReviewPanel taskId="t" floorZones={FLOOR}
      onFetchReview={jest.fn().mockResolvedValue({ task: { status: 'counted' }, lines: [line('l1', 'BIN-A'), line('l2', 'FLAT')] })}
      onReviewLine={jest.fn()} onCommit={jest.fn()} onDone={jest.fn()} />);
    expect(await screen.findByTestId('recount-review-line-l1')).toHaveTextContent('LANE-1-SHELF-2-BIN-A');
    expect(screen.getByTestId('recount-review-line-l2')).toHaveTextContent('FLAT');
  });
});

describe('Counting', () => {
  const task: CountingTask = { recount_task_id: 't1', label: 'CNT-1', status: 'claimed', scope: 'location', blind: true,
    assigned_to: 9, claimed_by: 9, created_at: '2026-12-04T00:00:00Z', claimed_at: '2026-12-04T00:00:00Z',
    claim_generation: 'g', purpose: 'cycle', scope_location_code: 'BIN-A', line_count: 1, counted_count: 0 } as any;
  const cl: CountingLine = { recount_line_id: 'l1', lasyncro_variant_id: 'v1', location_code: 'BIN-B', counted_quantity: null,
    count_method: null, scan_count: null, counted_at: null, skip_reason: null, skipped_at: null,
    product_title: 'Blue mug', variant_title: null, sku: 'MUG', image_url: null } as any;
  it('keeps the bin code as the scan target and shows its full address', async () => {
    render(<CountingSessionPage task={task} floorZones={FLOOR} onComplete={jest.fn()}
      onFetchLines={jest.fn().mockResolvedValue([cl])} onFetchFindings={jest.fn().mockResolvedValue([])}
      onCreateFinding={jest.fn()} onClaimTask={jest.fn()} onResolveBarcode={jest.fn()} onRecordCount={jest.fn()}
      onSkipLine={jest.fn()} onCloseTask={jest.fn()} onSearchProducts={jest.fn()} {...({} as any)} />);
    await waitFor(() => expect(screen.getByTestId('counting-bin-address')).toHaveTextContent('LANE-1-SHELF-2-BIN-B'));
    expect(screen.getAllByText('BIN-B').length).toBeGreaterThan(0);
  });
});

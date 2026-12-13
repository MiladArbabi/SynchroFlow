// SF-S8-FIND-REPLACEMENT-001 — RC02/RC03 for the canonical Finder's panels.
//
// One eligible set drives the map and the availability list, and selection is
// synchronized in BOTH directions. The panels render no consequential action.
import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import type { WarehouseZone } from '@lasyncro/shared/ui';
import ReplacementFinderPanels, {
  hasFinderFloor,
  type FinderCandidate,
  type FinderLocatedOriginal,
} from '../../../../apps/frontend/src/pages/problem-center/ReplacementFinderPanels';

const zone = (code: string, x: number, over: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: null, barcode: null, active: true,
  children_count: 0, position_x: x, position_y: 1, width: 1, depth: 1, orientation: 0,
  rack_levels: 1, zone_type: 'pick', last_printed_at: null, warehouse_name: null, ...over,
});

const FLOOR = [zone('BIN-A1', 1), zone('BIN-B2', 3), zone('BIN-C3', 5)];

const CANDIDATES: FinderCandidate[] = [
  { location_code: 'BIN-A1', available_quantity: 4, acquirable: true, ineligible_reason: null,
    identity: { verification: 'scan_product_barcode', exact_lsu_required: false } },
  { location_code: 'BIN-B2', available_quantity: 9, acquirable: false,
    ineligible_reason: 'unstowed_root_stock_requires_stow',
    identity: { verification: 'scan_product_barcode', exact_lsu_required: false } },
];

const LOCATED: FinderLocatedOriginal[] = [
  { source_exception_id: 'e1', location_code: 'BIN-C3', reserved_for_this_order: 1,
    acquirable: true, identity: { verification: 'scan_each_lsu' } },
];

const ELIGIBLE = { codes: ['BIN-A1', 'BIN-B2', 'BIN-C3'], acquirable: ['BIN-A1', 'BIN-C3'] };

function Harness(props: Partial<React.ComponentProps<typeof ReplacementFinderPanels>> = {}) {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <ReplacementFinderPanels
      floor={FLOOR}
      eligible={ELIGIBLE}
      candidates={CANDIDATES}
      located={LOCATED}
      selectedLocation={selected}
      onSelectLocation={setSelected}
      renderAction={(row) => <button type="button">{`Take from ${row.location_code}`}</button>}
      {...props}
    />
  );
}

describe('RC02 — eligible stock, quantities and locations', () => {
  it('lists the original spot and every free-stock location', () => {
    render(<Harness />);
    expect(screen.getByTestId('finder-row-BIN-C3')).toHaveTextContent('1 reserved for this order');
    expect(screen.getByTestId('finder-row-BIN-A1')).toHaveTextContent('4 available');
    expect(screen.getByTestId('finder-row-BIN-B2')).toHaveTextContent('9 available');
  });

  it('states why an ineligible location cannot be used', () => {
    render(<Harness />);
    expect(screen.getByTestId('finder-row-BIN-B2')).toHaveTextContent('can’t use (unstowed root stock requires stow)');
  });

  it('offers the take action only for acquirable locations', () => {
    render(<Harness />);
    expect(screen.getByRole('button', { name: 'Take from BIN-A1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take from BIN-C3' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Take from BIN-B2' })).not.toBeInTheDocument();
  });

  it('never offers a take action for a location missing from the eligible set', () => {
    render(<Harness eligible={{ codes: ['BIN-A1', 'BIN-B2', 'BIN-C3'], acquirable: [] }} />);
    expect(screen.queryByRole('button', { name: /^Take from/ })).not.toBeInTheDocument();
  });
});

describe('RC03 — synchronized selection between both panels', () => {
  it('renders the map alongside the list when the floor has geometry', () => {
    render(<Harness />);
    expect(screen.getByTestId('replacement-finder-map')).toBeInTheDocument();
  });

  it('selecting a row marks that row selected', () => {
    render(<Harness />);
    const row = screen.getByTestId('finder-row-BIN-A1');
    expect(row).toHaveAttribute('aria-selected', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Show BIN-A1 on the map' }));
    expect(screen.getByTestId('finder-row-BIN-A1')).toHaveAttribute('aria-selected', 'true');
  });

  it('selecting a different row moves the selection', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Show BIN-A1 on the map' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show BIN-C3 on the map' }));
    expect(screen.getByTestId('finder-row-BIN-A1')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByTestId('finder-row-BIN-C3')).toHaveAttribute('aria-selected', 'true');
  });

  it('re-selecting the same row clears the selection', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Show BIN-A1 on the map' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show BIN-A1 on the map' }));
    expect(screen.getByTestId('finder-row-BIN-A1')).toHaveAttribute('aria-selected', 'false');
  });

  it('pushes the page-owned selection into the canvas', () => {
    const onSelectLocation = jest.fn();
    render(
      <ReplacementFinderPanels
        floor={FLOOR} eligible={ELIGIBLE} candidates={CANDIDATES} located={LOCATED}
        selectedLocation="BIN-C3" onSelectLocation={onSelectLocation}
      />,
    );
    expect(screen.getByTestId('finder-row-BIN-C3')).toHaveAttribute('aria-selected', 'true');
  });
});

describe('B3 — the map degrades without a placed floor, the list does not', () => {
  it('omits the map when no zone carries geometry', () => {
    const flat = [zone('BIN-A1', 1, { position_x: null, position_y: null })];
    render(<Harness floor={flat} />);
    expect(screen.queryByTestId('replacement-finder-map')).not.toBeInTheDocument();
    expect(screen.getByTestId('finder-row-BIN-A1')).toBeInTheDocument();
  });

  it('hasFinderFloor ignores a positioned warehouse root alone', () => {
    expect(hasFinderFloor([zone('WH-1-ROOT', 0, { type: 'warehouse' })])).toBe(false);
    expect(hasFinderFloor([zone('BIN-A1', 1)])).toBe(true);
  });
});

describe('frozen state', () => {
  it('disables selection while a pickup is pending', () => {
    render(<Harness disabled />);
    expect(screen.getByRole('button', { name: 'Show BIN-A1 on the map' })).toBeDisabled();
  });
});

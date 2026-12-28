// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 — MI-D03/MI-D04/MI-D06 for Reconcile
// (Count) setup: the map follows placed geometry, never suggestion
// availability; manual selection mirrors the backend's ordinary-count
// eligibility; unknown stock is never selectable as if it were counted; and
// opening inventory is distinguished from ordinary reconciliation.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const mockCanvas = jest.fn();
jest.mock('@lasyncro/shared/ui', () => ({
  ActionButton: jest.requireActual('../../../../modules/shared/src/ui/ActionButton').ActionButton,
  InlineNotice: jest.requireActual('../../../../modules/shared/src/ui/InlineNotice').InlineNotice,
  FilterChipGroup: jest.requireActual('../../../../modules/shared/src/ui/FilterChipGroup').FilterChipGroup,
  IsometricCanvas: (props: { zones: Array<{ location_code: string }>; onZoneClick?: (code: string) => void; focusedBins?: string[] }) => {
    mockCanvas(props);
    return (
      <div data-testid="count-map">
        {props.zones.map(zone => (
          <button key={zone.location_code} type="button" onClick={() => props.onZoneClick?.(zone.location_code)}>
            {`map ${zone.location_code}`}
          </button>
        ))}
      </div>
    );
  },
  EntityDetailModal: ({ children, footerActions, title }: { children: ReactNode; footerActions: ReactNode; title: string }) => (
    <div role="dialog" aria-label={title}>{children}{footerActions}</div>
  ),
}));

import CountSetupDialog from '../../../../modules/wms/src/ui/components/CountSetupDialog';
import type { WarehouseLocation, LocationStockDetail } from '@lasyncro/shared/ui';

const loc = (code: string, extra: Partial<WarehouseLocation> = {}): WarehouseLocation => ({
  location_code: code, type: 'bin', active: true, position_x: 1, position_y: 1, zone_type: 'storage',
  parent_location_code: null, barcode: null, ...extra,
} as unknown as WarehouseLocation);
const stock = (on_hand_quantity: number): LocationStockDetail => ({ on_hand_quantity, available_quantity: on_hand_quantity, reserved_quantity: 0, variants: [] });

const grid = [
  loc('WH-1-ROOT', { type: 'warehouse' as WarehouseLocation['type'], position_x: null, position_y: null, zone_type: null }),
  loc('A-1'), loc('A-2'), loc('A-3'), loc('PB-1', { zone_type: 'problem' as WarehouseLocation['zone_type'] }),
  loc('U-1', { position_x: null, position_y: null }),
];

function setup(props: Partial<Parameters<typeof CountSetupDialog>[0]> = {}) {
  const onCreate = jest.fn().mockResolvedValue(undefined);
  const view = render(<CountSetupDialog gridLocations={grid} onFetchPreview={jest.fn().mockResolvedValue([])}
    onFetchAssignees={jest.fn().mockResolvedValue([])} onCreate={onCreate} onSetupBinsClick={jest.fn()} onClose={jest.fn()} {...props} />);
  return { onCreate, view };
}

beforeEach(() => mockCanvas.mockClear());

test('MI-03: zero suggestions keep the placed floor and allow eligible manual selection', async () => {
  const { onCreate } = setup({ inventoryInspection: { 'A-1': stock(4), 'A-2': stock(0), 'PB-1': stock(2), 'U-1': stock(1) } });
  expect(await screen.findByTestId('count-map')).toBeInTheDocument();
  expect(mockCanvas.mock.lastCall[0].zones.map((z: { location_code: string }) => z.location_code)).toEqual(['A-1', 'A-2', 'A-3', 'PB-1']);
  expect(screen.getByText('1 bin can be counted. Bins without recorded stock are counted in opening inventory.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'map A-2' }));
  fireEvent.click(screen.getByRole('button', { name: 'map A-3' }));
  fireEvent.click(screen.getByRole('button', { name: 'map PB-1' }));
  expect(screen.getByRole('button', { name: 'Create count · 0 bins' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'map A-1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create count · 1 bin' }));
  await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ scope: 'locations', location_codes: ['A-1'], assigned_to: null }));
});

test('MI-06: unknown stock keeps the floor visible but never selectable', async () => {
  setup({ inventoryInspection: undefined });
  expect(await screen.findByTestId('count-map')).toBeInTheDocument();
  expect(screen.getByText('Stock records are unavailable, so only suggested bins can be selected.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'map A-1' }));
  expect(screen.getByRole('button', { name: 'Create count · 0 bins' })).toBeDisabled();
});

test('MI-04: first entry is guided to the opening count instead of an ordinary empty state', async () => {
  const onOpen = jest.fn();
  setup({ inventoryInspection: {}, openingGuidance: { title: 'Count opening stock', body: 'Opening stock is counted in its own workflow.', action: { label: 'Start opening count', onOpen } } });
  expect(await screen.findByTestId('count-map')).toBeInTheDocument();
  expect(screen.getByText('Count opening stock')).toBeInTheDocument();
  expect(screen.queryByText('No bins currently need reconciliation.')).toBeNull();
  expect(screen.getByText('No bins have recorded stock to recount yet.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Start opening count' }));
  expect(onOpen).toHaveBeenCalledTimes(1);
});

test('MI-07: suggestions stay highlighted and selectable; unplaced suggestions stay listed', async () => {
  setup({
    inventoryInspection: {},
    onFetchPreview: jest.fn().mockResolvedValue([
      { location_code: 'A-3', reason: 'negative_on_hand', variant_count: 1, units: -2 },
      { location_code: 'U-1', reason: 'dormant', variant_count: 1, units: 3 },
    ]),
  });
  expect(await screen.findByText('Suggested bins')).toBeInTheDocument();
  expect(mockCanvas.mock.lastCall[0].focusedBins).toEqual(['A-3']);
  expect(screen.getByRole('button', { name: /U-1/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'map A-3' }));
  expect(screen.getByRole('button', { name: 'Create count · 1 bin' })).toBeEnabled();
  expect(mockCanvas.mock.lastCall[0].focusedBins).toEqual(['A-3']);
});

test('MI-05: an unresolved grid draws no map and claims no empty state', async () => {
  setup({ gridLocations: undefined, inventoryInspection: {} });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Create count · 0 bins' })).toBeInTheDocument());
  expect(screen.queryByTestId('count-map')).toBeNull();
  expect(screen.queryByText('No bins currently need reconciliation.')).toBeNull();
});

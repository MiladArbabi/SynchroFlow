// SF-UX-FREE-SCAN-CONSOLIDATION-001 (L1.3) — Free Stow canonical shell parity.
// FS-D05/D15/D19/D22/D24/D25/D34 and FS-D09/§7E geometry distinctions.
// Movement / recovery semantics stay owned by FreeStowSessionPage.rc02.
import fs from 'fs';
import path from 'path';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import FreeStowSessionPage from '../../../../modules/wms/src/ui/pages/FreeStowSessionPage';

jest.mock('@lasyncro/shared/ui', () => ({
  IsometricCanvas: (props: any) => <div data-testid="warehouse-canvas" data-selected={props.selectedLocationCode}>Warehouse map</div>,
}));

const recovery = () => ({
  scopeKey: '7:9:1', writesEnabled: true, read: jest.fn(() => null),
  preview: jest.fn(async (q: any) => ({ source_location: 'A', ...(q.destination_scan ? { destination_location: 'B' } : {}),
    ...(q.lasyncro_unit_id ? { custody_version: 'v1', lasyncro_unit_id: q.lasyncro_unit_id } : {}) })),
  submit: jest.fn().mockResolvedValue(undefined), check: jest.fn().mockResolvedValue(undefined),
});
const scan = (value: string) => {
  const input = screen.getByRole('textbox', { name: /Scan/ });
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter' });
};
const placed = [
  { location_code: 'WH', type: 'warehouse', position_x: 0, position_y: 0 },
  { location_code: 'A', type: 'bin', position_x: 1, position_y: 1 },
] as any;

describe('FS-D24/D09 — map via the shell, geometry distinctions', () => {
  it('placed floor: canonical mobile "Show map" toggle reveals exactly one map', () => {
    render(<FreeStowSessionPage recovery={recovery() as any} floorZones={placed} onExit={jest.fn()} />);
    expect(screen.queryByTestId('warehouse-canvas')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show map' }));
    expect(screen.getAllByTestId('warehouse-canvas')).toHaveLength(1);
  });

  it.each([
    ['unresolved geometry (undefined)', undefined],
    ['configured empty floor', []],
    ['bootstrapped warehouse root only', [{ location_code: 'WH', type: 'warehouse', position_x: 0, position_y: 0 }]],
    ['unplaced bins', [{ location_code: 'A', type: 'bin', position_x: null, position_y: null }]],
  ])('%s: no map and no map toggle (text-only directions)', (_l, zones) => {
    render(<FreeStowSessionPage recovery={recovery() as any} floorZones={zones as any} onExit={jest.fn()} />);
    expect(screen.queryByTestId('warehouse-canvas')).toBeNull();
    expect(screen.queryByRole('button', { name: /show map/i })).toBeNull();
  });
});

describe('FS-D15/D19 — canonical exit safeguards', () => {
  // A5: Exit always presents the canonical task-based Stow exit sheet.
  it('Exit with nothing started presents the canonical exit sheet; Leave exits', async () => {
    const onExit = jest.fn();
    render(<FreeStowSessionPage recovery={recovery() as any} onExit={onExit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    expect(onExit).not.toHaveBeenCalled();
    expect(await screen.findByRole('dialog')).toHaveTextContent('No movement is in progress.');
    expect(screen.getByRole('button', { name: 'Keep moving' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Leave Free Stow' }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('Exit mid-movement opens the canonical exit sheet; Keep moving resumes, Leave exits', async () => {
    const onExit = jest.fn();
    render(<FreeStowSessionPage recovery={recovery() as any} onExit={onExit} />);
    scan('A');
    await screen.findByRole('textbox', { name: 'Scan product' });
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    expect(onExit).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Keep moving' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Leave Free Stow' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave Free Stow' }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('Exit is disabled while a movement submission is in flight', async () => {
    const r = recovery();
    r.preview.mockImplementation(async (q: any) => ({ source_location: 'A', ...(q.destination_scan ? { destination_location: 'B' } : {}),
      ...(q.lasyncro_unit_id ? { lasyncro_unit_id: q.lasyncro_unit_id, variant_id: '11111111-1111-4111-8111-111111111111', custody_version: 'v1', product_title: 'Blue cup' } : {}) }));
    r.submit.mockImplementation(() => new Promise(() => {}));
    render(<FreeStowSessionPage recovery={r as any} onExit={jest.fn()} />);
    scan('A'); await screen.findByRole('textbox', { name: 'Scan product' });
    scan('LSU-a'); await screen.findByRole('textbox', { name: 'Scan new location' });
    scan('B');
    await waitFor(() => expect(r.submit).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Exit' })).toBeDisabled();
  });
});

describe('FS-D25/D34 — no independent presentation overrides', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../../../modules/wms/src/ui/pages/FreeStowSessionPage.tsx'), 'utf8');
  it('does not override the shared shell width or bypass its map / overlay regions', () => {
    expect(src).not.toMatch(/\[data-testid="free-stow-session"\] > main/);
    expect(src).not.toMatch(/desktopMapLayout=\{false\}/);
    expect(src).not.toMatch(/map=\{null\}/);
    expect(src).not.toMatch(/overlay=\{null\}/);
    expect(src).not.toMatch(/exitDisabled=\{false\}/);
  });
});

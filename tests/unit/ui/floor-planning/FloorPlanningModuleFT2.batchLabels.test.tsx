import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import FloorPlanningModuleFT2, { type WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import type { PrintSubmitResult } from '../../../../modules/floor-planning/src/ui/components/PrintPreviewPanel';

jest.mock('@lasyncro/shared/ui', () => ({
  ...jest.requireActual('../../../../modules/shared/src/ui'),
  ModuleErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ModuleLoadingSkeleton: () => null,
  IsometricCanvas: () => null,
}));
jest.mock('../../../../modules/floor-planning/src/ui/components/CanvasEditor', () => ({
  CanvasEditor: () => null,
  ZONE_COLORS: {}, ZONE_STROKE: {},
}));
jest.mock('jsbarcode', () => ({ __esModule: true, default: jest.fn() }));

// Release D slice 4: the labels are chosen in Locations & labels, which opens with nothing chosen.
it('excludes the passive warehouse and inactive locations from labels and submits the displayed eligible count', async () => {
  const stock: WarehouseZone = {
    location_code: 'ROOT-PICK', type: 'bin', parent_location_code: 'MAIN-FLOOR',
    barcode: null, active: true, children_count: 0,
    position_x: 1, position_y: 1, width: 2, depth: 2, orientation: 0,
    rack_levels: 1, zone_type: 'pick', last_printed_at: null, warehouse_name: null,
  };
  const zones: WarehouseZone[] = [
    { ...stock, location_code: 'MAIN-FLOOR', type: 'warehouse', parent_location_code: null, zone_type: null },
    stock,
    { ...stock, location_code: 'AISLE-01', type: 'lane', zone_type: null },
    { ...stock, location_code: 'SHELF-01', type: 'shelf' },
    { ...stock, location_code: 'INACTIVE-01', active: false },
  ];
  const submit = jest.fn<Promise<PrintSubmitResult>, [string[], string]>()
    .mockResolvedValue({ outcome: 'dispatched', printerName: 'Synthetic printer' });
  render(<FloorPlanningModuleFT2
    data={{ zones, product_barcodes: [] }} isLoading={false} isError={false}
    onRefresh={jest.fn()} onBatchPrintBarcodes={submit}
  />);

  fireEvent.click(screen.getByRole('button', { name: 'Locations & labels' }));
  expect(screen.getByRole('button', { name: 'Preview labels' })).toBeDisabled();
  expect(screen.queryByRole('checkbox', { name: 'Select MAIN-FLOOR' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select all shown locations' }));
  const preview = screen.getByRole('button', { name: /^Preview \d+ labels$/ });
  const displayedCount = Number(preview.textContent?.match(/\d+/)?.[0]);
  fireEvent.click(preview);
  fireEvent.click(screen.getByRole('button', { name: `Print ${displayedCount} labels` }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  const [submittedCodes, formatId] = submit.mock.calls[0];
  expect(submittedCodes).not.toContain('MAIN-FLOOR');
  expect(submittedCodes).toEqual(['AISLE-01', 'ROOT-PICK', 'SHELF-01']);
  expect(submittedCodes).not.toContain('INACTIVE-01');
  expect(displayedCount).toBe(submittedCodes.length);
  expect(displayedCount).toBe(3);
  expect(formatId).toBe('avery-5160');
});

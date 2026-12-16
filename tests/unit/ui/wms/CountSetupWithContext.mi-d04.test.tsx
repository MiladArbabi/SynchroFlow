// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 MI-D04/MI-D06 — the shared Reconcile host
// derives opening guidance only from canonical first entry and passes the
// canonical signed stock (or unknown) to Count setup.
import { fireEvent, render, screen } from '@testing-library/react';

const mockDialog = jest.fn();
const mockNavigate = jest.fn();
let mockChecklist: Record<string, unknown> = { firstEntry: false, firstEntryItems: [] };
let mockOccupancy: unknown = { data: { inventoryInspection: { 'A-1': { on_hand_quantity: 3 } } } };
jest.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }));
jest.mock('hooks/useActivationChecklist', () => ({ FIRST_ENTRY_COUNT_KEY: 'first-entry-count', useActivationChecklist: () => mockChecklist }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({ useWarehouseGridOccupancy: () => mockOccupancy }));
jest.mock('../../../../modules/wms/src/ui/components/CountSetupDialog', () => ({ __esModule: true,
  default: (p: any) => { mockDialog(p); return p.openingGuidance?.action
    ? <button type="button" onClick={p.openingGuidance.action.onOpen}>{p.openingGuidance.action.label}</button> : null; } }));

import CountSetupWithContext from '../../../../apps/frontend/src/pages/wms/CountSetupWithContext';

const base = { gridLocations: [], onFetchPreview: jest.fn(), onFetchAssignees: jest.fn(), onCreate: jest.fn(), onSetupBinsClick: jest.fn(), onClose: jest.fn() };
beforeEach(() => { mockDialog.mockClear(); mockNavigate.mockClear(); base.onClose.mockClear(); });

test('ordinary reconciliation gets stock truth and no opening guidance', () => {
  render(<CountSetupWithContext {...base} />);
  expect(mockDialog.mock.lastCall[0].openingGuidance).toBeNull();
  expect(mockDialog.mock.lastCall[0].inventoryInspection).toEqual({ 'A-1': { on_hand_quantity: 3 } });
});

test('first entry is guided to the canonical opening count action', () => {
  mockChecklist = { firstEntry: true, firstEntryItems: [
    { key: 'first-entry-count', label: 'Count opening stock', complete: false, action: { kind: 'navigate', label: 'Start opening count', route: '/warehouse/operations?opening=1' } },
  ] };
  render(<CountSetupWithContext {...base} />);
  expect(mockDialog.mock.lastCall[0].openingGuidance).toMatchObject({ title: 'Count opening stock' });
  fireEvent.click(screen.getByRole('button', { name: 'Start opening count' }));
  expect(base.onClose).toHaveBeenCalledTimes(1);
  expect(mockNavigate).toHaveBeenCalledWith('/warehouse/operations?opening=1');
});

test('a locked opening step explains its prerequisite without an action; unknown stock stays unknown', () => {
  mockOccupancy = { data: undefined };
  mockChecklist = { firstEntry: true, firstEntryItems: [
    { key: 'first-entry-count', label: 'Count opening stock', complete: false, subtitle: 'Choose your Shopify location first so LaSyncro knows where inventory updates belong.' },
  ] };
  render(<CountSetupWithContext {...base} />);
  expect(mockDialog.mock.lastCall[0].openingGuidance).toEqual({ title: 'Count opening stock', body: 'Choose your Shopify location first so LaSyncro knows where inventory updates belong.' });
  expect(mockDialog.mock.lastCall[0].inventoryInspection).toBeUndefined();
});

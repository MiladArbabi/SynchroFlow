import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import GlobalFreeScanButton from '../../../../apps/frontend/src/components/OpsConsole/GlobalFreeScanButton';
import { FreeScanExecutionProvider } from '../../../../apps/frontend/src/runtime/freeScan/FreeScanExecutionProvider';

const mockNavigate = jest.fn();
let mockRole = 'owner';
let mockIntakeAllowed = true;
let mockOperationsAllowed = true;

jest.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate,
  useLocation: () => ({ pathname: '/overview', search: '', hash: '', state: null, key: 'k' }) }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: mockRole } }) }));
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn().mockResolvedValue({ data: {} }), post: jest.fn() } }));
jest.mock('hooks/usePlanEntitlement', () => ({ usePlanEntitlement: () => ({ can: () => true, hasResolved: true }) }));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('../../../../modules/wms/src/ui/pages/ReturnSessionPage', () => ({ __esModule: true,
  default: (p: any) => <div data-testid="return-intake" data-job={p.returnJobId}><button onClick={p.onComplete}>Finish intake</button></div> }));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({
  isResolved: true,
  decide: (id: string) => ({ allowed: id === 'warehouse.free_scan' ||
    (id === 'warehouse.operations' && mockOperationsAllowed) ||
    (id === 'returns.intake' && mockIntakeAllowed) }),
}) }));
jest.mock('pages/problem-center/useProblemCenterAccess', () => ({
  useProblemCenterAccess: () => ({ canAccess: false, canResolve: false }),
}));
jest.mock('pages/problem-center/GlobalReplacementFinderDialog', () => ({ default: () => null }));
jest.mock('pages/ft2-pages/UnitLabelingWorkflow', () => ({ default: () => null }));
jest.mock('pages/returns/ReturnScanDialog', () => ({ __esModule: true, default: ({ onClose, onResolved }: any) => <div role="dialog" aria-label="Scan a return">
  <button onClick={() => onResolved({ returnJobId: 'job / 7', status: 'in_progress' })}>Open intake</button>
  <button onClick={() => onResolved({ returnJobId: 'job / 8', status: 'awaiting_decision' })}>Open decision</button>
  <button onClick={onClose}>Close return</button>
</div> }));

beforeEach(() => {
  mockNavigate.mockClear();
  mockRole = 'owner'; mockIntakeAllowed = true; mockOperationsAllowed = true;
});

function openLauncher() {
  // L1.3 FS-D28: the trigger opens the persistent shell owner's launcher.
  render(<FreeScanExecutionProvider><GlobalFreeScanButton /></FreeScanExecutionProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Free Scan' }));
  return screen.getByRole('dialog', { name: 'Free Scan' });
}

test('authorized management sees the return tile and opens the canonical return intake', () => {
  const launcher = openLauncher();
  expect(within(launcher).getByRole('list', { name: 'Free Scan modes' }).querySelectorAll('li')).toHaveLength(7);
  fireEvent.click(within(launcher).getByRole('button', { name: 'Scan a Return' }));
  expect(screen.queryByRole('dialog', { name: 'Free Scan' })).not.toBeInTheDocument();
  expect(screen.getByRole('dialog', { name: 'Scan a return' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Open intake' }));
  // L1.3 FS-D31: identification alone never redirects; the handoff is explicit.
  expect(mockNavigate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Continue to intake' }));
  // L1.3 OD-2: intake opens in the execution overlay, without navigation.
  expect(screen.getByTestId('return-intake')).toHaveAttribute('data-job', 'job / 7');
  expect(mockNavigate).not.toHaveBeenCalled();
});

test('awaiting decision routes to the exact Returns Items job', () => {
  const launcher = openLauncher();
  fireEvent.click(within(launcher).getByRole('button', { name: 'Scan a Return' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open decision' }));
  expect(mockNavigate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Open return decision' }));
  expect(mockNavigate).toHaveBeenCalledWith('/returns/items?returnJobId=job%20%2F%208');
});

test.each([
  ['operator', true, true],
  ['owner', false, true],
  ['owner', true, false],
])('return tile is disabled without management and both capabilities: %s %s %s', (role, intake, operations) => {
  mockRole = role; mockIntakeAllowed = intake; mockOperationsAllowed = operations;
  const launcher = openLauncher();
  const tile = within(launcher).getByRole('button', { name: 'Scan a Return' });
  expect(tile).toBeDisabled();
  fireEvent.click(tile);
  expect(screen.queryByRole('dialog', { name: 'Scan a return' })).not.toBeInTheDocument();
  expect(mockNavigate).not.toHaveBeenCalled();
});

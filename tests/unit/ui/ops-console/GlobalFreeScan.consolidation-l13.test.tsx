// SF-UX-FREE-SCAN-CONSOLIDATION-001 (L1.3) — global Free Scan presentation owner.
// FS-D03 (in-place modal), FS-D12 (replace, never stack), FS-D13 (Back → launcher),
// FS-D14 (X closes, no navigation), FS-D31 (identifying a return never redirects).
import { fireEvent, render, screen, within } from '@testing-library/react';
import GlobalFreeScanButton from '../../../../apps/frontend/src/components/OpsConsole/GlobalFreeScanButton';
import { FreeScanExecutionProvider } from '../../../../apps/frontend/src/runtime/freeScan/FreeScanExecutionProvider';

const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate,
  useLocation: () => ({ pathname: '/overview', search: '', hash: '', state: null, key: 'k' }) }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'owner', shop_id: 7, id: 9 } }) }));
jest.mock('hooks/usePlanEntitlement', () => ({ usePlanEntitlement: () => ({ can: () => true, hasResolved: true }) }));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('../../../../modules/wms/src/ui/pages/ReturnSessionPage', () => ({ __esModule: true,
  default: (p: any) => <div data-testid="return-intake" data-job={p.returnJobId}><button onClick={p.onComplete}>Finish intake</button></div> }));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved: true, decide: () => ({ allowed: true }) }) }));
jest.mock('pages/problem-center/useProblemCenterAccess', () => ({ useProblemCenterAccess: () => ({ canAccess: true, canResolve: true }) }));
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn() } }));
jest.mock('pages/ft2-pages/VariantDetailModalHost', () => ({ renderCanonicalScanEntity: () => null }));

const child = (label: string) => ({ onClose, onBack }: any) => <div role="dialog" aria-label={label}>
  {onBack && <button onClick={onBack}>Back to Free Scan</button>}
  <button onClick={onClose}>Close {label}</button>
</div>;
jest.mock('../../../../modules/wms/src/ui/components/ScanInfoDialog', () => ({ __esModule: true, default: (p: any) => p.open ? child('Scan Info')(p) : null }));
jest.mock('pages/ft2-pages/UnitLabelingWorkflow', () => ({ __esModule: true, default: (p: any) => child('Print LSU Labels')(p) }));
jest.mock('pages/problem-center/GlobalReplacementFinderDialog', () => ({ __esModule: true, default: (p: any) => child('Find Replacement')(p) }));
jest.mock('pages/returns/ReturnScanDialog', () => ({ __esModule: true, default: (p: any) => <div role="dialog" aria-label="Scan a return">
  {p.onBack && <button onClick={p.onBack}>Back to Free Scan</button>}
  <button onClick={() => p.onResolved({ returnJobId: 'job 7', status: 'in_progress' })}>Identify intake</button>
  <button onClick={() => p.onResolved({ returnJobId: 'job 8', status: 'awaiting_decision' })}>Identify decision</button>
</div> }));

beforeEach(() => mockNavigate.mockClear());

function open() {
  // L1.3 FS-D28: the trigger opens the persistent shell owner's launcher.
  render(<FreeScanExecutionProvider><GlobalFreeScanButton /></FreeScanExecutionProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Free Scan' }));
  return screen.getByRole('dialog', { name: 'Free Scan' });
}
const pick = (tile: string) => fireEvent.click(within(open()).getByRole('button', { name: tile }));

describe('FS-D03/D12 — Scan Info opens in place as a modal', () => {
  it('replaces the launcher with Scan Info and does not navigate', () => {
    pick('Scan Info');
    expect(screen.queryByRole('dialog', { name: 'Free Scan' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Scan Info' })).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe.each(['Scan Info', 'Print LSU Labels', 'Find Replacement', 'Scan a Return'])('FS-D13/D14 — %s', (tile) => {
  const dialogName = tile === 'Scan a Return' ? 'Scan a return' : tile;
  it('Back returns to the launcher (no stacking, no navigation)', () => {
    pick(tile);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Free Scan' }));
    expect(screen.queryByRole('dialog', { name: dialogName })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Free Scan' })).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe('FS-D31 — identifying a return never redirects by itself', () => {
  it('Identify decision shows an explicit handoff; only that action navigates', () => {
    pick('Scan a Return');
    fireEvent.click(screen.getByRole('button', { name: 'Identify decision' }));
    expect(mockNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open return decision' }));
    expect(mockNavigate).toHaveBeenCalledWith('/returns/items?returnJobId=job%208');
  });

  // L1.3 OD-2 (supersedes the Attempt 1 intake navigation): intake runs in
  // the execution overlay over the originating screen; nothing navigates.
  it('Identify intake shows an explicit handoff; that action opens intake in place', () => {
    pick('Scan a Return');
    fireEvent.click(screen.getByRole('button', { name: 'Identify intake' }));
    expect(screen.queryByTestId('return-intake')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to intake' }));
    expect(screen.getByRole('dialog', { name: 'Return intake' })).toBeInTheDocument();
    expect(screen.getByTestId('return-intake')).toHaveAttribute('data-job', 'job 7');
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

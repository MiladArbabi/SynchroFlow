import { render, screen } from '@testing-library/react';
import FreeScanModeDialog from '../../../../modules/wms/src/ui/components/FreeScanModeDialog';

const base = { reportAvailable: false, recoveryState: 'none' as const, canReconcile: false, recountLocked: true,
  onClose: jest.fn(), onSelect: jest.fn() };

it.each([
  ['loading', 'Checking availability…'],
  ['error', 'Could not check availability. Reopen Free Scan to retry.'],
  ['unavailable', 'Free Stow is disabled for this warehouse'],
] as const)('explains %s without enabling Free Stow', (stowStatus, message) => {
  const view = render(<FreeScanModeDialog {...base} stowStatus={stowStatus} />);
  expect(screen.getByRole('button', { name: 'Free Stow' })).toBeDisabled();
  expect(screen.getByText(message)).toBeInTheDocument();
  view.unmount();
});

it('enables Free Stow only when the fenced authority says it is available', () => {
  render(<FreeScanModeDialog {...base} stowStatus="ready" stowAvailable />);
  expect(screen.getByRole('button', { name: 'Free Stow' })).toBeEnabled();
});

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ReturnScanDialog from '../../../../apps/frontend/src/pages/returns/ReturnScanDialog';

const mockScan = jest.fn();
jest.mock('../../../../apps/frontend/src/pages/returns/useReturnScan', () => ({
  useReturnScan: () => ({ mutateAsync: mockScan }),
}));
jest.mock('@lasyncro/shared/ui', () => ({
  EntityDetailModal: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

test('explicit return intake selects a package before opening inspection', async () => {
  const opened = jest.fn();
  mockScan.mockReset();
  mockScan.mockResolvedValueOnce({ ambiguous: true, returnJobId: null, status: 'expected',
    candidates: [{ returnJobId: 'one', parcelSequence: 1 }, { returnJobId: 'two', parcelSequence: 2 }] });
  mockScan.mockResolvedValueOnce({ returnJobId: 'two', status: 'in_progress', claimedByOther: false });
  render(<ReturnScanDialog onClose={jest.fn()} onResolved={opened} />);
  fireEvent.change(screen.getByLabelText('Invoice or unit barcode'), { target: { value: 'LSO-RETURN' } });
  fireEvent.click(screen.getByRole('button', { name: 'Scan' }));
  await screen.findByText('Which package are you holding?');
  expect(opened).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Package 2' }));
  await waitFor(() => expect(opened).toHaveBeenCalledWith(expect.objectContaining({ returnJobId: 'two' })));
  expect(mockScan).toHaveBeenLastCalledWith({ scannedValue: 'LSO-RETURN', returnJobId: 'two' });
});

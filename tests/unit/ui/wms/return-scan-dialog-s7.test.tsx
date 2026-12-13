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

test('shipped unit scan preserves the resolved job and refuses another operator claim', async () => {
  const opened = jest.fn();
  mockScan.mockReset();
  mockScan.mockResolvedValueOnce({ returnJobId: 'claimed-job', status: 'in_progress', claimedByOther: true });
  mockScan.mockResolvedValueOnce({ returnJobId: 'own-job', status: 'in_progress', claimedByOther: false });
  render(<ReturnScanDialog onClose={jest.fn()} onResolved={opened} />);
  const input = screen.getByLabelText('Invoice or unit barcode');
  fireEvent.change(input, { target: { value: 'LSU-SHIPPED' } });
  fireEvent.click(screen.getByRole('button', { name: 'Scan' }));
  expect(await screen.findByText('This return is already claimed by another operator.')).toBeInTheDocument();
  expect(opened).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Scan' }));
  await waitFor(() => expect(opened).toHaveBeenCalledWith(expect.objectContaining({ returnJobId: 'own-job' })));
  expect(mockScan).toHaveBeenCalledWith({ scannedValue: 'LSU-SHIPPED', returnJobId: undefined });
});

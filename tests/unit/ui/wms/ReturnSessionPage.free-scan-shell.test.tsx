import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ReturnSessionPage, { type ReturnJobDetail } from '../../../../modules/wms/src/ui/pages/ReturnSessionPage';

const job: ReturnJobDetail = {
  return_job_id: 'job-1', origin: 'customer_return', status: 'in_progress', external_order_id: '800001',
  total_refund_amount: '0', created_at: new Date().toISOString(), lines: [],
};

it('uses the operational shell and keeps Exit disabled during a line write', async () => {
  let resolveWrite: (() => void) | undefined;
  const add = jest.fn(() => new Promise<void>(resolve => { resolveWrite = resolve; }));
  const exit = jest.fn();
  render(<ReturnSessionPage returnJobId="job-1" onFetchReturnJob={jest.fn().mockResolvedValue(job)}
    onAddReturnLine={add} onProcessReturnLine={jest.fn()} onCompleteReturnJob={jest.fn()}
    onComplete={jest.fn()} onExit={exit} />);
  await screen.findByText('Line items');
  expect(screen.getByTestId('return-intake-session')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: 'Scan product barcode' }), { target: { value: 'SKU-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add line' }));
  expect(screen.getByRole('button', { name: 'Exit' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
  expect(exit).not.toHaveBeenCalled();
  resolveWrite?.();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Exit' })).toBeEnabled());
  // A5: Exit presents the canonical task-based Stow exit sheet; leaving never completes or cancels.
  fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
  expect(exit).not.toHaveBeenCalled();
  expect(await screen.findByRole('dialog')).toHaveTextContent('The return is not completed or cancelled');
  fireEvent.click(screen.getByRole('button', { name: 'Keep receiving' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Leave return intake' })).toBeNull());
  expect(exit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Leave return intake' }));
  expect(exit).toHaveBeenCalledTimes(1);
});

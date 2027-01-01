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

it('says why a line was refused', async () => {
  const line = { lasyncro_refund_line_item_id: 'l1', refunded_quantity: 1, quantity_received: null, item_condition: null, processed_at: null, variant_title: 'M', sku: 'S' };
  render(<ReturnSessionPage returnJobId="job-1" onFetchReturnJob={jest.fn().mockResolvedValue({ ...job, lines: [line] })}
    onAddReturnLine={jest.fn()} onProcessReturnLine={jest.fn().mockRejectedValue(new Error('This line was already received'))}
    onCompleteReturnJob={jest.fn()} onComplete={jest.fn()} onExit={jest.fn()} />);
  fireEvent.click(await screen.findByText(/^resellable$/i));
  fireEvent.click(screen.getByRole('button', { name: 'Save line' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('This line was already received');
});

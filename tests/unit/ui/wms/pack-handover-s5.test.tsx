/**
 * SF-SHIP-S5.2/S5.4 — Packed Orders handover (H1–H4): per-package departure shown; one package, one order or a
 * confirmed bulk collection is sent through onConfirmHandover; refusals are shown per order; the list is re-read.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PackedOrdersAccess, { type PackedOrderSummary } from '../../../../modules/wms/src/ui/components/PackedOrdersAccess';

const A: PackedOrderSummary = { lasyncro_order_id: 'order-a', external_order_id: '2001', external_order_name: '2001', packed_at: '2026-12-09T10:00:00Z', dispatch_status: 'partially_shipped',
  parcels: [{ parcel_id: 'pa1', sequence: 1, departed_at: '2026-12-09T11:00:00Z', departure_source: 'carrier' }, { parcel_id: 'pa2', sequence: 2, departed_at: null }] };
const B: PackedOrderSummary = { lasyncro_order_id: 'order-b', external_order_id: '2002', external_order_name: '2002', packed_at: '2026-12-09T09:00:00Z', dispatch_status: 'packed',
  parcels: [{ parcel_id: 'pb1', sequence: 1, departed_at: null }] };

function setup(onConfirmHandover = jest.fn().mockResolvedValue([{ lasyncro_order_id: 'order-a', ok: true, status: 'shipped', remaining: 0 }])) {
  const props = { onFetchPackedOrders: jest.fn().mockResolvedValue([A, B]), onReprintInvoice: jest.fn(), onConfirmHandover };
  render(<PackedOrdersAccess {...(props as any)} />);
  return props;
}
const openList = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Packed orders · Reprint invoice' }));
  await screen.findByText('Order 2001');
};

describe('Packed Orders handover (SF-SHIP-S5)', () => {
  it('contextual order handoff opens the existing list on that order without dispatching', async () => {
    const onFetchPackedOrders = jest.fn().mockResolvedValue([A, B]);
    const onConfirmHandover = jest.fn();
    render(<PackedOrdersAccess requestedOrderId="order-b" onFetchPackedOrders={onFetchPackedOrders}
      onReprintInvoice={jest.fn()} onConfirmHandover={onConfirmHandover} />);
    expect(await screen.findByText('Order 2002')).toBeInTheDocument();
    expect(screen.queryByText('Order 2001')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search order number' })).toHaveValue('order-b');
    expect(onConfirmHandover).not.toHaveBeenCalled();
  });
  it('H1 shows each package of a multi-package order with its departure; departed packages have no action', async () => {
    setup();
    await openList();
    expect(screen.getByText(/Package 1 · left .*\(carrier scan\)/)).toBeTruthy();
    expect(screen.getByText('Package 2 · waiting for the carrier')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Handed to carrier: Order 2001, package 1' })).toBeNull();
    expect(screen.getByText('Partly handed to the carrier.')).toBeTruthy();
  });

  it('H2 one package → exactly that package is sent; the list is re-read', async () => {
    const p = setup();
    await openList();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Handed to carrier: Order 2001, package 2' })); });
    expect(p.onConfirmHandover).toHaveBeenCalledWith([{ lasyncro_order_id: 'order-a', parcel_ids: ['pa2'] }]);
    await waitFor(() => expect(p.onFetchPackedOrders).toHaveBeenCalledTimes(2));
  });

  it('H3 bulk collection needs a confirmation and sends every waiting package of every shown order', async () => {
    const p = setup(jest.fn().mockResolvedValue([{ lasyncro_order_id: 'order-a', ok: true, status: 'shipped' }, { lasyncro_order_id: 'order-b', ok: true, status: 'shipped' }]));
    await openList();
    fireEvent.click(screen.getByRole('button', { name: 'Carrier collected: hand over 2 packages' }));
    expect(p.onConfirmHandover).not.toHaveBeenCalled();
    screen.getByText('Confirm the carrier collected 2 packages from 2 orders shown?');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm handover' })); });
    expect(p.onConfirmHandover).toHaveBeenCalledTimes(1);
    expect(p.onConfirmHandover).toHaveBeenCalledWith([{ lasyncro_order_id: 'order-a', parcel_ids: ['pa2'] }, { lasyncro_order_id: 'order-b', parcel_ids: ['pb1'] }]);
  });

  it('H4 a refused order shows the server reason (e.g. test label); nothing else is claimed', async () => {
    setup(jest.fn().mockResolvedValue([{ lasyncro_order_id: 'order-b', ok: false, error: 'TEST_LABEL_NOT_DISPATCHABLE', message: 'This order has a carrier TEST label.' }]));
    await openList();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Handed to carrier: Order 2002' })); });
    expect((await screen.findByRole('alert')).textContent).toContain('TEST label');
  });
});

// A commercial cancellation is shown; it never stops a physical departure being recorded.
describe('cancelled orders awaiting handover', () => {
  const open = async () => {
    const onConfirmHandover = jest.fn().mockResolvedValue([]);
    render(<PackedOrdersAccess {...({ onFetchPackedOrders: jest.fn().mockResolvedValue([A, { ...B, order_cancelled: true }]), onReprintInvoice: jest.fn(), onConfirmHandover } as any)} />);
    await openList();
    return onConfirmHandover;
  };

  it('marks the cancelled order only', async () => {
    await open();
    expect(screen.getByText('Order 2002').closest('li')).toHaveTextContent('Order cancelled');
    expect(screen.getByText('Order 2001').closest('li')).not.toHaveTextContent('Order cancelled');
  });

  it('warns in the bulk confirmation and still sends every package', async () => {
    const onConfirmHandover = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Carrier collected: hand over 2 packages' }));
    expect(screen.getByTestId('bulk-handover')).toHaveTextContent('Cancelled: 2002. Confirm only if the carrier really collected it.');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm handover' })); });
    expect(onConfirmHandover).toHaveBeenCalledWith([{ lasyncro_order_id: 'order-a', parcel_ids: ['pa2'] }, { lasyncro_order_id: 'order-b', parcel_ids: ['pb1'] }]);
  });
});

import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import PackOrderPicker from '../../../../modules/wms/src/ui/components/PackOrderPicker';

// Two orders: these read-recovery invariants must hold without the S8.4 D03 single-order direct entry
// (which deliberately opens a lone order and is covered by pack-ux-alignment-s84).
const orders = [{ lasyncro_order_id: 'order', external_order_id: '1001', external_order_name: '1001', warehouse_status: 'picked',
  packable: true, line_items: [] }, { lasyncro_order_id: 'order-2', external_order_id: '1002', external_order_name: '1002', warehouse_status: 'picked',
  packable: true, line_items: [] }];
const queue = [{ pick_batch_id: 'batch', lasyncro_order_id: 'order', external_order_id: '1001', external_order_name: '1001',
  warehouse_status: 'picked', pack_state: 'ready', packable: true, session_state: 'available', session: null },
  { pick_batch_id: 'batch', lasyncro_order_id: 'order-2', external_order_id: '1002', external_order_name: '1002',
  warehouse_status: 'picked', pack_state: 'ready', packable: true, session_state: 'available', session: null }];
const failure = (message: string) => ({ response: { status: 503, data: { message } } });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const flush = () => act(async () => {});
function setup(over: Record<string, unknown> = {}) {
  const props = { batchId: 'batch', onFetchOrders: jest.fn().mockResolvedValue(orders),
    onFetchQueue: jest.fn().mockResolvedValue(queue), onOpenOrder: jest.fn().mockResolvedValue(undefined),
    onTakeover: jest.fn(), onAuthorize: jest.fn(), ...over };
  const view = render(<PackOrderPicker {...props as any} />);
  return { props, ...view };
}
function noWrites(p: ReturnType<typeof setup>['props']) {
  expect(p.onOpenOrder).not.toHaveBeenCalled();
  expect(p.onTakeover).not.toHaveBeenCalled();
  expect(p.onAuthorize).not.toHaveBeenCalled();
}
beforeEach(() => jest.useFakeTimers());
afterEach(() => { cleanup(); jest.useRealTimers(); });

it('orders 200 / queue 200 enables the authoritative row without starting work', async () => {
  const p = setup(); await flush();
  expect(screen.getByRole('button', { name: 'Pack order 1001' })).toBeEnabled();
  expect(screen.queryByRole('progressbar')).toBeNull(); expect(screen.queryByRole('alert')).toBeNull();
  noWrites(p.props);
});
it('RED oracle: orders 503 stays visible after delayed queue 200; settled failure has no spinner or writes', async () => {
  const q = deferred<any>();
  const p = setup({ onFetchOrders: jest.fn().mockRejectedValue(failure('Order list unavailable')),
    onFetchQueue: jest.fn().mockReturnValue(q.promise), resumeOrderId: 'order' });
  await flush(); expect(screen.getByText('Order list unavailable')).toBeInTheDocument();
  await act(async () => q.resolve(queue));
  expect(screen.getByText('Order list unavailable')).toBeInTheDocument();
  expect(screen.queryByRole('progressbar')).toBeNull(); expect(screen.queryByText('Loading order sessions…')).toBeNull();
  expect(screen.getByRole('button', { name: 'Retry orders' })).toBeEnabled(); noWrites(p.props);
});
it('orders 200 / queue 503 keeps its own settled error and exposes queue retry only', async () => {
  const o = deferred<any>();
  const p = setup({ onFetchOrders: jest.fn().mockReturnValue(o.promise),
    onFetchQueue: jest.fn().mockRejectedValue(failure('Queue unavailable')) });
  await flush(); await act(async () => o.resolve(orders));
  expect(screen.getByText('Queue unavailable')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Retry queue' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Retry orders' })).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull(); expect(screen.queryByText('Loading order sessions…')).toBeNull();
  noWrites(p.props);
});
it('orders 503 / queue 503 retains both errors without indefinite loading or work', async () => {
  const p = setup({ onFetchOrders: jest.fn().mockRejectedValue(failure('Order list unavailable')),
    onFetchQueue: jest.fn().mockRejectedValue(failure('Queue unavailable')) }); await flush();
  expect(screen.getByText('Order list unavailable')).toBeInTheDocument(); expect(screen.getByText('Queue unavailable')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Retry orders' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Retry queue' })).toBeEnabled();
  expect(screen.queryByRole('progressbar')).toBeNull(); expect(screen.queryByText('Loading order sessions…')).toBeNull(); noWrites(p.props);
});
it('orders 503 → retry 200 recovers only the failed endpoint and does not loop', async () => {
  const fetchOrders = jest.fn().mockRejectedValueOnce(failure('Order list unavailable')).mockResolvedValue(orders);
  const p = setup({ onFetchOrders: fetchOrders }); await flush();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry orders' })));
  expect(screen.getByRole('button', { name: 'Pack order 1001' })).toBeEnabled();
  expect(screen.queryByText('Order list unavailable')).toBeNull();
  expect(fetchOrders).toHaveBeenCalledTimes(2); expect(p.props.onFetchQueue).toHaveBeenCalledTimes(1); noWrites(p.props);
});
it('queue 503 → retry 200 recovers only the failed endpoint and does not loop', async () => {
  const fetchQueue = jest.fn().mockRejectedValueOnce(failure('Queue unavailable')).mockResolvedValue(queue);
  const p = setup({ onFetchQueue: fetchQueue }); await flush();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry queue' })));
  expect(screen.getByRole('button', { name: 'Pack order 1001' })).toBeEnabled();
  expect(screen.queryByText('Queue unavailable')).toBeNull();
  expect(fetchQueue).toHaveBeenCalledTimes(2); expect(p.props.onFetchOrders).toHaveBeenCalledTimes(1); noWrites(p.props);
});
it('an older orders success cannot erase a newer orders failure', async () => {
  const old = deferred<any>(); const p = setup({ onFetchOrders: jest.fn().mockReturnValue(old.promise) }); await flush();
  const latest = jest.fn().mockRejectedValue(failure('New order-list failure'));
  p.rerender(<PackOrderPicker {...p.props as any} onFetchOrders={latest} />); await flush();
  await act(async () => old.resolve(orders));
  expect(screen.getByText('New order-list failure')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Pack order 1001' })).toBeNull(); noWrites(p.props);
});
it('an older orders failure cannot erase a newer success', async () => {
  const old = deferred<any>(); const p = setup({ onFetchOrders: jest.fn().mockReturnValue(old.promise) }); await flush();
  p.rerender(<PackOrderPicker {...p.props as any} onFetchOrders={jest.fn().mockResolvedValue(orders)} />); await flush();
  await act(async () => old.reject(failure('Stale orders failure')));
  expect(screen.queryByText('Stale orders failure')).toBeNull(); expect(screen.getByRole('button', { name: 'Pack order 1001' })).toBeEnabled(); noWrites(p.props);
});
it('an older queue success cannot erase a newer queue failure', async () => {
  const old = deferred<any>(); const p = setup({ onFetchQueue: jest.fn().mockReturnValue(old.promise) }); await flush();
  p.rerender(<PackOrderPicker {...p.props as any} onFetchQueue={jest.fn().mockRejectedValue(failure('New queue failure'))} />); await flush();
  await act(async () => old.resolve(queue));
  expect(screen.getByText('New queue failure')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Pack order 1001' })).toBeNull(); noWrites(p.props);
});
it('an older queue failure cannot erase a newer success', async () => {
  const old = deferred<any>(); const p = setup({ onFetchQueue: jest.fn().mockReturnValue(old.promise) }); await flush();
  p.rerender(<PackOrderPicker {...p.props as any} onFetchQueue={jest.fn().mockResolvedValue(queue)} />); await flush();
  await act(async () => old.reject(failure('Stale queue failure')));
  expect(screen.queryByText('Stale queue failure')).toBeNull(); expect(screen.getByRole('button', { name: 'Pack order 1001' })).toBeEnabled(); noWrites(p.props);
});
it('a failed refresh retains valid rows but disables unavailable work until queue retry succeeds', async () => {
  const fetchQueue = jest.fn().mockResolvedValueOnce(queue).mockRejectedValueOnce(failure('Queue refresh unavailable')).mockResolvedValue(queue);
  const p = setup({ onFetchQueue: fetchQueue }); await flush();
  await act(async () => { jest.advanceTimersByTime(15_000); });
  expect(screen.getByRole('listitem', { name: 'Order 1001' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Pack order 1001' })).toBeDisabled();
  expect(screen.getByText('Queue refresh unavailable')).toBeInTheDocument(); noWrites(p.props);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry queue' })));
  expect(screen.getByRole('button', { name: 'Pack order 1001' })).toBeEnabled();
  expect(p.props.onFetchOrders).toHaveBeenCalledTimes(1); expect(fetchQueue).toHaveBeenCalledTimes(3); noWrites(p.props);
});
it('pending polling does not start overlapping queue reads or automatic writes', async () => {
  const pending = deferred<any>(); const p = setup({ onFetchQueue: jest.fn().mockReturnValue(pending.promise) }); await flush();
  await act(async () => { jest.advanceTimersByTime(45_000); });
  expect(p.props.onFetchQueue).toHaveBeenCalledTimes(1); noWrites(p.props);
  await act(async () => pending.resolve(queue));
  expect(screen.getByRole('button', { name: 'Pack order 1001' })).toBeEnabled();
});

import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PackOrderPicker from '../../../../modules/wms/src/ui/components/PackOrderPicker';
import type { PackQueueOrder } from '../../../../modules/wms/src/ui/packSession';
const row = (order: string, over: Partial<PackQueueOrder> = {}): PackQueueOrder => ({
  pick_batch_id: 'batch', lasyncro_order_id: order, external_order_id: order, external_order_name: order, warehouse_status: 'picked',
  pack_state: 'ready', packable: true, session_state: 'available', session: null, ...over,
});
const peer = { id: 'peer', generation: 2, operator_id: 2, idle_minutes: 31, threshold_minutes: 30 } as any;
const orders = ['ready', 'held', 'decision', 'mine', 'peer', 'legacy', 'completed', 'detached'].map((id) => ({
  lasyncro_order_id: id, external_order_id: id, external_order_name: id, warehouse_status: 'picked', line_items: [], packable: true,
}));
function setup(rows: PackQueueOrder[]) {
  const p = { batchId: 'batch', onFetchOrders: jest.fn().mockResolvedValue(orders),
    onFetchQueue: jest.fn().mockResolvedValue(rows), onOpenOrder: jest.fn().mockResolvedValue(undefined),
    onTakeover: jest.fn().mockResolvedValue({}), onAuthorize: jest.fn().mockResolvedValue(undefined) };
  render(<PackOrderPicker {...p} />); return p;
}
it('ready, own, held and decision-only rows are distinct; completed/detached work is absent', async () => {
  const p = setup([row('ready'), row('mine', { session_state: 'mine' }),
    row('held', { pack_state: 'held', packable: false }), row('decision', { pack_state: 'decision_required', packable: false }),
    row('completed', { warehouse_status: 'packed' })]);
  expect(await screen.findByRole('button', { name: 'Pack order ready' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Resume order mine' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Review order held' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Review order decision' })).toBeEnabled();
  expect(screen.queryByRole('listitem', { name: 'Order completed' })).toBeNull();
  expect(screen.queryByRole('listitem', { name: 'Order detached' })).toBeNull();
  expect(p.onOpenOrder).not.toHaveBeenCalled(); expect(p.onTakeover).not.toHaveBeenCalled();
});
it('another operator is never silently taken over; explicit eligible takeover precedes open', async () => {
  const p = setup([row('peer', { session_state: 'takeover_eligible', session: peer })]);
  const b = await screen.findByRole('button', { name: 'Take over order' });
  expect(p.onTakeover).not.toHaveBeenCalled(); await act(async () => { fireEvent.click(b); });
  expect(p.onTakeover).toHaveBeenCalledWith('peer', 'peer'); expect(p.onOpenOrder).toHaveBeenCalledWith('peer');
  expect(p.onTakeover.mock.invocationCallOrder[0]).toBeLessThan(p.onOpenOrder.mock.invocationCallOrder[0]);
});
it('legacy session-null rows call open first and never fabricate a takeover token', async () => {
  const p = setup([row('legacy', { session_state: 'takeover_eligible', session: { ...peer, id: null, generation: null, legacy: true } })]);
  const takeover = await screen.findByRole('button', { name: 'Take over order' });
  await act(async () => { fireEvent.click(takeover); });
  expect(p.onOpenOrder).toHaveBeenCalledWith('legacy'); expect(p.onTakeover).not.toHaveBeenCalled();
});
it('a held-by-other order has no Pack or implicit takeover action', async () => {
  const p = setup([row('peer', { session_state: 'held_by_other', session: peer })]);
  const li = await screen.findByRole('listitem', { name: 'Order peer' });
  expect(within(li).queryByRole('button')).toBeNull(); expect(li).toHaveTextContent('operator 2');
  expect(p.onOpenOrder).not.toHaveBeenCalled();
});
it('GH-1341 — the order row names the variant, consistent with Pick', async () => {
  const p = { batchId: 'batch', onFetchQueue: jest.fn().mockResolvedValue([row('v1')]),
    onFetchOrders: jest.fn().mockResolvedValue([{ lasyncro_order_id: 'v1', external_order_id: 'v1', external_order_name: 'v1', warehouse_status: 'picked', packable: true,
      line_items: [{ quantity: 1, product_title: 'The Complete Snowboard', variant_title: 'Dawn' }] }]),
    onOpenOrder: jest.fn(), onTakeover: jest.fn(), onAuthorize: jest.fn() };
  render(<PackOrderPicker {...(p as any)} />);
  expect(await screen.findByText(/The Complete Snowboard · Dawn/)).toBeInTheDocument();
});

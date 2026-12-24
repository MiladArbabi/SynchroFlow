/**
 * SF-PACK-B2-1-IMPL-C2-PACKED-LIST-006 — every packed order returned by the authoritative
 * handoff queue (GET /wms/outbound/handoff-queue, packed_at ASC) stays reachable for an
 * explicit invoice reprint: no first-50 truncation, newest first, deterministic ties,
 * order-number search over the whole returned collection. Browsing never prints.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PackedOrdersAccess, { type PackedOrderSummary } from '../../../../modules/wms/src/ui/components/PackedOrdersAccess';

const BASE = Date.parse('2026-11-24T08:00:00Z');
/** Server shape and order: packed_at ascending (oldest first), as the endpoint returns it. */
const packed = (n: number): PackedOrderSummary[] => Array.from({ length: n }, (_, i) => ({
  lasyncro_order_id: `order-${String(i).padStart(3, '0')}`,
  external_order_id: `#${1000 + i}`, external_order_name: `#${1000 + i}`,
  packed_at: new Date(BASE + i * 60_000).toISOString(),
}));

function setup(orders: PackedOrderSummary[]) {
  const fetch = jest.fn().mockResolvedValue(orders);
  const reprint = jest.fn().mockResolvedValue({ status: 'dispatched' });
  render(<PackedOrdersAccess onFetchPackedOrders={fetch} onReprintInvoice={reprint} />);
  fireEvent.click(screen.getByRole('button', { name: 'Packed orders · Reprint invoice' }));
  return { fetch, reprint };
}
const renderedIds = () => within(screen.getByRole('list', { name: 'Packed orders' }))
  .getAllByRole('listitem').map((li) => li.getAttribute('data-order-id'));
const search = (q: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Search order number' }), { target: { value: q } });

describe('C2-006 packed-order list completeness, ordering and search', () => {
  it('50 returned orders: all 50 reachable, newest first', async () => {
    const { reprint } = setup(packed(50));
    await screen.findByText('Order #1049');
    const ids = renderedIds();
    expect(ids).toHaveLength(50);
    expect(ids[0]).toBe('order-049');
    expect(ids[49]).toBe('order-000');
    expect(reprint).not.toHaveBeenCalled();
  });

  it('51 returned orders: the newest (original index 50) is reachable and shown first', async () => {
    setup(packed(51));
    await screen.findByText('Order #1050');
    const ids = renderedIds();
    expect(ids).toHaveLength(51);
    expect(ids[0]).toBe('order-050');
    expect(screen.queryByText(/more are waiting/)).not.toBeInTheDocument();
  });

  it('120 returned orders: newest and oldest reachable; explicit reprint of a previously hidden order; no print on load', async () => {
    const { reprint, fetch } = setup(packed(120));
    await screen.findByText('Order #1119');
    const ids = renderedIds();
    expect(ids).toHaveLength(120);
    expect(ids[0]).toBe('order-119');
    expect(ids[119]).toBe('order-000');
    expect(screen.getByRole('button', { name: 'Reprint invoice for Order #1000' })).toBeInTheDocument();
    expect(reprint).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reprint invoice for Order #1119' }));
    await waitFor(() => expect(reprint).toHaveBeenCalledTimes(1));
    expect(reprint).toHaveBeenCalledWith('order-119');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('search finds an order outside the first 50 across the whole collection and reprints it explicitly', async () => {
    const { reprint } = setup(packed(120));
    await screen.findByText('Order #1119');
    search('1075');
    expect(renderedIds()).toEqual(['order-075']);
    search('#1003');
    expect(renderedIds()).toEqual(['order-003']);
    expect(reprint).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reprint invoice for Order #1003' }));
    await waitFor(() => expect(reprint).toHaveBeenCalledWith('order-003'));
    search('');
    expect(renderedIds()).toHaveLength(120);
  });

  it('duplicate order ids from the server render once, even beyond 50', async () => {
    const orders = packed(80);
    setup([...orders, orders[70], orders[0], orders[70]]);
    await screen.findByText('Order #1079');
    const ids = renderedIds();
    expect(ids).toHaveLength(80);
    expect(new Set(ids).size).toBe(80);
    expect(screen.getAllByText('Order #1070')).toHaveLength(1);
  });

  it('empty result and no-match search each say so, with no rows', async () => {
    setup([]);
    expect(await screen.findByText('No packed orders are waiting for handoff.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Packed orders' })).not.toBeInTheDocument();
  });

  it('a search with no match shows a no-match message and no rows', async () => {
    setup(packed(60));
    await screen.findByText('Order #1059');
    search('9999');
    expect(screen.getByText('No packed order matches “9999”.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Packed orders' })).not.toBeInTheDocument();
  });

  it('timestamp ties order deterministically by order id regardless of server row order; missing timestamps last', async () => {
    const t = '2026-11-24T12:00:00Z';
    const rows: PackedOrderSummary[] = [
      { lasyncro_order_id: 'order-c', external_order_id: '#C', external_order_name: '#C', packed_at: t },
      { lasyncro_order_id: 'order-x', external_order_id: '#X', external_order_name: '#X', packed_at: null },
      { lasyncro_order_id: 'order-a', external_order_id: '#A', external_order_name: '#A', packed_at: t },
      { lasyncro_order_id: 'order-old', external_order_id: '#OLD', external_order_name: '#OLD', packed_at: '2026-11-23T12:00:00Z' },
      { lasyncro_order_id: 'order-b', external_order_id: '#B', external_order_name: '#B', packed_at: t },
      ...packed(50),
    ];
    const expected = ['order-a', 'order-b', 'order-c', ...packed(50).map((o) => o.lasyncro_order_id).reverse(), 'order-old', 'order-x'];
    setup(rows);
    await screen.findByText('Order #A');
    expect(renderedIds()).toEqual(expected);
  });

  it('the same tied rows in a different server order produce the same list', async () => {
    const t = '2026-11-24T12:00:00Z';
    setup([
      ...packed(50),
      { lasyncro_order_id: 'order-b', external_order_id: '#B', external_order_name: '#B', packed_at: t },
      { lasyncro_order_id: 'order-old', external_order_id: '#OLD', external_order_name: '#OLD', packed_at: '2026-11-23T12:00:00Z' },
      { lasyncro_order_id: 'order-a', external_order_id: '#A', external_order_name: '#A', packed_at: t },
      { lasyncro_order_id: 'order-x', external_order_id: '#X', external_order_name: '#X', packed_at: null },
      { lasyncro_order_id: 'order-c', external_order_id: '#C', external_order_name: '#C', packed_at: t },
    ]);
    await screen.findByText('Order #A');
    expect(renderedIds()).toEqual(['order-a', 'order-b', 'order-c', ...packed(50).map((o) => o.lasyncro_order_id).reverse(), 'order-old', 'order-x']);
  });
});

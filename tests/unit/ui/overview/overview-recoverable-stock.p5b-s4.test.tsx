// MAP-05 P5-B S4 — Problem Center units beside blocked orders on Overview (B4, B5, B8). Real panel, real query, stand-in API.
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockOwner = { id: 1, shop_id: 7, role: 'owner' };
let mockUser = mockOwner;
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }));
const mockGet = jest.fn();
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: (url: string) => mockGet(url) } }));

import { OverviewBlockedOrders } from 'pages/overview/OverviewMapOrders';

const order = (id: string, extra: Record<string, unknown> = {}) => ({ order_id: id, external_order_id: id, external_order_name: `#${id}`, constraint_type: 'inventory', block_type: 'oversell', other_blocker_types: [], ...extra }) as any;
const item = (extra: Record<string, unknown> = {}) => ({ variant_id: 'v1', product_title: 'Mug', variant_title: 'Blue', sku: 'MUG-1', short: 2, blocked_orders: 1, recoverable_units: 2, ...extra });
const answer = (items: unknown[], complete = true) => mockGet.mockResolvedValue({ data: { items, complete } });
const openOrders = jest.fn(), openProblems = jest.fn();
let client: QueryClient;
const show = (orders = [order('1')]) => render(
  <QueryClientProvider client={client}><OverviewBlockedOrders orders={orders} onOpenOrderFlow={openOrders} onOpenProblemCenter={openProblems} /></QueryClientProvider>);
const region = () => screen.findByRole('region', { name: 'Units in Problem Center' });
const settled = () => waitFor(() => expect(mockGet).toHaveBeenCalled()).then(() => new Promise(done => setTimeout(done, 20)));

beforeEach(() => { jest.clearAllMocks(); mockUser = mockOwner; client = new QueryClient(); });
afterEach(() => client.clear());

it('B5a says the units are not yet available, and the order keeps its reason', async () => {
  answer([item()]);
  show();
  const panel = await region();
  expect(panel).toHaveTextContent('Mug, Blue');
  expect(panel).toHaveTextContent('2 units in Problem Center, not yet available');
  expect(panel).toHaveTextContent('Short 2');
  expect(screen.getByRole('region', { name: 'Blocked orders' })).toHaveTextContent('#1Not enough stock to fulfill');
  expect(mockGet).toHaveBeenCalledWith('/api/v1/wms/recoverable-shortages');
});

it('the one action opens Problem Center', async () => {
  answer([item()]);
  show();
  const actions = within(await region()).getAllByRole('button');
  expect(actions.map(action => action.textContent)).toEqual(['Open Problem Center →']);
  fireEvent.click(actions[0]);
  expect(openProblems).toHaveBeenCalledTimes(1);
  expect(openOrders).not.toHaveBeenCalled();
});

it('B5d two orders share one figure, stated once and not on the orders', async () => {
  answer([item({ short: 5, blocked_orders: 2 })]);
  show([order('1'), order('2')]);
  expect(await region()).toHaveTextContent('Short 5, shared by 2 blocked orders');
  expect(screen.getAllByText(/units in Problem Center, not yet available/)).toHaveLength(1);
  expect(screen.getByRole('region', { name: 'Blocked orders' })).not.toHaveTextContent('Problem Center');
});

it('one unit reads as one', async () => {
  answer([item({ recoverable_units: 1 })]);
  show();
  expect(await region()).toHaveTextContent('1 unit in Problem Center, not yet available');
});

it('B4 an unknown shortage is not a number', async () => {
  answer([item({ short: null })]);
  show();
  const panel = await region();
  expect(panel).toHaveTextContent('Shortage: not counted');
  expect(panel).not.toHaveTextContent(/Short \d/);
});

it('more cases than were checked makes the number a minimum', async () => {
  answer([item()], false);
  show();
  expect(await region()).toHaveTextContent('At least 2 units in Problem Center, not yet available');
});

it('more cases than were checked, none matching so far, is unknown and not nothing', async () => {
  answer([], false);
  show();
  expect(await region()).toHaveTextContent('Units in Problem Center: Not all cases checked');
});

it('names five items and says how many more there are', async () => {
  answer(Array.from({ length: 7 }, (_, i) => item({ variant_id: `v${i}`, product_title: `Mug ${i}` })));
  show();
  const panel = await region();
  expect(within(panel).getAllByRole('listitem')).toHaveLength(5);
  expect(panel).toHaveTextContent('2 more items');
});

it('B5b nothing matches: nothing is shown', async () => {
  answer([]);
  show();
  await settled();
  expect(screen.queryByRole('region', { name: 'Units in Problem Center' })).not.toBeInTheDocument();
});

it('B4 a failed read is unknown, not nothing', async () => {
  mockGet.mockRejectedValue({ response: { status: 500 } });
  show();
  const panel = await region();
  expect(panel).toHaveTextContent('Units in Problem Center: Unavailable');
  expect(panel).not.toHaveTextContent('0');
});

it('B8c, B8d a refusal shows nothing, also when an earlier answer is still in memory', async () => {
  answer([item()]);
  show();
  await region();
  mockGet.mockRejectedValue({ response: { status: 403 } });
  await client.invalidateQueries();
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Units in Problem Center' })).not.toBeInTheDocument());
  expect(screen.queryByRole('button', { name: /Problem Center/ })).not.toBeInTheDocument();
});

it('orders blocked for another reason ask nothing', async () => {
  answer([item()]);
  show([order('1', { constraint_type: 'customer', block_type: 'incomplete_address' })]);
  await new Promise(done => setTimeout(done, 20));
  expect(mockGet).not.toHaveBeenCalled();
});

it('an order that is also short on stock does ask', async () => {
  answer([item()]);
  show([order('1', { constraint_type: 'customer', block_type: 'incomplete_address', other_blocker_types: ['inventory'] })]);
  expect(await region()).toBeInTheDocument();
});

describe('C1 a denial lasts until an authorized read succeeds', () => {
  const fail = (status: number) => mockGet.mockRejectedValue({ response: { status } });
  const absent = () => {
    expect(screen.queryByRole('region', { name: 'Units in Problem Center' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Problem Center/ })).not.toBeInTheDocument();
  };
  const pause = () => act(async () => { await new Promise(done => setTimeout(done, 20)); });
  /** Reads again, and waits until the page was told. */
  const again = async () => { await act(async () => { await client.invalidateQueries(); }); await pause(); };

  it('200, 403, 500, 200: hidden through the failure, back with the new answer', async () => {
    answer([item()]);
    show();
    expect(await region()).toHaveTextContent('2 units');
    fail(403); await again();
    absent();
    fail(500); await again();
    absent();
    answer([item({ recoverable_units: 1 })]); await again();
    expect(await region()).toHaveTextContent('1 unit in Problem Center, not yet available');
    expect(screen.getByRole('button', { name: 'Open Problem Center →' })).toBeInTheDocument();
  });

  it('closing and opening the panel does not forget the denial', async () => {
    answer([item()]);
    const first = show();
    await region();
    fail(403); await again();
    first.unmount();
    fail(500);
    show(); await pause();
    absent();
  });

  it('a first read refused, then failing, shows nothing', async () => {
    fail(403);
    show(); await pause();
    fail(500); await again();
    absent();
  });

  it('first read fails: an operator, whose access is not known, sees nothing', async () => {
    mockUser = { ...mockOwner, role: 'operator' };
    fail(500);
    show(); await pause();
    absent();
  });

  it('first read fails: an owner sees that it is unknown, and no action until a read succeeds', async () => {
    fail(500);
    show();
    expect(await region()).toHaveTextContent('Units in Problem Center: Unavailable');
    expect(screen.queryByRole('button', { name: /Problem Center/ })).not.toBeInTheDocument();
    answer([item()]); await again();
    expect(screen.getByRole('button', { name: 'Open Problem Center →' })).toBeInTheDocument();
  });

  it.each([['pending', () => mockGet.mockReturnValue(new Promise(() => undefined))], ['failed', () => fail(500)]])(
    'entitlement lost and regained: the earlier figures do not return while the new read is %s', async (_state, next) => {
      answer([item()]);
      const first = show();
      await region();
      first.unmount(); // The page takes the panel away below Growth.
      await pause();
      next();
      show(); await pause();
      expect(document.body).not.toHaveTextContent('2 units');
      expect(screen.queryByRole('button', { name: /Problem Center/ })).not.toBeInTheDocument();
    });

  it.each([['shop', { ...mockOwner, shop_id: 8 }], ['person', { ...mockOwner, id: 2, role: 'operator' }]])(
    'another %s never sees the earlier figures', async (_what, user) => {
      answer([item()]);
      const view = show();
      await region();
      mockUser = user;
      fail(500);
      view.rerender(<QueryClientProvider client={client}><OverviewBlockedOrders orders={[order('1')]} onOpenOrderFlow={openOrders} onOpenProblemCenter={openProblems} /></QueryClientProvider>);
      await pause();
      expect(document.body).not.toHaveTextContent('2 units');
      expect(screen.queryByRole('button', { name: /Problem Center/ })).not.toBeInTheDocument();
    });

  it('an authorized person keeps the last figures through a failure, marked as such', async () => {
    answer([item()]);
    show();
    await region();
    fail(500); await again();
    const panel = await region();
    expect(panel).toHaveTextContent('2 units in Problem Center, not yet available');
    expect(panel).toHaveTextContent('Last loaded.');
    expect(within(panel).getByRole('button', { name: 'Open Problem Center →' })).toBeInTheDocument();
  });
});

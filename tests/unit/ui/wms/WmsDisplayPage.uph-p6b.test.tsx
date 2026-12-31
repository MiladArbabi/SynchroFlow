// MAP-05 P6-B: the floor display makes no required-rate or on-track claim, also when an older server still sends one.
import React from 'react';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockGet = jest.fn();
jest.mock('axios', () => { const actual = jest.requireActual('axios'); return { ...actual, __esModule: true, default: { ...actual, create: () => ({ get: (...a: unknown[]) => mockGet(...a) }) } }; });
jest.mock('react-router-dom', () => ({ useSearchParams: () => [new URLSearchParams('token=1_x')] }));
import WmsDisplayPage from 'pages/display/WmsDisplayPage';

const live = (extra = {}) => ({ pipeline: { awaiting_pick: 1, picking: 1, packing: 1, ship_ready: 1, shipped: 1 }, operators_on_shift: 2, cpt_local: '16:00:00', hours_to_cpt: 1.78, live_uph: 40, required_uph: 90, standard_uph: 35,
  on_track: 'red', shipped_today: 4, shipped_via_wms: 4, shipped_via_legacy: 0, unfulfilled_orders: 4, ...extra });
const show = (extra = {}) => { mockGet.mockResolvedValue({ data: { live: live(extra), pipeline: { stages: {}, latencies: {} }, exceptions: { top_skus: [] }, zones: [] } });
  render(<QueryClientProvider client={new QueryClient()}><WmsDisplayPage /></QueryClientProvider>); };

it('shows the measured rates with what they are, the cutoff, and no judgement', async () => {
  show();
  expect(await screen.findByText(/^Carrier cutoff 16:00 \(shop time\) · 1h 47m left$/)).toBeInTheDocument();
  expect(screen.getByText('40')).toBeInTheDocument();
  expect(screen.getByText('Units per picker, last 60 min')).toBeInTheDocument();
  expect(screen.getByText('Units per picking hour, 30 days')).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/on track|at risk|behind|required/i);
});
it('does not put the 30-day rate in the place of a missing live rate', async () => {
  show({ live_uph: null });
  await screen.findByText(/Carrier cutoff/);
  expect(screen.getAllByText('35')).toHaveLength(1);
});
describe('C1: dispatch progress and the cutoff', () => {
  it('compares departures with departures and packed orders waiting, never with picking or packing', async () => {
    show({ shipped_via_wms: 2, awaiting_handover: 6, unfulfilled_orders: 40, shipped_today: 90 });
    expect(await screen.findByText('2 departed · 6 awaiting handover')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Packed orders dispatched today' })).toHaveAttribute('aria-valuenow', '25');
    expect(document.body).not.toHaveTextContent(/40 open|90/);
  });
  it.each([['a departure count that is unknown', { shipped_via_wms: null, awaiting_handover: 6 }], ['an older server', { shipped_via_wms: 2 }]])('%s gives no progress', async (_n, extra) => {
    show(extra);
    await screen.findByText('Packed orders dispatched today');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(document.body).not.toHaveTextContent(/departed ·/);
  });
  it.each([
    [{ state: 'unset', local_time: null, minutes_left: null }, 'Carrier cutoff not set'],
    [{ state: 'unknown', local_time: '16:00', minutes_left: null }, 'Carrier cutoff: time left not available'],
    [{ state: 'passed', local_time: '16:00', minutes_left: null }, "Today's 16:00 cutoff has passed"],
    [{ state: 'upcoming', local_time: '16:00', minutes_left: 107 }, 'Carrier cutoff 16:00 (shop time) · 1h 47m left'],
  ])('%j reads as %s', async (carrier_cutoff, text) => { show({ carrier_cutoff, cpt_local: null, hours_to_cpt: null }); expect(await screen.findByText(text)).toBeInTheDocument(); });
});

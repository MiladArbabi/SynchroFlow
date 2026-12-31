// MAP-05 P6-B: Carrier Settings in two groups of disclosures, and the cutoff with its own route and honest states.
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ShopSettingsCarriersPage from 'pages/ft2-pages/ShopSettingsCarriersPage';

const mockGet = jest.fn(), mockPatch = jest.fn(), mockToast = jest.fn();
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: (...a: unknown[]) => mockGet(...a), post: jest.fn(), put: jest.fn(), patch: (...a: unknown[]) => mockPatch(...a), delete: jest.fn() } }));
jest.mock('contexts/ToastContext', () => ({ useToast: () => ({ show: mockToast }) }));

const URL = '/api/v1/settings/shop/carrier-cutoff';
let cutoff: () => Promise<unknown>;
let carriers: unknown[];
let client: QueryClient;
const mount = () => { client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } }); return render(<QueryClientProvider client={client}><ShopSettingsCarriersPage /></QueryClientProvider>); };
beforeEach(() => {
  jest.clearAllMocks(); carriers = [];
  cutoff = async () => ({ data: { daily_cpt_local: '16:00', timezone: 'Europe/Stockholm' } });
  mockPatch.mockResolvedValue({ data: { daily_cpt_local: '17:15' } });
  mockGet.mockImplementation((url: string) => url === URL ? cutoff() : Promise.resolve({ data: url === '/api/v1/wms/carrier-settings' ? { carriers, label_purchasing_enabled: true }
    : url === '/api/v1/wms/sender-addresses' ? { addresses: [] } : url.includes('webhook') ? { token: null } : { settings: {} } }));
});
afterEach(() => { cleanup(); client?.clear(); });
const region = (name: string) => screen.getByRole('region', { name });
const item = (name: string | RegExp) => screen.getByRole('button', { name });

it('separates dispatch from carrier connections, with the same number of items', async () => {
  mount();
  const names = (group: string) => within(region(group)).getAllByRole('heading', { level: 3 }).map((h) => h.getAttribute('aria-label'));
  await waitFor(() => expect(names('Dispatch')).toEqual(['Carrier cutoff', 'Sender address', 'Shipping-label rules', 'Packaging']));
  expect(names('Carrier connections')).toEqual(['Sendcloud', 'Shippo', 'Shipmondo', 'nShift']);
});
it('opens one item at a time in a group, by its button', async () => {
  mount();
  const first = item(/^Carrier cutoff/), second = item(/^Sender address/);
  expect(first).toHaveAttribute('aria-expanded', 'true');
  expect(await screen.findByLabelText('Daily cutoff, shop time')).toBeVisible();
  fireEvent.click(second);
  expect(second).toHaveAttribute('aria-expanded', 'true');
  expect(first).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByLabelText('Daily cutoff, shop time')).not.toBeVisible();
  expect(document.getElementById(second.getAttribute('aria-controls')!)).toBeVisible();
});
it('what was typed is still there after closing and opening', async () => {
  mount();
  fireEvent.change(await screen.findByLabelText('Daily cutoff, shop time'), { target: { value: '17:15' } });
  fireEvent.click(item(/^Carrier cutoff/)); fireEvent.click(item(/^Carrier cutoff/));
  expect(screen.getByLabelText('Daily cutoff, shop time')).toHaveValue('17:15');
});
it('a missing sender address that blocks labels opens by itself', async () => {
  carriers = [{ carrier_code: 'shippo', is_active: true }]; mount();
  expect(await screen.findByRole('alert')).toHaveTextContent(/Shipping labels are blocked/);
  expect(item(/^Sender address/)).toHaveAttribute('aria-expanded', 'true');
});
it('says which carrier is connected without opening it', async () => {
  carriers = [{ carrier_code: 'shippo', is_active: true }]; mount();
  await waitFor(() => expect(item(/^Shippo/)).toHaveTextContent('Connected'));
  expect(item(/^Sendcloud/)).toHaveTextContent('Not connected');
});

describe('the cutoff', () => {
  it('is read and saved at its own route', async () => {
    mount();
    const field = await screen.findByLabelText('Daily cutoff, shop time');
    expect(field).toHaveValue('16:00');
    expect(screen.getByText(/Europe\/Stockholm/)).toBeInTheDocument();
    fireEvent.change(field, { target: { value: '17:15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith(URL, { daily_cpt_local: '17:15' }));
    expect(mockGet.mock.calls.some(([url]) => String(url).includes('cashflow'))).toBe(false);
  });
  it('is removed with a real button', async () => {
    mount(); await screen.findByLabelText('Daily cutoff, shop time');
    fireEvent.click(screen.getByRole('button', { name: 'Clear cutoff' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith(URL, { daily_cpt_local: null }));
  });
  it('that could not be loaded is not shown as unset, and can be tried again', async () => {
    cutoff = () => Promise.reject(new Error('down')); mount();
    expect(await screen.findByText('The cutoff could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Daily cutoff, shop time')).not.toBeInTheDocument();
    cutoff = async () => ({ data: { daily_cpt_local: null, timezone: 'UTC' } });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Daily cutoff, shop time')).toHaveValue('');
  });
  it('says which plan includes it when the server refuses the plan', async () => {
    cutoff = () => Promise.reject({ response: { status: 403, data: { error: 'COMMERCIAL_ACCESS_DENIED', requiredTier: 'core' } } }); mount();
    expect(await screen.findByText('Included from Core.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});

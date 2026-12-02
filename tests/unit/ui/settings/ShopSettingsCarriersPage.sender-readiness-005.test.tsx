/**
 * SF-PACK-B2-1-LABEL-SAFETY-CORRECTION-005 (D6) — default-sender-address readiness on Settings → Carriers.
 * Sendcloud v3 (and Shippo) label purchase requires the shop's default sender address; without it the server
 * refuses with 422 LABEL_SENDER_ADDRESS_MISSING. The page must say so before an operator hits that refusal.
 */
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ShopSettingsCarriersPage from 'pages/ft2-pages/ShopSettingsCarriersPage';

const mockGet = jest.fn();
jest.mock('api/axiosConfig', () => ({ axiosInstance: {
  get: (...a: unknown[]) => mockGet(...a), post: jest.fn(), put: jest.fn(), patch: jest.fn(), delete: jest.fn(),
} }));
jest.mock('api/shopSettings', () => ({ getShopTimezone: jest.fn().mockResolvedValue('UTC') }));
jest.mock('contexts/ToastContext', () => ({ useToast: () => ({ show: jest.fn() }) }));

const READINESS = /Shipping labels are blocked: .* needs a default sender address/;
let carriers: Array<{ carrier_code: string; is_active: boolean }>;
let addresses: Array<Record<string, unknown>>;
let client: QueryClient;
function mount() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return render(<QueryClientProvider client={client}><ShopSettingsCarriersPage /></QueryClientProvider>);
}
beforeEach(() => {
  jest.clearAllMocks();
  mockGet.mockImplementation((url: string) => Promise.resolve({ data:
    // 029: the D6 sender-readiness notice applies only while label buying is available.
    url === '/api/v1/wms/carrier-settings' ? { carriers, label_purchasing_enabled: true }
    : url === '/api/v1/wms/sender-addresses' ? { addresses }
    : url.includes('webhook') ? { token: null } : { settings: {} } }));
});
afterEach(() => { cleanup(); client?.clear(); });

const addr = (is_default: boolean) => ({ id: 'a1', name: 'Sender BV', street1: '1 Afzender', street2: null, city: 'Amsterdam', state: null,
  postal_code: '1000AA', country_code: 'NL', phone: '+31600000001', email: null, is_default });

describe('Settings → Carriers: default sender address readiness (D6)', () => {
  it('active Sendcloud, no sender address → blocking readiness notice naming Sendcloud', async () => {
    carriers = [{ carrier_code: 'sendcloud', is_active: true }]; addresses = [];
    mount();
    const notice = await screen.findByText(READINESS);
    expect(notice).toHaveTextContent('Sendcloud');
    expect(screen.queryByText(/Sendcloud uses the address configured in your Sendcloud account/)).not.toBeInTheDocument();
  });
  it('active Shippo, only a non-default address → notice (a default is what labels use)', async () => {
    carriers = [{ carrier_code: 'shippo', is_active: true }]; addresses = [addr(false)];
    mount();
    expect(await screen.findByText(READINESS)).toHaveTextContent('Shippo');
  });
  it('default sender present, or no active carrier → no notice', async () => {
    carriers = [{ carrier_code: 'sendcloud', is_active: true }]; addresses = [addr(true)];
    mount();
    await screen.findByText('Sender BV');
    expect(screen.queryByText(READINESS)).not.toBeInTheDocument();
    cleanup(); client.clear();
    carriers = [{ carrier_code: 'sendcloud', is_active: false }]; addresses = [];
    mount();
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith('/api/v1/wms/sender-addresses'));
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith('/api/v1/wms/carrier-settings'));
    expect(screen.queryByText(READINESS)).not.toBeInTheDocument();
  });
});

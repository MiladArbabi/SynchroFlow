/**
 * SF-PACK-B2-1-UX-CORRECTION-029 (AC6) — Settings → Carriers separates carrier configuration from label buying.
 * label_purchasing_enabled (server, 027 switch) false or absent → "unavailable" banner, no claim that SynchroFlow
 * generates labels, no "labels are blocked" sender notice. true → the existing copy and notice.
 * Tracking claims are NOT gated on this switch (corrected at SF-SHIP-S6-CLOSURE-001).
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

const CLAIMS = /generate labels at pack time|generate labels and get live tracking|get live parcel status/;
const SENDER_BLOCK = /Shipping labels are blocked/;
let carrierSettings: Record<string, unknown>;
let client: QueryClient;
function mount() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return render(<QueryClientProvider client={client}><ShopSettingsCarriersPage /></QueryClientProvider>);
}
beforeEach(() => {
  jest.clearAllMocks();
  mockGet.mockImplementation((url: string) => Promise.resolve({ data:
    url === '/api/v1/wms/carrier-settings' ? carrierSettings
    : url === '/api/v1/wms/sender-addresses' ? { addresses: [] }
    : url.includes('webhook') ? { token: null } : { settings: {} } }));
});
afterEach(() => { cleanup(); client?.clear(); });

describe('029 Settings → Carriers: label buying availability', () => {
  it.each([
    ['disabled', { carriers: [{ carrier_code: 'shippo', is_active: true }], label_purchasing_enabled: false }],
    ['field absent (fail closed)', { carriers: [{ carrier_code: 'shippo', is_active: true }] }],
  ])('%s → unavailable banner; carrier config still offered; no label/tracking claims; no sender block', async (_n, data) => {
    carrierSettings = data;
    mount();
    expect(await screen.findByTestId('label-purchasing-unavailable')).toHaveTextContent(/isn.t available yet/);
    // SF-SHIP-S6-CLOSURE-001: AC6's label-buying refusal stands; its tracking
    // half did not — tracking never depended on the 027 switch, so the copy now
    // withholds label buying only (see ShopSettingsCarriersPage.readiness-copy-s6).
    await screen.findAllByText(/cannot buy .* labels yet/);
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith('/api/v1/wms/sender-addresses'));
    expect(document.body).not.toHaveTextContent(CLAIMS);
    expect(screen.queryByText(SENDER_BLOCK)).toBeNull();
    expect(screen.getAllByText('Shippo').length).toBeGreaterThan(0); // configuration remains visible
  });

  it('enabled → no banner; existing purchase copy and the D6 sender notice return', async () => {
    carrierSettings = { carriers: [{ carrier_code: 'shippo', is_active: true }], label_purchasing_enabled: true };
    mount();
    expect(await screen.findByText(SENDER_BLOCK)).toBeInTheDocument();
    expect(screen.queryByTestId('label-purchasing-unavailable')).toBeNull();
    expect(screen.getByText('Connect your shipping provider to generate labels at pack time and pass tracking numbers to Shopify.')).toBeInTheDocument();
  });
});

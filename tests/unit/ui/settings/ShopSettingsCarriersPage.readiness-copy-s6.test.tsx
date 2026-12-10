/**
 * SF-SHIP-S6-CLOSURE-001 — Settings → Carriers states three DISTINCT facts and
 * never conflates them: credential/connection readiness, whether SynchroFlow
 * can buy labels at all (label_purchasing_enabled, the 027 switch) and whether
 * the carrier has SynchroFlow tracking coverage (a tracking webhook).
 * Shipmondo and nShift have no webhook, so no tracking may be claimed for them.
 *
 * ATTEMPT 2: tracking coverage does NOT depend on label purchasing. Whatever
 * tool bought the label, SynchroFlow follows eligible Sendcloud/Shippo
 * shipments, so neither the global banner, the card descriptions nor the Live
 * tracking section may present tracking as waiting on the 027 switch.
 */
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ShopSettingsCarriersPage from 'pages/ft2-pages/ShopSettingsCarriersPage';

const mockGet = jest.fn();
jest.mock('api/axiosConfig', () => ({ axiosInstance: {
  get: (...a: unknown[]) => mockGet(...a), post: jest.fn(), put: jest.fn(), patch: jest.fn(), delete: jest.fn(),
} }));
jest.mock('api/shopSettings', () => ({ getShopTimezone: jest.fn().mockResolvedValue('UTC') }));
jest.mock('contexts/ToastContext', () => ({ useToast: () => ({ show: jest.fn() }) }));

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

const CONNECTED = (code: string) => [{ carrier_code: code, is_active: true }];

it('a tracking-capable carrier reports labels AND parcel tracking', async () => {
  carrierSettings = { carriers: CONNECTED('shippo'), label_purchasing_enabled: true };
  mount();
  expect(await screen.findByTestId('carrier-readiness-shippo'))
    .toHaveTextContent('labels and parcel tracking available');
});

it('a carrier without a tracking webhook never claims tracking', async () => {
  carrierSettings = { carriers: CONNECTED('shipmondo'), label_purchasing_enabled: true };
  mount();
  expect(await screen.findByTestId('carrier-readiness-shipmondo'))
    .toHaveTextContent('labels available; no parcel tracking from Shipmondo');

  // The card description must not promise live tracking for it either.
  expect(screen.getByText(/SynchroFlow receives no Shipmondo parcel tracking/)).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/Connect Shipmondo to generate labels and get live tracking/);
  expect(document.body).not.toHaveTextContent(/Connect nShift to generate labels and get live tracking/);
});

it('connection readiness is not label-buying availability', async () => {
  carrierSettings = { carriers: CONNECTED('shippo'), label_purchasing_enabled: false };
  mount();
  // Still "Connected" (credentials are saved) but explicitly not purchasing.
  expect(await screen.findByTestId('carrier-readiness-shippo'))
    .toHaveTextContent('label buying not available yet; tracking active for eligible shipments');
  expect(screen.getAllByText('Connected').length).toBeGreaterThan(0);
  expect(document.body).not.toHaveTextContent(/labels and parcel tracking available/);
});

// ── ATTEMPT 2: the three overlooked surfaces ───────────────────────────────

describe('tracking coverage is independent of label purchasing', () => {
  it('the global banner withholds label buying only, never tracking', async () => {
    carrierSettings = { carriers: CONNECTED('shippo'), label_purchasing_enabled: false };
    mount();
    const banner = await screen.findByTestId('label-purchasing-unavailable');
    expect(banner).toHaveTextContent(/Buying shipping labels in SynchroFlow isn.t available yet/);
    expect(banner).toHaveTextContent(/tracking is unaffected/);
    expect(banner).toHaveTextContent(/whatever tool bought the label/);
    // The old claim tied tracking to the switch.
    expect(banner).not.toHaveTextContent(/won.t buy labels or track parcels/);
  });

  it('a tracking-capable carrier description separates purchase from tracking', async () => {
    carrierSettings = { carriers: CONNECTED('shippo'), label_purchasing_enabled: false };
    mount();
    expect(await screen.findByText(/cannot buy Shippo labels yet, but it does track eligible Shippo shipments/))
      .toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/does not buy .* labels or track .* parcels yet/);
  });

  it('a carrier with no webhook says tracking does not exist, not that it is pending', async () => {
    carrierSettings = { carriers: CONNECTED('shipmondo'), label_purchasing_enabled: false };
    mount();
    expect(await screen.findByText(/cannot buy Shipmondo labels yet, and it never receives Shipmondo parcel tracking/))
      .toBeInTheDocument();
    expect(await screen.findByTestId('carrier-readiness-shipmondo'))
      .toHaveTextContent('label buying not available yet; no parcel tracking from Shipmondo');
  });

  it('the Live tracking registration hint does not change with the 027 switch', async () => {
    const hint = /Paste this URL into Shippo/;
    for (const enabled of [true, false]) {
      carrierSettings = { carriers: CONNECTED('shippo'), label_purchasing_enabled: enabled };
      mount();
      expect(await screen.findByText('Live tracking updates')).toBeInTheDocument();
      expect(screen.getByText(hint)).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(/applies only to labels bought in SynchroFlow/);
      cleanup();
      client?.clear();
    }
  });
});

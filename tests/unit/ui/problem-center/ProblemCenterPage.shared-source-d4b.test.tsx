// D4-B: the shared source identity survives the real page data path.
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

let mockRole: 'owner' | 'operator' = 'owner';
const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('api/axiosConfig', () => ({
  axiosInstance: { get: (...a: unknown[]) => mockGet(...a), post: (...a: unknown[]) => mockPost(...a) },
}));
jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({
    isLoggedIn: true,
    accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VyX2lkIjo3LCJzaG9wX2lkIjoxfQ.sig',
    user: { id: 7, shop_id: 1, role: mockRole, first_name: 'T', last_name: '', email: 'u@example.test' },
    logout: jest.fn(),
  }),
}));
jest.mock('hooks/useAppTheme', () => ({ useAppTheme: () => ({}) }));
jest.mock('components/UpgradePrompt', () => ({ UpgradePrompt: () => null }));
jest.mock('@lasyncro/problem-center', () => {
  const actual = jest.requireActual('../../../../modules/problem-center/src/ui/pages/ProblemCenterModuleFT2');
  return { ...actual, ProblemCenterModuleFT2: actual.default };
});

import { EntitlementsProvider } from 'contexts/EntitlementsContext';
import ProblemCenterPage from 'pages/ft2-pages/ProblemCenterPage';

const TASK = '85656e11-3b38-4e33-b049-ee497a818d13';
const CYCLE = 'fed7a069-0000-4000-8000-000000000004';
const ORDER = 'a2239235-00c6-48fd-b535-48c5f6a46643';
const BATCH = 'e610afea-4d17-45ed-83e8-5b193b27ccaa';
const LINE = '253fe21e-f7cc-4b0b-aa9f-b7ecc3ff6ba4';
const SHORT = { problem_task_id: TASK, status: 'open', source: 'pick', recorded_source: 'pick', exception_type: 'short_pick',
  quantity: 2, prob_label: null, problem_bin_location: null, created_at: '2026-11-30T18:50:03Z', variant_title: 'Blue Kettle',
  sku: 'KET-1', lasyncro_variant_id: 'v1' };
const cycle = (acquired: number) => ({
  exception_cycle_id: CYCLE, lasyncro_order_id: ORDER, external_order_id: '4004', external_order_name: '#4004', pick_batch_id: BATCH,
  raised_at: '2026-12-01T14:50:00Z', cancelled: false, claimed_problem_task_ids: [TASK], outbound_registrations: [],
  recount_candidates: [],
  lines: [{ lasyncro_line_item_id: LINE, exception_type: 'short_pick', product_title: 'Kettle', variant_title: 'Blue Kettle',
    sku: 'KET-1', quantity: 3, source_exception_ids: ['278a7c74'], problem_task_ids: [TASK], defect_units: [],
    replacement_required: 2, replacement_acquired: acquired }],
});
const DISCOVERY = { outstanding_quantity: 2, product: { title: 'Kettle', sku: 'KET-1', barcode: '501234567892' },
  open_sources: [{ source_exception_id: '278a7c74', exception_type: 'short_pick', deficit: 2, acquired: 0, allowed_kinds: ['located_original'] }],
  located_original: [{ source_exception_id: '278a7c74', location_code: 'CERT-4187bf', reserved_for_this_order: 2, acquirable: true,
    identity: { verification: 'scan_each_lsu' } }],
  candidates: [] };
const FULL = { outcome: 'full', targets: [{ lineId: LINE, approvedTarget: 3, remainingDeficit: 0 }], dispositions: [],
  acquisitions: [{ lineId: LINE, kind: 'located_original', quantity: 2 }], managementRequired: false, missingLossEvidenceRequired: [] };

let projection: { problem_tasks: unknown[]; pack_cycles: unknown[] };
type Handler = (url: string, body: Record<string, unknown>) => Promise<unknown>;
let onPost: Handler;
function arrange() {
  mockGet.mockReset(); mockPost.mockReset();
  mockGet.mockImplementation((url: string) => {
    if (/entitlements/.test(url)) {
      return Promise.resolve({ data: { shopId: 1, modules: [], flags: [], tier: 'growth', trialEndsAt: null, subscriptionStatus: 'active',
        displayCurrency: 'USD', locale: 'en-US', billingCurrency: 'USD', billingProvider: 'shopify' } });
    }
    // Scan & Act access gate (GET /problem-center/access, problemBinRegistration.controller):
    // owner/admin hold 'management' authority; the operator here holds an access grant.
    if (url === '/api/v1/wms/problem-center/access') {
      return Promise.resolve({ data: { enabled: true, can_access: true, can_resolve: true, can_manage_access: mockRole !== 'operator' } });
    }
    if (url === '/api/v1/wms/problem-center') return Promise.resolve({ data: JSON.parse(JSON.stringify(projection)) });
    if (/\/replacement$/.test(url)) return Promise.resolve({ data: DISCOVERY });
    return Promise.resolve({ data: { requests: [], total: 0 } });
  });
  mockPost.mockImplementation((url: string, body: Record<string, unknown>) => onPost(url, body));
}
function renderPage(entry: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <EntitlementsProvider>
          <Routes><Route path="/problem-center" element={<ProblemCenterPage />} /></Routes>
        </EntitlementsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}
const rows = () => within(screen.getByRole('listbox', { name: 'Exceptions' })).queryAllByRole('option');
const detail = () => screen.getByRole('region', { name: 'Exception detail' });

const unit = (n: number, key: string | null) => ({
  problem_task_id: `0000000${n}-d4b0-4238-8238-123812381238`, status: 'open', source: 'receive', recorded_source: 'receive',
  exception_type: 'defect', quantity: 1, prob_label: null, problem_bin_location: 'PROB', created_at: '2026-12-28T10:00:00Z',
  product_title: 'Mug', sku: 'MUG-1', lasyncro_variant_id: 'v1', lasyncro_unit_id: `LSU-${n}`, source_exception_key: key,
  receive_job_status: 'closed', unit_status: 'held', receive_custody_verified: true,
});

it('lists one row per source exception, keeps unlinked incidents and each unit its own action', async () => {
  projection = { problem_tasks: [unit(1, 'exception-1'), unit(2, 'exception-1'), unit(3, null), unit(4, null)], pack_cycles: [] };
  onPost = async () => ({ data: {} });
  arrange();
  renderPage('/problem-center');
  await waitFor(() => expect(rows()).toHaveLength(3));
  expect(screen.getByRole('button', { name: 'Needs decision: 3' })).toBeInTheDocument();
  fireEvent.click(rows().find((r) => /2 of 2 still open/.test(r.textContent ?? ''))!);
  fireEvent.click(within(detail()).getByRole('button', { name: /LSU-2/ }));
  expect(within(detail()).getAllByText('LSU-2').length).toBeGreaterThan(0);
  fireEvent.click(within(detail()).getByRole('button', { name: 'Write off' }));
  fireEvent.click(within(within(detail()).getByRole('group', { name: 'Confirm action' })).getByRole('button', { name: 'Write off' }));
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
  expect(mockPost.mock.calls[0][0]).toBe(`/api/v1/wms/problem-center/${unit(2, null).problem_task_id}/resolve`);
  expect(mockPost.mock.calls[0][1]).toMatchObject({ resolution_action: 'write_off' });
});

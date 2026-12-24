// tests/unit/ui/problem-center/ProblemCenterPage.shortage-entry-1337.test.tsx
//
// SF-PACK-UX-1337 (C) — the Pick-shortage recovery entry point (startShortageRecovery) through the REAL
// page, hooks, module and Pack journey. Stubbed: AuthContext, the axios HTTP boundary, UpgradePrompt.
//   - retry reuses the same device_event_id; refresh failure surfaces the explicit message
//   - Replacement Finder opens as a modal automatically; a pending pickup is restored and only resendable
//   - after pickup the read-only check runs automatically exactly once; Confirm is the only consequential step
//   - an automatic-check failure never loops
//   - management-required results never offer Confirm to an operator
//   - after Confirm the operator stays in Problem Center: empty queue + success notice
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/problem-center']}>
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
const posts = (re: RegExp) => mockPost.mock.calls.filter(([url]) => re.test(url as string));
const resolveChecks = () => posts(/\/resolve$/).filter(([, b]) => (b as { confirm: boolean }).confirm === false);
const resolveConfirms = () => posts(/\/resolve$/).filter(([, b]) => (b as { confirm: boolean }).confirm === true);

const startOk: Handler = async (url) => {
  if (/start-shortage-recovery/.test(url)) {
    projection = { problem_tasks: [SHORT], pack_cycles: [cycle(0)] };
    return { data: { exception_cycle_id: CYCLE, line_id: LINE } };
  }
  if (/\/replacement$/.test(url)) { projection = { problem_tasks: [SHORT], pack_cycles: [cycle(2)] }; return { data: { recorded: true } }; }
  if (/\/resolve$/.test(url)) return { data: FULL };
  throw new Error(`unexpected POST ${url}`);
};

async function startRecovery() {
  await waitFor(() => expect(rows()).toHaveLength(1));
  fireEvent.click(within(detail()).getByRole('button', { name: 'Find replacement' }));
  // S8 ATTEMPT 5: the Finder renders in the canonical EntityDetailModal, whose
  // footer CTAs sit outside the body. Scope to the dialog so body AND footer
  // are in range, and still assert the dialog IS the Replacement Finder.
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByTestId('replacement-finder-dialog')).toBeInTheDocument();
  return dialog;
}
async function pickUpBoth(dialog: HTMLElement) {
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Take item' }));
  const loc = within(dialog).getByLabelText('Scan location CERT-4187bf');
  fireEvent.change(loc, { target: { value: 'CERT-4187bf' } });
  const item = within(dialog).getByLabelText('Scan each item label');
  for (const lsu of ['LSU-aceef268', 'LSU-dbf5f7c2']) {
    fireEvent.change(item, { target: { value: lsu } });
    fireEvent.keyDown(item, { key: 'Enter' });
  }
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm pickup' })); });
}

beforeEach(() => {
  sessionStorage.clear(); mockRole = 'owner';
  projection = { problem_tasks: [SHORT], pack_cycles: [] };
  onPost = startOk;
  arrange();
});

it('start → Finder modal → pickup → automatic read-only check (once) → explicit Confirm → empty queue + notice', async () => {
  renderPage();
  const dialog = await startRecovery();
  expect(posts(/start-shortage-recovery/)).toHaveLength(1);
  expect(within(dialog).getByText(/CERT-4187bf/)).toBeInTheDocument();
  await pickUpBoth(dialog);

  const pickup = posts(/\/replacement$/);
  expect(pickup).toHaveLength(1);
  expect(pickup[0][1]).toMatchObject({ confirm: true, kind: 'located_original', location_code: 'CERT-4187bf', quantity: 2,
    lsus: ['LSU-aceef268', 'LSU-dbf5f7c2'], cycle_id: CYCLE, batch_id: BATCH });
  await waitFor(() => expect(screen.queryByTestId('replacement-finder-dialog')).toBeNull());

  await waitFor(() => expect(within(detail()).getByTestId('pack-cycle-footer')).toHaveAttribute('data-stage', 'review'));
  expect(resolveChecks()).toHaveLength(1);
  expect(resolveConfirms()).toHaveLength(0); // nothing consequential without the operator

  onPost = async (url, body) => {
    if (/\/resolve$/.test(url) && body.confirm === true) {
      projection = { problem_tasks: [{ ...SHORT, status: 'resolved', resolution_action: 'pack_atomic_resolution' }], pack_cycles: [] };
      return { data: { preview: false } };
    }
    return startOk(url, body);
  };
  await act(async () => { fireEvent.click(within(within(detail()).getByTestId('pack-primary')).getByRole('button', { name: 'Confirm' })); });
  const notice = await screen.findByTestId('pc-resolved-notice');
  expect(notice).toHaveTextContent('Order #4004 is back in the Pack queue');
  await waitFor(() => expect(notice).toHaveTextContent('no exceptions left'));
  expect(resolveConfirms()).toHaveLength(1);
  expect(resolveChecks()).toHaveLength(1);
});

it('a lost start answer is retried with the SAME device_event_id', async () => {
  let first = true;
  onPost = async (url, body) => {
    if (/start-shortage-recovery/.test(url) && first) { first = false; throw new Error('Network Error'); }
    return startOk(url, body);
  };
  renderPage();
  await waitFor(() => expect(rows()).toHaveLength(1));
  await act(async () => { fireEvent.click(within(detail()).getByRole('button', { name: 'Find replacement' })); });
  await act(async () => { fireEvent.click(within(detail()).getByRole('button', { name: 'Find replacement' })); });
  await screen.findByTestId('replacement-finder-dialog');
  const starts = posts(/start-shortage-recovery/);
  expect(starts).toHaveLength(2);
  expect(starts[1][1]).toEqual(starts[0][1]);
  expect((starts[0][1] as { device_event_id: string }).device_event_id).toBeTruthy();
});

// The host throws "…Refresh Problem Center."; the module's existing actionErrorMessage presents its generic
// refresh guidance for a non-HTTP error (pre-existing presentation, unchanged by 1337).
it('recovery opened but the refreshed projection lacks the cycle → refresh guidance, no modal', async () => {
  onPost = async (url) => {
    if (/start-shortage-recovery/.test(url)) return { data: { exception_cycle_id: CYCLE, line_id: LINE } }; // projection unchanged
    throw new Error('unexpected');
  };
  renderPage();
  await waitFor(() => expect(rows()).toHaveLength(1));
  await act(async () => { fireEvent.click(within(detail()).getByRole('button', { name: 'Find replacement' })); });
  expect(await within(detail()).findByText(/could not be confirmed\. The queue has been refreshed/)).toBeInTheDocument();
  expect(screen.queryByTestId('replacement-finder-dialog')).toBeNull();
});

it('a pending pickup draft is restored in the modal: only "Confirm pickup again" (identical request), no Cancel', async () => {
  projection = { problem_tasks: [SHORT], pack_cycles: [cycle(0)] };
  const draft = { batch_id: BATCH, cycle_id: CYCLE, source_exception_id: '278a7c74', operation_id: 'op-pending', confirm: true,
    kind: 'located_original', location_code: 'CERT-4187bf', quantity: 2, lsus: ['LSU-aceef268', 'LSU-dbf5f7c2'] };
  sessionStorage.setItem(`lasyncro:pack-acquire:v2:1:7:${CYCLE}:${LINE}`, JSON.stringify(draft));
  renderPage();
  await waitFor(() => expect(rows()).toHaveLength(1));
  await screen.findByTestId('replacement-finder-dialog');
  // Scope to the dialog: the canonical modal's footer CTAs sit outside the body.
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).queryByRole('button', { name: 'Cancel' })).toBeNull();
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.getByTestId('replacement-finder-dialog')).toBeInTheDocument(); // cannot be dismissed
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm pickup again' })); });
  expect(posts(/\/replacement$/)).toHaveLength(1);
  expect(posts(/\/replacement$/)[0][1]).toEqual(draft);
});

it('automatic check failure is shown once and never retried automatically', async () => {
  projection = { problem_tasks: [SHORT], pack_cycles: [cycle(2)] };
  onPost = async (url) => {
    if (/\/resolve$/.test(url)) throw Object.assign(new Error('409'), { response: { status: 409, data: { error: 'PACK_EXCEPTION_ORDER_NOT_ACTIVE' } } });
    throw new Error('unexpected');
  };
  const client = renderPage();
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(await within(detail()).findByText(/no longer waiting for resolution/)).toBeInTheDocument();
  await act(async () => { await client.refetchQueries(); });
  await act(async () => { await client.refetchQueries(); });
  expect(resolveChecks()).toHaveLength(1);
  expect(within(within(detail()).getByTestId('pack-primary')).getByRole('button', { name: 'Check again' })).toBeInTheDocument();
});

it('operator: a management-required result is validated automatically but never offers Confirm', async () => {
  mockRole = 'operator';
  projection = { problem_tasks: [SHORT], pack_cycles: [cycle(2)] };
  onPost = async (url) => {
    if (/\/resolve$/.test(url)) return { data: { ...FULL, outcome: 'partial', managementRequired: true } };
    throw new Error('unexpected');
  };
  renderPage();
  await waitFor(() => expect(rows()).toHaveLength(1));
  await waitFor(() => expect(within(detail()).getByTestId('pack-cycle-footer')).toHaveAttribute('data-stage', 'review'));
  expect(within(detail()).getByText(/An owner or admin must confirm this resolution/)).toBeInTheDocument();
  expect(within(detail()).queryByRole('button', { name: 'Confirm' })).toBeNull();
  expect(resolveConfirms()).toHaveLength(0);
});

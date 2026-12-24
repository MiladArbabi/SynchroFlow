// tests/unit/ui/problem-center/ProblemCenterPage.pack-unified.test.tsx
//
// SF-PACK-PROBLEM-CENTER-UNIFICATION-001 — the unified Exception Queue through the
// REAL page, react-query hooks, module and Pack journey. Stubbed: AuthContext,
// the axios HTTP boundary, UpgradePrompt (as the existing page suites).
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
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
import ProblemCenterModuleFT2 from '../../../../modules/problem-center/src/ui/pages/ProblemCenterModuleFT2';

const CYCLE = '0c90838a-0aaf-4c8f-b93f-6eb238250b45';
const BATCH = 'cd2ebfc5-ec2c-479f-93c0-6e93b1ffa040';
const OWNED = { problem_task_id: 'e1e704c4-37b2-4fce-9e17-5be86759e986', status: 'open', source: 'pack', recorded_source: 'pick',
  exception_type: 'packaging_defect', quantity: 1, prob_label: null, problem_bin_location: 'CERT-PB-74314e',
  created_at: '2026-11-30T19:51:43Z', variant_title: 'Default Title', sku: 'CWB-002', lasyncro_variant_id: 'v1' };
const UNRELATED = { ...OWNED, problem_task_id: '85656e11-3b38-4e33-b049-ee497a818d13', source: 'pick', recorded_source: 'pick',
  exception_type: 'short_pick', quantity: 2, sku: 'OTHER-1', variant_title: 'Blue Kettle', problem_bin_location: null };
const S3 = {
  exception_cycle_id: CYCLE, lasyncro_order_id: 'a89bbac4-f22b-4586-85da-c569320abb2e', external_order_id: '1796064603427162586', external_order_name: '#1796064603427162586',
  pick_batch_id: BATCH, raised_at: '2026-11-30T19:51:43Z', cancelled: false, claimed_problem_task_ids: [OWNED.problem_task_id],
  outbound_registrations: [{ registration_id: '326d40ac-3ba5-4cbc-8d20-9490dbb7e1a9', lasyncro_unit_id: 'LSU-992d44a0',
    problem_bin_location: 'CERT-PB-74314e', lasyncro_line_item_id: 'line-s3' }],
  recount_candidates: [],
  lines: [{ lasyncro_line_item_id: 'line-s3', exception_type: 'packaging_defect', product_title: 'SF-PICK-ASSIGN-01 line',
    variant_title: 'Default Title', sku: 'CWB-002', quantity: 2, source_exception_ids: ['fd93288c'], problem_task_ids: [OWNED.problem_task_id],
    defect_units: ['LSU-992d44a0'], replacement_required: 1, replacement_acquired: 1 }],
};

let projection: { problem_tasks: unknown[]; pack_cycles: unknown[] };
function arrange() {
  mockGet.mockReset(); mockPost.mockReset();
  mockGet.mockImplementation((url: string) => {
    if (url === '/api/v1/entitlements/me') {
      return Promise.resolve({ data: { shopId: 1, modules: [], flags: [], tier: 'growth', trialEndsAt: null, subscriptionStatus: 'active',
        displayCurrency: 'USD', locale: 'en-US', billingCurrency: 'USD', billingProvider: 'shopify' } });
    }
    // Scan & Act access gate (GET /problem-center/access, problemBinRegistration.controller):
    // owner/admin hold 'management' authority; the operator here holds an access grant.
    if (url === '/api/v1/wms/problem-center/access') {
      return Promise.resolve({ data: { enabled: true, can_access: true, can_resolve: true, can_manage_access: mockRole !== 'operator' } });
    }
    if (url === '/api/v1/wms/problem-center') return Promise.resolve({ data: JSON.parse(JSON.stringify(projection)) });
    if (/decision-requests/.test(url)) return Promise.resolve({ data: { requests: [], total: 0 } });
    return Promise.resolve({ data: {} });
  });
}
function Where() { const l = useLocation(); return <div data-testid="where">{l.pathname}{l.search}</div>; }
function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/problem-center']}>
        <EntitlementsProvider>
          <Routes>
            <Route path="/problem-center" element={<ProblemCenterPage />} />
            <Route path="/warehouse/operations" element={<Where />} />
          </Routes>
        </EntitlementsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}
const rows = () => within(screen.getByRole('listbox', { name: 'Exceptions' })).getAllByRole('option');
const detail = () => screen.getByRole('region', { name: 'Exception detail' });
// Null-safe: an empty queue renders no listbox.
const selectedRows = () => screen.queryAllByRole('option').filter((r) => r.getAttribute('aria-selected') === 'true');
// C01: the selection must be the next OUTSTANDING exception (the unrelated Pick task), never the resolved
// cycle's own claimed task (OWNED, CWB-002) that is briefly released before the authoritative refresh.
// Delays the Problem Center projection GET (as a real network does): the receipt first renders against the
// STALE projection — the window in which the resolved cycle's claimed task is released — before the
// authoritative refresh lands.
function slowProjection(ms = 80) {
  const base = mockGet.getMockImplementation()!;
  mockGet.mockImplementation((url: string, ...rest: unknown[]) => url === '/api/v1/wms/problem-center'
    ? new Promise((r) => setTimeout(r, ms)).then(() => base(url, ...rest)) : base(url, ...rest));
}
const cwbRow = () => screen.queryAllByRole('option').some((r) => r.textContent?.includes('CWB-002'));
const expectNextSelected = () => {
  expect(selectedRows()).toHaveLength(1);
  expect(selectedRows()[0]).toHaveTextContent('Blue Kettle');
  expect(selectedRows()[0]).not.toHaveTextContent('CWB-002');
  expect(within(detail()).queryByText(/no longer in your queue/)).toBeNull();
  expect(within(detail()).getAllByText(/Blue Kettle/).length).toBeGreaterThan(0);
};

beforeEach(() => { sessionStorage.clear(); mockRole = 'owner'; projection = { problem_tasks: [OWNED, UNRELATED], pack_cycles: [S3] }; arrange(); });

it('one unified queue: no Pack banner, one entry per cycle, the claimed task folded, the unrelated task kept', async () => {
  renderPage();
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(screen.queryByTestId('pack-exceptions-panel')).toBeNull();
  expect(screen.queryByText(/Pack exceptions \(/)).toBeNull();
  const cycleRow = rows().find((r) => r.textContent?.includes('SF-PICK-ASSIGN-01 line'))!;
  expect(cycleRow).toHaveTextContent('Pack');
  expect(cycleRow).toHaveTextContent('Pack blocked');
  expect(rows().some((r) => r.textContent?.includes('Blue Kettle'))).toBe(true);
  expect(mockPost).not.toHaveBeenCalled();
});

it('Pack attribution: the stage filter Pack shows the cycle; Pick shows only the true Pick task', async () => {
  renderPage();
  await waitFor(() => expect(rows()).toHaveLength(2));
  // Stage is the shared FilterChipGroup (role="group", aria-pressed chips).
  const stage = (name: RegExp) =>
    fireEvent.click(within(screen.getByRole('group', { name: 'Stage' })).getByRole('button', { name }));
  stage(/^pack$/i);
  expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('SF-PICK-ASSIGN-01 line')]);
  stage(/^pick$/i);
  expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('Blue Kettle')]);
});

it('Scenario 3 detail: order, exact item, Problem Bin, replacement 1/1, condition stage, no generic actions', async () => {
  renderPage();
  await waitFor(() => expect(rows()).toHaveLength(2));
  fireEvent.click(rows().find((r) => r.textContent?.includes('SF-PICK-ASSIGN-01 line'))!);
  const d = detail();
  expect(within(d).getByText('#1796064603427162586')).toBeInTheDocument();
  expect(within(d).getAllByText(/LSU-992d44a0/).length).toBeGreaterThan(0);
  expect(within(d).getAllByText(/CERT-PB-74314e/).length).toBeGreaterThan(0);
  expect(within(d).getByTestId('replacement-progress-line-s3')).toHaveTextContent('Replacement 1/1');
  expect(within(d).getByTestId('pack-cycle-footer')).toHaveAttribute('data-stage', 'condition');
  expect(within(d).getAllByTestId('pack-primary')).toHaveLength(1);
  expect(within(d).queryByRole('button', { name: /Write off|Discard|Re-stow|Quarantine/ })).toBeNull();
  expect(mockPost).not.toHaveBeenCalled();
});

// SF-PACK-UX-1337 (C): the read-only check runs automatically once evidence is sufficient; after Confirm the
// operator stays in Problem Center on the next exception; Pack is an optional shortcut (batch-level, no packOrderId).
it('auto check → Confirm → next exception selected, resolution notice survives the poll → optional Open in Pack', async () => {
  const client = renderPage();
  await waitFor(() => expect(rows()).toHaveLength(2));
  fireEvent.click(rows().find((r) => r.textContent?.includes('SF-PICK-ASSIGN-01 line'))!);
  mockPost.mockResolvedValueOnce({ data: { outcome: 'full', targets: [], dispositions: [], acquisitions: [], managementRequired: false, missingLossEvidenceRequired: [] } })
    .mockImplementationOnce(async () => { projection = { problem_tasks: [{ ...OWNED, status: 'resolved', resolved_at: '2026-12-01T00:00:00Z', resolution_action: 'pack_atomic_resolution' }, UNRELATED], pack_cycles: [] }; return { data: { preview: false } }; });
  fireEvent.click(within(detail()).getByRole('radio', { name: /Damaged/ }));
  // No click: stage 'ready' validates automatically (confirm:false), exactly once.
  await waitFor(() => expect(within(detail()).getByTestId('pack-cycle-footer')).toHaveAttribute('data-stage', 'review'));
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(mockPost.mock.calls[0][1]).toMatchObject({ confirm: false });
  slowProjection();
  fireEvent.click(within(within(detail()).getByTestId('pack-primary')).getByRole('button', { name: 'Confirm' }));
  await waitFor(() => expect(screen.getByTestId('pc-resolved-notice')).toBeInTheDocument());
  expect(mockPost.mock.calls[1][1]).toMatchObject({ confirm: true });
  expect(within(detail()).queryByTestId('pack-cycle-done')).toBeNull();
  // Stale window: the claimed OWNED task (CWB-002) is released in the queue, yet must not be selected.
  expect(cwbRow()).toBe(true);
  expectNextSelected();
  await waitFor(() => expect(cwbRow()).toBe(false)); // authoritative refresh landed
  expectNextSelected();
  await act(async () => { await client.refetchQueries(); }); // and a further poll
  expectNextSelected();
  expect(screen.getByTestId('pc-resolved-notice')).toHaveTextContent('#1796064603427162586'); // notice survives the poll
  expect(screen.queryByTestId('where')).toBeNull(); // still in Problem Center — no navigation happened
  fireEvent.click(within(screen.getByTestId('pc-resolved-notice')).getByRole('button', { name: 'Open in Pack' }));
  expect(screen.getByTestId('where')).toHaveTextContent(`/warehouse/operations?packBatchId=${BATCH}`); // 2M.10: canonical Operations (2M.6)
  expect(screen.getByTestId('where').textContent).not.toContain('packOrderId');
  expect(mockPost).toHaveBeenCalledTimes(2);
});

it('C01: resolving the last exception → empty queue + notice; the released claimed task is never selected', async () => {
  projection = { problem_tasks: [OWNED], pack_cycles: [S3] };
  const client = renderPage();
  await waitFor(() => expect(rows()).toHaveLength(1));
  mockPost.mockResolvedValueOnce({ data: { outcome: 'full', targets: [], dispositions: [], acquisitions: [], managementRequired: false, missingLossEvidenceRequired: [] } })
    .mockImplementationOnce(async () => { projection = { problem_tasks: [{ ...OWNED, status: 'resolved', resolved_at: '2026-12-01T00:00:00Z', resolution_action: 'pack_atomic_resolution' }], pack_cycles: [] }; return { data: { preview: false } }; });
  fireEvent.click(within(detail()).getByRole('radio', { name: /Damaged/ }));
  await waitFor(() => expect(within(detail()).getByTestId('pack-cycle-footer')).toHaveAttribute('data-stage', 'review'));
  slowProjection();
  fireEvent.click(within(within(detail()).getByTestId('pack-primary')).getByRole('button', { name: 'Confirm' }));
  await waitFor(() => expect(screen.getByTestId('pc-resolved-notice')).toBeInTheDocument());
  expect(cwbRow()).toBe(true); // stale window
  expect(selectedRows()).toHaveLength(0); // the released claimed task is not auto-selected
  await waitFor(() => expect(cwbRow()).toBe(false)); // authoritative refresh landed
  await act(async () => { await client.refetchQueries(); });
  expect(selectedRows()).toHaveLength(0);
  expect(within(detail()).queryByText(/no longer in your queue/)).toBeNull();
  expect(screen.getByTestId('pc-resolved-notice')).toHaveTextContent('no exceptions left');
  expect(screen.queryByTestId('where')).toBeNull();
});

it('polling does not reset scanner input or focus', async () => {
  const MISSING = { ...S3, exception_cycle_id: 'cycle-m', outbound_registrations: [],
    lines: [{ ...S3.lines[0], lasyncro_line_item_id: 'line-m', exception_type: 'short_pick', defect_units: [], replacement_required: 1, replacement_acquired: 0 }] };
  projection = { problem_tasks: [UNRELATED], pack_cycles: [MISSING] };
  mockGet.mockImplementation((url: string) => {
    if (url === '/api/v1/wms/problem-center/access') {
      return Promise.resolve({ data: { enabled: true, can_access: true, can_resolve: true, can_manage_access: mockRole !== 'operator' } });
    }
    if (url === '/api/v1/wms/problem-center') return Promise.resolve({ data: JSON.parse(JSON.stringify(projection)) });
    if (/replacement/.test(url)) return Promise.resolve({ data: { outstanding_quantity: 1, product: { title: 'K', sku: 'K', barcode: 'B' },
      open_sources: [{ source_exception_id: 's', exception_type: 'short_pick', deficit: 1, acquired: 0, allowed_kinds: ['replacement_missing'] }],
      located_original: [], candidates: [{ location_code: 'PICK-A', available_quantity: 2, acquirable: true, ineligible_reason: null,
        identity: { verification: 'scan_product', exact_lsu_required: false } }] } });
    if (/entitlements/.test(url)) return Promise.resolve({ data: { shopId: 1, modules: [], flags: [], tier: 'growth', subscriptionStatus: 'active' } });
    return Promise.resolve({ data: { requests: [], total: 0 } });
  });
  const client = renderPage();
  await waitFor(() => expect(rows().length).toBeGreaterThan(0));
  fireEvent.click(rows().find((r) => r.textContent?.includes('SF-PICK-ASSIGN-01 line'))!);
  fireEvent.click(within(within(detail()).getByTestId('pack-primary')).getByRole('button'));
  const dialog = await screen.findByTestId('replacement-finder-dialog'); // 1337: Replacement Finder is a modal
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Take item' }));
  const input = within(screen.getByTestId('replacement-finder-dialog')).getByLabelText('Scan location PICK-A');
  fireEvent.change(input, { target: { value: 'PICK' } });
  expect(input).toHaveFocus();
  await act(async () => { await client.refetchQueries(); });
  const after = within(screen.getByTestId('replacement-finder-dialog')).getByLabelText('Scan location PICK-A');
  expect(after).toHaveValue('PICK');
  expect(after).toHaveFocus();
  expect(mockPost).not.toHaveBeenCalled();
});

it('selection is kept while a host operation is in flight (module selectionLocked)', () => {
  const data = { tasks: [UNRELATED as never, { ...UNRELATED, problem_task_id: 'x2', sku: 'OTHER-2', variant_title: 'Red Kettle' } as never], total_unresolved: 2 };
  const props = { data, isLoading: false, isError: false, onResolve: jest.fn(), onRefresh: jest.fn(), canResolve: true };
  const { rerender } = render(<ProblemCenterModuleFT2 {...props} selectionLocked={false} />);
  const first = rows().find((r) => r.getAttribute('aria-selected') === 'true')!;
  rerender(<ProblemCenterModuleFT2 {...props} selectionLocked />);
  const other = rows().find((r) => r !== first)!;
  fireEvent.click(other);
  expect(other).toHaveAttribute('aria-selected', 'false');
  rerender(<ProblemCenterModuleFT2 {...props} selectionLocked={false} />);
  fireEvent.click(rows().find((r) => r.getAttribute('aria-selected') === 'false')!);
  expect(rows().filter((r) => r.getAttribute('aria-selected') === 'true')).toHaveLength(1);
});

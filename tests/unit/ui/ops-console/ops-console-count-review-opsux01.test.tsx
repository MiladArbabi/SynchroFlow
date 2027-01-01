/** OPS-UX-01 AC12 — Ops Console lists counts waiting for review.
 * Confirmed gap (2026-12-26): closing a count with differences sets the task to
 * manual_review and raises no alert, so no Console section shows it.
 * Source of truth is the existing GET /api/v1/wms/recount-tasks (no new backend)
 * and the existing ?reviewCountId= destination.
 */
import React from 'react';
import { act, render, screen, within, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockNavigate = jest.fn();
let mockRole = 'owner';
let mockEntitled = true;
let mockRealChecklist = false;
let responses: Record<string, unknown> = {};
// MAP-05 P5-B: stow and return obligations have their own suite; App.tsx always provides the plan they read.
jest.mock('components/OpsConsole/useWorkObligationRows', () => ({ useWorkObligationRows: () => ({ rows: [], unavailable: [], pending: false }) }));
jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useLocation: () => ({ pathname: '/overview', search: '', hash: '', state: null, key: 'k' }),
}));
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn(), patch: jest.fn() } }));
jest.mock('contexts/AuthContext', () => {
  const user = () => ({ id: 3, shop_id: 1, role: mockRole });
  return {
    useAuth: () => ({ user: user() }),
    AuthContext: jest.requireActual('react').createContext({ get user() { return user(); } }),
  };
});
jest.mock('hooks/usePlanEntitlement', () => ({ usePlanEntitlement: () => ({ can: () => mockEntitled, hasResolved: true }) }));
jest.mock('hooks/useActivationChecklist', () => ({
  ...jest.requireActual('hooks/useActivationChecklist'),
  useActivationChecklist: () => (mockRealChecklist
    ? jest.requireActual('hooks/useActivationChecklist').useActivationChecklist()
    : { items: [], completedCount: 0, allComplete: true, isLoading: false }),
}));
jest.mock('pages/operations/useHistory', () => ({ useHistory: () => ({ data: { items: [] } }) }));
jest.mock('pages/operations/useWaiting', () => ({ useWaiting: () => ({ data: { items: [] } }) }));
jest.mock('components/OpsConsole/useEntityInspection', () => ({ useEntityInspection: () => ({ open: jest.fn(), modal: null }) }));
jest.mock('components/OpsConsole/GlobalSearch', () => ({ GlobalSearch: () => null, useGlobalSearchSuspended: () => false }));
jest.mock('components/OpsConsole/GlobalFreeScanButton', () => require('../__fixtures__/shellStubs').globalFreeScanButton);

import { OpsConsolePanel } from 'components/OpsConsole';
import { ConfigProvider } from 'contexts/ConfigContext';
import { axiosInstance } from 'api/axiosConfig';

const task = (id: string, status: string, purpose = 'cycle_count') => ({
  recount_task_id: id, label: `Count ${id}`, status, purpose, scope: 'location', blind: true, assigned_to: null,
  claimed_by: 9, created_at: '2026-12-26T08:00:00Z', claimed_at: null, claim_generation: 'g', line_count: 1, counted_count: 1,
});
const TASKS_URL = '/api/v1/wms/recount-tasks';

async function renderConsole(tasks: unknown[] | 'error') {
  (axiosInstance.get as jest.Mock).mockImplementation((url: string) => {
    if (url !== TASKS_URL) return Promise.resolve({ data: responses[url] ?? {} });
    return tasks === 'error' ? Promise.reject(new Error('unavailable')) : Promise.resolve({ data: { tasks } });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}><ConfigProvider>
      <OpsConsolePanel alerts={[]} open onClose={jest.fn()} />
    </ConfigProvider></QueryClientProvider>,
  );
  for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  // Positive control: the panel is really on screen, so an absent row means an absent obligation.
  expect(screen.getAllByRole('button', { name: /close ops console/i }).length).toBeGreaterThan(0);
}
const reviewRow = (id: string) => screen.queryByTestId(`ops-row-count-review:${id}`);

beforeEach(() => { jest.clearAllMocks(); mockRole = 'owner'; mockEntitled = true; mockRealChecklist = false; responses = {}; });

it.each(['owner', 'admin'])('%s: a count waiting for review is listed and opens that exact review', async (role) => {
  mockRole = role;
  await renderConsole([task('review-1', 'manual_review')]);
  const row = reviewRow('review-1');
  expect(row).toBeInTheDocument();
  expect(row).toHaveTextContent('Count review-1');
  fireEvent.click(within(row as HTMLElement).getByRole('button', { name: /Review/ }));
  expect(mockNavigate).toHaveBeenCalledWith('/warehouse/operations?reviewCountId=review-1');
  expect(axiosInstance.post).not.toHaveBeenCalled();
});

it('only counts waiting for review are obligations; opening bins stay with the opening count row', async () => {
  await renderConsole([
    task('review-1', 'manual_review'), task('open-1', 'dispatched'), task('live-1', 'counting'),
    task('bin-1', 'manual_review', 'opening_inventory'),
  ]);
  expect(screen.queryAllByTestId(/^ops-row-count-review:/)).toHaveLength(1);
});

it('GUARD: operators, locked shops and a failed read show no count review', async () => {
  mockRole = 'operator';
  await renderConsole([task('review-1', 'manual_review')]);
  expect(reviewRow('review-1')).toBeNull();
  mockRole = 'owner'; mockEntitled = false;
  await renderConsole([task('review-1', 'manual_review')]);
  expect(reviewRow('review-1')).toBeNull();
  mockEntitled = true;
  await renderConsole('error');
  expect(reviewRow('review-1')).toBeNull();
});

// Owner question 2026-12-26: can a dismissed Setup hide unresolved opening-count
// work? No: until readiness reports it reconciled, the first-entry rows ignore the
// dismissal. Real checklist hook, real readiness shape.
it.each([
  ['bins to review', { state: 'needs_bin_review', needs_review_bins: 2 }, null, 'Review required'],
  ['differences to approve', { state: 'review_required' }, null, 'Review required'],
  ['Shopify update failed', { state: 'ready_for_cutover' }, { status: 'failed' }, 'Shopify update failed'],
])('GUARD: a dismissed Setup still lists the opening count: %s', async (_label, progress, cutover, text) => {
  mockRealChecklist = true;
  responses = {
    '/api/v1/user-state/onboarding-flags': { 'checklist:completed': true, 'ops-console:intro-seen': true },
    '/api/v1/user-state/activation-events': { wave_released: false },
    '/api/v1/onboarding/readiness': { modules: [{
      moduleId: 'wms',
      tasks: [{ id: 'map-zones', complete: true }, { id: 'reconcile-inventory', complete: false }],
      signals: [
        { name: 'wms.zonesConfigured', value: true }, { name: 'wms.externalLocationMapped', value: true },
        { name: 'wms.openingInventoryReconciliationRequired', value: true },
      ],
    }] },
    '/api/v1/wms/opening-inventory/progress': {
      progress: { total_bins: 4, complete_bins: 2, bins: [], ...progress }, cutover, shopify_synced_at: null,
    },
  };
  await renderConsole([]);
  const row = screen.getByTestId('ops-row-setup:first-entry-count');
  expect(row).toHaveTextContent(text);
  expect(within(row).getByRole('button')).toBeInTheDocument();
});

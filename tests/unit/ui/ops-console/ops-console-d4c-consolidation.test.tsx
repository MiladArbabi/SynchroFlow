/**
 * D4-C — obligations consolidated by resolution workspace. The Problem Center
 * summary is read through the real hooks, react-query and queue builder; only
 * the HTTP transport and the session are replaced.
 */
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { AuthContext } from 'contexts/AuthContext';
import { axiosInstance } from 'api/axiosConfig';
import { useProblemCaseSummary } from 'components/OpsConsole/useProblemCaseSummary';
import {
  buildNowRows, buildRetryRows, groupNowRows, withProblemCenterSummary,
} from 'components/OpsConsole/opsConsoleModel';
import { alertDeepLink } from 'pages/alerts/alertDeepLink';
import type { Alert } from 'pages/alerts/useAlerts';

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn() } }));
const get = axiosInstance.get as jest.Mock;

const task = (id: string, over: Record<string, unknown> = {}) => ({
  problem_task_id: id, lasyncro_variant_id: `v-${id}`, exception_type: 'short_pick', source: 'pick',
  quantity: 1, status: 'open', created_at: '2026-12-28T08:00:00Z', ...over,
});

function serve(over: { tasks?: unknown[]; shipping?: unknown[] | Error; access?: boolean } = {}) {
  get.mockImplementation(async (url: string) => {
    if (url.endsWith('/problem-center/access')) return { data: { can_access: over.access ?? true } };
    if (url.endsWith('/problem-center/shipping')) {
      if (over.shipping instanceof Error) throw over.shipping;
      return { data: { items: over.shipping ?? [] } };
    }
    if (url.includes('/pack/decision-requests')) return { data: { requests: [], total: 0 } };
    return { data: { problem_tasks: over.tasks ?? [], custody: [] } };
  });
}

function summary() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(
    QueryClientProvider, { client },
    createElement(AuthContext.Provider, { value: { user: { id: 1, shop_id: 2, role: 'owner' } } as never }, children),
  );
  return renderHook(() => useProblemCaseSummary(), { wrapper });
}

const alert = (id: string, type: string, over: Partial<Alert> = {}) => ({
  id, alert_key: `k:${id}`, alert_type: type, severity: 'warning', title: `${type} ${id}`,
  entity_id: `e-${id}`, entity_type: 'order', acknowledged_at: null, action: null, ...over,
}) as Alert;

afterEach(() => get.mockReset());

describe('D4-C Problem Center summary', () => {
  it('counts distinct outstanding cases, not task rows or resolved work', async () => {
    serve({ tasks: [
      task('a', { source_exception_key: 'pick:1' }),
      task('b', { source_exception_key: 'pick:1', status: 'investigating' }),
      task('c'),
      task('d', { status: 'resolved', resolved_at: '2026-12-28T09:00:00Z', resolution_action: 'discard' }),
    ] });
    const view = summary();
    await waitFor(() => expect(view.result.current).toMatchObject({ count: 2, incomplete: false }));
  });

  it('marks the count as incomplete when the shipping read fails', async () => {
    serve({ tasks: [task('a')], shipping: new Error('down') });
    const view = summary();
    await waitFor(() => expect(view.result.current).toMatchObject({ count: 1, incomplete: true }));
  });

  it('reads nothing for a user without Problem Center access', async () => {
    serve({ access: false, tasks: [task('a')] });
    const view = summary();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    expect(view.result.current).toBeNull();
  });

  const rows = () => buildNowRows(
    [alert('1', 'sla_breach'), alert('2', 'wms_pick_exception'), alert('3', 'inventory_reconciliation_conflict')],
    alertDeepLink,
  );

  const listed = new Set(['batch:e-2', 'task:e-3']);

  it('replaces every listed Problem Center row with one notification', () => {
    const merged = withProblemCenterSummary(rows(), { count: 4, incomplete: false, references: listed });
    expect(merged.map((r) => r.label)).toEqual(['sla_breach 1', '4 problems to resolve']);
    expect(merged[1].action).toMatchObject({ route: '/warehouse/problem-center' });
  });

  it('says an incomplete count is a minimum', () => {
    expect(withProblemCenterSummary(rows(), { count: 4, incomplete: true, references: listed })[1].label)
      .toBe('At least 4 problems to resolve');
    const group = groupNowRows(buildNowRows([alert('1', 'sla_breach'), alert('2', 'sla_breach')], alertDeepLink), true);
    expect(group[0].label).toBe('At least 2 late order alerts');
  });

  it('hides no alert when the cases are unknown or none is listed', () => {
    expect(withProblemCenterSummary(rows(), null)).toHaveLength(3);
    expect(withProblemCenterSummary(rows(), { count: 0, incomplete: false, references: listed })).toHaveLength(3);
  });
});

describe('D4-C coverage', () => {
  it.each([
    'shopify_order_change_after_cutoff', 'shopify_order_update_unresolved', 'fulfillment_line_unmapped',
    'fulfillment_line_identity_missing',
    'fulfillment_zero_after_cancellation', 'fulfillment_status_unsupported',
  ])('%s opens its own order', (type) => {
    const [row] = buildNowRows([alert('9', type)], alertDeepLink);
    expect(row?.action).toEqual({ kind: 'order_entity', label: 'Review order', lasyncroOrderId: 'e-9' });
  });

  it.each(['inventory_reconciliation_conflict', 'shopify_writeback_resend_authorization'])(
    '%s goes to Problem Center', (type) => {
      const [row] = buildNowRows([alert('9', type)], alertDeepLink);
      expect(row?.action).toMatchObject({ route: expect.stringMatching(/^\/warehouse\/problem-center/) });
    });

  it('puts a background retry in Waiting, not To do', () => {
    const pending = [alert('9', 'shopify_commercial_record_pending')];
    expect(buildNowRows(pending, alertDeepLink)).toEqual([]);
    expect(buildRetryRows(pending)).toMatchObject([
      { section: 'WAITING', status: 'waiting', action: { kind: 'order_entity', lasyncroOrderId: 'e-9' } },
    ]);
  });
});

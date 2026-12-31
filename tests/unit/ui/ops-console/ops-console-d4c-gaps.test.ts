/** D4-C gaps — matching, the resend destination and the History summary. */
import { buildQueue } from '@lasyncro/problem-center';
import {
  buildNowRows, buildResolvedSummaryRows, withProblemCenterSummary,
} from 'components/OpsConsole/opsConsoleModel';
import { caseReferences } from 'components/OpsConsole/useProblemCaseSummary';
import { alertDeepLink } from 'pages/alerts/alertDeepLink';
import type { Alert } from 'pages/alerts/useAlerts';

const alert = (id: string, type: string, entity: string, over: Partial<Alert> = {}) => ({
  id, alert_key: `k:${id}`, alert_type: type, severity: 'warning', title: `${type} ${id}`,
  entity_id: entity, entity_type: 'order', acknowledged_at: null, action: null, ...over,
}) as Alert;

const task = (over: Record<string, unknown>) => ({
  problem_task_id: 't1', lasyncro_variant_id: 'v1', exception_type: 'short_pick', source: 'pick',
  quantity: 1, status: 'open', created_at: '2026-12-28T08:00:00Z', ...over,
}) as never;

describe('D4-C gaps', () => {
  it('folds only the alerts whose case is in the queue', () => {
    const queue = buildQueue([task({ pick_batch_id: 'b1' })], [], [], { canResolve: false });
    const rows = buildNowRows(
      [alert('1', 'wms_pick_exception', 'b1'), alert('2', 'wms_pick_exception', 'b2'),
        alert('3', 'carrier_return', 'o9')], alertDeepLink);
    const merged = withProblemCenterSummary(rows, { count: 1, incomplete: false, references: caseReferences(queue, []) });
    expect(merged.map((r) => r.id)).toEqual(['problem-center', 'alert:2', 'alert:3']);
  });

  it('matches receive, stow, reconciliation and shipping records', () => {
    const queue = buildQueue([
      task({ source: 'receive', receive_job_id: 'j1', lasyncro_variant_id: 'v7' }),
      task({ problem_task_id: 't2', source: 'stow', source_exception_id: 's1' }),
    ], [], [], { canResolve: false }, undefined, [{
      kind: 'writeback_uncertain', lasyncro_order_id: 'o1', external_order_id: null, since: '2026-12-28T08:00:00Z',
      title: '', message: '', actions: [],
    }]);
    expect([...caseReferences(queue, [])]).toEqual(expect.arrayContaining(
      ['receive:j1:v7', 'task:s1', 'order:o1:writeback_uncertain']));
  });

  it('offers the authorised resend as a confirmed action with a note', () => {
    const [item] = buildQueue([], [], [], { canResolve: false, canResolveShipping: true }, undefined, [{
      kind: 'writeback_uncertain', lasyncro_order_id: 'o1', external_order_id: null, since: '2026-12-28T08:00:00Z',
      title: '', message: '', attempt_id: 'a1', actions: ['authorize_resend', 'reconcile', 'acknowledge'],
    }]);
    expect(item.actions[0]).toMatchObject({
      kind: 'shipping_resolve', action: 'authorize_resend', noteRequired: true, confirm: expect.any(String),
    });
  });

  it('summarises only verified resolutions in one History row', () => {
    const rows = buildResolvedSummaryRows(3);
    expect(rows).toMatchObject([{
      section: 'HISTORY', label: '3 problems resolved in the last 7 days',
      action: { route: '/warehouse/problem-center?status=resolved' },
    }]);
    expect(buildResolvedSummaryRows(0)).toEqual([]);
  });
});

/** D4 — equivalent NOW notifications group into one row; severity order and
 * each row's own action are kept. Presentation only: pure model. */
import { buildNowRows, groupNowRows } from 'components/OpsConsole/opsConsoleModel';
import type { Alert } from 'pages/alerts/useAlerts';

const alert = (id: string, over: Partial<Alert> = {}) => ({
  id, alert_type: 'wms_pick_exception', severity: 'critical', title: `Pick exception ${id}`,
  acknowledged_at: null, ...over,
}) as Alert;
const link = () => ({ route: '/warehouse/problem-center', label: 'Problem Center' });

describe('D4 Ops Console grouping', () => {
  it('groups equivalent rows at the first one\'s rank and keeps every action', () => {
    const rows = buildNowRows([alert('a'), alert('b', { alert_type: 'sla_breach' }), alert('c')], link);
    const groups = groupNowRows(rows);
    expect(groups.map(g => g.rows.map(r => r.id))).toEqual([['alert:a', 'alert:c'], ['alert:b']]);
    expect(groups[0].label).toBe('2 picking problems');
    expect(groups[0].rows.every(r => r.action?.kind === 'navigate')).toBe(true);
  });
  it('never merges two severities', () => {
    const rows = buildNowRows([alert('a'), alert('b', { severity: 'warning' })], link);
    expect(groupNowRows(rows)).toHaveLength(2);
  });
  it('names the action, not the destination, and says Seen', () => {
    const [row] = buildNowRows([alert('a', { acknowledged_at: '2026-01-01' })], link);
    expect(row.action).toMatchObject({ label: 'Resolve', route: '/warehouse/problem-center' });
    expect(row.meta).toBe('Seen');
  });
  it('marks a group count as a minimum when coverage is incomplete', () => {
    const rows = buildNowRows([alert('a'), alert('b')], link);
    expect(groupNowRows(rows, true)[0].label).toBe('At least 2 picking problems');
  });
});

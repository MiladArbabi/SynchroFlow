/** D4-C final — only performable privacy work; anomalies are never silently delayed. */
import { buildNowRows, groupNowRows } from 'components/OpsConsole/opsConsoleModel';
import * as model from 'components/OpsConsole/opsConsoleModel';
import { merchantPrivacyRequests } from 'components/OpsConsole/useAccountObligationRows';
import { alertDeepLink } from 'pages/alerts/alertDeepLink';
import type { Alert } from 'pages/alerts/useAlerts';

const now = Date.now();
const alert = (id: string, type: string) => ({
  id, alert_key: `k:${id}`, alert_type: type, severity: 'warning', title: type, entity_id: `o${id}`,
  entity_type: 'order', acknowledged_at: null, action: null, created_at: new Date(now).toISOString(),
}) as Alert;

describe('D4-C final', () => {
  it('keeps a data request in To do until receipt is confirmed, regardless of age', () => {
    const base = { topic: 'customers/data_request', status: 'REVIEW_REQUIRED', review_downloaded_at: null,
      review_available_until: new Date(now + 3_600_000).toISOString() };
    const rows = [
      { ...base, id: 'ok' },
      { ...base, id: 'done', receipt_confirmed_at: null, review_downloaded_at: new Date(now).toISOString() },
      { ...base, id: 'expired', review_available_until: new Date(now - 1).toISOString() },
      { ...base, id: 'erasure', topic: 'customers/redact', status: 'ESCALATED' },
      { ...base, id: 'founder', status: 'ESCALATED' },
    ];
    expect(merchantPrivacyRequests(rows as never).map((r) => r.id)).toEqual(['ok', 'done', 'expired']);
  });

  it('shows a new anomaly in To do at once and counts alerts, not fulfilments', () => {
    const rows = buildNowRows([alert('1', 'fulfillment_line_unmapped'), alert('2', 'fulfillment_line_unmapped')], alertDeepLink);
    expect(rows.map((r) => r.id)).toEqual(['alert:1', 'alert:2']);
    expect((model as Record<string, unknown>).buildSyncingRows).toBeUndefined();
    expect(JSON.stringify(groupNowRows?.(rows) ?? model)).toContain('Shopify fulfillment alerts to review');
  });
});

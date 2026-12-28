// SF-UX-GLOBAL-REPORTS-001 Attempt 3 — Workstream B (UX-D01..UX-D05).
//
// The successful opening-inventory sync confirmation is temporary: it retires
// on explicit acknowledgement or 24h after the AUTHORITATIVE completion
// timestamp (shopify_synced_at, else cutover.completed_at), whichever first.
// Acknowledgement persists in shop-scoped localStorage keyed to the sync
// milestone. Pending / executing / failed states are never suppressed.
// Deterministic time via jest fake timers — no real-time waits.
import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  OpeningInventoryCutoverCard,
  openingInventorySyncAckKey,
  type OpeningInventoryCutoverView,
} from '../../../../modules/wms/src/ui/components/OpeningInventoryCutoverCard';

const SYNCED_AT = '2026-12-01T10:00:00.000Z';
const T0 = Date.parse(SYNCED_AT);
const HOUR = 3_600_000;
const SUCCESS = /opening inventory synced to shopify/i;
const DISMISS = { name: /dismiss/i } as const;

function view(over: Partial<OpeningInventoryCutoverView> = {}): OpeningInventoryCutoverView {
  return {
    progress: {
      bootstrap_model: 'reconcile_opening_expectation_v2', reconciliation_required: true,
      started_at: '2026-11-30T00:00:00.000Z', state: 'ready_for_cutover',
      total_bins: 1, complete_bins: 1, in_progress_bins: 0, needs_review_bins: 0, not_started_bins: 0,
      remaining_bins: 0, progress_pct: 100, all_bins_settled: true, difference_count: 0, differences: [], bins: [],
    },
    cutover: { status: 'complete', physical_truth_accepted: true, error_code: null, error_message: null, completed_at: SYNCED_AT },
    shopify_synced_at: SYNCED_AT,
    comparison: { status: 'ready', token: 't', resume: false, lines: [] },
    ...over,
  };
}

function renderCard(v: OpeningInventoryCutoverView, shopId: number | undefined = 7) {
  const onApprove = jest.fn();
  const utils = render(
    <OpeningInventoryCutoverCard view={v} shopId={shopId} canApprove submitting={false} error={null} onApprove={onApprove} />,
  );
  return { ...utils, onApprove };
}

beforeEach(() => {
  window.localStorage.clear();
  jest.useFakeTimers();
  jest.setSystemTime(T0 + 2 * HOUR);
});
afterEach(() => jest.useRealTimers());

describe('UX-D01 confirmation is shown before acknowledgement and expiry', () => {
  it('renders success with an explicit dismiss control', () => {
    renderCard(view());
    expect(screen.getByText(SUCCESS)).toBeInTheDocument();
    expect(screen.getByRole('button', DISMISS)).toBeInTheDocument();
  });
});

describe('UX-D02/D03 explicit acknowledgement persists', () => {
  it('dismiss retires the confirmation and records a shop+milestone acknowledgement', () => {
    renderCard(view());
    fireEvent.click(screen.getByRole('button', DISMISS));
    expect(screen.queryByText(SUCCESS)).toBeNull();
    expect(window.localStorage.getItem(openingInventorySyncAckKey(7))).toBe(SYNCED_AT);
  });

  it('stays retired across remount (navigation / refresh / later login)', () => {
    const first = renderCard(view());
    fireEvent.click(screen.getByRole('button', DISMISS));
    first.unmount();
    renderCard(view());
    expect(screen.queryByText(SUCCESS)).toBeNull();
  });

  it('an acknowledgement of an older milestone does not hide a newer sync', () => {
    window.localStorage.setItem(openingInventorySyncAckKey(7), '2026-01-01T00:00:00.000Z');
    renderCard(view());
    expect(screen.getByText(SUCCESS)).toBeInTheDocument();
  });

  it('is tenant-isolated: shop 7 acknowledgement does not hide shop 8', () => {
    window.localStorage.setItem(openingInventorySyncAckKey(7), SYNCED_AT);
    renderCard(view(), 8);
    expect(screen.getByText(SUCCESS)).toBeInTheDocument();
  });
});

describe('UX-D02 24h expiry derives from the authoritative completion timestamp', () => {
  it('retires at completion + 24h on first render (not mount time)', () => {
    jest.setSystemTime(T0 + 24 * HOUR);
    renderCard(view());
    expect(screen.queryByText(SUCCESS)).toBeNull();
  });

  it('still visible just before expiry, and retires while mounted when 24h elapses', () => {
    jest.setSystemTime(T0 + 24 * HOUR - 1000);
    renderCard(view());
    expect(screen.getByText(SUCCESS)).toBeInTheDocument();
    act(() => { jest.advanceTimersByTime(1000); });
    expect(screen.queryByText(SUCCESS)).toBeNull();
  });

  it('falls back to cutover.completed_at when shopify_synced_at is absent', () => {
    jest.setSystemTime(T0 + 25 * HOUR);
    renderCard(view({ shopify_synced_at: null }));
    expect(screen.queryByText(SUCCESS)).toBeNull();
  });

  it('without any completion timestamp, never invents expiry: shown until acknowledged', () => {
    jest.setSystemTime(T0 + 999 * HOUR);
    renderCard(view({ shopify_synced_at: null, cutover: { status: 'complete', physical_truth_accepted: true, error_code: null, error_message: null, completed_at: null } }));
    expect(screen.getByText(SUCCESS)).toBeInTheDocument();
  });
});

describe('UX-D04/D05 actionable states and truth are unaffected', () => {
  it('failed sync stays visible even with an acknowledgement and past 24h', () => {
    window.localStorage.setItem(openingInventorySyncAckKey(7), SYNCED_AT);
    jest.setSystemTime(T0 + 48 * HOUR);
    renderCard(view({ shopify_synced_at: null, cutover: { status: 'failed', physical_truth_accepted: true, error_code: 'X', error_message: 'Shopify rejected the update.', completed_at: SYNCED_AT } }));
    expect(screen.getByRole('article', { name: 'Opening count' })).toHaveTextContent('Shopify sync failed');
    expect(screen.queryByText(SUCCESS)).toBeNull();
    expect(screen.queryByRole('button', DISMISS)).toBeNull();
  });

  it('pending (ready, not yet synced) stays visible and actionable', () => {
    window.localStorage.setItem(openingInventorySyncAckKey(7), SYNCED_AT);
    renderCard(view({ shopify_synced_at: null, cutover: null }));
    expect(screen.getByRole('button', { name: 'Review Shopify sync' })).toBeInTheDocument();
  });

  it('dismissal sends nothing back: no approval/sync callback fires', () => {
    const { onApprove } = renderCard(view());
    fireEvent.click(screen.getByRole('button', DISMISS));
    expect(onApprove).not.toHaveBeenCalled();
  });
});

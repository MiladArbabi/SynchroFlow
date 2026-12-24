// SF-SHIP-S6-PROBLEM-CENTER-INTEGRATION-001 — targeted regressions.
//
// Shipping exceptions are items of the ONE canonical Problem Center queue:
// queue membership, counters, stage/status filtering, selection, the existing
// resolution actions, and the verified shipping load-error + retry handling.
// Harness: the REAL module source; the host callbacks are the submission
// boundary (no transport in the module).
import React from 'react';
import { fireEvent, render, screen, waitFor, within, cleanup } from '@testing-library/react';
import ProblemCenterModuleFT2 from '../../../../modules/problem-center/src/ui/pages/ProblemCenterModuleFT2';
import type { ShippingProblem } from '../../../../modules/problem-center/src/ui/pages/problemCenterModel';

const CARRIER: ShippingProblem = {
  kind: 'carrier_attention', severity: 'warning',
  lasyncro_order_id: '11111111-1111-1111-1111-111111111111', external_order_id: '800001', external_order_name: '800001',
  since: new Date(Date.now() - 90 * 60_000).toISOString(),
  title: 'Shipment needs attention',
  message: 'Packages are awaiting carrier collection. Check the handover.',
  actions: ['handover'],
};

const UNCERTAIN: ShippingProblem = {
  kind: 'writeback_uncertain',
  lasyncro_order_id: '22222222-2222-2222-2222-222222222222', external_order_id: '800008', external_order_name: '800008',
  attempt_id: '33333333-3333-3333-3333-333333333333',
  since: new Date(Date.now() - 30 * 60_000).toISOString(),
  title: 'Shopify fulfillment outcome unknown',
  message: 'SynchroFlow told Shopify this order shipped but got no definite answer.',
  actions: ['reconcile', 'acknowledge'],
};

const PICK_TASK = {
  problem_task_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  lasyncro_variant_id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  exception_type: 'item_missing', source: 'pick' as const, quantity: 2,
  prob_label: null, problem_bin_location: null, status: 'open' as const,
  created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
  product_title: 'Wool Scarf', sku: 'SCARF-1',
};

function show(overrides: Record<string, unknown> = {}) {
  const props = {
    data: { tasks: [PICK_TASK], total_unresolved: 1 },
    isLoading: false,
    isError: false,
    onResolve: jest.fn().mockResolvedValue({}),
    onRefresh: jest.fn(),
    canResolve: true,
    shippingProblems: [CARRIER, UNCERTAIN],
    canResolveShipping: true,
    onResolveShipping: jest.fn().mockResolvedValue('Shopify has the fulfillment. Resolved.'),
    onOpenShipping: jest.fn(),
    onRetryShipping: jest.fn(),
    ...overrides,
  } as any;
  return { props, ...render(<ProblemCenterModuleFT2 {...props} />) };
}

const rows = () => screen.queryAllByRole('option');
const rowText = () => rows().map((r) => r.textContent ?? '');
const detail = () => screen.getByRole('region', { name: 'Exception detail' });
const selectRow = (text: string | RegExp) => {
  const row = rows().find((r) => (typeof text === 'string' ? r.textContent?.includes(text) : text.test(r.textContent ?? '')));
  if (!row) throw new Error(`no queue row matching ${text}`);
  fireEvent.click(row);
  return row;
};

afterEach(cleanup);

// ── Queue membership ───────────────────────────────────────────────────────
test('shipping exceptions are selectable items of the same queue, with no second list', () => {
  show();
  expect(rowText().some((t) => t.includes('Order 800001'))).toBe(true);
  expect(rowText().some((t) => t.includes('Order 800008'))).toBe(true);
  expect(rowText().some((t) => t.includes('Wool Scarf'))).toBe(true);
  // One queue only — the standalone shipping banner section is gone.
  expect(screen.queryByTestId('shipping-problems')).toBeNull();
  expect(screen.queryByTestId('shipping-problem')).toBeNull();
  expect(screen.getAllByRole('listbox')).toHaveLength(1);
  // Order-level shipping exceptions claim no unit count.
  const shippingRow = rows().find((r) => r.textContent?.includes('Order 800001'))!;
  expect(shippingRow.textContent).toContain('Shipping');
  expect(shippingRow.textContent).not.toMatch(/Qty/);
});

// ── Counters ───────────────────────────────────────────────────────────────
test('shipping exceptions are included in the applicable counters and the queue total', () => {
  show();
  // writeback_uncertain offers a decision; carrier_attention awaits action;
  // the Pick task offers Find replacement (decision).
  expect(screen.getByRole('button', { name: 'Needs decision: 2' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Awaiting action: 1' })).toBeInTheDocument();
  expect(screen.getByText('3 of 3 exceptions')).toBeInTheDocument();
});

// ── Filtering ──────────────────────────────────────────────────────────────
test('the Shipping stage chip narrows the queue to shipping exceptions only', () => {
  show();
  const stage = screen.getByRole('group', { name: 'Stage' });
  fireEvent.click(within(stage).getByRole('button', { name: 'Shipping' }));
  expect(rows()).toHaveLength(2);
  expect(rowText().some((t) => t.includes('Wool Scarf'))).toBe(false);
  expect(screen.getByText('2 of 3 exceptions')).toBeInTheDocument();
  // A non-shipping stage excludes them again.
  fireEvent.click(within(stage).getByRole('button', { name: 'Pick' }));
  expect(rowText().some((t) => t.includes('Order 800001'))).toBe(false);
  expect(rows()).toHaveLength(1);
});

test('status chips behave consistently and invent no shipping lifecycle state', () => {
  show();
  const status = screen.getByRole('group', { name: 'Status' });
  fireEvent.click(within(status).getByRole('button', { name: 'Awaiting action' }));
  expect(rowText()).toEqual([expect.stringContaining('Order 800001')]);
  fireEvent.click(within(status).getByRole('button', { name: 'Needs decision' }));
  expect(rowText().some((t) => t.includes('Order 800008'))).toBe(true);
  expect(rowText().some((t) => t.includes('Order 800001'))).toBe(false);
  // Shipping items never report themselves completed — they clear server-side.
  fireEvent.click(within(status).getByRole('button', { name: 'Completed' }));
  expect(rowText().some((t) => t.includes('Order 800'))).toBe(false);
});

test('search matches shipping order numbers; Assigned to me never claims a shipping assignment', () => {
  show();
  fireEvent.change(screen.getByLabelText('Search exceptions'), { target: { value: '800008' } });
  expect(rowText()).toEqual([expect.stringContaining('Order 800008')]);
  fireEvent.change(screen.getByLabelText('Search exceptions'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('switch', { name: /Assigned to me/i }));
  expect(rowText().some((t) => t.includes('Order 800'))).toBe(false);
});

// ── Selection + detail ─────────────────────────────────────────────────────
test('selecting a shipping exception shows its detail in the canonical right-hand panel', () => {
  show();
  selectRow('Order 800001');
  const d = detail();
  expect(within(d).getByRole('heading', { name: 'Order 800001' })).toBeInTheDocument();
  expect(d.textContent).toContain('Packages are awaiting carrier collection. Check the handover.');
  expect(d.textContent).toContain('Shipping');
  // No invented assignment state for an order-level shipping exception.
  expect(d.textContent).not.toContain('Unassigned');
  expect(d.textContent).not.toContain('Assigned to you');
});

test('contextual shipping key selects the existing exception detail', async () => {
  const consumed = jest.fn();
  show({ requestedKey: `shipping:carrier_attention:${CARRIER.lasyncro_order_id}`,
    onRequestedKeyConsumed: consumed });
  expect(await within(detail()).findByRole('heading', { name: 'Order 800001' })).toBeInTheDocument();
  expect(consumed).toHaveBeenCalledTimes(1);
});

test('shipping deep link waits for its own queue read before selecting', async () => {
  const consumed = jest.fn();
  const requestedKey = `shipping:carrier_attention:${CARRIER.lasyncro_order_id}`;
  const view = show({ requestedKey, shippingProblems: undefined, onRequestedKeyConsumed: consumed });
  expect(consumed).not.toHaveBeenCalled();
  view.rerender(<ProblemCenterModuleFT2 {...view.props} shippingProblems={[CARRIER, UNCERTAIN]} />);
  expect(await within(detail()).findByRole('heading', { name: 'Order 800001' })).toBeInTheDocument();
  expect(consumed).toHaveBeenCalledTimes(1);
});

// ── Resolution actions (existing contracts only) ───────────────────────────
test('handover navigates to the existing surface and submits nothing', () => {
  const { props } = show();
  selectRow('Order 800001');
  fireEvent.click(within(detail()).getByRole('button', { name: /Open Packed orders/ }));
  expect(props.onOpenShipping).toHaveBeenCalledWith('handover', CARRIER);
  expect(props.onResolveShipping).not.toHaveBeenCalled();
});

test('Check Shopify posts reconcile to the existing endpoint and reports the outcome', async () => {
  const { props } = show();
  selectRow('Order 800008');
  fireEvent.click(within(detail()).getByRole('button', { name: /Check Shopify/ }));
  await waitFor(() => expect(props.onResolveShipping).toHaveBeenCalledWith(UNCERTAIN, 'reconcile', ''));
  expect(await screen.findByTestId('pc-action-notice')).toHaveTextContent('Shopify has the fulfillment. Resolved.');
  expect(props.onRefresh).toHaveBeenCalled();
});

test('Acknowledge confirms and refuses to submit without what was confirmed in Shopify', async () => {
  const { props } = show({ onResolveShipping: jest.fn().mockResolvedValue('Acknowledged.') });
  selectRow('Order 800008');
  fireEvent.click(within(detail()).getByRole('button', { name: 'Acknowledge' }));

  const confirmGroup = screen.getByRole('group', { name: 'Confirm action' });
  const submit = within(confirmGroup).getByRole('button', { name: 'Acknowledge' });
  expect(submit).toBeDisabled();
  fireEvent.click(submit);
  expect(props.onResolveShipping).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('What you confirmed in Shopify'), { target: { value: 'Fulfilled manually' } });
  fireEvent.click(within(screen.getByRole('group', { name: 'Confirm action' })).getByRole('button', { name: 'Acknowledge' }));
  await waitFor(() => expect(props.onResolveShipping).toHaveBeenCalledWith(UNCERTAIN, 'acknowledge', 'Fulfilled manually'));
});

test('without shipping resolve authority no writeback decision is offered', () => {
  show({ canResolveShipping: false });
  selectRow('Order 800008');
  const d = detail();
  expect(within(d).queryByRole('button', { name: /Check Shopify/ })).toBeNull();
  expect(within(d).queryByRole('button', { name: 'Acknowledge' })).toBeNull();
});

// ── Load error + retry (preserved from the verified standalone behaviour) ───
test('a failed shipping read is never silent and retries', () => {
  const onRetryShipping = jest.fn();
  show({ shippingProblems: undefined, shippingIsError: true, onRetryShipping });
  const banner = screen.getByTestId('pc-shipping-error');
  expect(banner.textContent).toContain('Shipping problems could not be loaded');
  expect(banner.textContent).toMatch(/not proof that there are none/);
  fireEvent.click(within(banner).getByRole('button', { name: 'Try again' }));
  expect(onRetryShipping).toHaveBeenCalled();
  // The rest of the queue still works.
  expect(rowText().some((t) => t.includes('Wool Scarf'))).toBe(true);
});

test('a loaded, empty shipping list shows no error and no shipping rows', () => {
  show({ shippingProblems: [], shippingIsError: false });
  expect(screen.queryByTestId('pc-shipping-error')).toBeNull();
  expect(rowText().some((t) => t.includes('Order 800'))).toBe(false);
  expect(screen.getByText('1 of 1 exceptions')).toBeInTheDocument();
});

// D6 — the merchant's way through a stock review: count its bins from Problem Center, scan units that only their
// labels identify, and compare an unsent correction with Shopify. Real components; every side effect is injected.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ProblemCenterModuleFT2, { type ProblemTask } from '../../../../modules/problem-center/src/ui/pages/ProblemCenterModuleFT2';
import CountingSessionPage, { type CountingLine, type CountingTask } from '../../../../modules/wms/src/ui/pages/CountingSessionPage';
import RecountReviewPanel from '../../../../modules/wms/src/ui/components/RecountReviewPanel';
import { buildNowRows } from '../../../../apps/frontend/src/components/OpsConsole/opsConsoleModel';
import { alertDeepLink } from '../../../../apps/frontend/src/pages/alerts/alertDeepLink';

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
const refusal = (code: string) => Object.assign(new Error(code), { response: { status: 409, data: { code, error: `[RECOUNT] ${code}: x` } } });

describe('Problem Center: a stock review', () => {
  const review = (over: Partial<ProblemTask> = {}): ProblemTask => ({
    problem_task_id: 'a1a1a1a1-0000-4000-8000-000000000001', lasyncro_variant_id: 'v1', source: 'reconciliation',
    exception_type: 'fulfillment_after_stock_count', quantity: 1, prob_label: 'Shopify fulfillment event 3 requires review.', problem_bin_location: null, status: 'open',
    created_at: '2026-12-20T06:00:00.000Z', product_title: 'Blue mug', review_id: 'r1', review_bins: ['A-01', 'A-02'], ...over,
  });
  const show = (task: ProblemTask, over: Record<string, unknown> = {}) => {
    const props = {
      data: { tasks: [task], total_unresolved: 1 }, isLoading: false, isError: false, onResolve: jest.fn(),
      onRefresh: jest.fn().mockResolvedValue(undefined), canResolve: true, canDecideLoss: true, currentUserId: 7,
      onCountReview: jest.fn().mockResolvedValue(undefined), ...over,
    };
    render(<ProblemCenterModuleFT2 {...(props as any)} />);
    return props;
  };

  it('is settled by counting the bins it names, in one step', async () => {
    const props = show(review());
    expect(await screen.findByText('A-01, A-02. The finished count closes this problem.')).toBeInTheDocument();
    expect(screen.queryByText(/Shopify fulfillment event/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Count these bins' }));
    await waitFor(() => expect(props.onCountReview).toHaveBeenCalledWith('r1'));
    expect(props.onResolve).not.toHaveBeenCalled();
  });

  it('says when the count could not be started', async () => {
    show(review({ review_bins: ['A-01'] }), { onCountReview: jest.fn().mockRejectedValue(refusal('RECONCILIATION_COUNT_UNAVAILABLE')) });
    fireEvent.click(await screen.findByRole('button', { name: 'Count this bin' }));
    expect(await screen.findByText(/The count could not be started/)).toBeInTheDocument();
  });

  it.each([
    ['someone who may not start counts', review(), { onCountReview: undefined }, /An owner or admin decides/],
    ['a product recorded in no bin', review({ review_bins: null }), {}, /records this product in no bin/],
    ['an overfulfilled order', review({ exception_type: 'fulfillment_overfulfilled' }), {}, /No verified safe resolution/],
  ])('offers no count to %s, and says why', async (_name, task, over, why) => {
    show(task, over);
    expect(await screen.findByText(why)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Count th/ })).not.toBeInTheDocument();
  });
});

describe('finishing a count of units identified by their labels', () => {
  const task: CountingTask = {
    recount_task_id: '12345678-1234-4234-8234-123456789abc', label: 'CNT-D6', status: 'claimed', scope: 'location', blind: true,
    assigned_to: 9, claimed_by: 9, created_at: '2026-12-16T00:00:00Z', claimed_at: '2026-12-16T00:00:00Z',
    claim_generation: '32345678-1234-4234-8234-123456789abc', purpose: 'cycle_count', scope_location_code: 'PICK-01', line_count: 1, counted_count: 1,
  } as CountingTask;
  const line = (over: Partial<CountingLine> = {}): CountingLine => ({
    recount_line_id: '22345678-1234-4234-8234-123456789abc', lasyncro_variant_id: 'v1', location_code: 'PICK-01', counted_quantity: 1,
    count_method: 'bin_quantity', scan_count: null, counted_at: '2026-12-16T00:00:00Z', skip_reason: null, skipped_at: null,
    product_title: 'Blue mug', variant_title: null, sku: 'MUG', image_url: null, capture_required: true, ...over,
  });
  const count = (l: CountingLine) => {
    const props = {
      task, onComplete: jest.fn(), onFetchLines: jest.fn(async () => [l]), onFetchFindings: jest.fn().mockResolvedValue([]),
      onCreateFinding: jest.fn(), onClaimTask: jest.fn(), onResolveBarcode: jest.fn(), onRecordCount: jest.fn(), onSkipLine: jest.fn(),
      onCloseTask: jest.fn().mockResolvedValue(undefined), onSearchProducts: jest.fn().mockResolvedValue([]), onCreateOpeningLine: jest.fn(),
      onCompleteOpening: jest.fn(), onScanIdentity: jest.fn().mockResolvedValue({ scanned_units: 1 }),
      onSealIdentity: jest.fn(async () => { l.identity_sealed = true; }),
    };
    render(<CountingSessionPage {...(props as any)} />);
    return props;
  };
  const finish = async () => fireEvent.click(await screen.findByRole('button', { name: /^Finish/ }));

  it('asks for the units first, then sends the count', async () => {
    const props = count(line());
    await finish();
    const unit = await screen.findByRole('textbox', { name: 'Scan unit label' });
    expect(props.onCloseTask).not.toHaveBeenCalled();
    fireEvent.change(unit, { target: { value: 'LSU-1' } }); fireEvent.keyDown(unit, { key: 'Enter' });
    const done = screen.getByRole('button', { name: 'Finish unit scan' });
    await waitFor(() => expect(done).toBeEnabled());
    fireEvent.click(done);
    await waitFor(() => expect(props.onCloseTask).toHaveBeenCalledWith(task.recount_task_id));
    expect(props.onSealIdentity).toHaveBeenCalledWith(task.recount_task_id, line().recount_line_id, task.claim_generation);
    expect(props.onCompleteOpening).not.toHaveBeenCalled();
  });

  it('units that cannot be scanned do not stop the count; the owner decides', async () => {
    const props = count(line());
    await finish();
    fireEvent.click(await screen.findByRole('button', { name: "I can't scan these units" }));
    await waitFor(() => expect(props.onCloseTask).toHaveBeenCalledTimes(1));
    expect(props.onSealIdentity).not.toHaveBeenCalled();
  });

  it('control: an ordinary product is not asked for', async () => {
    const props = count(line({ capture_required: undefined }));
    await finish();
    await waitFor(() => expect(props.onCloseTask).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('textbox', { name: 'Scan unit label' })).not.toBeInTheDocument();
  });
});

describe('a correction that was not sent to Shopify', () => {
  const line = {
    recount_line_id: 'l1', lasyncro_variant_id: 'v1', location_code: 'A-01', product_title: 'Blue mug', variant_title: null, sku: 'MUG',
    image_url: null, expected_quantity: 10, window_delta: 0, expected_at_count: 10, counted_quantity: 9, variance: -1, contested: false,
    skip_reason: null, variance_reason: 'unknown', recount_of_line_id: null, superseded: false, requires_disposition: true,
    disposition: 'accepted', representation: null, correction_movement_id: 'm1',
    publication: { status: 'held_no_baseline', hold_reason: 'FULFILLMENT_REVIEW' }, shopify_check: true,
  };
  const open = (over: Record<string, unknown> = {}, status = 'committed') => {
    const props = {
      taskId: 't1', onFetchReview: jest.fn().mockResolvedValue({ task: { recount_task_id: 't1', status }, lines: [line] }),
      onReviewLine: jest.fn(), onCommit: jest.fn().mockResolvedValue({ corrections: 1, units: 1, publication: { pending: 0, held: 1 } }),
      onDone: jest.fn(), onCheckShopify: jest.fn(), ...over,
    };
    render(<RecountReviewPanel {...(props as any)} />);
    return props;
  };
  const answer = (shopify: number) => ({
    status: shopify === 9 ? 'matched' : 'different', shopify_quantity: shopify, expected_quantity: 9, adjustment: 9 - shopify, checked_at: '2026-12-23T10:00:00Z',
  });

  it('says what to change in Shopify, then closes when they agree', async () => {
    const onCheckShopify = jest.fn().mockResolvedValueOnce(answer(11)).mockResolvedValueOnce(answer(9));
    open({ onCheckShopify });
    fireEvent.click(await screen.findByRole('button', { name: 'Check Shopify quantity' }));
    expect(await screen.findByText(/On hand in Shopify: 11\. Expected: 9\. In Shopify, adjust On hand by −2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText(/They match\. Nothing more to do\./)).toBeInTheDocument();
    expect(onCheckShopify).toHaveBeenCalledWith('t1', 'l1');
    expect(screen.queryByRole('button', { name: /Check/ })).not.toBeInTheDocument();
    // A finished count offers no decision any more.
    expect(screen.queryByRole('button', { name: /Recount|Apply/ })).not.toBeInTheDocument();
  });

  it('withdraws an instruction that is no longer fresh', async () => {
    jest.useFakeTimers();
    try {
      open({ onCheckShopify: jest.fn().mockResolvedValue(answer(11)) });
      fireEvent.click(await screen.findByRole('button', { name: 'Check Shopify quantity' }));
      expect(await screen.findByText(/adjust On hand by −2/)).toBeInTheDocument();
      act(() => { jest.advanceTimersByTime(5 * 60_000); });
      expect(screen.queryByText(/adjust On hand/)).not.toBeInTheDocument();
      expect(screen.getByText('The last answer is out of date. Check again.')).toBeInTheDocument();
    } finally { jest.useRealTimers(); }
  });

  it('gives no quantity while something is in progress or the check failed', async () => {
    const onCheckShopify = jest.fn().mockResolvedValueOnce({ status: 'wait', reason: 'ORDER_NOT_SETTLED' })
      .mockRejectedValueOnce(refusal('SHOPIFY_CHECK_STOCK_CHANGED'));
    open({ onCheckShopify });
    fireEvent.click(await screen.findByRole('button', { name: 'Check Shopify quantity' }));
    expect(await screen.findByText(/An order placed before this count is not picked or fulfilled yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Stock changed while Shopify was being checked. Check again.')).toBeInTheDocument();
    expect(screen.queryByText(/On hand in Shopify/)).not.toBeInTheDocument();
  });

  it('is offered as soon as the correction is applied, without blaming the opening sync', async () => {
    const pending = { ...line, shopify_check: undefined, publication: null, correction_movement_id: null };
    const onFetchReview = jest.fn().mockResolvedValueOnce({ task: { recount_task_id: 't1', status: 'manual_review' }, lines: [pending] })
      .mockResolvedValue({ task: { recount_task_id: 't1', status: 'committed' }, lines: [line] });
    open({ onFetchReview });
    fireEvent.click(await screen.findByRole('button', { name: 'Apply corrections' }));
    expect(await screen.findByText('Corrections applied.')).toBeInTheDocument();
    expect(within(screen.getByTestId('shopify-check-l1')).getByRole('button', { name: 'Check Shopify quantity' })).toBeInTheDocument();
    expect(screen.queryByText(/opening inventory sync/)).not.toBeInTheDocument();
  });

  it('its alert is listed in the console and opens that count', () => {
    const alert = { id: 'a', alert_type: 'shopify_stock_check', alert_key: 'k', entity_type: 'inventory_recount_task', entity_id: 't1',
      severity: 'warning', title: 'Check a counted quantity in Shopify', acknowledged_at: null };
    expect(buildNowRows([alert as any], alertDeepLink).map((row) => row.action))
      .toEqual([{ kind: 'navigate', label: 'Check Shopify quantity', route: '/warehouse/operations?reviewCountId=t1' }]);
  });
});

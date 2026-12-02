// SF-SCAN-ACT-01 RC04-A I4 — owner/admin review and commit inside Reconcile
// Inventory (RecountReviewPanel). Every side effect is an injected callback.
//
// RC04-UI-R1: discrepancies show expected, counted and difference; superseded
//   lines are not offered for decision.
// RC04-UI-R2: disposition rules are visible — contested lines cannot be
//   applied, skipped lines cannot go to Problem Center, contested zero/zero
//   lines keep Recount.
// RC04-UI-R3: Apply stays disabled until every discrepancy has a decision.
// RC04-UI-R4: a refused commit highlights the affected lines in plain words.
// RC04-UI-R5: a lost commit response is resolved from the server, not retried.
// RC04-UI-R6: held publication is never presented as synchronized.
// RC04-UI-R7: one click sends one decision.
// RC04-UI-R8: 44px touch targets.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import RecountReviewPanel, {
  type RecountReviewLine,
  type RecountReviewPanelProps,
} from '../../../../modules/wms/src/ui/components/RecountReviewPanel';

const TASK = 'task-review';

function reviewLine(over: Partial<RecountReviewLine>): RecountReviewLine {
  return {
    recount_line_id: 'l1',
    lasyncro_variant_id: 'v1',
    location_code: 'A-1',
    product_title: 'Blue mug',
    variant_title: null,
    sku: 'SKU-1',
    image_url: null,
    expected_quantity: 10,
    window_delta: 0,
    expected_at_count: 10,
    counted_quantity: 8,
    variance: -2,
    count_method: 'bin_quantity',
    contested: false,
    window_state: 'clean',
    window_movement_count: 0,
    skip_reason: null,
    variance_reason: null,
    notes: null,
    recount_of_line_id: null,
    superseded: false,
    requires_disposition: true,
    disposition: null,
    escalation: null,
    representation: { class: 'quantity_managed', code: null },
    correction_movement_id: null,
    publication: null,
    ...over,
  };
}

function apiError(status: number, code: string, lines: { recount_line_id: string; code: string }[] = []) {
  return Object.assign(new Error(code), { response: { status, data: { error: `[RECOUNT] ${code}: x`, code, lines } } });
}

function props(lines: RecountReviewLine[], over: Partial<RecountReviewPanelProps> = {}): RecountReviewPanelProps {
  return {
    taskId: TASK,
    onFetchReview: jest.fn().mockResolvedValue({ task: { recount_task_id: TASK, status: 'manual_review' }, lines }),
    onReviewLine: jest.fn().mockResolvedValue(undefined),
    onCommit: jest.fn().mockResolvedValue({ corrections: 1, units: 2, publication: { pending: 1, held: 0 } }),
    onDone: jest.fn(),
    ...over,
  };
}

async function row(name: string) {
  return (await screen.findByTestId(`recount-review-line-${name}`)) as HTMLElement;
}

describe('RC04-UI-R1 — discrepancy facts', () => {
  it('shows expected, counted and difference, and hides superseded lines', async () => {
    render(<RecountReviewPanel {...props([
      reviewLine({}),
      reviewLine({ recount_line_id: 'old', superseded: true, requires_disposition: false, disposition: 'recounted' }),
    ])} />);
    const l1 = await row('l1');
    expect(within(l1).getByText('Expected 10')).toBeInTheDocument();
    expect(within(l1).getByText('Counted 8')).toBeInTheDocument();
    expect(within(l1).getByText('Difference −2')).toBeInTheDocument();
    expect(screen.queryByTestId('recount-review-line-old')).not.toBeInTheDocument();
  });
});

describe('RC04-UI-R2 — disposition rules', () => {
  it('contested: apply disabled with a reason, recount and Problem Center available', async () => {
    render(<RecountReviewPanel {...props([reviewLine({ contested: true })])} />);
    const l1 = await row('l1');
    expect(within(l1).getByRole('button', { name: 'Apply correction' })).toBeDisabled();
    expect(within(l1).getByText('Stock moved while this was counted. Recount it or send it to Problem Center.')).toBeInTheDocument();
    expect(within(l1).getByRole('button', { name: 'Recount' })).toBeEnabled();
    expect(within(l1).getByRole('button', { name: 'Send to Problem Center' })).toBeEnabled();
  });

  it('contested zero/zero keeps Recount and offers no fabricated investigation', async () => {
    render(<RecountReviewPanel {...props([reviewLine({ contested: true, variance: 0, counted_quantity: 0 })])} />);
    const l1 = await row('l1');
    expect(within(l1).getByRole('button', { name: 'Recount' })).toBeEnabled();
    expect(within(l1).getByRole('button', { name: 'Send to Problem Center' })).toBeDisabled();
  });

  it('skipped: Problem Center disabled, skip can be recorded with a reason', async () => {
    const p = props([reviewLine({ counted_quantity: null, variance: null, skip_reason: 'bin_inaccessible', representation: null })]);
    render(<RecountReviewPanel {...p} />);
    const l1 = await row('l1');
    expect(within(l1).getByRole('button', { name: 'Send to Problem Center' })).toBeDisabled();
    const record = within(l1).getByRole('button', { name: 'Record skip' });
    expect(record).toBeDisabled();
    fireEvent.change(within(l1).getByLabelText('Reason'), { target: { value: 'unknown' } });
    expect(record).toBeEnabled();
    fireEvent.click(record);
    await waitFor(() => expect(p.onReviewLine).toHaveBeenCalledWith(TASK, 'l1', { decision: 'accept', variance_reason: 'unknown' }));
  });

  it('labelled or unverified stock cannot be applied directly', async () => {
    render(<RecountReviewPanel {...props([reviewLine({ representation: { class: 'exact_labelled', code: 'RECOUNT_EXACT_UNIT_INVESTIGATION_REQUIRED' } })])} />);
    const l1 = await row('l1');
    expect(within(l1).getByRole('button', { name: 'Apply correction' })).toBeDisabled();
    expect(within(l1).getByText(/unit labels/)).toBeInTheDocument();
  });
});

describe('RC04-UI-R3 — Apply only when every discrepancy is decided', () => {
  it('enables Apply after the server reports a decision', async () => {
    const decided = reviewLine({ disposition: 'accepted', variance_reason: 'shrinkage' });
    const p = props([reviewLine({})], {
      onFetchReview: jest.fn()
        .mockResolvedValueOnce({ task: { recount_task_id: TASK, status: 'manual_review' }, lines: [reviewLine({})] })
        .mockResolvedValue({ task: { recount_task_id: TASK, status: 'manual_review' }, lines: [decided] }),
    });
    render(<RecountReviewPanel {...p} />);
    const l1 = await row('l1');
    expect(screen.getByRole('button', { name: 'Apply corrections' })).toBeDisabled();
    fireEvent.change(within(l1).getByLabelText('Reason'), { target: { value: 'shrinkage' } });
    fireEvent.click(within(l1).getByRole('button', { name: 'Apply correction' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply corrections' })).toBeEnabled());
    expect(p.onReviewLine).toHaveBeenCalledWith(TASK, 'l1', { decision: 'accept', variance_reason: 'shrinkage' });
  });
});

describe('RC04-UI-R4 — refused commit', () => {
  it('marks refused lines in plain words', async () => {
    const p = props([reviewLine({ disposition: 'accepted', variance_reason: 'shrinkage' })], {
      onCommit: jest.fn().mockRejectedValue(apiError(409, 'RECOUNT_COMMIT_REFUSED', [{ recount_line_id: 'l1', code: 'RECOUNT_CUSTODY_ACTIVE_PICK' }])),
    });
    render(<RecountReviewPanel {...p} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply corrections' }));
    const l1 = await row('l1');
    expect(await within(l1).findByText('Orders are reserved from this bin. Finish picking, then apply.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\[RECOUNT/);
  });
});

describe('RC04-UI-R5 — lost commit response', () => {
  it('reads the task back instead of retrying', async () => {
    const p = props([reviewLine({ disposition: 'accepted', variance_reason: 'shrinkage' })], {
      onCommit: jest.fn().mockRejectedValue(new Error('Network Error')),
    });
    (p.onFetchReview as jest.Mock)
      .mockResolvedValueOnce({ task: { recount_task_id: TASK, status: 'manual_review' }, lines: [reviewLine({ disposition: 'accepted', variance_reason: 'shrinkage' })] })
      .mockResolvedValue({ task: { recount_task_id: TASK, status: 'committed' }, lines: [reviewLine({ disposition: 'accepted', variance_reason: 'shrinkage', correction_movement_id: 'm1', publication: { status: 'pending', hold_reason: null } })] });
    render(<RecountReviewPanel {...p} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply corrections' }));
    expect(await screen.findByText('Corrections applied.')).toBeInTheDocument();
    expect(p.onCommit).toHaveBeenCalledTimes(1);
  });
});

describe('RC04-UI-R6 — publication honesty', () => {
  it('a held correction is described as not sent to Shopify', async () => {
    const p = props([reviewLine({ disposition: 'accepted', variance_reason: 'shrinkage' })], {
      onCommit: jest.fn().mockResolvedValue({ corrections: 1, units: 2, publication: { pending: 0, held: 1 } }),
    });
    render(<RecountReviewPanel {...p} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply corrections' }));
    expect(await screen.findByText(/not sent to Shopify/i)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/synced|synchronized|updated in Shopify/i);
  });
});

describe('RC04-UI-R7 — one click, one decision', () => {
  it('a double click sends one escalation', async () => {
    let release: () => void = () => {};
    const p = props([reviewLine({})], {
      onReviewLine: jest.fn().mockImplementation(() => new Promise<void>((r) => { release = r; })),
    });
    render(<RecountReviewPanel {...p} />);
    const l1 = await row('l1');
    const send = within(l1).getByRole('button', { name: 'Send to Problem Center' });
    fireEvent.click(send);
    fireEvent.click(send);
    release();
    await waitFor(() => expect(p.onReviewLine).toHaveBeenCalledTimes(1));
  });
});

describe('RC04-UI-R8 — 44px touch targets', () => {
  it('line actions have a 44px minimum height', async () => {
    render(<RecountReviewPanel {...props([reviewLine({})])} />);
    const l1 = await row('l1');
    expect(getComputedStyle(within(l1).getByRole('button', { name: 'Recount' })).minHeight).toBe('44px');
  });
});


describe('RC04 recount replacement remains unresolved', () => {
  const replacement = () => reviewLine({
    recount_line_id: 'replacement', recount_of_line_id: 'l1',
    counted_quantity: null, variance: null, count_method: null,
    window_delta: null, expected_at_count: null,
    requires_disposition: false, disposition: null, representation: null,
  });

  it('rereads Recount and keeps the replacement pending rather than matched or decided', async () => {
    const p = props([reviewLine({})], {
      onFetchReview: jest.fn()
        .mockResolvedValueOnce({ task: { recount_task_id: TASK, status: 'manual_review' }, lines: [reviewLine({})] })
        .mockResolvedValue({ task: { recount_task_id: TASK, status: 'counting' }, lines: [
          reviewLine({ superseded: true, disposition: 'recounted', requires_disposition: false }), replacement(),
        ] }),
    });
    render(<RecountReviewPanel {...p} />);
    fireEvent.click(within(await row('l1')).getByRole('button', { name: 'Recount' }));
    const pending = await row('replacement');
    expect(within(pending).getByText('Count not yet recorded.')).toBeInTheDocument();
    expect(within(pending).queryByText('Matched.')).not.toBeInTheDocument();
    expect(within(pending).queryByText('Skipped: Not counted')).not.toBeInTheDocument();
    expect(screen.queryByText('Every item is decided.')).not.toBeInTheDocument();
    expect(screen.queryByTestId('recount-review-line-l1')).not.toBeInTheDocument();
    const apply = screen.getByRole('button', { name: 'Apply corrections' });
    expect(apply).toBeDisabled();
    fireEvent.click(apply);
    expect(p.onCommit).not.toHaveBeenCalled();
    expect(p.onReviewLine).toHaveBeenCalledWith(TASK, 'l1', { decision: 'recount' });
    fireEvent.click(screen.getByRole('button', { name: 'Continue counting' }));
    expect(p.onDone).toHaveBeenCalledTimes(1);
  });

  it('an unresolved line blocks Apply even if task phase or disposition flags are inconsistent', async () => {
    const p = props([replacement()]);
    render(<RecountReviewPanel {...p} />);
    expect(within(await row('replacement')).getByText('Count not yet recorded.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply corrections' })).toBeDisabled();
    expect(screen.queryByText('Every item is decided.')).not.toBeInTheDocument();
  });

  it('counting task phase blocks commit even when every displayed observation is resolved', async () => {
    const p = props([reviewLine({ disposition: 'accepted', variance_reason: 'count_error' })], {
      onFetchReview: jest.fn().mockResolvedValue({ task: { recount_task_id: TASK, status: 'counting' }, lines: [reviewLine({ disposition: 'accepted', variance_reason: 'count_error' })] }),
    });
    render(<RecountReviewPanel {...p} />);
    await row('l1');
    const apply = screen.getByRole('button', { name: 'Apply corrections' });
    expect(apply).toBeDisabled();
    fireEvent.click(apply);
    expect(p.onCommit).not.toHaveBeenCalled();
  });

  it('an explicitly counted zero is still a matched observation', async () => {
    render(<RecountReviewPanel {...props([reviewLine({ expected_quantity: 0, expected_at_count: 0, counted_quantity: 0, variance: 0, requires_disposition: false })])} />);
    const counted = await row('l1');
    expect(within(counted).getByText('Counted 0')).toBeInTheDocument();
    expect(within(counted).getByText('Matched.')).toBeInTheDocument();
    expect(within(counted).queryByText('Count not yet recorded.')).not.toBeInTheDocument();
  });
});

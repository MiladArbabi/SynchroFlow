import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import RecountReviewPanel from '../../../../modules/wms/src/ui/components/RecountReviewPanel';

const line = {
  recount_line_id: 'l1', lasyncro_variant_id: 'v1', location_code: 'A-1', product_title: 'Mug',
  variant_title: null, sku: 'MUG', image_url: null, expected_quantity: 0, expected_at_count: 0,
  counted_quantity: 0, variance: 0, contested: false, skip_reason: null, requires_disposition: false,
  disposition: null, superseded: false, representation: null,
};
const review = {
  task: { recount_task_id: 't1', status: 'manual_review', opening_correction: true },
  lines: [line],
  findings: [{ recount_finding_id: 'f1', finding_type: 'unexpected_item', quantity: 2,
    notes: 'behind the box', product_title: 'Lamp', variant_title: null, sku: 'LMP' }],
};

describe('GH1372-REC-10 correction review screen', () => {
  it('offers only Count again, explains why, and shows findings', async () => {
    const onReviewLine = jest.fn().mockResolvedValue(undefined);
    render(<RecountReviewPanel taskId="t1" onFetchReview={jest.fn().mockResolvedValue(review) as any}
      onReviewLine={onReviewLine} onCommit={jest.fn()} onDone={jest.fn()} />);

    expect(await screen.findByText('This correction wasn’t applied. Count this bin again.')).toBeInTheDocument();
    expect(screen.getByText('Counted 0')).toBeInTheDocument();
    expect(screen.getByText(/behind the box/)).toBeInTheDocument();
    expect(screen.queryByText(/Expected|Difference|Matched/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Count again']);

    fireEvent.click(screen.getByRole('button', { name: 'Count again' }));
    await waitFor(() => expect(onReviewLine).toHaveBeenCalledWith('t1', 'l1', { decision: 'recount' }));
  });
});

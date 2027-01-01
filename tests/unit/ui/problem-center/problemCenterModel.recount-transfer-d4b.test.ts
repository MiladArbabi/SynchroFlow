/** D4-B review: a recount transfer is its own state, never a completed resolution. */
import { taskToItem, STATE_LABEL } from '../../../../modules/problem-center/src/ui/pages/problemCenterModel';

const base = {
  problem_task_id: '00000000-0000-4000-8000-000000000001', quantity: 1, source: 'pick', exception_type: 'short_pick',
  created_at: '2026-12-01T00:00:00Z', product_title: 'Gadget', sku: 'G-1',
};
const item = (patch: Record<string, unknown>) => taskToItem({ ...base, ...patch } as any, { canResolve: true });
const transferred = (count: string | null) => item({
  status: 'resolved', resolution_action: 'transfer_to_recount', resolved_at: '2026-12-02T00:00:00Z',
  transfer_count_status: count,
});

describe('Problem Center recount transfer presentation', () => {
  it.each(['dispatched', 'counting', 'manual_review', null])('is awaiting the count (%s), not completed', (count) => {
    const it_ = transferred(count);
    expect({ state: it_.state, bucket: it_.bucket, label: STATE_LABEL[it_.state] })
      .toEqual({ state: 'transferred', bucket: 'awaiting', label: 'Transferred to count' });
    expect(it_.next).toBe('Waiting on the count');
    expect(it_.actions).toEqual([]);
  });

  it('is completed only once the count is committed', () => {
    const it_ = transferred('committed');
    expect({ state: it_.state, bucket: it_.bucket, next: it_.next })
      .toEqual({ state: 'resolved', bucket: 'resolved', next: 'Closed by count' });
  });

  it('keeps investigating and resolved distinct from a transfer', () => {
    expect(item({ status: 'investigating' }).state).toBe('investigating');
    expect(item({ status: 'resolved', resolution_action: 'discard' })).toMatchObject({ state: 'resolved', next: 'Discarded' });
  });
});

// D4-B — one source exception is one Problem Center listing; every obligation keeps its own identity and actions.
import { buildQueue, type ProblemTask } from '../../../../modules/problem-center/src/ui/pages/problemCenterModel';

const unit = (id: string, over: Partial<ProblemTask> = {}): ProblemTask => ({
  problem_task_id: id, status: 'open', source: 'receive', exception_type: 'defect', quantity: 1,
  lasyncro_variant_id: 'variant-1', lasyncro_unit_id: `LSU-${id}`, created_at: '2026-12-28T10:00:00Z',
  product_title: 'Mug', source_exception_key: 'exception-1', receive_job_status: 'closed', unit_status: 'held',
  receive_custody_verified: true, ...over,
} as ProblemTask);
const queue = (tasks: ProblemTask[]) => buildQueue(tasks, [], [], { canResolve: true, canDecideLoss: true });

describe('D4-B shared source exception', () => {
  it('lists the units of one exception once, each with its own identity and actions', () => {
    const [item, ...rest] = queue([unit('a'), unit('b')]);
    expect(rest).toHaveLength(0);
    expect(item.qty).toBe(2);
    expect(item.members?.map((m) => m.task!.lasyncro_unit_id)).toEqual(['LSU-a', 'LSU-b']);
    expect(item.members?.every((m) => m.actions.length > 0)).toBe(true);
    expect(item.searchText).toContain('lsu-b');
  });

  it('keeps distinct and unlinked incidents separate', () => {
    expect(queue([
      unit('a'), unit('b', { source_exception_key: 'exception-2' }),
      unit('c', { source_exception_key: null }), unit('d', { source_exception_key: null }),
    ])).toHaveLength(4);
  });

  it('stays open while one obligation is open and moves to History only when all are settled', () => {
    const closed = { status: 'resolved' as const, resolution_action: 'write_off' };
    const [partial] = queue([unit('a', closed), unit('b')]);
    expect(partial.bucket).not.toBe('resolved');
    expect(partial.qty).toBe(1);
    expect(partial.members).toHaveLength(2);
    const [done, ...rest] = queue([unit('a', closed), unit('b', closed)]);
    expect(rest).toHaveLength(0);
    expect(done.bucket).toBe('resolved');
  });
});

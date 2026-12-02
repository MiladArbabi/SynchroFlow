// SF-PACK-PROBLEM-CENTER-UNIFICATION-001 (S2) — unified queue model.
import {
  buildQueue, cycleToItem, filterAndSort, lineName, type PackCycle, type ProblemTask,
} from '../../../../modules/problem-center/src/ui/pages/problemCenterModel';

const opts = { canResolve: true, currentUserId: 7, recoverySync: null };
const task = (id: string, over: Partial<ProblemTask> = {}): ProblemTask => ({
  problem_task_id: id, lasyncro_variant_id: 'v-1', exception_type: 'packaging_defect', source: 'pack', quantity: 1,
  prob_label: null, problem_bin_location: 'CERT-PB-74314e', status: 'open', created_at: '2026-11-30T19:51:43Z',
  variant_title: 'Default Title', sku: 'CWB-002', ...over,
});
/** Scenario 3 as projected (read-only acceptance evidence). */
const S3: PackCycle = {
  exception_cycle_id: '0c90838a-0aaf-4c8f-b93f-6eb238250b45', lasyncro_order_id: 'a89bbac4-f22b-4586-85da-c569320abb2e',
  external_order_id: '1796064603427162586', pick_batch_id: 'cd2ebfc5-ec2c-479f-93c0-6e93b1ffa040',
  raised_at: '2026-11-30T19:51:43.453892+00:00', cancelled: false,
  claimed_problem_task_ids: ['e1e704c4-37b2-4fce-9e17-5be86759e986'],
  outbound_registrations: [{ registration_id: '326d40ac-3ba5-4cbc-8d20-9490dbb7e1a9', lasyncro_unit_id: 'LSU-992d44a0',
    problem_bin_location: 'CERT-PB-74314e', lasyncro_line_item_id: '74fa6f26-b5a6-4b56-acc8-b97db1ba4d6d' }],
  recount_candidates: [],
  lines: [{ lasyncro_line_item_id: '74fa6f26-b5a6-4b56-acc8-b97db1ba4d6d', exception_type: 'packaging_defect',
    product_title: 'SF-PICK-ASSIGN-01 line', variant_title: 'Default Title', sku: 'CWB-002', quantity: 2,
    source_exception_ids: ['fd93288c-d78f-4522-8caf-dfc772fad320'], problem_task_ids: ['e1e704c4-37b2-4fce-9e17-5be86759e986'],
    defect_units: ['LSU-992d44a0'], replacement_required: 1, replacement_acquired: 1 }],
};
const OWNED = task('e1e704c4-37b2-4fce-9e17-5be86759e986');
const UNRELATED = task('85656e11-3b38-4e33-b049-ee497a818d13', { source: 'pick', exception_type: 'short_pick', quantity: 2 });

describe('one queue entry per active cycle; dedup only by claimed identity', () => {
  it('Scenario 3: the claimed task folds into ONE Pack entry; the unrelated Pick task stays', () => {
    const q = buildQueue([OWNED, UNRELATED], [S3], [], opts);
    expect(q.map((i) => i.key)).toEqual([`pack-cycle:${S3.exception_cycle_id}`, `task:${UNRELATED.problem_task_id}`]);
    const it = q[0];
    expect(it).toMatchObject({ kind: 'pack_cycle', stage: 'pack', stageLabel: 'Pack', state: 'pack_blocked', bucket: 'decision',
      name: 'SF-PICK-ASSIGN-01 line', sku: 'CWB-002', type: 'Damaged packaging', location: 'CERT-PB-74314e', qty: 1,
      next: 'Next: check the item’s condition' });
    expect(it.actions).toEqual([]); // never generic mutation actions for a cycle
  });

  it('a task is never hidden by source or type alone (same variant, same source, not claimed)', () => {
    const lookalike = task('aaaaaaaa-0000-4000-8000-000000000001');
    expect(buildQueue([OWNED, lookalike], [S3], [], opts).map((i) => i.key)).toContain(`task:${lookalike.problem_task_id}`);
  });

  it('completed history: a claimed task that is already resolved still shows as a normal row', () => {
    const resolved = { ...OWNED, status: 'resolved' as const, resolution_action: 'pack_atomic_resolution', resolved_at: '2026-12-01T00:00:00Z' };
    const q = buildQueue([resolved], [S3], [], opts);
    expect(q.map((i) => i.key)).toContain(`task:${OWNED.problem_task_id}`);
    expect(q.find((i) => i.kind === 'task')!.bucket).toBe('resolved');
  });

  it('role visibility: without cycle data (no Problem Center access) every task remains', () => {
    expect(buildQueue([OWNED, UNRELATED], [], [], { ...opts, canResolve: false }).map((i) => i.kind)).toEqual(['task', 'task']);
  });

  it('a local receipt (Confirm succeeded) no longer claims, and shows as Completed', () => {
    const q = buildQueue([OWNED], [{ ...S3, resolved_locally: true }], [], opts);
    expect(q[0]).toMatchObject({ state: 'resolved', bucket: 'resolved', next: 'Resolved · back in the Pack queue' });
    expect(q.some((i) => i.key === `task:${OWNED.problem_task_id}`)).toBe(true);
  });
});

describe('D1 — product naming', () => {
  it('catalog title shown; "Default Title" suppressed; a meaningful variant kept; SKU kept', () => {
    const named = { ...S3, lines: [{ ...S3.lines[0], product_title: 'Canvas Weekender Bag' }] };
    expect(cycleToItem(named)).toMatchObject({ name: 'Canvas Weekender Bag', sku: 'CWB-002' });
    expect(lineName({ product_title: 'Canvas Weekender Bag', variant_title: 'Olive', sku: 'CWB-003' })).toBe('Canvas Weekender Bag — Olive');
    expect(lineName({ product_title: null, variant_title: null, sku: 'CWB-002' })).toBe('CWB-002');
  });
});

describe('multiple products, cancelled recovery, search, filters, counters', () => {
  const multi: PackCycle = { ...S3, exception_cycle_id: 'c2', outbound_registrations: [], claimed_problem_task_ids: [],
    lines: [
      { ...S3.lines[0], lasyncro_line_item_id: 'l1', exception_type: 'short_pick', product_title: 'Kettle', variant_title: 'Copper',
        sku: 'K-1', defect_units: [], replacement_required: 2, replacement_acquired: 0 },
      { ...S3.lines[0], lasyncro_line_item_id: 'l2', exception_type: 'product_defect', product_title: 'Mug', sku: 'M-1',
        defect_units: ['LSU-1'], replacement_required: 1, replacement_acquired: 0 },
    ] };
  it('one entry for several products, meaningful variant, combined quantity', () => {
    const it = cycleToItem(multi);
    expect(it).toMatchObject({ name: 'Kettle — Copper +1 more', type: 'Several problems', qty: 3, next: 'Next: find the item or a replacement' });
    expect(lineName({ product_title: 'Mug', variant_title: 'Default Title', sku: 'M-1' })).toBe('Mug');
  });
  it('cancelled order is its own state', () => {
    expect(cycleToItem({ ...S3, cancelled: true })).toMatchObject({ state: 'order_cancelled', bucket: 'decision',
      next: 'Next: recover the set-aside item' });
  });
  it('search finds the cycle by order number, SKU, LSU and bin; stage filter Pack', () => {
    const q = buildQueue([OWNED, UNRELATED], [S3], [], opts);
    for (const term of ['1796064603427162586', 'cwb-002', 'lsu-992d44a0', 'cert-pb-74314e']) {
      expect(filterAndSort(q, { q: term, stage: 'all', status: 'open', mine: false }).map((i) => i.kind)).toContain('pack_cycle');
    }
    expect(filterAndSort(q, { q: '', stage: 'pack', status: 'open', mine: false }).map((i) => i.key))
      .toEqual([`pack-cycle:${S3.exception_cycle_id}`, ...(UNRELATED.source === 'pack' ? [`task:${UNRELATED.problem_task_id}`] : [])]);
    expect(filterAndSort(q, { q: '', stage: 'pick', status: 'open', mine: false }).map((i) => i.key)).toEqual([`task:${UNRELATED.problem_task_id}`]);
  });
  it('counters count a cycle once (not once per claimed task)', () => {
    const q = buildQueue([OWNED, OWNED, UNRELATED], [S3], [], opts);
    expect(q.filter((i) => i.bucket === 'decision' && i.stage === 'pack')).toHaveLength(1);
  });
});

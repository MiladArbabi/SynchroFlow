import {
  describeCorrectionFailures,
  startOpeningCorrections,
  type SupplementTask,
} from '../../../../apps/frontend/src/pages/ft2-pages/startOpeningCorrections';

const ME = 9;
const task = (code: string, over: Partial<SupplementTask> = {}): SupplementTask => ({
  recount_task_id: `task-${code}`, location_code: code, status: 'dispatched',
  assigned_to: ME, claimed_by: null, replayed: false, ...over,
});
const refusal = (error: string) => ({ response: { data: { code: 'X', error } } });

describe('GH1372-CONSOLIDATION multi-bin orchestration', () => {
  it('creates every selected bin for the current user and enters the first directly', async () => {
    const create = jest.fn(async (code: string) => task(code));
    const out = await startOpeningCorrections({ locationCodes: ['A-1', 'A-2', 'A-1'], currentUserId: ME, create });
    expect(create.mock.calls).toEqual([['A-1', ME], ['A-2', ME]]); // deduped, assigned to me
    expect(out.failures).toEqual([]);
    expect(out.enter).toEqual({ firstTaskId: 'task-A-1', locationCodes: ['A-1', 'A-2'] });
  });

  it('partial failure enters nothing, names the bin with the typed message, and a retry replays safely', async () => {
    const create = jest.fn()
      .mockResolvedValueOnce(task('A-1'))
      .mockRejectedValueOnce(refusal('The opening inventory sync is in progress.'));
    const first = await startOpeningCorrections({ locationCodes: ['A-1', 'A-2'], currentUserId: ME, create });
    expect(first.enter).toBeNull();
    expect(first.failures).toEqual([{ locationCode: 'A-2', kind: 'refused', message: 'The opening inventory sync is in progress.' }]);
    expect(describeCorrectionFailures(first, 2)).toMatch(/1 of 2 bins are ready.*A-2: The opening inventory sync/);

    // Retry: the server replays A-1's existing task (same id) and creates A-2.
    create.mockReset()
      .mockResolvedValueOnce(task('A-1', { replayed: true }))
      .mockResolvedValueOnce(task('A-2'));
    const retry = await startOpeningCorrections({ locationCodes: ['A-1', 'A-2'], currentUserId: ME, create });
    expect(retry.started.map((t) => t.recount_task_id)).toEqual(['task-A-1', 'task-A-2']);
    expect(retry.enter?.firstTaskId).toBe('task-A-1');
  });

  it('a lost response is reported as unconfirmed, never as success, and never abandons silently', async () => {
    const create = jest.fn().mockRejectedValue(new Error('Network Error'));
    const out = await startOpeningCorrections({ locationCodes: ['A-1'], currentUserId: ME, create });
    expect(out.enter).toBeNull();
    expect(out.failures[0]).toMatchObject({ locationCode: 'A-1', kind: 'unconfirmed' });
  });

  it.each([
    ['assigned to another operator', { assigned_to: 4 }],
    ['claimed by another operator', { claimed_by: 4, status: 'claimed' }],
  ])('an existing correction %s is an explicit ownership conflict and is never reassigned', async (_l, over) => {
    const create = jest.fn(async (code: string) => task(code, { replayed: true, ...over }));
    const out = await startOpeningCorrections({ locationCodes: ['A-1', 'A-2'], currentUserId: ME, create });
    expect(out.enter).toBeNull();
    expect(out.failures.map((f) => [f.locationCode, f.kind])).toEqual([['A-1', 'ownership'], ['A-2', 'ownership']]);
    expect(create).toHaveBeenCalledTimes(2); // only the idempotent create; no reassignment call exists
  });

  it('a correction already claimed by me resumes; one awaiting review is surfaced', async () => {
    const mine = await startOpeningCorrections({
      locationCodes: ['A-1'], currentUserId: ME,
      create: async (c) => task(c, { status: 'counting', claimed_by: ME, replayed: true }),
    });
    expect(mine.enter?.firstTaskId).toBe('task-A-1');
    const review = await startOpeningCorrections({
      locationCodes: ['A-1'], currentUserId: ME,
      create: async (c) => task(c, { status: 'manual_review', replayed: true }),
    });
    expect(review.enter).toBeNull();
    expect(review.failures[0]).toMatchObject({ kind: 'review' });
  });

  it('without an identified user nothing is created', async () => {
    const create = jest.fn();
    const out = await startOpeningCorrections({ locationCodes: ['A-1'], currentUserId: null, create });
    expect(create).not.toHaveBeenCalled();
    expect(out.enter).toBeNull();
  });
});

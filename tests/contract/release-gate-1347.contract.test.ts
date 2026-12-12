// Exact-SHA production gate: development, scheduled and targeted evidence
// cannot replace an owner-requested comprehensive certification.
const { evaluate, GENERAL_JOB, CERTIFICATION_JOB, CUTOVER_JOB, CUTOVER_STEP } = require('../../scripts/ci/release-gate.js');
const SHA = 'a'.repeat(40);
const DEPLOYED = 'd'.repeat(40);
const ok = (name: string) => ({ name, conclusion: 'success' });
const job = (name: string, steps = ['Run'], conclusion = 'success') => ({ name, conclusion, steps: steps.map(ok) });
const certified = () => [job(GENERAL_JOB, ['Checkout', 'Run SMB merchant stress regressions']),
  job(CERTIFICATION_JOB), job('Comprehensive UI and contract verification'), job(CUTOVER_JOB, [CUTOVER_STEP])];
const run = (id: number, extra: any = {}) => ({
  id, head_sha: SHA, head_branch: 'main', event: 'workflow_dispatch', status: 'completed', conclusion: 'success', ...extra,
});
function harness({ runs, jobs, cutoverRequired = false, ancestor = true }: {
  runs: any[]; jobs: Record<number, any[]>; cutoverRequired?: boolean; ancestor?: boolean;
}) {
  const api = {
    async workflowRuns(workflow: string, filters: any) {
      if (workflow === 'fly-deploy.yml') return [{ head_sha: DEPLOYED, conclusion: 'success' }];
      return runs.filter((r) => !filters.head_sha || r.head_sha === filters.head_sha);
    },
    async runJobs(id: number) { return jobs[id] ?? []; },
  };
  return evaluate({ api, git: { isAncestor: () => ancestor }, classify: () => cutoverRequired, sha: SHA });
}

describe('exact-SHA release certification', () => {
  it('accepts a fully successful owner-requested certification on main', async () => {
    expect((await harness({ runs: [run(1)], jobs: { 1: certified() } })).ok).toBe(true);
  });

  it.each([
    ['main push', run(2, { event: 'push' }), certified()],
    ['scheduled sweep', run(3, { event: 'schedule' }), certified()],
    ['targeted-only dispatch', run(4), [job('Targeted PostgreSQL regressions (development only)')]],
    ['general-only dispatch', run(5), [job(GENERAL_JOB)]],
    ['missing full job', run(6), [job(CERTIFICATION_JOB)]],
    ['missing UI evidence', run(15), certified().filter((entry) => entry.name !== 'Comprehensive UI and contract verification')],
    ['missing exact cutover evidence', run(16), certified().filter((entry) => entry.name !== CUTOVER_JOB)],
    ['failed certification', run(7), [job(GENERAL_JOB), job(CERTIFICATION_JOB, ['Run'], 'failure')]],
    ['cancelled certification', run(8, { conclusion: 'cancelled' }), [job(GENERAL_JOB), job(CERTIFICATION_JOB, ['Run'], 'cancelled')]],
    ['missing certification steps', run(9), [job(GENERAL_JOB), job(CERTIFICATION_JOB, [])]],
    ['skipped full step', run(10), [{ ...job(GENERAL_JOB), steps: [ok('Run'), { name: 'Migration', conclusion: 'skipped' }] }, job(CERTIFICATION_JOB)]],
    ['pull request', run(11, { event: 'pull_request' }), certified()],
    ['other branch', run(12, { head_branch: 'feat/x' }), certified()],
    ['wrong SHA', run(13, { head_sha: 'b'.repeat(40) }), certified()],
    ['in progress', run(14, { status: 'in_progress' }), certified()],
  ])('refuses %s', async (_, candidate, jobs) => {
    const result = await harness({ runs: [candidate], jobs: { [candidate.id]: jobs } });
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toContain('REFUSE');
  });

  it('refuses targeted cutover evidence and accepts only independent cutover verification', async () => {
    expect((await harness({ cutoverRequired: true, runs: [run(20)], jobs: {
      20: [...certified().filter((entry) => entry.name !== CUTOVER_JOB),
        job('Targeted PostgreSQL regressions (development only)', [CUTOVER_STEP])],
    } })).ok).toBe(false);
    expect((await harness({ cutoverRequired: true, runs: [run(21)], jobs: {
      21: certified(),
    } })).ok).toBe(true);
    expect((await harness({ cutoverRequired: true, runs: [run(23)], jobs: {
      23: [...certified().filter((entry) => entry.name !== CUTOVER_JOB), { ...job(CUTOVER_JOB, [CUTOVER_STEP]),
        steps: [ok(CUTOVER_STEP), { name: 'Apply migrations', conclusion: 'skipped' }] }],
    } })).ok).toBe(false);
  });

  it('fails closed when the last deployment is not an ancestor', async () => {
    const result = await harness({ runs: [run(22)], jobs: { 22: certified() }, ancestor: false });
    expect(result.ok).toBe(false);
  });

  it('does not reuse an older certification after a newer mandatory failure on the same SHA', async () => {
    const result = await harness({ runs: [run(41), run(40)], jobs: {
      41: [job(GENERAL_JOB), job(CERTIFICATION_JOB, ['Require complete exact-run verification'], 'failure')],
      40: certified(),
    } });
    expect(result.ok).toBe(false);
  });

  it('treats a newer failed comprehensive sweep as unresolved evidence', async () => {
    const result = await harness({ runs: [run(46, { event: 'schedule' }), run(45)], jobs: {
      46: [job('Comprehensive UI and contract verification', ['Run frontend regressions'], 'failure')],
      45: certified(),
    } });
    expect(result.ok).toBe(false);
  });

  it('treats a newer partial mandatory job as unresolved evidence', async () => {
    const result = await harness({ runs: [run(48, { event: 'schedule' }), run(47)], jobs: {
      48: [{ ...job(GENERAL_JOB), steps: [ok('Run'), { name: 'Migration', conclusion: 'skipped' }] }],
      47: certified(),
    } });
    expect(result.ok).toBe(false);
  });

  it('does not reuse an older cutover pass after a newer failed cutover on the same SHA', async () => {
    const result = await harness({ cutoverRequired: true, runs: [run(43), run(42)], jobs: {
      43: [job(CUTOVER_JOB, [CUTOVER_STEP], 'failure')],
      42: certified(),
    } });
    expect(result.ok).toBe(false);
  });

  it('requires exact certification cutover evidence rather than ancestor substitution', async () => {
    const ancestor = 'c'.repeat(40);
    const runs = [run(30), run(31, { head_sha: ancestor })];
    const jobs: Record<number, any[]> = {
      30: certified().filter((entry) => entry.name !== CUTOVER_JOB),
      31: [job(CUTOVER_JOB, [CUTOVER_STEP])],
    };
    const api = {
      async workflowRuns(workflow: string, filters: any) {
        if (workflow === 'fly-deploy.yml') return [{ head_sha: DEPLOYED, conclusion: 'success' }];
        return runs.filter((candidate) => !filters.head_sha || candidate.head_sha === filters.head_sha);
      },
      async runJobs(id: number) { return jobs[id] ?? []; },
    };
    const modes: string[] = [];
    const result = await evaluate({ api, git: { isAncestor: () => true }, sha: SHA,
      classify: (_base: string, _head: string, mode: string) => {
        modes.push(mode);
        return true;
      } });
    expect(result.ok).toBe(false);
    expect(modes).toEqual([]);
  });
});

// GH-1347 (SF-CI-EFFICIENCY-001) — release-gate evidence guard.
//
// The targeted regression mode added under GH-1347 must never authorize a
// deployment. These cases drive the real scripts/ci/release-gate.js evaluate()
// with the job/step shapes GitHub returns (jobs?filter=latest: one entry per
// job, carrying the run's latest attempt) and assert that only a complete,
// successful rls-security job on main for the exact SHA is general evidence,
// and that cutover evidence still comes only from the independent cutover job.
const { evaluate, GENERAL_JOB, CUTOVER_JOB, CUTOVER_STEP } = require('../../scripts/ci/release-gate.js');

const SHA = 'a'.repeat(40);
const DEPLOYED = 'd'.repeat(40);
const ok = (name: string) => ({ name, conclusion: 'success' });
const rlsSteps = ['Checkout', 'Apply migrations and release assertions', 'Run SMB merchant stress regressions'];
const job = (name: string, steps: string[], conclusion = 'success') =>
  ({ name, conclusion, steps: steps.map(ok) });
const run = (id: number, extra: any = {}) => ({
  id, head_sha: SHA, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', ...extra,
});

function harness({ runs, jobs, cutoverRequired = false }: { runs: any[]; jobs: Record<number, any[]>; cutoverRequired?: boolean }) {
  const api = {
    async workflowRuns(workflow: string, filters: any) {
      if (workflow === 'fly-deploy.yml') return [{ head_sha: DEPLOYED, conclusion: 'success' }];
      return runs.filter((r) => !filters.head_sha || r.head_sha === filters.head_sha);
    },
    async runJobs(id: number) { return jobs[id] ?? []; },
  };
  const git = { isAncestor: () => true };
  const classify = () => cutoverRequired;
  return evaluate({ api, git, classify, sha: SHA });
}

describe('release gate refuses everything except complete certification', () => {
  it('accepts a complete rls-security job from a main push for the exact SHA', async () => {
    const result = await harness({ runs: [run(1)], jobs: { 1: [job(GENERAL_JOB, rlsSteps)] } });
    expect(result.ok).toBe(true);
  });

  it.each([
    ['a targeted dispatch (rls-security skipped, targeted job green)', run(2, { event: 'workflow_dispatch' }), [
      { name: GENERAL_JOB, conclusion: 'skipped', steps: [] },
      job('Targeted PostgreSQL regressions', ['Checkout', 'Run targeted regressions']),
    ]],
    ['a run whose only green job is the targeted job', run(3, { event: 'workflow_dispatch' }), [
      job('Targeted PostgreSQL regressions', ['Checkout', 'Run targeted regressions']),
    ]],
    ['a cutover-only dispatch', run(4, { event: 'workflow_dispatch' }), [
      { name: GENERAL_JOB, conclusion: 'skipped', steps: [] }, job(CUTOVER_JOB, [CUTOVER_STEP]),
    ]],
    ['an rls-security job with a skipped mandatory step', run(5), [
      { name: GENERAL_JOB, conclusion: 'success', steps: [...rlsSteps.map(ok), { name: 'Run S4-2 held-unit safety regressions', conclusion: 'skipped' }] },
    ]],
    ['a cancelled rls-security job (superseded)', run(6, { conclusion: 'cancelled' }), [job(GENERAL_JOB, rlsSteps, 'cancelled')]],
    ['a failed rls-security job', run(7, { conclusion: 'failure' }), [job(GENERAL_JOB, rlsSteps, 'failure')]],
    ['an rls-security job with no steps', run(8), [{ name: GENERAL_JOB, conclusion: 'success', steps: [] }]],
    ['a pull-request run', run(9, { event: 'pull_request' }), [job(GENERAL_JOB, rlsSteps)]],
    ['a run on another branch', run(10, { head_branch: 'feat/x' }), [job(GENERAL_JOB, rlsSteps)]],
    ['an in-progress run', run(11, { status: 'in_progress' }), [job(GENERAL_JOB, rlsSteps)]],
    ['a run for a different SHA', run(12, { head_sha: 'b'.repeat(40) }), [job(GENERAL_JOB, rlsSteps)]],
  ])('refuses %s', async (_, r, jobs) => {
    const result = await harness({ runs: [r], jobs: { [r.id]: jobs } });
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toMatch(/REFUSE no fully successful rls-security job on main/);
  });

  it('does not accept a targeted job that ran the cutover suites as cutover evidence', async () => {
    const result = await harness({
      cutoverRequired: true,
      runs: [run(20)],
      jobs: { 20: [job(GENERAL_JOB, rlsSteps), job('Targeted PostgreSQL regressions', ['Run targeted regressions'])] },
    });
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toMatch(/REFUSE no successful cutover verification/);
  });

  it('accepts cutover evidence only from the independent cutover job and step', async () => {
    const result = await harness({
      cutoverRequired: true,
      runs: [run(21)],
      jobs: { 21: [job(GENERAL_JOB, rlsSteps), job(CUTOVER_JOB, [CUTOVER_STEP])] },
    });
    expect(result.ok).toBe(true);
  });
});

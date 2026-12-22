// Exact-SHA production gate: development, scheduled and targeted evidence
// cannot replace an owner-requested comprehensive certification.
const gateModule = require('../../scripts/ci/release-gate.js');
const { evaluate, GENERAL_JOB, CERTIFICATION_JOB, CUTOVER_JOB, CUTOVER_STEP } = gateModule;
const GROUP_JOBS = Object.keys(require('../../scripts/ci/db-regression-targets.json').regressionGroups ?? {});
const UI_JOB = 'Comprehensive UI and contract verification';
const DEVELOPMENT_JOB = 'Development verification gate';
// Every job of ci-security.yml: GitHub lists each one in every attempt, skipped or not.
const SECURITY_JOBS = ['Classify development impact', ...GROUP_JOBS, 'cutover-scope', CUTOVER_JOB,
  'Targeted PostgreSQL regressions (development only)', DEVELOPMENT_JOB, UI_JOB, CERTIFICATION_JOB, 'Weekly sweep measurement'];
const skipped = (name: string) => ({ name, conclusion: 'skipped', run_attempt: 1, steps: [] as any[] });
const listed = (jobs: any[]) => [...jobs, ...SECURITY_JOBS.filter((name) => !jobs.some((entry) => entry.name === name)).map(skipped)];
const mainPush = () => listed([job('Classify development impact'), job('cutover-scope'), job(DEVELOPMENT_JOB)]);
const failedConclusion = (jobs: any[]) => jobs.some((entry) => !['success', 'skipped'].includes(entry.conclusion)) ? 'failure' : 'success';
const SHA = 'a'.repeat(40);
const DEPLOYED = 'd'.repeat(40);
const ok = (name: string) => ({ name, conclusion: 'success' });
const job = (name: string, steps = ['Run'], conclusion = 'success') => ({ name, conclusion, run_attempt: 1, steps: steps.map(ok) });
const certified = () => [job(GENERAL_JOB, ['Checkout', 'Run SMB merchant stress regressions']),
  ...GROUP_JOBS.filter((name) => name !== GENERAL_JOB).map((name) => job(name)),
  job(CERTIFICATION_JOB), job(UI_JOB), job(CUTOVER_JOB, [CUTOVER_STEP]),
  job('Classify development impact'), job('cutover-scope'),
  ...SECURITY_JOBS.slice(-5).filter((name) => ![UI_JOB, CERTIFICATION_JOB].includes(name)).map(skipped)];
const run = (id: number, extra: any = {}) => ({
  id, head_sha: SHA, head_branch: 'main', event: 'workflow_dispatch', status: 'completed', run_attempt: 1, path: '.github/workflows/ci-security.yml', ...extra,
});
// Every main push also runs the UI workflow. It is present and green by default,
// so a refusal is never explained by its absence unless the case removes it.
const UI_PUSH = run(990, { event: 'push', path: '.github/workflows/ci-ui-modules.yml', conclusion: 'success' });
const UI_PUSH_JOBS = [job('validate-modules', ['Require selected UI verification'])];
function harness({ runs, jobs: securityJobs, cutoverRequired = false, ancestor = true, logs = {}, annotations = {}, uiRuns = [UI_PUSH], attempts = {} }: {
  runs: any[]; jobs: Record<number, any[]>; cutoverRequired?: boolean; ancestor?: boolean;
  logs?: Record<number, string>; annotations?: Record<number, any[]>; uiRuns?: any[];
  attempts?: Record<string, any>;
}) {
  const jobs: Record<number, any[]> = { [UI_PUSH.id]: UI_PUSH_JOBS, ...securityJobs };
  // GitHub's own result for an attempt, unless the case states another one.
  const conclusion = (id: number, attempt: number) => failedConclusion((jobs[id] ?? []).filter((entry) => entry.run_attempt === attempt));
  const complete = (list: any[]) => list.map((r) => ({ conclusion: conclusion(r.id, r.run_attempt), ...r }));
  const api = {
    async workflowRuns(workflow: string, filters: any) {
      if (workflow === 'fly-deploy.yml') return [{ head_sha: DEPLOYED, conclusion: 'success' }];
      return complete(workflow === 'ci-ui-modules.yml' ? uiRuns : runs)
        .filter((r) => !filters.head_sha || r.head_sha === filters.head_sha);
    },
    async runJobs(id: number) { return jobs[id] ?? []; },
    async attempt(id: number, attempt: number) {
      return { status: 'completed', conclusion: conclusion(id, attempt), ...attempts[`${id}/${attempt}`] };
    },
    async jobLog(id: number) { if (!(id in logs)) throw new Error('GitHub API 410'); return logs[id]; },
    async jobAnnotations(id: number) { return annotations[id] ?? []; },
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
    // The job list is complete and GitHub reports success, so only the skipped
    // or missing steps of the job itself can refuse this run.
    const newer = (name: string, steps: any[]) => harness({ runs: [run(48, { event: 'schedule' }), run(47)], jobs: {
      48: listed([{ ...job(name), steps }]), 47: certified(),
    } });
    for (const name of [...GROUP_JOBS, CERTIFICATION_JOB, UI_JOB, CUTOVER_JOB, DEVELOPMENT_JOB, 'Targeted PostgreSQL regressions (development only)']) {
      expect([name, (await newer(name, [ok('Run')])).ok]).toEqual([name, true]);
      for (const steps of [[ok('Run'), { name: 'Migration', conclusion: 'skipped' }], []]) {
        const result = await newer(name, steps);
        expect([name, result.ok]).toEqual([name, false]);
        expect(result.lines.join('\n')).toContain(`REASON run=48 attempt=1 job=${name} is partial`);
      }
    }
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
      [UI_PUSH.id]: UI_PUSH_JOBS,
    };
    const api = {
      async workflowRuns(workflow: string, filters: any) {
        if (workflow === 'fly-deploy.yml') return [{ head_sha: DEPLOYED, conclusion: 'success' }];
        if (workflow === 'ci-ui-modules.yml') return [UI_PUSH];
        return runs.map((candidate) => ({ conclusion: 'success', ...candidate }))
          .filter((candidate) => !filters.head_sha || candidate.head_sha === filters.head_sha);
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

// Milestone A: every registered regression group is mandatory evidence.
describe('regression group evidence', () => {
  it('requires every group the registry declares', () => {
    expect(GROUP_JOBS).toHaveLength(4);
    expect(gateModule.GROUP_JOBS).toEqual(GROUP_JOBS);
  });

  it.each(['missing', 'failure', 'cancelled', 'skipped', 'partial', 'without steps'])('refuses certification when any group is %s', async (state) => {
    for (const group of ['rls-security', 'regression-receiving', 'regression-floor-execution', 'regression-fulfilment']) {
      const jobs = [...certified().filter((entry) => entry.name !== group), ...(state === 'missing' ? [] : [{
        ...job(group), conclusion: ['partial', 'without steps'].includes(state) ? 'success' : state,
        steps: state === 'partial' ? [ok('Run'), { name: 'Migration', conclusion: 'skipped' }]
          : state === 'without steps' || state === 'skipped' ? [] : [{ name: 'Run', conclusion: state }] }])];
      const result = await harness({ runs: [run(50)], jobs: { 50: jobs } });
      expect([group, result.ok]).toEqual([group, false]);
    }
  });
});

// A retry never launders a failure: every attempt and every main run of the SHA
// is evidence, and only a demonstrated environment failure is retryable.
describe('retry eligibility and complete attempt history', () => {
  const START = '2026-12-22T10:00:00Z', END = '2026-12-22T10:01:00Z';
  const NOT_STARTED = 'The job was not started because recent account payments have failed or your spending limit needs to be increased.';
  const line = (text: string, at = '2026-12-22T10:00:30.0000000Z') => `${at} ${text}`;
  const later = (attempt: number) => certified().map((entry) => ({ ...entry, run_attempt: attempt }));
  // A group job stopped at `failed`; certification then reports the missing group.
  const failedAttempt = (id: number, failed: string, { extra = [] as any[], conclusion = 'failure' } = {}) => [
    { ...job('regression-receiving'), id, conclusion, steps: [
      { ...ok('Set up job'), started_at: START, completed_at: START },
      { name: failed, conclusion, started_at: START, completed_at: END },
      { name: 'Apply migrations and release assertions', conclusion: 'skipped' }, ...extra, ok('Complete job')] },
    ...certified().filter((entry) => !['regression-receiving', CERTIFICATION_JOB].includes(entry.name)),
    { ...job(CERTIFICATION_JOB), id: id + 1, conclusion: 'failure', steps: [
      { name: 'Require complete exact-run verification', conclusion: 'failure' }, ok('Measure CI execution')] },
  ];
  const retried = (attempt1: any[], logs: Record<number, string> = {}, annotations: Record<number, any[]> = {}) =>
    harness({ runs: [run(60, { run_attempt: 2 })], jobs: { 60: [...attempt1, ...later(2)] }, logs, annotations });
  const npmReset = [line('npm error code ECONNRESET'), line('npm error network aborted'), line('##[error]Process completed with exit code 1.')].join('\n');

  it.each([
    ['regression assertion', 'Run fresh-install release path'],
    ['migration', 'Apply migrations and release assertions'],
    ['build', 'Build security boundary'],
    ['network isolation control', 'Block external egress for database work'],
  ])('refuses a green rerun after a %s failure, even when its log mentions a network error', async (_, name) => {
    const result = await retried(failedAttempt(600, name), { 600: npmReset });
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toMatch(/REFUSE[\s\S]*attempt=1[\s\S]*regression-receiving/);
  });

  it('refuses a green new dispatch after an older failed run on the same SHA', async () => {
    const result = await harness({ runs: [run(62), run(61)], jobs: {
      62: certified(), 61: failedAttempt(610, 'Run fresh-install release path') } });
    expect(result.ok).toBe(false);
    // Clean runs in between do not end the search: the whole SHA history counts.
    const between = await harness({ runs: [run(64), run(63, { event: 'push' }), run(62), run(61)], jobs: { 64: certified(),
      63: mainPush(), 62: certified(), 61: failedAttempt(610, 'Run fresh-install release path') } });
    expect(between.ok).toBe(false);
  });

  it('accepts a retry after a demonstrated dependency-download failure and records it', async () => {
    const result = await retried(failedAttempt(600, 'Install dependencies'), { 600: npmReset });
    expect(result.ok).toBe(true);
    expect(result.lines.join('\n')).toMatch(/RECOVERED run=60 attempt=1 job=regression-receiving .*ECONNRESET/);
  });

  it('accepts a new dispatch after a demonstrated environment failure', async () => {
    const result = await harness({ runs: [run(62), run(61)], logs: { 610: npmReset }, jobs: {
      62: certified(), 61: failedAttempt(610, 'Install dependencies') } });
    expect(result.ok).toBe(true);
    expect(result.lines.join('\n')).toContain('RECOVERED run=61');
  });

  it.each([
    ['container registry outage', 'Initialize containers', 'Error response from daemon: Get "https://registry-1.docker.io/v2/": net/http: TLS handshake timeout'],
    ['source checkout outage', 'Checkout', "fatal: unable to access 'https://github.com/o/r/': The requested URL returned error: 503"],
    ['toolchain download outage', 'Setup Node.js', '##[error]connect ETIMEDOUT 104.20.22.46:443'],
  ])('accepts a retry after a demonstrated %s', async (_, name, message) => {
    const result = await retried(failedAttempt(600, name), { 600: `${line(message)}\n${line('##[error]connect ETIMEDOUT')}` });
    expect(result.ok).toBe(true);
  });

  it('tolerates only the cleanup that cannot run without a checkout', async () => {
    const cleanup = { name: 'Restore runner network', conclusion: 'failure' };
    const log = `${line("fatal: unable to access 'https://github.com/o/r/': Could not resolve host: github.com")}\n${line('##[error]exit code 128')}`;
    expect((await retried(failedAttempt(600, 'Checkout', { extra: [cleanup] }), { 600: log })).ok).toBe(true);
    expect((await retried(failedAttempt(600, 'Install dependencies', { extra: [cleanup] }), { 600: npmReset })).ok).toBe(false);
  });

  it.each([
    ['a step name without log evidence', line('##[error]Process completed with exit code 1.')],
    ['a dependency error that is not environmental', [line('npm error code EUSAGE'), line('##[error]exit 1')].join('\n')],
    ['mixed environmental and other dependency errors', [line('npm error code ECONNRESET'), line('npm error code EUSAGE'), line('##[error]exit 1')].join('\n')],
    ['network text logged outside the failed step', [line('npm error code ECONNRESET', '2026-12-22T09:59:00.0Z'), line('##[error]exit 1')].join('\n')],
    ['an empty log', ''],
  ])('refuses %s', async (_, log) => {
    expect((await retried(failedAttempt(600, 'Install dependencies'), { 600: log })).ok).toBe(false);
  });

  it('refuses when the failed attempt log is no longer available', async () => {
    expect((await retried(failedAttempt(600, 'Install dependencies'))).ok).toBe(false);
  });

  it.each(['cancelled', 'timed_out'])('refuses an ambiguous %s attempt', async (conclusion) => {
    expect((await retried(failedAttempt(600, 'Install dependencies', { conclusion }), { 600: npmReset })).ok).toBe(false);
  });

  it('refuses when any later step ran after the environment failure', async () => {
    const attempt = failedAttempt(600, 'Install dependencies', { extra: [ok('Run fresh-install release path')] });
    expect((await retried(attempt, { 600: npmReset })).ok).toBe(false);
  });

  // GitHub purges step detail from old jobs, so "no steps" alone proves nothing.
  it('accepts a job that never started only on the platform annotation', async () => {
    const attempt = failedAttempt(600, 'Install dependencies').map((entry: any) => entry.id === 600 ? { ...entry, steps: [] } : entry);
    const annotated = (...messages: string[]) => ({ 600: messages.map((message) => ({ annotation_level: 'failure', message })) });
    expect((await retried(attempt, {}, annotated(NOT_STARTED))).ok).toBe(true);
    expect((await retried(attempt)).ok).toBe(false);
    expect((await retried(attempt, {}, annotated('Process completed with exit code 2.'))).ok).toBe(false);
    expect((await retried(attempt, {}, annotated(NOT_STARTED, 'Process completed with exit code 2.'))).ok).toBe(false);
  });

  it('refuses a verdict failure that no failed job explains', async () => {
    const attempt = certified().map((entry) => entry.name === CERTIFICATION_JOB ? { ...entry, id: 601, conclusion: 'failure',
      steps: [{ name: 'Require complete exact-run verification', conclusion: 'failure' }] } : entry);
    expect((await retried(attempt)).ok).toBe(false);
  });

  it('refuses incomplete attempt history', async () => {
    const jobs = { 60: later(2) };
    expect((await harness({ runs: [run(60, { run_attempt: 2 })], jobs })).ok).toBe(false);
    expect((await harness({ runs: [run(60, { run_attempt: undefined, conclusion: 'success' })], jobs: { 60: certified() } })).ok).toBe(false);
    expect((await harness({ runs: [run(60)], jobs: { 60: [...certified(), ...later(2)] } })).ok).toBe(false);
  });

  it('judges a failure carried into a later attempt once, from its original evidence', async () => {
    const attempt1 = failedAttempt(600, 'Install dependencies');
    const carried = { ...attempt1[0], id: 700, run_attempt: 2 };
    const attempt2 = [carried, ...attempt1.slice(1).map((entry: any) => ({ ...entry, id: 701, run_attempt: 2 }))];
    const stamp = (jobs: any[]) => jobs.map((entry) => entry.name === 'regression-receiving' && entry.run_attempt < 3
      ? { ...entry, started_at: START } : entry);
    const result = await harness({ runs: [run(60, { run_attempt: 3 })], logs: { 600: npmReset },
      jobs: { 60: stamp([...attempt1, ...attempt2, ...later(3)]) } });
    expect(result.ok).toBe(true);
    expect(result.lines.filter((entry: string) => entry.startsWith('RECOVERED'))).toHaveLength(1);
  });

  it('refuses the current run from its own earlier attempts and passes a first attempt without evidence calls', async () => {
    const { attemptHistory } = gateModule;
    const api = (jobs: any[], logs: Record<number, string> = {}) => ({ runJobs: jest.fn(async () => jobs),
      run: async () => ({ id: 60, path: '.github/workflows/ci-security.yml', run_attempt: 2, status: 'in_progress' }),
      attempt: async (_: number, attempt: number) => ({ status: 'completed',
        conclusion: failedConclusion(jobs.filter((entry) => entry.run_attempt === attempt)) }),
      jobLog: async (id: number) => logs[id] ?? '', jobAnnotations: async () => [] });
    const first = api([]);
    expect((await attemptHistory({ api: first, runId: 60, attempt: 1 })).ok).toBe(true);
    expect(first.runJobs).not.toHaveBeenCalled();
    // The current attempt is still running: only earlier attempts are judged.
    const current = { ...job('impact-scope'), run_attempt: 2, conclusion: null };
    const judge = (name: string) => attemptHistory({ runId: 60, attempt: 2,
      api: api([...failedAttempt(600, name), current], { 600: npmReset }) });
    expect((await judge('Install dependencies')).ok).toBe(true);
    expect((await judge('Run fresh-install release path')).ok).toBe(false);
    expect((await attemptHistory({ api: first, runId: 60, attempt: NaN })).ok).toBe(false);
  });
});

describe('GitHub evidence is read completely', () => {
  const { githubApi } = gateModule;
  const pages = (key: string, total: number, size = 100) => jest.fn(async (url: string) => {
    const page = Number(new URL(url).searchParams.get('page') || 1);
    const count = Math.max(0, Math.min(size, total - (page - 1) * size));
    return { ok: true, json: async () => ({ total_count: total, [key]: Array.from({ length: count }, (_, i) => ({ id: (page - 1) * size + i })) }) } as any;
  });

  it('reads every attempt and every page of jobs and exact-SHA runs', async () => {
    const jobs = pages('jobs', 130);
    expect(await githubApi('o/r', 't', jobs).runJobs(1)).toHaveLength(130);
    expect(jobs.mock.calls.every(([url]) => url.includes('filter=all'))).toBe(true);
    expect(await githubApi('o/r', 't', pages('workflow_runs', 101)).workflowRuns('ci-security.yml', { head_sha: SHA })).toHaveLength(101);
  });

  it('fails when GitHub returns fewer records than it reports', async () => {
    const truncated = jest.fn(async () => ({ ok: true, json: async () => ({ total_count: 5, jobs: [] }) } as any));
    await expect(githubApi('o/r', 't', truncated).runJobs(1)).rejects.toThrow('truncated');
  });
});

// REVIEW-01 F1: the main push also verifies UI and contracts in its own workflow.
// Its failure is a failure of the SHA, whatever certification later reports.
describe('main UI push history', () => {
  const uiJob = (name = 'Run frontend regressions', conclusion = 'failure', attempt = 1) => ({ id: 900 + attempt, name: 'validate-modules',
    conclusion, run_attempt: attempt, steps: [{ name, conclusion, started_at: '2026-12-22T10:00:00Z', completed_at: '2026-12-22T10:01:00Z' }] });
  const uiRun = (extra: any = {}) => run(90, { event: 'push', path: '.github/workflows/ci-ui-modules.yml', ...extra });
  const release = (uiRuns: any[], uiJobs: any[], extra: any = {}) =>
    harness({ runs: [run(1)], jobs: { 1: certified(), 90: uiJobs }, uiRuns, ...extra });
  const RESET = ['npm error code ECONNRESET', '##[error]Process completed with exit code 1.']
    .map((text) => `2026-12-22T10:00:30.0Z ${text}`).join('\n');

  it('accepts a certified SHA whose main UI push succeeded', async () => {
    const result = await release([uiRun()], [uiJob('Require selected UI verification', 'success')]);
    expect(result.ok).toBe(true);
    expect(result.lines.join('\n')).toContain('UI_PUSH_HISTORY=PASS runs=1');
  });

  it.each([
    ['failed', [uiRun()], [uiJob()]],
    ['failed and was rerun green', [uiRun({ run_attempt: 2 })], [uiJob(), uiJob('Run frontend regressions', 'success', 2)]],
    ['was cancelled', [uiRun()], [uiJob('Run frontend regressions', 'cancelled')]],
    ['is still running', [uiRun({ status: 'in_progress', conclusion: null })], []],
    ['has no job record', [uiRun({ conclusion: 'failure' })], []],
  ])('refuses certification when the main UI push %s', async (_, uiRuns, uiJobs) => {
    const result = await release(uiRuns, uiJobs);
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toMatch(/REFUSE[\s\S]*run=90/);
  });

  // REVIEW-01 D1: every main push runs the UI workflow, so absence is missing evidence.
  it.each([
    ['no UI run exists', []],
    ['only a diagnostic dispatch exists', [uiRun({ event: 'workflow_dispatch' })]],
    ['only a pull request run exists', [uiRun({ event: 'pull_request' })]],
    ['only another branch was pushed', [uiRun({ head_branch: 'feat/x' })]],
    ['only another commit was pushed', [uiRun({ head_sha: 'b'.repeat(40) })]],
  ])('refuses certification when %s', async (_, uiRuns) => {
    const result = await release(uiRuns, [uiJob('Require selected UI verification', 'success')]);
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toContain(`REASON no main push run of ci-ui-modules.yml for ${SHA}`);
    expect(result.lines.join('\n')).not.toContain('UI_PUSH_HISTORY=PASS');
  });

  it('names an unfinished main UI push as unresolved', async () => {
    const result = await release([uiRun({ status: 'queued', conclusion: null })], [uiJob()]);
    expect(result.lines.join('\n')).toContain('REASON run=90 is unresolved (queued)');
  });

  it('accepts and records a demonstrated environment failure of the main UI push', async () => {
    const result = await release([uiRun()], [uiJob('Install deps')], { logs: { 901: RESET } });
    expect(result.ok).toBe(true);
    expect(result.lines.join('\n')).toContain('RECOVERED run=90');
  });

  it('ignores diagnostic dispatches, pull requests and other branches', async () => {
    for (const extra of [{ event: 'workflow_dispatch' }, { event: 'pull_request' }, { head_branch: 'feat/x' }]) {
      const result = await release([UI_PUSH, uiRun(extra)], [uiJob()]);
      expect([extra, result.ok]).toEqual([extra, true]);
      expect(result.lines.join('\n')).toContain('UI_PUSH_HISTORY=PASS runs=1');
    }
  });
});

// REVIEW-01 F2: the job list is checked against GitHub's own results.
describe('attempt and run conclusions', () => {
  it('pins the job inventory to the workflows', () => {
    const load = (name: string) => require('js-yaml').load(require('node:fs').readFileSync(
      require('node:path').resolve(__dirname, '../../.github/workflows', name), 'utf8'));
    for (const file of ['ci-security.yml', 'ci-ui-modules.yml']) {
      const names = Object.entries<any>(load(file).jobs).map(([key, entry]) => entry.name ?? key).sort();
      expect([file, [...(gateModule.WORKFLOW_JOBS?.[`.github/workflows/${file}`] ?? [])].sort()]).toEqual([file, names]);
    }
  });

  it.each(['failure', 'cancelled', 'timed_out', 'startup_failure', 'action_required', 'neutral', 'stale', null])(
    'refuses a certification run that GitHub concluded %s although every listed job is green', async (conclusion) => {
      const result = await harness({ runs: [run(1, { conclusion })], jobs: { 1: certified() } });
      expect(result.ok).toBe(false);
      expect(result.lines.join('\n')).toMatch(/run=1 attempt=1 concluded/);
    });

  // Shape of run 42671582132: two failed attempts, only green or skipped jobs, no cutover-scope record.
  it('refuses the real run whose failed job has no record', async () => {
    const { runHistory } = gateModule;
    const jobs = [1, 2].flatMap((attempt) => [{ ...job(GENERAL_JOB), run_attempt: attempt }, { ...skipped(CUTOVER_JOB), run_attempt: attempt }]);
    const api = { runJobs: async () => jobs, attempt: async () => ({ status: 'completed', conclusion: 'failure' }) };
    const history = await runHistory(api, { id: 42671582132, run_attempt: 2, status: 'completed', conclusion: 'failure',
      path: '.github/workflows/ci-security.yml' });
    expect(history).toMatchObject({ ok: false, clean: false });
  });

  it('refuses any attempt that does not list every job of its workflow exactly once', async () => {
    for (const name of SECURITY_JOBS) {
      const missing = await harness({ runs: [run(1)], jobs: { 1: certified().filter((entry) => entry.name !== name) } });
      expect([name, missing.ok]).toEqual([name, false]);
    }
    const repeated = await harness({ runs: [run(1)], jobs: { 1: [...certified(), job(GENERAL_JOB)] } });
    expect(repeated.ok).toBe(false);
  });

  it('refuses a run whose workflow has no known job inventory', async () => {
    for (const path of [undefined, '.github/workflows/other.yml']) {
      const result = await harness({ runs: [run(1, { path })], jobs: { 1: certified() } });
      expect(result.lines.join('\n')).toContain('belongs to an unknown workflow');
    }
  });

  it('judges the conclusion of every earlier attempt', async () => {
    const later = certified().map((entry) => ({ ...entry, run_attempt: 2 }));
    const retried = (attempt: any) => harness({ runs: [run(60, { run_attempt: 2 })],
      jobs: { 60: [...certified(), ...later] }, attempts: { '60/1': attempt } });
    expect((await retried({ conclusion: 'success' })).ok).toBe(true);
    for (const conclusion of ['failure', 'cancelled', 'timed_out', 'startup_failure', null]) {
      expect([conclusion, (await retried({ conclusion })).ok]).toEqual([conclusion, false]);
    }
    expect((await retried({ conclusion: 'success', status: 'in_progress' })).ok).toBe(false);
  });

  it('refuses a run reported successful while a job failed', async () => {
    const jobs = listed([job('Classify development impact'), { ...job(DEVELOPMENT_JOB), conclusion: 'failure' }]);
    expect((await harness({ runs: [run(2), run(1, { event: 'push', conclusion: 'success' })], jobs: { 2: certified(), 1: jobs } })).ok).toBe(false);
  });

  it('applies the same checks to earlier attempts of a running workflow', async () => {
    const jobs = certified();
    const judge = (conclusion: string, listedJobs = jobs) => gateModule.attemptHistory({ runId: 60, attempt: 2, api: {
      run: async () => ({ id: 60, path: '.github/workflows/ci-security.yml', run_attempt: 2, status: 'in_progress' }),
      runJobs: async () => listedJobs, attempt: async () => ({ status: 'completed', conclusion }),
      jobLog: async () => '', jobAnnotations: async () => [] } });
    expect((await judge('success')).ok).toBe(true);
    expect((await judge('failure')).ok).toBe(false);
    expect((await judge('success', jobs.filter((entry) => entry.name !== 'cutover-scope'))).ok).toBe(false);
  });
});

// REVIEW-01 F5: a gate job whose checkout failed still runs its measurement step.
describe('measurement after an unavailable checkout', () => {
  it('recovers a gate job whose checkout failed when measurement reported itself unavailable', async () => {
    const at = { started_at: '2026-12-22T10:00:00Z', completed_at: '2026-12-22T10:01:00Z' };
    const attempt = (measure: string) => certified().map((entry) => entry.name === CERTIFICATION_JOB ? { ...entry, id: 601, conclusion: 'failure',
      steps: [{ name: 'Run actions/checkout@v7', conclusion: 'failure', ...at }, { name: 'Require complete exact-run verification', conclusion: 'skipped' },
        { name: 'Measure CI execution', conclusion: measure }] } : entry);
    const later = certified().map((entry) => ({ ...entry, run_attempt: 2 }));
    const log = ["fatal: unable to access 'https://github.com/o/r/': The requested URL returned error: 503", '##[error]exit code 128']
      .map((text) => `2026-12-22T10:00:30.0Z ${text}`).join('\n');
    const retried = (measure: string) => harness({ runs: [run(60, { run_attempt: 2 })], logs: { 601: log },
      jobs: { 60: [...attempt(measure), ...later] } });
    expect((await retried('success')).ok).toBe(true);
    expect((await retried('failure')).ok).toBe(false);
  });
});

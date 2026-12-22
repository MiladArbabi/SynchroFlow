import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// #1360 RC3 — one comprehensive certification per release SHA, reuse of identical
// development evidence, and attributable deployment evidence with authorized recovery.
const yaml = require('js-yaml');
const root = path.resolve(__dirname, '../..');
const workflow = (name: string) => yaml.load(fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8'));
const security = workflow('ci-security.yml');
const deploy = workflow('fly-deploy.yml');
const { evaluate, GENERAL_JOB, CERTIFICATION_JOB, CUTOVER_JOB, CUTOVER_STEP } = require('../../scripts/ci/release-gate.js');
const { reusablePullRequestEvidence, configurationIdentity } = require('../../scripts/ci/impact-selection.js');
const { UI_EVIDENCE } = require('../../scripts/ci/ui-impact.js');
const GROUP_JOBS = Object.keys(require('../../scripts/ci/db-regression-targets.json').regressionGroups ?? {});
const { selectRunningAppMachines, uniformImage } = require('../../scripts/ci/select-fly-machines.js');

const REPO = 'owner/repo';
const TREE = 'e'.repeat(40);
const MERGE = 'c'.repeat(40);
const VERIFIED = 'b'.repeat(40);
const PR_HEAD = '9'.repeat(40);
const CONFIG = '1'.repeat(64);
const step = (name: string, conclusion = 'success') => ({ name, conclusion });
const job = (name: string, conclusion = 'success', steps = ['Run']) => ({ id: name.length, name, conclusion, run_attempt: 1,
  steps: steps.map((s) => step(s, conclusion)) });

const skippedJob = (name: string) => ({ name, conclusion: 'skipped', run_attempt: 1, steps: [] as any[] });
// Jobs a pull request run lists as skipped: GitHub records every job of the workflow.
const OTHER_JOBS = [CUTOVER_JOB, 'Comprehensive UI and contract verification', CERTIFICATION_JOB, 'Weekly sweep measurement'];
const concluded = (jobs: any[], attempt: number) => jobs.some((entry) => entry.run_attempt === attempt
  && !['success', 'skipped'].includes(entry.conclusion)) ? 'failure' : 'success';

describe('RC3 — main push reuses identical, fully verified PR development evidence', () => {
  const prRun = (extra: any = {}) => ({ id: 7, event: 'pull_request', status: 'completed', conclusion: 'success',
    path: '.github/workflows/ci-security.yml', head_sha: PR_HEAD, run_attempt: 1, head_repository: { full_name: REPO }, ...extra });
  const passingJobs = () => [job('Classify development impact'), job('Development verification gate'), job('cutover-scope'),
    ...GROUP_JOBS.map((name) => job(name)), ...OTHER_JOBS.map(skippedJob), { run_attempt: 1, name: 'Targeted PostgreSQL regressions (development only)', conclusion: 'skipped', steps: [] }];
  const api = ({ runs = [prRun()], jobs = passingJobs(), log = `IMPACT_MODE=full IMPACT_TARGETS=- BASE=${VERIFIED} HEAD=${MERGE} CONFIG=${CONFIG}`,
    tree = TREE, parents = [VERIFIED, PR_HEAD], sameHead = [] as any[] } = {}) => ({
    async workflowRuns(_: string, filters: any) { return filters?.head_sha ? [...runs, ...sameHead] : runs; },
    async runJobs() { return jobs; },
    async jobLog() { return log; },
    async attempt(_: number, attempt: number) { return { status: 'completed', conclusion: concluded(jobs, attempt) }; },
    async jobAnnotations() { return []; },
    async commit(sha: string) { return sha === MERGE ? { tree, parents } : { tree: 'x'.repeat(40), parents: [] }; },
  });

  it('reuses a completed same-repository PR run whose tested merge tree equals the main tree', async () => {
    const evidence = await reusablePullRequestEvidence({ api: api(), repository: REPO, tree: TREE, verifiedBase: VERIFIED, config: CONFIG });
    expect(evidence).toMatchObject({ runId: 7, testedSha: MERGE, mode: 'full' });
  });

  it.each([
    ['a different tested tree', { tree: 'z'.repeat(40) }],
    ['a failed development gate', { jobs: [job('Classify development impact'), job('Development verification gate', 'failure')] }],
    ['a gate with a skipped step', { jobs: [job('Classify development impact'),
      { name: 'Development verification gate', conclusion: 'success', steps: [step('Run'), step('Measure', 'skipped')] }] }],
    ['any failed or cancelled job', { jobs: [...passingJobs().filter((entry: any) => entry.name !== CUTOVER_JOB), job(CUTOVER_JOB, 'cancelled')] }],
    // REVIEW-01 F2: GitHub's own result and the complete job list count too.
    ['a run GitHub concluded as failed', { runs: [prRun({ conclusion: 'failure' })] }],
    ['a run that does not list every job', { jobs: passingJobs().filter((entry: any) => entry.name !== CUTOVER_JOB) }],
    ['an incomplete run', { runs: [prRun({ status: 'in_progress' })] }],
    ['a fork pull request', { runs: [prRun({ head_repository: { full_name: 'fork/repo' } })] }],
    ['a non-PR run', { runs: [prRun({ event: 'push' })] }],
    ['an unattributable classification log', { log: 'IMPACT_MODE=full' }],
    // D05: the PR only verified its own diff; an unverified main commit below it must not be skipped.
    ['a PR base other than the last verified main SHA', { log: `IMPACT_MODE=full IMPACT_TARGETS=- BASE=${'f'.repeat(40)} HEAD=${MERGE} CONFIG=${CONFIG}` }],
    // Milestone A: exact configuration, required inventory and complete history.
    ['a different workflow or selector configuration', { log: `IMPACT_MODE=full IMPACT_TARGETS=- BASE=${VERIFIED} HEAD=${MERGE} CONFIG=${'2'.repeat(64)}` }],
    ['evidence that predates configuration identity', { log: `IMPACT_MODE=full IMPACT_TARGETS=- BASE=${VERIFIED} HEAD=${MERGE}` }],
    ['another workflow file', { runs: [prRun({ path: '.github/workflows/other.yml' })] }],
    ['a tested merge that does not contain the PR head', { parents: [VERIFIED, '8'.repeat(40)] }],
    ['a green rerun of a failed regression', { runs: [prRun({ run_attempt: 2 })], jobs: [
      job('rls-security', 'failure', ['Run fresh-install release path']), ...passingJobs().map((j) => ({ ...j, run_attempt: 2 }))] }],
    ['missing attempt history', { runs: [prRun({ run_attempt: 2 })], jobs: passingJobs().map((j) => ({ ...j, run_attempt: 2 })) }],
    ['a targeted run without its targeted job', { log: `IMPACT_MODE=targeted IMPACT_TARGETS=x BASE=${VERIFIED} HEAD=${MERGE} CONFIG=${CONFIG}` }],
  ])('refuses reuse for %s', async (_, overrides: any) => {
    expect(await reusablePullRequestEvidence({ api: api(overrides), repository: REPO, tree: TREE, verifiedBase: VERIFIED, config: CONFIG })).toBeNull();
  });

  it('refuses a full PR run when any regression group is missing, skipped or partial', async () => {
    for (const group of ['rls-security', 'regression-receiving', 'regression-floor-execution', 'regression-fulfilment']) {
      for (const replacement of [[], [{ ...job(group, 'skipped'), steps: [] }],
        [{ ...job(group), steps: [step('Run'), step('Migration', 'skipped')] }]]) {
        const jobs = [...passingJobs().filter((entry: any) => entry.name !== group), ...replacement];
        expect([group, await reusablePullRequestEvidence({ api: api({ jobs } as any), repository: REPO, tree: TREE,
          verifiedBase: VERIFIED, config: CONFIG })]).toEqual([group, null]);
      }
    }
  });

  it('refuses a green PR run when another run of the same head failed a regression', async () => {
    const evidence = (failed: boolean) => {
      const other = prRun({ id: 6 });
      const base = api({ sameHead: [other] } as any);
      return reusablePullRequestEvidence({ api: { ...base, async runJobs(id?: number) {
        return id === 6 && failed ? [job('rls-security', 'failure', ['Run fresh-install release path'])] : passingJobs();
      } }, repository: REPO, tree: TREE, verifiedBase: VERIFIED, config: CONFIG });
    };
    expect(await evidence(false)).toMatchObject({ runId: 7 });
    expect(await evidence(true)).toBeNull();
  });

  it('requires a configuration identity and derives it from the checked-out CI configuration', async () => {
    expect(configurationIdentity()).toMatch(/^[0-9a-f]{64}$/);
    expect(configurationIdentity()).toBe(configurationIdentity());
    expect(configurationIdentity((file: string) => file)).not.toBe(configurationIdentity((file: string) => `${file} changed`));
    expect(await reusablePullRequestEvidence({ api: api(), repository: REPO, tree: TREE, verifiedBase: VERIFIED })).toBeNull();
  });

  it('wires reused mode through classification, cutover scope and the development gate', () => {
    expect(security.jobs['impact-scope'].outputs.reuse_run).toBeTruthy();
    const cutover = security.jobs['cutover-scope'].steps.find((s: any) => s.name === 'Classify cutover impact');
    expect(cutover.env.IMPACT_MODE).toBe('${{ needs.impact-scope.outputs.mode }}');
    expect(cutover.run).toMatch(/reused\)\s*required=false/);
    const gate = security.jobs['development-gate'].steps.find((s: any) => s.name === 'Require every selected result');
    expect(gate.run).toMatch(/reused\)/);
    expect(gate.env.REUSE_RUN).toBe('${{ needs.impact-scope.outputs.reuse_run }}');
  });
});

describe('Milestone A — main UI verification reuses only identical PR evidence', () => {
  const ui = workflow('ci-ui-modules.yml').jobs['validate-modules'];
  const names: string[] = ui.steps.map((s: any) => s.name);
  const conditional = (output: string) => ui.steps.filter((s: any) => s.if === `steps.impact.outputs.${output} == 'true'`).map((s: any) => s.name);
  const prJob = ({ contract = true, frontend = true, skip = [] as string[], conclusion = 'success', attempt = 1 } = {}) => ({
    id: 1, name: 'validate-modules', conclusion, run_attempt: attempt,
    steps: names.map((name) => step(name, skip.includes(name) || (!contract && conditional('contract').includes(name))
      || (!frontend && conditional('frontend').includes(name)) ? 'skipped' : 'success')) });
  const log = (contract = true, frontend = true) =>
    `UI_IMPACT CONTRACT=${contract} FRONTEND=${frontend} BASE=${VERIFIED} HEAD=${MERGE} CONFIG=${CONFIG}`;
  const reuse = ({ jobs = [prJob()] as any[], text = log(), run: extra = {}, tree = TREE, config = CONFIG } = {}) => {
    const runs = [{ id: 8, event: 'pull_request', status: 'completed', conclusion: 'success', run_attempt: 1, head_sha: PR_HEAD,
      path: '.github/workflows/ci-ui-modules.yml', head_repository: { full_name: REPO }, ...extra }];
    return reusablePullRequestEvidence({ evidence: UI_EVIDENCE, repository: REPO, tree: TREE, verifiedBase: VERIFIED, config, api: {
      async workflowRuns(name: string) { return name === 'ci-ui-modules.yml' ? runs : []; }, async runJobs() { return jobs; },
      async jobLog() { return text; }, async jobAnnotations() { return []; },
      async attempt(_: number, attempt: number) { return { status: 'completed', conclusion: concluded(jobs, attempt) }; },
      async commit() { return { tree, parents: [VERIFIED, PR_HEAD] }; } } });
  };

  it('reuses complete verification of the identical tree', async () => {
    expect(await reuse()).toMatchObject({ runId: 8, testedSha: MERGE });
    expect(await reuse({ jobs: [prJob({ frontend: false })], text: log(true, false) })).toMatchObject({ runId: 8 });
  });

  it.each([
    ['a different tree', { tree: 'z'.repeat(40) }],
    ['a different configuration', { config: '3'.repeat(64) }],
    ['a different base', { text: log().replace(VERIFIED, 'f'.repeat(40)) }],
    ['a fork', { run: { head_repository: { full_name: 'fork/repo' } } }],
    ['the security workflow file', { run: { path: '.github/workflows/ci-security.yml' } }],
    ['a failed job', { jobs: [prJob({ conclusion: 'failure' })] }],
    ['a missing job', { jobs: [] }],
    ['skipped contract tests that were selected', { jobs: [prJob({ skip: ['Run contract tests'] })] }],
    ['skipped frontend tests that were selected', { jobs: [prJob({ skip: ['Run frontend regressions'] })] }],
    ['a missing verdict step', { jobs: [{ ...prJob(), steps: prJob().steps.filter((s) => s.name !== 'Require selected UI verification') }] }],
    ['a green rerun of a failed regression', { run: { run_attempt: 2 }, jobs: [
      { ...prJob({ conclusion: 'failure' }), steps: [step('Run frontend regressions', 'failure')] }, prJob({ attempt: 2 })] }],
    ['an unattributable log', { text: 'UI_CONTRACT_REQUIRED=true UI_FRONTEND_REQUIRED=true' }],
  ])('refuses %s', async (_, overrides: any) => { expect(await reuse(overrides)).toBeNull(); });

  // The verdict makes skipped work explicit, so a later push can trust this check as its base.
  it('fails the UI verdict unless every selected suite succeeded', () => {
    const verdict = ui.steps.find((s: any) => s.name === 'Require selected UI verification');
    expect(names[names.length - 1]).toBe('Require selected UI verification');
    expect(verdict.if).toBeUndefined();
    const check = (env: Record<string, string>) => spawnSync('bash', ['-c', verdict.run], { encoding: 'utf8',
      env: { PATH: process.env.PATH, GITHUB_EVENT_NAME: 'pull_request', REUSE_RUN: '',
        GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: REPO, ...env } as any }).status === 0;
    const env = (CONTRACT: string, FRONTEND: string, CONTRACT_RESULT: string, FRONTEND_RESULT: string, extra = {}) =>
      ({ CONTRACT, FRONTEND, CONTRACT_RESULT, FRONTEND_RESULT, ...extra });
    expect(check(env('true', 'true', 'success', 'success'))).toBe(true);
    expect(check(env('true', 'false', 'success', 'skipped'))).toBe(true);
    expect(check(env('false', 'false', 'skipped', 'skipped'))).toBe(true);
    expect(check(env('true', 'true', 'skipped', 'success'))).toBe(false);
    expect(check(env('true', 'true', 'success', 'skipped'))).toBe(false);
    expect(check(env('', '', 'skipped', 'skipped'))).toBe(false);
    const reused = { REUSE_RUN: '8' };
    expect(check(env('false', 'false', 'skipped', 'skipped', { ...reused, GITHUB_EVENT_NAME: 'push' }))).toBe(true);
    expect(check(env('false', 'false', 'skipped', 'skipped', reused))).toBe(false);
    expect(check(env('true', 'false', 'success', 'skipped', { ...reused, GITHUB_EVENT_NAME: 'push' }))).toBe(false);
  });

  it('keeps one frontend worker everywhere except an explicit stability dispatch', () => {
    const frontend = ui.steps.find((s: any) => s.name === 'Run frontend regressions');
    const workers = (env: Record<string, string>) => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-workers-contract-'));
      try {
        fs.writeFileSync(path.join(directory, 'ui-selected-tests.json'), '["a.test.tsx"]');
        fs.writeFileSync(path.join(directory, 'npx'), '#!/bin/sh\necho "$@"\n', { mode: 0o755 });
        // macOS bash 3 has no mapfile; the hosted runner's bash does.
        const script = frontend.run.replace(/mapfile -t tests < (.*)/, 'tests=($(cat $1))');
        const result = spawnSync('bash', ['-c', script], { encoding: 'utf8',
          env: { PATH: `${directory}:${process.env.PATH}`, RUNNER_TEMP: directory, ...env } as any });
        expect(result.status).toBe(0);
        return result.stdout;
      } finally { fs.rmSync(directory, { recursive: true, force: true }); }
    };
    for (const event of ['pull_request', 'push']) {
      expect(workers({ GITHUB_EVENT_NAME: event, FRONTEND_WORKERS: '2' })).toContain('--runInBand');
    }
    expect(workers({ GITHUB_EVENT_NAME: 'workflow_dispatch', FRONTEND_WORKERS: '1' })).toContain('--runInBand');
    const two = workers({ GITHUB_EVENT_NAME: 'workflow_dispatch', FRONTEND_WORKERS: '2' });
    expect(two).toContain('--maxWorkers=2');
    expect(two).not.toContain('--runInBand');
    expect(workflow('ci-ui-modules.yml').on.workflow_dispatch.inputs.frontend_workers).toMatchObject({ default: '1', options: ['1', '2'] });
    const release = security.jobs['release-ui'].steps.map((s: any) => s.run).join('\n');
    expect(release).toContain('jest --selectProjects frontend --runInBand --watchman=false');
  });
});

describe('RC3 — certification remains the single comprehensive release evidence', () => {
  const SHA = 'a'.repeat(40);
  const TARGETED = 'Targeted PostgreSQL regressions (development only)';
  const certified = () => [job(GENERAL_JOB, 'success', ['Checkout', 'Run']), job(CERTIFICATION_JOB),
    ...GROUP_JOBS.filter((name) => name !== GENERAL_JOB).map((name) => job(name)),
    job('Comprehensive UI and contract verification'), job(CUTOVER_JOB, 'success', [CUTOVER_STEP]),
    job('Classify development impact'), job('cutover-scope'),
    ...['Development verification gate', TARGETED, 'Weekly sweep measurement'].map(skippedJob)];
  const reusedPush = () => [job('Classify development impact'), job('Development verification gate'), job('cutover-scope'),
    ...[...GROUP_JOBS, TARGETED, ...OTHER_JOBS].map((name) => ({ name, conclusion: 'skipped', run_attempt: 1, steps: [] }))];
  const run = (id: number, extra: any = {}) => ({ id, head_sha: SHA, head_branch: 'main', event: 'workflow_dispatch',
    status: 'completed', conclusion: 'success', run_attempt: 1, path: '.github/workflows/ci-security.yml', ...extra });
  const gate = ({ runs, jobs, deploys = [{ head_sha: 'd'.repeat(40), conclusion: 'success', id: 1 }], required = false }: any) =>
    evaluate({ api: {
      async workflowRuns(name: string, filters: any) {
        if (name === 'fly-deploy.yml') return deploys;
        if (name === 'ci-ui-modules.yml') return [run(990, { event: 'push', path: '.github/workflows/ci-ui-modules.yml' })];
        return runs.filter((r: any) => !filters.head_sha || r.head_sha === filters.head_sha);
      },
      async runJobs(id: number) { return id === 990 ? [job('validate-modules')] : jobs[id] ?? []; },
      async attempt() { return { status: 'completed', conclusion: 'success' }; },
    }, git: { isAncestor: () => true }, classify: () => required, sha: SHA });

  it('reused or targeted development evidence never satisfies certification', async () => {
    expect((await gate({ runs: [run(2, { event: 'push' })], jobs: { 2: reusedPush() } })).ok).toBe(false);
    expect((await gate({ runs: [run(3)], jobs: { 3: [job('Targeted PostgreSQL regressions (development only)')] } })).ok).toBe(false);
  });

  it('a reused main push does not block the certification of the same SHA', async () => {
    const result = await gate({ runs: [run(5, { event: 'push' }), run(4)], jobs: { 5: reusedPush(), 4: certified() } });
    expect(result.ok).toBe(true);
    expect(result.lines.join('\n')).toContain('CERTIFICATION=PASS run=4');
  });

  it('reuses a valid certification for an identical SHA (redeploy or recovery) without recertifying', async () => {
    const result = await gate({ runs: [run(9)], jobs: { 9: certified() },
      deploys: [{ head_sha: SHA, conclusion: 'success', id: 3 }] });
    expect(result.ok).toBe(true);
  });

  it('a deploy whose evidence failed is not a deployment record: the cutover base stays on the last verified deploy', async () => {
    const result = await gate({ runs: [run(9)], jobs: { 9: certified() }, required: true,
      deploys: [{ head_sha: 'e'.repeat(40), conclusion: 'failure', id: 8 }, { head_sha: 'd'.repeat(40), conclusion: 'success', id: 6 }] });
    expect(result.lines.join('\n')).toContain(`CUTOVER_BASE=${'d'.repeat(40)}`);
  });

  it('keeps the owner-dispatched certification and the weekly comprehensive sweep', () => {
    expect(security.on.schedule).toEqual([{ cron: '30 2 * * 0' }]);
    expect(security.on.workflow_dispatch.inputs.suite.options).toContain('certify');
    const certification = security.jobs['release-certification'];
    expect(certification.if).toContain("inputs.suite == 'certify'");
    const require = certification.steps.find((s: any) => s.name === 'Require complete exact-run verification').run;
    for (const check of ['"$FULL_RESULT" = success', '"$CUTOVER_REQUIRED" = true', '"$CUTOVER_RESULT" = success', '"$UI_RESULT" = success']) {
      expect(require).toContain(check);
    }
  });
});

describe('RC3 — deployment evidence and authorized recovery (GH-1076)', () => {
  const machine = (id: string, state: string, image = 'registry.fly.io/synchroflow:deployment-1', group = 'app') =>
    ({ id, state, config: { image, metadata: { fly_process_group: group } } });

  it('fails selection when every application Machine is stopped, so verification must wake them first', () => {
    expect(() => selectRunningAppMachines([machine('185e177f041028', 'stopped'), machine('2871944fe06ee8', 'stopped')]))
      .toThrow('no running application Machines found');
  });

  it('requires every non-destroyed Machine, stopped ones included, to carry one image', () => {
    expect(uniformImage([machine('185e177f041028', 'started'), machine('2871944fe06ee8', 'stopped'),
      machine('3871944fe06ee8', 'destroyed', 'old')])).toBe('registry.fly.io/synchroflow:deployment-1');
    expect(() => uniformImage([machine('185e177f041028', 'started'), machine('2871944fe06ee8', 'stopped', 'old')]))
      .toThrow(/image/);
    expect(() => uniformImage([{ id: '185e177f041028', state: 'started', config: {} }])).toThrow(/image/);
    expect(() => uniformImage([])).toThrow();
  });

  const migrate = deploy.jobs['migrate-and-deploy'];
  const named = (name: string) => migrate.steps.find((s: any) => s.name === name);

  it('offers an owner-dispatched verify-only recovery that skips only the runtime deploy', () => {
    expect(deploy.on.workflow_dispatch.inputs.recovery_verify_only).toMatchObject({ type: 'boolean', default: false });
    const conditional = migrate.steps.filter((s: any) => s.if);
    expect(conditional.map((s: any) => s.name)).toEqual(['Deploy runtime']);
    expect(named('Deploy runtime').if).toContain('inputs.recovery_verify_only');
    for (const name of ['Run privileged migrations outside the runtime app', 'Reject privileged credentials on the runtime app',
      'Verify deployed revision and runtime health']) expect(named(name).if).toBeUndefined();
  });

  it('preserves owner authorization, serialization, the release gate and exact-SHA checks', () => {
    expect(Object.keys(deploy.on)).toEqual(['workflow_dispatch']);
    expect(deploy.concurrency).toEqual({ group: 'fly-production-deploy', 'cancel-in-progress': false });
    expect(migrate.needs).toBe('release-gate');
    for (const jobName of ['release-gate', 'migrate-and-deploy']) {
      expect(deploy.jobs[jobName].steps[0].name).toBe('Refuse unless dispatched from main for the expected SHA');
    }
    expect(named('Verify checked-out commit is the expected SHA')).toBeTruthy();
  });

  it('verification wakes Machines, checks every running revision and the shared image, and records evidence', () => {
    const verify = named('Verify deployed revision and runtime health').run;
    expect(verify).toMatch(/for attempt in/);
    expect(verify).toContain('select-fly-machines.js --uniform-image');
    expect(verify).toContain("cat /app/REVISION");
    expect(verify).toContain('grep -Fx "$EXPECTED_SHA"');
    expect(verify).toContain('GITHUB_STEP_SUMMARY');
    expect(verify).toContain('/health');
    expect(named('Run privileged migrations outside the runtime app').run).toContain('GITHUB_STEP_SUMMARY');
  });
});

describe('RC3 — supported action versions', () => {
  const uses = fs.readdirSync(path.join(root, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f))
    .flatMap((f) => [...fs.readFileSync(path.join(root, '.github/workflows', f), 'utf8').matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]));

  it('uses the current Node 24 majors of checkout and setup-node everywhere', () => {
    const actions = uses.filter((u) => /^actions\/(checkout|setup-node)@/.test(u));
    expect(actions.length).toBeGreaterThan(0);
    for (const u of actions) expect(u).toMatch(/@v7$/);
  });

  it('pins third-party actions to an immutable commit', () => {
    for (const u of uses.filter((x) => !x.startsWith('actions/') && !x.startsWith('./'))) expect(u).toMatch(/@[0-9a-f]{40}$/);
  });
});

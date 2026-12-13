import fs from 'node:fs';
import path from 'node:path';

// #1360 RC3 — one comprehensive certification per release SHA, reuse of identical
// development evidence, and attributable deployment evidence with authorized recovery.
const yaml = require('js-yaml');
const root = path.resolve(__dirname, '../..');
const workflow = (name: string) => yaml.load(fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8'));
const security = workflow('ci-security.yml');
const deploy = workflow('fly-deploy.yml');
const { evaluate, GENERAL_JOB, CERTIFICATION_JOB, CUTOVER_JOB, CUTOVER_STEP } = require('../../scripts/ci/release-gate.js');
const { reusablePullRequestEvidence } = require('../../scripts/ci/impact-selection.js');
const { selectRunningAppMachines, uniformImage } = require('../../scripts/ci/select-fly-machines.js');

const REPO = 'owner/repo';
const TREE = 'e'.repeat(40);
const MERGE = 'c'.repeat(40);
const VERIFIED = 'b'.repeat(40);
const step = (name: string, conclusion = 'success') => ({ name, conclusion });
const job = (name: string, conclusion = 'success', steps = ['Run']) => ({ id: name.length, name, conclusion,
  steps: steps.map((s) => step(s, conclusion)) });

describe('RC3 — main push reuses identical, fully verified PR development evidence', () => {
  const prRun = (extra: any = {}) => ({ id: 7, event: 'pull_request', status: 'completed', conclusion: 'success',
    head_repository: { full_name: REPO }, ...extra });
  const passingJobs = () => [job('Classify development impact'), job('Development verification gate'),
    job('rls-security'), { name: 'Targeted PostgreSQL regressions (development only)', conclusion: 'skipped', steps: [] }];
  const api = ({ runs = [prRun()], jobs = passingJobs(), log = `IMPACT_MODE=full IMPACT_TARGETS=- BASE=${VERIFIED} HEAD=${MERGE}`,
    tree = TREE } = {}) => ({
    async workflowRuns() { return runs; },
    async runJobs() { return jobs; },
    async jobLog() { return log; },
    async commitTree(sha: string) { return sha === MERGE ? tree : 'x'.repeat(40); },
  });

  it('reuses a completed same-repository PR run whose tested merge tree equals the main tree', async () => {
    const evidence = await reusablePullRequestEvidence({ api: api(), repository: REPO, tree: TREE, verifiedBase: VERIFIED });
    expect(evidence).toMatchObject({ runId: 7, testedSha: MERGE, mode: 'full' });
  });

  it.each([
    ['a different tested tree', { tree: 'z'.repeat(40) }],
    ['a failed development gate', { jobs: [job('Classify development impact'), job('Development verification gate', 'failure')] }],
    ['a gate with a skipped step', { jobs: [job('Classify development impact'),
      { name: 'Development verification gate', conclusion: 'success', steps: [step('Run'), step('Measure', 'skipped')] }] }],
    ['any failed or cancelled job', { jobs: [...passingJobs(), job('Opening inventory cutover verification', 'cancelled')] }],
    ['an incomplete run', { runs: [prRun({ status: 'in_progress' })] }],
    ['a fork pull request', { runs: [prRun({ head_repository: { full_name: 'fork/repo' } })] }],
    ['a non-PR run', { runs: [prRun({ event: 'push' })] }],
    ['an unattributable classification log', { log: 'IMPACT_MODE=full' }],
    // D05: the PR only verified its own diff; an unverified main commit below it must not be skipped.
    ['a PR base other than the last verified main SHA', { log: `IMPACT_MODE=full IMPACT_TARGETS=- BASE=${'f'.repeat(40)} HEAD=${MERGE}` }],
  ])('refuses reuse for %s', async (_, overrides: any) => {
    expect(await reusablePullRequestEvidence({ api: api(overrides), repository: REPO, tree: TREE, verifiedBase: VERIFIED })).toBeNull();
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

describe('RC3 — certification remains the single comprehensive release evidence', () => {
  const SHA = 'a'.repeat(40);
  const certified = () => [job(GENERAL_JOB, 'success', ['Checkout', 'Run']), job(CERTIFICATION_JOB),
    job('Comprehensive UI and contract verification'), job(CUTOVER_JOB, 'success', [CUTOVER_STEP])];
  const reusedPush = () => [job('Classify development impact'), job('Development verification gate'),
    { name: GENERAL_JOB, conclusion: 'skipped', steps: [] }, { name: CUTOVER_JOB, conclusion: 'skipped', steps: [] }];
  const run = (id: number, extra: any = {}) => ({ id, head_sha: SHA, head_branch: 'main', event: 'workflow_dispatch',
    status: 'completed', conclusion: 'success', ...extra });
  const gate = ({ runs, jobs, deploys = [{ head_sha: 'd'.repeat(40), conclusion: 'success', id: 1 }], required = false }: any) =>
    evaluate({ api: {
      async workflowRuns(name: string, filters: any) {
        if (name === 'fly-deploy.yml') return deploys;
        return runs.filter((r: any) => !filters.head_sha || r.head_sha === filters.head_sha);
      },
      async runJobs(id: number) { return jobs[id] ?? []; },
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

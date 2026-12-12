// GH-1347 (SF-CI-EFFICIENCY-001) — CI efficiency regression contract.
//
// RC1: superseded pull-request runs are cancelled; release-evidence runs never
//      are; ci-ui-modules no longer runs twice per pull-request commit.
// RC2: manually dispatched, allowlisted targeted PostgreSQL regressions that
//      reuse the canonical disposable-DB harness and can never stand in for
//      certification.
// SEAL: the mandatory certification inventory, sealed against main at
//      cd99f555c6ed20680d9ece822ba39254d4056071. Restructuring must not change
//      any certification step, service, environment, trigger or the
//      independent cutover job and its evidence contract.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const yaml = require('js-yaml');
const load = (file: string) =>
  yaml.load(fs.readFileSync(path.resolve(__dirname, '../../.github/workflows', file), 'utf8'));
const security = load('ci-security.yml');
const ui = load('ci-ui-modules.yml');
const digest = (value: unknown) =>
  crypto.createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex').slice(0, 16);

// Evaluates a GitHub Actions expression (==, !=, &&, ||, parentheses, quoted
// strings and context paths) against an explicit context. Every expression
// these tests evaluate uses only that subset.
function evaluate(expression: string | undefined, ctx: { github: any; inputs?: any; needs?: any }) {
  if (expression === undefined) return true;
  const body = expression.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
  // eslint-disable-next-line no-new-func
  return new Function('github', 'inputs', 'needs', `return (${body});`)(ctx.github, ctx.inputs ?? {}, ctx.needs ?? {});
}
function interpolate(template: string, ctx: { github: any; inputs?: any }) {
  return template.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, body) => String(evaluate(body, ctx)));
}

const pr = (number: number, runId: number) => ({
  github: { workflow: 'W', event_name: 'pull_request', run_id: runId, event: { pull_request: { number } } },
});
const push = (runId: number) => ({ github: { workflow: 'W', event_name: 'push', run_id: runId, event: {} } });
const dispatch = (suite: string, runId = 7) => ({
  github: { workflow: 'W', event_name: 'workflow_dispatch', run_id: runId, event: {} },
  inputs: { suite, targets: 'x' },
});

// S1 and Release A additions are split off exactly (content and position);
// the remainder must still match the cd99f555 seal unchanged, so other drift stays RED.
const RELEASE_A_DB_STEP = 'Run Release A LSU compatibility regressions';
const RELEASE_A_DB_DIGEST = 'd7d79ffb8dd234b2';
const RELEASE_A_UI_STEP = 'Run Release A LSU compatibility UI regressions';
const RELEASE_A_UI_DIGEST = '788692df2ddfff2c';
const RELEASE_A_DB_PATHS = [
  'bulk-unit-label-issuance-l2.test.ts', 'pick-location-truth-01.test.ts',
  'pick-quantity-custody-001.test.ts', 'pick-actionable-id-001.test.ts',
  'pick-line-items-sku-001.test.ts', 'pick-unit-lineage.test.ts',
  'pack-lsu-enforcement-01.test.ts', 'free-stow-concurrency.rc02.test.ts',
];
const RELEASE_A_UI_PATHS = [
  'unit-label-entry-l2.test.tsx', 'products-catalog-variant-modal.test.tsx',
  'PickSessionPage.adaptive-01.test.tsx', 'PickSessionPage.location-truth-01.test.tsx',
  'PickSessionPage.p2-corrections.test.tsx', 'PickSessionPage.product-identity-001.test.tsx',
  'PickSessionPage.scan-ux-01.test.tsx', 'ops-console-global-search.test.tsx',
];
function withoutReleaseA(steps: any[], name: string, seal: string, before: string, after: string) {
  expect(steps.filter((s) => s.name === name)).toHaveLength(1);
  const at = steps.findIndex((s) => s.name === name);
  const step = steps[at];
  expect(step.run).toBeTruthy();
  expect(digest(step)).toBe(seal);
  expect(steps[at - 1].name).toBe(before);
  expect(steps[at + 1].name).toBe(after);
  return [...steps.slice(0, at), ...steps.slice(at + 1)];
}
const withoutReleaseADb = (steps: any[]) => withoutReleaseA(steps, RELEASE_A_DB_STEP,
  RELEASE_A_DB_DIGEST, 'Run Stow location capacity S1 and Problem Bin integration',
  'Run Ship Operations S1 migration 0254 round-trip');
const withoutReleaseAUi = (steps: any[]) => withoutReleaseA(steps, RELEASE_A_UI_STEP,
  RELEASE_A_UI_DIGEST, 'Run contract tests', 'Run Floor Planning UI regressions');
const S1_STEPS = ['Run Ship Operations S1 migration 0254 round-trip', 'Run Ship Operations S1 parcel runtime'];
const S1_STEPS_DIGEST = '50d946c7102fa10f';
const S1_STEPS_AFTER = 'Run Stow location capacity S1 and Problem Bin integration';
const S1_STEPS_BEFORE = 'Run SMB merchant stress regressions';
const S1_PATHS = [
  'tests/integration/wms/pack-parcel-s1.test.ts',
  'tests/integration/wms/pack-lock-order-p1-dl.test.ts',
  'tests/integration/migrations/pack-parcels-0254.migration.test.ts',
  'tests/unit/backend/wms/pack-parcel-generic-reverification-s1.test.ts',
];
function splitS1Steps(steps: any[]) {
  expect(steps.filter((s) => S1_STEPS.includes(s.name))).toHaveLength(S1_STEPS.length);
  const at = steps.findIndex((s) => s.name === S1_STEPS[0]);
  expect(at).toBeGreaterThan(0);
  const added = steps.slice(at, at + S1_STEPS.length);
  expect(added.map((s) => s.name)).toEqual(S1_STEPS);
  expect(digest(added)).toBe(S1_STEPS_DIGEST);
  expect(steps[at - 1].name).toBe(S1_STEPS_AFTER);
  expect(steps[at + S1_STEPS.length].name).toBe(S1_STEPS_BEFORE);
  return [...steps.slice(0, at), ...steps.slice(at + S1_STEPS.length)];
}
function splitS1Paths(trigger: any) {
  for (const p of S1_PATHS) expect(trigger.paths.filter((x: string) => x === p)).toHaveLength(1);
  expect(trigger.paths.slice(-S1_PATHS.length)).toEqual(S1_PATHS);
  return { ...trigger, paths: trigger.paths.slice(0, -S1_PATHS.length) };
}

describe('SEAL — mandatory certification inventory is unchanged from cd99f555', () => {
  it('rls-security holds the 29 sealed steps plus S1 and Release A steps', () => {
    expect(security.jobs['rls-security'].steps).toHaveLength(29 + S1_STEPS.length + 1);
    withoutReleaseADb(security.jobs['rls-security'].steps);
  });

  it.each([
    ['rls-security', { steps: 'c83d6efc937d4f55', count: 29, services: 'a8a68e15a7694e5b', env: '15ae1bec74286f7f' }],
    ['opening-inventory-cutover', { steps: '527955f1f87a143e', count: 11, services: 'a8a68e15a7694e5b', env: '15ae1bec74286f7f' }],
    ['cutover-scope', { steps: '9a13613e84fba01b', count: 2, services: '74234e98afe7498f', env: '74234e98afe7498f' }],
  ])('%s keeps every step, its service container and its environment', (job, seal) => {
    const j = security.jobs[job];
    const steps = job === 'rls-security' ? splitS1Steps(withoutReleaseADb(j.steps)) : j.steps;
    expect(steps).toHaveLength(seal.count);
    expect(digest(steps)).toBe(seal.steps);
    expect(digest(j.services)).toBe(seal.services);
    expect(digest(j.env)).toBe(seal.env);
  });

  it('keeps the pull-request and push certification triggers (PR coverage) plus exactly the S1 paths', () => {
    const prPaths = splitS1Paths(security.on.pull_request);
    const pushPaths = splitS1Paths(security.on.push);
    expect(digest({ pr: prPaths, push: pushPaths })).toBe('92ac3fc02e7beda1');
  });

  it('keeps the independent cutover job, its classifier gating and the names the release gate reads', () => {
    const cutover = security.jobs['opening-inventory-cutover'];
    expect(cutover.name).toBe('Opening inventory cutover verification');
    expect(cutover.needs).toBe('cutover-scope');
    expect(cutover.if).toBe("needs.cutover-scope.outputs.required == 'true'");
    const gate = require('../../scripts/ci/release-gate.js');
    expect([gate.GENERAL_JOB, gate.CUTOVER_JOB]).toEqual(['rls-security', cutover.name]);
    expect(cutover.steps.map((s: any) => s.name)).toContain(gate.CUTOVER_STEP);
  });

  it('keeps the ci-ui-modules validation steps and pull-request trigger', () => {
    const job = ui.jobs['validate-modules'];
    expect(job.steps).toHaveLength(9);
    expect(digest(withoutReleaseAUi(job.steps))).toBe('74303faa33c6062e');
    expect(digest(ui.on.pull_request)).toBe('28e3195b9e303bef');
    expect(digest(ui.on.push.paths)).toBe('11131b16cbc9571d');
  });

  it('selects only the eight Release A DB and eight UI regression files', () => {
    const db = security.jobs['rls-security'].steps.find((s: any) => s.name === RELEASE_A_DB_STEP);
    const uiStep = ui.jobs['validate-modules'].steps.find((s: any) => s.name === RELEASE_A_UI_STEP);
    expect(db.shell).toBe('node scripts/ci/test-network-isolation.js shell {0}');
    expect(db.run).toContain('npm run test:integration -- --runTestsByPath');
    expect(db.run.split(/\s+/).filter((x: string) => x.endsWith('.test.ts'))
      .map((x: string) => x.split('/').pop())).toEqual(RELEASE_A_DB_PATHS);
    expect(uiStep.run).toContain('jest --selectProjects frontend');
    expect(uiStep.run.split(/\s+/).filter((x: string) => x.endsWith('.test.tsx'))
      .map((x: string) => x.split('/').pop())).toEqual(RELEASE_A_UI_PATHS);
  });

  it('never interpolates expressions into shell commands', () => {
    for (const workflow of [security, ui]) {
      for (const job of Object.values<any>(workflow.jobs)) {
        for (const step of job.steps ?? []) expect(String(step.run ?? '')).not.toMatch(/\$\{\{/);
      }
    }
  });
});

describe('RC1 — superseded pull-request runs are cancelled, release evidence never is', () => {
  it.each([['ci-security.yml', security], ['ci-ui-modules.yml', ui]])('%s concurrency', (_, workflow) => {
    const c = workflow.concurrency;
    expect(c).toBeDefined();
    const group = (ctx: any) => interpolate(c.group, ctx);
    const cancels = (ctx: any) => evaluate(String(c['cancel-in-progress']), ctx) === true;

    // A newer commit on the same pull request supersedes the older run.
    expect(group(pr(12, 100))).toBe(group(pr(12, 101)));
    expect(cancels(pr(12, 101))).toBe(true);
    // Unrelated pull requests never share a group.
    expect(group(pr(12, 100))).not.toBe(group(pr(13, 100)));
    // Release-evidence runs (push to main, manual dispatch) are never cancelled
    // and never share a group with each other or with any pull request, even
    // when a run id equals a pull-request number.
    for (const ctx of [push(12), dispatch('all', 12), dispatch('general', 12), dispatch('targeted', 12)]) {
      expect(cancels(ctx)).toBe(false);
      expect(group(ctx)).not.toBe(group(pr(12, 12)));
    }
    expect(group(push(1))).not.toBe(group(push(2)));
    expect(group(push(12))).not.toBe(group(dispatch('all', 12)));
  });

  it('ci-ui-modules runs once per pull-request commit and still on every main push', () => {
    expect(ui.on.push.branches).toEqual(['main']);
    expect(ui.on.pull_request.branches).toBeUndefined();
    expect(Object.keys(ui.jobs)).toEqual(['validate-modules']);
  });
});

describe('RC2 — targeted regressions are manual, allowlisted and never certification', () => {
  const inputs = security.on.workflow_dispatch.inputs;
  // A job that does not exist never runs.
  const runs = (job: string, ctx: any, needs: any = {}) =>
    job in security.jobs && evaluate(security.jobs[job].if, { ...ctx, needs });
  const targetedJob = () => {
    expect(Object.keys(security.jobs)).toContain('targeted-regression');
    return security.jobs['targeted-regression'];
  };

  it('offers targeted mode with a free-text id list that the workflow validates', () => {
    expect(inputs.suite.options).toEqual(['all', 'general', 'cutover', 'targeted']);
    expect(inputs.suite.default).toBe('all');
    expect(inputs.targets).toMatchObject({ type: 'string', required: false });
  });

  it.each([
    ['pull_request', pr(5, 9), { rls: true, scope: true, targeted: false }],
    ['push', push(9), { rls: true, scope: true, targeted: false }],
    ['dispatch all', dispatch('all'), { rls: true, scope: true, targeted: false }],
    ['dispatch general', dispatch('general'), { rls: true, scope: true, targeted: false }],
    ['dispatch cutover', dispatch('cutover'), { rls: false, scope: true, targeted: false }],
    ['dispatch targeted', dispatch('targeted'), { rls: false, scope: false, targeted: true }],
  ])('%s selects the expected jobs', (_, ctx, expected) => {
    expect(runs('rls-security', ctx)).toBe(expected.rls);
    expect(runs('cutover-scope', ctx)).toBe(expected.scope);
    expect(runs('targeted-regression', ctx)).toBe(expected.targeted);
  });

  it('reuses the canonical service, environment and DB lifecycle of certification', () => {
    const rls = security.jobs['rls-security'];
    const job = targetedJob();
    expect(job.name).not.toBe('rls-security');
    expect(job.name).not.toBe('Opening inventory cutover verification');
    expect(job.services).toEqual(rls.services);
    expect(job.env).toEqual(rls.env);

    const byName = (name: string) => rls.steps.find((s: any) => s.name === name);
    const names = job.steps.map((s: any) => s.name);
    expect(names).toEqual([
      'Checkout', 'Setup Node.js', 'Validate targeted selection', 'Install dependencies',
      'Validate generated artifact ownership', 'Build security boundary',
      'Block external egress for database work', 'Provision reconnect executor/owner roles before migrations',
      'Revoke PUBLIC TEMPORARY on the CI service database', 'Apply migrations and release assertions',
      'Run targeted regressions', 'Restore runner network',
    ]);
    // Every reused step is byte-identical to the certified one.
    for (const step of job.steps) {
      if (!['Validate targeted selection', 'Run targeted regressions'].includes(step.name)) {
        expect(step).toEqual(byName(step.name));
      }
    }
  });

  it('validates the selection before installation, provisioning, migration or any test', () => {
    const job = targetedJob();
    const validate = job.steps.find((s: any) => s.name === 'Validate targeted selection');
    expect(validate.shell).toBe('bash');
    expect(validate.run.trim()).toBe('node scripts/ci/select-db-targets.js validate');
    expect(validate.env).toEqual({ SYNCHROFLOW_TARGETED_SELECTION: '${{ inputs.targets }}' });
    expect(validate.if).toBeUndefined();
    expect(validate['continue-on-error']).toBeUndefined();
  });

  it('runs only allowlisted commands inside the isolated database namespace', () => {
    const job = targetedJob();
    const run = job.steps.find((s: any) => s.name === 'Run targeted regressions');
    const rlsDbStep = security.jobs['rls-security'].steps.find((s: any) => s.name === 'Run fresh-install release path');
    expect(run.shell).toBe('node scripts/ci/test-network-isolation.js shell {0}');
    expect(run.run.trim()).toBe('node scripts/ci/select-db-targets.js run');
    expect(run.env).toEqual({ ...rlsDbStep.env, SYNCHROFLOW_TARGETED_SELECTION: '${{ inputs.targets }}' });
    expect(run['continue-on-error']).toBeUndefined();
  });
});

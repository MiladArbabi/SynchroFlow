// CI continuity contract: protect the existing regression inventory and safety
// boundaries while allowing the ratified architecture to reorganize steps.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
const yaml = require('js-yaml');
const root = path.resolve(__dirname, '../..');
const workflow = (name: string) => yaml.load(fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8'));
const security = workflow('ci-security.yml');
const ui = workflow('ci-ui-modules.yml');
const registry = JSON.parse(fs.readFileSync(path.join(root, 'scripts/ci/db-regression-targets.json'), 'utf8'));
const { certificationInventory: inventory, certificationMetadata: metadata } = registry;
// Milestone A: the registry owns which jobs together are the full regression.
const groups: Record<string, string[]> = registry.regressionGroups ?? {};
const groupNames = Object.keys(groups);
const groupJobs = groupNames.map((name) => security.jobs[name]);
const LIVE_RLS = 'Run live RLS and endpoint regressions';
const targeted = security.jobs['targeted-regression'];
const step = (job: any, name: string) => job.steps.find((s: any) => s.name === name);
const grouped = (name: string) => groupJobs.flatMap((job) => job.steps.filter((s: any) => s.name === name));
const groupedStep = (name: string) => grouped(name)[0];
// GitHub expression semantics for `needs.<job>.result == '…' && … || …`.
const evaluate = (expression: string, results: Record<string, string>) => {
  const body = expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')
    .replace(/needs\.([\w-]+)\.result/g, (_, job) => JSON.stringify(results[job] ?? ''));
  return Function(`return (${body});`)();
};

// L2.10 fail-fast policy: after live RLS, a step runs only while every earlier
// step succeeded (success()) AND the live-RLS prerequisite passed. Never
// `!cancelled()`, which keeps executing the remaining regressions after a failure.
const FAIL_FAST_IF = "success() && steps.live-rls.outcome == 'success'";

const mandatory = [
  'Run static RLS gates',
  'Run reconnect provisioning contracts',
  'Run S4-5 I4 recovery sync contracts and worker activation',
  'Run GH-1046 credential contracts and refresh-provider regressions',
  'Run GH-1068 sync worker and dispatch unit regressions',
  'Run live RLS and endpoint regressions',
  'Run fresh-install release path',
  'Run STOCK-SUPPLY-01 targeted purchasing regressions',
  'Run GH-1242 locked-action runtime regression',
  'Run OAuth callback regression with external egress blocked',
  'Run GH-1046 credential lifecycle regressions',
  'Run GH-1068 reconnect executor regressions with real principals',
  'Run GH-1101 connection truth, manual recovery and GH-1262 S1 purchasing regressions',
  'Run S4-2 held-unit safety regressions',
  'Run GH-1305 hierarchy and identity integration',
  'Run Floor Planning S2A geometry integration',
  'Run Stow barcode projection contract',
  'Run Stow location capacity S1 and Problem Bin integration',
  'Run Release A LSU compatibility regressions',
  'Run Ship Operations S1 migration 0254 round-trip',
  'Run Ship Operations S1 parcel runtime',
  'Run SMB merchant stress regressions',
  'Run location and spatial integrity regressions',
  'Run Global Search integrity regressions',
  'Run warehouse execution integrity regressions',
  'Run Shopify privacy security contracts',
  'Run Shopify privacy erased-worker regression',
  'Run Shopify privacy lifecycle and erasure integration',
];

describe('full regression inventory and isolation', () => {
  jest.setTimeout(60000);
  it('keeps every baseline suite in comprehensive execution', () => {
    for (const name of mandatory) {
      const found = grouped(name);
      // Live RLS is every group's prerequisite; every other step runs exactly once.
      expect([name, found.length]).toEqual([name, name === LIVE_RLS ? groupNames.length : 1]);
      for (const entry of found) {
        expect(entry.run).toBeTruthy();
        expect(entry['continue-on-error']).toBeUndefined();
        if (mandatory.indexOf(name) > mandatory.indexOf(LIVE_RLS)) expect(entry.if).toBe(FAIL_FAST_IF);
        else expect(entry.if).toBeUndefined();
      }
    }
    const releaseA = groupedStep('Run Release A LSU compatibility regressions').run;
    for (const file of ['bulk-unit-label-issuance-l2.test.ts', 'pick-location-truth-01.test.ts',
      'pick-quantity-custody-001.test.ts', 'pick-actionable-id-001.test.ts',
      'pick-line-items-sku-001.test.ts', 'pick-unit-lineage.test.ts',
      'pack-lsu-enforcement-01.test.ts', 'free-stow-concurrency.rc02.test.ts']) {
      expect(releaseA).toContain(file);
    }
    expect(groupedStep('Run static RLS gates').run).toContain('npm run check:rls -w apps/backend');
    expect(groupedStep('Run static RLS gates').run).toContain('npm run test:rls-boundary -w apps/backend');
    for (const live of grouped(LIVE_RLS)) expect(live.run).toContain('npm run test:rls-live -w apps/backend');
  });

  it('registers exactly the regression groups the workflow runs, with the same trigger and runner', () => {
    expect(groupNames).toEqual(['rls-security', 'regression-receiving', 'regression-floor-execution', 'regression-fulfilment']);
    const reference = security.jobs['rls-security'];
    for (const name of groupNames) {
      const job = security.jobs[name];
      const regressions = job.steps.map((s: any) => s.name).filter((n: string) => mandatory.includes(n));
      expect([name, regressions]).toEqual([name, groups[name]]);
      expect(groups[name]).toContain(LIVE_RLS);
      expect(groups[name].length).toBeGreaterThan(1);
      expect(job.name).toBeUndefined();
      for (const key of ['needs', 'if', 'runs-on', 'services', 'env']) expect(job[key]).toEqual(reference[key]);
      expect(job.strategy).toBeUndefined();
      expect(job['continue-on-error']).toBeUndefined();
    }
    // A job holding certification steps outside the registry would escape every gate.
    const holders = Object.entries<any>(security.jobs).filter(([, job]) => job.steps.some((s: any) => mandatory.includes(s.name)));
    expect(holders.map(([name]) => name).sort()).toEqual([...groupNames].sort());
  });

  it('resolves every certification step to the registered test inventory', () => {
    expect(Object.keys(inventory).sort()).toEqual([...mandatory].sort());
    expect(Object.keys(metadata).sort()).toEqual([...mandatory].sort());
    for (const entry of Object.values<any>(metadata)) {
      expect(entry).toMatchObject({ domain: expect.any(String), layer: expect.stringMatching(/^L[1-5]$/),
        protectedContract: expect.any(String), requiredEnvironment: expect.any(String),
        fixtureDependencies: expect.any(Array), releaseApplicable: true });
    }
    for (const [name, checks] of Object.entries<any[]>(inventory)) {
      const run = String(groupedStep(name).run).replace(/\s+/g, ' ');
      const patterns = [...run.matchAll(/--testPathPatterns\s+(?:'([^']+)'|"([^"]+)"|([^\s]+))/g)]
        .map((match) => match[1] || match[2] || match[3]);
      const testChecks = checks.filter((check) => check.tests);
      if (!patterns.length && name !== 'Run Release A LSU compatibility regressions') {
        expect(checks).toHaveLength(1);
        expect(run).toContain(checks[0].command);
      } else {
        expect(patterns.length + (name === 'Run Release A LSU compatibility regressions' ? 1 : 0))
          .toBe(testChecks.length);
        for (const [index, check] of testChecks.entries()) {
          if (name === 'Run Release A LSU compatibility regressions') {
            for (const file of check.tests) expect(run).toContain(file);
            continue;
          }
          if (check.projects.includes('backend-integration')) expect(run).toContain('npm run test:integration');
          else for (const project of check.projects) expect(run).toContain(project);
          const output = execFileSync(path.join(root, 'node_modules/.bin/jest'),
            ['--selectProjects', ...check.projects, '--listTests', '--runInBand', '--watchman=false',
              '--testPathPatterns', patterns[index]], { cwd: root, encoding: 'utf8' });
          const actual = output.split('\n').filter((line) => line.startsWith(root)).map((line) => path.relative(root, line));
          expect(actual.sort()).toEqual([...check.tests].sort());
        }
      }
    }
  });

  it('fails fast after the first failed regression while preserving cleanup, measurement and certification', () => {
    let gatedSteps = 0;
    for (const job of groupJobs) {
      const liveIndex = job.steps.findIndex((s: any) => s.id === 'live-rls');
      expect(liveIndex).toBeGreaterThan(-1);
      expect(job.steps[liveIndex]['continue-on-error']).toBeUndefined();
      const after = job.steps.slice(liveIndex + 1);
      const gated = after.filter((s: any) => s.if === FAIL_FAST_IF);
      expect(gated.length).toBeGreaterThan(0);
      gatedSteps += gated.length;
      for (const s of after) {
        if (s.if === FAIL_FAST_IF) continue;
        // The only unconditional step after live RLS is network restoration.
        expect([s.name, s.if]).toEqual(['Restore runner network', 'always()']);
      }
      for (const s of job.steps) expect(s['continue-on-error']).toBeUndefined();
    }
    expect(gatedSteps).toBe(22);
    // No workflow may continue regression execution after a failure.
    const dir = path.join(root, '.github/workflows');
    for (const file of fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(text).not.toMatch(/\.outcome\s*==\s*'success'\s*&&\s*!cancelled\(\)/);
    }
    // Measurement stays unconditional; certification stays fail-closed.
    for (const [job, name] of [['development-gate', 'Measure CI execution'], ['release-certification', 'Measure CI execution']] as const) {
      expect(step(security.jobs[job], name).if).toBe('always()');
    }
    expect(security.jobs['release-certification'].if).toContain('always()');
    expect(security.jobs['sweep-measurement'].if).toContain('always()');
    expect(String(step(security.jobs['sweep-measurement'], 'Measure CI execution').run)).toContain('measure-run.js');
    const gate = security.jobs['development-gate'];
    expect(gate.if).toContain('always()');
    expect(String(step(gate, 'Require every selected result').run)).toContain('"$FULL_RESULT" != success');
  });

  // Jobs are independent: one group's failure never cancels or skips another.
  it('makes every gate wait for and refuse any group that did not succeed', () => {
    for (const [job, name] of [['development-gate', 'Require every selected result'],
      ['release-certification', 'Require complete exact-run verification']] as const) {
      expect(security.jobs[job].needs).toEqual(expect.arrayContaining(groupNames));
      const expression = step(security.jobs[job], name).env.FULL_RESULT;
      const passed = Object.fromEntries(groupNames.map((group) => [group, 'success']));
      expect(evaluate(expression, passed)).toBe('success');
      for (const group of groupNames) {
        for (const result of ['failure', 'cancelled', 'skipped', '']) {
          expect([job, group, result, evaluate(expression, { ...passed, [group]: result })])
            .not.toEqual([job, group, result, 'success']);
        }
      }
    }
    expect(security.jobs['sweep-measurement'].needs).toEqual(expect.arrayContaining(groupNames));
    for (const group of groupNames) expect(security.jobs[group].needs).toBe('impact-scope');
  });

  it('accounts for earlier attempts before any development, certification or UI verdict', () => {
    for (const [job, verdict] of [[security.jobs['development-gate'], 'Require every selected result'],
      [security.jobs['release-certification'], 'Require complete exact-run verification'],
      [ui.jobs['validate-modules'], 'Classify UI and contract impact']] as const) {
      const names = job.steps.map((s: any) => s.name);
      const history = step(job, 'Require accountable attempt history');
      expect(history).toBeDefined();
      expect(history.if).toBeUndefined();
      expect(history['continue-on-error']).toBeUndefined();
      expect(history.run).toBe('node scripts/ci/release-gate.js --attempt-history');
      expect(names.indexOf('Require accountable attempt history')).toBeLessThan(names.indexOf(verdict));
      expect(job.permissions).toMatchObject({ actions: 'read', checks: 'read', contents: 'read' });
    }
  });

  // REVIEW-01 F4: the deployment gate applies the retry rule, so it must be able to
  // read job annotations. It gains nothing else; the deploy job is unchanged.
  it('grants every evidence reader exactly the read access the retry rule needs', () => {
    const deploy = workflow('fly-deploy.yml');
    const readers = [security.jobs['impact-scope'], security.jobs['development-gate'], security.jobs['release-certification'],
      ui.jobs['validate-modules'], deploy.jobs['release-gate']];
    for (const job of readers) expect(job.permissions).toEqual({ actions: 'read', checks: 'read', contents: 'read' });
    expect(deploy.permissions).toBeUndefined();
    expect(deploy.jobs['migrate-and-deploy'].permissions).toBeUndefined();
  });

  // REVIEW-01 F5: measurement always runs, so a failed checkout must not make it a second failure.
  it('reports measurement as unavailable instead of failing when the checkout is missing', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-measure-contract-'));
    try {
      for (const name of ['development-gate', 'release-certification']) {
        const { run } = step(security.jobs[name], 'Measure CI execution');
        const measure = (cwd: string) => spawnSync('bash', ['-e', '-c', run], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH } as any });
        const missing = measure(directory);
        expect([name, missing.status, missing.stdout]).toEqual([name, 0, expect.stringContaining('CI_MEASUREMENT_UNAVAILABLE reason=checkout')]);
        expect(measure(root).stderr).toContain('CI_MEASUREMENT_UNAVAILABLE');
      }
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

  it('keeps disposable PostgreSQL, restricted roles, network isolation and cleanup', () => {
    for (const job of [...groupJobs, security.jobs['opening-inventory-cutover'], targeted]) {
      expect(job.services.postgres.image).toBe('postgres:16');
      expect(job.services.postgres.options).toContain('--tmpfs /var/lib/postgresql/data');
      expect(job.services.postgres.options).toContain('synchroflow.disposable-test=1');
      const names = job.steps.map((s: any) => s.name);
      for (const name of ['Block external egress for database work',
        'Provision reconnect executor/owner roles before migrations',
        'Revoke PUBLIC TEMPORARY on the CI service database',
        'Apply migrations and release assertions', 'Restore runner network']) expect(names).toContain(name);
      expect(step(job, 'Restore runner network').if).toBe('always()');
    }
  });

  it('keeps independent cutover verification and explicit certification', () => {
    const cutover = security.jobs['opening-inventory-cutover'];
    expect(cutover.name).toBe('Opening inventory cutover verification');
    expect(cutover.needs).toBe('cutover-scope');
    expect(step(cutover, 'Run S4-5 I4 cutover inclusion and opening inventory cutover regressions').run)
      .toContain('opening-inventory-cutover');
    expect(security.jobs['release-certification'].name).toBe('Comprehensive release certification');
    expect(security.on.workflow_dispatch.inputs.suite.options).toContain('certify');
  });

  it('keeps manual targeted validation before costly setup and never marks it certification', () => {
    const names = targeted.steps.map((s: any) => s.name);
    expect(names.indexOf('Validate targeted selection')).toBeLessThan(names.indexOf('Install dependencies'));
    expect(names.indexOf('Validate targeted selection')).toBeLessThan(names.indexOf('Apply migrations and release assertions'));
    expect(step(targeted, 'Run targeted regressions').run).toBe('node scripts/ci/select-db-targets.js run');
    expect(targeted.name).toContain('development only');
  });

  it('retains a complete frontend project run and cancels only superseded PRs', () => {
    expect(step(ui.jobs['validate-modules'], 'Run frontend regressions').run).toContain('--selectProjects frontend');
    expect(ui.on.pull_request.paths).toBeUndefined();
    expect(ui.on.push.paths).toBeUndefined();
    expect(step(ui.jobs['validate-modules'], 'Classify UI and contract impact').run).toContain('ui-impact.js');
    for (const w of [security, ui]) {
      expect(w.concurrency.group).toContain('github.event.pull_request.number');
      expect(w.concurrency['cancel-in-progress']).toContain("github.event_name == 'pull_request'");
    }
  });
});

test('retains all 21 required L1 release regressions', () => {
  const required = [
  "tests/integration/floor-planning/bin-occupancy-inventory-inspection.test.ts",
  "tests/integration/floor-planning/location-address-labels-mi-d24.test.ts",
  "tests/integration/floor-planning/rack-level-positions-mi-d13.test.ts",
  "tests/integration/search/global-search-categories-mi-d27.test.ts",
  "tests/integration/wms/free-stow.rc02.test.ts",
  "tests/integration/wms/pack-ui-integration-001.test.ts",
  "tests/integration/wms/recount-multi-location.test.ts",
  "tests/integration/wms/shopify-recount-correction-dispatch-rc04.test.ts",
  "tests/integration/wms/warehouse-role-boundaries-gh1222.test.ts",
  "tests/unit/backend/wms/pack-exception-cycle-foundation.test.ts",
  "tests/unit/backend/wms/problem-bin-quarantine-gate.test.ts",
  "tests/unit/backend/wms/problem-bin-registration-boundaries.test.ts",
  "tests/unit/backend/workers/registered-worker-lifecycle.test.ts",
  "tests/unit/search/global-search-ranking.test.ts",
  "tests/unit/services/data-refresh-notice-c09.test.ts",
  "tests/unit/services/location-address.mi-d22.test.ts",
  "tests/unit/services/location-product-suggestions-c12.test.ts",
  "tests/unit/services/location-product.mi-d08.test.ts",
  "tests/unit/services/rack-levels.mi-d13.test.ts",
  "tests/unit/services/warehouse-label-layout-c04.test.ts",
  "tests/unit/services/warehouse-label-long-address.mi-d24-closure.test.ts"
];
  const registered = JSON.parse(fs.readFileSync(
    path.join(root, 'scripts/ci/db-regression-targets.json'), 'utf8'
  ));
  const targets = new Set(
    Object.values<any>(registered.targets)
      .flatMap(target => target.sources)
  );
  const certification = new Set(
    Object.values<any>(registered.certificationInventory)
      .flatMap(steps => steps.flatMap((step: any) => step.tests || []))
  );
  expect(required.filter(file =>
    !targets.has(file) || !certification.has(file)
  )).toEqual([]);
});

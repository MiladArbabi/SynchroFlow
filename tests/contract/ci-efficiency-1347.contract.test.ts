// CI continuity contract: protect the existing regression inventory and safety
// boundaries while allowing the ratified architecture to reorganize steps.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const yaml = require('js-yaml');
const root = path.resolve(__dirname, '../..');
const workflow = (name: string) => yaml.load(fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8'));
const security = workflow('ci-security.yml');
const ui = workflow('ci-ui-modules.yml');
const full = security.jobs['rls-security'];
const inventory = JSON.parse(fs.readFileSync(path.join(root, 'scripts/ci/db-regression-targets.json'), 'utf8')).certificationInventory;
const metadata = JSON.parse(fs.readFileSync(path.join(root, 'scripts/ci/db-regression-targets.json'), 'utf8')).certificationMetadata;
const targeted = security.jobs['targeted-regression'];
const step = (job: any, name: string) => job.steps.find((s: any) => s.name === name);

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
  jest.setTimeout(30000);
  it('keeps every baseline suite in comprehensive execution', () => {
    for (const name of mandatory) {
      const found = full.steps.filter((s: any) => s.name === name);
      expect(found).toHaveLength(1);
      expect(found[0].run).toBeTruthy();
      expect(found[0]['continue-on-error']).toBeUndefined();
      if (mandatory.indexOf(name) > mandatory.indexOf('Run live RLS and endpoint regressions')) {
        expect(found[0].if).toBe(FAIL_FAST_IF);
      } else expect(found[0].if).toBeUndefined();
    }
    const releaseA = step(full, 'Run Release A LSU compatibility regressions').run;
    for (const file of ['bulk-unit-label-issuance-l2.test.ts', 'pick-location-truth-01.test.ts',
      'pick-quantity-custody-001.test.ts', 'pick-actionable-id-001.test.ts',
      'pick-line-items-sku-001.test.ts', 'pick-unit-lineage.test.ts',
      'pack-lsu-enforcement-01.test.ts', 'free-stow-concurrency.rc02.test.ts']) {
      expect(releaseA).toContain(file);
    }
    expect(step(full, 'Run static RLS gates').run).toContain('npm run check:rls -w apps/backend');
    expect(step(full, 'Run static RLS gates').run).toContain('npm run test:rls-boundary -w apps/backend');
    expect(step(full, 'Run live RLS and endpoint regressions').run).toContain('npm run test:rls-live -w apps/backend');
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
      const run = String(step(full, name).run).replace(/\s+/g, ' ');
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
    const liveIndex = full.steps.findIndex((s: any) => s.id === 'live-rls');
    expect(liveIndex).toBeGreaterThan(-1);
    expect(full.steps[liveIndex]['continue-on-error']).toBeUndefined();
    const after = full.steps.slice(liveIndex + 1);
    const gated = after.filter((s: any) => s.if === FAIL_FAST_IF);
    expect(gated).toHaveLength(22);
    for (const s of after) {
      if (s.if === FAIL_FAST_IF) continue;
      // The only unconditional step after live RLS is network restoration.
      expect([s.name, s.if]).toEqual(['Restore runner network', 'always()']);
    }
    for (const s of full.steps) expect(s['continue-on-error']).toBeUndefined();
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

  it('keeps disposable PostgreSQL, restricted roles, network isolation and cleanup', () => {
    for (const job of [full, security.jobs['opening-inventory-cutover'], targeted]) {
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

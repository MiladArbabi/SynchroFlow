import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';

const root = path.resolve(__dirname, '../..');
const registry = JSON.parse(fs.readFileSync(path.join(root, 'scripts/ci/db-regression-targets.json'), 'utf8'));
const { classifyFiles, classifyRange, lastSuccessfulCheckSha } = require('../../scripts/ci/impact-selection.js');
const { importClosure, cutoverDependencies } = require('../../scripts/ci/cutover-impact.js');
const { classify: classifyUi, frontendInventory, selectFrontendTests } = require('../../scripts/ci/ui-impact.js');
const { measure } = require('../../scripts/ci/measure-run.js');

describe('CI efficiency v2 safety contract', () => {
  jest.setTimeout(30000);
  it('registers every frontend suite and selects domain consumers without defaulting to full', () => {
    const inventory = frontendInventory();
    // Completeness is enforced against the frontend Jest project itself
    // (ci-impact-selection-rc2.contract), not a hand-maintained count.
    expect(Object.values<string[]>(inventory.groups).flat().sort()).toEqual(inventory.files);
    expect(Object.keys(inventory.groups).sort()).toEqual(['core', ...registry.frontendGroups].sort());
    const selected = selectFrontendTests(['modules/wms/src/ui/pages/WmsModuleFT2.tsx']);
    expect(selected.mode).toBe('targeted');
    expect(selected.files.length).toBeLessThan(inventory.files.length);
    expect(selected.files).toContain('tests/unit/ui/wms/WmsModuleFT2.operations-lifecycle-ia.test.tsx');
    expect(selected.files).toContain('tests/unit/ui/wms/unit-label-entry-l2.test.tsx');
    expect(inventory.groups['free-scan']).toHaveLength(3);
    const freeScan = selectFrontendTests([
      'apps/frontend/src/runtime/freeScan/FreeScanExecutionProvider.tsx'
    ]);
    expect(freeScan.files).toEqual(
      expect.arrayContaining(inventory.groups['free-scan'])
    );
  });

  it('keeps certification-mandatory suites in the inventory but selects them only when impacted', () => {
    const { MANDATORY } = require('../../scripts/ci/ui-impact.js');
    const inventory = frontendInventory();
    const floorPlanning = inventory.groups['floor-planning'];
    expect(MANDATORY).toHaveLength(11);
    expect(floorPlanning).toEqual(expect.arrayContaining([
      'tests/unit/ui/floor-planning/CanvasEditor.rackLevels-mi-d13-closure.test.tsx',
      'tests/unit/ui/floor-planning/FloorPlanningModuleFT2.address-mi-d23.test.tsx',
      'tests/unit/ui/floor-planning/FloorPlanningModuleFT2.product-search-c12.test.tsx',
      'tests/unit/ui/floor-planning/FloorPlanningModuleFT2.product-search-mi-d08.test.tsx',
      'tests/unit/ui/floor-planning/FloorPlanningModuleFT2.search-location-mi-d21.test.tsx',
      'tests/unit/ui/floor-planning/PrintPreviewPanel.layout-c04.test.tsx',
      'tests/unit/ui/floor-planning/floorPlanningStockPulses.rack-levels-mi-d18.test.ts'
    ]));
    for (const file of [...MANDATORY, ...floorPlanning]) expect(inventory.files).toContain(file);
    const unrelated = selectFrontendTests(['modules/alerts/src/ui/index.ts']);
    expect(unrelated.mode).toBe('targeted');
    for (const file of [...MANDATORY, ...floorPlanning]) expect(unrelated.files).not.toContain(file);
    expect(selectFrontendTests(['modules/floor-planning/src/ui/index.ts']).files).toEqual(expect.arrayContaining(floorPlanning));
  });

  it('refuses ratified retired suites without a new disposition', () => {
    const { RETIRED } = require('../../scripts/ci/ui-impact.js');
    expect(RETIRED).toHaveLength(38);
    expect(RETIRED).toEqual(expect.arrayContaining([
      'tests/unit/ui/commercial-access/purchasing-sourcing-direct-gate-ux.test.ts',
      'tests/unit/ui/products/replenishment-screen.test.tsx',
      'tests/unit/ui/suppliers-portal/SourcingTargetedActions.test.tsx',
      'tests/unit/ui/suppliers-portal/SourcingTargetedMode.test.tsx',
      'tests/unit/ui/suppliers-portal/SourcingWorklist.test.tsx',
    ]));
    for (const file of RETIRED) expect(fs.existsSync(path.join(root, file))).toBe(false);
    for (const [key, entry] of Object.entries<any>(registry.frontendRetirements)) {
      if (key === '_comment') continue;
      for (const file of entry.replacement || []) expect(fs.existsSync(path.join(root, file))).toBe(true);
    }
  });

  it('fails closed for shared UI and unknown frontend dependencies', () => {
    expect(selectFrontendTests(['modules/ui-ft2/src/layout/FT2Row.tsx']).mode).toBe('full');
    expect(selectFrontendTests(['apps/frontend/src/unknown/new.ts']).mode).toBe('full');
    expect(classifyUi(['tests/unit/frontend/qzPrint.test.ts'])).toMatchObject({ frontend: true });
  });

  it('runs the selected test inventory while certification retains the full project', () => {
    const ui = fs.readFileSync(path.join(root, '.github/workflows/ci-ui-modules.yml'), 'utf8');
    const release = fs.readFileSync(path.join(root, '.github/workflows/ci-security.yml'), 'utf8');
    expect(ui).toContain('ui-selected-tests.json');
    expect(ui).toContain('--runTestsByPath "${tests[@]}"');
    expect(release).toContain('jest --selectProjects frontend --runInBand --watchman=false');
  });
  it('registers source-backed impact metadata for every existing regression group', () => {
    for (const [id, target] of Object.entries<any>(registry.targets)) {
      expect(target).toMatchObject({ domain: expect.any(String), sources: expect.any(Array), layer: expect.any(String) });
      expect(target.sources.length).toBeGreaterThan(0);
      expect(target.requiredEnvironment).toContain('disposable-postgres');
      expect(target.releaseApplicability).toBe('full-certification-and-development');
      expect(id).toBeTruthy();
    }
  });

  it('keeps every targeted command mapped to exactly its current Jest test inventory', () => {
    for (const [id, target] of Object.entries<any>(registry.targets)) {
      const actual = new Set<string>();
      for (const argv of target.commands) {
        const exactIndex = argv.indexOf('--runTestsByPath');
        const patternIndex = argv.indexOf('--testPathPatterns');
        expect((exactIndex >= 0) !== (patternIndex >= 0)).toBe(true);
        const selection = exactIndex >= 0
          ? argv.slice(exactIndex)
          : argv.slice(patternIndex, patternIndex + 2);
        expect(selection.length).toBeGreaterThan(1);
        const project = argv.includes('backend-legacy') ? 'backend-legacy' : 'backend-integration';
        const output = execFileSync(path.join(root, 'node_modules/.bin/jest'),
          ['--selectProjects', project, '--listTests', '--runInBand', '--watchman=false', ...selection],
          { cwd: root, encoding: 'utf8' });
        for (const line of output.split('\n').filter((s) => s.startsWith(root))) actual.add(path.relative(root, line));
      }
      expect([...actual].sort()).toEqual([...target.sources].sort());
      expect(actual.size).toBeGreaterThan(0);
      expect(id).toBeTruthy();
    }
  });

  it('backs every downstream consumer edge with a common imported source', () => {
    for (const [id, target] of Object.entries<any>(registry.targets)) {
      const closure = importClosure(target.sources, new Set()).files;
      for (const consumer of target.consumers) {
        const evidence = target.consumerEvidence[consumer];
        expect(evidence).toBeTruthy();
        expect(closure.has(evidence)).toBe(true);
        expect(importClosure(registry.targets[consumer].sources, new Set()).files.has(evidence)).toBe(true);
      }
      expect(id).toBeTruthy();
    }
  });

  it('keeps comprehensive certification separate from targeted development evidence', () => {
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/ci-security.yml'), 'utf8');
    const gate = fs.readFileSync(path.join(root, 'scripts/ci/release-gate.js'), 'utf8');
    expect(workflow).toContain('release-certification:');
    expect(gate).toContain("CERTIFICATION_JOB = 'Comprehensive release certification'");
  });

  it('selects exact registered tests and transitive consumers deterministically', () => {
    expect(classifyFiles(['tests/integration/floor-planning/location-hierarchy-1305.test.ts']).selected.map(([id]: any) => id))
      .toEqual(['floor-planning-s2a', 'gh1305-hierarchy', 'stow-barcode-projection']);
    expect(classifyFiles(['tests/integration/fresh-install-release-path.test.ts']).mode).toBe('targeted');
    expect(classifyFiles(['tests/integration/suppliers/sourcing-targeted-contract.test.ts']).mode).toBe('full');
    const cutoverTest = 'tests/integration/inventory/opening-inventory-cutover.service.test.ts';
    expect(classifyFiles([cutoverTest]).mode).toBe('none');
    expect(cutoverDependencies().files.has(cutoverTest)).toBe(true);
  });

  it.each([
    ['apps/backend/migrations/20261129120000_0239_fulfillment_increment_and_authorized_regression.ts', 'full'],
    ['apps/backend/src/services/wms/pick.service.ts', 'full'],
    ['tests/integration/lifecycle/unknown.test.ts', 'full'],
    // RC2: a fixture whose every full-mode importer is registered selects those targets.
    ['tests/integration/lifecycle/shopify-sync-authority.fixture.ts', 'targeted'],
    ['scripts/ci/impact-selection.js', 'full'],
    // Milestone A: the contract job owns CI policy and agent instructions (asserted below).
    ['docs/blueprints/ci_cd_decision_contract.md', 'none'],
    ['docs/help.md', 'none'],
    ['apps/marketing/src/page.tsx', 'none'],
  ])('classifies %s conservatively', (file, mode) => {
    expect(classifyFiles([file]).mode).toBe(mode);
  });

  // The Short Pick fixture's targeted Pick → Pack selection is proven in
  // ci-impact-selection-rc2.contract; source reaching security-only suites stays full.
  it.each([
    'apps/backend/src/services/wms/pickRecovery.service.ts',
    'apps/backend/src/services/inventory/locationHierarchy.service.ts',
    'apps/backend/src/services/shopify/shopifyOAuthAcquisition.service.ts',
    'apps/backend/migrations/20261129120000_0239_fulfillment_increment_and_authorized_regression.ts',
    'packages/backend-core/src/middleware/auth.middleware.ts',
  ])('covers cross-domain and Release A safety inputs with the complete fallback: %s', (file) => {
    const result = classifyFiles([file]);
    expect(result.mode).toBe('full');
    expect(result.selected.map(([id]: any) => id)).toEqual(Object.keys(registry.targets).sort());
  });

  it('routes registered Release A tests to their exact targeted command', () => {
    const files = registry.certificationInventory[
      'Run Release A LSU compatibility regressions'
    ][0].tests;

    for (const file of files) {
      const result = classifyFiles([file]);
      expect(result.mode).toBe('targeted');
      // Release A Pick coverage carries its source-backed Pack consumers (RC2).
      expect(result.selected.map(([id]: any) => id))
        .toEqual(['release-a-lsu', 'ship-ops-s1-parcel', 'smb-merchant-stress']);
      expect(result.full).toEqual([]);
    }
  });

  it('fails closed on ambiguous ancestry', () => {
    expect(() => classifyRange('', 'a'.repeat(40))).toThrow();
  });

  // GitHub lists every job of the workflow in each attempt.
  const securityJobs = (gate: any) => {
    const names: string[] = require('../../scripts/ci/release-gate.js').WORKFLOW_JOBS['.github/workflows/ci-security.yml'];
    return { total_count: names.length, jobs: names.map((name) => name === gate.name ? gate : { name, run_attempt: 1, conclusion: 'skipped', steps: [] }) };
  };

  it('reuses only a successful ancestor check from an earlier run', async () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async (url: any) => ({
      ok: true,
      json: async () => String(url).includes('/runs?')
        ? { workflow_runs: [
          { id: 8, head_sha: head, status: 'completed', event: 'push', run_attempt: 1, path: '.github/workflows/ci-security.yml', conclusion: 'success' },
          { id: 7, head_sha: head, status: 'completed', event: 'push', run_attempt: 1, path: '.github/workflows/ci-security.yml' },
        ] }
        : securityJobs({ name: 'Development verification gate', run_attempt: 1, conclusion: String(url).includes('/8/') ? 'success' : 'failure',
          steps: [{ name: 'Require every selected result', conclusion: 'success' }] }),
    } as any));
    try {
      await expect(lastSuccessfulCheckSha('owner/repo', 'token', head, 9,
        'ci-security.yml', 'Development verification gate')).resolves.toBe(head);
    } finally { fetchMock.mockRestore(); }
  });

  it('refuses reuse after a newer failed check on the same SHA', async () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async (url: any) => ({
      ok: true,
      json: async () => String(url).includes('/runs?')
        ? { workflow_runs: [
          { id: 8, head_sha: head, status: 'completed', event: 'push', run_attempt: 1, path: '.github/workflows/ci-security.yml', conclusion: 'failure' },
          { id: 7, head_sha: head, status: 'completed', event: 'push', run_attempt: 1, path: '.github/workflows/ci-security.yml' },
        ] }
        : securityJobs({ name: 'Development verification gate', run_attempt: 1, conclusion: String(url).includes('/8/') ? 'failure' : 'success',
          steps: [{ name: 'Require every selected result', conclusion: 'success' }] }),
    } as any));
    try {
      await expect(lastSuccessfulCheckSha('owner/repo', 'token', head, 9,
        'ci-security.yml', 'Development verification gate')).rejects.toThrow('unresolved');
    } finally { fetchMock.mockRestore(); }
  });

  it('never uses a green rerun of a failed check as a verified base', async () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const attempt = (run_attempt: number, conclusion: string) => ({ id: run_attempt, name: 'validate-modules', run_attempt, conclusion,
      steps: [{ name: 'Run frontend regressions', conclusion }] });
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async (url: any) => ({
      ok: true, text: async () => '',
      json: async () => String(url).includes('/runs?')
        ? { workflow_runs: [{ id: 8, head_sha: head, status: 'completed', event: 'push', run_attempt: 2, path: '.github/workflows/ci-ui-modules.yml', conclusion: 'success' }] }
        : String(url).includes('/attempts/') ? { status: 'completed', conclusion: 'failure' }
        : { total_count: 2, jobs: [attempt(2, 'success'), attempt(1, 'failure')] },
    } as any));
    try {
      await expect(lastSuccessfulCheckSha('owner/repo', 'token', head, 9, 'ci-ui-modules.yml', 'validate-modules'))
        .rejects.toThrow('unresolved');
    } finally { fetchMock.mockRestore(); }
  });

  // A reused or not-applicable main check skips its conditional steps. It stays
  // a valid base only when its verdict step accounted for them.
  it('accepts a main UI check with skipped steps only through its verdict', async () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const { UI_EVIDENCE } = require('../../scripts/ci/ui-impact.js');
    const check = async (steps: any[], conclusion = 'success') => {
      const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async (url: any) => ({
        ok: true, json: async () => String(url).includes('/runs?')
          ? { workflow_runs: [{ id: 8, head_sha: head, status: 'completed', event: 'push', run_attempt: 1, path: '.github/workflows/ci-ui-modules.yml', conclusion }] }
          : { total_count: 1, jobs: [{ id: 1, name: 'validate-modules', run_attempt: 1, conclusion: 'success', steps }] },
      } as any));
      try {
        return await lastSuccessfulCheckSha('owner/repo', 'token', head, 9, 'ci-ui-modules.yml', 'validate-modules', UI_EVIDENCE.complete);
      } catch { return null; } finally { fetchMock.mockRestore(); }
    };
    const skipped = { name: 'Run frontend regressions', conclusion: 'skipped' };
    const verdict = { name: 'Require selected UI verification', conclusion: 'success' };
    expect(await check([skipped, verdict])).toBe(head);
    expect(await check([skipped])).toBeNull();
    // REVIEW-01 F2: GitHub's run result must agree with the listed jobs.
    expect(await check([skipped, verdict], 'failure')).toBeNull();
    expect(await check([{ name: 'Classify UI and contract impact', conclusion: 'skipped' }, verdict])).toBeNull();
    expect(await check([{ name: 'Run frontend regressions', conclusion: 'success' }])).toBe(head);
  });

  it('keeps stable development gate outcomes and full weekly sweeps', () => {
    const yaml = require('js-yaml');
    const workflow = yaml.load(fs.readFileSync(path.join(root, '.github/workflows/ci-security.yml'), 'utf8'));
    expect(workflow.on.pull_request.paths).toBeUndefined();
    expect(workflow.on.push.paths).toBeUndefined();
    expect(workflow.on.schedule).toHaveLength(1);
    expect(workflow.jobs['development-gate'].name).toBe('Development verification gate');
    expect(workflow.jobs['development-gate'].if).toContain('always()');
    expect(workflow.jobs['release-certification'].if).toContain("inputs.suite == 'certify'");
  });

  it('keeps UI checks stable and classifies unrelated changes explicitly', () => {
    expect(classifyUi(['docs/help.md'])).toMatchObject({ contract: false, frontend: false });
    expect(classifyUi(['apps/marketing/src/page.tsx'])).toMatchObject({ contract: false, frontend: false });
    expect(classifyUi(['apps/backend/src/db.ts'])).toMatchObject({ contract: true, frontend: false });
    expect(classifyUi(['apps/frontend/src/App.tsx'])).toMatchObject({ contract: true, frontend: true });
    expect(classifyUi(['scripts/ci/ui-impact.js'])).toMatchObject({ contract: true, frontend: true });
    expect(classifyUi(['unknown/file'])).toMatchObject({ contract: true, frontend: true });
    for (const file of ['docs/blueprints/ci_cd_decision_contract.md', 'docs/agent_directives/engineering_workflow.md',
      'docs/agent_directives/agent_operation_guidelines.md', 'AGENTS.md', 'CLAUDE.md']) {
      expect([file, classifyUi([file])]).toMatchObject([file, { contract: true, frontend: false }]);
    }
  });

  it('keeps production dispatch SHA-bound, manual and post-deploy verified', () => {
    const yaml = require('js-yaml');
    const deploy = yaml.load(fs.readFileSync(path.join(root, '.github/workflows/fly-deploy.yml'), 'utf8'));
    expect(deploy.on.push).toBeUndefined();
    expect(deploy.on.workflow_dispatch.inputs.expected_sha.required).toBe(true);
    expect(deploy.concurrency).toEqual({ group: 'fly-production-deploy', 'cancel-in-progress': false });
    expect(deploy.jobs['migrate-and-deploy'].needs).toBe('release-gate');
    expect(deploy.jobs['migrate-and-deploy'].concurrency).toBe('deploy-group');
    const steps = deploy.jobs['migrate-and-deploy'].steps;
    expect(steps.find((s: any) => s.name === 'Deploy runtime').run).toContain('SOURCE_SHA="$EXPECTED_SHA"');
    expect(steps.find((s: any) => s.name === 'Verify deployed revision and runtime health').run)
      .toContain('grep -Fx "$EXPECTED_SHA"');
    expect(fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8')).toContain('/app/REVISION');
  });

  it('verifies the revision on every running application machine', () => {
    const { selectRunningAppMachines } = require('../../scripts/ci/select-fly-machines.js');
    const machines = [
      { id: 'a'.repeat(16), state: 'started', config: { metadata: { fly_process_group: 'app' } } },
      { id: 'b'.repeat(16), state: 'started', config: { metadata: { fly_process_group: 'app' } } },
      { id: 'c'.repeat(16), state: 'stopped', config: { metadata: { fly_process_group: 'app' } } },
      { id: 'd'.repeat(16), state: 'started', config: { metadata: { fly_process_group: 'worker' } } },
    ];
    expect(selectRunningAppMachines(machines)).toEqual(['a'.repeat(16), 'b'.repeat(16)]);
    expect(selectRunningAppMachines([{ id: 'd5683003add8e9', state: 'started',
      config: { metadata: { fly_process_group: 'app' } } }])).toEqual(['d5683003add8e9']);
    expect(() => selectRunningAppMachines([{ id: 'a'.repeat(16), state: 'mystery' }])).toThrow();
    expect(() => selectRunningAppMachines([])).toThrow();
    const deploy = fs.readFileSync(path.join(root, '.github/workflows/fly-deploy.yml'), 'utf8');
    expect(deploy).toContain('flyctl machine list --json');
    expect(deploy).toContain('--machine "$machine_id"');
  });

  it('fails the post-deploy shell if either running app Machine has the wrong revision', () => {
    const yaml = require('js-yaml');
    const workflow = yaml.load(fs.readFileSync(path.join(root, '.github/workflows/fly-deploy.yml'), 'utf8'));
    const script = workflow.jobs['migrate-and-deploy'].steps.find((s: any) =>
      s.name === 'Verify deployed revision and runtime health').run;
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fly-revision-contract-'));
    const IMAGE = 'registry.fly.io/synchroflow:deployment-1';
    const machine = (id: string, state: string, image = IMAGE) =>
      ({ id, state, config: { image, metadata: { fly_process_group: 'app' } } });
    const machines = [machine('a'.repeat(16), 'started'), machine('b'.repeat(16), 'started')];
    try {
      fs.writeFileSync(path.join(directory, 'machines.json'), JSON.stringify(machines));
      fs.writeFileSync(path.join(directory, 'flyctl'), `#!/bin/sh
if [ "$1" = status ]; then exit 0; fi
if [ "$1" = machine ] && [ "$2" = list ]; then
  n=$(cat "$COUNTER" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$COUNTER"
  if [ -n "$STOPPED_JSON" ] && [ "$n" -le "\${STOPPED_LISTS:-0}" ]; then cat "$STOPPED_JSON"; else cat "$MACHINES_JSON"; fi
  exit 0
fi
if [ "$1" = ssh ] && [ "$2" = console ]; then
  cat > /dev/null  # like the real client, consume stdin
  while [ "$#" -gt 0 ]; do
    if [ "$1" = --machine ]; then shift; id="$1"; break; fi
    shift
  done
  if [ "$id" = "$BAD_MACHINE" ]; then echo wrong; else echo "$EXPECTED_SHA"; fi
  exit 0
fi
exit 2
`);
      fs.writeFileSync(path.join(directory, 'curl'), '#!/bin/sh\nexit 0\n');
      fs.writeFileSync(path.join(directory, 'sleep'), '#!/bin/sh\nexit 0\n');
      for (const tool of ['flyctl', 'curl', 'sleep']) fs.chmodSync(path.join(directory, tool), 0o755);
      fs.writeFileSync(path.join(directory, 'stopped.json'), JSON.stringify(machines.map((m) => ({ ...m, state: 'stopped' }))));
      fs.writeFileSync(path.join(directory, 'mixed.json'), JSON.stringify([machines[0], machine('b'.repeat(16), 'stopped', 'old-image')]));
      const summary = path.join(directory, 'summary.md');
      const run = (env: Record<string, string>) => {
        fs.rmSync(path.join(directory, 'counter'), { force: true });
        return spawnSync('bash', ['-c', script], { cwd: root, env: { ...process.env, PATH: `${directory}:${process.env.PATH}`,
          MACHINES_JSON: path.join(directory, 'machines.json'), COUNTER: path.join(directory, 'counter'),
          GITHUB_STEP_SUMMARY: summary, GITHUB_RUN_ID: '1', EXPECTED_SHA: 'c'.repeat(40), RECOVERY_VERIFY_ONLY: 'false', BAD_MACHINE: '', ...env } }).status;
      };
      expect(run({})).toBe(0);
      expect(fs.readFileSync(summary, 'utf8')).toMatch(/VERIFIED_MACHINE=a{16}[\s\S]*VERIFIED_IMAGE=registry[\s\S]*HEALTH=PASS/);
      expect(run({ BAD_MACHINE: 'b'.repeat(16) })).not.toBe(0);
      // GH-1076: Machines stopped when verification starts are woken and then verified.
      expect(run({ STOPPED_JSON: path.join(directory, 'stopped.json'), STOPPED_LISTS: '3' })).toBe(0);
      expect(run({ STOPPED_JSON: path.join(directory, 'stopped.json'), STOPPED_LISTS: '99' })).not.toBe(0);
      expect(run({ MACHINES_JSON: path.join(directory, 'mixed.json') })).not.toBe(0);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

  it('measures elapsed, runner, setup, retry and critical-path time separately', async () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 12, 10, minute)).toISOString();
    const steps = (from: number, setup: number, to: number) => [
      { name: 'Install dependencies', started_at: at(from), completed_at: at(from + setup) },
      { name: 'Run live RLS and endpoint regressions', started_at: at(from + setup), completed_at: at(to) }];
    const jobs = [
      { name: 'rls-security', run_attempt: 1, started_at: at(1), completed_at: at(11), steps: steps(1, 3, 11) },
      { name: 'regression-receiving', run_attempt: 1, started_at: at(1), completed_at: at(6), steps: steps(1, 2, 6) },
      // Attempt 2 re-executes one job and carries the other over with its original times.
      { name: 'rls-security', run_attempt: 2, started_at: at(1), completed_at: at(11), steps: steps(1, 3, 11) },
      { name: 'regression-receiving', run_attempt: 2, started_at: at(20), completed_at: at(28), steps: steps(20, 2, 28) },
      { name: 'Development verification gate', run_attempt: 2, started_at: at(28), completed_at: null, steps: [] },
    ];
    const urls: string[] = [];
    const fetcher = async (url: string) => { urls.push(url); return { ok: true, json: async () => url.includes('/jobs?')
      ? { total_count: jobs.length, jobs } : { created_at: at(0), run_attempt: 2 } }; };
    const result = await measure({ repository: 'owner/repo', runId: '123', token: 'test', fetcher, now: Date.UTC(2026, 11, 12, 10, 30) });
    expect(urls.some((url) => url.includes('filter=all'))).toBe(true);
    expect(result).toMatchObject({ runnerMinutes: 23, retryMinutes: 8, setupMinutes: 7, elapsedMinutes: 30,
      criticalJob: 'rls-security', criticalMinutes: 10, measuredJobs: 3, attempts: 2 });
    await expect(measure({ repository: 'owner/repo', runId: '123', token: 'test',
      fetcher: async (url: string) => ({ ok: true, json: async () => url.includes('/jobs?')
        ? { total_count: 2, jobs: [] } : { created_at: at(0), run_attempt: 1 } }),
    })).rejects.toThrow('truncated');
  });
});

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// #1360 RC2 — conservative automatic change-impact selection (D02, D03, D04, D10).
const root = path.resolve(__dirname, '../..');
const registry = JSON.parse(fs.readFileSync(path.join(root, 'scripts/ci/db-regression-targets.json'), 'utf8'));
const { classifyFiles, reachedSuites, dependencyMap } = require('../../scripts/ci/impact-selection.js');
const { importClosure } = require('../../scripts/ci/cutover-impact.js');
const { frontendInventory, selectFrontendTests, RETIRED } = require('../../scripts/ci/ui-impact.js');
const { parseTargets, loadAllowlist } = require('../../scripts/ci/select-db-targets.js');

const SHORT_PICK_FIXTURE = 'tests/integration/wms/pick-assign-sf-01.fixture.ts';
const PACK_RECOVERY = 'tests/integration/wms/pack-recovery-certification.test.ts';
const PACK_METERING = 'tests/integration/wms/pack-commercial-b1-order-metering.test.ts';
const ids = (result: any) => result.selected.map(([id]: [string]) => id);
const selectedSources = (result: any) => new Set(ids(result).flatMap((id: string) => registry.targets[id].sources));
const allTargetIds = () => Object.keys(registry.targets).sort();

describe('RC2 impact selection — Adaptive/Short Pick → Pack recovery and metering', () => {
  jest.setTimeout(120000);

  it('registers the Pick → Pack edge with source-backed evidence', () => {
    const pick = registry.targets['release-a-lsu'];
    expect(pick.consumers).toEqual(expect.arrayContaining(['smb-merchant-stress', 'ship-ops-s1-parcel']));
    expect(pick.consumerEvidence['smb-merchant-stress']).toBe(SHORT_PICK_FIXTURE);
    expect(registry.targets['smb-merchant-stress'].sources).toEqual(expect.arrayContaining([PACK_RECOVERY, PACK_METERING]));
  });

  it('a Short Pick fixture change selects Pick and its Pack recovery/metering consumers, targeted', () => {
    const result = classifyFiles([SHORT_PICK_FIXTURE]);
    expect(result.mode).toBe('targeted');
    expect(ids(result)).toEqual(expect.arrayContaining(['release-a-lsu', 'smb-merchant-stress', 'ship-ops-s1-parcel']));
    for (const suite of [PACK_RECOVERY, PACK_METERING]) expect(selectedSources(result).has(suite)).toBe(true);
    expect(result.selected.find(([id]: [string]) => id === 'smb-merchant-stress')[1]).toContain(SHORT_PICK_FIXTURE);
  });

  it('every full-mode suite that imports the Short Pick fixture is covered by the targeted selection', () => {
    const result = classifyFiles([SHORT_PICK_FIXTURE]);
    const importers = execFileSync('git', ['grep', '-l', 'pick-assign-sf-01.fixture', '--', 'tests/integration'],
      { cwd: root, encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.test.ts'));
    const fullMode = new Set<string>([
      ...Object.values<any>(registry.targets).flatMap((t) => t.sources),
      ...Object.values<any>(registry.certificationInventory).flatMap((steps) => steps.flatMap((s: any) => s.tests || [])),
    ]);
    const covered = selectedSources(result);
    for (const suite of importers.filter((s) => fullMode.has(s))) expect(covered.has(suite)).toBe(true);
  });

  it('a Pick regression test change also selects its Pack consumers', () => {
    const result = classifyFiles(['tests/integration/wms/pick-location-truth-01.test.ts']);
    expect(result.mode).toBe('targeted');
    expect(ids(result)).toEqual(expect.arrayContaining(['release-a-lsu', 'smb-merchant-stress']));
  });

  it('an Adaptive Pick service change whose closure reaches security-only gates falls back to full (superset incl. Pack)', () => {
    const result = classifyFiles(['apps/backend/src/services/wms/pickLocationTruth.service.ts']);
    expect(result.mode).toBe('full');
    expect(ids(result)).toEqual(allTargetIds());
    expect(result.full.join('\n')).toMatch(/pickLocationTruth\.service\.ts: .*(unmapped|security)/);
  });
});

describe('RC2 impact selection — fixtures, consumers and fallback', () => {
  jest.setTimeout(120000);

  it('selects fixture consumers from the live import closure', () => {
    const result = classifyFiles(['tests/integration/wms/receive-recovery-sync-eligibility.fixture.ts']);
    expect(result.mode).toBe('targeted');
    expect(ids(result)).toEqual(['s4-2-held-unit', 'warehouse-execution-integrity']);
  });

  it('a fixture with no registered full-mode consumer falls back to full', () => {
    expect(classifyFiles(['tests/integration/wms/label-intelligence-s3.fixture.ts']).mode).toBe('full');
  });

  it.each([
    'apps/backend/migrations/0999_example.ts',
    'apps/backend/src/middleware/require-action.middleware.ts',
    'apps/backend/src/api/wms/wms.routes.ts',
    'apps/backend/src/bootstrap/express.ts',
    'apps/backend/src/security/anything.ts',
    'apps/backend/src/db.ts',
    'packages/backend-core/src/index.ts',
    'modules/shared/src/index.ts',
    'tests/setup/backend-integration-db-safety.js',
    'scripts/with-test-db.js',
    'scripts/ci/impact-selection.js',
    'scripts/ci/db-regression-targets.json',
    '.github/workflows/ci-security.yml',
    'package-lock.json',
    'Dockerfile',
    'unknown/new-area/file.txt',
    'apps/backend/src/services/wms/deleted-in-this-change.service.ts',
  ])('shared, security or unknown input %s keeps the full security inventory', (file) => {
    const result = classifyFiles([file]);
    expect(result.mode).toBe('full');
    expect(ids(result)).toEqual(allTargetIds());
  });

  it('UI-module source not imported by any backend suite is owned by the UI workflow', () => {
    const result = classifyFiles(['modules/wms/src/ui/pages/WmsModuleFT2.tsx']);
    expect(result.mode).toBe('none');
    expect(result.omitted.join('\n')).toContain('modules/wms/src/ui/pages/WmsModuleFT2.tsx');
  });

  it('one full-impact file makes the whole range full; documentation does not', () => {
    expect(classifyFiles([SHORT_PICK_FIXTURE, 'docs/x.md']).mode).toBe('targeted');
    expect(classifyFiles([SHORT_PICK_FIXTURE, 'apps/backend/migrations/0999_example.ts']).mode).toBe('full');
  });

  it('never selects the cutover group through the targeted job', () => {
    for (const file of [SHORT_PICK_FIXTURE, 'tests/integration/lifecycle/shopify-sync-authority.fixture.ts']) {
      const result = classifyFiles([file]);
      if (result.mode === 'targeted') expect(ids(result)).not.toContain('opening-inventory-cutover');
    }
  });

  it('is deterministic and explains every decision', () => {
    const a = classifyFiles([SHORT_PICK_FIXTURE, 'docs/x.md']);
    const b = classifyFiles(['docs/x.md', SHORT_PICK_FIXTURE]);
    expect(a).toEqual(b);
    expect(a.omitted.some((r: string) => r.startsWith('docs/x.md'))).toBe(true);
  });

  it('every registered consumer edge resolves to a known target and the selector accepts every id', () => {
    const allowlist = loadAllowlist();
    for (const [id, target] of Object.entries<any>(registry.targets)) {
      for (const consumer of target.consumers) expect(registry.targets[consumer]).toBeTruthy();
      expect(parseTargets(id, allowlist)).toEqual([id]);
    }
  });

  it('represents command-only security gates so createApp() inputs can never be targeted', () => {
    const gates = registry.impactPolicy.commandGateEntries;
    for (const step of ['Run static RLS gates', 'Run live RLS and endpoint regressions']) {
      expect(registry.certificationInventory[step]).toBeTruthy();
      for (const entry of gates[step]) expect(fs.existsSync(path.join(root, entry))).toBe(true);
    }
    expect(reachedSuites('apps/backend/src/services/wms/pickLocationTruth.service.ts'))
      .toContain('gate:Run live RLS and endpoint regressions');
    expect(reachedSuites(SHORT_PICK_FIXTURE).filter((s: string) => s.startsWith('gate:'))).toEqual([]);
  });

  it('declares the shared/security full-path policy in the canonical registry', () => {
    expect(Array.isArray(registry.impactPolicy?.alwaysFull)).toBe(true);
    expect(registry.impactPolicy.alwaysFull.length).toBeGreaterThan(5);
    for (const pattern of registry.impactPolicy.alwaysFull) expect(() => new RegExp(pattern)).not.toThrow();
  });
});

describe('RC2 frontend coverage enforcement', () => {
  jest.setTimeout(120000);

  it('the selector inventory is exactly the suites the frontend Jest project runs', () => {
    const listed = execFileSync(path.join(root, 'node_modules/.bin/jest'),
      ['--selectProjects', 'frontend', '--listTests', '--watchman=false'], { cwd: root, encoding: 'utf8' })
      .split('\n').filter((line) => line.startsWith(root)).map((line) => path.relative(root, line)).sort();
    expect(listed.length).toBeGreaterThan(0);
    expect(frontendInventory().files).toEqual(listed);
  });

  it('selects all ten inventory treatment cases alongside purchasing evidence', () => {
    const args = registry.targets['stock-supply-01'].commands[0];
    const pattern = new RegExp(args[args.indexOf('--testNamePattern') + 1]);
    const source = fs.readFileSync('tests/integration/orders/inventory-treatment-assist-contract.test.ts', 'utf8');
    const cases = [...source.matchAll(/it\('(INV-TREAT-01-\d+)\b/g)].map(match => match[1]);
    expect(cases).toHaveLength(10);
    expect(cases.filter(name => pattern.test(name))).toEqual(cases);
    expect(pattern.test('STOCK-SUPPLY-01 assist purchasing evidence')).toBe(true);
  });

  it('removing a frontend suite without a retirement disposition fails the selection', () => {
    expect(() => selectFrontendTests(['tests/unit/ui/wms/removed-without-disposition.test.tsx']))
      .toThrow(/FRONTEND_COVERAGE_REMOVED/);
  });

  it('a ratified retirement is accepted', () => {
    expect(RETIRED.length).toBeGreaterThan(0);
    expect(() => selectFrontendTests([RETIRED[0]])).not.toThrow();
  });
});

describe('RC2 acceptance — live RLS retention and dynamic dependencies', () => {
  jest.setTimeout(120000);
  const LIFECYCLE = 'apps/backend/src/services/shopify/shopifyAdminCredentialLifecycle.service.ts';

  it('live RLS cannot run in the targeted job, so service changes that reach it keep the full inventory (documented limitation)', () => {
    expect(Object.values<any>(registry.targets).map((t) => t.step)).not.toContain('Run live RLS and endpoint regressions');
    const result = classifyFiles(['apps/backend/src/services/wms/packRegistrationRecovery.service.ts']);
    expect(result.mode).toBe('full');
    expect(ids(result)).toEqual(allTargetIds());
    expect(registry.impactPolicy.limitations.join(' ')).toMatch(/live RLS.*owner acceptance/s);
  });

  it('the scanner reports non-literal module loads instead of guessing', () => {
    const closure = importClosure(['tests/integration/shopify-admin-credential-resolution-red3b.test.ts'], new Set());
    expect([...closure.dynamic]).toContain('tests/integration/shopify-admin-credential-resolution-red3b.test.ts');
    expect(closure.files.has(LIFECYCLE)).toBe(false);
  });

  it('every dynamic load in the full-mode inventory is declared, and declarations become dependency edges', () => {
    expect(dependencyMap().filter((entry: any) => entry.unresolved.length)).toEqual([]);
    expect(reachedSuites(LIFECYCLE)).toContain('tests/integration/shopify-admin-credential-resolution-red3b.test.ts');
  });

  it('an unresolved dynamic dependency forces full even when static consumers were already identified', () => {
    const map = dependencyMap();
    const consumer = 'tests/integration/wms/pack-recovery-certification.test.ts';
    expect(reachedSuites(SHORT_PICK_FIXTURE, map)).toContain(consumer);
    expect(classifyFiles([SHORT_PICK_FIXTURE], { dependencies: map }).mode).toBe('targeted');
    const ambiguous = map.map((entry: any) => entry.suite === consumer
      ? { ...entry, unresolved: [consumer] } : entry);
    const result = classifyFiles([SHORT_PICK_FIXTURE], { dependencies: ambiguous });
    expect(result.mode).toBe('full');
    expect(ids(result)).toEqual(allTargetIds());
    expect(result.full.join('\n')).toContain('unresolved dynamic dependency');
  });

  it('an unresolved site in an unrelated suite also forces full (it could load anything)', () => {
    const map = dependencyMap();
    const other = 'tests/integration/fresh-install-release-path.test.ts';
    expect(reachedSuites(SHORT_PICK_FIXTURE, map)).not.toContain(other);
    const ambiguous = map.map((entry: any) => entry.suite === other ? { ...entry, unresolved: [other] } : entry);
    expect(classifyFiles([SHORT_PICK_FIXTURE], { dependencies: ambiguous }).mode).toBe('full');
  });
});

// Milestone A (A4): the UI workflow's contract job runs the whole contract project.
describe('Milestone A selection — contract and governance ownership', () => {
  jest.setTimeout(120000);
  const { classify } = require('../../scripts/ci/ui-impact.js');
  const contractSuites = fs.readdirSync(path.join(root, 'tests/contract')).filter((file) => /\.test\.tsx?$/.test(file))
    .map((file) => `tests/contract/${file}`);
  const inventoried = new Set<string>(Object.values<any>(registry.certificationInventory)
    .flatMap((steps) => steps.flatMap((step: any) => step.tests || [])));

  it('leaves contract suites outside the database inventory to the contract job', () => {
    const owned = contractSuites.filter((file) => !inventoried.has(file));
    expect(owned.length).toBeGreaterThan(0);
    expect(classifyFiles(owned)).toMatchObject({ mode: 'none', full: [] });
    for (const file of owned) expect([file, classify([file])]).toMatchObject([file, { contract: true }]);
  });

  it('keeps full verification for inventoried, removed, helper and non-Jest contract files', () => {
    const inInventory = contractSuites.filter((file) => inventoried.has(file));
    expect(inInventory.length).toBeGreaterThan(0);
    for (const file of [...inInventory, 'tests/contract/removed-in-this-change.contract.test.ts',
      'tests/contract/contractHarness.ts', 'tests/contract/env-db-parity-01.test.mjs']) {
      expect([file, classifyFiles([file]).mode]).toEqual([file, 'full']);
    }
  });

  it.each(['docs/blueprints/ci_cd_decision_contract.md', 'docs/agent_directives/engineering_workflow.md',
    'docs/agent_directives/agent_operation_guidelines.md', 'AGENTS.md', 'CLAUDE.md'])(
    'governance-only change %s runs the contract job and no database group', (file) => {
      const result = classifyFiles([file]);
      expect(result.mode).toBe('none');
      expect(result.omitted.join('\n')).toMatch(/contract job verifies/);
      expect(classify([file])).toMatchObject({ contract: true, frontend: false });
      expect(classifyFiles([file, 'apps/backend/migrations/0999_example.ts']).mode).toBe('full');
      expect(classifyFiles([file, 'scripts/ci/release-gate.js']).mode).toBe('full');
    });
});

describe('CI policy and agent instruction contracts', () => {
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
  const guidelines = read('docs/agent_directives/agent_operation_guidelines.md');
  const engineeringWorkflow = read('docs/agent_directives/engineering_workflow.md');
  const blueprint = read('docs/blueprints/ci_cd_decision_contract.md');

  it('resolves every rule the agent instructions reference', () => {
    const ids = [...new Set(guidelines.match(/\b[A-Z]+(?:-[A-Z]+)*-\d{2}\b/g))];
    expect(ids.length).toBeGreaterThan(20);
    expect(ids.filter((id) => !new RegExp(`(^### ${id} |\\*\\*${id})`, 'm').test(engineeringWorkflow))).toEqual([]);
  });

  it('keeps every agent entry point linked to instructions that exist', () => {
    for (const entry of ['AGENTS.md', 'CLAUDE.md'].filter((file) => fs.existsSync(path.join(root, file)))) {
      expect(read(entry)).toMatch(/docs\/agent_directives\/agent_operation_guidelines\.md|@AGENTS\.md/);
    }
    for (const [file, text] of [['docs/agent_directives/agent_operation_guidelines.md', guidelines],
      ['docs/agent_directives/engineering_workflow.md', engineeringWorkflow]]) {
      const links = [...text.matchAll(/\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/g)].map((match) => match[1]).filter((link) => !/^https?:/.test(link));
      expect([file, links.filter((link) => !fs.existsSync(path.resolve(root, path.dirname(file), link)))]).toEqual([file, []]);
    }
  });

  it('states the policy the workflow enforces', () => {
    const rule = engineeringWorkflow.match(/### CI-FAILFAST-01 [\s\S]*?(?=\n### )/)?.[0] ?? '';
    expect(rule).toContain("if: success() && steps.<prerequisite>.outcome == 'success'");
    expect(rule).toContain('tests/contract/ci-efficiency-1347.contract.test.ts');
    for (let i = 1; i <= 10; i += 1) expect(blueprint).toMatch(new RegExp(`^### D${String(i).padStart(2, '0')} `, 'm'));
    for (const group of Object.keys(registry.regressionGroups ?? { missing: [] })) expect(blueprint).toContain(`\`${group}\``);
  });
});

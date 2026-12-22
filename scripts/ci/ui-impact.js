#!/usr/bin/env node
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { configurationIdentity, lastSuccessfulCheckSha, reusablePullRequestEvidence } = require('./impact-selection.js');
const { githubApi, succeeded } = require('./release-gate.js');
const { importClosure } = require('./cutover-impact.js');
const { frontendGroups, frontendRetirements, impactPolicy } = require('./db-regression-targets.json');
const RETIRED = Object.entries(frontendRetirements).filter(([key]) => key !== '_comment')
  .flatMap(([, entry]) => entry.files);
const ROOT = path.resolve(__dirname, '../..');
const SHA = /^[0-9a-f]{40}$/;
const UI_JOB = 'validate-modules';
const VERDICT = 'Require selected UI verification';
// Steps the classification may legitimately skip (ci-ui-modules.yml `if`s).
const CONTRACT_STEPS = ['Setup Node', 'Install deps', 'Build workspace dependencies', 'Validate generated artifact ownership',
  'Validate module descriptors', 'Run contract tests'];
const FRONTEND_STEPS = ['Run frontend regressions'];
const POST = /^Post /;

// True when the job succeeded and only `skippable` steps were skipped. Skips
// count only when the verdict step accounted for them.
function completeExcept(job, skippable) {
  if (succeeded(job)) return true;
  if (job?.conclusion !== 'success' || !job.steps?.length) return false;
  return job.steps.some((step) => step.name === VERDICT && step.conclusion === 'success')
    && job.steps.every((step) => step.conclusion === 'success'
      || (step.conclusion === 'skipped' && (skippable.includes(step.name) || POST.test(step.name))));
}

// Milestone A: main reuses the PR's UI verification under the same rules as the
// security workflow (reusablePullRequestEvidence).
const UI_EVIDENCE = {
  workflow: 'ci-ui-modules.yml',
  classifyJob: UI_JOB,
  line: /UI_IMPACT CONTRACT=(true|false) FRONTEND=(true|false) BASE=([0-9a-f]{40}) HEAD=([0-9a-f]{40}) CONFIG=([0-9a-f]{64})/,
  parse: ([, contract, frontend, base, head, config]) => ({ mode: `contract=${contract},frontend=${frontend}`,
    contract: contract === 'true', frontend: frontend === 'true', base, head, config }),
  verified: (latest, { contract, frontend }) => {
    const job = latest.get(UI_JOB);
    return Boolean(job?.steps?.some((step) => step.name === VERDICT))
      && completeExcept(job, [...(contract ? [] : CONTRACT_STEPS), ...(frontend ? [] : FRONTEND_STEPS)]);
  },
  complete: (job) => completeExcept(job, [...CONTRACT_STEPS, ...FRONTEND_STEPS]),
};
// Certification-mandatory suites: always part of comprehensive certification
// (the release job runs the full frontend project) and guarded against silent
// removal here. Targeted development runs select them only when impacted.
const MANDATORY = [
  'tests/unit/ui/wms/unit-label-entry-l2.test.tsx',
  'tests/unit/ui/products/products-catalog-variant-modal.test.tsx',
  ...['adaptive-01', 'location-truth-01', 'p2-corrections', 'product-identity-001', 'scan-ux-01']
    .map((name) => `tests/unit/ui/wms/PickSessionPage.${name}.test.tsx`),
  'tests/unit/ui/ops-console/ops-console-global-search.test.tsx',
  'tests/unit/ui/wms/StowSessionScanRail.test.tsx',
  'tests/unit/ui/wms/StowSessionFocusUx.test.tsx',
  'tests/unit/ui/wms/StowSessionPage.receive-recovery-exact-lsu-i5.test.tsx',
];

function frontendInventory() {
  // Working-tree inventory: tracked or new unignored suites that exist on disk.
  const files = [...new Set(execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard',
    'tests/unit/ui', 'tests/unit/frontend'], { cwd: ROOT, encoding: 'utf8' }).split('\n'))]
    .filter((file) => /\.test\.tsx?$/.test(file) && fs.existsSync(path.join(ROOT, file))).sort();
  if (!files.length || MANDATORY.some((file) => !files.includes(file))) throw new Error('incomplete frontend inventory');
  const revived = RETIRED.filter((file) => files.includes(file));
  if (revived.length) throw new Error(`retired frontend suite present without disposition: ${revived[0]}`);
  const groups = {};
  for (const file of files) {
    const match = file.match(/^tests\/unit\/ui\/([^/]+)\//);
    const group = match ? match[1] : 'core';
    if (group !== 'core' && !frontendGroups.includes(group)) throw new Error(`unregistered frontend group: ${group}`);
    (groups[group] ||= []).push(file);
  }
  for (const group of frontendGroups) if (!groups[group]?.length) throw new Error(`empty frontend group: ${group}`);
  return { files, groups };
}

// A frontend suite deleted in the evaluated range must carry a ratified
// retirement disposition; coverage never disappears silently.
function assertNoSilentRemoval(changedFiles) {
  const removed = [...new Set(changedFiles)].filter((file) => /^tests\/unit\/(ui|frontend)\/.*\.test\.tsx?$/.test(file)
    && !fs.existsSync(path.join(ROOT, file)) && !RETIRED.includes(file)).sort();
  if (removed.length) {
    const error = new Error(`FRONTEND_COVERAGE_REMOVED without retirement disposition: ${removed.join(',')}`);
    error.code = 'FRONTEND_COVERAGE_REMOVED';
    throw error;
  }
}

function selectFrontendTests(changedFiles) {
  assertNoSilentRemoval(changedFiles);
  const { files, groups } = frontendInventory();
  const selected = new Set();
  const reasons = [];
  const closures = {};
  for (const [group, tests] of Object.entries(groups)) closures[group] = importClosure(tests, new Set());
  for (const file of [...new Set(changedFiles)].sort()) {
    if (/^(docs\/|README(?:\.|$)|apps\/marketing\/)/.test(file)
      || impactPolicy.governance.some((pattern) => new RegExp(pattern).test(file))) continue;
    if (/^(package(?:-lock)?\.json$|Dockerfile$|jest\.|babel\.config|tests\/setup\/|tests\/__mocks__\/|scripts\/ci\/|\.github\/workflows\/ci-ui-modules\.yml$|modules\/ui-ft2\/)/.test(file)) {
      reasons.push(`FULL ${file}: shared execution or UI dependency`);
      return { mode: 'full', files, reasons };
    }
    const matched = Object.entries(closures).filter(([, closure]) => closure.files.has(file) ||
      [...closure.prefixes].some((prefix) => file.startsWith(prefix))).map(([group]) => group);
    const direct = file.match(/^tests\/unit\/ui\/([^/]+)\//)?.[1] ||
      file.match(/^modules\/([^/]+)\//)?.[1] ||
      file.match(/^apps\/frontend\/src\/pages\/([^/]+)\//)?.[1];
    if (direct && groups[direct] && !matched.includes(direct)) matched.push(direct);
    if (file.startsWith('apps/frontend/src/runtime/freeScan/') &&
        !matched.includes('free-scan')) matched.push('free-scan');
    if (!matched.length && /^(apps\/frontend\/|modules\/|packages\/|tests\/unit\/)/.test(file)) {
      reasons.push(`FULL ${file}: no proven consumer boundary`);
      return { mode: 'full', files, reasons };
    }
    if (/^(apps\/frontend\/|modules\/|packages\/|tests\/unit\/)/.test(file)) {
      for (const group of matched) for (const test of groups[group]) selected.add(test);
      reasons.push(`SELECT ${matched.sort().join(',')} ${file}: source or domain consumer`);
    } else {
      reasons.push(`FULL ${file}: unclassified frontend impact`);
      return { mode: 'full', files, reasons };
    }
  }
  return { mode: 'targeted', files: [...selected].sort(), reasons };
}

function classify(files) {
  let contract = false;
  let frontend = false;
  const reasons = [];
  for (const file of [...new Set(files)].sort()) {
    if (impactPolicy.governance.some((pattern) => new RegExp(pattern).test(file))) {
      contract = true;
      reasons.push(`SELECT contract ${file}: CI policy or agent instructions`);
    } else if (file === 'scripts/ci/ui-impact.js') {
      contract = true; frontend = true;
      reasons.push(`SELECT contract,frontend ${file}: selector context changed`);
    } else if (/^(docs\/|README(?:\.|$)|apps\/marketing\/)/.test(file)) {
      reasons.push(`OMIT ${file}: documentation or marketing-owned`);
    } else if (/^(apps\/frontend\/|modules\/|packages\/|tests\/unit\/(?:ui|frontend)\/|package(?:-lock)?\.json$|Dockerfile$|\.github\/workflows\/ci-ui-modules\.yml$)/.test(file)) {
      contract = true; frontend = true;
      reasons.push(`SELECT contract,frontend ${file}: UI or shared input`);
    } else if (/^(apps\/backend\/|tests\/|scripts\/|\.github\/)/.test(file)) {
      contract = true;
      reasons.push(`SELECT contract ${file}: runtime or verification input`);
    } else {
      contract = true; frontend = true;
      reasons.push(`SELECT contract,frontend ${file}: unknown impact`);
    }
  }
  return { contract, frontend, reasons };
}

function changed(base, head) {
  if (!SHA.test(base || '') || !SHA.test(head || '')) throw new Error('missing base or head');
  for (const sha of [base, head]) execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: ROOT });
  execFileSync('git', ['merge-base', '--is-ancestor', base, head], { cwd: ROOT });
  return execFileSync('git', ['diff', '--name-only', '--no-renames', `${base}...${head}`],
    { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
}

async function main(env = process.env) {
  let result;
  let base = null;
  const head = env.GITHUB_SHA;
  try {
    if (env.GITHUB_EVENT_NAME === 'pull_request') base = env.PR_BASE_SHA;
    if (env.GITHUB_EVENT_NAME === 'push') {
      base = await lastSuccessfulCheckSha(env.GITHUB_REPOSITORY, env.GH_TOKEN, head,
        env.GITHUB_RUN_ID, UI_EVIDENCE.workflow, UI_JOB, UI_EVIDENCE.complete);
    }
    const files = changed(base, head);
    result = classify(files);
    if (result.frontend) result.selection = selectFrontendTests(files);
    if (env.GITHUB_EVENT_NAME === 'push' && result.contract) {
      try {
        const tree = execFileSync('git', ['rev-parse', `${head}^{tree}`], { cwd: ROOT, encoding: 'utf8' }).trim();
        const reuse = await reusablePullRequestEvidence({ evidence: UI_EVIDENCE, tree, verifiedBase: base,
          api: githubApi(env.GITHUB_REPOSITORY, env.GH_TOKEN), repository: env.GITHUB_REPOSITORY, config: configurationIdentity() });
        if (reuse) {
          result = { contract: false, frontend: false, reuse,
            reasons: [`REUSE pull_request run=${reuse.runId} tested=${reuse.testedSha} ${reuse.mode}: identical tree already verified`] };
        }
      } catch (error) {
        console.log(`REUSE unavailable: ${String(error.message).split('\n')[0]}; verifying the integration delta`);
      }
    }
  } catch (error) {
    if (error.code === 'FRONTEND_COVERAGE_REMOVED') {
      console.error(error.message);
      process.exitCode = 1;
    }
    result = { contract: true, frontend: true,
      selection: { mode: 'full', files: frontendInventory().files },
      reasons: [`SELECT contract,frontend: fail closed (${String(error.message).split('\n')[0]})`] };
  }
  for (const reason of result.reasons) console.log(reason);
  for (const reason of result.selection?.reasons || []) console.log(reason);
  if (result.selection && env.RUNNER_TEMP) {
    fs.writeFileSync(path.join(env.RUNNER_TEMP, 'ui-selected-tests.json'), JSON.stringify(result.selection.files));
    console.log(`UI_TEST_MODE=${result.selection.mode} UI_TEST_COUNT=${result.selection.files.length}`);
  }
  console.log(`UI_IMPACT CONTRACT=${result.contract} FRONTEND=${result.frontend} BASE=${base || '-'} HEAD=${head || '-'} CONFIG=${configurationIdentity()}`);
  console.log(`UI_CONTRACT_REQUIRED=${result.contract} UI_FRONTEND_REQUIRED=${result.frontend}`);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT,
    `contract=${result.contract}\nfrontend=${result.frontend}\nreuse_run=${result.reuse?.runId || ''}\n`);
  return result;
}

if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { UI_EVIDENCE, MANDATORY, RETIRED, assertNoSilentRemoval, classify, changed, frontendInventory, selectFrontendTests, main };

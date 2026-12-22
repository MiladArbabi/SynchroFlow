#!/usr/bin/env node
'use strict';

// Development selection. Every path that cannot be proven to be covered by a
// registered targeted command selects the complete security inventory.
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const canonical = require('./db-regression-targets.json');
const registry = canonical.targets;
const policy = canonical.impactPolicy;
const { importClosure } = require('./cutover-impact.js');
const { githubApi, runHistory, succeeded, GROUP_JOBS, TARGETED_JOB } = require('./release-gate.js');
const SHA = /^[0-9a-f]{40}$/;

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function globMatch(pattern, file) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*');
  return new RegExp(`^${escaped}$`).test(file);
}

const matchesAny = (patterns, file) => patterns.some((pattern) => new RegExp(pattern).test(file));

// Every suite the comprehensive (full) development inventory executes.
function fullModeSuites() {
  const suites = new Set(Object.values(registry).flatMap((target) => target.sources));
  for (const steps of Object.values(canonical.certificationInventory)) {
    for (const step of steps) for (const test of step.tests || []) suites.add(test);
  }
  const missing = [...suites].filter((suite) => !fs.existsSync(path.join(ROOT, suite)));
  if (missing.length) throw new Error(`full-mode suite missing: ${missing[0]}`);
  return [...suites].sort();
}

// One entry per full-mode suite or command-only gate:
// { suite, files, prefixes, unresolved: [dynamic sites without a declaration] }.
function closureEntry(suite, entries) {
  const declared = policy.dynamicLoads || {};
  const closure = importClosure(entries, new Set());
  const files = new Set(closure.files);
  const prefixes = new Set(closure.prefixes);
  const unresolved = [];
  const seen = new Set();
  const pending = [...closure.dynamic];
  while (pending.length) {
    const site = pending.pop();
    if (seen.has(site)) continue;
    seen.add(site);
    const declaration = declared[site];
    if (!declaration || !Array.isArray(declaration.loads)) { unresolved.push(site); continue; }
    for (const load of declaration.loads) {
      if (load.endsWith('/')) { prefixes.add(load); continue; }
      if (!fs.existsSync(path.join(ROOT, load))) { unresolved.push(`${site} -> missing ${load}`); continue; }
      const loaded = importClosure([load], new Set());
      for (const file of loaded.files) files.add(file);
      for (const prefix of loaded.prefixes) prefixes.add(prefix);
      pending.push(...loaded.dynamic);
    }
  }
  return { suite, files, prefixes, unresolved: unresolved.sort() };
}

let dependencyCache;
function dependencyMap() {
  // Command-only certification gates (no Jest inventory) are represented by
  // their entry points; reaching one is never targeted-coverable.
  dependencyCache ||= [...fullModeSuites().map((suite) => closureEntry(suite, [suite])),
    ...Object.entries(policy.commandGateEntries).map(([step, entries]) => {
      if (!canonical.certificationInventory[step] || !entries.every((e) => fs.existsSync(path.join(ROOT, e)))) {
        throw new Error(`command gate entry invalid: ${step}`);
      }
      return closureEntry(`gate:${step}`, entries);
    })];
  return dependencyCache;
}

function reachedSuites(file, map = dependencyMap()) {
  return map.filter(({ files, prefixes }) => files.has(file)
    || [...prefixes].some((prefix) => file.startsWith(prefix))).map(({ suite }) => suite);
}

function classifyFiles(files, { dependencies } = {}) {
  if (!policy || !Array.isArray(policy.alwaysFull) || !Array.isArray(policy.closureEligible)
    || !Array.isArray(policy.uiOwned) || !Array.isArray(policy.governance) || typeof policy.commandGateEntries !== 'object') throw new Error('impactPolicy missing from canonical registry');
  const selected = new Map();
  const omitted = [];
  const full = [];
  for (const file of [...new Set(files)].sort()) {
    if (matchesAny(policy.governance, file)) {
      omitted.push(`${file}: contract job verifies CI policy and agent instructions`);
      continue;
    }
    if (/^(docs\/|README(?:\.|$)|\.github\/ISSUE_TEMPLATE\/)/.test(file)) {
      omitted.push(`${file}: documentation`);
      continue;
    }
    if (/^(apps\/marketing\/|tests\/unit\/ui\/|apps\/frontend\/)/.test(file)) {
      omitted.push(`${file}: UI or marketing workflow owns verification`);
      continue;
    }
    if (/^tests\/(integration|unit)\/.*\.test\.[cm]?[jt]sx?$/.test(file)) {
      const matches = Object.entries(registry).filter(([, target]) => target.sources.some((source) => globMatch(source, file)));
      if (matches.length && matches.every(([, target]) => target.sources.includes(file)
        && target.commands.every((argv) => !argv.includes('--testNamePattern')))) {
        for (const [id] of matches) {
          if (id === 'opening-inventory-cutover') {
            omitted.push(`${file}: independent cutover job owns this regression`);
          } else selected.set(id, `${file}: registered test`);
        }
      } else full.push(`${file}: test has no complete exact command mapping`);
      continue;
    }
    // The contract job (ci-ui-modules) runs the whole contract project. A suite
    // the database inventory also runs, or one that no longer exists, does not
    // qualify and falls through to the conservative rules.
    if (/^tests\/contract\/.*\.test\.tsx?$/.test(file) && fs.existsSync(path.join(ROOT, file))
      && !fullModeSuites().includes(file)) {
      omitted.push(`${file}: contract job verifies this suite`);
      continue;
    }
    // Shared, security-boundary and verification inputs (registry impactPolicy)
    // feed gates no targeted command proves: always comprehensive.
    if (matchesAny(policy.alwaysFull, file)) {
      full.push(`${file}: shared, security-boundary or verification input`);
      continue;
    }
    if (!matchesAny(policy.closureEligible, file)) {
      full.push(`${file}: unknown impact`);
      continue;
    }
    // Source, fixture and helper files: source-backed consumers from the live
    // import closure of every full-mode suite. Any doubt selects full.
    let reached;
    let ambiguous;
    try {
      const map = dependencies || dependencyMap();
      ambiguous = map.filter(({ unresolved }) => unresolved.length);
      reached = reachedSuites(file, map);
    } catch (error) {
      full.push(`${file}: import closure unavailable (${String(error.message).split('\n')[0]})`);
      continue;
    }
    // An unresolved dynamic load could reach this file from any suite, so
    // statically found consumers are never sufficient on their own.
    if (ambiguous.length) {
      full.push(`${file}: unresolved dynamic dependency in ${ambiguous[0].suite} (${ambiguous[0].unresolved[0]})${ambiguous.length > 1 ? ` (+${ambiguous.length - 1})` : ''}`);
      continue;
    }
    if (!reached.length) {
      if (matchesAny(policy.uiOwned, file)) omitted.push(`${file}: no backend suite imports it; UI workflow owns verification`);
      else full.push(`${file}: no proven consumer suite`);
      continue;
    }
    const unmapped = reached.filter((suite) => !Object.values(registry).some((target) => target.sources.includes(suite)));
    if (unmapped.length) {
      full.push(`${file}: reaches unmapped/security-only suites ${unmapped.slice(0, 3).join(',')}${unmapped.length > 3 ? ` (+${unmapped.length - 3})` : ''}`);
      continue;
    }
    for (const suite of reached) {
      for (const [id, target] of Object.entries(registry)) {
        if (!target.sources.includes(suite)) continue;
        if (id === 'opening-inventory-cutover') omitted.push(`${file}: independent cutover job owns ${suite}`);
        else if (!selected.has(id)) selected.set(id, `${file}: import closure of ${suite}`);
      }
    }
  }
  const queue = [...selected.keys()];
  while (queue.length) {
    const id = queue.shift();
    for (const consumer of registry[id].consumers || []) {
      if (!registry[consumer]) {
        full.push(`${id}: unknown consumer ${consumer}`);
      } else if (!selected.has(consumer)) {
        selected.set(consumer, `${id}: downstream consumer`);
        queue.push(consumer);
      }
    }
  }
  const mode = full.length ? 'full' : selected.size ? 'targeted' : 'none';
  if (mode === 'full') {
    for (const id of Object.keys(registry)) selected.set(id, 'comprehensive fallback');
  } else {
    for (const id of Object.keys(registry)) {
      if (!selected.has(id)) omitted.push(`group ${id}: no changed registered input`);
    }
  }
  return { mode, selected: [...selected].sort(([a], [b]) => a.localeCompare(b)), omitted, full };
}

function classifyRange(base, head) {
  if (!SHA.test(base || '') || !SHA.test(head || '')) throw new Error('missing or malformed base/head SHA');
  git('cat-file', '-e', `${base}^{commit}`);
  git('cat-file', '-e', `${head}^{commit}`);
  git('merge-base', '--is-ancestor', base, head);
  const files = git('diff', '--name-only', '--no-renames', `${base}...${head}`).split('\n').filter(Boolean);
  return { ...classifyFiles(files), base, head, files };
}

// `complete` decides whether the last attempt of the check proves verification;
// by default every step must have succeeded.
async function lastSuccessfulCheckSha(repository, token, head, currentRunId, workflow, checkName, complete = succeeded) {
  const api = githubApi(repository, token);
  const runs = (await api.workflowRuns(workflow, { branch: 'main' }))
    .sort((a, b) => Number(b.id) - Number(a.id));
  for (const run of runs) {
    if (String(run.id) === String(currentRunId) || run.event !== 'push') continue;
    if (!SHA.test(run.head_sha)) continue;
    try { git('merge-base', '--is-ancestor', run.head_sha, head); } catch { continue; }
    if (run.status !== 'completed') {
      if (run.head_sha === head) throw new Error(`unresolved ${checkName} run ${run.id} on current SHA`);
      continue;
    }
    const history = await runHistory(api, run);
    if (history.ok && complete(history.latest.get(checkName))) return run.head_sha;
    // At a different SHA the older successful base is still safe: the diff
    // from that base includes this failed change. At the same SHA it would
    // silently turn a failed rerun into a no-op, so require verification.
    if (run.head_sha === head) throw new Error(`unresolved ${checkName} run ${run.id} on current SHA`);
  }
  throw new Error(`no successful ancestor ${checkName} found`);
}

const lastSuccessfulDevelopmentSha = (repository, token, head, runId) =>
  lastSuccessfulCheckSha(repository, token, head, runId, 'ci-security.yml', 'Development verification gate');

// Identity of what decides and executes verification. An identical tree already
// implies it; printing and comparing it makes the claim explicit evidence.
const CONFIGURATION_FILES = ['.github/workflows/ci-security.yml', '.github/workflows/ci-ui-modules.yml',
  'scripts/ci/db-regression-targets.json', 'scripts/ci/impact-selection.js', 'scripts/ci/ui-impact.js',
  'scripts/ci/cutover-impact.js', 'scripts/ci/select-db-targets.js', 'scripts/ci/release-gate.js',
  'scripts/ci/test-network-isolation.js', 'scripts/with-test-db.js', 'jest.config.js', 'package.json', 'package-lock.json'];
function configurationIdentity(read = (file) => fs.readFileSync(path.join(ROOT, file))) {
  const hash = crypto.createHash('sha256');
  for (const file of CONFIGURATION_FILES) hash.update(`${file}\0`).update(read(file)).update('\0');
  return hash.digest('hex');
}

// RC3 (D05): a main push whose tree is identical to the merge commit a pull
// request run fully verified reuses that development evidence instead of
// repeating it. Attribution is the tested merge SHA printed by that run's own
// classification job; anything missing, partial, forked or different refuses.
const PR_SCAN_LIMIT = 30;
const SECURITY_EVIDENCE = {
  workflow: 'ci-security.yml',
  classifyJob: 'Classify development impact',
  line: /IMPACT_MODE=(full|targeted|none) .*BASE=([0-9a-f]{40}) HEAD=([0-9a-f]{40}) CONFIG=([0-9a-f]{64})/,
  parse: ([, mode, base, head, config]) => ({ mode, base, head, config }),
  // Every job the selected mode requires must have run and fully succeeded.
  verified: (latest, { mode }) => ['Classify development impact', 'cutover-scope', 'Development verification gate',
    ...(mode === 'full' ? GROUP_JOBS : mode === 'targeted' ? [TARGETED_JOB] : [])].every((name) => succeeded(latest.get(name))),
};

async function reusablePullRequestEvidence({ api, repository, tree, verifiedBase, config, evidence = SECURITY_EVIDENCE }) {
  if (!SHA.test(tree || '') || !SHA.test(verifiedBase || '') || !/^[0-9a-f]{64}$/.test(config || '')) return null;
  const runs = (await api.workflowRuns(evidence.workflow, { event: 'pull_request', status: 'completed' }))
    .sort((a, b) => Number(b.id) - Number(a.id)).slice(0, PR_SCAN_LIMIT);
  for (const run of runs) {
    if (run.event !== 'pull_request' || run.status !== 'completed' || run.head_repository?.full_name !== repository
      || run.path !== `.github/workflows/${evidence.workflow}`) continue;
    const history = await runHistory(api, run);
    if (!history.ok || !history.clean) continue;
    const classify = history.latest.get(evidence.classifyJob);
    if (!classify) continue;
    const match = String(await api.jobLog(classify.id)).match(evidence.line);
    if (!match) continue;
    const tested = evidence.parse(match);
    if (!evidence.verified(history.latest, tested) || tested.config !== config) continue;
    // The PR verified only its diff from BASE: main's last verified SHA must be
    // exactly that base, or an unverified main commit would be skipped.
    if (tested.base !== verifiedBase) continue;
    const merge = await api.commit(tested.head);
    if (merge.tree !== tree || !merge.parents.includes(run.head_sha)) continue;
    // Another run of the same head must not hide an unexplained failure.
    const siblings = (await api.workflowRuns(evidence.workflow, { event: 'pull_request', head_sha: run.head_sha }))
      .filter((other) => other.id !== run.id);
    let accountable = true;
    for (const other of siblings) {
      if (other.status !== 'completed' || !(await runHistory(api, other)).ok) { accountable = false; break; }
    }
    if (!accountable) continue;
    return { runId: run.id, testedSha: tested.head, mode: tested.mode, base: tested.base };
  }
  return null;
}

async function main(env = process.env) {
  let result;
  try {
    const event = env.GITHUB_EVENT_NAME;
    if (event === 'workflow_dispatch' || event === 'schedule') {
      result = { mode: 'full', selected: [], omitted: [], full: [`${event}: comprehensive sweep or manual run`] };
    } else {
      const head = env.GITHUB_SHA;
      if (event === 'push') {
        try {
          const verifiedBase = await lastSuccessfulDevelopmentSha(env.GITHUB_REPOSITORY, env.GH_TOKEN, head, env.GITHUB_RUN_ID);
          const evidence = await reusablePullRequestEvidence({ api: githubApi(env.GITHUB_REPOSITORY, env.GH_TOKEN), repository: env.GITHUB_REPOSITORY,
            tree: git('rev-parse', `${head}^{tree}`), verifiedBase, config: configurationIdentity() });
          if (evidence) {
            result = { mode: 'reused', selected: [], omitted: [], full: [], base: head, head, reuse: evidence };
          }
        } catch (error) {
          console.log(`REUSE unavailable: ${String(error.message).split('\n')[0]}; classifying the integration delta`);
        }
      }
    }
    if (!result) {
      const head = env.GITHUB_SHA;
      const base = event === 'pull_request' ? env.PR_BASE_SHA
        : event === 'push' ? await lastSuccessfulDevelopmentSha(env.GITHUB_REPOSITORY, env.GH_TOKEN, head, env.GITHUB_RUN_ID)
          : null;
      result = classifyRange(base, head);
    }
  } catch (error) {
    result = { mode: 'full', selected: [], omitted: [], full: [`fail closed: ${String(error.message).split('\n')[0]}`] };
  }
  const targets = result.selected.map(([id]) => id).join(',');
  console.log(`IMPACT_MODE=${result.mode} IMPACT_TARGETS=${targets || '-'} BASE=${result.base || '-'} HEAD=${result.head || '-'} CONFIG=${configurationIdentity()}`);
  if (result.reuse) console.log(`REUSE pull_request run=${result.reuse.runId} tested=${result.reuse.testedSha} mode=${result.reuse.mode}: identical tree already verified`);
  if (result.mode === 'full') console.log('SELECT comprehensive security inventory: conservative fallback');
  for (const [id, reason] of result.selected) console.log(`SELECT ${id}: ${reason}`);
  for (const reason of result.omitted) console.log(`OMIT ${reason}`);
  for (const reason of result.full) console.log(`FULL ${reason}`);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `mode=${result.mode}\ntargets=${targets}\nbase=${result.base || ''}\nreuse_run=${result.reuse?.runId || ''}\n`);
  return result;
}

if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { reusablePullRequestEvidence, configurationIdentity, fullModeSuites, dependencyMap, reachedSuites, classifyFiles, classifyRange, globMatch, lastSuccessfulCheckSha, lastSuccessfulDevelopmentSha, main };

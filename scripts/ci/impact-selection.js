#!/usr/bin/env node
'use strict';

// Development selection. Every path that cannot be proven to be covered by a
// registered targeted command selects the complete security inventory.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const registry = require('./db-regression-targets.json').targets;
const { importClosure } = require('./cutover-impact.js');
const SHA = /^[0-9a-f]{40}$/;

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function globMatch(pattern, file) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*');
  return new RegExp(`^${escaped}$`).test(file);
}

function classifyFiles(files) {
  const selected = new Map();
  const omitted = [];
  const full = [];
  let closures;
  const sourceMatches = (file) => {
    if (!closures) closures = Object.entries(registry).map(([id, target]) =>
      [id, importClosure(target.sources, new Set())]);
    return closures.filter(([, closure]) => closure.files.has(file)
      || [...closure.prefixes].some((prefix) => file.startsWith(prefix))).map(([id]) => id);
  };
  for (const file of [...new Set(files)].sort()) {
    if (file === 'docs/blueprints/ci_cd_decision_contract.md' || file === 'docs/agent_directives/engineering_workflow.md') {
      full.push(`${file}: CI authority changed`);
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
    if (file.startsWith('tests/integration/') || file.startsWith('tests/unit/')) {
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
    // Code, migration, fixture, security, CI and unknown files all take the
    // broad route until source-backed consumer coverage is complete.
    let matches = [];
    if (/^(apps\/backend\/|packages\/|modules\/|tests\/)/.test(file)) {
      try { matches = sourceMatches(file); } catch { /* full fallback remains mandatory */ }
    }
    full.push(`${file}: source, fixture, infrastructure or unknown impact${matches.length ? `; import-closure groups=${matches.join(',')}` : ''}`);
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

async function lastSuccessfulCheckSha(repository, token, head, currentRunId, workflow, checkName) {
  if (!repository || !token) throw new Error('GitHub API credentials unavailable');
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' };
  const get = async (endpoint) => {
    const response = await fetch(`https://api.github.com/repos/${repository}/${endpoint}`, { headers });
    if (!response.ok) throw new Error(`GitHub API ${response.status}`);
    return response.json();
  };
  const runs = (await get(`actions/workflows/${workflow}/runs?branch=main&per_page=100`)).workflow_runs
    .sort((a, b) => Number(b.id) - Number(a.id));
  for (const run of runs) {
    if (String(run.id) === String(currentRunId) || run.event !== 'push') continue;
    if (!SHA.test(run.head_sha)) continue;
    try { git('merge-base', '--is-ancestor', run.head_sha, head); } catch { continue; }
    if (run.status !== 'completed') {
      if (run.head_sha === head) throw new Error(`unresolved ${checkName} run ${run.id} on current SHA`);
      continue;
    }
    const jobs = (await get(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`)).jobs;
    const check = jobs.find((job) => job.name === checkName);
    if (check?.conclusion === 'success' && check.steps?.length > 0
      && check.steps.every((step) => step.conclusion === 'success')) return run.head_sha;
    // At a different SHA the older successful base is still safe: the diff
    // from that base includes this failed change. At the same SHA it would
    // silently turn a failed rerun into a no-op, so require verification.
    if (run.head_sha === head) throw new Error(`unresolved ${checkName} run ${run.id} on current SHA`);
  }
  throw new Error(`no successful ancestor ${checkName} found`);
}

const lastSuccessfulDevelopmentSha = (repository, token, head, runId) =>
  lastSuccessfulCheckSha(repository, token, head, runId, 'ci-security.yml', 'Development verification gate');

async function main(env = process.env) {
  let result;
  try {
    const event = env.GITHUB_EVENT_NAME;
    if (event === 'workflow_dispatch' || event === 'schedule') {
      result = { mode: 'full', selected: [], omitted: [], full: [`${event}: comprehensive sweep or manual run`] };
    } else {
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
  console.log(`IMPACT_MODE=${result.mode} IMPACT_TARGETS=${targets || '-'} BASE=${result.base || '-'} HEAD=${result.head || '-'}`);
  if (result.mode === 'full') console.log('SELECT comprehensive security inventory: conservative fallback');
  for (const [id, reason] of result.selected) console.log(`SELECT ${id}: ${reason}`);
  for (const reason of result.omitted) console.log(`OMIT ${reason}`);
  for (const reason of result.full) console.log(`FULL ${reason}`);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `mode=${result.mode}\ntargets=${targets}\nbase=${result.base || ''}\n`);
  return result;
}

if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { classifyFiles, classifyRange, globMatch, lastSuccessfulCheckSha, lastSuccessfulDevelopmentSha, main };

#!/usr/bin/env node
// GH-1347 (SF-CI-EFFICIENCY-001) — targeted PostgreSQL regression selector.
//
//   SYNCHROFLOW_TARGETED_SELECTION=id[,id...] node scripts/ci/select-db-targets.js validate
//   SYNCHROFLOW_TARGETED_SELECTION=id[,id...] node scripts/ci/select-db-targets.js run
//
// `validate` runs before dependency installation and any database work; it
// fails closed on an empty, malformed, duplicate or unknown selection. `run`
// re-validates, then executes only the allowlisted argv arrays from
// db-regression-targets.json with shell: false, inside the isolated database
// namespace of the targeted-regression job. Each command reaches PostgreSQL
// only through the canonical disposable harness (npm run test:integration →
// scripts/with-test-db.js), which creates, migrates, verifies and drops its
// own database.
//
// A targeted pass is development evidence only: the release gate accepts only
// the rls-security and cutover jobs, never targeted-regression.
// Node built-ins only: this must run before `npm ci`.
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_TARGETS = 20;

function loadAllowlist(file = path.join(__dirname, 'db-regression-targets.json')) {
  const { targets } = require(file);
  if (!targets || typeof targets !== 'object') throw new Error('allowlist has no targets');
  for (const [id, entry] of Object.entries(targets)) {
    if (!ID.test(id)) throw new Error(`allowlist id is malformed: ${id}`);
    const ok = Array.isArray(entry.commands) && entry.commands.length > 0 && entry.commands.every(
      (argv) => Array.isArray(argv) && argv.length > 0 && argv.every((a) => typeof a === 'string' && a.length > 0));
    if (!ok) throw new Error(`allowlist entry has no valid commands: ${id}`);
  }
  return targets;
}

// Returns the validated, ordered id list or throws with a reason.
function parseTargets(raw, allowlist) {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error('no targets given');
  const ids = raw.split(',').map((t) => t.trim());
  if (ids.length > MAX_TARGETS) throw new Error(`too many targets (max ${MAX_TARGETS})`);
  const seen = new Set();
  for (const id of ids) {
    if (id === '') throw new Error('empty target in list');
    if (!ID.test(id)) throw new Error(`malformed target: ${JSON.stringify(id)}`);
    if (seen.has(id)) throw new Error(`duplicate target: ${id}`);
    if (!Object.prototype.hasOwnProperty.call(allowlist, id)) throw new Error(`unknown target: ${id}`);
    seen.add(id);
  }
  return ids;
}

function runTargets(ids, allowlist, { spawn = spawnSync, log = console.log } = {}) {
  let failed = 0;
  for (const id of ids) {
    for (const argv of allowlist[id].commands) {
      const started = Date.now();
      const result = spawn(argv[0], argv.slice(1), { cwd: ROOT, env: process.env, stdio: 'inherit', shell: false });
      const status = result.error ? 1 : result.status === null ? 1 : result.status;
      const seconds = Math.round((Date.now() - started) / 1000);
      log(`TARGETED_RESULT id=${id} status=${status === 0 ? 'PASS' : 'FAIL'} exit=${status} seconds=${seconds}`);
      if (status !== 0) {
        log(`TARGETED_FAILURE id=${id} argv=${JSON.stringify(argv)} run=${process.env.GITHUB_RUN_ID || 'local'}`);
        log(`TARGETED_REPRODUCE gh workflow run ci-security.yml --ref <tested-ref> -f suite=targeted -f targets=${id}`);
        failed += 1;
      }
    }
  }
  return failed;
}

function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const mode = argv[0];
  try {
    if (mode !== 'validate' && mode !== 'run') throw new Error(`unknown mode: ${mode}`);
    const allowlist = loadAllowlist();
    const ids = parseTargets(env.SYNCHROFLOW_TARGETED_SELECTION, allowlist);
    console.log(`TARGETED_SELECTION=${ids.join(',')}`);
    if (mode === 'validate') return 0;
    const failed = runTargets(ids, allowlist, deps);
    console.log(`TARGETED_REGRESSION=${failed === 0 ? 'PASS' : 'FAIL'} (development evidence only; not certification)`);
    return failed === 0 ? 0 : 1;
  } catch (error) {
    console.error(`TARGETED_SELECTION=FAIL reason=${error.message}`);
    console.error(`Allowed ids: ${(() => { try { return Object.keys(loadAllowlist()).join(', '); } catch { return 'unavailable'; } })()}`);
    return 2;
  }
}

if (require.main === module) process.exitCode = main();

module.exports = { loadAllowlist, parseTargets, runTargets, main };

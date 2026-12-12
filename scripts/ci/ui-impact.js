#!/usr/bin/env node
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { lastSuccessfulCheckSha } = require('./impact-selection.js');
const ROOT = path.resolve(__dirname, '../..');
const SHA = /^[0-9a-f]{40}$/;

function classify(files) {
  let contract = false;
  let frontend = false;
  const reasons = [];
  for (const file of [...new Set(files)].sort()) {
    if (file === 'scripts/ci/ui-impact.js') {
      contract = true; frontend = true;
      reasons.push(`SELECT contract,frontend ${file}: selector context changed`);
    } else if (/^(docs\/|README(?:\.|$)|apps\/marketing\/)/.test(file)) {
      reasons.push(`OMIT ${file}: documentation or marketing-owned`);
    } else if (/^(apps\/frontend\/|modules\/|packages\/|tests\/unit\/ui\/|package(?:-lock)?\.json$|Dockerfile$|\.github\/workflows\/ci-ui-modules\.yml$)/.test(file)) {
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
  try {
    const head = env.GITHUB_SHA;
    const base = env.GITHUB_EVENT_NAME === 'pull_request' ? env.PR_BASE_SHA
      : env.GITHUB_EVENT_NAME === 'push'
        ? await lastSuccessfulCheckSha(env.GITHUB_REPOSITORY, env.GH_TOKEN, head,
          env.GITHUB_RUN_ID, 'ci-ui-modules.yml', 'validate-modules') : null;
    result = classify(changed(base, head));
  } catch (error) {
    result = { contract: true, frontend: true,
      reasons: [`SELECT contract,frontend: fail closed (${String(error.message).split('\n')[0]})`] };
  }
  for (const reason of result.reasons) console.log(reason);
  console.log(`UI_CONTRACT_REQUIRED=${result.contract} UI_FRONTEND_REQUIRED=${result.frontend}`);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT,
    `contract=${result.contract}\nfrontend=${result.frontend}\n`);
  return result;
}

if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { classify, changed, main };

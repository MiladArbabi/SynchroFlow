#!/usr/bin/env node
// SF-CI-CUTOVER-ISOLATION-001 — Fly release gate. Refuses unless the exact
// release commit has the required CI evidence:
//
//   1. A manual `certify` run of `CI / RLS Security Boundary` on main for
//      EXPECTED_SHA itself whose comprehensive certification job, every
//      regression group in the registry (regressionGroups), UI and cutover
//      jobs and every one of their steps succeeded (no skipped/partial step).
//      Every attempt of every main run of that SHA is evidence: an earlier
//      failure is tolerated only when its own record demonstrates an
//      environment failure. Anything else, or anything unclear, refuses.
//      The same applies to every main push run of `CI — UI modules` for that
//      SHA, and at least one must exist. Its manual dispatches are diagnostic
//      and never count.
//   2. Cutover CI, only when the release range changes shipped cutover-
//      sensitive code (cutover-impact.js --mode=release from the last
//      successful Fly deploy):
//      a successful `Opening inventory cutover verification` job on main for
//      a commit C that is EXPECTED_SHA or its ancestor, with no cutover-
//      affecting change in C...EXPECTED_SHA.
//
// Missing, failed, cancelled, partial or unresolvable evidence refuses.
// Pull-request and non-main runs never count.
//
// `--attempt-history` applies the same retry rule inside a running workflow:
// it refuses the current run when an earlier attempt failed for any reason
// that is not demonstrably environmental.
'use strict';

const { execFileSync } = require('child_process');
const path = require('path');

const { regressionGroups } = require('./db-regression-targets.json');

const ROOT = path.resolve(__dirname, '../..');
const CI_WORKFLOW = 'ci-security.yml';
const UI_WORKFLOW = 'ci-ui-modules.yml';
const DEPLOY_WORKFLOW = 'fly-deploy.yml';
const GENERAL_JOB = 'rls-security';
const GROUP_JOBS = Object.keys(regressionGroups);
const CERTIFICATION_JOB = 'Comprehensive release certification';
const CUTOVER_JOB = 'Opening inventory cutover verification';
const UI_JOB = 'Comprehensive UI and contract verification';
const DEVELOPMENT_JOB = 'Development verification gate';
const TARGETED_JOB = 'Targeted PostgreSQL regressions (development only)';
const CUTOVER_STEP = 'Run S4-5 I4 cutover inclusion and opening inventory cutover regressions';
const MAIN_EVENTS = new Set(['push', 'workflow_dispatch', 'schedule']);
const CUTOVER_CANDIDATE_LIMIT = 30;

const CERTIFICATION_JOBS = [...GROUP_JOBS, CERTIFICATION_JOB, UI_JOB, CUTOVER_JOB];
const ENFORCED_JOBS = new Set([...CERTIFICATION_JOBS, DEVELOPMENT_JOB, TARGETED_JOB]);
// GitHub lists every job of a workflow in every attempt, skipped ones included.
// A contract test pins these names to the workflows.
const WORKFLOW_JOBS = {
  [`.github/workflows/${CI_WORKFLOW}`]: [...CERTIFICATION_JOBS, DEVELOPMENT_JOB, TARGETED_JOB,
    'Classify development impact', 'cutover-scope', 'Weekly sweep measurement'],
  [`.github/workflows/${UI_WORKFLOW}`]: ['validate-modules'],
};

// Verdict steps only report other jobs' results, so their failure is explained
// by a failed job of the same attempt. The history step restates earlier
// attempts, which are judged here directly.
const VERDICT_STEPS = new Set(['Require every selected result', 'Require complete exact-run verification']);
const HISTORY_STEP = 'Require accountable attempt history';
const NETWORK_STEP = 'Block external egress for database work';
const CLEANUP_STEP = 'Restore runner network';
const MEASURE_STEP = 'Measure CI execution';
const NOT_STARTED = /^The job was not started because /;

// Steps that only prepare the runner, each with the log evidence that proves an
// environment failure. `errors` extracts every terminal error of the tool and
// all of them must be environmental: a step name alone never proves anything.
// Build, migration, isolation and regression steps are never retryable.
const HTTP_OUTAGE = '(?:429|5\\d\\d)';
const ENVIRONMENT_FAILURES = [
  { step: /^Initialize containers$/, errors: /Error response from daemon: .*/g,
    environmental: /(TLS handshake timeout|i\/o timeout|connection reset by peer|context deadline exceeded|no such host|toomanyrequests|Client\.Timeout exceeded|received unexpected HTTP status: 5\d\d)/ },
  { step: /^(Checkout|Run actions\/checkout@v\d+)$/, errors: /^fatal: .*/gm,
    environmental: new RegExp(`unable to access .*(Could not resolve host|Failed to connect|Connection (timed out|reset)|returned error: ${HTTP_OUTAGE})`) },
  { step: /^(Setup Node(\.js)?|Set up job)$/, errors: /##\[error\].*/g,
    environmental: new RegExp(`(ETIMEDOUT|ECONNRESET|EAI_AGAIN|ENOTFOUND|(status code|HTTP|error:?) ?${HTTP_OUTAGE}\\b)`) },
  { step: /^(Install dependencies|Install deps)$/, errors: /npm (?:error|ERR!) code \S+/g,
    environmental: /code (ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ERR_SOCKET_TIMEOUT|E429|E5\d\d)$/ },
];

const succeeded = (job) => job?.conclusion === 'success' && job.steps?.length > 0
  && job.steps.every((step) => step.conclusion === 'success');

// The log lines one step wrote. Timestamps bound the step (whole seconds).
function stepLog(log, step) {
  const from = Date.parse(step.started_at);
  const to = Date.parse(step.completed_at) + 1000;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return '';
  return String(log).split('\n').map((line) => line.match(/^(\S+Z) (.*)$/))
    .filter((match) => match && Date.parse(match[1]) >= from && Date.parse(match[1]) < to)
    .map((match) => match[2].trimEnd()).join('\n');
}

// Returns the demonstrated environmental cause of a failed job, or null.
async function environmentCause(api, job) {
  if (job.conclusion !== 'failure') return null; // cancelled and timed-out work is ambiguous
  const steps = job.steps || [];
  if (!steps.length) {
    // GitHub also drops the steps of old jobs, so only its own annotation
    // proves that this job never started.
    const failures = (await api.jobAnnotations(job.id)).filter((entry) => entry.annotation_level === 'failure');
    return failures.length > 0 && failures.every((entry) => NOT_STARTED.test(entry.message)) ? 'job was never started' : null;
  }
  const failed = steps.filter((step) => !['success', 'skipped'].includes(step.conclusion));
  const [primary, secondary, ...others] = failed;
  const kind = ENVIRONMENT_FAILURES.find(({ step }) => step.test(primary?.name));
  if (!kind || primary.conclusion !== 'failure' || others.length) return null;
  // Without a checkout the unconditional network cleanup has no script to run;
  // that is harmless only while no isolated network was ever created.
  if (secondary && !(secondary.name === CLEANUP_STEP && /^(Initialize|Checkout|Run actions\/checkout)/.test(primary.name)
    && !steps.some((step) => step.name === NETWORK_STEP && step.conclusion !== 'skipped'))) return null;
  const ranAfter = steps.slice(steps.indexOf(primary) + 1).filter((step) => step.conclusion === 'success');
  if (ranAfter.some((step) => !/^(Post |Stop containers$|Complete job$)/.test(step.name) && ![CLEANUP_STEP, MEASURE_STEP].includes(step.name))) return null;
  const log = stepLog(await api.jobLog(job.id), primary);
  const errors = log.match(kind.errors) || [];
  if (!/##\[error\]/.test(log) || !errors.length) return null;
  // The runner's closing "exit code" line restates the tool's failure.
  const causes = errors.filter((line) => !/^##\[error\](Process completed with|exit code)/i.test(line));
  return causes.length && causes.every((line) => kind.environmental.test(line)) ? `${primary.name}: ${causes[0]}`.slice(0, 200) : null;
}

// Complete account of one run over attempts 1..run.run_attempt.
// { ok, reason, latest: Map<name, job>, clean, recovered: [line] }
//   ok    — every attempt lists every job of its workflow, agrees with GitHub's
//           own conclusion, and failed only for demonstrated environment causes
//   clean — the last attempt itself has no failed job
async function runHistory(api, run, { only } = {}) {
  const refuse = (reason) => ({ ok: false, reason: `run=${run.id} ${reason}`, latest: new Map(), clean: false, recovered: [] });
  const attempts = run.run_attempt;
  if (!Number.isInteger(attempts) || attempts < 1) return refuse('attempt count unavailable');
  const inventory = WORKFLOW_JOBS[String(run.path).replace(/@.*$/, '')];
  if (!inventory) return refuse(`belongs to an unknown workflow (${run.path})`);
  const jobs = await api.runJobs(run.id);
  const recovered = [];
  const judged = new Set();
  if (jobs.some((job) => !Number.isInteger(job.run_attempt) || job.run_attempt < 1 || job.run_attempt > attempts)) {
    return refuse('job attempt outside the recorded history');
  }
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const all = jobs.filter((job) => job.run_attempt === attempt);
    if (!all.length) return refuse(`attempt=${attempt} has no job record`);
    const names = all.map((job) => job.name);
    const incomplete = inventory.filter((name) => names.filter((listed) => listed === name).length !== 1);
    if (incomplete.length || names.length !== inventory.length) {
      return refuse(`attempt=${attempt} does not list every job exactly once${incomplete.length ? `: ${incomplete.join(', ')}` : ''}`);
    }
    // GitHub's own result must agree with the jobs it lists: a result that no
    // listed job explains means evidence is missing.
    const result = attempt === attempts && run.status ? run : await api.attempt(run.id, attempt);
    const failing = all.some((job) => !['success', 'skipped'].includes(job.conclusion));
    const accounted = failing ? (only ? result.conclusion !== 'success' : result.conclusion === 'failure') : result.conclusion === 'success';
    if (result.status !== 'completed' || !accounted) {
      return refuse(`attempt=${attempt} concluded ${result.conclusion} (${result.status}), which its listed jobs do not explain`);
    }
    const considered = all.filter((job) => !only || job.name === only);
    let explained = 0;
    const verdicts = [];
    for (const job of considered) {
      const where = `attempt=${attempt} job=${job.name}`;
      if (job.conclusion === 'skipped') continue;
      if (job.conclusion === 'success') {
        if (ENFORCED_JOBS.has(job.name) && !succeeded(job)) return refuse(`${where} is partial`);
        continue;
      }
      const failedSteps = (job.steps || []).filter((step) => !['success', 'skipped'].includes(step.conclusion)).map((step) => step.name);
      if (job.conclusion === 'failure' && failedSteps.length === 1 && failedSteps[0] === HISTORY_STEP) continue;
      if (job.conclusion === 'failure' && failedSteps.length === 1 && VERDICT_STEPS.has(failedSteps[0])) { verdicts.push(where); continue; }
      // A later attempt lists jobs it did not re-execute under a new id with
      // their original start time: same execution, already judged.
      const execution = job.started_at && `${job.name}@${job.started_at}`;
      if (execution && judged.has(execution)) { explained += 1; continue; }
      let cause = null;
      let unavailable = '';
      try { cause = await environmentCause(api, job); } catch (error) { unavailable = ` (${error.message})`; }
      if (!cause) return refuse(`${where} ${job.conclusion} at "${failedSteps[0] || 'unknown step'}" is not a demonstrated environment failure${unavailable}`);
      if (execution) judged.add(execution);
      explained += 1;
      recovered.push(`RECOVERED run=${run.id} ${where} cause=${cause}`);
    }
    if (verdicts.length && !explained) return refuse(`${verdicts[0]} failed without a failed job that explains it`);
  }
  const last = jobs.filter((job) => job.run_attempt === attempts);
  return { ok: true, reason: '', recovered, latest: new Map(last.map((job) => [job.name, job])),
    clean: last.every((job) => ['success', 'skipped'].includes(job.conclusion)) };
}

// Judges the earlier attempts of a run that is still executing.
async function attemptHistory({ api, runId, attempt }) {
  if (!Number.isInteger(attempt) || attempt < 1) return { ok: false, reason: 'attempt number unavailable', recovered: [] };
  if (attempt === 1) return { ok: true, reason: '', recovered: [] };
  const earlier = { ...api, runJobs: async (id) => (await api.runJobs(id)).filter((job) => job.run_attempt !== attempt) };
  const { path: workflow } = await api.run(runId);
  return runHistory(earlier, { id: runId, path: workflow, run_attempt: attempt - 1 });
}

async function generalEvidence(api, sha) {
  const runs = (await api.workflowRuns(CI_WORKFLOW, { head_sha: sha }))
    .filter((run) => run.head_branch === 'main' && MAIN_EVENTS.has(run.event))
    .sort((a, b) => Number(b.id) - Number(a.id));
  const refuse = (reason) => ({ run: null, reason });
  let accepted = null;
  const recovered = [];
  // Every main run of this exact source counts, older ones included.
  for (const run of runs) {
    if (run.status !== 'completed') return refuse(`run=${run.id} is unresolved (${run.status})`);
    const history = await runHistory(api, run);
    if (!history.ok) return refuse(history.reason);
    recovered.push(...history.recovered);
    if (accepted) continue;
    // Newer evidence must be green itself; only an older failure can be recovered.
    if (!history.clean) return refuse(`run=${run.id} is newer than any certification and did not finish successfully`);
    if (run.event !== 'workflow_dispatch') continue;
    const certification = history.latest.get(CERTIFICATION_JOB);
    if (!certification || certification.conclusion === 'skipped') continue;
    const missing = CERTIFICATION_JOBS.filter((name) => !succeeded(history.latest.get(name)));
    if (missing.length) return refuse(`run=${run.id} lacks complete evidence for ${missing.join(', ')}`);
    accepted = run;
  }
  return accepted ? { run: accepted, recovered } : refuse('no certification run');
}

// The main push verifies UI and contracts in its own workflow. A failure there
// is a failure of this SHA, whatever certification reports later.
async function uiPushEvidence(api, sha) {
  const runs = (await api.workflowRuns(UI_WORKFLOW, { head_sha: sha }))
    .filter((run) => run.head_branch === 'main' && run.event === 'push');
  // Every main push runs this workflow (no path filter): an empty list is missing evidence.
  if (!runs.length) return { ok: false, reason: `no main push run of ${UI_WORKFLOW} for ${sha}` };
  const recovered = [];
  for (const run of runs) {
    if (run.status !== 'completed') return { ok: false, reason: `run=${run.id} is unresolved (${run.status})` };
    const history = await runHistory(api, run);
    if (!history.ok) return history;
    recovered.push(...history.recovered);
  }
  return { ok: true, recovered, count: runs.length };
}

async function cutoverEvidence(api, git, classify, sha) {
  const runs = (await api.workflowRuns(CI_WORKFLOW, { branch: 'main' }))
    .filter((run) => run.head_branch === 'main' && MAIN_EVENTS.has(run.event))
    .sort((a, b) => Number(b.id) - Number(a.id));
  let checked = 0;
  for (const run of runs) {
    if (!git.isAncestor(run.head_sha, sha)) continue;
    if (++checked > CUTOVER_CANDIDATE_LIMIT) break;
    if (run.head_sha !== sha && classify(run.head_sha, sha, 'ci') !== false) continue;
    if (run.status !== 'completed') return null;
    const history = await runHistory(api, run, { only: CUTOVER_JOB });
    if (!history.ok) return null;
    const job = history.latest.get(CUTOVER_JOB);
    if (!job || job.conclusion === 'skipped') continue;
    const step = job && job.steps.find((s) => s.name === CUTOVER_STEP);
    if (job.conclusion !== 'success' || !job.steps?.length
      || !job.steps.every((s) => s.conclusion === 'success')
      || !step || step.conclusion !== 'success') return null;
    // Test, fixture, selector and workflow changes invalidate ancestor evidence
    // even when the shipped cutover code itself is unchanged.
    return run;
  }
  return null;
}

async function lastDeployedSha(api, git, sha) {
  const runs = await api.workflowRuns(DEPLOY_WORKFLOW, { branch: 'main', status: 'success' });
  const run = runs.find((r) => r.conclusion === 'success');
  if (!run) return { base: null, note: 'no successful Fly deploy found' };
  if (!git.isAncestor(run.head_sha, sha)) return { base: null, note: `last deploy ${run.head_sha} is not an ancestor` };
  return { base: run.head_sha, note: `last deploy run ${run.id}` };
}

// Returns { ok, lines }. Never throws for evidence problems: they refuse.
async function evaluate({ api, git, classify, sha }) {
  const lines = [];
  if (!/^[0-9a-f]{40}$/.test(sha)) return { ok: false, lines: [`REFUSE expected SHA is not a full SHA: ${sha}`] };

  const general = await generalEvidence(api, sha);
  if (!general.run) {
    return { ok: false, lines: [`REFUSE no fully successful ${CERTIFICATION_JOB} with every regression group (${GROUP_JOBS.join(', ')}) on main for ${sha}`,
      `REASON ${general.reason}`] };
  }
  lines.push(...general.recovered, `CERTIFICATION=PASS run=${general.run.id} event=${general.run.event}`);

  const ui = await uiPushEvidence(api, sha);
  if (!ui.ok) return { ok: false, lines: [...lines, `REFUSE main UI verification of ${sha} has an unaccountable run`, `REASON ${ui.reason}`] };
  lines.push(...ui.recovered, `UI_PUSH_HISTORY=PASS runs=${ui.count}`);

  const { base, note } = await lastDeployedSha(api, git, sha);
  const required = base === null ? true : classify(base, sha, 'release') !== false;
  lines.push(`CUTOVER_BASE=${base || 'UNKNOWN'} (${note}) CUTOVER_REQUIRED=${required}`);
  if (!required) return { ok: true, lines: [...lines, 'CUTOVER_CI=NOT_REQUIRED'] };

  const cutover = await cutoverEvidence(api, git, classify, sha);
  if (!cutover) return { ok: false, lines: [...lines, `REFUSE no successful cutover verification on main covering ${sha}`] };
  return { ok: true, lines: [...lines, `CUTOVER_CI=PASS run=${cutover.id} commit=${cutover.head_sha}`] };
}

function githubApi(repository, token, fetcher = (...args) => fetch(...args)) {
  if (!repository || !token) throw new Error('GitHub API credentials unavailable');
  const request = async (url, json = true) => {
    const response = await fetcher(`https://api.github.com/repos/${repository}/${url}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    });
    if (!response.ok) throw new Error(`GitHub API ${response.status} for ${url}`);
    return json ? response.json() : response.text();
  };
  // Reads every page; fewer records than GitHub reports is not evidence.
  const complete = async (url, key) => {
    const records = [];
    for (let page = 1; ; page += 1) {
      const body = await request(`${url}&per_page=100&page=${page}`);
      records.push(...body[key]);
      if (records.length >= body.total_count) return records;
      if (!body[key].length) throw new Error(`GitHub ${key} list truncated`);
    }
  };
  return {
    async workflowRuns(workflow, filters) {
      const url = `actions/workflows/${workflow}/runs?${new URLSearchParams(filters)}`;
      // An exact SHA needs its whole history; other listings are recency scans.
      if (filters.head_sha) return complete(url, 'workflow_runs');
      return (await request(`${url}&per_page=100`)).workflow_runs;
    },
    async runJobs(runId) { return complete(`actions/runs/${runId}/jobs?filter=all`, 'jobs'); },
    async run(runId) { return request(`actions/runs/${runId}`); },
    async attempt(runId, attempt) { return request(`actions/runs/${runId}/attempts/${attempt}`); },
    async jobLog(jobId) { return request(`actions/jobs/${jobId}/logs`, false); },
    async jobAnnotations(jobId) { return request(`check-runs/${jobId}/annotations?per_page=100`); },
    async commit(sha) {
      const commit = await request(`git/commits/${sha}`);
      return { tree: commit.tree.sha, parents: commit.parents.map((parent) => parent.sha) };
    },
  };
}

const localGit = {
  isAncestor(ancestor, sha) {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', ancestor, sha], { cwd: ROOT, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  },
};

// true | false; anything unexpected is true (fail closed).
function localClassify(base, head, mode = 'release') {
  try {
    const out = execFileSync('node', [path.join(__dirname, 'cutover-impact.js'), `--mode=${mode}`, base, head], { cwd: ROOT, encoding: 'utf8' });
    process.stdout.write(out.replace(/^/gm, '  '));
    return !/^CUTOVER_REQUIRED=false$/m.test(out);
  } catch {
    return true;
  }
}

async function historyMain(env = process.env) {
  let result;
  try {
    result = await attemptHistory({ api: githubApi(env.GITHUB_REPOSITORY, env.GH_TOKEN),
      runId: env.GITHUB_RUN_ID, attempt: Number(env.GITHUB_RUN_ATTEMPT) });
  } catch (error) {
    result = { ok: false, reason: `history unavailable: ${error.message}`, recovered: [] };
  }
  for (const line of result.recovered) console.log(line);
  if (!result.ok) {
    console.error(`REFUSE ${result.reason}`);
    console.error('A rerun cannot replace this failure. Diagnose it and verify the correction on a new commit.');
    process.exitCode = 1;
  }
  console.log(`ATTEMPT_HISTORY=${result.ok ? 'PASS' : 'REFUSED'} attempt=${env.GITHUB_RUN_ATTEMPT}`);
}

async function main() {
  const { EXPECTED_SHA, GITHUB_REPOSITORY, GH_TOKEN } = process.env;
  let result;
  try {
    if (!GITHUB_REPOSITORY || !GH_TOKEN) throw new Error('GITHUB_REPOSITORY and GH_TOKEN are required');
    result = await evaluate({ api: githubApi(GITHUB_REPOSITORY, GH_TOKEN), git: localGit, classify: localClassify, sha: EXPECTED_SHA || '' });
  } catch (error) {
    result = { ok: false, lines: [`REFUSE gate error: ${error.message}`] };
  }
  for (const line of result.lines) console.log(line);
  console.log(`RELEASE_GATE=${result.ok ? 'PASS' : 'REFUSED'}`);
  if (!result.ok) process.exitCode = 1;
}

if (require.main === module) {
  if (process.argv[2] === '--attempt-history') historyMain();
  else main();
}

module.exports = { evaluate, runHistory, attemptHistory, succeeded, githubApi, WORKFLOW_JOBS, GROUP_JOBS, TARGETED_JOB, GENERAL_JOB, CERTIFICATION_JOB, CUTOVER_JOB, CUTOVER_STEP };

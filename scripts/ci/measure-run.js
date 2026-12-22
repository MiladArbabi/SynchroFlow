#!/usr/bin/env node
'use strict';

// Uses only GitHub's run/job timestamps. Runner-minutes are not billing data.
const fs = require('node:fs');
const { githubApi } = require('./release-gate.js');

// Steps that prepare a job rather than verify anything.
const SETUP = /^(Set up job|Initialize containers|Checkout|Setup Node(\.js)?|Install (dependencies|deps)|Build (security boundary|workspace dependencies)|Validate generated artifact ownership|Block external egress for database work|Provision reconnect executor\/owner roles before migrations|Revoke PUBLIC TEMPORARY on the CI service database|Apply migrations and release assertions|Run (actions\/|npm (ci|run build)).*)$/;

async function measure({ repository, runId, token, fetcher = fetch, now = Date.now() }) {
  const api = githubApi(repository, token, fetcher);
  if (!runId) throw new Error('GitHub run metadata unavailable');
  const [run, jobs] = await Promise.all([api.run(runId), api.runJobs(runId)]);
  const seconds = (entry) => Math.max(0, (Date.parse(entry.completed_at) - Date.parse(entry.started_at)) / 1000);
  const minutes = (total) => Math.round(total / 60 * 100) / 100;
  const sum = (entries) => entries.reduce((total, entry) => total + seconds(entry), 0);
  // A later attempt repeats carried-over jobs with their original start time.
  const executed = new Map();
  for (const job of [...jobs].sort((a, b) => (a.run_attempt || 1) - (b.run_attempt || 1))) {
    const key = `${job.name}@${job.started_at}`;
    if (job.started_at && job.completed_at && job.conclusion !== 'skipped' && !executed.has(key)) executed.set(key, job);
  }
  const completed = [...executed.values()];
  const critical = completed.reduce((longest, job) => (!longest || seconds(job) > seconds(longest) ? job : longest), null);
  return {
    elapsedMinutes: minutes(Math.max(0, (now - Date.parse(run.created_at)) / 1000)),
    runnerMinutes: minutes(sum(completed)),
    setupMinutes: minutes(sum(completed.flatMap((job) => (job.steps || [])
      .filter((step) => SETUP.test(step.name) && step.started_at && step.completed_at)))),
    retryMinutes: minutes(sum(completed.filter((job) => (job.run_attempt || 1) > 1))),
    criticalJob: critical?.name || '-', criticalMinutes: critical ? minutes(seconds(critical)) : 0,
    measuredJobs: completed.length, attempts: run.run_attempt || 1,
  };
}

async function main(env = process.env) {
  try {
    const result = await measure({ repository: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID,
      token: env.GH_TOKEN });
    const line = `CI_MEASUREMENT workload=${env.CI_WORKLOAD || env.GITHUB_EVENT_NAME || 'unknown'} elapsed_minutes=${result.elapsedMinutes} runner_minutes=${result.runnerMinutes} setup_minutes=${result.setupMinutes} retry_minutes=${result.retryMinutes} critical_minutes=${result.criticalMinutes} critical_job="${result.criticalJob}" completed_jobs=${result.measuredJobs} attempts=${result.attempts} run=${env.GITHUB_RUN_ID}`;
    console.log(line);
    if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY,
      `### CI execution measurement\n\n${line}\n\nRunner time is not billing cost. Elapsed time includes waiting between attempts. Compare runs of the same workload only.\n`);
  } catch (error) {
    console.error(`CI_MEASUREMENT_UNAVAILABLE reason=${error.message}`);
  }
}

if (require.main === module) main();
module.exports = { measure, main };

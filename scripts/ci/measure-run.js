#!/usr/bin/env node
'use strict';

// Uses only GitHub's run/job timestamps. Runner-minutes are not billing data.
const fs = require('node:fs');

async function measure({ repository, runId, token, fetcher = fetch }) {
  if (!repository || !runId || !token) throw new Error('GitHub run metadata unavailable');
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' };
  const get = async (endpoint) => {
    const response = await fetcher(`https://api.github.com/repos/${repository}/${endpoint}`, { headers });
    if (!response.ok) throw new Error(`GitHub API ${response.status}`);
    return response.json();
  };
  const [run, page] = await Promise.all([
    get(`actions/runs/${runId}`), get(`actions/runs/${runId}/jobs?filter=latest&per_page=100`),
  ]);
  if (page.total_count > page.jobs.length) throw new Error('job list truncated');
  const completed = page.jobs.filter((job) => job.started_at && job.completed_at);
  const seconds = completed.reduce((sum, job) => sum + Math.max(0,
    (Date.parse(job.completed_at) - Date.parse(job.started_at)) / 1000), 0);
  const feedback = Math.max(0, (Date.now() - Date.parse(run.created_at)) / 1000);
  return { runnerMinutes: Math.round(seconds / 60 * 100) / 100,
    feedbackMinutes: Math.round(feedback / 60 * 100) / 100, measuredJobs: completed.length };
}

async function main(env = process.env) {
  try {
    const result = await measure({ repository: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID,
      token: env.GH_TOKEN });
    const line = `CI_MEASUREMENT runner_minutes=${result.runnerMinutes} feedback_minutes=${result.feedbackMinutes} completed_jobs=${result.measuredJobs} run=${env.GITHUB_RUN_ID}`;
    console.log(line);
    if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY,
      `### CI execution measurement\n\n${line}\n\nRunner time is not billing cost.\n`);
  } catch (error) {
    console.error(`CI_MEASUREMENT_UNAVAILABLE reason=${error.message}`);
  }
}

if (require.main === module) main();
module.exports = { measure, main };

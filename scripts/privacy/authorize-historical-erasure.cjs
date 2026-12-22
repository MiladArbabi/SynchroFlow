#!/usr/bin/env node
'use strict';

// Founder-run operational command (Release A.1). Dry run unless --execute yes is given.
// It only records an authorized case; the existing privacy worker performs the erasure.
// Never loads .env and never prints evidence. The database repeats every check.
const fs = require('node:fs');
const { Client } = require('pg');

const OPTIONS = ['--shop-id', '--installation-id', '--operator', '--case-file', '--execute', '--confirm-shop-id'];

function parse(argv, env) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!OPTIONS.includes(argv[i]) || !argv[i + 1] || args[argv[i]]) throw new Error('PRIVACY_HISTORICAL_INVALID_ARGUMENTS');
    args[argv[i]] = argv[i + 1];
  }
  const shop = Number(args['--shop-id']);
  const installation = Number(args['--installation-id']);
  const operator = args['--operator'];
  const execute = args['--execute'] !== undefined;
  const founders = (env.PRIVACY_COMPLETION_FOUNDERS || '').split(',').map(s => s.trim());
  if (!Number.isSafeInteger(shop) || shop <= 0 || !Number.isSafeInteger(installation) || installation <= 0
    || !/^[A-Za-z0-9._-]{3,80}$/.test(operator || '') || !founders.includes(operator) || !args['--case-file']
    || !env.PGMIGRATION_USER || !env.PGMIGRATION_PASSWORD || env.PGMIGRATION_USER === 'sf_app') {
    throw new Error('PRIVACY_HISTORICAL_NOT_AUTHORIZED');
  }
  // Executing needs both words; a confirmation without --execute is a mistake, not a dry run.
  if (execute ? args['--execute'] !== 'yes' || args['--confirm-shop-id'] !== args['--shop-id'] : args['--confirm-shop-id'] !== undefined) {
    throw new Error('PRIVACY_HISTORICAL_NOT_CONFIRMED');
  }
  const stat = fs.statSync(args['--case-file']);
  if (!stat.isFile() || stat.size > 16384 || stat.mode & 0o077) throw new Error('PRIVACY_HISTORICAL_CASE_FILE_UNSAFE');
  let evidence;
  try { evidence = JSON.parse(fs.readFileSync(args['--case-file'], 'utf8')); } catch { throw new Error('PRIVACY_HISTORICAL_EVIDENCE'); }
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) throw new Error('PRIVACY_HISTORICAL_EVIDENCE');
  return { shop, installation, operator, execute, evidence };
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const input = parse(argv, env);
  const client = new Client({ host: env.PGHOST, port: Number(env.PGPORT || 5432),
    database: env.PGDATABASE, user: env.PGMIGRATION_USER, password: env.PGMIGRATION_PASSWORD,
    application_name: 'privacy-historical-erasure' });
  try {
    await client.connect();
    const role = await client.query('SELECT current_user AS role');
    if (role.rows[0]?.role !== env.PGMIGRATION_USER) throw new Error('PRIVACY_HISTORICAL_NOT_AUTHORIZED');
    // PostgreSQL itself refuses any write during a dry run.
    await client.query(input.execute ? 'BEGIN' : 'BEGIN TRANSACTION READ ONLY');
    const result = await client.query(
      'SELECT public.authorize_historical_shop_erasure($1, $2, $3, $4::jsonb, $5) AS outcome',
      [input.shop, input.installation, input.operator, JSON.stringify(input.evidence), input.execute]);
    await client.query('COMMIT');
    process.stdout.write(`PRIVACY_HISTORICAL=${result.rows[0].outcome} mode=${input.execute ? 'EXECUTE' : 'DRY_RUN'} shop=${input.shop}\n`);
  } finally { await client.end(); }
}

if (require.main === module) {
  main().catch(error => {
    console.error(/^PRIVACY_[A-Z_]+$/.test(error.message || '') ? error.message : 'PRIVACY_HISTORICAL_FAILED');
    process.exitCode = 1;
  });
}
module.exports = { parse, main };

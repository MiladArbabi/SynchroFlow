#!/usr/bin/env node
'use strict';

// Founder-run operational command. Never loads .env and never prints evidence.
// Possession of migration credentials plus the explicit founder allowlist is
// required; the database function grants no completion authority to sf_app.
const fs = require('node:fs');
const { Client } = require('pg');

function parse(argv, env) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i]?.startsWith('--') || !argv[i + 1] || args[argv[i]]) throw new Error('INVALID_ARGUMENTS');
    args[argv[i]] = argv[i + 1];
  }
  const id = args['--request-id'];
  const shop = Number(args['--shop-id']);
  const operator = args['--operator'];
  const founders = (env.PRIVACY_COMPLETION_FOUNDERS || '').split(',').map(s => s.trim());
  if (!/^[0-9a-f-]{36}$/i.test(id || '') || args['--confirm-request-id'] !== id
    || !Number.isSafeInteger(shop) || shop <= 0 || !/^[A-Za-z0-9._-]{3,80}$/.test(operator || '')
    || !founders.includes(operator) || !args['--evidence-file'] || !env.PGMIGRATION_USER
    || !env.PGMIGRATION_PASSWORD || env.PGMIGRATION_USER === 'sf_app') {
    throw new Error('PRIVACY_COMPLETION_NOT_AUTHORIZED');
  }
  const stat = fs.statSync(args['--evidence-file']);
  if (!stat.isFile() || stat.size > 16384 || stat.mode & 0o077) throw new Error('PRIVACY_COMPLETION_EVIDENCE_FILE_UNSAFE');
  const evidence = JSON.parse(fs.readFileSync(args['--evidence-file'], 'utf8'));
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) throw new Error('PRIVACY_COMPLETION_EVIDENCE');
  return { id, shop, operator, evidence };
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const input = parse(argv, env);
  const client = new Client({ host: env.PGHOST, port: Number(env.PGPORT || 5432),
    database: env.PGDATABASE, user: env.PGMIGRATION_USER, password: env.PGMIGRATION_PASSWORD,
    application_name: 'privacy-completion' });
  try {
    await client.connect();
    const role = await client.query('SELECT current_user AS role');
    if (role.rows[0]?.role !== env.PGMIGRATION_USER) throw new Error('PRIVACY_COMPLETION_NOT_AUTHORIZED');
    const result = await client.query(
      'SELECT public.complete_shopify_privacy_request($1, $2::uuid, $3, $4::jsonb) AS outcome',
      [input.shop, input.id, input.operator, JSON.stringify(input.evidence)]);
    process.stdout.write(`PRIVACY_COMPLETION=${result.rows[0].outcome} request=${input.id}\n`);
  } finally { await client.end(); }
}

if (require.main === module) {
  main().catch(error => { console.error(error.message?.startsWith('PRIVACY_') ? error.message : 'PRIVACY_COMPLETION_FAILED'); process.exitCode = 1; });
}
module.exports = { parse, main };

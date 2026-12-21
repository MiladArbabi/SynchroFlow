#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { Client } = require('pg');

const fields = ['--user-id', '--case-id', '--confirm-case-id', '--operator', '--evidence-file'];
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function parse(argv, env) {
  const args = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    if (!fields.includes(argv[i]) || args.has(argv[i]) || !argv[i + 1]) {
      throw new Error('PERSONAL_ERASURE_INVALID_ARGUMENTS');
    }
    args.set(argv[i], argv[i + 1]);
  }
  const user = Number(args.get('--user-id'));
  const caseId = args.get('--case-id');
  const operator = args.get('--operator');
  const allowed = (env.PERSONAL_ERASURE_OPERATORS || '').split(',').map(value => value.trim());
  if (!Number.isInteger(user) || user <= 0 || user > 2147483647 || !uuid.test(caseId)
    || args.get('--confirm-case-id') !== caseId || !/^[A-Za-z0-9._-]{3,80}$/.test(operator)
    || !allowed.includes(operator) || !env.PGHOST || !env.PGDATABASE || !env.PGMIGRATION_USER
    || env.PGMIGRATION_USER === 'sf_app' || !env.PGMIGRATION_PASSWORD || !args.has('--evidence-file')) {
    throw new Error('PERSONAL_ERASURE_NOT_AUTHORIZED');
  }
  const fd = fs.openSync(args.get('--evidence-file'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW
    | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 4096) {
      throw new Error('PERSONAL_ERASURE_EVIDENCE_FILE_UNSAFE');
    }
    const evidence = JSON.parse(fs.readFileSync(fd, 'utf8'));
    if (!evidence || Object.keys(evidence).length !== 4
      || evidence.subject_user_id !== user || evidence.case_id !== caseId
      || !uuid.test(evidence.identity_verification) || !uuid.test(evidence.deletion_confirmation)
      || evidence.identity_verification.toLowerCase() === evidence.deletion_confirmation.toLowerCase()) {
      throw new Error('PERSONAL_ERASURE_EVIDENCE_REQUIRED');
    }
    return { user, caseId, operator, evidence };
  } finally {
    fs.closeSync(fd);
  }
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const { user, caseId, operator, evidence } = parse(argv, env);
  // Matches the founder-only privacy completion command. No implicit dotenv,
  // default database, or runtime credentials.
  const client = new Client({ host: env.PGHOST, port: Number(env.PGPORT || 5432),
    database: env.PGDATABASE, user: env.PGMIGRATION_USER, password: env.PGMIGRATION_PASSWORD,
    application_name: 'personal-account-erasure', connectionTimeoutMillis: 5000,
    statement_timeout: 30000 });
  try {
    await client.connect();
    const { rows: [authority] } = await client.query(`
      SELECT current_user = pg_get_userbyid(proowner) AS allowed
      FROM pg_proc WHERE oid = 'public.erase_personal_account(integer,uuid,text,jsonb)'::regprocedure
    `);
    if (!authority?.allowed) throw new Error('PERSONAL_ERASURE_NOT_AUTHORIZED');
    const { rows: [result] } = await client.query(
      'SELECT public.erase_personal_account($1, $2::uuid, $3, $4::jsonb) AS outcome',
      [user, caseId, operator, JSON.stringify(evidence)]);
    process.stdout.write(`PERSONAL_ERASURE=${result.outcome} case=${caseId}\n`);
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch(error => {
    const code = error.code === '55P03' || error.code === '40P01' ? 'PERSONAL_ERASURE_RETRY'
      : /^PERSONAL_ERASURE_[A-Z_]+$/.test(error.message) ? error.message : 'PERSONAL_ERASURE_FAILED';
    console.error(code);
    process.exitCode = 1;
  });
}

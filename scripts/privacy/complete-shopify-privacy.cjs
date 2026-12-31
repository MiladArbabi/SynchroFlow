#!/usr/bin/env node
'use strict';

// Founder-run operational command. Never loads .env and never prints evidence.
// Possession of migration credentials plus the explicit founder allowlist is
// required; the database function grants no completion authority to sf_app.
//   --action complete (default)  close a request with its evidence file
//   --action verify-identity     name the customer of ONE request stopped on its identity, then let it run
//   --action withheld            write what the merchant file left out to a new private --output-file
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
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
  const action = args['--action'] || 'complete';
  const founders = (env.PRIVACY_COMPLETION_FOUNDERS || '').split(',').map(s => s.trim());
  if (!/^[0-9a-f-]{36}$/i.test(id || '') || args['--confirm-request-id'] !== id
    || !Number.isSafeInteger(shop) || shop <= 0 || !/^[A-Za-z0-9._-]{3,80}$/.test(operator || '')
    || !founders.includes(operator) || !['complete', 'verify-identity', 'withheld'].includes(action) || !env.PGMIGRATION_USER
    || !env.PGMIGRATION_PASSWORD || env.PGMIGRATION_USER === 'sf_app') {
    throw new Error('PRIVACY_COMPLETION_NOT_AUTHORIZED');
  }
  if (action === 'withheld') {
    if (!args['--output-file'] || args['--evidence-file']) throw new Error('PRIVACY_COMPLETION_NOT_AUTHORIZED');
    return { id, shop, operator, action, output: args['--output-file'] };
  }
  if (!args['--evidence-file'] || args['--output-file']) throw new Error('PRIVACY_COMPLETION_NOT_AUTHORIZED');
  const stat = fs.statSync(args['--evidence-file']);
  if (!stat.isFile() || stat.size > 16384 || stat.mode & 0o077) throw new Error('PRIVACY_COMPLETION_EVIDENCE_FILE_UNSAFE');
  const evidence = JSON.parse(fs.readFileSync(args['--evidence-file'], 'utf8'));
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) throw new Error('PRIVACY_COMPLETION_EVIDENCE');
  return { id, shop, operator, action, evidence };
}

/** The founder's own proof: who allowed it and how the customer was identified. References only, no personal data. */
function identityEvidence(evidence, receivedAt) {
  const expected = { authorization: 'approved', identity_verification: 'verified' };
  const customerId = evidence.customer_id;
  const sound = Object.entries(expected).every(([item, result]) => {
    const entry = evidence[item];
    const at = Date.parse(entry?.verified_at);
    return entry && typeof entry === 'object' && Object.keys(entry).length === 3 && entry.result === result
      && typeof entry.evidence_ref === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,119}$/.test(entry.evidence_ref)
      && at <= Date.now() && at >= receivedAt.getTime();
  });
  if (!sound || Object.keys(evidence).length !== 3 || typeof customerId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(customerId)) {
    throw new Error('PRIVACY_COMPLETION_EVIDENCE');
  }
  return customerId;
}

/**
 * Names the customer of one stopped request. The founder's verification must agree with what Shopify's request
 * itself named (its orders or its e-mail digest); a contradiction or no match leaves the request untouched.
 * Nothing is exported, erased or completed here: the normal worker, gates and completion rules still decide.
 */
async function verifyIdentity(client, { shop, id, operator, evidence }) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('app.current_tenant', $1, true)", [String(shop)]);
    const { rows: [request] } = await client.query(
      'SELECT * FROM public.shopify_privacy_requests WHERE id = $1::uuid AND shop_id = $2 FOR UPDATE', [id, shop]);
    if (!request || request.status !== 'ESCALATED' || request.customer_numeric_id || request.db_redacted_at
      || !['customers/data_request', 'customers/redact'].includes(request.topic)
      || !['CUSTOMER_ID_UNRESOLVED', 'CUSTOMER_ID_AMBIGUOUS'].includes(request.error_code)
      || !request.payload_sha256 || (request.topic === 'customers/redact' && !request.shopify_triggered_at)) {
      throw new Error('PRIVACY_IDENTITY_NOT_ELIGIBLE');
    }
    const customerId = identityEvidence(evidence, request.created_at);
    const hash = crypto.createHash('sha256').update(`${shop}:${customerId}`).digest('hex');
    const { rows: [known] } = await client.query(`SELECT
      EXISTS (SELECT 1 FROM public.customers WHERE shop_id = $1 AND external_customer_id = $2)
        OR EXISTS (SELECT 1 FROM public.orders WHERE shop_id = $1 AND customer_hashed_id = $2) AS yes`, [shop, hash]);
    if (!known.yes) throw new Error('PRIVACY_IDENTITY_UNKNOWN');
    const { rows: orders } = await client.query(`SELECT o.customer_hashed_id AS hash FROM public.external_order_identity_map m
      JOIN public.orders o ON o.lasyncro_order_id = m.lasyncro_order_id AND o.shop_id = m.shop_id
      WHERE m.shop_id = $1 AND m.platform = 'shopify' AND m.external_order_id = ANY ($2::text[])`,
    [shop, request.requested_order_ids || []]);
    if (orders.some(order => order.hash !== hash)) throw new Error('PRIVACY_IDENTITY_CONFLICT');
    const { rows: [email] } = await client.query(`SELECT EXISTS (
        SELECT 1 FROM (
          SELECT email FROM public.customers WHERE shop_id = $1 AND external_customer_id = $2
          UNION ALL SELECT payload #>> '{customer,email}' FROM public.integration_webhook_events
            WHERE shop_id = $1 AND integration = 'shopify' AND payload #>> '{customer,id}' = ANY ($4::text[])
          UNION ALL SELECT event_payload #>> '{customer,email}' FROM public.domain_events
            WHERE shop_id = $1 AND event_payload #>> '{customer,id}' = ANY ($4::text[])) known
        WHERE encode(sha256(convert_to($1::integer::text || ':' || lower(btrim(known.email)), 'UTF8')), 'hex') = $3) AS yes`,
    [shop, hash, request.customer_email_digest, [customerId, `gid://shopify/Customer/${customerId}`]]);
    const matchedBy = [orders.length ? 'orders' : null, email.yes ? 'email' : null].filter(Boolean);
    if (!matchedBy.length) throw new Error('PRIVACY_IDENTITY_UNPROVEN');
    await client.query(`INSERT INTO public.operator_audit_log (shop_id, operator_id, action_type, entity_type, entity_id, metadata)
      VALUES ($1, NULL, 'privacy_identity_verified', 'shopify_privacy_request', $2, $3::jsonb)`, [shop, id, JSON.stringify({
      operator, topic: request.topic, reason: request.error_code, matched_by: matchedBy, original_deadline_at: request.deadline_at,
      authorization: evidence.authorization, identity_verification: evidence.identity_verification })]);
    // Shopify's request, its times and its identity evidence stay; the guard clears the evidence at completion or erasure.
    await client.query(`UPDATE public.shopify_privacy_requests SET customer_numeric_id = $3, status = 'PENDING', error_code = NULL,
        attempt_count = 0, next_attempt_at = now(), deadline_at = now() + interval '48 hours', lease_expires_at = NULL,
        escalation_notice_attempts = 0, escalation_notice_next_at = NULL, escalation_notice_lease_until = NULL,
        escalation_notified_at = NULL, escalation_notice_error = NULL, updated_at = now()
      WHERE id = $1::uuid AND shop_id = $2`, [id, shop, customerId]);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
}

/** The service reads the live records under tenant isolation; nothing is stored or printed. */
async function writeWithheld({ shop, id, output }) {
  const service = path.resolve(__dirname, '../../apps/backend/dist/api/shopify/shopifyPrivacy.service.js');
  const content = await (await import(pathToFileURL(service).href)).readWithheldPrivacyContent(shop, id);
  if (!content) throw new Error('PRIVACY_WITHHELD_UNAVAILABLE');
  fs.writeFileSync(output, JSON.stringify(content, null, 2), { mode: 0o600, flag: 'wx' });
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
    if (input.action === 'withheld') {
      await writeWithheld(input);
      process.stdout.write(`PRIVACY_WITHHELD=WRITTEN request=${input.id}\n`);
      return;
    }
    if (input.action === 'verify-identity') {
      await verifyIdentity(client, input);
      process.stdout.write(`PRIVACY_IDENTITY=VERIFIED request=${input.id}\n`);
      return;
    }
    const result = await client.query(
      'SELECT public.complete_shopify_privacy_request($1, $2::uuid, $3, $4::jsonb) AS outcome',
      [input.shop, input.id, input.operator, JSON.stringify(input.evidence)]);
    process.stdout.write(`PRIVACY_COMPLETION=${result.rows[0].outcome} request=${input.id}\n`);
  } finally { await client.end(); }
}

if (require.main === module) {
  // The service imported for `withheld` keeps a pool open, so the command ends explicitly.
  main().then(() => process.exit(0), error => {
    console.error(error.message?.startsWith('PRIVACY_') ? error.message : 'PRIVACY_COMPLETION_FAILED');
    process.exit(1);
  });
}
module.exports = { parse, main };

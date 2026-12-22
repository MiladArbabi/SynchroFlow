#!/usr/bin/env node
'use strict';

// Read-only inventory for Release A.1, in two row kinds:
//   erased_identity  which already erased shops migration 0284 will reset, and why others are left alone
//   open_request     every unfinished erasure or customer request: stopped ones, whether an erasure of
//                    exactly that period covers it, and whether it holds a reinstall under A.1
// It works before 0284 is applied, runs in a READ ONLY transaction and prints internal IDs, codes,
// dates and booleans only, never a name, an address or a customer reference.
const { Client } = require('pg');

const TENANTS = `SELECT shop_id FROM public.shopify_privacy_shop_erasures
  UNION SELECT shop_id FROM public.shopify_privacy_requests WHERE status <> 'COMPLETED' ORDER BY shop_id`;
// The same conditions as privacy_reset_erased_identity(), evaluated without its writes.
const CANDIDATES = `
  WITH facts AS (
    SELECT e.shop_id, e.installation_id, e.installation_epoch::text AS installation_epoch, e.erased_at,
      i.id IS NOT NULL AS installation_found,
      public.privacy_installation_epoch(e.shop_id, e.installation_id) IS NOT DISTINCT FROM e.installation_epoch AS period_current,
      i.uninstalled_at IS NOT NULL AS uninstalled,
      public.privacy_shop_credentials_fenced(e.shop_id) IS TRUE AS credentials_fenced,
      s.name IS DISTINCT FROM i.shop_domain AS name_changes,
      EXISTS (SELECT 1 FROM public.integrations g WHERE g.shop_id = e.shop_id AND g.sync_notify_email IS NOT NULL) AS notify_email_set,
      EXISTS (SELECT 1 FROM public.integrations g WHERE g.shop_id = e.shop_id AND g.sync_last_error IS NOT NULL) AS last_error_set
    FROM public.shopify_privacy_shop_erasures e
    LEFT JOIN public.shops s ON s.id = e.shop_id
    LEFT JOIN public.shopify_app_installations i ON i.id = e.installation_id AND i.shop_id = e.shop_id
    WHERE e.shop_id = $1)
  SELECT shop_id, installation_id, installation_epoch, erased_at,
    installation_found AND period_current AND uninstalled AND credentials_fenced AS candidate,
    CASE WHEN NOT installation_found THEN 'INSTALLATION_MISSING' WHEN NOT period_current THEN 'PERIOD_NOT_CURRENT'
      WHEN NOT uninstalled THEN 'INSTALLED' WHEN NOT credentials_fenced THEN 'CREDENTIALS_NOT_FENCED' ELSE 'ELIGIBLE' END AS reason,
    name_changes, notify_email_set, last_error_set
  FROM facts ORDER BY installation_id, installation_epoch`;

const STOPPED = "'PRIVACY_RETRY_EXHAUSTED','PRIVACY_DEADLINE_EXCEEDED','SHOP_ERASURE_RESIDUAL'";
// holds_reinstall repeats hasOutstandingShopErasure() (shopifyUninstallVerification.repository.ts).
const OPEN_REQUESTS = `
  WITH facts AS (
    SELECT r.*, e.request_id IS NOT NULL AS period_erased, i.uninstalled_at IS NOT NULL AS uninstalled,
      r.installation_epoch = public.privacy_installation_epoch(r.shop_id, r.installation_id) AS period_current
    FROM public.shopify_privacy_requests r
    LEFT JOIN public.shopify_app_installations i ON i.id = r.installation_id AND i.shop_id = r.shop_id
    LEFT JOIN public.shopify_privacy_shop_erasures e ON e.shop_id = r.shop_id
      AND e.installation_id = r.installation_id AND e.installation_epoch = r.installation_epoch
    WHERE r.shop_id = $1 AND r.status <> 'COMPLETED')
  SELECT shop_id, id AS request_id, topic, status, error_code, installation_id, installation_epoch::text AS installation_epoch,
    created_at, deadline_at, db_redacted_at,
    status = 'ESCALATED' AND COALESCE(error_code IN (${STOPPED}), false) AS exhausted, period_erased,
    topic = 'shop/redact' AND uninstalled AND COALESCE(period_current, false) AND db_redacted_at IS NULL AND NOT period_erased
      AND (status IN ('PENDING','PROCESSING','FAILED') OR COALESCE(error_code IN (${STOPPED}), false)) AS holds_reinstall
  FROM facts ORDER BY created_at, id`;

async function main(env = process.env) {
  if (!env.PGMIGRATION_USER || !env.PGMIGRATION_PASSWORD || env.PGMIGRATION_USER === 'sf_app') {
    throw new Error('PRIVACY_INVENTORY_NOT_AUTHORIZED');
  }
  const client = new Client({ host: env.PGHOST, port: Number(env.PGPORT || 5432),
    database: env.PGDATABASE, user: env.PGMIGRATION_USER, password: env.PGMIGRATION_PASSWORD,
    application_name: 'privacy-identity-inventory' });
  try {
    await client.connect();
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    for (const { shop_id: shop } of (await client.query(TENANTS)).rows) {
      await client.query("SELECT set_config('app.current_tenant', $1, true)", [String(shop)]);
      for (const [kind, sql] of [['erased_identity', CANDIDATES], ['open_request', OPEN_REQUESTS]]) {
        for (const row of (await client.query(sql, [shop])).rows) process.stdout.write(`${JSON.stringify({ kind, ...row })}\n`);
      }
    }
    await client.query('ROLLBACK');
  } finally { await client.end(); }
}

if (require.main === module) {
  main().catch(error => {
    console.error(/^PRIVACY_[A-Z_]+$/.test(error.message || '') ? error.message : 'PRIVACY_INVENTORY_FAILED');
    process.exitCode = 1;
  });
}
module.exports = { main };

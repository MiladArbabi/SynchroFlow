import type { Knex } from 'knex';

/**
 * 0289 — states the privacy-record contract of 0266 (GH-1076) as explicit table privileges.
 *
 * Only the two redaction functions write these tables, as sf_privacy_executor; completion updates the erasure
 * evidence as the table owner.
 *   - shopify_privacy_erasure_sessions: no other role needs any privilege. The guards read it through
 *     privacy_erasure_active(), which runs as the table owner.
 *   - shopify_privacy_shop_erasures, shopify_redacted_customers, shopify_redacted_order_links: sf_app reads them,
 *     because the write fences run as the caller.
 *
 * Grants only: no table, function, policy or row changes. DOWN keeps these privileges: no release has ever written
 * these tables as sf_app, so an earlier application version works unchanged.
 */
export const config = { transaction: true };

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    REVOKE ALL ON public.shopify_privacy_erasure_sessions, public.shopify_privacy_shop_erasures,
      public.shopify_redacted_customers, public.shopify_redacted_order_links FROM PUBLIC, sf_app;
    GRANT SELECT ON public.shopify_privacy_shop_erasures, public.shopify_redacted_customers,
      public.shopify_redacted_order_links TO sf_app;

    DO $check$
    DECLARE
      executor constant oid := 'sf_privacy_executor'::regrole;
      target oid;
      holder oid;
      app_reads boolean;
      executor_needs text[];
    BEGIN
      FOR target, app_reads, executor_needs IN SELECT v.t::regclass, v.r, v.n FROM (VALUES
          ('public.shopify_privacy_erasure_sessions', false, ARRAY['SELECT','INSERT','DELETE']),
          ('public.shopify_privacy_shop_erasures', true, ARRAY['SELECT','INSERT']),
          ('public.shopify_redacted_customers', true, ARRAY['SELECT','INSERT','DELETE']),
          ('public.shopify_redacted_order_links', true, ARRAY['SELECT','INSERT','DELETE'])) AS v(t, r, n) LOOP
        SELECT relowner INTO holder FROM pg_catalog.pg_class WHERE oid = target;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c, LATERAL pg_catalog.aclexplode(c.relacl) a
                    WHERE c.oid = target AND a.grantee NOT IN (holder, executor) AND a.privilege_type <> 'SELECT')
          OR pg_catalog.has_table_privilege('sf_app', target, 'INSERT,UPDATE,DELETE,TRUNCATE')
          OR pg_catalog.has_table_privilege('sf_app', target, 'SELECT') IS DISTINCT FROM app_reads
          OR pg_catalog.pg_has_role('sf_app', holder, 'MEMBER') OR pg_catalog.pg_has_role('sf_app', executor, 'MEMBER')
          OR EXISTS (SELECT 1 FROM unnest(executor_needs) p WHERE NOT pg_catalog.has_table_privilege(executor, target, p))
        THEN RAISE EXCEPTION 'PRIVACY_RECORD_GRANTS_INVALID %', target::regclass; END IF;
      END LOOP;
    END $check$;
  `);
}

export async function down(): Promise<void> {
  // Deliberately nothing: see above.
}

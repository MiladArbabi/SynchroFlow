import type { Knex } from 'knex';

/** GH-1076 M1: tenant-bound privacy receipt and owner export state. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('shopify_privacy_requests', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.integer('shop_id').notNullable().references('id').inTable('shops').onDelete('CASCADE');
    table.text('shop_domain').notNullable();
    table.text('event_id').notNullable();
    table.text('topic').notNullable();
    table.text('customer_numeric_id').nullable();
    table.integer('installation_id').nullable();
    table.bigInteger('credential_generation').nullable();
    table.text('status').notNullable().defaultTo('PENDING');
    table.integer('attempt_count').notNullable().defaultTo(0);
    table.timestamp('next_attempt_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('lease_expires_at', { useTz: true }).nullable();
    table.timestamp('deadline_at', { useTz: true }).notNullable().defaultTo(knex.raw("now() + interval '48 hours'"));
    table.text('error_code').nullable();
    // Operator escalation survives shop erasure: it is tied to the retained
    // privacy receipt, never to a merchant membership or notification event.
    table.integer('escalation_notice_attempts').notNullable().defaultTo(0);
    table.timestamp('escalation_notice_next_at', { useTz: true }).nullable();
    table.timestamp('escalation_notice_lease_until', { useTz: true }).nullable();
    table.timestamp('escalation_notified_at', { useTz: true }).nullable();
    table.text('escalation_notice_error').nullable();
    table.text('export_encrypted').nullable();
    table.timestamp('export_expires_at', { useTz: true }).nullable();
    table.timestamp('review_available_until', { useTz: true }).nullable();
    table.timestamp('review_downloaded_at', { useTz: true }).nullable();
    table.timestamps(true, true);
    table.unique(['shop_id', 'topic', 'event_id'], 'shopify_privacy_request_delivery_unique');
    table.index(['status', 'next_attempt_at'], 'shopify_privacy_request_retry_idx');
  });
  await knex.raw(`
    ALTER TABLE shopify_privacy_requests
      ADD CONSTRAINT shopify_privacy_requests_topic_check
        CHECK (topic IN ('customers/data_request','customers/redact','shop/redact')),
      ADD CONSTRAINT shopify_privacy_requests_status_check
        CHECK (status IN ('PENDING','PROCESSING','REVIEW_REQUIRED','FAILED','ESCALATED','COMPLETED')),
      ADD CONSTRAINT shopify_privacy_requests_attempt_check CHECK (attempt_count >= 0),
      ADD CONSTRAINT shopify_privacy_requests_export_check
        CHECK ((export_encrypted IS NULL) = (export_expires_at IS NULL));
    ALTER TABLE shopify_privacy_requests ENABLE ROW LEVEL SECURITY;
    ALTER TABLE shopify_privacy_requests FORCE ROW LEVEL SECURITY;
    CREATE POLICY shopify_privacy_requests_tenant_policy ON shopify_privacy_requests
      USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer)
      WITH CHECK (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    REVOKE ALL ON shopify_privacy_requests FROM PUBLIC;
    GRANT SELECT, INSERT, UPDATE ON shopify_privacy_requests TO sf_app;
    REVOKE DELETE ON shopify_privacy_requests FROM sf_app;
    CREATE FUNCTION public.list_due_shopify_privacy_tenants()
      RETURNS TABLE(shop_id integer)
      LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
      AS $$
        SELECT DISTINCT p.shop_id FROM public.shopify_privacy_requests p
        WHERE p.topic = 'customers/data_request'
          AND p.status IN ('PENDING','FAILED','PROCESSING','REVIEW_REQUIRED')
          AND (p.deadline_at <= now()
            OR (p.status IN ('PENDING','FAILED') AND p.next_attempt_at <= now())
            OR (p.status = 'PROCESSING' AND p.lease_expires_at <= now())
            OR (p.status = 'REVIEW_REQUIRED' AND p.review_available_until <= now()))
      $$;
    REVOKE ALL ON FUNCTION public.list_due_shopify_privacy_tenants() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.list_due_shopify_privacy_tenants() TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('DROP FUNCTION IF EXISTS public.list_due_shopify_privacy_tenants()');
  await knex.schema.dropTableIfExists('shopify_privacy_requests');
}

import type { Knex } from 'knex';

/** Founder-only operational completion. The migration role owns the function;
 * sf_app and sf_privacy_executor have no EXECUTE grant. No runtime route exists.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE public.shopify_privacy_completion_audit (
      request_id uuid PRIMARY KEY REFERENCES public.shopify_privacy_requests(id),
      operator_identity text NOT NULL CHECK (operator_identity ~ '^[A-Za-z0-9._-]{3,80}$'),
      evidence jsonb NOT NULL,
      completed_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.shopify_privacy_completion_audit ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.shopify_privacy_completion_audit FORCE ROW LEVEL SECURITY;
    DO $policy$ BEGIN
      EXECUTE format('CREATE POLICY privacy_completion_owner ON public.shopify_privacy_completion_audit TO %I USING (true) WITH CHECK (true)', current_user);
    END $policy$;
    REVOKE ALL ON public.shopify_privacy_completion_audit FROM PUBLIC, sf_app, sf_privacy_executor;
    CREATE FUNCTION public.privacy_completion_audit_immutable() RETURNS trigger
      LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $immutable$
    BEGIN
      RAISE EXCEPTION 'PRIVACY_COMPLETION_AUDIT_IMMUTABLE';
    END $immutable$;
    CREATE TRIGGER privacy_completion_audit_immutable
      BEFORE UPDATE OR DELETE ON public.shopify_privacy_completion_audit
      FOR EACH ROW EXECUTE FUNCTION public.privacy_completion_audit_immutable();
    REVOKE ALL ON FUNCTION public.privacy_completion_audit_immutable() FROM PUBLIC, sf_app, sf_privacy_executor;
    CREATE FUNCTION public.complete_shopify_privacy_request(
      p_shop integer, p_request uuid, p_operator text, p_evidence jsonb)
      RETURNS text LANGUAGE plpgsql SECURITY DEFINER
      SET search_path = pg_catalog, public AS $complete$
    DECLARE
      receipt public.shopify_privacy_requests%ROWTYPE;
      required text[];
      item text;
      entry jsonb;
      t timestamptz;
    BEGIN
      IF p_shop IS NULL OR p_shop <= 0 THEN RAISE EXCEPTION 'PRIVACY_COMPLETION_SCOPE'; END IF;
      PERFORM set_config('app.current_tenant', p_shop::text, true);
      SELECT * INTO receipt FROM public.shopify_privacy_requests
        WHERE id = p_request AND shop_id = p_shop FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'PRIVACY_COMPLETION_SCOPE'; END IF;
      IF receipt.status = 'COMPLETED' THEN RETURN 'ALREADY_COMPLETED'; END IF;
      IF receipt.status <> 'ESCALATED' OR receipt.error_code <> 'EXTERNAL_ERASURE_OUTSTANDING'
        OR p_operator IS NULL OR p_operator !~ '^[A-Za-z0-9._-]{3,80}$' THEN
        RAISE EXCEPTION 'PRIVACY_COMPLETION_NOT_ELIGIBLE';
      END IF;
      IF receipt.topic = 'shop/redact' THEN
        required := ARRAY['historical_application_logs','external_label_files','backups','retained_identifiers'];
        IF receipt.db_redacted_at IS NULL OR NOT EXISTS (
          SELECT 1 FROM public.shopify_privacy_shop_erasures e
          WHERE e.request_id = receipt.id AND e.shop_id = p_shop
            AND e.installation_id = receipt.installation_id
            AND e.installation_epoch = receipt.installation_epoch
            AND e.evidence->>'credentials_fenced' = 'true') THEN
          RAISE EXCEPTION 'PRIVACY_COMPLETION_POSTSTATE';
        END IF;
      ELSIF receipt.topic = 'customers/redact' THEN
        required := ARRAY['historical_application_logs','external_label_files','backups'];
        IF receipt.db_redacted_at IS NULL OR NOT EXISTS (
          SELECT 1 FROM public.shopify_redacted_customers c
          WHERE c.request_id = receipt.id AND c.shop_id = p_shop
            AND c.installation_id = receipt.installation_id
            AND c.installation_epoch = receipt.installation_epoch) THEN
          RAISE EXCEPTION 'PRIVACY_COMPLETION_POSTSTATE';
        END IF;
      ELSIF receipt.topic = 'customers/data_request' THEN
        -- The owner download is deliberately database-incomplete. Require an
        -- independently reviewed database scope before export delivery closes.
        required := ARRAY['historical_application_logs','external_label_files','database_review','full_data_export'];
        IF receipt.review_downloaded_at IS NULL THEN RAISE EXCEPTION 'PRIVACY_COMPLETION_POSTSTATE'; END IF;
      ELSE
        RAISE EXCEPTION 'PRIVACY_COMPLETION_NOT_ELIGIBLE';
      END IF;
      IF p_evidence IS NULL OR jsonb_typeof(p_evidence) <> 'object'
        OR (SELECT count(*) FROM jsonb_object_keys(p_evidence)) <> cardinality(required) THEN
        RAISE EXCEPTION 'PRIVACY_COMPLETION_EVIDENCE';
      END IF;
      FOREACH item IN ARRAY required LOOP
        entry := p_evidence->item;
        IF entry IS NULL OR jsonb_typeof(entry) <> 'object'
          OR (SELECT count(*) FROM jsonb_object_keys(entry)) <> 3
          OR entry->>'result' IS NULL
          OR entry->>'result' NOT IN ('fulfilled','verified_absent','expired')
          OR entry->>'evidence_ref' IS NULL
          OR entry->>'evidence_ref' !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{1,119}$'
          OR entry->>'verified_at' IS NULL THEN
          RAISE EXCEPTION 'PRIVACY_COMPLETION_EVIDENCE';
        END IF;
        BEGIN
          t := (entry->>'verified_at')::timestamptz;
        EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'PRIVACY_COMPLETION_EVIDENCE';
        END;
        IF t > now() OR t < '2020-01-01'::timestamptz THEN
          RAISE EXCEPTION 'PRIVACY_COMPLETION_EVIDENCE';
        END IF;
        IF receipt.topic = 'customers/data_request'
          AND item IN ('database_review','full_data_export')
          AND entry->>'result' <> 'fulfilled' THEN
          RAISE EXCEPTION 'PRIVACY_COMPLETION_EVIDENCE';
        END IF;
      END LOOP;
      INSERT INTO public.shopify_privacy_completion_audit
        (request_id, operator_identity, evidence) VALUES (receipt.id, p_operator, p_evidence);
      IF receipt.topic = 'customers/redact' THEN
        -- The immutable provider reference remains available throughout carrier
        -- coordination. This audited transaction alone may clear it at closure.
        PERFORM set_config('app.privacy_completion_request', receipt.id::text, true);
        UPDATE public.carrier_label_purchase_attempts a SET provider_object_id = NULL
          FROM public.shopify_redacted_order_links l, public.shopify_redacted_customers c
          WHERE a.shop_id = p_shop AND a.provider_object_id IS NOT NULL
            AND l.shop_id = a.shop_id AND l.lasyncro_order_id = a.lasyncro_order_id
            AND l.installation_id = receipt.installation_id
            AND c.request_id = receipt.id AND c.shop_id = p_shop
            AND c.customer_hash = l.customer_hash
            AND c.installation_id = l.installation_id
            AND c.installation_epoch = receipt.installation_epoch;
        PERFORM set_config('app.privacy_completion_request', '', true);
        IF EXISTS (SELECT 1 FROM public.carrier_label_purchase_attempts a
          JOIN public.shopify_redacted_order_links l
            ON l.shop_id = a.shop_id AND l.lasyncro_order_id = a.lasyncro_order_id
          JOIN public.shopify_redacted_customers c
            ON c.shop_id = l.shop_id AND c.customer_hash = l.customer_hash
              AND c.installation_id = l.installation_id
          WHERE c.request_id = receipt.id AND c.shop_id = p_shop
            AND c.installation_epoch = receipt.installation_epoch
            AND a.provider_object_id IS NOT NULL) THEN
          RAISE EXCEPTION 'PRIVACY_COMPLETION_CARRIER_REFERENCES';
        END IF;
      END IF;
      IF receipt.topic = 'shop/redact' THEN
        UPDATE public.shopify_privacy_shop_erasures
          SET evidence = (evidence - 'external_label_references')
            || jsonb_build_object('outstanding', '[]'::jsonb)
          WHERE request_id = receipt.id AND shop_id = p_shop;
      END IF;
      UPDATE public.shopify_privacy_requests SET status = 'COMPLETED', error_code = NULL,
        customer_numeric_id = NULL, export_encrypted = NULL, export_expires_at = NULL,
        updated_at = now() WHERE id = receipt.id AND shop_id = p_shop;
      RETURN 'COMPLETED';
    END $complete$;
    REVOKE ALL ON FUNCTION public.complete_shopify_privacy_request(integer,uuid,text,jsonb)
      FROM PUBLIC, sf_app, sf_privacy_executor;
  `);
  const guard = String((await knex.raw(
    'SELECT pg_get_functiondef(?::regprocedure) AS source',
    ['public.guard_carrier_label_purchase_attempts()'])).rows[0].source);
  const marker = '/* PRIVACY_EXECUTOR_01_END */';
  if (!guard.includes(marker) || guard.includes('/* PRIVACY_COMPLETION_01_BEGIN */'))
    throw new Error('PRIVACY_COMPLETION_GUARD_BASELINE_UNEXPECTED');
  await knex.raw(guard.replace(marker, `
    /* PRIVACY_COMPLETION_01_BEGIN */
    IF TG_OP = 'UPDATE' AND NEW.provider_object_id IS NULL
      AND OLD.provider_object_id IS NOT NULL
      AND to_jsonb(NEW) - 'provider_object_id' = to_jsonb(OLD) - 'provider_object_id'
      AND current_user = (SELECT pg_get_userbyid(proowner) FROM pg_proc
        WHERE oid = 'public.complete_shopify_privacy_request(integer,uuid,text,jsonb)'::regprocedure)
      AND EXISTS (SELECT 1 FROM public.shopify_privacy_completion_audit audit
        JOIN public.shopify_privacy_requests r ON r.id = audit.request_id
        JOIN public.shopify_redacted_customers c ON c.request_id = r.id AND c.shop_id = r.shop_id
        JOIN public.shopify_redacted_order_links l ON l.shop_id = c.shop_id
          AND l.customer_hash = c.customer_hash AND l.installation_id = c.installation_id
        WHERE audit.request_id::text = current_setting('app.privacy_completion_request', true)
          AND r.topic = 'customers/redact' AND r.status = 'ESCALATED'
          AND r.error_code = 'EXTERNAL_ERASURE_OUTSTANDING'
          AND r.installation_id = c.installation_id
          AND r.installation_epoch = c.installation_epoch
          AND l.lasyncro_order_id = OLD.lasyncro_order_id AND l.shop_id = OLD.shop_id)
    THEN RETURN NEW; END IF;
    /* PRIVACY_COMPLETION_01_END */
    ${marker}`));
}

export async function down(knex: Knex): Promise<void> {
  const count = await knex('public.shopify_privacy_completion_audit').count('* as n').first();
  if (Number(count?.n ?? 0) > 0) throw new Error('PRIVACY_COMPLETION_AUDIT_IRREVERSIBLE');
  const guard = String((await knex.raw(
    'SELECT pg_get_functiondef(?::regprocedure) AS source',
    ['public.guard_carrier_label_purchase_attempts()'])).rows[0].source);
  const start = guard.indexOf('/* PRIVACY_COMPLETION_01_BEGIN */');
  const endMarker = '/* PRIVACY_COMPLETION_01_END */';
  const end = guard.indexOf(endMarker);
  if (start < 0 || end < start) throw new Error('PRIVACY_COMPLETION_GUARD_RESTORE_UNEXPECTED');
  await knex.raw(guard.slice(0, start) + guard.slice(end + endMarker.length));
  await knex.raw(`
    DROP FUNCTION IF EXISTS public.complete_shopify_privacy_request(integer,uuid,text,jsonb);
    DROP TABLE IF EXISTS public.shopify_privacy_completion_audit;
    DROP FUNCTION IF EXISTS public.privacy_completion_audit_immutable();
  `);
}

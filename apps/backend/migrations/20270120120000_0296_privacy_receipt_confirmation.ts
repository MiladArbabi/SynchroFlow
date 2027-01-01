import type { Knex } from 'knex';
import { assertSecurityPostconditions } from './20270108120000_0284_historical_shop_erasure.js';

/**
 * 0296 — D4-C Stage 2, Milestone B: a merchant owner confirms receipt of one exact export.
 *
 * Additive. Only confirm_shopify_privacy_export (merchant) and the unchanged founder command complete a
 * request; both write shopify_privacy_completion_audit. The certified erasure functions are not redefined.
 * Application logs and carrier-held labels count as covered only while the founder's standing record is
 * valid. That record starts empty, so nothing completes on unverified coverage.
 */
export const config = { transaction: true };

const REQUESTS = 'public.shopify_privacy_requests';
const CONFIRM = 'public.confirm_shopify_privacy_export(integer,uuid,integer,text)';

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE ${REQUESTS}
      ADD COLUMN shopify_data_request_id text,
      ADD COLUMN customer_email_digest text,
      ADD COLUMN requested_order_ids text[],
      ADD COLUMN export_sha256 text,
      ADD COLUMN export_review_required boolean,
      ADD COLUMN receipt_confirmed_at timestamptz,
      ADD COLUMN receipt_confirmed_by integer,
      ADD COLUMN exception_reason text,
      ADD CONSTRAINT shopify_privacy_requests_digest_check CHECK (
        (customer_email_digest IS NULL OR customer_email_digest ~ '^[0-9a-f]{64}$')
        AND (export_sha256 IS NULL OR export_sha256 ~ '^[0-9a-f]{64}$')),
      ADD CONSTRAINT shopify_privacy_requests_confirmation_check
        CHECK (receipt_confirmed_by IS NULL OR receipt_confirmed_at IS NOT NULL);
    CREATE UNIQUE INDEX shopify_privacy_requests_data_request_idx
      ON ${REQUESTS} (shop_id, shopify_data_request_id) WHERE shopify_data_request_id IS NOT NULL;

    CREATE TABLE public.shopify_privacy_standing_coverage (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      obligation text NOT NULL CHECK (obligation IN ('historical_application_logs','external_label_files')),
      result text NOT NULL CHECK (result IN ('fulfilled','verified_absent','expired')),
      evidence_ref text NOT NULL CHECK (evidence_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{1,119}$'),
      operator_identity text NOT NULL CHECK (operator_identity ~ '^[A-Za-z0-9._-]{3,80}$'),
      verified_at timestamptz NOT NULL CHECK (verified_at <= now()),
      valid_until timestamptz NOT NULL CHECK (valid_until > verified_at AND valid_until <= verified_at + interval '1 year')
    );
    ALTER TABLE public.shopify_privacy_standing_coverage ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.shopify_privacy_standing_coverage FORCE ROW LEVEL SECURITY;
    DO $policy$ BEGIN
      EXECUTE format('CREATE POLICY privacy_standing_coverage_owner ON public.shopify_privacy_standing_coverage TO %I USING (true) WITH CHECK (true)', current_user);
    END $policy$;
    REVOKE ALL ON public.shopify_privacy_standing_coverage FROM PUBLIC, sf_app, sf_privacy_executor;

    -- Runs as the writing role: only the table owner (inside a completion function) or the erasure executor
    -- (closing requests an earlier erasure already covers) may complete, reopen or confirm.
    CREATE FUNCTION public.guard_shopify_privacy_completion() RETURNS trigger
      LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $guard$
    DECLARE before_status text; before_at timestamptz; before_by integer;
    BEGIN
      IF TG_OP = 'UPDATE' THEN
        before_status := OLD.status; before_at := OLD.receipt_confirmed_at; before_by := OLD.receipt_confirmed_by;
      END IF;
      IF ((NEW.status = 'COMPLETED') IS DISTINCT FROM COALESCE(before_status = 'COMPLETED', false)
          OR NEW.receipt_confirmed_at IS DISTINCT FROM before_at OR NEW.receipt_confirmed_by IS DISTINCT FROM before_by)
        AND current_user <> 'sf_privacy_executor'
        AND current_user <> (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = TG_RELID) THEN
        RAISE EXCEPTION 'PRIVACY_COMPLETION_RESTRICTED';
      END IF;
      -- Identity is kept only while the request still needs it. Shopify's request number stays, to recognise repeats.
      IF NEW.status = 'COMPLETED' OR NEW.error_code = 'PRIVACY_DATA_ERASED' OR NEW.db_redacted_at IS NOT NULL THEN
        NEW.customer_email_digest := NULL;
        NEW.requested_order_ids := NULL;
        IF NEW.topic = 'customers/data_request' THEN NEW.customer_numeric_id := NULL; END IF;
      END IF;
      RETURN NEW;
    END $guard$;
    CREATE TRIGGER shopify_privacy_completion_guard BEFORE INSERT OR UPDATE ON ${REQUESTS}
      FOR EACH ROW EXECUTE FUNCTION public.guard_shopify_privacy_completion();

    -- An erasure also removes what open data requests kept to find the same person.
    CREATE FUNCTION public.clear_erased_privacy_request_identity() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $clear$
    BEGIN
      IF NEW.db_redacted_at IS NOT NULL AND OLD.db_redacted_at IS NULL AND NEW.topic IN ('shop/redact','customers/redact') THEN
        UPDATE ${REQUESTS} d SET customer_email_digest = NULL, requested_order_ids = NULL
          WHERE d.shop_id = NEW.shop_id AND d.topic = 'customers/data_request'
            AND (d.customer_email_digest IS NOT NULL OR d.requested_order_ids IS NOT NULL)
            AND (NEW.topic = 'shop/redact' OR d.customer_email_digest = OLD.customer_email_digest
              OR d.customer_numeric_id = OLD.customer_numeric_id OR d.requested_order_ids && OLD.requested_order_ids);
      END IF;
      RETURN NULL;
    END $clear$;
    -- No column list: 0266's own rollback drops db_redacted_at and must not depend on this trigger.
    CREATE TRIGGER shopify_privacy_erased_identity AFTER UPDATE ON ${REQUESTS}
      FOR EACH ROW EXECUTE FUNCTION public.clear_erased_privacy_request_identity();
    REVOKE ALL ON FUNCTION public.guard_shopify_privacy_completion(), public.clear_erased_privacy_request_identity()
      FROM PUBLIC, sf_app, sf_privacy_executor;

    CREATE FUNCTION ${CONFIRM.replace('(integer,uuid,integer,text)', '')}(
      p_shop integer, p_request uuid, p_user integer, p_export_sha256 text)
      RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $confirm$
    DECLARE
      receipt ${REQUESTS}%ROWTYPE;
      logs public.shopify_privacy_standing_coverage%ROWTYPE;
      labels public.shopify_privacy_standing_coverage%ROWTYPE;
      target_hash text; has_labels boolean; reason text;
    BEGIN
      IF p_shop IS NULL OR NULLIF(current_setting('app.current_tenant', true), '')::integer IS DISTINCT FROM p_shop THEN
        RAISE EXCEPTION 'PRIVACY_CONFIRMATION_SCOPE';
      END IF;
      SELECT * INTO receipt FROM ${REQUESTS}
        WHERE id = p_request AND shop_id = p_shop AND topic = 'customers/data_request' FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'PRIVACY_CONFIRMATION_SCOPE'; END IF;
      IF NOT EXISTS (SELECT 1 FROM public.shop_memberships m WHERE m.shop_id = p_shop AND m.user_id = p_user
          AND m.role::text = 'owner' AND m.revoked_at IS NULL) THEN
        RAISE EXCEPTION 'PRIVACY_CONFIRMATION_FORBIDDEN';
      END IF;
      IF receipt.export_sha256 IS NULL OR receipt.export_sha256 IS DISTINCT FROM p_export_sha256 THEN
        RAISE EXCEPTION 'PRIVACY_CONFIRMATION_EXPORT';
      END IF;
      IF receipt.receipt_confirmed_at IS NOT NULL THEN
        RETURN CASE WHEN receipt.status = 'COMPLETED' THEN 'COMPLETED' ELSE 'ESCALATED' END;
      END IF;
      IF receipt.status <> 'REVIEW_REQUIRED' OR receipt.review_downloaded_at IS NULL OR receipt.customer_numeric_id IS NULL THEN
        RAISE EXCEPTION 'PRIVACY_CONFIRMATION_NOT_ELIGIBLE';
      END IF;
      target_hash := encode(sha256(convert_to(p_shop::text || ':' || receipt.customer_numeric_id, 'UTF8')), 'hex');
      IF EXISTS (SELECT 1 FROM public.shopify_redacted_customers c WHERE c.shop_id = p_shop AND c.customer_hash = target_hash
            AND c.installation_id = receipt.installation_id AND c.installation_epoch >= COALESCE(receipt.installation_epoch, 0))
        OR EXISTS (SELECT 1 FROM ${REQUESTS} s WHERE s.shop_id = p_shop AND s.topic = 'shop/redact'
            AND s.installation_id = receipt.installation_id AND s.db_redacted_at IS NOT NULL
            AND s.installation_epoch >= COALESCE(receipt.installation_epoch, 0)) THEN
        RAISE EXCEPTION 'PRIVACY_CONFIRMATION_ERASED';
      END IF;
      SELECT * INTO logs FROM public.shopify_privacy_standing_coverage
        WHERE obligation = 'historical_application_logs' AND valid_until > now() ORDER BY verified_at DESC LIMIT 1;
      SELECT * INTO labels FROM public.shopify_privacy_standing_coverage
        WHERE obligation = 'external_label_files' AND valid_until > now() ORDER BY verified_at DESC LIMIT 1;
      has_labels := EXISTS (SELECT 1 FROM public.orders o WHERE o.shop_id = p_shop AND o.customer_hashed_id = target_hash
        AND (EXISTS (SELECT 1 FROM public.order_shipment_tracking t WHERE t.shop_id = p_shop
              AND t.lasyncro_order_id = o.lasyncro_order_id AND (t.label_url IS NOT NULL OR t.label_pdf IS NOT NULL))
          OR EXISTS (SELECT 1 FROM public.carrier_label_purchase_attempts a WHERE a.shop_id = p_shop
              AND a.lasyncro_order_id = o.lasyncro_order_id)));
      reason := CASE WHEN receipt.export_review_required IS DISTINCT FROM false THEN 'EXPORT_REVIEW_REQUIRED'
        WHEN logs.id IS NULL THEN 'LOG_COVERAGE_UNVERIFIED'
        WHEN has_labels AND labels.id IS NULL THEN 'LABEL_COVERAGE_UNVERIFIED' END;
      IF reason IS NOT NULL THEN
        -- The state the founder command accepts; the reason says what is still open.
        UPDATE ${REQUESTS} SET status = 'ESCALATED', error_code = 'EXTERNAL_ERASURE_OUTSTANDING', exception_reason = reason,
          receipt_confirmed_at = now(), receipt_confirmed_by = p_user, escalation_notified_at = NULL,
          escalation_notice_attempts = 0, escalation_notice_next_at = NULL, escalation_notice_lease_until = NULL,
          escalation_notice_error = NULL, updated_at = now() WHERE id = receipt.id AND shop_id = p_shop;
        RETURN 'ESCALATED';
      END IF;
      INSERT INTO public.shopify_privacy_completion_audit (request_id, operator_identity, evidence)
        VALUES (receipt.id, 'merchant-owner.' || p_user::text, jsonb_build_object(
          'receipt_confirmation', jsonb_build_object('result', 'fulfilled', 'export_sha256', receipt.export_sha256,
            'downloaded_at', receipt.review_downloaded_at, 'verified_at', now()),
          'historical_application_logs', jsonb_build_object('result', logs.result, 'evidence_ref', logs.evidence_ref,
            'verified_at', logs.verified_at),
          'external_label_files', CASE WHEN has_labels
            THEN jsonb_build_object('result', labels.result, 'evidence_ref', labels.evidence_ref, 'verified_at', labels.verified_at)
            ELSE jsonb_build_object('result', 'verified_absent', 'evidence_ref', 'database:no-label-recorded', 'verified_at', now()) END));
      UPDATE ${REQUESTS} SET status = 'COMPLETED', error_code = NULL, exception_reason = NULL, customer_numeric_id = NULL,
        receipt_confirmed_at = now(), receipt_confirmed_by = p_user, updated_at = now()
        WHERE id = receipt.id AND shop_id = p_shop;
      RETURN 'COMPLETED';
    END $confirm$;
    REVOKE ALL ON FUNCTION ${CONFIRM} FROM PUBLIC, sf_app, sf_privacy_executor;
    GRANT EXECUTE ON FUNCTION ${CONFIRM} TO sf_app;
  `);
  await assertSecurityPostconditions(knex);
}

/** Refused once a merchant confirmation or a standing record exists: both are evidence. */
export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE ${REQUESTS} NO FORCE ROW LEVEL SECURITY;
    DO $evidence$ BEGIN
      IF EXISTS (SELECT 1 FROM ${REQUESTS} WHERE receipt_confirmed_at IS NOT NULL)
        OR EXISTS (SELECT 1 FROM public.shopify_privacy_standing_coverage) THEN
        RAISE EXCEPTION 'PRIVACY_CONFIRMATION_IRREVERSIBLE';
      END IF;
    END $evidence$;
    ALTER TABLE ${REQUESTS} FORCE ROW LEVEL SECURITY;
    DROP FUNCTION ${CONFIRM};
    DROP TRIGGER shopify_privacy_erased_identity ON ${REQUESTS};
    DROP FUNCTION public.clear_erased_privacy_request_identity();
    DROP TRIGGER shopify_privacy_completion_guard ON ${REQUESTS};
    DROP FUNCTION public.guard_shopify_privacy_completion();
    DROP TABLE public.shopify_privacy_standing_coverage;
    DROP INDEX public.shopify_privacy_requests_data_request_idx;
    ALTER TABLE ${REQUESTS}
      DROP CONSTRAINT shopify_privacy_requests_confirmation_check,
      DROP CONSTRAINT shopify_privacy_requests_digest_check,
      DROP COLUMN exception_reason, DROP COLUMN receipt_confirmed_by, DROP COLUMN receipt_confirmed_at,
      DROP COLUMN export_review_required, DROP COLUMN export_sha256, DROP COLUMN requested_order_ids,
      DROP COLUMN customer_email_digest, DROP COLUMN shopify_data_request_id;
  `);
  await assertSecurityPostconditions(knex);
}

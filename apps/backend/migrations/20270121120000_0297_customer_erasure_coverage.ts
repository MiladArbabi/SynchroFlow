import type { Knex } from 'knex';
import { assertSecurityPostconditions } from './20270108120000_0284_historical_shop_erasure.js';

/**
 * 0297 — D4-C Stage 2, Milestone C: customer erasure also covers carrier payloads and operator notes.
 *
 * Additive. The certified customer executor (0266) keeps its text and its pinned column grants. One marked
 * block, placed before tracking numbers are cleared, sanitizes the carrier payloads the executor may already
 * write, then calls one bounded helper for the note columns it may not. DOWN removes exactly that block.
 * Whole-shop erasure and both completion functions are not touched.
 * It applies to erasures that run from now on; nothing already erased is revisited.
 */
export const config = { transaction: true };

const REQUESTS = 'public.shopify_privacy_requests';
const EXECUTOR = 'public.execute_shopify_customer_redaction(uuid)';
const HELPER = 'public.privacy_clear_customer_notes(integer,uuid,character,integer[])';
const ANCHOR = 'UPDATE public.customers SET external_customer_id = NULL, email = NULL,';
const CARRIER_NUMBER = "COALESCE(e.payload #>> '{data,tracking_number}', e.payload #>> '{parcel,tracking_number}')";
const BLOCK = `/* CUSTOMER_COVERAGE_0297_BEGIN */
      DECLARE own_numbers text[]; shared_numbers text[]; review_ids integer[];
      BEGIN
        -- Carrier events name a parcel, not an order. A number another order also has proves nothing.
        SELECT COALESCE(array_agg(n.number) FILTER (WHERE NOT n.shared), ARRAY[]::text[]),
               COALESCE(array_agg(n.number) FILTER (WHERE n.shared), ARRAY[]::text[])
          INTO own_numbers, shared_numbers FROM (
            SELECT DISTINCT t.tracking_number::text AS number, EXISTS (
                SELECT 1 FROM public.order_shipment_tracking o WHERE o.shop_id = tenant
                  AND o.tracking_number = t.tracking_number
                  AND COALESCE(o.lasyncro_order_id <> ALL (order_ids), true)) AS shared
              FROM public.order_shipment_tracking t WHERE t.shop_id = tenant
                AND t.lasyncro_order_id = ANY (order_ids) AND t.tracking_number <> '') n;
        SELECT array_agg(e.id ORDER BY e.id) INTO review_ids FROM public.integration_webhook_events e
          WHERE e.shop_id = tenant AND e.integration IN ('shippo','sendcloud')
            AND ${CARRIER_NUMBER} = ANY (shared_numbers);
        -- Keep the event and the carrier's status codes; names, addresses and free text are not listed, so they go.
        UPDATE public.integration_webhook_events e SET payload = jsonb_strip_nulls(jsonb_build_object(
            'event', e.payload->'event', 'action', e.payload->'action', 'timestamp', e.payload->'timestamp',
            'data', CASE WHEN e.payload #> '{data,tracking_status}' IS NOT NULL THEN jsonb_build_object('tracking_status',
              jsonb_build_object('status', e.payload #> '{data,tracking_status,status}',
                'status_date', e.payload #> '{data,tracking_status,status_date}')) END,
            'parcel', CASE WHEN e.payload #> '{parcel,status}' IS NOT NULL THEN jsonb_build_object('status',
              jsonb_build_object('id', e.payload #> '{parcel,status,id}')) END))
          WHERE e.shop_id = tenant AND e.integration IN ('shippo','sendcloud')
            AND ${CARRIER_NUMBER} = ANY (own_numbers);
        PERFORM public.privacy_clear_customer_notes(tenant, receipt.id, target_hash, review_ids);
      END;
      /* CUSTOMER_COVERAGE_0297_END */
      `;

async function executorSource(knex: Knex): Promise<string> {
  const { rows } = await knex.raw(`SELECT pg_get_functiondef('${EXECUTOR}'::regprocedure) AS source`);
  const source = String(rows[0].source);
  // knex rewrites every '?' into a positional binding, even inside SQL literals.
  if (source.includes('?')) throw new Error('PRIVACY_CUSTOMER_EXECUTOR_UNSUPPORTED');
  return source;
}

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    -- Ledger row numbers only: the shared records a person must look at once the tracking number is gone.
    ALTER TABLE ${REQUESTS} ADD COLUMN erasure_review_event_ids integer[];

    CREATE FUNCTION public.privacy_clear_customer_notes(p_shop integer, p_request uuid, p_hash character, p_review integer[])
      RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $clear$
    DECLARE order_ids uuid[];
    BEGIN
      IF p_shop IS NULL OR NULLIF(current_setting('app.current_tenant', true), '')::integer IS DISTINCT FROM p_shop
        OR NOT EXISTS (SELECT 1 FROM ${REQUESTS} r WHERE r.id = p_request AND r.shop_id = p_shop
          AND r.topic = 'customers/redact' AND r.db_redacted_at IS NULL
          AND public.privacy_customer_hash(p_shop, r.customer_numeric_id) = p_hash) THEN
        RAISE EXCEPTION 'PRIVACY_CLEAR_SCOPE';
      END IF;
      -- The orders the executor has just tied to this customer, and no others.
      SELECT COALESCE(array_agg(l.lasyncro_order_id), ARRAY[]::uuid[]) INTO order_ids
        FROM public.shopify_redacted_order_links l WHERE l.shop_id = p_shop AND l.customer_hash = p_hash;

      -- Free text can name anyone and cannot be sifted safely. Each note belongs to one of these orders.
      UPDATE public.refund_executions SET return_notes = NULL
        WHERE lasyncro_order_id = ANY (order_ids) AND return_notes IS NOT NULL;
      UPDATE public.refund_execution_line_items line SET condition_notes = NULL, decision_notes = NULL
        FROM public.order_revenue_units unit
        WHERE unit.lasyncro_revenue_unit_id = line.lasyncro_revenue_unit_id AND unit.lasyncro_order_id = ANY (order_ids)
          AND (line.condition_notes IS NOT NULL OR line.decision_notes IS NOT NULL);
      UPDATE public.return_jobs SET notes = NULL, return_notes = NULL, decision_notes = NULL
        WHERE shop_id = p_shop AND lasyncro_order_id = ANY (order_ids)
          AND (notes IS NOT NULL OR return_notes IS NOT NULL OR decision_notes IS NOT NULL);
      UPDATE public.pack_decision_requests SET note = NULL
        WHERE shop_id = p_shop AND lasyncro_order_id = ANY (order_ids) AND note IS NOT NULL;

      IF p_review IS NOT NULL THEN
        UPDATE ${REQUESTS} SET exception_reason = 'SHARED_CARRIER_RECORD_REVIEW', erasure_review_event_ids = p_review
          WHERE id = p_request AND shop_id = p_shop;
      END IF;
    END $clear$;
    REVOKE ALL ON FUNCTION ${HELPER} FROM PUBLIC, sf_app;
    GRANT EXECUTE ON FUNCTION ${HELPER} TO sf_privacy_executor;
  `);
  const source = await executorSource(knex);
  if (source.includes('CUSTOMER_COVERAGE_0297') || source.split(ANCHOR).length !== 2) {
    throw new Error('PRIVACY_CUSTOMER_EXECUTOR_UNEXPECTED');
  }
  await knex.raw(source.replace(ANCHOR, () => BLOCK + ANCHOR));
  await assertSecurityPostconditions(knex);
}

/** Refused while a request still names shared records to review: that list exists nowhere else. */
export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE ${REQUESTS} NO FORCE ROW LEVEL SECURITY;
    DO $evidence$ BEGIN
      IF EXISTS (SELECT 1 FROM ${REQUESTS} WHERE erasure_review_event_ids IS NOT NULL) THEN
        RAISE EXCEPTION 'PRIVACY_ERASURE_REVIEW_IRREVERSIBLE';
      END IF;
    END $evidence$;
    ALTER TABLE ${REQUESTS} FORCE ROW LEVEL SECURITY;
  `);
  const source = await executorSource(knex);
  if (source.split(BLOCK).length !== 2) throw new Error('PRIVACY_CUSTOMER_EXECUTOR_UNEXPECTED');
  await knex.raw(source.replace(BLOCK, () => ''));
  await knex.raw(`
    DROP FUNCTION ${HELPER};
    ALTER TABLE ${REQUESTS} DROP COLUMN erasure_review_event_ids;
  `);
  await assertSecurityPostconditions(knex);
}

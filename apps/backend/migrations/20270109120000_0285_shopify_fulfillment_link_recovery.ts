import type { Knex } from 'knex';

/**
 * 0285 — AMD-1 (GH-1387): recover a Shopify fulfillment that was recorded without its order line.
 *
 * 0238 stores a fulfilled Shopify line that matches no order line with lasyncro_line_item_id NULL, and makes that
 * value immutable. Rows stored that way because line IDs had two formats could therefore never be corrected.
 *
 * This opens exactly one transition, NULL to one line, and keeps every other 0238 rule:
 *   - The guard trigger allows it only while running as the table owner, only as the sole change, and only when the
 *     target is the single line of that same order and shop carrying the row's own Shopify line ID.
 *   - link_unmapped_shopify_fulfillment() is the only way for sf_app to get there. It needs the repair's audit event
 *     for exactly this row and line, written in the same transaction, and holds the order lock that batch release
 *     and amendments take. sf_app still has no UPDATE privilege on the column.
 *
 * 0266 put a shop-erasure exception (GH-1076) in front of the 0238 guard; replacing the function must keep it, or a
 * shop with fulfillments cannot be erased. Here it admits DELETE only: every foreign key of this table cascades or
 * restricts deletes and none sets a column to NULL, so erasure never updates a row and the identity rules always hold.
 *
 * Additive: no table, column, grant, policy or row changes. DOWN restores the deployed guard (0238 with the 0266
 * exception, unchanged); links already made stay.
 */
export const config = { transaction: true };

const IDENTITY_IMMUTABLE = `
        RAISE EXCEPTION 'order_line_shopify_fulfillments: identity is immutable';`;

/** Exactly as 0266 installed it. */
const ERASURE_0266 = `
/* PRIVACY_SHOP_ERASURE_BEGIN */

    IF TG_OP IN ('DELETE','UPDATE') AND NULLIF(current_setting('sf.privacy_shop_erasure', true), '') IS NOT NULL THEN
      IF public.privacy_erasure_active(CASE WHEN TG_LEVEL = 'ROW' THEN to_jsonb(OLD)->>'shop_id' END) THEN
        IF TG_LEVEL = 'STATEMENT' THEN RETURN NULL; END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END IF;
    END IF;
/* PRIVACY_SHOP_ERASURE_END */`;

const ERASURE_0285 = `
/* PRIVACY_SHOP_ERASURE_BEGIN */
      IF TG_OP = 'DELETE' AND NULLIF(current_setting('sf.privacy_shop_erasure', true), '') IS NOT NULL THEN
        IF public.privacy_erasure_active(OLD.shop_id::text) THEN RETURN OLD; END IF;
      END IF;
/* PRIVACY_SHOP_ERASURE_END */`;

/** The 0238 guard with an erasure exception; `link` is what happens when lasyncro_line_item_id changes. */
const guard = (declare: string, erasure: string, immutableLink: string, link: string) => `
    CREATE OR REPLACE FUNCTION guard_order_line_shopify_fulfillments()
    RETURNS trigger LANGUAGE plpgsql AS $$${declare}
    BEGIN${erasure}
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'order_line_shopify_fulfillments rows cannot be deleted';
      END IF;
      IF current_setting('synchroflow.projection', true) IS DISTINCT FROM 'true' THEN
        RAISE EXCEPTION '[PROJECTION_WRITE_VIOLATION] table=order_line_shopify_fulfillments must be written only by projection.engine';
      END IF;
      IF TG_OP = 'UPDATE' AND (
           NEW.id IS DISTINCT FROM OLD.id
        OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
        OR NEW.lasyncro_order_id IS DISTINCT FROM OLD.lasyncro_order_id
        OR NEW.shopify_fulfillment_id IS DISTINCT FROM OLD.shopify_fulfillment_id
        OR NEW.external_line_item_id IS DISTINCT FROM OLD.external_line_item_id${immutableLink}
        OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN${IDENTITY_IMMUTABLE}
      END IF;${link}
      IF TG_OP = 'UPDATE' THEN
        NEW.updated_at := now();
      END IF;
      RETURN NEW;
    END $$;`;

const GUARD_DEPLOYED = guard('', ERASURE_0266, `
        OR NEW.lasyncro_line_item_id IS DISTINCT FROM OLD.lasyncro_line_item_id`, '');

const GUARD_0285 = guard(`
    DECLARE
      line_number text;
      matches integer;
      is_match boolean;`, ERASURE_0285, '', `
      IF TG_OP = 'UPDATE' AND NEW.lasyncro_line_item_id IS DISTINCT FROM OLD.lasyncro_line_item_id THEN
        IF OLD.lasyncro_line_item_id IS NOT NULL
          OR current_user <> (SELECT pg_catalog.pg_get_userbyid(c.relowner) FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID)
          OR NEW.quantity IS DISTINCT FROM OLD.quantity
          OR NEW.fulfillment_status IS DISTINCT FROM OLD.fulfillment_status
          OR NEW.source_event_time IS DISTINCT FROM OLD.source_event_time
          OR NEW.source_domain_event_id IS DISTINCT FROM OLD.source_domain_event_id THEN${IDENTITY_IMMUTABLE}
        END IF;
        -- order_line_items may still hold the bare number (GH-1387); both forms name the same Shopify line.
        line_number := substring(NEW.external_line_item_id FROM '^gid://shopify/LineItem/([1-9][0-9]*)$');
        SELECT count(*), bool_or(l.lasyncro_line_item_id = NEW.lasyncro_line_item_id) INTO matches, is_match
          FROM public.order_line_items l
          JOIN public.orders o ON o.lasyncro_order_id = l.lasyncro_order_id
         WHERE o.shop_id = NEW.shop_id AND l.lasyncro_order_id = NEW.lasyncro_order_id AND l.platform = 'shopify'
           AND l.external_line_item_id IN (NEW.external_line_item_id, line_number);
        IF line_number IS NULL OR matches <> 1 OR is_match IS NOT TRUE THEN
          RAISE EXCEPTION 'FULFILLMENT_LINK_LINE_MISMATCH';
        END IF;
      END IF;`);

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`${GUARD_0285}

    CREATE FUNCTION public.link_unmapped_shopify_fulfillment(p_ledger_id uuid, p_line_item_id uuid, p_audit_event_id bigint)
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    DECLARE
      tenant integer := NULLIF(current_setting('app.current_tenant', true), '')::integer;
      projection text := current_setting('synchroflow.projection', true);
      target_order uuid;
    BEGIN
      IF tenant IS NULL OR tenant <= 0 THEN
        RAISE EXCEPTION 'FULFILLMENT_LINK_TENANT_REQUIRED';
      END IF;

      SELECT f.lasyncro_order_id INTO target_order
        FROM public.order_line_shopify_fulfillments f WHERE f.id = p_ledger_id AND f.shop_id = tenant;
      IF target_order IS NULL THEN
        RAISE EXCEPTION 'FULFILLMENT_LINK_NOT_FOUND';
      END IF;
      PERFORM 1 FROM public.orders o WHERE o.lasyncro_order_id = target_order AND o.shop_id = tenant FOR UPDATE;

      -- The repair's own record of this exact link, written by this transaction (0238 cohort xmin pattern).
      IF NOT EXISTS (
        SELECT 1 FROM public.domain_events e
          JOIN public.external_order_identity_map m
            ON m.shop_id = e.shop_id AND m.platform = 'shopify' AND m.external_order_id = e.event_payload->>'id'
         WHERE e.id = p_audit_event_id AND e.shop_id = tenant
           AND e.event_type = 'orders/canonical_data_repaired'
           AND e.xmin::text = (txid_current() % 4294967296)::text
           AND m.lasyncro_order_id = target_order
           AND e.event_payload->>'repair' = 'GH-1387:fulfillments'
           AND e.event_payload->>'plan_digest' ~ '^[0-9a-f]{64}$'
           AND e.external_event_id = 'line_identity_repair:fulfillments:' || (e.event_payload->>'id')
                 || ':' || (e.event_payload->>'plan_digest')
           AND e.event_payload->'actions' @> jsonb_build_array(jsonb_build_object(
                 'kind', 'link_fulfillment', 'ledgerId', p_ledger_id::text, 'lineItemId', p_line_item_id::text))
      ) THEN
        RAISE EXCEPTION 'FULFILLMENT_LINK_NOT_AUTHORIZED';
      END IF;

      PERFORM set_config('synchroflow.projection', 'true', true);
      UPDATE public.order_line_shopify_fulfillments
         SET lasyncro_line_item_id = p_line_item_id
       WHERE id = p_ledger_id AND shop_id = tenant AND lasyncro_line_item_id IS NULL;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'FULFILLMENT_LINK_ALREADY_SET';
      END IF;
      PERFORM set_config('synchroflow.projection', COALESCE(projection, ''), true);
    END $$;

    REVOKE ALL ON FUNCTION public.link_unmapped_shopify_fulfillment(uuid, uuid, bigint) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.link_unmapped_shopify_fulfillment(uuid, uuid, bigint) TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP FUNCTION public.link_unmapped_shopify_fulfillment(uuid, uuid, bigint);
    ${GUARD_DEPLOYED}
  `);
}

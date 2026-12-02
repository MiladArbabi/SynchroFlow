import type { Knex } from 'knex';

/**
 * 0243 — Pack outbound custody.
 *
 * Verify the original physical deduction and exact LSU lineage.
 * This foundation does not authorize custody transitions.
 * No inventory mutation or historical evidence rewriting.
 */

const registrationAnchor =
  "  SELECT * INTO u FROM inventory_units WHERE shop_id=NEW.shop_id AND lasyncro_unit_id=NEW.lasyncro_unit_id FOR UPDATE;";

const registrationExtension = `
  IF NEW.result->>'custody_basis' = 'outbound' THEN
    PERFORM public.validate_pack_outbound_registration(
      NEW.shop_id, NEW.lasyncro_unit_id,
      NEW.operation_id, NEW.request, NEW.result
    );
    RETURN NEW;
  END IF;
`;

const unitAnchor =
  "      IF NEW.status::text='quarantined' AND OLD.status::text IN ('received','stowed')";

const unitExtension = `
      IF OLD.status::text='quarantined' AND EXISTS (
        SELECT 1
        FROM public.problem_bin_registration_operations r
        WHERE r.shop_id=OLD.shop_id
          AND r.lasyncro_unit_id=OLD.lasyncro_unit_id
          AND r.result->>'custody_basis'='outbound'
          AND NOT EXISTS (
            SELECT 1 FROM public.problem_bin_registration_resolutions z
            WHERE z.shop_id=r.shop_id
              AND z.registration_id=r.operation_id
          )
      ) THEN
        IF NEW IS DISTINCT FROM OLD THEN
          RAISE EXCEPTION 'PACK_OUTBOUND_ATOMIC_RESOLUTION_REQUIRED';
        END IF;
        RETURN NEW;
      END IF;

      IF NEW.status::text='quarantined'
        AND OLD.status::text IN ('picked','packed') THEN

        IF (
          to_jsonb(NEW) - ARRAY[
            'status','current_location_code',
            'quarantined_from_location',
            'quarantined_from_status','updated_at'
          ]
        ) IS DISTINCT FROM (
          to_jsonb(OLD) - ARRAY[
            'status','current_location_code',
            'quarantined_from_location',
            'quarantined_from_status','updated_at'
          ]
        ) THEN
          RAISE EXCEPTION 'PACK_OUTBOUND_UNIT_IDENTITY_CHANGED';
        END IF;

        IF NOT EXISTS (
          SELECT 1
          FROM public.problem_bin_registration_operations r
          WHERE r.shop_id=OLD.shop_id
            AND r.lasyncro_unit_id=OLD.lasyncro_unit_id
            AND r.result->>'custody_basis'='outbound'
            AND r.result->>'variant_id'=OLD.lasyncro_variant_id::text
            AND r.request->>'custody_version'=OLD.updated_at::text
            AND r.result->>'source_status'=OLD.status::text
            AND NEW.quarantined_from_status::text=OLD.status::text
            AND r.result->>'source_location'=NEW.quarantined_from_location
            AND r.result->>'problem_bin_location'=NEW.current_location_code
            AND r.xmin::text=(txid_current()%4294967296)::text
        ) THEN
          RAISE EXCEPTION 'PACK_OUTBOUND_CUSTODY_EVENT_REQUIRED';
        END IF;

        RETURN NEW;
      END IF;
`;

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE FUNCTION public.pack_outbound_pick_evidence(
      target_shop integer,
      target_lsu text
    )
    RETURNS TABLE (
      pick_scan_id uuid,
      pick_batch_id uuid,
      allocation_id uuid,
      order_id uuid,
      line_item_id uuid,
      variant_id uuid,
      movement_id uuid,
      source_location text,
      custody_version text,
      source_status text,
      exception_cycle_id text
    )
    LANGUAGE sql
    STABLE
    SECURITY INVOKER
    SET search_path = pg_catalog
    AS $function$
      WITH custody AS (
        SELECT shop_id, lasyncro_unit_id, scan_id
        FROM public.pick_scan_unit_lineage

        UNION ALL

        SELECT shop_id, lasyncro_unit_id, scan_id
        FROM public.pick_scan_unit_settlement
        WHERE released_at IS NULL
      )
      SELECT
        p.scan_id,
        p.pick_batch_id,
        a.allocation_id,
        a.lasyncro_order_id,
        a.lasyncro_line_item_id,
        a.lasyncro_variant_id,
        m.lasyncro_inventory_movement_id,
        p.location_code::text,
        u.updated_at::text,
        u.status::text,
        to_jsonb(ows)->>'pack_verification_epoch'

      FROM public.inventory_units u

      JOIN custody l
        ON l.shop_id = u.shop_id
       AND l.lasyncro_unit_id = u.lasyncro_unit_id

      JOIN public.pick_scan_log p
        ON p.shop_id = l.shop_id
       AND p.scan_id = l.scan_id

      JOIN public.pick_reservation_allocations a
        ON a.shop_id = p.shop_id
       AND a.allocation_id = p.reservation_allocation_id
       AND a.pick_batch_id = p.pick_batch_id
       AND a.lasyncro_line_item_id = p.lasyncro_line_item_id
       AND a.lasyncro_variant_id = p.lasyncro_variant_id
       AND a.location_code = p.location_code

      JOIN public.inventory_movements m
        ON m.shop_id = p.shop_id
       AND m.lasyncro_inventory_movement_id = p.inventory_movement_id
       AND m.lasyncro_variant_id = p.lasyncro_variant_id
       AND m.location_code = p.location_code
       AND m.operator_id = p.scanned_by

      JOIN public.order_warehouse_status ows
        ON ows.lasyncro_order_id = a.lasyncro_order_id

      JOIN public.order_fulfillment_status ofs
        ON ofs.lasyncro_order_id = a.lasyncro_order_id

      WHERE u.shop_id = target_shop
        AND target_shop > 0
        AND current_setting('app.current_tenant', true)
            = target_shop::text
        AND u.lasyncro_unit_id = target_lsu
        AND u.lasyncro_variant_id = p.lasyncro_variant_id
        AND u.status::text IN ('picked', 'packed')
        AND u.current_location_code IS NULL
        AND u.identity_unverified IS FALSE
        AND u.label_printed_at IS NOT NULL
        AND u.held_placed_at IS NULL
        AND u.quarantined_from_location IS NULL
        AND u.quarantined_from_status IS NULL

        -- Original Pick evidence must still belong to an
        -- order inside the current Pack execution lifecycle.
        AND EXISTS (
          SELECT 1
          FROM public.pick_batch_orders b
          JOIN public.pick_batches pb
            ON pb.shop_id = b.shop_id
           AND pb.pick_batch_id = b.pick_batch_id
           AND pb.status::text IN ('pick_complete', 'packing')
          JOIN public.order_line_items oli
            ON oli.lasyncro_order_id = b.lasyncro_order_id
          WHERE b.shop_id = u.shop_id
            AND b.pick_batch_id = p.pick_batch_id
            AND b.lasyncro_order_id = a.lasyncro_order_id
            AND oli.lasyncro_line_item_id = a.lasyncro_line_item_id
            AND oli.lasyncro_variant_id = u.lasyncro_variant_id
            AND ows.status::text IN ('picked', 'packing')
        )

        AND ofs.status::text NOT IN (
          'cancelled', 'fulfilled', 'partially_fulfilled',
          'shipped', 'partially_shipped'
        )

        -- 0244 introduces the exception-cycle columns.
        -- JSON access permits 0243 to precede that migration.
        AND to_jsonb(ows)->>'pack_verification_epoch' IS NOT NULL

        AND EXISTS (
          SELECT 1
          FROM public.pack_decision_requests d
          WHERE d.shop_id = u.shop_id
            AND d.pick_batch_id = p.pick_batch_id
            AND d.lasyncro_order_id = a.lasyncro_order_id
            AND d.status::text = 'pending'
            AND to_jsonb(d)->>'exception_cycle_id' =
                to_jsonb(ows)->>'pack_verification_epoch'
        )

        AND p.status::text = 'confirmed'
        AND p.quantity_confirmed > 0
        AND a.quantity >= p.quantity_confirmed
        AND m.movement_type::text = 'pick_removal'
        AND m.quantity_delta = -p.quantity_confirmed

        -- Refuse ambiguous custody rather than selecting
        -- an arbitrary historical allocation.
        AND (
          SELECT count(*)
          FROM custody c
          WHERE c.shop_id = u.shop_id
            AND c.lasyncro_unit_id = u.lasyncro_unit_id
        ) = 1

        -- Packed units additionally require exact Pack evidence.
        -- Historical scans prove custody, not fresh verification.
        AND (
          u.status::text = 'picked'
          OR EXISTS (
            SELECT 1
            FROM public.pack_scan_log ps
            WHERE ps.shop_id = u.shop_id
              AND ps.pick_batch_id = p.pick_batch_id
              AND ps.lasyncro_order_id = a.lasyncro_order_id
              AND ps.lasyncro_line_item_id = a.lasyncro_line_item_id
              AND ps.lasyncro_unit_id = u.lasyncro_unit_id
              AND ps.status::text = 'confirmed'
              AND ps.quantity_confirmed = 1
          )
        );
    $function$;

    REVOKE ALL ON FUNCTION
      public.pack_outbound_pick_evidence(integer, text)
      FROM PUBLIC;

    GRANT EXECUTE ON FUNCTION
      public.pack_outbound_pick_evidence(integer, text)
      TO sf_app;

    CREATE FUNCTION public.lock_pack_outbound_pick_evidence(
      target_shop integer,
      target_lsu text
    )
    RETURNS jsonb
    LANGUAGE plpgsql
    VOLATILE
    SECURITY INVOKER
    SET search_path = pg_catalog
    AS $locked$
    DECLARE
      initial_proof jsonb;
      fresh_proof jsonb;
    BEGIN
      SELECT to_jsonb(e) INTO STRICT initial_proof
      FROM public.pack_outbound_pick_evidence(
        target_shop, target_lsu
      ) e;

      -- Anchor the canonical order before entering batch scope.
      PERFORM 1 FROM public.orders
        WHERE shop_id = target_shop
          AND lasyncro_order_id =
            (initial_proof->>'order_id')::uuid
        FOR UPDATE NOWAIT;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_ORDER_NOT_FOUND';
      END IF;

      -- Never wait for competing cancellation or Pack writers.
      PERFORM 1 FROM public.order_fulfillment_status
        WHERE lasyncro_order_id =
          (initial_proof->>'order_id')::uuid
        FOR UPDATE NOWAIT;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_ORDER_NOT_FOUND';
      END IF;

      PERFORM 1 FROM public.pick_batches
        WHERE shop_id = target_shop
          AND pick_batch_id =
            (initial_proof->>'pick_batch_id')::uuid
        FOR UPDATE NOWAIT;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_BATCH_NOT_FOUND';
      END IF;

      PERFORM 1 FROM public.order_warehouse_status
        WHERE lasyncro_order_id =
          (initial_proof->>'order_id')::uuid
        FOR UPDATE NOWAIT;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_ORDER_NOT_FOUND';
      END IF;

      PERFORM 1 FROM public.inventory_units
        WHERE shop_id = target_shop
          AND lasyncro_unit_id = target_lsu
        FOR UPDATE NOWAIT;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_UNIT_NOT_FOUND';
      END IF;

      SELECT to_jsonb(e) INTO STRICT fresh_proof
      FROM public.pack_outbound_pick_evidence(
        target_shop, target_lsu
      ) e;

      IF fresh_proof IS DISTINCT FROM initial_proof THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_CUSTODY_CHANGED';
      END IF;

      RETURN fresh_proof;

    EXCEPTION
      WHEN no_data_found OR too_many_rows THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_CUSTODY_UNPROVEN';
    END;
    $locked$;

    REVOKE ALL ON FUNCTION
      public.lock_pack_outbound_pick_evidence(integer, text)
      FROM PUBLIC;

    GRANT EXECUTE ON FUNCTION
      public.lock_pack_outbound_pick_evidence(integer, text)
      TO sf_app;


    CREATE FUNCTION public.validate_pack_outbound_registration(
      target_shop integer,
      target_lsu text,
      target_operation uuid,
      request_body jsonb,
      receipt jsonb
    )
    RETURNS void
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog
    AS $validate$
    DECLARE
      proof jsonb;
    BEGIN
      proof := public.lock_pack_outbound_pick_evidence(
        target_shop, target_lsu
      );

      IF NOT (receipt @> proof)
        OR receipt->>'custody_basis' IS DISTINCT FROM 'outbound'
        OR receipt->>'problem_bin_location'
           IS DISTINCT FROM request_body->>'problem_bin_location'
        OR request_body->>'custody_version'
           IS DISTINCT FROM proof->>'custody_version'
        OR receipt->'movement_ids' IS DISTINCT FROM '[]'::jsonb
        OR NOT jsonb_exists_all(request_body, ARRAY[
          'operation_id','mode','lasyncro_unit_id',
          'problem_bin_location','custody_version'
        ])
        OR (request_body - ARRAY[
          'operation_id','mode','lasyncro_unit_id',
          'problem_bin_location','custody_version'
        ]) <> '{}'::jsonb
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_RECEIPT_INVALID';
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM public.warehouse_locations s
        JOIN public.warehouse_locations b
          ON b.shop_id=s.shop_id
         AND b.warehouse_id=s.warehouse_id
        WHERE s.shop_id=target_shop
          AND s.location_code=proof->>'source_location'
          AND b.location_code=receipt->>'problem_bin_location'
          AND s.location_code<>b.location_code
          AND s.active AND b.active
      ) THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_LOCATION_INVALID';
      END IF;

      IF EXISTS (
        SELECT 1 FROM public.inventory_movements
        WHERE shop_id=target_shop
          AND reference_id=target_operation
      ) THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_MOVEMENTS_FORBIDDEN';
      END IF;

      IF EXISTS (
        SELECT 1
        FROM public.problem_bin_registration_operations r
        WHERE r.shop_id=target_shop
          AND r.lasyncro_unit_id=target_lsu
          AND NOT EXISTS (
            SELECT 1 FROM public.problem_bin_registration_resolutions z
            WHERE z.shop_id=r.shop_id
              AND z.registration_id=r.operation_id
          )
      ) OR EXISTS (
        SELECT 1 FROM public.problem_center_tasks
        WHERE shop_id=target_shop
          AND lasyncro_unit_id=target_lsu
          AND status::text IN ('open','investigating')
      ) THEN
        RAISE EXCEPTION 'PROBLEM_BIN_PROTECTED_OWNER';
      END IF;
    END;
    $validate$;

    REVOKE ALL ON FUNCTION
      public.validate_pack_outbound_registration(
        integer,text,uuid,jsonb,jsonb
      ) FROM PUBLIC;

    GRANT EXECUTE ON FUNCTION
      public.validate_pack_outbound_registration(
        integer,text,uuid,jsonb,jsonb
      ) TO sf_app;

    DO $extend$
    DECLARE
      f text;
      needle text;
    BEGIN
      SELECT pg_get_functiondef(
        'public.validate_problem_bin_registration()'::regprocedure
      ) INTO f;

      needle := $anchor$${registrationAnchor}$anchor$;

      IF length(f)-length(replace(f,needle,''))<>length(needle)
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_REGISTRATION_ANCHOR_CHANGED';
      END IF;

      EXECUTE replace(
        f,needle,
        $branch$${registrationExtension}$branch$ || needle
      );

      SELECT pg_get_functiondef(
        'public.guard_problem_bin_unit_custody()'::regprocedure
      ) INTO f;

      needle := $anchor$${unitAnchor}$anchor$;

      IF length(f)-length(replace(f,needle,''))<>length(needle)
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_UNIT_ANCHOR_CHANGED';
      END IF;

      EXECUTE replace(
        f,needle,
        $branch$${unitExtension}$branch$ || needle
      );
    END;
    $extend$;

    -- A receipt without its completed custody transition
    -- must never survive transaction commit.
    CREATE FUNCTION public.assert_pack_outbound_registration_committed()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog
    AS $commit_guard$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM public.inventory_units u
        WHERE u.shop_id=NEW.shop_id
          AND u.lasyncro_unit_id=NEW.lasyncro_unit_id
          AND u.status::text='quarantined'
          AND u.lasyncro_variant_id::text=NEW.result->>'variant_id'
          AND u.current_location_code=NEW.result->>'problem_bin_location'
          AND u.quarantined_from_location=NEW.result->>'source_location'
          AND u.quarantined_from_status::text=NEW.result->>'source_status'
      ) THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_CUSTODY_TRANSITION_REQUIRED';
      END IF;

      IF EXISTS (
        SELECT 1 FROM public.inventory_movements
        WHERE shop_id=NEW.shop_id
          AND reference_id=NEW.operation_id
      ) THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_MOVEMENTS_FORBIDDEN';
      END IF;

      RETURN NEW;
    END;
    $commit_guard$;

    CREATE CONSTRAINT TRIGGER pack_outbound_registration_commit_guard
      AFTER INSERT ON public.problem_bin_registration_operations
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      WHEN (NEW.result->>'custody_basis'='outbound')
      EXECUTE FUNCTION
        public.assert_pack_outbound_registration_committed();

    -- Outbound custody cannot use ordinary stock-backed
    -- settlement. Pack requires atomic order resolution.
    CREATE FUNCTION public.guard_pack_outbound_registration_resolution()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog
    AS $guard$
    BEGIN
      IF EXISTS (
        SELECT 1
        FROM public.problem_bin_registration_operations r
        WHERE r.shop_id = NEW.shop_id
          AND r.operation_id = NEW.registration_id
          AND r.result->>'custody_basis' = 'outbound'
      ) THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_ATOMIC_RESOLUTION_REQUIRED';
      END IF;

      RETURN NEW;
    END;
    $guard$;

    CREATE TRIGGER pack_outbound_registration_resolution_guard
      BEFORE INSERT ON public.problem_bin_registration_resolutions
      FOR EACH ROW EXECUTE FUNCTION
        public.guard_pack_outbound_registration_resolution();
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`

    DO $restore$
    DECLARE f text; needle text;
    BEGIN
      IF EXISTS (
        SELECT 1 FROM public.problem_bin_registration_operations
        WHERE result->>'custody_basis'='outbound'
      ) THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_ROLLBACK_BLOCKED';
      END IF;

      SELECT pg_get_functiondef(
        'public.guard_problem_bin_unit_custody()'::regprocedure
      ) INTO f;

      needle := $branch$${unitExtension}$branch$;

      IF length(f)-length(replace(f,needle,''))<>length(needle)
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_UNIT_ROLLBACK_ANCHOR_CHANGED';
      END IF;

      EXECUTE replace(f,needle,'');

      SELECT pg_get_functiondef(
        'public.validate_problem_bin_registration()'::regprocedure
      ) INTO f;

      needle := $branch$${registrationExtension}$branch$;

      IF length(f)-length(replace(f,needle,''))<>length(needle)
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_REGISTRATION_ROLLBACK_ANCHOR_CHANGED';
      END IF;

      EXECUTE replace(f,needle,'');
    END;
    $restore$;

    DROP TRIGGER pack_outbound_registration_commit_guard
      ON public.problem_bin_registration_operations;

    DROP FUNCTION public.assert_pack_outbound_registration_committed();

    DROP FUNCTION public.validate_pack_outbound_registration(
      integer,text,uuid,jsonb,jsonb
    );

    DROP TRIGGER pack_outbound_registration_resolution_guard
      ON public.problem_bin_registration_resolutions;

    DROP FUNCTION public.guard_pack_outbound_registration_resolution();

    DROP FUNCTION public.lock_pack_outbound_pick_evidence(integer, text);

    DROP FUNCTION public.pack_outbound_pick_evidence(integer, text);
  `);
}

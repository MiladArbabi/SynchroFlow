import type { Knex } from 'knex';

const outboundRegistrationAnchor = "  SELECT * INTO u FROM inventory_units WHERE shop_id=NEW.shop_id AND lasyncro_unit_id=r.lasyncro_unit_id FOR UPDATE;";
const outboundRegistrationBranch = "\n  IF r.result->>'custody_basis' = 'outbound' THEN\n    PERFORM public.validate_pack_outbound_disposition(NEW);\n    RETURN NEW;\n  END IF;\n";
const outboundUnitAnchor = "      IF NEW.status::text='quarantined' AND OLD.status::text IN ('received','stowed')";
const outboundUnitBranch = "\n      IF OLD.status::text = 'quarantined'\n        AND EXISTS (\n          SELECT 1\n          FROM public.problem_bin_registration_resolutions z\n          JOIN public.problem_bin_registration_operations r\n            ON r.shop_id = z.shop_id\n           AND r.operation_id = z.registration_id\n          WHERE r.shop_id = OLD.shop_id\n            AND r.lasyncro_unit_id = OLD.lasyncro_unit_id\n            AND r.result->>'custody_basis' = 'outbound'\n            AND z.request->>'mode' IN ('pack_outbound','pack_outbound_cancelled')\n            AND z.recorded_txid = txid_current()\n            AND r.result->>'problem_bin_location' =\n                OLD.current_location_code\n            AND r.result->>'source_location' =\n                OLD.quarantined_from_location\n            AND r.result->>'source_status' =\n                OLD.quarantined_from_status::text\n            AND z.result->>'variant_id' =\n                OLD.lasyncro_variant_id::text\n            AND NEW.status::text = CASE\n              WHEN z.result->>'disposition'='usable'\n              THEN 'picked' ELSE 'written_off' END\n        )\n      THEN\n        IF NEW.current_location_code IS NOT NULL\n          OR NEW.quarantined_from_location IS NOT NULL\n          OR NEW.quarantined_from_status IS NOT NULL\n          OR (\n            to_jsonb(NEW) - ARRAY[\n              'status','current_location_code',\n              'quarantined_from_location',\n              'quarantined_from_status','updated_at'\n            ]\n          ) IS DISTINCT FROM (\n            to_jsonb(OLD) - ARRAY[\n              'status','current_location_code',\n              'quarantined_from_location',\n              'quarantined_from_status','updated_at'\n            ]\n          )\n        THEN\n          RAISE EXCEPTION 'PACK_OUTBOUND_UNIT_IDENTITY_CHANGED';\n        END IF;\n\n        RETURN NEW;\n      END IF;\n\n";


const decisionAnchor = "      IF TG_OP = 'UPDATE' AND OLD.exception_cycle_id IS NOT NULL THEN";
const decisionTransition = "\n      IF TG_OP = 'UPDATE'\n        AND OLD.exception_cycle_id IS NOT NULL\n        AND OLD.status = 'pending'\n        AND NEW.status = 'approved'\n      THEN\n        IF (\n          to_jsonb(NEW) - ARRAY[\n            'status','partial_shipment','resolved_by',\n            'resolved_at','resolution_evidence','updated_at'\n          ]\n        ) IS DISTINCT FROM (\n          to_jsonb(OLD) - ARRAY[\n            'status','partial_shipment','resolved_by',\n            'resolved_at','resolution_evidence','updated_at'\n          ]\n        ) THEN\n          RAISE EXCEPTION 'PACK_EXCEPTION_HISTORY_IMMUTABLE';\n        END IF;\n\n        IF NEW.resolution_evidence IS NULL\n          OR NEW.resolved_by IS NULL\n          OR (NEW.resolved_by = OLD.raised_by AND EXISTS (SELECT 1 FROM public.pack_order_resolution_events x WHERE x.shop_id = OLD.shop_id AND x.lasyncro_order_id = OLD.lasyncro_order_id AND x.cycle_id = OLD.exception_cycle_id AND x.recorded_txid = txid_current() AND x.result->>'inventoryLoss' IS DISTINCT FROM 'false'))\n          OR NEW.resolved_at IS NULL\n        THEN\n          RAISE EXCEPTION 'PACK_RESOLUTION_DECISION_INVALID';\n        END IF;\n\n        IF NOT EXISTS (\n          SELECT 1\n          FROM public.pack_order_resolution_events e\n          WHERE e.shop_id = OLD.shop_id\n            AND e.lasyncro_order_id = OLD.lasyncro_order_id\n            AND e.pick_batch_id = OLD.pick_batch_id\n            AND e.cycle_id = OLD.exception_cycle_id\n            AND e.recorded_txid = txid_current()\n            AND e.xmin::text =\n                (txid_current()%4294967296)::text\n            AND e.actor_id = NEW.resolved_by\n            AND NEW.partial_shipment IS NOT DISTINCT FROM\n                (e.outcome = 'partial')\n            AND NEW.resolution_evidence @> jsonb_build_object(\n              'operation_id', e.operation_id,\n              'cycle_id', e.cycle_id,\n              'outcome', e.outcome,\n              'payload_fingerprint', e.payload_fingerprint,\n              'requester_id', OLD.raised_by,\n              'resolver_id', e.actor_id\n            )\n            AND NEW.resolution_evidence->'source_exception_ids'\n                = to_jsonb(ARRAY(\n                    SELECT x\n                    FROM unnest(OLD.source_exception_ids) x\n                    ORDER BY x\n                  ))\n            AND NEW.resolved_at =\n                (NEW.resolution_evidence->>'resolved_at')::timestamptz\n            AND e.result->'evidence' @>\n                jsonb_build_array(NEW.resolution_evidence)\n            AND e.result->'decisions' @>\n                jsonb_build_array(jsonb_build_object(\n                  'requestId', OLD.id,\n                  'lineId', OLD.lasyncro_line_item_id,\n                  'evidence', NEW.resolution_evidence\n                ))\n        ) THEN\n          RAISE EXCEPTION 'PACK_ATOMIC_RESOLUTION_RECEIPT_REQUIRED';\n        END IF;\n\n        RETURN NEW;\n      END IF;\n\n";

// 0244 anchors. Fresh verification rotates the epoch inside the
// resolving transaction, so the deferred creation check must test the
// epoch only for still-pending requests (approval itself is receipt-guarded).
const creationEpochAnchor = "      IF NEW.exception_cycle_id IS NOT NULL AND NOT EXISTS (\n        SELECT 1 FROM order_warehouse_status ows JOIN orders o ON o.lasyncro_order_id = ows.lasyncro_order_id";
const creationEpochReplacement = "      IF NEW.exception_cycle_id IS NOT NULL AND NEW.status = 'pending' AND NOT EXISTS (\n        SELECT 1 FROM order_warehouse_status ows JOIN orders o ON o.lasyncro_order_id = ows.lasyncro_order_id";

const epochPackedAnchor = "      IF NEW.pack_verification_epoch IS NOT NULL AND NEW.status::text IN ('packed','shipped','partially_shipped') THEN";
const epochPackedReplacement = "      IF NEW.pack_verification_epoch IS NOT NULL AND NEW.status::text IN ('packed','shipped','partially_shipped')\n        AND NOT public.pack_resumption_epoch_ready(NEW.lasyncro_order_id, NEW.pack_verification_epoch) THEN";

const epochRotationAnchor = "      IF OLD.pack_verification_epoch IS NOT NULL AND NEW.pack_verification_epoch IS NULL THEN";
const epochRotationBranch = "      IF OLD.pack_verification_epoch IS NOT NULL\n        AND NEW.pack_verification_epoch IS NOT NULL\n        AND NEW.pack_verification_epoch IS DISTINCT FROM OLD.pack_verification_epoch\n        AND NOT EXISTS (\n          SELECT 1 FROM public.pack_order_resolution_events e\n          WHERE e.lasyncro_order_id = OLD.lasyncro_order_id\n            AND e.cycle_id = OLD.pack_verification_epoch\n            AND e.recorded_txid = txid_current()\n            AND e.result->>'resumptionEpoch' = NEW.pack_verification_epoch::text\n        )\n      THEN\n        RAISE EXCEPTION 'PACK_EPOCH_ROTATION_REQUIRES_RESOLUTION';\n      END IF;\n";

/**
 * Pack atomic resolution foundation.
 * Exact defect identity must survive independently
 * of mutable operational state.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`

    CREATE TABLE pack_order_resolution_events (
      shop_id integer NOT NULL REFERENCES shops(id),
      operation_id uuid NOT NULL,
      lasyncro_order_id uuid NOT NULL,
      pick_batch_id uuid NOT NULL,
      cycle_id uuid NOT NULL,
      actor_id integer NOT NULL REFERENCES users(id),
      outcome text NOT NULL CHECK (outcome IN ('full','partial')),
      payload_fingerprint text NOT NULL
        CHECK (payload_fingerprint ~ '^[0-9a-f]{64}$'),
      request jsonb NOT NULL
        CHECK (jsonb_typeof(request) = 'object'),
      result jsonb NOT NULL
        CHECK (jsonb_typeof(result) = 'object'),
      recorded_txid bigint NOT NULL DEFAULT txid_current(),
      recorded_at timestamptz NOT NULL DEFAULT now(),

      PRIMARY KEY (shop_id, operation_id),
      UNIQUE (shop_id, lasyncro_order_id, cycle_id)
    );

    ALTER TABLE pack_order_resolution_events
      ENABLE ROW LEVEL SECURITY;

    ALTER TABLE pack_order_resolution_events
      FORCE ROW LEVEL SECURITY;

    CREATE POLICY pack_order_resolution_tenant
      ON pack_order_resolution_events
      USING (
        shop_id = current_setting('app.current_tenant')::integer
      )
      WITH CHECK (
        shop_id = current_setting('app.current_tenant')::integer
      );

    REVOKE ALL ON pack_order_resolution_events FROM PUBLIC;
    REVOKE ALL ON pack_order_resolution_events FROM sf_app;

    GRANT SELECT, INSERT ON pack_order_resolution_events TO sf_app;

    CREATE FUNCTION guard_pack_order_resolution_event()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog, public
    AS $event$
    BEGIN
      IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'PACK_RESOLUTION_HISTORY_IMMUTABLE';
      END IF;

      IF current_setting('app.current_tenant', true)
          IS DISTINCT FROM NEW.shop_id::text

        OR NEW.recorded_txid IS DISTINCT FROM txid_current()

        OR NOT (
          NEW.request @> jsonb_build_object(
            'shopId', NEW.shop_id,
            'actorId', NEW.actor_id,
            'orderId', NEW.lasyncro_order_id,
            'batchId', NEW.pick_batch_id,
            'cycleId', NEW.cycle_id,
            'operationId', NEW.operation_id,
            'outcome', NEW.outcome
          )
        )

        OR NOT (
          NEW.result @> jsonb_build_object(
            'shopId', NEW.shop_id,
            'actorId', NEW.actor_id,
            'orderId', NEW.lasyncro_order_id,
            'batchId', NEW.pick_batch_id,
            'cycleId', NEW.cycle_id,
            'operationId', NEW.operation_id,
            'outcome', NEW.outcome,
            'fingerprint', NEW.payload_fingerprint
          )
        )

        OR jsonb_typeof(NEW.result->'evidence')
          IS DISTINCT FROM 'array'

        OR jsonb_typeof(NEW.result->'decisions')
          IS DISTINCT FROM 'array'

        OR jsonb_typeof(NEW.result->'targets')
          IS DISTINCT FROM 'array'

      THEN
        RAISE EXCEPTION 'PACK_RESOLUTION_RECEIPT_INVALID';
      END IF;

      IF jsonb_array_length(NEW.result->'evidence') = 0
         OR jsonb_array_length(NEW.result->'targets') = 0 THEN
        RAISE EXCEPTION 'PACK_RESOLUTION_RECEIPT_INVALID';
      END IF;

      RETURN NEW;
    END;
    $event$;

    CREATE TRIGGER pack_order_resolution_event_guard
      BEFORE INSERT OR UPDATE OR DELETE
      ON pack_order_resolution_events
      FOR EACH ROW EXECUTE FUNCTION
        guard_pack_order_resolution_event();

    -- Atomic resolution commit guard: terminal decisions, custody,
    -- exception clearance and resumption must all hold at commit.

    CREATE FUNCTION require_pack_atomic_resolution_commit()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $commit$
    DECLARE
      decision_count integer;
      source_count integer;
      target_count integer;
    BEGIN
      IF current_setting('app.current_tenant', true)
         IS DISTINCT FROM NEW.shop_id::text
         OR NEW.recorded_txid IS DISTINCT FROM txid_current()
      THEN
        RAISE EXCEPTION 'PACK_RESOLUTION_COMMIT_SCOPE_INVALID';
      END IF;

      PERFORM public.problem_center_authority(
        NEW.shop_id, NEW.actor_id, NEW.outcome = 'partial'
      );

      -- Every decision in the cycle must be approved
      -- and represented by the same immutable receipt.

      SELECT count(*) INTO decision_count
      FROM public.pack_decision_requests d
      WHERE d.shop_id = NEW.shop_id
        AND d.lasyncro_order_id = NEW.lasyncro_order_id
        AND d.pick_batch_id = NEW.pick_batch_id
        AND d.exception_cycle_id = NEW.cycle_id;

      IF decision_count = 0
        OR decision_count <> jsonb_array_length(
          NEW.result->'decisions'
        )
        OR decision_count <> jsonb_array_length(
          NEW.result->'evidence'
        )
        OR EXISTS (
          SELECT 1
          FROM public.pack_decision_requests d
          WHERE d.shop_id = NEW.shop_id
            AND d.lasyncro_order_id = NEW.lasyncro_order_id
            AND d.pick_batch_id = NEW.pick_batch_id
            AND d.exception_cycle_id = NEW.cycle_id
            AND (
              d.status <> 'approved'
              OR d.resolved_by IS DISTINCT FROM NEW.actor_id
              OR d.resolution_evidence IS NULL
              OR d.resolution_evidence->>'operation_id'
                 IS DISTINCT FROM NEW.operation_id::text
              OR NOT (
                NEW.result->'decisions' @>
                  jsonb_build_array(jsonb_build_object(
                    'requestId', d.id,
                    'lineId', d.lasyncro_line_item_id,
                    'evidence', d.resolution_evidence
                  ))
              )
            )
        )
      THEN
        RAISE EXCEPTION 'PACK_RESOLUTION_DECISIONS_INCOMPLETE';
      END IF;

      -- Every original source and its constrained task
      -- must be resolved by this operation.

      SELECT count(DISTINCT x.source_id) INTO source_count
      FROM public.pack_decision_requests d
      CROSS JOIN LATERAL
        unnest(d.source_exception_ids) AS x(source_id)
      WHERE d.shop_id = NEW.shop_id
        AND d.lasyncro_order_id = NEW.lasyncro_order_id
        AND d.pick_batch_id = NEW.pick_batch_id
        AND d.exception_cycle_id = NEW.cycle_id;

      IF source_count = 0
        OR jsonb_typeof(NEW.result->'taskClearances')
           IS DISTINCT FROM 'array'
        OR source_count <> jsonb_array_length(
          NEW.result->'taskClearances'
        )
        OR EXISTS (
          SELECT 1
          FROM public.pack_decision_requests d
          CROSS JOIN LATERAL
            unnest(d.source_exception_ids) AS x(source_id)
          WHERE d.shop_id = NEW.shop_id
            AND d.lasyncro_order_id = NEW.lasyncro_order_id
            AND d.pick_batch_id = NEW.pick_batch_id
            AND d.exception_cycle_id = NEW.cycle_id
            AND NOT EXISTS (
              SELECT 1
              FROM public.pick_exceptions p
              JOIN public.problem_center_tasks t
                ON t.shop_id = p.shop_id
               AND t.source_pick_exception_id =
                   p.pick_exception_id
               AND t.source_exception_id =
                   p.pick_exception_id
              WHERE p.shop_id = d.shop_id
                AND p.pick_exception_id = x.source_id
                AND p.resolved IS TRUE
                AND p.resolved_by = NEW.actor_id
                AND p.resolution_note =
                    'Pack resolution ' || NEW.operation_id::text
                AND t.source::text IN ('pick','pack')
                AND t.status::text = 'resolved'
                AND t.resolved_by = NEW.actor_id
                AND t.resolution_action = 'pack_atomic_resolution'
                AND t.resolution_notes =
                    'Pack resolution ' || NEW.operation_id::text
                AND NEW.result->'taskClearances' @>
                    jsonb_build_array(jsonb_build_object(
                      'taskId', t.problem_task_id,
                      'sourceExceptionId', p.pick_exception_id
                    ))
            )
        )
      THEN
        RAISE EXCEPTION 'PACK_RESOLUTION_CLEARANCE_INCOMPLETE';
      END IF;

      -- Each missing-stock source needs its exact
      -- immutable residual settlement in this transaction.

      IF EXISTS (
        SELECT 1
        FROM public.pack_decision_requests d
        JOIN public.pick_exceptions p
          ON p.shop_id = d.shop_id
         AND p.pick_exception_id = ANY(d.source_exception_ids)
        WHERE d.shop_id = NEW.shop_id
          AND d.lasyncro_order_id = NEW.lasyncro_order_id
          AND d.pick_batch_id = NEW.pick_batch_id
          AND d.exception_cycle_id = NEW.cycle_id
          AND p.exception_type::text IN ('item_missing','short_pick')
          AND (
            SELECT COALESCE(sum(a.quantity), 0)
            FROM public.pack_replacement_acquisitions a
            WHERE a.shop_id = NEW.shop_id
              AND a.cycle_id = NEW.cycle_id
              AND a.kind = 'located_original'
              AND a.source_exception_id = p.pick_exception_id
          ) <> p.quantity_required - p.quantity_found
          AND NOT EXISTS (
            SELECT 1
            FROM public.pick_residual_settlement_events r
            WHERE r.shop_id = NEW.shop_id
              AND r.operation_id = NEW.operation_id
              AND r.cycle_id = NEW.cycle_id
              AND r.lasyncro_order_id = NEW.lasyncro_order_id
              AND r.pick_batch_id = NEW.pick_batch_id
              AND r.lasyncro_line_item_id =
                  p.lasyncro_line_item_id
              AND r.source_exception_id = p.pick_exception_id
              AND r.resolver_id = NEW.actor_id
              AND r.residual_after = 0
              AND r.quantity =
                  p.quantity_required - p.quantity_found
              AND r.xmin::text =
                  (txid_current()%4294967296)::text
              AND d.resolution_evidence
                    ->'reservation_settlement_refs'
                  @> jsonb_build_array(
                    r.reservation_release_movement_id
                  )
          )
      ) THEN
        RAISE EXCEPTION 'PACK_RESOLUTION_RESIDUAL_INCOMPLETE';
      END IF;

      -- No outbound registration in this cycle
      -- may remain unsettled.

      IF jsonb_typeof(NEW.result->'outboundDispositions')
         IS DISTINCT FROM 'array'
        OR EXISTS (
          SELECT 1
          FROM public.problem_bin_registration_operations r
          WHERE r.shop_id = NEW.shop_id
            AND r.result->>'custody_basis' = 'outbound'
            AND r.result->>'order_id' =
                NEW.lasyncro_order_id::text
            AND r.result->>'exception_cycle_id' =
                NEW.cycle_id::text
            AND NOT EXISTS (
              SELECT 1
              FROM public.problem_bin_registration_resolutions z
              WHERE z.shop_id = r.shop_id
                AND z.registration_id = r.operation_id
                AND z.operator_id = NEW.actor_id
                AND z.recorded_txid = txid_current()
                AND z.request->>'order_operation_id' =
                    NEW.operation_id::text
                AND NEW.result->'outboundDispositions'
                    @> jsonb_build_array(z.result)
            )
        )
      THEN
        RAISE EXCEPTION 'PACK_RESOLUTION_CUSTODY_INCOMPLETE';
      END IF;

      -- Targets must cover every original order line,
      -- not just the lines affected by exceptions.

      SELECT count(*) INTO target_count
      FROM public.order_line_items
      WHERE lasyncro_order_id = NEW.lasyncro_order_id;

      IF target_count = 0
        OR target_count <> jsonb_array_length(
          NEW.result->'targets'
        )
        OR EXISTS (
          SELECT 1
          FROM public.order_line_items l
          WHERE l.lasyncro_order_id = NEW.lasyncro_order_id
            AND NOT EXISTS (
              SELECT 1
              FROM jsonb_array_elements(
                NEW.result->'targets'
              ) AS t(value)
              WHERE t.value->>'lineId' =
                    l.lasyncro_line_item_id::text
                AND (t.value->>'approvedTarget')::integer
                    BETWEEN 0 AND l.quantity
                AND (t.value->>'remainingDeficit')::integer =
                    l.quantity -
                    (t.value->>'approvedTarget')::integer
                AND (
                  NEW.outcome <> 'full'
                  OR (t.value->>'approvedTarget')::integer =
                     l.quantity
                )
            )
        )
      THEN
        RAISE EXCEPTION 'PACK_RESOLUTION_TARGETS_INVALID';
      END IF;

      -- A located source is recovered stock: it may never also be
      -- settled as loss. Every acquisition of the cycle is in the receipt.
      IF EXISTS (
          SELECT 1
          FROM public.pack_replacement_acquisitions a
          JOIN public.pick_residual_settlement_events r
            ON r.shop_id = a.shop_id
           AND r.source_exception_id = a.source_exception_id
          WHERE a.shop_id = NEW.shop_id
            AND a.cycle_id = NEW.cycle_id
            AND a.kind = 'located_original'
        )
        OR jsonb_typeof(NEW.result->'acquisitions') IS DISTINCT FROM 'array'
        OR (SELECT count(*) FROM public.pack_replacement_acquisitions a
            WHERE a.shop_id = NEW.shop_id
              AND a.lasyncro_order_id = NEW.lasyncro_order_id
              AND a.cycle_id = NEW.cycle_id)
           <> jsonb_array_length(NEW.result->'acquisitions')
        OR EXISTS (
          SELECT 1 FROM public.pack_replacement_acquisitions a
          WHERE a.shop_id = NEW.shop_id
            AND a.lasyncro_order_id = NEW.lasyncro_order_id
            AND a.cycle_id = NEW.cycle_id
            AND NOT (NEW.result->'acquisitions' @> jsonb_build_array(
              jsonb_build_object(
                'operationId', a.operation_id,
                'lineId', a.lasyncro_line_item_id,
                'sourceExceptionId', a.source_exception_id,
                'kind', a.kind,
                'quantity', a.quantity,
                'cycleId', a.cycle_id)))
        )
      THEN
        RAISE EXCEPTION 'PACK_RESOLUTION_ACQUISITIONS_INVALID';
      END IF;

      -- The loss flag that relaxes requester/resolver separation
      -- must be exactly what the transaction booked.
      IF jsonb_typeof(NEW.result->'inventoryLoss') IS DISTINCT FROM 'boolean'
        OR (NEW.result->>'inventoryLoss')::boolean IS DISTINCT FROM (
          EXISTS (
            SELECT 1 FROM jsonb_array_elements(
              NEW.result->'outboundDispositions') d(value)
            WHERE d.value->>'disposition' = 'damaged')
          OR EXISTS (
            SELECT 1 FROM public.pick_residual_settlement_events r
            WHERE r.shop_id = NEW.shop_id
              AND r.operation_id = NEW.operation_id))
      THEN
        RAISE EXCEPTION 'PACK_RESOLUTION_LOSS_FLAG_INVALID';
      END IF;

      -- Pack resumes under this operation's fresh epoch;
      -- Pack and Ship are never completed by resolution.
      IF COALESCE(NEW.result->>'resumptionEpoch','')
           !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        OR NEW.result->>'resumptionEpoch' = NEW.cycle_id::text
        OR NOT EXISTS (
          SELECT 1 FROM public.order_warehouse_status w
          WHERE w.lasyncro_order_id = NEW.lasyncro_order_id
            AND w.pack_verification_epoch::text =
                NEW.result->>'resumptionEpoch'
            AND w.status::text IN ('picked','packing')
        )
      THEN
        RAISE EXCEPTION 'PACK_RESOLUTION_RESUMPTION_INVALID';
      END IF;

      -- Certified on PostgreSQL (SF-PACK-POSTGRESQL-CERTIFICATION-001):
      -- every invariant above holds, so the operation may commit.
      RETURN NEW;
    END;
    $commit$;

    CREATE CONSTRAINT TRIGGER pack_atomic_resolution_commit_guard
      AFTER INSERT ON pack_order_resolution_events
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION
        require_pack_atomic_resolution_commit();

    CREATE TABLE pack_defect_unit_evidence (
      shop_id integer NOT NULL REFERENCES shops(id),
      source_exception_id uuid NOT NULL
        REFERENCES pick_exceptions(pick_exception_id)
        ON DELETE RESTRICT,
      request_id uuid NOT NULL,
      cycle_id uuid NOT NULL,
      lasyncro_unit_id text NOT NULL,
      recorded_by integer NOT NULL REFERENCES users(id),
      recorded_at timestamptz NOT NULL DEFAULT now(),

      PRIMARY KEY (shop_id, source_exception_id),

      UNIQUE (shop_id, cycle_id, lasyncro_unit_id),

      FOREIGN KEY (shop_id, request_id)
        REFERENCES pack_decision_requests(shop_id, id)
        ON DELETE RESTRICT
    );

    ALTER TABLE pack_defect_unit_evidence
      ENABLE ROW LEVEL SECURITY;

    ALTER TABLE pack_defect_unit_evidence
      FORCE ROW LEVEL SECURITY;

    CREATE POLICY pack_defect_unit_tenant
      ON pack_defect_unit_evidence
      USING (
        shop_id = current_setting('app.current_tenant')::integer
      )
      WITH CHECK (
        shop_id = current_setting('app.current_tenant')::integer
      );

    REVOKE ALL ON pack_defect_unit_evidence FROM PUBLIC;
    REVOKE ALL ON pack_defect_unit_evidence FROM sf_app;

    GRANT SELECT, INSERT ON pack_defect_unit_evidence TO sf_app;

    CREATE FUNCTION guard_pack_defect_unit_evidence()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog, public
    AS $guard$
    DECLARE
      proof jsonb;
    BEGIN
      IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'PACK_DEFECT_EVIDENCE_IMMUTABLE';
      END IF;

      IF current_setting('app.current_tenant', true)
        IS DISTINCT FROM NEW.shop_id::text THEN
        RAISE EXCEPTION 'PACK_DEFECT_SCOPE_INVALID';
      END IF;

      PERFORM 1
      FROM public.shop_memberships
      WHERE shop_id = NEW.shop_id
        AND user_id = NEW.recorded_by
        AND revoked_at IS NULL
        AND role::text IN ('owner','admin','operator')
      FOR SHARE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PACK_DEFECT_REPORTER_FORBIDDEN';
      END IF;

      proof := public.lock_pack_outbound_pick_evidence(
        NEW.shop_id, NEW.lasyncro_unit_id
      );

      IF proof->>'exception_cycle_id'
        IS DISTINCT FROM NEW.cycle_id::text THEN
        RAISE EXCEPTION 'PACK_DEFECT_SCOPE_INVALID';
      END IF;

      PERFORM 1
      FROM public.pack_decision_requests d
      JOIN public.pick_exceptions p
        ON p.shop_id = d.shop_id
       AND p.pick_exception_id = NEW.source_exception_id
      WHERE d.shop_id = NEW.shop_id
        AND d.id = NEW.request_id
        AND d.exception_cycle_id = NEW.cycle_id
        AND d.status::text = 'pending'
        AND p.resolved IS FALSE
        AND p.stage::text = 'pack'
        AND p.exception_type::text IN (
          'product_defect', 'packaging_defect'
        )
        AND p.raised_by = NEW.recorded_by
        AND p.quantity_required = 1
        AND p.pick_batch_id = d.pick_batch_id
        AND p.lasyncro_line_item_id = d.lasyncro_line_item_id
        AND p.pick_exception_id = ANY(d.source_exception_ids)
        AND d.pick_batch_id::text = proof->>'pick_batch_id'
        AND d.lasyncro_order_id::text = proof->>'order_id'
        AND d.lasyncro_line_item_id::text = proof->>'line_item_id'
        AND p.lasyncro_variant_id::text = proof->>'variant_id'
      FOR SHARE OF d, p;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PACK_DEFECT_SOURCE_SCOPE_INVALID';
      END IF;

      RETURN NEW;
    END;
    $guard$;

    CREATE TRIGGER pack_defect_unit_evidence_guard
      BEFORE INSERT OR UPDATE OR DELETE
      ON pack_defect_unit_evidence
      FOR EACH ROW EXECUTE FUNCTION
        guard_pack_defect_unit_evidence();

    DO $extend_decision$
    DECLARE
      f text;
      needle text;
    BEGIN
      SELECT pg_get_functiondef(
        'public.guard_pack_exception_cycle_request()'::regprocedure
      ) INTO f;

      needle := $anchor$${decisionAnchor}$anchor$;

      IF length(f)-length(replace(f,needle,'')) <> length(needle)
      THEN
        RAISE EXCEPTION 'PACK_DECISION_GUARD_ANCHOR_CHANGED';
      END IF;

      EXECUTE replace(
        f, needle,
        $branch$${decisionTransition}$branch$ || needle
      );
    END;
    $extend_decision$;


    CREATE FUNCTION public.validate_pack_outbound_disposition(
      z public.problem_bin_registration_resolutions
    )
    RETURNS void
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog, public
    AS $outbound$
    DECLARE
      r public.problem_bin_registration_operations%ROWTYPE;
      u public.inventory_units%ROWTYPE;
      disposition text;
      authority text;
    BEGIN
      SELECT * INTO STRICT r
      FROM public.problem_bin_registration_operations
      WHERE shop_id = z.shop_id
        AND operation_id = z.registration_id;

      disposition := z.request->>'disposition';

      -- Cancelled order: a distinct, fully validated recovery path,
      -- never the active-cycle Pack disposition.
      IF z.request->>'mode' = 'pack_outbound_cancelled' THEN
        PERFORM public.validate_pack_outbound_cancelled_recovery(z);
        RETURN;
      END IF;

      IF current_setting('app.current_tenant', true)
           IS DISTINCT FROM z.shop_id::text
        OR r.result->>'custody_basis'
           IS DISTINCT FROM 'outbound'
        OR z.recorded_txid IS DISTINCT FROM txid_current()
        OR z.request->>'mode'
           IS DISTINCT FROM 'pack_outbound'
        OR COALESCE(disposition,'') NOT IN ('usable','damaged')
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_DISPOSITION_INVALID';
      END IF;

      authority := public.problem_center_authority(
        z.shop_id,
        z.operator_id,
        disposition = 'damaged'
      );

      SELECT * INTO STRICT u
      FROM public.inventory_units
      WHERE shop_id = z.shop_id
        AND lasyncro_unit_id = r.lasyncro_unit_id
      FOR UPDATE;

      IF u.status::text IS DISTINCT FROM 'quarantined'
        OR u.identity_unverified IS DISTINCT FROM false
        OR u.label_printed_at IS NULL
        OR u.held_placed_at IS NOT NULL
        OR u.lasyncro_variant_id::text
           IS DISTINCT FROM r.result->>'variant_id'
        OR u.current_location_code
           IS DISTINCT FROM r.result->>'problem_bin_location'
        OR u.quarantined_from_location
           IS DISTINCT FROM r.result->>'source_location'
        OR u.quarantined_from_status::text
           IS DISTINCT FROM r.result->>'source_status'
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_CUSTODY_CHANGED';
      END IF;

      IF NOT (
        z.request @> jsonb_build_object(
          'operation_id', z.operation_id,
          'registration_id', z.registration_id,
          'lasyncro_unit_id', r.lasyncro_unit_id,
          'order_id', r.result->>'order_id',
          'pick_batch_id', r.result->>'pick_batch_id',
          'cycle_id', r.result->>'exception_cycle_id',
          'action', CASE WHEN disposition='usable'
                         THEN 'release' ELSE 'write_off' END
        )
      )
      OR NOT (z.result @> z.request)
      OR NOT (
        z.result @> jsonb_build_object(
          'context', 'problem_bin_registration_resolution',
          'custody_basis', 'outbound',
          'authority', authority,
          'line_item_id', r.result->>'line_item_id',
          'variant_id', r.result->>'variant_id',
          'pick_scan_id', r.result->>'pick_scan_id',
          'allocation_id', r.result->>'allocation_id',
          'original_movement_id', r.result->>'movement_id',
          'problem_bin_location', u.current_location_code,
          'quantity', 1,
          'remaining_quantity', 0,
          'outcome', CASE WHEN disposition='usable'
                          THEN 'returned_to_pack'
                          ELSE 'written_off' END
        )
      )
      OR z.result->'movement_ids' IS DISTINCT FROM '[]'::jsonb
      OR z.result->'destination_location'
         IS DISTINCT FROM 'null'::jsonb
      OR COALESCE(z.request->>'order_operation_id','')
         !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_RECEIPT_INVALID';
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM public.pack_decision_requests d
        JOIN public.order_warehouse_status w
          ON w.lasyncro_order_id = d.lasyncro_order_id
        WHERE d.shop_id = z.shop_id
          AND d.lasyncro_order_id::text = z.request->>'order_id'
          AND d.pick_batch_id::text = z.request->>'pick_batch_id'
          AND d.exception_cycle_id::text = z.request->>'cycle_id'
          AND w.pack_verification_epoch = d.exception_cycle_id
          AND w.status::text IN ('picked','packing')
          AND d.status = 'pending'
      ) THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_CYCLE_INVALID';
      END IF;

      IF disposition = 'damaged' AND NOT EXISTS (
        SELECT 1
        FROM public.pack_defect_unit_evidence b
        JOIN public.pick_exceptions p
          ON p.shop_id = b.shop_id
         AND p.pick_exception_id = b.source_exception_id
        WHERE b.shop_id = z.shop_id
          AND b.cycle_id::text = z.request->>'cycle_id'
          AND b.lasyncro_unit_id = r.lasyncro_unit_id
          AND p.lasyncro_line_item_id::text =
              r.result->>'line_item_id'
          AND p.resolved IS FALSE
          AND p.raised_by <> z.operator_id
      ) THEN
        RAISE EXCEPTION 'PACK_DEFECT_EVIDENCE_REQUIRED';
      END IF;

      IF EXISTS (
        SELECT 1 FROM public.inventory_movements
        WHERE shop_id = z.shop_id
          AND reference_id = z.operation_id
      ) THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_MOVEMENTS_FORBIDDEN';
      END IF;
    END;
    $outbound$;

    CREATE FUNCTION public.require_pack_outbound_disposition_commit()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog, public
    AS $commit$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM public.pack_order_resolution_events e
        WHERE e.shop_id = NEW.shop_id
          AND e.operation_id::text =
              NEW.request->>'order_operation_id'
          AND e.cycle_id::text = NEW.request->>'cycle_id'
          AND e.lasyncro_order_id::text = NEW.request->>'order_id'
          AND e.pick_batch_id::text = NEW.request->>'pick_batch_id'
          AND e.actor_id = NEW.operator_id
          AND e.recorded_txid = txid_current()
          AND e.result->'outboundDispositions'
              @> jsonb_build_array(NEW.result)
      ) THEN
        RAISE EXCEPTION 'PACK_ATOMIC_RESOLUTION_RECEIPT_REQUIRED';
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM public.inventory_units u
        WHERE u.shop_id = NEW.shop_id
          AND u.lasyncro_unit_id = NEW.result->>'lasyncro_unit_id'
          AND u.lasyncro_variant_id::text = NEW.result->>'variant_id'
          AND u.current_location_code IS NULL
          AND u.quarantined_from_location IS NULL
          AND u.quarantined_from_status IS NULL
          AND u.status::text = CASE
            WHEN NEW.result->>'disposition'='usable'
            THEN 'picked' ELSE 'written_off' END
      ) THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_CUSTODY_TRANSITION_REQUIRED';
      END IF;

      IF EXISTS (
        SELECT 1 FROM public.inventory_movements
        WHERE shop_id = NEW.shop_id
          AND reference_id = NEW.operation_id
      ) THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_MOVEMENTS_FORBIDDEN';
      END IF;

      RETURN NEW;
    END;
    $commit$;

    REVOKE ALL ON FUNCTION
      public.validate_pack_outbound_disposition(
        public.problem_bin_registration_resolutions
      ) FROM PUBLIC;

    GRANT EXECUTE ON FUNCTION
      public.validate_pack_outbound_disposition(
        public.problem_bin_registration_resolutions
      ) TO sf_app;

    -- SF-PACK-CANCELLATION-CLOSURE-001 — diverted unit of a cancelled order.
    -- usable  → order-retained custody (status picked, no location) plus one
    --           canonical order_cancelled task; supervisor re_stow credits it.
    -- damaged → written_off; the stock left inventory at Pick (pick_removal),
    --           so no second deduction and no Problem Bin debit.
    CREATE FUNCTION public.validate_pack_outbound_cancelled_recovery(
      z public.problem_bin_registration_resolutions
    )
    RETURNS void
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog, public
    AS $cancelled$
    DECLARE
      r public.problem_bin_registration_operations%ROWTYPE;
      u public.inventory_units%ROWTYPE;
      disposition text;
      authority text;
    BEGIN
      SELECT * INTO STRICT r
      FROM public.problem_bin_registration_operations
      WHERE shop_id = z.shop_id
        AND operation_id = z.registration_id;

      disposition := z.request->>'disposition';

      IF current_setting('app.current_tenant', true)
           IS DISTINCT FROM z.shop_id::text
        OR r.result->>'custody_basis' IS DISTINCT FROM 'outbound'
        OR z.recorded_txid IS DISTINCT FROM txid_current()
        OR COALESCE(disposition,'') NOT IN ('usable','damaged')
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_CANCELLED_RECOVERY_INVALID';
      END IF;

      authority := public.problem_center_authority(
        z.shop_id, z.operator_id, disposition = 'damaged');

      IF NOT EXISTS (
            SELECT 1
            FROM public.orders o
            JOIN public.order_warehouse_status w
              ON w.lasyncro_order_id = o.lasyncro_order_id
            JOIN public.order_fulfillment_status f
              ON f.lasyncro_order_id = o.lasyncro_order_id
            WHERE o.shop_id = z.shop_id
              AND o.lasyncro_order_id::text = r.result->>'order_id'
              AND w.status::text = 'cancelled'
              AND f.status::text = 'cancelled')
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_ORDER_NOT_CANCELLED';
      END IF;

      SELECT * INTO STRICT u
      FROM public.inventory_units
      WHERE shop_id = z.shop_id
        AND lasyncro_unit_id = r.lasyncro_unit_id
      FOR UPDATE;

      IF u.status::text IS DISTINCT FROM 'quarantined'
        OR u.identity_unverified IS DISTINCT FROM false
        OR u.held_placed_at IS NOT NULL
        OR u.lasyncro_variant_id::text IS DISTINCT FROM r.result->>'variant_id'
        OR u.current_location_code IS DISTINCT FROM r.result->>'problem_bin_location'
        OR u.quarantined_from_location IS DISTINCT FROM r.result->>'source_location'
        OR u.quarantined_from_status::text IS DISTINCT FROM r.result->>'source_status'
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_CUSTODY_CHANGED';
      END IF;

      IF NOT (z.request @> jsonb_build_object(
          'operation_id', z.operation_id,
          'registration_id', z.registration_id,
          'lasyncro_unit_id', r.lasyncro_unit_id,
          'order_id', r.result->>'order_id',
          'action', CASE WHEN disposition = 'usable'
                         THEN 'release' ELSE 'write_off' END))
        OR NOT (z.result @> z.request)
        OR NOT (z.result @> jsonb_build_object(
          'context', 'problem_bin_registration_resolution',
          'custody_basis', 'outbound',
          'authority', authority,
          'line_item_id', r.result->>'line_item_id',
          'variant_id', r.result->>'variant_id',
          'pick_scan_id', r.result->>'pick_scan_id',
          'original_movement_id', r.result->>'movement_id',
          'problem_bin_location', u.current_location_code,
          'quantity', 1,
          'remaining_quantity', 0,
          'outcome', CASE WHEN disposition = 'usable'
                          THEN 'returned_to_order_custody'
                          ELSE 'written_off' END))
        OR z.result->'movement_ids' IS DISTINCT FROM '[]'::jsonb
        OR z.result->'destination_location' IS DISTINCT FROM 'null'::jsonb
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_RECEIPT_INVALID';
      END IF;

      -- Loss keeps its exact defect evidence and reporter/resolver separation.
      IF disposition = 'damaged' AND NOT EXISTS (
        SELECT 1
        FROM public.pack_defect_unit_evidence b
        JOIN public.pick_exceptions p
          ON p.shop_id = b.shop_id
         AND p.pick_exception_id = b.source_exception_id
        WHERE b.shop_id = z.shop_id
          AND b.lasyncro_unit_id = r.lasyncro_unit_id
          AND b.cycle_id::text = r.result->>'exception_cycle_id'
          AND p.raised_by <> z.operator_id)
      THEN
        RAISE EXCEPTION 'PACK_DEFECT_EVIDENCE_REQUIRED';
      END IF;

      IF EXISTS (
        SELECT 1 FROM public.inventory_movements
        WHERE shop_id = z.shop_id AND reference_id = z.operation_id)
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_MOVEMENTS_FORBIDDEN';
      END IF;
    END;
    $cancelled$;

    CREATE FUNCTION public.require_pack_outbound_cancelled_commit()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog, public
    AS $cancelled_commit$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM public.inventory_units u
        WHERE u.shop_id = NEW.shop_id
          AND u.lasyncro_unit_id = NEW.result->>'lasyncro_unit_id'
          AND u.lasyncro_variant_id::text = NEW.result->>'variant_id'
          AND u.current_location_code IS NULL
          AND u.quarantined_from_location IS NULL
          AND u.quarantined_from_status IS NULL
          AND u.status::text = CASE
            WHEN NEW.result->>'disposition' = 'usable'
            THEN 'picked' ELSE 'written_off' END)
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_CUSTODY_TRANSITION_REQUIRED';
      END IF;

      -- Credit exactly once: one canonical order_cancelled task of
      -- quantity 1 created by this transaction for a usable unit; none
      -- for a write-off. No movement is ever written here.
      IF (NEW.result->>'disposition' = 'usable') IS DISTINCT FROM EXISTS (
          SELECT 1 FROM public.problem_center_tasks t
          WHERE t.shop_id = NEW.shop_id
            AND t.problem_task_id::text = NEW.result->>'recovery_task_id'
            AND t.source::text = 'pick'
            AND t.exception_type::text = 'order_cancelled'
            AND t.source_exception_id::text = NEW.result->>'order_id'
            AND t.source_pick_exception_id IS NULL
            AND t.lasyncro_variant_id::text = NEW.result->>'variant_id'
            AND t.quantity = 1
            AND t.xmin::text = (txid_current()%4294967296)::text)
        OR EXISTS (
          SELECT 1 FROM public.inventory_movements
          WHERE shop_id = NEW.shop_id AND reference_id = NEW.operation_id)
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_CANCELLED_CREDIT_INVALID';
      END IF;

      RETURN NEW;
    END;
    $cancelled_commit$;

    CREATE CONSTRAINT TRIGGER pack_outbound_cancelled_commit_guard
      AFTER INSERT ON public.problem_bin_registration_resolutions
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      WHEN (NEW.request->>'mode' = 'pack_outbound_cancelled')
      EXECUTE FUNCTION public.require_pack_outbound_cancelled_commit();

    CREATE CONSTRAINT TRIGGER pack_outbound_disposition_commit_guard
      AFTER INSERT ON public.problem_bin_registration_resolutions
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      WHEN (NEW.request->>'mode' = 'pack_outbound')
      EXECUTE FUNCTION
        public.require_pack_outbound_disposition_commit();

    DO $extend_outbound$
    DECLARE f text; needle text;
    BEGIN
      SELECT pg_get_functiondef(
        'public.guard_pack_outbound_registration_resolution()'::regprocedure
      ) INTO f;

      needle := $old$RAISE EXCEPTION 'PACK_OUTBOUND_ATOMIC_RESOLUTION_REQUIRED';$old$;

      IF length(f)-length(replace(f,needle,'')) <> length(needle)
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_RESOLUTION_ANCHOR_CHANGED';
      END IF;

      EXECUTE replace(
        f, needle,
        'PERFORM public.validate_pack_outbound_disposition(NEW);'
      );

      SELECT pg_get_functiondef(
        'public.validate_problem_bin_registration()'::regprocedure
      ) INTO f;

      needle := $anchor$${outboundRegistrationAnchor}$anchor$;

      IF length(f)-length(replace(f,needle,'')) <> length(needle)
      THEN
        RAISE EXCEPTION 'PACK_REGISTRATION_RESOLUTION_ANCHOR_CHANGED';
      END IF;

      EXECUTE replace(
        f, needle,
        $branch$${outboundRegistrationBranch}$branch$ || needle
      );

      SELECT pg_get_functiondef(
        'public.guard_problem_bin_unit_custody()'::regprocedure
      ) INTO f;

      needle := $anchor$${outboundUnitAnchor}$anchor$;

      IF length(f)-length(replace(f,needle,'')) <> length(needle)
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_RELEASE_ANCHOR_CHANGED';
      END IF;

      EXECUTE replace(
        f, needle,
        $branch$${outboundUnitBranch}$branch$ || needle
      );
    END;
    $extend_outbound$;

    CREATE FUNCTION public.require_pack_residual_resolution_commit()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog, public
    AS $residual_commit$
    BEGIN
      IF NEW.cycle_id IS NULL THEN
        IF EXISTS (
          SELECT 1
          FROM public.pack_decision_requests d
          WHERE d.shop_id = NEW.shop_id
            AND d.exception_cycle_id IS NOT NULL
            AND NEW.source_exception_id =
                ANY(d.source_exception_ids)
        ) THEN
          RAISE EXCEPTION 'PACK_RESIDUAL_CYCLE_REQUIRED';
        END IF;

        -- Preserve the existing non-cycle residual contract.
        RETURN NEW;
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM public.pack_order_resolution_events e
        WHERE e.shop_id = NEW.shop_id
          AND e.operation_id = NEW.operation_id
          AND e.cycle_id = NEW.cycle_id
          AND e.lasyncro_order_id = NEW.lasyncro_order_id
          AND e.pick_batch_id = NEW.pick_batch_id
          AND e.actor_id = NEW.resolver_id
          AND e.recorded_txid = txid_current()
          AND e.result->'decisions' @>
              jsonb_build_array(jsonb_build_object(
                'lineId', NEW.lasyncro_line_item_id,
                'evidence', jsonb_build_object(
                  'source_exception_ids',
                    jsonb_build_array(NEW.source_exception_id),
                  'reservation_settlement_refs',
                    jsonb_build_array(
                      NEW.reservation_release_movement_id
                    )
                )
              ))
      ) THEN
        RAISE EXCEPTION 'PACK_ATOMIC_RESOLUTION_RECEIPT_REQUIRED';
      END IF;

      RETURN NEW;
    END;
    $residual_commit$;

    CREATE CONSTRAINT TRIGGER pack_residual_resolution_commit_guard
      AFTER INSERT ON public.pick_residual_settlement_events
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION
        public.require_pack_residual_resolution_commit();


    CREATE FUNCTION public.guard_pack_owned_source_clearance()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog, public
    AS $source_guard$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM public.pack_decision_requests d
        WHERE d.shop_id = OLD.shop_id
          AND d.exception_cycle_id IS NOT NULL
          AND OLD.pick_exception_id = ANY(d.source_exception_ids)
      ) THEN
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END IF;

      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'PACK_EXCEPTION_HISTORY_IMMUTABLE';
      END IF;

      IF (to_jsonb(NEW) - 'updated_at')
         IS NOT DISTINCT FROM
         (to_jsonb(OLD) - 'updated_at') THEN
        RETURN NEW;
      END IF;

      IF OLD.resolved IS DISTINCT FROM false
        OR NEW.resolved IS DISTINCT FROM true
        OR (
          to_jsonb(NEW) - ARRAY[
            'resolved','resolved_by','resolved_at',
            'resolution_note','updated_at'
          ]
        ) IS DISTINCT FROM (
          to_jsonb(OLD) - ARRAY[
            'resolved','resolved_by','resolved_at',
            'resolution_note','updated_at'
          ]
        )
      THEN
        RAISE EXCEPTION 'PACK_EXCEPTION_HISTORY_IMMUTABLE';
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM public.pack_decision_requests d
        JOIN public.pack_order_resolution_events e
          ON e.shop_id = d.shop_id
         AND e.lasyncro_order_id = d.lasyncro_order_id
         AND e.pick_batch_id = d.pick_batch_id
         AND e.cycle_id = d.exception_cycle_id
        WHERE d.shop_id = OLD.shop_id
          AND d.pick_batch_id = OLD.pick_batch_id
          AND d.lasyncro_line_item_id =
              OLD.lasyncro_line_item_id
          AND OLD.pick_exception_id =
              ANY(d.source_exception_ids)
          AND d.status = 'approved'
          AND e.recorded_txid = txid_current()
          AND e.actor_id = NEW.resolved_by
          AND (e.actor_id <> OLD.raised_by
               OR e.result->>'inventoryLoss' = 'false')
          AND NEW.resolved_at =
              (e.result->>'resolvedAt')::timestamptz
          AND NEW.resolution_note =
              'Pack resolution ' || e.operation_id::text
          AND e.result->'decisions' @>
              jsonb_build_array(jsonb_build_object(
                'requestId', d.id,
                'lineId', d.lasyncro_line_item_id,
                'evidence', d.resolution_evidence
              ))
      ) THEN
        RAISE EXCEPTION 'PACK_ATOMIC_SOURCE_CLEARANCE_REQUIRED';
      END IF;

      RETURN NEW;
    END;
    $source_guard$;

    CREATE TRIGGER pack_owned_source_clearance_guard
      BEFORE UPDATE OR DELETE ON public.pick_exceptions
      FOR EACH ROW EXECUTE FUNCTION
        public.guard_pack_owned_source_clearance();


    CREATE FUNCTION public.guard_pack_owned_task_clearance()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog, public
    AS $task_guard$
    BEGIN
      IF OLD.source::text NOT IN ('pick','pack')
        OR NOT EXISTS (
          SELECT 1
          FROM public.pack_decision_requests d
          WHERE d.shop_id = OLD.shop_id
            AND d.exception_cycle_id IS NOT NULL
            AND (
              OLD.source_pick_exception_id =
                ANY(d.source_exception_ids)
              OR OLD.source_exception_id =
                ANY(d.source_exception_ids)
            )
        )
      THEN
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END IF;

      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'PACK_PROBLEM_TASK_HISTORY_IMMUTABLE';
      END IF;

      IF NEW.shop_id IS DISTINCT FROM OLD.shop_id
        OR NEW.problem_task_id IS DISTINCT FROM OLD.problem_task_id
        OR NEW.source IS DISTINCT FROM OLD.source
        OR NEW.source_exception_id IS DISTINCT FROM OLD.source_exception_id
        OR NEW.source_pick_exception_id IS DISTINCT FROM OLD.source_pick_exception_id
        OR NEW.lasyncro_variant_id IS DISTINCT FROM OLD.lasyncro_variant_id
        OR NEW.lasyncro_unit_id IS DISTINCT FROM OLD.lasyncro_unit_id
        OR NEW.exception_type IS DISTINCT FROM OLD.exception_type
        OR NEW.quantity IS DISTINCT FROM OLD.quantity
      THEN
        RAISE EXCEPTION 'PACK_PROBLEM_TASK_IDENTITY_IMMUTABLE';
      END IF;

      -- Cancelled order: an order-specific missing task may close only by
      -- handing its physical discrepancy to a recount created in this same
      -- transaction. Nothing is found, settled or written off here.
      IF OLD.status::text IN ('open','investigating')
        AND NEW.status::text = 'resolved'
        AND NEW.resolution_action = 'transfer_to_recount'
        AND OLD.exception_type::text IN ('item_missing','missing_item','short_pick')
        AND (
          to_jsonb(NEW) - ARRAY[
            'status','resolved_by','resolved_at',
            'resolution_action','resolution_notes','updated_at']
        ) IS NOT DISTINCT FROM (
          to_jsonb(OLD) - ARRAY[
            'status','resolved_by','resolved_at',
            'resolution_action','resolution_notes','updated_at'])
        AND EXISTS (
          SELECT 1
          FROM public.pick_exceptions p
          JOIN public.order_line_items l
            ON l.lasyncro_line_item_id = p.lasyncro_line_item_id
          JOIN public.order_warehouse_status w
            ON w.lasyncro_order_id = l.lasyncro_order_id
          JOIN public.order_fulfillment_status f
            ON f.lasyncro_order_id = l.lasyncro_order_id
          WHERE p.shop_id = OLD.shop_id
            AND p.pick_exception_id = OLD.source_pick_exception_id
            AND p.resolved IS FALSE
            AND w.status::text = 'cancelled'
            AND f.status::text = 'cancelled')
        AND EXISTS (
          SELECT 1 FROM public.inventory_recount_tasks rt
          WHERE rt.shop_id = OLD.shop_id
            AND rt.xmin::text = (txid_current()%4294967296)::text
            AND strpos(COALESCE(NEW.resolution_notes, ''),
                       rt.recount_task_id::text) > 0)
      THEN
        RETURN NEW;
      END IF;

      -- Investigation remains available without terminal clearance.
      IF OLD.status::text IN ('open','investigating')
        AND NEW.status::text IN ('open','investigating')
      THEN
        RETURN NEW;
      END IF;

      IF NEW IS NOT DISTINCT FROM OLD THEN
        RETURN NEW;
      END IF;

      IF OLD.status::text NOT IN ('open','investigating')
        OR NEW.status::text IS DISTINCT FROM 'resolved'
        OR NEW.resolution_action
           IS DISTINCT FROM 'pack_atomic_resolution'
        OR OLD.source_pick_exception_id IS NULL
        OR OLD.source_pick_exception_id
           IS DISTINCT FROM OLD.source_exception_id
        OR (
          to_jsonb(NEW) - ARRAY[
            'status','resolved_by','resolved_at',
            'resolution_action','resolution_notes','updated_at'
          ]
        ) IS DISTINCT FROM (
          to_jsonb(OLD) - ARRAY[
            'status','resolved_by','resolved_at',
            'resolution_action','resolution_notes','updated_at'
          ]
        )
      THEN
        RAISE EXCEPTION 'PACK_ATOMIC_TASK_CLEARANCE_REQUIRED';
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM public.pack_decision_requests d
        JOIN public.pack_order_resolution_events e
          ON e.shop_id = d.shop_id
         AND e.lasyncro_order_id = d.lasyncro_order_id
         AND e.pick_batch_id = d.pick_batch_id
         AND e.cycle_id = d.exception_cycle_id
        JOIN public.pick_exceptions p
          ON p.shop_id = d.shop_id
         AND p.pick_exception_id = OLD.source_pick_exception_id
        WHERE d.shop_id = OLD.shop_id
          AND OLD.source_pick_exception_id =
              ANY(d.source_exception_ids)
          AND d.status = 'approved'
          AND p.resolved IS TRUE
          AND p.resolved_by = e.actor_id
          AND e.recorded_txid = txid_current()
          AND e.actor_id = NEW.resolved_by
          AND NEW.resolved_at =
              (e.result->>'resolvedAt')::timestamptz
          AND NEW.resolution_notes =
              'Pack resolution ' || e.operation_id::text
          AND e.result->'taskClearances' @>
              jsonb_build_array(jsonb_build_object(
                'taskId', OLD.problem_task_id,
                'sourceExceptionId', OLD.source_pick_exception_id,
                'previousStatus', OLD.status::text,
                'quantity', OLD.quantity
              ))
      ) THEN
        RAISE EXCEPTION 'PACK_ATOMIC_TASK_CLEARANCE_REQUIRED';
      END IF;

      RETURN NEW;
    END;
    $task_guard$;

    CREATE TRIGGER pack_owned_task_clearance_guard
      BEFORE UPDATE OR DELETE ON public.problem_center_tasks
      FOR EACH ROW EXECUTE FUNCTION
        public.guard_pack_owned_task_clearance();

    -- SF-PACK-REPLACEMENT-RECOVERY-001 — replacement acquisitions.
    -- Immutable record of one physical retrieval for one exception
    -- source. The movement set is validated in the same transaction.
    CREATE TABLE pack_replacement_acquisitions (
      shop_id integer NOT NULL REFERENCES shops(id),
      operation_id uuid NOT NULL,
      pick_batch_id uuid NOT NULL,
      lasyncro_order_id uuid NOT NULL,
      lasyncro_line_item_id uuid NOT NULL,
      lasyncro_variant_id uuid NOT NULL,
      cycle_id uuid NOT NULL,
      kind text NOT NULL CHECK (kind IN (
        'located_original','replacement_missing','replacement_damaged')),
      source_exception_id uuid NOT NULL
        REFERENCES pick_exceptions(pick_exception_id) ON DELETE RESTRICT,
      allocation_id uuid NULL,
      source_location text NOT NULL,
      quantity integer NOT NULL CHECK (quantity > 0),
      movement_id uuid NOT NULL,
      reservation_release_movement_id uuid NULL,
      actor_id integer NOT NULL REFERENCES users(id),
      payload_fingerprint text NOT NULL
        CHECK (payload_fingerprint ~ '^[0-9a-f]{64}$'),
      request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object'),
      result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
      recorded_txid bigint NOT NULL DEFAULT txid_current(),
      recorded_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (shop_id, operation_id),
      UNIQUE (shop_id, movement_id),
      CHECK ((kind = 'located_original') =
             (allocation_id IS NOT NULL
              AND reservation_release_movement_id IS NOT NULL)),
      CHECK (kind = 'located_original'
             OR (allocation_id IS NULL
                 AND reservation_release_movement_id IS NULL))
    );

    CREATE UNIQUE INDEX uq_pack_replacement_located_allocation
      ON pack_replacement_acquisitions (shop_id, allocation_id)
      WHERE allocation_id IS NOT NULL;

    CREATE INDEX pack_replacement_order_idx
      ON pack_replacement_acquisitions
        (shop_id, pick_batch_id, lasyncro_order_id, cycle_id);

    CREATE TABLE pack_replacement_acquisition_units (
      shop_id integer NOT NULL,
      operation_id uuid NOT NULL,
      lasyncro_unit_id text NOT NULL,
      exact_scanned boolean NOT NULL,
      PRIMARY KEY (shop_id, operation_id, lasyncro_unit_id),
      FOREIGN KEY (shop_id, operation_id)
        REFERENCES pack_replacement_acquisitions(shop_id, operation_id)
        ON DELETE RESTRICT
    );

    ALTER TABLE pack_replacement_acquisitions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE pack_replacement_acquisitions FORCE ROW LEVEL SECURITY;
    ALTER TABLE pack_replacement_acquisition_units ENABLE ROW LEVEL SECURITY;
    ALTER TABLE pack_replacement_acquisition_units FORCE ROW LEVEL SECURITY;

    CREATE POLICY pack_replacement_tenant
      ON pack_replacement_acquisitions
      USING (shop_id = current_setting('app.current_tenant')::integer)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::integer);

    CREATE POLICY pack_replacement_unit_tenant
      ON pack_replacement_acquisition_units
      USING (shop_id = current_setting('app.current_tenant')::integer)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::integer);

    REVOKE ALL ON pack_replacement_acquisitions FROM PUBLIC;
    REVOKE ALL ON pack_replacement_acquisitions FROM sf_app;
    REVOKE ALL ON pack_replacement_acquisition_units FROM PUBLIC;
    REVOKE ALL ON pack_replacement_acquisition_units FROM sf_app;
    GRANT SELECT, INSERT ON pack_replacement_acquisitions TO sf_app;
    GRANT SELECT, INSERT ON pack_replacement_acquisition_units TO sf_app;

    CREATE FUNCTION public.guard_pack_replacement_acquisition()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog, public
    AS $acq$
    DECLARE
      src public.pick_exceptions%ROWTYPE;
      deficit integer;
      prior integer;
    BEGIN
      IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'PACK_REPLACEMENT_HISTORY_IMMUTABLE';
      END IF;

      IF current_setting('app.current_tenant', true)
           IS DISTINCT FROM NEW.shop_id::text
        OR NEW.recorded_txid IS DISTINCT FROM txid_current()
        OR NOT (NEW.result @> jsonb_build_object(
          'context', 'pack_replacement_acquisition',
          'operation_id', NEW.operation_id,
          'order_id', NEW.lasyncro_order_id,
          'line_item_id', NEW.lasyncro_line_item_id,
          'cycle_id', NEW.cycle_id,
          'source_exception_id', NEW.source_exception_id,
          'kind', NEW.kind,
          'source_location', NEW.source_location,
          'quantity', NEW.quantity,
          'movement_id', NEW.movement_id))
      THEN
        RAISE EXCEPTION 'PACK_REPLACEMENT_RECEIPT_INVALID';
      END IF;

      PERFORM public.problem_center_authority(
        NEW.shop_id, NEW.actor_id, false);

      SELECT * INTO src FROM public.pick_exceptions
      WHERE shop_id = NEW.shop_id
        AND pick_exception_id = NEW.source_exception_id
      FOR UPDATE;

      IF NOT FOUND
        OR src.resolved IS DISTINCT FROM false
        OR src.pick_batch_id IS DISTINCT FROM NEW.pick_batch_id
        OR src.lasyncro_line_item_id IS DISTINCT FROM NEW.lasyncro_line_item_id
        OR src.lasyncro_variant_id IS DISTINCT FROM NEW.lasyncro_variant_id
        OR (NEW.kind = 'replacement_damaged') IS DISTINCT FROM
           (src.exception_type::text IN ('product_defect','packaging_defect'))
        OR (NEW.kind <> 'replacement_damaged'
            AND src.exception_type::text NOT IN ('item_missing','short_pick'))
        OR NOT EXISTS (
          SELECT 1
          FROM public.pack_decision_requests d
          JOIN public.order_warehouse_status w
            ON w.lasyncro_order_id = d.lasyncro_order_id
          WHERE d.shop_id = NEW.shop_id
            AND d.pick_batch_id = NEW.pick_batch_id
            AND d.lasyncro_order_id = NEW.lasyncro_order_id
            AND d.lasyncro_line_item_id = NEW.lasyncro_line_item_id
            AND d.exception_cycle_id = NEW.cycle_id
            AND d.status = 'pending'
            AND NEW.source_exception_id = ANY(d.source_exception_ids)
            AND w.pack_verification_epoch = NEW.cycle_id
            AND w.status::text IN ('picked','packing'))
      THEN
        RAISE EXCEPTION 'PACK_REPLACEMENT_SOURCE_SCOPE_INVALID';
      END IF;

      deficit := CASE
        WHEN src.exception_type::text IN ('product_defect','packaging_defect')
        THEN 1 ELSE src.quantity_required - src.quantity_found END;

      SELECT COALESCE(sum(quantity), 0) INTO prior
      FROM public.pack_replacement_acquisitions
      WHERE shop_id = NEW.shop_id
        AND source_exception_id = NEW.source_exception_id;

      IF prior + NEW.quantity > deficit
        OR (NEW.kind = 'located_original'
            AND (prior <> 0 OR NEW.quantity <> deficit))
      THEN
        RAISE EXCEPTION 'PACK_REPLACEMENT_QUANTITY_EXCEEDS_DEFICIT';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM public.warehouse_locations wl
        WHERE wl.shop_id = NEW.shop_id
          AND wl.location_code = NEW.source_location
          AND wl.type = 'bin' AND wl.zone_type = 'pick'
          AND wl.active IS TRUE)
      THEN
        RAISE EXCEPTION 'PACK_REPLACEMENT_LOCATION_NOT_PICKABLE';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM public.inventory_movements m
        WHERE m.shop_id = NEW.shop_id
          AND m.lasyncro_inventory_movement_id = NEW.movement_id
          AND m.lasyncro_variant_id = NEW.lasyncro_variant_id
          AND m.location_code = NEW.source_location
          AND m.movement_type::text = 'pick_removal'
          AND m.quantity_delta = -NEW.quantity
          AND m.reference_type = 'pack_replacement_acquisition'
          AND m.reference_id = NEW.operation_id
          AND m.operator_id = NEW.actor_id
          AND m.xmin::text = (txid_current()%4294967296)::text)
      THEN
        RAISE EXCEPTION 'PACK_REPLACEMENT_MOVEMENT_REQUIRED';
      END IF;

      IF NEW.kind = 'located_original' AND (
        NEW.allocation_id IS DISTINCT FROM src.reservation_allocation_id
        OR NOT EXISTS (
          SELECT 1 FROM public.pick_reservation_allocations a
          WHERE a.shop_id = NEW.shop_id
            AND a.allocation_id = NEW.allocation_id
            AND a.location_code = NEW.source_location
            AND a.lasyncro_variant_id = NEW.lasyncro_variant_id)
        OR NOT EXISTS (
          SELECT 1 FROM public.inventory_movements m
          WHERE m.shop_id = NEW.shop_id
            AND m.lasyncro_inventory_movement_id =
                NEW.reservation_release_movement_id
            AND m.movement_type::text = 'reservation_release'
            AND m.reference_type = 'pick_reservation_allocation'
            AND m.reference_id = NEW.allocation_id
            AND m.location_code = NEW.source_location
            AND m.quantity_delta = -NEW.quantity
            AND m.xmin::text = (txid_current()%4294967296)::text)
        OR EXISTS (
          SELECT 1 FROM public.pick_residual_settlement_events r
          WHERE r.shop_id = NEW.shop_id
            AND r.source_exception_id = NEW.source_exception_id))
      THEN
        RAISE EXCEPTION 'PACK_REPLACEMENT_LOCATED_SCOPE_INVALID';
      END IF;

      RETURN NEW;
    END;
    $acq$;

    CREATE TRIGGER pack_replacement_acquisition_guard
      BEFORE INSERT OR UPDATE OR DELETE
      ON pack_replacement_acquisitions
      FOR EACH ROW EXECUTE FUNCTION
        public.guard_pack_replacement_acquisition();

    CREATE FUNCTION public.guard_pack_replacement_unit()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY INVOKER
    SET search_path = pg_catalog, public
    AS $acq_unit$
    BEGIN
      IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'PACK_REPLACEMENT_HISTORY_IMMUTABLE';
      END IF;
      IF NOT EXISTS (
        SELECT 1
        FROM public.pack_replacement_acquisitions a
        JOIN public.inventory_units u
          ON u.shop_id = a.shop_id
         AND u.lasyncro_unit_id = NEW.lasyncro_unit_id
        WHERE a.shop_id = NEW.shop_id
          AND a.operation_id = NEW.operation_id
          AND a.recorded_txid = txid_current()
          AND a.result->'unit_ids' @> jsonb_build_array(NEW.lasyncro_unit_id)
          AND u.lasyncro_variant_id = a.lasyncro_variant_id
          AND u.status::text = 'picked'
          AND u.current_location_code IS NULL
          AND (NEW.exact_scanned IS FALSE OR u.label_printed_at IS NOT NULL))
      THEN
        RAISE EXCEPTION 'PACK_REPLACEMENT_UNIT_INVALID';
      END IF;
      RETURN NEW;
    END;
    $acq_unit$;

    CREATE TRIGGER pack_replacement_unit_guard
      BEFORE INSERT OR UPDATE OR DELETE
      ON pack_replacement_acquisition_units
      FOR EACH ROW EXECUTE FUNCTION public.guard_pack_replacement_unit();

    -- A resumed order may reach packed only under the fresh epoch of a
    -- committed resolution with no newer pending exception cycle.
    CREATE FUNCTION public.pack_resumption_epoch_ready(
      target_order uuid, target_epoch uuid
    )
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY INVOKER
    SET search_path = pg_catalog, public
    AS $ready$
      SELECT EXISTS (
          SELECT 1 FROM public.pack_order_resolution_events e
          WHERE e.lasyncro_order_id = target_order
            AND e.result->>'resumptionEpoch' = target_epoch::text
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.pack_decision_requests d
          WHERE d.lasyncro_order_id = target_order
            AND d.exception_cycle_id IS NOT NULL
            AND d.status = 'pending'
        )
    $ready$;

    REVOKE ALL ON FUNCTION public.pack_resumption_epoch_ready(uuid, uuid)
      FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.pack_resumption_epoch_ready(uuid, uuid)
      TO sf_app;

    DO $extend_epoch$
    DECLARE f text; needle text;
    BEGIN
      SELECT pg_get_functiondef(
        'public.require_pack_exception_creation_evidence()'::regprocedure
      ) INTO f;
      needle := $anchor$${creationEpochAnchor}$anchor$;
      IF length(f)-length(replace(f,needle,'')) <> length(needle) THEN
        RAISE EXCEPTION 'PACK_CREATION_EPOCH_ANCHOR_CHANGED';
      END IF;
      EXECUTE replace(f, needle, $branch$${creationEpochReplacement}$branch$);

      SELECT pg_get_functiondef(
        'public.guard_pack_verification_epoch()'::regprocedure
      ) INTO f;
      needle := $anchor$${epochPackedAnchor}$anchor$;
      IF length(f)-length(replace(f,needle,'')) <> length(needle) THEN
        RAISE EXCEPTION 'PACK_EPOCH_PACKED_ANCHOR_CHANGED';
      END IF;
      f := replace(f, needle, $branch$${epochPackedReplacement}$branch$);
      needle := $anchor$${epochRotationAnchor}$anchor$;
      IF length(f)-length(replace(f,needle,'')) <> length(needle) THEN
        RAISE EXCEPTION 'PACK_EPOCH_ROTATION_ANCHOR_CHANGED';
      END IF;
      EXECUTE replace(f, needle, $branch$${epochRotationBranch}$branch$ || needle);
    END;
    $extend_epoch$;

  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    LOCK TABLE pack_order_resolution_events,
      pack_defect_unit_evidence,
      pack_replacement_acquisitions,
      pack_replacement_acquisition_units
      IN ACCESS EXCLUSIVE MODE;

    SET LOCAL row_security = off;
  `);

  const result = await knex.raw(
    `SELECT EXISTS(SELECT 1 FROM pack_defect_unit_evidence)
       OR EXISTS(SELECT 1 FROM pack_order_resolution_events)
       OR EXISTS(SELECT 1 FROM pack_replacement_acquisitions) AS used`
  );

  if (result.rows[0].used) {
    throw new Error('PACK_DEFECT_EVIDENCE_ROLLBACK_BLOCKED');
  }

  await knex.raw(`

    DO $restore_epoch$
    DECLARE f text; needle text;
    BEGIN
      SELECT pg_get_functiondef(
        'public.guard_pack_verification_epoch()'::regprocedure
      ) INTO f;
      needle := $branch$${epochRotationBranch}$branch$;
      IF length(f)-length(replace(f,needle,'')) <> length(needle) THEN
        RAISE EXCEPTION 'PACK_EPOCH_ROTATION_ROLLBACK_CHANGED';
      END IF;
      f := replace(f, needle, '');
      needle := $branch$${epochPackedReplacement}$branch$;
      IF length(f)-length(replace(f,needle,'')) <> length(needle) THEN
        RAISE EXCEPTION 'PACK_EPOCH_PACKED_ROLLBACK_CHANGED';
      END IF;
      EXECUTE replace(f, needle, $anchor$${epochPackedAnchor}$anchor$);

      SELECT pg_get_functiondef(
        'public.require_pack_exception_creation_evidence()'::regprocedure
      ) INTO f;
      needle := $branch$${creationEpochReplacement}$branch$;
      IF length(f)-length(replace(f,needle,'')) <> length(needle) THEN
        RAISE EXCEPTION 'PACK_CREATION_EPOCH_ROLLBACK_CHANGED';
      END IF;
      EXECUTE replace(f, needle, $anchor$${creationEpochAnchor}$anchor$);
    END;
    $restore_epoch$;

    DROP FUNCTION public.pack_resumption_epoch_ready(uuid, uuid);

    DROP TABLE pack_replacement_acquisition_units;
    DROP TABLE pack_replacement_acquisitions;
    DROP FUNCTION public.guard_pack_replacement_unit();
    DROP FUNCTION public.guard_pack_replacement_acquisition();

    DO $restore_decision$
    DECLARE
      f text;
      needle text;
    BEGIN
      SELECT pg_get_functiondef(
        'public.guard_pack_exception_cycle_request()'::regprocedure
      ) INTO f;

      needle := $branch$${decisionTransition}$branch$;

      IF length(f)-length(replace(f,needle,'')) <> length(needle)
      THEN
        RAISE EXCEPTION 'PACK_DECISION_ROLLBACK_ANCHOR_CHANGED';
      END IF;

      EXECUTE replace(f, needle, '');
    END;
    $restore_decision$;


    DO $restore_outbound$
    DECLARE f text; needle text;
    BEGIN
      SELECT pg_get_functiondef(
        'public.guard_problem_bin_unit_custody()'::regprocedure
      ) INTO f;

      needle := $branch$${outboundUnitBranch}$branch$;

      IF length(f)-length(replace(f,needle,'')) <> length(needle)
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_RELEASE_ROLLBACK_CHANGED';
      END IF;

      EXECUTE replace(f,needle,'');

      SELECT pg_get_functiondef(
        'public.validate_problem_bin_registration()'::regprocedure
      ) INTO f;

      needle := $branch$${outboundRegistrationBranch}$branch$;

      IF length(f)-length(replace(f,needle,'')) <> length(needle)
      THEN
        RAISE EXCEPTION 'PACK_REGISTRATION_ROLLBACK_CHANGED';
      END IF;

      EXECUTE replace(f,needle,'');

      SELECT pg_get_functiondef(
        'public.guard_pack_outbound_registration_resolution()'::regprocedure
      ) INTO f;

      needle := 'PERFORM public.validate_pack_outbound_disposition(NEW);';

      IF length(f)-length(replace(f,needle,'')) <> length(needle)
      THEN
        RAISE EXCEPTION 'PACK_OUTBOUND_RESOLUTION_ROLLBACK_CHANGED';
      END IF;

      EXECUTE replace(
        f, needle,
        $old$RAISE EXCEPTION 'PACK_OUTBOUND_ATOMIC_RESOLUTION_REQUIRED';$old$
      );
    END;
    $restore_outbound$;

    DROP TRIGGER pack_outbound_cancelled_commit_guard
      ON public.problem_bin_registration_resolutions;

    DROP FUNCTION public.require_pack_outbound_cancelled_commit();

    DROP FUNCTION public.validate_pack_outbound_cancelled_recovery(
      public.problem_bin_registration_resolutions
    );

    DROP TRIGGER pack_outbound_disposition_commit_guard
      ON public.problem_bin_registration_resolutions;

    DROP FUNCTION public.require_pack_outbound_disposition_commit();

    DROP FUNCTION public.validate_pack_outbound_disposition(
      public.problem_bin_registration_resolutions
    );

    DROP TRIGGER pack_residual_resolution_commit_guard
      ON public.pick_residual_settlement_events;

    DROP FUNCTION public.require_pack_residual_resolution_commit();


    DROP TRIGGER pack_owned_task_clearance_guard
      ON public.problem_center_tasks;

    DROP FUNCTION public.guard_pack_owned_task_clearance();

    DROP TRIGGER pack_owned_source_clearance_guard
      ON public.pick_exceptions;

    DROP FUNCTION public.guard_pack_owned_source_clearance();

    DROP TABLE pack_order_resolution_events;
    DROP FUNCTION require_pack_atomic_resolution_commit();
    DROP FUNCTION guard_pack_order_resolution_event();

    DROP TABLE pack_defect_unit_evidence;
    DROP FUNCTION guard_pack_defect_unit_evidence();
  `);
}
